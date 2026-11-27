# `llm/stream` 截断契约（③ 文本重复改造的施工依据）

> 调研对象：`MrWeiCodes/dsh-loop-guard` 的 `src/index.ts`（611 行，commit 2026-11-05）。
> 本文件只记录**接口事实与安全约束**，供 ③ 从 `agent.cancel` 改为「截断流」时照着做。
> 按 AGENTS §6 的顺序查过：技能文档 → 官方同类插件 → 对方源码。

## 为什么不能用现在的 `agent.cancel`

| 项 | `agent.cancel({kind:'user'})` | `llm/stream` 截断 |
|---|---|---|
| 回合结束原因 | 被**中止**（aborted） | `completed`（和正常结束一样） |
| 会话状态 | 需要重新开始 | **存活，可直接继续** |
| 已产生的内容 | 取决于宿主 | 已产生的 block 被**显式闭合**后落盘 |
| 用户体感 | 「它自己停了」（静默） | 「它停下来并说明了原因」 |

对方 README 原话：

> 熔断的目的是让会话**继续可用**，不是制造告警。

## 钩子签名

```js
ctx.on('llm/stream', (options, next): AsyncIterable<StreamChunk> => { ... })
```

- 这是 Cordis **waterfall**：listener 包住 `next()`，能看到每一个 chunk。
- 返回一个 **async generator**；自己 `yield` 的 chunk 会进入宿主的同一个 assembler
  ——因为 agent-loop 是 `for await (const chunk of stream) live.push(chunk)`。

## 必须做的三道过滤

```js
if (!isAgentLoopRequest(options)) return next()   // 只要 agent-loop 发起的调用
if (options.sessionId === undefined) return next() // 没有 sessionId 拿不到 agent
const agent = ctx.agents.get(options.sessionId)
if (agent === undefined) return next()
```

`isAgentLoopRequest` 来自 `@deepseek-ai/dsh-llm`（loop 发起的请求会被 `markAgentLoopRequest` 打标）。
不过滤会把工具流、replay 等无关调用也包进来。

## 切流的三条硬约束

### 1. 有非 text/reasoning 的块开着时，**不许切**

```js
if (open.some(b => b.blockType !== 'text' && b.blockType !== 'reasoning')) return null
```

原因（对方注释原文）：

> 闭合一个 tool-call 块会把**半截流式**的调用提交进 `message.content`，而 `step()` 会执行
> `message.content` 里的每一个 tool-call 块 —— 等于去跑一个参数还是截断 JSON 的调用。
> 不闭合也不行：`BlockAssembler` 会从已累积的 delta 组装开着的 tool-call，截断的调用照样进
> `message.content`。两种都不可接受，所以**放弃这次切**，交给「调用结束后」的检测器。

### 2. 必须**显式** yield 一个 `finish` chunk

否则 assembler 会自己兜底 `stop`，**分不清「故意切」和「流自然耗尽」**。

### 3. 用 `stop`，**不要用** `error`

对方踩过并写在 README：

> 早先的版本用 `error` finish，那会让 DSH 的会话渲染器拿不到 `assistant/message`（只产生
> `assistant/attempt`），于是抛出 `conversation Definition "assistant-step" withdrew
> materialized target "chat"`，而且 `turn()` 会在 `throwError` 处提前抛出、永远走不到
> 「是否再开一个回合」那一行 —— 既崩界面又无法续跑。

## 终止 chunk 的形状

```js
const out = []
for (const block of open) {
  out.push({
    type: 'block-end',
    index: block.index,
    block: { type: block.blockType, text: block.text },  // 本 wrapper 选的文本
  })
}
out.push({ type: 'finish', reason: { kind: 'stop' } })
return out
```

`block-end` 的 payload **优先于**累积的 deltas（`BlockAssembler.assemble` 在
`partial.block` 有值时直接返回它），所以提交给模型的是这里选的文本。

## 用户可见性怎么做（和现在的差别）

对方用的是 `agent.steer(message(text, 'notice', summary))`。

**关键事实**：DSH 0.1.7 起聊天区**不渲染** `kind === 'context'` 的消息
（`isVisibleChatNode` 硬编码 `kind !== "context"`），所以 0.1.7+ 的 notice 只在
**轨迹视图**和**宿主日志**里看得到。

⇒ 我们的「用户能看到原因」不能只依赖会话消息。**必须同时落面板/账本**，
否则就是这次踩到的「静默停止」。

## 我们的实现方案（下一张单照着做）

新增 `src/stream-breaker.js`：

- `createStreamBreaker({ getConfig, logger })` → 返回 `{ onStream(options, next) }`
- 内部维护每个 session 的「本步已累积文本」与「已打开 block 列表」
- 命中判据**复用**现有 `detectTextRepeat`（不要另写一套）
- 命中时返回终止 chunk 数组；有 tool-call 块开着则返回 `null` 放弃

接线（第三张单）：

- `ctx.on('llm/stream', breaker.onStream)` —— **仅当 `textRepeat.enabled` 为真时才注册**
  （关闭时零副作用）
- ③ 原路径去掉 `agent.cancel`，改走 breaker
- 停因同时写：面板状态 + 账本（`session.append` 保留，但**不作为唯一可见途径**）

## 版本兼容

对方实测这套在 **dsh 0.1.2-rc.1** 和 **0.1.5-alpha.1** 上都工作，
`llm/stream` / `StreamChunk` / `ctx.agents.get` 三件套在两条线都存在。
本机是 0.2.x，需要先确认 `llm/stream` 仍在（实现前用 `cordis_inspect` 或 grep 宿主源码确认）。
