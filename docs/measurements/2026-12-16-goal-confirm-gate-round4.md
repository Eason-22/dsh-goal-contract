# 2026-12-16 · 0.5.3 第四轮（t10 · R3-F1..F7）实测读数

> 对象：`plugins/dsh-goal-contract`（主仓）｜起点 HEAD `55d6faf`（t7）
> 现场：本地实测（Windows / node v24.22.1）。**数字全部来自本次实跑**。

## 1. 测试读数

- `node --test test/`：**3572 条**，通过 3572，失败 0（全量）。
- `node --test test/goal-confirm-gate.test.mjs`：**30 条**，通过 30，失败 0（第三轮 21 条 → 本轮加 9 条）。
- `node scripts/check-client-build.mjs`：客户端产物与源码同步（源哈希 `a7e80febf380679c`；本轮未改 `src/client.js`）。

## 2. 工具描述码点读数（第四轮收口时）

| 工具 | 码点 |
| --- | --- |
| goal_lifecycle | 1078 |
| goal_milestone | 807 |
| goal_note | 798 |
| goal_ask | 997 |

- `goal_lifecycle`：**1078 码点**（≤ 1100）。
- 权威上限 `MAX_CODEPOINTS = 1100`（`test/tool-descriptions.test.mjs`，自 `b2f8561` 起）。
- 第三轮把三处旧副本（`goal-contract.test.mjs` / `tools.test.mjs` t129 / `lane-evidence-template.test.mjs`）的
  **1000** 对齐到 **1100** ⇒ 客观上放宽了那三处守卫（新描述 1078 > 旧 1000）。
- 仍写 1000 的两处（`goal-item.test.mjs` 的用例标题是旧名、实际量 `goal_milestone`；`lane-c1-accept-template.test.mjs`）
  量的都是 `goal_milestone` = **807 码点** ⇒ 保留不动。

## 3. 判别力读数（本轮新测）

- `completionReplyVerdict` 对 `做完了没 / 完成了没 / 做完了吧 / 完成了吧 / 完成了吗。` 五种形态：全部返回 `''`（非 approve）。
  对照：`完成了 / 确认收尾 / 收尾吧 / 收工吧 / 结束吧 / 就这样吧` 全部 `approve`。
- 端到端（真接线 `createConfirmCompletionChannel` + 工具层）：五种问句逐个对同一目标再调 `complete`
  ⇒ 每次都 `pending_confirmation`、`state=active`、账本 `complete` 记录 **0 条**、无 `userApproved` 字段；
  对照：真说「完成了」⇒ `ok`、`complete` 记录 1 条。
- R3-F2 对话路径：拒绝（`completion_declined`）→ 用户第一次说「完成了」⇒ `ok`（旧逻辑此处是 `pending_confirmation`）。
- R3-F2 卡路径：点卡「还没完」⇒ `completion_declined` → 点新卡「确认收尾」⇒ 下一次 `complete` 就 `ok`，`userApproved.at` = 点卡时刻。
- R3-F3：卡（早）「还没完」+ 对话（晚）「完成了」⇒ 通道 `confirmed=true`、端到端 `ok`；
  卡（早）「确认收尾」+ 对话（晚）「还没完」⇒ 通道 `rejected=true`、端到端 `completion_declined`、`complete` 记录 0 条。
- R3-F7：改写卡面「这个目标差不多了，要不要收一下尾？」+ 答复「确认收尾」⇒ `confirmed=true`（旧字面识别为 false）；
  认不出的答复 ⇒ `logger.warn` 1 条 + 回执里出现「⚠ 诊断：…」行且点名 callId。
- 反证（自动化 · 4 个变异，各自临时副本真跑）：
  - 变异 A（R3-F1 旧判定）：五种形态又全部 `approve`；
  - 变异 B（R3-F2 旧批准条件）：拒绝 → 「完成了」的第三次调用又变回 `pending_confirmation`；
  - 变异 C（R3-F3 旧「有卡只认卡」）：卡「还没完」+ 对话「完成了」⇒ `confirmed=false`、`rejected=true`；
  - 变异 D（R3-F7 旧字面识别）：改写卡面 `rewriteRecognized=false`、`confirmed=false`。

## 4. 文档/披露

- `README.md` / `README.en.md`：跨重启口径拆成两条（对话答复重启作废；点卡答复在盘上仍有效）+ 新增「拒绝之后怎么再确认完成」。
- `docs/2026-12-15-完成要确认-恢复免确认.md`：补第三、四轮口径与读数；新增第 6 节披露三处 1000 → 1100。
- `CHANGELOG.md`：0.5.3（未发布）段记同一条披露。
