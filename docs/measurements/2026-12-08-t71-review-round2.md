# t71 · 复审 t70 的修复（F1 / F2 / F3 / O1 / O2）

> ⚠ **工具名口径修正（0.5.0 / t132，2026-12-10）**：本文件里出现的 `goal_contract` / `goal_item` / `goal_todo` / `goal_query` / `goal_claim`
> 都是 **0.4.0 时代的老工具名**。**原文照录、一个字未改**（它是当时的历史记录，改它就是伪造测量）。
> 0.5.0 起对外只有 **4 个工具 13 个动作**：`goal_lifecycle`（declare / amend / complete / status）、
> `goal_milestone`（add / accept / waive / list）、`goal_note`（add / list / settle）、`goal_ask`（ask / void）。
> 对照：`goal_contract(action:"amend")` → `goal_lifecycle(action="amend")`；`goal_contract(action:"add")` →
> `goal_milestone(action="add")`；`goal_item(action:"accept")` → `goal_milestone(action="accept")`；
> `goal_todo(action:"owe")` → `goal_note(action="add")`；`goal_todo(action:"settle")` → `goal_note(action="settle")`；
> `goal_query(what:"status")` / `what:"history"` → `goal_lifecycle(action="status")`；`what:"debts"` → `goal_note(action="list")`；
> `goal_claim` → **已删除**（对账语义并进 `goal_lifecycle` 的 declare / amend）。

- 复审对象：t70（repair-round-2）交付 —— 改 `src/tools.js` + `test/index.js`，另在
  `test/deviation.test.mjs` / `test/accept-diagnosis.test.mjs` / `test/accept-env-failure.test.mjs`
  补用例（队长已确认这三份在复审范围内，不判越界）
- 复审人：ver-1（只读；本轮唯一新增文件是本报告）
- 工作树：`plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e`
- 结论：**F1 ✅ pass / F2 ✅ pass（有一处低危残留 F2′）/ F3 ✅ pass / O1 ✅ pass / O2 ✅ pass**
  ⇒ 6 个审查点重核后**全部成立** ⇒ **verdict = pass**（残留项建议下一轮顺手修掉，不阻塞）

---

## 一、逐项判定

### F1 · 偏差单里的分类恒为 repeat-evidence —— ✅ pass

| 判据 | 证据 |
| --- | --- |
| 代码 | `src/tools.js:5027-5028`：`const target = currentRecord ?? lastReject;` + `const previous = entries.filter((one) => one && one.kind === 'reject' && one !== target);`（被判定的那条自己被剔出 `previous`） |
| 调用点带「这次」的记录 | `src/tools.js:6595-6607`（原样重交路径）与 `src/tools.js:6694-6702`（recordReject 路径）都传 `currentRecord` |
| 实跑（我自己写的脚本，不依赖 t70 的用例） | 三条**各不相同**的命令全失败 ⇒ 偏差单写「最近一次分类 **real-failure**（退出码 1：证据命令真的跑了并失败了…）」；原样重交 ×3 ⇒ 写「最近一次分类 **repeat-evidence**（这条证据跟上一次原样重交…）」——**两种情况都说实话** |
| 用例钉死 | `test/deviation.test.mjs:190` 「F1：真失败 → 偏差单里记的分类是 real-failure（不是 repeat-evidence）」，断言 reason 含 `real-failure` 且**不含** `repeat-evidence`／「原样重交」 |
| **变异自证（用例有没有牙）** | 把 `src/tools.js` 复制到临时目录并改回 t29 老写法（`target = lastReject` + `previous` 含自己）⇒ 该用例**当场变红**：`AssertionError: ★★ 偏差单里记的分类必须是 real-failure（实际：…最近一次分类 repeat-evidence…）` |

### 附：F1 的比对读数（偏差单里写的分类值 vs 同一次调用的诊断 vs 真实失败类型）

```console
$ node --input-type=module -e "…三条各不相同的命令全失败（退出码 1）…"
--- A 真失败×3 ---
  每次 ok= FFFF
  账本 deviation 条数= 1 | 状态= open
  偏差单 reason= 补证锁死：验收条《跑通测试》连续 3 次未通过｜最近一次分类 real-failure（退出码 1：证据命令真的跑了并失败了（不是环境问题、也不是引号/路径写脆）—— 这次拒绝算模型的。）
  读侧 deviations= [{"status":"open","overdue":false}]

$ node --input-type=module -e "…同一条证据原样重交 ×3…"
--- D 原样重交×3 ---
  第3次 ok= false | repeatEvidence= true | diagnosis= repeat-evidence
  偏差单 reason= 补证锁死：验收条《跑通测试》连续 2 次未通过｜最近一次分类 repeat-evidence（这条证据跟上一次**原样重交**（没跑新东西）—— 该拒，得交一条新证据。）

$ 变异自证（把 src 复制到临时目录并改回 t29 老写法：target=lastReject + previous 含自己）
✖ ★★ F1：真失败 → 偏差单里记的分类是 real-failure（不是 repeat-evidence） (1.886ms)
  AssertionError: ★★ 偏差单里记的分类必须是 real-failure（实际：补证锁死：验收条《跑通测试套件》连续 3 次未通过｜最近一次分类 repeat-evidence（这条证据跟上一次**原样重交**（没跑新东西）—— 该拒，得交一条新证据。））
ℹ tests 10 | ℹ pass 9 | ℹ fail 1
```

⇒ 对照表：真实失败（退出码 1、三条命令各不相同）→ 偏差单写 `real-failure`，与同一次调用的 `diagnosis.category=real-failure` 一致；
真实「原样重交」→ 偏差单写 `repeat-evidence`，与 `diagnosis.category=repeat-evidence` 一致。**偏差单不再说假话。**

### F2 · 后来通过的条目留下永久 open 偏差单 —— ✅ pass（残留 F2′ 见下）

| 判据 | 证据 |
| --- | --- |
| 登记时机 | `src/tools.js:6694-6708`：登记挪进 `recordReject`（**这次尝试确实失败之后**），且只在 `escalated` 时登记；`src/tools.js:6588-6607`：原样重交被退回也算「这次失败」，登记时分类算的是**这次** |
| 结案通道 | `src/tools.js:4936-4974` `closeDeviationsForAccept`：写一条同源 `status:'closed'` 的偏差单（原因/期限/提出时刻原样保留）；三个成功路径都调用：`src/tools.js:6476`（byUser）、`src/tools.js:7132`（多条证据通过）、`src/tools.js:7406`（单条通过） |
| 读侧合成 | `src/tools.js:4456-4470` `collapseDeviations`（按「原因 + 提出时刻」合成一张，后写的赢）；`src/tools.js:8394` 读侧唯一出口走合成 |
| 实跑 | 失败×2 后第 3 次通过 ⇒ 账本 `deviation 条数=0`、读侧 `[]`、message 里**没有**「正式偏差单」；失败×3 后第 4 次通过 ⇒ 账本 2 条（open + closed），读侧合成 **1 条 closed / overdue=false**，message「正式偏差单 1 张（**到期待复审 0 张**）」 |
| 环境类 | 环境失败走不到 `recordReject` ⇒ 实测 3 次环境失败后账本 `reject=0`、`deviation=0`、三次都未 escalate |
| 用例钉死 | `test/deviation.test.mjs:216`（结案 + 读侧合成 + 不再算待复审）、`:265`（成功的那次不许留任何 open 偏差单）；`test/accept-env-failure.test.mjs:188`（环境类不登记偏差单） |
| **变异自证** | 把登记挪回「跑证据之前」（t29 老行为）⇒ `test/deviation.test.mjs:265` 当场变红：`★★ 这次尝试最后是**成功**的 ⇒ 不该登记偏差单` |

**残留 F2′（低危，不阻塞）**：结案是按**标签**匹配的（`deviationLabelOf`：`验收条《X》` vs `里程碑《Y》`）。
模型在失败时**不带** `milestone` 参数、通过时**带**（或反过来）⇒ 标签对不上 ⇒ 偏差单不会被结案，
完成 100% 的条目上仍留一张 open 单（7 天后成假逾期）。实测两个方向都能复现：

```
--- 边1 --- 失败不带里程碑 → 通过带 m1：偏差单条目= open；读侧=[{"status":"open","overdue":false}]
             message= 完成 1/1（100%）｜…｜正式偏差单 1 张（到期待复审 0 张）
--- 边2 --- 失败带 m1 → 通过不带里程碑：同上（仍 open）
```

建议改法（下一轮顺手修）：结案时按**验收条原文**（`accept.text`）匹配，而不是按「验收条/里程碑」的复合标签；
或结案时把同一条验收下的 open 偏差单一并关掉。

### F3 · 垫片自检红、t70 新增用例不在验收命令里 —— ✅ pass

- `test/index.js:468-480` 补了 **11 行 import**：t29 三份（`accept-diagnosis` / `acceptance-preflight` / `deviation`）+ sentinel 八份
  （`sentinel-activity` / `sentinel-message-state` / `sentinel-accept-precheck` / `sentinel-idle-v2` / `sentinel-runtime` /
  `sentinel-injection-gate` / `sentinel-wiring` / `sentinel-replay`）。
- 「垫片自检」用例现在**绿**（`node --test test/index.js` 的 4 条失败里没有它）。
- 全量 `node --test test/` ⇒ **2748 项 / 2743 过 / 4 失败 / 1 跳过**（F3 前是 2528 项 / 3 失败）。
  项数从 2528 → 2748 是因为登记后这 11 份既被目录模式直接跑、又被垫片跑一遍（重复计数，本仓既有布局所致）。
- **F3 同时把 t31 的 2 条隐藏红灯暴露出来了**（以前没进验收命令 ⇒ 假绿灯）：
  `test/sentinel-injection-gate.test.mjs` 的「⑤ 注入门：sentinel 先认领 ⇒ legacy 注入被拒；换回合才重新开」
  与「⑤ 注入门：legacy 先认领 ⇒ 同回合再来 legacy 放行、别的来源被拒」。
  单跑该文件同样 16 项 / 14 过 / 2 失败 ⇒ **与登记顺序无关，是 t31 的实现问题**，与 t70 无关（队长已把这条线归 t31/t52）。

### O1 · goal_todo 里的死声明 + 注释矛盾 —— ✅ pass

- `src/tools.js:3064-3070`：`GOAL_TODO_OUTPUT` 里的 `deviation` / `deviations` 两处声明**已删**，注释改成实话
  （「正式偏差单（deviation）**不走 goal_todo**…偏差单的**读侧**形状在 GOAL_QUERY_OUTPUT 里」）。
- 实跑：`goal_todo` 的 `output.schema.properties.deviation` / `.deviations` 均为 `undefined`；
  `goal_query` 的 `deviations` 仍在（严格节点 `additionalProperties:false` + 8 个 required）。

### O2 · 五个新字段的声明删了也不会变红 —— ✅ pass

- 新增硬断言 `test/accept-diagnosis.test.mjs:177`「★★ 这批新字段「声明在、产出侧也在」（删掉声明必须变红）」：
  声明侧逐个断言 `props.diagnosis/needsHuman/reviewerAbstained/reviewNextStep` 与
  `goal_lifecycle/goal_contract` 的 `acceptancePreflight`；产出侧断言 `rejected.diagnosis` 非空、
  `abstained.needsHuman/reviewerAbstained/reviewNextStep` 真的产出、`declared.acceptancePreflight.blocking === false`。
- **变异自证**：把 `src/tools.js` 复制到临时目录并删掉 `diagnosis: { type: 'object' }` 这一行 ⇒ **2 条用例当场变红**
  （`AssertionError: ★ 必须声明 diagnosis`）。⇒ 这道闸现在真的有牙。

---

## 二、6 个审查点重核（全部成立）

| # | 审查点 | 结论 | 本轮实证 |
| --- | --- | --- | --- |
| ① | 诊断只在失败时出现、真失败不给「可以勾」 | ✅ | 真失败 `canMark=false`、`nextSteps` 无「勾」、message 无「可以勾」；成功路径返回键里**没有** diagnosis（`ok,status,goalId,revision,kind,milestone,milestoneText,evidence,exitCode,cwd,reviewNote,message`）；账本 reject 记录形状仍是 `index,checked,text,evidence,exitCode`（**不含 diagnosis**） |
| ② | 预检只提示不拦 | ✅ | declare/amend 都 `ok=true` 且 `acceptancePreflight.blocking=false`（复合验收各检出 1 处），message 说「已经生效」 |
| ③ | 偏差单留痕可读、老账本语义未变 | ✅ | 不写 accept、不改契约、`reduceAcceptanceChecks` 不被点亮；`countRejections` 跳过 deviation 后**仍连着数**（实测 rejections 连续 2→3，第 3、4 次都 escalated）；读侧 deviations 严格 8 键与 schema 逐字一致 |
| ④ | 二审 insufficient 可执行、needs-human 显式弃权 | ✅ | insufficient 有可执行的下一步且原文照留；needs-human 返回 `needsHuman/reviewerAbstained=true`、message 含「【二审已弃权交人】」、账本**只记 pause 不写 reject**、**不登记偏差单** |
| ⑤ | 环境失败不写 reject / 不占补证 | ✅ | 3 次环境失败：诊断 `category=env`、`countsAsRetryAttempt=false`、账本 `reject=0` / `deviation=0`、都不 escalate、账本里没有 diagnosis 字样 |
| ⑥ | 新增字段与 strict schema 对齐 | ✅ | 4 条路线（goal_item 失败 / declare / amend / query status）用工具自带的 `output.schema` 递归校验：严格节点无未声明键、required 齐、类型对；5 个新字段 + goal_query.deviations 均已声明 |

**重点查项复查**：「把环境问题算真失败」无；「偏差单静默放过」无（不写 accept / 不改契约 / 仍算未完成）；
「schema 漏声明」无。

---

## 三、写区外那 3 份用例文件的核对（队长要求一并核）

| 文件 | 本轮新增 | 是否越界 |
| --- | --- | --- |
| `test/deviation.test.mjs` | 291 行 / 10 例（原 7 例 + F1 一例 + F2 两例） | ❌ 不越界：纯新增用例，没删旧断言；无 `test.skip` / `test.todo` / `.only(`；只 import 生产模块，不改生产代码 |
| `test/accept-diagnosis.test.mjs` | 268 行 / 9 例（原 8 例 + O2 硬断言一例） | ❌ 不越界：同上 |
| `test/accept-env-failure.test.mjs` | 318 行 / 9 例（新增「★★ 环境类失败**不登记**正式偏差单」） | ❌ 不越界：同上 |

三份文件 `grep -n "test.skip\|test.todo\|\.only("` ⇒ **无命中**；生产代码改动只有 `src/tools.js`（+ `test/index.js`）。

---

## 三之一、附：一次性实跑脚本的完整输出（`node reports/2026-12-08-t71-verify.mjs`，退出码 0）

脚本只 import 仓库代码、不写任何仓库文件；下面每一行都是实跑读数。

```console
【F1】偏差单里写的分类 vs 真实失败类型
   真实失败读数: 退出码=1 证据=node --test test/f1-c.test.mjs
   同一次调用的诊断 category=real-failure
   偏差单里写的分类=real-failure
PASS | F1 真失败 → 偏差单写 real-failure（不是 repeat-evidence） | 诊断=real-failure 偏差单=real-failure
PASS | F1 偏差单写的分类 == 同一次调用的诊断分类
   原样重交场景：偏差单里写的分类=repeat-evidence
PASS | F1 原样重交 → 偏差单写 repeat-evidence | repeat-evidence

【F2】后来补证通过 ⇒ 偏差单结案 / 不留假记录
PASS | F2 失败三次后有一张 open 偏差单
   第 4 次 ok=true | 账本 deviation 条目=open,closed
   读侧=[{"status":"closed","overdue":false}] | message=完成 1/1（100%）｜契约第 1 版｜验收 1 条｜正式偏差单 1 张（到期待复审 0 张）
PASS | F2 通过后账本里有结案记录（closed）
PASS | F2 读侧合成一张且是 closed
PASS | F2 closed 不算逾期
PASS | F2 message 里到期待复审 0 张 | 完成 1/1（100%）｜契约第 1 版｜验收 1 条｜正式偏差单 1 张（到期待复审 0 张）
PASS | F2 结案不篡改当初的原因
PASS | F2 第三次就通过 ⇒ 账本里一条偏差单都没有
PASS | F2 读侧也没有偏差单
PASS | F2 message 里不出现「正式偏差单」 | 完成 1/1（100%）｜契约第 1 版｜验收 1 条

【F3】垫片自检：test/ 下每份 *.test.mjs 都被 test/index.js 引用
PASS | F3 垫片自检：漏引用的用例数为 0 | missing=
PASS | F3 t70/t29 的用例已进验收命令：accept-diagnosis.test.mjs
PASS | F3 t70/t29 的用例已进验收命令：acceptance-preflight.test.mjs
PASS | F3 t70/t29 的用例已进验收命令：deviation.test.mjs

【O1 / O2】schema 声明
   grep 读数：GOAL_TODO_OUTPUT 里 "deviation:" / "deviations:" 字段声明行数=0
   grep 读数：goal_todo 的 schema.properties 里 deviation=undefined / deviations=undefined
PASS | O1 goal_todo 的 schema 源码里已无 deviation/deviations 字段声明（grep 读数=0）
PASS | O1 goal_todo 不再声明 deviation / deviations
PASS | O1 goal_query 仍声明 deviations（严格节点）
   grep 读数：硬断言用例点名的字段 5/5 → props.diagnosis / props.needsHuman / props.reviewerAbstained / props.reviewNextStep / acceptancePreflight
PASS | O2 硬断言覆盖五个字段 | props.diagnosis/props.needsHuman/props.reviewerAbstained/props.reviewNextStep/acceptancePreflight
PASS | O2 goal_item 声明 diagnosis
PASS | O2 goal_item 声明 needsHuman
PASS | O2 goal_item 声明 reviewerAbstained
PASS | O2 goal_item 声明 reviewNextStep
PASS | O2 goal_lifecycle / goal_contract 声明 acceptancePreflight

【1~6】六个审查点重核
PASS | ① 真失败 canMark=false | real-failure
PASS | ① 真失败 nextSteps 里无「勾」
PASS | ① 真失败 message 里无「可以勾」
PASS | ① 账本里没有 diagnosis 字样
PASS | ① reject 记录形状没变
PASS | ① 成功路径不挂 diagnosis | ok,status,goalId,revision,kind,milestone,milestoneText,evidence,exitCode,cwd,reviewNote,message
PASS | ② 预检只提示不拦（declare ok / blocking=false） | issues=1
PASS | ② 预检只提示不拦（amend ok / blocking=false） | issues=1
PASS | ② message 说「这次声明已经生效」
PASS | ④ insufficient 补一句可执行的下一步
PASS | ④ insufficient 原文照留
PASS | ④ needs-human 显式弃权（needsHuman / reviewerAbstained）
PASS | ④ needs-human message 含【二审已弃权交人】
PASS | ④ needs-human 只记 pause，不写 reject、不登记偏差单
PASS | ⑤ 环境类诊断 category=env
PASS | ⑤ 环境类 countsAsRetryAttempt=false
PASS | ⑤ 环境类不写 reject
PASS | ⑤ 环境类不登记偏差单
PASS | ⑤ 环境类不占补证次数（三次都不 escalate）
PASS | ③ 偏差单不写 accept
PASS | ③ 偏差单不改契约
PASS | ③ reduceAcceptanceChecks 不被偏差单点亮
PASS | ③ countRejections 跳过 deviation 后仍连着数 | 4
PASS | ③ 偏差单是新 kind（账本里有 kind=deviation）
PASS | ③ 读侧 deviations 条目严格 8 键 | at,revision,reason,compensation,dueAt,status,createdAt,overdue

【⑥】产出侧 ↔ strict schema 双向校验
PASS | ⑥ goal_item 产出侧无未声明键 / required 齐
   goal_item(accept 失败) 返回键=ok,status,goalId,message,envFailed,failureKind,stdout,stderr,outputTruncated,exitCode,cwd,diagnosis

【6 点逐条结论 · file:line 机械核对】
PASS | file:line 可核对 —— ① 诊断构造（src/tools.js:4609） | src/tools.js:4609
PASS | file:line 可核对 —— ① message 短段（不复述证据原文）（src/tools.js:4657） | src/tools.js:4657
PASS | file:line 可核对 —— ① 真失败不许勾（canMark=false）（src/accept-precheck.js:625） | src/accept-precheck.js:625
PASS | file:line 可核对 —— ② 预检内核（blocking 恒 false）（src/accept-precheck.js:828） | src/accept-precheck.js:828
PASS | file:line 可核对 —— ③ 偏差单登记（F1/F2 的核心）（src/tools.js:4992） | src/tools.js:4992
PASS | file:line 可核对 —— ③ 偏差单结案（F2）（src/tools.js:4936） | src/tools.js:4936
PASS | file:line 可核对 —— ③ 读侧合成（F2）（src/tools.js:4456） | src/tools.js:4456
PASS | file:line 可核对 —— ③ 新 kind 白名单（src/ledger.js:217） | src/ledger.js:217
PASS | file:line 可核对 —— ③ 补证计数跳过偏差单（src/ledger.js:343） | src/ledger.js:343
PASS | file:line 可核对 —— ③ 老语义：只认 accept（src/ledger.js:405） | src/ledger.js:405
PASS | file:line 可核对 —— ③ 老语义：契约只认 declare/amend（src/ledger.js:2837） | src/ledger.js:2837
PASS | file:line 可核对 —— ④ 二审理由可执行判定（src/critic.js:1078） | src/critic.js:1078
PASS | file:line 可核对 —— ④ 二审弃权交人（src/critic.js:1102） | src/critic.js:1102
PASS | file:line 可核对 —— ⑤ 环境类判定（优先于真失败）（src/accept-precheck.js:87） | src/accept-precheck.js:87
PASS | file:line 可核对 —— ⑥ 新字段声明 · acceptancePreflight（src/tools.js:2121） | src/tools.js:2121
PASS | file:line 可核对 —— ⑥ 新字段声明 · diagnosis（src/tools.js:2127） | src/tools.js:2127
PASS | file:line 可核对 —— ⑥ 新字段声明 · deviationsReadable（src/tools.js:2935） | src/tools.js:2935

【写区外 3 份用例文件】
   test/deviation.test.mjs：292 行 / 10 例 / 跳过或待办标记 0 处 / 写文件动作 0 处
PASS | test/deviation.test.mjs：没有把用例改成跳过或待办
PASS | test/deviation.test.mjs：没有写文件的动作（只读生产代码）
   test/accept-diagnosis.test.mjs：269 行 / 9 例 / 跳过或待办标记 0 处 / 写文件动作 0 处
PASS | test/accept-diagnosis.test.mjs：没有把用例改成跳过或待办
PASS | test/accept-diagnosis.test.mjs：没有写文件的动作（只读生产代码）
   test/accept-env-failure.test.mjs：319 行 / 11 例 / 跳过或待办标记 0 处 / 写文件动作 0 处
PASS | test/accept-env-failure.test.mjs：没有把用例改成跳过或待办
PASS | test/accept-env-failure.test.mjs：没有写文件的动作（只读生产代码）
PASS | test/deviation.test.mjs 里有 F1 与 F2 的回归用例
PASS | test/accept-diagnosis.test.mjs 里有 O2 硬断言用例
PASS | test/accept-env-failure.test.mjs 里有「环境类不登记偏差单」用例

══════ 总结：全部通过 ══════
```

## 四、跑过的命令（可复现）

```bash
cd plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e
node --test test/accept-diagnosis.test.mjs test/acceptance-preflight.test.mjs test/deviation.test.mjs test/accept-env-failure.test.mjs   # 35/35 绿
node --test test/                                                                                    # 2748 项 / 2743 过 / 4 失败 / 1 跳过
node --test test/index.js                                                                            # 2748 项 / 4 失败（垫片自检已绿）
node --test test/sentinel-injection-gate.test.mjs                                                    # 16 项 / 2 失败（t31 的，单独跑也红）
node --input-type=module -e "…buildGoalToolDefinitions + memoryLedgerPort…"                          # F1/F2/①~⑥ 的实跑取证
# 变异自证（把 src+test 复制到临时目录再改副本，仓库一个字节没动）
#   ① 删掉 diagnosis 声明            → O2 两条用例变红
#   ② 回到 t29 的 F1 老写法          → F1 用例变红（reason 变成 repeat-evidence）
#   ③ 把登记挪回跑证据之前            → F2「不该留 open 偏差单」用例变红
```

## 五、建议（不阻塞本轮）

1. **F2′**（低危）：结案按**验收条原文**匹配，而不是「验收条《X》/里程碑《Y》」的复合标签 ——
   否则模型在失败与通过之间改变 `milestone` 参数用法时，会给已完成的条目留一张 open 偏差单。
2. **F4 + 注入门 2 条**（分支级，归 t31/t52）：`test/turn-end-tip.test.mjs:118/:144` 与
   `test/sentinel-injection-gate.test.mjs` 的两条「注入门」用例仍红；F3 把后两条从「不可见」变成「可见」是好事，
   但分支在全量转绿前不宜发版。
