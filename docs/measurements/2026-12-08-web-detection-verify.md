# WSL web 真机实测 A —— 新检测真实场景（t63 / 验证 V4）

> ⚠ **工具名口径修正（0.5.0 / t132，2026-12-10）**：本文件里出现的 `goal_contract` / `goal_item` / `goal_todo` / `goal_query` / `goal_claim`
> 都是 **0.4.0 时代的老工具名**。**原文照录、一个字未改**（它是当时的历史记录，改它就是伪造测量）。
> 0.5.0 起对外只有 **4 个工具 13 个动作**：`goal_lifecycle`（declare / amend / complete / status）、
> `goal_milestone`（add / accept / waive / list）、`goal_note`（add / list / settle）、`goal_ask`（ask / void）。
> 对照：`goal_contract(action:"amend")` → `goal_lifecycle(action="amend")`；`goal_contract(action:"add")` →
> `goal_milestone(action="add")`；`goal_item(action:"accept")` → `goal_milestone(action="accept")`；
> `goal_todo(action:"owe")` → `goal_note(action="add")`；`goal_todo(action:"settle")` → `goal_note(action="settle")`；
> `goal_query(what:"status")` / `what:"history"` → `goal_lifecycle(action="status")`；`what:"debts"` → `goal_note(action="list")`；
> `goal_claim` → **已删除**（对账语义并进 `goal_lifecycle` 的 declare / amend）。

> **结论：部分通过。**
> **已证 3 条**：① 检测审计开始写（每回合两行、`mode=active`、消息生命周期 handled）；⑤ 正常回一句 ⇒ **无未处理提醒**（6 个回合逐条读数）；⑦ 页面**无红色错误条**（6 份 snapshot 原文 + 6 张截图）。
> **未证 4 条**：② waiting（**环境缺失**：web profile 的 `dsh-agent-teams` 软链指向不存在的目录）、③ terminal（**实测发现接线缺口**：验收完成不写进契约的 `done` 标志 ⇒ 层2 在真机上永不触发）、④ repeat（**实测发现结构不可达**：真机每个回合 `userInput=true` ⇒ 层3 的分组只有 1 轮）、⑥ 30 分钟去重（真机上没产生过未处理提醒；被打断的那一轮连审计都没写 ⇒ 去重表至今为空）。
>
> ★ 只测 web，**没碰桌面实例 / 桌面 profile / 主工作树源码**。证据全在本目录（见第五节）。

---

## 一、环境与「跑的是工作树」的证明

| 项 | 读数 |
|---|---|
| 实例 | WSL `Ubuntu-22.04`，`dsh web --port 5601 --no-open`，**pid 4193，启动 19:50:51**（晚于最新源码修改时间 19:45:43 ✅） |
| token（现读，不复用旧的） | `HFLhPOkqmzFyDVjlFCnO2vSon9uYZ8I4DbBVcE0XxdU`（`~/.dsh/storages/dsh-autorestart/access.json`，bootId `a3571fb3-…`） |
| 端口 | `127.0.0.1:5601` LISTEN ✅（Windows 侧经 wslrelay 直连，未改 `--host`） |
| **profile 软链解析后的 inode** | `37999121858125192` **== 工作树** `/mnt/c/.../plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e`，**≠ 主工作树** `7881299348255537` ✅ |
| 软链指向 | `/home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract → …/worktrees/dsh-d8193892-092e` ✅ |
| 前端产物 | `node scripts/check-client-build.mjs` → exit 0，源哈希 `8094d0748b1bab3a`，`dist/client.js` 与 `src/client.js` 同步 ✅（本轮未改前端，不需重建） |
| web 侧 dsh 版本 | 0.2.2-rc.2（**≠ 桌面 0.2.2-rc.5** ⇒ 本报告读数不能代表桌面端） |
| 实例自带老问题 | `dsh-agent-teams` 激活失败（软链指向的目录不存在）⇒ **切前就有，未动 profile**（见第四节 ②） |
| 实测会话 | `session-73257ba8-994a-48e8-b362-fa0f4195c808`（页面「新建会话」后新建） |

> ★ **inode 口径说明**：t1 记的是 `11821949024036034 / 14918173767404282`，本轮读数是 `37999121858125192 / 7881299348255537` —— **/mnt/c 的 inode 编号跨会话会变**，可比的是**关系**（profile 解析后 == 工作树、≠ 主工作树），关系成立 ✅。

---

## 二、场景逐条（每一行的证据都是插件自己写下的东西）

| # | 场景 | 判定 | 插件自己的证据（原文） |
|---|---|---|---|
| ① | 新建会话声明目标 ⇒ 检测审计开始写 | ✅ **已证** | 触发：页面「新建会话」→ 输入「请用 goal_lifecycle 工具 declare 一个目标…」→ 模型**调用了插件自己的工具**（snapshot-02 L110 `text "goal_lifecycle · declare"`）。痕迹：`sentinel/audit.jsonl` 写出 12 行（= 6 个回合 × 2 行），例：`{"at":1796730794720,"sessionId":"session-73257ba8-…","turnNo":1,"kind":"message","layer":0,"verdict":"handled","evidence":["handled"],"action":"none","mode":"active","reason":"已处理 1 条"}` + 同行 idle 行 `"verdict":"not-idle","action":"continue"`；`sentinel/messages/session-73257ba8-….jsonl` 写出消息状态 `received → handled`（`evidence":"body"`）；**`mode":"active"` ⇒ 默认档就是 active** ✅ |
| ② | 派活给团队 ⇒ waiting 审计 + 无空转提示 | ❌ **未证（环境缺失）** | web profile 的 `dsh-agent-teams` 软链 → `/mnt/c/.../plugins/dsh-agent-teams`（**该目录不存在**）⇒ 实例启动日志 `dsh: warning: 1 entry did not activate / agent-teams (dsh-agent-teams): failed to import` ⇒ **网页会话里没有任何派活类工具可调**；且运行层传的 `pendingTasks` 恒为 `null`（`src/index.js:6709` 注释「本插件不知道（那是团队插件的事）」）⇒ waiting 层在真机上**两条触发路径都不通**。**未造伪证据**：本轮真实审计里 `layer` 恒为 0、`verdict` 恒为 `not-idle`，没有 waiting 行。 |
| ③ | 里程碑全部终态 ⇒ terminal 审计 + 无「空转」提示 | ❌ **未证（实测发现接线缺口 F1）** | **验收真的被 accept 通过了**：账本 `{"kind":"accept","at":1796731070…,"accept":{"index":0,"checked":true,"exitCode":0},"reason":"里程碑 1 已完成（1 条证据全过）：命令：node --version｜验收员通过：命令退出码为 0，且输出 v24…"}`；面板也显示 `progressindicator "1/1 已完成"`。**但那一回合之后的 idle 行仍然是 `verdict":"not-idle","layer":0`** ⇒ **层2 终态没触发**。根因（见 F1）：完成记在**账本的 accept 记录**里，**契约的 acceptance 条目上没有 `done` 标志**（`to.acceptance = [{"title":"node --version 能跑通（退出码 0）","milestones":[],"trigger":""}]`）⇒ 接线喂给判定内核的 milestones 永远 `done=false`。 |
| ④ | 同一失败动作重复 4 次 ⇒ repeat 层命中 | ❌ **未证（结构不可达 F2）** | 真机跑了「连续四次同一条失败命令 `node -e "process.exit(7)"`」⇒ 那一回合的 idle 行仍是 `verdict":"not-idle","layer":0`（**layer 3 没命中**）。根因（见 F2）：真机每个回合的 `userInput=true`（用户发话 + 模型有正文 ⇒ 推进）⇒ idle-v2 的分组每组只有 1 轮 ⇒ 层3 的四种模式（含「同一动作→同一观察 4 次」）都命中不了；层4 的燃烧率也恒为 0。 |
| ⑤ | 正常回一句（有正文/工具）⇒ 无未处理提醒 | ✅ **已证** | 6 个回合逐条读数（`audit-真机审计.jsonl`）：每一回合 message 行都是 `verdict":"handled","evidence":["handled"],"action":"none"`（`action` 从不是 `inject`）；6 份 snapshot 里**没有出现** `【未处理的消息】`；`sentinel/messages/*.jsonl` 里每条消息都是 `received → handled`、`remindedAtTurn=0` ⇒ **一次提醒都没产生过**（正反两面都对：没有误报）。 |
| ⑥ | 同一句 30 分钟内不重复提醒 | ❌ **未证（无触发条件）** | 真机上**没有一轮产生过未处理提醒**（每一轮模型都交了正文，见 ⑤）⇒ 去重路径没有被触发；`sentinel/seen.json` **至今为空**（0 字节）⇒ 没有一条提醒被记过指纹。**尝试过的办法**：用网页的「停止生成」打断一轮（按钮确实点到，snapshot-05A 有截图）⇒ **被打断的那一轮（turn 5）根本没进审计**（审计里没有 turn5 的两行，消息状态也没有它的记录，见 F3）⇒ 打断轮也不会产生提醒 ⇒ **真机上没有可用手段制造「未处理」**。 |
| ⑦ | 页面无红色错误条 | ✅ **已证** | 6 份 snapshot 全文里 `cannot get required service` / `authentication required` / `TypeError` / `ReferenceError` / `Unhandled` **命中 0 处**（`round-01`…`round-06` 的脚本输出与 `snapshot-*.txt` 原文）；6 张截图存档（`shot-01`…`shot-06`）。 |

---

## 三、实测发现的四个问题（**这是本单最值钱的产出**）

### F1（高）层2「终态」在真机上不可达 —— 验收完成没进契约的 `done` 标志

- **实测**：账本里 `accept` 记录成功（`checked:true, exitCode:0`，「里程碑 1 已完成（1 条证据全过）」，面板 `1/1 已完成`），**但其后的回合 idle 判定仍是 `not-idle`**。
- **根因**：本插件把「验收完成」记在**账本的 accept 记录**上（`ledger.js` 的 accept 记录），**契约的 acceptance 条目里不写 `done`**（实测 `to.acceptance = [{"title":"…","milestones":[],"trigger":""}]`，没有 `done` 字段）。
  而接线 `src/index.js:6664 flattenSentinelMilestones` 只读 `one?.done === true`（它抄的是 `rules.js:1685 acceptanceItems` 的同一口径）⇒ **喂给判定内核的 milestones 永远是 `done=false`** ⇒ `idle-v2.js:855` 的层2 条件 `idleV2AllMilestonesTerminal(milestones)` 永远不成立。
- **后果**：施工总纲 §8.2「层2 终态（完成收尾，停是正常的）」在真机上**永远不触发**；「完成」与「空转」永远分不开。
- **建议**：接线侧改成**按账本的 accept/reject 记录算完成**（像面板那样算「1/1 已完成」），或让 `ledger.read()` 返回的契约把 accept 记录的 `checked:true` 合并进 acceptance 条目的 `done`。**这是接线层的事（t52/t31），不改判定内核。**

### F2（高）真机上「判空转」整体不可达 —— 层3 的分组口径没接上

- **实测**：真机跑了 4 次同一条失败命令，层3（`layer=3`）**没命中**；6 个回合的 idle 行 `layer` 恒为 0、`verdict` 恒为 `not-idle`。
- **根因（两条）**：
  1. `idle-v2.js:515 idleV2UserTurnGroups` 的分组键是 `round.userTurn`（用户轮 id）**或** `userInput:true` 另起一组；而接线 `detect-runtime.js` 的 `buildIdleV2Rounds` **没有把 `userTurn` 喂进去**（只给 `userInput`）⇒ 真机每个回合 `userInput=true` ⇒ **每个回合自成一组** ⇒ 层3 的「同一动作→同一观察 4 次」「同一报错 3 次」永远差「同一组里的多轮」。
  2. 层3-③「连续自说自话」要 `userInput=false` 的轮次；而真机每个回合都带用户消息（`activity.js` 的回合边界口径：一个用户回合 = 一个采集回合）⇒ 自说自话的轮次不会产生。
  ⇒ 层4 也跟着打不中：燃烧率的「无推进轮」要求「用户发话但**没有**正文」⇒ 真机每轮模型都交了正文 ⇒ 燃烧率恒为 0。
- **后果**：**本轮实测里「空转提示」一次都没出现过** —— 该出的没出，不该出的也没出。**空转检测在真机上等于没接线**（单测全绿是因为单测直接构造了 `userInput:false` 的轮次）。
- **建议**：接线把采集层的**用户轮 id** 喂进 round（`userTurn`），并把「同一用户回合内的多个模型步」记成多轮（而不是合并成一轮）—— 否则层3/层4 在真机上永远是死的。**这是接线 + 采集层的口径活，不是 idle-v2 的活。**

### F3（中）被打断的那一轮不进审计

- **实测**：用网页「停止生成」打断一轮（turn 5）⇒ 审计里**没有 turn5 的两行**，消息状态里也没有它的记录；而同一会话的 turn 6/7 照常写。
- **影响**：用户「打断了模型」的那一轮恰恰是**最该提醒**的一轮（模型一声不吭），但它不进审计、不进消息状态 ⇒ **未处理提醒在最该出现的时候不会出现**。
- **建议**：查宿主在「打断」路径上是否触发 `agent/turn-stopping`（本轮看是没有）；若是宿主行为，采集层需要在「回合被打断」事件上补一个收尾钩子。

### F4（低）审计落盘滞后于回合结束

- **实测**：turn 6/turn 7 的审计行在回合结束后**几十秒到几分钟**才出现（turn-stopping 的 handler 是 fire-and-forget：里面 `await ledger.read()` + `await ledger.history()`，老账本 3506 个分片）。实测中有一度出现「账本已写、审计还没写」的窗口。
- **影响**：离线对齐（§9 影子模式差异清单）如果按「回合结束时刻」取审计，会取到不完整的一批。
- **建议**：审计行的 `at` 已有回合结束时刻，取数时按 `at` 而不是文件末尾对齐。

---

## 四、未证场景的替代证据（都取自插件自己写下的东西）

| 场景 | 替代证据 |
|---|---|
| ② waiting | 本轮真机审计 12 行里 `mode` 恒为 `active`、`layer` 恒为 0、**没有任何 waiting 行**（不是判错，是压根没触发条件）；层1 的判据本身在 `test/sentinel-idle-v2.test.mjs` 层1 a-f 六条用例里成立。**要真机命中，需要先修 web profile 的 `dsh-agent-teams`（本单明确不许碰）。** |
| ③ terminal | **反而拿到了更强的东西**：验收**真的通过了**（账本 accept 记录 + 面板 1/1 已完成），而层2 仍然没触发 ⇒ 直接证明 F1（这不是「没造出来」，是「造出来了也不触发」）。 |
| ④ repeat | 真机**真的跑了**四次同一条失败命令（模型确实执行了 `node -e "process.exit(7)"`）⇒ 层3 仍没命中 ⇒ 直接证明 F2 的分组口径问题。 |
| ⑥ 30 分钟去重 | 真机 6 轮全部 `handled` ⇒ 没有提醒 ⇒ `seen.json` 0 字节 ⇒ **去重路径在真机上没被触发过**（不是判错）。另见 F3：连被打断的轮次都不进审计 ⇒ 真机上目前**没有任何手段**造出「未处理」这一状态。 |

---

## 五、取证清单（本目录，可照着重跑）

| 文件 | 内容 |
|---|---|
| `round-01-explore.mjs` | 首屏探路：url/title、输入框结构、按钮清单、错误措辞扫描 |
| `round-02-declare-goal.mjs` | 场景①：新建会话 → 用 `goal_lifecycle declare` 声明目标 |
| `round-03-complete-acceptance.mjs` | 场景③第一版：用 `goal_item accept` 标完成（被拒：证据不足） |
| `round-04-terminal-and-repeat.mjs` | 场景③④：`goal_contract amend` + `goal_item accept`（通过）+ 四次同一条失败命令 |
| `round-05-dedup.mjs` | 场景⑥：打断一轮 + 同一句再发一次 |
| `round-06-after-interrupt.mjs` | 打断之后再发一条：确认审计仍在写（turn7 两行落地） |
| `snapshot-01…06*.txt` | 6 份 snapshot **原文**（含关键命中行） |
| `shot-01…06*.png` | 6 张截图 |
| `ui-01-首屏结构.json` | 首屏 DOM 结构（输入框是 contenteditable，按钮清单） |
| **`audit-真机审计.jsonl`** | **插件自己写的审计原文**（12 行 = 6 回合 × 2 行；turn5 缺） |
| **`messages-真机消息状态.jsonl`** | 插件自己的消息状态原文（12 行 = 6 条消息 × 2 态） |
| **`ledger-真机会话流水.jsonl`** | 老账本本会话流水原文（33 行：declare/reject/amend/accept/route/action…） |
| `access-实例读数.json` | 实例 pid / bootId / token（现读） |

---

## 六、可复现命令

```bash
# ① 现读实例读数（token 每次重启都变）
wsl.exe -d Ubuntu-22.04 -- cat /home/fg/.dsh/storages/dsh-autorestart/access.json
# ② 确认「跑的是工作树」：软链解析后的 inode
wsl.exe -d Ubuntu-22.04 -- stat -L -c '%i %n' /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract/
wsl.exe -d Ubuntu-22.04 -- stat -c '%i %n' '<工作树路径>' '<主工作树路径>'
# ③ 跑一轮（每轮一个新脚本；token 换了就改脚本里的 TOKEN）
ego-browser nodejs -e "await import('file:///C:/.../docs/measurements/2026-12-08-web-detection-verify/round-02-declare-goal.mjs')"
# ④ 读插件自己写的审计 / 消息状态 / 老账本
wsl.exe -d Ubuntu-22.04 -- cat /home/fg/.dsh/storages/dsh-goal-contract/sentinel/audit.jsonl
wsl.exe -d Ubuntu-22.04 -- cat /home/fg/.dsh/storages/dsh-goal-contract/sentinel/messages/<会话id>.jsonl
```

---

## 七、局限与边界（如实写）

1. **只测了 web（0.2.2-rc.2）**；桌面端是 0.2.2-rc.5，本报告的读数**不能代表桌面端**。
2. **只测了一个会话、一个模型、7 个回合**；没有覆盖多会话并发、子代理、goal_ask 挂起等路径。
3. 本轮**没有改任何源码**（只新增本目录的取证文件与报告）；工作树里 `src/` 的改动全部来自并行任务。
4. **老账本只读**：本轮读的是老账本（`ledger/*.jsonl`），没有写入；新状态只落在 `storages/dsh-goal-contract/sentinel/`（`audit.jsonl` / `messages/` / `seen.json`）✅ —— 与施工总纲「状态隔离」一致。
5. **三处未证里有两处是实测发现的接线缺口（F1/F2），不是环境问题** —— 建议在发版前处理，否则「空转检测」在真机上等于没上线。
