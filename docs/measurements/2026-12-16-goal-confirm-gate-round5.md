# 2026-12-16 · 0.5.3 第五轮（t13 · R4-F1..F3）实测读数

> 对象：`plugins/dsh-goal-contract`（主仓）｜起点 HEAD `f18c917`（t10）
> 现场：本地实测（Windows / node v24.22.1）。**数字全部来自本次实跑**。

## 1. 测试读数

- `node --test test/`：**3576 条**，通过 3576，失败 0（全量）。
- `node --test test/goal-confirm-gate.test.mjs`：**34 条**，通过 34，失败 0（第四轮 30 条 → 本轮加 4 条；另按新口径改写 3 条既有用例）。
- `node scripts/check-client-build.mjs`：客户端产物与源码同步（源哈希 `a7e80febf380679c`；本轮未改 `src/client.js`）。

## 2. 本轮新测的判别力读数

- **R4-F1（卡与对话同一把尺）**：`completionReplyVerdict` 对「做完了没 / 可以收尾了吧 / 等我确认一下 / 做完了吗 / 完成了没 / 做完了吧 / 完成了吗。」全部返回 `''`；
  同一句写进照抄确认卡的答复里 ⇒ 通道 `confirmed=false`、`rejected=false`；端到端逐个再调 `complete`
  ⇒ 每次 `pending_confirmation`、`state=active`、账本 `complete` 记录 0 条、无 `userApproved`；回执带「⚠ 诊断：…」。
  对照：同一目标真点卡面「确认收尾」⇒ `ok`、`userApproved.at` = 点卡时刻。卡面「还没完」⇒ `rejected=true`。
- **R4-F2（只认照抄的卡面）**：`isCompletionConfirmQuestion` 对改写卡面「这个目标差不多了，要不要收一下尾？」、
  「要不要收工了？」、「这个目标已经做完，要不要结案」均为 `false`（只有逐字含「要不要现在收尾」才 `true`）。
  无关的改范围批准卡（「验收都过了，确认完成这次修改吗？…」）+ 答复「确认」⇒ 通道 `confirmed=false`；
  端到端 ⇒ 仍 `pending_confirmation`、`state=active`、`complete` 记录 0 条、无 `userApproved`。
  同一目标照抄的确认卡 + 「确认收尾」⇒ `ok`、`complete` 记录 1 条、`userApproved.at` = 点卡时刻。
  改写卡面 + 「确认收尾」⇒ 不算数，但 `logger.warn` 1 条 + `diagnostic` 含 callId。
- **R4-F3（reject 也绑定）**：declined 回执含「重新挂一张确认卡」、`goal_ask`、完整卡面、「再调一次」。
  拒绝（点卡「还没完」）之后、用户未答时再 `complete` ⇒ `pending_confirmation`（不是 `completion_declined`）；
  账本：declined 申请条目仍 1 条（不新增），complete-requested 总数只 +1（新增那条 `request.status='pending'`），
  `waitingHumanOf` 重新 `waiting:true`；再连调 2 次仍 `pending_confirmation`、请求条目数不再增长；
  新卡点「确认收尾」⇒ `ok`、凭据时刻 = 点卡时刻。对话路径同样：旧「还没完」不重读、不重复写 declined；
  之后用户说「完成了」⇒ 第一次就 `ok`。
- **反证（自动化 6 个变异，临时副本真跑）**：
  - 变异 D（R4-F1 旧宽容词面）：卡备注「做完了没」⇒ `confirmed=true`；
  - 变异 E（R4-F2 旧关键词认卡 + 宽容答复）：无关卡「确认」⇒ `confirmed=true`；
  - 变异 F（R4-F3 旧 reject 不看时刻）：拒绝后再 `complete` ⇒ `completion_declined`，declined 条目 ≥ 2。
  （变异 A/B/C 仍守住 R3-F1/F2/F3。）

## 3. 文档

- `README.md` / `README.en.md`：补「问句不算点头（对话和卡同一把尺）」「确认卡只认照抄的那张卡面」；「拒绝之后」改为「点模型重新挂的那张确认卡」。
- `docs/2026-12-15-完成要确认-恢复免确认.md`：3.5 ⑤ 改写成「宽容 → 收回成只认照抄卡面」；新增 3.6 节（R4-F1/F2/F3）；
  第五轮用例段与读数（3576 条 / 34 条）；说明为什么不是「申请条目记 callId」（complete 时卡还不存在，goal_ask 不写账本）。
- `CHANGELOG.md`：0.5.3 未发布段保留，补一句协调说明（不占正式版本号，发版/文案任务合并或改名，别并列两段 0.5.3）。
