/**
 * 轮次控制 · 软提示的判定内核（**纯函数零件，本单不接线**）。
 *
 * ★ 这份文件解决的是什么（用户原话）：
 *   「轮次控制不是软提示吗？……通过语义判断……不止用户发话的时候，主代理自己说话也算。」
 *   「主代理说话的部分……需要主代理二次一下，比如先注入一条『检测到你自我验收没通过』，
 *     如果属实请输出一条『自我验收未通过』才记录算一次。」
 *   「准确的表达不是用户驳回自己，而是自己主代理干这个活（指派子代理干和主代理自己干都算）
 *     干了几次都没干好。」
 *
 *   → 所以「没干好」有**两个来源**：主代理自己的自我验收没通过（模型自认）、
 *     用户不认（用户驳回）。两个来源都先**二次确认**再计数：
 *     被提醒一次不等于事实成立，得让模型自己复述一遍（输出标记行）才算数。
 *     这就是下面两个**标记词常量**存在的全部理由 ——
 *     注入文案要求模型**原样输出**这两个字符串，靠它们来认，比任何自然语言语义判断都稳。
 *
 * ★ 软提示 = **只提醒、不拦截**（真拦截是另一条路）。
 *   所以第三段文案必须把「这是提醒，不是拦截」写死在明面上 ——
 *   否则模型看到提醒会以为要停下来交作业，反而把节奏拖慢。
 *
 * ★ 为什么整份文件是纯函数（不碰磁盘、不发网络、不读全局配置）：
 *   这一层做的是**判定**，判定的输入必须是**给定的文本**。
 *   一旦掺进环境读取，同一份输入在不同机器 / 不同时刻会给出不同结论，
 *   用例就没法稳定复现 —— 而「模型到底说不说那句标记」这件事本身就有随机性，
 *   判定层再引入噪声，这条链路就没法验收了。
 */

/**
 * 协议标记词（**逐字照抄，不许改措辞、不许加空格**）。
 *
 * ★ 为什么这两个词能当协议用：
 *   判定方（本文件）跟被判定方（模型）之间没有别的信道 ——
 *   模型只能通过**正文里的这几个字**告诉判定方「我确认了」。
 *   所以措辞一旦漂移（改成「自我验收没通过」多一个字、少一个空格），
 *   整条链路会静默失效：判定永远不命中，计数永远不涨，看起来像「提醒没起作用」。
 *   措辞是**接口的一部分**，不是文案。
 */
export const SELF_ACCEPT_FAIL_MARKER = '自我验收未通过';
export const USER_REJECT_MARKER = '用户验收未通过';

/**
 * detail 的最大长度（字符）。
 *
 * ★ 为什么截断：detail 是要被人读的一句「哪里没达预期」，
 *   模型有可能把整篇日志粘在标记后面 —— 不截断的话，注入文案会被撑爆，
 *   反而把「到底哪里没做好」这条关键信息淹没掉。
 */
const MAX_DETAIL_LENGTH = 200;

/**
 * 用户驳回的**明确**词表（命中即 level='explicit'）。
 *
 * ★ 为什么分两档（explicit / vague）：
 *   用户说「不对」「重做」是**明确否认**，几乎不可能是客套；
 *   用户说「是不是」「你确定」是**犹疑**，可能只是随口一问。
 *   两者的分量差很远，混成一档会让阈值形同虚设（随口问一句就记一次），
 *   或者反过来让真否认被当成闲聊。
 *
 * ★ 为什么 explicit 优先于 vague：
 *   「是不是不对」这种话里同时有两档的词。**明确否认优先** ——
 *   一句话里只要出现明确否认词，就按明确否认算（vague 只是附带的犹疑语气）。
 *   反过来会把「重做，这是不是又错了？」判成 vague，用户明明在否认却只记了半次。
 *
 * ★ 为什么是**逐词包含**匹配、不做分词：
 *   这一层要的是「稳」不是「准」。分词/语义会把「这样行吗？」判得更准，
 *   但也会在「不是我要的」这种句子里切错边界。包含匹配零误切、零漏判、
 *   可解释、可复核 —— 判错了人一眼能看出来是哪条规则命中的。
 */
const EXPLICIT_REJECT_WORDS = Object.freeze([
  '不对',
  '错了',
  '不行',
  '重做',
  '重来',
  '还是不对',
  '没修好',
  '没有修好',
  '没做',
  '漏了',
  '又坏了',
  '你搞错了',
  '我说的不是这个',
  '不是我要的',
  // 英文明确否认 / 驳回（按词边界、大小写不敏感，不误伤更长单词）。
  'wrong',
  'incorrect',
  "that's wrong",
  "that's incorrect",
  'not correct',
  'not right',
  'not what i wanted',
  'not what i asked for',
  'not what i meant',
  "that's not what i wanted",
  "that's not what i asked for",
  'redo',
  'do it again',
  'try again',
  'start over',
  'rework',
  'fix it',
  'still not fixed',
  'not fixed',
  'still broken',
  'broken',
  'still failing',
  'failed',
  'still not working',
  'not working',
  "doesn't work",
  'does not work',
  'doesnt work',
  "didn't work",
  'didnt work',
  "isn't working",
  'isnt working',
  "won't work",
  'wont work',
  'still wrong',
  'you misunderstood',
  'misunderstood',
  'you got it wrong',
  'not yet',
  'not done',
]);

/**
 * 用户驳回的**含糊**词表（没命中 explicit 时才用，命中即 level='vague'）。
 *
 * ★ 为什么含糊也要留一档：
 *   删掉它，「是不是」「你确定」这类话会被当成完全没意见，
 *   于是模型连着几次把用户明显不满意的东西交上来，插件一声不吭。
 *   含糊档就是「这里有信号、但分量不足以当回事」的位置。
 *
 * ★ `嗯…` 与 `嗯...` 是**两个不同的写法**（一个中文省略号、一个三个英文点），
 *   都得认 —— 输入是用户随手打的，形态不可控。
 */
const VAGUE_REJECT_WORDS = Object.freeze([
  '这样行吗',
  '是不是',
  '你确定',
  '好像不对',
  '有点问题',
  '怪怪的',
  '嗯…',
  '嗯...',
  // 英文含糊 / 犹疑（词边界、大小写不敏感）。
  'how does this work',
  'how does it work',
  'how do i use this',
  'how do i use it',
  'are you sure',
  'is this right',
  'is that right',
  'does this work',
  'does that work',
  'seems off',
  'looks off',
  'looks odd',
  'looks weird',
  'not sure',
  'unsure',
  'questionable',
  'suspicious',
  'i guess',
  'hmm',
  'hmmm',
]);

/**
 * 判定主代理这一轮**自我验收没通过**。
 *
 * ★ 判据：正文里出现标记词 `自我验收未通过` 就算命中（**任何位置**都算）。
 *   之所以不要求「标记行必须独占一行」：模型很可能把标记写在句子里
 *   （「我检查了三处，自我验收未通过 —— 少了空指针处理」）。
 *   要求独占一行会把真实命中挡掉，而漏判比误判更危险 ——
 *   漏判 = 提醒了但永远不计数 = 这条机制静默失效，用户看不出问题在哪。
 *
 * ★ detail 为什么取「同一行后面那段」：
 *   模型把标记写在哪一行，它对这件事的说明通常也写在那一行；
 *   跨行去取会把后面别的段落一起捞进来，噪声大。
 *
 * @param {unknown} replyText 主代理这一轮的正文。
 * @returns {{hit: boolean, detail: string}} hit=是否命中；detail=标记同一行后面的原文（最多 200 字）。
 */
export function judgeSelfAcceptFail(replyText) {
  // 非字符串 / 空串 → 一律「没命中、没细节」。
  // ★ 为什么不抛错：判定函数被调到的地方（宿主回调）没有 try/catch 兜底，
  //   一个空值把整条链路炸掉，比漏判一次严重得多。
  if (typeof replyText !== 'string' || replyText.length === 0) {
    return { hit: false, detail: '' };
  }

  const markerIndex = replyText.indexOf(SELF_ACCEPT_FAIL_MARKER);
  if (markerIndex < 0) {
    return { hit: false, detail: '' };
  }

  // 只看标记**之后**的同一行：找第一个换行符（兼容 \n / \r\n / \r）。
  const afterMarker = replyText.slice(markerIndex + SELF_ACCEPT_FAIL_MARKER.length);
  const lineBreak = afterMarker.search(/\r\n|\r|\n/);
  const sameLine = lineBreak >= 0 ? afterMarker.slice(0, lineBreak) : afterMarker;

  // 先去首尾空白再截断 —— 截断优先会让末尾变成半个字/半个标点。
  const detail = sameLine.trim().slice(0, MAX_DETAIL_LENGTH);
  return { hit: true, detail };
}

/**
 * 判定用户这一轮**表达了不认**。
 *
 * ★ 为什么不叫「用户驳回」：用户不是在驳回模型，而是在说「这没达到我要的」。
 *   措辞上要跟「自我验收未通过」区分开 —— 一个是模型自认，一个是用户表态，
 *   两者的证据强度和责任归属都不一样。
 *
 * @param {unknown} userText 用户这一轮的原文。
 * @returns {{level: 'none'|'explicit'|'vague', reason: string}}
 *   level=explicit 明确否认 / vague 含糊犹疑 / none 没信号；
 *   reason=命中了哪个词（形如「命中「不对」」），没命中时是空串。
 */
/**
 * ★★ 排除表：命中即判 none，**先于一切命中表**。
 *
 * 为什么需要它：中文没有词边界，`includes` 是纯子串匹配，短词会被长词/别的语境包住。
 * 实测两个**真有害**的误伤：
 *   「这行不行」→ 含「不行」→ 判成驳回，可用户是在问代码那一行
 *   「还没做」  → 含「没做」→ 判成驳回，可这是时态句「还没做，等下做」
 *
 * ★ 为什么只放两条：软提示是「只提醒、不拦」，误报一次的代价只是多提醒一句话；
 *   而排除表每加一条都可能**吃掉真抱怨**——「这行不行」是技术问句，但「这样行不行」
 *   就是真抱怨，所以只能排除带指示代词的具体说法，不能排除「行不行」本身。
 */
const NOT_REJECT_PATTERNS = Object.freeze([
    '还没做',
    '这行不行',
    '那行不行',
    'nothing wrong',
    'not wrong',
    'anything wrong',
    'what went wrong',
    // 英文否定语境：字面含 broken / redo 等，但整句不是驳回。
    'not broken',
    'no redo needed',
    'no need to redo',
    'nothing to fix',
    'no fix needed',
]);

/** 单条词/短语匹配：中文沿用子串；英文按词边界、大小写不敏感（不误伤更长单词）。 */
function rejectPhraseMatches(text, phrase) {
  if (!/^[\x20-\x7e]+$/u.test(phrase)) return text.includes(phrase);
  const pattern = phrase
    .replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
    .replace(/['\u2019]/g, "['\u2019]")
    .replace(/ /g, '\\s+');
  return new RegExp(`(?<![A-Za-z0-9_])${pattern}(?![A-Za-z0-9_])`, 'iu').test(text);
}

export function judgeUserReject(userText) {
  if (typeof userText !== 'string' || userText.length === 0) {
    return { level: 'none', reason: '' };
  }

  // ★★ 2026-11-26 修规格 bug（子代理交付时点出、主代理实测确认）：
  //   中文没有词边界，`includes` 是纯子串匹配，所以「短词被长词包围」躲不掉。
  //   实测两个**真有害**的误伤（其余误伤最多让提醒多响一次，不值得为它加复杂度）：
  //     「这行不行」→ 命中「不行」判成驳回   → 其实是在问代码那一行，不是驳回交付
  //     「还没做」  → 命中「没做」判成驳回   → 时态句「还没做，等下做」，不是驳回
  //   ⇒ 加一张**排除表**，命中就判 none，**先于一切**（排除比命中优先，否则排除不掉）。
  for (const phrase of NOT_REJECT_PATTERNS) {
    if (rejectPhraseMatches(userText, phrase)) {
      return { level: 'none', reason: '' };
    }
  }

  // ★ 顺序很重要：先把整段文本扫一遍 explicit，**全都不命中**才去看 vague。
  //   「是不是不对」这类句子必须判成 explicit（明确否认优先）。
  //   ★ 已知代价：vague 表里的「好像不对」含 explicit 的「不对」，所以它**永远**判 explicit。
  //     这个结果是合理的（用户说「好像不对」确实是在说不对，多记一次不算冤），故不特殊处理；
  //     若哪天要让它进 vague，得改成跨表最长优先，而那会反过来把「是不是不对」也拖进 vague。
  for (const word of EXPLICIT_REJECT_WORDS) {
    if (rejectPhraseMatches(userText, word)) {
      return { level: 'explicit', reason: `命中「${word}」` };
    }
  }

  for (const word of VAGUE_REJECT_WORDS) {
    if (rejectPhraseMatches(userText, word)) {
      return { level: 'vague', reason: `命中「${word}」` };
    }
  }

  return { level: 'none', reason: '' };
}

/**
 * 造一个「没干好」的次数计数器（**每个会话一份，内存态**）。
 *
 * ★ 为什么要做成工厂而不是模块级变量：
 *   模块级状态在同一个进程里跨会话存活 —— DSH 重启后残留的旧计数
 *   会在新会话的第一轮里冒出来、凭空多记一次。
 *   放进工厂里，调用方（接线那一层）一挂载就是干净的一份。
 *
 * ★ 为什么计数是纯内存（不落盘）：
 *   这一层记的是「这一轮对话里连着几次没干好」，是**会话内**的现象；
 *   落盘会把上一场对话的尾巴带进下一场，用户看到「你才第一次干就说我三次没干好」。
 *
 * @param {{threshold?: number}} [options]
 *   threshold=几次算「到阈值」；传的不是正整数（非整数 / 0 / 负数 / 字符串 / 缺省）一律回落 3。
 * @returns {{hit: () => number, count: () => number, reached: () => boolean, reset: () => void, threshold: number}}
 *   hit=记一次并返回累计数；count=当前累计数；reached=是否已达阈值；reset=归零。
 */
export function createShortfallCounter({ threshold = 3 } = {}) {
  // ★ 非法阈值回落 3，而不是抛错也不是照用：
  //   照用（比如 threshold=0）等于「一上来就达阈值」，直接变成拦截器 —— 与「软提示」的定位相反；
  //   抛错则会让插件整个挂掉。回落 3 = 回到本仓既有的默认口径（见 stuck.js 的 threshold: 3）。
  const limit = Number.isInteger(threshold) && threshold > 0 ? threshold : 3;

  /** 累计命中次数。 */
  let count = 0;

  return {
    /** 本计数器实际生效的阈值（非法入参回落后是 3）。 */
    threshold: limit,

    /**
     * 记一次「没干好」，返回累计数。
     * @returns {number} 记完之后的累计数。
     */
    hit() {
      count += 1;
      return count;
    },

    /**
     * 当前累计数。
     * @returns {number}
     */
    count() {
      return count;
    },

    /**
     * 是否已达阈值（>= limit）。
     * @returns {boolean}
     */
    reached() {
      return count >= limit;
    },

    /**
     * 归零（这一轮干好了 / 用户撤回了不满 → 重新开始数）。
     * @returns {void}
     */
    reset() {
      count = 0;
    },
  };
}

/**
 * 二次确认文案（自我验收这一侧）。
 *
 * ★ 为什么要有「二次确认」这一步：
 *   插件只能**猜**模型这次是不是没干好，猜错就直接计数 = 冤枉模型。
 *   所以先提醒一次，让模型自己复述（输出一行标记）—— 说了才算数。
 *   这也是「如果属实」「如果不属实，不用输出」两句必须同时出现的原因：
 *   只说「如果属实请输出」而不给「不属实怎么办」，模型会以为**必须**输出，
 *   于是每次都被迫认一次错，计数照样涨 —— 二次确认就白设了。
 *
 * @returns {string}
 */
export function selfAcceptConfirmText() {
  return [
    '【自我验收 · 二次确认】',
    '刚才那一次交付，你自己说没有通过验收。请你再确认一次：',
    `如果属实，请输出一行：${SELF_ACCEPT_FAIL_MARKER} —— 具体做了什么、哪里没达预期`,
    '如果不属实，不用输出任何内容（这一轮不会因此记一次）。',
  ].join('\n');
}

/**
 * 二次确认文案（用户不认这一侧）。
 *
 * ★ 为什么与自我验收**分成两条**而不是合并成一条：
 *   证据来源不同（模型自认 vs 用户表态）、要写的原因不同（模型要说明自己哪里没做好，
 *   要说明用户的哪句话没被满足）、后续动作也不同。
 *   合并成一条会让模型分不清现在要交代的是哪一侧，写出来的说明对不上号。
 *
 * @returns {string}
 */
export function userRejectConfirmText() {
  return [
    '【用户验收 · 二次确认】',
    '用户刚刚对这次的交付表示了不认。请你再确认一次：',
    `如果属实，请输出一行：${USER_REJECT_MARKER} —— 用户的哪句话、没达到什么预期`,
    '如果不属实，不用输出任何内容（这一轮不会因此记一次）。',
  ].join('\n');
}

/**
 * 达阈值时的提醒文案（软提示）。
 *
 * ★ 为什么必须写明「这是提醒、不是拦截」：
 *   软提示的全部意义就是**不改变流程**。模型看到提醒如果误以为「要被拦了」，
 *   会立刻转入交作业模式（长篇解释、反复确认），反而把节奏拖慢 ——
 *   那就变成了另一种拦截。
 *
 * ★ 为什么必须给出「回看哪一条」：
 *   只报「你已经三次没干好」没有用 —— 模型不知道该修哪一处，
 *   下一轮大概率换个说法把同样的活再干一遍，计数继续涨、问题原地不动。
 *   点名「最早没做好的那一条」，它才知道该去核对的是**具体哪一次**。
 *
 * @param {number} count 当前累计次数。
 * @param {number} threshold 阈值。
 * @returns {string}
 */
export function shortfallNoticeText(count, threshold) {
  return [
    '【轮次控制 · 软提示】',
    `这件事累计已经没干好 ${count} 次（阈值 ${threshold} 次）。`,
    '这是提醒，不是拦截：这一轮照常做事，不会被拦下。',
    `请回看上面 ${count} 次里最早没做好的那一条——它具体哪里没达预期？`,
    '把那一条改对，而不是换个说法把同样的活再干一遍。',
  ].join('\n');
}
