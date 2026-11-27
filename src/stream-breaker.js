// ── 轮次控制 · ③ 文本重复：从 `llm/stream` 内部截断，让回合**正常结束** ──────────
//
// 为什么不是 `agent.cancel`：
//   取消会让回合以「中止」收尾，用户看到的是「它自己停了」——既没有结束的痕迹，
//   也没有可读的原因。截断流则让回合按 loop 的普通路径以 `completed` 收尾，
//   会话存活、可直接继续，已产生的文本以 block 形式落盘。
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
// 零依赖：本文件**不 import** 任何 `@deepseek-ai/*`。`isAgentLoopRequest` 是可选的
// 精确过滤器，由调用方通过 `resolveAgentLoopRequest()` 异步预取；取不到就退回
// 「有 sessionId 且能拿到活 agent」这个同样安全的判据。

/** 单个 block 在流里的累积状态。 */
const createOpenBlocks = () => new Map();

/**
 * 造一个 `llm/stream` 监听器。
 *
 * @param {object} deps
 * @param {(options: any) => any} deps.getAgent        `options` → agent（拿不到返回 undefined）
 * @param {(text: string) => {repeated: boolean, reason?: string} | null} deps.judge
 *        判定本步累积文本是否重复；命中返回 `{repeated:true, reason}`。
 * @param {(options: any) => boolean} [deps.isAgentLoopRequest]
 *        可选精确过滤器；缺省时退化为「有 sessionId」。
 * @param {object} [deps.logger]
 * @returns {(options: any, next: () => AsyncIterable<any>) => AsyncIterable<any>}
 */
export function createStreamBreaker({ getAgent, judge, isAgentLoopRequest, onBreak, logger }) {
  return function onStream(options, next) {
    // ── 过滤：只处理能定位到活 agent 的调用 ────────────────────────────────
    // 没有这层过滤，工具流、replay 等无关调用也会被包进来（白白累积文本）。
    if (typeof isAgentLoopRequest === 'function' && !isAgentLoopRequest(options)) return next();
    const sessionId = options?.sessionId;
    if (sessionId === undefined || sessionId === null) return next();
    const agent = typeof getAgent === 'function' ? getAgent(sessionId) : undefined;
    if (agent === undefined || agent === null) return next();

    return (async function* guarded() {
      /** index → { blockType, text }，顺序即流顺序。 */
      const open = createOpenBlocks();
      /** 本步累积的可见文本（判据要看「紧挨着的连续重复」）。 */
      let stepText = '';

      for await (const chunk of next()) {
        // 记录 block 生命周期，供命中时闭合用。
        if (chunk?.type === 'block-start') {
          open.set(chunk.index, { blockType: String(chunk.blockType ?? 'text'), text: '' });
        } else if (chunk?.type === 'block-end') {
          open.delete(chunk.index);
        } else if (chunk?.type === 'text-delta') {
          stepText += chunk.text ?? '';
          const block = open.get(chunk.index);
          if (block !== undefined) block.text += chunk.text ?? '';
        } else if (chunk?.type === 'reasoning-delta') {
          const block = open.get(chunk.index);
          if (block !== undefined) block.text += chunk.text ?? '';
        }

        // 先把这一块原样交给下游 —— 已产生的输出一律保留。
        yield chunk;

        // 只在可见文本增长时判（reasoning 合理会复述计划，不参与这条判据）。
        if (chunk?.type !== 'text-delta') continue;

        let verdict = null;
        try {
          verdict = judge(stepText);
        } catch (error) {
          // 判据本身出错**绝不能**连累流：记一笔，继续放行。
          logger?.warn?.(`[轮次控制] 文本重复判据异常（不影响流）：${error?.message ?? error}`);
          continue;
        }
        if (verdict?.repeated !== true) continue;

        const tail = buildTerminal(open);
        if (tail === null) {
          // 有非 text/reasoning 的块开着 —— 切不安全，本轮放弃（交给后续判据）。
          logger?.warn?.(
            `[轮次控制] 文本重复命中，但有非文本块开着，放弃截断（${verdict.reason ?? ''}）`,
          );
          continue;
        }
        for (const out of tail) yield out;
        logger?.info?.(`[轮次控制] 已截断本轮（文本重复）：${verdict.reason ?? ''}`);
        // ★ 截断之后必须告诉模型「为什么停、接下来做什么」。
        //   没有这一步，截断就只是把话掐断：模型不知道自己被拦了，下一轮很可能照旧重复。
        //   失败绝不连累流（steer 收到的形状不对时宿主会抛），只记一笔。
        if (typeof onBreak === 'function') {
          try {
            onBreak(agent, verdict.reason);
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
