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
 *     stateVersion   = 2
 *
 * ★ stateVersion 为什么从 1 抬到 2（2026-12-04，任务单 task-11）：
 *     状态里**多了 `pending` 字段**（从会话事件派生的「待答问题」清单）——
 *     改了状态字段 ⇒ 检查点失效 ⇒ 必须抬版本号（注释里写的就是这条规矩）。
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

import { mkdirSync } from 'node:fs';
import path from 'node:path';

import {
    appendBoundedLine,
    buildGoalStatus,
    buildStatePayload,
    plainNotesPath,
    projProbeLogPath,
    readPlainNotes,
    readSyncAvailability,
    trimEntriesToLimit,
} from './state-route.js';
import { PANEL_ENTRY_LIMIT, reduceGoalState } from './ledger.js';
import { ABSENCE_WORDING_MIN_ROUNDS } from './rules.js';

/** 投影 key（宿主侧 `SessionProjectionMap` 之外的插件自有 key）。 */
export const GOAL_CONTRACT_PROJECTION_KEY = 'goalContract';

/** 会话事件 type（写进会话事件日志的那一条）。 */
export const GOAL_CONTRACT_STATE_EVENT_TYPE = 'goal-contract/state';

/**
 * 投影的 stateVersion（检查点失效用；改了状态字段或折叠语义才抬）。
 *
 * ★ 2026-12-04（task-11）：1 → 2 —— 状态里多了 `pending`（待答问题清单）。
 * ★ 2026-12-06（task-1）：2 → 3 —— 状态里多了两个字段：
 *   `refreshSeq`（面板刷新信号计数）与 `goalCallIds`（`tool/call` → `tool/result`
 *   的 callId 配对表）。**改了状态字段就必须抬版本号**（本注释里写的就是这条规矩）。
 *   ★ 抬版本号**不会**让会话打不开：老检查点行（ver=2）形状对不上 ⇒ 宿主
 *   `restoreFloor()` 把回放起点退回 0（`dsh-session-projection/src/index.ts:637-647`
 *   —— 版本对不上时 `need = 0`）⇒ 整份日志重折一遍；
 *   而 `restore()` 只在 `baseSeq > 0` 时才抛「重读」错（`index.ts:731-735`），
 *   这里的 baseSeq 恰好是 0 ⇒ **不抛**。
 *
 * ★ 2026-12-12（T1）：3 → 4 —— 状态里多了两个字段：
 *   `sessionId`（这个投影属于哪个会话 —— 「可见水位」要按会话问账本）
 *   与 `visibleAt`（已经刷到哪条可见数据了 —— 「数据真的变了才刷新」的判据）。
 *   ★ **改了状态字段就必须抬版本号**（本注释里写的就是这条规矩）。
 */
export const GOAL_CONTRACT_STATE_VERSION = 4;

/**
 * ★★ 本插件**自己**的提问工具名（服务端注册于 src/index.js 的 `ask` 探路工具）。
 *
 *   ★ **不是**官方的 `ask_user_question`：那只工具走官方的提问服务，
 *     事件里也有同名的 `tool/call`，但那**不是**本插件的待答问题。
 *     投影只认自己这一只 ⇒ 绝不碰官方的提问卡。
 */
export const GOAL_ASK_TOOL_NAME = 'goal_ask';

/**
 * ★★ 本插件**自己**的「用户答复了」来源标记（写在 `user/message` 事件的 `data.source.kind` 上）。
 *
 *   ★ 官方用的是 `user-question-reply`；本插件用自己的一份，
 *     这样两份投影各认各的，不会互相误判。
 */
export const GOAL_QUESTION_REPLY_KIND = 'goal-question-reply';

/**
 * ★★ 「该刷新了」——**改了目标状态**的工具名清单（2026-12-06，task-1）。
 *
 * ★ 为什么有这一份：面板的自动刷新原来靠插件自己写的 `goal-contract/state`
 *   会话事件；那条事件**已经停写**（自定义事件类型不在宿主已知清单里 ⇒
 *   整份会话日志拒绝解释 ⇒ 会话打不开，见 `publish()` 里的早退）。
 *   ⇒ 改成靠**宿主已知事件**发信号：这些工具一被调用，目标状态就变了。
 *
 * ★ `goal` **不在**这份清单里：它是只读查询，不改状态 ⇒ 不该触发刷新。
 *
 * ★ 清单里的名字都是宿主自己注册的目标工具；本插件自己那只提问工具
 *   也是 `ask`（见 {@link GOAL_ASK_TOOL_NAME}）。
 *
 * @type {readonly string[]}
 */
export const GOAL_REFRESH_TOOL_NAMES = Object.freeze([
    // ★★★ v5（0.5.0）/ P3-1：**4 个对外工具**（真机只注册这一份）。
    'goal_lifecycle',
    'goal_milestone',
    'goal_note',
    'goal_ask',
]);

/**
 * 这个工具名算不算「改了目标状态」（该触发刷新）。
 *
 * @param {unknown} name 工具名。
 * @returns {boolean} 算 ⇒ true。
 */
export function isGoalRefreshToolName(name) {
    return typeof name === 'string' && GOAL_REFRESH_TOOL_NAMES.includes(name);
}

/** 宿主没有 `sessionProjections` 时**只 warn 一次**（模块级标记，避免刷屏）。 */
let missingProjectionsWarned = false;

// ── ★★ t29 诊断探针（`[dsh-goal-contract][PROJ-PROBE]`）────────────────────────
//
// ★ **只诊断、不改功能**：这一段全是「读一下、记一下、打印一下」，
//   **不参与任何控制流**；探针自己炸了也不许影响功能（每个调用点都包了 try/catch）。
// ★ 为什么要有它：真机读数显示「客户端 register 成功 / mount 成功 / 有 face，
//   但 snapshot 是空的」—— 光看代码看不出「注册到底成没成、句柄长什么样、
//   stateOf 读回来是什么」，所以把**真读数**打出来。
// ★ 限频：注册这条链路**一次 apply 只打一条**；读清单那条按 sessionId 限频
//   （限频逻辑在 src/index.js 那侧）。
const PROJ_PROBE_PREFIX = '[dsh-goal-contract][PROJ-PROBE]';

// ★★ t30：探针读数**落盘** —— 桌面版 DSH 主进程**没有控制台窗口**，
//   `console.warn` 一行都不落盘（实测 `~/.dsh/logs/` 里搜不到任何 PROJ-PROBE）。
//   ⇒ 同一批读数再追加写一份到文件，每行一条 JSON（`{"at":..,"pid":..,"event":"..",..}`）。
//
// ★★★ t62：**探针只写文件，不再往宿主 stderr 打**。
//   以前每个探针事件都 `console.warn` 一次 —— 真机上宿主 stderr 被这些读数挤爆，
//   真正的报错反而看不见（降噪）。确需在 stderr 上看时走**显式 debug 开关 + 限频**：
//     · 开关：`DSH_GOAL_CONTRACT_PROBE_DEBUG=1`，或 `configureProjProbe({ debug: true })`
//     · 限频：同一个进程里最多每 {@link PROJ_PROBE_STDERR_MIN_MS} 毫秒一行
//   ★ 目录也**跟着 stateDir 走**（以前写死 `C:/Users/Administrator/...` ——
//     换个用户/换个 stateDir 就写不进去，还把某个人的家目录焊进了代码）。
/** 探针 stderr 调试开关的环境变量名（默认关）。 */
export const PROJ_PROBE_DEBUG_ENV = 'DSH_GOAL_CONTRACT_PROBE_DEBUG';
/** stderr 调试输出的最小间隔（毫秒）—— 限频，防止又把 stderr 刷爆。 */
export const PROJ_PROBE_STDERR_MIN_MS = 5000;

/** 探针日志目录（= stateDir；由 {@link configureProjProbe} 注入，空串 ⇒ 不写文件）。 */
let projProbeStateDir = '';
/** stderr 调试开关（默认按环境变量）。 */
let projProbeDebug = String(process.env?.[PROJ_PROBE_DEBUG_ENV] ?? '') === '1';
/** 上一次往 stderr 打探针的时刻（限频用）。 */
let projProbeLastStderrAt = 0;

/**
 * 配置探针：日志写哪个目录、要不要往 stderr 打。
 *
 * ★ **必须在 apply 里调一次**（`stateDir` 只有那一层知道怎么解析默认值）。
 *   没配置 ⇒ `stateDir` 是空串 ⇒ 探针**一行都不写**（宁可没有读数，也不写到一个猜出来的目录）。
 *
 * @param {{stateDir?: string, debug?: boolean}} [options] 配置。
 * @returns {{stateDir: string, debug: boolean}} 生效后的配置（测试用）。
 */
export function configureProjProbe({ stateDir, debug } = {}) {
    if (typeof stateDir === 'string') projProbeStateDir = stateDir.trim();
    if (typeof debug === 'boolean') projProbeDebug = debug;
    return { stateDir: projProbeStateDir, debug: projProbeDebug };
}

/**
 * 探针日志文件的完整路径（空串 = 还没配置 stateDir）。
 *
 * @returns {string} 路径。
 */
export function projProbeLogFilePath() {
    return projProbeLogPath(projProbeStateDir);
}


/**
 * 把一个值变成「读数文本」（key=value 那种一行里能塞进去的形状）。
 *
 * @param {any} value 任意值。
 * @returns {string} 文本。
 */
function projProbeValue(value) {
    if (value === null) return 'null';
    if (value === undefined) return 'undefined';
    const type = typeof value;
    if (type === 'string') return JSON.stringify(value);
    if (type === 'number' || type === 'boolean') return String(value);
    if (Array.isArray(value)) {
        return '[' + value.map((item) => projProbeValue(item)).join(',') + ']';
    }
    try {
        const text = JSON.stringify(value);
        return text === undefined ? String(value) : text;
    } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        return String(value);
    }
}

/**
 * 把一张字段表拼成一行 `key=value` 读数。
 *
 * @param {Record<string, any>} fields 字段表（值为 undefined 的字段直接跳过）。
 * @returns {string} 一行文本。
 */
export function projProbeFormat(fields) {
    try {
        const parts = [];
        for (const [key, value] of Object.entries(fields ?? {})) {
            if (value === undefined) continue;
            parts.push(key + '=' + projProbeValue(value));
        }
        return parts.join(' ');
    } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        return '(probe-format-failed)';
    }
}

/**
 * 打印一条投影诊断读数（**探针失败绝不影响功能**）。
 *
 * ★★★ t62：**默认一行都不打** —— 探针只写文件。要临时在 stderr 上看，
 *   必须显式开 debug 开关（`DSH_GOAL_CONTRACT_PROBE_DEBUG=1` 或
 *   `configureProjProbe({ debug: true })`），且**限频**（每
 *   {@link PROJ_PROBE_STDERR_MIN_MS} 毫秒最多一行）—— 否则又回到把宿主 stderr 挤爆的老路。
 *
 * @param {string} message 正文（不含前缀）。
 * @returns {boolean} 这次有没有真的往 stderr 打（测试用）。
 */
export function projProbeWarn(message) {
    try {
        if (!projProbeDebug) return false;
        const now = Date.now();
        if (now - projProbeLastStderrAt < PROJ_PROBE_STDERR_MIN_MS) return false;
        projProbeLastStderrAt = now;
        // 用 process.stderr.write 而不是 console.warn：不经过 console 的格式化，
        // 也不会被宿主的 console 接管/染色（探针要的是**原始一行**）。
        process.stderr.write(PROJ_PROBE_PREFIX + ' ' + String(message ?? '') + '\n');
        return true;
    } catch {
     // degrade: 探针失败不影响功能。
        // 探针失败不影响功能。
        return false;
    }
}

/**
 * 打一条探针读数：**只追加写一行 JSON 进日志文件**（不碰 stderr）。
 *
 * ★ **写文件失败绝不影响功能**：整段包在 try/catch 里，失败就静默跳过
 *   （桌面版可能没有写权限；探针只是诊断通道，不是功能的一部分）。
 * ★ 字段表**原样保留**：`at` / `pid` 之后是 `event`，其余字段按原来的顺序原样带上。
 * ★★★ t62：写盘走 `appendBoundedLine`（**异步 + 单文件 10MB × 保留 3 份轮转**）——
 *   以前是 `appendFileSync`，每来一个事件就同步写一次盘、而且文件**没有上限**。
 *
 * @param {Record<string, any>} payload 字段表（`event` 会被提到 `at`/`pid` 之后）。
 * @returns {boolean} 这一行有没有被接受（不代表已落盘）。
 */
export function projProbeEmit(payload) {
    try {
        const source = (payload && typeof payload === 'object') ? payload : {};
        const { event, ...rest } = source;
        const record = { at: Date.now(), pid: process.pid, event, ...rest };
        const line = JSON.stringify(record);
        // ★ debug 开着时额外往 stderr 打一行（限频在 projProbeWarn 里）。
        if (projProbeDebug) projProbeWarn(projProbeFormat(payload));
        // ★ 没配置 stateDir ⇒ 不写（不猜目录）。
        const file = projProbeLogFilePath();
        if (file === '') return false;
        return appendBoundedLine(file, line);
    } catch {
     // degrade: 写不进去就静默跳过。
        // 写不进去就静默跳过。
        return false;
    }
}

/** ★★ t29：最近一次投影注册尝试的**真读数**（模块级状态，只记不改）。 */
let projectionRegisterProbe = {
    phase: 'idle',
    outcome: '',
    startedAt: 0,
    registeredAt: 0,
    rejectError: '',
    rejectErrorName: '',
    handleIsNull: true,
    handleStateOfIsFunction: false,
    handleKeys: [],
    handleType: '',
    handleCtor: '',
};

/**
 * 把一批读数字段并进「最近一次注册读数」。
 *
 * @param {Record<string, any>} fields 字段表。
 */
function recordProjectionRegisterProbe(fields) {
    try {
        projectionRegisterProbe = { ...projectionRegisterProbe, ...fields };
    } catch {
     // degrade: 探针失败不影响功能。
        // 探针失败不影响功能。
    }
}

/**
 * 取最近一次投影注册尝试的诊断读数（**只读**，不改任何行为）。
 *
 * ★ 给 src/index.js 那侧打日志用：那边知道「第一次读待答清单的时刻」，
 *   这边知道「注册到底成没成、句柄长什么样」—— 两边合起来才能算出时间差。
 *
 * @returns {object} 读数副本。
 */
export function getGoalContractProjectionProbe() {
    try {
        return {
            ...projectionRegisterProbe,
            handleKeys: Array.isArray(projectionRegisterProbe.handleKeys)
                ? [...projectionRegisterProbe.handleKeys]
                : [],
        };
    } catch {
        return { phase: 'unreadable', outcome: '', handleIsNull: true, handleStateOfIsFunction: false, handleKeys: [] };
    }
}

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
     // degrade: 拼不出合法 URL 就跳过这个候选。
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
     // degrade: 取不到 resourcesPath 就算了（还有上面那几条路）。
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
     // degrade: 找不到就往下走。
        // 找不到就往下走。
    }
    // ② profile / 安装目录里的绝对路径。
    for (const url of zodCandidates()) {
        try {
            const mod = await import(url);
            if (mod && mod.z) return mod.z;
        } catch {
     // degrade: 这个候选不存在就试下一个。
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
 * ★ 状态 schema 描述六个字段：`payload`（完整状态）、`pending`（待答问题清单）、
 *   `refreshSeq`（面板刷新信号计数）、`goalCallIds`（`tool/call` → `tool/result`
 *   的 callId 配对表）、`sessionId`（这个投影属于哪个会话）、
 *   `visibleAt`（已经刷到哪条可见数据了）；
 *   视图 schema 放行任意 JSON —— 视图内容就是 `buildStatePayload()` 的结果
 *   （形状由那边定），这里再抄一份只会造成两份真相（那边改了这边就红）。
 *
 * ★★ 新增的字段**必须可选**（2026-12-06，task-1；2026-12-12 T1 沿用同一条规矩）：
 *   宿主恢复检查点时真的会调 `def.stateSchema.parse(row.val)`
 *   （`dsh-session-projection/src/index.ts:676` 与 `:738`）——
 *   zod 的 `z.object` 会**剥掉没声明的键**（不声明 ⇒ `refreshSeq` 会被吃掉），
 *   而声明成**必填**又会让**老检查点行**（ver=2，没有这两个字段）解析失败 ⇒ 抛错。
 *   ⇒ 声明成 `.optional()`：老行照样解析得过，新行两个字段都留得住。
 *
 * @param {any} [z] zod 构造器；不给就退到宽松 schema。
 * @returns {{stateSchema: any, viewSchema: any}}
 */
export function buildProjectionSchemas(z = null) {
    if (z && typeof z.object === 'function' && typeof z.any === 'function') {
        const optionalNumber = typeof z.number === 'function' ? z.number().optional() : z.any().optional();
        const optionalStrings = typeof z.array === 'function' && typeof z.string === 'function'
            ? z.array(z.string()).optional()
            : z.any().optional();
        const optionalString = typeof z.string === 'function' ? z.string().optional() : z.any().optional();
        return {
            stateSchema: z.object({
                payload: z.any(),
                pending: z.any(),
                refreshSeq: optionalNumber,
                goalCallIds: optionalStrings,
                // ★ T1：会话 id（可见水位要按会话问账本）+ 已经刷到的可见水位。
                sessionId: optionalString,
                visibleAt: optionalNumber,
            }),
            viewSchema: z.any(),
        };
    }
    return { stateSchema: permissiveSchema(), viewSchema: permissiveSchema() };
}

/**
 * 读状态里的 `pending` 清单（**永远给回一个数组**）。
 *
 * @param {unknown} pending 状态里的 `pending`。
 * @returns {any[]} 待答问题清单（不是数组时给空数组）。
 */
export function pendingListOf(pending) {
    return Array.isArray(pending) ? pending : [];
}

/**
 * 往待答清单里**记一条**提问（同 callId 覆盖，不重复记）。
 *
 * @param {unknown} pending 状态里的 `pending`。
 * @param {string} callId 调用 id。
 * @param {any[]} questions 问题清单（原样）。
 * @returns {any[]} 新的待答清单。
 */
export function upsertPendingQuestion(pending, callId, questions) {
    const list = pendingListOf(pending);
    const entry = { callId, questions, status: 'pending' };
    const index = list.findIndex((item) => item?.callId === callId);
    if (index < 0) return [...list, entry];
    const next = [...list];
    next[index] = entry;
    return next;
}

/**
 * 从 `tool/call` 事件的参数里读出**问题清单**。
 *
 * ★ 宿主把模型给的工具参数记成 **JSON 字符串**（`data.arguments`）；
 *   这里既认字符串（解析）也认已经解析好的对象（回放 / 测试）。
 * ★ 读不出来（不是 JSON / 没有 `questions` 数组）⇒ 返回 null
 *   —— 调用方据此**跳过这一条**（宁可少记，也不记一条坏数据）。
 *
 * @param {unknown} raw `data.arguments`。
 * @returns {any[]|null} 问题数组（**原样**，不重塑）；读不出来返回 null。
 */
export function pendingQuestionsOf(raw) {
    let args = raw;
    if (typeof args === 'string') {
        try {
            args = JSON.parse(args);
        } catch {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
            return null;
        }
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) return null;
    const questions = args.questions;
    if (!Array.isArray(questions)) return null;
    return questions;
}

/**
 * 从一条用户消息的 `content` 里读出**答复原文**。
 *
 * ★ `content` 是内容块数组（`[{type:'text', text:'…'}]`）；也认纯字符串。
 * ★ 读不出来（没有文本块）⇒ 返回 null —— 调用方记 `answer: null`，
 *   **但那条问题仍然算「已答」**（答复到了，只是读不出正文）。
 *
 * @param {unknown} content `user/message` 事件的 `data.content`。
 * @returns {string|null} 答复原文；读不出来返回 null。
 */
export function pendingAnswerOf(content) {
    const texts = [];
    if (typeof content === 'string') {
        texts.push(content);
    } else if (Array.isArray(content)) {
        for (const block of content) {
            if (typeof block === 'string') {
                texts.push(block);
                continue;
            }
            if (!block || typeof block !== 'object') continue;
            if (block.type === 'text' && typeof block.text === 'string') texts.push(block.text);
        }
    }
    if (texts.length === 0) return null;
    return texts.join('\n');
}

/**
 * 从问题清单里取**问题标题**（面板/摘要用）。
 *
 * ★ 取第一条有正文的那个问题的 `question`；没有正文就退到它的 `header`；
 *   再没有就是空串。**不取时间、不取顺序号** ⇒ 同一个状态永远算出同一个标题。
 *
 * @param {unknown} questions 问题数组。
 * @returns {string} 标题（可能是空串）。
 */
export function pendingTitleOf(questions) {
    if (!Array.isArray(questions)) return '';
    for (const one of questions) {
        if (!one || typeof one !== 'object') continue;
        if (typeof one.question === 'string' && one.question !== '') return one.question;
        if (typeof one.header === 'string' && one.header !== '') return one.header;
    }
    return '';
}

/**
 * 取一条待答问题里的**完整题目**（答题界面要靠它画题）。
 *
 * ★ **原样副本**：题目数组里每一题**一字不改、不裁剪、不改写、不补键**
 *   （`id` / `question` / `detail?` / `header?` / `options?` / `multiSelect?` 保持原样）。
 * ★ 原题没有 `detail` 就**没有** `detail`（不许凭空补 `detail: ''` 这类空键）。
 * ★ 没有题目数组 ⇒ 给空数组（不凭空造题）。
 *
 * @param {unknown} questions 一条待答问题里的 `questions`。
 * @returns {any[]} 题目数组的副本（逐字段与原来相同）。
 */
export function pendingQuestionsCopyOf(questions) {
    return Array.isArray(questions) ? questions.slice() : [];
}

/**
 * 算待答问题清单的**稳定摘要**（进 wire 视图用）。
 *
 * ★ 四样：`callId` / `status` / 标题 / **完整题目**（`questions`）——
 *   答题界面要靠 `questions` 才画得出题（问题原文、说明、选项、是否多选）。
 * ★ **一个字的时间都不带**（`at` / `ageText` 之类一律不许进摘要）：
 *   带派生时间的话每次读都不一样 ⇒ 客户端会一直重渲染。
 *
 * @param {unknown} pending 状态里的 `pending` 数组。
 * @returns {{pendingCount: number, pending: Array<{callId: string, status: string, title: string, questions: any[]}>}}
 */
export function pendingSummaryOf(pending) {
    const list = Array.isArray(pending) ? pending : [];
    return {
        pendingCount: list.length,
        pending: list.map((item) => ({
            callId: String(item?.callId ?? ''),
            status: String(item?.status ?? 'pending'),
            title: pendingTitleOf(item?.questions),
            questions: pendingQuestionsCopyOf(item?.questions),
        })),
    };
}

/**
 * ★★★ T43：待答问题的「结算」事件类型（用户在场 ⇒ 挂起的问题了结）。
 *
 * ★ 为什么要有这个事件：待答清单是**投影从会话事件派生**出来的（纯函数、零存储），
 *   所以「谁把它了结了」必须也落在**会话事件**上，投影才有办法看到。
 *   两条了结路径都写这个事件：
 *     ① **系统判定**：用户在正文里回了话，抽取模型认出「这句话回答的就是这条」
 *        ⇒ 直接标已答（不需要模型主动调工具）；
 *     ② **模型自己撤**：抽取模型判不出来（超时 / 看不懂）⇒ 注入提示，
 *        模型用 `ask` 的 `voidCallIds` 作废 ⇒ 投影从那次工具调用的参数里读到要作废的 id。
 *
 * @type {string}
 */
export const GOAL_PENDING_SETTLE_EVENT_TYPE = 'goal-contract/pending-settle';

/** 待答问题「已被正文答复」的状态（与卡片答复那条路径同一份）。 */
export const PENDING_STATUS_ANSWERED = 'answered';

/** 待答问题「已作废」的状态（用户在场但没答 / 模型自己撤了）。 */
export const PENDING_STATUS_VOIDED = 'voided';

/** 已经了结、不该再算「还在等用户」的状态（面板上的计数按这个口径）。 */
export const PENDING_SETTLED_STATUSES = Object.freeze([
    PENDING_STATUS_ANSWERED,
    PENDING_STATUS_VOIDED,
]);

/**
 * 结算一条待答问题（**纯函数**：不改原对象、匹配不到就原样返回）。
 *
 * ★ fail-open：调用 id 不在清单里 ⇒ **原样返回**（绝不凭空造一条）。
 *
 * @param {unknown} pending 状态里的 `pending` 数组。
 * @param {string} callId 那次提问的调用 id。
 * @param {{status?: string, answer?: string|null}} [options]
 *   `status`：`answered`（已答）或 `voided`（作废）；别的值一律当 `answered`。
 *   `answer`：答复原文（读不出来就是 null）。
 * @returns {any[]} 新的待答清单。
 */
export function settlePendingQuestion(pending, callId, { status = PENDING_STATUS_ANSWERED, answer = null } = {}) {
    const list = pendingListOf(pending);
    const id = String(callId ?? '');
    if (id === '') return list;
    const index = list.findIndex((item) => item?.callId === id);
    if (index < 0) return list;
    const normalized = String(status) === PENDING_STATUS_VOIDED ? PENDING_STATUS_VOIDED : PENDING_STATUS_ANSWERED;
    const next = [...list];
    next[index] = {
        ...next[index],
        status: normalized,
        answer: typeof answer === 'string' ? answer : null,
    };
    return next;
}

/**
 * 从一份持久化的会话事件列表里重放出「待答问题」清单（**纯函数**，fail-open）。
 *
 * ★ 用途（P6）：重启后旧会话还没被宿主加载时，`handle.stateOf(session)` 拿不到会话对象
 *   ⇒ 读不到投影状态。这时读持久化会话存储里的全部事件（sessionlog.js 的四级级联），
 *   用**同一份投影定义**（createGoalContractProjectionDefinition 的 init/apply）折一遍 ——
 *   挂起状态本来就在事件日志里（tool/call goal_ask），不是靠时间或重启猜的。
 * ★ 不按时间过期：所有事件都参与折叠，最早的问题只要没有 answered / voided 仍是 pending。
 * ★ 失败/token 形状不对 ⇒ 返回空数组（绝不抛）。
 *
 * @param {unknown} events 会话事件数组（持久化日志重放出来的）。
 * @param {string} [sessionId] 这个投影属于哪个会话。
 * @returns {any[]} 待答问题清单（callId / status / questions 原样）。
 */
export function pendingEntriesFromSessionEvents(events, sessionId = '') {
    const list = Array.isArray(events) ? events : [];
    if (list.length === 0) return [];
    try {
        const definition = createGoalContractProjectionDefinition();
        let state = definition.init({ sessionId: String(sessionId ?? '') }, 0);
        for (const event of list) {
            if (!event || typeof event !== 'object') continue;
            state = definition.apply(state, event);
        }
        return pendingListOf(state?.pending).map((item) => (
            item && typeof item === 'object' ? { ...item } : item
        ));
    } catch {
     // degrade: 事件形状坏 / 折叠抛错 ⇒ 空数组（降级，绝不抛）
        return [];
    }
}

/**
 * 从工具调用的参数里读出「要作废哪些提问」（**纯函数**）。
 *
 * ★ 模型自己撤那条问题的入口：`ask({ voidCallIds: ['call-1'] })`。
 *   参数既认 JSON 字符串（宿主记下来的形状）也认已经解析好的对象。
 *
 * @param {unknown} raw `data.arguments`。
 * @returns {string[]} 要作废的调用 id（去重、保序；读不出来给空数组）。
 */
export function pendingVoidCallIdsOf(raw) {
    let args = raw;
    if (typeof args === 'string') {
        try {
            args = JSON.parse(args);
        } catch {
     // degrade: 读不到 ⇒ 这一格退成空数组（降级）
            return [];
        }
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) return [];
    const list = args.voidCallIds;
    if (!Array.isArray(list)) return [];
    const out = [];
    for (const one of list) {
        const id = String(one ?? '').trim();
        if (id === '' || out.includes(id)) continue;
        out.push(id);
    }
    return out;
}

/**
 * 取一条待答问题里的**题目清单**（提示词 / 通知都用它，**纯函数**）。
 *
 * @param {any} entry 待答清单里的一条（`{callId, questions}`）。
 * @returns {Array<{index: number, id: string, question: string, detail: string}>}
 */
export function pendingEntryQuestionLines(entry) {
    const questions = Array.isArray(entry?.questions) ? entry.questions : [];
    const lines = [];
    let index = 0;
    for (const one of questions) {
        index += 1;
        if (!one || typeof one !== 'object') continue;
        const question = typeof one.question === 'string' ? one.question.trim() : '';
        const detail = typeof one.detail === 'string' ? one.detail.trim() : '';
        if (question === '' && detail === '') continue;
        lines.push({
            index,
            id: String(one.id ?? '').trim(),
            question,
            detail,
        });
    }
    return lines;
}

/**
 * 抽取模型的系统提示（判「用户这句话是不是在回答某条待答问题」）。
 *
 * ★ 只说判据、不给答案；输出格式写死成一个 JSON 对象（好解析、好兜底）。
 *
 * @type {string}
 */
export const PENDING_JUDGE_SYSTEM_PROMPT = [
    '你是「待答问题是否已被正文答复」判定器。你只回答一件事：',
    '用户刚刚说的这句话，是不是在回答下面列出的某一条待答问题。',
    '',
    '判据（逐条对，不要泛化）：',
    '① 用户这句话给出了那条问题的答案（选了某个选项、做了决定、给了指示）⇒ answered；',
    '② 用户这句话跟那条问题无关（在说别的事 / 只是打招呼）⇒ not_answered；',
    '③ 你拿不准 ⇒ unclear（**拿不准就给 unclear，不要瞎猜**）。',
    '',
    '输出格式：**只**输出一个 JSON 对象，不要解释、不要加别的字：',
    '{"answers":[{"callId":"<提问的调用 id>","verdict":"answered|not_answered|unclear"}]}',
    '★ 待答问题有几个就写几个，不许漏、不许编调用 id。',
].join('\n');

/**
 * 造抽取模型那一问的正文（**纯函数**：好测、好复查）。
 *
 * @param {{pending?: any[], userText?: string}} input
 *   `pending`：待答清单（只取还没了结的那些）。
 *   `userText`：用户这一轮说的原话。
 * @returns {string}
 */
export function buildPendingJudgePrompt({ pending = [], userText = '' } = {}) {
    const list = pendingListOf(pending);
    const lines = [];
    let index = 0;
    for (const entry of list) {
        const callId = String(entry?.callId ?? '');
        if (callId === '') continue;
        index += 1;
        lines.push(`【待答问题 ${index}】调用 id：${callId}`);
        const questions = pendingEntryQuestionLines(entry);
        if (questions.length === 0) {
            lines.push('  （这次提问没有可显示的题目正文）');
        }
        for (const one of questions) {
            lines.push(`  ${one.index}. ${one.question}`);
            if (one.detail !== '') lines.push(`     说明：${one.detail}`);
        }
        lines.push('');
    }
    lines.push('【用户刚刚说的话】');
    const text = String(userText ?? '').trim();
    lines.push(text === '' ? '（用户这句话没有文字内容）' : text);
    lines.push('');
    lines.push('★ 现在只输出那个 JSON 对象。');
    return lines.join('\n');
}

/**
 * 解析抽取模型的判定（**纯函数**：解析不出来就如实说解析不出来）。
 *
 * ★ fail-open：解析失败 ⇒ `ok:false` ⇒ 调用方**一条都不撤**，只走 B 兜底（注入提示）。
 * ★ 模型编出来的调用 id **不认**（只认清单里真有的那些）。
 *
 * @param {unknown} text 模型回的原文。
 * @param {string[]} [allowedCallIds] 清单里真有的调用 id。
 * @returns {{ok: boolean, verdicts: Array<{callId: string, verdict: string}>, reason: string}}
 */
export function parsePendingJudgeVerdict(text, allowedCallIds = []) {
    const allowed = new Set(
        (Array.isArray(allowedCallIds) ? allowedCallIds : [])
            .map((one) => String(one ?? '').trim())
            .filter((one) => one !== ''),
    );
    const raw = String(text ?? '');
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start < 0 || end <= start) return { ok: false, verdicts: [], reason: 'no-json' };
    let parsed = null;
    try {
        parsed = JSON.parse(raw.slice(start, end + 1));
    } catch {
        return { ok: false, verdicts: [], reason: 'bad-json' };
    }
    const list = Array.isArray(parsed?.answers) ? parsed.answers : (Array.isArray(parsed) ? parsed : []);
    if (list.length === 0) return { ok: false, verdicts: [], reason: 'empty' };
    const verdicts = [];
    for (const one of list) {
        const callId = String(one?.callId ?? '').trim();
        if (callId === '') continue;
        if (allowed.size > 0 && !allowed.has(callId)) continue;
        const verdict = String(one?.verdict ?? '').trim().toLowerCase();
        if (verdict !== 'answered' && verdict !== 'not_answered' && verdict !== 'unclear') continue;
        verdicts.push({ callId, verdict });
    }
    if (verdicts.length === 0) return { ok: false, verdicts: [], reason: 'no-verdict' };
    return { ok: true, verdicts, reason: '' };
}

/**
 * 造「这几条已经被用户在正文里回答了」的告知文案（**纯函数**）。
 *
 * ★ A 路用：判出来 ⇒ 直接标已答 + 告诉模型别再问。
 *
 * @param {{settled?: any[], userText?: string}} input
 *   `settled`：被判成「已答」的待答条目。
 *   `userText`：用户这一轮说的原话。
 * @returns {string}
 */
export function buildPendingAnsweredNotice({ settled = [], userText = '' } = {}) {
    const list = Array.isArray(settled) ? settled : [];
    const lines = [];
    lines.push('【用户已在正文里回答了你之前挂起的问题】下面是原问题与用户的答复（不要再问这几条）：');
    lines.push('');
    let index = 0;
    for (const entry of list) {
        index += 1;
        const callId = String(entry?.callId ?? '');
        lines.push(`${index}. 原问题（调用 id：${callId}）：`);
        const questions = pendingEntryQuestionLines(entry);
        if (questions.length === 0) {
            lines.push('   （这次提问没有可显示的题目正文）');
        }
        for (const one of questions) {
            lines.push(`   ${one.index}. ${one.question}`);
        }
        lines.push('');
    }
    const text = String(userText ?? '').trim();
    lines.push(`用户的原话：${text === '' ? '（这句话没有文字内容）' : text}`);
    lines.push('');
    lines.push('★ 这几条已经了结（待答清单里不再挂着），**不要再问一遍**；按用户的答复继续做。');
    return lines.join('\n');
}

/**
 * 造「用户在场，但你挂起的问题还没了结」的兜底提示（**纯函数**）。
 *
 * ★ B 路用：抽取模型判不出来（超时 / 看不懂）⇒ **不撤任何一条**（fail-open），
 *   只把选择权交回模型：它要么用 `ask` 的 `voidCallIds` 作废，要么继续等。
 *
 * @param {{entries?: any[], userText?: string, reason?: string}} input
 *   `entries`：还没了结的待答条目。
 *   `userText`：用户这一轮说的原话。
 *   `reason`：为什么没判出来（中文，给模型看）。
 * @returns {string}
 */
export function buildPendingVoidPromptNotice({ entries = [], userText = '', reason = '' } = {}) {
    const list = Array.isArray(entries) ? entries : [];
    const lines = [];
    lines.push('【用户在场，但你之前挂起的问题还没了结】');
    const why = String(reason ?? '').trim();
    if (why !== '') lines.push(`（系统这一轮没能在正文里认出答复：${why}）`);
    lines.push('用户刚才说的话：');
    const text = String(userText ?? '').trim();
    lines.push(text === '' ? '（这句话没有文字内容）' : text);
    lines.push('');
    lines.push('你之前挂起的问题：');
    let index = 0;
    for (const entry of list) {
        index += 1;
        const callId = String(entry?.callId ?? '');
        lines.push(`${index}. 原问题（调用 id：${callId}）：`);
        const questions = pendingEntryQuestionLines(entry);
        if (questions.length === 0) {
            lines.push('   （这次提问没有可显示的题目正文）');
        }
        for (const one of questions) {
            lines.push(`   ${one.index}. ${one.question}`);
        }
        lines.push('');
    }
    lines.push('★ 如果用户这句话其实已经回答了其中某一条 ⇒ 调 goal_ask（action:"void"，带 voidCallIds: ["<调用 id>"]）把它作废，');
    lines.push('  作废之后**不要再问它**；如果用户确实还没答 ⇒ 保持原样继续等（用户可能晚点才回）。');
    return lines.join('\n');
}

/**
 * 造「用户可能离开了」的提醒文案（**纯函数**）。
 *
 * ★ ① 用：提问后 1 轮没回（**只算自动续跑轮**）⇒ 判用户离开了 ⇒ 才注入这一段。
 *
 * ★★★ task-165（用户 2026-12-06 拍板，同 task-161 那道门槛）：**标题行**也分两种措辞 ——
 *   连续 ≥ {@link ABSENCE_WORDING_MIN_ROUNDS} 轮 ⇒ 标题**原文一字不动**「【用户可能已经离开了】」；
 *   其余时候（0/1 轮）⇒ 换成**不假设缺席**的说法「【这些提问还没等到回答】」。
 *   ★ **只改措辞**：注入时机（1 轮没回就注入）、判据 / 闸一个都没动
 *     （那是 T43 陪伴逻辑的判据，只有用户本人能改）。
 *
 * @param {{entries?: any[], rounds?: number}} input
 *   `entries`：还没了结的待答条目。
 *   `rounds`：已经过去几轮没人回。
 * @returns {string}
 */
export function buildPendingAbsenceNotice({ entries = [], rounds = 1 } = {}) {
    const list = Array.isArray(entries) ? entries : [];
    const count = Number.isFinite(Number(rounds)) && Number(rounds) > 0 ? Math.floor(Number(rounds)) : 1;
    // ★★★ task-165（用户 2026-12-06 拍板，同 task-161 那道门槛）：**标题行也**按
    //   「挂起的问题已经连续几轮没有等到用户回答」分两种措辞 ——
    //   - 连续 ≥ ABSENCE_WORDING_MIN_ROUNDS 轮 ⇒ 标题**原文一字不动**：「【用户可能已经离开了】」；
    //   - 其余时候（0/1 轮）⇒ 换成**不假设缺席**的说法：「【这些提问还没等到回答】」。
    //   ★ **只改措辞**：注入时机（1 轮没回就注入）、判据 / 闸一个都没动
    //     （那是 T43 陪伴逻辑的判据，只有用户本人能改）。
    //   ★ 门槛与下面结尾两行**共用同一个常量**（单一真相在 src/rules.js，不另造第二个门槛）。
    const absenceWording = count >= ABSENCE_WORDING_MIN_ROUNDS;
    const title = absenceWording ? '【用户可能已经离开了】' : '【这些提问还没等到回答】';
    const lines = [];
    lines.push(`${title}你已经问了 ${count} 轮，user 还没有回话（待答清单里还有这些）：`);
    let index = 0;
    for (const entry of list) {
        index += 1;
        const callId = String(entry?.callId ?? '');
        lines.push(`${index}. 原问题（调用 id：${callId}）：`);
        const questions = pendingEntryQuestionLines(entry);
        if (questions.length === 0) {
            lines.push('   （这次提问没有可显示的题目正文）');
        }
        for (const one of questions) {
            lines.push(`   ${one.index}. ${one.question}`);
        }
        lines.push('');
    }
    // ★★★ 结尾两行按「已经连续几轮没等到用户回答」分两种措辞（用户 2026-12-06 拍板：
    //   「最好了问了 2 轮我都没回答才说我不在场」）——
    //   连续 ≥ ABSENCE_WORDING_MIN_ROUNDS 轮 ⇒ 才允许说「用户不在场」；
    //   其余时候（0/1 轮）⇒ 用**不假设缺席**的说法（挂起来 ⇒ 问完可以继续做别的，用户回来再答）。
    if (absenceWording) {
        lines.push('★ 用户不在场时**别在正文里干问**（他看不到，下一轮你只会原样再问一遍，白烧 token）。');
        lines.push('★ 继续做**不需要他拍板**的那些事；真需要他拍板的，留在待答清单里等他回来。');
    } else {
        lines.push('★ 需要用户拍板就用 goal_ask（action:"ask"）挂起来，问完可以继续做别的，用户回来再答；别在正文里干问。');
        lines.push('★ 继续做**不需要他拍板**的那些事；真需要他拍板的，留在待答清单里，他答了再往下走。');
    }
    return lines.join('\n');
}

/**
 * 读状态里的「刷新信号」计数（老状态没有这个字段 ⇒ 0）。
 *
 * @param {unknown} state 投影状态。
 * @returns {number} 计数（≥ 0 的整数）。
 */
export function refreshSeqOf(state) {
    if (!state || typeof state !== 'object') return 0;
    const value = state.refreshSeq;
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

/**
 * 读状态里「已经发起、还没回来的 goal 工具调用」的 callId 清单。
 *
 * @param {unknown} state 投影状态。
 * @returns {string[]} callId 清单（永远给回一个数组）。
 */
export function goalCallIdsOf(state) {
    if (!state || typeof state !== 'object') return [];
    const list = state.goalCallIds;
    if (!Array.isArray(list)) return [];
    return list.filter((one) => typeof one === 'string' && one !== '');
}

/**
 * 把「刷新计数」加 1（**新状态**）。
 *
 * @param {any} state 投影状态。
 * @returns {any} 新状态（`refreshSeq` + 1）。
 */
function bumpRefreshSeq(state) {
    return { ...state, refreshSeq: refreshSeqOf(state) + 1 };
}

/**
 * 从 `tool/result` 事件里读出**这次调用是谁**（callId）。
 *
 * ★★ 为什么 `tool/result` 读不出**工具名**（2026-12-06 实测宿主源码，不是猜的）：
 *   - 宿主 `dsh-session/src/types.ts:383-393`：`'tool/result'` 的 data 只有
 *     `{ turn, step, message, error?, meta? }` —— **既没有 `name` 也没有 `callId`**；
 *   - 宿主 `dsh-llm/src/message.ts:173-180`：`ToolResultMessage` 只有
 *     `{ role, source, toolCallId, isError? }` —— 也**没有工具名**。
 *   ⇒ 工具名只在**配对的那条** `tool/call` 上（宿主 `types.ts:369`：
 *     `{ turn, step, callId, name, arguments }`）。
 *   ⇒ 本投影的办法：**在 `tool/call` 时先把 callId 记住**，到 `tool/result` 时对回去。
 *     宿主自己就是这么配对的（`dsh-session/src/index.ts:377-385`：
 *     `message.toolCallId` 必须等于 `message.source.callId`，否则宿主当场抛错），
 *     而 `types.ts:366-368` 的注释写明「`callId` pairs the call with its `tool/result`」。
 *
 * @param {any} data `tool/result` 事件的 data。
 * @returns {string} callId（读不到 ⇒ 空串）。
 */
function toolResultCallIdOf(data) {
    const message = data && typeof data === 'object' ? data.message : null;
    if (!message || typeof message !== 'object') return '';
    const source = message.source;
    if (source && typeof source === 'object' && source.kind === 'tool' && typeof source.callId === 'string') {
        return source.callId;
    }
    return typeof message.toolCallId === 'string' ? message.toolCallId : '';
}

/**
 * 记住「这次 `tool/call` 调的是 goal 工具」（**只记 callId，不刷新**）。
 *
 * ★ 不是 goal 工具 ⇒ **原样返回同一个 state 引用**（官方硬要求：零下游开销）。
 *
 * @param {any} state 投影状态。
 * @param {string} toolName 工具名。
 * @param {string} callId 调用 id。
 * @returns {any} 新状态，或**同一个引用**。
 */
function rememberGoalCall(state, toolName, callId) {
    if (!isGoalRefreshToolName(toolName)) return state;
    if (callId === '') return state;
    const ids = goalCallIdsOf(state);
    if (ids.includes(callId)) return state;
    return { ...state, goalCallIds: [...ids, callId] };
}

/**
 * 读状态里「已经刷到哪条可见数据了」（**没有 ⇒ 0**）。
 *
 * @param {unknown} state 投影状态。
 * @returns {number}
 */
export function visibleAtOf(state) {
    if (!state || typeof state !== 'object') return 0;
    const value = Number(state.visibleAt);
    return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * 造 goalContract 投影的定义（**纯函数**，不碰宿主 —— 好测）。
 *
 * @param {{z?: any, lastVisibleAtOf?: (sessionId: string) => number}} [options]
 *   `z`：zod 构造器（不给就用模块加载时解析好的那一份）。
 *   `lastVisibleAtOf`：取「这个会话最近一条**可见**账本条目的时刻」的函数
 *   （同步；不给就当永远是 0 ⇒ `turn/end` 永远不刷新 —— 单元测试与老接线都安全）。
 * @returns {any} 投影定义。
 */
export function createGoalContractProjectionDefinition({ z = zod, lastVisibleAtOf = () => 0 } = {}) {
    const { stateSchema, viewSchema } = buildProjectionSchemas(z);
    /**
     * ★★★ T1/t14（B3）：读「这个会话最近一条**可见**账本条目的时刻」。
     *
     * ★★ **三态**（t13 复审 high：`value <= 0` 当「读不到」是把「已知 0」当成了「未知」）：
     *   · `null` / `undefined` / 非数（含 NaN）⇒ **未知** ⇒ 调用方 fail-open（多刷一次）；
     *   · `0` ⇒ **已知**（这个会话还没有任何可见条目）⇒ 照常与 `visibleAt` 比较；
     *   · `> 0` ⇒ 已知水位。
     *
     * ★ 为什么必须分开（真机症状）：重启后内存里的水位表是空的、reader 返回 0，
     *   旧实现把它当「读不到」⇒ **每轮 `turn/end` 都 bump** ⇒ 面板每轮都重取一遍 5MB
     *   状态（正是「可见数据真的变了才刷新」要治的病）。分开之后：
     *   重启后水位 `visibleAt` 非 0 而 reader 给 0 ⇒ **只补刷一次**就静默；
     *   等第一次可见写入（reader 给 > 0）⇒ 再刷一次 —— 两下就收敛。
     *
     * @param {any} state 投影状态。
     * @returns {{at: number|null, known: boolean, degraded: boolean}} 可见水位。
     */
    const readVisibleAt = (state) => {
        try {
            const sessionId = String(state?.sessionId ?? '');
            // ★★ W1：没有会话 id ⇒ 问不了账本 ⇒ **未知**（不许当成「没变化」）。
            if (sessionId === '') return { at: null, known: false, degraded: true };
            const raw = lastVisibleAtOf(sessionId);
            // ★★ B3：只有**真的没给**（null/undefined）才算未知。
            if (raw === null || raw === undefined) return { at: null, known: false, degraded: true };
            const value = Number(raw);
            if (!Number.isFinite(value)) return { at: null, known: false, degraded: true };
            // ★★ B3：0 是**已知**（还没有可见条目），不是「读不到」。
            return { at: value, known: true, degraded: false };
        } catch {
            // ★★ W2：reader 抛错 ⇒ **未知** ⇒ 明确表态 degraded（fail-open：多刷一次）。
            return { at: null, known: false, degraded: true };
        }
    };
    /**
     * ★★★ T1：「**面板可见数据真的变了才刷新**」。
     *
     * ★ 判据：`lastVisibleAtOf(sessionId) !== state.visibleAt`
     *   —— 账本里**用户看得见的东西**真的多了一条 / 变了一次 ⇒ 才 bump `refreshSeq`；
     *   相等 ⇒ **原样返回同一个 state 引用**（官方硬要求：零下游开销）。
     * ★ 水位**倒退**也算变了（换了会话 / 账本被重写）——
     *   否则新读数永远「不大于」旧水位 ⇒ 面板再也不刷。
     * ★★ **fail-open（W1/W2）**：水位**未知** ⇒ 一律 bump，并把 `visibleAt` 归零
     *   ——「多刷一次」是安全的方向；「静默不刷」不是。
     *   ★★ 但「已知 0」**不走这条路**（B3）：0 就按 0 比 —— 否则每轮都多刷一次。
     *
     * @param {any} state 投影状态。
     * @returns {any} 新状态，或**同一个引用**。
     */
    const refreshIfVisibleChanged = (state) => {
        const probe = readVisibleAt(state);
        // ★★ W1/W2：水位未知 ⇒ **多刷一次**（并归零水位，让下一次真读数能触发刷新）。
        if (probe.known !== true) {
            return { ...state, visibleAt: 0, refreshSeq: refreshSeqOf(state) + 1 };
        }
        // 没变（水位完全相同）⇒ 同一个引用（零下游开销）。
        if (probe.at === visibleAtOf(state)) return state;
        return { ...state, visibleAt: probe.at, refreshSeq: refreshSeqOf(state) + 1 };
    };
    /**
     * 视图缓存（**只为引用稳定**，内容不变就不重建对象）。
     * ★ 宿主按「视图引用变了没有」决定要不要重推 —— 每次都新建对象会被当成一直变了。
     */
    let lastPayloadRef = null;
    let lastPendingRef = null;
    let lastRefreshSeqRef = null;
    let lastViewValue = null;
    return {
        key: GOAL_CONTRACT_PROJECTION_KEY,
        stateSchema,
        stateVersion: GOAL_CONTRACT_STATE_VERSION,
        // 空日志的初始状态：还没有任何 `goal-contract/state` 事件 ⇒ payload 为 null；
        // 也没有任何提问 ⇒ 待答问题清单是空的。
        // ★ `refreshSeq` = 面板刷新信号计数（宿主已知事件一命中就 +1）；
        //   `goalCallIds` = 已经发起、还没回来的 goal 工具 callId（配对表）。
        // ★ T1：`sessionId` = 这个投影属于哪个会话（可见水位要按会话问账本）；
        //   `visibleAt` = 已经刷到哪条可见数据了（0 = 还没刷过）。
        init: (header, _inheritedEventCount) => ({
            payload: null,
            pending: [],
            refreshSeq: 0,
            goalCallIds: [],
            sessionId: String(header?.id ?? header?.sessionId ?? ''),
            visibleAt: 0,
        }),
        /**
         * 折叠一条会话事件。
         *
         * ★ **不关心的事件必须返回同一个 state 引用**（官方 README 的硬要求）：
         *   引用没变 ⇒ 宿主判定「零下游开销」（不重发、不重算视图）。
         *   所以这里**一个字段都不新建**，直接 `return state`。
         *
         * ★ 本插件认**九件事**（其余事件一律原样返回）：
         *   ① `goal-contract/state`     —— **历史**事件（老日志兼容，**不再依赖它**）
         *                                   ⇒ 更新 payload（pending 原样留着）。
         *   ② `tool/call`               —— 发起提问（`ask`）⇒ 记一条待答问题；
         *                                   其它 goal 工具 ⇒ **只记住 callId**（给 ③ 配对）。
         *   ③ `tool/result`             —— goal 工具跑完了 ⇒ **刷新信号 +1**。
         *   ④ PTC 子调用（`ask`）  —— 同样算发起提问（id 用 `subCallId`）**并刷新**。
         *   ⑤ `user/message`（`goal-question-reply`） —— 用户答复 ⇒ 那条标成已答**并刷新**。
         *   ⑥ `goal/change`             —— 宿主原生目标变更 ⇒ **刷新**。
         *   ⑦ `turn/end`                —— 每轮结束兜底（插件后台记账在这一轮落定）
         *                                   ⇒ **面板可见数据真的变了才刷新**（T1）。
         *   ⑧ `goal-contract/pending-settle` —— **历史**事件（老日志兼容）⇒ 那条标成已答/作废。
         *
         * ★ 刷新信号是**计数**（`refreshSeq`），不是布尔：面板只要看见数字变了
         *   就去重取状态（视图引用变了 ⇒ 宿主才会把新视图推下去）。
         */
        apply: (state, event) => {
            if (!event || typeof event !== 'object') return state;
            const type = event.type;
            // ① 自己写的完整状态（**历史**事件，老日志兼容；**不再依赖它**）：
            //   照旧更新 payload（**pending 原样保留**）。
            if (type === GOAL_CONTRACT_STATE_EVENT_TYPE) {
                return { ...state, payload: event.data ?? null };
            }
            // ② 发起提问：自己那只 `ask` 工具被调用。
            if (type === 'tool/call') {
                const data = event.data;
                if (!data || typeof data !== 'object') return state;
                const toolName = String(data.name ?? '');
                const callId = String(data.callId ?? '');
                // ★★ 记住「这次调的是 goal 工具」—— `tool/result` 事件本身**不带工具名**
                //   （见 {@link toolResultCallIdOf} 里抄的宿主源码行号），
                //   只能靠 callId 跟它配对。★ 不是 goal 工具 ⇒ 原样返回**同一个引用**。
                const base = rememberGoalCall(state, toolName, callId);
                if (toolName !== GOAL_ASK_TOOL_NAME) return base;
                if (callId === '') return base;
                // ★★ T43：这次调用也可能带了 `voidCallIds` —— 模型自己作废挂起的问题
                //   （抽取模型判不出来时，注入的提示让模型走这条路）。
                //   作废与提问可以同一次调用里一起给。
                const voidCallIds = pendingVoidCallIdsOf(data.arguments);
                let pending = base.pending;
                if (voidCallIds.length > 0) {
                    for (const one of voidCallIds) {
                        pending = settlePendingQuestion(pending, one, { status: PENDING_STATUS_VOIDED });
                    }
                }
                const questions = pendingQuestionsOf(data.arguments);
                // ★ 参数读不出来 ⇒ **不记**（宁可少一条，也不记一条坏数据）。
                if (questions === null) {
                    if (pending === base.pending) return base;
                    return { ...base, pending };
                }
                return { ...base, pending: upsertPendingQuestion(pending, callId, questions) };
            }
            // ②' ★ `tool/result`：这次调用**跑完了** ⇒ **该刷新了**。
            //   ★ 这条事件**没有工具名** ⇒ 靠 ② 记下的 callId 配对（宿主就是这么配的：
            //     `dsh-session/src/index.ts:383-385` —— `message.toolCallId` 必须等于
            //     `message.source.callId`）。配不上 ⇒ 原样返回**同一个引用**。
            if (type === 'tool/result') {
                const data = event.data;
                if (!data || typeof data !== 'object') return state;
                const callId = toolResultCallIdOf(data);
                if (callId === '') return state;
                const ids = goalCallIdsOf(state);
                if (!ids.includes(callId)) return state;
                return {
                    ...state,
                    goalCallIds: ids.filter((one) => one !== callId),
                    refreshSeq: refreshSeqOf(state) + 1,
                };
            }
            // ③ PTC 子调用**发起**：同样是提问，id 用 `subCallId`（客户端那边也是这个 id）。
            if (type === 'tool/ptc-dispatch-start') {
                const data = event.data;
                if (!data || typeof data !== 'object') return state;
                const toolName = String(data.name ?? '');
                if (toolName !== GOAL_ASK_TOOL_NAME) {
                    // ★ 不是提问的 goal 工具子调用 ⇒ 只是「该刷新了」。
                    if (!isGoalRefreshToolName(toolName)) return state;
                    return bumpRefreshSeq(state);
                }
                // ★ `ask` 子调用 ⇒ 既刷新，又记一条待答问题。
                const bumped = bumpRefreshSeq(state);
                const callId = String(data.subCallId ?? '');
                if (callId === '') return bumped;
                // ★★ task-127：子代理发起的**作废**也要认（与上面 `tool/call` 分支同一套）。
                //   以前这里**只**读 questions、不读 voidCallIds ⇒ 子代理撤掉的那条
                //   在投影里永远还是「待答」⇒ 浮窗里那条残留怎么都不消失。
                const voidCallIds = pendingVoidCallIdsOf(data.arguments);
                let pending = bumped.pending;
                if (voidCallIds.length > 0) {
                    for (const one of voidCallIds) {
                        pending = settlePendingQuestion(pending, one, { status: PENDING_STATUS_VOIDED });
                    }
                }
                const questions = pendingQuestionsOf(data.arguments);
                if (questions === null) {
                    // ★ 参数读不出问题 ⇒ 只把**作废**那条落下（没有就原样返回）。
                    if (pending === bumped.pending) return bumped;
                    return { ...bumped, pending };
                }
                return { ...bumped, pending: upsertPendingQuestion(pending, callId, questions) };
            }
            // ③' PTC 子调用**返回**：用户**还没答复** ⇒ 那条**仍然算 pending**。
            //   ★ 若连 start 都没见过（检查点恢复后只重放了 dispatch）⇒ 用这条事件里的
            //     arguments 补记一条（官方 userQuestions 投影也是从 dispatch 读参数）。
            if (type === 'tool/ptc-dispatch') {
                const data = event.data;
                if (!data || typeof data !== 'object') return state;
                const toolName = String(data.name ?? '');
                if (toolName !== GOAL_ASK_TOOL_NAME) {
                    if (!isGoalRefreshToolName(toolName)) return state;
                    return bumpRefreshSeq(state);
                }
                // ★ `ask` 子调用返回 ⇒ 刷新 + 补记待答问题。
                const bumped = bumpRefreshSeq(state);
                const callId = String(data.subCallId ?? '');
                if (callId === '') return bumped;
                if (pendingListOf(bumped.pending).some((item) => item?.callId === callId)) return bumped;
                const questions = pendingQuestionsOf(data.arguments);
                if (questions === null) return bumped;
                return { ...bumped, pending: upsertPendingQuestion(bumped.pending, callId, questions) };
            }
            // ④ 用户答复：来源标记是**本插件自己**的那一份。
            if (type === 'user/message') {
                const data = event.data;
                const source = data && typeof data === 'object' ? data.source : null;
                if (!source || typeof source !== 'object') return state;
                if (source.kind !== GOAL_QUESTION_REPLY_KIND) return state;
                // ★ 用户答复了 ⇒ **该刷新了**（哪怕下面匹配不到待答问题，也要刷）。
                const bumped = bumpRefreshSeq(state);
                const callId = String(source.callId ?? '');
                if (callId === '') return bumped;
                const list = pendingListOf(bumped.pending);
                // 匹配不到任何一条 ⇒ 原样返回（别凭空造一条）。
                if (!list.some((item) => item?.callId === callId)) return bumped;
                const answer = pendingAnswerOf(data.content);
                return {
                    ...bumped,
                    pending: list.map((item) => (
                        item?.callId === callId ? { ...item, status: 'answered', answer } : item
                    )),
                };
            }
            // ⑤ ★ `goal/change`：宿主原生目标变更 ⇒ **该刷新了**。
            if (type === 'goal/change') return bumpRefreshSeq(state);
            // ⑥ ★★ T1：`turn/end`：**面板可见数据真的变了才刷新**。
            //   ★ 原来这里是**无条件** `bumpRefreshSeq` ⇒ 每轮都刷一遍面板
            //     （真机：绝大多数轮次面板上一个字都没变 ⇒ 白刷、白重取 5MB 状态）。
            //   ★ 现在按**可见水位**判：`lastVisibleAtOf(sessionId)` 与 `state.visibleAt` 比
            //     ⇒ 变了 / 倒退（可见At 推进 + 刷新信号 +1）；没变 ⇒ **同一个 state 引用**
            //     （零下游开销）。
            //   ★★ **fail-open（W1/W2）**：水位读不到（无 sessionId / reader 抛错）⇒
            //     **多刷一次**（旧实现当 0 ⇒ 恒不刷 ⇒ 面板自动刷新静默停掉）。
            if (type === 'turn/end') return refreshIfVisibleChanged(state);
            // ⑦ ★★★ T43：**系统判定**用户在场 → 那条待答问题了结（正文答复被认出）。
            //   事件由服务端写（src/index.js 的陪伴逻辑）：正文里用户回了话，
            //   抽取模型认出「这句话回答的就是这条」⇒ 直接标已答（不需要模型主动调工具）。
            //   ★ **历史**事件（那条自定义事件已经停写）—— 保留是为了老日志还能读。
            if (type === GOAL_PENDING_SETTLE_EVENT_TYPE) {
                const data = event.data;
                if (!data || typeof data !== 'object') return state;
                const callId = String(data.callId ?? '');
                if (callId === '') return state;
                const list = pendingListOf(state.pending);
                // 匹配不到任何一条 ⇒ 原样返回（别凭空造一条）。
                if (!list.some((item) => item?.callId === callId)) return state;
                const status = String(data.status ?? PENDING_STATUS_ANSWERED) === PENDING_STATUS_VOIDED
                    ? PENDING_STATUS_VOIDED
                    : PENDING_STATUS_ANSWERED;
                const answer = typeof data.answer === 'string' ? data.answer : null;
                return {
                    ...state,
                    pending: settlePendingQuestion(list, callId, { status, answer }),
                };
            }
            // ⑧ 其余一切事件：原样返回**同一个引用**。
            return state;
        },
        // 客户端视图：payload 本身就是完整状态（顶层字段一个字不改），
        // **再挂上**两样东西：
        //   ① `refreshSeq` —— **刷新信号**（面板看见它变了就去重取状态）；
        //   ② 待答问题的稳定摘要（pendingCount + 每条的 callId/status/标题）。
        // ★ 视图形状：payload 的字段（`revision` / `contract` / `entries`）**原样保留**，
        //   `refreshSeq` 是**新增**字段（与现有字段并存）。
        wire: {
            viewSchema,
            view: (state) => {
                const payload = state && typeof state === 'object' ? state.payload ?? null : null;
                const list = pendingListOf(state && typeof state === 'object' ? state.pending : null);
                const refreshSeq = refreshSeqOf(state);
                // ★ 视图缓存（**只为引用稳定**，内容不变就不重建对象）：
                //   宿主按「视图引用变了没有」决定要不要重推。
                //   ★ `refreshSeq` 也在缓存键里 —— 它变了 ⇒ 视图引用变了 ⇒
                //   宿主才会把新视图推给客户端（这正是刷新信号要的效果）。
                if (payload === lastPayloadRef && list === lastPendingRef && refreshSeq === lastRefreshSeqRef) {
                    return lastViewValue;
                }
                const base = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
                const view = list.length === 0
                    ? { ...base, refreshSeq }
                    : { ...base, ...pendingSummaryOf(list), refreshSeq };
                lastPayloadRef = payload;
                lastPendingRef = list;
                lastRefreshSeqRef = refreshSeq;
                lastViewValue = view;
                return view;
            },
        },
    };
}

/**
 * 读一个投影句柄的**形状**（**只读**，不改任何行为）。
 *
 * @param {any} handle 宿主给的句柄。
 * @returns {object} 形状读数。
 */
function projProbeHandleShape(handle) {
    const shape = {
        handleIsNull: handle === null || handle === undefined,
        handleType: typeof handle,
        handleCtor: '',
        handleStateOfIsFunction: typeof handle?.stateOf === 'function',
        handleReaderForIsFunction: typeof handle?.readerFor === 'function',
        handleDisposeIsFunction: typeof handle?.dispose === 'function',
        handleKeys: [],
    };
    try {
        shape.handleCtor = handle && typeof handle === 'object'
            ? String(handle.constructor?.name ?? '')
            : '';
    } catch {
     // degrade: 探针失败不影响功能。
        // 探针失败不影响功能。
    }
    try {
        shape.handleKeys = handle && typeof handle === 'object' ? Object.keys(handle) : [];
    } catch {
     // degrade: 探针失败不影响功能。
        // 探针失败不影响功能。
    }
    return shape;
}

/**
 * ★★ t31：按**官方 Cordis 口径**取 `sessionProjections` 注册表（**绝不抛**）。
 *
 * ★ 为什么不能直接写 `ctx.sessionProjections`：
 *   宿主只在**声明了这个依赖**的 fiber 上才允许读那个属性。
 *   没声明就读 ⇒ 宿主抛
 *   `cannot get property "sessionProjections" without inject`
 *   —— 真机探针读数里的 `catchError` 就是这一句（`src/projection.js` 原第 680 行）。
 *
 * ★ 官方文档原文（`@deepseek-ai/dsh-session-projection` README）：
 *   > Optional contributors may register under `ctx.inject(['sessionProjections'], …)`.
 *   > Carriers use `ctx.get('sessionProjections')` and omit their block or frames
 *     when the registry is absent.
 *   ⇒ 两条官方口径：**声明依赖后取属性**（inject 出来的 fiber）、
 *     **不要求声明的读取口** `ctx.get(name)`（服务不在时返回 undefined，不抛）。
 *
 * @param {any} ctx 宿主上下文。
 * @returns {any|null} 注册表（带 `register` 方法）；拿不到时为 null。
 */
export function readSessionProjectionsRegistry(ctx) {
    // ① 官方口径 A：声明了依赖的 fiber 上直接取属性（属性读不到时宿主会抛 ⇒ 包住）。
    try {
        const registry = ctx?.sessionProjections;
        if (registry && typeof registry.register === 'function') return registry;
    } catch {
     // degrade: 没声明 inject ⇒ 宿主拒掉这次属性读（这正是 t31 的真因，不是致命错误）。
        // 没声明 inject ⇒ 宿主拒掉这次属性读（这正是 t31 的真因，不是致命错误）。
    }
    // ② 官方口径 B（carrier 口径）：`ctx.get(name)` **不要求声明 inject**，
    //    服务不在时返回 undefined（老宿主 / 服务还没加载时走这里）。
    try {
        const registry = ctx?.get?.('sessionProjections');
        if (registry && typeof registry.register === 'function') return registry;
    } catch {
     // degrade: 老宿主连 get() 都没有 ⇒ 当成没有注册表。
        // 老宿主连 get() 都没有 ⇒ 当成没有注册表。
    }
    return null;
}

/**
 * ★★ t31：按官方口径**挂上**投影注册（官方给「可选贡献者」的写法）。
 *
 * ★ 为什么用 `ctx.inject(['sessionProjections'], …)`：
 *   `ctx.inject` 会**另起一个子 fiber**，那个子 fiber **声明了 `sessionProjections` 依赖**
 *   ⇒ 子 fiber 里 `ctx.sessionProjections` 读得到，而且 `registry.register(...)` 内部的
 *   effect 会挂在**调用方（子）fiber** 上 —— 这正是官方那句
 *   「Registration belongs to the calling fiber」要的效果。
 *
 * ★ 本插件的 `apply()` **保持同步**（硬约束）：注册被放进子 fiber 的 apply 里，
 *   主 apply 一行都不用等；子 fiber 的 apply 是同步段调用 `registry.register(...)`
 *   （`registerGoalContractProjection` 在第一个 await 之前就调它）。
 *
 * ★ 降级必须优雅：宿主没有这个服务（老宿主 / 精简宿主）时子 fiber 永远不激活 ⇒
 *   插件照常工作，只 warn 一次。
 *
 * @param {any} ctx 宿主上下文（本插件 apply 拿到的那个 ctx）。
 * @param {{logger?: any, onSettled?: (info: {handle: any, error: any}) => void, lastVisibleAtOf?: (sessionId: string) => number}} [options]
 *   `logger`：日志器；`onSettled`：注册落定（成功 / 失败）时的回调；
 *   `lastVisibleAtOf`：T1 的**可见水位**读取（`(sessionId) => number`）——
 *   「每轮结束面板可见数据真的变了才刷新」的判据来源（不给就当永远是 0 ⇒ 不刷新）。
 * @returns {any|null} `ctx.inject` 返回的子 fiber（拿不到时为 null）。
 */
export function attachGoalContractProjection(ctx, { logger = console, onSettled, lastVisibleAtOf = () => 0 } = {}) {
    const settled = (handle, error) => {
        try {
            onSettled?.({ handle: handle ?? null, error: error ?? null });
        } catch {
     // degrade: 回调失败不影响功能。
            // 回调失败不影响功能。
        }
    };
    // ── 官方口径：把注册挂进一个**声明了依赖**的子 fiber ────────────────────
    if (typeof ctx?.inject === 'function') {
        // 服务现在在不在？不在的话子 fiber 会**等它**（可能稍后才加载）。
        const available = readSessionProjectionsRegistry(ctx);
        if (!available && !missingProjectionsWarned) {
            missingProjectionsWarned = true;
            logger?.warn?.(
                '[dsh-goal-contract] 宿主还没有 sessionProjections 服务：投影注册已挂在'
                + ' ctx.inject([\'sessionProjections\']) 上等它'
                + '（面板暂时只能靠 HTTP 路由拿状态，插件其余功能不受影响）',
            );
        }
        let fiber = null;
        try {
            fiber = ctx.inject(['sessionProjections'], async (injectedCtx) => {
                // ★ 注册必须在**调用方 fiber 的同步段**里发生：
                //   `registerGoalContractProjection` 在第一个 await 之前就调 `registry.register(...)`，
                //   而这里是在子 fiber 的 apply 里**同步**调用的 ⇒ 注册属于这个子 fiber。
                const handle = await registerGoalContractProjection(injectedCtx, { logger, lastVisibleAtOf });
                settled(handle, null);
                // ★ 官方口径：async apply **返回 void** ——
                //   把句柄 return 出去会被 Cordis 判成 `Invalid effect`。
            });
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
            logger?.warn?.(
                '[dsh-goal-contract] ctx.inject([\'sessionProjections\']) 失败：'
                + (error?.message ?? error),
            );
            settled(null, error);
            return null;
        }
        // 子 fiber 自己加载失败（而不是「服务一直没来」）也要接住，别留 unhandled rejection。
        try {
            void Promise.resolve(fiber).catch((error) => {
                logger?.warn?.(
                    '[dsh-goal-contract] 投影注册的子 fiber 加载失败：' + (error?.message ?? error),
                );
                settled(null, error);
            });
        } catch {
     // degrade: 接不住就算了（不影响插件其余部分）。
            // 接不住就算了（不影响插件其余部分）。
        }
        return fiber;
    }
    // ── 兜底：宿主没有 `ctx.inject`（老宿主 / 测试用的假 ctx）─────────────────
    //    能拿到注册表就直接注册（拿不到 ⇒ `registerGoalContractProjection` 自己降级告警）。
    void registerGoalContractProjection(ctx, { logger, lastVisibleAtOf }).then(
        (handle) => settled(handle, null),
        (error) => settled(null, error),
    );
    return null;
}

/**
 * 注册 goalContract 投影。
 *
 * ★ **降级必须优雅**：宿主没有 `sessionProjections`（老宿主 / 精简宿主）时
 *   **只 warn 一次、不崩** —— 插件照常工作，客户端拿不到推送就退回轮询那条路。
 *   注册失败（版本冲突 / schema 不被接受）同样只告警，不影响插件其余部分。
 *
 * ★ **注册表从哪来**：统一走 `readSessionProjectionsRegistry(ctx)`（官方两条口径，
 *   都不抛）—— 直接读 `ctx.sessionProjections` 在没声明依赖的 fiber 上会被宿主拒掉。
 *
 * @param {any} ctx 宿主上下文。
 * @param {{logger?: any, lastVisibleAtOf?: (sessionId: string) => number}} [options]
 *   `logger`：日志器（默认 console）；
 *   `lastVisibleAtOf`：T1 的**可见水位**读取（`(sessionId) => number`）——
 *   投影在 `turn/end` 时按它判断「面板可见数据是不是真的变了」（不给就当永远是 0）。
 * @returns {Promise<any|null>} 注册句柄（`{stateOf, readerFor, dispose}`），降级时为 null。
 */
export async function registerGoalContractProjection(ctx, { logger = console, lastVisibleAtOf = () => 0 } = {}) {
    const registry = readSessionProjectionsRegistry(ctx);
    if (!registry || typeof registry.register !== 'function') {
        if (!missingProjectionsWarned) {
            missingProjectionsWarned = true;
            logger?.warn?.(
                '[dsh-goal-contract] 宿主没有 sessionProjections 服务：目标状态推送已降级'
                + '（面板只能靠 HTTP 路由拿状态，插件其余功能不受影响）',
            );
        }
        // ★★ t29 诊断探针：**注册没跑起来**也是一条关键读数（以前只有一句 warn）。
        recordProjectionRegisterProbe({
            phase: 'settled',
            outcome: 'no-registry',
            startedAt: Date.now(),
            registeredAt: Date.now(),
            rejectError: '',
            rejectErrorName: '',
            ...projProbeHandleShape(null),
        });
        projProbeEmit({
            event: 'register',
            outcome: 'no-registry',
            promiseResolved: false,
            promiseRejected: false,
            registryFound: Boolean(registry),
            registryHasRegister: typeof registry?.register === 'function',
            startedAt: Date.now(),
            registeredAt: Date.now(),
            rejectError: null,
            rejectErrorName: null,
            handleIsNull: true,
            handleType: 'undefined',
            handleStateOfIsFunction: false,
        });
        return null;
    }
    // ★ `registry.register(...)` 必须在**调用方的同步段**里调用（宿主要求「注册属于调用方 fiber」，
    //   推到微任务里做时 fiber 可能已经 inactive，注册会被宿主拒掉）。
    //   所以这里先同步拿到 thenable，再 await 它。
    let pending = null;
    recordProjectionRegisterProbe({
        phase: 'registering',
        outcome: '',
        startedAt: Date.now(),
        registeredAt: 0,
        rejectError: '',
        rejectErrorName: '',
    });
    try {
        pending = registry.register(createGoalContractProjectionDefinition({ lastVisibleAtOf }));
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
        logger?.warn?.(
            `[dsh-goal-contract] 注册 goalContract 投影失败（面板只能靠 HTTP 路由拿状态）：${error?.message ?? error}`,
        );
        // ★★ t29 诊断探针：同步抛错（`registry.register` 直接炸）。
        recordProjectionRegisterProbe({
            phase: 'settled',
            outcome: 'register-threw-sync',
            registeredAt: Date.now(),
            rejectError: String(error?.message ?? error),
            rejectErrorName: String(error?.name ?? ''),
            ...projProbeHandleShape(null),
        });
        projProbeEmit({
            event: 'register',
            outcome: 'register-threw-sync',
            promiseResolved: false,
            promiseRejected: true,
            registryFound: true,
            registryHasRegister: true,
            startedAt: Date.now(),
            registeredAt: Date.now(),
            rejectError: String(error?.message ?? error),
            rejectErrorName: String(error?.name ?? ''),
            handleIsNull: true,
            handleType: 'undefined',
            handleStateOfIsFunction: false,
        });
        return null;
    }
    try {
        const handle = await pending;
        logger?.info?.(
            `[dsh-goal-contract] 已注册 goalContract 投影（stateVersion=${GOAL_CONTRACT_STATE_VERSION}，`
            + `schema=${zod ? 'zod' : '宽松（zod 不可用）'}）`,
        );
        // ★★ t29 诊断探针：**注册成功**也要报读数（句柄是不是 null、stateOf 是不是函数）。
        const shape = projProbeHandleShape(handle);
        recordProjectionRegisterProbe({
            phase: 'settled',
            outcome: 'resolved',
            registeredAt: Date.now(),
            rejectError: '',
            rejectErrorName: '',
            ...shape,
        });
        projProbeEmit({
            event: 'register',
            outcome: 'resolved',
            promiseResolved: true,
            promiseRejected: false,
            registryFound: true,
            registryHasRegister: true,
            startedAt: Date.now(),
            registeredAt: Date.now(),
            rejectError: null,
            rejectErrorName: null,
            ...shape,
        });
        return handle ?? null;
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
        logger?.warn?.(
            `[dsh-goal-contract] 注册 goalContract 投影失败（面板只能靠 HTTP 路由拿状态）：${error?.message ?? error}`,
        );
        // ★★ t29 诊断探针：register 的 Promise **reject** 了 —— 错误原文必须打出来。
        recordProjectionRegisterProbe({
            phase: 'settled',
            outcome: 'rejected',
            registeredAt: Date.now(),
            rejectError: String(error?.message ?? error),
            rejectErrorName: String(error?.name ?? ''),
            ...projProbeHandleShape(null),
        });
        projProbeEmit({
            event: 'register',
            outcome: 'rejected',
            promiseResolved: false,
            promiseRejected: true,
            registryFound: true,
            registryHasRegister: true,
            startedAt: Date.now(),
            registeredAt: Date.now(),
            rejectError: String(error?.message ?? error),
            rejectErrorName: String(error?.name ?? ''),
            handleIsNull: true,
            handleType: 'undefined',
            handleStateOfIsFunction: false,
        });
        return null;
    }
}

/**
 * 算状态的**指纹**（用来判「状态是不是真的变了」）。
 *
 * ★ 只取**稳定字段**：`debts` 里带 `severity` / `ageText`（按当前时刻算的）——
 *   把它们算进指纹，等于「每次读都不一样」，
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
     // degrade: 序列化不了（循环引用等）⇒ 当成「变了」，宁可多写一条也不漏。
        // 序列化不了（循环引用等）⇒ 当成「变了」，宁可多写一条也不漏。
        return `unstable:${Math.random()}`;
    }
}

/**
 * 取会话当前的序号（宿主 `Session.seq` = 日志长度 = 下一条事件的落位）。
 *
 * ★ 拿不到就返回 null（宿主会话对象不保证有这个字段）——
 *   拿不到时**不能**用它判「落地没落地」，只能退回看 append 的返回值。
 *
 * @param {any} session 宿主会话对象。
 * @returns {number|null} 序号；拿不到返回 null。
 */
export function sessionSeqOf(session) {
    const seq = session?.seq;
    return typeof seq === 'number' && Number.isFinite(seq) ? seq : null;
}

/**
 * 判断一次 `session.append(type, data)` **真的落地了**没有。
 *
 * ★ 判据是对着宿主 `dsh-session` 的实现核出来的（不是猜的）：
 *   · 宿主 `append(type, data, ...opts)`：type 是字符串 ⇒ 写一条并**返回那条事件**
 *     （`{type, seq, time, data}`）；type 不是字符串 ⇒ 被当成「批量追加的入参数组」，
 *     `inputs.length` 是 undefined ⇒ `Array.from({ length: undefined })` 得到**空数组**
 *     ⇒ **一条都不写、也不抛错**，返回的是空数组。
 *   · 宿主事件**没有 id 字段** —— 事件的唯一标识是宿主自己分配的 `seq`。
 *   · 所以「落地」= 返回值是一条**真事件**（不是空数组），且它的 `seq` 是数字。
 *
 * @param {any} appended `session.append(...)` 的返回值。
 * @param {string} expectedType 期望写进去的事件类型。
 * @returns {boolean} 落地了返回 true。
 */
export function didSessionAppendLand(appended, expectedType) {
    if (!appended || typeof appended !== 'object' || Array.isArray(appended)) return false;
    if (typeof expectedType === 'string' && appended.type !== expectedType) return false;
    return typeof appended.seq === 'number' && Number.isFinite(appended.seq);
}

/**
 * 「读状态失败」诊断日志的**文件名**。
 *
 * ★ 与 src/index.js 的 `APPLY_ERROR_LOG_NAME` **是同一个文件** ——
 *   本插件所有「这一步炸了」的诊断都聚到这一个文件里，排查时只翻一个地方。
 *
 * @type {string}
 */
export const PUBLISH_ERROR_LOG_NAME = 'apply-error.log';

/**
 * 把一次「读状态失败」的**异常原文**追加写进磁盘（**宿主能落盘的通道**）。
 *
 * ★★ 为什么不能只 `logger.warn`（2026-12-05 真机事故，证据确凿）：
 *   托管 web 实例里 `ctx.logger.warn` **一行都不落盘** ——
 *   supervisor 日志与 `apply-error.log` 里都是 0 条，
 *   于是「状态永远推不出去」这件事**静默失败**，没人看得到真因。
 *   ⇒ 这一步的失败必须**自己写文件**，而且要带上**异常原文**
 *     （错误名 + message + 完整 stack），不能只写一句「失败了」。
 *
 * @param {string} stateDir 状态目录（诊断文件写在这儿；空串 ⇒ 写不了，返回 false）。
 * @param {{stage?: string, error?: any, detail?: string}} info 失败发生在哪一步 + 真实异常。
 * @returns {boolean} 是否写成功（写失败只返回 false，绝不抛 —— 诊断失败不许盖住真因）。
 */
export function writePublishDiagnostic(stateDir, { stage = 'publish-read', error = null, detail = '' } = {}) {
    try {
        const dir = typeof stateDir === 'string' ? stateDir.trim() : '';
        if (dir === '') return false;
        const file = path.join(dir, PUBLISH_ERROR_LOG_NAME);
        const stageText = String(stage ?? 'unknown').replace(/[\r\n]+/g, ' ').trim() || 'unknown';
        const message = String(error?.message ?? error ?? '未知错误');
        const name = String(error?.name ?? 'Error');
        const rawStack = typeof error?.stack === 'string' && error.stack.trim() !== ''
            ? error.stack
            : '';
        // 正常 Error 的 stack 第一行就是「Name: message」；对不上就自己补一行，
        // 保证日志里**一定**能读到这句话（stack 格式不保证时就只剩 message）。
        const head = rawStack !== '' && rawStack.split('\n')[0].includes(message)
            ? rawStack
            : `${name}: ${message}${rawStack === '' ? '' : `\n${rawStack}`}`;
        const extra = typeof detail === 'string' && detail.trim() !== '' ? `${detail}\n` : '';
        // ★★★ t62：真正的写入改走 `appendBoundedLine`（异步 + 单文件 10MB × 保留 3 份轮转）——
        //   发布失败诊断以前也是 `appendFileSync` 且无上限，出错多的机器上会一直长。
        // ★ 但**同步预检保留**：目录建不出来（路径被文件占着）⇒ 这一行**注定**写不进去 ⇒
        //   立刻如实回报 false。异步 helper 只承诺「被接受」，不承诺「已落盘」，
        //   所以这个「写不进去」的判据必须在这里自己判（否则调用方会拿到一个假的 true）。
        mkdirSync(path.dirname(file), { recursive: true });
        return appendBoundedLine(file, `[${new Date().toISOString()}] stage=${stageText}\n${head}\n${extra}`);
    } catch {
     // degrade: 诊断失败绝不能再抛 —— 写不进去也不能把发布流程搞崩。
        // 诊断失败绝不能再抛 —— 写不进去也不能把发布流程搞崩。
        return false;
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
 *   diagnosticDir?: string,
 * }} deps 依赖。
 * @returns {{publish: (sessionId: string) => Promise<{appended: boolean, reason?: string}>, forget: (sessionId: string) => void}}
 */
export function createGoalContractStatePublisher({
    readPayload,
    resolveSession,
    logger = console,
    diagnosticDir = '',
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
            // ★★ 2026-12-06 止血（用户拍板）：**不再往会话日志写任何自定义事件**。
            //   宿主读日志的硬规则（dsh-session-persistence）：事件类型不在已知清单里、
            //   且没有 `ignorable: true` ⇒ **整份日志拒绝解释**（会话下次打不开）。
            //   而普通 `session.append(type, data)` **写不出** `ignorable`（宿主只给
            //   `appendPluginRecord` 那一路打标记，且宿主文档明写「仓库外插件不许调它」）。
            //   ⇒ 只要写一条，这个会话就废了。已实测：12 个会话因此打不开。
            //   面板刷新改由**宿主已知事件**触发（见投影里的刷新信号），不再靠这条事件。
            return { appended: false, reason: 'session-event-write-disabled' };
            // eslint-disable-next-line no-unreachable
            let payload = null;
            try {
                payload = await readPayload(sessionId);
            } catch (error) {
     // degrade: ★ 2026-12-05 真机事故：`logger.warn` 在托管 web 实例里**一行都不落盘**
                // ★ 2026-12-05 真机事故：`logger.warn` 在托管 web 实例里**一行都不落盘**
                //   （supervisor 日志与 apply-error.log 都是 0 条）——
                //   「状态永远推不出去」因此**静默失败**，没人看得到真因。
                //   ⇒ 这里**自己写文件**，并带上**异常原文**（错误名 + message + 完整 stack）。
                const detail = `[dsh-goal-contract] 读状态失败（不推送，界面将停在旧数据） sessionId=${sessionId}`;
                logger?.warn?.(`${detail}：${error?.message ?? error}`);
                writePublishDiagnostic(diagnosticDir, {
                    stage: 'publish-read',
                    error,
                    detail,
                });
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
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                logger?.warn?.(
                    `[dsh-goal-contract] 取会话对象失败（不推送，界面将停在旧数据）：${error?.message ?? error}`,
                );
                // ★★ task-99：失败原因**必须落盘**（logger.warn 在托管 web 实例一行都不落盘）。
                writePublishDiagnostic(diagnosticDir, {
                    stage: 'publish-resolve-session',
                    error,
                    detail: `[dsh-goal-contract] 取会话对象失败（不推送，界面将停在旧数据） sessionId=${sessionId}`,
                });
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
                // ★★ task-99：这一条是最常见的真实失败 ⇒ 一定落盘（含会话 id + 拿到的形状）。
                writePublishDiagnostic(diagnosticDir, {
                    stage: 'publish-no-session-handle',
                    error: new Error(
                        `拿不到带 append 的会话对象：sessionId=${sessionId} `
                        + `got=${session === null || session === undefined ? String(session) : typeof session} `
                        + `hasAppend=${typeof (session && session.append)}`,
                    ),
                    detail: `[dsh-goal-contract] 拿不到会话对象（不推送，界面将停在旧数据） sessionId=${sessionId}`,
                });
                return { appended: false, reason: 'no-session-handle' };
            }
            // ★ 宿主的形状是 `session.append(type, data, ...opts)` —— 第一个参数**必须是字符串**。
            //   （原来这里传的是对象 `{id, type, data}`：宿主把「不是字符串」的第一个参数当成
            //     「批量追加的入参数组」，`inputs.length` 是 undefined ⇒
            //     `Array.from({ length: undefined })` 得到**空数组** ⇒ 一条都没写、也不报错
            //     ⇒ 投影永远收不到数据 ⇒ 面板只能靠整页刷新。
            //     根因报告：.work/release-030/web-live-update-rootcause.md）
            //   ★ 宿主事件**没有 id 字段**（唯一标识是宿主自己分配的 seq），
            //     所以这里**不传 id** —— 传了也没地方放。
            const seqBefore = sessionSeqOf(session);
            let appended = null;
            try {
                // ★★ 2026-12-06 停写（第二道保险）：上面 1667 行已经早退，这里**永远执行不到**；
                //   但只要有人以后动了那道早退，这行就会重新往会话写自定义事件、把日志写坏。
                //   ⇒ 这里**不再调用 session.append**，即使被误触也只会走到「没落地」分支。
                appended = null;
            } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                logger?.warn?.(
                    `[dsh-goal-contract] 状态事件写入失败（不影响工具执行）：${error?.message ?? error}`,
                );
                // ★★ task-99：写入失败**必须落盘**（logger.warn 在托管 web 实例一行都不落盘）。
                writePublishDiagnostic(diagnosticDir, {
                    stage: 'publish-append-failed',
                    error,
                    detail: `[dsh-goal-contract] 状态事件写入失败（不影响工具执行） sessionId=${sessionId}`,
                });
                return { appended: false, reason: 'append-failed' };
            }
            if (appended && typeof appended.catch === 'function') {
                appended.catch((error) => {
                    logger?.warn?.(
                        `[dsh-goal-contract] 状态事件写入失败（不影响工具执行）：${error?.message ?? error}`,
                    );
                    writePublishDiagnostic(diagnosticDir, {
                        stage: 'publish-append-rejected',
                        error,
                        detail: `[dsh-goal-contract] 状态事件写入被拒（不影响工具执行） sessionId=${sessionId}`,
                    });
                });
            }
            // ★ 只有**真的落地了**才记指纹 —— 落地不了要能重试（否则这次状态就永远推不出去）。
            //   落地判据（对着宿主实现核的，不是猜的）：
            //     ① append 的返回值是一条**真事件**（宿主写成功时返回 `{type, seq, time, data}`；
            //        形状不对时它返回**空数组**，一条都没写、也不报错）；
            //     ② 会话序号真的前进了（宿主 `Session.seq` = 日志长度；写一条就 +1）。
            const seqAfter = sessionSeqOf(session);
            const landed = didSessionAppendLand(appended, GOAL_CONTRACT_STATE_EVENT_TYPE)
                && (seqBefore === null || (seqAfter !== null && seqAfter > seqBefore));
            if (!landed) {
                logger?.warn?.(
                    '[dsh-goal-contract] 状态事件**没有落地**（返回值不是事件 / 会话序号没前进）'
                    + '——不记指纹，好让下一次重试（否则这次状态就永远推不出去）。',
                );
                // ★★ task-99：这一条是「append 没报错但其实一条都没写」的坑 ⇒ 一定落盘。
                writePublishDiagnostic(diagnosticDir, {
                    stage: 'publish-append-not-landed',
                    error: new Error(
                        `状态事件没有落地：append 的返回值不是事件或会话序号没前进`
                        + ` sessionId=${sessionId} seqBefore=${seqBefore} seqAfter=${seqAfter}`
                        + ` returned=${JSON.stringify(appended)?.slice(0, 200) ?? String(appended)}`,
                    ),
                    detail: `[dsh-goal-contract] 状态事件没有落地（界面将停在旧数据） sessionId=${sessionId}`,
                });
                return { appended: false, reason: 'append-not-landed' };
            }
            lastFingerprints.set(sessionId, fingerprint);
            return { appended: true, fingerprint };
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
 *   taskReadinessOf?: (sessionId: string) => any,
 *   logger?: any,
 * }} deps 依赖。
 *   `taskReadinessOf`：任务联动就绪（只读）回调，可空 —— 没给/抛错 ⇒ 载荷不带 `taskReadiness` 字段；
 *   返回 null / 坏值 ⇒ 字段存在但归一成 `unavailable` 空对象（与状态路由同形，见 buildStatePayload）。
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
    // ★★ B+C（t5）：任务联动就绪（只读）回调；可空、抛错只降级（省略字段）。
    taskReadinessOf = null,
    logger = console,
} = {}) {
    const readCritic = () => {
        try {
            const value = typeof critic === 'function' ? critic() : critic;
            return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
        } catch {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
            return null;
        }
    };
    const readStuck = () => {
        try {
            const value = typeof stuck === 'function' ? stuck() : stuck;
            return value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : null;
        } catch {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
            return null;
        }
    };
    const readNativeGoal = (sessionId, objective) => {
        if (typeof nativeGoalState !== 'function') return null;
        try {
            const value = nativeGoalState(sessionId, objective);
            return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
        } catch {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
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
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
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
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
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
     // degrade: 读不到 ⇒ 这一格退成空数组（降级）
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
        // ★★ task-95：账本没建好时，抛一条**说人话**的错误，而不是裸的
        //   `TypeError: Cannot read properties of null (reading 'read')` ——
        //   后者看不出「是账本没回填」，排查要绕一大圈。
        if (!ledger || typeof ledger.read !== 'function') {
            throw new Error(
                '[dsh-goal-contract] 账本还没建好（ledger 为空或没有 read 方法）——读状态没法做。'
                + '多半是 createLedger 抛了异常，或状态发布器在账本建好之前就被调用了。',
            );
        }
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
     // degrade: 读不出来就跳过这一段（不影响本会话的载荷）。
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
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            plainNotes = {};
        }

        // ★★★ T1：**回包裁剪** —— 给客户端的 `entries` 只保留**最近 {@link PANEL_ENTRY_LIMIT} 条**。
        //   ★ 裁剪只有**一份实现**（state-route.js 的 `trimEntriesToLimit`），
        //     状态路由那条路与投影这条路用的是同一把尺（不许各写一份）。
        //   ★ 派生（rounds / card / queue / waived / blocks）**按全量算** ——
        //     `entries` 传的是全量，`visibleEntries` 才是裁好的那一份。
        //   ★ 全量历史走**分页**（面板要翻历史时自己翻页）。
        //   ★★★ t10 钉死口径：`PANEL_ENTRY_LIMIT`（200）是**计数上限**，**不是体积上限**，
        //     **不等于「回包 0.3MB」**。实测形状（2026-12-12，真实账本 1256 条）：
        //       空 entries 底噪约 **0.19MB**；本仓真实条目**平均约 4.5KB、最长约 56KB**
        //       （accept / milestone / amend 带整份契约快照）⇒ 最近 200 条 ≈ **1.05MB**
        //       （仍比全量 5.43MB 好 5.1×）。要再压体积只能**降条数**或**条目瘦身**。
        //     ⚠ 别把「200 条」当成体积承诺 —— 同样 200 条，条目越大回包越大
        //     （test/state-payload-limit.test.mjs 的 T3-12 就是钉这条的）。
        const trimmed = trimEntriesToLimit(entries, PANEL_ENTRY_LIMIT);
        // ★★ B+C（t5）：任务联动就绪（只读）—— 与状态路由同一口径：只以本会话 sessionId 调它；
        //   回调缺失 ⇒ 不传字段（旧载荷逐字节不变）；抛错 ⇒ 省略字段（fail-open，载荷照常返回）；
        //   返回 null / 坏值 ⇒ 字段存在且归一成 unavailable 空对象（由 buildStatePayload 归一）。
        let taskReadiness; // undefined = 不传字段
        if (typeof taskReadinessOf === 'function') {
            try {
                taskReadiness = await taskReadinessOf(sessionId);
            } catch (error) {
                // degrade: 任务联动只读回调失败 ⇒ 省略 taskReadiness 字段（其余载荷照常返回）
                logger?.warn?.(
                    `[dsh-goal-contract] 任务联动就绪读取失败（省略 taskReadiness，其余照常）: ${error?.message ?? error}`,
                );
                taskReadiness = undefined;
            }
        }
        return buildStatePayload({
            sessionId,
            contract,
            revision,
            entries,
            visibleEntries: trimmed.entries,
            entryTotal: trimmed.total,
            entriesTruncated: trimmed.truncated,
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
            // ★★ B+C（t5）：任务联动就绪（回调未注入 / 抛错 ⇒ 不带这个键；返回 null ⇒ 归一成 unavailable）。
            ...(taskReadiness === undefined ? {} : { taskReadiness }),
        });
    };
}
