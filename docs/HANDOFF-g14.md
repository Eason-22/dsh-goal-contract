# 第十四组（下线 goal_accept）交接单

> ⚠ **工具名口径修正（0.5.0 / t132，2026-12-10）**：本文件里出现的 `goal_contract` / `goal_item` / `goal_todo` / `goal_query` / `goal_claim`
> 都是 **0.4.0 时代的老工具名**。**原文照录、一个字未改**（它是当时的历史记录，改它就是伪造测量）。
> 0.5.0 起对外只有 **4 个工具 13 个动作**：`goal_lifecycle`（declare / amend / complete / status）、
> `goal_milestone`（add / accept / waive / list）、`goal_note`（add / list / settle）、`goal_ask`（ask / void）。
> 对照：`goal_contract(action:"amend")` → `goal_lifecycle(action="amend")`；`goal_contract(action:"add")` →
> `goal_milestone(action="add")`；`goal_item(action:"accept")` → `goal_milestone(action="accept")`；
> `goal_todo(action:"owe")` → `goal_note(action="add")`；`goal_todo(action:"settle")` → `goal_note(action="settle")`；
> `goal_query(what:"status")` / `what:"history"` → `goal_lifecycle(action="status")`；`what:"debts"` → `goal_note(action="list")`；
> `goal_claim` → **已删除**（对账语义并进 `goal_lifecycle` 的 declare / amend）。

## 现状（2026-12-03，未提交、工作区红）
- 源码：goal_accept 已从 GOAL_TOOL_NAMES / rules.js 两张名单 / index.js 名单与定义块下线；
  定义名单 = 7，对外可见 = 6。语法通过。
- 原文案：goal_accept 描述里的 11 句原文（git HEAD 里取）已逐字搬进
  src/tools.js 的 EVIDENCE_TEMPLATE（它落在 goal_item 的 evidence 参数说明里，1487 码点）。
  含 kind:"semantic" / 反例「测试通过了」/ 一次只标一条 —— 三项已核实存在于运行时 schema。
- 测试：1929 / 1937 通过，剩 8 条红。

## 剩余 8 条，全部是「断言读错了地方」（文案已挪进 evidence 参数说明）
1. test/tool-descriptions.test.mjs:78 「goal_accept 的原有句子不许丢」——该句现在在 evidence 参数，
   不在 description。改成读 evidence 参数说明。
2. test/lane-c1-accept-template.test.mjs:57（无消息，断言失败）
3. 同文件:69 「必须写清『一次只标一条』」——文本在 evidence 参数，断言读的是 description。
4. 同文件:76 「模板段之后必须接 parameters」——位置型断言，模板已不在定义块内，应删或改成
   「参数说明里不含 schema 定义」。
5. 同文件:90 「运行时 description 里必须有 kind:"command"」——改读 evidence 参数。
6. test/lane-evidence-template.test.mjs:93 「那行必须点名可改用的 kind=command：」
7. 同文件:111 「工具 description 里 lane-c1 那三行示意必须仍在」——同上，改读 evidence 参数。
8. test/accept-evidence-cwd.test.mjs:333 「Expected values to be strictly equal」——尚未看内情。

## 修法（一条规则）
这两个测试文件里已有一个 `BLOCK`（= goal_item 的 evidence 参数说明）。
把「读 description / 读 SRC」的断言统一改成读 `BLOCK`；位置型断言（第 4 条）直接删掉，
因为它守的是「这段文字必须在定义块里」——合并后这个前提已经不成立。

## 收尾顺序（不许跳）
1) 全绿 → 2) codekg_workflow finish run_id=20261203-003002-4cb3fe
→ 3) 一次提交（含本文件删除或更新）→ 4) 再开第十五组 goal_declare。

## 下一组开工前的机制（已承诺）
先跑「工具名调用形态枚举」：把该工具名在 test/ 里被取到的**所有写法**列出来并逐个归类
（named(…) / toolOf(…) / .name === / 位置解构 / helper 包裹传变量 / 直接字符串），
列不全不许动手。第十三组踩位置解构，本组踩 toolOf + helper 包裹，都是同一类漏项。
