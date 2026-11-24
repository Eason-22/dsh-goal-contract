# 审计报告：dsh-goal-contract 的「模型引导注入」

- 审计日期：2026-11-18
- 被审对象：`C:\Users\Administrator\Documents\deepseek-harness\default-workspace\docs\goal-contract-reminder-issues.md`（工作区根目录，133 行，文档自称核对时间 2026-11-15 18:30）
- 审计对象仓库：`C:\Users\Administrator\Documents\deepseek-harness\default-workspace\plugins\dsh-goal-contract`
- 规则依据：`C:\Users\Administrator\Documents\deepseek-harness\default-workspace\docs\model-guidance-first.md`（第 3 节「位置」与第 2 节数值线）
- 本次性质：只读审计。**没有改任何源码**；唯一新增文件是本报告。

---

## 0. 审计方法与环境（复现者先看这段）

本机 Windows，无 bash，所有命令用 PowerShell。临时脚本都放在 `C:\Users\Administrator\AppData\Local\Temp\`（不落仓库）：

| 脚本 | 作用 |
|---|---|
| `audit-injection-length.mjs` | 量 4 条文案/常量的真实码点数 + 注入消息结构 |
| `audit-tip-lengths.mjs` | 从 `src/index.js` 源码字面量精确提取两条**未导出**文案的码点数 |
| `audit-scan-sessions.mjs` | 扫 `~/.dsh/sessions/**/session.v4.jsonl.zstd`，按 4 个标记统计注入落点 |
| `audit-summarize-scan.mjs` | 汇总上一步的 JSON |
| `audit-injection-detail.mjs` | 逐会话算「每用户回合注入次数」「firstGoal 重复次数」「注入间隔」 |
| `audit-read-json.mjs` | BOM 兼容读 JSON（PowerShell `>` 重定向是 UTF-16LE+BOM） |
| `audit-verify-final.mjs` | 打印两个关键会话的逐条注入时间线 + 找一条子会话实证 |

> **坑（留给复现者）**：本机 PowerShell 5.1 的 `>` 重定向写出的文件是 **UTF-16LE 且带 BOM**。Node 侧直接 `JSON.parse(fs.readFileSync(f,'utf8'))` 会炸，报错原文：
> `SyntaxError: Unexpected token '﻿', "﻿{ ..." is not valid JSON`。
> 正确读法：先看前两字节 `0xFF 0xFE` → 按 `utf16le` 解码 → 再 `.replace(/^\uFEFF/, '')`。
> 本次用 `audit-read-json.mjs` 统一处理，所有 JSON 读取都成功（`errors: 0`）。

会话落点目录（本次实测的真实结构，替代被审文档 §2.3 提到的 `sessions-recovery`）：
`C:\Users\Administrator\.dsh\sessions\<工作区>\<sessionId>\session.v4.jsonl.zstd`，4 个工作区共 **4119 / 4139** 个会话文件（两次扫描计数不同是因为中途新增会话），解压后约 **2.6 GB**。

---

## 1. 结论摘要（逐条核实被审文档的每句结论）

> 判定口径：**真** = 复现成功且结论表述与证据一致；**部分真** = 核心事实成立但表述有偏差或漏了关键限定；**假** = 与证据冲突。

| # | 被审文档的结论（行号指被审文档） | 判定 | 一句话依据 |
|---|---|---|---|
| C1 | §7 验收 1 / §2.2：「`noGoalReminderText()` 实测 **253 码点**」 | **真** | 实测 `codepoints=253 hasExample=true`，与文档基线一致 |
| C2 | §2.2：「253 码点违反 `model-guidance-first.md` §3『每回合注入 ≤200 码点、不含判据』」 | **真** | 规则原文在 `docs/model-guidance-first.md:80` 与 `:197`；253 > 200 且正文含 `goal_declare({...})` 示例与判据 |
| C3 | §2.1 表：「插件有 **两条**独立注入：首句引导 + 中途提醒」 | **部分真（漏了 2 条）** | 插件实际有 **4 个注入点**：`src/index.js:4869`、`:4908`、`:4928`、`:5248`；被审文档只写了 `:4869` 与 `:5122-5137` |
| C4 | §2.1 表：「首句引导 = `firstGoalGuideText`，定义在 `src/index.js:1927`，调用点 `src/index.js:4830-4873`」 | **真** | 逐行核对一致（文案取值 `:4853`，注入 `:4869`，成功日志 `:4872`） |
| C5 | §2.1 表：「中途提醒 = 打标记 `src/index.js:5634-5658`、消费 `src/index.js:5122-5137`、文案 `src/rules.js:3565-3574`」 | **真** | 三处行号逐行核对一致（标记 `:5653`、文案 `:5133`、失败日志 `:5136`） |
| C6 | §2.1 L23：「触发点是『工具调用之后』不是『用户发话时』」 | **真** | 标记只由 `tools/pre-execute` 置位（`src/index.js:5634-5658`），且只认「有副作用」的工具 |
| C7 | §2.3：「本插件注入**成功时零日志**，只有失败才 `logger.debug`（`src/index.js:5136`）」 | **部分真** | **只对 noGoal 提醒这一条成立**；另外 3 条注入成功都有 `logger.info`（`:4872` / `:4911` / `:4928`），简报通道还有 `:5236` |
| C8 | §2.3：「`stateDir` 下没有任何记录注入的文件」 | **真** | `C:\Users\Administrator\.dsh\storages\dsh-goal-contract` 全量列出，无 injections/reminders 类文件 |
| C9 | §2.4：「去重全是进程内 Map，重启即清空」 | **真** | 4 个 Map 全在 `src/index.js:2013-2026` / `:3605`，源码注释自述「进程内会话态，不落盘」 |
| C10 | §2.4：「每个子代理/队友、每个新开对话各算一次」 | **真** | 实证：子会话 `003db453-…` 的 header 是 `origin:"subagent"`，同一文件里就有 noGoal 注入行 |
| C11 | §2.4：「重启后再动手会再提醒一次」 | **真** | 实证：同一会话 `72596cb5` 的 firstGoal 注入 **3 次**，间隔 10.7 小时 / 3.2 小时 |
| C12 | §2.3：「`sessions-recovery/*.jsonl` 搜『你还没有目标』命中 2 文件 24 行」 | **假（路径已不存在）** | `C:\Users\Administrator\.dsh\sessions-recovery` → **NOT FOUND**；真实落点是 `~/.dsh/sessions/**/session.v4.jsonl.zstd` |
| C13 | §2.3：「`~/.dsh/logs/` 只有 2 个 2026-10-31 startup 日志」 | **真** | 目录里确实只有 2 个 startup 日志；插件的 `logger.info` **不落盘**到那里 |
| C14 | §8：「`firstGoalGuideText` 长度**从未量过**」 | **已补齐** | 本次量到 **187 码点**（≤200 合规，但正文含 `goal_declare` 提法与「100 字以内」判据） |
| C15 | 文档隐含：「noGoal 提醒是一条独立注入」 | **部分真** | 它是「开工前注入（简报通道）」的第 **2 项**，受 `briefedSessions` 指纹门控（`:5176`）——**指纹相同就不注入** |
| C16 | 文档未提：提醒的**实际频次** | **新增实测** | 一个会话最多注入 **78 次**；单个用户回合最多 **72 次**；相邻两次间隔中位数 **97 秒**，703 次间隔里 264 次 < 60 秒 |

---

## 2. 逐条证据（按任务单要求回答的 6 个问题组织）

### Q1 长度：4 条文案各多少码点？

| 文案 | 定义位置 | 码点数 | 是否合规（`model-guidance-first.md:80` 要求「每用户回合一次」的注入 ≤200 码点且不含判据） |
|---|---|---|---|
| `noGoalReminderText()` | `src/rules.js:3565-3574` | **253** | ❌ 超 200；且含 `goal_declare({ objective: …, acceptance: […] })` 示例 + 「没有里程碑、也没有验收」判据 |
| `firstGoalGuideText(contract)` | `src/index.js:1927-1937` | **187** | ⚠️ 长度合规，但正文含「用 goal_declare 说清…」「目标一句话说清，100 字以内」→ 按 `:197` 的数值线属于「含判据」 |
| `reportFormatTip()` | `src/index.js:2051` | **127** | ⚠️ 长度合规，但含 `goal_accept` / `goal_amend` / `goal_route` 三个命令名 +「✅完成 / ⬜未完成」判据 |
| `turnEndTip()` | `src/index.js:2075` | **26** | ✅ 合规（纯短唤起，无判据无示例） |
| `objectiveOverLimitText(contract)`（附加在汇报格式提醒上） | `src/index.js:1939-1957` | **93** | ⚠️ 含 `goal_route({ action: "replace", replaceText: "…" })` 示例 |

**复现命令（可直接粘进 pwsh）**

```powershell
node C:\Users\Administrator\AppData\Local\Temp\audit-injection-length.mjs
Write-Output "EXIT=$LASTEXITCODE"
```

真实输出：

```
noGoalReminderText codepoints=253 hasExample=true
firstGoalGuideText({}) codepoints=187 empty=false
firstGoalGuideText(null) codepoints=187 empty=false
objectiveOverLimitText(long) codepoints=93 empty=false
objectiveOverLimitText(short) empty=true
injectedSessionMessage keys=id,role,source,content role=user source.kind=system hasId=true
INJECTION_BUDGET_CHARS=6000 INJECTION_KEEP_RECENT=12
EXIT=0
```

```powershell
node C:\Users\Administrator\AppData\Local\Temp\audit-tip-lengths.mjs
Write-Output "EXIT=$LASTEXITCODE"
```

真实输出（这两条文案**没有 export**，只能从源码字面量取）：

```
{
  "reportFormatTip": {
    "line": 2051,
    "codepoints": 127,
    "text": "汇报进度时用表格列出目标与各里程碑（✅完成 / ⬜未完成）；做完一条里程碑就用 goal_accept 勾上，用户在面板上才看得见进度；用户提新要求时，先判并入现有目标（goal_amend 加里程碑）还是排队（goal_route），别开工把要求丢了。"
  },
  "turnEndTip": {
    "line": 2075,
    "codepoints": 26,
    "text": "上一轮的新想法已按队列收好，下次汇报时跟用户提一句。"
  }
}
EXIT=0
```

规则原文（`docs/model-guidance-first.md`）：
- `:80` —— 「**每用户回合一次的注入** | 短唤起（**≤ 200 码点、不含判据**） | 每回合 1 次」
- `:197` —— 「≤ 200 码点且不含判据 → 可以放「每回合短唤起」；**> 200 码点、或含判据/反例/优先级** → 必须放「工具 description」或「一次性长引导」」

---

### Q2 时机：什么时候注入？同一回合会注入两次吗？子代理会话也注入吗？

#### 2.1 四个注入点与触发条件（全部来自 `src/index.js`）

| # | 注入点 | 文案 | 触发条件 | 去重键 |
|---|---|---|---|---|
| ① | `:4869`（块 `:4830-4873`） | `firstGoalGuideText` | `humanTurn===true`（`src/rules.js:3437-3443`）+ 会话无契约（`ledger.read` + `contractIsEmpty`）+ `firstGuideSessions.get(sessionId)!==true` | `firstGuideSessions`（`Map`） |
| ② | `:4908`（块 `:4874-4912`） | `reportFormatTip() + objectiveOverLimitText(contract)` | `humanTurn===true` && `routeMark!==''` && **有**契约 && `reportFormatMarks.get(sessionId)!==routeMark` | `reportFormatMarks`，键 = `routeMark` = `userTurnMark`（`src/index.js:6796-6809`） |
| ③ | `:4928`（块 `:4913-4932`） | `turnEndTip()` | 上一轮结算掉了待处理路由（`src/index.js:6698` 置位 `turnEndTips`） | 注入时立即 `turnEndTips.delete`（一次性） |
| ④ | `:5248`（块 `:5147-5256`） | 5 项打包：卡住提醒 / **目标提醒(noGoal)** / 待确认承诺 / 工具失败简报 / 欠账清单 | 任一项非空（`:5147-5148`）且指纹与上次不同（`:5176`） | `briefedSessions` 指纹（`:5154-5175`） |

注入消息统一走 `injectedSessionMessage()`（`src/index.js:234-241`），形态是
`{ id: randomUUID(), role: 'user', source: { kind: 'system' }, content: [{ type: 'text', text }] }`
—— **`role='user'` 但 `source.kind='system'`**，所以在事件流里落成 `user/message`，而不是模型自己说的话。

#### 2.2 noGoal 提醒是 ④ 里的第 2 项，不是独立注入

- 置位：`src/index.js:5634-5658`（`tools/pre-execute`）——会话**动过手**且**仍无契约**才置 `noGoalWork`；只读命令不算（复用 `src/rules.js:3395-3420` 的 `isRouteBlockingTool`）。
- 消费：`src/index.js:5129-5134`（`agent/pre-step`）——`noGoalWork.delete(sessionId)` 先执行，然后 `if (!contract) noGoalTip = noGoalReminderText()`。
- **真正注入发生在 `:5248`**，且受 `:5176` 的指纹门控：`if (briefedSessions.get(sessionId) === fingerprint) return decision;`

> **由此产生一个文档没说的坑**：标记在 `:5130` 被清掉，而注入在 `:5248` 可能被指纹挡掉（此时 `noGoalTip` 已算出来，但因为指纹没变而 `return decision` 提前返回）→ **这一次「你还没有目标」提醒被静默吞掉，且标记已消耗**；要再提醒必须再动一次有副作用的工具。

#### 2.3 同一回合会不会注入两次？会。

- ①（首句引导）与 ④（noGoal 提醒）**同回合共存**：实测 **49 个会话**里 firstGoal 与 noGoal 落在同一个用户回合。
- 单回合内 noGoal 可被注入多次：实测 **146 个回合**出现 ≥2 次、**87 个** ≥3 次、**56 个** ≥5 次，**单回合最大 72 次**。
- 原因：④ 的指纹含 `turnBucket:${turnBucketIndex}`（`:5174`），而 `turnBucketIndex = Math.floor((turn-1)/3)`（`:5151-5153`，`REMIND_EVERY_N_TURNS=3` 在 `:3766`）——**每 3 轮换一次桶**，桶内其它项（欠账/工具失败简报）一变，整条指纹就变，noGoal 跟着重新注入。

#### 2.4 子代理会话也注入。会。

- 判定口径：注入会话用的是 `sessionIdOf(payload)` → `src/rules.js:2643-2655` 的 `sessionIdFrom(payload)`，**按 sessionId 分桶，不区分主会话/子会话**。
- 子会话的身份判据在会话头里：`src/index.js:2966-3011`（`describeSessionDeep`）与 `src/index.js:5763-5786`（`sessionTreeRootOf`）都看 `agent.session.header.parentSession` / `header.origin==='subagent'`；`src/tools.js:5207-5281` 同口径。

**实证（一条子会话文件，header 与注入行在同一个文件里）**

```powershell
node C:\Users\Administrator\AppData\Local\Temp\audit-verify-final.mjs 2>&1 | Select-Object -Last 6
Write-Output "EXIT=$LASTEXITCODE"
```

真实输出（节选，原文照抄）：

```
===== B) 子会话证据（parentSession + 注入原文） =====
session: --C-Users-Administrator-Documents-deepseek-harness-default-workspace--\003db453-78f2-4590-8d40-f72e6e063b36
parentSession 行: {"type":"session","version":4,"id":"003db453-78f2-4590-8d40-f72e6e063b36","createdAt":1794626658344,"cwd":"C:\\Users\\Administrator\\Documents\\deepseek-harness\\default-workspace","parentSession":"session-2f21ec3b-0ef7-4cf2-915a-77d24b37416b","isSeeded":false,"origin":"subagent","delegationDepth":1,"agentPreset":"cordis"}
注入行: {"type":"user/message","seq":35,"time":1794626672272,"data":{"id":"919d7d51-a13b-4c27-9898-b9b8af7c94d3","role":"user","source":{"kind":"system"},"content":[{"type":"text","text":"【提醒 · 你还没有目标】\n这个会话**还没有目标**：你这次干的活**没有里程碑、也没有验收** —— 做完了也留不下「做到哪一步」的痕迹。\n★ **这不是拦截**：你的工具照常能调，照常能干活（这条提醒只说这一次，后面不再重复）。\n★ 要接着干、要交给别人接着干，或者想让这事有验收标准 —— **先起一个目标**：\n   goal_declare({ objective: \"这次要做成什么\", acceptance: [\"做完怎么算好了\"] })\n★ 不想管目标也行 —— 提醒一次就完了，不拦你。"}]},"surfaceOp":"append"}
EXIT=0
```

全量统计（`audit-summarize-scan.mjs` 汇总，EXIT=0）：4119 个会话文件里 **4012 个是子会话**（文件内含 `parentSession`）；命中标记的 906 个会话里 **897 个是子会话**；noGoal 命中的 894 个会话里 **885 个是子会话**。

---

### Q3 频次：一个会话最多几次？`turnBucket` 怎么算？重启后重来吗？

#### 3.1 实测频次（`audit-injection-detail.mjs`，EXIT=0）

```
filesScanned: 4139
errors: 0
sessionsWithMarker: 890
noGoal_injections_per_humanTurn: {
  totalTurnsWithNoGoal: 966,
  turns_with_1: 966,
  turns_with_2plus: 146,
  turns_with_3plus: 87,
  turns_with_5plus: 56,
  maxPerTurn: 72,
  medianPerTurn: 1
}
firstGoal_repeatPerSession: {
  sessions_with_2plus: 2,
  top5: [
    { key: "...session-1b0e4439-9912-499c-bfb0-86949c4dce5a", hits: 3, humanTurns: 20 },
    { key: "...session-72596cb5-f1b4-4fd1-b7ce-d96cd4b5ba06", hits: 3, humanTurns: 10 }
  ]
}
sessions_where_firstGoal_and_noGoal_share_same_human_turn: 49
noGoal_gap_ms_between_consecutive_injections_same_session: {
  samples: 703, median: 97006, p10: 17785, min: 2235, gaps_under_60s: 264
}
top_sessions_by_noGoal: [
  { key: "--wsl.localhost-Ubuntu-22.04-home-fg-mini-hr--\\session-9fef9189-…", hits: { noGoal: 78 }, humanTurns: 13 },
  { key: "...session-1b0e4439-…", hits: { firstGoal: 3, noGoal: 47 }, humanTurns: 20 },
  { key: "...session-1bd456cb-…", hits: { noGoal: 45 }, humanTurns: 16 },
  { key: "...session-3d64817a-…", hits: { noGoal: 33 }, humanTurns: 11 },
  { key: "...210e13c7-fa61-44b2-b49d-ed791c898c1d", hits: { noGoal: 32 }, humanTurns: 1 },
  { key: "...session-72596cb5-…", hits: { firstGoal: 3, noGoal: 26 }, humanTurns: 10 }
]
```

要点：
- **一个会话最多 78 次 noGoal 提醒**（13 个用户回合）；也有「1 个用户回合里 32 次」的会话（`210e13c7`）——这类是自动续轮密集的子会话。
- 相邻两次注入间隔**中位数 97 秒**，703 次间隔里 **264 次不到 60 秒**，最短 2.2 秒。
- 绝大多数会话里 firstGoal 只出现 **1 次**（只有 2 个会话出现 3 次）。

#### 3.2 `turnBucket` 怎么算

`src/index.js:5151-5153`：

```js
const turnBucketIndex = Math.floor(
    Math.max(0, (currentTurns.get(sessionId) ?? 1) - 1) / REMIND_EVERY_N_TURNS,
);
```

- `REMIND_EVERY_N_TURNS = 3`（`src/index.js:3766`）。
- `currentTurns` 来自 `src/index.js:4673-4683`：`rawTurn = Number(payload?.turn)`，拿不到就按「第几次 pre-step」自增（源码注释 `:4678-4680` 明说真机上 `rawTurn` 是 `undefined`）。
- 桶号 = `floor((turn-1)/3)` → 第 1~3 轮同桶、第 4~6 轮同桶……**每 3 轮换一次桶**。
- 源码注释 `:5168-5173` 记录了口径演进：原来是「跨小时才重贴」（机器跑得快等于只贴一次），用户拍板改成方案 C（按轮次分桶），并特意用 `(turn-1)/3` 而不是 `turn/3`，否则第 3 轮就换桶变成「每 2 轮一次」。
- 指纹 = `src/index.js:5154-5175`：
  `[...pending.map(d => \`${d.id}:${d.status}\`).sort(), 'tool:'+toolBrief, 'stuck:'+stuckTip, 'promise:'+promiseTip, 'noGoal:'+noGoalTip, 'turnBucket:'+turnBucketIndex].join('|')`
  → **noGoal 文案本身进了指纹**，所以「这一条 noGoal 提醒」与「其它 4 项 + 桶号」绑定在一起：只要别的项变了，同一条 noGoal 会**再贴一次**。

#### 3.3 重启后重来吗？会。

代码依据：4 个去重 Map 全是进程内 `Map`（`src/index.js:2013-2026`、`:3605`），源码注释自述「进程内会话态，不落盘」；进程一停，Map 全清。

实证（`audit-verify-final.mjs` 真实输出，节选）：

```
### --C-Users-Administrator-Documents-deepseek-harness-default-workspace--\session-72596cb5-f1b4-4fd1-b7ce-d96cd4b5ba06  (注入条数 29)
  firstGoal	1794959032027	seq=17	chars=187
  noGoal	1794959054091	seq=48	chars=253
  ...
  firstGoal	1794997497118	seq=1566	chars=187
  noGoal	1794997535409	seq=1588	chars=253
  ...
  firstGoal	1795008891793	seq=2083	chars=187
  noGoal	1795008908089	seq=2097	chars=298
EXIT=0
```

- 同一个会话里 firstGoal 注入 **3 次**：第一次到第二次隔 **38465091 ms（≈10.7 小时）**，第二次到第三次隔 **11394675 ms（≈3.2 小时）**。
- `firstGuideSessions` 本该「同一会话只说一次」（`src/index.js:2020` 的注释就是这么写的），出现 3 次只能是**中间发生过进程重启**（或换了进程），Map 被清空后重新注入。
- 另一个会话 `session-1b0e4439` 的 firstGoal 文案长度是 **135 → 135 → 171 码点**，而当前版本是 **187**（见 Q1）→ 同一会话三次注入跨了**三个插件版本**。这同时说明：**被审文档里那些老会话的注入原文长度不能直接拿来当现状基线**。

---

### Q4 日志：注入成功有没有痕迹？失败是什么级别？`stateDir` 下有没有文件？

#### 4.1 逐注入点的日志矩阵

| 注入点 | 成功时 | 失败时 |
|---|---|---|
| ① 首句引导 `:4869` | **`logger.info`（`:4872`）**：`[${name}] 首句引导：这个会话还没有目标，已提示一次` | `logger.debug`（`:4856`）：`首句引导判定失败（按不注入处理）：…` |
| ② 汇报格式 `:4908` | **`logger.info`（`:4911`）**：`汇报格式：这个会话有目标，已提示用表格汇报进度` | `logger.debug`（`:4899`） |
| ③ 回合末 `:4928` | **`logger.info`（`:4929`）**：`回合末提醒：上一轮的新想法已进队列，提醒模型下次汇报时提一句` | —— |
| ④ 简报通道 `:5248` | 只在**欠账条数变了**时才 `logger.info`（`:5236`）：`开工前注入：这个会话还有 N 条未清欠账`；**noGoal 提醒本身成功时没有任何日志** | `logger.warn`（`:5252`）：`开工前注入失败（按不注入处理）：…` |
| ④ 的 noGoal 判定 | **无日志**（`:5129-5134` 成功路径不打日志） | `logger.debug`（`:5136`）：`「你还没有目标」提醒判定失败（按不提醒处理）: …` |
| ④ 的 noGoal 置位 | **无日志**（`:5634-5658` 成功路径不打日志） | `logger.debug`（`:5657`）：`「你还没有目标」标记失败（按不提醒处理）: …` |

> **结论**：被审文档 §2.3「注入成功零日志」**只对 noGoal 这一条成立**，对整个插件是**部分真**。而且恰恰是「最吵、用户最烦」的那条提醒没有成功日志 —— 这是最该补的一条。

#### 4.2 `logger.info` 落到哪儿？落到 `stateDir` 吗？**不落。**

- logger 来源：`src/index.js:1960` `const logger = ctx?.logger ?? console;`（另有 `src/index.js:1508` `deps?.logger ?? console`）。
- `C:\Users\Administrator\.dsh\logs` 实测只有 2 个文件：`startup-2026-10-31T15-31-25.365Z-…log`(17292)、`startup-2026-10-31T15-33-37.501Z-…log`(8072) → **插件的 `logger.info` 不落这个目录**，用户事后查不到。
- `C:\Users\Administrator\.dsh\storages\dsh-goal-contract` 全量文件：`ackgate-samples.jsonl`(2916639)、`apply-error.log`(3198379)、`critic-config.json`、`guard-decisions.jsonl`(32365382)+`.bak-20261105-162947`、`ledger.json`(18102999)+3 份备份、`native-sync.json`、`plain-notes.json`、`route-gate.jsonl`(613151)、`stuck-config.json`、`ledger/` 目录 —— **没有任何一条记录「注入」的日志文件**（`route-gate.jsonl` 记的是闸判定，常量见 `src/index.js:1170` `ROUTE_GATE_LOG_NAME`）。
- 全仓落盘写入点穷举（grep `appendFileSync|appendFile\(|createWriteStream|writeFileSync`）：`src/state-route.js:475`、`src/ledger.js:1649`/`1904`、`src/index.js:775`/`870`/`1219`/`1233`/`1268`/`1392`/`3532`/`6249-6307`/`6457-6477`、`src/client.js:8153`/`8171`/`8178` —— **没有一处写注入事件**。
- `src/sessionlog.js`（196 行，全文读过）只**读** `session.v4.jsonl.zstd` 取模型最后一轮说的话（承诺取证用），**不写任何日志**。

#### 4.3 用户事后其实能看到注入原文（在会话事件流里）

这是被审文档 §2.3 说错的地方：**注入不是「用户无法事后查」**，它落成 `user/message` 事件（`role='user'` + `source.kind='system'`），可从会话文件里读出来。本次全量扫描的真实计数：

```
filesScanned: 4119, filesSkippedTooBig: 20, bytesCompressed: 2613282002, errors: [], errorCount: 0
childSessionsDetected: 4012
sessionsWithAnyMarker: 906, sessionsWithMultipleMarkers: 81, childSessionsWithMarker: 897
markerAggregate: noGoal {sessions:894, lines:2371, childSessions:885}
                 reportFormat {sessions:32, lines:287, childSessions:31}
                 firstGoal {sessions:77, lines:245, childSessions:77}
                 turnEnd {sessions:7, lines:42, childSessions:7}
sourceKindAggregate: "role":"user" | "source":{"kind":"system"} | "kind":"system"  → count: 877
                     role=user | source.kind=user（真人）→ 14；source.kind=agent-teams → 1
```

---

### Q5 去重：3 处 Map 的键 / 生命周期 / 重启是否清空 / 子代理是否各算一次 / 有无落盘

| Map | 声明位置 | 键 | 生命周期 | 重启后 | 落盘？ |
|---|---|---|---|---|---|
| `noGoalWork` | `src/index.js:2016` | `sessionId` | 置位（`:5653`）→ 消费即删（`:5130`） | 清空 | 否 |
| `firstGuideSessions` | `src/index.js:2020` | `sessionId` | 注入那一刻才 `set`（`:4861`），**永不删除** | 清空 | 否 |
| `reportFormatMarks` | `src/index.js:2026` | `routeMark` = `userTurnMark`（`src/index.js:6796-6809`） | 每个新用户回合换一次键 → **同一会话可反复注入** | 清空 | 否 |
| `briefedSessions` | `src/index.js:3605` | `fingerprint`（`:5154-5175`，含 `noGoal:`/`turnBucket:`） | 注入之后才 `set`（`:5241`） | 清空 | 否 |

要点：

1. **四个 Map 全是进程内 `Map`，无一带落盘** → 重启全部清空（已被 3.3 的实证佐证）。
2. **子代理各算一次**：键都是 `sessionId`，子会话有自己独立的 `sessionId`（`src/rules.js:2643-2655` `sessionIdFrom`），所以每个子代理/队友/新对话**各有一套去重额度** —— 被审文档 §2.4 这句是对的。
3. **② 汇报格式提醒的去重键会随「用户新发一句话」而变**：`userTurnMark`（`src/index.js:6796-6809`）取最后一条**真人**消息的 `id|messageId|createdAt|at|time`，并刻意排除宿主注入的 `<goal_round …>` 续跑消息（注释 `:6798-6800`）。所以用户每发一条新话，`routeMark` 就变 → `reportFormatMarks` 比中 → **② 可以每个用户回合注入一次**（实测 32 个会话 / 287 行）。
4. **④ 的指纹含 `noGoal:${文本}` 与 `turnBucket:${桶号}`**：桶号每 3 轮变一次，其它项（欠账条数、工具失败简报）一变指纹就变 → noGoal 会被**重新贴**（实测 78 次/会话）。

---

### Q6 除那两条之外，插件还有没有别的往模型上下文塞文字的地方？

**有。插件一共 4 个注入点，被审文档只写了 2 个。** 穷举命令与输出：

```powershell
Select-String -Path 'C:\Users\Administrator\Documents\deepseek-harness\default-workspace\plugins\dsh-goal-contract\src\index.js' -Pattern 'injectedSessionMessage' | ForEach-Object { "$($_.LineNumber): $($_.Line.Trim())" }
```

真实输出：

```
234: export function injectedSessionMessage(text) {
4869: injectedSessionMessage(firstGoalTip),
4908: injectedSessionMessage(reportFormatText),
4921: //   消息体用 injectedSessionMessage（带稳定 id），不手写 role/content。
4928: injectedSessionMessage(turnEndTip()),
5248: injectedSessionMessage(text),
```

→ 定义 1 处 + **调用 4 处**（`:4869` / `:4908` / `:4928` / `:5248`）。

| 注入点 | 文案与码点数 | 时机 | 频次 | 日志 | 去重 |
|---|---|---|---|---|---|
| ① 首句引导 `:4869` | `firstGoalGuideText` **187** | 用户发话 + 无契约 | 每会话 1 次（重启后重来，实测有会话 3 次） | 成功 `info` `:4872`；失败 `debug` `:4856` | `firstGuideSessions`（进程内） |
| ② 汇报格式 `:4908` | `reportFormatTip` **127** + `objectiveOverLimitText` **93**（超 100 字时才有） | 用户发话 + **有**契约 + `routeMark` 变过 | **每用户回合可一次**（实测 32 会话 / 287 行） | 成功 `info` `:4911`；失败 `debug` `:4899` | `reportFormatMarks`（进程内，键随用户新话变） |
| ③ 回合末提醒 `:4928` | `turnEndTip` **26** | 上一轮结算掉待处理路由（`:6698` 置位） | 一次性（注入即删） | 成功 `info` `:4929` | `turnEndTips`（进程内） |
| ④ 开工前简报 `:5248` | 5 项打包：`卡住提醒` / **`目标提醒 253`** / `待确认承诺` / `工具失败简报` / `欠账清单` | 任一项非空 + 指纹变 | 随指纹变（实测 noGoal 单独出现 2371 行 / 890 会话） | 仅欠账数变化时 `info` `:5236`；失败 `warn` `:5252` | `briefedSessions` 指纹（进程内） |

**另外两类「看起来像注入、其实不是」的地方（别误改）：**

- `src/index.js:6364`、`:6535` 出现 `role:'user'`，但那是**插件自己发起的 LLM 调用**（`llm.stream({provider, model, system, messages:[{role:'user', …}]})`）：分别是承诺句改写 `rewritePromiseSentence` 与计划提示抽取 `PLAN_HINT_EXTRACT_SYSTEM`。`src/critic.js:404`/`:662`/`:986`、`src/goal-card.js:796` 同理。
- 全 src grep `role:'user'|systemPrompt|appendSystem|contextPrompt|prependSystem|addSystemMessage` 共 7 处，**没有** `systemPrompt` / `appendSystem` 这类「往系统提示里塞文字」的 API。
- `src/injected-markers.js:27-37` 的 `INJECTED_MARKERS`（`['<goal_round','<goal','<continuum','<harness','<system','<session','<tool']`）只是**识别**宿主注入消息的标记表（被 `src/rules.js:1360-1382` 的 `isHarnessInjectedMessage` 用），不产生注入。

---

## 3. 被审文档漏掉的问题（本次新增发现）

| # | 问题 | 证据 | 影响 |
|---|---|---|---|
| N1 | **插件有 4 个注入点，文档只写了 2 个** | `src/index.js:4869` / `:4908` / `:4928` / `:5248` | 评估「注入体量/频次」时漏算一半；② 汇报格式提醒（127 码点、**每用户回合一次**）完全没进视野 |
| N2 | **noGoal 提醒不是独立注入，是简报通道的第 2 项，受指纹门控** | `src/index.js:5129-5134` + `:5176` + `:5248` | 文档说「只注入一次」不准确：只要指纹变（同桶内欠账/工具失败简报一变）它就再贴一次 |
| N3 | **标记在 `:5130` 被清、注入在 `:5248` 可能被指纹挡掉 → 提醒被静默吞掉且额度已消耗** | `src/index.js:5130` 与 `:5176` | 用户「明明动了手却没看到提醒」，排查不到 |
| N4 | **注入成功没有落盘留痕**（4 个注入点只有 `logger.info`，不落文件） | `src/index.js:4872`/`:4911`/`:4929`/`:5236`；`~/.dsh/storages/dsh-goal-contract` 无 injections 文件 | 「用户无法事后查」对**日志**成立；但事件流里能查到（见 N5） |
| N5 | **文档说注入「用户无法事后查」不准确** | `~/.dsh/sessions/<ws>/<id>/session.v4.jsonl.zstd` 里 `user/message` + `source.kind='system'` 的原文 | 复核/客诉时有据可查，不必新造留痕机制（但要能捞出来，见建议单 S3） |
| N6 | **文档 §2.3 引用的 `~/.dsh/sessions-recovery/` 目录已不存在** | `Test-Path` → NOT FOUND | 按文档给的路径去核对会扑空 |
| N7 | **`firstGoalGuideText` 的长度从未量过**（文档 §8 自承） | 本次实测 **187 码点** | 结论从「未量」变成「合规但含判据」 |
| N8 | **同一会话的 firstGoal 会出现 3 次（重启后重来），且文案长度随插件版本变（135→171→187）** | `audit-verify-final.mjs` 输出 | 老会话的注入原文**不能**当现状基线 |
| N9 | **注入频次的真实量级远高于文档预期**：单会话最多 78 次、单回合最多 72 次、间隔中位数 97 秒 | `audit-injection-detail.mjs` 输出 | 「只提醒一次」的设计意图与实际行为差距很大，需要用实测数字定验收线 |
| N10 | **子代理会话是注入的重灾区**（885/894 个命中 noGoal 的会话是子会话；4012/4119 个会话文件本身就是子会话） | 全量扫描输出 | 修的时候必须一起考虑子代理，否则「主会话干净了、子代理还在刷」 |
| N11 | **子代理会话里 `humanTurn` 的判定很脆**：`isHumanTurnMessages`（`src/rules.js:3437-3443`）要求末条**不是**宿主注入、且列表里**存在**真人消息；父代理发给子代理的指令 `role` 也是 `user`，`source.kind` 不为 `'user'` 时**不算真人回合** | `src/rules.js:1405-1434`（子代理完成通知 / 派发消息 / 续跑消息全是 role=user，必须看 source.kind） | ① 首句引导在子会话里可能**永远不触发**（没有真人回合），而 ④ 的 noGoal 照贴 —— 这就是「子代理反复被提醒、主会话不响」的成因 |
| N12 | **简报通道会超预算截断**（`fitInjectionBudget`，`src/index.js:270-294`，预算 `INJECTION_BUDGET_CHARS=6000`、`INJECTION_KEEP_RECENT=12`），超了只留最近 N 条 + WARN | `src/index.js:258`/`:261`/`:270-294` | 一次注入可能同时带 253 + 欠账清单 + 工具失败简报，实测出现 chars=915 的单条注入 |

---

## 4. 建议的修法（按「一张单只干一件事」拆成可派活条目）

> 每条只动一个语义点，验收 ≤3 条、verify ≤2 条；代码类单走 `codekg_workflow(start)` 拍基线、完工 `finish` 看 verdict。

| 单号 | 做什么 | 改哪里（inScope） | 验收（可观察行为） |
|---|---|---|---|
| **S1** | 把 `noGoalReminderText` 拆成「短唤起 + 判据搬家」：注入体 ≤200 码点、不含 `goal_declare({...})` 示例；`goal_declare` 的用法说明搬进 **工具 description**（`src/tools.js`）或首句一次性引导 | `src/rules.js`（文案）、`src/tools.js`（工具描述） | ① 实测注入文本 ≤200 码点；② 同一段文案里不再出现 `goal_declare({`；③ 工具描述里能找到 `goal_declare` 的用法 |
| **S2** | 首句引导（187 码点）里的「100 字以内」判据 + `goal_declare` 提法按 `:197` 数值线处理：判据挪到工具描述，注入体只留短唤起 | `src/index.js:1927-1937`、`src/tools.js` | ① 首句引导 ≤200 且不含判据；② 判据在工具描述里可查 |
| **S3** | **让注入可事后查**：在 `stateDir` 下落一份 `reminders.jsonl`（时间、sessionId、通道、去重键、码点数、是否被指纹挡掉） | `src/index.js`（新增写文件） | ① 注入后 `stateDir/reminders.jsonl` 有一条记录；② 记录含 sessionId + 通道名 + 码点数 |
| **S4** | **持久去重**：把 `noGoalWork` / `firstGuideSessions` / `reportFormatMarks` / `briefedSessions` 的「已提醒过」落到 `stateDir`（或复用 ledger），重启后不再重贴 | `src/index.js`（Map → 持久层） | ① 重启后同一会话不再出现首句引导；② 重启后同一条 noGoal 不再重复 |
| **S5** | **修「提醒被静默吞掉」**：`:5130` 先删标记、`:5176` 后判指纹 → 改成指纹挡掉时**不消耗标记** | `src/index.js:5129-5134` 与 `:5176` | ① 指纹未变时，这次 noGoal 会在下一次可注入的回合补上；② 补上后仍只出现一次 |
| **S6** | **子代理口径**：给 ④ 的 noGoal 提醒加「子代理降噪」——子会话（`header.origin==='subagent'` 或 `parentSession` 非空）只提醒一次或直接不提醒 | `src/index.js:5129-5134` + 子会话判定 | ① 子会话里 noGoal 注入次数从最多 78 次降到 ≤1 次；② 主会话行为不变 |
| **S7** | **注入预算与截断留痕**：一次注入超 `INJECTION_BUDGET_CHARS` 时把被丢弃的条目标题写进文本，并落一条日志（现在是 WARN，控制台看不到） | `src/index.js:270-294`、`src/index.js:5180-5193` | ① 超预算时文本里能看出丢了哪些条目；② 有一条 `logger.info`/落盘记录说明截断 |
| **S8** | **同步订正被审文档**：把 §2.3 的 `sessions-recovery` 路径改成 `~/.dsh/sessions/**/session.v4.jsonl.zstd`，把「零日志」改成「noGoal 成功路径零日志、另外三条有 `logger.info` 但不落盘」，把「两条注入」改成「四个注入点」，补上 `firstGoalGuideText=187` | `docs/goal-contract-reminder-issues.md`（工作区根） | ① 文档里的 4 个注入点与码点数与本报告一致；② 文档给出的取证路径在本机存在 |

**依赖建议**：S1/S2（文案搬家）→ S4（持久去重）→ S7（预算留痕）；S3（留痕）独立可先做；S5/S6 独立可并行；S8 放最后（等前面对齐口径）。

**明确不要动**（沿用被审文档 §6 的边界）：`goalChangeGate` 与审批策略、【上一轮工具失败简报】、【CodeKG 闸】（属 dsh-codekg 插件）。

---

## 5. 复现命令清单（全部可直接粘进 pwsh）

### 5.1 量 4 条文案的长度与注入消息结构

```powershell
node C:\Users\Administrator\AppData\Local\Temp\audit-injection-length.mjs
Write-Output "EXIT=$LASTEXITCODE"
```
→ 输出见 §Q1（EXIT=0）。

### 5.2 定位插件里全部注入点（只有 4 个）

```powershell
Select-String -Path 'C:\Users\Administrator\Documents\deepseek-harness\default-workspace\plugins\dsh-goal-contract\src\index.js' -Pattern 'injectedSessionMessage' | ForEach-Object { "$($_.LineNumber): $($_.Line.Trim())" }
```
→ 输出见 §Q6（4 个调用点）。

### 5.3 逐条注入时间线 + 子会话实证（证明「重启后重来」和「子代理也注入」）

```powershell
node C:\Users\Administrator\AppData\Local\Temp\audit-verify-final.mjs 2>&1 | Select-Object -First 120
Write-Output "EXIT=$LASTEXITCODE"
```
→ 输出见 §Q2.4 / §Q3.3（EXIT=0）。

### 5.4 全量统计：每回合注入次数、firstGoal 重复、注入间隔

```powershell
node C:\Users\Administrator\AppData\Local\Temp\audit-read-json.mjs C:\Users\Administrator\AppData\Local\Temp\audit-injection-detail.out.json
Write-Output "EXIT=$LASTEXITCODE"
```
→ 输出见 §Q3.1（EXIT=0）。前置：`audit-injection-detail.mjs` 已在后台跑完并落 `audit-injection-detail.out.json`（PowerShell `>` 重定向 → UTF-16LE+BOM，故必须用 `audit-read-json.mjs` 读）。

### 5.5 确认「stateDir 下没有注入留痕」

```powershell
Get-ChildItem 'C:\Users\Administrator\.dsh\storages\dsh-goal-contract' | Select-Object Name,Length
```
→ 实测输出（1 个目录 + 14 个文件）：
```

Name                                      Length  
----                                      ------  
ledger                                           
ackgate-samples.jsonl                     2921315 
apply-error.log                            3208085 
critic-config.json                         329      
guard-decisions.jsonl                     32365382
guard-decisions.jsonl.bak-20261105-162947 84600    
ledger.json                               18102999
ledger.json.backup-s2-20261114            17984980
ledger.json.bak-1793927944493             921543  
ledger.json.bak-20261105-162947           463166  
ledger.json.bak-20261107-promise-cleanup  4038184 
native-sync.json                          899      
plain-notes.json                           17207    
route-gate.jsonl                          613697  
stuck-config.json                          127      
```
→ 无任何 injections/reminders 类文件；`route-gate.jsonl` 记的是闸判定（常量 `src/index.js:1170` `ROUTE_GATE_LOG_NAME`）。
（注：这些文件在审计期间仍在增长，例如 `ackgate-samples.jsonl` 从 2916639 涨到 2921315 字节；结论「没有注入留痕文件」不受影响。）

### 5.6 确认被审文档引用的 `sessions-recovery` 已不存在

```powershell
Test-Path 'C:\Users\Administrator\.dsh\sessions-recovery'
```
→ `False`（审计当时实测输出为 `NOT FOUND`）。

---

## 6. 本次没做到 / 不确定的地方（如实写，不补脑）

1. **没有在真机上重放注入**：本次全部结论来自**源码逐行核对 + 本机历史会话事件流回放**，没有重启 DSH 触发一次新注入。这对「代码现在会怎样」是充分的，对「此刻真机行为」不是直接证据。
2. **`currentTurns` 的真实取值口径**：`payload?.turn` 在真机上实测是 `undefined`（源码注释 `:4678-4680`），所以轮次靠 pre-step 自增；本报告里 `turnBucket` 的**公式**是源码事实，**每个会话的实际轮次数**没有独立核对。
3. **`debts.list` 是否过滤 `source==='brief'`** 未逐行确认：`src/debts.js:500-503` 的 `openDebts` 只按 `status !== 'done'` 过滤，而 brief 类欠账写的是 `status:'open', source:'brief'`（`src/index.js:5196-5238`）——**brief 欠账很可能被算进「未清欠账」清单**，进而影响 ④ 的指纹。这条只标为「未完全确认」，没有写成结论。
4. **20 个超大会话文件被跳过**（`filesSkippedTooBig: 20`，>12MB 压缩体积），因此频次统计是**下界**。
5. **`ackgate-samples.jsonl` 不能用来证明子代理消息的 `source.kind`**：全文件扫描 `"kind"` 计数为 0（它只记字段名列表，不记值）。子代理证据用的是会话文件 header + 注入行，不依赖 ackgate。
6. **`~/.dsh/sessions` 之外没找其它注入落点**：本机没有 `sessions-recovery`；其它可能的落点（如远程同步目录）本次没查。
7. **被审文档未逐字引用**：本次核对的是它的**结论清单**（§1/§2.1/§2.2/§2.3/§2.4/§3/§7/§8），方案段落（§4/§5/§6）只做边界确认，没有逐条评价其可执行性。

---

## 7. 写入范围与并发改动披露（复核员请先看这段）

### 7.1 本次只写了一个文件

| 文件 | 动作 | 字节数 | 写入时间 |
|---|---|---|---|
| `plugins/dsh-goal-contract/docs/audit-20261118-injection.md` | **新建**（本报告） | 39479（首次落盘时） | 2026-11-18 22:35:59 |

其它一切写入都在 `C:\Users\Administrator\AppData\Local\Temp\`（7 个一次性脚本 + 2 个 JSON 输出）。**`src/`、`test/`、`package.json`、`dist/`、`locale/`、`cordis.patch.yml` 一律未改。**

### 7.2 但插件仓里出现了 3 个不是我改的文件（如实披露）

`git -C <插件仓> status --porcelain` 在本次收口时的真实输出：

```
 M dist/client.js
 M src/client.js
 M test/sync-button-lost.test.mjs
?? docs/audit-20261118-injection.md
EXIT=0
```

`git diff --stat` 真实输出：

```
 dist/client.js                 |  41 ++++--
 src/client.js                  |  39 ++++--
 test/sync-button-lost.test.mjs | 292 ++++++++++++++++++++++++++++++++++++++++-
 3 files changed, 353 insertions(+), 19 deletions(-)
EXIT=0
```

这 3 个文件的修改时间（`Get-Item … | Select-Object LastWriteTime` 真实输出）：

```
Name                      Length LastWriteTime       
----                      ------ -------------       
client.js                 435739 2026/11/18 22:25:54   ← src/client.js
client.js                 459104 2026/11/18 22:35:30   ← dist/client.js
sync-button-lost.test.mjs 20131 2026/11/18 22:31:35
```

**这 3 处改动不是本次审计做的**，依据有三条：
1. 本次审计对仓库的**唯一写操作**是新建 `docs/audit-20261118-injection.md`（22:35:59），其余写操作全在 Temp 目录；
2. 本次审计**开工时**在插件仓内跑过 `git status --porcelain`，输出为**空**（EXIT=0）——说明这 3 个文件是在审计期间（22:25~22:35）被**别的会话/成员**改的；
3. 内容也无关：`src/client.js` / `dist/client.js` / `test/sync-button-lost.test.mjs` 属于 client 侧与 sync 按钮测试，与本审计读的 `src/index.js`、`src/rules.js` 的注入通道没有关系。

> **处理建议**：这 3 处改动**不是本次的产物**，不要算到本单头上，也不要由本单回滚。本次审计对它们的**唯一影响**是：`src/index.js` 的行号有可能被别人的改动推动，因此本报告里的 `src/index.js:NNNN` 行号请以**本报告写作时的仓库状态**为准；`src/rules.js` 与 `src/index.js` 的注入通道代码本次**未被任何人改动**（`git diff --stat` 里没有这两个文件）。
