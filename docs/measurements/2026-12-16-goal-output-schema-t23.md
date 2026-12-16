# 2026-12-16 · 真机修复 t23：`goal_lifecycle` 输出枚举值 ⊆ `output.schema`（restart 的 `native.status='resynced'`）

> 对象：`plugins/dsh-goal-contract`（主仓）｜起点 HEAD `b458028`（0.5.3 发版文案成稿之后）
> 现场：本地实测（Windows / node v24.22.1）。**数字全部来自本次实跑**。

## 1. 真机现象（用户实测抓到）

`goal_lifecycle(action:"restart")` 完成后宿主报：

```
Error: tool "goal_lifecycle" returned invalid output: "value.native.status" must be one of ["completed","skipped","degraded"]
```

账本里 restart 其实写成功了（kind=restart、state=active、另有 native-resync 留痕）——**只是回执被宿主判废**。

根因：`resyncNativeGoal` 在原生目标重同步成功（有 record）时返回 `'resynced'`，而 `GOAL_COMPLETE_OUTPUT`
（并进 `GOAL_OUTPUT` 给 `goal_lifecycle` 用）里 `native.status` 的 enum 只写了 complete 那一路的三个值
（completed / skipped / degraded）。

## 2. 修复

- `src/tools.js` 新增导出 `NATIVE_GOAL_OUTPUT_STATUSES = ['completed', 'skipped', 'degraded', 'resynced']`
  （+ 四个字面量常量 `NATIVE_GOAL_STATUS_COMPLETED / _SKIPPED / _DEGRADED / _RESYNCED`）；
  `native.status` 的 enum 直接展开这份清单（实现与声明同源）。
- restart 的 `nativeStatus` 改用常量（record ⇒ `resynced`；无 record ⇒ `skipped`；原生侧异常 ⇒ `degraded`）；
  `createNativeGoalSync.complete` 的返回也改用同一批常量（取值不变：completed / skipped / degraded）。
- 语义不变：`resynced` = 原生目标已重同步 / 重新激活（`native-resync` 留痕已写）；若同步本身降级，`native.reason` 写明原因。

## 3. 同类扫描（goal_lifecycle 所有输出路径的嵌套枚举值）

审计覆盖的路径（真调 `goal_lifecycle.execute`，每个返回值用 `test/_schema-assert.mjs` 的 `assertMatchesSchema` 校验，
与宿主同一套规则；并收集每个 enum 节点实际产出的值）：
declare（有同步 / 无同步 / skipped / 拒绝）/ amend（有同步 / 无同步 / skipped / 拒绝）/ complete（ok 三种原生档位、
拒绝、pending_confirmation、completion_declined、带确认通道的 confirmed）/ restart（有 record 的 resynced、无 record 的 skipped、
无原生同步、从 pending、从 declined、无目标）/ status（空会话、有验收、有 pending、非法 action）。

- 修复**前**：85 个 goal_lifecycle 返回值逐个校验，**2 个红**（都是同一条根因）：
  `restart-after-complete` 在原生同步存在（record=true）时 `value.native.status: "resynced" 不在 enum 里`
  （一个来自正常同步 record、一个来自原生同步抛错但被记录为 degraded 的 record——两者 native.status 都是 `resynced`）。
- 修复**后**：同样 85 个返回值 **0 红**。实际产出的枚举值与声明双向核对：
  - `status`：声明 `ok / error / pending_confirmation / completion_declined`，实际产出四个全中；
  - `state`：声明 `active / complete / paused`，实际产出 `active / complete`（paused 属「等你拍板」那条路，不在本批场景）；
  - `native.status`：声明 `completed / skipped / degraded / resynced`，实际产出四个全中；
  - `kind`：产出的每个值都在 `LEDGER_ALL_KINDS` 里（declare / amend / complete / restart / …）。
- 其余 enum 节点（`ledgerHealth`、`debts[].kind/status`、`coveredByMilestone[]`、`anomalies[]`、`failureKind`、
  `evidenceResults[].kind`、`checkResults[].kind`、`milestoneLock.options[].id`）在这批 goal_lifecycle 输出里没有被产出（不适用）。
- ⇒ 没有发现别的「产出值不在 enum」的洞。

## 4. 守卫测试（新增）

- `test/goal-confirm-gate.test.mjs`（37 → **39 条**）：
  - 「真机修复 t23：restart 重同步成功返回 native.status="resynced" —— 必须过得了宿主输出 schema 校验」：
    声明侧断言 enum 含四个值；端到端（真接线 + 受控时钟）complete（点确认卡「确认收尾」）⇒ ok、native.status=completed
    且过 schema；restart ⇒ ok、native.status=**resynced** 且**过 schema**；账本 restart / native-resync 留痕、
    accept 不丢、原生目标重新同步；skipped 路径（没接原生同步）：complete ⇒ native.status=degraded、restart ⇒ skipped，两者都过 schema。
  - 「反证：把 resynced 从 enum 拿掉 ⇒ restart 的返回值过不了 schema」：临时副本把 `NATIVE_GOAL_OUTPUT_STATUSES`
    改回三个值 ⇒ restart 仍返回 `resynced`、`assertMatchesSchema` 失败（schemaOk=false，报错点名 `resynced`）。
- `test/goal-lifecycle-output-enum.test.mjs`（新增，2 条）：30 个场景（≥30 个 goal_lifecycle 返回值）全部过 schema +
  产出 ⊆ 声明；`native.status` 四个值都真实产出过；`status` 声明与产出集合相等；`kind` 含 declare/amend/complete/restart。
- `test/tools.test.mjs`：`goal_complete 的工具契约` 里 `native.status.enum` 的断言由旧三值同步为四值。
- `test/index.js`：登记新用例文件。

## 5. 读数

- `node --test test/`：**3583 条**，通过 3583，失败 0（全量）。
- `node --test test/goal-confirm-gate.test.mjs`：**39 条**，通过 39，失败 0（37 → 39）。
- `node --test test/goal-lifecycle-output-enum.test.mjs`：**2 条**，通过 2，失败 0。
- `node scripts/check-client-build.mjs`：客户端产物与源码同步（源哈希 `a7e80febf380679c`；本轮未改 `src/client.js`）。
- `test/measurements-claims.test.mjs`：4/4（CHANGELOG 的读数句都有出处）。
