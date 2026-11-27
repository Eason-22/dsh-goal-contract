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
 * 连续相同 delta 的计数器。
 *
 * 语义完全对齐 dsh-loop-guard 的 `TextRepetitionDetector.push()`：
 * 每次喂一个 delta，相同就 +1、不同就归 1；返回是否达到阈值。
 */
export function createDeltaCounter(max) {
  // ★ 显式关闭（Infinity）和「值无效」必须走两条路。
  //   前者是 index.js 在开关关掉时**主动**传下来的（见 index.js「关着时给 Infinity ⇒ 永不命中」），
  //   必须原样保留成 Infinity；若走下面的兜底分支，`Number.isFinite(Infinity) === false`
  //   会把它当成「没配」并填 DEFAULT_DELTA_REPEAT_MAX，于是**开关关掉了却照样会截断**。
  const limit = max === Number.POSITIVE_INFINITY
    ? Number.POSITIVE_INFINITY
    : (Number.isFinite(max) && max >= 1 ? Math.floor(max) : DEFAULT_DELTA_REPEAT_MAX);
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

/**
 * 块重复（「一口气贴三遍同样内容」）的阈值。
 *
 * ★ 为什么需要这条判据（2026-11-27 实测发现）：
 *   `createDeltaCounter` 比的是**整个 delta 的归一化文本**。真实会话里最常见的重复形态是
 *   「模型一口气把同一张表 / 同一段日志连贴三遍」——那**整段就落在一个 delta 里**，
 *   整段只算 1 次重复，于是原判据抓不到它。这条补的是那个洞。
 *
 * ★ 为什么阈值是固定值、不做成配置项：它足够保守（见下面的三个门槛），几乎不可能误伤，
 *   不需要用户理解或调整；需要调的是 delta 那条（用户已把它设成 30）。
 */
export const BLOCK_REPEAT_MIN_DISTINCT_LINES = 2;   // 至少 2 个「不同的行」各自重复达标
export const BLOCK_REPEAT_MIN_LINE_HITS = 3;        // 一个行要重复几次才算「达标」
export const BLOCK_REPEAT_SINGLE_LINE_HITS = 6;     // 只有 1 个行重复时，要重复这么多次才算
export const BLOCK_REPEAT_MIN_LINE_LENGTH = 8;      // 太短的行不参与（`}`、`---`、空行）
export const BLOCK_REPEAT_WINDOW_LINES = 2000;      // 窗口上限，防无界增长

/**
 * 统计「同样的行重复出现在一段输出里」的计数器。
 *
 * 判据（任一成立即命中）：
 *   ① **≥2 个不同的行**各自出现 ≥3 次 —— 这是「贴表格 / 贴日志」的典型指纹；
 *   ② **单个行**出现 ≥6 次 —— 单行也要能抓，但要更多次才算（防误伤）。
 *
 * 排除项（避免误伤正常代码 / 表格）：
 *   - 规范化后长度 < 8 的行（`}`、`);`、`| --- |`、空行）
 *   - 不含字母 / 数字 / 汉字的行（纯标点）
 *
 * @param {object} [options]
 * @returns {{push: (text: unknown) => (null | {count: number, unit: string, hits: number}), reset: () => void}}
 */
export function createBlockRepeatCounter(options = {}) {
  const minDistinct = Number(options.minDistinct) >= 1 ? Math.floor(options.minDistinct) : BLOCK_REPEAT_MIN_DISTINCT_LINES;
  const minHits = Number(options.minHits) >= 2 ? Math.floor(options.minHits) : BLOCK_REPEAT_MIN_LINE_HITS;
  const singleHits = Number(options.singleHits) >= 2 ? Math.floor(options.singleHits) : BLOCK_REPEAT_SINGLE_LINE_HITS;
  const minLen = Number(options.minLineLength) >= 1 ? Math.floor(options.minLineLength) : BLOCK_REPEAT_MIN_LINE_LENGTH;
  const windowLines = Number(options.windowLines) >= 10 ? Math.floor(options.windowLines) : BLOCK_REPEAT_WINDOW_LINES;

  /** @type {Map<string, number>} 规范化行 → 出现次数 */
  let counts = new Map();
  let seenLines = 0;

  /** 规范化一行；不合格返回空串（不参与统计）。 */
  const normalizeLine = (raw) => {
    const t = normalizeDelta(raw);
    if (t.length < minLen) return '';
    // 必须含「有信息」的字符：字母 / 数字 / 汉字。纯标点行（表格分隔、ASCII 边框）一律跳过。
    if (!/[\p{L}\p{N}]/u.test(t)) return '';
    return t;
  };

  return {
    push(text) {
      if (typeof text !== 'string' || text === '') return null;
      for (const raw of text.split('\n')) {
        const line = normalizeLine(raw);
        if (line === '') continue;
        counts.set(line, (counts.get(line) ?? 0) + 1);
        seenLines += 1;
      }
      // 窗口满了就整体清零重来 —— 宁可漏一段，也不让 Map 无限长。
      if (seenLines > windowLines) {
        counts = new Map();
        seenLines = 0;
        return null;
      }
      /** @type {{line: string, n: number}[]} */
      const hot = [];
      for (const [line, n] of counts) {
        if (n >= minHits) hot.push({ line, n });
      }
      if (hot.length >= minDistinct) {
        hot.sort((a, b) => b.n - a.n);
        return { count: hot.length, unit: hot[0].line, hits: hot[0].n };
      }
      const single = hot.find((h) => h.n >= singleHits);
      if (single !== undefined) {
        return { count: 1, unit: single.line, hits: single.n };
      }
      return null;
    },
    reset() {
      counts = new Map();
      seenLines = 0;
    },
  };
}

/**
 * 造一个 `llm/stream` 监听器。
 *
 * @param {(options: any) => any} deps.getAgent        `options` → agent（拿不到返回 undefined）
 * @param {number} [deps.max]                          连续相同 delta 的阈值，缺省 60
 * @param {(options: any) => boolean} [deps.isAgentLoopRequest]
 *        可选精确过滤器；缺省时退化为「有 sessionId」。
 * @param {(agent: any, detail: {count: number, unit: string}) => void} [deps.onBreak]
 *        截断成功后回调，用来给模型发纠偏提示。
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
      /** 本步的连续相同 delta 计数器。`max` 允许是函数 —— 这样改配置不用重启。 */
      const counter = createDeltaCounter(typeof max === 'function' ? max() : max);
      // ★ 块重复判据与 delta 判据**共用同一个开关**：用户把这项关掉时 limit 是 Infinity，
      //   此时连计数器都不建 —— 保证「关着时完全零副作用」这条口径不被新判据破坏。
      const blockCounter = counter.limit === Number.POSITIVE_INFINITY ? null : createBlockRepeatCounter();

      for await (const chunk of next()) {
        // 记录 block 生命周期，供命中时闭合用。
        if (chunk?.type === 'block-start') {
          open.set(chunk.index, { blockType: String(chunk.blockType ?? 'text'), text: '' });
        } else if (chunk?.type === 'block-end') {
          open.delete(chunk.index);
        } else if (chunk?.type === 'text-delta') {
          const block = open.get(chunk.index);
          if (block !== undefined) block.text += chunk.text ?? '';
        } else if (chunk?.type === 'reasoning-delta') {
          const block = open.get(chunk.index);
          if (block !== undefined) block.text += chunk.text ?? '';
        }

        // 先把这一块原样交给下游 —— 已产生的输出一律保留。
        yield chunk;

        // 只在可见文本 delta 上判（reasoning 合理会复述计划，不参与这条判据）。
        if (chunk?.type !== 'text-delta') continue;

        // ★ 两条判据并联，任一命中即截断：
        //   ① delta 判据 —— 同一段内容连续出现 N 次（用户可配，默认 30）；
        //   ② 块判据   —— 同一段输出里「多行成块地」重复（贴表格 / 贴日志那种）。
        //   ② 是为补 ① 的洞：整段重复落在一个 delta 内时，① 只算 1 次、抓不到。
        const deltaHit = counter.push(chunk.text);
        const blockHit = blockCounter === null ? null : blockCounter.push(chunk.text);
        if (!deltaHit && blockHit === null) continue;

        /** 命中原因：优先报 delta（更贴近用户配的那个阈值），否则报块重复。 */
        const reason = deltaHit
          ? { kind: 'delta', count: counter.count, unit: counter.unit ?? '', limit: counter.limit }
          : { kind: 'block', count: blockHit.count, unit: blockHit.unit ?? '', hits: blockHit.hits };

        const tail = buildTerminal(open);
        if (tail === null) {
          // 有非 text/reasoning 的块开着 —— 切不安全，本轮放弃。
          logger?.warn?.(`[轮次控制] 文本重复命中（${reason.kind}），但有非文本块开着，放弃截断`);
          continue;
        }
        for (const out of tail) yield out;
        logger?.info?.(
          reason.kind === 'delta'
            ? `[轮次控制] 已截断本轮（连续 ${reason.count} 个相同 delta，阈值 ${reason.limit}）`
            : `[轮次控制] 已截断本轮（块重复：${reason.count} 个不同行各重复 ${reason.hits} 次以上）`,
        );
        // ★ 截断之后必须告诉模型「为什么停、接下来做什么」。
        //   没有这一步，截断就只是把话掐断：模型不知道自己被拦了，下一轮很可能照旧重复。
        //   失败绝不连累流（steer 收到的形状不对时宿主会抛），只记一笔。
        if (typeof onBreak === 'function') {
          try {
            onBreak(agent, { count: reason.count, unit: reason.unit, kind: reason.kind });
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
