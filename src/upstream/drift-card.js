/**
 * 漂移卡片：**纯函数**部分 —— 输入校验、契约构造、问题构造、答案映射、结果渲染。
 *
 * 来源：dsh-requirements-alignment@0.4.2 (MIT) —— 原文件 `lib/baseline-tool.js`
 *   仓库：https://github.com/jiezeng2004-design/dsh-requirements-alignment
 * 改动：
 *   - 去掉 `import { defineTool } from '@deepseek-ai/dsh-tools'` 与
 *     `import { UserQuestionError } from '@deepseek-ai/dsh-user-questions'`；
 *   - **不搬** `registerEstablishBaseline` / `registerReportDrift`（它们注册工具、依赖宿主
 *     提问通道与上游的 store，属于接线层）；**不搬** 私有辅助 `requireCallingAgent`；
 *   - `DRIFT_REASONS` 改为从 `./contract-types.js` 引入（上游从 `./types.js` 引入）；
 *   - 补 JSDoc 类型注释（本仓库 `type: module`，不引 TS 编译器）；
 *   - **逻辑与错误文案逐字未改**（文案里的 `establish_baseline` / `report_drift`
 *     是上游的工具名，保持原样以便与上游 diff；本插件的工具名由接线单决定）。
 *
 * @module dsh-goal-contract/upstream/drift-card
 */

import { DRIFT_REASONS } from './contract-types.js';

/**
 * 一个可呈现的选项。
 * @typedef {object} DriftOption
 * @property {string} label 选项文案。
 * @property {string} [description] 选项说明。
 */

/** 漂移问题的稳定 id，答案里会回显它。 */
export const DRIFT_QUESTION_ID = 'alignment-drift';

/** 模型没给选项时的默认漂移选项。 */
export const DEFAULT_DRIFT_OPTIONS = [
    {
        label: 'Approve the direction change',
        description: 'Updates the requirement baseline; the new direction is recorded and the work continues.'
    },
    {
        label: 'Stay within the current scope',
        description: 'Keeps the requirement baseline unchanged; find another approach or stop.'
    }
];

/**
 * 校验契约输入：字符串数组，且至少有一项有内容。
 * @param {unknown} input
 * @returns {{goal?: string, explicitConstraints?: string[], mustPreserve?: string[], allowedScope?: string[], userDecisions?: string[], openDirectionDecisions?: string[]}}
 */
export function validateBaselineInput(input) {
    if (typeof input !== 'object' || input === null)
        throw new Error('establish_baseline: baseline must be an object');
    const record = /** @type {Record<string, any>} */ (input);
    const textFields = ['goal'];
    const listFields = ['explicitConstraints', 'mustPreserve', 'allowedScope', 'userDecisions', 'openDirectionDecisions'];
    const out = {};
    for (const key of textFields) {
        const value = record[key];
        if (value !== undefined) {
            if (typeof value !== 'string')
                throw new Error(`establish_baseline: baseline.${key} must be a string`);
            out[key] = value;
        }
    }
    for (const key of listFields) {
        const value = record[key];
        if (value !== undefined) {
            if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
                throw new Error(`establish_baseline: baseline.${key} must be an array of strings`);
            }
            out[key] = [...value];
        }
    }
    const hasContent = (out.goal !== undefined && out.goal.trim() !== '')
        || listFields.some((key) => (out[key]?.length ?? 0) > 0);
    if (!hasContent)
        throw new Error('establish_baseline: baseline must include a goal or at least one constraint/scope/decision item');
    return out;
}

/**
 * 用校验过的输入构造整份契约（修订号 +1）。
 * @param {ReturnType<typeof validateBaselineInput>} input
 * @param {{revision?: number} | undefined} current 当前契约（没有则 undefined）。
 * @param {number} now 记录时刻（epoch 毫秒）。
 * @returns {object} 新契约。
 */
export function buildBaseline(input, current, now) {
    return {
        revision: (current?.revision ?? 0) + 1,
        ...(input.goal === undefined ? {} : { goal: input.goal }),
        ...(input.explicitConstraints === undefined ? {} : { explicitConstraints: input.explicitConstraints }),
        ...(input.mustPreserve === undefined ? {} : { mustPreserve: input.mustPreserve }),
        ...(input.allowedScope === undefined ? {} : { allowedScope: input.allowedScope }),
        ...(input.userDecisions === undefined ? {} : { userDecisions: input.userDecisions }),
        ...(input.openDirectionDecisions === undefined ? {} : { openDirectionDecisions: input.openDirectionDecisions }),
        updatedAt: now
    };
}

/**
 * 校验模型给的漂移问题选项（2-3 个互不相同的文案）。
 * @param {unknown} input
 * @returns {DriftOption[] | undefined} 校验通过时的选项；输入 undefined 则原样返回 undefined。
 */
export function validateDriftOptions(input) {
    if (input === undefined)
        return undefined;
    if (!Array.isArray(input))
        throw new Error('report_drift: options must be an array');
    if (input.length < 2 || input.length > 3)
        throw new Error('report_drift: options must contain 2-3 items');
    const options = [];
    for (const raw of input) {
        if (typeof raw !== 'object' || raw === null || typeof raw.label !== 'string') {
            throw new Error('report_drift: each option must have a string label');
        }
        const label = raw.label;
        if (label.trim() === '')
            throw new Error('report_drift: option labels must not be blank');
        const description = raw.description;
        if (description !== undefined && typeof description !== 'string')
            throw new Error('report_drift: option descriptions must be strings');
        options.push(description === undefined ? { label } : { label, description });
    }
    if (new Set(options.map((option) => option.label)).size !== options.length) {
        throw new Error('report_drift: option labels must be distinct');
    }
    return options;
}

/**
 * 校验漂移报告的全部参数（写任何持久状态之前）。
 * @param {unknown} input
 * @returns {{reason: string, description: string, requiredChange?: string, options?: DriftOption[]}}
 */
export function validateDriftArgs(input) {
    if (typeof input !== 'object' || input === null)
        throw new Error('report_drift: arguments must be an object');
    const record = /** @type {Record<string, any>} */ (input);
    const reason = record.reason;
    if (typeof reason !== 'string' || !DRIFT_REASONS.includes(reason)) {
        throw new Error(`report_drift: reason must be one of ${DRIFT_REASONS.join(', ')}`);
    }
    const description = record.description;
    if (typeof description !== 'string' || description.trim() === '') {
        throw new Error('report_drift: description must be a non-empty string');
    }
    const requiredChange = record.requiredChange;
    if (requiredChange !== undefined && typeof requiredChange !== 'string') {
        throw new Error('report_drift: requiredChange must be a string when provided');
    }
    const options = validateDriftOptions(record.options);
    return {
        reason: reason,
        description,
        ...(requiredChange === undefined ? {} : { requiredChange }),
        ...(options === undefined ? {} : { options })
    };
}

/**
 * 把模型给的方向选项**加上**两个默认选项（按文案去重）。
 * 无论模型怎么写，用户永远能看到「批准」与「留在原范围内」这两个确切选项，
 * 这样「留下」的意图不会被模型改写的文案困住、误记成一次修订。
 * @param {DriftOption[]} options
 * @returns {DriftOption[]} 呈现给用户的完整选项列表。
 */
export function withDefaultOptions(options) {
    const labels = new Set(options.map((option) => option.label));
    const defaults = DEFAULT_DRIFT_OPTIONS.filter((option) => !labels.has(option.label));
    return [...options, ...defaults];
}

/**
 * 构造给用户看的漂移问题。
 * @param {string} reason
 * @param {string} description
 * @param {string} [requiredChange]
 * @param {DriftOption[]} options
 * @returns {{id: string, header: string, question: string, detail: string, options: DriftOption[]}}
 */
export function buildDriftQuestion(reason, description, requiredChange, options) {
    return {
        id: DRIFT_QUESTION_ID,
        header: 'Requirement drift',
        question: `This action would change the task direction: ${description} (reason: ${reason}). How should I proceed?`,
        detail: requiredChange === undefined ? '' : `Required baseline change: ${requiredChange}`,
        options
    };
}

/**
 * 把一次用户回答映射成裁决。
 *
 * 语义：
 * - 非空自由文本（`custom`）→ `revise`，note = 用户自己的话；
 * - 选中默认选项 → 按文案精确映射成 `approve` / `reject`；
 * - 选中**模型给的**选项（一个具体的替代方向）→ `revise`，note = 选中项的文案 ——
 *   选了替代方向就是方向变更，绝不是拒绝；
 * - 任何无法可靠解读的回答（没选、选了多个、选了没呈现过的文案）一律抛错：
 *   响亮失败好过把决定悄悄记成 `reject`。
 *
 * @param {string[]} selected 用户选中的选项文案。
 * @param {string} [custom] 自由文本答案（如果有）。
 * @param {DriftOption[]} [presented] 问题实际呈现的选项（模型没给时用默认值）。
 * @returns {{decision: 'approve' | 'reject' | 'revise', note?: string}} 映射出的裁决。
 */
export function mapDriftAnswer(selected, custom, presented = DEFAULT_DRIFT_OPTIONS) {
    if (custom !== undefined && custom.trim() !== '')
        return { decision: 'revise', note: custom.trim() };
    if (selected.length === 0) {
        throw new Error('report_drift: the drift question was answered without a selection — the user decision cannot be inferred; run report_drift again');
    }
    if (selected.length > 1) {
        throw new Error('report_drift: multiple options were selected — a drift decision needs exactly one direction; run report_drift again');
    }
    const label = selected[0];
    if (label === DEFAULT_DRIFT_OPTIONS[0].label)
        return { decision: 'approve' };
    if (label === DEFAULT_DRIFT_OPTIONS[1].label)
        return { decision: 'reject' };
    const customOption = presented.find((option) => option.label === label);
    if (customOption !== undefined)
        return { decision: 'revise', note: customOption.label };
    throw new Error(`report_drift: the selected answer "${label}" is not one of the presented options — the user decision cannot be inferred; run report_drift again with the correct options`);
}

/**
 * 一次裁决的结果文案（给模型看）。
 * 用户的确切选择（note）与漂移要求的变更原样回灌，
 * 这样模型不必再问一遍用户到底选了哪个方向。
 *
 * @param {'approve' | 'reject' | 'revise'} decision 记录下来的裁决。
 * @param {string} [note] 用户的确切选择（自由文本或选中项文案），`revise` 时通常有。
 * @param {string} [requiredChange] 漂移候选要求的契约变更（回灌给 approve/revise）。
 * @returns {string} 结果文案。
 */
export function renderDriftOutcome(decision, note, requiredChange) {
    const required = requiredChange === undefined ? '' : ` Required baseline change: ${requiredChange}.`;
    switch (decision) {
        case 'approve':
            return `The user approved the direction change. Call establish_baseline with the updated baseline (goal, constraints, scope reflecting the new direction) before continuing.${required}`;
        case 'reject':
            return 'The user chose to stay within the current requirement baseline. Do not make the change; adjust your approach to remain within the existing scope and constraints.';
        case 'revise':
            if (note !== undefined && note !== '') {
                return `The user chose the direction "${note}". Call establish_baseline with the updated baseline reflecting that direction before continuing.${required}`;
            }
            return `The user provided a new direction. Call establish_baseline with the updated baseline reflecting that direction before continuing.${required}`;
    }
}
