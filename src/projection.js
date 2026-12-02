/**
 * goalContract 会话投影 + 状态事件写入（**替掉轮询**）。
 *
 * ★ 为什么有这一份（2026-12-02，任务单 task-31）：
 *   插件原来用 3 处 `setInterval` 轮询 HTTP 路由（`state` / `debts`）保持面板数据最新。
 *   轮询在服务端失败时会无限刷屏（实测 5000+ 条 404，把 DSH 拖死）——
 *   **用户从一开始就要求事件驱动，轮询是错误设计。**
 *   这一份做两件事：
 *     ① 把「目标状态变了」写进**会话事件**（`goal-contract/state`）；
 *     ② 注册一个**投影**（key `goalContract`）把那条事件折叠成状态，供客户端订阅。
 *
 * ★ 契约（定死，不许改）：
 *     会话事件 type = `goal-contract/state`
 *     投影 key       = `goalContract`
 *     stateVersion   = 1
 *
 * ★ 官方契约（`@deepseek-ai/dsh-session-projection` 的 README 原文）：
 *   > `apply` must be synchronous and must return the same state reference for events
 *   > that do not concern the unit — an unchanged reference means zero downstream work.
 *   ⇒ 不关心的事件**必须** `return state`（同一个引用）。本文件有单测断言这一点。
 *   > A state-carrying log event must carry the complete post-change state, never a bare delta.
 *   ⇒ 事件里带的是**完整状态**（buildStatePayload 的结果），不是增量。
 *
 * ★ 关于 schema 用哪个库（**踩过的坑，别改回去**）：
 *   任务单原文写的是 `@deepseek-ai/schemastery`。**但宿主的真实契约是 zod**：
 *     - 宿主自己的投影（actionCards / turnBoundary / modelSelection …）全部用 `z.object(...)`；
 *     - 宿主的类型声明写死 `stateSchema: ZodType<S>` / `viewSchema: ZodType<...>`；
 *     - 宿主运行时真的会调 `def.stateSchema.parse(...)` 与 `def.wire.viewSchema.parse(...)`
 *       （恢复检查点、下发视图时各一次）——schemastery 没有 `.parse()`，给过去会当场炸。
 *   ⇒ 这里用 **zod**。zod 拿不到时退化成**宽松 schema**（只实现宿主用到的 `.parse`），
 *     宁可少一层校验，也不许让宿主在 `.parse` 上炸掉。
 *   zod 也拿不到？本仓 profile 里没有 zod 时，本文件退到宽松 schema（见 {@link permissiveSchema}）。
 */

import { randomUUID } from 'node:crypto';
import path from 'node:path';

import {
    buildGoalStatus,
    buildStatePayload,
    plainNotesPath,
    readPlainNotes,
    readSyncAvailability,
} from './state-route.js';
import { reduceGoalState } from './ledger.js';

/** 投影 key（宿主侧 `SessionProjectionMap` 之外的插件自有 key）。 */
export const GOAL_CONTRACT_PROJECTION_KEY = 'goalContract';

/** 会话事件 type（写进会话事件日志的那一条）。 */
export const GOAL_CONTRACT_STATE_EVENT_TYPE = 'goal-contract/state';

/** 投影的 stateVersion（检查点失效用；改了状态字段或折叠语义才抬）。 */
export const GOAL_CONTRACT_STATE_VERSION = 1;

/** 宿主没有 `sessionProjections` 时**只 warn 一次**（模块级标记，避免刷屏）。 */
let missingProjectionsWarned = false;

/**
 * 宽松 schema（**zod 拿不到时的兜底**）。
 *
 * ★ 它不是 zod 本体：**不校验任何东西**，只实现宿主真正用到的那一个方法：
 *   `.parse(value)` —— 宿主在「恢复检查点」与「下发视图」时各调一次。
 *   顺带把 `.safeParse` / `.safeParseAsync` 也补上（宿主将来改用它们时不会炸）。
 * ★ 代价：状态里多写了一个字段也不会被拒 —— 对本插件无害（状态永远是 `{payload}`）。
 *
 * @returns {any} 一个 zod 形状的宽松 schema。
 */
export function permissiveSchema() {
    const schema = {
        parse: (value) => value,
        safeParse: (value) => ({ success: true, data: value }),
        safeParseAsync: async (value) => ({ success: true, data: value }),
        optional: () => schema,
        nullable: () => schema,
    };
    return schema;
}

/**
 * zod 的可能位置（绝对 file URL）。
 *
 * ★ 为什么不用裸 `import 'zod'` 就完事：
 *   本插件是**软链**装进 profile 的（`~/.dsh/profiles/<profile>/node_modules/dsh-goal-contract`
 *   → 工作区里的插件目录），Node 解析裸说明符时按**真实路径**往上找 node_modules ——
 *   走的是工作区那条链，**永远到不了 profile 的 node_modules**（实测：
 *   `import('zod')` → ERR_MODULE_NOT_FOUND）。
 *   所以只能像 schemastery 那样按绝对路径找。
 *
 * @returns {string[]} 候选 file URL。
 */
export function zodCandidates() {
    const pkgRel = ['node_modules', 'zod', 'index.js'];
    const asarRel = ['dsh', 'node_modules', 'zod', 'index.js'];
    const out = [];
    const push = (root, parts) => {
        if (typeof root !== 'string' || root.trim() === '') return;
        const file = path.join(root, ...parts);
        try {
            out.push(new URL(`file:///${file.replace(/\\/g, '/')}`).href);
        } catch {
            // 拼不出合法 URL 就跳过这个候选。
        }
    };
    const env = process.env ?? {};
    push(env.DSH_PROFILE_DIR, pkgRel);
    const home = typeof env.DSH_HOME === 'string' ? env.DSH_HOME.trim() : '';
    const profile = typeof env.DSH_PROFILE === 'string' && env.DSH_PROFILE.trim() !== ''
        ? env.DSH_PROFILE.trim()
        : 'desktop';
    if (home !== '') push(path.join(home, 'profiles', profile), pkgRel);
    try {
        if (process.resourcesPath) {
            push(path.join(process.resourcesPath, 'app.asar'), asarRel);
            push(path.join(process.resourcesPath, 'app.asar.unpacked'), asarRel);
        }
    } catch {
        // 取不到 resourcesPath 就算了（还有上面那几条路）。
    }
    for (const arg of process.argv.slice(1)) {
        if (typeof arg !== 'string') continue;
        const index = arg.indexOf('app.asar');
        if (index < 0) continue;
        push(arg.slice(0, index + 'app.asar'.length), asarRel);
    }
    return [...new Set(out)];
}

/**
 * 动态加载 zod（拿不到就返回 null —— 调用方退到宽松 schema）。
 *
 * @returns {Promise<any|null>} zod 的构造器（`z`），或 null。
 */
export async function loadZod() {
    // ① 裸说明符（宿主若把 zod 提到了本插件能看见的位置，这条就中）。
    try {
        const mod = await import('zod');
        if (mod && mod.z) return mod.z;
    } catch {
        // 找不到就往下走。
    }
    // ② profile / 安装目录里的绝对路径。
    for (const url of zodCandidates()) {
        try {
            const mod = await import(url);
            if (mod && mod.z) return mod.z;
        } catch {
            // 这个候选不存在就试下一个。
        }
    }
    return null;
}

/**
 * 本进程拿到的 zod（**模块加载时解析一次**）。
 *
 * ★ 为什么放在模块顶层（而不是每次注册时再 await）：
 *   `apply()` 是**同步**函数，宿主要求「注册属于调用方 fiber」——
 *   `registry.register(definition)` 必须在 apply() 的**同步段**里调用，
 *   不能推到微任务里（那时 fiber 可能已经 inactive，注册会被宿主拒掉）。
 *   所以 schema 必须在模块加载时就绪（顶层 await，与本仓 schemastery 的做法一致）。
 */
const zod = await loadZod();

/**
 * 造投影要用的两个 schema。
 *
 * ★ 状态 schema 只描述「一个 payload 字段」；视图 schema 放行任意 JSON ——
 *   视图内容就是 `buildStatePayload()` 的结果（形状由那边定），这里再抄一份
 *   只会造成两份真相（那边改了这边就红）。
 *
 * @param {any} [z] zod 构造器；不给就退到宽松 schema。
 * @returns {{stateSchema: any, viewSchema: any}}
 */
export function buildProjectionSchemas(z = null) {
    if (z && typeof z.object === 'function' && typeof z.any === 'function') {
        return {
            stateSchema: z.object({ payload: z.any() }),
            viewSchema: z.any(),
        };
    }
    return { stateSchema: permissiveSchema(), viewSchema: permissiveSchema() };
}

/**
 * 造 goalContract 投影的定义（**纯函数**，不碰宿主 —— 好测）。
 *
 * @param {{z?: any}} [options] `z`：zod 构造器（不给就用模块加载时解析好的那一份）。
 * @returns {any} 投影定义。
 */
export function createGoalContractProjectionDefinition({ z = zod } = {}) {
    const { stateSchema, viewSchema } = buildProjectionSchemas(z);
    return {
        key: GOAL_CONTRACT_PROJECTION_KEY,
        stateSchema,
        stateVersion: GOAL_CONTRACT_STATE_VERSION,
        // 空日志的初始状态：还没有任何 `goal-contract/state` 事件 ⇒ payload 为 null。
        init: (_header, _inheritedEventCount) => ({ payload: null }),
        /**
         * 折叠一条会话事件。
         *
         * ★ **不关心的事件必须返回同一个 state 引用**（官方 README 的硬要求）：
         *   引用没变 ⇒ 宿主判定「零下游开销」（不重发、不重算视图）。
         *   所以这里**一个字段都不新建**，直接 `return state`。
         */
        apply: (state, event) => {
            if (!event || typeof event !== 'object') return state;
            if (event.type !== GOAL_CONTRACT_STATE_EVENT_TYPE) return state;
            return { payload: event.data ?? null };
        },
        // 客户端视图：客户端要什么就给它什么（payload 本身就是完整状态）。
        wire: {
            viewSchema,
            view: (state) => (state && typeof state === 'object' ? state.payload ?? null : null),
        },
    };
}

/**
 * 注册 goalContract 投影。
 *
 * ★ **降级必须优雅**：宿主没有 `ctx.sessionProjections`（老宿主 / 精简宿主）时
 *   **只 warn 一次、不崩** —— 插件照常工作，客户端拿不到推送就退回轮询那条路。
 *   注册失败（版本冲突 / schema 不被接受）同样只告警，不影响插件其余部分。
 *
 * @param {any} ctx 宿主上下文。
 * @param {{logger?: any}} [options] `logger`：日志器（默认 console）。
 * @returns {Promise<any|null>} 注册句柄（`{stateOf, readerFor, dispose}`），降级时为 null。
 */
export async function registerGoalContractProjection(ctx, { logger = console } = {}) {
    const registry = ctx?.sessionProjections;
    if (!registry || typeof registry.register !== 'function') {
        if (!missingProjectionsWarned) {
            missingProjectionsWarned = true;
            logger?.warn?.(
                '[dsh-goal-contract] 宿主没有 sessionProjections 服务：目标状态推送已降级'
                + '（面板只能靠 HTTP 路由拿状态，插件其余功能不受影响）',
            );
        }
        return null;
    }
    // ★ `registry.register(...)` 必须在**调用方的同步段**里调用（宿主要求「注册属于调用方 fiber」，
    //   推到微任务里做时 fiber 可能已经 inactive，注册会被宿主拒掉）。
    //   所以这里先同步拿到 thenable，再 await 它。
    let pending = null;
    try {
        pending = registry.register(createGoalContractProjectionDefinition());
    } catch (error) {
        logger?.warn?.(
            `[dsh-goal-contract] 注册 goalContract 投影失败（面板只能靠 HTTP 路由拿状态）：${error?.message ?? error}`,
        );
        return null;
    }
    try {
        const handle = await pending;
        logger?.info?.(
            `[dsh-goal-contract] 已注册 goalContract 投影（stateVersion=${GOAL_CONTRACT_STATE_VERSION}，`
            + `schema=${zod ? 'zod' : '宽松（zod 不可用）'}）`,
        );
        return handle ?? null;
    } catch (error) {
        logger?.warn?.(
            `[dsh-goal-contract] 注册 goalContract 投影失败（面板只能靠 HTTP 路由拿状态）：${error?.message ?? error}`,
        );
        return null;
    }
}

/**
 * 算状态的**指纹**（用来判「状态是不是真的变了」）。
 *
 * ★ 只取**稳定字段**：`debts` 里带 `severity` / `ageText`（按当前时刻算的），
 *   `execDoc` 也可能随文件变化 —— 把它们算进指纹，等于「每次读都不一样」，
 *   于是每个工具调用都会写一条事件（**会爆炸**）。这里只取真正决定面板的数据。
 *
 * @param {any} payload `buildStatePayload()` 的结果。
 * @returns {string} 指纹字符串（同一状态 → 同一字符串）。
 */
export function goalContractStateFingerprint(payload) {
    if (!payload || typeof payload !== 'object') return '';
    const stable = {
        sessionId: payload.sessionId ?? '',
        revision: Number.isFinite(Number(payload.revision)) ? Number(payload.revision) : 0,
        contract: payload.contract ?? null,
        entries: Array.isArray(payload.entries) ? payload.entries : [],
        nativeGoal: payload.nativeGoal ?? null,
        nativeSync: payload.nativeSync ?? null,
        goalStatus: payload.goalStatus ?? null,
        sources: payload.sources ?? null,
        critic: payload.critic ?? null,
    };
    try {
        return JSON.stringify(stable);
    } catch {
        // 序列化不了（循环引用等）⇒ 当成「变了」，宁可多写一条也不漏。
        return `unstable:${Math.random()}`;
    }
}

/**
 * 造一个「状态发布器」：状态真变了 → 往会话里写一条 `goal-contract/state` 事件。
 *
 * ★ 三条硬规矩：
 *   ① **只在状态真变了时才写**（指纹比对）—— 否则每个工具调用都写一条，事件日志会爆。
 *   ② **写失败绝不影响工具执行**（一律 catch 掉，只 warn）。
 *   ③ **不猜会话**：拿不到会话对象就跳过（不写别人的会话）。
 *
 * @param {{
 *   readPayload: (sessionId: string) => Promise<any>,
 *   resolveSession: (sessionId: string) => any,
 *   logger?: any,
 *   makeEventId?: () => string,
 * }} deps 依赖。
 * @returns {{publish: (sessionId: string) => Promise<{appended: boolean, reason?: string}>, forget: (sessionId: string) => void}}
 */
export function createGoalContractStatePublisher({
    readPayload,
    resolveSession,
    logger = console,
    makeEventId = () => randomUUID(),
} = {}) {
    /** sessionId → 上一次写进去的指纹。 */
    const lastFingerprints = new Map();

    return {
        /**
         * 发布一次状态（状态没变就什么都不做）。
         *
         * @param {string} sessionId 会话 id。
         * @returns {Promise<{appended: boolean, reason?: string, fingerprint?: string}>}
         */
        async publish(sessionId) {
            if (typeof sessionId !== 'string' || sessionId.trim() === '') {
                return { appended: false, reason: 'no-session-id' };
            }
            let payload = null;
            try {
                payload = await readPayload(sessionId);
            } catch (error) {
                // ★ 2026-12-02：原来这里是 debug —— 真机上「界面不更新、又没有任何报错」正是
                //   这条路径静默吞掉的。改成 warn：不推送必须能在日志里看见。
                logger?.warn?.(
                    `[dsh-goal-contract] 读状态失败（不推送，界面将停在旧数据）：${error?.message ?? error}`,
                );
                return { appended: false, reason: 'read-failed' };
            }
            if (!payload || typeof payload !== 'object') {
                return { appended: false, reason: 'no-payload' };
            }
            const fingerprint = goalContractStateFingerprint(payload);
            if (lastFingerprints.get(sessionId) === fingerprint) {
                return { appended: false, reason: 'unchanged' };
            }
            let session = null;
            try {
                session = resolveSession(sessionId);
            } catch (error) {
                logger?.warn?.(
                    `[dsh-goal-contract] 取会话对象失败（不推送，界面将停在旧数据）：${error?.message ?? error}`,
                );
                return { appended: false, reason: 'no-session-handle' };
            }
            if (!session || typeof session.append !== 'function') {
                // ★ 2026-12-02：这一条原来**完全静默**（只有返回值，连日志都没有）。
                //   它是「事件驱动整条链没跑通」最可能死掉的地方，必须留下痕迹。
                logger?.warn?.(
                    `[dsh-goal-contract] 拿不到会话对象（不推送，界面将停在旧数据）：sessionId=${sessionId}，` +
                    `agent=${session === null || session === undefined ? String(session) : typeof session}，` +
                    `hasAppend=${typeof (session && session.append)}。` +
                    '多半是 ctx.agents.get() 的返回形状与预期不同（预期 agent.session 或 agent 本身带 .append）。',
                );
                return { appended: false, reason: 'no-session-handle' };
            }
            try {
                // ★ 写法照抄本仓已有的 `session.append({ id, type, data })`（src/index.js 里那条
                //   「停止原因写入会话」）：事件带 id、带 type、data 是事件载荷。
                const appended = session.append({
                    id: makeEventId(),
                    type: GOAL_CONTRACT_STATE_EVENT_TYPE,
                    data: payload,
                });
                if (appended && typeof appended.catch === 'function') {
                    appended.catch((error) => {
                        logger?.warn?.(
                            `[dsh-goal-contract] 状态事件写入失败（不影响工具执行）：${error?.message ?? error}`,
                        );
                    });
                }
                // ★ 只有**写进去了**才记指纹 —— 写失败要能重试（否则这次状态就永远推不出去）。
                lastFingerprints.set(sessionId, fingerprint);
                return { appended: true, fingerprint };
            } catch (error) {
                logger?.warn?.(
                    `[dsh-goal-contract] 状态事件写入失败（不影响工具执行）：${error?.message ?? error}`,
                );
                return { appended: false, reason: 'append-failed' };
            }
        },
        /**
         * 忘掉一个会话的指纹（会话结束 / 重载时调用）。
         *
         * @param {string} sessionId 会话 id。
         * @returns {void}
         */
        forget(sessionId) {
            if (typeof sessionId === 'string') lastFingerprints.delete(sessionId);
        },
    };
}

/**
 * 造「读当前会话状态」的函数（形状与只读状态路由**同源**：buildStatePayload）。
 *
 * ★ 为什么单独造一个（而不是直接调路由）：
 *   路由是 HTTP 入口（要 req/res、要做会话判定），推送这条路上用不上它；
 *   但**载荷的形状必须一模一样**，否则客户端得维护两套解析。
 *   所以这里复用 `buildStatePayload()`（同一份组装逻辑），只把入参喂齐。
 *
 * @param {{
 *   ledger: any,
 *   stateDir?: string,
 *   critic?: any,
 *   stuck?: any,
 *   describeSession?: (sessionId: string) => any,
 *   listRelatedSessions?: (sessionId: string) => string[],
 *   nativeGoalState?: (sessionId: string, objective: string) => any,
 *   syncStore?: any,
 *   logger?: any,
 * }} deps 依赖。
 * @returns {(sessionId: string) => Promise<any>} 读状态（失败抛错，由调用方降级）。
 */
export function createGoalContractStatePayloadReader({
    ledger,
    stateDir = '',
    critic = null,
    stuck = null,
    describeSession = null,
    listRelatedSessions = null,
    nativeGoalState = null,
    syncStore = null,
    logger = console,
} = {}) {
    const readCritic = () => {
        try {
            const value = typeof critic === 'function' ? critic() : critic;
            return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
        } catch {
            return null;
        }
    };
    const readStuck = () => {
        try {
            const value = typeof stuck === 'function' ? stuck() : stuck;
            return value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : null;
        } catch {
            return null;
        }
    };
    const readNativeGoal = (sessionId, objective) => {
        if (typeof nativeGoalState !== 'function') return null;
        try {
            const value = nativeGoalState(sessionId, objective);
            return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
        } catch {
            return null;
        }
    };
    const readNativeSync = (sessionId, nativeGoal, goalState) => {
        if (!syncStore || typeof syncStore.get !== 'function') return null;
        try {
            const state = syncStore.get(sessionId);
            return {
                enabled: state?.enabled === true,
                source: state?.source === 'session' ? 'session' : 'default',
                available: readSyncAvailability(syncStore, logger),
                lastSync: null,
                goalState: typeof goalState === 'string' ? goalState : '',
            };
        } catch {
            return null;
        }
    };
    const describeSessionSafe = (sessionId) => {
        const unknown = { role: 'unknown', label: '', parentLabel: '' };
        if (typeof sessionId !== 'string' || sessionId.trim() === '') return unknown;
        try {
            const value = typeof describeSession === 'function' ? describeSession(sessionId) : null;
            if (!value || typeof value !== 'object' || Array.isArray(value)) return unknown;
            const role = value.role === 'root' || value.role === 'member' ? value.role : 'unknown';
            return {
                role,
                label: typeof value.label === 'string' ? value.label : '',
                parentLabel: typeof value.parentLabel === 'string' ? value.parentLabel : '',
            };
        } catch {
            return unknown;
        }
    };
    const listRelatedSessionsSafe = (sessionId) => {
        try {
            if (typeof listRelatedSessions !== 'function') return [];
            const value = listRelatedSessions(sessionId);
            if (!Array.isArray(value)) return [];
            return value
                .map((item) => (typeof item === 'string' ? item.trim() : ''))
                .filter((item) => item !== '' && item !== sessionId);
        } catch {
            return [];
        }
    };

    /**
     * 读一个会话的完整状态。
     *
     * @param {string} sessionId 会话 id。
     * @returns {Promise<any>} buildStatePayload 的结果。
     */
    return async function readGoalContractState(sessionId) {
        const contract = await ledger.read(sessionId);
        const ownEntries = await ledger.history(sessionId);
        const revision = await ledger.currentRevision(sessionId);
        const boardStatus = reduceGoalState(Array.isArray(ownEntries) ? ownEntries : []);

        // 相关会话（父 / 子）的记录也要带上 —— 面板据此分层显示台账。
        const related = listRelatedSessionsSafe(sessionId);
        const entries = Array.isArray(ownEntries) ? [...ownEntries] : [];
        for (const other of related) {
            let otherEntries = [];
            try {
                otherEntries = await ledger.history(other);
            } catch {
                // 读不出来就跳过这一段（不影响本会话的载荷）。
            }
            for (const entry of (Array.isArray(otherEntries) ? otherEntries : [])) {
                if (!entry || typeof entry !== 'object') continue;
                const owner = typeof entry.goalId === 'string' ? entry.goalId.trim() : '';
                entries.push(owner === '' ? { ...entry, goalId: other } : entry);
            }
        }

        const nativeGoal = readNativeGoal(sessionId, contract?.objective ?? '');
        const debts = typeof ledger.debts === 'function' ? await ledger.debts(sessionId) : [];

        // 来源信息（会话 id → { role, label, parentLabel }）。
        const sourceIds = new Set([sessionId]);
        for (const entry of entries) {
            const owner = typeof entry?.goalId === 'string' ? entry.goalId.trim() : '';
            if (owner !== '') sourceIds.add(owner);
        }
        const sources = Object.fromEntries(
            [...sourceIds].map((id) => [id, describeSessionSafe(id)]),
        );

        let plainNotes = {};
        try {
            plainNotes = readPlainNotes(plainNotesPath(stateDir), { logger });
        } catch {
            plainNotes = {};
        }

        return buildStatePayload({
            sessionId,
            contract,
            revision,
            entries,
            plainNotes,
            critic: readCritic(),
            stuck: readStuck(),
            nativeGoal,
            nativeSync: readNativeSync(sessionId, nativeGoal, boardStatus?.state),
            goalStatus: buildGoalStatus({
                boardState: boardStatus?.state,
                started: boardStatus?.started,
                at: boardStatus?.at,
                reason: boardStatus?.reason,
                by: boardStatus?.by,
                nativeState: nativeGoal?.phase ?? '',
            }),
            sources,
            debts,
            align: null,
        });
    };
}
