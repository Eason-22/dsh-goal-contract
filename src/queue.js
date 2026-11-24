/**
 * 「未完结（新想法）」：模型抽出来、**代码路由过来**的新想法。
 *
 * ★ #85 口径：这一块对用户叫「未完结事项（新想法）」——
 *   排进队列的新想法**不是**「下次汇报时提一句」的小事，而是**未完结事项**：
 *   主目标完成后**逐项裁决**（能并入里程碑的并入，不能的再建新目标）。
 *   ★ 数据结构与账本 schema **一个字都没改**（仍是 kind:'queue'，迁移风险为零）。
 *
 * ★ 这个模块只管**条目形状**与**纯函数 CRUD**（数组进、数组出）：
 *   真正落盘的是账本（`kind:'queue'` 的条目，append-only），
 *   所以「更新 / 删除」在这里是**改状态**、不是改历史 ——
 *   调用方把新状态写成一条新条目，读侧按 id 取**最后一条**说了算（同 accept 的口径）。
 *
 * ★ 条目形状（唯一）：`{id, text, quote, hint, near, conf, status, source, at}`
 *   - `id`     条目 id（**只由想法文本决定** —— 同一想法跨触发点得到同一个 id）
 *   - `text`   新想法本身（一句话；**优先用用户原话 quote**，没有原话才用 hint）
 *   - `quote`  **用户原话**（模型照抄的那句）—— 队列里必须留着它：
 *              用户回看队列时看到的是**自己说过的话**，不是模型的转述
 *   - `hint`   模型给的解释（这句话到底想说什么）
 *   - `near`   它靠近哪一条验收（**模型说的**；命中没有由代码核对）
 *   - `conf`   置信度 0..1
 *   - `status` open / noted / done / dropped
 *   - `source` 路由标签（见 goal-card.js 的 CARD_ROUTE_KINDS）或触发来源
 *   - `at`     进入队列的时刻（epoch 毫秒）
 *
 * ★ 为什么队列**默认收纳**「判断不出来」的想法：
 *   模型说不清、置信度低、near 没命中 —— 这些**不是错误**，
 *   丢掉就等于用户的原话消失了；收进队列，人有空再看。
 *
 * @module dsh-goal-contract/queue
 */

/** 队列条目的合法状态（白名单：白名单外的值一律当 'open'）。 */
export const QUEUE_STATUSES = Object.freeze(['open', 'noted', 'done', 'dropped']);

/**
 * 三选一之后，队列条目该变成什么状态（R5）。
 *
 * ★ 为什么要有：路由闸让模型三选一，但**队列的现状没跟着走** ——
 *   `skip` 之后那句话还以 `open` 留在队列里（用户回看队列时，它还在那儿）；
 *   `append` 之后它已经并进目标了，却还挂在队列里当一条待办。
 *   **三选一的结果与队列现状对不上 = 账本会说假话**。
 *   于是：
 *   - `append` → `noted`（已并入目标，不再是待办，也不再出现在队列里）；
 *   - `skip`   → `dropped`（明确丢弃，不再以 open 留着）；
 *   - `queue`  → `open`（继续留在队列里等下一个目标）。
 *
 * ★ 队列是 append-only 的：状态变化靠**再写一条同 id 的条目**体现，
 *   读侧按 id 取最后一条说了算（见 {@link reduceQueueEntries}）。
 */
export const ROUTE_QUEUE_STATUS = Object.freeze({
    append: 'noted',
    skip: 'dropped',
    queue: 'open',
});

/**
 * 这次路由动作之后，队列条目该是什么状态。
 *
 * @param {string} action 路由动作（append / queue / skip）。
 * @returns {string} 队列状态（认不出的动作 → `open`，即「不变」）。
 */
export function queueStatusAfterRoute(action) {
    return ROUTE_QUEUE_STATUS[String(action ?? '').trim()] ?? 'open';
}

/** 队列条目里**必须**有的字段（其余字段缺了也不丢，只是不给值）。 */
export const QUEUE_REQUIRED_FIELDS = Object.freeze(['id', 'text']);

/**
 * 队列条目里**白名单**内的字段（白名单外的字段一律不进货条 —— 逐项严查）。
 *
 * ★ t84 review：新增 `quote`（**用户原话**）—— 队列要留住用户自己说过的那句话，
 *   不许只剩模型的转述。
 */
export const QUEUE_ALLOWED_FIELDS = Object.freeze([
    'id', 'text', 'quote', 'hint', 'near', 'conf', 'status', 'source', 'at',
]);

/**
 * 把任意输入规整成一条队列条目（**逐项严查**：不合格就返回 null）。
 *
 * @param {any} input 原始条目。
 * @returns {{id: string, text: string, quote: string, hint: string, near: string, conf: number, status: string, source: string, at: number}|null}
 */
export function normalizeQueueEntry(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    const id = typeof input.id === 'string' ? input.id.trim() : '';
    if (id === '') return null;
    const quote = typeof input.quote === 'string' ? input.quote.trim() : '';
    const hint = typeof input.hint === 'string' ? input.hint.trim() : '';
    const rawText = typeof input.text === 'string' ? input.text.trim() : '';
    // ★ t84 review：正文**优先用用户原话**（quote || hint）——
    //   用户在队列里看到的应该是他自己说的话，而不是模型替他总结的版本。
    const text = quote !== '' ? quote : (hint !== '' ? hint : rawText);
    if (text === '') return null;
    const rawConf = Number(input.conf);
    const conf = Number.isFinite(rawConf) ? Math.min(1, Math.max(0, rawConf)) : 0;
    const status = QUEUE_STATUSES.includes(input.status) ? input.status : 'open';
    return Object.freeze({
        id,
        text,
        quote,
        hint,
        near: typeof input.near === 'string' ? input.near.trim() : '',
        conf,
        status,
        source: typeof input.source === 'string' ? input.source.trim() : '',
        at: Number.isFinite(Number(input.at)) ? Number(input.at) : 0,
    });
}

/**
 * 生成一个队列条目 id（**只由想法文本决定**：同一段文字 → 同一个 id）。
 *
 * ★ 为什么**不带时刻**：同一段话被抽两次（用户发话 + 轮末各触发一次）时，
 *   靠 id 相同就能认出「这是同一条想法」，不往队列里塞两条一样的。
 *   带上时刻就废了这个去重（两次的 id 必然不同 → 队列里出现两条一样的）。
 *
 * @param {string} [seed] 想法文本（一般是**用户原话 quote**，其次是 hint）。
 * @returns {string}
 */
export function makeQueueId(seed = '') {
    let hash = 0x811c9dc5;
    const text = String(seed ?? '').trim();
    for (let i = 0; i < text.length; i += 1) {
        hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
    }
    return `q-${hash.toString(36).slice(0, 8)}`;
}

/**
 * 追加一条（**返回新数组**：入参不被改）。
 *
 * @param {any[]} entries 现有条目。
 * @param {any} entry 要追加的条目。
 * @returns {any[]} 新数组（不合格的条目不追加）。
 */
export function addQueueEntry(entries, entry) {
    const normalized = normalizeQueueEntry(entry);
    if (normalized === null) return [...(Array.isArray(entries) ? entries : [])];
    return [...(Array.isArray(entries) ? entries : []), normalized];
}

/**
 * 找一条（按 id）。
 *
 * @param {any[]} entries 条目数组。
 * @param {string} id 条目 id。
 * @returns {any|null}
 */
export function findQueueEntry(entries, id) {
    const wanted = String(id ?? '').trim();
    if (wanted === '') return null;
    const list = Array.isArray(entries) ? entries : [];
    for (let i = list.length - 1; i >= 0; i -= 1) {
        if (String(list[i]?.id ?? '') === wanted) return list[i];
    }
    return null;
}

/**
 * 改一条的状态（**返回新数组**：历史条目原样保留，改的是最后一条的状态）。
 *
 * @param {any[]} entries 条目数组。
 * @param {string} id 条目 id。
 * @param {any} patch 要改的字段（至少要有一个 `status`）。
 * @returns {any[]} 新数组。
 */
export function updateQueueEntry(entries, id, patch) {
    const list = Array.isArray(entries) ? entries : [];
    const wanted = String(id ?? '').trim();
    const target = findQueueEntry(list, wanted);
    if (target === null) return [...list];
    const merged = normalizeQueueEntry({ ...target, ...(patch ?? {}), id: wanted });
    if (merged === null) return [...list];
    // ★ 历史不动：把**改后的那一条**放在最后（读侧按「最后一条说了算」归约）。
    return [...list.filter((item) => String(item?.id ?? '') !== wanted), merged];
}

/**
 * 删一条（**返回新数组**：条目从数组里去掉，历史账本里的记录不动）。
 *
 * @param {any[]} entries 条目数组。
 * @param {string} id 条目 id。
 * @returns {any[]} 新数组。
 */
export function removeQueueEntry(entries, id) {
    const wanted = String(id ?? '').trim();
    const list = Array.isArray(entries) ? entries : [];
    return list.filter((item) => String(item?.id ?? '') !== wanted);
}

/**
 * 归约账本条目 → **当前**队列（按 id 取最后一条的状态）。
 *
 * ★ 口径与 accept 一样：**最后一条说了算**（append-only 账本只追加、不改写）。
 *   被标成 done / dropped / noted 的条目**不再出现在队列里**（但历史条目还在账本里）。
 *
 * @param {any[]} entries 账本条目（时间正序）。
 * @returns {any[]} 当前队列（按进入顺序）。
 */
export function reduceQueueEntries(entries) {
    const list = Array.isArray(entries) ? entries : [];
    const byId = new Map();
    for (const entry of list) {
        if (!entry || typeof entry !== 'object') continue;
        if (entry.kind !== 'queue') continue;
        const payload = normalizeQueueEntry(entry.queue);
        if (payload === null) continue;
        byId.set(payload.id, payload);
    }
    return [...byId.values()].filter((item) => item.status === 'open');
}

/**
 * 归约账本条目 → **全部**队列条目（按 id 取最后一条，**不按状态过滤**）。
 *
 * ★ 与 {@link reduceQueueEntries} 的唯一差别：**没有最后那行 `.filter(...)`**。
 *   读侧（面板 / accept）只展示 open 的条目 → 继续用 reduceQueueEntries；
 *   写侧（settleQueueStatus 改条目状态）必须能**看见** noted / done / dropped 的条目，
 *   否则「要改的那一条」根本找不到，改动就写不回账本。
 *
 * @param {any[]} entries 账本条目（时间正序）。
 * @returns {any[]} 全部队列条目（按进入顺序，含各种状态）。
 */
export function reduceAllQueueEntries(entries) {
    const list = Array.isArray(entries) ? entries : [];
    const byId = new Map();
    for (const entry of list) {
        if (!entry || typeof entry !== 'object') continue;
        if (entry.kind !== 'queue') continue;
        const payload = normalizeQueueEntry(entry.queue);
        if (payload === null) continue;
        byId.set(payload.id, payload);
    }
    return [...byId.values()];
}
