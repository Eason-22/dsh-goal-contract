/**
 * 对齐状态机：**纯函数**，全部返回新对象，不改入参。
 *
 * 来源：dsh-requirements-alignment@0.4.2 (MIT) —— 原文件 `lib/alignment-state.js`
 *   仓库：https://github.com/jiezeng2004-design/dsh-requirements-alignment
 * 改动：
 *   - 去掉首行 `import {} from "./types.js"`（上游是纯类型导入，编译后为空）；
 *   - 补 JSDoc 类型注释（本仓库 `type: module`，不引 TS 编译器）；
 *   - **逻辑一行未改**：函数名、判定顺序、返回值形状全部与上游一致，
 *     便于将来与上游 diff。
 *
 * @module dsh-goal-contract/upstream/alignment-state
 */

/**
 * 状态机内部快照。
 *
 * @typedef {object} AlignmentState
 * @property {number} lastBaselineOrder 最后一次写契约的顺序键（-1 = 没有）。
 * @property {number} driftCount 漂移候选累计数。
 * @property {object} [lastDrift] 最后一次漂移候选。
 * @property {number} lastDecisionOrder 最后一次裁决的顺序键（-1 = 没有）。
 * @property {object} [lastDecision] 最后一次用户裁决。
 * @property {number} manualChecks 手动检查次数。
 * @property {number} [lastManualCheckAt] 最后一次手动检查时刻。
 */

/**
 * 折叠视图（对外形状）。
 *
 * @typedef {object} AlignmentStatus
 * @property {object} [baseline] 当前契约（没有任何契约时没有这一项）。
 * @property {number} revision `baseline?.revision ?? 0`（0 = 还没记录过契约）。
 * @property {number} driftCount 漂移候选数量。
 * @property {object} [lastDrift] 最后一次漂移候选。
 * @property {object} [lastDecision] 最后一次用户裁决。
 * @property {'unknown' | 'aligned' | 'drift-pending' | 'baseline-update-pending'} status 当前姿态。
 * @property {number} manualChecks 手动检查次数。
 * @property {number} [lastManualCheckAt] 最后一次手动检查时刻。
 */

/** 全零快照：没有契约、没有漂移、没有裁决、没有检查。 */
export const EMPTY_ALIGNMENT_STATE = {
    lastBaselineOrder: -1,
    driftCount: 0,
    lastDecisionOrder: -1,
    manualChecks: 0
};

/**
 * 值是否像一个契约载荷（折叠时会接受的那种）。
 * @param {unknown} value
 * @returns {boolean}
 */
function isBaselineLike(value) {
    return typeof value === 'object' && value !== null && typeof value.revision === 'number';
}

/**
 * 迁移：写入（或整体替换）契约，`order` 是它的顺序键。
 * @param {AlignmentState} state
 * @param {object} baseline
 * @param {number} order
 * @returns {AlignmentState}
 */
export function applyBaseline(state, baseline, order) {
    return { ...state, baseline, lastBaselineOrder: order };
}

/**
 * 迁移：记录一次漂移候选（`visibleThroughSeq` 是它的可见边界）。
 * @param {AlignmentState} state
 * @param {{reason: string, description: string, requiredChange?: string, at: number}} data
 * @param {number} visibleThroughSeq
 * @returns {AlignmentState}
 */
export function applyDrift(state, data, visibleThroughSeq) {
    return {
        ...state,
        driftCount: state.driftCount + 1,
        lastDrift: {
            driftSeq: visibleThroughSeq,
            reason: data.reason,
            description: data.description,
            ...(data.requiredChange === undefined ? {} : { requiredChange: data.requiredChange }),
            at: data.at
        }
    };
}

/**
 * 迁移：记录一次用户裁决（`order` 是它的顺序键）。
 * @param {AlignmentState} state
 * @param {{driftSeq: number, decision: string, note?: string, at: number}} data
 * @param {number} order
 * @returns {AlignmentState}
 */
export function applyDecision(state, data, order) {
    return {
        ...state,
        lastDecision: {
            driftSeq: data.driftSeq,
            decision: data.decision,
            ...(data.note === undefined ? {} : { note: data.note }),
            at: data.at
        },
        lastDecisionOrder: order
    };
}

/**
 * 迁移：记录一次手动检查。
 * @param {AlignmentState} state
 * @param {number} at
 * @returns {AlignmentState}
 */
export function applyManualCheck(state, at) {
    return {
        ...state,
        manualChecks: state.manualChecks + 1,
        lastManualCheckAt: at
    };
}

/**
 * 从快照推导对齐姿态 —— 旧版折叠规则的精确复刻：
 *
 * 1. 最后一次漂移还没有配对的裁决 → `drift-pending`；
 * 2. approve/revise 裁决**晚于**最后一次契约写入（契约还没跟上）→ `baseline-update-pending`；
 * 3. 其余由契约决定 `aligned` / `unknown`。
 *
 * @param {AlignmentState} state
 * @returns {'unknown' | 'aligned' | 'drift-pending' | 'baseline-update-pending'}
 */
export function deriveAlignmentStatus(state) {
    const driftPending = state.lastDrift !== undefined
        && (state.lastDecision === undefined || state.lastDecision.driftSeq !== state.lastDrift.driftSeq);
    const updatePending = state.lastDecision !== undefined
        && (state.lastDecision.decision === 'approve' || state.lastDecision.decision === 'revise')
        && state.lastDecisionOrder > state.lastBaselineOrder;
    return driftPending
        ? 'drift-pending'
        : updatePending
            ? 'baseline-update-pending'
            : state.baseline === undefined
                ? 'unknown'
                : 'aligned';
}

/**
 * 把快照投影成对外的 {@link AlignmentStatus} 形状。
 * @param {AlignmentState} state
 * @returns {AlignmentStatus}
 */
export function snapshotToStatus(state) {
    return {
        ...(state.baseline === undefined ? {} : { baseline: state.baseline }),
        revision: state.baseline?.revision ?? 0,
        driftCount: state.driftCount,
        ...(state.lastDrift === undefined ? {} : {
            lastDrift: {
                reason: state.lastDrift.reason,
                description: state.lastDrift.description,
                ...(state.lastDrift.requiredChange === undefined ? {} : { requiredChange: state.lastDrift.requiredChange }),
                at: state.lastDrift.at
            }
        }),
        ...(state.lastDecision === undefined ? {} : {
            lastDecision: {
                driftSeq: state.lastDecision.driftSeq,
                decision: state.lastDecision.decision,
                ...(state.lastDecision.note === undefined ? {} : { note: state.lastDecision.note }),
                at: state.lastDecision.at
            }
        }),
        status: deriveAlignmentStatus(state),
        manualChecks: state.manualChecks,
        ...(state.lastManualCheckAt === undefined ? {} : { lastManualCheckAt: state.lastManualCheckAt })
    };
}

/**
 * 解析某条日志边界上生效的状态：**最后一个** `visibleThroughSeq <= boundary`
 * 的检查点。检查点必须按升序排列；空时间线返回全零状态。
 *
 * @param {Array<{visibleThroughSeq: number, state: AlignmentState}>} checkpoints 全状态检查点时间线（升序）。
 * @param {number} boundary 含边界序号（例如分叉点的 `seedLength - 1`）。
 * @returns {AlignmentState}
 */
export function stateAt(checkpoints, boundary) {
    let result = EMPTY_ALIGNMENT_STATE;
    for (const checkpoint of checkpoints) {
        if (checkpoint.visibleThroughSeq <= boundary) {
            result = checkpoint.state;
        }
        else {
            break;
        }
    }
    return result;
}

/** 常量的空对外状态（没有契约，什么都没记录）。 */
export const EMPTY_ALIGNMENT_STATUS = {
    revision: 0,
    driftCount: 0,
    status: 'unknown',
    manualChecks: 0
};

/**
 * 把一份会话日志折叠成旧版检查点时间线：每一次对齐状态变更一个检查点，
 * `visibleThroughSeq = event.seq`，与旧版折叠完全一致（含契约形状的防御性检查，
 * 以及 v0.1 `alignment/status` 手动检查的计数）。
 *
 * @param {Array<{type: string, seq: number, data: any}>} events 会话日志（或它的任一前缀）。
 * @returns {Array<{visibleThroughSeq: number, state: AlignmentState}>} 升序检查点时间线。
 */
export function foldLegacyTimeline(events) {
    const checkpoints = [];
    let state = EMPTY_ALIGNMENT_STATE;
    for (const event of events) {
        switch (event.type) {
            case 'alignment/baseline':
            case 'alignment/baseline-updated': {
                const candidate = event.data.baseline;
                if (isBaselineLike(candidate)) {
                    state = applyBaseline(state, candidate, event.seq);
                    checkpoints.push({ visibleThroughSeq: event.seq, state });
                }
                break;
            }
            case 'alignment/drift': {
                const data = event.data;
                state = applyDrift(state, {
                    reason: data.reason,
                    description: data.description,
                    ...(data.requiredChange === undefined ? {} : { requiredChange: data.requiredChange }),
                    at: data.at
                }, event.seq);
                checkpoints.push({ visibleThroughSeq: event.seq, state });
                break;
            }
            case 'alignment/decision': {
                const data = event.data;
                state = applyDecision(state, {
                    driftSeq: data.driftSeq,
                    decision: data.decision,
                    ...(data.note === undefined ? {} : { note: data.note }),
                    at: data.at
                }, event.seq);
                checkpoints.push({ visibleThroughSeq: event.seq, state });
                break;
            }
            case 'alignment/manual-check': {
                state = applyManualCheck(state, event.data.at);
                checkpoints.push({ visibleThroughSeq: event.seq, state });
                break;
            }
            case 'alignment/status': {
                // 旧版 v0.1 手动检查快照。
                if (event.data.kind === 'manual-check') {
                    state = applyManualCheck(state, event.data.at);
                    checkpoints.push({ visibleThroughSeq: event.seq, state });
                }
                break;
            }
            default:
                break;
        }
    }
    return checkpoints;
}

/**
 * 时间线的最后一个快照（日志头的状态），没有检查点时返回全零状态。
 * @param {Array<{visibleThroughSeq: number, state: AlignmentState}>} checkpoints
 * @returns {AlignmentState}
 */
export function latestState(checkpoints) {
    return checkpoints.length === 0 ? EMPTY_ALIGNMENT_STATE : checkpoints[checkpoints.length - 1].state;
}
