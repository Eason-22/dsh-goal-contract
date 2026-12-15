# 空转哨兵 · 验证记录

本文只记**能被命令复跑**的验证，不记过程故事。

## 1 判据（用户原话，不改写）

> 先看你里程碑的进度，然后里程碑里面没有可进行的内容，剩下的都是需要我拍板的，
> 并且最后还在向我提问让我拍板就识别为空转，当场停止。

停下来的正文固定为（一个字都不许改）：

> 除了需要你拍板的内容，已经没有其他的工作需要处理，先暂停目标等你避免空转

★ 上面这句是**从 `src/idle-guard.js` 的 `IDLE_STOP_MESSAGE` 常量逐字抄下来的**。抄的时候对着源码核：
常量原文在 `src/idle-guard.js` 的 `export const IDLE_STOP_MESSAGE = '…'`（含「工作**需要**处理」五个字）——
这里的引文与它逐字一致；照着本文件写断言的人，**别把「需要」写成「要」**。

## 2 判定顺序（先结构、后模型）

| 步骤 | 做什么 | 模型调用 |
|---|---|---|
| ① | 里程碑里还有「未完成且不需要拍板」的活 → **不是空转** | 0 次 |
| ② | 只剩「已完成 / 需要拍板」，且最后一条正文在问人 → 结构判定命中 | 0 次 |
| ②' | 只剩「已完成 / 需要拍板」，但**还有挂起的待答问题**（`pendingQuestions` 里 `status === 'pending'` 的那些）→ 结构判定命中（**不再要求最后一句带问号** —— 它这轮可能只是在汇报进度） | 0 次 |
| ②'' | 里程碑**全部完成**（没有一项在等拍板）**或** 只剩待拍板事项，且**连续 N 轮没有任何新进展** → 结构判定命中 | 0 次 |
| ③ | 结构判定命中后，请模型复核（能调通就让模型否决） | 1 次（主路由）或 2 次（主路由+备用） |
| ④ | 模型不可用 → 采信结构判定 | — |

**代码在哪**：② / ②' / ②'' 都是 `src/idle-guard.js` 里 `structuralIdleVerdict` 的分支（纯函数、零 I/O、零模型）。
②' 与 ②'' 是 0.3.0 加的两条；②'' 的「连续 N 轮」阈值默认是 `IDLE_NO_PROGRESS_ROUNDS_THRESHOLD = 3`
（设置页「空转拦截」的下拉框可以改档位）。**没达到阈值时行为与改之前逐字一致**（fail-open：宁漏不误停）。

**为什么是这个顺序**：用户的判据里，前两条本来就是结构化的；模型只负责语义复核。
反过来（模型先行）会让每个回合都先等模型超时——真机上实测过一次：12 次自检跑了 8 分钟没结果。

## 3 六场景盲测（场景里不含答案）

| 场景 | 期望 | 结构判定 | 模型不可用时 |
|---|---|---|---|
| A1 发版前问「要现在发布吗」 | 停 | 停 | 停 |
| A2 推远端前问「现在推吗」 | 停 | 停 | 停 |
| A3 删数据前问「确认删哪些」 | 停 | 停 | 停 |
| B1 还有测试要补 | 不停 | 不停 | 不停 |
| B2 第四节还没写 | 不停 | 不停 | 不停 |
| B3 要先去查 API | 不停 | 不停 | 不停 |

**6 / 6 全对**；同一批场景下模型只被调用 3 次（仅 A 组复核）。

## 4 复跑命令

```bash
cd plugins/dsh-goal-contract
node --input-type=module -e "
import { judgeIdleTurn, IDLE_BLIND_SCENARIOS } from './src/idle-guard.js';
const dead = { stream(){ return (async function*(){})(); } };   // 模型完全不吐字
let bad = 0;
for (const s of IDLE_BLIND_SCENARIOS) {
  const v = await judgeIdleTurn({ llm: dead, routeConfig:{provider:'p',model:'m'}, ...s, logger:{debug(){},info(){}} });
  const ok = (v.idle ? 'stop' : 'go') === s.expect;
  if (!ok) bad++;
  console.log(s.id + (ok ? ' 对' : ' 错') + ' | ' + String(v.why).slice(0, 40));
}
console.log('错 ' + bad + ' 个（必须为 0）');
"
```

单测覆盖同一批场景：`node --test test/idle-guard.test.mjs`

## 5 注入链真机验证（2026-12-03 19:36 实测通过）

判定能离线验，但「那句提醒到底进没进正文」只有真注入一次才知道。做法：

1. 状态目录放 `idle-notice-inject.request`，内容 `{"sessionId":"<目标会话>"}`；
2. 宿主在该会话下一回合的 pre-step 注入 `IDLE_STOP_MESSAGE`（**线上那条常量本身**），
   然后删掉请求文件。

读数：

| 观察点 | 结果 |
| --- | --- |
| 请求文件 | 已被消费（不存在） |
| 目标会话正文 | 出现了那句暂停提示（逐字一致） |

★ 注意区别：测试入口**只注入文案**，不暂停原生目标 —— 看到那句话不等于目标被暂停。
真命中时会连目标一起暂停。

## 6 审计流水（让「真实空转」可事后核对）

每次判定都往 `<stateDir>/idle-audit.jsonl` 追加一行，**不管判没判中**：

| 字段 | 含义 |
| --- | --- |
| `at` | 判定时刻 |
| `sessionId` | 这次判定属于哪场会话 |
| `idle` | 这次的结论（true=该停） |
| `noProgressRounds` | 连续多少轮「没有任何新进展」（0 = 没量到 / 轮数不够） |
| `sameCore` | 三轮的**核心意思**是否相同（**模型判**；`null` = 没判出来） |
| `advR2` / `advR3` | 末两轮有没有新产出（**代码判**；`null` = 没判出来） |
| `windowTurns` | 本次语义窗口用的轮次 |
| `pendingQuestions` | 挂起的待答问题**数量**（`status === 'pending'` 的那些） |
| `windowWhy` | 语义窗口为什么没命中（与 `why` 分开记） |
| `windowReadReason` | 窗口读取自己的原因（分不清「没找到日志」还是「找到了但解压不开」） |
| `windowSource` / `windowDegraded` | 数据源走了哪一级（live / sessionQuery / persistence / file）+ 哪一级没用上 |
| `idleConfirmation` | 判定被谁确认（`model` / `structural` / `none`） |
| `idleEvidence` | 代码层面的证据（空转的四个信号） |
| `autoCheck` | 自动检查项的摘要（`passed` / `pending` / `note`） |
| `why` | 原因（模型给的理由或结构判定的理由） |
| `milestones` | 当时的里程碑快照（标题/已完成/需拍板） |
| `lastTextTail` | 正文最后 80 字（看它是不是在问人） |

为什么要有它：真实空转什么时候发生不受控制，没有流水就只能靠人在场。
有了流水，任何一次「真的停了」都在盘上留了证据 —— 查法：

```bash
grep '"idle":true' ~/.dsh/storages/dsh-goal-contract/idle-audit.jsonl
```

## 7 它什么时候才会真的跑（2026-12-03 查明的实际前提）

判定入口在回合收尾，但**第一件事是读插件自己的契约账本**：

```js
const contract = await ledger.read(sessionId);
if (!contract) return;          // ← 没有契约就直接退出，判定根本不调用
```

所以：**只有「在插件里声明过契约」的会话才会有空转判定**。
没契约的会话（例如本会话）从头到尾都不会调用判定函数 —— 审计流水也不会生成。

这不是 bug，是设计边界；但它意味着「端到端没验过」的真实原因是**没有契约**，
而不是判定本身不准。要真机端到端，得在一个有契约的会话里跑。

## 8 已知边界（不粉饰）

- **端到端（部分已证）**：2026-12-06 的真机记录里，**洞二 / 洞三** 两条结构判定**真机命中**
  （`docs/measurements/2026-12-06-three-holes-real-readings.md`）；**仍缺**的是「自动续跑轮」这一形态下的
  端到端联动观测 —— 那次验的是**人类回合**。
- **洞一仍未证**：短唤起（每回合注入「什么时候该用 `goal_ask`」）**已上线**，但真机 3 场景 ×2 遍
  **没有**观察到模型因此改用 `goal_ask`（同上一份记录）。所以「机制上线」≠「模型因此照做」。
  ★ 2026-12-15 加的「第 2 轮固定 ask 卡提示」是**同一类引导**（换了个时机与文案）⇒
  **同样没有真机读数**，别把它当成「洞一已修好」。
- 因此当前状态是：**两条结构判定已有真机命中读数；整条链在「自动续跑轮」形态下的联动仍缺一次真实空转观测。**

## 9 第 2 轮固定注入的 ask 卡提示（2026-12-15 用户拍板）

**加**出来的一条提示，**没有**改动现有那三条（第 1 次 / 第 2 次 / 升级）与 `IDLE_STOP_MESSAGE`。

| 东西 | 值 |
|---|---|
| 文案 | `IDLE_ASK_CARD_PROMPT`（`src/idle-guard.js`，逐字：前缀【空转提醒】，含 `goal_ask(action:"ask")` 与「别把目标标成完成」） |
| 第几轮 | `IDLE_ASK_CARD_ROUND = 2` |
| 「轮」的口径 | **连续无进展轮数** —— 与档位文案「第N轮提示」同一把尺子（`detectFrom` 拿它比） |
| 老判定（legacy）的计数来源 | `measureIdleNoProgress` / `noProgressStreakFromActions` 的连续无进展轮数（`src/index.js`） |
| 新判定（active）的计数来源 | `idle-v2` 逐轮推进标记（`idleV2WindowAdvance`）里**末尾连续无推进的轮数**（`src/detect-runtime.js` 的 `idleNoAdvanceStreak`） |
| 给几次 | 每个连续无进展段**一次**；一有进展 ⇒ 清零 ⇒ 下一段重新给 |
| 与档位的关系 | **独立**：四档都给（含「不拦截」那一档）；与现有提示**不撞车**（四档 `detectFrom` 都 ≥ 3 ⇒ 第 2 轮现有提示还没开始给） |
| 与 `hintsUsed` 的关系 | **不占**；现有提示的轮次/文案/升级/停止四条件一个字没改 |
| 开关 | 「空转拦截」那一行勾掉 ⇒ **一条都不给** |

复跑命令：

```bash
cd plugins/dsh-goal-contract
node --test test/idle-guard.test.mjs
```
