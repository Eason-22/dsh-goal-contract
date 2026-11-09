/**
 * 六个目标工具：goal_declare / goal_amend / goal_ack / goal_milestone / goal_history / goal_complete。
 *
 * 宿主工具契约（从 `@deepseek-ai/dsh-tools` 的实际实现读出来的规矩）：
 *   - `ctx.tools.register(definition)` 除非 `definition.output` 是
 *     `{ schema, render }` 就会抛错 —— 裸 JSON Schema **不是**输出契约，
 *     工具会在注册时凭空消失（静默失败）。
 *   - 宿主随后跑自己的 `assertSupportedJsonSchema(output.schema)`：
 *     一个节点只能有一个 `type`（type 数组被拒），`required` 只能点名已声明的属性，
 *     支持的关键字只有 type / oneOf / properties / required / additionalProperties /
 *     items / enum / const（外加注解）。
 *   - `parameters` 原样交给模型，输入契约也得手写在这个子集里。
 *
 * 语义（与 ORIGIN.md 的「宪法」一致）：
 *   - goal_declare：声明目标契约；再次调用视为修订并递增 revision。
 *   - goal_amend：修订契约；**reason 必填且 ≥ 8 字**，否则不写账本。
 *   - goal_ack：记一次「允许范围内的探索」；**不改 revision**。
 *   - goal_milestone：记一次进展（**记「干成了什么」**）；**不改契约、不占 revision**。
  - goal_accept：**标记某条验收条件完成**——必须带一条宿主亲自执行、退出码为 0 的证据；
    **不改契约、不占 revision**（里程碑完成永远不该让目标文本变化）。
 *   - goal_history：按时间正序读回账本。
 *
 * @module dsh-goal-guard/tools
 */

import fs from 'node:fs';
import { exec } from 'node:child_process';

import {
    CONTRACT_FIELDS,
    DEFAULT_GOAL_ID,
    DEBT_KINDS,
    DEBT_SETTLE_ACTIONS,
    DEBT_STATES,
    GOAL_STATES,
    LEDGER_ALL_KINDS,
    LEDGER_KINDS,
    LEDGER_STATE_KINDS,
    MAX_ACCEPT_ATTEMPTS,
    REASON_MIN_LENGTH,
    contractIsEmpty,
    countRejections,
    diffContracts,
    emptyContract,
    isDebtState,
    normalizeContract,
    resolveService,
    reduceAcceptanceChecks,
} from './ledger.js';
import {
    DEBT_WAIVE_REASON_MIN,
    anchorSummary,
    debtKindLabel,
    describeDebt,
    makeDebtId,
    normalizeAnchor,
    normalizeDebtInput,
    openDebts,
} from './debts.js';
import {
    COORDINATION_TOOL_NAMES,
    COORDINATION_TOOL_PREFIXES,
    defaultIsDirectory,
    detectWorkspaceRoot,
    foldPathCase,
    isAbsolutePath,
    isCoordinationTool,
    normalizePath,
} from './rules.js';

export { COORDINATION_TOOL_NAMES, COORDINATION_TOOL_PREFIXES, isCoordinationTool };

/** 本插件拥有的模型侧工具名。 */
export const GOAL_TOOL_NAMES = Object.freeze([
    'goal_declare',
    'goal_amend',
    'goal_ack',
    'goal_milestone',
    'goal_accept',
    'goal_history',
    'goal_complete',
    'goal_owe',
    'goal_settle',
    'goal_debts',
]);

/**
 * 路径还在吗（**默认实现**；测试可注入）。
 *
 * ★ 只用来核对「临时文件类欠账是不是真的清掉了」——
 *   **只读检查**，本功能**绝不**替用户删东西（删除仍要用户自己确认）。
 *
 * @param {string} target 路径。
 * @returns {boolean}
 */
function defaultPathExists(target) {
    try {
        return fs.existsSync(target);
    } catch {
        return false;
    }
}

/**
 * `goal_owe` 允许的**参数键**（白名单：多一个都拒收）。
 *
 * ★ 为什么模型不能自己指定 `goalId`：目标永远跟会话走
 *   （`goalIdOf(exec)`）—— 它要是以为能传 goalId，就会以为能往别的会话的账本上写。
 */
export const OWE_ALLOWED_KEYS = Object.freeze(['type', 'content', 'evidence', 'dueHint', 'check']);

/** `goal_settle` 允许的**参数键**（白名单）。 */
export const SETTLE_ALLOWED_KEYS = Object.freeze(['id', 'how', 'why']);

/**
 * 一条欠账的**摘要**（工具返回值 / 拒绝文案里用）。
 *
 * @param {any} debt 归约后的欠账。
 * @returns {{id: string, type: string, content: string, evidence: string, dueHint: string, status: string}}
 */
export function debtSummary(debt) {
    return {
        id: String(debt?.id ?? ''),
        type: String(debt?.type ?? ''),
        content: String(debt?.content ?? ''),
        evidence: String(debt?.evidence ?? ''),
        dueHint: String(debt?.dueHint ?? ''),
        status: String(debt?.status ?? 'open'),
    };
}

/**
 * 一个严格的对象 schema：不多余属性，`required` 只点名已声明的属性。
 *
 * @param {Record<string, any>} properties
 * @param {string[]} [required]
 * @returns {{type: 'object', properties: Record<string, any>, required: string[], additionalProperties: false}}
 */
function strictObject(properties, required = []) {
    return { type: 'object', properties, required, additionalProperties: false };
}

/**
 * 五个工具共用的输出契约。
 *
 * `additionalProperties: true` 是故意的：宿主会拿这个 schema 校验工具返回值，
 * 而返回值比 schema 里声明的多（entries / kind 等）。**输入**契约才是严格的那个。
 *
 * ★ 这里**不声明 goalId**：目标永远跟会话走（`goalIdOf(exec)`），
 *   模型不能指定目标 —— 它要是以为能传 goalId，就会以为能往别的会话的账本上写。
 *   返回值里仍然带 goalId（审计事实：这次落在哪个目标的账上），但契约里不提它。
 */
/**
 * 用户「当面确认」的时效窗口（毫秒）。
 *
 * ★ 为什么要有窗口而不是永久有效：用户说的是**这一次**「过了」，
 *   十分钟后模型再拿这句话去勾别的里程碑就不算数了。
 */
export const USER_CONFIRM_WINDOW_MS = 10 * 60 * 1000;

const GOAL_TOOL_OUTPUT = {    schema: {
        type: 'object',
        properties: {
            ok: { type: 'boolean' },
            status: { type: 'string', enum: ['ok', 'error'] },
            message: { type: 'string' },
            revision: { type: 'integer' },
            // ★ enum 从**常量**派生（LEDGER_ALL_KINDS）：手写一份数组迟早漏项，
            //   漏项 = 宿主校验工具返回值时报「X is not a declared property」。
            kind: { type: 'string', enum: [...LEDGER_ALL_KINDS] },
            // ★ 里程碑完成专用（goal_accept）：证据原文 + 宿主跑出来的真实退出码。
            evidence: { type: 'string' },
            exitCode: { type: 'integer' },
            milestone: { type: 'integer' },
            milestoneText: { type: 'string' },
            // ★ 验收员（二审）的结论摘要：通过 / 未评审 + 理由。
            reviewNote: { type: 'string' },
            // ★ 证据命令实际在哪个目录执行（模型据此写绝对路径，别猜）。
            // ★★ 2026-11-07 补（用户报的问题：「你设计没做好，导致模型看不到契约」）：
            //   goal_history 以前只列账本流水，模型**读不到契约要求什么** ——
            //   标里程碑时只能靠验收员的拒因反推，等于把「不靠自觉」做成了「靠猜」。
            //   现在额外返回：当前契约四段 + 每条验收项 + 是否已标。
            contract: { type: 'object' },
            acceptance: { type: 'array', items: { type: 'object' } },
            acceptanceSummary: { type: 'string' },
            cwd: { type: 'string' },
        },
        required: ['ok', 'status', 'message'],
        additionalProperties: true,
    },
    render: (_args, value) => [{ type: 'text', text: String(value?.message ?? JSON.stringify(value)) }],
};

/**
 * 两个欠账工具**专用**的输出契约。
 *
 * ★ 为什么单独一份：欠账工具多返回几个字段（欠账 id / 状态 / 欠账清单），
 *   每一个都必须**写进 schema** —— 宿主拿这份 schema 校验工具返回值，
 *   漏写一个字段就可能在运行时炸。
 *
 * ★ `debts` 是**数组**（未清欠账清单）：goal_complete 拒绝时也会带它，
 *   免得模型只知道「有欠账」却不知道「欠的是哪几条」。
 */
const DEBT_TOOL_OUTPUT = {
    schema: {
        type: 'object',
        properties: {
            ok: { type: 'boolean' },
            status: { type: 'string', enum: ['ok', 'error'] },
            message: { type: 'string' },
            kind: { type: 'string', enum: [...LEDGER_ALL_KINDS] },
            debtId: { type: 'string' },
            debtStatus: { type: 'string', enum: [...DEBT_STATES] },
            debtType: { type: 'string', enum: [...DEBT_KINDS] },
            openCount: { type: 'integer' },
            // ★ 账本健康标记（**只读**）：ok（读到了）/ missing（账本文件不存在）/
            //   unreadable（存在但读不出来或损坏）。
            //   ★ 为什么要有它：「本来就没有欠账」与「账本读不出来」在返回值上
            //     长得一样（都是 count=0）——主代理会因此对用户说「没有欠账」，
            //     而实际上数据可能丢了。**说「查过了、没有」比报错更危险**。
            ledgerHealth: { type: 'string', enum: ['ok', 'missing', 'unreadable'] },
            debts: {
                type: 'array',
                items: {
                    type: 'object',
                    properties: {
                        id: { type: 'string' },
                        type: { type: 'string', enum: [...DEBT_KINDS] },
                        content: { type: 'string' },
                        evidence: { type: 'string' },
                        dueHint: { type: 'string' },
                        status: { type: 'string', enum: [...DEBT_STATES] },
                    },
                    required: ['id', 'type', 'content', 'evidence', 'status'],
                    additionalProperties: true,
                },
            },
        },
        required: ['ok', 'status', 'message'],
        additionalProperties: true,
    },
    render: (_args, value) => [{ type: 'text', text: String(value?.message ?? JSON.stringify(value)) }],
};

/**
 * `goal_debts` 可用的**状态过滤值**（用户口径 + 底层状态）。
 *
 * ★ `settled` = 清掉了但**不是**豁免；`waived` = 豁免掉的（留痕那种）。
 */
export const DEBTS_QUERY_STATUSES = Object.freeze(['open', 'doing', 'settled', 'waived', 'done']);

/**
 * 状态过滤（**纯函数**：一条欠账 + 想要的状态 → 算不算命中）。
 *
 * @param {any} debt 归约后的欠账。
 * @param {string} wanted 想要的状态（DEBTS_QUERY_STATUSES 里的一个）。
 * @returns {boolean}
 */
export function matchesDebtQueryStatus(debt, wanted) {
    const state = String(debt?.status ?? 'open');
    const waived = String(debt?.waivedBy ?? '') !== '';
    if (wanted === 'open') return state === 'open' || state === 'doing';
    if (wanted === 'doing') return state === 'doing';
    if (wanted === 'settled') return state === 'done' && !waived;
    if (wanted === 'waived') return state === 'done' && waived;
    if (wanted === 'done') return state === 'done';
    return true;
}

/**
 * `goal_debts`（**只读查询**）专用的输出契约。
 *
 * ★ ★ 这里是**严格 schema**（`additionalProperties: false`）：
 *   宿主拿这份 schema 校验工具返回值 —— 少声明一个字段就可能在运行时炸
 *   （「X is not a declared property」），多返回一个字段同样会被拒。
 *   所以**返回值里有的字段，这里一个不落**。
 * ★ 每条欠账带 `anchor`（检索线索：会话 / 关键词 / 时间窗 / 事件序号）——
 *   拿它去 `session_event_search` 就能把当时的原文搜回来。
 */
const DEBTS_QUERY_OUTPUT = {
    schema: {
        type: 'object',
        properties: {
            ok: { type: 'boolean' },
            status: { type: 'string', enum: ['ok', 'error'] },
            message: { type: 'string' },
            count: { type: 'integer' },
            total: { type: 'integer' },
            scope: { type: 'string' },
            // ★ 账本健康标记（**只读**，严格三值）：ok / missing / unreadable。
            //   为什么必须声明：这是**严格 schema**（additionalProperties: false），
            //   返回值里带了 ledgerHealth 却没在这里声明 → 工具一调用就在运行时炸
            //   （「ledgerHealth is not a declared property」）。真机上踩过的同一类坑。
            ledgerHealth: { type: 'string', enum: ['ok', 'missing', 'unreadable'] },
            debts: {
                type: 'array',
                items: {
                    type: 'object',
                    properties: {
                        id: { type: 'string' },
                        kind: { type: 'string', enum: [...DEBT_KINDS] },
                        content: { type: 'string' },
                        evidence: { type: 'string' },
                        createdAt: { type: 'integer' },
                        status: { type: 'string', enum: [...DEBT_STATES] },
                        source: { type: 'string' },
                        sessionId: { type: 'string' },
                        anchor: {
                            type: 'object',
                            properties: {
                                sessionId: { type: 'string' },
                                timeFrom: { type: 'integer' },
                                timeTo: { type: 'integer' },
                                eventTypes: { type: 'array', items: { type: 'string' } },
                                toolName: { type: 'string' },
                                targetHints: { type: 'array', items: { type: 'string' } },
                                errorClass: { type: 'string' },
                                textHints: { type: 'array', items: { type: 'string' } },
                                seq: { type: 'integer' },
                            },
                            required: [
                                'sessionId', 'timeFrom', 'timeTo', 'eventTypes',
                                'toolName', 'targetHints', 'errorClass', 'textHints', 'seq',
                            ],
                            additionalProperties: false,
                        },
                    },
                    required: ['id', 'kind', 'content', 'evidence', 'createdAt', 'status', 'source', 'sessionId', 'anchor'],
                    additionalProperties: false,
                },
            },
        },
        required: ['ok', 'status', 'message', 'count', 'total', 'scope', 'debts'],
        additionalProperties: false,
    },
    render: (_args, value) => [{ type: 'text', text: String(value?.message ?? JSON.stringify(value)) }],
};

/**
 * `goal_complete` **专用**的输出契约。
 *
 * ★ 为什么单独一份：完成动作比其它四个工具多返回几个字段
 *   （状态 / 完成时刻 / 完成原因 / 原生目标那边的结果 / 是否降级），
 *   每一个都必须**写进 schema** —— 宿主拿这份 schema 校验工具返回值，
 *   漏写一个字段就可能在运行时炸（「X is not a declared property」）。
 *
 * ★ `native` 的形状固定成 `{ status, reason, phase }`：
 *   - `status`：`completed`（原生目标已一并结掉）/ `skipped`（没有可结的，如实说原因）/
 *     `degraded`（原生侧出问题了 —— **不许假称成功**）；
 *   - `reason`：机器码（`no-native-goal` / `not-root-agent` / …）；
 *   - `phase`：原生目标收尾后的 phase（拿不到就是空串）。
 */
const GOAL_COMPLETE_OUTPUT = {
    schema: {
        type: 'object',
        properties: {
            ok: { type: 'boolean' },
            status: { type: 'string', enum: ['ok', 'error'] },
            message: { type: 'string' },
            revision: { type: 'integer' },
            kind: { type: 'string', enum: [...LEDGER_ALL_KINDS] },
            state: { type: 'string', enum: [...GOAL_STATES] },
            at: { type: 'integer' },
            reason: { type: 'string' },
            summary: { type: 'string' },
            degraded: { type: 'boolean' },
            // ★ 未清欠账清单（拒绝完成时带上）：模型据此知道「欠的是哪几条」。
            debts: {
                type: 'array',
                items: {
                    type: 'object',
                    properties: {
                        id: { type: 'string' },
                        type: { type: 'string', enum: [...DEBT_KINDS] },
                        content: { type: 'string' },
                        evidence: { type: 'string' },
                        dueHint: { type: 'string' },
                        status: { type: 'string', enum: [...DEBT_STATES] },
                    },
                    required: ['id', 'type', 'content', 'evidence', 'status'],
                    additionalProperties: true,
                },
            },
            native: {
                type: 'object',
                properties: {
                    status: { type: 'string', enum: ['completed', 'skipped', 'degraded'] },
                    reason: { type: 'string' },
                    phase: { type: 'string' },
                },
                required: ['status'],
                additionalProperties: false,
            },
        },
        required: ['ok', 'status', 'message'],
        additionalProperties: true,
    },
    render: (_args, value) => [{ type: 'text', text: String(value?.message ?? JSON.stringify(value)) }],
};

/**
 * 欠账服务（**模型侧与面板侧共用同一份逻辑**）。
 *
 * ★ 为什么要抽出来：写欠账有两条入口 ——
 *   ① 模型调 goal_owe / goal_settle；
 *   ② 面板在页面上勾掉一条 / 新增一条（走状态路由写回）。
 *   两边**必须**是同一套判定（证据必填、临时文件要核对路径不存在），
 *   各写一份迟早漂 —— 所以收口在这里，两边都调它。
 *
 * @param {{ledger: any, logger?: any, now?: () => number, pathExists?: (target: string) => boolean}} deps
 * @returns {{
 *   list: (sessionId: string) => Promise<any[]>,
 *   open: (sessionId: string) => Promise<any[]>,
 *   add: (input: {sessionId: string, type: string, content: string, evidence: string, dueHint?: string, source?: string}) => Promise<{ok: boolean, error?: string, debtId?: string, debt?: any}>,
 *   settle: (input: {sessionId: string, id: string, action: string, source?: string}) => Promise<{ok: boolean, error?: string, status?: string, debt?: any}>,
 * }}
 */
export function createDebtService({
    ledger,
    logger = console,
    now = () => Date.now(),
    pathExists = defaultPathExists,
} = {}) {
    if (!ledger || typeof ledger.debts !== 'function' || typeof ledger.append !== 'function') {
        throw new Error('欠账服务需要一个账本（ledger）');
    }
    /**
     * 这个会话的欠账清单（归约后的）。
     *
     * ★ 端口返回的不是数组（某些端口形态会返回 undefined）→ **统一成空数组**：
     *   否则调用方的 `.length` / `.map` 会当场炸（真机上 goal_debts 就是这么崩的）。
     *
     * @param {string} sessionId 会话 id。
     * @returns {Promise<any[]>}
     */
    const list = async (sessionId) => {
        const rows = await ledger.debts(sessionId);
        return Array.isArray(rows) ? rows : [];
    };

    /**
     * 这个会话**未清**的欠账。
     *
     * @param {string} sessionId 会话 id。
     * @returns {Promise<any[]>}
     */
    const open = async (sessionId) => openDebts(await list(sessionId));

    /**
     * 记一条欠账（**证据必填**；不合格就返回 error，不写账本）。
     *
     * @param {{sessionId: string, type: string, content: string, evidence: string, dueHint?: string, source?: string, check?: string, anchor?: object|null}} input
     * @returns {Promise<{ok: boolean, error?: string, debtId?: string, debt?: any}>}
     */
    const add = async ({ sessionId, type, content, evidence, dueHint = '', source = 'model', check = '', anchor = null }) => {
        let normalized;
        try {
            normalized = normalizeDebtInput({ type, content, evidence, dueHint, check });
        } catch (error) {
            return { ok: false, error: `欠账记不下来：${error?.message ?? error}（本次没有写入账本）` };
        }
        let existing = [];
        try {
            existing = await list(sessionId);
        } catch (error) {
            // ★ 账本读不出来（文件坏了 / 端口炸了）→ 说人话，**不写账本**。
            return {
                ok: false,
                error: `欠账记不下来：账本读不出来（${error?.message ?? error}）—— 本次没有写入账本`,
            };
        }
        const at = now();
        const id = makeDebtId(existing.length + 1, at);
        const entry = await ledger.append({
            goalId: sessionId,
            // ★ 欠账**不占修订号**（契约四段一个字都没改）。
            revision: await ledger.currentRevision(sessionId),
            at,
            kind: 'owe',
            reason: normalized.content,
            by: source === 'panel' ? 'user' : (source === 'auto' ? 'auto' : 'model'),
            debt: {
                id,
                type: normalized.type,
                content: normalized.content,
                evidence: normalized.evidence,
                dueHint: normalized.dueHint,
                status: 'open',
                source,
                // ★ `check` 必须**落盘**：它是去重键的一半（见 newAutoDebts）。
                //   不落盘 → 账本里那条的 check 是空串 → 每轮都判成「新的」→ 刷屏。
                check: normalized.check,
                // ★ 检索锚点（拿它能搜回当时的上下文；没有就是空锚点）。
                anchor: normalizeAnchor(anchor),
            },
        });
        logger?.debug?.(`[dsh-goal-guard] 记了一条欠账 ${id}（${normalized.type}）`);
        return { ok: true, debtId: id, debt: entry.debt, at };
    };

    /**
     * 处理一条欠账（done / doing / reopen）。
     *
     * @param {{sessionId: string, id: string, action: string, source?: string}} input
     * @returns {Promise<{ok: boolean, error?: string, status?: string, debt?: any}>}
     */
    const settle = async ({ sessionId, id, action, why = '', source = 'model' }) => {
        const debtId = typeof id === 'string' ? id.trim() : '';
        if (debtId === '') {
            return { ok: false, error: '需要写清处理的是哪一条（id 不能为空）' };
        }
        if (!DEBT_SETTLE_ACTIONS.includes(action)) {
            return {
                ok: false,
                error: `how 必须是 ${DEBT_SETTLE_ACTIONS.join(' / ')}`
                    + '（done = 清掉了 / doing = 在做了 / reopen = 撤销清账）',
            };
        }
        const debts = await list(sessionId);
        const debt = debts.find((item) => item.id === debtId);
        if (!debt) {
            return { ok: false, error: `这个会话没有 id 为 ${debtId} 的欠账（先用 goal_history 或面板看一眼 id）` };
        }
        // ★ 豁免（waive）：「我认了，保留」—— 必须写清理由（没有理由的豁免等于凭空消失一条账）。
        //   ★ 豁免**不再核对临时文件还在不在**（那正是死路：文件留着也能过），
        //   ★ 但会**留痕**（谁 / 什么时候 / 为什么都进账本），并且可以 reopen 撤销。
        //   ★ ★ **模型自己豁免的必须写清理由**（模型不能自己编一个「用户说的」理由），
        //     而且面板上会标成「待你确认」；
        //     **用户自己在面板上豁免的，理由可以留空**（可以为空，但**不许自动填一句假理由**）。
        const waiveReason = typeof why === 'string' ? why.trim() : '';
        const fromPanel = source === 'panel';
        if (action === 'waive' && !fromPanel && waiveReason.length < DEBT_WAIVE_REASON_MIN) {
            return {
                ok: false,
                error: `豁免这条欠账要写清为什么（why 至少 ${DEBT_WAIVE_REASON_MIN} 个字符）`
                    + '——「我认了，保留」也得有个说法，本次没有写入账本。',
            };
        }
        if (action === 'done' && debt.type === 'temp-file') {
            // ★ 已清必须**能核对**：临时文件类的核对口径就是「那个路径已经不在了」。
            //   文件还在 → 不许说清掉了。删除仍由用户确认，本功能不自动删。
            const target = String(debt.evidence ?? '').trim();
            if (target !== '' && pathExists(target)) {
                return {
                    ok: false,
                    error: `这条欠账的临时文件还在（${target}）：先删掉（或挪走）再清账。`
                        + '删除这一步仍要你自己确认 —— 本功能只记录，不会替你删东西。',
                };
            }
        }
        const at = now();
        // ★★ 2026-11-06 修（P3 真根因）：结算后应该是什么状态，**必须在写账本之前算好**。
        //
        //   以前这里 `status: 'open'` 是硬编码的，而真正的状态在 append 之后才算出来、
        //   只拿去打了一行日志 —— 于是**每条 settle 记录写进账本时状态还是 open**。
        //   归约（openDebts 只认 status !== 'done'）于是永远认为它没清，
        //   面板上「豁免/清账」点了也没用，欠账数量只增不减。
        //
        //   真机上观察到的证据（账本里同一条欠账的 3 条记录）：
        //     kind=owe    status=open  waivedBy=
        //     kind=settle status=open  waivedBy=model   ← 豁免了，状态却没变
        //     kind=settle status=open  waivedBy=model
        const nextStatus = (action === 'done' || action === 'waive')
            ? 'done'
            : (action === 'doing' ? 'doing' : 'open');
        await ledger.append({
            goalId: sessionId,
            revision: await ledger.currentRevision(sessionId),
            at,
            kind: 'settle',
            reason: action === 'waive'
                ? `waive（豁免）：${debt.content}｜原因：${waiveReason}`
                : `${action}：${debt.content}`,
            by: source === 'panel' ? 'user' : (source === 'auto' ? 'auto' : 'model'),
            debt: {
                id: debtId,
                type: debt.type,
                content: debt.content,
                evidence: debt.evidence,
                dueHint: debt.dueHint,
                status: nextStatus,
                action,
                settleHow: action,
                // ★ 豁免留痕：谁 / 什么时候 / 为什么。
                waivedBy: action === 'waive' ? (fromPanel ? 'user' : 'model') : '',
                waivedAt: action === 'waive' ? at : 0,
                waiveReason: action === 'waive' ? waiveReason : '',
                // ★ 模型自己豁免的 → **待用户确认**（面板上单列显示，不与用户豁免混在一起）。
                waivePending: action === 'waive' && !fromPanel,
            },
        });
        const status = (action === 'done' || action === 'waive')
            ? 'done'
            : (action === 'doing' ? 'doing' : 'open');
        logger?.debug?.(`[dsh-goal-guard] 欠账 ${debtId} → ${status}`);
        // ★ 2026-11-06 真机回归：以前这里直接返回**输入的那个 debt 对象**，
        //   它身上的 `settleHow` 还是旧的（豁免时是空串）→ 调用方据此判定
        //   「已清账 vs 已豁免」，于是**豁免也被说成「已清账」**，
        //   用户看不出这条到底是删掉了还是留痕豁免了。这里把结论跟着返回。
        return { ok: true, status, debt: { ...debt, settleHow: action, status } };
    };

    return { list, open, add, settle };
}

/**
 * 工具调用属于哪个目标（一次会话一份契约）。
 *
 * ★ 取 id 的优先级：宿主给工具的上下文里 `agent` 可能是 `{ session: { id } }`
 *   也可能直接是 `{ id }`；两种都得认，否则会话会掉进 'default' 那本账。
 *
 * @param {any} exec 宿主的执行上下文。
 * @returns {string}
 */
export function goalIdOf(exec = {}) {
    const agent = exec?.agent ?? null;
    const sessionId = agent?.session?.id ?? agent?.id ?? exec?.sessionId ?? exec?.session?.id ?? null;
    const id = String(sessionId ?? '').trim();
    return id === '' ? DEFAULT_GOAL_ID : id;
}

/**
 * 契约的一行中文摘要。
 * @param {any} contract
 * @returns {string}
 */
function contractLine(contract) {
    if (!contract) return '（无）';
    const parts = [];
    if (String(contract.objective ?? '').trim() !== '') parts.push(`目标：${contract.objective}`);
    if ((contract.allow?.length ?? 0) > 0) parts.push(`允许：${contract.allow.join('、')}`);
    if ((contract.deny?.length ?? 0) > 0) parts.push(`禁止：${contract.deny.join('、')}`);
    if ((contract.acceptance?.length ?? 0) > 0) parts.push(`验收：${contract.acceptance.join('、')}`);
    return parts.length > 0 ? parts.join('；') : '（空）';
}

/**
 * 时刻格式化（本地时区，`YYYY-MM-DD HH:MM:SS`）—— 工具返回消息里用。
 *
 * @param {number} at epoch 毫秒。
 * @returns {string} 坏值 → 「（时刻未知）」。
 */
function formatMoment(at) {
    const stamp = Number(at);
    if (!Number.isFinite(stamp) || stamp <= 0) return '（时刻未知）';
    const date = new Date(stamp);
    const pad = (value) => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
        + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * 跑证据命令的超时（毫秒）。超过就按失败处理 —— 挂死比失败更难排查。
 */
export const EVIDENCE_TIMEOUT_MS = 180000;

/**
 * **由宿主亲自**跑一条证据命令，拿真实退出码。
 *
 * ★ 为什么必须由宿主跑（2026-11-06 用户定的规矩）：
 *   「这个插件不能有纯自觉的部分」。里程碑是否完成不能由模型自称 ——
 *   模型那句「我跑过了测试」是不可核对的；**退出码是可核对的**。
 *
 * ★ 为什么不用 execSync：同步会卡住宿主事件循环，而证据命令可能跑几十秒。
 *
 * @param {string} command 要跑的命令（走系统 shell，Windows 上是 pwsh/cmd）。
 * @param {string} cwd 工作目录（空 → 进程默认目录）。
 * @returns {Promise<{exitCode: number, output: string}>} 退出码 + 合并后的输出。
 */
export function runEvidenceCommand(command, cwd) {
    return new Promise((resolve) => {
        try {
            exec(
                command,
                {
                    cwd: cwd && cwd !== '' ? cwd : undefined,
                    timeout: EVIDENCE_TIMEOUT_MS,
                    maxBuffer: 4 * 1024 * 1024,
                    windowsHide: true,
                    shell: true,
                },
                (error, stdout, stderr) => {
                    const merged = `${stdout ?? ''}${stderr ?? ''}`.trim();
                    if (error) {
                        const rawCode = error?.code;
                        const exitCode = typeof rawCode === 'number' ? rawCode : 1;
                        resolve({
                            exitCode,
                            output: merged === '' ? String(error?.message ?? error) : merged,
                        });
                        return;
                    }
                    resolve({ exitCode: 0, output: merged });
                },
            );
        } catch (error) {
            resolve({ exitCode: 1, output: String(error?.message ?? error) });
        }
    });
}

/**
 * 这个会话的工作区根（**判定**允许范围够不够用的唯一依据）。
 *
 * ★ 相对路径写 allow 是最容易出事的写法：闸按「工作区根」判，
 *   根认不出来时**只能**判「不在允许范围内」→ 干不了活。
 *   所以这里把根和「根是不是可信的」一起给出去，交给调用方决定要不要提醒。
 *
 * @param {any} exec 宿主的执行上下文。
 * @returns {{root: string, trusted: boolean}}
 */
export function workspaceRootOf(exec = {}) {
    try {
        const detected = detectWorkspaceRoot(exec);
        const root = typeof detected?.root === 'string' ? detected.root.trim() : '';
        return { root, trusted: root !== '' && detected?.trusted !== false };
    } catch {
        return { root: '', trusted: false };
    }
}

/**
 * 这个调用方**能不能拿到** goal_declare 工具。
 *
 * ★ 为什么需要它（真机实测缺陷 B）：成员的工具白名单被剥掉了 goal_* →
 *   如果这时还拿「无契约硬闸」要求他先声明目标，就**死锁**了（他声明不了，
 *   闸又一直拦）。所以「要求先声明」之前必须先问一句：你声明得了吗？
 *
 * ★ 取值口径：
 *   - **拿不到这个工具**（`get('goal_declare')` 明确返回 undefined）→ **不能**声明
 *     → 降级放行并留痕（否则死锁）。
 *   - **查不到这个信息**（没有 tools 服务 / get 抛错）→ 按「能声明」处理
 *     → 走硬闸（宁可多问一句，也不要放过没声明就改东西）。
 *
 * @param {any} toolsService 宿主的 tools 服务（拿不到就按「查不到」处理）。
 * @param {any} execution 宿主给的执行上下文（里面有 agent）。
 * @returns {boolean}
 */
export function canDeclareGoalTools(toolsService, execution) {
    try {
        if (!toolsService || typeof toolsService.get !== 'function') return true;
        const agent = execution?.agent ?? null;
        if (!agent) return true;
        const found = toolsService.get('goal_declare', agent);
        // 明确拿不到（undefined / null）→ 他声明不了；其它情况（查不到 / 抛错）→ 假设能声明。
        return found !== undefined && found !== null;
    } catch {
        return true;
    }
}

/**
 * 声明即校验：当场指出「哪里写不对、应该怎么写」，并给一份可复制的修正版。
 *
 * ★ 只**提醒**，不拦：这份契约已经写进账本了（append-only，不能反悔），
 *   所以这里的作用是「让下一次修订一次改对」，不是「拦下这次」。
 *
 * @param {{allow?: string[], deny?: string[], workspaceRoot?: string, rootTrusted?: boolean}} input
 * @returns {{warnings: Array<{code: string, entry: string, hint: string, suggestion: string|null}>, suggestedAllow: string[]}}
 */
export function reviewContractPaths({ allow, deny, workspaceRoot = '', rootTrusted = true } = {}) {
    const warnings = [];
    const allowList = Array.isArray(allow) ? allow : [];
    const denyList = Array.isArray(deny) ? deny : [];
    const root = String(workspaceRoot ?? '').trim();
    const suggestedAllow = [];
    for (const entry of allowList) {
        const value = typeof entry === 'string' ? entry.trim() : '';
        if (value === '') continue;
        suggestedAllow.push(value);
        if (denyList.some((item) => String(item ?? '').trim() === value)) {
            warnings.push({
                code: 'allow-and-deny-overlap',
                entry: value,
                hint: `「${value}」同时出现在允许和禁止里：闸按禁止算，这条等于没写。`,
                suggestion: null,
            });
            continue;
        }
        if (value.includes('..')) {
            warnings.push({
                code: 'parent-path',
                entry: value,
                hint: `「${value}」带 .. ：闸按字面路径判，容易判到工作区外面去。`,
                suggestion: null,
            });
            continue;
        }
        if (!isAbsolutePath(value)) {
            if (root === '' || !rootTrusted) {
                warnings.push({
                    code: 'relative-allow',
                    entry: value,
                    hint: `「${value}」是相对路径：闸要按工作区根判，根认不出来时只能判「不在允许范围内」。`,
                    suggestion: root === '' ? null : `${normalizePath(root, root)}`,
                });
            } else {
                suggestedAllow[suggestedAllow.length - 1] = normalizePath(value, root);
            }
        }
    }
    return { warnings, suggestedAllow };
}

/**
 * 构造目标工具的定义（纯数据 + 处理器，不碰宿主）。
 * 导出它，是为了让「工具契约」能被测试直接断言，不必起一个真宿主。
 *
 * @param {{ledger: any, logger?: any, now?: () => number, onContractChanged?: (goalId: string, contract: object, entry: any) => void, onStatusChanged?: (goalId: string, status: {state: string, at: number|null, reason: string, by: string}) => void, approvalLookup?: (goalId: string, at: number) => {at: number, question: string}|null, onApprovalMissing?: (info: any) => void, nativeSync?: any}} deps
 * @returns {Array<{name: string, description: string, parameters: object, output: object, execute: Function}>}
 */
export function buildGoalToolDefinitions({
    ledger,
    logger = console,
    now = () => Date.now(),
    onContractChanged = null,
    onStatusChanged = null,
    approvalLookup = null,
    onApprovalMissing = null,
    nativeSync = null,
    // ★ 「这条路径还在吗」—— 清账时核对临时文件是不是真的删了（可注入，便于测试）。
    pathExists = defaultPathExists,
    // ★ 验收员（二审）：里程碑的证据跑通之后，再问一句「这份证据够不够证明这条结论」。
    //   注入回调而不是直接依赖 llm —— 工具层不该知道 critic 怎么实现（也便于测试）。
    //   签名：({milestone, evidence, exitCode, output, contract}) => Promise<{verdict, reason, degraded}>
    reviewEvidence = null,
    // ★ 用户最近一次发话的时刻（毫秒；0 = 这一轮没发话）。
    //   「用户当面确认」这条通道靠它把关：只有用户真的刚说过话，才允许 byUser 标记。
    //   ★ 由 index.js 注入（它手上有 userSpokeAt 台账），工具层自己**不知道**这件事。
    userSpokeAtLookup = null,
} = {}) {
    if (!ledger || typeof ledger.append !== 'function') {
        throw new Error('工具需要一个账本（ledger）');
    }
    // ★ 欠账服务：模型侧（goal_owe / goal_settle）与面板侧共用**同一份**判定。
    const debts = createDebtService({ ledger, logger, now, pathExists });

    /**
     * 契约写进账本后**同步**通知守卫更新内存快照。
     *
     * ★ 为什么必须同步（真机实测出来的 bug）：守卫查的是内存快照（Map），
     *   以前只有**异步**的 refreshContract 会更新它 → goal_declare 返回时
     *   快照还是旧的 → **紧接着的下一个动作仍被判「没有契约」被拦下**
     *   （实测：声明成功（revision 1）后下一个写操作仍被 no-contract 拦）。
     *   回调失败只 warn：守卫会退回异步刷新，不影响这次声明已经写进账本。
     */
    const notifyContractChanged = (goalId, contract, entry) => {
        if (typeof onContractChanged !== 'function') return;
        try {
            onContractChanged(goalId, contract, entry);
        } catch (error) {
            logger?.warn?.(
                `[dsh-goal-guard] 契约快照更新失败（守卫将退回异步刷新）: ${error?.message ?? error}`,
            );
        }
    };

    /** 出错时的统一返回：可读中文 + 不写账本。 */
    const failure = (goalId, message) => ({
        ok: false,
        status: 'error',
        goalId,
        message,
    });

    /**
     * 目标状态变了之后**同步**通知外部（服务快照 / 面板）。
     *
     * ★ 为什么和 notifyContractChanged 分开：契约变了与状态变了是**两件事** ——
     *   完成目标时契约四段一个字都没改，但状态从「进行中」变成了「已完成」。
     *   回调失败只 warn（不影响这次完成已经写进账本）。
     *
     * @param {string} goalId
     * @param {{state: string, at: number|null, reason: string, by: string}} status
     */
    const notifyStatusChanged = (goalId, status) => {
        if (typeof onStatusChanged !== 'function') return;
        try {
            onStatusChanged(goalId, status);
        } catch (error) {
            logger?.warn?.(
                `[dsh-goal-guard] 目标状态快照更新失败（不影响完成记录）: ${error?.message ?? error}`,
            );
        }
    };

    /**
     * 收尾原生目标（**降级方向保守**：失败只降级，不影响看板的完成记录）。
     *
     * @param {{exec: any}} input
     * @returns {Promise<{status: string, reason: string, phase: string}>}
     */
    const completeNativeGoal = async ({ exec }) => {
        if (!nativeSync || typeof nativeSync.complete !== 'function') {
            return { status: 'degraded', reason: '原生目标联动通道不可用', phase: '' };
        }
        try {
            const result = await nativeSync.complete({ exec });
            return {
                status: String(result?.status ?? 'degraded'),
                reason: String(result?.reason ?? ''),
                phase: String(result?.view?.phase ?? ''),
            };
        } catch (error) {
            logger?.warn?.(
                `[dsh-goal-guard] 原生目标收尾异常（降级，看板完成记录照写）: ${error?.message ?? error}`,
            );
            return { status: 'degraded', reason: String(error?.message ?? error), phase: '' };
        }
    };

    /**
     * 把看板目标同步到**原生目标**（goals 服务）—— 一次调用，**绝不抛穿**。
     *
     * ★ 为什么放在这里：声明/修订**落账之后**才同步 —— 看板写入永远优先，
     *   原生同步失败只降级、只提示，**不回滚看板**。
     * ★ 开关关着 / 没有 goals 服务 / 不是主会话 → 这里什么都不做（逐字等于改动前）。
     *
     * @param {{objective: string, exec: any}} input
     * @returns {Promise<string|null>} 给模型看的一句人话（没有同步就 null）。
     */
    const syncNativeGoal = async ({ objective, exec }) => {
        if (!nativeSync || typeof nativeSync.sync !== 'function') return null;
        try {
            const result = await nativeSync.sync({ objective, exec });
            const text = nativeGoalMessage(result);
            return text ?? null;
        } catch (error) {
            // ★ 同步器自己已经兜过一遍了；这里再兜一层：原生目标出问题**不许**影响看板。
            logger?.warn?.(
                `[dsh-goal-guard] 原生目标同步异常（降级，不影响看板）: ${error?.message ?? error}`,
            );
            return '原生目标联动降级（不影响看板）';
        }
    };

    // ── goal_declare ────────────────────────────────────────────────────────
    const handleDeclare = async (args = {}, exec = {}) => {
        const goalId = goalIdOf(exec);
        let contract;
        try {
            contract = normalizeContract(args, emptyContract());
        } catch (error) {
            return failure(goalId, `目标契约格式不对：${error?.message ?? error}（本次没有写入账本）`);
        }
        if (contractIsEmpty(contract)) {
            return failure(goalId, '目标契约不能是空的：至少写 objective，或 allow / deny / acceptance 之一（本次没有写入账本）');
        }
        const current = await ledger.read(goalId);
        const revision = (await ledger.currentRevision(goalId)) + 1;
        const kind = current ? 'amend' : 'declare';
        const reason = current
            ? 'goal_declare 重复调用：未提供修改理由，按修订记账'
            : '首次声明目标契约';
        // ★ 人话一句（可选）：面板默认显示它，台账原文一个字不动。
        const plain = typeof args?.plainReason === 'string' ? args.plainReason.trim() : '';
        const entry = await ledger.append({
            goalId,
            revision,
            at: now(),
            kind,
            // ★ 声明 / 修订 = **重新开工** → 状态回到「进行中」。
            //   （目标完成之后再声明一次，状态就从「已完成」变回「进行中」，
            //     而且账本里**留了这条记录** —— 谁改的状态、什么时候改的，查得到。）
            state: 'active',
            from: current,
            to: contract,
            reason,
            by: 'model',
            ...(plain === '' ? {} : { plain }),
        });
        // 快照同步更新：守卫下一眼就能看到这份契约（不等异步刷新）。
        notifyContractChanged(goalId, entry.to, entry);
        // 原生目标联动（开关关着 / 没有 goals 服务 / 不是主会话 → 什么都不做）。
        const nativeNote = await syncNativeGoal({ objective: contract.objective, exec });
        const prefix = current ? '目标契约已修订' : '目标契约已声明';
        // ★ 声明即校验：当场指出「哪里写不对、应该怎么写」，并给一份可复制的修正版。
        const workspace = workspaceRootOf(exec);
        const review = reviewContractPaths({
            allow: contract.allow,
            deny: contract.deny,
            workspaceRoot: workspace.root,
            rootTrusted: workspace.trusted,
        });
        const warnings = [...review.warnings];
        if (current) {
            warnings.unshift({
                code: 'duplicate-declare',
                entry: '',
                hint: '这个会话已经有目标契约了 —— 改它应该用 goal_amend（带理由），不是再声明一次。',
                suggestion: null,
            });
        }
        return {
            ok: true,
            status: 'ok',
            goalId,
            revision: entry.revision,
            kind: entry.kind,
            plain: entry.plain ?? '',
            warnings,
            suggestedAllow: review.suggestedAllow,
            message: `${prefix}（revision ${entry.revision}）。${contractLine(entry.to)}。`
                + '后续所有改动都要落在这份契约里；要改它请调用 goal_amend 并写清理由。'
                + (entry.plain ? '（已记一句人话，面板默认显示它）' : '')
                + (nativeNote ? `（${nativeNote}）` : '')
                + (warnings.length > 0
                    // ★★ 2026-11-06 修（P5）：以前这里只拼 `w.code`（键名），人看见的是
                    //   「有 2 条提醒（relative-allow、relative-allow）」——
                    //   既不知道哪一条有问题，也拿不到该改成什么，等于让人对着一串代号干瞪眼。
                    //   现在每条都带上 hint（哪里不对）和 suggestion（该改成什么）；
                    //   suggestion 为 null 时**明说为什么给不出**，而不是留个空白。
                    ? `⚠ 有 ${warnings.length} 条提醒，逐条如下：\n`
                        + warnings.map((w) => {
                            const head = w.entry === '' ? `· [${w.code}]` : `· [${w.code}] ${w.entry}`;
                            const hint = w.hint ? `\n    哪里不对：${w.hint}` : '';
                            const fix = w.suggestion
                                ? `\n    建议改成：${w.suggestion}`
                                : '\n    给不出自动建议：认不出工作区根，请写成绝对路径';
                            return head + hint + fix;
                        }).join('\n')
                        + (review.suggestedAllow.length > 0
                            ? `\n\n建议的完整 allow 清单（整份复制去 goal_amend）：\n${review.suggestedAllow.map((v) => `  - ${v}`).join('\n')}`
                            : '')
                    : ''),
        };
    };

    // ── goal_amend ──────────────────────────────────────────────────────────
    const handleAmend = async (args = {}, exec = {}) => {
        const goalId = goalIdOf(exec);
        const reason = typeof args?.reason === 'string' ? args.reason.trim() : '';
        if (reason.length < REASON_MIN_LENGTH) {
            return failure(
                goalId,
                `goal_amend 需要一个至少 ${REASON_MIN_LENGTH} 个字符的理由`
                + `${reason.length > 0 ? `（现在只有 ${reason.length} 个）` : '（现在是空的）'}`
                + '：没有理由的修订不算数，本次没有写入账本。',
            );
        }
        const patch = {};
        for (const field of CONTRACT_FIELDS) {
            if (args?.[field] !== undefined) patch[field] = args[field];
        }
        if (Object.keys(patch).length === 0) {
            return failure(goalId, 'goal_amend 没有带上任何要改的内容（objective / allow / deny / acceptance 至少给一个）');
        }
        const current = await ledger.read(goalId);
        if (!current) {
            return failure(goalId, '这个会话还没有目标契约：先用 goal_declare 声明，再修订');
        }
        let next;
        try {
            next = normalizeContract(patch, current);
        } catch (error) {
            return failure(goalId, `修订内容格式不对：${error?.message ?? error}（本次没有写入账本）`);
        }
        const changed = diffContracts(current, next);
        // ★★ 空修订硬拒绝（2026-11-06，用户抓到的绕过路径）：
        //   我用「内容原样再传一遍」的 amend 把修订号 +1，只为触发浮窗 ——
        //   但实际发生的是「某条里程碑完成了」，不是「目标变了」。
        //   标准：里程碑完成 / 进展 → goal_milestone；只有目标本身（范围 / 验收 / 方向）
        //   真的变了才该 goal_amend。**必须在写账本之前拒**，否则修订号会被噪音污染。
        if (Object.keys(changed).length === 0) {
            return failure(
                goalId,
                '拒绝：这次修订**没有任何字段真的变化**（没有写入账本，修订号也不会 +1）。'
                + '里程碑完成或进展请用 goal_milestone；'
                + '只有目标本身（范围 / 验收 / 方向）真的变了才该用 goal_amend。',
            );
        }
        const objectiveChanged = changed.objective !== undefined;
        const revision = (await ledger.currentRevision(goalId)) + 1;
        const at = now();
        const plain = typeof args?.plainReason === 'string' ? args.plainReason.trim() : '';
        // ★ 「用户同意过」的系统证据：**只标记，不拦截**。
        //   守卫看到问句卡就记一条（卡弹过 + 问题原文 + 时刻）；这里按 30 分钟窗口找最近一张。
        //   找不到 → 条目带 missingCard，并落一条判定记录（口头同意也合法）。
        let userApproved = null;
        if (objectiveChanged && typeof approvalLookup === 'function') {
            try {
                const found = approvalLookup(goalId, at);
                if (found && Number.isFinite(Number(found.at))) {
                    userApproved = { at: Number(found.at), question: String(found.question ?? '') };
                }
            } catch (error) {
                logger?.warn?.(
                    `[dsh-goal-guard] 问句卡查询失败（按没有卡处理）: ${error?.message ?? error}`,
                );
            }
        }
        const missingCard = objectiveChanged && userApproved === null;
        const entry = await ledger.append({
            goalId,
            revision,
            at,
            kind: 'amend',
            // ★ 修订 = 重新开工 → 状态回到「进行中」（完成过再修订 likewise）。
            state: 'active',
            from: current,
            to: next,
            reason,
            by: 'model',
            ...(plain === '' ? {} : { plain }),
            ...(userApproved === null ? {} : { userApproved }),
            ...(missingCard ? { missingCard: true } : {}),
        });
        // 快照同步更新：守卫下一眼就能看到修订后的契约（不等异步刷新）。
        notifyContractChanged(goalId, entry.to, entry);
        if (missingCard && typeof onApprovalMissing === 'function') {
            try {
                onApprovalMissing({ goalId, at, entry });
            } catch (error) {
                logger?.warn?.(
                    `[dsh-goal-guard] 「目标改了却没有问句卡」留痕失败（不影响修订）: ${error?.message ?? error}`,
                );
            }
        }
        // ★ 原生目标联动：**只有 objective 变了**才碰原生目标
        //   （allow / deny 的微调不触碰原生目标 —— 原生那边跑的是目标文本）。
        const nativeNote = objectiveChanged
            ? await syncNativeGoal({ objective: next.objective, exec })
            : null;
        const changedText = Object.keys(changed).length > 0
            ? Object.keys(changed).join('、')
            : '无实质变化';
        // ★ 修订也当场校验：改完还是不对的话，在这里就说清楚。
        const workspace = workspaceRootOf(exec);
        const review = reviewContractPaths({
            allow: next.allow,
            deny: next.deny,
            workspaceRoot: workspace.root,
            rootTrusted: workspace.trusted,
        });
        return {
            ok: true,
            status: 'ok',
            goalId,
            revision: entry.revision,
            kind: entry.kind,
            plain: entry.plain ?? '',
            warnings: review.warnings,
            suggestedAllow: review.suggestedAllow,
            message: `目标契约已修订（revision ${entry.revision}，改动：${changedText}）。理由：${reason}`
                + (entry.plain ? '（已记一句人话，面板默认显示它）' : '')
                + (nativeNote ? `（${nativeNote}）` : '')
                + (review.warnings.length > 0
                    ? `⚠ 有 ${review.warnings.length} 条提醒（${review.warnings.map((w) => w.code).join('、')}）：`
                        + '照 warnings 里的 suggestion 改一版，用 suggestedAllow 整份复制去 goal_amend。'
                    : ''),
        };
    };

    // ── goal_ack ────────────────────────────────────────────────────────────
    const handleAck = async (args = {}, exec = {}) => {
        const goalId = goalIdOf(exec);
        const reason = typeof args?.reason === 'string' ? args.reason.trim() : '';
        if (reason === '') {
            return failure(goalId, 'goal_ack 需要写清这次探索为什么在允许范围内（reason 不能为空）');
        }
        // ★★ 2026-11-06 修（P2 死锁）：**没有契约时，ack 必须成功**。
        //
        //   原来这里直接 failure「先用 goal_declare 声明，再记录放行」，
        //   而每轮注入又说「要改就 goal_amend，不改就 goal_ack」——
        //   于是形成死锁：想 ack 被要求先 declare，不 declare 又被记欠账。
        //   另一个会话的实录：goal_ack 连续失败，欠账从 1 条涨到 7 条。
        //
        //   语义上也说得通：ack 的意思是「**契约仍然准确**」——
        //   本来就没有契约，就没有「准不准确」可对账，**直接成功、不写账本**。
        //   不写账本是对的：没有 from/to 的 ack 记录会让归约多出一条无意义的空契约。
        const current = await ledger.read(goalId);
        if (!current) {
            // ★ 2026-11-10 修 P0-5（验收员点名「ack 真写账本」）：
            //   原来这里直接返回「视为成功（**未写账本**）」——契约语义上没错（避免空契约记录），
            //   但真机后果是：账本里一个字都没有，事后既查不到「它到底对账过没有」，
            //   也没法把它当「这一轮用户发过话」的证据。现在补一条**只记事实、不带契约**的 ack。
            let appended = null;
            try {
                appended = await ledger.append({
                    goalId,
                    revision: await ledger.currentRevision(goalId),
                    at: now(),
                    kind: 'ack',
                    from: null,
                    to: null,
                    reason,
                    by: 'model',
                });
            } catch (error) {
                // 落盘失败不许让 ack 本身失败（否则又是个「点了没反应」的死锁）。
                logger?.warn?.(`[dsh-goal-guard] 无契约时的 ack 留痕失败（不影响本次成功）: ${error?.message ?? error}`);
            }
            return {
                ok: true,
                status: 'ok',
                goalId,
                revision: await ledger.currentRevision(goalId),
                kind: 'ack',
                message: '这个会话本来就没有目标契约，所以不需要对账 —— 这次 goal_ack 视为成功'
                    + (appended ? '，并已在账本里留了一条对账记录（不带契约，只证明「我对过账了」）。' : '（留痕失败，但不影响本次结果）。')
                    + '如果确实要立契约，再用 goal_declare。',
            };
        }
        const revision = await ledger.currentRevision(goalId);
        const entry = await ledger.append({
            goalId,
            revision,
            at: now(),
            kind: 'ack',
            from: current,
            to: current,
            reason,
            by: 'model',
        });
        return {
            ok: true,
            status: 'ok',
            goalId,
            revision: entry.revision,
            kind: entry.kind,
            message: `已记录一次「允许范围内的探索」（revision 不变，仍是 ${entry.revision}）。理由：${reason}`,
        };
    };

    // ── goal_milestone ──────────────────────────────────────────────────────
    const handleMilestone = async (args = {}, exec = {}) => {
        const goalId = goalIdOf(exec);
        const what = typeof args?.what === 'string' ? args.what.trim() : '';
        if (what === '') {
            return failure(goalId, 'goal_milestone 要写清「干成了什么」（what 不能为空）');
        }
        const current = await ledger.read(goalId);
        if (!current) {
            return failure(goalId, '这个会话还没有目标契约：先用 goal_declare 声明，再记进展');
        }
        // ★ 里程碑**不改契约、不占修订号**：修订号沿用当前的。
        const revision = await ledger.currentRevision(goalId);
        const plain = typeof args?.plainReason === 'string' ? args.plainReason.trim() : '';
        const entry = await ledger.append({
            goalId,
            revision,
            at: now(),
            kind: 'milestone',
            from: current,
            to: current,
            reason: what,
            what,
            by: 'model',
            ...(plain === '' ? {} : { plain }),
        });
        return {
            ok: true,
            status: 'ok',
            goalId,
            revision: entry.revision,
            kind: entry.kind,
            what: entry.what ?? what,
            plain: entry.plain ?? '',
            message: `已记一条进展（修订号不变，仍是 ${entry.revision}）：${what}`
                + (entry.plain ? `（${entry.plain}）` : ''),
        };
    };

    // ── goal_accept（带证据的里程碑完成）──────────────────────────────────
    /**
     * 标记**某一条验收条件**完成 —— 必须带一条宿主亲自跑过、退出码为 0 的证据。
     *
     * ★ 为什么这个工具必须存在（2026-11-06 用户抓到的洞）：
     *   以前「里程碑完成」这个动作**对模型根本不存在** —— `accept` 事件只有面板能写，
     *   于是我只能拿 goal_amend 去凑效果，结果出现「目标被改了、里程碑那一条还是未完成」。
     *
     * ★ 三条硬规矩（缺一条这个工具就白做）：
     *   1. **证据由宿主执行**，退出码说了算；模型自称「跑过了」不算数。
     *   2. **不改契约、不占修订号** —— 里程碑完成永远不该让目标文本变化。
     *   3. 证据没通过就**拒绝**并回真实输出，不许记账。
     *
     * @param {any} args 工具参数（index 从 1 起；evidence 是命令）。
     * @param {any} execCtx 执行上下文。
     * @returns {Promise<any>} 工具返回值。
     */
    const handleAccept = async (args = {}, execCtx = {}) => {
        const goalId = goalIdOf(execCtx);
        const current = await ledger.read(goalId);
        if (!current) {
            return failure(goalId, '这个会话还没有目标契约：先用 goal_declare 声明，再标里程碑完成');
        }
        const acceptance = Array.isArray(current.acceptance) ? current.acceptance : [];
        if (acceptance.length === 0) {
            return failure(goalId, '这份契约没有任何验收条件（acceptance 是空的），先补上再标里程碑');
        }
        const humanIndex = Number(args?.index);
        if (!Number.isFinite(humanIndex) || humanIndex < 1 || humanIndex > acceptance.length) {
            return failure(
                goalId,
                `里程碑序号必须是 1~${acceptance.length}（这份契约有 ${acceptance.length} 条验收条件）`,
            );
        }
        const zeroIndex = Math.floor(humanIndex) - 1;
        const text = String(acceptance[zeroIndex] ?? '');
        const evidence = typeof args?.evidence === 'string' ? args.evidence.trim() : '';
        // ★ 撤销：标错了 / 证据对不上，就把这条勾掉。
        //   撤销**不需要证据**（错的是我，不需要证明什么），但**要理由**（留痕可追溯）。
        if (args?.revoke === true) {
            const revokeReason = typeof args?.reason === 'string' ? args.reason.trim() : '';
            if (revokeReason.length < REASON_MIN_LENGTH) {
                return failure(
                    goalId,
                    `撤销里程碑要写清理由（至少 ${REASON_MIN_LENGTH} 个字符）：`
                    + '撤销会改「这条算不算完成」，必须留下为什么撤的痕迹。',
                );
            }
            const revision = await ledger.currentRevision(goalId);
            const entry = await ledger.append({
                goalId,
                revision,
                at: now(),
                kind: 'accept',
                from: current,
                to: current,
                reason: `撤销里程碑 ${humanIndex}：${revokeReason}`,
                by: 'model',
                accept: { index: zeroIndex, checked: false, text, evidence: '', exitCode: -1 },
            });
            return {
                ok: true,
                status: 'ok',
                goalId,
                revision: entry.revision,
                kind: entry.kind,
                milestone: Math.floor(humanIndex),
                milestoneText: text,
                message: `已撤销里程碑 ${humanIndex}（修订号不变，仍是 ${entry.revision}）：${text}`
                    + `｜理由：${revokeReason}`,
            };
        }
        // ★★ 用户当面确认这条通道（2026-11-06 用户质问后补上）。
        //
        //   用户原话：「里程碑的完成勾选不是你可以直接用工具更新的吗？」
        //   —— 是，但以前**只有**「带可重跑证据」这一条路。用户本人在场说「过了」，
        //   那是比任何证据都高的权威，却因为验收员看不见对话而勾不上。
        //
        //   ★ 凭什么防止模型滥用：**必须用户这一轮真的发过话**（10 分钟内）。
        //     用户没发话时传 byUser=true 会被直接拒绝 —— 模型不能替用户说「过了」。
        //     这条判断由 index.js 注入（它手上有 userSpokeAt 台账），工具层自己不知道。
        if (args?.byUser === true) {
            const spokeAt = typeof userSpokeAtLookup === 'function'
                ? Number(userSpokeAtLookup(goalId))
                : 0;
            const fresh = Number.isFinite(spokeAt) && spokeAt > 0
                && now() - spokeAt <= USER_CONFIRM_WINDOW_MS;
            if (!fresh) {
                return failure(
                    goalId,
                    '不能在用户没发话的时候替他说「这条过了」——这是**用户本人的确认**，'
                    + '不是模型能代劳的。要么等用户说一句，要么走带证据的那条路。',
                );
            }
            const revision = await ledger.currentRevision(goalId);
            const entry = await ledger.append({
                goalId,
                revision,
                at: now(),
                kind: 'accept',
                from: current,
                to: current,
                reason: '用户当面确认这条里程碑已完成（byUser 通道，不需要模型提供证据）',
                by: 'user',
                accept: { index: zeroIndex, checked: true, text, evidence: '', exitCode: -1 },
            });
            return {
                ok: true,
                status: 'ok',
                goalId,
                revision: entry.revision,
                kind: entry.kind,
                milestone: Math.floor(humanIndex),
                milestoneText: text,
                message: `里程碑 ${humanIndex} 已按**用户当面确认**记为完成`
                    + `（修订号不变，仍是 ${entry.revision}）：${text}`,
            };
        }
        if (evidence === '') {
            return failure(
                goalId,
                '里程碑完成**必须带 evidence**：一条宿主能亲自重跑、退出码为 0 的命令。'
                + '举不出可核对的证据就不算完成；如果是要撤销，请带 revoke:true + reason。'
                + '★ 如果是**用户本人当面确认**了这条已做到，请带 byUser:true（不用证据）。',
            );
        }
        // ★★ 补证次数闸（契约第④条最后一句：**模型不许自己放过**）。
        //
        //   以前失败什么都不记，于是"补证 2 次仍不过就升级给用户"只是句空话 ——
        //   我可以无限重试，直到某次碰巧通过为止。现在每次被拒都落一条 reject 记录，
        //   数到 MAX_ACCEPT_ATTEMPTS（2）就不许再自己试，必须交给用户拍板。
        //
        //   ★ 放在跑命令**之前**：升级之后连命令都不跑了（省时间，也断了"再试一次"的念头）。
        //   ★ 撤销不受它限制：用户随时可以把一条里程碑撤掉，那不是"再试一次"。
        const historyEntries = await ledger.history(goalId);
        const rejectedBefore = countRejections(historyEntries, zeroIndex);
        if (rejectedBefore >= MAX_ACCEPT_ATTEMPTS) {
            return failure(
                goalId,
                `这条里程碑已经补证 ${rejectedBefore} 次都没通过，按契约**已经升级给用户拍板了** ——`
                + '我不该再自己试（再试就是「自己放过」）。请让用户决定：'
                + '换一种证据、调整这条验收条件、或者判定它已经做到。',
            );
        }

        /**
         * 把这次「被拒」记进账本（失败也要留痕，否则数不出补证了几次）。
         *
         * ★ 它**不算完成**：`reduceAcceptanceChecks` 只认 kind === 'accept'。
         * ★ 记账本身失败也不许影响这次拒绝的返回（拒绝的理由比记账更重要）。
         *
         * @param {string} why 被拒原因（人话）。
         * @param {number} exitCode 真实退出码（没跑到命令时给 -1）。
         * @param {string} evidenceUsed 这次用的证据命令。
         * @returns {Promise<void>}
         */
        const recordReject = async (why, exitCode, evidenceUsed) => {
            try {
                await ledger.append({
                    goalId,
                    revision: await ledger.currentRevision(goalId),
                    at: now(),
                    kind: 'reject',
                    from: current,
                    to: current,
                    reason: why,
                    by: 'model',
                    accept: {
                        index: zeroIndex,
                        checked: false,
                        text,
                        evidence: evidenceUsed,
                        exitCode,
                    },
                });
            } catch {
                // 记账失败不影响这次拒绝
            }
        };
        // ★ 宿主亲自跑 —— 模型说「我跑过了」不算数，退出码说了算。
        //
        // ★★ cwd 必须**如实回显**（2026-11-06 真机踩过）：证据命令在宿主的
        //    进程工作目录下执行，那个目录**不一定是会话工作区**。模型写
        //    `node --test plugins/xxx/test/` 这种相对路径会直接找不到文件，
        //    而报错只说「could not find」，看不出是目录问题。
        //    所以把 cwd 一起返回，模型下一眼就知道该用绝对路径。
        const evidenceCwd = workspaceRootOf(execCtx).root || process.cwd();
        const run = await runEvidenceCommand(evidence, evidenceCwd);
        if (run.exitCode !== 0) {
            await recordReject(`证据没通过（退出码 ${run.exitCode}）：${evidence}`, run.exitCode, evidence);
            return failure(
                goalId,
                `证据没通过（退出码 ${run.exitCode}），这条里程碑**不算完成**（没有写入账本）。`
                + `命令执行目录：${evidenceCwd}`
                + `（涉及文件时请用**绝对路径**，相对路径是按这个目录算的）。`
                + `这是第 ${rejectedBefore + 1} 次被拒，最多 ${MAX_ACCEPT_ATTEMPTS} 次——`
                + `过了上限就该交给用户拍板，不许自己一遍遍试。`
                + `真实输出：${run.output.slice(-600) || '(无输出)'}`,
            );
        }
        // ★★ 二审：退出码只证明「命令跑通了」，证明不了「跑通的命令证明了这条结论」。
        //   （2026-11-06 实测过这个洞：拿「查某个字段存在」的命令去标「行为正确」的里程碑，
        //    退出码确实是 0，但那句话根本没被证明。）
        let reviewNote = '';
        if (typeof reviewEvidence === 'function') {
            let review = null;
            try {
                review = await reviewEvidence({
                    milestone: text,
                    evidence,
                    exitCode: run.exitCode,
                    output: run.output,
                    contract: current,
                });
            } catch (error) {
                // 二审自己崩了不该让正确的工作白做 —— 按「未评审」放行并**如实标注**。
                // ★★ 2026-11-07 修：这里原来只设了 `degraded`，没设 `error`，
                //   导致下面「⚠ 验收员失效」那个分支**永远不成立**（死代码）——
                //   用户问「验收员那个欠账是不是问题」时才查出来。
                //   现在带上 `error: true`，账本才会写出「⚠ 验收员失效…没经过有效二审」，
                //   而不是跟「用户在设置里主动关掉二审」混成同一句话。
                review = {
                    verdict: 'pass',
                    reason: `验收员调用出错：${String(error?.message ?? error)}`,
                    degraded: true,
                    error: true,
                };
            }
            if (review && review.verdict === 'insufficient') {
                await recordReject(
                    `验收员说证据不够：${review.reason || '(没给理由)'}`,
                    run.exitCode,
                    evidence,
                );
                return failure(
                    goalId,
                    `证据跑通了（退出码 0），但**验收员说这份证据不够**，所以这条里程碑仍算未完成`
                    + `（没有写入账本）。它的理由：${review.reason || '(没给理由)'}`
                    + `｜这是第 ${rejectedBefore + 1} 次被拒（最多 ${MAX_ACCEPT_ATTEMPTS} 次）。`
                    + `请换一条能直接证明这条结论的命令再试。`,
                );
            }
            // ★★ 2026-11-07 收尾（用户报的问题）：验收员**出错**时仍然放行
            //   （改成 fail-closed 会让一次网络抖动卡死工作流），但**必须在账本里留下醒目标记** ——
            //   原来只写「未评审」，和「用户在设置里主动关掉二审」分不开，等于静默。
            //   现在出错时带 ⚠ 前缀，读账本一眼能看出这次是「验收员坏了」而不是「你没开」。
            //   ★ 想挂到面板上（记一条欠账）需要把 debts 穿过三层依赖（index → registerGoalTools
            //     → buildGoalToolDefinitions），而 reviewEvidence 又在挂载主链文本区间里，
            //     加 await 会触发「挂载链不许 await」守卫 —— 所以先用账本标记，未做欠账。
            reviewNote = review?.degraded
                ? (review?.error
                    ? `⚠ 验收员失效（${review?.reason || '未知原因'}）—— 这份证据**没有经过有效二审**`
                    : `验收员未评审（${review?.reason || '未知原因'}）`)
                : `验收员通过${review?.reason ? `：${review.reason}` : ''}`;
        } else {
            reviewNote = '未配置验收员（只校验了退出码）';
        }
        // ★ 里程碑不改契约、不占修订号：修订号沿用当前的。
        const revision = await ledger.currentRevision(goalId);
        const entry = await ledger.append({
            goalId,
            revision,
            at: now(),
            kind: 'accept',
            from: current,
            to: current,
            reason: `里程碑 ${humanIndex} 已完成（证据退出码 0）：${evidence}｜${reviewNote}`,
            by: 'model',
            accept: {
                index: zeroIndex,
                checked: true,
                text,
                evidence,
                exitCode: run.exitCode,
            },
        });
        return {
            ok: true,
            status: 'ok',
            goalId,
            revision: entry.revision,
            kind: entry.kind,
            milestone: Math.floor(humanIndex),
            milestoneText: text,
            evidence,
            exitCode: 0,
            cwd: evidenceCwd,
            reviewNote,
            message: `里程碑 ${humanIndex} 已完成（修订号不变，仍是 ${entry.revision}）：${text}`
                + `｜证据已由宿主执行，退出码 0（执行目录 ${evidenceCwd}）｜${reviewNote}`,
        };
    };

    // ── goal_owe / goal_settle（欠账清单） ──────────────────────────────────
    //
    // ★ 两条硬规矩：
    //   ① **证据必填**：没有可核对的位置（路径 / 命令 / 链接）就不记 ——
    //      「欠着」必须有出处，否则清单很快就变成一堆没法核对的空话。
    //   ② **未知键一律拒收**：模型多传一个字段就拒（白名单校验），
    //      不给「顺手塞点别的东西进来」留门。
    const handleOwe = async (args = {}, exec = {}) => {
        const goalId = goalIdOf(exec);
        const unknown = Object.keys(args ?? {}).filter((key) => !OWE_ALLOWED_KEYS.includes(key));
        if (unknown.length > 0) {
            return failure(
                goalId,
                `goal_owe 不接受这些字段：${unknown.join('、')}`
                + `（只接受 ${OWE_ALLOWED_KEYS.join(' / ')}）—— 本次没有写入账本。`,
            );
        }
        const result = await debts.add({
            sessionId: goalId,
            type: args?.type,
            content: args?.content,
            evidence: args?.evidence,
            dueHint: typeof args?.dueHint === 'string' ? args.dueHint : '',
            // ★ `check`（哪个自动检查项发现的）：可选，模型自己记的欠账留空。
            check: typeof args?.check === 'string' ? args.check : '',
            source: 'model',
        });
        if (!result.ok) return failure(goalId, result.error);
        const pending = openDebts(await debts.list(goalId));
        return {
            ok: true,
            status: 'ok',
            goalId,
            kind: 'owe',
            debtId: result.debtId,
            debtType: result.debt?.type ?? '',
            debtStatus: 'open',
            openCount: pending.length,
            debts: pending.map((debt) => debtSummary(debt)),
            message: `已记一条欠账（${debtKindLabel(result.debt?.type)}）：${result.debt?.content ?? ''}`
                + `｜证据：${result.debt?.evidence ?? ''}`
                + `${result.debt?.dueHint ? `｜什么时候还：${result.debt.dueHint}` : ''}`
                + `。欠账 id：${result.debtId}（清账用 goal_settle，id 填这个）。`
                + `这个会话现在有 ${pending.length} 条未清欠账。`,
        };
    };

    const handleSettle = async (args = {}, exec = {}) => {
        const goalId = goalIdOf(exec);
        const unknown = Object.keys(args ?? {}).filter((key) => !SETTLE_ALLOWED_KEYS.includes(key));
        if (unknown.length > 0) {
            return failure(
                goalId,
                `goal_settle 不接受这些字段：${unknown.join('、')}`
                + `（只接受 ${SETTLE_ALLOWED_KEYS.join(' / ')}）—— 本次没有写入账本。`,
            );
        }
        const result = await debts.settle({
            sessionId: goalId,
            id: args?.id,
            action: typeof args?.how === 'string' ? args.how.trim() : '',
            why: typeof args?.why === 'string' ? args.why : '',
            source: 'model',
        });
        if (!result.ok) return failure(goalId, result.error);
        const pending = openDebts(await debts.list(goalId));
        const actionText = result.status === 'done'
            ? (result.debt?.settleHow === 'waive' ? '已豁免（留痕：谁、什么时候、为什么都在账本里；reopen 可以撤销）' : '已清账')
            : (result.status === 'doing' ? '标记为在做了' : '撤销了清账（重新打开）');
        return {
            ok: true,
            status: 'ok',
            goalId,
            kind: 'settle',
            debtId: result.debt?.id ?? '',
            debtType: result.debt?.type ?? '',
            debtStatus: result.status,
            openCount: pending.length,
            debts: pending.map((debt) => debtSummary(debt)),
            message: `欠账 ${result.debt?.id ?? ''} ${actionText}：${result.debt?.content ?? ''}`
                + `。这个会话还剩 ${pending.length} 条未清欠账。`,
        };
    };

    // ── goal_complete ────────────────────────────────────────────────────────
    //
    // ★ 为什么要有这个工具（用户原话）：
    //   「你做完了目标是应该选择完成目标而不是取消掉目标同步吧？」
    //   「选项卡目标没有目标状态……不然就是无限循环无法结束了。」
    //   —— 以前五个工具**没有一个能结束目标**：联动一旦打开，DSH 原生目标
    //   永远没人去结 → 它一轮轮自动续跑（无限循环）。
    //   现在：标完成 = 写账本（完成时刻 + 原因）+ 把原生目标一并结掉。
    const handleComplete = async (args = {}, exec = {}) => {
        const goalId = goalIdOf(exec);
        const reason = typeof args?.reason === 'string' ? args.reason.trim() : '';
        if (reason.length < REASON_MIN_LENGTH) {
            return failure(
                goalId,
                `goal_complete 需要写清这个目标为什么算完成（reason 不能为空，且至少 ${REASON_MIN_LENGTH} 个字符）`
                + `${reason.length > 0 ? `（现在只有 ${reason.length} 个）` : '（现在是空的）'}`
                + '：没有理由的完成不算数，本次没有写入账本。',
            );
        }
        const current = await ledger.read(goalId);
        if (!current) {
            return failure(goalId, '这个会话还没有目标契约：还没有目标，无法完成（先用 goal_declare 声明，再完成目标）');
        }
        // ★ 重复完成：不许再写一条，也不许再调一次原生目标的 complete。
        const before = await ledger.state(goalId);
        if (before.state === 'complete') {
            return failure(
                goalId,
                '这个目标已经完成过了（账本里已有完成记录）：不用重复完成，本次没有写入账本。',
            );
        }
        // ★★★ 欠账硬闸：**有未清欠账就不许宣布完成**。
        //   收工的三个客观信号之一（另两个：归档 / turn 结束）。
        //   拒绝时**逐条列出**欠的是什么（类型 · 内容 · 证据 · 欠了多久），
        //   免得模型只知道「有欠账」却不知道该去清哪一条。
        const pendingDebts = await debts.open(goalId);
        if (pendingDebts.length > 0) {
            // ★ 2026-11-07 修 P0-1：**必须带 id** —— 不然用户拿不到 goal_settle 要的参数，目标永远关不掉。
    const idTag = (debt) => (String(debt?.id ?? '') === '' ? '' : `[${debt.id}] `);
    const lines = pendingDebts.map((debt) => `- ${idTag(debt)}${describeDebt(debt)}｜证据：${debt.evidence}`);
            // ★ 留痕（面板上查得到）：「尝试完成被拒 + 还欠哪几条」。
            //   只是拒一次却什么都不留 → 用户只看到工具返回的一句话，过会儿就忘了。
            try {
                const blockedAt = now();
                await ledger.append({
                    goalId,
                    revision: await ledger.currentRevision(goalId),
                    at: blockedAt,
                    kind: 'complete-blocked',
                    reason: `标完成被拒：这个目标还有 ${pendingDebts.length} 条欠账没清`,
                    by: 'model',
                    debt: {
                        id: `complete-${blockedAt.toString(36)}`,
                        type: '',
                        content: `标完成被拒（还有 ${pendingDebts.length} 条欠账没清）`,
                        evidence: pendingDebts.map((debt) => debt.evidence).join(','),
                        status: 'open',
                        source: 'complete-blocked',
                        count: pendingDebts.length,
                        items: pendingDebts.map((debt) => ({
                            id: String(debt.id ?? ''),
                            label: describeDebt(debt),
                        })),
                    },
                });
            } catch (error) {
                logger?.debug?.(`[dsh-goal-guard] complete-blocked 留痕失败（不影响拒绝本身）: ${error?.message ?? error}`);
            }
            return {
                ok: false,
                status: 'error',
                goalId,
                kind: 'complete',
                revision: await ledger.currentRevision(goalId),
                debts: pendingDebts.map((debt) => debtSummary(debt)),
                openCount: pendingDebts.length,
                message: `这个目标还不能标完成：还有 ${pendingDebts.length} 条欠账没清。\n${lines.join('\n')}\n`
                    + '先把这些欠账处理掉（做完了调 goal_settle 清账，id 见上），再调用 goal_complete。'
                    + '本次没有写入账本。',
            };
        }
        const at = now();
        const summary = typeof args?.summary === 'string' ? args.summary.trim() : '';
        // ★ `by` 记**谁**标的完成（主会话 / 子代理会话 / 拿不到 → unknown）。
        const source = typeof nativeSync?.describeSource === 'function'
            ? String(nativeSync.describeSource(exec))
            : 'unknown';
        const by = source === 'root' || source === 'member' ? source : 'unknown';
        const entry = await ledger.append({
            goalId,
            // ★ 完成**不占修订号**（契约四段一个字都没改）。
            revision: await ledger.currentRevision(goalId),
            at,
            kind: 'complete',
            state: 'complete',
            from: current,
            to: current,
            reason,
            by,
            ...(summary === '' ? {} : { summary }),
        });
        // 状态快照同步更新（面板 / 服务立刻能看到「已完成」）。
        notifyStatusChanged(goalId, { state: 'complete', at: entry.at, reason: entry.reason, by });
        // ★ 原生目标收尾：看板的完成记录**先写**（append-only，不能反悔），
        //   原生那边失败只降级 —— 但**必须如实说**（不许假称原生目标也完成了）。
        const native = await completeNativeGoal({ exec });
        const nativeNote = nativeCompleteMessage(native);
        return {
            ok: true,
            status: 'ok',
            goalId,
            revision: entry.revision,
            kind: entry.kind,
            state: 'complete',
            at: entry.at,
            reason: entry.reason,
            summary,
            degraded: native.status === 'degraded',
            native: { status: native.status, reason: native.reason, phase: native.phase },
            message: `目标已标记完成（${formatMoment(entry.at)}）：${reason}`
                + (summary ? `（${summary}）` : '')
                + `。${nativeNote}。`
                + '完成状态已写进账本；重新开工走 goal_declare / goal_amend 会把状态改回进行中。',
        };
    };

    // ── goal_history ────────────────────────────────────────────────────────
    const handleHistory = async (args = {}, exec = {}) => {
        const goalId = goalIdOf(exec);
        const limit = typeof args?.limit === 'number' && Number.isFinite(args.limit) && args.limit > 0
            ? Math.floor(args.limit)
            : undefined;
        // ★★ 2026-11-07 修（用户报的问题：模型看不到契约，标里程碑只能靠验收员拒因反推）：
        //   1) 以前直接 `ledger.history(goalId, limit)` —— 拿到的只是「最近 N 条」，
        //      而「开工前提醒」(brief) 这类自动简报会把真正的契约修订挤出视野。
        //      现在**取全量**、过滤掉 brief/ping 噪音，`limit` 只作用在**返回给模型的流水**上。
        //   2) 算勾选态必须看**全部** accept 记录（reduceAcceptanceChecks），所以不能截断，
        //      acceptance 永远按全量算。
        //   3) 额外返回：当前契约四段 + 每条验收项 + 是否已标 + 一行进度摘要。
        const all = await ledger.history(goalId);
        const NOISE = new Set(['brief', 'ping']);
        const entries = all.filter((entry) => !NOISE.has(String(entry?.kind ?? '')));
        const shown = typeof limit === 'number' ? entries.slice(-limit) : entries;
        let contract = null;
        for (const entry of all) {
            if (entry?.kind === 'declare' || entry?.kind === 'amend') {
                if (entry?.to && typeof entry.to === 'object') contract = entry.to;
            }
        }
        const text = Array.isArray(contract?.acceptance) ? contract.acceptance : [];
        // ★ 2026-11-09 修 P0-3a：把当前验收条件传进去，让 reduce 做**文本比对** ——
        //   不然 amend 一改契约，旧契约下标过的 ✅ 会按序号长到新条目上（今晚实测两次）。
        const checks = reduceAcceptanceChecks(all, text);
        const acceptance = text.map((line, index) => {
            const found = checks.get(index);
            return {
                index: index + 1,
                text: String(line),
                checked: found?.checked === true,
                evidence: found?.checked === true ? String(found.text ?? '') : '',
            };
        });
        const done = acceptance.filter((item) => item.checked).length;
        const acceptanceSummary = acceptance.length === 0
            ? '当前没有验收项。'
            : `验收进度 ${done}/${acceptance.length}：`
                + acceptance.map((item) => `${item.checked ? '✅' : '⬜'}${item.index}.${item.text}`).join(' ｜ ');
        if (entries.length === 0 && acceptance.length === 0) {
            return {
                ok: true,
                status: 'ok',
                goalId,
                count: 0,
                entries: [],
                contract: null,
                acceptance: [],
                acceptanceSummary,
                message: '这个会话还没有任何目标契约记录。',
            };
        }
        const lines = shown.map((entry) => {
            const changed = Object.keys(diffContracts(entry.from, entry.to));
            const detail = entry.kind === 'ack' || entry.kind === 'milestone'
                ? '（不改契约）'
                : changed.length > 0 ? `（改动：${changed.join('、')}）` : '';
            return `#${entry.revision} ${entry.kind}${detail} — ${entry.reason}`;
        });
        return {
            ok: true,
            status: 'ok',
            goalId,
            count: shown.length,
            entries: shown,
            contract,
            acceptance,
            acceptanceSummary,
            message: `${acceptanceSummary}\n\n契约流水 ${entries.length} 条（按时间正序）：\n${lines.join('\n')}`,
        };
    };

    // ── goal_debts（**只读查询**：主代理自己查，不依赖界面） ──────────────────
    //
    // ★ 用户原话：「需要给一个工具给主代理快速查询而不是要调用电脑控制插件」
    //   —— 面板是给人看的；主代理要能**自己**查：按类型 / 状态 / 会话过滤，带条数上限。
    // ★ **只读**：不写账本、不改状态、不记新欠账。
    // ★ 每条带 `anchor`（检索线索：会话 / 关键词 / 时间窗 / 事件序号）——
    //   拿它去 `session_event_search` 就能把当时的原文搜回来。
    const handleDebtsQuery = async (args = {}, exec = {}) => {
        const goalId = goalIdOf(exec);
        const kind = typeof args?.kind === 'string' ? args.kind.trim() : '';
        const status = typeof args?.status === 'string' ? args.status.trim() : '';
        const sessionFilter = typeof args?.sessionId === 'string' ? args.sessionId.trim() : '';
        const rawLimit = Number(args?.limit);
        const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : 50;
        const scope = sessionFilter === '' ? goalId : sessionFilter;
        // ★ 账本健康标记（**只读**）：'ok' 读到了 / 'missing' 文件不存在 / 'unreadable' 读不出来。
        //   有了它，主代理才能分清「本来没欠账」与「账本读不出来」——
        //   后者**绝不能**报成「没有欠账」（那会把数据丢失说成干净）。
        let health = 'ok';
        const fail = (message) => ({
            ok: false,
            status: 'error',
            message,
            ledgerHealth: health,
            count: 0,
            total: 0,
            scope,
            debts: [],
        });
        if (kind !== '' && !DEBT_KINDS.includes(kind)) {
            return fail(`kind 只能是 ${DEBT_KINDS.join(' / ')}（不传就是全部）`);
        }
        if (status !== '' && !DEBTS_QUERY_STATUSES.includes(status)) {
            return fail(`status 只能是 ${DEBTS_QUERY_STATUSES.join(' / ')}（不传就是全部）`);
        }
        // ★ 不指定会话 → 只查**本会话**（默认不越界）；指定了才去查那一场。
        //
        // ★ 这里的每一步都必须**扛得住坏数据**：
        //   账本端口可能返回 undefined / 抛异常（文件坏了、端口形态不同）——
        //   以前这里直接 `.map` / `.filter`，真机上 goal_debts 一调用就崩
        //   （Cannot read properties of undefined (reading 'length')）。
        //   现在：非数组 → 当空数组；抛异常 → 回一句人话（ok=false），**不抛穿**。
        let rows = [];
        // 先问一句「账本读得到吗」（**只读**：不写账本、不改任何状态）。
        try {
            const value = typeof ledger?.readHealth === 'function' ? await ledger.readHealth() : 'ok';
            health = value === 'missing' || value === 'unreadable' ? value : 'ok';
        } catch {
            health = 'unreadable';
        }
        try {
            if (sessionFilter === '' || sessionFilter === goalId) {
                const listed = await debts.list(goalId);
                rows = (Array.isArray(listed) ? listed : [])
                    .map((debt) => ({ sessionId: goalId, ...debt }));
            } else if (typeof ledger.allDebts === 'function') {
                const listed = await ledger.allDebts();
                rows = Array.isArray(listed) ? listed : [];
            } else {
                rows = [];
            }
        } catch (error) {
            health = 'unreadable';
            return fail(`账本读不出来（${error?.message ?? error}）——这不代表一条欠账都不存在`);
        }
        const filtered = rows.filter((debt) => {
            if (kind !== '' && String(debt?.type ?? '') !== kind) return false;
            if (status !== '' && !matchesDebtQueryStatus(debt, status)) return false;
            if (sessionFilter !== '' && String(debt?.sessionId ?? '') !== sessionFilter) return false;
            return true;
        });
        // ★ 排序：未清的在前，产生时间新的在前（跟面板一个口径）。
        const sorted = [...filtered].sort((a, b) => {
            const doneA = String(a?.status ?? 'open') === 'done' ? 1 : 0;
            const doneB = String(b?.status ?? 'open') === 'done' ? 1 : 0;
            if (doneA !== doneB) return doneA - doneB;
            return (Number(b?.at) || 0) - (Number(a?.at) || 0);
        });
        const items = sorted.slice(0, limit).map((debt) => ({
            id: String(debt?.id ?? ''),
            kind: String(debt?.type ?? ''),
            content: String(debt?.content ?? ''),
            evidence: String(debt?.evidence ?? ''),
            createdAt: Number(debt?.at) || 0,
            status: String(debt?.status ?? 'open'),
            source: String(debt?.source ?? 'model'),
            sessionId: String(debt?.sessionId ?? ''),
            anchor: normalizeAnchor(debt?.anchor),
        }));
        // ★ 2026-11-07 修 P0-2：**temp-file 类实时核对**。
        //   原实现只存路径、查询时从不复查 —— 文件删光了账本还说「还在」，用户无法信任账本。
        //   这里不改状态（怕路径写错就误清），只补一个 `gone` 标记供输出用。
        for (const item of items) {
            if (item.kind !== 'temp-file') continue;
            const p = String(item.evidence ?? '').trim();
            if (p === '') continue;
            try { item.gone = !fs.existsSync(p); } catch { item.gone = false; }
        }
        const goneCount = items.filter((item) => item.gone === true).length;
        if (items.length === 0) {
            // ★ 账本不健康时**绝不说「没有欠账」** —— 那会把「读不到」说成「干净」。
            const message = health === 'ok'
                ? `这个范围（${scope}）里没有欠账。`
                : `账本${health === 'missing' ? '文件不存在（还没建过账本）' : '读不出来（数据可能没读进来）'}——这不代表一条欠账都不存在`;
            return {
                ok: true,
                status: 'ok',
                message,
                ledgerHealth: health,
                count: 0,
                total: 0,
                scope,
                debts: [],
            };
        }
        // ★ 2026-11-07 修 P0-1：每条带 id（`d71-mw666d3s` 这种），否则 goal_settle 无从下手。
    const lines = items.map((item) => `- ${item.id === '' ? '' : `[${item.id}] `}[${debtKindLabel(item.kind)}] ${item.content}｜证据：${item.evidence}`
            + `｜产生于 ${formatMoment(item.createdAt)}｜状态 ${item.status}`
        + (item.gone === true ? '｜**文件已删**（这条可以清账了）' : '')
            + (anchorSummary(item.anchor) === ''
                ? ''
                : `｜检索线索：${anchorSummary(item.anchor)}`));
        return {
            ok: true,
            status: 'ok',
            message: `欠账 ${items.length} 条（范围内共 ${sorted.length} 条，会话 ${scope}）：\n${lines.join('\n')}`
            + (goneCount > 0
                ? `\n\n其中 ${goneCount} 条**临时文件已经删掉了**，可以直接 goal_settle(id, how="done") 清掉。`
                : ''),
            ledgerHealth: health,
            count: items.length,
            total: sorted.length,
            scope,
            debts: items,
        };
    };

    return [
        {
            name: 'goal_declare',
            description: '声明本次会话的目标契约（objective / allow / deny / acceptance）。'
                + '契约一旦声明就是本次会话的边界：允许动的、不许动的、怎么算做完。'
                + '再次调用视为修订并递增修订号；修订建议改用 goal_amend（必须给理由）。',
            parameters: strictObject({
                objective: { type: 'string', description: '这次到底要交付什么，一句话。' },
                allow: { type: 'array', items: { type: 'string' }, description: '允许动的东西（路径 / 文件 / 命令）。' },
                deny: { type: 'array', items: { type: 'string' }, description: '明确不许动的东西。' },
                acceptance: { type: 'array', items: { type: 'string' }, description: '怎么算做对了（可核对的验收条件）。' },
                plainReason: { type: 'string', description: '给非程序员看的一句话（可选，面板默认显示它）。' },
            }, ['objective']),
            output: GOAL_TOOL_OUTPUT,
            execute: handleDeclare,
        },
        {
            name: 'goal_amend',
            description: '修订目标契约。必须写清理由（至少 8 个字符）：没有理由的修订不算数，'
                + '也不会写进账本。修订会让修订号 +1，并把变更前后都记进 append-only 台账。',
            parameters: strictObject({
                reason: { type: 'string', description: `为什么改（至少 ${REASON_MIN_LENGTH} 个字符，会原样记进台账）。` },
                objective: { type: 'string', description: '新的目标陈述（不改就别传）。' },
                allow: { type: 'array', items: { type: 'string' }, description: '新的允许范围（不给就不改）。' },
                deny: { type: 'array', items: { type: 'string' }, description: '新的禁止范围（不给就不改）。' },
                acceptance: { type: 'array', items: { type: 'string' }, description: '新的验收条件（不给就不改）。' },
                plainReason: { type: 'string', description: '给非程序员看的一句话（可选，面板默认显示它）。' },
            }, ['reason']),
            output: GOAL_TOOL_OUTPUT,
            execute: handleAmend,
        },
        {
            name: 'goal_ack',
            description: '记一次「允许范围内的探索」：这次做的事在契约的 allow 范围里，'
                + '不需要修订契约。写清理由即可；这条记录不会改变修订号。',
            parameters: strictObject({
                reason: { type: 'string', description: '为什么这次探索在允许范围内（会原样记进台账）。' },
            }, ['reason']),
            output: GOAL_TOOL_OUTPUT,
            execute: handleAck,
        },
        {
            name: 'goal_milestone',
            description: '记一次进展：写清「干成了什么」。不改契约、不占修订号，'
                + '只是让台账留下「干到哪了」，面板一眼看得见。',
            parameters: strictObject({
                what: { type: 'string', description: '干成了什么（一句话，进台账给面板显示）。' },
                plainReason: { type: 'string', description: '给非程序员看的一句话（可选）。' },
            }, ['what']),
            output: GOAL_TOOL_OUTPUT,
            execute: handleMilestone,
        },
        {
            name: 'goal_accept',
            description: '标记**某一条验收条件**（里程碑）已经完成。'
                + '★ 必须带 evidence：一条宿主会**亲自执行**的命令，退出码为 0 才算完成；'
                + '不通过就拒绝并回真实输出，不许记账。'
                + '★ 这个动作**不改契约、不占修订号** —— 里程碑完成永远不该让目标文本变化；'
                + '想改目标请用 goal_amend。index 从 1 起（对应契约里 acceptance 的第几条）。'
                + '★ 标错了（证据与条目不匹配）就用 revoke:true + reason 撤销，别把错的留在账上。',
            parameters: strictObject({
                index: { type: 'integer', description: '第几条验收条件（从 1 起，对应契约 acceptance 的顺序）。' },
                evidence: {
                    type: 'string',
                    description: '可被宿主重跑的证据命令（退出码 0 = 通过）；'
                        + '比如「node --test test/」或「grep -q 某段文本 某文件」。'
                        + '撤销时不用给。',
                },
                revoke: { type: 'boolean', description: 'true = 撤销这条里程碑的完成标记（标错了/证据不匹配时用）。' },
                reason: { type: 'string', description: `撤销理由（撤销时必填，至少 ${REASON_MIN_LENGTH} 个字符）。` },
                // ★ 用户当面确认：用户本人刚说过「这条过了」时用，不需要证据、不走验收员。
                //   只有在用户这一轮真的发过话（10 分钟内）才生效 —— 模型不能替用户说「过了」。
                byUser: { type: 'boolean', description: 'true = 用户本人当面确认这条已完成（不需要 evidence，也不走验收员）。' },
            }, ['index']),
            output: GOAL_TOOL_OUTPUT,
            execute: handleAccept,
        },
        {
            name: 'goal_history',
            description: '读回本次会话的目标契约台账：按时间正序返回每一条记录'
                + '（修订号、类型、理由、变更前后）。',
            parameters: strictObject({
                limit: { type: 'integer', description: '只看最近 N 条（不给就返回全部）。' },
            }),
            output: GOAL_TOOL_OUTPUT,
            execute: handleHistory,
        },
        {
            name: 'goal_complete',
            description: '标记本次会话的目标已完成：写进账本（带完成时刻与原因），'
                + '并把 DSH 原生目标一并收尾（自动续跑随之停止）。'
                + '必须写清理由（至少 8 个字符）；已完成过的目标不用重复完成。'
                + '★ 有未清欠账时**会被拒绝** —— 先用 goal_settle 把欠账清掉。',
            parameters: strictObject({
                reason: { type: 'string', description: `为什么这个目标算完成（至少 ${REASON_MIN_LENGTH} 个字符，会原样记进台账）。` },
                summary: { type: 'string', description: '一句话收尾说明（可选，进台账给面板显示）。' },
            }, ['reason']),
            output: GOAL_COMPLETE_OUTPUT,
            execute: handleComplete,
        },
        {
            name: 'goal_owe',
            description: '记一条「欠账」：说过要做还没做的事。'
                + '四种类型：promise（承诺）/ owed（欠交付）/ loose-end（尾巴）/ temp-file（临时文件）。'
                + '★ 证据必填：写清这条欠账在哪里能核对（路径 / 命令 / 链接），没证据就不记。'
                + '记完会返回这条欠账的 id —— 清账时用 goal_settle 带上这个 id。',
            parameters: strictObject({
                type: { type: 'string', enum: [...DEBT_KINDS], description: '欠账类型（承诺 / 欠交付 / 尾巴 / 临时文件）。' },
                content: { type: 'string', description: '欠的是什么（一句话，进台账给面板显示）。' },
                evidence: { type: 'string', description: '证据：在哪里能核对（路径 / 命令 / 链接）——必填。' },
                dueHint: { type: 'string', description: '什么时候还（可选，比如「周三前」）。' },
                check: { type: 'string', description: '这条欠账是哪个自动检查项发现的（可选，比如 git-dirty）。' },
            }, ['type', 'content', 'evidence']),
            output: DEBT_TOOL_OUTPUT,
            execute: handleOwe,
        },
        {
            name: 'goal_settle',
            description: '处理一条欠账：how=done（清掉了）/ doing（在做了）/ reopen（撤销清账，重新打开）。'
                + '临时文件类的欠账，how=done 时会**核对那个路径是不是已经不在了** —— 还在就不许说清掉了。',
            parameters: strictObject({
                id: { type: 'string', description: '欠账 id（goal_owe 返回的那个）。' },
                how: { type: 'string', enum: [...DEBT_SETTLE_ACTIONS], description: '怎么处理：done / doing / reopen / waive（豁免：这条不用再追了）。' },
                why: { type: 'string', description: '豁免（how=waive）时必填：为什么这条不用再追了（会留痕）。' },
            }, ['id', 'how']),
            output: DEBT_TOOL_OUTPUT,
            execute: handleSettle,
        },
        {
            name: 'goal_debts',
            description: '查欠账清单（**只读**：不改账本、不记新欠账）。'
                + '可按类型（promise 承诺 / owed 欠交付 / loose-end 尾巴 / temp-file 临时文件）、'
                + '状态（open 未清 / settled 已清 / waived 已豁免）、会话过滤，带 limit 上限（默认 50）。'
                + '★ 每条带 anchor（检索线索：关键词 + 时间窗）—— 拿它去 session_event_search 能把当时的原文搜回来。',
            parameters: strictObject({
                kind: { type: 'string', enum: [...DEBT_KINDS], description: '只看某一类欠账（不传就是全部）。' },
                status: { type: 'string', enum: [...DEBTS_QUERY_STATUSES], description: '只看某个状态（不传就是全部）。' },
                sessionId: { type: 'string', description: '查哪场会话（不传 = 本会话）。' },
                limit: { type: 'integer', description: '最多返回几条（默认 50）。' },
            }),
            output: DEBTS_QUERY_OUTPUT,
            execute: handleDebtsQuery,
        },
    ];
}

/**
 * 把目标工具注册到宿主的工具注册表。
 *
 * @param {any} ctx 宿主上下文。
 * @param {{ledger: any, logger?: any, now?: () => number, onContractChanged?: (goalId: string, contract: object, entry: any) => void, onStatusChanged?: (goalId: string, status: object) => void, onToolsRegistered?: (count: number) => void, approvalLookup?: (goalId: string, at: number) => {at: number, question: string}|null, onApprovalMissing?: (info: any) => void, nativeSync?: any}} deps
 * @returns {Array<{name: string, description: string, parameters: object, output: object, execute: Function}>}
 */
export function registerGoalTools(ctx, {
    ledger,
    logger = console,
    now,
    onContractChanged = null,
    onStatusChanged = null,
    onToolsRegistered = null,
    approvalLookup = null,
    onApprovalMissing = null,
    nativeSync = null,
    pathExists = null,
    // ★ 验收员（里程碑二审）：必须在这里也接一手并转发下去。
    //   2026-11-06 真机踩过：只给 buildGoalToolDefinitions 加了参数、这里漏了，
    //   tools.test.mjs 全绿（它直接调 buildGoalToolDefinitions），
    //   真机却一直显示「未配置验收员」。
    reviewEvidence = null,
    // ★ 用户最近一次发话时刻（毫秒）——由 index.js 注入，工具层自己不掌握这件事。
    userSpokeAtLookup = null,
} = {}) {
    const definitions = buildGoalToolDefinitions({
        ledger,
        logger,
        now,
        onContractChanged,
        onStatusChanged,
        approvalLookup,
        onApprovalMissing,
        nativeSync,
        ...(typeof pathExists === 'function' ? { pathExists } : {}),
        ...(typeof reviewEvidence === 'function' ? { reviewEvidence } : {}),
        // ★ 这一行和上面 reviewEvidence 一样：**必须在中间层也转一手**，
        //   否则单测全绿、真机永远拿不到（2026-11-06 已经因为这个坑翻过一次车）。
        ...(typeof userSpokeAtLookup === 'function' ? { userSpokeAtLookup } : {}),
    });
    ctx?.inject?.(['tools'], (tctx) => {
        if (typeof tctx?.tools?.register !== 'function') {
            logger?.warn?.('[dsh-goal-guard] 宿主没有提供 ctx.tools.register，目标工具未注册');
            onToolsRegistered?.(0);
            return;
        }
        let registered = 0;
        for (const definition of definitions) {
            try {
                const unregister = tctx.tools.register(definition);
                registered += 1;
                if (typeof unregister === 'function' && typeof tctx?.effect === 'function') {
                    tctx.effect(() => () => {
                        try { unregister(); } catch { /* 注销失败不影响卸载 */ }
                    }, `dsh-goal-guard: ${definition.name}`);
                }
            } catch (error) {
                logger?.warn?.(
                    `[dsh-goal-guard] 工具 ${definition.name} 注册失败：`,
                    error?.message ?? error,
                );
            }
        }
        onToolsRegistered?.(registered);
    });
    return definitions;
}

// ═══════════════════════════════════════════════════════════════════════════
// 原生目标（DSH `goals` 服务）同步器 —— 让看板**代管**原生目标。
// ═══════════════════════════════════════════════════════════════════════════
//
// ★ 用户口径（拍板）：「替换 + 联动**一起**的，不给拆开」。
//   主会话声明/修订看板目标时，自动同步到原生 `goals` 服务，
//   从而获得「自动续轮推着会话干完」的能力；原生目标被外部改动导致两边
//   不一致时必须**可见并留痕**（不许静默）。
//
// ── 开关（`nativeGoal` 配置，布尔） ─────────────────────────────────────────
//   - `false`（**默认**）：完全不碰原生目标 —— 与本功能上线前**逐字一致**
//     （goals 服务 0 次调用）。「安装后默认不会自动建原生目标」。
//   - `true`：**替换 + 联动一起生效** —— 看板改目标时自动改原生目标，
//     原生改了也提示不一致。**没有中间档**（不做「只联动不替换」）。
//
// ── 原生 goals 服务的真实形状（cordis_inspect_query(host/Service/listService, 'goals')） ──
//   - `get(agent): GoalView | undefined` —— 没有当前目标时返回 undefined
//   - `create(agent, { objective, maxGoalRounds? }): GoalView`
//   - `edit(agent, ref, { objective?, maxGoalRounds? }): GoalView` —— ref 是**当前**修订号
//   - `resume(agent, ref): GoalView` / `pause` / `complete` / `clear` / `block` / `disarm`
//   - `GoalView = { id, revision, objective, phase, roundsStarted, activation, maxGoalRounds, … }`
//   - `phase ∈ 'active' | 'paused' | 'blocked' | 'complete'`，`activation ∈ 'armed' | 'disarmed'`
//   - ★ `create` 的规矩：「A completed goal may be replaced; **every other current phase
//     must be cleared or resumed instead**」→ 所以已存在目标时不能直接 create。
//
// ── 边界（全部按「降级方向保守」处理） ─────────────────────────────────────
//   - `ctx.get('goals')` 可能整个不存在 → 不联动，插件照常工作。
//   - 任何方法可能抛错 → **绝不抛穿 goal_declare**；只 warn + 落一条判定记录。
//   - GoalView 的字段**不可信**（可能缺、可能类型不对）→ 显示前逐个类型检查。
//   - objective 是**纯数据**：同步过去只是文本，绝不被解释为指令；
//     反向比较前做规范化（去首尾空白、压平换行），避免格式差异误报不一致。
//   - ★ `maxGoalRounds` **是配置项**（`config.maxGoalRounds`，默认 256）：
//     同步建 / 改原生目标时把它一起带上；配置成 0 / null → **不传**这个字段
//     （不限制轮数，与「以前不传」的行为一致）。

/**
 * 默认：**关**（false）。
 *
 * ★ 为什么默认是关（2026-11-05 队长两次更正后的口径）：
 *   用户补充要求「同步要**会话级、点一下才生效**，不点就不同步」。
 *   如果全局默认就是开，那么**每个会话一声明目标就自动开驱动** ——
 *   正好与「不点不同步」相反。所以全局这个开关只是「新会话的默认策略」，
 *   默认必须是不联动：**安装后不会自动建原生目标**。
 *   会话级开关 + 按钮是下一单（t4）的事。
 */
export const NATIVE_GOAL_DEFAULT_ENABLED = false;

/**
 * 自动续轮上限的**默认值**（同步到原生目标时的 `maxGoalRounds`）。
 *
 * ★ 为什么是配置项而不是写死（2026-11-06 用户拍板）：
 *   「自动续轮保留」（目标武装不关），但**轮数要能改** —— 所以它进插件配置
 *   （组合层 `config.maxGoalRounds`），默认仍是 256。
 */
export const DEFAULT_MAX_GOAL_ROUNDS = 256;

/**
 * 解析配置里的 `maxGoalRounds`（**非法值回落 + 日志写明原因**）。
 *
 * ★ 取值口径（README 与配置注释里写的是同一份）：
 *   - **不填 / undefined** → 默认 256。
 *   - **正整数**（5、64、256…）→ 就用它。
 *   - **0 或 null** → **不限制**（`rounds = null`；同步时**不传**这个字段，
 *     由原生 goals 服务自己决定 —— 与「以前不传」的行为逐字一致）。
 *   - **其它**（负数、非整数、NaN、不是数字的字符串…）→ **回落到默认 256**，
 *     并在日志里写明回落原因（warn 一条）。
 *
 * @param {unknown} value 配置里的原始值。
 * @param {{logger?: any}} [options]
 * @returns {{rounds: number|null, known: boolean, warning: string|null}}
 */
export function resolveMaxGoalRounds(value, { logger } = {}) {
    if (value === undefined) {
        return { rounds: DEFAULT_MAX_GOAL_ROUNDS, known: true, warning: null };
    }
    // ★ null = **明确写「不限制」**（与 undefined「没填」区分开）。
    if (value === null) {
        return { rounds: null, known: true, warning: null };
    }
    const numeric = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
    if (typeof numeric !== 'number' || !Number.isFinite(numeric)) {
        const warning = `maxGoalRounds 配置不是数字（收到 ${JSON.stringify(value)}）→ 回落到默认 ${DEFAULT_MAX_GOAL_ROUNDS}`;
        logger?.warn?.(`[dsh-goal-guard] ${warning}`);
        return { rounds: DEFAULT_MAX_GOAL_ROUNDS, known: false, warning };
    }
    if (!Number.isInteger(numeric)) {
        const warning = `maxGoalRounds 配置不是整数（收到 ${numeric}）→ 回落到默认 ${DEFAULT_MAX_GOAL_ROUNDS}`;
        logger?.warn?.(`[dsh-goal-guard] ${warning}`);
        return { rounds: DEFAULT_MAX_GOAL_ROUNDS, known: false, warning };
    }
    if (numeric < 0) {
        const warning = `maxGoalRounds 配置是负数（收到 ${numeric}）→ 回落到默认 ${DEFAULT_MAX_GOAL_ROUNDS}`;
        logger?.warn?.(`[dsh-goal-guard] ${warning}`);
        return { rounds: DEFAULT_MAX_GOAL_ROUNDS, known: false, warning };
    }
    // ★ 0 = 不限制（**不传**这个字段 → 原生服务按自己的默认走）。
    if (numeric === 0) {
        return { rounds: null, known: true, warning: null };
    }
    return { rounds: numeric, known: true, warning: null };
}

/** 判定记录用的 decision 名（不一致时落一条）。 */
export const DECISION_NATIVE_GOAL_MISMATCH = 'native-goal-mismatch';

/** 判定记录用的 decision 名（降级：服务缺失 / 调用抛错）。 */
export const DECISION_NATIVE_GOAL_DEGRADED = 'native-goal-degraded';

/**
 * 原生 `goals` 服务「可用」的判定：**这些方法都得在**。
 *
 * ★ 取这四个的理由：同步路径可能调用的方法就这四个 ——
 *   `get`（读当前目标）、`create`（新建）、`edit`（改目标文本）、
 *   `resume`（暂停/阻塞的目标改完要恢复驱动）。
 *   少任何一个 → 那条同步路径走不通 → 按钮应当显示「无法同步」，
 *   而不是让用户点下去才发现「点了没用」。
 */
export const NATIVE_GOAL_REQUIRED_METHODS = Object.freeze(['get', 'create', 'edit', 'resume']);

/**
 * 这个 goals 服务**现在**能不能用（方法齐不齐）。
 *
 * ★ 必须是**实时**判定：服务可能晚于插件挂载才注册（真机实测缺陷 D），
 *   所以这个函数只在「当下这一刻」给结论，不缓存。
 *
 * @param {any} service goals 服务对象（取不到就是 null）。
 * @returns {boolean}
 */
export function isNativeGoalServiceAvailable(service) {
    if (!service || typeof service !== 'object') return false;
    return NATIVE_GOAL_REQUIRED_METHODS.every((name) => typeof service[name] === 'function');
}

/**
 * 解析配置开关。
 *
 * ★ 未知值 / 非布尔 → **false**（保守：不误开驱动）+ 一条 warn。
 *   理由：开关写错时，「不联动」是安全的一侧（「联动」会替用户改动原生目标）。
 *
 * @param {unknown} value 配置里的原始值。
 * @param {{logger?: any}} [options]
 * @returns {{enabled: boolean, known: boolean, warning: string|null}}
 */
export function resolveNativeGoalEnabled(value, { logger } = {}) {
    if (value === undefined || value === null) {
        return { enabled: NATIVE_GOAL_DEFAULT_ENABLED, known: true, warning: null };
    }
    if (typeof value === 'boolean') {
        return { enabled: value, known: true, warning: null };
    }
    const warning = `nativeGoal 配置不是布尔（收到 ${typeof value}）→ 按关处理（不联动原生目标）`;
    logger?.warn?.(`[dsh-goal-guard] ${warning}`);
    return { enabled: false, known: false, warning };
}

/**
 * 规范化 objective（**只做文本规范化**，不解释内容）。
 *
 * @param {unknown} value
 * @returns {string} 去首尾空白 + 压平内部空白；非字符串 → 空串。
 */
export function normalizeObjective(value) {
    if (typeof value !== 'string') return '';
    return value.replace(/\s+/g, ' ').trim();
}

/**
 * 从一次工具执行上下文里取出**候选的 agent id**（按可能性从高到低）。
 *
 * ★ 为什么是「候选」而不是一个确定的 id：宿主给工具的上下文里，
 *   `agent` 可能是 `{ id }`（Agent 的定义）或 `{ session: { id } }`；
 *   本插件的账本键用的是 session 优先，而 `agents.get(id)` 要的是**活着的 Agent**。
 *   所以两个都试，谁先在注册表里查到就用谁。
 *
 * @param {any} exec
 * @returns {string[]}
 */
export function agentIdCandidates(exec = {}) {
    const out = [];
    const push = (value) => {
        const id = typeof value === 'string' ? value.trim() : '';
        if (id !== '' && !out.includes(id)) out.push(id);
    };
    push(exec?.agent?.id);
    push(exec?.agent?.session?.id);
    push(exec?.sessionId);
    push(exec?.session?.id);
    return out;
}

/**
 * 这个会话是不是**主会话**（root agent）。
 *
 * ★ 判据：`ctx.agents.roots()` 返回的数组里包含当前 agent。
 *   拿不到 agents 服务 / roots 抛错 → **按「不是主会话」处理**（保守：不误建目标）。
 *
 * @param {string} agentId
 * @param {any} agents agents 服务（可能不存在）。
 * @returns {boolean}
 */
export function isRootAgent(agentId, agents) {
    if (!agentId || !agents || typeof agents.roots !== 'function') return false;
    try {
        const roots = agents.roots();
        if (!Array.isArray(roots)) return false;
        return roots.some((root) => String(root?.id ?? '') === agentId);
    } catch {
        return false;
    }
}

/**
 * 从 GoalView 里挑出**可显示**的字段（字段不可信 → 逐个类型检查，缺就当没有）。
 *
 * @param {any} view 宿主给的 GoalView（可能形状不对）。
 * @returns {{phase: string, roundsStarted: number, activation: string, objective: string, revision: number, maxGoalRounds: number|null, id: string}|null}
 */
export function readNativeGoalState(view) {
    if (!view || typeof view !== 'object') return null;
    const phase = ['active', 'paused', 'blocked', 'complete'].includes(view.phase) ? view.phase : '';
    const activation = ['armed', 'disarmed'].includes(view.activation) ? view.activation : '';
    const roundsStarted = Number.isFinite(Number(view.roundsStarted)) ? Number(view.roundsStarted) : 0;
    const revision = Number.isFinite(Number(view.revision)) ? Number(view.revision) : 0;
    const objective = typeof view.objective === 'string' ? view.objective : '';
    const maxGoalRounds = Number.isFinite(Number(view.maxGoalRounds)) ? Number(view.maxGoalRounds) : null;
    const id = typeof view.id === 'string' ? view.id : '';
    // ★ phase / objective 都没有 → 这不是一条能显示的目标状态（整段不渲染）。
    if (phase === '' && objective === '' && id === '') return null;
    return { phase, activation, roundsStarted, revision, objective, maxGoalRounds, id };
}

/**
 * 按 phase 决定要做什么（**纯函数**，便于测试）。
 *
 * @param {{current: any, objective: string, enabled?: boolean}} input
 *   `current`：当前原生目标的状态（readNativeGoalState 的结果或 null）。
 *   `objective`：看板的目标文本（纯数据）。
 *   `enabled`：开关（关 → 什么都不做）。
 * @returns {{action: 'skip'|'create'|'edit'|'edit-and-resume', reason: string}}
 */
export function planNativeGoalAction({ current, objective, enabled = true } = {}) {
    const text = typeof objective === 'string' ? objective : '';
    if (!enabled) return { action: 'skip', reason: 'disabled' };
    if (!current) return { action: 'create', reason: 'no-native-goal' };
    const phase = current.phase;
    const same = normalizeObjective(current.objective) === normalizeObjective(text);
    if (phase === 'complete') return { action: 'create', reason: 'native-goal-complete' };
    if (phase === 'paused' || phase === 'blocked') {
        return { action: 'edit-and-resume', reason: 'native-goal-stopped' };
    }
    // active（或 phase 读不出来但目标存在）：
    if (same) return { action: 'skip', reason: 'same-objective' };
    return { action: 'edit', reason: 'objective-changed' };
}

/**
 * 把同步结果说成一句人话（工具返回文本里用）。
 *
 * @param {any} result 同步器的返回值。
 * @returns {string}
 */
export function nativeGoalMessage(result) {
    const status = String(result?.status ?? '');
    switch (status) {
        case 'created':
            return '已同步到原生目标（新建，自动续轮驱动已开启）';
        case 'edited':
            return '已同步到原生目标（更新了目标文本）';
        case 'edited-resumed':
            return '已同步到原生目标（更新目标文本并恢复驱动）';
        case 'skipped':
            return `未联动原生目标（${String(result?.reason ?? 'skipped')}）`;
        case 'degraded':
            return `原生目标联动降级：${String(result?.reason ?? 'unknown')}（不影响看板）`;
        default:
            return '未联动原生目标';
    }
}

/**
 * 把「原生目标收尾」的结果说成一句人话（工具返回文本里用）。
 *
 * ★ 口径：**如实说**（这是本插件的老规矩）——
 *   - `completed` → 原生目标已一并结掉（自动续跑随之停止）；
 *   - `skipped`   → 没有可结的（没开同步 / 不是主会话 / 已经是完成态）；
 *   - `degraded`  → 原生侧出问题了 —— **看板已记完成，但原生目标没收尾**。
 *
 * @param {any} result 收尾结果（{ status, reason, phase }）。
 * @returns {string}
 */
export function nativeCompleteMessage(result) {
    const status = String(result?.status ?? '');
    const reason = String(result?.reason ?? '');
    switch (status) {
        case 'completed':
            return '原生目标已一并完成（自动续跑随之停止）';
        case 'skipped':
            return `原生目标未收尾（${reason || 'skipped'}）`;
        case 'degraded':
            return `原生目标收尾降级：${reason || 'unknown'}（看板已记完成，但原生目标还没结）`;
        default:
            return '原生目标未收尾';
    }
}

/**
 * 造一个同步器（**全部容错**：任何一步失败都只降级，不抛穿调用方）。
 *
 * ★ 开关判定口径（**会话开关优先，回退全局默认**）：
 *   - 这个会话**有**显式设置（用户点过按钮）→ 用它（`source: 'session'`）；
 *   - 这个会话**没有**显式设置 → 回退全局 `nativeGoal` 配置（`source: 'default'`）。
 *
 * ★ ★ `goals` / `agents` **可以是服务对象，也可以是「惰性解析器」（函数）**：
 *   插件 `apply` 挂载那一刻宿主服务往往**还没注册**（真机实测缺陷 D）——
 *   把那一刻的结果缓存成常量，服务就永远拿不到。所以这两个参数只用来记
 *   「**怎么取**」，每次真要用的时候再取一次（服务对象的老用法照旧兼容）。
 *
 * @param {{goals?: any, agents?: any, logger?: any, enabled?: boolean, sessionEnabled?: (sessionId: string) => boolean|null, onDecision?: (record: object) => void}} deps
 *   `goals` / `agents`：服务对象，**或**返回服务对象的函数（惰性解析器）。
 * @returns {{
 *   enabled: boolean,
 *   resolveEnabled: (sessionId: string) => {enabled: boolean, source: 'session'|'default'},
 *   sync: (input: {agentId?: string, objective?: string, exec?: any}) => Promise<object>,
 *   readState: (input: {agentId?: string, objective?: string, exec?: any}) => object|null,
 *   complete: (input: {agentId?: string, exec?: any}) => Promise<{status: string, reason: string, view?: any}>,
 *   describeSource: (exec?: any) => 'root'|'member'|'unknown',
 * }}
 */
export function createNativeGoalSync({
    goals = null,
    agents = null,
    logger = console,
    enabled = NATIVE_GOAL_DEFAULT_ENABLED,
    maxGoalRounds = DEFAULT_MAX_GOAL_ROUNDS,
    sessionEnabled = null,
    onDecision = null,
} = {}) {
    /**
     * 惰性取 goals 服务（**每次重新取** —— 它可能晚于本插件才注册）。
     *
     * @returns {any} 服务对象；取不到就是 null。
     */
    const resolveGoals = () => resolveService(goals);
    /**
     * 惰性取 agents 服务（同上）。
     *
     * @returns {any} 服务对象；取不到就是 null。
     */
    const resolveAgents = () => resolveService(agents);
    /**
     * 这个会话到底同步不���步（会话开关优先，回退全局默认）。
     *
     * @param {string} sessionId 会话 id。
     * @returns {{enabled: boolean, source: 'session'|'default'}}
     */
    const resolveEnabled = (sessionId) => {
        if (typeof sessionEnabled === 'function') {
            try {
                const value = sessionEnabled(sessionId);
                if (value === true) return { enabled: true, source: 'session' };
                if (value === false) return { enabled: false, source: 'session' };
            } catch (error) {
                logger?.warn?.(
                    `[dsh-goal-guard] 会话同步开关读取失败（按全局默认处理）: ${error?.message ?? error}`,
                );
            }
        }
        return { enabled: enabled === true, source: 'default' };
    };

    const decide = (record) => {
        try {
            onDecision?.(record);
        } catch (error) {
            logger?.warn?.(`[dsh-goal-guard] 判定记录写入失败（不影响同步）: ${error?.message ?? error}`);
        }
    };

    /**
     * 找到这个会话的**活着的** Agent（查不到就是 null）。
     *
     * @param {string[]} candidates
     * @returns {any}
     */
    const liveAgentOf = (candidates) => {
        const agentsService = resolveAgents();
        if (!agentsService || typeof agentsService.get !== 'function') return null;
        for (const id of candidates) {
            try {
                const agent = agentsService.get(id);
                if (agent) return agent;
            } catch {
                // 查这一个失败就试下一个（都不行就是没有活着的 agent）。
            }
        }
        return null;
    };

    /**
     * 同步一次（声明或修订都用它；幂等：先 get 再决定 create/edit）。
     *
     * @param {{agentId?: string, objective?: string, exec?: any}} input
     * @returns {Promise<object>} 结果（{status, reason?, view?}）。
     */
    const sync = async ({ agentId = '', objective = '', exec = null } = {}) => {
        // ★ 会话开关优先，回退全局默认（这个会话没点过按钮 → 看全局 nativeGoal）。
        const sessionKey = typeof agentId === 'string' && agentId.trim() !== ''
            ? agentId.trim()
            : goalIdOf(exec ?? {});
        const switchState = resolveEnabled(sessionKey);
        // ★ 开关关着 → **一个字节都不碰**（不建、不改、不清、不暂停原生目标）。
        if (!switchState.enabled) return { status: 'skipped', reason: 'disabled' };
        // ★ 服务**这一次现取**（不缓存）：它可能晚于本插件挂载才注册。
        const goalsService = resolveGoals();
        if (!goalsService || typeof goalsService.get !== 'function' || typeof goalsService.create !== 'function') {
            const reason = '宿主没有 goals 服务';
            logger?.warn?.(`[dsh-goal-guard] ${reason}（不联动原生目标，看板照常工作）`);
            decide({ decision: DECISION_NATIVE_GOAL_DEGRADED, reason, tool: 'goal_declare' });
            return { status: 'degraded', reason };
        }
        const candidates = agentId ? [agentId] : agentIdCandidates(exec);
        const agent = liveAgentOf(candidates);
        if (!agent) {
            const reason = '拿不到活着的 agent';
            logger?.warn?.(`[dsh-goal-guard] ${reason}（不联动原生目标，看板照常工作）`);
            decide({ decision: DECISION_NATIVE_GOAL_DEGRADED, reason, tool: 'goal_declare' });
            return { status: 'degraded', reason };
        }
        if (!isRootAgent(String(agent?.id ?? ''), resolveAgents())) {
            // 成员会话不建原生目标（用户拍板：只主会话）。
            return { status: 'skipped', reason: 'not-root-agent' };
        }
        const text = typeof objective === 'string' ? objective : '';
        if (text.trim() === '') {
            return { status: 'skipped', reason: 'empty-objective' };
        }
        try {
            const current = readNativeGoalState(goalsService.get(agent));
            const plan = planNativeGoalAction({ current, objective: text, enabled: switchState.enabled });
            if (plan.action === 'skip') return { status: 'skipped', reason: plan.reason };
            // ★ 自动续轮上限（**配置项**：config.maxGoalRounds，默认 256）。
            //   rounds === null → **不限制**（不传这个字段 → 原生服务按自己的默认走）。
            const roundsField = typeof maxGoalRounds === 'number' && Number.isInteger(maxGoalRounds) && maxGoalRounds > 0
                ? { maxGoalRounds }
                : {};
            if (plan.action === 'create') {
                const view = goalsService.create(agent, { objective: text, ...roundsField });
                return { status: 'created', view: readNativeGoalState(view) };
            }
            if (plan.action === 'edit') {
                const view = goalsService.edit(
                    agent,
                    { id: current.id, revision: current.revision },
                    { objective: text, ...roundsField },
                );
                return { status: 'edited', view: readNativeGoalState(view) };
            }
            // edit-and-resume
            const edited = readNativeGoalState(
                goalsService.edit(
                    agent,
                    { id: current.id, revision: current.revision },
                    { objective: text, ...roundsField },
                ),
            );
            const ref = { id: edited?.id ?? current.id, revision: edited?.revision ?? current.revision };
            const resumed = goalsService.resume(agent, ref);
            return { status: 'edited-resumed', view: readNativeGoalState(resumed) };
        } catch (error) {
            const reason = String(error?.message ?? error);
            logger?.warn?.(`[dsh-goal-guard] 原生目标同步失败（降级，不影响看板）: ${reason}`);
            decide({ decision: DECISION_NATIVE_GOAL_DEGRADED, reason, tool: 'goal_declare' });
            return { status: 'degraded', reason };
        }
    };

    /**
     * 读原生目标的当前状态（给状态路由用；**只读**，不改任一边）。
     *
     * @param {{agentId?: string, objective?: string, exec?: any}} input
     * @returns {object|null} {phase, roundsStarted, activation, objective, revision, maxGoalRounds, mismatch, boardObjective, nativeObjective}
     */
    const readState = ({ agentId = '', objective = '', exec = null } = {}) => {
        const sessionKey = typeof agentId === 'string' && agentId.trim() !== ''
            ? agentId.trim()
            : goalIdOf(exec ?? {});
        // ★ 关着就连**读**都不做（不查原生目标）—— 与「没开同步」一致。
        if (!resolveEnabled(sessionKey).enabled) return null;
        // ★ 服务**这一次现取**（不缓存）：它可能晚于本插件挂载才注册。
        const goalsService = resolveGoals();
        if (!goalsService || typeof goalsService.get !== 'function') return null;
        const candidates = agentId ? [agentId] : agentIdCandidates(exec);
        const agent = liveAgentOf(candidates);
        if (!agent) return null;
        try {
            const state = readNativeGoalState(goalsService.get(agent));
            if (!state) return null;
            const board = normalizeObjective(objective);
            const native = normalizeObjective(state.objective);
            const mismatch = board !== '' && native !== '' && board !== native;
            return {
                ...state,
                mismatch,
                // 两边各留一段摘要（面板要显示「两边内容」，但别刷屏）。
                boardObjective: board.slice(0, 200),
                nativeObjective: native.slice(0, 200),
            };
        } catch (error) {
            logger?.warn?.(`[dsh-goal-guard] 读原生目标状态失败（按没有状态处理）: ${error?.message ?? error}`);
            return null;
        }
    };

    /**
     * **收尾**原生目标（complete）：把 DSH 原生目标一并结掉。
     *
     * ★ ★ **刻意不看同步开关**（这是本单最关键的一条口径）：
     *   用户原话「你做完了目标是应该选择完成目标而不是取消掉目标同步吧？」
     *   —— 关掉同步**停不下**原生目标的自动续跑：原生目标还在、驱动还开着，
     *   DSH 就会一轮轮自己续下去（用户说的「无限循环无法结束」）。
     *   只有 `goals.complete` 能真正让它停下来。
     *   所以这里是**收尾**，不是**同步**：
     *     - 这个 agent 上**真的有**原生目标 → 把它结掉；
     *     - 没有（压根没开过同步 / 不是主会话）→ **如实说 skipped**，不假装完成。
     *
     * @param {{agentId?: string, exec?: any}} input
     * @returns {Promise<{status: 'completed'|'skipped'|'degraded', reason: string, view?: any}>}
     */
    const complete = async ({ agentId = '', exec = null } = {}) => {
        // ★ 服务**这一次现取**（不缓存）：它可能晚于本插件挂载才注册。
        const goalsService = resolveGoals();
        if (!goalsService || typeof goalsService.get !== 'function' || typeof goalsService.complete !== 'function') {
            const reason = '宿主没有 goals 服务';
            logger?.warn?.(`[dsh-goal-guard] ${reason}（原生目标没收尾，看板的完成记录照写）`);
            decide({ decision: DECISION_NATIVE_GOAL_DEGRADED, reason, tool: 'goal_complete' });
            return { status: 'degraded', reason };
        }
        const candidates = agentId ? [agentId] : agentIdCandidates(exec);
        const agent = liveAgentOf(candidates);
        if (!agent) {
            const reason = '拿不到活着的 agent';
            logger?.warn?.(`[dsh-goal-guard] ${reason}（原生目标没收尾，看板的完成记录照写）`);
            decide({ decision: DECISION_NATIVE_GOAL_DEGRADED, reason, tool: 'goal_complete' });
            return { status: 'degraded', reason };
        }
        if (!isRootAgent(String(agent?.id ?? ''), resolveAgents())) {
            // 成员会话没有原生目标（如实说，不假装完成）。
            return { status: 'skipped', reason: 'not-root-agent' };
        }
        let current = null;
        try {
            current = readNativeGoalState(goalsService.get(agent));
        } catch (error) {
            const reason = String(error?.message ?? error);
            logger?.warn?.(`[dsh-goal-guard] 读原生目标状态失败（按降级处理）: ${reason}`);
            decide({ decision: DECISION_NATIVE_GOAL_DEGRADED, reason, tool: 'goal_complete' });
            return { status: 'degraded', reason };
        }
        // 没有原生目标 → 没有可结的（**不调 complete**，如实说）。
        if (!current) return { status: 'skipped', reason: 'no-native-goal' };
        // 已经是完成态 → 不重复结（如实说）。
        if (current.phase === 'complete') return { status: 'skipped', reason: 'native-goal-complete' };
        try {
            const view = goalsService.complete(agent, { id: current.id, revision: current.revision });
            return { status: 'completed', view: readNativeGoalState(view) };
        } catch (error) {
            const reason = String(error?.message ?? error);
            logger?.warn?.(`[dsh-goal-guard] 原生目标收尾失败（降级，看板的完成记录照写）: ${reason}`);
            decide({ decision: DECISION_NATIVE_GOAL_DEGRADED, reason, tool: 'goal_complete' });
            return { status: 'degraded', reason };
        }
    };

    /**
     * 这次调用是**主会话**（root）还是**子代理会话**（member）。
     *
     * ★ 拿不到就是 `unknown`（**不许瞎猜**）—— 完成记录里的 `by` 字段用它。
     *
     * @param {any} exec 宿主给的执行上下文。
     * @returns {'root'|'member'|'unknown'}
     */
    const describeSource = (exec = null) => {
        try {
            const agent = liveAgentOf(agentIdCandidates(exec));
            if (!agent) return 'unknown';
            return isRootAgent(String(agent?.id ?? ''), resolveAgents()) ? 'root' : 'member';
        } catch {
            return 'unknown';
        }
    };

    return { enabled, resolveEnabled, sync, readState, complete, describeSource };
}
