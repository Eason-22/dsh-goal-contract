# 文本重复判据的来龙去脉（③ 轮次控制）

> 这份文档回答两个问题：**为什么判据是这样**，以及**为什么明明还能更准却不做**。
> 下次有人（或我自己）看到「多行重复抓不到」时，先读完这份再决定要不要动手。

## 一、判据是什么

**连续 N 个规范化后完全相同的 `text-delta`** 就算文本重复。

**N 的实际取值分两层，别混**：
- **配置默认 30**（`src/stuck.js:97` 的 `textRepeat: Object.freeze({ enabled: true, max: 30 })`；`DEFAULT_STUCK_CONFIG` 本身在 `src/stuck.js:68`）；
- **文本重复有独立上限 100**（`src/stuck.js:122` `export const MAX_TEXT_REPEAT_THRESHOLD = 100;`），**不是** `MAX_STUCK_THRESHOLD`（`src/stuck.js:107`，那个是 10，管的是另外两个检测器）。归一化时**按类型取上限**：`src/stuck.js:177` `const upper = kind === 'textRepeat' ? MAX_TEXT_REPEAT_THRESHOLD : MAX_STUCK_THRESHOLD;`；越界是**回默认**（不是钳回上限）并记一条 note。
- **兜底 30**（`src/stream-breaker.js` 的 `DEFAULT_DELTA_REPEAT_MAX`），只在「配置值不是有效数字」时才用到，正常配置路径走不到它。

> 2026-11-27 那次复核的结论**已作废**：那时文本重复还跟另外两个检测器共用 `MAX_STUCK_THRESHOLD = 10` 这个上限，所以用户配置里写的 30 会被退回默认。**现在文本重复有独立上限 100**，30 落在 `1~100` 里 → **合法生效，而且它就是默认值**（`src/stuck.js:178-181`：`Number.isInteger(numeric) && numeric >= MIN_STUCK_THRESHOLD && numeric <= upper` 才采用，否则回默认并记一条 note「interrupt.textRepeat.max=… 不是 1~100 的整数，已用默认 30」）。

- 实现：[`src/stream-breaker.js`](../src/stream-breaker.js) 的 `createDeltaCounter`
- 接线：[`src/index.js`](../src/index.js) 里 `ctx.on('llm/stream', streamBreaker)` 的 `max` 参数
- 规范化只做两件事：折叠连续空白、去首尾。**不做大小写折叠、不做标点归一。**

## 二、为什么不是「按行看重复」

行级判据**现在仍然在跑**，只是不是本文这条。它是 [`src/interrupt.js`](../src/interrupt.js) 的 `detectTextRepeat`（`src/interrupt.js:354` → 把累积文本按行切，只判「紧挨着的连续重复」），走 `src/index.js:115` 引进（别名 `detectAssistantTextRepeat`），在 **session/event** 路径上跑。
> 早先本文档写的函数名 `detectAssistantRepeat` **全仓 0 命中**（已经不存在了），别再照那个名字去 grep。

本文这条（delta 级）判据不用行级口径，是因为行级判据的实测缺陷：

| 输入 | 行级判据 |
|---|---|
| 单行 ×10 | ✅ 命中 |
| 短词 ×10 | ✅ 命中 |
| **3 行单元 ×6 次** | ❌ **不命中** |
| **两段换说法** | ❌ **不命中** |

根因不是阈值调高低，而是**粒度错了**：模型退化时的输出常是碎片（`好。` / `执行。` 轮转），一个 delta 里根本没有换行符，按行切永远等不到「整行重复」。

## 三、为什么是 30

**起点是 [`MrWeiCodes/dsh-loop-guard`](https://github.com/MrWeiCodes/dsh-loop-guard) 的 `maxRepeatedText` 默认值 60**，它对真实会话标定过（本机 735 会话 / 40 个触发点 / 误判 12 个，靠集中度护栏挡住）。

**2026-11-27 用户改成 30**，理由是「60 太大」—— 卡死时要等太久才拦得下来。

**必须说清的是：30 不是实测结论**，它是「用户觉得 60 太慢」这个判断的产物。所以：
- 如果之后发现 30 会误伤正常输出（比如连着贴两遍表格），**抬回 60 是有依据的**（那个值有标定）；
- 反过来，把 30 调更低则是纯拍脑袋 —— **没有实测支撑，别往低处调**。

**不做大小写/标点归一也是同一个理由** —— 它用「纯字符串相等」标定这个阈值，我们加归一就等于在它的标定上叠加了未知量。

## 四、已知盲区，以及后来补到哪一步了

**period-1 这条判据本身**只覆盖「同一段内容**完全一样**地连续出现」。它抓不到：

1. **多行块重复** —— `[A,B,C]` 重复 6 次，单个 delta 里仍是 `A`、`B`、`C`，计数不会累加；
2. **换说法的重复** —— 意思相同、措词不同，字符串永远不相等。

对方自己也承认这个盲区，并**另开了一条**字符级周期检测（`maxRepeatedCycleChars`）。

**2026-11-27 用户的明确口径：不补，就复用现有这一条，不加新的检测能力。**

**这条口径后来被自己补掉一半（2026-11-28 起）**：本仓自己实现了「尾部连续周期重复」判据 —— `src/stream-breaker.js` 的 `createCycleDetector`（`src/stream-breaker.js:221`）与 `detectCycleRepeat`，单元长度下限 `MIN_CYCLE_UNIT_LEN = 3` / 上限 `MAX_CYCLE_UNIT_LEN = 64`（`src/stream-breaker.js:117-119`）。流内截断时它与原判据**并行跑**（`src/stream-breaker.js:309` `judge = { same: createDeltaCounter(limit), cycle: createCycleDetector(limit) }`），任一命中即算命中。
⇒ **盲区 ① 现在有兜底判据了**（只看尾巴、只认连续、不跨 delta 累计）。

**仍然没补的是盲区 ②（换说法的重复）** —— 意思相同、措词不同，字符串永远不相等，这条到现在没有判据。

> ★ 分清问的是**哪条判据**：上面说的是 `src/stream-breaker.js` 的**流内截断**判据；`src/interrupt.js` 的 `detectTextRepeat`（行级 / 词级）是**另一套**，走 session/event 路径、并行存在（见第二节）。
>
> 所以再看到有人提「多行重复抓不到」，先问清楚是哪条：问流内截断那条 —— 答「已经有尾部周期判据兜底」；问盲区 ② —— 答「知道，2026-11-27 的决策，仍不补」。

## 五、截断之后做了什么

命中后不只是「把话掐断」——那样模型不知道自己被拦了，下一轮照旧重复。

完整动作（`src/stream-breaker.js` 的 `createStreamBreaker`）：

1. 先闭合所有已打开的 `text`/`reasoning` 块（带本 wrapper 累积的文本）；
2. 显式 yield 一个 `finish`，原因 **`stop`**（不是 `error`）；
3. 调 `onBreak` → `agent.steer(...)` 给模型发一条纠偏提示（「不要重复，回到原任务继续」）。

**三条硬约束**（写进代码注释，也有测试守着）：

| 约束 | 违反的后果 |
|---|---|
| 有 `tool-call` 块开着时**放弃切** | 闭合它会提交半截调用并被执行；不闭合 assembler 也会组装出同样的半截调用 |
| 必须**显式** yield `finish` | 否则 assembler 自己兜底 `stop`，分不清「故意切」和「流自然耗尽」 |
| 用 `stop`，**绝不用** `error` | `error` finish 会让渲染器拿不到 `assistant/message`，抛 `withdrew materialized target "chat"`，既崩界面又无法续跑 |

## 六、开关与零副作用

配置项是 `stuckConfig.interrupt.textRepeat`：

- **默认开着**（`src/stuck.js:97` `enabled: true`）；归一化口径是「**只有显式 `false` 才算关**」（`src/stuck.js:163-167`）—— `enabled !== true` 那句是**运行时兜底**（`src/index.js:10813`），读的是归一化后的值，不是默认值；
- 关闭时 `max` 返回 `Infinity` → 计数器永不达标 → **整条流一字不改地透传**；
- 改配置**不用重启**：`max` 传的是函数，每次流开始时求值一次。

## 七、怎么验

```bash
# 18 例（2026-12-05 实测；其中 ⑨~⑪ 是 2026-11-28 才加的周期 / 双通道用例）
node --test plugins/dsh-goal-contract/test/stream-breaker.test.mjs
```

其中最关键的一条是**防误报对照组**：`好。/好。/停。/好。` 不许凑够计数 —— 中间插一个不同就归零。
