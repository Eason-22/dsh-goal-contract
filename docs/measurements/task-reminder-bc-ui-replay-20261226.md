# 目标提醒 B+C —— 独立验证三：状态载荷→客户端徽章回放 / 工具文案可执行性 / 提醒与开关审计（2026-12-26）

| 字段 | 内容 |
| --- | --- |
| 日期 | 2026-12-26 |
| 版本 | 插件 `dsh-goal-contract` 0.5.8（`package.json` version = `0.5.8`；本轮**未改版本**、未 push、未动 `.agent-teams/`、未动主检出） |
| 源码 commit | 被测提交 `575e373`（分支 `dsh-093a788e-c150` 的 HEAD，含 `76f8687` t12 / `1617dd8` t2 / `8eeffdb` t11 / `e61d678` t8 / `99607de` t7）；任务书指定的基线 `76f8687` 已被 HEAD 包含。提交本报告时分支 HEAD 已推进到 `56b98c3`（他人 t10 提交，只改 `docs/requirements-reminder-bc-20261226.md`，未触及本次回放涉及的 `src/client.js` / `src/tools.js` / `src/task-readiness.js` / `src/milestone-reminder.js`） |
| 环境 | Windows 桌面主机；Node v24.22.1；**一次性隔离副本**（把工作树整目录复制到 `~/.dsh-scratch/work/goal-reminder-bc/t5-verify-20261226-2100/repo`）；仓内共享沙箱启动器 `test/support/dsh-test-sandbox/bin/dsh-sandbox.mjs` 跑测试；自写回放脚本落在 `~/.dsh-scratch/work/goal-reminder-bc/t5-verify-20261226-2020/harness/` |
| 怎么跑的 | 见 §2「命令原文」；**全程未在活工作树跑测试或任何会清理的测试**；**全程未使用任何删除命令**（临时物一律新建唯一 scratch 目录，旧目录保留） |
| 测什么 | ① 状态载荷 → 客户端徽章回放（父节点 / 叶子 / 独立里程碑 / pending / blocked / 已勾 / 已豁免 / 缺字段 / 坏载荷 的正反例、计数口径、title/data-task-ids 截断、旧 DOM 与写回不变）；② `goal_milestone(list)` 任务块文案与可执行性（每行 ≤300 码点、整块 ≤2000、可照抄的 nextStep）；③ `goal_lifecycle` 绑定引导逐字；④ 提醒 / 进度 / 开关审计（就绪不重复、冷却、关闭时 `injected:false` / `chars:0`） |
| 结论 | **通过（pass）**——三段回放脚本共 41 条断言全绿，仓内定向回归 285 条全绿；另登记 **1 条 medium 口径发现**（提醒正文父节点行仍带完整「已达标·待确认」，与列表行 / 客户端徽章口径不一致）、**1 条 low**、**1 条 info**（见 §7） |
| 限制 | **未做真机（真实宿主 / 浏览器）UI 实测**——见 §8；本次是「隔离副本 + 组件级渲染回放」，不是真机点击 |

---

## 1. 结论摘要

| 段 | 判据 | 结果 |
| --- | --- | --- |
| 客户端回放 | 父节点不出完整达标徽章 / 叶子与无子项独立里程碑出徽章 / summary.ready 与 readyKeys 同口径 / title 与 data-task-ids 前 5 个 + 「等 N 个」 / pending·blocked·已勾·已豁免·缺字段·坏载荷旧 DOM 不变 | **通过（18 / 18 断言绿）** |
| 工具文案 | `goal_milestone(list)` 普通行 / 父节点行 / blocked 行 / pending 行文案 + 证据线索 + 可照抄 nextStep；每行 ≤300 码点；整块 ≤2000；`goal_lifecycle` bindingGuidance 逐字 | **通过（10 / 10 断言绿）** |
| 提醒 / 进度 / 开关 | 就绪事件只提醒一次；冷却期内不提醒；开关关着时 `injected:false` / `chars:0` 且不推进注入态 | **通过（13 / 13 断言绿）** |
| 仓内定向回归 | `task-readiness-client` / `task-readiness-tools` / `task-readiness` / `milestone-reminder` / `milestone-reminder-wiring` / `client-boot` / `panel` | **tests 285 / pass 285 / fail 0 / skipped 0，退出码 0** |

---

## 2. 命令原文（可重跑）

### 2.1 一次性隔离副本（只复制，不删除任何目录）

```powershell
$root2="$env:USERPROFILE\.dsh-scratch\work\goal-reminder-bc\t5-verify-20261226-2100"
$src="C:\Users\Administrator\Documents\deepseek-harness\default-workspace\plugins\dsh-goal-contract\.agents\worktrees\dsh-093a788e-c150"
New-Item -ItemType Directory -Force -Path "$root2\repo" | Out-Null
Get-ChildItem -Force $src | Where-Object { $_.Name -ne '.git' } | ForEach-Object { Copy-Item -Path $_.FullName -Destination "$root2\repo" -Recurse -Force }
```

### 2.2 自写回放脚本（三段，只读隔离副本）

```powershell
$root="$env:USERPROFILE\.dsh-scratch\work\goal-reminder-bc\t5-verify-20261226-2020"
node "$root\harness\replay-client.mjs"     # 客户端徽章回放
node "$root\harness\replay-tools.mjs"      # 工具文案回放
node "$root\harness\replay-reminder.mjs"   # 提醒 / 进度 / 开关审计回放
```

回执（各脚本末行）：

```
[replay-client] 通过 18 / 失败 0
[replay-tools] 通过 10 / 失败 0
[replay-reminder] 通过 13 / 失败 0
```

### 2.3 仓内定向回归（隔离副本内，经共享沙箱启动器）

```powershell
Set-Location "$root2\repo"
node test/support/dsh-test-sandbox/bin/dsh-sandbox.mjs run --owner goal-reminder-bc --task t5 -- node --test test/task-readiness-client.test.mjs test/task-readiness-tools.test.mjs test/task-readiness.test.mjs test/milestone-reminder.test.mjs test/milestone-reminder-wiring.test.mjs test/client-boot.test.mjs test/panel.test.mjs
```

沙箱回执（权威退出码）：

```json
{"tool":"dsh-test-sandbox","event":"run-summary","root":"C:\\Users\\Administrator\\.dsh-scratch\\work\\t5\\20261226T120615Z-98d7fa6a","kind":"work","owner":"goal-reminder-bc","task":"t5","runId":"20261226T120615Z-98d7fa6a","isolateHome":false,"exitCode":0,"signal":null,"cleanup":{"ok":true,"errors":[]}}
```

TAP 汇总原文：

```
ℹ tests 285
ℹ pass 285
ℹ fail 0
ℹ skipped 0
```

---

## 3. 客户端回放读数（状态载荷 → 面板徽章）

**夹具（我自备，与仓内测试夹具不同）**：契约 m1（子项 a1 未勾、a2 已勾、a3 已豁免）/ m2（子项 b1 未勾）/ m3（无子项独立里程碑）；
载荷 = canonical 形态（m1 为 `nodeOnly:true` + `pendingChildKeys` + `label:''`，m1/a1 与 m3 为 `state:'ready'` + 完整标签，m2/b1 pending，另有缺 `milestoneId` 的坏项与非对象项）。

### 3.1 净化与口径

| 读数 | 值 |
| --- | --- |
| canonical 载荷净化后 items | `['m1', 'm1/a1', 'm2/b1', 'm3']`（缺 `milestoneId` 的项与非对象项被丢弃） |
| m1（父节点） | `nodeOnly:true`、`label:''`、`pendingChildKeys:['m1/a1','m1/a3']` |
| m1/a1（叶子） | `nodeOnly:false`、`label:'已达标·待确认'` |
| `summary.ready` / `readyKeys` | 只数**带完整标签**的 ready 项；`m1` **不计入**（`readyKeys` 不含父节点） |
| 幂等 | `readTaskReadiness(readTaskReadiness(x))` 逐字等于 `readTaskReadiness(x)` |

### 3.2 渲染正反例（组件级渲染，`createGoalPanel` + 假 React，逐节点读数）

| 场景 | 期望 | 实测 |
| --- | --- | --- |
| 叶子 m1/a1 ready | 出徽章，文本逐字「已达标·待确认」，`data-role=task-readiness-badge`、`data-target-key=m1/a1` | **一致**（徽章 1 个） |
| 父节点 m1（nodeOnly ready） | **父行不出徽章**；父行文本不含「已达标」「待确认」 | **一致**（父行徽章 0 个） |
| 无子项独立里程碑 m3 ready | 父行出徽章 | **一致**（徽章 1 个，`data-target-key=m3`） |
| pending（m2/b1） | 不出徽章 | **一致**（0 个） |
| 徽章总数 | = `summary.ready` | **一致**（徽章 2 个 = `summary.ready` 2；键集合 `['m1/a1','m3']`） |
| 伪造完整 label 的 nodeOnly 父节点 | 仍不出徽章 | **一致**（父行 0 个） |
| 已勾（m1/a2）/ 已豁免（m1/a3） | 不出徽章 | **一致**（各 0 个） |
| 契约外的伪造目标（m9） | 面板不出徽章（无匹配行） | **一致**（0 个） |
| 8 个 passed 任务 | `title` 只列前 5 个 id + 「等 8 个已通过」；`data-task-ids` 只留前 5 个 | **一致**（`data-task-ids='t1,t2,t3,t4,t5'`；title 含 `t1、t2、t3、t4、t5 等 8 个已通过`，不含 `t6`） |
| 恰好 5 个 passed | 不出现「等 N 个」 | **一致**（title `x1、x2、x3、x4、x5 已通过`） |
| 旧 DOM / 计数不变 | 只有 pending/blocked 的载荷 ⇒ 与「无载荷」渲染逐字相同 | **一致**（骨架与文本逐项相同） |
| 父节点 ready 载荷 | 与「无载荷」渲染逐字相同（不出徽章、不改勾选态） | **一致**（骨架与文本逐项相同） |
| 坏载荷（`null` / `undefined` / 字符串 / 数字 / 数组 / 缺 `items` / 非法 `status` / `items` 非数组） | 不渲染徽章、旧 DOM 不变 | **一致**（7 种坏载荷下骨架逐字相同） |
| 写回通道 | 勾选切换回调不因就绪载荷而变（回调形状一致） | **一致** |

### 3.3 敌意载荷下的计数差（低危登记，见 §7 F2）

敌意载荷（伪造完整 label 的父节点 + 已勾 + 已豁免 + 契约外目标）下：
`summary.ready = 4`、**可见徽章 = 1**、差 = 3。客户端净化层不知道契约的勾选/豁免态，也不知道契约里有没有这一行 ⇒ 只能靠「渲染时按契约行过滤」挡住徽章；**计数与可见徽章在敌意载荷下可能不等**（canonical 载荷下两者恒等）。

---

## 4. 工具文案回放读数（`goal_milestone(action:"list")`）

**载荷不是手写的**：由 `computeTaskReadiness`（服务端真模块）从「契约 + declare 账本条目 + 团队任务」算出来（`m1` 父节点绑 `t1`、`m1/a1` 绑 `t2` verification pass、`m2` 绑 `t5`、`m3` 绑 `t6` in_progress、`m4` 绑 `t7` verdict=needs_revision）。

### 4.1 结构化回执

| 读数 | 值 |
| --- | --- |
| `listed.status` | `listed` |
| `listed.taskReadiness` | JSON-safe；items 顺序 = 契约顺序：`['m1','m1/a1','m2','m3','m4']` |
| 服务端 `summary` | `{ items:5, ready:3, pending:1, blocked:1 }`（**ready 含父节点 m1**，供 planner 提醒用） |
| 客户端净化后 `summary` / `readyKeys` | `{ items:5, ready:2, … }` / `['m1/a1','m2']`（**ready 不含父节点**，与徽章同口径） |

### 4.2 渲染原文（任务块逐字）

```
任务联动（AgentTeams，团队 team-t5-readings；只读，不会自动勾选；验收仍走既有判据）：
- [节点绑定已通过·子验收未勾] m1 里程碑一（带验收子项） — 任务 t1 已通过；证据线索：.agent-teams/team-t5-readings/team.json → tasks[id=t1]；下一步：节点 m1 的绑定任务已通过；其下验收子项仍未勾（m1/a1）：请先按既有判据逐条验收子项，不要直接 accept 整个里程碑节点。
- [已达标·待确认] m1/a1 验收甲一 — 任务 t2 已通过；证据线索：.agent-teams/team-t5-readings/team.json → tasks[id=t2]；下一步：用 goal_milestone(action:"accept", milestoneId:"m1", acceptanceId:"a1", evidence:"<引用任务 t2 的通过记录原文；见 .agent-teams/team-t5-readings/team.json>") 提交验收；仍按既有判据判定。
- [已达标·待确认] m2 里程碑二（无子项） — 任务 t5 已通过；证据线索：.agent-teams/team-t5-readings/team.json → tasks[id=t5]；下一步：用 goal_milestone(action:"accept", milestoneId:"m2", evidence:"<引用任务 t5 的通过记录原文；见 .agent-teams/team-t5-readings/team.json>") 提交验收；仍按既有判据判定。
- [待完成] m3 里程碑三（待完成） — 任务 t6 in_progress；尚未达标。
- [被阻止] m4 里程碑四（被阻止） — 任务 t7 completed / verdict=needs_revision；被阻止，未通过前不会达标。
```

| 读数 | 值 |
| --- | --- |
| 各行码点长度 | 父节点行 **175** / 叶子行 **256** / 独立里程碑行 **239** / pending 行 **46** / blocked 行 **77** ⇒ **全部 ≤300** |
| 任务块整块码点 | **854**（≤2000） |
| 完整「已达标·待确认」在块内出现次数 | **2**（叶子 + 无子项独立里程碑；父节点行 **0** 次） |
| 父节点行内容 | 不含「已达标」「待确认」、不含 `action:"accept"`；「下一步：」之后**逐字等于** canonical `item.nextStep` |
| 叶子行 | 列出通过任务（`任务 t2 已通过`）+ 证据路径 + pointer（`tasks[id=t2]`）+ **可照抄**的 `goal_milestone(action:"accept", milestoneId:"m1", acceptanceId:"a1", evidence:…)` |
| pending / blocked 行 | 文案逐字「尚未达标。」「被阻止，未通过前不会达标。」，不含任何达标标签 |
| 泄漏检查 | 任务块**不含** `task.output` 正文（`实现说明正文` 0 命中） |
| 追加位置 | 旧 `message` 与旧 `nextStep` 逐字在前，任务块追加在其后 |
| 只读性 | list 之后账本历史里 `accept` 记录 **0** 条（只有 1 条 declare） |

### 4.3 `goal_lifecycle` 绑定引导

| 读数 | 值 |
| --- | --- |
| `declared.bindingGuidance` | 与 `TASK_BINDING_GUIDANCE_TEXT` **逐字一致**（`===` 判定为真） |
| 长度 | 与常量长度一致 |
| `declared.message` | 末尾带同一段引导 |

---

## 5. 提醒 / 进度 / 开关审计回放读数

| 读数 | 值 |
| --- | --- |
| 就绪提醒正文（服务端 `buildTaskReadinessNotice`） | 抬头逐字「【已达标·待确认】」；含未勾 N；给出 `goal_milestone(action:"list")` 下一步；**≤600 码点** |
| 正文里父节点那行 | `· 节点 m1 绑定任务已通过（已达标·待确认）；仅指该节点，其下未勾验收子项 m1/a1 仍未勾（任务 t1 completed）` ← **含完整标签**，见 §7 F1 |
| 就绪动作规划 | `planMilestoneReminderStep` 产出 `type:'readiness'` 动作，reason 逐字形如「任务/验证事件达标·待确认（未勾 m1/a1、m1、m2；团队 …；任务 …）」 |
| **就绪不重复** | commit（`injected:true`）后再规划 → **不再有 readiness 动作**（只余进度/陈旧类动作） |
| 冷却 | `milestoneNudgeCoolingDown({currentStep:41,lastInjectedStep:40})` = `true` ⇒ 冷却期内不出就绪提醒；`milestoneReminderCoolingDown` 步/轮判定一致 |
| 进度行 | 叶子就绪 ⇒ 进度行出现「已达标·待确认 N 项」；**只有父节点就绪** ⇒ 进度行**不出现**任何达标标签（父节点不计入计数，也不把子项标成就绪） |
| 开关开着 | `injectWithAudit` ⇒ `injected:true`，`decision.messages` +1 条，审计行 `chars:15`、`injected:true` |
| 开关关着 | `injectWithAudit` ⇒ `injected:false`，`decision.messages` **0** 条，审计行 `chars:0`、`injected:false`、`reason` 含「该类注入被设置页开关关掉」 |
| 审计两行一一对应 | `injections.jsonl` 原文两行：`{"turn":40,"class":"milestone-reminder","chars":15,"reason":"就绪提醒","injected":true}` / `{"turn":41,"class":"milestone-reminder","chars":0,"reason":"就绪提醒；该类注入被设置页开关关掉","injected":false}` |
| 开关关闭时的状态提交 | `commitMilestoneReminderAction({injected:false, suppressed:true})` ⇒ `lastInjectedStep` / `lastInjectedAt` **不推进**，但记下「已抑制」（重开不补发） |
| 陈旧兜底行 | ≤800 码点；父节点就绪**不**把未勾子项标成 `[已达标·待确认]` |

---

## 6. 仓内定向回归读数（隔离副本）

| 指标 | 值 |
| --- | --- |
| tests | **285** |
| pass | **285** |
| fail | **0** |
| skipped | **0** |
| 沙箱退出码 | **0**（`cleanup.ok:true`） |

覆盖文件：`test/task-readiness-client.test.mjs`、`test/task-readiness-tools.test.mjs`、`test/task-readiness.test.mjs`、`test/milestone-reminder.test.mjs`、`test/milestone-reminder-wiring.test.mjs`、`test/client-boot.test.mjs`、`test/panel.test.mjs`。

> 说明：第一次在**结构不完整**的副本（缺 `locale/`、`dist/`、`scripts/`）上跑同一条命令，出现 3 条 ENOENT 类失败——那是**副本缺目录**造成的，不是实现回归；在**完整副本**（§2.1 的整目录复制）上同一条命令 `fail 0`。本目录下的记录一律以完整副本读数为准。

### 6.1 本报告入库后的文档守卫读数

把本报告复制进隔离副本后，跑文档侧守卫（含行尾守卫 `git ls-files --eol` 与读数出处守卫）：

```powershell
Set-Location "$root2\repo"
node test/support/dsh-test-sandbox/bin/dsh-sandbox.mjs run --owner goal-reminder-bc --task t5-docs3 -- node --test test/line-endings.test.mjs test/measurements-claims.test.mjs test/docs-exempt.test.mjs
```

读数：`tests 13 / pass 13 / fail 0 / skipped 0`，退出码 `0`。
另手工核过本报告字节：`CR=0 / LF=244`（纯 LF）。

---

## 7. 发现与残余

### F1（medium，口径不一致，不阻塞）—— 提醒正文里的父节点行仍带完整「已达标·待确认」

- 位置：`src/task-readiness.js:1034`（`buildTaskReadinessNotice` 的父节点分支）。
- 实测原文：`· 节点 m1 绑定任务已通过（已达标·待确认）；仅指该节点，其下未勾验收子项 m1/a1 仍未勾（任务 t1 completed）`。
- 冲冲点：**同一屏两套口径**——`goal_milestone(list)` 任务块（父节点行 `[节点绑定已通过·子验收未勾]`）、客户端面板徽章（父节点**不出**徽章）、进度行（父节点**不计入**计数）都走「父节点不带完整达标标签」；只有**就绪提醒正文**仍带完整标签。
- 性质：与 t1 复审的同名发现一致（本轮独立复现）。属文案口径收口范围（提醒正文 vs 列表行），不属本任务写区，**不改代码**，登记给上游收口。

### F2（low，敌意载荷下的计数差）—— `summary.ready` 与可见徽章数可能不等

- 实测：敌意载荷下 `summary.ready = 4`、可见徽章 = 1、差 = 3。
- 原因：客户端净化层不知道契约的勾选/豁免态，也知道不了契约里有没有这一行；徽章靠「渲染时按契约行过滤」挡住，计数不做同样过滤。
- 风险评估：**低**。canonical 载荷（服务端 `computeTaskReadiness` 产出，已勾/已豁免/不存在的目标本就不出现）下两者恒等（本次实测徽章 2 = `summary.ready` 2）。服务端是可信来源 ⇒ 属**已知低危**，按 N 级登记，不夸大。

### F3（info，两套 readyKeys 口径，按设计）—— 服务端 readyKeys 含父节点、客户端 readyKeys 不含

- 实测：同一份 canonical 载荷，服务端 `readyKeys = ['m1','m1/a1','m2']`（含父节点 m1），客户端净化后 `readyKeys = ['m1/a1','m2']`。
- 这是两处**用途不同**的口径（planner 提醒口径 vs 面板徽章口径，§5.2.3.6 / §5.5），本轮只做读数核对，不改任一侧。

### 残余风险

- 真实宿主上的**就绪提醒注入**只做了纯逻辑回放（`planMilestoneReminderStep` / `commitMilestoneReminderAction` / `injectWithAudit`），**没有**在真机里点一次真实的 AgentTeams 绑定 → 提醒落地的整链未做真机实测。
- 面板徽章是**组件级渲染回放**（`createGoalPanel` + 假 React + 逐节点读数），**不是**浏览器里的像素级观察。

---

## 8. 限制（如实声明：未做真机 UI 实测）

1. **未做真机 UI 实测**：本轮没有在真实 DSH 宿主 / 浏览器里打开「目标」页签、注入 AgentTeams 绑定任务、观察徽章像素与交互。原因是：本轮的隔离副本不带宿主会话，真实页面实测需要在本会话的活工作区里造团队任务并触发注入——会动到活状态与账本，超出本任务「只读核对、不改生产代码/测试」的边界。
2. 因此「徽章出没」是**组件级渲染回放**（真实现 `createGoalPanel` / `readTaskReadiness` 代码，产物树逐节点读数），不是浏览器像素级观察；**不冒充**真机结论。
3. 隔离副本是**整目录复制**（不含 `.git`），不是 `git clone`；因此副本内跑的是**工作树当前内容**（= HEAD `575e373` + 未提交改动；本轮开工时 `git status --short` 为空）。
4. 本轮**没有**改动任何生产代码、测试或 `.agent-teams/`；唯一入库文件是本报告（本地提交，未 push、未改版本号）。

---

## 9. 证据文件位置

| 证据 | 位置 |
| --- | --- |
| 本报告（入库） | `docs/measurements/task-reminder-bc-ui-replay-20261226.md` |
| 回放脚本（未入库） | `~/.dsh-scratch/work/goal-reminder-bc/t5-verify-20261226-2020/harness/replay-client.mjs`、`replay-tools.mjs`、`replay-reminder.mjs`、`readings.mjs` |
| 隔离副本（未入库） | `~/.dsh-scratch/work/goal-reminder-bc/t5-verify-20261226-2100/repo` |
| 定向回归日志（未入库） | `~/.dsh-scratch/work/goal-reminder-bc/t5-verify-20261226-2100/targeted-tests.log` |
| 注入审计样本（未入库） | `~/.dsh-scratch/work/goal-reminder-bc/t5-verify-20261226-2020/audit/injections.jsonl` |
