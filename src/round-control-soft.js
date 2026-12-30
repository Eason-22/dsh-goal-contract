/**
 * 「轮次控制 · 软提示」的唯一文案出处（2026-12-19 v4 合流契约，spec §3）。
 *
 * ★ 这里只做一件事：把 v4 的五种软提醒的**逐字文案**集中到一个纯模块里
 *   （toolFail / loop / idle / textRepeat 提前 / textRepeat 截断后）。
 *   `src/index.js`、`src/stream-breaker.js` 只从这一处取文案，
 *   不许在别处再拼一份 —— 一处口径只有一种说法。
 *
 * ★ 文案本身不宣称拦截：不写「已拦截 / 已停下 / 强制打断」。
 *   空转且只剩等待用户时是否暂停原生目标由接线层按状态决定；这里只把两条出路说清楚。
 *   唯一会写「已被截断」的是 textRepeat 截断后那一句 —— 因为那时截断真的发生了。
 *
 * ★ 纯函数：不读盘、不看时钟、不读全局配置；缺参不抛错（次数不可得写 `?`，工具名不可得写 `?`）。
 */

/** 统一审计 class（内部 class：由各触发器的开关决定调不调用，不查按类开关表）。 */
export const ROUND_CONTROL_SOFT_CLASS = 'round-control';

/** 统一提示头（逐字，不得改写）。 */
export const ROUND_CONTROL_SOFT_HEADER = '【轮次控制 · 软提示】';

/** 次数归一成文案里的数字；不可得时写 `?`（绝不抛错）。 */
function countTextOf(value) {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? String(Math.floor(n)) : '?';
}

/** 工具名归一：去首尾空白；空串写 `?`。 */
function toolNameOf(value) {
    const name = String(value ?? '').trim();
    return name === '' ? '?' : name;
}

/**
 * toolFail（工具连续报同一个错）到阈值时的软提醒。
 *
 * @param {{toolName?: string, count?: number}} [detail] 工具名与连续同错次数。
 * @returns {string}
 */
export function toolFailSoftText({ toolName, count } = {}) {
    return `${ROUND_CONTROL_SOFT_HEADER}工具「${toolNameOf(toolName)}」已连续 ${countTextOf(count)} 次报同一个错。`
        + '请自行判断是否异常；若确实有问题，建议转换思路，不要原样反复尝试。';
}

/**
 * loop（循环检测）到阈值时的软提醒。
 *
 * @param {{toolName?: string, count?: number}} [detail] 触发这次提醒的工具名与重复次数。
 * @returns {string}
 */
export function loopSoftText({ toolName, count } = {}) {
    return `${ROUND_CONTROL_SOFT_HEADER}检测到工具「${toolNameOf(toolName)}」最近 ${countTextOf(count)} 次调用结果相同（或 A→B 来回摆）。`
        + '请自行判断是否在原地打转；若确实如此，建议转换思路，不要原样反复尝试。';
}

/**
 * 空转（连续几轮没有新进展）首次软提醒。
 *
 * @returns {string}
 */
export function idleSoftText() {
    return `${ROUND_CONTROL_SOFT_HEADER}检测到最近几轮没有新的进展。`
        + '请自行判断：还有别的办法就换个思路，不要原样反复尝试；'
        + '如果只能等用户（等拍板、等回复），别原地重试，还没挂起问题就先用 goal_ask(action:"ask") 把问题挂起，然后停手等回复，别把未完成标成完成。';
}

/**
 * textRepeat 提前预警（还没到上限、还没截断）。
 *
 * @param {{count?: number, limit?: number}} [detail] 已连续重复次数与上限；上限不可得时省略括号。
 * @returns {string}
 */
export function textRepeatWarningSoftText({ count, limit } = {}) {
    const rawLimit = Number(limit);
    const limitOk = Number.isFinite(rawLimit) && rawLimit > 0;
    const limitText = limitOk ? `（上限 ${Math.floor(rawLimit)} 次）` : '';
    return `${ROUND_CONTROL_SOFT_HEADER}刚才那段输出已连续重复 ${countTextOf(count)} 次${limitText}。`
        + '请自行判断是否在重复；若确实如此，建议换个说法，不要原样再贴一遍。';
}

/**
 * textRepeat 截断后说明（上一轮被硬截断、这一轮开头告诉模型原因与接下来怎么做）。
 *
 * @param {{count?: number, unit?: string}} [detail] 连续重复次数；`unit` 保留签名但不写进文案（避免把重复片段又贴一遍）。
 * @returns {string}
 */
export function textRepeatBrokenSoftText({ count } = {}) {
    return `${ROUND_CONTROL_SOFT_HEADER}刚才那段输出因连续重复 ${countTextOf(count)} 次已被截断。`
        + '请回到原任务，换个说法继续，不要原样反复尝试。';
}
