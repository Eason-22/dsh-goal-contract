/**
 * 会话活动采集（判定内核 A · 前半段）—— **纯模块**。
 *
 * ★ 它解决什么（施工总纲 §6.2）：
 *   「这句话到底处理了没有」要看的证据全在**会话活动**里 ——
 *   模型这一轮说了什么正文、调了哪些工具、工具成没成、报了什么错、有没有写东西、有没有派活。
 *   宿主把这五类事件喂进来，本模块把它们**归一成同一个「每回合活动」对象**，
 *   让下游（判定内核 B 的消息状态机）只需要认一种形状。
 *
 * ★ 五类事件与它们的归一目标（施工总纲 §6.2 点的名）：
 *   | 宿主事件                  | 归一到哪里                                   |
 *   |--------------------------|----------------------------------------------|
 *   | `agent/pre-step`         | 开一个回合 + 记本回合收到的用户消息            |
 *   | `tools/pre-execute`      | 记一次工具调用的**开始**（工具名 + 参数指纹）    |
 *   | `tools/result`           | 记一次工具调用的**结果**（成功/失败 + 结果指纹） |
 *   | `session/event`          | 记本回合的**正文**（assistant/message）        |
 *   | `agent/turn-stopping`    | 收尾这一回合（记结束时刻）                     |
 *
 * ★★ 三条硬约束（违反就算做错）：
 *   ① **不落原文**：模块里只留**指纹**（哈希 + 长度）与计数，绝不保存正文、参数、结果的原文。
 *      —— 施工总纲 §6.2 原话：「不要落盘原文，只留指纹/计数」。
 *      指纹算法见 {@link fingerprintText}（FNV-1a，与本仓 `captureQuoteFingerprint` 同一族）。
 *   ② **只在内存保留最近 N 轮**（默认 12 轮，可配）：回合活动是**易失**的 ——
 *      它的用途只有「这一轮/最近几轮有没有动过手」，过期了就没意义了；
 *      留着它是为了跨轮判定（3 轮升级、重复模式），不是为了留档。
 *   ③ **纯模块、零 fs 依赖**：本文件不 import `node:fs`、不写盘、不读盘。
 *      落盘是 `src/message-state.js` 的事（那是**另一个**状态目录，见该文件头）。
 *
 * ★ 为什么单独抽一个叶子模块：
 *   判定内核要能在**离线回放**里跑（施工总纲 §10.2：拿老流水的只读副本重放），
 *   回放脚本不该为了「看这一轮干了啥」而把整个插件挂起来。
 *   本文件只依赖两个**叶子模块**：`src/injected-markers.js`（注入标记名单）与
 *   `src/idle-v2.js`（判定内核里那套**归一化**函数，零依赖）—— 所以**谁都能 import 它**。
 *   ★ t101：加 `idle-v2.js` 那个依赖，是为了**结果指纹先归一化再哈希**
 *     （见 {@link stableResultFingerprint}）—— 归一化口径要与内核**同一把尺**，
 *     抄一份迟早漂。两个依赖都是纯模块 ⇒ 不成环。
 *
 * ── 导出接口一览（detect-runtime 与回放脚本都只用这几个）──────────────────
 *   · 纯函数：{@link fingerprintText} / {@link stableResultFingerprint} /
 *             {@link stableErrorSignature} / {@link stripPunctuation} / {@link isInjectedText} /
 *             {@link hasNoActionDeclaration} / {@link toolNameOf} / {@link toolArgsOf} /
 *             {@link resultTextOf} / {@link toolErrorTextOf} / {@link isErrorResult} / {@link sessionIdOfPayload} /
 *             {@link turnIdOfPayload} / {@link isWriteTool} / {@link isTeamDispatchTool} /
 *             {@link isQuestionTool} / {@link userMessagesOf} / {@link assistantTextOf} /
 *             {@link latestUserTextOf} / {@link messageTextOf} / {@link sessionIdOfSession}
 *   · 回合活动：{@link createTurnActivity} / {@link applyUserMessage} /
 *             {@link applyToolStart} / {@link applyToolResult} / {@link applyAssistantText}
 *   · 采集器：{@link createActivityCollector}（事件接线 + 保留窗口 + 本回合原话取走）
 */

import { INJECTED_MARKERS } from './injected-markers.js';
// ★★★ t101：**结果指纹要先归一化再哈希** —— 归一化用**判定内核自带的那一套**
//   （数字→#、时间→<time>、临时路径→<tmp>、地址→<addr>、uuid→<uuid>、报错取首行）。
//   ★ 为什么用内核的那一套、**不另抄一份**：抄一份迟早漂（两套口径对不上时，
//     采集层算的「同一观察」和内核算的「同一观察」就不是一回事）。
//   ★ `idle-v2.js` 是**纯模块**（零依赖、不 import 任何东西）⇒ 这里 import 它
//     不会成环，「谁都能 import 本文件」这条仍然成立。
import { idleV2ErrorSignature, idleV2ResultFingerprint } from './idle-v2.js';

/**
 * 默认保留多少个回合的活动（**每个会话各留 N 轮**）。
 *
 * ★ 为什么是 12：施工总纲 §8.4 的「长窗（建议 8 轮）」与 §7.4 的「提醒后 3 轮仍未处理」
 *   都要用到「前几轮」的上下文；12 轮 = 8 轮长窗 + 3 轮升级 + 1 轮余量。
 *   少于 8 会让长窗判据拿不到数据，多于 12 只是白占内存（活动对象里每个工具调用几十字节）。
 *
 * @type {number}
 */
export const ACTIVITY_DEFAULT_MAX_TURNS = 12;

/**
 * 「写类」工具名（**精确匹配，小写**）—— 判「这一轮有没有写入」。
 *
 * ★ 口径（施工总纲 §8.4 的「无推进轮」定义里有一项「新写入」）：
 *   只认**明确会改东西**的工具；读文件、查数据不算。
 * ★ 为什么不做「按参数猜」：命令类工具（bash/pwsh）的参数里既有读也有写，猜不得；
 *   老插件同一处口径也是「只从写文件类工具里取路径，命令类一律不算」（宁可漏，不制造假账）。
 *
 * @type {readonly string[]}
 */
export const WRITE_TOOL_NAMES = Object.freeze([
    'write',
    'edit',
    'multi_edit',
    'apply_patch',
    'str_replace_editor',
    'create_file',
    'write_file',
    'notebook_edit',
    'ops_bash',
    'bash',
    'pwsh',
    'powershell',
    'sh',
    'shell',
    'terminal_open',
    'plugin_manager',
]);

/**
 * 「团队派活类」工具的**后缀**名单（小写）。
 *
 * ★ 口径来源：施工总纲 §7.2「派活给子代理/团队」与 §8.1「团队派活类调用」
 *   点名的形状是：建活 / 改派 / 加人 / 发消息 / 批准。
 * ★ ★ 为什么只认**后缀形状**、不认生态前缀（本仓上架硬要求，见 `test/universality.test.mjs`）：
 *   各家团队插件的工具名前缀都不一样（写死某一家全名，换个生态就废了），
 *   但**动作后缀是通用的** —— `create_task` / `reassign_task` / `add_member` /
 *   `send_message` / `approve` 这几个形状在谁家都成立。
 *   ⇒ 判据写成「名字等于这个后缀」或「名字以 `_` + 这个后缀结尾」。
 *
 * @type {readonly string[]}
 */
export const TEAM_DISPATCH_SUFFIXES = Object.freeze([
    'create_task',
    'reassign_task',
    'add_member',
    'send_message',
    'approve',
]);

/**
 * 「团队**自己**的记账类」工具后缀（**不算派活**）。
 *
 * ★ 为什么把它们排除：`claim_task` / `update_task` / `status` 是**成员自己在记账**，
 *   不是「把活派出去」。认成派活会让「我看了一眼任务板」被算成「派活了」。
 *   ★ 这几个工具一般出现在**成员会话**里，主会话看不到 —— 但排除掉更保险。
 *
 * @type {readonly string[]}
 */
export const TEAM_NON_DISPATCH_SUFFIXES = Object.freeze([
    'claim_task',
    'update_task',
    'status',
]);

/**
 * 「提问类」工具名（**精确匹配，小写**）—— 判「反问并挂起」。
 *
 * ★ 口径：施工总纲 §7.2「本回合调用 ask 或等价提问，且问题进待答清单」。
 *   `ask` 是本仓自己的工具；`ask_user_question` 是宿主的原生提问卡片；
 *   `intake_ask` 是需求质询插件的提问入口。
 *
 * @type {readonly string[]}
 */
export const QUESTION_TOOL_NAMES = Object.freeze([
    'goal_ask',
    'ask_user_question',
    'intake_ask',
]);

/**
 * 「明确无需处理」的中文短语（**子串匹配**）。
 *
 * ★ 口径来源：施工总纲 §7.2 最后一行「模型用一句话说明『这句是信息类，不需要改目标』」。
 *   判定必须是**确定性**的（施工总纲 §2 红线：不新增一个「判定模型」当唯一依据），
 *   所以这里用**关键词**而不是模型。
 * ★ 为什么集中放在本文件（而不是 message-state.js）：
 *   这条判据要在**采集时**就地算 —— 原文只在那一刻在手上，过了就只剩指纹，
 *   到判定时再算就来不及了。所以采集器把它压成一个布尔位 `bodyNoAction` 存下来。
 *
 * @type {readonly string[]}
 */
export const NO_ACTION_PHRASES = Object.freeze([
    '不需要改目标',
    '不需要改动',
    '不需要改',
    '无需改动',
    '无须改动',
    '不需要处理',
    '无需处理',
    '无须处理',
    '不用改目标',
    '不用改动',
    '不用处理',
    '不必改目标',
    '信息类',
    '仅作参考',
    '只是信息',
    '仅告知',
    '无需跟进',
    '不用跟进',
    '不需要跟进',
    // 英文「明确无需处理」（词边界、大小写不敏感）。
    'no action needed',
    'no action is needed',
    'no action required',
    'no action necessary',
    'no action is necessary',
    'no further action needed',
    'no further action is needed',
    'no further action required',
    'no further action necessary',
    'nothing to do',
    'nothing else to do',
    'nothing more to do',
    'nothing else needed',
    'nothing more is needed',
    'nothing needs to be done',
    'nothing to change',
    'no changes needed',
    'no changes are needed',
    'no changes required',
    'no changes are required',
    'no changes necessary',
    'no change needed',
    'no change required',
    'no change necessary',
    'no need to change',
    'no need to act',
    'no need to do anything',
    'for your information',
    'just for your information',
    'fyi',
    'just an fyi',
    'just fyi',
    'no follow-up needed',
    'no follow-up is needed',
    'no follow-up required',
    'no follow-up is required',
    'no follow-up necessary',
    'no follow up needed',
    'no follow up is needed',
    'no follow up required',
    'no response needed',
    'no response is needed',
    'no reply needed',
    'no reply is needed',
    'informational only',
    'informational',
    'not actionable',
    'nothing actionable',
]);

/**
 * 给一段文本算一个**稳定指纹**（同输入必同输出，不含原文）。
 *
 * ★ 算法：FNV-1a 32 位 + 长度（与本仓 `captureQuoteFingerprint` 同一族算法）。
 *   加长度的原因：单靠 32 位哈希有碰撞可能，长度一拼概率就低到可以忽略。
 * ★ 为什么不直接用 `crypto`：这个模块是**纯函数**、要在回放脚本里到处调用，
 *   FNV-1a 一行算完、没有依赖、没有异步。
 *
 * @param {unknown} text 任意值（会先转字符串）。
 * @param {string} [prefix] 指纹前缀（默认 `h`；不同用途用不同前缀，免得两种指纹撞上）。
 * @returns {string} 形如 `h-1a2b3c-42` 的指纹串；空文本也返回 `h-0-0`（不返回空串）。
 */
export function fingerprintText(text, prefix = 'h') {
    const source = String(text ?? '');
    let hash = 0x811c9dc5;
    for (let i = 0; i < source.length; i += 1) {
        hash = Math.imul(hash ^ source.charCodeAt(i), 0x01000193) >>> 0;
    }
    const tag = String(prefix ?? 'h').replace(/[^A-Za-z0-9_-]/g, '') || 'h';
    return `${tag}-${hash.toString(36)}-${source.length}`;
}

/**
 * 结果原文 → **稳定**指纹（**先归一化，再哈希**）。
 *
 * ★★★ t101（历史背景）：为什么不能直接哈希原文 ——
 *   失败命令的输出里带一堆**运行期信息**（耗时、临时路径、时间戳、地址、uuid），
 *   同一条命令跑四次 ⇒ 四份原文不同 ⇒ 四个哈希不同 ⇒ 当时的判定内核
 *   「同一动作 → 同一观察/同一报错，反复 N 次」**永远凑不齐**
 *   （真机实测 t87：模型真跑了 4 次同一失败命令，层3 仍不命中）。
 *   ★ 注：层3 证据式重复（上述「同一动作→同一观察/同一报错反复」判据）已在 2026-12-19
 *     《提醒与双语关键词》方案中删除；这里只保留稳定指纹给历史排查 / 其它不同机制使用，
 *     它不再是现行空转判据。
 *   ⇒ 归一化放在**采集层**（这里），把运行期信息挡在指纹**外面** ——
 *     内核自带的归一化（数字→#、时间→<time>、临时路径→<tmp>、地址→<addr>、uuid→<uuid>）
 *     就用在这一步（**不另抄一份**：抄一份迟早漂）。
 *   ★ **只留指纹**：归一化后的文本也**不落盘**（算完就扔）——
 *     活动对象里留下的仍然只有哈希 + 长度（施工总纲 §6.2 的硬约束）。
 *   ★ 归一化后的文本**也不喂回判定内核**（运行层喂的是这个指纹的字母 token）。
 *
 * @param {unknown} text 结果原文（只在内存里活这一瞬间）。
 * @returns {string} 稳定指纹串（形如 `r-1a2b3c-42`）。
 */
export function stableResultFingerprint(text) {
    return fingerprintText(idleV2ResultFingerprint(text), 'r');
}

/**
 * 已确认失败的报错正文 → **稳定**报错签名（**报错消息**的稳定指纹）。
 *
 * ★ 口径与参照方 **OpenHands Stuck Detector** 对齐：**报错 = 错误消息**。
 *   （工具名不进签名 —— 配对键里已经有「动作」（含工具名），
 *     所以两个工具的同一句报错**不会**被算成同一个报错。）
 * ★★★ 只用于「同一个错」的比较，**不承担「算不算失败」的分类**：
 *   是否失败由调用方按唯一口径（宿主明确报告这次调用失败）判定；
 *   本函数拿到的是**已确认失败**的报错正文（由 {@link toolErrorTextOf} 按确定性位置口径取出，
 *   不是 content+value 的拼接串），`isError: true` 只是把「请归一化这条已确认的错误正文」
 *   告诉归一化函数，绝不再看正文里有没有报错字样或退出码，也**不按关键词挑行**。
 * ★ 归一化覆盖时间、UUID、地址、临时路径、数字（含耗时）等易变内容，且**不固定截断**：
 *   整条归一化后再哈希（前 100 字符相同、后面不同的两个错必须得到不同签名）。
 *   ★ **只留指纹**：归一化后的文本算完即扔，不落盘、不喂回内核。
 * ★ 空 / 取不到报错正文 ⇒ 返回空串（不产生共用签名 `e-0-0`）：调用方按「未知」兜底 ——
 *   轮次控制（src/interrupt.js 的 record）遇到 errorText 为空断链不累计。
 *   （历史注：空转层3 证据式重复已在 2026-12-19《提醒与双语关键词》方案中删除；
 *   当年的 idleV2ActionPairs 曾按 `sig === ''` 跳过，现已不存在。）
 *
 * @param {unknown} text 已确认失败工具的报错正文（只在内存里活这一瞬间）。
 * @returns {string} 稳定报错签名（形如 `e-1a2b3c-42`）；空正文返回空串。
 */
export function stableErrorSignature(text) {
    // ★ 调用方给的是已确认失败的报错正文；这里再统一去掉一层 `Error:` 信封并 trim，
    //   只含信封 / 空白 ⇒ 空正文 ⇒ 不产生签名（返回空串）。
    const normalized = idleV2ErrorSignature({ text: stripErrorEnvelope(text), isError: true });
    if (normalized === '') return '';
    return fingerprintText(normalized, 'e');
}

/**
 * 把文本里的**标点、空白、符号**全去掉（只留文字与数字）。
 *
 * ★ 用途：纯应答豁免的判据「去标点后 < 2 字」（施工总纲 §7.3）。
 * ★ 为什么连符号（emoji）一起去：`👍`、`👌` 这类**本身就是应答**，
 *   去掉符号后长度归零 → 落在「< 2 字」里 → 豁免（这是对的）。
 *
 * @param {unknown} text 任意值。
 * @returns {string} 只剩文字/数字的字符串。
 */
export function stripPunctuation(text) {
    return String(text ?? '').replace(/[\s\p{P}\p{S}]/gu, '');
}

/**
 * 这段文本是不是**宿主注入的消息**（而不是真人/模型说的话）。
 *
 * ★ 口径：文本去首尾空白后以注入标记开头（`<goal` / `<system` / `<tool` / `<continuum` …）。
 *   名单来自 `src/injected-markers.js`（**全仓唯一真相**，本模块不另抄一份）。
 * ★ 为什么要判：施工总纲 §7.2「正文回答」这一条要求「非空的 assistant 正文，
 *   **且不是注入消息**」—— 插件自己塞进上下文的提醒被当成模型的回答 = 自我循环，
 *   判定会永远说「处理过了」。
 *
 * @param {unknown} text 任意值。
 * @returns {boolean} 是注入消息返回 true。
 */
export function isInjectedText(text) {
    const head = String(text ?? '').trimStart().toLowerCase();
    if (head === '') return false;
    return INJECTED_MARKERS.some((marker) => head.startsWith(marker));
}

/**
 * 这段正文是不是**明确声明「这句不用处理」**。
 *
 * ★ 判据（施工总纲 §7.2「明确无需处理」）：
 *   ① 正文非空；② 命中 {@link NO_ACTION_PHRASES} 里的任一短语；
 *   ③ **正文里没有问号**（有问号说明模型在**问**用户，那是「反问」不是「无需处理」——
 *      两条证据互斥，不然同一句话会被算成两种处理方式）。
 *
 * @param {unknown} text 任意值。
 * @returns {boolean} 声明了「无需处理」返回 true。
 */
function noActionPhraseMatches(source, phrase) {
    if (!/^[\x20-\x7e]+$/u.test(phrase)) return source.includes(phrase);
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&').replace(/ /g, '\\s+');
    // 「nothing to do with …」是「与…无关」的习语，不是「无需处理」。
    const idiomGuard = phrase === 'nothing to do' ? '(?!\\s+with\\b)' : '';
    return new RegExp(`(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])${idiomGuard}`, 'iu').test(source);
}

export function hasNoActionDeclaration(text) {
    const source = String(text ?? '');
    if (source.trim() === '') return false;
    if (/[?？]/.test(source)) return false;
    return NO_ACTION_PHRASES.some((phrase) => noActionPhraseMatches(source, phrase));
}

/**
 * 从宿主给的执行对象里取**工具名**。
 *
 * ★ 兼容形状：`name`（宿主官方）/ `tool` / `toolName`（各家插件的历史写法）。
 *
 * @param {any} execution 宿主给的工具执行对象。
 * @returns {string} 工具名；取不到返回空串。
 */
export function toolNameOf(execution) {
    if (execution === null || typeof execution !== 'object') return '';
    return String(execution.name ?? execution.tool ?? execution.toolName ?? '').trim();
}

/**
 * 从宿主给的执行对象里取**调用参数**（统一成普通对象）。
 *
 * ★ 兼容形状：`args` / `arguments`；字符串参数会尝试 JSON 解析；
 *   解析不了或不是对象 → **空对象**（不猜、不抛）。
 *
 * @param {any} execution 宿主给的工具执行对象。
 * @returns {Record<string, any>} 参数对象（永不为 null）。
 */
export function toolArgsOf(execution) {
    if (execution === null || typeof execution !== 'object') return {};
    let args = execution.args ?? execution.arguments ?? {};
    if (typeof args === 'string') {
        try {
            args = JSON.parse(args);
        } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            args = {};
        }
    }
    return args && typeof args === 'object' && !Array.isArray(args) ? args : {};
}

/**
 * 从宿主给的工具结果里抽出**人看的文本**（用来算指纹）。
 *
 * ★ 为什么连 `value` 一起算：有的工具成功时 `content` 是空的、只有 `value`；
 *   只看 content 会把「两次不同的结果」看成同一个。
 * ★ 只用来算**结果（观察）指纹**，**原文不留存**；报错签名不用这里的 content+value 拼接串，
 *   改用 {@link toolErrorTextOf} 按确定性位置口径取报错正文。
 *
 * @param {any} result 宿主给的结果（`{content, isError, meta?, value}`）。
 * @returns {string} 文本；取不到返回空串。
 */
export function resultTextOf(result) {
    if (result === null || typeof result !== 'object') return '';
    const content = result.content;
    let visible = '';
    if (typeof content === 'string') {
        visible = content;
    } else if (Array.isArray(content)) {
        // ★ 数组各段之间用**空格**连（与本仓 `debts.js` 的 `toolFailureText` 同一口径）：
        //   不分隔会把「两段不同的输出」粘成一段，看起来像同一段文本。
        visible = content
            .map((part) => (typeof part === 'string' ? part : (typeof part?.text === 'string' ? part.text : '')))
            .filter((part) => part !== '')
            .join(' ');
    } else if (content !== undefined && content !== null) {
        try {
            visible = JSON.stringify(content);
        } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            visible = '';
        }
    }
    let valueText = '';
    if (result.value !== undefined && result.value !== null) {
        try {
            valueText = typeof result.value === 'string' ? result.value : JSON.stringify(result.value);
        } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            valueText = '';
        }
    }
    return `${visible} ${valueText}`.trim();
}

/**
 * 从 `error` 载荷里按**固定字段位置**取报错正文（message → error → reason → detail → details → text → content）。
 *
 * ★ 只看结构字段，不看正文关键词、不做关键词挑行；取不到就是空串。
 *
 * @param {any} error 结果里的 `error` 字段（或嵌套错误值）。
 * @param {number} [depth] 递归深度上限。
 * @returns {string} 报错正文；取不到返回空串。
 */
function errorPayloadTextOf(error, depth = 0) {
    if (depth > 4) return '';
    if (typeof error === 'string') return error.trim();
    if (error === null || error === undefined) return '';
    if (Array.isArray(error)) {
        return error.map((item) => errorPayloadTextOf(item, depth + 1)).filter((part) => part !== '').join(' ').trim();
    }
    if (typeof error !== 'object') return '';
    for (const key of ['message', 'error', 'reason', 'detail', 'details', 'text', 'content']) {
        const found = errorPayloadTextOf(error[key], depth + 1);
        if (found !== '') return found;
    }
    return '';
}

/**
 * 从可见结果（`content` / `meta`）里按固定形状取人看的正文：
 * 字符串原样；数组按位置拼接；对象按固定字段顺序（message → error → reason → text → detail → details → content）；
 * 都不是再退 JSON 文本。**不读 `value`**（`value` 里的 stdout/exitCode 不是报错正文）。
 *
 * @param {any} value `content` 或 `meta`。
 * @param {number} [depth] 递归深度上限。
 * @returns {string} 可见正文；取不到返回空串。
 */
function visibleErrorTextOf(value, depth = 0) {
    if (depth > 4) return '';
    if (typeof value === 'string') return value.trim();
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    if (Array.isArray(value)) {
        return value.map((item) => visibleErrorTextOf(item, depth + 1)).filter((part) => part !== '').join(' ').trim();
    }
    if (value === null || value === undefined || typeof value !== 'object') return '';
    let sawKnownField = false;
    for (const key of ['message', 'error', 'reason', 'text', 'detail', 'details', 'content']) {
        if (Object.prototype.hasOwnProperty.call(value, key)) sawKnownField = true;
        const found = visibleErrorTextOf(value[key], depth + 1);
        if (found !== '') return found;
    }
    // ★ 带已知文本字段的对象（如 content 文本块 `{type:'text', text:''}`）若字段全为空 ⇒
    //   可见正文就是空串，**不许**退到 JSON.stringify 把元数据（type/text 字段名）当成报错正文
    //   —— 否则空白文本块会得到同一个非空签名 `{"type":"text","text":""}`，违背「空正文不产生签名」。
    if (sawKnownField) return '';
    // ★ 内容块（带 type）但没有可用文本 ⇒ 同样按空正文处理，不倒出块元数据。
    if (typeof value.type === 'string') return '';
    if (Object.keys(value).length === 0) return '';
    try {
        return JSON.stringify(value);
    } catch {
     // degrade: 循环引用等序列化失败 ⇒ 这一格按空串继续（降级）
        return '';
    }
}

/** 去掉宿主包在失败原因外面的 `Error:` 信封（只剥开头一层）。 */
function stripErrorEnvelope(text) {
    return String(text ?? '').replace(/^\s*error\s*[:：]\s*/i, '').trim();
}

/**
 * 取一次**已确认失败**的工具调用的**报错正文**（给 {@link stableErrorSignature} 作签名输入）。
 *
 * ★ 确定性位置口径（**不按关键词挑「哪行像报错」**，也不拼 `result.value` 的 JSON）：
 *   ① `result.error` 的结构化载荷——按固定字段顺序取 message 等（Error 实例的 message 同样可读）；
 *   ② 取不到再取 `result.content` 的可见文本（去掉 `Error:` 信封）；
 *   ③ 再取不到取 `result.meta` 的可见文本（同样去信封）。
 *   空 / 只取到信封（如 `Error: `）⇒ 空串：调用方不产生签名（见 applyToolResult 的空正文处理）。
 * ★ 与 `src/index.js` 的 `interruptResultErrorText` 目标一致：都只取可见报错消息
 *   （content/meta 或 error 载荷），不再混入 value JSON。后续收敛到本函数时两边同一份。
 *
 * @param {any} result 宿主给的工具结果。
 * @returns {string} 报错正文；空 / 取不到返回空串。
 */
export function toolErrorTextOf(result) {
    if (result === null || typeof result !== 'object') return '';
    const fromError = stripErrorEnvelope(errorPayloadTextOf(result.error));
    if (fromError !== '') return fromError;
    const visible = stripErrorEnvelope(visibleErrorTextOf(result.content));
    if (visible !== '') return visible;
    return stripErrorEnvelope(visibleErrorTextOf(result.meta));
}

/**
 * 旧格式兼容：`isError` 缺失时，结果里的 `error` 字段算不算一次失败。
 *
 * ★ 只认**非空有效**的 error 对象 / 非空字符串：
 *   · 空白字符串、`false`、`0`、`null`、`undefined`、空数组/空对象 ⇒ **不算失败**；
 *   · `Error` 实例，或至少带一个非空字段的普通对象、非空字符串 ⇒ 算失败。
 * ★ 不谈退出码：`meta.opsShell.exitCode` / `value.exitCode` / 正文里的
 *   `[exit code: N]` 标记都**不再参与**失败判定（退出码归退出码，失败只看宿主报告）。
 *
 * @param {any} error 结果里的 `error` 字段。
 * @param {number} depth 递归深度（防循环引用）。
 * @returns {boolean} 是有效错误内容返回 true。
 */
function legacyErrorFieldIsFailure(error, depth = 0) {
    if (depth > 4) return false;
    if (typeof error === 'string') return error.trim() !== '';
    if (error === null || error === undefined) return false;
    if (typeof error !== 'object') return false;
    if (error instanceof Error) return true;
    if (Array.isArray(error)) return error.some((item) => legacyErrorFieldIsFailure(item, depth + 1));
    return Object.keys(error).some((key) => legacyErrorFieldIsFailure(error[key], depth + 1));
}

/**
 * 这次工具调用**失败**没有 —— **全仓唯一定义：只认宿主明确报告这次调用失败**。
 *
 * ★ `isError === true` ⇒ 失败；`isError === false` ⇒ 成功（显式的成功结论，不再被退出码推翻）。
 * ★ `isError` 缺失 ⇒ 兼容旧格式：`error` 字段是**非空有效**的错误对象或非空字符串才算失败
 *   （空白字符串、false、0、null、undefined 不算，见 {@link legacyErrorFieldIsFailure}）。
 * ★★ 退出码非 0（`meta.opsShell.exitCode` / `value.exitCode` / 正文里的 `[exit code: N]`）
 *   **绝不再**让 ok=false：dsh-ops 的契约是「退出码非 0 照样算调用成功，只把退出码报告出来」
 *   ⇒ 命令正常跑完并返回了结果就是成功、有进展；真正的原地循环由轮次控制的循环检测负责。
 * ★ 共享去向：本函数是「宿主明确报告失败」的唯一判定导出；`src/index.js` 的
 *   `interruptResultIsError` 与 `src/debts.js` 的失败分类后续应收敛为复用本导出
 *   （本轮只做 B 的 repair，不跨文件改 index/debts 的文案与判定）。
 *
 * @param {any} result 宿主给的结果。
 * @returns {boolean} 失败返回 true。
 */
export function isErrorResult(result) {
    if (result === null || typeof result !== 'object') return false;
    if (result.isError === true) return true;
    if (typeof result.isError === 'boolean') return false;
    return legacyErrorFieldIsFailure(result.error);
}

/**
 * 从任意事件负载里取**会话 id**。
 *
 * ★ 取法顺序与本仓 `rules.js` 的 `sessionIdFrom` **完全一致**
 *   （`sessionId` → `agent.session.id` → `session.id` → `agent.id` → `header.id`），
 *   再往后补了 `execution.*` 那几个形状（`tools/result` 的第一个参数是 execution，不带 session）。
 *   ★ 为什么必须一致：消息状态要按会话落盘（`messages/<会话id>.jsonl`），
 *   会话 id 取法一旦两处不同，状态就会写到两个地方去 —— 看着能跑，其实全是漏的。
 *
 * @param {any} payload 事件负载。
 * @returns {string} 会话 id；取不到返回空串（**不猜**）。
 */
export function sessionIdOfPayload(payload) {
    const candidates = [
        payload?.sessionId,
        payload?.agent?.session?.id,
        payload?.session?.id,
        payload?.agent?.id,
        payload?.header?.id,
        payload?.execution?.sessionId,
        payload?.execution?.session?.id,
        payload?.execution?.agent?.session?.id,
        payload?.execution?.agent?.id,
    ];
    for (const candidate of candidates) {
        if (typeof candidate === 'string' && candidate.trim() !== '') return candidate.trim();
    }
    return '';
}

/**
 * 从 `session/event` 的**会话对象**里取会话 id。
 *
 * ★ 为什么不把它并进 {@link sessionIdOfPayload}：
 *   `session/event` 的第一个参数就是 Session 本体（形状是 `{id}`），
 *   而 `tools/result` 的第一个参数是**执行对象**（也有一个 `id`，但那是**执行 id**）。
 *   两者放同一张表里，执行 id 会被当成会话 id —— 状态就会写到错误的会话下面。
 *   所以这里单开一个函数，只给 `session/event` 用。
 *
 * @param {any} session 会话对象。
 * @returns {string} 会话 id；取不到返回空串。
 */
export function sessionIdOfSession(session) {
    const candidates = [session?.id, session?.sessionId];
    for (const candidate of candidates) {
        if (typeof candidate === 'string' && candidate.trim() !== '') return candidate.trim();
    }
    return '';
}

/**
 * 从任意事件负载里取**回合 id**（取不到返回空串）。
 *
 * ★ 兼容形状：`turn.id` / `turnId` / `decision.turn.id` / `data.turn.id`。
 *   取不到不是错 —— 采集器会自己按顺序编一个（`t1`、`t2`…），回合边界仍然连续。
 *
 * @param {any} payload 事件负载。
 * @returns {string} 回合 id；取不到返回空串。
 */
export function turnIdOfPayload(payload) {
    const candidates = [
        payload?.turn?.id,
        payload?.turnId,
        payload?.decision?.turn?.id,
        payload?.data?.turn?.id,
        payload?.execution?.turn?.id,
    ];
    for (const candidate of candidates) {
        if (typeof candidate === 'string' && candidate.trim() !== '') return candidate.trim();
        if (typeof candidate === 'number' && Number.isFinite(candidate)) return String(candidate);
    }
    // ★ 数字形态的 turn（DSH 的 `payload.turn` 就是一个轮次号）。
    //   这一步很关键：`agent/pre-step` 是**每个模型步**发一次，
    //   同一个用户回合里的多个模型步共享同一个 turn 号 ——
    //   按它归一，「每回合活动」才是真的「一个用户回合一份」，
    //   而不是「一个模型步一份」（后者会把一回合的证据拆散，工具调不全）。
    const numericTurns = [
        payload?.turn,
        payload?.decision?.turn,
        payload?.data?.turn,
        payload?.execution?.turn,
    ];
    for (const candidate of numericTurns) {
        if (typeof candidate === 'number' && Number.isFinite(candidate)) return String(candidate);
    }
    return '';
}

/**
 * 这个工具是不是**写类**（会改东西）。
 *
 * @param {string} tool 工具名。
 * @returns {boolean} 是写类返回 true。
 */
export function isWriteTool(tool) {
    const name = String(tool ?? '').trim().toLowerCase();
    if (name === '') return false;
    if (WRITE_TOOL_NAMES.includes(name)) return true;
    // `terminal_*` 一族（开终端、跑命令）也算写类。
    return name.startsWith('terminal_');
}

/**
 * 这个工具是不是**团队派活类**（把活派给子代理/团队）。
 *
 * ★ 口径见 {@link TEAM_DISPATCH_SUFFIXES} 与 {@link TEAM_NON_DISPATCH_SUFFIXES} 的注释。
 * ★★ 2026-12-16（t28）：这个判定（以及采集层记的 `dispatched` / `newDispatch`）**只用于**
 *   「这一轮有没有推进 / 是不是派了活」的统计与消息分类，**不是等待态的判据**。
 *   等待态只看宿主给的子代理运行状态（还有子代理实时 `running` 才算等待）——
 *   调过派活工具不代表还有子代理在跑。
 *
 * @param {string} tool 工具名。
 * @returns {boolean} 是派活类返回 true。
 */
export function isTeamDispatchTool(tool) {
    const name = String(tool ?? '').trim().toLowerCase();
    if (name === '') return false;
    // ★ 成员自己的记账类不算派活（先排除，避免被后缀规则误伤）。
    if (TEAM_NON_DISPATCH_SUFFIXES.some((suffix) => name === suffix || name.endsWith(`_${suffix}`))) return false;
    // ★ 宿主自带的子代理入口（这是宿主能力，不是某家插件 —— 可以写死）。
    if (name === 'subagent' || name.endsWith('_subagent')) return true;
    // ★ 团队派活类：认**动作后缀**（建活 / 改派 / 加人 / 发消息 / 批准）。
    if (TEAM_DISPATCH_SUFFIXES.some((suffix) => name === suffix || name.endsWith(`_${suffix}`))) return true;
    // ★ 凡是「以 `_task` 结尾的建活类」都算（建活 / 派活 / 改派…，各家叫法不同）。
    if (name.endsWith('_task')) return true;
    return false;
}

/**
 * 这个工具是不是**提问类**（反问用户 / 把问题挂起）。
 *
 * @param {string} tool 工具名。
 * @returns {boolean} 是提问类返回 true。
 */
export function isQuestionTool(tool) {
    const name = String(tool ?? '').trim().toLowerCase();
    if (name === '') return false;
    if (QUESTION_TOOL_NAMES.includes(name)) return true;
    return name.endsWith('_ask_user_question');
}

/**
 * 从一条消息里抽出文本（兼容 `text` / `content` / `parts` 三种形状）。
 *
 * @param {any} message 消息对象。
 * @returns {string} 文本；取不到返回空串。
 */
export function messageTextOf(message) {
    if (message === null || typeof message !== 'object') return '';
    if (typeof message.text === 'string') return message.text;
    if (typeof message.content === 'string') return message.content;
    const parts = Array.isArray(message.parts)
        ? message.parts
        : (Array.isArray(message.content) ? message.content : null);
    if (parts === null) return '';
    return parts
        .map((part) => (typeof part === 'string' ? part : (typeof part?.text === 'string' ? part.text : '')))
        .join('');
}

/**
 * 从 `agent/pre-step` 的负载里抽出**这一轮收到的用户消息**。
 *
 * ★ 只取 `role === 'user'` 的（`agent/pre-step` 的 `decision.messages` 里只有用户消息，
 *   但仍按 role 过滤一遍，防止宿主将来塞别的角色进来）。
 * ★ 不在这里过滤注入消息 —— 只打 `injected` 标记，由**调用方**决定要不要收
 *   （判定内核要按「这是不是真人说的」分别处理）。
 *
 * @param {any} payload `agent/pre-step` 的负载（`decision.messages` 在 `payload.decision.messages`）。
 * @returns {{text: string, at: number, injected: boolean}[]} 用户消息列表（取不到返回空数组）。
 */
export function userMessagesOf(payload) {
    const messages = payload?.decision?.messages ?? payload?.messages;
    if (!Array.isArray(messages)) return [];
    const out = [];
    for (const message of messages) {
        if (message === null || typeof message !== 'object') continue;
        const role = String(message.role ?? message.author ?? '').trim().toLowerCase();
        if (role !== 'user') continue;
        const text = messageTextOf(message);
        out.push({
            text,
            at: Number.isFinite(Number(message.at)) ? Number(message.at) : 0,
            injected: isInjectedText(text),
        });
    }
    return out;
}

/**
 * 从 `session/event` 的 `assistant/message` 事件里抽出**模型正文**。
 *
 * ★ 口径与本仓 `src/sessionlog.js` 的 `textOfAssistantData` 一致：
 *   正文在 `event.data.message.content`（数组，每段 `{text}` 或字符串）。
 *   另认 `event.data.content`（直接给字符串的形状）。
 *
 * @param {any} data 事件数据。
 * @returns {string} 正文；取不到返回空串。
 */
export function assistantTextOf(data) {
    if (data === null || typeof data !== 'object') return '';
    const content = data?.message?.content ?? data?.content;
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    return content
        .map((part) => (typeof part === 'string' ? part : (typeof part?.text === 'string' ? part.text : '')))
        .join('\n');
}

/**
 * 造一个**空的回合活动对象**。
 *
 * ★ 形状（下游判定内核只认这一个）：
 *   ```
 *   {
 *     sessionId, turnId, startedAt, endedAt, turnNo,
 *     userMessages: [{fingerprint, chars, at, injected}],
 *     tools: [{tool, argsFingerprint, ok, resultFingerprint, errorSignature, wrote, dispatched, at}],
 *     bodyFingerprint, bodyChars, bodyInjected, bodyNoAction, bodyAt,
 *   }
 *   ```
 *   ★ **里面没有一段原文**：正文/参数/结果都只留指纹与长度。
 *
 * @param {{sessionId?: string, turnId?: string, at?: number, turnNo?: number}} [init] 初始字段。
 * @returns {object} 回合活动对象。
 */
export function createTurnActivity({ sessionId = '', turnId = '', at = 0, turnNo = 0 } = {}) {
    return {
        sessionId: String(sessionId ?? ''),
        turnId: String(turnId ?? ''),
        startedAt: Number.isFinite(Number(at)) ? Number(at) : 0,
        endedAt: null,
        turnNo: Number.isFinite(Number(turnNo)) ? Number(turnNo) : 0,
        userMessages: [],
        tools: [],
        bodyFingerprint: '',
        bodyChars: 0,
        bodyInjected: false,
        bodyNoAction: false,
        bodyAt: 0,
    };
}

/**
 * 记一条**用户消息**（只留指纹）。
 *
 * @param {object} turn 回合活动对象（**就地改**，返回同一个对象）。
 * @param {{quote?: string, at?: number}} input 用户原话。
 * @returns {object} 同一个回合活动对象。
 */
export function applyUserMessage(turn, { quote = '', at = 0 } = {}) {
    if (!turn || typeof turn !== 'object') return turn;
    const text = String(quote ?? '');
    const fingerprint = fingerprintText(text, 'u');
    // ★ 同一回合里同一条用户消息只记一次。
    //   为什么：`agent/pre-step` 的 `decision.messages` 里带的是**上下文里的用户消息**
    //   （同一回合的第二个模型步会再看到一遍），不去重就会把一条消息记成 N 条。
    for (const existing of turn.userMessages) {
        if (existing.fingerprint === fingerprint) return turn;
    }
    turn.userMessages.push({
        fingerprint,
        chars: text.length,
        at: Number.isFinite(Number(at)) ? Number(at) : 0,
        injected: isInjectedText(text),
    });
    return turn;
}

/**
 * 记一次**工具调用的开始**（`tools/pre-execute`）。
 *
 * ★ 只留：工具名 + 参数指纹 + 时刻。**参数原文不留**。
 * ★ `ok` 先留 `null`（「还没出结果」）；出了结果由 {@link applyToolResult} 补上。
 *
 * @param {object} turn 回合活动对象（**就地改**）。
 * @param {{tool?: string, args?: any, at?: number}} input 工具名与参数。
 * @returns {object} 同一个回合活动对象。
 */
export function applyToolStart(turn, { tool = '', args = null, at = 0 } = {}) {
    if (!turn || typeof turn !== 'object') return turn;
    const name = String(tool ?? '').trim();
    if (name === '') return turn;
    const argsFingerprint = fingerprintText(safeArgsText(args), 'a');
    turn.tools.push({
        tool: name,
        argsFingerprint,
        ok: null,
        resultFingerprint: '',
        errorSignature: '',
        wrote: isWriteTool(name),
        dispatched: isTeamDispatchTool(name),
        at: Number.isFinite(Number(at)) ? Number(at) : 0,
    });
    return turn;
}

/**
 * 记一次**工具调用的结果**（`tools/result`）。
 *
 * ★ 归一出来的字段：
 *   · `ok` —— 成功与否（**只认宿主明确报告调用失败**：`isError === true`，或 `isError` 缺失时
 *     旧格式里的非空有效 `error` 字段；退出码非 0 / 正文里的退出码字样**不算失败**。
 *     失败也算「调过了」，但**不构成「处理了」**（施工总纲 §7.2 只认「成功的工具结果」））。
 *   · `resultFingerprint` —— 结果文本的**稳定**指纹（**归一化之后**再哈希，见
 *     {@link stableResultFingerprint}：耗时/临时路径/时间戳这类运行期信息不许打散指纹）。
 *     例外：失败但取不到报错正文（未知错误）时置空，避免接线层拿结果指纹当报错签名兜底
 *     （见下方实现注释）。★ 历史上这个兜底曾喂给空转层3；层3 证据式重复已在 2026-12-19
 *     《提醒与双语关键词》方案中删除，现值空只为「未知失败不产生假签名」。
 *   · `errorSignature` —— 失败时的**稳定报错签名**（**报错消息**的稳定指纹，形如
 *     `e-xxxx-12`；见 {@link stableErrorSignature}）；成功时为空串。
 *     签名输入是 {@link toolErrorTextOf} 取出的**已经确认失败那条的报错正文**
 *     （不属于 `resultTextOf` 的 content+value 拼接串）。
 *     **失败但正文为空 ⇒ 也是空串**（不产出共用 `e-0-0`）：由调用方按「未知」兜底 ——
 *     轮次控制 `src/interrupt.js` 的 record 遇到 errorText 为空断旧链、不累计。
 *     （历史注：层3 证据式重复已删除；当年的 idleV2ActionPairs 遇到空签名跳过，不再存在。）
 *   · `wrote` / `dispatched` —— 由工具名推出（写类 / 派活类）。
 *
 * @param {object} turn 回合活动对象（**就地改**）。
 * @param {{tool?: string, args?: any, isError?: boolean, result?: any, at?: number}} input 工具结果。
 * @returns {object} 同一个回合活动对象。
 */
export function applyToolResult(turn, { tool = '', args = null, isError = false, result = null, at = 0 } = {}) {
    if (!turn || typeof turn !== 'object') return turn;
    const name = String(tool ?? '').trim();
    if (name === '') return turn;
    // ★ 失败只认宿主明确报告：调用方给的 `isError === true`，或结果里宿主的 isError/error 字段
    //   （统一走 isErrorResult）。退出码非 0、正文里的 `[exit code: N]`/报错字样都不算失败。
    const failed = isError === true || isErrorResult(result);
    const text = resultTextOf(result);
    const argsFingerprint = fingerprintText(safeArgsText(args), 'a');
    // 优先补上**同一次调用**（pre-execute 记的那条，ok 还是 null）。
    let entry = null;
    for (let i = turn.tools.length - 1; i >= 0; i -= 1) {
        const candidate = turn.tools[i];
        if (candidate.ok !== null) continue;
        if (candidate.tool !== name) continue;
        if (candidate.argsFingerprint !== argsFingerprint) continue;
        entry = candidate;
        break;
    }
    if (entry === null) {
        // 没有配上的 pre-execute（宿主偶尔不保证两个钩子成对）→ 记成一条独立调用。
        applyToolStart(turn, { tool: name, args, at });
        entry = turn.tools[turn.tools.length - 1];
    }
    entry.ok = !failed;
    // ★★★ t101（历史背景）：**先归一化再哈希** —— 运行期信息（耗时/临时路径/时间戳）不许打散指纹。
    //   以前这里直接哈希原文 ⇒ 同一条失败命令跑四次得到四个不同指纹
    //   ⇒ 当时的层3「同一动作→同一观察/同一报错反复」真机上永远凑不齐（t87 实测）。
    //   ★ 层3 证据式重复已在 2026-12-19《提醒与双语关键词》方案中删除；归一化继续保留给
    //     稳定指纹与其它不同机制使用，不再是现行空转判据。
    entry.resultFingerprint = stableResultFingerprint(text);
    // ★ 报错签名**不再**用 resultTextOf 的 content+value 拼接串：只取这条已确认失败的报错正文
    //   （toolErrorTextOf 的确定性位置口径）；正文为空时 stableErrorSignature 返回空串，
    //   由调用方（轮次控制 record；历史上的空转层3 已删除）按「未知」兜底，不参与同一个错比较。
    entry.errorSignature = failed ? stableErrorSignature(toolErrorTextOf(result)) : '';
    if (failed && entry.errorSignature === '') {
        // ★★ 失败但取不到报错正文（未知）⇒ 明确不参与「同一个错」比较：
        //   报错签名为空之外，结果指纹也置空 —— 接线层（src/detect-runtime.js 的
        //   `tool.errorSignature || tool.resultFingerprint || ''`）在失败时会把结果指纹兜底塞进
        //   errorSignature；若这里仍留结果指纹，空正文失败会共用一个 token 被当成真实报错。
        //   （历史：层3 证据式重复曾在置空后让 idleV2ActionPairs 因 sig 为空跳过；该层已在
        //   2026-12-19《提醒与双语关键词》方案中删除。）轮次控制 record 见 errorText 为空断旧链不累计
        //   （同一个错的比较由那边兜底）。真实原地循环仍由轮次控制的循环检测负责，不靠这里的失败签名。
        entry.resultFingerprint = '';
    }
    entry.wrote = isWriteTool(name);
    entry.dispatched = isTeamDispatchTool(name);
    entry.at = Number.isFinite(Number(at)) ? Number(at) : 0;
    return turn;
}

/**
 * 记**模型正文**（`session/event` 的 `assistant/message`）。
 *
 * ★ 只留：正文指纹 + 长度 + 两个布尔位（是不是注入消息 / 有没有声明「无需处理」）。
 *   `bodyNoAction` 在**采集时**就地算好 —— 原文过了这一刻就没了，
 *   判定时再算「模型说了不用处理」就来不及了。
 *
 * @param {object} turn 回合活动对象（**就地改**）。
 * @param {{text?: string, at?: number}} input 模型正文。
 * @returns {object} 同一个回合活动对象。
 */
export function applyAssistantText(turn, { text = '', at = 0 } = {}) {
    if (!turn || typeof turn !== 'object') return turn;
    const source = String(text ?? '');
    if (source.trim() === '') return turn;
    // 一轮里可能有多段正文 → 指纹按「累积后的长度」重算（不存原文，只能重算一次）。
    const previousChars = Number.isFinite(turn.bodyChars) ? turn.bodyChars : 0;
    const merged = fingerprintText(`${turn.bodyFingerprint}\n${source}`, 'b');
    turn.bodyFingerprint = merged;
    turn.bodyChars = previousChars + source.length;
    turn.bodyInjected = turn.bodyInjected === true || isInjectedText(source);
    turn.bodyNoAction = turn.bodyNoAction === true || hasNoActionDeclaration(source);
    turn.bodyAt = Number.isFinite(Number(at)) ? Number(at) : 0;
    return turn;
}

/**
 * 把参数变成一段**可指纹化**的文本（不保留原文到别处）。
 *
 * ★★★ t102：**键序无关**的稳定序列化 + **忽略 ID/指标**
 *   （口径与参照方 **OpenHands Stuck Detector** 的动作比较对齐：
 *    动作 = 工具名 + 动作内容 + 思考，其中 **ID/指标不算**）。
 *   病根（真机症状，历史背景）：以前用 `JSON.stringify`，**键序不同就是两个动作**
 *   （真机第 1 次调用是 `{"description","command"}`、后 3 次是 `{"command","description"}`
 *   ⇒ 当时判定内核看到的「同一动作→同一报错」根本对不上 ⇒ 层3 不命中）。
 *   ★ 注：层3 证据式重复已在 2026-12-19《提醒与双语关键词》方案中删除；键序无关 / 忽略 ID 的
 *     稳定序列化继续保留为通用参数指纹口径（供轮次控制等不同机制使用）。
 *   ★ 键序无关这一条**与本仓老轮次控制 `src/interrupt.js` 的 `stableArgs` 同一把尺**
 *     （键排序、数组保序、字符串原样）—— 本地已评审过的实现，直接对齐，不另发明。
 *   ★ 忽略 ID 这一条也**直接复用**老闸的 `normalizeVolatile` 口径
 *     （**连续 ≥10 位的纯数字串** → `<num>`：时间戳、uuid、hash 这类才忽略；
 *     `sleep 1` 与 `sleep 2` 仍是两个不同动作 —— 少判，不误判）。
 *
 * @param {any} args 参数（对象或字符串）。
 * @returns {string} 稳定的文本表示；取不到返回空串。
 */
function safeArgsText(args) {
    return normalizeVolatileNumbers(stableArgsText(args, 0));
}

/**
 * 键序无关的稳定序列化（**纯函数**；与 `src/interrupt.js` 的 `stableArgs` 同一把尺）。
 *
 * @param {any} value 任意值。
 * @param {number} depth 递归深度（防循环引用爆栈）。
 * @returns {string} 稳定文本。
 */
function stableArgsText(value, depth) {
    if (depth > 6) return '';
    if (value === null || value === undefined) return '';
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    if (Array.isArray(value)) {
        return '[' + value.map((one) => stableArgsText(one, depth + 1)).join(',') + ']';
    }
    if (typeof value === 'object') {
        const keys = Object.keys(value).sort();
        return '{' + keys
            .map((key) => JSON.stringify(key) + ':' + stableArgsText(value[key], depth + 1))
            .join(',') + '}';
    }
    return '';
}

/**
 * 把**易变字段**（连续 ≥10 位的纯数字串）换成 `<num>`。
 *
 * ★ 口径**直接抄本仓老轮次控制** `src/interrupt.js` 的 `normalizeVolatile`
 *   （同一把尺，本地已评审过）：时间戳、uuid、hash 这类 ID 不该让两次调用
 *   看起来是不同动作；`sleep 1` 与 `sleep 2` 这种**小数字**仍然算不同动作。
 *   ★ 为什么不用「所有数字 → #」：那是判定内核 `idleV2CallSignature` 的口径，
 *   但内核拿到的已经是**字母 token**（数字早就没了）⇒ 它那条规则在这里根本不生效；
 *   而把所有数字抹平会让「改行号/改次数」也算同一个动作 ⇒ 假命中更多。少判，不误判。
 *
 * @param {string} text 稳定序列化后的参数字符串。
 * @returns {string} 归一化后的文本。
 */
function normalizeVolatileNumbers(text) {
    return String(text ?? '').replace(/\d{10,}/g, '<num>');
}

/**
 * 从 `agent/pre-step` 的上下文里取出**最后一条真人说的用户消息**（= 本回合新交代的那句）。
 *
 * ★ 为什么只取**最后一条**（而不是把上下文里的用户消息全算新的）：
 *   `agent/pre-step` 的 `decision.messages` 里带的是**这一轮上下文里的用户消息**
 *   （老插件 `src/index.js` 里也是这么用的：「这一轮上下文里出现过任何 user 就算」，
 *   取原话则用 `extractUserText` —— 从后往前找第一条非注入的用户消息）。
 *   ⇒ 上下文里**旧的**用户消息也会在里面，全算成「新消息」就会把一句话记成 N 条。
 *
 * ★ 口径与本仓 `src/goal-card.js` 的 `extractUserText` 一致（**只认最后一条**、跳过注入消息）。
 *   这里自己实现而不 import：goal-card.js 会把 rules.js 整条链拖进来，
 *   而本模块要保持「叶子模块」身份（谁都能 import 它，回放脚本也能单独用）。
 *
 * @param {any[]} messages `agent/pre-step` 的 `decision.messages`。
 * @returns {string} 最后一条真人用户消息的文本；没有返回空串。
 */
export function latestUserTextOf(messages) {
    const list = Array.isArray(messages) ? messages : [];
    for (let i = list.length - 1; i >= 0; i -= 1) {
        const message = list[i];
        if (message === null || typeof message !== 'object') continue;
        const role = String(message.role ?? message.author ?? '').trim().toLowerCase();
        if (role !== 'user' && role !== 'human') continue;
        const text = messageTextOf(message);
        if (text.trim() === '') continue;
        if (isInjectedText(text)) continue; // ★ 宿主注入的消息不算「用户发话」
        return text;
    }
    return '';
}

/**
 * 造一个**会话活动采集器**（事件接线 + 保留窗口）。
 *
 * ★ 用法（detect-runtime 侧）：
 * ```js
 * const collector = createActivityCollector({ maxTurns: 12 });
 * ctx.on('agent/pre-step', async (payload, next) => {
 *     const decision = await next();
 *     collector.onPreStep(payload);           // ← 开一个回合 + 记本回合新到的用户消息
 *     return decision;
 * });
 * ctx.on('tools/pre-execute', async (execution, next) => {
 *     collector.onToolPreExecute(execution);   // ← 记调用开始
 *     return next();
 * });
 * ctx.on('tools/result', (execution, result) => {
 *     collector.onToolResult(execution, result);  // ← 记调用结果
 * });
 * ctx.on('session/event', (session, event) => {
 *     collector.onSessionEvent(session, event);   // ← 记模型正文
 * });
 * ctx.on('agent/turn-stopping', async (payload) => {
 *     const ended = collector.onTurnStopping(payload);          // ← 收尾这一回合
 *     const quotes = collector.takeTurnQuotes(ended.sessionId); // ← 本回合新到的用户原话
 *     //   → 把 ended.turn 与 quotes 交给 message-state 的 settleTurn 判定
 * });
 * ```
 *
 * ★ 四条约定：
 *   ① **每类事件都不抛**：形状不认识就当没这条（宁可漏，不弄崩回合）。
 *   ② **回合 id 取不到就自己编**（`t1`、`t2`…），回合边界照样连续；
 *      宿主给了回合号时**直接用它的**（同一个用户回合的多个模型步共享一个回合号）。
 *   ③ **每个会话各留最近 N 轮**，超出的从最旧的开始丢（内存里，不落盘）。
 *   ④ **原话只在内存里活到本回合结束**（{@link createActivityCollector} 的 `takeTurnQuotes`）：
 *      活动对象里**只有指纹**，原话要交给判定层时单独取一次、取走即清空，绝不落盘。
 *
 * @param {{maxTurns?: number, now?: () => number}} [options] 配置。
 * @returns {object} 采集器。
 */
export function createActivityCollector({ maxTurns = ACTIVITY_DEFAULT_MAX_TURNS, now = Date.now } = {}) {
    const limit = Number.isFinite(Number(maxTurns)) && Number(maxTurns) > 0
        ? Math.floor(Number(maxTurns))
        : ACTIVITY_DEFAULT_MAX_TURNS;
    const clock = typeof now === 'function' ? now : Date.now;
    /** @type {Map<string, {turns: Map<string, object>, order: string[], current: string}>} */
    const sessions = new Map();
    let counter = 0;

    /**
     * 取（没有就建）一个会话的桶。
     * @param {string} sessionId 会话 id。
     * @returns {{turns: Map<string, object>, order: string[], current: string, quotes: string[], lastUserText: string, lastQuoteTurnId: string}} 桶。
     */
    const bucketOf = (sessionId) => {
        const id = String(sessionId ?? '');
        let bucket = sessions.get(id);
        if (bucket === undefined) {
            bucket = {
                turns: new Map(),
                order: [],
                current: '',
                // ★ 本回合**新到的**用户原话（只在内存里活到本回合结束，见 takeTurnQuotes）。
                quotes: [],
                // ★ 上一句用户原话（用来判断「这句是不是新的」）。
                lastUserText: '',
                // ★ 上一轮记过原话的回合 id（宿主给了回合号时按它判「换回合了没」）。
                lastQuoteTurnId: '',
            };
            sessions.set(id, bucket);
        }
        return bucket;
    };

    /**
     * 丢掉超出保留窗口的旧回合（**从最旧的开始**）。
     * @param {{turns: Map<string, object>, order: string[], current: string}} bucket 桶。
     */
    const prune = (bucket) => {
        while (bucket.order.length > limit) {
            const oldest = bucket.order.shift();
            if (oldest === undefined) break;
            bucket.turns.delete(oldest);
        }
    };

    /**
     * 开（或复用）一个回合。
     *
     * @param {string} sessionId 会话 id。
     * @param {{turnId?: string, turnNo?: number, at?: number}} [init] 初始字段。
     * @returns {object} 回合活动对象。
     */
    const startTurn = (sessionId, { turnId = '', turnNo = 0, at = 0 } = {}) => {
        const bucket = bucketOf(sessionId);
        let id = String(turnId ?? '').trim();
        if (id === '') {
            counter += 1;
            id = `t${counter}`;
        }
        let turn = bucket.turns.get(id);
        if (turn === undefined) {
            turn = createTurnActivity({ sessionId, turnId: id, at, turnNo });
            bucket.turns.set(id, turn);
            bucket.order.push(id);
            prune(bucket);
        } else if (Number.isFinite(Number(turnNo)) && Number(turnNo) !== 0) {
            turn.turnNo = Number(turnNo);
        }
        bucket.current = id;
        return turn;
    };

    /**
     * 拿到（必要时新建）这个会话**当前**的回合。
     *
     * @param {string} sessionId 会话 id。
     * @param {{turnId?: string, turnNo?: number, at?: number}} [init] 初始字段。
     * @returns {object} 回合活动对象。
     */
    const currentTurn = (sessionId, init = {}) => {
        const bucket = bucketOf(sessionId);
        if (bucket.current !== '' && bucket.turns.has(bucket.current)) {
            const turn = bucket.turns.get(bucket.current);
            if (init && Number.isFinite(Number(init.turnNo)) && Number(init.turnNo) !== 0) {
                turn.turnNo = Number(init.turnNo);
            }
            return turn;
        }
        return startTurn(sessionId, { at: clock(), ...init });
    };

    return {
        /** 保留窗口（轮）。 */
        maxTurns: limit,

        /**
         * 接线：`agent/pre-step`（开回合 + 记本回合**新到的**用户消息）。
         *
         * ★ ★ 回合边界怎么判（这一步最容易搞错）：
         *   ① 宿主给了回合号（`payload.turn` 数字 / `payload.turn.id`）→ **直接用它**。
         *      `agent/pre-step` 是**每个模型步**发一次，而同一个用户回合里的多个模型步
         *      共享同一个回合号 —— 按它归一，「每回合活动」才是真的「一个用户回合一份」。
         *   ② 宿主没给回合号 → **按「有没有新用户消息」判**：上下文里的用户消息没变 ⇒ 还是同一回合；
         *      变了 ⇒ 新回合。
         *      ★ 不这么兜底会怎样：pre-step 每个模型步都算一个新回合 ⇒ 同一句话被登记 N 次
         *        ⇒ 提醒里同一句话列 N 遍（真机上就是「刷屏」）。
         *
         * @param {any} payload 事件负载。
         * @returns {{sessionId: string, turnId: string, userMessages: number, newMessage: boolean}|null} 处理结果；取不到会话返回 null。
         */
        onPreStep(payload) {
            try {
                const sessionId = sessionIdOfPayload(payload);
                if (sessionId === '') return null;
                const bucket = bucketOf(sessionId);
                const rawTurn = Number(payload?.turn);
                const turnNo = Number.isFinite(rawTurn) ? rawTurn : 0;
                const explicitTurn = turnIdOfPayload(payload);
                const messages = userMessagesOf(payload);
                const latest = latestUserTextOf(payload?.decision?.messages ?? payload?.messages);

                // ① 换回合了没有？
                const turnChanged = explicitTurn !== ''
                    ? bucket.lastQuoteTurnId !== explicitTurn
                    : (latest !== '' && latest !== bucket.lastUserText);

                let turn;
                if (explicitTurn !== '') {
                    turn = startTurn(sessionId, { turnId: explicitTurn, turnNo, at: clock() });
                } else if (bucket.current !== '' && !turnChanged) {
                    turn = currentTurn(sessionId, { turnNo });
                } else {
                    turn = startTurn(sessionId, { turnNo, at: clock() });
                }
                bucket.lastQuoteTurnId = explicitTurn;

                // ② 本回合新到的用户消息：**只记最后那一条真人消息**（上下文里的旧消息不算新的）。
                const known = new Set(turn.userMessages.map((one) => one.fingerprint));
                let newMessage = false;
                if (latest !== '' && !known.has(fingerprintText(latest, 'u'))) {
                    applyUserMessage(turn, { quote: latest, at: clock() });
                    newMessage = true;
                }
                if (turnChanged) bucket.quotes = [];
                if (newMessage) {
                    bucket.quotes.push(latest);
                    bucket.lastUserText = latest;
                }
                return { sessionId, turnId: turn.turnId, userMessages: turn.userMessages.length, newMessage };
            } catch {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
                return null;
            }
        },

        /**
         * 接线：`tools/pre-execute`（记工具调用开始）。
         *
         * @param {any} execution 工具执行对象。
         * @returns {boolean} 记上了返回 true。
         */
        onToolPreExecute(execution) {
            try {
                const sessionId = sessionIdOfPayload(execution);
                if (sessionId === '') return false;
                const tool = toolNameOf(execution);
                if (tool === '') return false;
                const turn = currentTurn(sessionId);
                applyToolStart(turn, { tool, args: toolArgsOf(execution), at: clock() });
                return true;
            } catch {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
                return false;
            }
        },

        /**
         * 接线：`tools/result`（记工具调用结果）。
         *
         * @param {any} execution 工具执行对象。
         * @param {any} result 工具结果。
         * @returns {boolean} 记上了返回 true。
         */
        onToolResult(execution, result) {
            try {
                const sessionId = sessionIdOfPayload(execution);
                if (sessionId === '') return false;
                const tool = toolNameOf(execution);
                if (tool === '') return false;
                const turn = currentTurn(sessionId);
                applyToolResult(turn, {
                    tool,
                    args: toolArgsOf(execution),
                    isError: isErrorResult(result),
                    result,
                    at: clock(),
                });
                return true;
            } catch {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
                return false;
            }
        },

        /**
         * 接线：`session/event`（记模型正文；只认 `assistant/message`）。
         *
         * @param {any} session 会话对象。
         * @param {any} event 会话事件。
         * @returns {boolean} 记上了返回 true。
         */
        onSessionEvent(session, event) {
            try {
                if (event?.type !== 'assistant/message') return false;
                const sessionId = sessionIdOfSession(session)
                    || sessionIdOfPayload(session)
                    || sessionIdOfPayload(event);
                if (sessionId === '') return false;
                const text = assistantTextOf(event.data);
                if (text.trim() === '') return false;
                const turn = currentTurn(sessionId);
                applyAssistantText(turn, { text, at: clock() });
                return true;
            } catch {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
                return false;
            }
        },

        /**
         * 接线：`agent/turn-stopping`（收尾这一回合）。
         *
         * ★ 返回里带 `turn`（回合活动对象本体）—— detect-runtime 判定时**直接把它传下去**
         *   （`store.settleTurn({activity: turn, …})`），不用再按 id 去查一遍（查错了就判错了）。
         *
         * @param {any} payload 事件负载。
         * @returns {{sessionId: string, turnId: string, turn: object}|null} 处理结果。
         */
        onTurnStopping(payload) {
            try {
                const sessionId = sessionIdOfPayload(payload);
                if (sessionId === '') return null;
                const bucket = bucketOf(sessionId);
                const explicit = turnIdOfPayload(payload);
                const turnId = explicit !== '' && bucket.turns.has(explicit) ? explicit : bucket.current;
                if (turnId === '') return null;
                const turn = bucket.turns.get(turnId);
                if (turn === undefined) return null;
                turn.endedAt = clock();
                return { sessionId, turnId, turn };
            } catch {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
                return null;
            }
        },

        /**
         * 取走**本回合新到的用户原话**（取走即清空）。
         *
         * ★ 为什么要专门给这个接口：
         *   活动对象里**只有指纹**（不落原文，这是硬约束），但判定层要拿到原话
         *   （提醒里要列「哪句话没处理」）。所以原话单独放在采集器里，
         *   **只在内存里活到本回合结束** —— 取走一次就清空，绝不落盘、也不进活动对象。
         * ★ 接线：`agent/turn-stopping` 之后立刻取（回合一结束就没人要了）。
         *
         * @param {string} sessionId 会话 id。
         * @returns {string[]} 本回合新到的用户原话（没有就给空数组）。
         */
        takeTurnQuotes(sessionId) {
            try {
                const bucket = bucketOf(String(sessionId ?? ''));
                const quotes = bucket.quotes.slice();
                bucket.quotes = [];
                return quotes;
            } catch {
     // degrade: 读不到 ⇒ 这一格退成空数组（降级）
                return [];
            }
        },

        /**
         * 直接往当前回合里塞一条用户消息（回放脚本用；宿主接线走 `onPreStep`）。
         *
         * @param {string} sessionId 会话 id。
         * @param {{quote?: string, at?: number, turnId?: string}} input 用户原话。
         * @returns {object|null} 回合活动对象；取不到会话返回 null。
         */
        recordUserMessage(sessionId, { quote = '', at = 0, turnId = '' } = {}) {
            try {
                const id = String(sessionId ?? '');
                if (id === '') return null;
                const turn = turnId !== ''
                    ? startTurn(id, { turnId, at: clock() })
                    : currentTurn(id, { at: clock() });
                applyUserMessage(turn, { quote, at: at || clock() });
                // ★ 原话也进「本回合原话」缓冲（回放脚本要跟真机走同一条路：
                //   判定层拿到的原话一律从 takeTurnQuotes 取，不许从别处拿）。
                if (String(quote ?? '').trim() !== '') {
                    const bucket = bucketOf(id);
                    bucket.quotes.push(String(quote));
                    bucket.lastUserText = String(quote);
                }
                return turn;
            } catch {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
                return null;
            }
        },

        /**
         * 直接往当前回合里塞一段模型正文（回放脚本用）。
         *
         * @param {string} sessionId 会话 id。
         * @param {{text?: string, at?: number}} input 正文。
         * @returns {object|null} 回合活动对象。
         */
        recordAssistantText(sessionId, { text = '', at = 0 } = {}) {
            try {
                const id = String(sessionId ?? '');
                if (id === '') return null;
                const turn = currentTurn(id, { at: clock() });
                applyAssistantText(turn, { text, at: at || clock() });
                return turn;
            } catch {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
                return null;
            }
        },

        /**
         * 直接往当前回合里塞一次工具调用结果（回放脚本用）。
         *
         * @param {string} sessionId 会话 id。
         * @param {{tool?: string, args?: any, isError?: boolean, result?: any, at?: number}} input 调用。
         * @returns {object|null} 回合活动对象。
         */
        recordToolResult(sessionId, { tool = '', args = null, isError = false, result = null, at = 0 } = {}) {
            try {
                const id = String(sessionId ?? '');
                if (id === '') return null;
                const turn = currentTurn(id, { at: clock() });
                applyToolResult(turn, { tool, args, isError, result, at: at || clock() });
                return turn;
            } catch {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
                return null;
            }
        },

        /**
         * 取某个回合的活动对象。
         *
         * @param {string} sessionId 会话 id。
         * @param {string} [turnId] 回合 id；不给就是当前回合。
         * @returns {object|null} 回合活动对象；没有返回 null。
         */
        getTurn(sessionId, turnId = '') {
            try {
                const bucket = bucketOf(String(sessionId ?? ''));
                const id = String(turnId ?? '') !== '' ? String(turnId) : bucket.current;
                if (id === '') return null;
                return bucket.turns.get(id) ?? null;
            } catch {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
                return null;
            }
        },

        /**
         * 取这个会话**最近 N 轮**的活动（**按时间正序**，最后一个是当前回合）。
         *
         * @param {string} sessionId 会话 id。
         * @returns {object[]} 回合活动列表。
         */
        listTurns(sessionId) {
            try {
                const bucket = bucketOf(String(sessionId ?? ''));
                const out = [];
                for (const id of bucket.order) {
                    const turn = bucket.turns.get(id);
                    if (turn !== undefined) out.push(turn);
                }
                return out;
            } catch {
     // degrade: 读不到 ⇒ 这一格退成空数组（降级）
                return [];
            }
        },

        /**
         * 清空内存（会话结束 / 插件卸载时调）。
         *
         * @returns {void}
         */
        reset() {
            sessions.clear();
        },
    };
}
