/**
 * 四个目标工具：goal_declare / goal_amend / goal_ack / goal_history。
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
 *   - goal_history：按时间正序读回账本。
 *
 * @module dsh-goal-board/tools
 */

import {
    CONTRACT_FIELDS,
    DEFAULT_GOAL_ID,
    LEDGER_KINDS,
    REASON_MIN_LENGTH,
    contractIsEmpty,
    diffContracts,
    emptyContract,
    normalizeContract,
} from './ledger.js';

/** 本插件拥有的模型侧工具名。 */
export const GOAL_TOOL_NAMES = Object.freeze([
    'goal_declare',
    'goal_amend',
    'goal_ack',
    'goal_history',
]);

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
 * 四个工具共用的输出契约。
 *
 * `additionalProperties: true` 是故意的：宿主会拿这个 schema 校验工具返回值，
 * 而返回值比 schema 里声明的多（entries / kind 等）。**输入**契约才是严格的那个。
 *
 * ★ 这里**不声明 goalId**：目标永远跟会话走（`goalIdOf(exec)`），
 *   模型不能指定目标 —— 它要是以为能传 goalId，就会以为能往别的会话的账本上写。
 *   返回值里仍然带 goalId（审计事实：这次落在哪个目标的账上），但契约里不提它。
 */
const GOAL_TOOL_OUTPUT = {
    schema: {
        type: 'object',
        properties: {
            ok: { type: 'boolean' },
            status: { type: 'string', enum: ['ok', 'error'] },
            message: { type: 'string' },
            revision: { type: 'integer' },
            kind: { type: 'string', enum: [...LEDGER_KINDS] },
        },
        required: ['ok', 'status', 'message'],
        additionalProperties: true,
    },
    render: (_args, value) => [{ type: 'text', text: String(value?.message ?? JSON.stringify(value)) }],
};

/**
 * 工具调用属于哪个目标（一次会话一份契约）。
 * @param {any} exec 宿主的执行上下文。
 * @returns {string}
 */
export function goalIdOf(exec = {}) {
    const agent = exec?.agent ?? null;
    const sessionId = agent?.session?.id ?? exec?.sessionId ?? exec?.session?.id ?? null;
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
 * 构造四个工具的定义（纯数据 + 处理器，不碰宿主）。
 * 导出它，是为了让「工具契约」能被测试直接断言，不必起一个真宿主。
 *
 * @param {{ledger: any, logger?: any, now?: () => number}} deps
 * @returns {Array<{name: string, description: string, parameters: object, output: object, execute: Function}>}
 */
export function buildGoalToolDefinitions({ ledger, logger = console, now = () => Date.now(), onContractChanged = null } = {}) {
    if (!ledger || typeof ledger.append !== 'function') {
        throw new Error('工具需要一个账本（ledger）');
    }

    /**
     * 契约写进账本后**同步**通知守卫更新内存快照。
     *
     * ★ 为什么必须同步（真机实测出来的 bug）：守卫查的是内存快照（Map），
     *   以前只有**异步**的 refreshContract 会更新它 → goal_declare 返回时
     *   快照还是旧的 → **紧接着的下一个动作仍被判「没有契约」被拦下**
     *   （实测：声明成功（revision 1）后下一个写操作仍被 no-contract 拦）。
     *   回调失败只 warn：守卫会退回异步刷新，不影响这次声明已经写进账本。
     */
    const notifyContractChanged = (goalId, contract) => {
        if (typeof onContractChanged !== 'function') return;
        try {
            onContractChanged(goalId, contract);
        } catch (error) {
            logger?.warn?.(
                `[dsh-goal-board] 契约快照更新失败（守卫将退回异步刷新）: ${error?.message ?? error}`,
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
        const entry = await ledger.append({
            goalId,
            revision,
            at: now(),
            kind,
            from: current,
            to: contract,
            reason,
            by: 'model',
        });
        // 快照同步更新：守卫下一眼就能看到这份契约（不等异步刷新）。
        notifyContractChanged(goalId, entry.to);
        const prefix = current ? '目标契约已修订' : '目标契约已声明';
        return {
            ok: true,
            status: 'ok',
            goalId,
            revision: entry.revision,
            kind: entry.kind,
            message: `${prefix}（revision ${entry.revision}）。${contractLine(entry.to)}。`
                + '后续所有改动都要落在这份契约里；要改它请调用 goal_amend 并写清理由。',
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
        const revision = (await ledger.currentRevision(goalId)) + 1;
        const entry = await ledger.append({
            goalId,
            revision,
            at: now(),
            kind: 'amend',
            from: current,
            to: next,
            reason,
            by: 'model',
        });
        // 快照同步更新：守卫下一眼就能看到修订后的契约（不等异步刷新）。
        notifyContractChanged(goalId, entry.to);
        const changedText = Object.keys(changed).length > 0
            ? Object.keys(changed).join('、')
            : '无实质变化';
        return {
            ok: true,
            status: 'ok',
            goalId,
            revision: entry.revision,
            kind: entry.kind,
            message: `目标契约已修订（revision ${entry.revision}，改动：${changedText}）。理由：${reason}`,
        };
    };

    // ── goal_ack ────────────────────────────────────────────────────────────
    const handleAck = async (args = {}, exec = {}) => {
        const goalId = goalIdOf(exec);
        const reason = typeof args?.reason === 'string' ? args.reason.trim() : '';
        if (reason === '') {
            return failure(goalId, 'goal_ack 需要写清这次探索为什么在允许范围内（reason 不能为空）');
        }
        const current = await ledger.read(goalId);
        if (!current) {
            return failure(goalId, '这个会话还没有目标契约：先用 goal_declare 声明，再记录放行');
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

    // ── goal_history ────────────────────────────────────────────────────────
    const handleHistory = async (args = {}, exec = {}) => {
        const goalId = goalIdOf(exec);
        const limit = typeof args?.limit === 'number' && Number.isFinite(args.limit) && args.limit > 0
            ? Math.floor(args.limit)
            : undefined;
        const entries = await ledger.history(goalId, limit);
        if (entries.length === 0) {
            return {
                ok: true,
                status: 'ok',
                goalId,
                count: 0,
                entries: [],
                message: '这个会话还没有任何目标契约记录。',
            };
        }
        const lines = entries.map((entry) => {
            const changed = Object.keys(diffContracts(entry.from, entry.to));
            const detail = entry.kind === 'ack'
                ? '（不改契约）'
                : changed.length > 0 ? `（改动：${changed.join('、')}）` : '';
            return `#${entry.revision} ${entry.kind}${detail} — ${entry.reason}`;
        });
        return {
            ok: true,
            status: 'ok',
            goalId,
            count: entries.length,
            entries,
            message: `目标契约共 ${entries.length} 条记录（按时间正序）：\n${lines.join('\n')}`,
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
            name: 'goal_history',
            description: '读回本次会话的目标契约台账：按时间正序返回每一条记录'
                + '（修订号、类型、理由、变更前后）。',
            parameters: strictObject({
                limit: { type: 'integer', description: '只看最近 N 条（不给就返回全部）。' },
            }),
            output: GOAL_TOOL_OUTPUT,
            execute: handleHistory,
        },
    ];
}

/**
 * 把四个工具注册到宿主的工具注册表。
 *
 * @param {any} ctx 宿主上下文。
 * @param {{ledger: any, logger?: any, now?: () => number, onContractChanged?: (goalId: string, contract: object) => void}} deps
 * @returns {Array<{name: string, description: string, parameters: object, output: object, execute: Function}>}
 */
export function registerGoalTools(ctx, { ledger, logger = console, now, onContractChanged = null } = {}) {
    const definitions = buildGoalToolDefinitions({ ledger, logger, now, onContractChanged });
    ctx?.inject?.(['tools'], (tctx) => {
        if (typeof tctx?.tools?.register !== 'function') {
            logger?.warn?.('[dsh-goal-board] 宿主没有提供 ctx.tools.register，目标工具未注册');
            return;
        }
        for (const definition of definitions) {
            try {
                const unregister = tctx.tools.register(definition);
                if (typeof unregister === 'function' && typeof tctx?.effect === 'function') {
                    tctx.effect(() => () => {
                        try { unregister(); } catch { /* 注销失败不影响卸载 */ }
                    }, `dsh-goal-board: ${definition.name}`);
                }
            } catch (error) {
                logger?.warn?.(
                    `[dsh-goal-board] 工具 ${definition.name} 注册失败：`,
                    error?.message ?? error,
                );
            }
        }
    });
    return definitions;
}
