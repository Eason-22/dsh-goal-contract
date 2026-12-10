# t98 · WSL 托管 web 实例复验（t97 修复后，round 4）：F1 闸生效 + 全面回归

> ⚠ **工具名口径修正（0.5.0 / t132，2026-12-10）**：本文件里出现的 `goal_contract` / `goal_item` / `goal_todo` / `goal_query` / `goal_claim`
> 都是 **0.4.0 时代的老工具名**。**原文照录、一个字未改**（它是当时的历史记录，改它就是伪造测量）。
> 0.5.0 起对外只有 **4 个工具 13 个动作**：`goal_lifecycle`（declare / amend / complete / status）、
> `goal_milestone`（add / accept / waive / list）、`goal_note`（add / list / settle）、`goal_ask`（ask / void）。
> 对照：`goal_contract(action:"amend")` → `goal_lifecycle(action="amend")`；`goal_contract(action:"add")` →
> `goal_milestone(action="add")`；`goal_item(action:"accept")` → `goal_milestone(action="accept")`；
> `goal_todo(action:"owe")` → `goal_note(action="add")`；`goal_todo(action:"settle")` → `goal_note(action="settle")`；
> `goal_query(what:"status")` / `what:"history"` → `goal_lifecycle(action="status")`；`what:"debts"` → `goal_note(action="list")`；
> `goal_claim` → **已删除**（对账语义并进 `goal_lifecycle` 的 declare / amend）。

- 实测人：ver-3b（**只做实测取证**，未改任何源码/测试）
- 实例：WSL 托管 web `http://127.0.0.1:5601`（**只测 web**；桌面端/主工作树/profile 未动；**未清账本**；本轮只重启了一次实例 —— t97 改了 `src/tools.js`，不重启就跑的是旧代码）
- 工作树：`plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e`
- 日期：2026-12-09 08:22 ~ 08:31
- 取证物：`.work/t98/round-01..04.mjs`（4 个 ego 脚本）+ `.work/t98/ledger.mjs` / `ev.mjs`（只读探针）+ 读数文件 `m98-*.txt` + 截图 6 张
- **本轮自己的会话（按 sessionId 过滤）**：`session-63cb0c42-e350-4f3b-ba13-6a18eb0340bd.jsonl`
  账本 27 条，kind 分布 `{reject:7, route:8, action:5, capture-sample:2, deviation:1, declare:1, phase:1, ack-gate-armed:1, owe:1}` —— 账本里只有本轮的条目（3 条验收全带 `t98` 标记；7 条 reject 全带 evidenceSignature）。

---

## 0. 前置核对

| 判据 | 读数 |
| --- | --- |
| **模式开测前 = active，测完仍 active** | `sentinel/config.json` = `{"mode":"active","updatedAt":1796743865393}`（updatedAt 仍是 t94 那次切回时的值 ⇒ 本轮全程没人动过模式 ⇒ 本轮**没用**检测器卡切换） |
| pid 晚于 t97 源码 | t97 改 `src/tools.js` 的 mtime = **2026-12-09 08:21:19 (+0800)**；旧 pid 2205 起于 **08:19:06**（早于改动 ⇒ 跑的是旧代码）⇒ 重启：旧 2205 → 新 **7853**，`ps -o lstart=` = **Wed Dec 9 08:24:01 2026** ⇒ 晚于源码 ✔；6 秒间隔两次读数均 7853 |
| token 以启动日志为准 | 启动日志最后一行 `dsh web: http://127.0.0.1:5601/?token=3fpD202xOaGNINM5pQIhVdqpfk8VPQtLtQoTzgFndUM`（access.json 仍是陈旧值） |
| dist 重建且同步 | `node src/client.js` → 921632 字节、源哈希 `8094d0748b1bab3a`；`node scripts/check-client-build.mjs` → 退出 0 |
| inode 证明是工作树 | 工作树 `src/tools.js` inode `41095346600412557` ≠ 主工作树 `14073748837580156`；profile 软链 → 工作树 |
| t97 的修复在源码里 | `restoreEvidenceArg`（src/tools.js:2022）、闸前还原（:6734）、`gateEvidence` 同口径指纹（:6737 / :6782-6783）都在位 |
| 合同 Verify | `node --test test/accept-evidence.test.mjs test/deviation.test.mjs test/accept-env-failure.test.mjs` → **44/44**；`node --test test/` → **2824 项 / 2823 过 / 0 失败 / 1 跳过** |

---

## 1. 逐条判据

### ① JSON 字符串形状下，同证据第二次重交 ⇒ 不跑命令、不调二审、reject 条数不变、不新增偏差单 —— ✅ **pass**

**触发**：同一轮里连续两次 `goal_item(accept, index=3, evidence=[{kind:'command', command:'node --test test/t98-missing-d.test.mjs'}])`，两次 command 一字不差（**真机模型真实调用形状**）。

**第 2 次返回原文**：
```
这条证据和之前被拒的那条一模一样（已经连续被拒 1 次），再跑一遍不会有新结果 —— 所以这次**没有执行命令、也没有调二审**
（不占补证次数，也不烧模型额度）。换一类能直接证明这条结论的证据再试：命令换一条真正断言行为的；或用 file 证据（path + expectContains）
证明结论已落档；或请用户当面确认（byUser:true，仅当用户真的刚发过话）。｜不需要等用户拍板：插件不会拦你继续试，只有「原样重复」会被挡。
```
⇒ ① **没有执行命令**（返回里没有 stderr / 没有真实 stdout / 没有真实退出码 —— 模型明确答「没有真实输出」）；② **没有调二审**（原文写明）；③ 不占补证次数。

**账本（按 sessionId 过滤）**：
- 同一条证据 `missing-d` 的 reject 条数 = **1**（t96 时是 2 条）⇒ **第 2 次没有再写 reject** ✔
- deviation 总数 = **1**（只有 F2 escalate 那次登记的）⇒ **原样重交没有新增偏差单** ✔

**一处如实记录的细节（低危，不影响上面四条）**：第 2 次的**结构化诊断类别是 `unknown`（置信度 low）**，不是 `repeat-evidence` ——
闸的提前退回用一条合成记录（退出码 -1）去分类，那句拒因「一模一样」不在 REPEAT_RE 词表里、历史比对又因形状不同对不上 ⇒ 落到 unknown。
★ **报文本身是对的**（「这条证据和之前被拒的那条一模一样…没有执行命令、也没有调二审」），模型与用户看到的语义正确；
面板不会显示它（没有 reject 记录）。建议下一轮让提前退回那条路径**显式给 category='repeat-evidence'**（与单测里 repeatEvidence=true 的断言对齐）。

### ② F2 / F3 / 偏差单 / ①③⑤⑥ 回归 —— ✅ **pass**

- **F2**：同一轮连三次不同证据的真失败 ⇒ **第 1 次 / 第 2 次 / 第 3 次被拒**连号递增（中间 `action`/`route`/`owe` 记账没打断链）⇒ 第 3 次 escalate ⇒ 账本出现 `kind='deviation'` 原始条目（载荷 reason / compensation / **dueAt=1797380811969（+7 天）** / status=open / createdAt + accept 锚点）。
- **F3**：连续两次环境类失败（127）⇒ 两次都是「**这是第 1 次被拒**」（诊断 env、高置信度、带「★ 这次不算补证失败（不占补证次数）」）⇒ 计数不涨、无 escalate、无偏差单。
- **偏差单 + 面板**：面板「未完结事项」列「**正式偏差单（1 张）**」+「待复审」+「展开」；点开后显示原因 + 「补偿证据：已提交过的最强证据：命令：node --test test/t98-missing-c.test.mjs」+「**期限：08:26**」。
- **①** 面板「勾不上诊断」三行：徽标「真没干完」「真没干完」「**验收写太硬**」，各带一句为什么与三条带工具名/参数的下一步。
- **③** declare 返回：`⚠ 可证伪预检：有 1 处以后可能勾不上…验收条 #1·compound…拆成多条里程碑…改法：goal_contract（action: 'amend'…）`。
- **⑤** 二审理由：**「echo hello 无关；缺 node -v 版本输出与面板打开读数，改跑 node -v 并贴面板打开日志」** —— 缺哪条读数 + 下一条跑什么命令都在。
- **⑥** 每轮面板扫描 ⇒「(没有错误条)」。

---

## 2. 结论（逐条 pass / fail）

| 判据（t98 六条，逐条） | 结果 | 未证项 |
| --- | --- | --- |
| ① JSON 字符串形状下，同证据第二次重交不跑命令、不调二审、reject 条数不变、不新增偏差单 | **pass**（轨迹原文：参数是 `"evidence":"[{"kind": "command", …}]"` 的 JSON 字符串；第 2 次结果无 stdout/stderr/退出码，只有「没有执行命令、也没有调二审」；账本 missing-d 只有 1 条 reject、deviation 只有 1 张） | 无 |
| ② F2 真机：记账插入下计数连号递增并 escalate/登记偏差单 | **pass**（第 1/2/3 次被拒连号；账本出现 kind='deviation' 原始条目） | 无 |
| ③ F3 真机：连续两次环境类失败仍「第 1 次」、不涨计数、不 escalate | **pass**（两次都是「第 1 次被拒」；无 milestoneLock/deviation） | 无 |
| ④ 偏差单写入 + 面板可见可展开；①被拒诊断 ③复合预检 ⑤二审原因 ⑥无错误条 | **pass**（账本 1 张 + 面板「正式偏差单（1 张）」/待复审/展开见原因+补偿证据+期限：08:26；诊断区三类徽标各带三步；预检给了拆 milestones 的改写建议；二审理由含缺哪条读数与 node -v；全程无错误条） | 无 |
| ⑤ 前置齐全：pid 晚于源码、token 以启动日志为准、dist 重建、inode 证明工作树、mode=active | **pass**（源码 mtime 08:21:19 < pid 7853 起于 08:24:01；token 取自启动日志；dist 重建退出 0；inode 工作树 ≠ 主工作树；mode 开测前后均 active） | 无 |
| ⑥ 报告逐条 pass/fail/未证并留 snapshot/截图 | **pass**（本文件 + `.work/t98/shot-01..07.png` 共 7 张 + 轨迹/面板 snapshot 原文见 `.work/t98/m98-*.txt`） | 无 |

★ 唯一**如实记录的残留（低危，不影响上面任何一条）**：第 2 次原样重交的结构化诊断类别是 `unknown`（置信度 low）而不是 `repeat-evidence` ——
提前退回那条路径用一条合成记录（退出码 -1）去分类，那句拒因「一模一样」不在 REPEAT_RE 词表里、历史比对又因形状不同对不上 ⇒ 落到 unknown。
★ **报文本身是对的**（「这条证据和之前被拒的那条一模一样…没有执行命令、也没有调二审」），模型与用户看到的语义正确；面板不会显示它（没有 reject 记录）。
建议下一轮让提前退回那条路径**显式给 category='repeat-evidence'**（与单测里 `repeatEvidence=true` 的断言对齐）。

**总评**：t97 的修法（还原真实形状后再比指纹）在真机上**生效** —— t96 卡住的那条「同证据第二次重交」现在被闸拦下：
不跑命令、不调二审、不占补证次数、账本 reject 不多写、也不新增偏差单。F2 / F3 / 偏差单 / ①③⑤⑥ 全部仍成立。
**唯一残留（低危）**：提前退回那条路径的结构化诊断类别是 `unknown` 而非 `repeat-evidence`（报文本身正确，面板也不显示它）。

## 3. 跑过的命令（可复现）

```bash
cd plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e
node --test test/accept-evidence.test.mjs test/deviation.test.mjs test/accept-env-failure.test.mjs   # 44/44
node --test test/                                                                                    # 2824/2823/0/1
node src/client.js && node scripts/check-client-build.mjs                                          # 退出 0
wsl.exe -d Ubuntu-22.04 -- cat /home/fg/.dsh/storages/dsh-goal-contract/sentinel/config.json          # mode=active
wsl.exe -d Ubuntu-22.04 -- grep -a 'dsh web: http' /home/fg/dsh-web-supervisor.log | tail -1         # 权威 token
node .work/t98/ledger.mjs     # 账本原始行 + 关键计数
node .work/t98/ev.mjs f1|f2|panel|prereq   # 精简读数输出
ego-browser nodejs -e "await import('file:///C:/…/.work/t98/round-01.mjs')"                          # …round-04.mjs
```
