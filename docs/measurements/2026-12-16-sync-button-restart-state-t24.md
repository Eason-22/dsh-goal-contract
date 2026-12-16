# 2026-12-16 · 真机修复 t24：同步按钮状态以账本权威读侧为唯一来源（restart 后不再显示「已完成」）

> 对象：`plugins/dsh-goal-contract`（主仓）｜真机现场：会话 `session-5e257200-127e-4913-aba2-553f9fc83be3` 的账本
> 现场：本地实测（Windows / node v24.22.1）。**读数全部来自本次实跑。**

## 1. 真机现场（用户截图报障）

用户点确认 → 目标真正完成 → 模型调 `goal_lifecycle(action:"restart")`，账本已经恢复为 `active`、13/13 勾选一条没丢，
可输入框上方进度条左侧那颗同步按钮还挂着绿色「✓ 已完成」。

账本原文（`~/.dsh/storages/dsh-goal-contract/ledger/session-5e257200-….jsonl`，全量 586 条，`accept` 共 13 条）：

| 行 | kind | state / request.status | 说明 |
|---|---|---|---|
| 569 | complete-requested | request.status = pending | 模型申请完成、等你确认 |
| 570 | phase | — | active → complete |
| 571 | complete | state = complete | 用户点确认收尾 |
| 572 | restart | state = active | 恢复目标（免确认） |
| 573 | phase | — | complete → active |
| 574 | native-resync | — | 原生目标已重建（restart：原生目标已完成 → 新建一个） |

即：restart 之后 `reduceGoalState(entries).state === 'active'`、`waitingHumanOf(entries).waiting === false`、
`completionRequestOf(entries).status === 'restarted'`。

## 2. 根因

`src/client.js` 的 `formatSyncButtonState` 里「已完成」的判据是三条并列：

```js
const finished = goalDone || nativeDone || contractCompleted;
```

- `goalDone`：账本归约状态是 complete（`nativeSync.goalState`，服务端按全量账本 `reduceGoalState` 算）；
- `nativeDone`：原生目标 `state/phase === 'complete'`；
- `contractCompleted`：契约里的验收条目全勾完了（`formatContractCompletion`）。

后两条都在**绕过账本猜「完成了」**。restart 不清勾选 ⇒ 13/13 一直全勾着 ⇒ `contractCompleted` 恒为 true
⇒ `finished` 恒为 true ⇒ 账本写 active 了，按钮还是 `done`「已完成」。
同型问题不止这一处：只要验收全勾着，「申请完成、等你确认」「用户拒绝（declined）」「等你拍板（paused）」
也都会被这条 `contractCompleted` 说成「已完成」；原生目标收尾而账本说还在进行中（错位）同样被 `nativeDone` 说成已完成。

## 3. 修法（一个决定一条路）

`formatSyncButtonState`（`src/client.js`）改为：

- **已完成 ⇔ 账本归约状态是 complete**（`nativeSync.goalState`，服务端按全量账本算好下发；
  `contractPending` 那道「账本说完成、可当前契约还有没勾完的验收」防线保留）。
  原生目标状态、契约勾选完成度**都不能再把 active 改写成已完成**；只有账本状态未知（老调用方没传 goalState）才退回旧口径。
- **申请完成、等你确认**（账本里有 pending 的 `complete-requested`）单独一态 `awaiting`「等你确认完成」。
  读法与面板那句「等你确认完成」同一把尺（`completionPendingHintOf(entries)`，与 `ledger.completionRequestOf` 同口径：
  遇 complete / restart 立刻不算 pending）。它排在「已同步 / 已暂停 / 同步丢了」之前 —— 停着等你，不是推进中。
- **等你拍板**（账本 `paused`，`waitingHumanOf` 认得的那种 pause）也显示「同步已暂停」（以前账本 paused + 原生还在跑会显示「推进中」）。
- **原生目标已收尾、账本却说还在进行中**（错位）⇒ `lost`「同步丢了」（提示里本来就写着「可能被标成完成」——
  点两下重新同步补回来）；不再说已完成，也不说推进中。
- 图标/文案/状态仍然同一份数据（`SYNC_BUTTON_STATES` 新增 `awaiting`，九态）；restart 后原生目标还没跑起来时是
  「已同步 · 待启动」（roundsStarted=0），跑起来了是「已同步 · 推进中」。
- **调用点同一份输入**：目标面板的徽标也改走同一个判定器、同一份 `state.entries`（以前只传 nativeSync/nativeGoal，
  且只认 synced/lost/unavailable，done/awaiting/paused 全写成「未同步」）；现在面板徽标与按钮同一套状态与配色。
  按钮（`GoalSyncButton`）本来就用 `ledgerEntries`，这次把它递进判定器当 `entries`。

## 4. 逐场景读数（修复前 = HEAD `git show HEAD:src/client.js`，修复后 = 工作区；同一输入同一把尺实跑）

| # | 场景 | 修复前（HEAD） | 修复后 |
|---|---|---|---|
| a | 首次 declare（进行中、无进度） | synced ·「已同步 · 推进中」 | synced ·「已同步 · 推进中」 |
| a0 | declare 后原生目标刚建好还没跑（roundsStarted=0） | synced ·「已同步 · 待启动」 | synced ·「已同步 · 待启动」 |
| b | 进行中、有进度（部分验收已勾） | synced ·「已同步 · 推进中」 | synced ·「已同步 · 推进中」 |
| c | 申请完成、等你确认（pending_confirmation，验收全勾完） | **done ·「已完成」** | **awaiting ·「等你确认完成」** |
| d | 用户拒绝（declined）仍进行中（验收全勾完） | **done ·「已完成」** | **synced ·「已同步 · 推进中」** |
| e | 真正完成（用户确认后，账本 complete） | done ·「已完成」 | done ·「已完成」 |
| f | 完成后 restart（账本 active、勾选保留、原生在跑）← 真机 bug | **done ·「已完成」** | **synced ·「已同步 · 推进中」** |
| f0 | 完成后 restart，原生目标刚重建、还没跑起来 | **done ·「已完成」** | **synced ·「已同步 · 待启动」** |
| g1 | 原生同步关闭 + 账本 complete | idle ·「已创建目标，点此开启同步」 | 同左（开关关着时按钮只表达开关，不说已完成） |
| g2 | 原生同步开启 + 原生 phase=complete 但账本 active（错位） | **done ·「已完成」** | **lost ·「同步丢了」** |
| g3 | 原生同步开启 + 原生目标没了 + 账本 active | lost ·「同步丢了」 | lost ·「同步丢了」 |
| g4 | 原生同步开启 + 原生 phase=complete + 账本 complete | done ·「已完成」 | done ·「已完成」 |
| g5 | 原生目标 paused + 账本 active | paused ·「同步已暂停」 | paused ·「同步已暂停」 |
| i1 | 等你拍板（账本 paused）+ 原生还在跑 | **synced ·「已同步 · 推进中」** | **paused ·「同步已暂停」** |
| i2 | 账本 complete，但契约又追加了没勾完的验收（contractPending） | **done ·「已完成」** | **lost ·「同步丢了」** |
| i3 | 账本还没勾完/没完成（无待确认），原生 active | synced ·「已同步 · 推进中」 | synced ·「已同步 · 推进中」 |
| k | 账本状态未知（老调用方没传 goalState）+ 原生 complete（兼容） | done ·「已完成」 | done ·「已完成」 |

补充（页面刷新后从账本重放）：不依赖任何内存态，只拿账本 `entries` 调 `reduceGoalState` 重算 goalState 再喂判定器 ——
restart 序列重放出 `synced ·「已同步 · 推进中」`；complete 序列 `done`；pending 序列 `awaiting`。

## 5. 守卫测试（新增 `test/sync-button-restart-state.test.mjs`，9 条；已登记 `test/index.js`）

1. 真机 bug：完成 → 用户确认 → restart（账本 active、勾选保留、contractCompleted=true）⇒ 绝不「已完成」；原生在跑 ⇒「已同步 · 推进中」，没跑起来 ⇒「已同步 · 待启动」。
2. 逐场景表（a/b/c/d/e/f/i 七行，state 与文案都断言；只有真完成那行是 done）。
3. pending_confirmation ⇒ `awaiting`「等你确认完成」，不是已完成也不是推进中；declined 回 `synced`；确认后 `done`。
4. 原生同步：关闭只说开关；开启 + 原生 completed 但账本 active ⇒ `lost`；原生消失仍 `lost`；账本 complete 优先 `done`；原生 paused ⇒ `paused`；账本 paused ⇒ `paused`。
5. 刷新重放（只吃 entries + reduceGoalState）。
6. contractPending（收尾后又追加了没勾完的验收）不算已完成。
7. **反证（改回必红）**：临时副本把 `finished` 改回旧公式 `goalDone || nativeDone || contractCompleted` ⇒ 同一条 restart 场景算出 `done`「已完成」（断言旧模块 done、真模块 synced）。
8. 界面级真渲染同步按钮（`createGoalSyncButton` + 假 React + mock fetch 状态载荷）：restart ⇒ `data-state=synced`、文案「已同步 · 推进中」、不含「已完成」；pending ⇒ `data-state=awaiting`「等你确认完成」；真完成 ⇒ `done`「已完成」。
9. 界面级面板徽标：restart ⇒「已同步」不是「已完成」；pending ⇒「等你确认完成」（警告色）；complete ⇒「已完成」。

既有断言的口径更新（配合 t24 的唯一改动既有文件）：
- `test/sync-button-lost.test.mjs`：状态表八态 → 九态（新增 `awaiting`）。
- `test/panel.test.mjs`：① 2026-11-23 那条「原生目标已收尾 ⇒ 已完成」改为「账本 active + 原生 completed ⇒ 错位告警 lost（不是已完成）；账本 complete ⇒ 已完成」；
  ② task-16 那条「7 条验收 / 18 个里程碑全做完 ⇒ 已完成」改为「全勾完但账本 active ⇒ 不许写已完成（已同步 · 推进中）；账本 complete 才写已完成」。

## 6. 读数

- `node --test test/`：**3592 条**，通过 3592，失败 0（3583 → 3592：新增 9 条）。
- `node --test test/goal-confirm-gate.test.mjs`：**39 条**，通过 39，失败 0（未改动）。
- `node --test test/sync-button-restart-state.test.mjs`：**9 条**，通过 9，失败 0。
- `node scripts/check-client-build.mjs`：客户端产物与源码同步（源哈希 `67e73e1637fbd578`；本轮重建了 `dist/client.js`）。
- `node --test test/measurements-claims.test.mjs`：4/4。
- 全量 3592 条的构成：收尾确认门相关用例 39 条、`goal_lifecycle` 输出枚举守卫 2 条、同步按钮状态守卫 9 条（其余为既有用例）。

## 7. 边界与未动项

- 未改 `src/state-route.js` / `src/index.js` / `src/rules.js` / `src/ledger.js` / `src/tools.js`：权威读侧（`reduceGoalState` / `waitingHumanOf` / `completionRequestOf`）本来就是对的，问题全在客户端判定器。
  `rules.phaseOfEntries` 不含 restart（它只服务「写入前算变化」；`handleRestart` 显式把 after 写成 'active'，账本 573 行 phase 记录为证），不在本单范围。
- 面板顶栏的「目标状态」徽标（`goalStatus`，`buildGoalStatus`）仍保留原有的「原生 completed/paused 反向显示」逻辑（不动账本）；本单只收口同步按钮与同步徽标。
- 未动 `docs/releases/v0.5.3.md`、`docs/platform-matrix.md`（队长未提交改动）；未 push。
- `CHANGELOG.md` 不在 t24 的 inScope 清单里 ⇒ 本轮没有改它（曾加过 t24 修复条目并把验证口径改为 3592 条 / 39 条 / 2 条 / 9 条，提交后因范围校验撤回）。**发布说明的 t24 修复条目与验证口径（全量 3592 条测试、同步按钮状态守卫 9 条）由队长在发布流程里补上。**
