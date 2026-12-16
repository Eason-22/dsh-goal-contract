# 2026-12-16 · t32（部分完成）：完成确认无通道改 fail-closed（先挂着等你）+ 中低项清理（旧判定 legacy 下架未完成）

> 对象：`plugins/dsh-goal-contract`（主仓）｜起点 HEAD `ab9d52f`（t28）
> 本记录只为读数留档；**高-2「下架老判定 legacy」本单未完成**（见 §5）。

## 1. 高-1 完成确认通道不可用 ⇒ fail-closed（先挂着等你）

`src/tools.js` `resolveCompletionConfirmation`：

- 旧：`channel` 不是函数 ⇒ `{kind:'unavailable'}` ⇒ `handleComplete` 直接落到收尾（0.5.2 老口径：没经用户点头就写 complete、结原生目标、完成记录无 `userApproved`）。
- 新：`channelAvailable = typeof channel === 'function'`；没通道（或通道抛错，`channelFailed`）⇒ 当作「还没有人答复」：
  只写一条 `complete-requested`（pending）留痕 ⇒ 返回 `pending_confirmation`（`awaitingConfirmation:true`、`confirmed:false`、`channelUnavailable:true`）。
  目标仍是 `active`、自动续跑暂停（`waitingHumanOf.waiting === true`）、**不写 complete 记录、原生目标不结掉**；直到用户确认（通道可用 / 对话明确点头）后再调 `complete` 才真的完成。
- 相关文案/注释：`src/tools.js` 口径表、outcome 注释、pending 回执 message；`README.md` / `README.en.md` 的「兜底口径 / Fallback」条；`CHANGELOG.md` 0.5.3 中英新增条目。
- 测试：`test/goal-confirm-gate.test.mjs` 39 → **41 条**：新增两条——没通道 ⇒ pending_confirmation + channelUnavailable + active + 0 complete + native 未结 + waitingHuman true + 有 complete-requested；通道抛错同样 fail-closed；对照：有通道 pending→confirmed 第二次才 ok。原反证变异体从 `{kind:'unavailable'}` 改为「直接当作已确认」（模拟闸被拆），仍必红。
- 受影响的既有测试（原先依赖「无通道 complete 一次就完成」造「已完成」前置）已改成给「先申请、用户点头后才完成」的测试通道并调 complete 两次：tools / collectors / phase-trace / lane-anomaly-complete / ideas-on-complete / v5-note / goal-lifecycle-output-enum / downgrade-gate / complete-debt-coverage / plan-approval-gate / behavior-contract-matrix / debts / goal-confirm-gate 各按需调整；**没有任何断言放宽**。

## 2. 中-3：按钮不再在账本状态未知时退回旧口径

`src/client.js` `formatSyncButtonState`：`const finished = ledgerKnown && goalDone;`（删掉 `goalKnown ? … : goalDone || nativeDone || contractCompleted` 的旧兜底与 `contractCompleted` 局部变量）。
判据：账本状态未知（没传 goalState）⇒ 不判「已完成」。`test/sync-button-restart-state.test.mjs` 的 t24 反证变异体同步改为等价旧公式（`goalDone || nativeDone || (syncInfo.contractCompleted === true)`），改回必红仍成立。

## 3. 中-4：「等你确认完成」由服务端全量权威标志下发

- `src/state-route.js` `buildStatePayload`：新增 `completionPending: completionRequestOf(allEntries).pending === true`（按**全量**账本 allEntries 归约，不受回包只留最近 200 条裁剪影响）。
- `src/client.js`：`formatSyncButtonState` 的 `sync.completionPending` 为布尔时优先（awaiting 态）；面板徽标路径传 `state.completionPending`；面板顶栏 `dashboardCompletionHint` 也优先用该标志，老服务端没这个字段才退回扫 `entries`（`completionPendingHintOf`）。横幅 `GoalSyncButton` 新增 `completionPending` state，从 `result.data.completionPending`（及投影 view）取值并传入判定器。
- 服务端/投影两条路都走 `buildStatePayload` ⇒ 同一份全量来源。

## 4. F2 / F3（t30 复审 t28 的两条 low）与低-8

- **F2**：`test/idle-subagent-waiting.test.mjs` t28 运行层判别力那条：断言前先 `await runtime.flushAudit()`，并先断言审计里真有 ≥4 行 idle 且含「同一动作→同一观察」的新证据，再断言不含「派活类调用」（不再是空断言）。
- **F3**：`src/idle-v2.js` `idleV2ActionPairs` 跳过派活类工具（`idleV2IsDispatchTool(name)` / `subagent` / `*_subagent`）——派活在推进口径里是 advance=true，但层3 不看推进标记；不跳过则反复调同一个派活工具会被误判空转。新增 `test/idle-subagent-waiting.test.mjs` 用例：只反复调同一派活工具（同名同参同结果、runningSubagents=0）⇒ 不 waiting、不 idle、不产提示；原「派活 + 真实重复非派活动作」的 t28 判别力用例改为同时重复 `ops_read` 来触发层3。
- **低-8**：删除 `src/upstream/alignment-state.js` 的 `foldLegacyTimeline`（仓内零调用）；`test/upstream.test.mjs` 去掉对该函数的引用（同名测试改成直接按单步归约构造检查点，继续覆盖 stateAt/latestState）；`test/mechanism-guards.test.mjs` 白名单去掉 `foldLegacyTimeline`，并把原本只被它调用的 `applyBaseline/applyDrift/applyDecision/applyManualCheck` 登记进「只被测试直接用」的名单（真机不走）。

## 5. 未完成：高-2「下架老判定 legacy」

**本单没有动 legacy 空转判定**：`src/idle-guard.js` 的老引擎函数（judgeIdleTurn / decideIdleAction 等）、`src/detect-runtime.js` 的 `DETECT_MODE_LEGACY` / `mode` 分支、`src/index.js` 的 `sentinelMode` / `applySentinelMode` / 老判定 turn-stopping 路径 / pre-step 老提示注入、`src/state-route.js` 的 `readSentinelMode`/`writeSentinelMode`/模式路由、`src/client.js` 的 `SentinelModeCard`、`README` 的「回退到老判定」整节、相应旧测试与老配置迁移，均**保持原样**。原因：该套退役牵涉 5 个源文件与 20+ 个测试文件（mode 切换 / 旧引擎 / 注入门 / 设置卡 / 存档迁移），本轮改动量与本轮可用时间/上下文不足以安全删净；按「做不到不改一半」原则留给后续单独任务，避免留下半套 legacy 造成新的两义。

## 6. 读数

- `node --test test/`：**3599 条**，通过 3599，失败 0（起点 3596；新增 goal-confirm-gate 2 条 + F3 判别力 1 条）。
- `node --test test/goal-confirm-gate.test.mjs`：**41 条**，通过 41，失败 0（39 → 41）。
- `node --test test/sync-button-restart-state.test.mjs`：9 条（反证变异体更新）；`goal-lifecycle-output-enum` 2 条（场景按 fail-closed 两次 complete 调整）；`idle-subagent-waiting` 22 条（+F3 判别力）；`sentinel-idle-v2` 31 条、`sentinel-runtime` 61 条、`sentinel-wiring` 18 条（未动相关逻辑）。
- `node scripts/check-client-build.mjs`：客户端产物与源码同步（源哈希 `1b6ee276f8898b37`；本轮重建 `dist/client.js`）。
- `node --test test/measurements-claims.test.mjs`：4/4（CHANGELOG 读数句都有出处；3599 / 41 / 2 / 9 由本记录背书）。
- 全量 3599 条的构成：收尾确认门相关用例 41 条、`goal_lifecycle` 输出枚举守卫 2 条、同步按钮状态守卫 9 条（其余为既有用例）。

## 7. 边界

- 未动 `docs/releases/v0.5.3.md`、`docs/platform-matrix.md`（队长同步）、`docs/measurements/2026-12-15-idle-askcard-wait/`、历史留档 `docs/measurements/2026-12-08-sentinel-detection-verify.md`。
- 未动 `src/rules.js`、`src/ledger.js`（只读复用 `completionRequestOf`）、`scripts/`。
- `CHANGELOG.md` 0.5.3 验证口径已改 3599 / 41 / 2 / 9（中英）；本单只补了 t32 已完成部分的条目，legacy 下架未做故未写「老判定已下架」。
