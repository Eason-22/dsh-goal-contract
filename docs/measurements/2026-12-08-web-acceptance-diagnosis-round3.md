# t96 · WSL 托管 web 实例复验（t95 修复后，round 3）：F1 后半段 + F2/F3/偏差单/①③⑤⑥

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
- 实例：WSL 托管 web `http://127.0.0.1:5601`（**只测 web**；桌面端/主工作树/profile 未动；**未清账本**；本轮只重启了一次实例 —— t95 改了 `src/tools.js`，不重启就跑的是旧代码）
- 工作树：`plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e`
- 日期：2026-12-09 00:01 ~ 00:08
- 取证物：`.work/t96/round-01..04.mjs`（4 个 ego 脚本）+ `.work/t96/guard-location.mjs` / `f1-probe.mjs`（只读探针）+ `.work/t96/show.mjs` + 读数文件 `m96-*.txt` + 截图 6 张
- **本轮自己的会话（按 sessionId 过滤）**：`session-1f4bcc01-6244-4696-96a9-45f5ad21250e.jsonl`
  账本 kind 分布：`{reject:8, route:8, action:5, capture-sample:2, deviation:1, declare:1, phase:1, ack-gate-armed:1, owe:1}` —— 账本里只有本轮的条目（3 条验收全带 `t96` 标记）。

---

## 0. 前置核对

| 判据 | 读数 |
| --- | --- |
| **模式开测前就是 active** | `sentinel/config.json` = `{"mode":"active","updatedAt":1796743865393}`（没人切成 legacy ⇒ 本轮**没用**检测器卡切换）；重启实例后复读仍是 active ⇒ 模式在盘上、跨重启保持；**测完仍在 active** |
| pid 晚于 t95 源码 | t95 改 `src/tools.js` 的 mtime = **23:58:08**；重启后 pid **269853**，`ps -o lstart=` = **Wed Dec 9 00:01:47 2026** ⇒ 进程起于改动之后 ✔；6 秒间隔两次读数均 269853 |
| token 以启动日志为准 | 启动日志最后一行 `dsh web: http://127.0.0.1:5601/?token=htxWSLR45smlheB_ezrY8FKNDz_1YPe-CPJduM9HSpY`（access.json 仍是陈旧值）；带它请求根路径 → **303** |
| dist 同步 | `node scripts/check-client-build.mjs` → 退出 0，源哈希 `8094d0748b1bab3a`（src/client.js 未变） |
| 合同 Verify | `node --test test/deviation.test.mjs test/accept-env-failure.test.mjs test/accept-diagnosis.test.mjs` → **44/44 绿**；`node --test test/` → **2823 项 / 2822 过 / 0 失败 / 1 跳过** |
| t95 的结构修法在源码里 | `.work/t96/guard-location.mjs`（**动态定位**，行号不写死）：「闸在第 6733 行…闸的外层块链里**有没有** if (escalated) ⇒ **没有** ⇒ 闸在 escalated 块**外**」；偏差单登记点（6751 / 6851）仍在 `if (escalated)` 里 ✔ |

---

## 1. 逐条判据

### F1 真机：同一证据连交两次 ⇒ 第 2 次不执行命令、不调二审、账本 reject 条数不变、不新增偏差单 —— ❌ **fail**

**触发**：同一轮里连续两次 `goal_item(accept, index=3, evidence=[{kind:'command', command:'node --test test/t96-missing-d.test.mjs'}])`，两次 command 一字不差。

**第 2 次返回原文**：
```
1 条证据里 1 条没通过，这条里程碑**不算完成**（没有写入账本）：· 命令：node --test test/t96-missing-d.test.mjs —— 退出码 1｜真实输出：
stdout：(无输出)
stderr：Could not find 'test/t96-missing-d.test.mjs'｜…这是第 2 次被拒（超过 2 次只会记一条欠账，不会拦你继续试）。…（连续被拒是**按这条验收条**算的：别的验收条插进来会重新计数）…
【为什么勾不上】repeat-evidence（置信度 high）：这条证据跟上一次**原样重交**（没跑新东西）—— 该拒，得交一条新证据。
```
⇒ 诊断**判对了**（repeat-evidence），但 **命令仍然被重跑**（返回里仍有本次 stderr 与退出码 1），**没有**「没有执行命令、也没有调二审」那句；
**账本多了一条 reject**：`5912175` 与 `5920851` 两条指纹相同的 reject（missing-d 的 reject 条数 = 2）。

**根因（探针实测，`.work/t96/f1-probe.mjs`）**：
```
=== 闸拿三种形状去比（模拟第 2 次调用当时的历史，index=2）===
  ① 数组形式 [{kind:"command",command}]      => true
  ② JSON 字符串形式（模型真发的那种）        => false
  ③ 纯命令字符串                             => false
  账本里存的指纹 = "command:node --test test/t96-missing-d.test.mjs"
  ① 算出来的     = "command:node --test test/t96-missing-d.test.mjs"
  ② 算出来的     = "[{\"kind\":\"command\",\"command\":\"node --test test/t96-missing-d.test.mjs\"}]"
missing-d 的 reject 条数 = 2（>1 ⇒ 第 2 次又写了一条）
```
⇒ **t95 的结构修法是对的但不够**：闸确实被移出了 `if (escalated)`（t96 结构探针已证），
但闸拿去比的是**原始参数** `args?.evidence` —— 而**模型把证据数组序列化成了 JSON 字符串**传进来
（插件自己在 `src/tools.js` 的「还原」那段注释里就记着这件事：`模型传数组参数，到达这里时已是字符串 '[{"kind":...}]'`）⇒
比对用的指纹是**整段 JSON 文本**，账本里存的是**还原后数组**算出的指纹 ⇒ 两者**永不相等** ⇒ 闸不生效。

**建议（最小改动）**：闸要比的必须是**与账本同一口径**的那一份 —— 把 `args?.evidence` 先走一遍插件已有的「JSON 还原 + normalizeEvidenceItems」，
再用 `evidenceSignature(normalized.items)` 去比；或者反过来让写入端也存**原始参数**的指纹（两边统一即可）。
改完补真机回归：同一条证据连交两次 ⇒ 第 2 次返回「没有执行命令、也没有调二审」、账本 reject 条数不变、不新增偏差单。

### F2 真机：中间有 route/action 记账，连续两次 reject 仍连号递增并 escalate/偏差单 —— ✅ **pass**

同一轮连三次不同证据的真失败 ⇒ 第 1 次 / 第 2 次 / 第 3 次**连号递增**（原文见 `.work/t96/m96-f2.txt`）；
账本：
```
5850445 | reject | node --test test/t96-missing-a.test.mjs | exit=1 sig=YES(...)
5853526 | reject | node --test test/t96-missing-b.test.mjs | exit=1 sig=YES(...)
5853564 | route  | 捕获未裁决自动流转…（记账插入，**没有**打断链）
5857261 | owe    | 验收《t96 插件版本号能被 node -v 打印出来》已连续补证 2 次未通过（不会锁死，留意即可）
5857304 | reject | node --test test/t96-missing-c.test.mjs | exit=1 sig=YES(...)
5857306 | deviation | 正式偏差单：补证锁死：验收条《t96 插件版本号能被 node -v 打印出来》连续 3 次未通过｜最近一次分类 real-failure（…）
```

### F3 真机：连续两次环境类失败仍「第 1 次」、不涨计数、不 escalate —— ✅ **pass**

两次 exit=127 的返回原文都是「这是第 1 次被拒（…）」（原文见 `.work/t96/m96-f3.txt`），两次诊断都是 `env`（高置信度）且带
「★ 这次不算补证失败（不占补证次数）」；返回里**没有** milestoneLock / deviation / 出路 A/B/C ⇒ 未 escalate、未登记偏差单。

### 偏差单写入 + 面板可见可展开 —— ✅ **pass**

- **账本**：`kind='deviation'` 1 张，载荷 `{reason, compensation:'已提交过的最强证据：命令：node --test test/t96-missing-c.test.mjs', dueAt:1797350657305(+7 天), status:'open', createdAt}` + accept 锚点 `{"index":1,"text":"t96 插件版本号能被 node -v 打印出来"}`。
- **面板**：「未完结事项」列显示「**正式偏差单（1 张）**」+「待复审」+「展开」；点开后显示原因 + 「补偿证据：已提交过的最强证据：命令：node --test test/t96-missing-c.test.mjs」+「**期限：00:04**」。

### ①③⑤⑥ 回归 + 页面无错误条 —— ✅ **pass**

- ① 面板「勾不上诊断」三行：徽标「真没干完」「真没干完」「**验收写太硬**」，各带一句为什么与三条带工具名/参数的下一步（`goal_item ｜ action:'accept'…` / `goal_contract ｜ action:'amend'…`）。
- ③ declare 返回：`⚠ 可证伪预检：有 1 处以后可能勾不上…验收条 #1·compound…拆成多条里程碑…改法：goal_contract（action: 'amend'…）`。
- ⑤ 二审理由：**「证据只输出 hello，缺 node -v 版本行与面板打开读数；改跑 \`node -v\` 并贴出版本输出和面板打开日志」** —— 缺哪条读数 + 下一条跑什么命令都在。
- ⑥ 每轮面板扫描 ⇒「(没有错误条)」。

---

## 2. 结论（逐条 pass / fail）

| 判据 | 结果 |
| --- | --- |
| F1 真机：第 2 次不执行命令 / 不调二审 / reject 条数不变 / 不新增偏差单 | **fail** —— 诊断判成 repeat-evidence ✔，但命令仍被重跑、账本仍多一条 reject ✘。根因：闸比的是**原始参数（JSON 字符串）**，账本存的是**还原后数组**的指纹 ⇒ 永不相等 |
| F2 真机：记账插入下仍连号递增并 escalate/偏差单 | **pass** |
| F3 真机：环境类失败仍「第 1 次」、不涨计数、不 escalate | **pass** |
| 偏差单写入 + 面板可见可展开 | **pass**（账本 1 张 + 面板可见 + 展开见原因/补偿证据/期限：00:04） |
| ①③⑤⑥ 回归 + 页面无错误条 | **pass** |
| 开测前 mode=active；按 sessionId 过滤；token 以启动日志为准；测完留在 active | **pass**（config.json = active；本轮自己的会话 session-1f4bcc01…；token 取自启动日志并 303；测完仍 active） |

**总评**：t95 的结构修法（把闸移出锁上下文）**已在源码与真机双向核实生效**，F2 / F3 / 偏差单 / ①③⑤⑥ 全部通过；
**F1 仍差最后一步**：闸比较的两份证据**形状不同**（原始 JSON 字符串 vs 还原后数组）⇒ 指纹永不相等 ⇒ 闸仍不触发。

## 3. 跑过的命令（可复现）

```bash
cd plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e
node --test test/deviation.test.mjs test/accept-env-failure.test.mjs test/accept-diagnosis.test.mjs   # 44/44
node --test test/                                                                                    # 2823/2822/0/1
node scripts/check-client-build.mjs                                                                   # 退出 0
wsl.exe -d Ubuntu-22.04 -- cat /home/fg/.dsh/storages/dsh-goal-contract/sentinel/config.json           # mode=active
wsl.exe -d Ubuntu-22.04 -- grep -a 'dsh web: http' /home/fg/dsh-web-supervisor.log | tail -1          # 权威 token
node .work/t96/guard-location.mjs                                                                     # 闸的位置（动态定位）
node .work/t96/f1-probe.mjs                                                                           # 闸拿哪种形状去比
node .work/t96/show.mjs .work/t96/m96-f1.txt                                                         # 逐字读数文件
ego-browser nodejs -e "await import('file:///C:/…/.work/t96/round-01.mjs')"                           # …round-04.mjs
```
