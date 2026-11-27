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
 * 「系统自动兜底」记下的队列条目的 kind（= 账本里那条路由记录）。
 *
 * ★ 为什么单独记住这两个名字：账本里「记进队列」有**两条路**，
 *   读侧必须**都认**，否则用户提过的事会凭空消失：
 *   ① `kind='queue'`（带 `queue.id`）—— 模型主动 queue，或目标卡那一步挂不上 → 写了队列条目；
 *   ② `kind='route'` + `action='queue'`（**没有 `queue` 字段**）—— **系统兜底**：
 *      模型没处理这句话 / 捕获提醒没被裁决 → 兜底按 queue 处理。
 *   ② 这一条**一个字都不写进队列条目**（账本 append-only，历史不许改写），
 *   于是它记了、但读侧只认 ① → **面板上根本看不到**。
 *   ★ 用户原话（2026-11-26 报障）：「我提的需求你怎么没记？」
 */
export const AUTO_QUEUE_KIND = 'route';
/** 「系统自动兜底」的路由动作（= 记入未完结事项）。 */
export const AUTO_QUEUE_ACTION = 'queue';

/**
 * 把一条「系统自动兜底」的路由记录规整成队列条目（**合成 id**）。
 *
 * ★ 合成 id = `makeQueueId(quote || hint)` —— **与真实队列条目同一把尺**
 *   （id 只由文字决定；同一段话 → 同一个 id）。这一个决定同时买到三样东西：
 *   · **确定性**：同一份账本跑两次算出来**完全一样**（没有时刻、没有随机数）；
 *   · **不重复**：同一句话既有真实队列条目又有兜底记录 → 归约时合成**一条**；
 *   · **可结算**：settleQueueStatus 按 id 找得到它 → 处理过就真的从待定里消失。
 *
 * ★ 一句话都不剩（quote 与 hint 都是空）→ 返回 null：
 *   没有原话就没有「用户说过的那句话」，凭空编一条是噪音（账本里就有这么一条）。
 *
 * @param {any} entry 账本条目。
 * @returns {object|null} 队列条目（不是兜底记录 / 没有原话 → null）。
 */
export function normalizeAutoQueueEntry(entry) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    if (String(entry.kind ?? '') !== AUTO_QUEUE_KIND) return null;
    if (String(entry.action ?? '') !== AUTO_QUEUE_ACTION) return null;
    const quote = typeof entry.quote === 'string' ? entry.quote.trim() : '';
    const hint = typeof entry.hint === 'string' ? entry.hint.trim() : '';
    const seed = quote !== '' ? quote : hint;
    if (seed === '') return null;
    // ★ 记录自带 queue.id 时照用它（不许另起一个 id —— 那会变成两条）。
    const explicitId = entry.queue && typeof entry.queue === 'object' && typeof entry.queue.id === 'string'
        ? entry.queue.id.trim()
        : '';
    const by = typeof entry.by === 'string' ? entry.by.trim() : '';
    return normalizeQueueEntry({
        id: explicitId !== '' ? explicitId : makeQueueId(seed),
        text: quote !== '' ? quote : hint,
        quote,
        hint,
        near: typeof entry.near === 'string' ? entry.near.trim() : '',
        conf: entry.conf,
        // ★ 兜底记录本身**没有**状态字段 —— 它只说明「这件事记进队列了」→ open。
        status: 'open',
        source: by !== '' ? by : 'auto',
        at: entry.at,
    });
}

/**
 * 归约队列条目的**内核**（两种归约共用同一份口径）。
 *
 * ★ 口径（append-only 账本的通用口径）：
 *   · 真实队列条目（`kind='queue'`）—— 按 id 取**最后一条**说了算；
 *   · 兜底路由记录（`kind='route'` + `action='queue'`）—— 合成条目，状态恒为 open；
 *   · **同一个 id 两边都有 → 真实条目说了算**（它的 status 是「处理过没有」的真相）。
 *     ★ 这一条是「已结算的照旧不显示」的保证：兜底记录**不许**把一条已 noted/done/dropped
 *       的条目复活成 open（处理过的不能又翻出来）。
 *
 * @param {any[]} entries 账本条目（时间正序）。
 * @param {boolean} onlyOpen 只留 open 的条目。
 * @returns {any[]} 归约后的队列条目（按进入顺序）。
 */
function reduceQueueEntriesCore(entries, onlyOpen) {
    const list = Array.isArray(entries) ? entries : [];
    const byId = new Map();
    for (const entry of list) {
        if (!entry || typeof entry !== 'object') continue;
        if (entry.kind === 'queue') {
            const payload = normalizeQueueEntry(entry.queue);
            if (payload === null) continue;
            byId.set(payload.id, payload);
            continue;
        }
        const auto = normalizeAutoQueueEntry(entry);
        if (auto === null) continue;
        // ★ 真实条目已经在（同一个 id）→ 以它为准；兜底记录不覆盖（也不复活已结算的）。
        if (byId.has(auto.id)) continue;
        byId.set(auto.id, auto);
    }
    const all = [...byId.values()];
    return onlyOpen ? all.filter((item) => item.status === 'open') : all;
}

/**
 * 归约账本条目 → **当前**队列（按 id 取最后一条的状态）。
 *
 * ★ 口径与 accept 一样：**最后一条说了算**（append-only 账本只追加、不改写）。
 *   被标成 done / dropped / noted 的条目**不再出现在队列里**（但历史条目还在账本里）。
 *
 * ★★ 2026-11-26：**系统自动兜底记下的那条也要算**（`kind='route'` + `action='queue'`）——
 *   它记的是「这句话进了队列」，但账本里没有对应的 `kind='queue'` 条目。
 *   以前这里只认 `kind='queue'` → 兜底记录**记了但显示不出来**（面板「你说的待定」里没有它）。
 *
 * @param {any[]} entries 账本条目（时间正序）。
 * @returns {any[]} 当前队列（按进入顺序）。
 */
export function reduceQueueEntries(entries) {
    return reduceQueueEntriesCore(entries, true);
}

/**
 * 归约账本条目 → **全部**队列条目（按 id 取最后一条，**不按状态过滤**）。
 *
 * ★ 与 {@link reduceQueueEntries} 的唯一差别：**没有最后那行 `.filter(...)`**。
 *   读侧（面板 / accept）只展示 open 的条目 → 继续用 reduceQueueEntries；
 *   写侧（settleQueueStatus 改条目状态）必须能**看见** noted / done / dropped 的条目，
 *   否则「要改的那一条」根本找不到，改动就写不回账本。
 *
 * ★★ 2026-11-26：**系统自动兜底记下的那条也在里面**（合成条目）——
 *   这样 settleQueueStatus 才能**按 id 精确结算它**（处理过就真的从待定里消失），
 *   而不是按文字相似度去猜、把**别的**条目关掉。
 *
 * @param {any[]} entries 账本条目（时间正序）。
 * @returns {any[]} 全部队列条目（按进入顺序，含各种状态）。
 */
export function reduceAllQueueEntries(entries) {
    return reduceQueueEntriesCore(entries, false);
}
