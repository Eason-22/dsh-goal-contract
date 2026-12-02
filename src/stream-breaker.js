// ── 轮次控制 · ③ 文本重复：从 `llm/stream` 内部截断，让回合**正常结束** ──────────
//
// 为什么不是 `agent.cancel`：
//   取消会让回合以「中止」收尾，用户看到的是「它自己停了」——既没有结束的痕迹，
//   也没有可读的原因。截断流则让回合按 loop 的普通路径以 `completed` 收尾，
//   会话存活、可直接继续，已产生的文本以 block 形式落盘。
//
// 判据照抄 dsh-loop-guard（`src/index.ts` 的 `TextRepetitionDetector`）：
//   **连续 N 个规范化后完全相同的 `text-delta`** 就触发，默认 N = 60。
//   为什么不是行级判据：模型的流式输出经常是碎片（「好。」「执行。」轮转），
//   一个 delta 里根本不含换行，按行切永远等不到「整行重复」。
//   对方实测过：行级/字符级各有盲区，先照抄它验证过的那一条，不自行发挥。
//
// **2026-11-28 补一条**：抄来的那条只看「整条 delta 规范化后完全相同」，而这次事故
// 是模型在 **reasoning 通道**里把同一个 8~9 字符单元连续刷了 699 次 —— reasoning 的
// 分片碎成 1~5 个字符，规范化后多半是空串，那条判据一个都没吃到。
// 所以补了「尾部连续周期重复」这条（见下面 detectCycleRepeat / createCycleDetector），
// 并把 reasoning-delta 也纳入计数。两条判据任一命中即算命中。
//
// 三条硬约束（全部来自实测踩坑，见 docs/llm-stream-break-contract.md）：
//   ① 有 tool-call 块开着时**不许切** —— 闭合它会提交半截调用并被执行；
//      不闭合，BlockAssembler 也会从 delta 组装出同样的半截调用。两种都会跑一个
//      参数是截断 JSON 的工具，所以这种情况下宁可放弃这次切。
//   ② 必须**显式** yield `finish` —— 否则 assembler 自己兜底 `stop`，
//      「故意切」和「流自然耗尽」就分不出来了。
//   ③ 用 `stop`，**绝不用** `error` —— `error` finish 会让渲染器拿不到
//      `assistant/message`，抛 `withdrew materialized target "chat"`，既崩界面又无法续跑。
//
// 零依赖：本文件**不 import** 任何 `@deepseek-ai/*`。

/**
 * 连续相同 `text-delta` 的默认阈值。
 *
 * 起点抄自 dsh-loop-guard 的 `maxRepeatedText` 默认值（60，它按真实会话标定过）。
 * **2026-11-27 用户指定改成 30** —— 他认为 60 太大、卡死时要等太久才拦。
 * 30 意味着「同一句话连续刷 30 次」就停，比 60 早一半；正常对话仍远达不到。
 */
export const DEFAULT_DELTA_REPEAT_MAX = 30;

/**
 * 把一段 delta 规范化后再比较。
 *
 * 只做两件事：去掉首尾空白、把内部连续空白压成一个空格。
 * **不**做大小写折叠、**不**做标点归一 —— 那些会让「正常改写」被误判成重复，
 * 而对方用纯字符串相等标定过阈值，改了就失去它的实测依据。
 *
 * @param {unknown} text 原始 delta 文本
 * @returns {string} 规范化后的文本（可能为空串）
 */
export function normalizeDelta(text) {
  if (typeof text !== 'string') return '';
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * 把阈值解析成可用的数字。**两条判据共用这一份口径。**
 *
 * ★ 显式关闭（Infinity）和「值无效」必须走两条路。
 *   前者是 index.js 在开关关掉时**主动**传下来的（见 index.js「关着时给 Infinity ⇒ 永不命中」），
 *   必须原样保留成 Infinity；若走兜底分支，`Number.isFinite(Infinity) === false`
 *   会把它当成「没配」并填 DEFAULT_DELTA_REPEAT_MAX，于是**开关关掉了却照样会截断**。
 *
 * @param {unknown} max
 * @returns {number} `Infinity`（显式关闭）或一个 ≥1 的整数
 */
function resolveRepeatLimit(max) {
  if (max === Number.POSITIVE_INFINITY) return Number.POSITIVE_INFINITY;
  if (Number.isFinite(max) && max >= 1) return Math.floor(max);
  return DEFAULT_DELTA_REPEAT_MAX;
}

/**
 * 连续相同 delta 的计数器。
 *
 * 语义完全对齐 dsh-loop-guard 的 `TextRepetitionDetector.push()`：
 * 每次喂一个 delta，相同就 +1、不同就归 1；返回是否达到阈值。
 */
export function createDeltaCounter(max) {
  // ★ 显式关闭（Infinity）和「值无效」必须走两条路 —— 口径见 resolveRepeatLimit。
  const limit = resolveRepeatLimit(max);
  let last = null;
  let count = 0;
  return {
    /** 喂一个 delta，返回是否已达阈值。空 delta 不参与计数也不清零。 */
    push(text) {
      const norm = normalizeDelta(text);
      if (norm === '') return false;
      if (norm === last) count += 1;
      else { last = norm; count = 1; }
      return count >= limit;
    },
    /** 当前连续相同的次数（用于日志 / 提示）。 */
    get count() { return count; },
    /** 当前连续相同的那个 delta（用于提示模型「你在重复什么」）。 */
    get unit() { return last; },
    get limit() { return limit; },
  };
}

// ── 尾部「连续周期重复」判据（2026-11-28 新增） ──────────────────────────
//
// 事故复盘：模型在 **reasoning 通道**里把 `\n\n**做。**` 这个 8~9 字符的单元
// 连续重复了 699 次（turn 458 step 1，2400 个 reasoning 分片，text 分片 0 个），
// 而旧判据只看「整条 delta 规范化后完全相同」—— reasoning 的分片碎成 1~5 个字符，
// 规范化后多半是空串，旧判据一个都没吃到。
//
// 这条判据换个问法：**只看尾巴** —— 末尾是不是同一个 L 字符单元连续重复了 N 次？
// L 取 3..64（单元下限 3：单字符刷屏交给原判据；上限 64：再长就不像「一个单元」了）。
//
// ★ 只认连续，绝不累计：中间插进任何不匹配的内容，周期立刻断掉重新数；
//   计数不跨 delta、跨 block、跨 step。

/** 实义字符（字母 / 数字 / 汉字）—— `------` / `|---|` 这种一个都没有。 */
const MEANINGFUL_CHAR_RE = /[\p{L}\p{N}]/u;

/** 周期判据的单元长度下限：单字符刷屏（「0」「|」）归原判据管。 */
export const MIN_CYCLE_UNIT_LEN = 3;
/** 周期判据的单元长度上限。 */
export const MAX_CYCLE_UNIT_LEN = 64;
/** 报给模型 / 写进日志的重复单元最多留多少字符。 */
export const MAX_CYCLE_UNIT_PREVIEW = 40;

/**
 * 在一段文本的**尾部**找「同一个 L 字符单元连续重复」的段。
 *
 * 判据：末尾能凑出 `minCount` 个完全相同的 L 字符块 ⇒ 命中。
 * 只取**最小**的 L（最小周期）：`ABCABCABC` 报出来的是 `ABC` 而不是 `ABCABC`。
 *
 * @param {string} text
 * @param {{minCount?: number, minLen?: number, maxLen?: number}} [options]
 *        minCount：至少要连续几个单元（默认 2）。
 * @returns {{count: number, unit: string, kind: 'cycle'} | null}
 */
/**
 * 判断一个「周期单元」算不算**有意义的重复**（防误判，2026-12-02 修）。
 *
 * ★ 为什么必须有这一道闸：`detectCycleRepeat` 只看「末尾是否按某周期重复」，
 *   而 **markdown 表格分隔行本身就是周期串** —— `|---|---|---|` 的周期是 5，
 *   一张 30 列的表格末尾正好凑够 30 次重复 ⇒ 被当成「模型在刷屏」直接截断会话。
 *   同一个插件里 interrupt.js 的 detectTextRepeat **早就有这道闸**（它排除表格线），
 *   但那条判据只跑 session/event 路径，**真正截断会话的是本文件** —— 闸丢了。
 *
 * 两条判据（都要过）：
 *   ① ≥2 个**不同字符**（`------` 只有 1 个 → 直接否）；
 *   ② **至少含 1 个实义字符**（字母 / 数字 / 汉字；`|---|` 一个都没有 → 直接否）。
 *
 * ★★ 为什么第②条是「至少 1 个」而不是 interrupt.js 的「≥30%」（2026-12-02 真机回归）：
 *   一开始照抄了 30% 那条，结果把**真实死循环**也过滤掉了 —— 事故单元是
 *   `\n\n**做。**`（8 个字符里只有 1 个汉字 `做`，占比 12.5%），于是夹具 458/459
 *   两例（真刷了 699 / 920 次）全部不再命中，测试当场变红。
 *   ⇒ 单元里的装饰符（`\n` / `**`）本来就多，按比例算会误杀真问题；
 *     **只有「整块全是排版符号」才算假重复** —— 那条判据既挡住了 `|---|` 表格线，
 *     也放过了 `\n\n**做。**` 这种真实刷屏。
 *
 * ★ 不合格时调用方必须 `continue` 试下一个周期，**不能直接 return null** ——
 *   同一段尾巴里可能既有表格（长周期）又有真死循环（短周期），别让表格挡掉真问题。
 *
 * @param {string} unit 候选周期单元（完整 p 个字符，**不要先截断**）。
 * @returns {boolean} 能不能算「有意义的重复」。
 */
function isMeaningfulCycleUnit(unit) {
    if (typeof unit !== 'string' || unit === '') return false;
    const chars = Array.from(unit);
    if (chars.length === 0) return false;
    if (new Set(chars).size < 2) return false;
    // 只要有一个实义字符（字母 / 数字 / 汉字）就算「有意义的重复」；
    // 整块全是排版符号（`|---|` / `===` / `...`）才算假重复。
    // ★ 不能按比例算（30% 会把 `\n\n**做。**` 这种真实刷屏误杀，见上方注释）。
    for (const ch of chars) {
        if (MEANINGFUL_CHAR_RE.test(ch)) return true;
    }
    return false;
}
export function detectCycleRepeat(text, options = {}) {
  if (typeof text !== 'string' || text === '') return null;
  const minCount = Number.isFinite(options.minCount) && options.minCount >= 1
    ? Math.floor(options.minCount) : 2;
  const minLen = Number.isFinite(options.minLen) && options.minLen >= 1
    ? Math.floor(options.minLen) : MIN_CYCLE_UNIT_LEN;
  const maxLen = Number.isFinite(options.maxLen) && options.maxLen >= minLen
    ? Math.floor(options.maxLen) : MAX_CYCLE_UNIT_LEN;
  const len = text.length;
  for (let p = minLen; p <= maxLen; p += 1) {
    const need = minCount * p;
    // p 越大 need 越大；长度不够就不用往下试了。
    if (len < need) break;
    // 末尾 need 个字符是不是以 p 为周期？错的 p 几乎第一格就露馅（成本 O(1)）。
    let ok = true;
    for (let j = len - 1; j >= len - need + p; j -= 1) {
      if (text[j] !== text[j - p]) { ok = false; break; }
    }
    if (!ok) continue;
    // 命中：往回找周期后缀的起点 → 真实的连续次数 + 重复单元。
    let start = len - 1;
    while (start >= p && text[start] === text[start - p]) start -= 1;
    // 关系在 start 处断了 ⇒ 周期段从 start-p+1 开始（起点允许是半个单元）。
    const regionStart = start >= p ? start - p + 1 : 0;
    const count = Math.floor((len - regionStart) / p);
    // ★★★ 防误判（2026-12-02 修）：表格分隔行 / 纯符号单元**不算**重复。
    //   不合格就 continue 试下一个周期 —— 别让「表格」挡掉同一段尾巴里的真死循环。
    //   用**完整 p 个字符**判定，不能用截断后的 unit（截断会改变比例）。
    if (!isMeaningfulCycleUnit(text.slice(len - p))) continue;
    // 单元取**末尾这 p 个字符**：模型最后正在重复的那一段（不是某次旋转）。
    const unit = text.slice(len - p).slice(0, MAX_CYCLE_UNIT_PREVIEW);
    return { count, unit, kind: 'cycle' };
  }
  return null;
}

/**
 * 造一个「尾部连续周期重复」检测器（**每个 block 一个**）。
 *
 * 它只维护该 block 已输出文本的**尾部窗口**（最近 `limit * MAX_CYCLE_UNIT_LEN`
 * 个字符，不无限增长），每次喂一段文本就问一遍：
 * 「末尾是不是同一个 L 字符单元连续重复了 ≥ limit 次？」
 *
 * @param {number} [max] 阈值；`Infinity` 表示显式关闭 ⇒ 永不命中。
 * @returns {{push(text: string): {count: number, unit: string, kind: 'cycle'} | null,
 *            count: number, unit: string, limit: number}}
 */
export function createCycleDetector(max) {
  const limit = resolveRepeatLimit(max);
  const windowSize = Number.isFinite(limit)
    ? Math.max(limit * MAX_CYCLE_UNIT_LEN, MAX_CYCLE_UNIT_LEN)
    : MAX_CYCLE_UNIT_LEN;
  let tail = '';
  let hit = null;
  return {
    /** 喂一段文本；命中返回 { count, unit, kind: 'cycle' }，没命中返回 null。 */
    push(text) {
      if (hit !== null) return hit;                       // 已命中就不再重算
      if (limit === Number.POSITIVE_INFINITY) return null; // 显式关闭 ⇒ 永不命中
      if (typeof text !== 'string' || text === '') return null;
      tail += text;
      if (tail.length > windowSize) tail = tail.slice(tail.length - windowSize);
      const found = detectCycleRepeat(tail, { minCount: limit });
      if (found !== null) hit = found;
      return hit;
    },
    /** 命中时的连续次数（没命中过是 0）。 */
    get count() { return hit === null ? 0 : hit.count; },
    /** 命中时的重复单元（没命中过是空串）。 */
    get unit() { return hit === null ? '' : hit.unit; },
    get limit() { return limit; },
  };
}

/**
 * 造一个 `llm/stream` 监听器。
 *
 * @param {object} deps
 * @param {(options: any) => any} deps.getAgent        `options` → agent（拿不到返回 undefined）
 * @param {number} [deps.max]                          连续相同 delta 的阈值，缺省 60
 * @param {(options: any) => boolean} [deps.isAgentLoopRequest]
 *        可选精确过滤器；缺省时退化为「有 sessionId」。
 * @param {(agent: any, detail: {count: number, unit: string, kind: 'cycle' | 'same'}) => void} [deps.onBreak]
 *        截断成功后回调，用来给模型发纠偏提示。
 *        `kind` 区分命中的是哪条判据：`'same'` = 整条 delta 规范化后连续相同；
 *        `'cycle'` = 尾部同一单元连续周期重复（这次事故的形态）。
 * @param {object} [deps.logger]
 * @returns {(options: any, next: () => AsyncIterable<any>) => AsyncIterable<any>}
 */
export function createStreamBreaker({ getAgent, max, isAgentLoopRequest, onBreak, logger }) {
  return function onStream(options, next) {
    // ── 过滤：只处理能定位到活 agent 的调用 ────────────────────────────────
    // 没有这层过滤，工具流、replay 等无关调用也会被包进来（白白累积计数）。
    if (typeof isAgentLoopRequest === 'function' && !isAgentLoopRequest(options)) return next();
    const sessionId = options?.sessionId;
    if (sessionId === undefined || sessionId === null) return next();
    const agent = typeof getAgent === 'function' ? getAgent(sessionId) : undefined;
    if (agent === undefined || agent === null) return next();

    return (async function* guarded() {
      /** index → { blockType, text }，顺序即流顺序。 */
      const open = new Map();
      /**
       * index → 该 block 的两条判据。
       *
       * ★ 按 block 分开记：用户口径「不许跨 block 累加总数」——
       *   reasoning 块和 text 块各记各的，混着来不算连续。
       */
      const judges = new Map();
      /** 阈值。`max` 允许是函数 —— 这样改配置不用重启（每条流开始时求值一次）。 */
      const limit = resolveRepeatLimit(typeof max === 'function' ? max() : max);

      for await (const chunk of next()) {
        // 记录 block 生命周期，供命中时闭合用。
        if (chunk?.type === 'block-start') {
          open.set(chunk.index, { blockType: String(chunk.blockType ?? 'text'), text: '' });
          judges.delete(chunk.index);
        } else if (chunk?.type === 'block-end') {
          open.delete(chunk.index);
          judges.delete(chunk.index);
        } else if (chunk?.type === 'text-delta' || chunk?.type === 'reasoning-delta') {
          const block = open.get(chunk.index);
          if (block !== undefined) block.text += chunk.text ?? '';
        }

        // 先把这一块原样交给下游 —— 已产生的输出一律保留。
        yield chunk;

        // ★ text-delta 与 reasoning-delta **都参与**判据。
        //   旧实现只判 text-delta（注释写「reasoning 合理会复述计划」），
        //   漏掉了这次事故的真实形态：模型在 reasoning 通道里把同一个单元刷了几百次。
        if (chunk?.type !== 'text-delta' && chunk?.type !== 'reasoning-delta') continue;

        let judge = judges.get(chunk.index);
        if (judge === undefined) {
          judge = { same: createDeltaCounter(limit), cycle: createCycleDetector(limit) };
          judges.set(chunk.index, judge);
        }
        // 两条判据任一命中即算命中；周期判据优先（它能报出「在重复哪一段」）。
        const cycleHit = judge.cycle.push(chunk.text);
        const sameHit = judge.same.push(chunk.text);
        let hit = null;
        if (cycleHit !== null) hit = cycleHit;
        else if (sameHit) hit = { count: judge.same.count, unit: judge.same.unit ?? '', kind: 'same' };
        if (hit === null) continue;

        const tail = buildTerminal(open);
        if (tail === null) {
          // 有非 text/reasoning 的块开着 —— 切不安全，本轮放弃。
          logger?.warn?.(`[轮次控制] 文本重复命中，但有非文本块开着，放弃截断（连续 ${hit.count} 次，判据 ${hit.kind}）`);
          continue;
        }
        for (const out of tail) yield out;
        logger?.info?.(`[轮次控制] 已截断本轮（连续 ${hit.count} 次${hit.kind === 'cycle' ? '同一单元' : '相同 delta'}，阈值 ${limit}）`);
        // ★ 截断之后必须告诉模型「为什么停、接下来做什么」。
        //   没有这一步，截断就只是把话掐断：模型不知道自己被拦了，下一轮很可能照旧重复。
        //   失败绝不连累流（steer 收到的形状不对时宿主会抛），只记一笔。
        if (typeof onBreak === 'function') {
          try {
            onBreak(agent, { count: hit.count, unit: hit.unit ?? '', kind: hit.kind });
          } catch (error) {
            logger?.warn?.(`[轮次控制] 纠偏提示发送失败（不影响截断）：${error?.message ?? error}`);
          }
        }
        return;
      }
    })();
  };
}

/**
 * 造终止 chunk：闭合所有开着的块，再补一个 `stop` finish。
 *
 * @param {Map<number, {blockType: string, text: string}>} open
 * @returns {any[] | null} 不安全时返回 `null`（调用方据此放弃这次切）。
 */
export function buildTerminal(open) {
  // ① 只允许 text / reasoning —— 见文件头约束①。
  for (const block of open.values()) {
    if (block.blockType !== 'text' && block.blockType !== 'reasoning') return null;
  }
  const out = [];
  for (const [index, block] of open.entries()) {
    // `BlockAssembler` 在 `partial.block` 有值时直接用它，所以这里给的文本
    // 就是最终提交给模型的文本 —— 不是宿主从 delta 里重新拼的那份。
    out.push({
      type: 'block-end',
      index,
      block: { type: block.blockType, text: block.text },
    });
  }
  // ② + ③ 显式、且必须是 stop。
  out.push({ type: 'finish', reason: { kind: 'stop' } });
  return out;
}
