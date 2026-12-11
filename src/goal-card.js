/**
 * 「自动目标卡」：**模型只做抽取，代码做路由**。
 *
 * ★ 这条分工是整个模块的底线（用户口径）：
 *   - **模型只返回这几个字段**：`quote`（用户原话）/ `hint`（这到底是什么意思）/
 *     `attach`（**第一层**：能不能挂到现有目标下）/ `action`（**第二层**：改已有那条
 *     `amend` 还是新增一条 `add`）/ `near`（**仅 action=amend 时**才有意义：
 *     它靠近哪一条验收）/ `conf`（置信度 0..1）。
 *     多返回一个字段都不认（`parseCardExtraction` 只取这些，其余**一律丢掉**）。
 *     ★ t27：拆的是**两个独立判断**，**不是拆两次调用** —— 仍然**一次**调用全要回来。
 *   - **代码做确定性路由**：模型说了不算，代码按固定规则判它去哪儿
 *     （`routeExtraction`）：attach=yes + amend + near 命中 → 挂 note；其余 → 进队列。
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
 *     （`unclear` 说不清 / `unmatched` 没命中 / `low_conf` 置信度低 /
 *       `new_milestone` 新增一条里程碑）。
 *     ★ 挂不挂得上、把握大不大，只决定它**去哪**，不决定**写不写**。
 *   ★ 「验收条目清单」现在**真的进了模型输入**（`buildCardInput`）——
 *     以前提示词要模型「照抄那条验收的标题」，可清单压根没给 → 模型只能留空，
 *     真机 8 张卡的 notes 全空（挂备注这条路从没走通）。
 *
 * ★ 失败即保留旧值：没有 llm / 超时 / 返回不是合法 JSON / 字段缺失 / **原话没接地** ——
 *   一律返回 `{ok:false}`，调用方**不写账本**，面板继续显示上一版卡片。
 *   （绝不写半截卡片 —— 脏数据比没有卡片更坏。）
 *
 * @module dsh-goal-contract/goal-card
 */

/** 组装给模型的输入时的**上限**（约 4KB：再多模型也读不完，还慢）。 */
// ★★ t19：注入标记名单的**唯一真相**在叶子模块里（它不 import 任何仓内模块）。
//   本文件**只能** import 这个叶子模块 —— **不能** import rules.js（会成环 → TDZ 崩，详见下面名单的注释）。
import { INJECTED_MARKERS } from './injected-markers.js';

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

/**
 * 模型**只**允许返回的字段（其余字段一律丢掉 —— 尤其任何「改目标」的建议）。
 *
 * ★★ t27（路由提问原子化）：字段从四个扩成**六个**，但**不是一次问六件事** ——
 *   拆的是「**两个独立判断**」（用户原话：目标和里程碑要轻微分开，路由得分两层）：
 *     · `attach` —— **第一层**：这句话**能不能挂到现有目标下**（`yes` / `no`）；
 *     · `action` —— **第二层**：attach=yes 时，这条话是**改已有的一条里程碑**（`amend`）
 *                    还是**新增一条里程碑**（`add`）；
 *     · `near`   —— **仅在 action=amend 时才有意义**（从清单逐字复制一条标题）。
 *   ★ **llm 调用次数不翻倍**：仍然**一次**调用把这些字段全要回来 ——
 *     一次约 800ms，翻倍会让每次交互明显变慢；而且两次调用之间模型看不到前一次的结论。
 *     拆分只体现在「字段独立 + 代码按层裁决」。
 */
export const CARD_EXTRACT_FIELDS = Object.freeze(['quote', 'hint', 'attach', 'action', 'near', 'conf']);

/**
 * **必填**字段（缺一个 → 判失败 → 保留旧卡，不写脏数据）。
 *
 * ★ t27 **兼容层**：`attach` / `action` **不在必填里** ——
 *   旧格式（模型只回 quote/hint/near/conf）照样能解析、照样走原有裁决路径，
 *   两层判断由 {@link resolveExtractionLayers} 在**裁决时**按旧口径推导。
 */
export const CARD_REQUIRED_FIELDS = Object.freeze(['quote', 'hint', 'near', 'conf']);

/** `attach` 的合法取值（模型回别的 → 当「没给」→ 兼容层推导）。 */
export const CARD_ATTACH_VALUES = Object.freeze(['yes', 'no']);

/** `action` 的合法取值（`''` = 没给；attach=no 时本来就是空串）。 */
export const CARD_ACTION_VALUES = Object.freeze(['amend', 'add', '']);

/** 置信度低于这个值 → 不信任，路由进队列（不挂 note）。 */
export const CARD_CONF_MIN = 0.6;

/** 路由标签（写进队列条目的 `source`）。 */
export const CARD_ROUTE_KINDS = Object.freeze([
    'detail_tweak',
    'unclear',
    'low_conf',
    'unmatched',
    'new_milestone',
    // ★★ t202（硬门）：**抽取失败也必须落点** —— 无模型 / 超时 / 非法 JSON / 字段缺失
    //   这四种情况下那句话**没有任何落点**（既不写卡也不写队列）⇒ 等于丢话。
    //   现在它们统一记成这一类队列条目（原话就是我们手里那条用户消息）。
    'extract_unavailable',
]);

/** 目标卡自己的字段（objective / doing / done / next —— 全部由代码算，模型碰不到）。 */
export const CARD_FIELDS = Object.freeze(['objective', 'doing', 'done', 'next']);

/** 卡片默认的路线（provider / model 与二审同一套默认，省得另配一份）。 */
// ★★ t23：路由抽取（目标卡抽取）的**默认模型**换成 DSH 已配置的**硅基流动免费模型**
//   （`siliconflow` / `Qwen/Qwen3-8B`）—— 实测 83% 准确 / 827ms，是这一档里最快最准的
//   （见 README「模型选型」一节；参数量不是预测指标：8B Qwen3 赢 29B XingChen）。
export const CARD_DEFAULT_PROVIDER = 'siliconflow';
export const CARD_DEFAULT_MODEL = 'Qwen/Qwen3-8B';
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
    '请阅读下面这一轮的材料，只输出一个 JSON 对象，且**只有**这六个字段（**一次全回**，不要分两次问）：',
    '  quote —— 用户原话里最能代表他意图的一句（**逐字照抄**，不要改写、不要概括；用户这一轮没说过这句话就把 quote 留空）。',
    '  hint  —— 上面那句话到底想表达什么（一句话）。',
    '  attach —— **第一层判断**：这句话**能不能挂到现有目标下**？只要它是在说这个目标要做的事、或是对它某一条要求的细化/补充，就填 yes；跟这个目标完全无关（闲聊、问别的、夸一句、说了一件别的事）就填 no。',
    '  action —— **第二层判断**：attach=yes 时**必填** —— 这句话是**改已有的一条里程碑**（amend）还是**新增一条里程碑**（add）。attach=no 时留空字符串。',
    `  near  —— **仅在 action=amend 时才有意义**：它靠近契约里的哪一条验收（**从下面${CARD_ACCEPTANCE_HEADING}里逐字复制那条的标题本身**，一个字都别改；**不要带前面的序号** —— 写「跑通测试」，不要写「1. 跑通测试」；也可以写「第 N 条」）；action=add 或 attach=no 时**留空字符串**。`,
    '  conf  —— 0 到 1 之间的数字，表示你对这次抽取的把握。',
    '★ 不许输出别的字段（尤其不许输出 objective / 目标 / 改目标的建议）。',
    '★ **两个判断按顺序来**：先答 attach（能不能挂到现有目标下），attach=yes 才答 action（改还是加）；attach=no 时 action 留空。',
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
    // ★ t27：清单是**第二层**（action=amend）才用的素材 ——
    //   action=add（新增一条里程碑）时 near 留空；attach=no 时也留空。
    const listBlock = `${CARD_ACCEPTANCE_HEADING}（near 只在 action=amend（改已有那条）时才用；action=add 或 attach=no 时把 near 留空。near 只能从这里**逐字复制**一条标题，一个字都别改；**每行前面的数字只是序号，复制时不要带上** —— 写「跑通测试」，不要写「1. 跑通测试」；也可以写「第 N 条」；判断不了就把 near 留空）\n${listLines.join('\n')}`;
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
 * 解析模型回复里的抽取结果（**四个必填 + 两个可选**）。
 *
 * ★ 必填四个（quote/hint/near/conf）—— 缺一个就返回 null（字段缺失 → 失败 → 保留旧卡）。
 * ★ t27：`attach` / `action` **可选**（兼容层）—— 给了就校验，不给**不算失败**：
 *   旧格式（模型只回四个字段）照样解析得出、照样走原有裁决路径。
 * ★ 模型多返回的字段**一律丢掉**（尤其是任何「改目标」的建议 —— 收到就扔）。
 *
 * @param {string} text 模型原文。
 * @returns {{quote: string, hint: string, near: string, conf: number, attach?: string, action?: string}|null}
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
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
        return null;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    // ★ 必填的四个必须**都在**（near 允许是空串 —— 「说不清」也是一种合法答案）。
    for (const field of CARD_REQUIRED_FIELDS) {
        if (!Object.prototype.hasOwnProperty.call(parsed, field)) return null;
    }
    if (typeof parsed.quote !== 'string') return null;
    if (typeof parsed.hint !== 'string') return null;
    if (typeof parsed.near !== 'string') return null;
    const conf = Number(parsed.conf);
    if (!Number.isFinite(conf)) return null;
    const base = {
        quote: parsed.quote.trim(),
        hint: parsed.hint.trim(),
        near: parsed.near.trim(),
        conf: Math.min(1, Math.max(0, conf)),
    };
    // ★ t27：attach / action —— 认不出来的值（模型乱写）一律当「没给」，
    //   由裁决层按旧口径推导；**绝不**因为它把整条抽取判失败。
    const attachRaw = String(parsed.attach ?? '').trim().toLowerCase();
    const actionRaw = String(parsed.action ?? '').trim().toLowerCase();
    const attach = CARD_ATTACH_VALUES.includes(attachRaw) ? attachRaw : '';
    const action = CARD_ACTION_VALUES.includes(actionRaw) ? actionRaw : '';
    // ★ 旧格式（两个字段都没给）→ 返回值形状**一个字都不变**
    //   （老用例按四个键断言，改形状就是回归）。
    if (attach === '' && action === '') return base;
    return { ...base, attach, action };
}

/**
 * 两层判断的**归一**（★ 兼容层在这里，不在解析层）。
 *
 * ★ t27：把抽取结果里的 `attach` / `action` 归一成
 *   `{attach: 'yes'|'no', action: 'amend'|'add'|''}`，供 {@link routeExtraction} 按层裁决。
 *
 * ★ **兼容层（旧格式）** —— 旧模型只回 quote/hint/near/conf：
 *   · 有 `near` 且有 `conf` → 视作 `attach=yes, action=amend`（老口径：命中就挂 note）；
 *   · `near` 空              → 视作 `attach=no`（老口径：说不清 → 进队列）。
 *   于是**旧格式的裁决结果与改造前逐字一致**（零回归）。
 *
 * ★ 另外两条兜底（模型给了半截）：
 *   · 只给了 `action`（没给 attach）→ attach='yes'（action 只在 attach=yes 时才有意义）；
 *   · 给了 attach=yes 但没给 action → action='amend'（老口径只可能 amend）。
 *
 * @param {any} extraction 抽取结果（parseCardExtraction 的返回值）。
 * @returns {{attach: string, action: string, near: string, conf: number}}
 */
export function resolveExtractionLayers(extraction) {
    const source = extraction && typeof extraction === 'object' && !Array.isArray(extraction)
        ? extraction
        : {};
    const near = String(source.near ?? '').trim();
    const conf = Number(source.conf ?? 0);
    const attachRaw = String(source.attach ?? '').trim().toLowerCase();
    const actionRaw = String(source.action ?? '').trim().toLowerCase();
    let attach = CARD_ATTACH_VALUES.includes(attachRaw) ? attachRaw : '';
    let action = CARD_ACTION_VALUES.includes(actionRaw) ? actionRaw : '';
    if (attach === '' && action !== '') {
        // 只给了 action → 它只可能在 attach=yes 时才有意义。
        attach = 'yes';
    } else if (attach === '') {
        // ★ 兼容层：旧格式（有 near 且有 conf → yes/amend；near 空 → no）。
        attach = (near !== '' && Number.isFinite(conf)) ? 'yes' : 'no';
    }
    if (action === '' && attach === 'yes') {
        // ★ 兼容层：只给了 attach=yes 没给 action → 老口径只可能 amend。
        action = 'amend';
    }
    return { attach, action, near, conf: Number.isFinite(conf) ? conf : 0 };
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

/* ═════════════ 归属判定：**规则版（默认）** / 模型版（对照组） ═════════════ */

/**
 * 归属判定的两档实现（**同一入口可切换**）。
 *
 * ★ 用户 2026-12-11 拍板：**保留**「这句话挂哪条验收」这个用途，但**改用规则**
 *   （不再每轮调一次模型）；同时**保留模型版做对照组** ——
 *   同一批样本两边各跑一遍，比准确率。
 * ★ 用户同时定了门槛口径：**无论规则还是模型，挂得不准这个功能就不该留**
 *   （准确率不达标即下线，见施工总纲 §7）。
 */
export const ROUTE_MODES = Object.freeze(['rule', 'model']);

/** 默认档位 = **规则**（不调模型；模型版只做对照）。 */
export const CARD_ROUTE_MODE_DEFAULT = 'rule';

/**
 * 解析归属判定的档位（认不出的值 → 默认 `rule`，**不抛错**）。
 *
 * @param {any} config 配置（吃 `card` 那一块，也吃整个 routeExtract 合并后的对象）。
 * @returns {'rule'|'model'}
 */
export function resolveRouteMode(config = {}) {
    const source = config && typeof config === 'object' && !Array.isArray(config) ? config : {};
    // 两个键都认：`mode`（新写法）与 `routeMode`（面板/老配置里的写法）。
    const raw = String(source.mode ?? source.routeMode ?? '').trim().toLowerCase();
    return ROUTE_MODES.includes(raw) ? raw : CARD_ROUTE_MODE_DEFAULT;
}

/**
 * 五类线索的**权重**（可解释：分数就是命中线索的权重，没有隐变量、没有相似度）。
 *
 * ★ 为什么是「取最大」而不是「相加」：一条线索足够强时就不该被别的弱线索拉偏；
 *   相加会让「三个弱线索」压过「一个明确点名」—— 那正是用户说的「挂得不准」。
 */
export const RULE_CLUE_WEIGHTS = Object.freeze({
    explicit: 0.95,   // ① 明确点名（标题 / 第 N 条 / id）
    accepted: 0.85,   // ② 本轮刚 accept 的条目
    keyword: 0.75,    // ③ 关键词命中该条的 claim / checks
    path: 0.70,       // ④ 路径相似（src/x.js 这类）
});

/** 关键词线索**至少要命中几个词**才算数（1 个词太容易误命中 ⇒ 精度崩）。 */
export const RULE_KEYWORD_MIN_HITS = 2;

/**
 * 否定词（⑤）：出现即表示「**别挂**刚才那条 / 换一条」。
 *
 * ★ 口径（确定性，可解释）：否定词**只剔除**「仅靠『本轮刚 accept』猜出来的」候选 ——
 *   因为那条恰恰是「上一次刚勾完、这一次说『不是这条』」时最容易被误挂的。
 *   明确点名 / 关键词 / 路径指向的候选**不受否定词影响**
 *   （用户说「不是第 2 条，是第 3 条」时，第 3 条是被点名的，不该被剔）。
 */
export const RULE_NEGATION_PATTERN = /不是这条|不是这一条|不是它|不是第\s*\d+\s*条|不是[^，。；,;]{0,10}条|别挂这条|换一条|换一个|另一条|改挂|不对，是/u;

/** 关键词切词时**不算数**的高频虚词（宁可少命中，也不要误命中）。 */
const RULE_STOP_TOKENS = new Set([
    '这个', '那个', '这条', '那条', '这些', '那些', '一下', '我们', '你们', '他们',
    '现在', '然后', '就是', '可以', '需要', '应该', '还是', '已经', '还有', '但是',
    '因为', '所以', '如果', '这样', '那样', '一个', '什么', '怎么', '这里', '那里',
]);

/**
 * 从一段话里切出可比的词（中文没有空格 ⇒ 补 2~4 字滑窗）。
 *
 * @param {string} text 原文。
 * @returns {string[]} 词（已去重、已去虚词、长度 ≥ 2）。
 */
function ruleTokens(text) {
    const normalized = normalizeText(text);
    if (normalized === '') return [];
    const out = new Set();
    const push = (one) => {
        const token = one.trim();
        if (token.length >= 2 && !RULE_STOP_TOKENS.has(token)) out.add(token);
    };
    for (const one of normalized.split(/[\s，,。；;：:、！!？?（）()【】[\]"'“”‘’/\\|]+/u)) push(one);
    for (const segment of normalized.match(/[\u3400-\u9fff]{2,}/gu) ?? []) {
        for (let size = 2; size <= Math.min(4, segment.length); size += 1) {
            for (let at = 0; at + size <= segment.length; at += 1) push(segment.slice(at, at + size));
        }
    }
    return [...out];
}

/**
 * 这段话里出现的**路径样子**的词（`src/x.js`、`test/`、`docs/a.md` 这类）。
 *
 * @param {string} text 原文。
 * @returns {string[]}
 */
function rulePaths(text) {
    return (String(text ?? '').match(/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+/gu) ?? [])
        .map((one) => one.toLowerCase());
}

/**
 * 候选条目里能被搜的文本（父标题 + 子条目的 claim + 每条的 checks）。
 *
 * ★ 为什么单独一个函数：`reduceAcceptanceState` 的 items **不带 claim/checks**
 *   （它只有 title/checked/milestones）—— claim 就在 title 里（v5 投影把 claim 当 title），
 *   但 **checks 只有契约里才有**。所以这里按**父条目顺序**把 checks 捞出来，与 items 对齐。
 * ★ 两种契约形状都吃（canonical `{milestones:[{acceptance:[{claim,checks}]}]}`
 *   与老数组 `[{title, milestones:[{title}]}]`）；认不出就返回空数组（不影响别的线索）。
 *
 * @param {any} contract 契约（canonical 或老形状）。
 * @returns {string[][]} 与 items 同序；每项是该父条目下所有可搜文本。
 */
export function contractCheckTexts(contract) {
    const source = contract && typeof contract === 'object' && !Array.isArray(contract) ? contract : null;
    const parents = source && Array.isArray(source.milestones)
        ? source.milestones
        : (Array.isArray(contract) ? contract : []);
    return parents.map((parent) => {
        const texts = [];
        const children = Array.isArray(parent?.acceptance) ? parent.acceptance : [];
        for (const child of children) {
            if (typeof child?.claim === 'string' && child.claim.trim() !== '') texts.push(child.claim.trim());
            for (const check of (Array.isArray(child?.checks) ? child.checks : [])) {
                for (const key of ['command', 'path', 'expect']) {
                    if (typeof check?.[key] === 'string' && check[key].trim() !== '') texts.push(check[key].trim());
                }
            }
        }
        return texts;
    });
}

/**
 * **规则版归属**：用可解释的五类线索判「这句话挂哪条验收」——**不调模型**。
 *
 * ★ 判定顺序（**取最大分，不相加**）：
 *   ① 明确点名（标题逐字出现 / 「第 N 条」/ 条目 id）→ 0.95
 *   ② 本轮刚 accept 的条目 → 0.85
 *   ③ 关键词命中该条的 claim / checks（**至少 2 个词**）→ 0.75
 *   ④ 路径相似（`src/x.js` 这类在两边都出现）→ 0.70
 *   ⑤ 否定词（「不是这条 / 换一条」）→ **剔除仅靠②猜出来的候选**
 * ★ 判不出来（最高分 0）⇒ `near=''`（调用方按 `unclear` 进队列，**不丢话**）；
 *   有分但低于门槛 ⇒ 带着 `near` 但 `conf` 低（调用方按 `low_conf` 进队列）。
 *
 * @param {{text?: string, items?: any[], checkTexts?: string[][], recentAccept?: string}} input
 * @returns {{near: string, conf: number, clues: string[], reason: string}}
 */
export function matchAcceptanceByRules({ text = '', items = [], checkTexts = [], recentAccept = '' } = {}) {
    const source = normalizeText(text);
    const list = Array.isArray(items) ? items : [];
    if (source === '' || list.length === 0) {
        return {
            near: '',
            conf: 0,
            clues: [],
            reason: source === '' ? '这句话是空的' : '没有可挂的验收条目',
        };
    }
    const negated = RULE_NEGATION_PATTERN.test(source);
    const recent = normalizeText(recentAccept);
    const textPaths = rulePaths(source);
    const scored = list.map((item, index) => {
        const title = String(item?.title ?? '').trim();
        const pool = [title, ...((Array.isArray(checkTexts) ? checkTexts[index] : []) ?? []).map(String)]
            .filter((one) => one.trim() !== '');
        const clues = [];
        let score = 0;
        let strong = false;
        // 「最后一次被提到的位置」—— 只在**有否定词**时当同分裁决用：
        // 用户说「不是第 1 条，**是第 2 条**」时，后提到的那条才是更正后的答案。
        let mentionAt = -1;
        // ① 明确点名：标题逐字出现（标题太短不算 —— 1 个字的标题到处都是）。
        if (title.length >= 2 && source.includes(normalizeText(title))) {
            clues.push(`点名标题「${title}」`);
            score = RULE_CLUE_WEIGHTS.explicit;
            strong = true;
            mentionAt = Math.max(mentionAt, source.lastIndexOf(normalizeText(title)));
        }
        // ① 明确点名：「第 N 条」/「#N」/ 条目 id。
        const ordinalPatterns = [
            new RegExp(`第\\s*${index + 1}\\s*条`, 'gu'),
            new RegExp(`#\\s*${index + 1}(?![0-9])`, 'gu'),
        ];
        let ordinalAt = -1;
        for (const pattern of ordinalPatterns) {
            for (const hit of source.matchAll(pattern)) {
                if (typeof hit.index === 'number') ordinalAt = Math.max(ordinalAt, hit.index);
            }
        }
        const idHit = typeof item?.id === 'string' && item.id.trim() !== ''
            && source.includes(normalizeText(item.id));
        if (ordinalAt >= 0 || idHit) {
            clues.push(ordinalAt >= 0 ? `点名「第 ${index + 1} 条」` : `点名 id「${String(item.id)}」`);
            score = RULE_CLUE_WEIGHTS.explicit;
            strong = true;
            mentionAt = Math.max(mentionAt, ordinalAt, idHit ? source.lastIndexOf(normalizeText(item.id)) : -1);
        }
        // ② 本轮刚 accept 的条目。
        if (recent !== '' && normalizeText(title) === recent) {
            clues.push(`本轮刚 accept「${title}」`);
            if (score < RULE_CLUE_WEIGHTS.accepted) score = RULE_CLUE_WEIGHTS.accepted;
        }
        // ③ 关键词命中该条的 claim / checks（至少 N 个词）。
        const hits = ruleTokens(pool.join(' ')).filter((token) => source.includes(token));
        if (hits.length >= RULE_KEYWORD_MIN_HITS) {
            clues.push(`关键词命中 ${hits.slice(0, 3).map((one) => `「${one}」`).join('')}`);
            if (score < RULE_CLUE_WEIGHTS.keyword) score = RULE_CLUE_WEIGHTS.keyword;
            strong = true;
        }
        // ④ 路径相似。
        const pathHit = textPaths.find((one) => pool.some((text) => text.toLowerCase().includes(one)));
        if (pathHit !== undefined) {
            clues.push(`路径相似「${pathHit}」`);
            if (score < RULE_CLUE_WEIGHTS.path) score = RULE_CLUE_WEIGHTS.path;
            strong = true;
        }
        return { index, title, score, clues, strong, mentionAt };
    });
    // ⑤ 否定词：只剔除「仅靠『本轮刚 accept』猜出来的」候选。
    const candidates = negated ? scored.filter((one) => one.strong) : scored;
    const best = candidates.reduce((top, one) => {
        if (top === null) return one;
        if (one.score > top.score) return one;
        // ★ 有否定词时同分看「谁被后提到」——「不是第 1 条，是第 2 条」里第 2 条才是更正。
        if (negated && one.score === top.score && one.mentionAt > top.mentionAt) return one;
        return top;
    }, null);
    if (best === null || best.score <= 0) {
        return {
            near: '',
            conf: 0,
            clues: negated ? ['出现否定词，且没有别的线索指向哪一条'] : [],
            reason: negated
                ? '出现否定词（不是这条 / 换一条），且没有点名、关键词或路径指向别的条目'
                : '没有点名、没有关键词命中、没有刚 accept 的条目、没有路径线索',
        };
    }
    return {
        near: best.title,
        conf: best.score,
        clues: best.clues,
        reason: `规则命中第 ${best.index + 1} 条（${best.clues.join('；')}）`,
    };
}

/**
 * **规则版抽取**（与模型版**产物格式完全一致**：`{quote, hint, near, conf}`）。
 *
 * ★ 为什么产物格式必须一致：调用方（src/index.js）对两档走**同一条**下游
 *   （接地校验 → `routeExtraction` → 写卡/写队列）。格式一漂，对照组就没法比准确率。
 * ★ `quote` 直接用**用户原话**（规则版不编造引用）⇒ 接地硬门恒过。
 *
 * @param {{userMessage?: string, items?: any[], checkTexts?: string[][], recentAccept?: string}} input
 * @returns {{ok: boolean, extraction: {quote: string, hint: string, near: string, conf: number}, clues: string[], reason: string}}
 */
export function extractByRules({ userMessage = '', items = [], checkTexts = [], recentAccept = '' } = {}) {
    const quote = String(userMessage ?? '').trim();
    if (quote === '') {
        return { ok: false, extraction: null, clues: [], reason: '用户这一轮没有说话（没有可归属的原话）' };
    }
    const match = matchAcceptanceByRules({ text: quote, items, checkTexts, recentAccept });
    const hint = match.clues.length > 0
        ? `规则命中：${match.clues.join('；')}`
        : `规则没判出来：${match.reason}`;
    return {
        ok: true,
        extraction: { quote, hint, near: match.near, conf: match.conf },
        clues: match.clues,
        reason: match.reason,
    };
}

/**
 * 路由：**代码按固定规则**判这条新想法去哪儿（★ t27：按**两层**顺序裁决）。
 *
 * ★ 两层（用户口径：目标和里程碑轻微分开，路由得分两层）：
 *   ① **第一层 · attach**：这句话**能不能挂到现有目标下**？
 *      · `no`  → 进队列（`unclear`：模型说不清 / `unmatched`：说了但没命中）；
 *   ② **第二层 · action**（attach=yes 时）：
 *      · `add`  → 进队列（新想法：它是**新增**一条里程碑，不是改已有那条；
 *                  **objective 一个字都不许改**）；
 *      · `amend` → 它改的是已有某一条 → **由代码**核对 `near` 命中没有（模型说了不算）：
 *                  命中 → **挂 note**（`detail_tweak`）；没命中 → 进队列（`unmatched`）。
 *
 * ★ 置信度门槛**仍在最前**（老口径不变）：低于 `CARD_CONF_MIN` → 进队列（`low_conf`）。
 * ★ **分类 = 去哪，不是写不写**（2026-11-11，repair round 2）：
 *   本函数只负责「这是哪种不确定」，**分类逻辑一个字没改**；
 *   写账本之前的**唯一硬门**是 {@link validateExtraction} 的原话接地
 *   （找不到 → **不写 card、不写 queue**，保留旧卡）。
 *   其余**全部照写**：`detail_tweak` 挂 note；
 *   `unclear`（说不清）/ `unmatched`（near 没命中）/ `low_conf`（置信度低）/
 *   `new_milestone`（新增一条里程碑）写进队列 ——
 *   这几类里 quote 都是用户真说过的话，丢掉就等于用户的原话消失了。
 * ★ **旧格式零回归**：`attach` / `action` 缺失时由 {@link resolveExtractionLayers}
 *   按老口径推导 → 裁决结果与改造前**逐字一致**。
 *
 * @param {{extraction: {near?: string, conf?: number, attach?: string, action?: string}, items?: any[]}} input
 * @returns {{route: 'note'|'queue', kind: string, near: string, matched: {index: number, title: string}|null, reason: string}}
 */
export function routeExtraction({ extraction, items = [] } = {}) {
    const { attach, action, near, conf } = resolveExtractionLayers(extraction);
    if (!Number.isFinite(conf) || conf < CARD_CONF_MIN) {
        return {
            route: 'queue',
            kind: 'low_conf',
            near,
            matched: null,
            reason: `置信度 ${Number.isFinite(conf) ? conf : 0} 低于 ${CARD_CONF_MIN}`,
        };
    }
    // ① 第一层：能不能挂到现有目标下。
    if (attach === 'no') {
        return {
            route: 'queue',
            kind: near === '' ? 'unclear' : 'unmatched',
            near,
            matched: null,
            reason: near === ''
                ? '模型判断：这句话挂不到现有目标下（也没说清是哪一条）'
                : `模型判断：这句话挂不到现有目标下（near「${near}」也没命中任何验收条）`,
        };
    }
    // ② 第二层：是新增一条里程碑，还是改已有的一条。
    if (action === 'add') {
        return {
            route: 'queue',
            kind: 'new_milestone',
            near,
            matched: null,
            reason: '模型判断：这是要新增一条里程碑（objective 一个字都不改）',
        };
    }
    // ③ amend：命中由**代码**核对（模型说了不算）。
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
 * 宿主注入消息的**文本标记**（尖括号标签）—— **别名**：真身是叶子模块 `src/injected-markers.js`。
 *
 * ★★★ t19：这份名单以前在**本文件里存了第二份**（靠 `test/goal-change-gate.test.mjs` 的
 *   「两处名单必须一致」用例钉着）—— **两份真相 = 同一个 bug 修两次**：
 *   t9 修了 rules.js 那份的 `<system_` → `<system`，t11 才发现这里还有一份没改。
 *   现在两边都从**叶子模块**导入 ⇒ 一致性由「同一个数组对象」保证，不再靠人肉同步。
 *
 * ★★ **为什么不能 `import` rules.js**（2026-11-12 t11 实测过的依赖图，**别再试这条**）：
 *   rules.js **已经** import 本文件（`import { CARD_CONF_MIN, findNearItem } from './goal-card.js'`）
 *   → 反向 import 就是**循环依赖**；而 rules.js 在**模块顶层**就用了 CARD_CONF_MIN
 *   （`export const ROUTE_CONF_MIN = CARD_CONF_MIN`）→ 循环初始化时那是 **TDZ 崩溃**
 *   （本仓 index.js 先 import goal-card.js，goal-card.js 先被求值 → 正好踩这条）。
 *   ⇒ 抽成叶子模块（谁都不依赖）就绕开了环 ✓。
 *
 * ★ 名单口径（**只保留 `<` + 单词本体，不带尾部分隔符**）：`_` / `-` / 空格 / 直接结尾都命中。
 *   （真机上宿主注入的是 `<system-reminder>`（连字符）；早期写成 `<system_`（下划线）→ 漏判，
 *    害得路由闸把提醒文本当成「用户原话」。）
 *
 * @type {readonly string[]}
 */
export const INJECTED_TEXT_MARKERS = INJECTED_MARKERS;

/**
 * 把一组 part（字符串或 `{text}`）拼成一段文本（口径与 rules.js 的 `messageTextOf` 一致）。
 *
 * @param {any[]} parts
 * @returns {string}
 */
function joinMessageParts(parts) {
    return parts
        .map((part) => (typeof part === 'string'
            ? part
            : (typeof part?.text === 'string' ? part.text : '')))
        .join('')
        .trim();
}

/**
 * 把一条消息里的**纯文本**取出来。
 *
 * ★★★ **形状集合与 rules.js 的 `messageTextOf` 完全一致**（2026-11-12 t13 对齐）：
 *   ① `message.content` 是非空字符串；
 *   ② `message.content` 是数组（part 是字符串或 `{text}`）；
 *   ③ `message.parts` 是数组（part 是字符串或 `{text}`）—— ★ t13 补上的这一支：
 *      宿主把文本放 `parts` 里时，取不到文本会有**两个**后果：
 *      ① 「用户原话」这条消息被跳过 → extractUserText 返回**更早一条**（可能过期）；
 *      ② **标记层看不见文本 → 注入消息排不掉**（更严重：`parts` 里的 `<system-reminder>`
 *         会被当成真人话）。
 *   ④ `message.text` 是非空字符串。
 *
 * ★ 与 rules.js 那边的**两处有意差异**（用途不同，写清楚免得下一个人以为写错了）：
 *   ① **取用顺序**：这里 `content` 优先（真人话就在 `content` 里），`parts` / `text` 兜底；
 *      rules.js 那边是 `text` → `content` → parts（它只要「有没有标记文本」）。
 *   ② **空串处理**：这里**跳过空形状继续找下一个**（要拿到**有内容**的那一句）；
 *      rules.js 那边 `text` 是字符串就立即返回（哪怕是空串）。
 *
 * @param {any} message
 * @returns {string}
 */
export function messagePlainText(message) {
    if (!message || typeof message !== 'object') return '';
    const content = message.content;
    if (typeof content === 'string' && content.trim() !== '') return content.trim();
    if (Array.isArray(content)) {
        const text = joinMessageParts(content);
        if (text !== '') return text;
    }
    // ★ t13：`message.parts` 数组（宿主另一种放文本的形状）。
    if (Array.isArray(message.parts)) {
        const text = joinMessageParts(message.parts);
        if (text !== '') return text;
    }
    if (typeof message.text === 'string' && message.text.trim() !== '') return message.text.trim();
    return '';
}

/**
 * 这条消息是不是**宿主注入的**（而不是真人打的字）。
 *
 * ★ 两层判据（与 rules.js 的 `isHarnessInjectedMessage` 同一口径）：
 *   ① 来源层：宿主官方 `source.kind` 里**只有 `'user'` 才是真人**
 *      （user / model / tool / 'system-prompt'）—— 有 source 且 kind 不是 user ⇒ 注入。
 *   ② 标记层：文本以宿主注入标签开头（见 {@link INJECTED_TEXT_MARKERS}）⇒ 注入
 *      （★ 这一层是兜底：宿主给 `<system-reminder>` 也贴了 `source.kind='user'` 时，只有它能排掉）。
 *
 * @param {any} message
 * @returns {boolean}
 */
function isInjectedMessage(message) {
    if (!message || typeof message !== 'object') return false;
    // ① 来源层。
    const source = message.source;
    if (source && typeof source === 'object' && typeof source.kind === 'string') {
        const kind = source.kind.trim().toLowerCase();
        if (kind !== '' && kind !== 'user') return true;
    }
    // ② 标记层。
    const text = messagePlainText(message).trimStart();
    if (text !== '') {
        const head = text.toLowerCase();
        if (INJECTED_TEXT_MARKERS.some((marker) => head.startsWith(marker))) return true;
    }
    return false;
}

/**
 * 从 pre-step 的消息数组里取出**用户这一轮说的话**（真人说的那条）。
 *
 * ★ pre-step 的 `decision.messages` 类型是 `UserMessage[]`（**只有用户消息**），
 *   但内容形状各版本不一（字符串 / 文本块数组）—— 这里**防御式**取文本，
 *   取不到就返回空串（卡片少了用户原话，不影响别的字段）。
 *
 * ★★ t11（真机 bug）：**宿主注入的 `<system-reminder>` 消息 `role` 也是 `user`** ——
 *   以前这里只按 role 过滤，于是「用户原话」记成了提醒文本（真机 route-gate.jsonl 的
 *   `quote` 字段记的是 `<system-reminder>` 的内容，不是用户那句「今天天气不错呢」）。
 *   ★ 现在**跳过注入消息**：从后往前找**第一条既 role=user 又不是注入**的消息。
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
        // ★ 跳过宿主注入的消息（它的 role 也是 user）。
        if (isInjectedMessage(message)) continue;
        const text = messagePlainText(message);
        if (text !== '') return text;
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
     // degrade: 忽略：下面的 resolve 才是关键。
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
        logger?.debug?.('[dsh-goal-contract] 没有 llm 服务，目标卡保持上一版（不写账本）');
        return { ok: false, reason: '宿主没有 llm 服务（或它没有 stream 方法）' };
    }

    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    let text = '';
    try {
        // ★★ 2026-11-26：抽取模型那一路**也要思考强度**（面板第四个下拉）。
        //   口径与二审那组一致：**空串就不带这个键**（别给 provider 传空串）。
        const reasoningEffort = typeof config.reasoningEffort === 'string' ? config.reasoningEffort.trim() : '';
        const stream = llm.stream({
            provider,
            model,
            ...(reasoningEffort === '' ? {} : { reasoningEffort }),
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
