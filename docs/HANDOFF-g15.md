# 第十五组（下线 goal_declare）交接单

> ⚠ **工具名口径修正（0.5.0 / t132，2026-12-10）**：本文件里出现的 `goal_contract` / `goal_item` / `goal_todo` / `goal_query` / `goal_claim`
> 都是 **0.4.0 时代的老工具名**。**原文照录、一个字未改**（它是当时的历史记录，改它就是伪造测量）。
> 0.5.0 起对外只有 **4 个工具 13 个动作**：`goal_lifecycle`（declare / amend / complete / status）、
> `goal_milestone`（add / accept / waive / list）、`goal_note`（add / list / settle）、`goal_ask`（ask / void）。
> 对照：`goal_contract(action:"amend")` → `goal_lifecycle(action="amend")`；`goal_contract(action:"add")` →
> `goal_milestone(action="add")`；`goal_item(action:"accept")` → `goal_milestone(action="accept")`；
> `goal_todo(action:"owe")` → `goal_note(action="add")`；`goal_todo(action:"settle")` → `goal_note(action="settle")`；
> `goal_query(what:"status")` / `what:"history"` → `goal_lifecycle(action="status")`；`what:"debts"` → `goal_note(action="list")`；
> `goal_claim` → **已删除**（对账语义并进 `goal_lifecycle` 的 declare / amend）。

## 已完成（源码层）
- `goal_declare` 已从 `GOAL_TOOL_NAMES` / 定义块 / src 全部引用中下线；
  **定义名单 = 6，对外可见 = 6**（目标达成条件在源码层已成立）。
- 合并目标确认无能力损失：`goal_lifecycle` 的 `action:'declare'` **直接复用 `handleDeclare`**
  （src/tools.js 里注释原文「declare → handleDeclare」）。
- src 里 73 处 `goal_declare` 全部改为 `goal_lifecycle`（含 GOAL_CHANGE_TOOLS 名单、
  debts.js 的识别正则、账本记录的 tool 名、注入文案）。
- `src/client.js` 已还原（只为一行注释改动不值得重建 dist）。
- 测试侧已做两轮机械改写：改名 124 + 102 处；`action:'declare'` 注入 139 + 39 处。
  **审计拦下 18 处误注入**（原本是 goal_lifecycle 的 complete/abandon，被邻近规则误伤），已撤销。

## 现状
`node --test test/` → tests 1936 / pass 1865 / **fail 71**（清单见 docs/g15-failures.txt）

## 剩余失败的四类
1. **数量断言 7 → 6**（约 5 处）：`定义名单 7 个`、`至少扫到 7 个工具`、
   `定义清单必须是 7 个`、`goal_declare 仍留在定义里`。改成 6 即可，注意断言里的措辞
   也要从「前十五个已下线」更新成「十六个已下线」。
2. **`action:'declare'` 仍缺**（约 8 处，报错「action 只能是 declare / complete / abandon（收到：(空)）」）：
   这些调用是 `const declare = defs.find(...)` 之后在**另一个 helper 函数**里
   `declare.execute({objective…})`，我的邻近规则没覆盖到。改用「该 execute 的入参含
   `objective:` 且不含 `action:`」这条语义判据逐处补（我上一轮已用这条修好 39 处）。
3. **`TypeError: Cannot read properties of undefined`**（约 4 处）：
   测试里按 `goal_declare` 的**参数结构**取字段（如 `.parameters.properties.xxx.description`），
   合并后参数结构变了（lifecycle 的参数被 action 分支摊平）。要按新结构改断言，
   不能只改名字。
4. **其余「Expected values to be strictly equal」**（14 处）：多为账本里记录的 tool 名
   从 `goal_declare` 变成 `goal_lifecycle`，断言仍按旧名比对；也有「声明后要同步一次」
   「诞生一条 + 完成时记一条」这类行为计数，需要看具体期望值。

## 收尾顺序（不许跳）
1) 全绿 → 2) `codekg_workflow finish run_id=20261203-040525-455621`
→ 3) 一次提交（含本文件与 docs/g15-failures.txt 的删除或更新）

## 教训（已两次踩到，写下来）
- **改名要覆盖全部写法**：`toolOf(defs,'X')`、`toolOf(buildGoalToolDefinitions({…}),'X')`、
  `named('X')`、`.name === 'X'`、`for (const name of ['X'])`——第一次只匹配了第一种，
  漏了 102 处。
- **注入 action 用语义判据，不用邻近判据**：带 `objective:` 的 execute 一定是 declare；
  邻近 4 行那种规则会误伤相邻的其它 action 调用（本组误伤 18 处，靠与 HEAD 逐行比对才拦下）。

## 追加（第 63 轮）：找到了最大那个根因

**`const [declareTool] = buildGoalToolDefinitions({…})` —— 按位置取第一个工具。**
合并后第一个不再是声明工具，所以拿到的是 `goal_contract`，`action:'declare'` 当然非法，
表现为 `assert.equal(first.ok, true)` 的 `false !== true`。这类写法上一轮枚举时被误分类成
「普通字符串」，因为我的正则只认「下一行是 builder」的写法。

现状：`test/tools.test.mjs` 里 8 处，已改 3 处（改法：`buildGoalToolDefinitions({…}).find((d) => d.name === 'goal_lifecycle')`），
剩 5 处收尾括号缩进不同（`    });`），脚本没匹配到，要逐处手改。
改完这一个文件，71 → 约 35。

## 追加（第 65 轮）：脚本批量改法到顶了，状态如实记录

**当前：tests 1936 / pass 1862 / fail 74**（`tools.test.mjs` 75/115，40 红）。

这一轮我在 `tools.test.mjs` 上反复了四次，没有净进展，教训写下来：
1. 为修「按位置取工具」把该文件从 HEAD 还原 → **连它之前的改名/补 action 一起回退了**，
   因为 HEAD 是上一组的提交，不含本组改动。还原单个文件前必须先确认它是否已含本组改动。
2. 「和 HEAD 逐行比对来审计注入」这条规则**在声明调用上会误判**：`declareTool.execute({`
   的上文只有 `const [declareTool] = builder({...})`，字面上没有旧工具名 → 被误判成
   「不该补 action」而撤销了必需的注入。判据要看「这个调用对象是不是声明工具」，
   而不是「上文有没有旧名字」。
3. 结论：**这个文件的剩余失败要逐条读测试、不能再用批量脚本**。

下一步（下一轮从这里开始，不要重做上面的尝试）：
- 逐个读 `tools.test.mjs` 的失败用例（40 条），按「测试想验证什么」改断言，不再批量替换；
- 其余文件（lane-execdoc-write 7 / goal-lifecycle 5 / downgrade-gate 5 …）同样逐条读；
- 全绿后再加守卫测试 → codekg finish → 一次提交。

## 追加（第 69 轮）：1923 / 1933，剩 10 条

已修完的三大类（都属「我自己早先批量注入留下的伤」，不是产品逻辑坏了）：
1. **重复 `action` 键** 16 处（`action:'declare', action:'amend'` 这种）——JS 后者覆盖前者，
   于是变成非法值。清掉重复键后一次掉 16 条红。
2. **接收者语义错配**：接收者是声明工具却写着 `action:'accept'`（5 处）/ `action:'amend'`（4 处），
   统一改回 `declare`。
3. **数量断言**：`output-schema-drift` 两处 `>= 7` → `>= 6`。

剩 10 条（都是语义断言，需要逐条读产品意图，不是机械替换）：
- `ack-gate` 对账类名单（1）
- `contract-trace` 账本留痕 kind（2）
- `downgrade-gate` 人类点头放行链路（2）
- `goal-change-gate` 别的工具一条都不许拦（1）——`GOAL_CHANGE_TOOLS` 现在含 goal_lifecycle，闸会拦它
- `ideas-on-complete`（2）与 `lane-anomaly-complete`（1）——完成回执里的「未完结事项/异常提醒」段

下一轮：逐条读这 4 个文件的产品意图再改，不要再用批量脚本。
