/**
 * 「自动目标卡」：**模型只做抽取，代码做路由**。
 *
 * ★ 这条分工是整个模块的底线（用户口径）：
 *   - **模型只返回四个字段**：`quote`（用户原话）/ `hint`（这到底是什么意思）/
 *     `near`（它靠近哪一条验收）/ `conf`（置信度 0..1）。
 *     多返回一个字段都不认（`parseCardExtraction` 只取这四个，其余**一律丢掉**）。
 *   - **代码做确定性路由**：模型说了不算，代码按固定规则判它去哪儿
 *     （`routeExtraction`）：命中某条且置信度够 → 挂 note；其余 → 进队列。
 *   - **objective 永不自动改写**：目标卡里的 objective **只从契约取**
 *     （`buildGoalCard` 里那一行 `contract?.objective`）——
 *     模型没有任何一条路径能把输出写进 contract.objective。
 *
 * ★ 2026-11-11（t84 接地修复 · repair round 2）：**只有一道硬门**
 *   （`validateExtraction`，确定性比较，不依赖模型自觉）：
 *   **原话接地** —— `quote` 归一化后必须是本轮用户消息的子串
 *   （真机上模型没抽到东西时回的占位词「没看到」，根本不在用户嘴里 → 拒）。
 *   找不到 → **不写 card、不写 queue**，旧卡原样保留（当「生成失败」处理）。
 *   ★ **其余一律进队列**（队长口径）：quote 是真的，但 near 留空 / near 不命中清单 /
 *     置信度低于门槛 —— 这些**不是错误**，丢掉就等于用户的原话消失了。
 *     所以它们只是**不挂 note**，而是写成 `kind:'queue'`
 *     （`unclear` 说不清 / `unmatched` 没命中 / `low_conf` 置信度低）。
 *     ★ 挂不挂得上、把握大不大，只决定它**去哪**，不决定**写不写**。
 *   ★ 「验收条目清单」现在**真的进了模型输入**（`buildCardInput`）——
 *     以前提示词要模型「照抄那条验收的标题」，可清单压根没给 → 模型只能留空，
 *     真机 8 张卡的 notes 全空（挂备注这条路从没走通）。
 *
 * ★ 失败即保留旧值：没有 llm / 超时 / 返回不是合法 JSON / 字段缺失 / **原话没接地** ——
 *   一律返回 `{ok:false}`，调用方**不写账本**，面板继续显示上一版卡片。
 *   （绝不写半截卡片 —— 脏数据比没有卡片更坏。）
 *
 * @module dsh-goal-guard/goal-card
 */

/** 组装给模型的输入时的**上限**（约 4KB：再多模型也读不完，还慢）。 */
export const CARD_INPUT_MAX = 4096;

/** **上一版卡片**摘要的长度上限（它只是上下文，不是主角）。 */
export const CARD_PREVIOUS_MAX = 600;

/**
 * 喂给模型的**验收条目清单**的标题块（模型只能从这里面**逐字复制**一条）。
 *
 * ★ 这块清单以前**根本不在输入里** —— 提示词却要模型「照抄那条验收的标题」，
 *   模型看不到清单 → 只能留空 → 真机 8 张卡的 notes 全是空的（挂备注这条路从没走通）。
 */
export const CARD_ACCEPTANCE_HEADING = '【验收条目清单】';

/** 清单里最多列几条（再多的验收条模型也读不完，还挤掉用户原话）。 */
export const CARD_ACCEPTANCE_MAX_ITEMS = 20;

/**
 * **硬门**失败时的原因（写账本**之前**挡住）。
 *
 * ★ repair round 2（队长口径）：**只剩一道硬门** —— 原话接地。
 *   - `ungrounded_quote` —— 原话不在用户这一轮的话里（模型编的 / 占位词「没看到」）。
 *   ★ near 不命中、置信度低**不在这里**：它们不是错误，只是**不挂 note**，
 *     一律写成 `kind:'queue'`（`unmatched` / `low_conf`）—— 用户原话不许消失。
 */
export const CARD_REJECT_KINDS = Object.freeze(['ungrounded_quote']);

/** 模型**只**允许返回的四个字段（其余字段一律丢掉）。 */
export const CARD_EXTRACT_FIELDS = Object.freeze(['quote', 'hint', 'near', 'conf']);

/** 置信度低于这个值 → 不信任，路由进队列（不挂 note）。 */
export const CARD_CONF_MIN = 0.6;

/** 路由标签（写进队列条目的 `source`）。 */
export const CARD_ROUTE_KINDS = Object.freeze(['detail_tweak', 'unclear', 'low_conf', 'unmatched']);

/** 目标卡自己的字段（objective / doing / done / next —— 全部由代码算，模型碰不到）。 */
export const CARD_FIELDS = Object.freeze(['objective', 'doing', 'done', 'next']);

/** 卡片默认的路线（provider / model 与二审同一套默认，省得另配一份）。 */
export const CARD_DEFAULT_PROVIDER = 'deepseek-account';
export const CARD_DEFAULT_MODEL = 'deepseek-flash';
export const CARD_DEFAULT_TIMEOUT_MS = 15000;
export const CARD_DEFAULT_MAX_TOKENS = 300;

/**
 * 给模型的系统提示词。
 *
 * ★ 三条硬要求都写在这里：
 *   ① 只输出那四个字段（JSON 对象，别的话都不要）；
 *   ② **不许提「改目标」** —— 目标不是模型能碰的；
 *   ③ 拿不准就如实说（`near` 留空、`conf` 给低分），**不许编**。
 *
 * ★ 2026-11-11（t84 接地修复）：`near` 现在**有清单可抄**了 ——
 *   提示词以前要模型「照抄那条验收的标题」，但输入里**根本没有清单**，
 *   模型只能留空（真机 8 张卡的 notes 全空）。现在输入里带【验收条目清单】，
 *   提示词改成「从清单里逐字复制一条标题」。
 */
export const CARD_SYSTEM_PROMPT = [
    '你是一个「目标卡抽取器」。你**只做抽取**，不做决定。',
    '请阅读下面这一轮的材料，只输出一个 JSON 对象，且**只有**这四个字段：',
    '  quote —— 用户原话里最能代表他意图的一句（**逐字照抄**，不要改写、不要概括；用户这一轮没说过这句话就把 quote 留空）。',
    '  hint  —— 上面那句话到底想表达什么（一句话）。',
    `  near  —— 它靠近契约里的哪一条验收（**从下面${CARD_ACCEPTANCE_HEADING}里逐字复制那条的标题本身**，一个字都别改；**不要带前面的序号** —— 写「跑通测试」，不要写「1. 跑通测试」；也可以写「第 N 条」）；判断不了就留空字符串。`,
    '  conf  —— 0 到 1 之间的数字，表示你对这次抽取的把握。',
    '★ 不许输出别的字段（尤其不许输出 objective / 目标 / 改目标的建议）。',
    '★ 你没有改目标的权限：目标由人决定。',
    '★ 如果给了「上一版目标卡」：**上一版仍然准确就原样返回**那四个字段（不要重新措辞、不要重写一遍）。',
    '★ 不许在这一轮编造新内容 —— 材料里没有的东西就**留空**（quote 留空、near 留空），**不要写「没看到」「无」这类占位词**。',
    '★ 拿不准就把 near 留空、conf 照实给（不要用低分代替「说不清」）—— 不要编。',
].join('\n');

/**
 * 把**上一版目标卡**压成一段摘要（objective / doing / next / notes）。
 *
 * ★ t84 review：模型这一轮必须看得见「上一版卡片是什么」——
 *   看得见，它才谈得上「上一版仍然准确就原样返回」；看不见，
 *   每轮都像第一次见面（于是每轮都可能**编出新的东西**）。
 *
 * @param {any} previous 上一版卡片（账本里最后一条 kind:'card' 的载荷）。
 * @returns {string} 摘要（空串 = 没有上一版）。
 */
export function describePreviousCard(previous) {
    if (!previous || typeof previous !== 'object' || Array.isArray(previous)) return '';
    const objective = String(previous.objective ?? '').trim();
    const doing = (Array.isArray(previous.doing) ? previous.doing : [])
        .map((one) => String(one ?? '').trim())
        .filter((one) => one !== '');
    const next = String(previous.next ?? '').trim();
    const notes = (Array.isArray(previous.notes) ? previous.notes : [])
        .map((note) => {
            if (!note || typeof note !== 'object') return '';
            const title = String(note.title ?? note.near ?? '').trim();
            const text = String(note.text ?? '').trim();
            if (title === '' && text === '') return '';
            return `${title}${title !== '' && text !== '' ? '：' : ''}${text}`;
        })
        .filter((one) => one !== '');
    const lines = [];
    if (objective !== '') lines.push(`目标：${objective}`);
    if (doing.length > 0) lines.push(`在做：${doing.join('、')}`);
    if (next !== '') lines.push(`下一步：${next}`);
    if (notes.length > 0) lines.push(`挂在验收上的新想法：${notes.join('；')}`);
    return lines.join('\n').slice(0, CARD_PREVIOUS_MAX);
}

/**
 * **归一化**：去首尾空白 + 连续空白压成一个 + 忽略大小写。
 *
 * ★ 比较用的**同一把尺子**：原话接地与 near 逐字命中都用它，
 *   两边都用同一套归一化，才不会出现「一边宽松一边严格」的鬼故事。
 * ★ 不引入分词 / embedding / 语义相似度 —— 归一化后的精确比较就够。
 *
 * @param {any} text 任意值。
 * @returns {string}
 */
export function normalizeText(text) {
    return String(text ?? '').trim().replace(/\s+/gu, ' ').toLowerCase();
}

/**
 * 验收条目清单（喂给模型的那份）：只取**标题**，空的丢掉。
 *
 * @param {any[]} items 验收条目（`reduceAcceptanceState` 的 items，也吃字符串数组）。
 * @returns {string[]}
 */
export function acceptanceTitles(items) {
    const list = Array.isArray(items) ? items : [];
    const out = [];
    for (const item of list) {
        const title = (typeof item === 'string' ? item : String(item?.title ?? '')).trim();
        if (title !== '') out.push(title);
    }
    return out;
}

/**
 * **原话接地**：模型给的 `quote` 归一化后必须是**本轮用户消息**的子串。
 *
 * ★ 这是业界 support-quote 校验的老规矩：**引用必须能在来源里找到**。
 *   真机上模型没抽到东西时会回占位词「没看到」—— 那句话不在用户嘴里，
 *   所以它不是引用，是编的 → 视为「没抽到」。
 *
 * @param {string} quote 模型给的原话。
 * @param {string} userMessage 本轮用户消息。
 * @returns {boolean}
 */
export function isQuoteGrounded(quote, userMessage) {
    const wanted = normalizeText(quote);
    if (wanted === '') return false;
    const source = normalizeText(userMessage);
    if (source === '') return false;
    return source.includes(wanted);
}

/**
 * **硬门（唯一的拒绝条件）**：原话必须能在本轮用户消息里找到。
 *
 * ★ 找不到 → 视为「模型没抽到东西」（占位词「没看到」就是这么来的）→
 *   这一轮**什么都不写**（不写 card、不写 queue），旧卡原样保留、绝不抛错
 *   （与「没有 llm / 非法 JSON」同一条降级路径）。
 * ★ **其余一律放行**（repair round 2，队长口径）：
 *   near 留空 / near 不命中清单 / 置信度低于门槛 —— 这些**不是错误**，
 *   它们只决定**不挂 note**，而是由 {@link routeExtraction} 路由进队列
 *   （`unclear` / `unmatched` / `low_conf`）：用户的原话不许消失。
 *   「near 挂不挂得上」的裁决点只有 {@link findNearItem} 一个（模型说了不算）。
 *
 * @param {{extraction?: any, userMessage?: string}} input
 * @returns {{ok: boolean, kind: string, reason: string}}
 */
export function validateExtraction({ extraction, userMessage = '' } = {}) {
    const quote = String(extraction?.quote ?? '').trim();
    if (!isQuoteGrounded(quote, userMessage)) {
        return {
            ok: false,
            kind: 'ungrounded_quote',
            reason: `模型给的「原话」${quote === '' ? '（空）' : `「${quote}」`}不在用户这一轮的话里（视为没抽到）`,
        };
    }
    return { ok: true, kind: '', reason: '' };
}

/**
 * 组装给模型的输入（真人消息 + **验收条目清单** + **上一版卡片** + 最近工具名 + 助手最近结论，截到约 4KB）。
 *
 * ★ **验收条目清单**（2026-11-11 加，t84 根因修复）：
 *   提示词要模型「照抄那条验收的标题」，可输入里**根本没有清单** ——
 *   模型看不到 → 只能留空 → 真机 8 张卡的 notes 全空（挂备注这条路从没走通）。
 *   现在清单（带序号与标题）进输入，模型才有的可抄。
 * ★ **清单为空 → 返回空串**：没有可挂的验收条 = 不生成卡片（调用方直接跳过这一轮）。
 * ★ 截断口径：**用户原话与清单优先留全**，助手结论从**尾部**截
 *   （最近的话比开头的话更相关）；上一版卡片另有自己的上限（`CARD_PREVIOUS_MAX`）。
 *
 * @param {{userMessage?: string, assistantText?: string, toolNames?: string[], previous?: any, acceptanceItems?: any[]}} input
 * @returns {string}（空串 = 没有可挂的验收条，不生成卡片）
 */
export function buildCardInput({
    userMessage = '',
    assistantText = '',
    toolNames = [],
    previous = null,
    acceptanceItems = [],
} = {}) {
    const titles = acceptanceTitles(acceptanceItems);
    // ★ 没有可挂的验收条 → 不生成卡片（输入都是空的，调用方看见空串就跳过这一轮）。
    if (titles.length === 0) return '';
    const user = String(userMessage ?? '').trim();
    const assistant = String(assistantText ?? '').trim();
    const names = (Array.isArray(toolNames) ? toolNames : [])
        .map((name) => String(name ?? '').trim())
        .filter((name) => name !== '');
    // ★ 验收条目清单（带序号）：模型从这里**逐字复制**一条标题当 near。
    // ★ F2（repair round 2）：每行前面的数字**只是序号**，复制时不要带上 ——
    //   清单行的形状（`1. 跑通测试`）必须和说明（"复制标题本身"）对上，
    //   否则模型照抄成 `near='1. 跑通测试'` → 逐字门不命中 → 挂不上 note。
    const shown = titles.slice(0, CARD_ACCEPTANCE_MAX_ITEMS);
    const listLines = shown.map((title, index) => `${index + 1}. ${title}`);
    const dropped = titles.length - shown.length;
    if (dropped > 0) listLines.push(`…（还有 ${dropped} 条没列出来）`);
    const listBlock = `${CARD_ACCEPTANCE_HEADING}（near 只能从这里**逐字复制**一条标题，一个字都别改；**每行前面的数字只是序号，复制时不要带上** —— 写「跑通测试」，不要写「1. 跑通测试」；也可以写「第 N 条」；判断不了就把 near 留空）\n${listLines.join('\n')}`;
    // ★ t84 review：把**上一版卡片**也喂进去（模型才知道上一轮说了什么）。
    const previousText = describePreviousCard(previous);
    const previousBlock = previousText === ''
        ? ''
        : `【上一版目标卡】（如果还准确就原样返回）\n${previousText}`;
    const toolsBlock = names.length === 0 ? '' : `【最近用过的工具】\n${names.join('、')}`;
    // ★ 清单必须**完整在**输入里（它才是根因修好的地方）→ 先给它留预算，
    //   用户原话被挤掉的部分从**尾部**砍（原文仍在，落地校验照样按全文比）。
    const fixed = [listBlock, previousBlock, toolsBlock].filter((block) => block !== '').join('\n\n');
    const userBudget = Math.max(0, CARD_INPUT_MAX - fixed.length - 32);
    const userText = user.length > userBudget ? user.slice(0, userBudget) : user;
    const head = [];
    if (userText !== '') head.push(`【用户这一轮说的话】\n${userText}`);
    head.push(listBlock);
    if (previousBlock !== '') head.push(previousBlock);
    if (toolsBlock !== '') head.push(toolsBlock);
    const headText = head.join('\n\n');
    if (assistant === '') return headText.slice(0, CARD_INPUT_MAX);
    const budget = Math.max(0, CARD_INPUT_MAX - headText.length - 32);
    const tail = assistant.slice(-budget);
    const block = `【助手最近一轮的结论】\n${tail}`;
    return `${headText}${headText === '' ? '' : '\n\n'}${block}`.slice(0, CARD_INPUT_MAX);
}

/**
 * 解析模型回复里的四字段抽取结果。
 *
 * ★ **四个字段缺一个就返回 null**（字段缺失 → 失败 → 保留旧卡，不写脏数据）。
 * ★ 模型多返回的字段**一律丢掉**（尤其是任何「改目标」的建议 —— 收到就扔）。
 *
 * @param {string} text 模型原文。
 * @returns {{quote: string, hint: string, near: string, conf: number}|null}
 */
export function parseCardExtraction(text) {
    if (typeof text !== 'string' || text.trim() === '') return null;
    let raw = text.trim();
    const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) raw = fence[1].trim();
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    let parsed;
    try {
        parsed = JSON.parse(raw.slice(start, end + 1));
    } catch {
        return null;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    // ★ 四个字段必须**都在**（near 允许是空串 —— 「说不清」也是一种合法答案）。
    for (const field of CARD_EXTRACT_FIELDS) {
        if (!Object.prototype.hasOwnProperty.call(parsed, field)) return null;
    }
    if (typeof parsed.quote !== 'string') return null;
    if (typeof parsed.hint !== 'string') return null;
    if (typeof parsed.near !== 'string') return null;
    const conf = Number(parsed.conf);
    if (!Number.isFinite(conf)) return null;
    return {
        quote: parsed.quote.trim(),
        hint: parsed.hint.trim(),
        near: parsed.near.trim(),
        conf: Math.min(1, Math.max(0, conf)),
    };
}

/**
 * 找 `near` 命中的是哪一条验收（**代码核对**：模型说了不算）。
 *
 * ★ 命中口径（两种，都是确定性的，**没有模糊匹配、没有相似度**）：
 *   ① 标题**逐字相同**（同一套归一化：去首尾空白 + 连续空白压成一个 + 忽略大小写）；
 *   ②「第 N 条」或纯数字 N（1 起，**整串**必须就是这个序号，不许夹带别的字）。
 *
 * ★ 2026-11-11（t84 接地修复）：序号口径**加了锚点** ——
 *   以前 `/第\s*(\d+)\s*条/` 不加锚点，「跑通测试（第 1 条）」这种**改写**也会被当成序号命中；
 *   现在整串必须是「第 N 条」，改写一律不命中（模型说了不算）。
 *
 * @param {string} near 模型说的「靠近哪一条」。
 * @param {any[]} items 验收条目（`reduceAcceptanceState` 的 items）。
 * @returns {{index: number, title: string}|null}
 */
export function findNearItem(near, items = []) {
    const wanted = normalizeText(near);
    if (wanted === '') return null;
    const list = Array.isArray(items) ? items : [];
    const exact = list.find((item) => normalizeText(item?.title) === wanted);
    if (exact) return { index: list.indexOf(exact), title: String(exact.title ?? '') };
    const ordinal = wanted.match(/^第\s*(\d+)\s*条$/u) ?? wanted.match(/^(\d+)$/u);
    if (ordinal) {
        const position = Number(ordinal[1]);
        if (Number.isInteger(position) && position >= 1 && position <= list.length) {
            return { index: position - 1, title: String(list[position - 1]?.title ?? '') };
        }
    }
    return null;
}

/**
 * 路由：**代码按固定规则**判这条新想法去哪儿。
 *
 * ★ 规则（只有这四条，顺序即优先级）：
 *   ① 置信度低于 `CARD_CONF_MIN`            → 进队列（标签 `low_conf`）
 *   ② `near` 为空（模型说不清）              → 进队列（标签 `unclear`）
 *   ③ `near` 命中了某条验收                  → **挂 note**（标签 `detail_tweak`）
 *   ④ `near` 有值但没命中任何一条             → 进队列（标签 `unmatched`）
 *
 * ★ **分类 = 去哪，不是写不写**（2026-11-11，repair round 2）：
 *   本函数只负责「这是哪种不确定」，**分类逻辑一个字没改**；
 *   写账本之前的**唯一硬门**是 {@link validateExtraction} 的原话接地
 *   （找不到 → **不写 card、不写 queue**，保留旧卡）。
 *   其余**全部照写**：`detail_tweak` 挂 note；
 *   `unclear`（说不清）/ `unmatched`（near 没命中）/ `low_conf`（置信度低）写进队列 ——
 *   这三类里 quote 都是用户真说过的话，丢掉就等于用户的原话消失了。
 *
 * @param {{extraction: {near?: string, conf?: number}, items?: any[]}} input
 * @returns {{route: 'note'|'queue', kind: string, near: string, matched: {index: number, title: string}|null, reason: string}}
 */
export function routeExtraction({ extraction, items = [] } = {}) {
    const near = String(extraction?.near ?? '').trim();
    const conf = Number(extraction?.conf ?? 0);
    if (!Number.isFinite(conf) || conf < CARD_CONF_MIN) {
        return {
            route: 'queue',
            kind: 'low_conf',
            near,
            matched: null,
            reason: `置信度 ${Number.isFinite(conf) ? conf : 0} 低于 ${CARD_CONF_MIN}`,
        };
    }
    if (near === '') {
        return { route: 'queue', kind: 'unclear', near, matched: null, reason: '模型没说清它靠近哪一条' };
    }
    const matched = findNearItem(near, items);
    if (matched === null) {
        return { route: 'queue', kind: 'unmatched', near, matched: null, reason: `near「${near}」没命中任何验收条` };
    }
    return {
        route: 'note',
        kind: 'detail_tweak',
        near,
        matched,
        reason: `near「${near}」命中第 ${matched.index + 1} 条验收`,
    };
}

/**
 * 组装目标卡（**objective 只从契约取**）。
 *
 * ★ 这里是「objective 永不自动改写」的**唯一**落点：
 *   目标卡的 objective = `contract.objective`（**模型输出碰不到这里**）。
 *   doing / done / next 全部由**代码**从验收条目与勾选态算出来。
 *   ★ done 的口径 = 客户端 isAcceptanceDone：整条勾了 **或** 该条里程碑全做完了。
 *
 * @param {{contract?: any, acceptanceState?: any, extraction?: any, notes?: any[], at?: number}} input
 * @returns {{objective: string, doing: string[], done: string[], next: string, quote: string, hint: string, near: string, conf: number, notes: any[], at: number}}
 */
export function buildGoalCard({ contract, acceptanceState, extraction, notes = [], at = Date.now() } = {}) {
    const items = Array.isArray(acceptanceState?.items) ? acceptanceState.items : [];
    const done = [];
    const doing = [];
    for (const item of items) {
        const title = String(item?.title ?? '');
        const milestones = Array.isArray(item?.milestones) ? item.milestones : [];
        // ★★ done 的口径**必须与客户端 isAcceptanceDone 一致**（2026-11-11 真机修）：
        //   一条验收算「已完成」= 整条被勾上了，**或者**它下面的里程碑全做完了。
        //   ★ 为什么以前只认「整条勾了」会出事：里程碑全勾完时，
        //     ① 不进 done（整条没勾）；② pending 被过滤光 → 走 else 分支把**整条标题**塞进 doing
        //     —— 结果「明明做完了却不在 done、明明没活干了却挂在 doing」，卡片上自相矛盾，
        //     看起来就是「里程碑勾了但卡片上看不到」（这条从卡片上消失了）。
        const milestonesAllDone = milestones.length > 0
            && milestones.every((one) => one?.checked === true);
        if (item?.checked === true || milestonesAllDone) {
            done.push(title);
            continue;
        }
        const pending = milestones
            .filter((one) => one?.checked !== true)
            .map((one) => String(one?.title ?? ''))
            .filter((one) => one !== '');
        doing.push(...(pending.length > 0 ? pending : [title].filter((one) => one !== '')));
    }
    return {
        // ★★★ objective 只从契约取 —— 模型输出没有任何路径能改它。
        objective: String(contract?.objective ?? ''),
        doing,
        done,
        next: doing.length > 0 ? doing[0] : '',
        quote: String(extraction?.quote ?? ''),
        hint: String(extraction?.hint ?? ''),
        near: String(extraction?.near ?? ''),
        conf: Number.isFinite(Number(extraction?.conf)) ? Number(extraction.conf) : 0,
        notes: Array.isArray(notes) ? notes : [],
        at: Number.isFinite(Number(at)) ? Number(at) : Date.now(),
    };
}

/**
 * 从 pre-step 的消息数组里取出**用户这一轮说的话**（真人说的那条）。
 *
 * ★ pre-step 的 `decision.messages` 类型是 `UserMessage[]`（**只有用户消息**），
 *   但内容形状各版本不一（字符串 / 文本块数组）—— 这里**防御式**取文本，
 *   取不到就返回空串（卡片少了用户原话，不影响别的字段）。
 *
 * @param {any[]} messages pre-step 的消息数组。
 * @returns {string}
 */
export function extractUserText(messages) {
    const list = Array.isArray(messages) ? messages : [];
    for (let i = list.length - 1; i >= 0; i -= 1) {
        const message = list[i];
        if (!message || typeof message !== 'object') continue;
        const role = String(message.role ?? message.author ?? '').toLowerCase();
        if (role !== 'user' && role !== 'human') continue;
        const content = message.content;
        if (typeof content === 'string' && content.trim() !== '') return content.trim();
        if (Array.isArray(content)) {
            const text = content
                .map((part) => (typeof part === 'string'
                    ? part
                    : (typeof part?.text === 'string' ? part.text : '')))
                .join(' ')
                .trim();
            if (text !== '') return text;
        }
        if (typeof message.text === 'string' && message.text.trim() !== '') return message.text.trim();
    }
    return '';
}

/**
 * 把模型回复的流式分片拼成一段文本（与 critic.js 同一套口径）。
 *
 * ★ t84 review：**硬超时兜底**（Promise.race）——
 *   只靠 AbortController 不够：模型流**不结束**时（挂住、半截、断线），
 *   `for await` 永远不会返回 → 这一轮就永远等下去。
 *   所以这里用一道**兜底闸**：到点直接返回「超时」，并叫 `onTimeout` 去 abort。
 *   超时 = 这一轮没拿到卡片 → 调用方**不写任何条目**（保留上一版卡片）。
 *
 * @param {AsyncIterable<any>} stream 模型流。
 * @param {{timeoutMs?: number, onTimeout?: () => void}} [options] 兜底闸参数。
 * @returns {Promise<{text: string, error: string}>}
 */
export async function collectStream(stream, options = {}) {
    const timeoutMs = Number.isFinite(Number(options?.timeoutMs)) && Number(options.timeoutMs) > 0
        ? Number(options.timeoutMs)
        : 0;
    const onTimeout = typeof options?.onTimeout === 'function' ? options.onTimeout : null;
    const read = async () => {
        let text = '';
        let error = '';
        for await (const chunk of stream) {
            if (!chunk || typeof chunk !== 'object') continue;
            if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
                text += chunk.text;
                continue;
            }
            if (chunk.type === 'finish' && chunk.reason && chunk.reason.kind === 'error') {
                error = String(chunk.reason.failure?.message ?? chunk.reason.failure?.code ?? '模型返回错误');
            }
        }
        return { text, error };
    };
    // 没有超时参数 → 直接读（老口径）。
    if (timeoutMs <= 0) return read();
    let timer = null;
    const guard = new Promise((resolve) => {
        timer = setTimeout(() => {
            // ★ 中止失败也不许抛（抛出去就变成「卡片生成炸了」，比超时更糟）。
            try {
                onTimeout?.();
            } catch {
                // 忽略：下面的 resolve 才是关键。
            }
            resolve({ text: '', error: `模型流在 ${timeoutMs}ms 内没有结束（已超时）` });
        }, timeoutMs);
    });
    try {
        return await Promise.race([read(), guard]);
    } finally {
        if (timer) clearTimeout(timer);
    }
}

/**
 * 调模型抽一次（**绝不抛错**：任何失败都返回 `{ok:false, reason}`）。
 *
 * @param {{llm?: any, config?: any, input?: string, logger?: any}} options
 * @returns {Promise<{ok: boolean, extraction?: {quote: string, hint: string, near: string, conf: number}, reason?: string}>}
 */
export async function generateGoalCard({ llm, config = {}, input = '', logger = console } = {}) {
    const provider = typeof config.provider === 'string' && config.provider.trim() !== ''
        ? config.provider.trim()
        : CARD_DEFAULT_PROVIDER;
    const model = typeof config.model === 'string' && config.model.trim() !== ''
        ? config.model.trim()
        : CARD_DEFAULT_MODEL;
    const timeoutMs = Number.isFinite(Number(config.timeoutMs)) && Number(config.timeoutMs) > 0
        ? Number(config.timeoutMs)
        : CARD_DEFAULT_TIMEOUT_MS;
    const maxTokens = Number.isFinite(Number(config.maxOutputTokens)) && Number(config.maxOutputTokens) > 0
        ? Math.floor(Number(config.maxOutputTokens))
        : CARD_DEFAULT_MAX_TOKENS;

    if (!llm || typeof llm.stream !== 'function') {
        logger?.debug?.('[dsh-goal-guard] 没有 llm 服务，目标卡保持上一版（不写账本）');
        return { ok: false, reason: '宿主没有 llm 服务（或它没有 stream 方法）' };
    }

    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    let text = '';
    try {
        const stream = llm.stream({
            provider,
            model,
            system: CARD_SYSTEM_PROMPT,
            messages: [{ role: 'user', content: [{ type: 'text', text: String(input ?? '') }] }],
            temperature: 0,
            maxTokens,
            signal: controller?.signal,
        });
        const collected = await collectStream(stream, {
            // ★ t84 review：硬超时兜底（模型流挂住时也能到点退出，不把这一轮拖死）。
            timeoutMs,
            onTimeout: () => controller?.abort(),
        });
        text = collected.text;
        if (collected.error !== '') {
            return { ok: false, reason: collected.error };
        }
    } catch (error) {
        return { ok: false, reason: String(error?.message ?? error) };
    } finally {
        if (timer) clearTimeout(timer);
    }

    const extraction = parseCardExtraction(text);
    if (extraction === null) {
        return { ok: false, reason: '模型返回的不是合法的四字段 JSON' };
    }
    return { ok: true, extraction };
}
