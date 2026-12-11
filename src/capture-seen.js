/**
 * 捕获提醒的**去重状态**：指纹 → 上次提醒时刻（Map<string, number>）。
 *
 * 缺口（用户 2026-11-26 报障「【捕获】同一句话连续多轮反复出现」）：
 *   `createCaptureReminderStore`（src/index.js）单实例内同一句只提醒一次
 *   （实测读数：register#2 → null (deduped) / step2: remind=0 flow=1），
 *   **但去重状态活在一只内存 Map 里** —— 插件一重载 / DSH 一重启就清空，
 *   于是同一句被当成新话再提醒一次。
 *
 * 本文件是**纯函数层**：只管「这个指纹最近提醒过没有」「怎么落盘 / 怎么还原」，
 * **零 fs 依赖、零外部依赖**（不 import fs/path），因此可被直接单测覆盖。
 * 磁盘接线（读文件、写文件、原子替换）是下一单的事。
 *
 * ── 三条口径（与测试一一对应） ────────────────────────────────────────────
 * ① **窗口内才算「最近见过」**：窗口 = CAPTURE_SEEN_WINDOW_MS（30 分钟）。
 * ② **窗口外必须重新提醒**：同一句隔超过 30 分钟再问，要当新话重新提醒，
 *    所以这里**不是永久去重** —— 永久静音等于把用户的提示通道焊死。
 * ③ **边界算窗口内**：age === WINDOW 视为「还在窗口内」（闭区间，
 *    判据写成 `age <= WINDOW`，不给边界留两套解释）。
 *
 * ── 不可变约定 ───────────────────────────────────────────────────────────
 * `markSeen` / `pruneSeen` 一律**返回新 Map**，绝不就地改入参 ——
 * 落盘接线会拿着旧 Map 做对照，入参被偷偷改了就分不清「这次改了什么」。
 *
 * ── 容错约定 ─────────────────────────────────────────────────────────────
 * 落盘文件是**外部输入**：可能是空的、被截断的、手工改坏的。
 * `deserializeSeen` 对任何坏内容一律**返回空 Map、绝不抛错** ——
 * 坏文件只该退化成「没去重」（多提醒一句），不该把插件搞崩。
 */

/** 去重时间窗：30 分钟。同一句隔超过这个时长再问，必须重新提醒。 */
export const CAPTURE_SEEN_WINDOW_MS = 30 * 60 * 1000;

/**
 * 判断一个时刻是否落在「现在」的窗口内（闭区间：age === WINDOW 算窗口内）。
 *
 * @param {number} lastSeenAt 上次提醒时刻（毫秒时间戳）。
 * @param {number} now 现在（毫秒时间戳）。
 * @returns {boolean} 在窗口内返回 true。
 */
function withinWindow(lastSeenAt, now) {
    if (!Number.isFinite(lastSeenAt) || !Number.isFinite(now)) return false;
    return now - lastSeenAt <= CAPTURE_SEEN_WINDOW_MS;
}

/**
 * 这个指纹最近提醒过没有（= 该不该再提醒一次）。
 *
 * @param {Map<string, number>} seen 指纹 → 上次提醒时刻。
 * @param {string} fingerprint 待判定的指纹。
 * @param {number} [now] 现在（毫秒时间戳，默认取真实时钟）。
 * @returns {boolean} 窗口内返回 true；窗口外返回 false；参数非法返回 false。
 */
export function isRecentlySeen(seen, fingerprint, now = Date.now()) {
    if (!(seen instanceof Map)) return false;
    if (typeof fingerprint !== 'string' || fingerprint === '') return false;
    if (!Number.isFinite(now)) return false;
    const lastSeenAt = seen.get(fingerprint);
    if (!Number.isFinite(lastSeenAt)) return false;
    return withinWindow(lastSeenAt, now);
}

/**
 * 剪掉窗口外的旧项，只留窗口内的（防落盘文件无限增长）。
 *
 * @param {Map<string, number>} seen 指纹 → 上次提醒时刻。
 * @param {number} [now] 现在（毫秒时间戳，默认取真实时钟）。
 * @returns {Map<string, number>} 新 Map（入参不改）。
 */
export function pruneSeen(seen, now = Date.now()) {
    const source = seen instanceof Map ? seen : new Map();
    if (!Number.isFinite(now)) return new Map(source);
    const next = new Map();
    for (const [fingerprint, lastSeenAt] of source) {
        if (typeof fingerprint !== 'string' || fingerprint === '') continue;
        if (!Number.isFinite(lastSeenAt) || lastSeenAt < 0) continue;
        if (withinWindow(lastSeenAt, now)) next.set(fingerprint, lastSeenAt);
    }
    return next;
}

/**
 * 记一次「这个指纹刚提醒过了」，并顺手把窗口外的旧项剪掉。
 *
 * @param {Map<string, number>} seen 指纹 → 上次提醒时刻（**不会被修改**）。
 * @param {string} fingerprint 刚提醒的指纹。
 * @param {number} [now] 现在（毫秒时间戳，默认取真实时钟）。
 * @returns {Map<string, number>} 新 Map（含新记录 + 已剪枝的旧记录）。
 */
export function markSeen(seen, fingerprint, now = Date.now()) {
    const source = seen instanceof Map ? seen : new Map();
    // 时间非法：原样返回一份副本（既不记新项，也不剪枝）—— 不猜、不丢数据。
    if (!Number.isFinite(now)) return new Map(source);
    const next = pruneSeen(source, now);
    if (typeof fingerprint === 'string' && fingerprint !== '') {
        next.set(fingerprint, now);
    }
    return next;
}

/**
 * 序列化成字符串（JSON 对象：{"指纹": 时刻, ...}；空 Map → "{}"）。
 *
 * 只做序列化，**不依赖时钟**（剪枝交给 pruneSeen / markSeen），
 * 这样同一个 Map 序列化多少次都得到同一个字符串。
 *
 * @param {Map<string, number>} seen 指纹 → 上次提醒时刻。
 * @returns {string} JSON 字符串（永远是合法 JSON）。
 */
export function serializeSeen(seen) {
    const source = seen instanceof Map ? seen : new Map();
    const out = {};
    for (const [fingerprint, lastSeenAt] of source) {
        if (typeof fingerprint !== 'string' || fingerprint === '') continue;
        if (!Number.isFinite(lastSeenAt) || lastSeenAt < 0) continue;
        out[fingerprint] = lastSeenAt;
    }
    return JSON.stringify(out);
}

/**
 * 从字符串还原成 Map。**坏内容一律返回空 Map，绝不抛错。**
 *
 * 判空 / 非 JSON / 不是对象（null、数组）/ 值非法（NaN、负数、不是数字）
 *   → 全部返回空 Map（整个文件当没去重处理，不做「部分保留」：
 *     落盘文件要么完整可用，要么整体作废，避免半坏状态给出半真结论）。
 *
 * @param {string} text 落盘文本。
 * @returns {Map<string, number>} 还原后的 Map（坏内容 → 空 Map）。
 */
export function deserializeSeen(text) {
    if (typeof text !== 'string') return new Map();
    const trimmed = text.trim();
    if (trimmed === '') return new Map();
    let parsed;
    try {
        parsed = JSON.parse(trimmed);
    } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        return new Map();
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return new Map();
    const entries = Object.entries(parsed);
    const out = new Map();
    for (const [fingerprint, lastSeenAt] of entries) {
        if (typeof fingerprint !== 'string' || fingerprint === '') return new Map();
        if (typeof lastSeenAt !== 'number' || !Number.isFinite(lastSeenAt) || lastSeenAt < 0) {
            return new Map();
        }
        out.set(fingerprint, lastSeenAt);
    }
    return out;
}
