/**
 * 「调整记录」：把账本里的**变更事件**归约成用户要看的**调整记录**条目。
 *
 * ★ 用户原话（口径不能偏）：
 *   「调整记录就是记录中间的什么内容因为什么原因变成什么样，每次变更就是一行。」
 *   「台账我要的就是这个调整记录……两边就一致了，维护一个数据源就可以了。」
 *
 * ★ 本模块是**纯函数**：不读文件、不写文件、不碰 fs/path。
 *   整个文件**零依赖**（一条依赖语句都没有，注释里也不出现）——所以：
 *   ① 同一份账本 → 同一份调整记录，重启无关、可重放；
 *   ② 单元测试不需要起临时目录；
 *   ③ 后面几张单（面板渲染 / 质量闸 / 导出）都能直接调它，不用各自重算一遍。
 *
 * ── 账本事件的**真实字段名**（抄自 src/ledger.js 的 freezeEntry 与写入端，别凭印象）──
 *
 * `declare` / `amend`（写入端：src/tools.js 的 goal_lifecycle / goal_amend）：
 *   - `kind`     —— 'declare' | 'amend'（tools.js：`const kind = current ? 'amend' : 'declare'`）
 *   - `at`       —— 时刻（epoch 毫秒；freezeEntry 缺省时**当场盖** Date.now()，不会是 null）
 *   - `revision` —— 修订号（declare/amend 占修订号）
 *   - `goalId`   —— 归属会话（跨会话隔离的底线证据）
 *   - `from`     —— **改之前的契约**；契约四段是 `{objective, allow, deny, acceptance}`
 *                   （见 ledger.js 的 `CONTRACT_FIELDS`）；**首次声明时是 `null`**
 *   - `to`       —— **改之后的契约**（同上四段）
 *   - `reason`   —— **因为什么**（修订理由；goal_amend 的理由少于 REASON_MIN_LENGTH 会被工具直接拒）
 *   - `by`       —— 'model' | 'user'
 *   - `plain`    —— 可选的「人话一句」（模型改目标时顺手写的白话说明；**没有就不建字段**）
 *   - `state`    —— 'active'（声明 / 修订 = 重新开工）
 *
 * `accept`（里程碑勾选 / 完成；写入端：tools.js 的 goal_accept、state-route.js 的面板勾选）：
 *   - `kind`     —— 'accept'
 *   - `at` / `revision` / `goalId` —— 同上
 *   - `from` / `to` —— **两边都是当前契约（契约一个字没变）**
 *   - `reason`   —— 为什么勾 / 为什么撤
 *   - `accept`   —— 载荷 `{index, checked, text, evidence, exitCode, milestone?, milestoneText?}`
 *
 * ★★ **accept 不是「调整」**：那是**进度**（里程碑做完了没），
 *   不是「什么内容因为什么原因变成什么样」。所以它**默认永不入**调整记录。
 *   账本自己也是分族的：`LEDGER_KINDS` 里的 declare/amend 是「契约变更」，
 *   `LEDGER_ACCEPT_KINDS` 里的 accept 是「验收勾选」——两族分开列。
 *
 * ★★ **绝不编造 reason**：`reason` 为空就如实留空（`why: ''` + `whyMissing: true`），
 *   行里写「（未记录）」。台账的价值是**可查**，不是好看。
 *
 * @module dsh-goal-contract/changelog
 */

/**
 * 调整记录默认收录的账本事件类型（**契约变更**族）。
 *
 * ★ 不含 `accept`：那是进度，不是调整（见文件头）。
 * ★ 也不含 `milestone` / `ack` / `card` / `queue` / `route` / `complete` / `pause`
 *   / `reject` / `acceptance-closed`：它们要么是过程记录，要么是状态事件，
 *   都不是「契约内容变成了什么样」。
 */
export const CHANGELOG_KINDS = Object.freeze(['declare', 'amend']);

/** 事件类型 → 一行里显示的人话标签。 */
export const CHANGELOG_ACTION_LABELS = Object.freeze({
    declare: '目标声明',
    amend: '目标变更',
});

/** 契约的四段（抄自 ledger.js 的 `CONTRACT_FIELDS`，口径不许各写一份）。 */
const CONTRACT_FIELDS = Object.freeze(['objective', 'allow', 'deny', 'acceptance']);

/** 单段文本在「什么内容」里最多显示多少字（超了截断加省略号）。 */
const MAX_TEXT = 48;

/** 「原因」缺失时的如实占位（**不是**编一个原因出来）。 */
export const WHY_MISSING_TEXT = '（未记录）';

/** 「变更内容」也提不出来时的如实占位。 */
const WHAT_MISSING_TEXT = '（变更内容未记录）';

/**
 * 取一段文本（去空白；非字符串一律按空处理）。
 * @param {any} value
 * @returns {string}
 */
function asText(value) {
    if (typeof value === 'string') return value.trim();
    if (value === null || value === undefined) return '';
    return String(value).trim();
}

/**
 * 压成**一行**（换行、制表、多空格全变一个空格）——
 * 「每次变更就是一行」是硬要求：任何来源的文本都不许把行撑开。
 * @param {any} value
 * @returns {string}
 */
function oneLine(value) {
    return asText(value).replace(/\s+/g, ' ').trim();
}

/**
 * 截断过长文本（超长加省略号，**不改一个字**）。
 * @param {any} value
 * @param {number} [max]
 * @returns {string}
 */
function shorten(value, max = MAX_TEXT) {
    const text = asText(value);
    if (text.length <= max) return text;
    return `${text.slice(0, Math.max(1, max - 1))}…`;
}

/**
 * 契约里的验收条目摊平成「标题 + 其下里程碑」两层。
 *
 * ★ 兼容两种形状：旧式 `string[]` 与新式 `{title, milestones}[]`
 *   （口径与 rules.js 的 acceptanceItems 一致，这里自带一份是因为本模块零依赖）。
 * @param {any} acceptance
 * @returns {Map<string, string[]>}
 */
function acceptanceMap(acceptance) {
    const map = new Map();
    const list = Array.isArray(acceptance) ? acceptance : [];
    for (const raw of list) {
        if (typeof raw === 'string') {
            const title = raw.trim();
            if (title !== '') map.set(title, []);
            continue;
        }
        if (!raw || typeof raw !== 'object') continue;
        const title = asText(raw.title);
        if (title === '') continue;
        const milestones = Array.isArray(raw.milestones)
            ? raw.milestones
                .map((one) => (typeof one === 'string' ? one.trim() : asText(one?.title)))
                .filter((one) => one !== '')
            : [];
        map.set(title, milestones);
    }
    return map;
}

/**
 * 两个字符串清单的差集。
 * @param {string[]} before
 * @param {string[]} after
 * @returns {{added: string[], removed: string[]}}
 */
function diffList(before, after) {
    const beforeSet = new Set(before);
    const afterSet = new Set(after);
    return {
        added: after.filter((one) => !beforeSet.has(one)),
        removed: before.filter((one) => !afterSet.has(one)),
    };
}

/**
 * 「目标陈述」变了没有、变了什么（一句人话）。
 * @param {any} before
 * @param {any} after
 * @returns {string} 没变 → 空串。
 */
function describeObjective(before, after) {
    const from = asText(before);
    const to = asText(after);
    if (from === to) return '';
    if (from === '') return `目标陈述：「${shorten(to)}」`;
    if (to === '') return `目标陈述清空（原来：「${shorten(from)}」）`;
    return `目标陈述：「${shorten(from)}」→「${shorten(to)}」`;
}

/**
 * 「允许范围 / 禁止范围」变了没有（清单增删 + 具体是哪几条）。
 * @param {string} label
 * @param {any} before
 * @param {any} after
 * @returns {string} 没变 → 空串。
 */
function describeScope(label, before, after) {
    const list = (value) => (Array.isArray(value) ? value : []).map(asText).filter((one) => one !== '');
    const { added, removed } = diffList(list(before), list(after));
    if (added.length === 0 && removed.length === 0) return '';
    const bits = [];
    if (added.length > 0) {
        const detail = added.length <= 2 ? `（${added.map((one) => `「${shorten(one)}」`).join('')}）` : '';
        bits.push(`新增 ${added.length} 条${detail}`);
    }
    if (removed.length > 0) {
        const detail = removed.length <= 2 ? `（${removed.map((one) => `「${shorten(one)}」`).join('')}）` : '';
        bits.push(`去掉 ${removed.length} 条${detail}`);
    }
    return `${label}：${bits.join('，')}`;
}

/**
 * 「验收条目」变了没有（条目增删 + 同一条目下里程碑的增删）。
 * @param {any} before
 * @param {any} after
 * @returns {string} 没变 → 空串。
 */
function describeAcceptance(before, after) {
    const beforeMap = acceptanceMap(before);
    const afterMap = acceptanceMap(after);
    const added = [...afterMap.keys()].filter((title) => !beforeMap.has(title));
    const removed = [...beforeMap.keys()].filter((title) => !afterMap.has(title));
    const milestoneChanged = [];
    for (const [title, afterMilestones] of afterMap) {
        if (!beforeMap.has(title)) continue;
        const beforeMilestones = beforeMap.get(title);
        if (JSON.stringify(beforeMilestones) !== JSON.stringify(afterMilestones)) {
            milestoneChanged.push(title);
        }
    }
    if (added.length === 0 && removed.length === 0 && milestoneChanged.length === 0) return '';
    const bits = [];
    if (added.length > 0) {
        const detail = added.length <= 2 ? `（${added.map((one) => `「${shorten(one)}」`).join('')}）` : '';
        bits.push(`新增 ${added.length} 条${detail}`);
    }
    if (removed.length > 0) {
        const detail = removed.length <= 2 ? `（${removed.map((one) => `「${shorten(one)}」`).join('')}）` : '';
        bits.push(`去掉 ${removed.length} 条${detail}`);
    }
    if (milestoneChanged.length > 0) {
        const detail = milestoneChanged.length <= 2 ? `（${milestoneChanged.map((one) => `「${shorten(one)}」`).join('')}）` : '';
        bits.push(`改里程碑 ${milestoneChanged.length} 条${detail}`);
    }
    return `验收条目：${bits.join('，')}`;
}

/**
 * 从一条账本事件里提取「**什么内容**变了」（一句人话）。
 *
 * ★ 口径（按优先级）：
 *   ① 模型自己写的 `plain`（「人话一句」）——它就是给用户看的白话说明，最准；
 *   ② 从 `from` / `to` **真比对**契约四段（objective / allow / deny / acceptance）；
 *   ③ 比不出来 → **退化成 reason 摘要**（规范明许的退化路径）；
 *   ④ 连 reason 都没有 → 如实写「（变更内容未记录）」。
 *
 * ★ 任何一步都**不许编**：比对不出来就说提不出来，不拿话凑。
 *
 * @param {any} entry 账本条目。
 * @returns {string}
 */
function describeChange(entry) {
    const plain = asText(entry.plain);
    if (plain !== '') return oneLine(plain);
    const from = (entry.from && typeof entry.from === 'object') ? entry.from : {};
    const to = (entry.to && typeof entry.to === 'object') ? entry.to : {};
    const parts = [];
    for (const field of CONTRACT_FIELDS) {
        let text = '';
        if (field === 'objective') text = describeObjective(from.objective, to.objective);
        else if (field === 'allow') text = describeScope('允许范围', from.allow, to.allow);
        else if (field === 'deny') text = describeScope('禁止范围', from.deny, to.deny);
        else if (field === 'acceptance') text = describeAcceptance(from.acceptance, to.acceptance);
        if (text !== '') parts.push(text);
    }
    if (parts.length > 0) return parts.join('；');
    const reason = asText(entry.reason);
    if (reason !== '') return oneLine(shorten(reason, 60));
    return WHAT_MISSING_TEXT;
}

/**
 * 把账本事件归约成**调整记录**条目（纯函数：数组进、数组出）。
 *
 * ★ 只收**契约变更**事件（默认 `declare` / `amend`）——
 *   `accept`（里程碑完成 / 勾选）是**进度**，一条都不出。
 * ★ 输出按 `at` **时间正序**（同一时刻保持原顺序：V8 的 sort 是稳定的）。
 *
 * @param {any[]} events 账本条目（时间正序传进来最省事，但函数自己也会排）。
 * @param {{kinds?: string[]}} [options] `kinds` 可显式覆盖收录的事件类型
 *   （**默认永不含 accept**）。
 * @returns {Array<{
 *   at: number,
 *   action: string,
 *   what: string,
 *   why: string,
 *   whyMissing: boolean,
 *   revision: number,
 *   by: string,
 *   plain: string,
 *   from: any,
 *   to: any,
 * }>}
 */
export function buildChangelog(events, options = {}) {
    const list = Array.isArray(events) ? events : [];
    const override = Array.isArray(options?.kinds) ? options.kinds.map(asText).filter((one) => one !== '') : [];
    const kinds = new Set(override.length > 0 ? override : CHANGELOG_KINDS);
    const out = [];
    for (const entry of list) {
        if (!entry || typeof entry !== 'object') continue;
        const action = asText(entry.kind);
        if (!kinds.has(action)) continue;
        const why = oneLine(entry.reason);
        out.push(Object.freeze({
            at: Number.isFinite(Number(entry.at)) ? Number(entry.at) : 0,
            action,
            what: oneLine(describeChange(entry)),
            why,
            // ★ 如实标记「这条没写原因」——这是后面质量闸的钩子。
            whyMissing: why === '',
            revision: Number.isFinite(Number(entry.revision)) ? Number(entry.revision) : 0,
            by: asText(entry.by),
            plain: oneLine(entry.plain),
            from: entry.from === undefined ? null : entry.from,
            to: entry.to === undefined ? null : entry.to,
        }));
    }
    out.sort((a, b) => a.at - b.at);
    return Object.freeze(out);
}

/**
 * 时刻 → `YYYY-MM-DD HH:mm`（本地时区）。
 *
 * ★ 口径与 client.js 的 formatMomentText 逐字一致（面板与导出显示同一时刻，
 *   两边不能差一个格式）。
 * @param {any} value epoch 毫秒。
 * @returns {string}
 */
function formatMoment(value) {
    const ts = Number(value);
    if (!Number.isFinite(ts) || ts <= 0) return '（时间未记录）';
    const date = new Date(ts);
    if (Number.isNaN(date.getTime())) return '（时间未记录）';
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
        + `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 把一条调整记录渲染成**一行**文本（用户要的「每次变更就是一行」）。
 *
 * ★ 形如：
 *   `2026-11-26 14:43 · 目标变更 · 轮次控制从三档改成两档 | 原因：用户觉得三级太复杂`
 * ★ `why` 为空 → `| 原因：（未记录）` —— **如实留白，不编原因**。
 *
 * @param {{at?: number, action?: string, what?: string, why?: string}} entry
 *   一条 buildChangelog 的输出。
 * @returns {string} 恰好一行（不含换行）。
 */
export function formatChangelogLine(entry) {
    const item = (entry && typeof entry === 'object') ? entry : {};
    const at = formatMoment(item.at);
    const action = asText(item.action);
    const label = CHANGELOG_ACTION_LABELS[action] || action || '（未知动作）';
    const what = oneLine(item.what) || WHAT_MISSING_TEXT;
    const why = oneLine(item.why);
    return `${at} · ${label} · ${what} | 原因：${why === '' ? WHY_MISSING_TEXT : why}`;
}
