# 2026-12-16 · 0.5.3 第六轮（t16 · R5-B / R5-A）实测读数

> 对象：`plugins/dsh-goal-contract`（主仓）｜起点 HEAD `e498d49`（t13）
> 现场：本地实测（Windows / node v24.22.1）。**数字全部来自本次实跑**。

## 1. 测试读数

- `node --test test/`：**3578 条**，通过 3578，失败 0（全量）。
- `node --test test/goal-confirm-gate.test.mjs`：**36 条**，通过 36，失败 0（第五轮 34 条 → 本轮新增 2 条端到端判别力用例；反证自动化扩到 8 个变异）。
- `node scripts/check-client-build.mjs`：客户端产物与源码同步（源哈希 `a7e80febf380679c`；本轮未改 `src/client.js`）。

## 2. 本轮新测的判别力读数

- **R5-B（肯定词必须就是整句）**：`completionReplyVerdict` 对
  「完成了 README」「做完了这个文件」「完成了另一个任务」「可以收尾这个导出」「确认完成了 README」「完成了任务」
  「做完了今天的工作」「完成了文档的更新」「收尾了那个分支」全部返回 `''`（不算 approve）。
  真肯定仍 approve：完成了 / 完成了。/ 完成了！/ 确认收尾 / 确认完成 / 可以收尾 / 可以收尾了 / 可以完成了 /
  收尾吧 / 收工吧 / 结束吧 / 就这样吧 / 完成了啦 / 完成了它 / 完成了，没问题了 / 完成了，没有别的了 / 确认收尾了。
  否定仍 reject：「还没完」「完成了，但还有活没干完」。
  端到端（受控时钟 + 真接线）：用户说「完成了 README」「做完了这个文件」「完成了另一个任务」逐个 ⇒
  仍 `pending_confirmation`、`confirmed=false`、`state=active`、`complete` 记录 0 条、无 `userApproved`；
  对照同一目标真说「完成了」⇒ `ok`、`userApproved.at` = 说话时刻。
- **R5-A（整行卡面选项两侧对称 + 回执写清选项字）**：
  `normalizeCompletionCardAnswer('· 确认收尾 —— 我把目标标成「已完成」，自动续跑随之停下。')` = `确认收尾`；
  `normalizeCompletionCardAnswer('· 还没完 —— 目标保持「进行中」，我接着做，自动续跑会恢复。')` = `还没完`；
  「· 确认收尾 —— 说明；做完了没」⇒「确认收尾；做完了没」⇒ `completionReplyVerdict` = `''`（备注里的反问仍不算点头）。
  端到端：整行「· 还没完 —— …」⇒ `completion_declined`；同一目标整行「· 确认收尾 —— …」⇒ `ok`、`complete` 记录 1 条、
  `userApproved.at` = 点卡时刻。
  pending 回执与 declined 回执都含「同意 = 「确认收尾」；拒绝 = 「还没完」」（取自 `COMPLETION_CONFIRM_OPTION_APPROVE` /
  `COMPLETION_CONFIRM_OPTION_REJECT`；两者分别是卡面行首词）。
- **反证（自动化 8 个变异，临时副本真跑）**：新增
  - 变异 G（R5-B）：去掉整句闸 ⇒「完成了 README」「做完了这个文件」又判 approve；
  - 变异 H（R5-A）：去掉归一化 ⇒ 整行「· 确认收尾 —— …」又 `confirmed=false`。
  （A–F：R3-F1/F2/F3、R4-F1/F2/F3 的变异仍红。）

## 3. 文档

- `docs/2026-12-15-完成要确认-恢复免确认.md`：3.5 ④ 更正 redirect 词表已被整句规则取代；新增 3.7 节（R5-B / R5-A）；第六轮用例段；读数（3578 条 / 36 条）。
- `README.md` / `README.en.md`：补「点头要『就是这句话』」「整行卡面选项也认 + 回执直接写出两个选项的字」。
- `CHANGELOG.md`：未改动（0.5.3 未发布披露段原样保留）。
