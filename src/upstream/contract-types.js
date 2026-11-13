/**
 * 目标契约的**纯类型**与常量：漂移分类（8 类）、契约结构、决策三态。
 *
 * 来源：dsh-requirements-alignment@0.4.2 (MIT) —— 原文件 `lib/types.js` + `lib/types.d.ts`
 *   仓库：https://github.com/jiezeng2004-design/dsh-requirements-alignment
 * 改动：
 *   - 去掉 `import type { SessionEvent } from '@deepseek-ai/dsh-session/types'`；
 *   - **不搬** `declare module '@deepseek-ai/dsh-session/types'` 那整段模块增强
 *     （它会把 6 个私有事件类型塞进官方类型表）；
 *   - **不搬** 上游的运行时模式机（ALIGNMENT_MODES / isAlignmentMode / validateAlignmentMode）
 *     与旧会话事件词表（LEGACY_ALIGNMENT_EVENT_TYPES / isLegacyAlignmentEventType）：
 *     本插件不写会话事件，也不复用上游的 auto/manual/off 模式；
 *   - TS 声明改为 JSDoc `@typedef`（本仓库 `type: module`，不引 TS 编译器）；
 *   - **新增** `ALIGNMENT_DECISION_KINDS`：上游只有类型、没有运行时数组，
 *     这里补一个常量数组让「三态」在运行时可断言。
 *   - 逻辑与常量值与上游逐字一致（DRIFT_REASONS 的 8 项与顺序未改）。
 *
 * @module dsh-goal-contract/upstream/contract-types
 */

/**
 * 有限漂移分类。漂移候选是**方向级**变化，不是代码质量问题；
 * 各类别的定义见 `policy-text.js` 的策略全文。
 * @typedef {'scope-expansion'
 *   | 'constraint-conflict'
 *   | 'behavior-change'
 *   | 'architecture-shift'
 *   | 'data-model-change'
 *   | 'compatibility-change'
 *   | 'assumption-invalidated'
 *   | 'user-direction-change'} DriftReason
 */

/** 全部合法漂移原因（恰好 8 项；顺序与上面的 {@link DriftReason} 一致）。 */
export const DRIFT_REASONS = [
    'scope-expansion',
    'constraint-conflict',
    'behavior-change',
    'architecture-shift',
    'data-model-change',
    'compatibility-change',
    'assumption-invalidated',
    'user-direction-change'
];

/**
 * 用户对一个漂移候选的裁决。
 * @typedef {'approve' | 'reject' | 'revise'} AlignmentDecisionKind
 */

/** 决策三态的运行时形式（上游只有类型，这里补一个可断言的数组）。 */
export const ALIGNMENT_DECISION_KINDS = ['approve', 'reject', 'revise'];

/**
 * 目标契约（一次任务一份）：用户要什么、执行必须保住什么。
 * 刻意保持最小 —— 只装决定方向的东西，不是一份完整规格。
 *
 * @typedef {object} RequirementBaseline
 * @property {number} revision 从 1 开始的契约修订号；没有契约时折叠视图报 0（隐式契约）。
 * @property {string} [goal] 用户要的任务，一句话。
 * @property {string[]} [explicitConstraints] 硬边界（"不改 UI"、"保持公开 API"）。
 * @property {string[]} [mustPreserve] 执行必须保住的行为 / 数据格式。
 * @property {string[]} [allowedScope] 允许动的东西。
 * @property {string[]} [userDecisions] 已定案、影响方向的用户决定。
 * @property {string[]} [openDirectionDecisions] 还在等用户拍板的方向性问题。
 * @property {number} updatedAt 记录时刻（epoch 毫秒）。
 */

/**
 * 一次漂移候选。
 *
 * @typedef {object} DriftCandidate
 * @property {DriftReason} reason 为什么这是漂移候选（有限分类）。
 * @property {string} description 打算做的、会改变方向的事。
 * @property {string} [requiredChange] 契约需要变成什么（知道时填）。
 * @property {number} at 记录时刻（epoch 毫秒）。
 */

/**
 * 用户对一次漂移候选的裁决。
 *
 * @typedef {object} DriftDecision
 * @property {number} driftSeq 所答漂移事件的 seq。
 * @property {AlignmentDecisionKind} decision 用户的裁决。
 * @property {string} [note] 自由文本备注（自定义答案）。
 * @property {number} at 记录时刻（epoch 毫秒）。
 */

/**
 * 会话的对齐姿态。
 *
 * - `unknown`：还没有任何契约（模型心里有个隐式契约）；
 * - `aligned`：最后一次漂移已了结，且（当裁决是 approve/revise 时）有更新的契约记录了新方向；
 * - `drift-pending`：最后一次漂移还在等用户裁决；
 * - `baseline-update-pending`：用户已经批准或改定了方向，但新契约还没写下来 ——
 *   此刻仍按旧契约生效，**不能**折叠成 `aligned`。
 *
 * @typedef {'unknown' | 'aligned' | 'drift-pending' | 'baseline-update-pending'} AlignmentStatusValue
 */
