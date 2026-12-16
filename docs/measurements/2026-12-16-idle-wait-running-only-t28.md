# 2026-12-16 · t28：等待态只认宿主子代理运行状态（删掉「10 分钟派活窗」与未终态团队任务两条猜的规则）

> 对象：`plugins/dsh-goal-contract`（主仓）｜真机：桌面宿主（Windows / node v24.22.1）
> 现场：**读数全部来自本次实跑**。

## 1. 真机现象（用户纠正，2026-12-16）

只是挂卡等用户、并没有子代理在跑，却因为「最近一段时间内有过团队派活类工具调用」被判 `waiting`
⇒ 不判空转、不提示、不打断，白等一段时间。用户原话：等待态**只能用宿主给的接口看有没有子代理在跑**。

真机审计 `~/.dsh/storages/dsh-goal-contract/sentinel/audit.jsonl` 里旧规则留下的三行（本地时间 2026-12-16）：

| at（本地） | sessionId | turnNo | verdict / layer | evidence | action |
|---|---|---|---|---|---|
| 13:49:51 | `98c85046-…` | 22 | waiting / 1 | `["最近 10 分钟内有团队派活类调用：agent_teams_send_message"]` | continue |
| 13:56:36 | `d7385551-…` | 1 | waiting / 1 | 同上 | continue |
| 13:58:36 | `aeaeffb7-…` | 14 | waiting / 1 | 同上 | continue |

## 2. 改了什么

### 2.1 `src/idle-v2.js`（判定内核）

- **删掉**：`IDLE_V2_WAIT_WINDOW_MS`（10 分钟）、`IDLE_V2_WAIT_MAX_ROUNDS`、`IDLE_V2_WAIT_MAX_MS`（等待预算）、
  `idleV2DispatchCalls()`、`idleV2OpenTeamTasks()`、`detectIdleV2` 的 `teamTasks` / `teamCalls` 入参、
  `createIdleV2State()` / `mergeIdleV2State()` 的 `wait` 状态（旧状态对象里残留的 `wait` 字段被忽略）。
- **层1 等待态唯一来源**：`runningSubagents > 0`（宿主子代理运行状态接口读到的实时 running 数）。
  命中 ⇒ `verdict=waiting, layer=1, idle=false`，`evidence = ["还有 N 个子代理正在跑"]`，理由不再提预算/时间窗/派活/团队任务。
  **没有时间窗、没有等待预算**：有 running 就一直等；没有 running（含读不到 / 失败 ⇒ 0）立即回层2/3/4（fail-open）。
- **层2 终态**：判据去掉 `openTeamTasks === 0`；证据/理由去掉「没有在跑的团队任务」。
- 保留但**不是等待判据**：`idleV2IsDispatchTool()` / `idleV2IsTerminalTask()`（只服务 `idleV2WindowAdvance` 的
  「这一轮有没有推进」与层2 `idleV2OwnWorkCount` 对 `ownTasks` 的判定；`src/activity.js` 的 `dispatched` / `newDispatch`
  仅用于推进统计与消息分类）。

### 2.2 `src/detect-runtime.js` / `src/index.js` / `src/activity.js` / `src/idle-guard.js`

- `createDetectRuntime` 去掉 `teamTasks` / `teamCalls` 两个 provider，不再传给 `detectIdleV2`；
  `context.runningSubagents` 是唯一等待来源（接线层 await `readRunningSubagents` 后传入；null/NaN ⇒ 0）。
- `src/index.js`：`readRunningSubagents` 文档明确「等待态唯一来源」；`onTurnEnd` 调用处注释同步（去掉「层1 只看派活类调用」）。
- `src/activity.js`：`isTeamDispatchTool` 注释说明它只用于推进/消息分类，不是等待判据（逻辑未动）。
- `src/idle-guard.js`：只改一行注释（等待态 = 只认宿主子代理运行状态），逻辑未动。

### 2.3 口径（README / docs / CHANGELOG）

- `README.md` / `README.en.md` 空转哨兵那一段：改成「等待态的唯一来源是宿主给的子代理运行状态；有 running 才等，
  没有 running（含读不到 / 出错）当轮即回正常判定，没有时间窗、没有等待预算」。
- `docs/idle-guard-verification.md`：§9 表格与 §10 口径同步（删掉「10 分钟派活窗」「等待预算」旧说法）；
  历史留档 `docs/measurements/2026-12-08-sentinel-detection-verify.md` 不动（那是当时的实测记录）。
- `CHANGELOG.md` 0.5.3 中英「等待态」条改写为新口径（删掉「旧规则保持原样」那句），验证口径数字更新为 3596；
  `docs/releases/v0.5.3.md` 与 `docs/platform-matrix.md` 按队长指示**未动**（队长另行同步）。

## 3. 修复前 / 后实跑对照（旧 = `git show HEAD:src/idle-v2.js`，新 = 工作区；同一输入）

| 场景 | 修复前（HEAD da5a637） | 修复后 |
|---|---|---|
| A1 刚调完派活工具（1 分钟前）、宿主没报 running（不传 runningSubagents） | **waiting / layer 1**，evidence `["最近 10 分钟内有团队派活类调用：agent_teams_create_task"]` | **not-idle / layer 0**，evidence `[]` |
| A2 同上、宿主报 `runningSubagents=0` | waiting / layer 1（同旧证据） | not-idle / layer 0 |
| A3 旧来源 `teamCalls` 里有刚发生的派活调用、`runningSubagents=0` | waiting / layer 1（同旧证据） | not-idle / layer 0（旧来源已不被读取） |
| B1 `teamTasks` 未终态、不传 runningSubagents | waiting / layer 1，evidence `["还有 1 个未终态的团队任务"]` | not-idle / layer 0（不再看团队任务） |
| B2 派活调用在 11 分钟前（旧窗口外） | not-idle / layer 0 | not-idle / layer 0 |
| C1 宿主报 `runningSubagents=1` | waiting / layer 1，`["还有 1 个子代理正在跑"]` | waiting / layer 1，`["还有 1 个子代理正在跑"]`（不变） |
| C2 宿主报 `runningSubagents=2` + 旧 state.wait 残留（rounds=99） | waiting / layer 1，`["还有 2 个子代理正在跑"]` | waiting / layer 1，同（旧 wait 字段被忽略） |
| D1 4 轮同样动作→同样观察、`runningSubagents=0` | idle / layer 3 | idle / layer 3（不变） |
| E1 里程碑全终态 + 无自有活 + 旧输入 teamTasks 未终态 | **waiting / layer 1**（被团队任务挡住，永远到不了 terminal） | **terminal / layer 2**，evidence `["里程碑 1 项全部终态","没有自己能做的活"]` |

运行层（`test/idle-subagent-waiting.test.mjs` 的 t28 判别力那条）：4 轮都调派活类工具 `agent_teams_create_task`、
`onTurnEnd` 传 `runningSubagents: 0` ⇒ 4 轮没有一轮 waiting/layer1；第 4 轮判 `idle / layer 3`、`action=hint`、有提示文案；
审计里不含「派活类调用」。旧逻辑下这 4 轮全是 waiting（不提示），改回必红。

## 4. 守卫测试（新增/改写）

- `test/idle-subagent-waiting.test.mjs`（17 → **21 条**）：
  - t10/t28 内核：runningSubagents=2 ⇒ waiting，证据只有「还有 2 个子代理正在跑」，理由无预算/时间窗/派活字样（旧 state.wait 残留不影响）。
  - **t28 内核判别力**：刚有派活类工具调用 + 旧来源 `teamCalls` / `teamTasks` 也传了、`runningSubagents=0` ⇒ 不 waiting、不命中层1（旧逻辑这里 waiting ⇒ 改回必红）。
  - **t28 内核**：子代理状态 idle / completed / inactive ⇒ `readRunningSubagents` 读回 running=0 ⇒ 不等待。
  - **t28 运行层判别力（真实接线）**：4 轮都调派活类工具、`runningSubagents=0` ⇒ 无一轮 waiting/layer1，第 4 轮 `idle/layer3/hint` 有提示；审计不含「派活类调用」。
  - **t28 真实接线（宿主接口报 running）**：宿主 `sub-1 running` + `sub-2 completed` ⇒ 审计 `waiting`、`action=continue`、evidence `["还有 1 个子代理正在跑"]`。
  - t10/t13/t16 既有接线与树根限制用例全保留（成员会话/非根不采用、根会话采用、树根排除）。
- `test/sentinel-idle-v2.test.mjs`（31 条）：层1 改为「只认 runningSubagents」：
  层1-a（判别力）刚调派活工具 + 旧 teamCalls、无 running ⇒ not-idle；层1-b runningSubagents=1 ⇒ waiting + 证据仅运行态；
  层1-b2 带旧 state.wait 残留仍只看 runningSubagents；层1-c 派活调用再近、旧预算"还有余额"也不 waiting；
  层1-d teamTasks 未终态不 waiting；层1-e 有 running 就一直 waiting（无时间窗/预算）；
  层2-a 证据/理由去掉「没有在跑的团队任务」；层2-d（判别力）传未终态 teamTasks、里程碑全终态 ⇒ terminal（旧逻辑 waiting ⇒ 改回必红）。
- `test/sentinel-runtime.test.mjs`（61 条）：旧 t82「未终态团队任务 ⇒ waiting」改为「运行层 + context.runningSubagents=1 ⇒ waiting/layer1，
  证据 `["还有 1 个子代理正在跑"]`，审计无「派活类调用」」。
- `test/sentinel-wiring.test.mjs`（18 条）：④ 等待态改为 `context.runningSubagents=1` ⇒ waiting；新增判别力：刚调 `team_create_task` 但 `runningSubagents=0` ⇒ 不 waiting、不命中层1。

## 5. 读数

- `node --test test/`：**3596 条**，通过 3596，失败 0（3592 → 3596：净增 4 条）。
- 分文件：`sentinel-idle-v2` 31/31、`sentinel-runtime` 61/61、`sentinel-wiring` 18/18、`idle-subagent-waiting` 21/21（四份合计 131/131）。
- 既有守卫仍在：`goal-confirm-gate` **39 条**、`goal_lifecycle` 输出枚举守卫 **2 条**、同步按钮状态守卫 **9 条**。
- `node scripts/check-client-build.mjs`：客户端产物与源码同步（源哈希 `67e73e1637fbd578`；本轮未改 `src/client.js` / `dist`）。
- `node --test test/measurements-claims.test.mjs`：4/4（CHANGELOG 读数句都有出处；3596 由本记录背书）。

## 6. 边界

- 未改 `src/rules.js`、`src/ledger.js`、`src/state-route.js`、`src/client.js`、`dist/`；未动 `docs/releases/v0.5.3.md`、`docs/platform-matrix.md`、
  `docs/measurements/2026-12-15-idle-askcard-wait/`、历史留档 `docs/measurements/2026-12-08-sentinel-detection-verify.md`。
- 「派活类工具」的识别仍保留在 `src/activity.js` / `src/idle-v2.js`（`idleV2WindowAdvance` 的「新派活」推进标记、消息分类），
  **不属于等待判定** —— 等待只看 `runningSubagents`。
- 等待态从此没有上限：只要宿主一直报有子代理 running，主会话就一直等（用户口径；停掉成员即可脱身）。
