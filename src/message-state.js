/**
 * 消息生命周期（判定内核 A · 后半段）—— **纯判定 + 自己的状态目录**。
 *
 * ★ 它解决什么（施工总纲 §7）：
 *   「用户这句话，到底处理了没有？」——老插件把这件事押在「账本有没有 4 类记录」上，
 *   于是「正文回答了」「派活了」「反问了」「说了不用改」全都被算成「没处理」。
 *   本模块按施工总纲 §7.2 把**八种处理方式**平权对待：**任一条成立即 handled，都不成立才提醒**。
 *
 * ── 八种处理证据（施工总纲 §7.2 逐条落地）────────────────────────────────
 *   | # | 证据键          | 怎么判（确定性，不看模型）                              |
 *   |---|-----------------|--------------------------------------------------------|
 *   | ① | `body`          | 本回合出现非空的 assistant 正文，且不是注入消息            |
 *   | ② | `tool`          | 本回合有**成功的**工具结果（失败的不算）                   |
 *   | ③ | `milestone`     | 账本新增 `accept` / `amend`（勾里程碑 / 改里程碑）          |
 *   | ④ | `progress`      | 账本新增 `kind=milestone`（记进展）                        |
 *   | ⑤ | `debt`          | 账本新增 `kind=owe` / `kind=settle`（记欠账 / 清欠账）      |
 *   | ⑥ | `dispatch`      | 本回合出现「派活类」工具（建活 / 改派 / 加人 / 发消息 / 批准）      |
 *   | ⑦ | `question`      | 本回合调用提问类工具（`ask` 等）**且**待答清单非空     |
 *   | ⑧ | `no_action_needed` | 模型一句话说明「这句是信息类，不需要改目标」              |
 *
 * ── 提醒规格（施工总纲 §7.4）────────────────────────────────────────────
 *   · 每条消息**最多提醒 1 次**；同一句原话（指纹）**30 分钟内不重复**；
 *   · **合并**：同一轮多条只发一条（最多列 5 条，超出给计数）；
 *   · **超时升级**：提醒后 3 轮仍未处理 → 记一条 `queued`，**不再重复吵**。
 *
 * ── 状态机（施工总纲 §7.1）───────────────────────────────────────────────
 *   `received` → `handled`（已处理）｜ `no_action`（无需处理）｜
 *                `queued`（记入未完结）｜ `deferred`（等外部依赖）→ `closed`
 *
 * ★★ 三条硬约束（违反就算做错）：
 *   ① **只写自己的目录**：状态落在 `<stateDir>/sentinel/` 下面 ——
 *      `<stateDir>/sentinel/messages/<会话id>.jsonl`（一条消息一行状态）与
 *      `<stateDir>/sentinel/seen.json`（去重指纹 + 时刻）。
 *      **绝不写老账本目录**（`<stateDir>/ledger/`）——施工总纲 §2 红线：
 *      「写老插件状态目录 → 账本 18MB、审计 10MB，两边同时写必坏」。
 *      本文件**不 import `src/ledger.js`**（连读都不读）。
 *   ② **fail-open**：所有读写都包在 try/catch 里，读不出来按空处理、
 *      写失败只 `warn` 一句 —— **绝不能让宿主这一轮崩掉**（施工总纲 §6.3 原话）。
 *   ③ **判定与 IO 分层**：判定全是**纯函数**（{@link evaluateHandlingEvidence} 等），
 *      IO 全在 {@link createMessageStateStore} 里 —— 这样离线回放
 *      （施工总纲 §10.2）可以只带纯函数跑，不必带磁盘。
 *
 * ── 与老插件的关系（施工总纲 §5.2 三条边界）─────────────────────────────
 *   · **状态权唯一**：本模块只写 `sentinel/` 子目录，老账本只有老插件写。
 *   · **注入权唯一**：本模块**只产出提醒文案**，不自己往会话里注入 ——
 *     注入由接线层做，且接线层要保证「同一时刻只有一套检测器在注入」。
 *   · **展示权划分**：不注册面板、不改前端。
 *
 * ── detect-runtime 接线契约（照抄就能接上）────────────────────────────────
 *
 * ```js
 * import { createActivityCollector } from './activity.js';
 * import { createMessageStateStore } from './message-state.js';
 *
 * const collector = createActivityCollector({ maxTurns: 12 });          // ① 会话活动采集
 * const store = createMessageStateStore({                              // ② 消息状态（自己的目录）
 *     stateDir,           // ← 插件状态目录（~/.dsh/storages/dsh-goal-contract）
 *     logger,             // ← 写失败只 warn（不给就用 console）
 * });
 *
 * // ③ 用户消息进来（每个模型步都发一次；同一回合的多个模型步归成一份活动）
 * ctx.on('agent/pre-step', async (payload, next) => {
 *     const decision = await next();
 *     collector.onPreStep(payload);        // ← 用户消息 + 开回合
 *     return decision;
 * });
 * // ④ 工具调用（开始 + 结果）
 * ctx.on('tools/pre-execute', async (execution, next) => {
 *     collector.onToolPreExecute(execution);
 *     return next();
 * });
 * ctx.on('tools/result', (execution, result) => {
 *     collector.onToolResult(execution, result);
 * });
 * // ⑤ 模型正文
 * ctx.on('session/event', (session, event) => {
 *     collector.onSessionEvent(session, event);
 * });
 * // ⑥ 回合结束 → 判定 → 出提醒
 * ctx.on('agent/turn-stopping', async (payload) => {
 *     const ended = collector.onTurnStopping(payload);      // ← {sessionId, turnId, turn}
 *     if (ended === null) return;
 *     const quotes = collector.takeTurnQuotes(ended.sessionId);  // ← 本回合新到的用户原话
 *     const result = store.settleTurn({
 *         sessionId: ended.sessionId,
 *         turnNo: ended.turn.turnNo,       // ← 回合序号（用于「3 轮升级」）
 *         quotes,                          // ← 用户消息
 *         activity: ended.turn,            // ← 这一回合干了啥（工具 / 正文）
 *         ledgerDelta,                     // ← 账本增量（本回合新增的 kind）
 *         pendingQuestions,                // ← 待答清单（不注入 = 按「反问即挂起」降级处理）
 *         pendingTasks,                    // ← 在跑的团队任务（用于 deferred）
 *     });
 *     if (result.reminder !== null) {
 *         // ⑦ 只产出文案；**注入由接线层做**（且同一时刻只许有一套检测器注入）。
 *         injectReminder(result.reminder.text);
 *     }
 * });
 * ```
 *
 * ★ `settleTurn` 的返回形状：
 *   `{handled: 记录[], noAction: 记录[], continued: 记录[], reminder: {text, items, extra}|null, escalated: 记录[]}`
 *   · `handled` —— 本回合判定为「已处理」的消息记录；
 *   · `noAction` —— 纯应答豁免的消息记录；
 *   · `continued` —— 提醒过、但后来被「续作证据」销账的消息记录；
 *   · `reminder` —— 本回合要提醒的**合并提醒**（`items` 最多 5 条，`extra` 是超出条数）；
 *   · `escalated` —— 本回合升级成 `queued`（未完结）的消息记录。
 */

import fs from 'node:fs';
import path from 'node:path';

import { fingerprintText, isInjectedText, isQuestionTool, stripPunctuation } from './activity.js';
import {
    CAPTURE_SEEN_WINDOW_MS,
    deserializeSeen,
    isRecentlySeen,
    markSeen,
    serializeSeen,
} from './capture-seen.js';

/**
 * 状态目录名（**物理隔离用**）。
 *
 * ★ 口径：施工总纲 §6.3 说新状态放 `~/.dsh/storages/dsh-goal-sentinel/`；
 *   本插件是**半重构**（不新增插件包），所以落在**同一个插件的状态目录下的
 *   `sentinel/` 子目录** —— 与老账本目录 `<stateDir>/ledger/` **平级但分开**，
 *   物理上仍然互不干扰（老账本代码根本不看这个子目录）。
 *
 * @type {string}
 */
export const SENTINEL_DIR_NAME = 'sentinel';

/**
 * 消息的全部状态（施工总纲 §7.1）。
 *
 * @type {readonly string[]}
 */
export const MESSAGE_STATES = Object.freeze([
    'received',
    'handled',
    'no_action',
    'queued',
    'deferred',
    'closed',
]);

/**
 * 八种「算已处理」的证据键（施工总纲 §7.2 逐条）。
 *
 * @type {readonly string[]}
 */
export const HANDLED_EVIDENCE_KINDS = Object.freeze([
    'body',
    'tool',
    'milestone',
    'progress',
    'debt',
    'dispatch',
    'question',
    'no_action_needed',
]);

/**
 * 纯应答白名单（**已去标点、已转小写**）。
 *
 * ★ 口径（施工总纲 §7.3）：「不是纯应答（**少于 2 个字**或「好/嗯/行」这类）」。
 *   两条判据是**并集**：
 *   ① 去标点后长度 < 2 —— 覆盖单字应答与「。」「👍」这类纯符号；
 *   ② 去标点后**正好命中本名单** —— 覆盖「好的」「继续」「收到」这类两字以上的应答。
 * ★ 名单里**不收**「好的好的」这种连说 —— 连说两句通常意味着后面还有话，
 *   按「未处理」走更安全（少豁免 = 少漏提醒，不是多打扰）。
 *
 * @type {readonly string[]}
 */
export const PURE_ACK_TEXTS = Object.freeze([
    '好', '好的', '好吧', '好嘞', '行', '行吧', '可以', '嗯', '嗯嗯', '哦', '哦哦',
    '啊', '收到', '收到啦', '明白', '明白了', '知道了', '懂了', '了解', '没问题',
    '对', '对的', '是的', '没错', 'ok', 'okay', 'k', 'yes', 'no', 'y', 'n',
    'thanks', 'thank you', '继续', '继续吧', '稍等', '等等', '不急',
    // 常见英文纯应答（整句匹配；空格/标点归一后比较）。
    'got it', 'gotcha', 'i got it', 'sure', 'sure thing', 'alright', 'all right',
    'sounds good', 'looks good', 'looks fine', 'all good', 'fair enough', 'makes sense',
    'continue', 'go ahead', 'go on', 'keep going', 'please continue', 'understood',
    'i see', 'i understand', 'noted', 'cool', 'great', 'nice', 'perfect', 'fine',
    'very good', 'well done', 'roger', 'copy', 'copy that', 'will do', 'yep', 'yeah',
    'yup', 'nope', 'nah', 'thanks a lot', 'thank you very much', 'thx', 'ty',
    'ok thanks', 'okay thanks', 'got it thanks', 'no problem', 'np',
]);

/** 纯应答名单的归一形态（去标点/空白、转小写）——与 isPureAck 对输入做的归一同一口径。 */
const PURE_ACK_NORMALIZED = new Set(PURE_ACK_TEXTS.map((one) => stripPunctuation(one).toLowerCase()));

/**
 * 处理证据 → 账本 `kind` 的映射（施工总纲 §7.2 的 ③④⑤ 三条）。
 *
 * ★ 为什么要把 `accept`（勾里程碑）与 `milestone`（记进展）**分开**：
 *   它们在老账本里是**两种不同的 kind**（§6.1 明确列了），
 *   而且用户的体感也不同（一个是「这条验收过了」，一个是「这一步做完了」）。
 *   施工总纲 §7.2 把它们列成两条，就照着分。
 * ★ 这张表是**唯一真相**：归一（{@link normalizeLedgerDelta}）与判定都用它，
 *   不会再出现「归一认一种 kind、判定认另一种」。
 *
 * @type {Readonly<Record<string, readonly string[]>>}
 */
export const LEDGER_EVIDENCE_KINDS = Object.freeze({
    milestone: Object.freeze(['accept', 'amend']),
    // ★★★ v5（0.5.0）/ P3-1：**progress 证据路不能再只认 `kind='milestone'`** ——
    //   v5 把「记一次进展」（老 goal_item(action:"milestone")）归位到
    //   **goal_note(action:"add")**，账本里落的是 `kind='note'`；老 `kind='milestone'` 不再产生
    //   ⇒ 只写 ['milestone'] 等于这条证据路**永远不亮**（判定被悄悄削弱）。
    //   ★ 两个都留着：老账本里的 `kind='milestone'` 仍要算数（读侧兼容），
    //     新账本的 `kind='note'` 也要算（v5 的进展就是它）。
    // ★ t118：这里是**账本 kind**（不是工具名）—— 改名时被「名字连成串」的判据误伤过，
    //   现已改回；工具名与账本 kind 是两套词表，别混。
    progress: Object.freeze(['milestone', 'note']),
    debt: Object.freeze(['owe', 'settle']),
});

/**
 * 合并提醒里最多列几条（施工总纲 §7.4：「最多列 5 条」）。
 *
 * @type {number}
 */
export const REMINDER_MAX_ITEMS = 5;

/**
 * 同一句原话的**去重窗口**（毫秒）—— 施工总纲 §7.4：「30 分钟内不重复」。
 *
 * ★ 直接复用 `src/capture-seen.js` 的窗口常量（同一个口径、同一族机制，
 *   那边是「捕获提醒的去重」、这边是「未处理消息的去重」，行为完全一样）。
 *
 * @type {number}
 */
export const REMINDER_WINDOW_MS = CAPTURE_SEEN_WINDOW_MS;

/**
 * 提醒后多少轮还没处理就**升级成 queued**（施工总纲 §7.4：「提醒后 3 轮仍未处理」）。
 *
 * ★ 口径：`当前轮次 - 提醒所在轮次 >= 3` ⇒ 升级。
 *
 * @type {number}
 */
export const ESCALATE_TURNS = 3;

/**
 * 同**一个会话**最多提醒几次（船长 2026-12-10 裁定：3 次）。
 *
 * ★ 为什么要有这道闸（t110 实测）：同一句话只提一次是对的，但「用户每轮换说法催、
 *   模型一直不回」时，**每句新话**都会各提一条 —— 实测 4/4 轮都有，越催越多。
 *   船长裁定上限 3 次：够提醒，又不至于把提示通道变成噪音源。
 *
 * ★ 计数口径 = **提醒注入的次数**，不是「提过几句话」：
 *   一次合并提醒里列 5 句也只算 1 次（一次注入 = 一次打扰）。
 *
 * ★ 达到上限之后：不再产提醒，但**超时升级（queued）照旧** ——
 *   这道闸只管「提不提醒」，**不管判定、不管停轮**。
 *
 * @type {number}
 */
export const REMINDER_MAX_TIMES_PER_SESSION = 3;

/**
 * 落盘时**用户原话最多留多少字**（超了截断）。
 *
 * ★ 为什么要留原话：合并提醒里要把「哪句话没处理」列给用户看，没有原话列不出来。
 * ★ 为什么截断：状态文件会一直攒着，一条消息留 300 字足够看清说的是哪件事。
 *
 * @type {number}
 */
export const MAX_QUOTE_CHARS = 300;

/**
 * 「还没处理」的标准说法（提醒与状态记录里都用它）。
 *
 * ★★★ t115（2026-12-10）：**旧文案在说假话** ——
 *   旧句：`这一轮既没有正文回答，也没有成功的工具调用，账本也没有新增。`
 *   它断言「没有成功的工具调用」，但这条**提醒可以在「这一轮已经调过读类工具」的回合里发出**
 *   （t109 实测：有成功的读类调用，提醒照样出）—— 因为待提醒的是**更早那一轮**登记的记录，
 *   本轮的证据不参与它的判定（步骤③ 只判本回合新登记的消息）。
 *   ⇒ 模型/用户读到「这一轮…没有工具调用」就被误导，去找一个根本不存在的事实。
 *
 * ★ 新口径（**与判据逐字对齐**）：只说「这句话发出来那一轮，八条处理证据一条都没命中」，
 *   不再声称**当前**这一轮没有工具调用。
 *   为什么不去改判据（把「只认回答类工具」）：`tool` 这条证据本来就是「任一成功工具」，
 *   收窄成「回答类」需要一套工具分类，而且会让提醒**更多**（读类不再算处理）——
 *   与 t110「噪音太多」的诉求相反。所以口径选 ①：判据不动，只把话说准。
 *
 * @type {string}
 */
export const UNHANDLED_REASON = '这句话还没看到处理动作（判据：正文回答 / 成功工具 / 记进展 / 记欠账 / 派活 / 反问 / 说明不用处理；它发出来那一轮，这几项一条都没命中）。';

/**
 * 算一条用户消息的**指纹**（同原话必同指纹；不含原文）。
 *
 * @param {unknown} text 用户原话。
 * @returns {string} 形如 `m-1a2b3c-12` 的指纹。
 */
export function messageFingerprint(text) {
    return fingerprintText(String(text ?? '').trim(), 'm');
}

/**
 * 这句话是不是**纯应答**（不需要处理，也就不该提醒）。
 *
 * ★ 判据（施工总纲 §7.3）：去标点后 **< 2 字**，或去标点后**命中纯应答白名单**。
 *
 * @param {unknown} text 用户原话。
 * @returns {boolean} 是纯应答返回 true。
 */
export function isPureAck(text) {
    const stripped = stripPunctuation(text).toLowerCase();
    if (stripped.length < 2) return true;
    return PURE_ACK_NORMALIZED.has(stripped);
}

/**
 * 把账本增量归一成**按 kind 的计数**。
 *
 * ★ 接受的输入形状（三种都是「调用方最自然的写法」）：
 *   ① 账本条目数组：`[{kind:'accept'}, …]`；
 *   ② `{kinds:['accept','milestone'], …}`；
 *   ③ `{accepts:1, amends:0, milestones:2, owes:0, settles:0}`。
 * ★ 归一**只数新增**（调用方负责算增量）—— 本模块不读账本（老账本只读，
 *   而且读账本是接线层的活）。
 *
 * @param {any} delta 账本增量。
 * @returns {{counts: {accept: number, amend: number, milestone: number, owe: number, settle: number}}} 计数。
 */
export function normalizeLedgerDelta(delta) {
    // ★★★ v5（0.5.0）/ P3-1：**`note` 必须在这个计数表里** ——
    //   v5 的「记一次进展」落的是 `kind='note'`；表里没有它，归一时就被 `if (key in counts)` 丢掉
    //   ⇒ `LEDGER_EVIDENCE_KINDS.progress` 就算列了 note 也永远数不到（证据路照样死）。
    const counts = { accept: 0, amend: 0, milestone: 0, note: 0, owe: 0, settle: 0 };
    const add = (kind) => {
        const key = String(kind ?? '').trim().toLowerCase();
        if (key in counts) counts[key] += 1;
    };
    if (Array.isArray(delta)) {
        for (const entry of delta) add(entry?.kind);
        return { counts };
    }
    if (delta === null || typeof delta !== 'object') return { counts };
    const entries = Array.isArray(delta.entries) ? delta.entries : null;
    if (entries !== null) {
        for (const entry of entries) add(entry?.kind);
    }
    const kinds = Array.isArray(delta.kinds) ? delta.kinds : null;
    if (kinds !== null) {
        for (const kind of kinds) add(kind);
    }
    const fields = {
        accept: ['accept', 'accepts'],
        amend: ['amend', 'amends'],
        milestone: ['milestone', 'milestones'],
        note: ['note', 'notes'],
        owe: ['owe', 'owes'],
        settle: ['settle', 'settles'],
    };
    for (const [key, names] of Object.entries(fields)) {
        for (const name of names) {
            const value = Number(delta[name]);
            if (Number.isFinite(value) && value > 0) counts[key] += value;
        }
    }
    return { counts };
}

/**
 * 把几种账本 kind 的计数加起来（证据 ③④⑤ 用它，kind 清单来自 {@link LEDGER_EVIDENCE_KINDS}）。
 *
 * @param {Record<string, number>} counts 归一后的计数。
 * @param {readonly string[]} kinds 要加总的 kind 清单。
 * @returns {number} 合计。
 */
function countKinds(counts, kinds) {
    if (!counts || typeof counts !== 'object') return 0;
    const list = Array.isArray(kinds) ? kinds : [];
    let total = 0;
    for (const kind of list) {
        const value = Number(counts[kind]);
        if (Number.isFinite(value) && value > 0) total += value;
    }
    return total;
}

/**
 * 把判定输入**准备**成八条判据都能直接用的形状（工具列表 + 账本计数）。
 *
 * ★ 为什么要有这一步：账本增量归一（{@link normalizeLedgerDelta}）要算一次，
 *   八条判据里 ③④⑤ 三条都要用它 —— 各算一次既浪费又容易出现「三处口径不一样」。
 *
 * @param {any} input 原始输入。
 * @returns {{activity: any, tools: any[], counts: any, pendingQuestions: any}} 准备好的输入。
 */
function prepareEvidenceInput(input = {}) {
    const activity = input.activity ?? null;
    return {
        activity,
        tools: Array.isArray(activity?.tools) ? activity.tools : [],
        counts: normalizeLedgerDelta(input.ledgerDelta).counts,
        pendingQuestions: input.pendingQuestions ?? null,
    };
}

/**
 * 八条处理证据的**逐条判据**（每条返回「成立时的理由」，不成立返回空串）。
 *
 * ★ 为什么要把判据拆成一张表：
 *   ① 施工总纲 §7.2 把八条列成一张表 —— 代码里就该有一张对应的表，**一条不多一条不少**；
 *   ② 拆开之后**每条都能单独测**（「这一条单独成立吗？」），
 *      而不是一个黑盒函数只吐「处理了 / 没处理」。
 *
 * @type {Readonly<Record<string, (input: any) => string>>}
 */
export const HANDLED_EVIDENCE_CHECKS = Object.freeze({
    /** ① 正文回答：本回合出现非空的 assistant 正文，且不是注入消息。 */
    body: (input) => {
        const activity = input.activity;
        if (typeof activity?.bodyFingerprint !== 'string' || activity.bodyFingerprint === '') return '';
        if (activity.bodyInjected === true) return '';
        return '这一轮有非空的正文回答（且不是注入消息）';
    },
    /** ② 任何成功工具：失败的**不算**（失败恰恰是「没干成」）。 */
    tool: (input) => {
        const okTool = input.tools.find((tool) => tool?.ok === true);
        if (okTool === undefined) return '';
        return `这一轮有成功的工具调用（${String(okTool.tool ?? '')}）`;
    },
    /** ③ 里程碑变化：账本新增 accept（勾里程碑）/ amend（改里程碑）。 */
    milestone: (input) => (
        countKinds(input.counts, LEDGER_EVIDENCE_KINDS.milestone) > 0
            ? '账本新增了里程碑变化（accept / amend）'
            : ''
    ),
    /** ④ 记了进展：账本新增 kind=milestone。 */
    progress: (input) => (
        countKinds(input.counts, LEDGER_EVIDENCE_KINDS.progress) > 0
            ? '账本新增了进展记录（kind=milestone）'
            : ''
    ),
    /** ⑤ 记了欠账：账本新增 kind=owe / kind=settle。 */
    debt: (input) => (
        countKinds(input.counts, LEDGER_EVIDENCE_KINDS.debt) > 0
            ? '账本新增了欠账记录（kind=owe / settle）'
            : ''
    ),
    /** ⑥ 派活给子代理 / 团队。 */
    dispatch: (input) => {
        const dispatched = input.tools.find((tool) => tool?.dispatched === true);
        if (dispatched === undefined) return '';
        return `这一轮派了活给子代理或团队（${String(dispatched.tool ?? '')}）`;
    },
    /** ⑦ 反问并挂起：调了提问类工具，且待答清单里有挂起项。 */
    question: (input) => {
        const asked = input.tools.find((tool) => tool?.ok !== false && isQuestionTool(tool?.tool));
        if (asked === undefined) return '';
        // ★ 降级口径：**待答清单没注入**（null / undefined）⇒ 只要提问工具本身没失败，就算「反问并挂起」。
        //   为什么要有这一档：判据要求「问题进待答清单」（施工总纲 §7.2），
        //   但接线层万一没把清单注入进来，这条证据就**永远判不出来** ——
        //   后果是「模型明明反问了，却被判成没处理」⇒ 每问一次就多一条误报提醒。
        //   ⇒ 拿不到清单时按「提问即挂起」处理（宁可少提醒，不制造误报）。
        //   清单**注入了**（数组）时仍严格要求非空 —— 那是真知道「没挂起来」。
        if (input.pendingQuestions === null || input.pendingQuestions === undefined) {
            return '这一轮调用了提问工具（待答清单未注入，按「反问即挂起」处理）';
        }
        if (!Array.isArray(input.pendingQuestions) || input.pendingQuestions.length === 0) return '';
        return '这一轮反问并把问题挂起了（待答清单非空）';
    },
    /** ⑧ 明确无需处理：模型一句话说明「这句是信息类，不需要改目标」。 */
    no_action_needed: (input) => (
        input.activity?.bodyNoAction === true ? '模型明确说明了「这句不需要处理」' : ''
    ),
});

/**
 * 单独判**一条**处理证据成立没有（给单测与调试用）。
 *
 * @param {string} kind 证据键（见 {@link HANDLED_EVIDENCE_KINDS}）。
 * @param {{activity?: any, ledgerDelta?: any, pendingQuestions?: any}} [input] 判定输入。
 * @returns {boolean} 成立返回 true。
 */
export function checkHandlingEvidence(kind, input = {}) {
    const check = HANDLED_EVIDENCE_CHECKS[String(kind ?? '')];
    if (typeof check !== 'function') return false;
    try {
        return check(prepareEvidenceInput(input)) !== '';
    } catch {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
        return false; // ★ 判据自己坏了 → 当作不成立（宁可多提醒，不漏提醒）
    }
}

/**
 * 判「这一回合有没有被处理过」，并给出**具体是哪一条证据**。
 *
 * ★ 施工总纲 §7.2 的核心：「**任一条成立即 handled**」。
 *   这里的实现是**八条各判一遍、命中即算**；返回的 `evidence` 是命中的**第一条**
 *   （表格顺序），`evidences` 是**全部**命中的（一条消息可能同时满足好几条，
 *   比如「派了活」也「调了工具」—— 都要如实报出来，不能只报一条）。
 * ★ 全部**确定性**：不调模型、不看语义。
 *
 * @param {{activity?: any, ledgerDelta?: any, pendingQuestions?: any}} [input] 判定输入。
 * @param {any} [input.activity] `src/activity.js` 的回合活动对象。
 * @param {any} [input.ledgerDelta] 账本增量（见 {@link normalizeLedgerDelta}）。
 * @param {any} [input.pendingQuestions] 待答清单（**数组**；反问证据要求它非空）。
 * @returns {{handled: boolean, evidence: string, reason: string, evidences: string[]}} 判定结果。
 */
export function evaluateHandlingEvidence({ activity = null, ledgerDelta = null, pendingQuestions = null } = {}) {
    const prepared = prepareEvidenceInput({ activity, ledgerDelta, pendingQuestions });
    const evidences = [];
    let evidence = '';
    let reason = '';
    for (const kind of HANDLED_EVIDENCE_KINDS) {
        const check = HANDLED_EVIDENCE_CHECKS[kind];
        const text = typeof check === 'function' ? check(prepared) : '';
        if (text === '') continue;
        evidences.push(kind);
        if (evidence === '') {
            evidence = kind;
            reason = text;
        }
    }
    if (evidence === '') {
        return { handled: false, evidence: '', reason: UNHANDLED_REASON, evidences };
    }
    return { handled: true, evidence, reason, evidences };
}

/**
 * 给一条消息定状态（施工总纲 §7.1 的状态机）。
 *
 * ★ 判据：
 *   ① **纯应答** → `no_action`（豁免，不提醒）；
 *   ② **没命中任何处理证据** → `received`（还欠着）；
 *   ③ 命中的证据是「派活」**且**还有在跑的团队任务 → `deferred`（等外部依赖，不是没处理）；
 *   ④ 其余 → `handled`。
 *
 * @param {{evidence?: any, pureAck?: boolean, pendingTasks?: any}} input 判定输入。
 * @returns {string} 状态名（{@link MESSAGE_STATES} 之一）。
 */
export function classifyMessageState({ evidence = null, pureAck = false, pendingTasks = null } = {}) {
    if (pureAck === true) return 'no_action';
    if (evidence?.handled !== true) return 'received';
    if (evidence.evidence === 'dispatch' && Array.isArray(pendingTasks) && pendingTasks.length > 0) {
        return 'deferred';
    }
    return 'handled';
}

/**
 * 拼一条**合并提醒**的文案（施工总纲 §7.4）。
 *
 * ★ 文案要求（施工总纲 §7.4 引用了用户的老要求）：
 *   「判完之后用一句大白话说清这句话你按什么处理了」——
 *   所以每条都带上**为什么判它没处理**，而不是光甩一句「你没处理」。
 *
 * @param {Array<{quote?: string, reason?: string}>} items 要列出来的消息（最多 5 条）。
 * @param {number} [extra] 没列出来的条数（超出部分只给计数）。
 * @returns {string} 提醒文案。
 */
export function buildReminderText(items = [], extra = 0) {
    const list = Array.isArray(items) ? items : [];
    const overflow = Number.isFinite(Number(extra)) && Number(extra) > 0 ? Math.floor(Number(extra)) : 0;
    const total = list.length + overflow;
    const lines = [`【未处理的消息】这一轮有 ${total} 句话还没看到处理动作：`];
    list.forEach((item, index) => {
        const quote = String(item?.quote ?? '').trim();
        const reason = String(item?.reason ?? '').trim();
        lines.push(`${index + 1}. 「${quote}」${reason === '' ? '' : `—— ${reason}`}`);
    });
    if (overflow > 0) {
        lines.push(`（另有 ${overflow} 句同类未处理，未逐条列出。）`);
    }
    lines.push('正文回答 / 动手 / 记一笔 / 派活 / 反问 / 说明不用处理 —— 做到任一项就不再提醒。');
    return lines.join('\n');
}

/**
 * 把会话 id 变成一个**安全的文件名**（不许穿越目录）。
 *
 * ★ 为什么要防穿越：会话 id 来自宿主，是外部输入；
 *   直接拼进路径会出现 `../../` 这种形状 —— 状态文件写到哪里就由外部决定了。
 *   口径：只保留 `[A-Za-z0-9._-]`，其余换成 `_`；空串换成 `unknown`。
 *
 * @param {unknown} sessionId 会话 id。
 * @returns {string} 安全文件名（不含路径分隔符）。
 */
export function safeSessionFileName(sessionId) {
    const raw = String(sessionId ?? '').trim();
    if (raw === '') return 'unknown';
    const cleaned = raw.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '_');
    return cleaned === '' ? 'unknown' : cleaned.slice(0, 180);
}

/**
 * 算出门槛下的**状态文件路径**（全部落在 `sentinel/` 下面，绝不碰老账本目录）。
 *
 * @param {string} stateDir 插件状态目录（`~/.dsh/storages/dsh-goal-contract`）。
 * @returns {{root: string, enabled: boolean, messagesDir: string, seenFile: string, messagesFile: (sessionId: string) => string}} 路径集合。
 */
export function sentinelStatePaths(stateDir = '') {
    const base = String(stateDir ?? '').trim();
    const enabled = base !== '';
    const root = enabled ? path.join(base, SENTINEL_DIR_NAME) : '';
    return {
        root,
        enabled,
        messagesDir: enabled ? path.join(root, 'messages') : '',
        seenFile: enabled ? path.join(root, 'seen.json') : '',
        messagesFile: (sessionId) => (enabled
            ? path.join(root, 'messages', `${safeSessionFileName(sessionId)}.jsonl`)
            : ''),
    };
}

/**
 * ★★★ t87/t93：消息状态文件的**唯一写入口** = `src/state-route.js` 的 `appendBoundedLine`
 *   （异步追加 + 单文件 10MB × 保留 3 份轮转）。
 *
 * ★★ **查证结论（为什么它必须封顶）**：
 *   这个文件是「**每会话**追加的 JSONL」：一条用户消息典型写 **3 行**
 *   （登记 + 状态 + 提醒标记），最多 5~6 行；每行 ≈ 1.1KB
 *   （300 字原话是 UTF-8 三字节字 ⇒ 光原话就 ~900 字节）⇒
 *   **1 万条用户消息 ≈ 11~15MB**（单会话文件）；
 *   改动前这个文件**没有上限、只增不减**（同步 appendFileSync）⇒ 磁盘会涨 ⇒ 必须封顶。
 *
 * ★ 为什么用**动态** import：**静态 import 会成环**；
 *   本仓当前不崩是因为环的回边绑定（`appendBoundedLine`）只在**函数体**里用，
 *   一旦有人在模块顶层用它就会 TDZ 崩。
 *   动态 import 的收益是「**断开环 + 把加载失败降级成一次写失败**」。
 *
 * ★ **轮转不会打乱去重语义（同一实例内）**：
 *   · 写入口是「先判大小 → 超了先轮转 → 再追加」⇒ **刚写的那条永远不会被丢掉**
 *     （轮转只丢最老的记录）。
 *   · 跨回合的 30 分钟去重表在**另一个文件**（`seen.json`，整份重写 + 原子改名）⇒ 不受轮转影响。
 *   · 「同回合同原话不重复登记」靠的是内存 cache + 本回合刚写的那条 ⇒ 轮转丢最老的记录不影响它。
 *   ★ **跨重启的语义**：被轮转掉的老记录**不再参与同回合去重**（10MB 才触发，可接受）。
 *
 * @type {Promise<any>|null} state-route.js 的模块（懒加载；**加载失败就置回 null**，下次重新 import）。
 */
let boundedLogModulePromise = null;

/**
 * 写入口加载失败**只报第一次**的闸（别每回合刷屏；加载成功后复位）。
 * @type {boolean}
 */
let boundedLogModuleWarned = false;

/**
 * 生产路径的写入口加载器（固定同一个函数 —— 缓存按它分格）。
 * @returns {Promise<any>} state-route.js 的模块。
 */
const defaultLogModuleLoader = () => import('./state-route.js');

/**
 * 加载写入口模块（**缓存为空才加载**；落定后清掉 ⇒ 失败的那次不会被缓存住）。
 *
 * @param {() => Promise<any>} loader 加载器。
 * @returns {Promise<any>} 模块 promise。
 */
function loadLogModuleOnce(loader) {
    if (boundedLogModulePromise !== null) return boundedLogModulePromise;
    const promise = loader();
    boundedLogModulePromise = promise;
    void promise.then(
        () => { if (boundedLogModulePromise === promise) boundedLogModulePromise = null; },
        () => { if (boundedLogModulePromise === promise) boundedLogModulePromise = null; },
    );
    return promise;
}

/**
 * 往**有上限**的消息状态文件里追加一行（写失败静默、不抛、不连累判定）。
 *
 * ★★ t93 F1：写入口模块**加载失败**时（不是写失败）——
 *   ① warn 一句（说清「这行跳过、下一次会重试」；**只报第一次**，加载成功后复位）；
 *   ② 把缓存的 promise **置回 null** ⇒ 下一次调用会重新 import（能重试，不是永久半死）。
 *   以前这两样都没有 ⇒ 整个进程的消息状态落盘**永久失效且零痕迹**（一个 warn 都看不到）。
 *
 * @param {string} file 目标文件。
 * @param {string} text 一行内容（**不含**换行 —— 写入口自己补）。
 * @param {{logger?: any, loadModule?: (() => Promise<any>)|null}} [options]
 *   logger —— warn 用（不给就只静默）；loadModule —— **只给测试用**（模拟加载失败）。
 * @returns {Promise<boolean>} 是否写成功（失败给 false，绝不抛）。
 */
async function appendBoundedMessageLine(file, text, { logger = null, loadModule = null } = {}) {
    try {
        const loader = typeof loadModule === 'function' ? loadModule : defaultLogModuleLoader;
        const mod = await loadLogModuleOnce(loader);
        // ★ 加载回来了 ⇒ 允许下一次失败再 warn 一次（一直只报第一次就成哑巴了）。
        boundedLogModuleWarned = false;
        if (mod.appendBoundedLine(file, text) !== true) return false;
        // ★ 等它落盘：调用方要「写完立刻读」时，先 await `flushMessages()`。
        await mod.flushBoundedAppends();
        return true;
    } catch (error) {
     // degrade: ★★ 加载失败：**缓存置回 null**（下次调用重新 import ⇒ 能重试）+ warn 一句。
        // ★★ 加载失败：**缓存置回 null**（下次调用重新 import ⇒ 能重试）+ warn 一句。
        boundedLogModulePromise = null;
        if (!boundedLogModuleWarned) {
            boundedLogModuleWarned = true;
            try {
                logger?.warn?.(
                    '[sentinel] 消息状态写入口加载失败（这一行跳过；下一次调用会重试）：'
                    + String(error?.message ?? error),
                );
            } catch {
     // degrade: logger 自己坏了也不能让回合崩掉。
                // logger 自己坏了也不能让回合崩掉。
            }
        }
        return false;
    }
}

/**
 * 每个会话在内存里最多留多少条状态记录（t93 F2）。
 *
 * ★ 为什么要有上限：内存里的记录**不受文件封顶约束** —— 文件 10MB 封顶了，
 *   内存却会随会话长度一直涨 ⇒ 长会话的内存占用与会话长度成正比。
 * ★ 淘汰只从**最老**的开始，且**本回合刚写进去的那条永远不被淘汰**
 *   （写的时候把它挪到 Map 的末尾 ⇒ 它就是最新的一条）。
 */
export const MAX_CACHED_RECORDS_PER_SESSION = 1000;

/**
 * 淘汰内存里最老的记录（t93 F2）。
 *
 * @param {Map<string, object>} map 会话的记录表。
 * @returns {void}
 */
function trimCachedRecords(map) {
    try {
        while (map.size > MAX_CACHED_RECORDS_PER_SESSION) {
            const oldest = map.keys().next();
            if (oldest.done === true) break;
            map.delete(oldest.value);
        }
    } catch {
     // degrade: 淘汰失败不影响判定。
        // 淘汰失败不影响判定。
    }
}

/**
 * 造一个**消息状态仓库**（判定 + 自己的状态目录）。
 *
 * ★ 依赖注入（detect-runtime 侧只需要给这几样）：
 *   · `stateDir` —— 插件状态目录；**不给就是纯内存**（不落盘，只 warn 一次）。
 *   · `logger` —— 写失败时用它 `warn` 一句（不给就用 `console`）。
 *   · `now` —— 时钟（测试里用来固定时间）。
 *   · `maxQuoteChars` —— 落盘时原话最多留多少字。
 *
 * ★ 主入口是 {@link MessageStateStore#settleTurn}：
 *   一次调用 = 「本回合收到的话」+「本回合干了啥」⇒ 「处理了没有」+「要不要提醒」。
 *
 * @param {{stateDir?: string, logger?: any, now?: () => number, maxQuoteChars?: number}} [options] 配置。
 * @returns {object} 消息状态仓库。
 */
export function createMessageStateStore({
    stateDir = '',
    logger = console,
    now = Date.now,
    maxQuoteChars = MAX_QUOTE_CHARS,
    logModuleLoader = null,
} = {}) {
    const clock = typeof now === 'function' ? now : Date.now;
    const paths = sentinelStatePaths(stateDir);
    const quoteLimit = Number.isFinite(Number(maxQuoteChars)) && Number(maxQuoteChars) > 0
        ? Math.floor(Number(maxQuoteChars))
        : MAX_QUOTE_CHARS;
    /** 会话 id → (记录 id → 记录)。 */
    const cache = new Map();
    /** 去重表：指纹 → 上次提醒时刻。 */
    let seen = new Map();
    let warnedNoStateDir = false;
    /**
     * 最近一次消息状态追加的**落地 promise**（t87 的显式 flush 暴露点用）。
     *
     * ★ 「被接受」≠「已落盘」—— 写入口是异步的（还要排队 + 可能轮转）。
     *   谁要「写完立刻读同一个文件」（跨进程读、离线回放、测试），
     *   先 `await store.flushMessages()`。
     *
     * @type {Promise<unknown>}
     */
    let pendingAppend = Promise.resolve();

    /**
     * 记一条 warn（**只 warn，不抛**）。
     *
     * @param {string} text 说明文字。
     * @returns {void}
     */
    const warn = (text) => {
        try {
            logger?.warn?.(`[sentinel] ${text}`);
        } catch {
     // degrade: logger 自己坏了也不能让回合崩掉
            // logger 自己坏了也不能让回合崩掉
        }
    };

    /**
     * 读这个会话的消息状态（**读不出来按空处理**）。
     *
     * @param {string} sessionId 会话 id。
     * @returns {Map<string, object>} 记录表（记录 id → 记录）。
     */
    const loadRecords = (sessionId) => {
        const id = String(sessionId ?? '');
        const cached = cache.get(id);
        if (cached !== undefined) return cached;
        const map = new Map();
        if (paths.enabled) {
            try {
                const text = fs.readFileSync(paths.messagesFile(id), 'utf8');
                for (const line of text.split('\n')) {
                    const trimmed = line.trim();
                    if (trimmed === '') continue;
                    let parsed;
                    try {
                        parsed = JSON.parse(trimmed);
                    } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                        continue; // ★ 坏行跳过：追加写的末行可能不完整
                    }
                    if (parsed === null || typeof parsed !== 'object') continue;
                    const recordId = String(parsed.id ?? '');
                    if (recordId === '') continue;
                    map.set(recordId, { ...parsed });
                }
                // ★ t93 F2：从盘上读回来的也要封顶（读进来的那些同样不能无限堆积）。
                trimCachedRecords(map);
            } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                if (error?.code !== 'ENOENT') {
                    warn(`消息状态读不出来（按空处理）: ${error?.message ?? error}`);
                }
            }
        }
        cache.set(id, map);
        return map;
    };

    /**
     * 追加一条状态记录（**写失败只 warn**）。
     *
     * ★★★ t87：改走**唯一封顶写入口**（`appendBoundedLine`：异步 + 单文件 10MB × 保留 3 份轮转）
     *   —— 以前这里是**同步无上限追加**（每会话一个 JSONL，只增不减 ⇒ 会长到把磁盘写满）。
     *   ★ 「被接受」≠「已落盘」：要确认落盘就 `await store.flushMessages()`。
     *
     * @param {object} record 记录（整条快照）。
     * @returns {boolean} 这一行有没有被接受（落盘是异步的）。
     */
    const append = (record) => {
        const map = loadRecords(String(record?.sessionId ?? ''));
        const key = String(record.id);
        // ★ t93 F2：写过的记录挪到 Map 末尾 ⇒ 它是「最新的一条」⇒ 淘汰最老的时碰不到它。
        map.delete(key);
        map.set(key, { ...record });
        trimCachedRecords(map);
        if (!paths.enabled) {
            if (!warnedNoStateDir) {
                warnedNoStateDir = true;
                warn('没给 stateDir —— 消息状态只留在内存里（不落盘）');
            }
            return false;
        }
        try {
            fs.mkdirSync(paths.messagesDir, { recursive: true });
            // ★ t87：唯一封顶写入口（异步）。轮转只丢最老的记录 ⇒ 刚写的这条不会被丢掉。
            pendingAppend = appendBoundedMessageLine(
                paths.messagesFile(record.sessionId),
                JSON.stringify(record),
                { logger, loadModule: logModuleLoader },
            );
            return true;
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
            warn(`消息状态写不进去（按内存态处理）: ${error?.message ?? error}`);
            return false;
        }
    };

    /**
     * 读去重表（**每次都重新读盘** —— 跨进程/跨实例仍然生效；读失败保留内存副本**）。
     *
     * @returns {Map<string, number>} 指纹 → 上次提醒时刻。
     */
    const loadSeen = () => {
        if (!paths.enabled) return seen;
        try {
            const text = fs.readFileSync(paths.seenFile, 'utf8');
            const fromDisk = deserializeSeen(text);
            // 合并：同一指纹取**更晚**的那个时刻（内存里刚写的不能被磁盘上的旧值盖掉）。
            for (const [fingerprint, at] of fromDisk) {
                const previous = seen.get(fingerprint);
                if (previous === undefined || at > previous) seen.set(fingerprint, at);
            }
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            if (error?.code !== 'ENOENT') {
                warn(`去重表读不出来（按内存态处理）: ${error?.message ?? error}`);
            }
        }
        return seen;
    };

    /**
     * 写去重表（**写失败只 warn**；先写临时文件再改名，改名不行就退回直写）。
     *
     * @param {Map<string, number>} next 新的去重表。
     * @returns {boolean} 写成功了返回 true。
     */
    const saveSeen = (next) => {
        if (!paths.enabled) {
            seen = next;
            return false;
        }
        const payload = serializeSeen(next);
        try {
            fs.mkdirSync(paths.root, { recursive: true });
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
            warn(`状态目录建不出来（去重表只留内存）: ${error?.message ?? error}`);
            seen = next;
            return false;
        }
        const temporary = `${paths.seenFile}.tmp`;
        try {
            fs.writeFileSync(temporary, payload, 'utf8');
            fs.renameSync(temporary, paths.seenFile);
            seen = next;
            return true;
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
            try {
                fs.unlinkSync(temporary);
            } catch {
     // degrade: 临时文件删不掉不算事
                // 临时文件删不掉不算事
            }
            // 退回直写（Windows 上 rename 到已存在的文件偶尔会失败）。
            try {
                fs.writeFileSync(paths.seenFile, payload, 'utf8');
                seen = next;
                return true;
            } catch (directError) {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
                warn(`去重表写不进去（按内存态处理）: ${directError?.message ?? directError}`);
                return false;
            }
        }
    };

    /**
     * 造一条新记录。
     *
     * @param {string} sessionId 会话 id。
     * @param {string} quote 原话（已截断）。
     * @param {string} fingerprint 指纹。
     * @param {number} turnNo 轮次。
     * @param {number} at 时刻。
     * @param {number} seq 同指纹的第几条。
     * @returns {object} 记录。
     */
    const newRecord = (sessionId, quote, fingerprint, turnNo, at, seq) => ({
        v: 1,
        id: `${fingerprint}-${at}-${seq}`,
        sessionId,
        at,
        turnNo,
        state: 'received',
        evidence: '',
        reason: '',
        fingerprint,
        quote,
        remindedAtTurn: 0,
        remindedAt: 0,
        escalatedAt: 0,
    });

    /**
     * 登记一条**用户消息**（同一条未处理的原话不重复登记）。
     *
     * ★ 为什么要去重：`agent/pre-step` 的上下文里同一条用户消息会出现多次
     *   （一个回合里的每个模型步都能看到它）；不去重就会把一条消息记成 N 条，
     *   提醒里也会列 N 遍。
     * ★★ 但**跨回合要算新的一条**：用户隔半小时又说了一遍同样的话，
     *   那是**新的一次交代**（30 分钟窗口过了就该重新提醒）。
     *   去重的粒度是「同一回合 + 同一原话」，不是「同一原话永远一条」。
     *
     * @param {{sessionId?: string, quote?: string, turnNo?: number, at?: number}} input 输入。
     * @returns {object|null} 记录；会话 id 或原话为空返回 null。
     */
    const receiveRecord = ({ sessionId = '', quote = '', turnNo = 0, at = 0 } = {}) => {
        try {
            const id = String(sessionId ?? '').trim();
            const text = String(quote ?? '').trim();
            if (id === '' || text === '') return null;
            if (isInjectedText(text)) return null; // ★ 注入消息不是「用户发话」
            const fingerprint = messageFingerprint(text);
            const map = loadRecords(id);
            const turn = Number.isFinite(Number(turnNo)) ? Number(turnNo) : 0;
            for (const record of map.values()) {
                if (record.fingerprint !== fingerprint) continue;
                if (record.state !== 'received') continue;
                if (Number(record.turnNo) !== turn) continue;
                return record;
            }
            let seq = 0;
            for (const record of map.values()) {
                if (record.fingerprint === fingerprint) seq += 1;
            }
            const stamp = Number.isFinite(Number(at)) && Number(at) !== 0 ? Number(at) : clock();
            const record = newRecord(
                id,
                text.slice(0, quoteLimit),
                fingerprint,
                turn,
                stamp,
                seq,
            );
            append(record);
            return record;
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
            warn(`登记用户消息失败（不影响判定）: ${error?.message ?? error}`);
            return null;
        }
    };

    /**
     * 更新一条记录的状态（**写失败只 warn**）。
     *
     * @param {{sessionId?: string, recordId?: string, state?: string, evidence?: string, reason?: string, turnNo?: number, at?: number, escalatedAt?: number}} input 输入。
     * @returns {object|null} 更新后的记录；找不到返回 null。
     */
    const resolveRecord = ({
        sessionId = '',
        recordId = '',
        state = 'received',
        evidence = '',
        reason = '',
        turnNo = 0,
        at = 0,
        escalatedAt = 0,
    } = {}) => {
        try {
            const id = String(sessionId ?? '').trim();
            const key = String(recordId ?? '').trim();
            if (id === '' || key === '') return null;
            const map = loadRecords(id);
            const current = map.get(key);
            if (current === undefined) return null;
            const stamp = Number.isFinite(Number(at)) && Number(at) !== 0 ? Number(at) : clock();
            const next = {
                ...current,
                state: String(state ?? 'received'),
                evidence: String(evidence ?? ''),
                reason: String(reason ?? ''),
                turnNo: Number.isFinite(Number(turnNo)) ? Number(turnNo) : current.turnNo,
                at: stamp,
                escalatedAt: Number.isFinite(Number(escalatedAt)) ? Number(escalatedAt) : (current.escalatedAt ?? 0),
            };
            append(next);
            return next;
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
            warn(`更新消息状态失败（不影响判定）: ${error?.message ?? error}`);
            return null;
        }
    };

    /**
     * 标记一条记录**已经提醒过**（状态不变，只记提醒轮次与时刻）。
     *
     * @param {{sessionId?: string, recordId?: string, turnNo?: number, at?: number}} input 输入。
     * @returns {object|null} 更新后的记录。
     */
    const markRemindedRecord = ({ sessionId = '', recordId = '', turnNo = 0, at = 0 } = {}) => {
        try {
            const id = String(sessionId ?? '').trim();
            const key = String(recordId ?? '').trim();
            if (id === '' || key === '') return null;
            const map = loadRecords(id);
            const current = map.get(key);
            if (current === undefined) return null;
            const stamp = Number.isFinite(Number(at)) && Number(at) !== 0 ? Number(at) : clock();
            const next = {
                ...current,
                remindedAtTurn: Number.isFinite(Number(turnNo)) ? Number(turnNo) : 0,
                remindedAt: stamp,
            };
            append(next);
            return next;
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
            warn(`标记已提醒失败（不影响判定）: ${error?.message ?? error}`);
            return null;
        }
    };

    /**
     * 取这个会话的全部状态记录（**按登记顺序**）。
     *
     * @param {string} sessionId 会话 id。
     * @returns {object[]} 记录列表。
     */
    const listRecordsOf = (sessionId) => {
        try {
            const map = loadRecords(String(sessionId ?? ''));
            return [...map.values()];
        } catch {
     // degrade: 读不到 ⇒ 这一格退成空数组（降级）
            return [];
        }
    };

    /**
     * 取一条状态记录。
     *
     * @param {string} sessionId 会话 id。
     * @param {string} recordId 记录 id。
     * @returns {object|null} 记录；没有返回 null。
     */
    const getRecordOf = (sessionId, recordId) => {
        try {
            const map = loadRecords(String(sessionId ?? ''));
            return map.get(String(recordId ?? '')) ?? null;
        } catch {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
            return null;
        }
    };

    return {
        /** 状态文件路径（给日志/诊断看）。 */
        paths,

        /**
         * **显式 flush 暴露点**（t87）：等这一轮写的消息状态行真正落盘。
         *
         * ★ 「被接受」≠「已落盘」：写入口是**异步**的（appendBoundedLine：异步追加 +
         *   单文件 10MB × 保留 3 份轮转）。凡是「写完马上读同一个文件」的地方
         *   （换进程/换实例再读、离线回放、测试断言）都要先 await 这一句，
         *   否则读到的是 0 行。
         *
         * @returns {Promise<void>}
         */
        async flushMessages() {
            try {
                await pendingAppend;
            } catch {
     // degrade: 写失败静默（消息状态不许连累判定）。
                // 写失败静默（消息状态不许连累判定）。
            }
        },

        /**
         * 登记一条**用户消息**（同一条未处理的原话不重复登记）。
         *
         * @param {{sessionId?: string, quote?: string, turnNo?: number, at?: number}} input 输入。
         * @returns {object|null} 记录；会话 id 或原话为空返回 null。
         */
        receive(input) {
            return receiveRecord(input);
        },

        /**
         * 更新一条记录的状态（**写失败只 warn**）。
         *
         * @param {{sessionId?: string, recordId?: string, state?: string, evidence?: string, reason?: string, turnNo?: number, at?: number, escalatedAt?: number}} input 输入。
         * @returns {object|null} 更新后的记录；找不到返回 null。
         */
        resolve(input) {
            return resolveRecord(input);
        },

        /**
         * 标记一条记录**已经提醒过**（状态不变，只记提醒轮次与时刻）。
         *
         * @param {{sessionId?: string, recordId?: string, turnNo?: number, at?: number}} input 输入。
         * @returns {object|null} 更新后的记录。
         */
        markReminded(input) {
            return markRemindedRecord(input);
        },

        /**
         * 取这个会话的全部状态记录（**按登记顺序**）。
         *
         * @param {string} sessionId 会话 id。
         * @returns {object[]} 记录列表。
         */
        listRecords(sessionId) {
            return listRecordsOf(sessionId);
        },

        /**
         * 取一条状态记录。
         *
         * @param {string} sessionId 会话 id。
         * @param {string} recordId 记录 id。
         * @returns {object|null} 记录；没有返回 null。
         */
        getRecord(sessionId, recordId) {
            return getRecordOf(sessionId, recordId);
        },

        /** 读去重表（给测试/诊断看）。 */
        loadSeen,

        /** 写去重表（给测试/诊断看）。 */
        saveSeen,

        /**
         * **主入口**：结算一个回合。
         *
         * ★ 做五件事（顺序固定）：
         *   ① 登记本回合收到的用户消息；
         *   ② 判本回合的处理证据（八条任一成立即 handled）；
         *   ③ 给本回合登记的消息定状态（handled / no_action / 还欠着）；
         *   ④ **续作证据**：提醒过、还没处理的消息，如果后面出现了一个
         *      **没有新用户消息**、却有处理动作的回合 ⇒ 记为 handled（不再升级成 queued）；
         *   ⑤ 升级超时的消息（提醒后 3 轮仍未处理 → queued），
         *      然后挑出要提醒的，**合并成一条**（最多列 5 条）。
         *
         * @param {{sessionId?: string, turnNo?: number, at?: number, quotes?: any[], activity?: any, ledgerDelta?: any, pendingQuestions?: any, pendingTasks?: any}} input 输入（见文件头的「接线契约」）。
         * @returns {{handled: object[], noAction: object[], continued: object[], reminder: {text: string, items: object[], extra: number}|null, escalated: object[]}} 结算结果。
         */
        settleTurn({
            sessionId = '',
            turnNo = 0,
            at = 0,
            quotes = [],
            activity = null,
            ledgerDelta = null,
            pendingQuestions = null,
            pendingTasks = null,
        } = {}) {
            const id = String(sessionId ?? '').trim();
            const empty = { handled: [], noAction: [], continued: [], reminder: null, escalated: [] };
            if (id === '') return empty;
            try {
                const stamp = Number.isFinite(Number(at)) && Number(at) !== 0 ? Number(at) : clock();
                const turn = Number.isFinite(Number(turnNo)) ? Number(turnNo) : 0;

                // ① 登记本回合收到的用户消息。
                //   ★ 先记下**本回合之前**已有的记录 id —— 用来分清
                //   「本回合新登记的」与「沿用旧记录的」，续作证据（④）要用。
                const before = new Set(listRecordsOf(id).map((record) => String(record.id)));
                const received = [];
                const list = Array.isArray(quotes) ? quotes : [];
                for (const item of list) {
                    const quote = typeof item === 'string' ? item : String(item?.quote ?? '');
                    if (quote.trim() === '') continue;
                    const record = receiveRecord({ sessionId: id, quote, turnNo: turn, at: stamp });
                    if (record !== null) received.push(record);
                }
                const freshHere = received.filter((record) => !before.has(String(record.id)));

                // ② 判本回合的处理证据。
                const evidence = evaluateHandlingEvidence({ activity, ledgerDelta, pendingQuestions });

                // ③ 给本回合登记的消息定状态。
                const handled = [];
                const noAction = [];
                for (const record of received) {
                    // 只判「本回合新登记的」；更早回合的消息由续作证据（④）与超时升级（⑤）管。
                    if (record.turnNo !== turn) continue;
                    const pureAck = isPureAck(record.quote);
                    const state = classifyMessageState({ evidence, pureAck, pendingTasks });
                    if (state === 'handled' || state === 'deferred') {
                        const updated = resolveRecord({
                            sessionId: id,
                            recordId: record.id,
                            state,
                            evidence: evidence.evidence,
                            reason: evidence.reason,
                            turnNo: turn,
                            at: stamp,
                        });
                        handled.push(updated ?? record);
                        continue;
                    }
                    if (state === 'no_action') {
                        const updated = resolveRecord({
                            sessionId: id,
                            recordId: record.id,
                            state: 'no_action',
                            evidence: 'pure_ack',
                            reason: '纯应答（去标点后不足 2 字，或属于「好 / 嗯 / 行 / 继续」这类）—— 不需要处理',
                            turnNo: turn,
                            at: stamp,
                        });
                        noAction.push(updated ?? record);
                    }
                }

                // ④ 续作证据：提醒过、还没处理的消息，后面若出现一个
                //   **没有新用户消息**、却有处理动作的回合 ⇒ 记为 handled。
                //   ★★ 为什么要有这一条（这是老口径最大的误报来源）：
                //   施工总纲 §7.2 的证据全是「**本回合**」口径 ——
                //   模型在**下一个回合**把那句话干了，本回合判不出来。
                //   若不补这一条，那条消息在提醒后 3 轮就会**误升级成 queued（未完结）**，
                //   而用户明明看到模型已经动手了 —— 这正是总纲 §3 要消灭的那类误报。
                //   ★ 为什么限定「**没有新用户消息**的回合（或新消息与旧消息是同一句）」：
                //   有**别的**新消息的回合，处理动作是冲着**那条新消息**去的，不能算到旧消息头上；
                //   没有新消息（或新消息与旧消息**同一句**）的回合，模型还在干**同一件事** ——
                //   那就是旧消息的处理动作。
                //   ★ 只动「**提醒过**」的消息：没提醒过的消息我们还没催过它，
                //   不该在没有直接证据时替它销案（它还会正常进入合并提醒）。
                const continued = [];
                if (evidence.handled === true) {
                    for (const record of listRecordsOf(id)) {
                        if (record.state !== 'received') continue;
                        if (!Number.isFinite(Number(record.remindedAtTurn)) || Number(record.remindedAtTurn) <= 0) continue;
                        if (Number(record.turnNo) >= turn) continue;
                        // 本回合的新消息是不是「同一句」？是 ⇒ 这一轮就是在干它。
                        const sameRequest = freshHere.length === 0
                            || freshHere.every((one) => String(one.fingerprint) === String(record.fingerprint));
                        if (!sameRequest) continue;
                        const updated = resolveRecord({
                            sessionId: id,
                            recordId: record.id,
                            state: 'handled',
                            evidence: evidence.evidence,
                            reason: `提醒后第 ${turn - Number(record.remindedAtTurn)} 轮，模型在同一件事上继续动手了（${evidence.reason}）`,
                            turnNo: turn,
                            at: stamp,
                        });
                        if (updated !== null) continued.push(updated);
                    }
                }

                // ⑤ 超时升级：提醒后 3 轮仍未处理 → queued（不再重复吵）。
                const escalated = [];
                for (const record of listRecordsOf(id)) {
                    if (record.state !== 'received') continue;
                    if (!Number.isFinite(Number(record.remindedAtTurn)) || Number(record.remindedAtTurn) <= 0) continue;
                    const elapsed = turn - Number(record.remindedAtTurn);
                    if (elapsed < ESCALATE_TURNS) continue;
                    const updated = resolveRecord({
                        sessionId: id,
                        recordId: record.id,
                        state: 'queued',
                        evidence: String(record.evidence ?? ''),
                        reason: `提醒后 ${elapsed} 轮仍未处理 → 记入未完结（queued），不再重复提醒`,
                        turnNo: turn,
                        at: stamp,
                        escalatedAt: stamp,
                    });
                    if (updated !== null) {
                        escalated.push(updated);
                    }
                }

                // ⑤ 挑要提醒的：每条最多提醒 1 次；同一原话 30 分钟内不重复。
                const table = loadSeen();
                const pending = listRecordsOf(id).filter((record) => (
                    record.state === 'received'
                    && (!Number.isFinite(Number(record.remindedAtTurn)) || Number(record.remindedAtTurn) <= 0)
                    && !isRecentlySeen(table, String(record.fingerprint ?? ''), stamp)
                ));
                if (pending.length === 0) {
                    return { handled, noAction, continued, reminder: null, escalated };
                }
                // ★★★ t115：**同会话最多提醒 3 次**（船长裁定）。
                //   计数口径 = 提醒注入的次数：同一个 `remindedAtTurn`（同一轮那次合并提醒）
                //   无论列了几句，只算 1 次 —— 所以这里数的是**不同的提醒轮次**，不是记录条数。
                //   ★ 到上限后直接不产提醒（reminder:null），但**升级（queued）已经算完了**：
                //     这道闸只关「提不提醒」，判定与停轮一个字不动。
                const remindedTurns = new Set(
                    listRecordsOf(id)
                        .filter((record) => Number.isFinite(Number(record.remindedAtTurn)) && Number(record.remindedAtTurn) > 0)
                        .map((record) => Number(record.remindedAtTurn)),
                );
                if (remindedTurns.size >= REMINDER_MAX_TIMES_PER_SESSION) {
                    return { handled, noAction, continued, reminder: null, escalated };
                }
                const items = pending.slice(0, REMINDER_MAX_ITEMS);
                const extra = pending.length - items.length;
                const text = buildReminderText(
                    items.map((record) => ({ quote: record.quote, reason: UNHANDLED_REASON })),
                    extra,
                );
                let next = table;
                for (const record of items) {
                    markRemindedRecord({ sessionId: id, recordId: record.id, turnNo: turn, at: stamp });
                    next = markSeen(next, String(record.fingerprint ?? ''), stamp);
                }
                saveSeen(next);
                return {
                    handled,
                    noAction,
                    continued,
                    reminder: { text, items, extra },
                    escalated,
                };
            } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                warn(`结算回合失败（按不提醒处理）: ${error?.message ?? error}`);
                return { handled: [], noAction: [], continued: [], reminder: null, escalated: [] };
            }
        },
    };
}
