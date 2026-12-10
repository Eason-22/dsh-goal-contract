# WSL web 真机复验 A（t87 · attempt 2）—— 干净重跑记录

> ⚠ **工具名口径修正（0.5.0 / t132，2026-12-10）**：本文件里出现的 `goal_contract` / `goal_item` / `goal_todo` / `goal_query` / `goal_claim`
> 都是 **0.4.0 时代的老工具名**。**原文照录、一个字未改**（它是当时的历史记录，改它就是伪造测量）。
> 0.5.0 起对外只有 **4 个工具 13 个动作**：`goal_lifecycle`（declare / amend / complete / status）、
> `goal_milestone`（add / accept / waive / list）、`goal_note`（add / list / settle）、`goal_ask`（ask / void）。
> 对照：`goal_contract(action:"amend")` → `goal_lifecycle(action="amend")`；`goal_contract(action:"add")` →
> `goal_milestone(action="add")`；`goal_item(action:"accept")` → `goal_milestone(action="accept")`；
> `goal_todo(action:"owe")` → `goal_note(action="add")`；`goal_todo(action:"settle")` → `goal_note(action="settle")`；
> `goal_query(what:"status")` / `what:"history"` → `goal_lifecycle(action="status")`；`what:"debts"` → `goal_note(action="list")`；
> `goal_claim` → **已删除**（对账语义并进 `goal_lifecycle` 的 declare / amend）。

> **结论：部分通过（且这一轮本身被串会话污染了 ⇒ 有两条必须重测）。**
> **本轮新拿到的一条硬证据：⑥「30 分钟去重」在真机上命中了** —— 打断轮被判「没处理」并**真的注入了一条【未处理的消息】**，**同一句再发一次没有再提醒**，`seen.json` 只有一条指纹。t63 那轮真机上从没产生过任何提醒（打断轮连审计都不进），所以这条是 t84 的 F3 修复之后**第一次**在真机上跑通。
> **④ repeat 仍未证** —— 不是「判不出」，是**场景根本没触发**：模型没执行我的命令（见第五节污染取证）。
> **③ terminal 上一轮已证**；这一轮我故意留了一条未完成的验收条（层2 不该命中），与预期一致。
>
> ★ 只测 web，**没碰桌面 / 主工作树 / profile**。本轮**没有改任何源码**（只新增本目录的取证文件与本报告）。

---

## 一、环境读数（开跑前现读）

| 项 | 读数 |
|---|---|
| 实例 | WSL `Ubuntu-22.04`，`dsh web --port 5601 --no-open`，**pid 1619，起于 12-09 08:18:43**（晚于最新源码 `src/tools.js` 12-08 23:58 ✅） |
| token（现读） | `CIoX5WXMfts-Y8K7Ip00mupYPMZR13zHI10p1c-i9GU`（bootId `a2568cd1-49f8-4e32-b43e-d8f7f89fc302`） |
| 端口 | `127.0.0.1:5601` LISTEN ✅（Windows 侧直连，未改 `--host`） |
| **profile 软链解析后的 inode** | `37999121858125192` **== 工作树**，**≠ 主工作树** `7881299348255537` ✅ |
| dist | `node src/client.js` → 921632 字节（源哈希 `8094d0748b1bab3a`），`check-client-build` exit 0 ✅ |
| **检测模式** | `sentinel/config.json` = `{"mode":"active"}`（mtime 12-08 23:31:05，**本轮全程未变** ⇒ 队长要求的「每回合前后读模式」这轮做到了：每个回合发送前/发送后各读一次，见 §三） |

> inode 编号跨会话会变（t63 记的是 `11821949024036034/14918173767404282`），可比的是**关系**：profile 解析后 == 工作树、≠ 主工作树 ✅。

---

## 二、场景逐条（证据全是插件自己写下的东西）

| # | 场景 | 判定 | 证据（原文） |
|---|---|---|---|
| ① | 声明目标后审计开始写 | ✅ 已证 | turn6 起每个回合两行：`{"turnNo":6,"kind":"message","verdict":"handled","action":"none","mode":"active","reason":"已处理 1 条"}` + 同行 idle 行 `"verdict":"not-idle","action":"continue"` |
| ② | waiting（派活 ⇒ waiting 审计） | ❌ **未证（环境缺失）** | web profile 的 `dsh-agent-teams` 软链指向**不存在的目录**（`/mnt/c/.../plugins/dsh-agent-teams`），启动日志 `dsh: warning: 1 entry did not activate` ⇒ 网页会话里**没有派活类工具**；运行层 `pendingTasks` 恒 null ⇒ waiting 两条触发路径都不通。**未造伪证据**：本轮审计里没有 waiting 行 |
| ③ | 验收 accept 通过后下一回合 terminal/层2 | ✅ **已证（上一轮 attempt 1）** | attempt 1 的 turn3–6 逐字 `"verdict":"terminal","layer":2`、reason「不是空转｜命中第 2 层」⇒ **t84 的 F1 修复在真机上成立**（完成度按账本 accept 记录算），且终态文案**没有「空转」二字**。**本轮**我故意留了第二条未完成的验收条 ⇒ 层2 **不该**命中，实测也没命中（turn6–11 的 idle 行都是 not-idle/layer=0）⇒ 与口径一致 |
| ④ | 同一用户轮内 4 次同一失败动作 ⇒ repeat/层3 | ❌ **未证（场景没触发）** | turn8 的账本 action 记录是 `第 8 轮动了 1 种工具调用 ["goal_item:c1e6efe8"]` ⇒ **模型压根没执行我的命令**（我让它跑四次 `node -e "process.exit(9)"`），它跟着**会话里残留的上一位验证者的指令**去调了 goal_item ⇒ 场景没发生，层3 无从判定。**这一条不能算「层3 判不出」，也不能算「层3 不可达」** —— 必须在一个**真的是新会话**里重测 |
| ⑤ | 正常回一句 ⇒ 无未处理提醒 | ✅ 已证 | turn9 的 message 行 `verdict=handled / action=none`（`action` 从不是 `inject`）；6 份 snapshot 里没有【未处理的消息】 |
| ⑥ | **30 分钟去重（同一句不再提醒）** | ✅ **已证（本轮新拿到的）** | 打断轮 turn10：`{"turnNo":10,"kind":"message","verdict":"reminder","action":"inject","reason":"要提醒 1 条；已注入；这一轮被用户打断（宿主没发回合结束事件），在下一回合开始前补记"}` ⇒ **打断轮被补记、且提醒真的注入进会话**（t84 的 F3 修复生效；t63 那轮打断轮连审计都没有）。同一句**再发一次**的 turn11：message 行 `verdict=handled / action=none`，消息状态 `turn11 received remindedAtTurn=0`（而 turn10 是 `remindedAtTurn=10`）⇒ **同一句 30 分钟内没有再提醒** ✅；`sentinel/seen.json` = `{"m-1ynfjao-49":1796775674058}`（**只有一条指纹**）⇒ 去重表在真机上真的落了 |
| ⑦ | 页面无红色错误条 | ✅ 已证 | 6 份 snapshot 里 `cannot get required service / authentication required / TypeError / ReferenceError / Unhandled` **命中 0 处** |

---

## 三、模式读数（队长要求的硬前提，每个回合前后各读一次）

| 回合 | 发送前模式 | 发送后模式 |
|---|---|---|
| A 声明两条验收 | `{"mode":"active","mtime":"2026-12-08 23:31:05…"}` | 同上 |
| B 只完成第一条 | `active` / 同一 mtime | 同上 |
| C 四次同一失败动作 | `active` / 同一 mtime | 同上 |
| D 正常回一句 | `active` / 同一 mtime | 同上 |
| E 打断一轮 | `active` / 同一 mtime | 同上 |
| E2 同一句再发一次 | `active` / 同一 mtime | 同上 |

⇒ **本轮全程模式都是 active、config.json 一字没被改**（别人的 V6 切 legacy 排最后这一条成立）。

---

## 四、审计 / 消息状态 / 老账本痕迹（可读性 + 取证）

| 痕迹 | 位置 | 读数 |
|---|---|---|
| 检测审计 | `~/.dsh/storages/dsh-goal-contract/sentinel/audit.jsonl` | 我这会话 22 行（= 11 回合 × 2 行；含前一位验证者的 5 回合）；每行十字段（at/sessionId/turnNo/kind/layer/verdict/evidence/action/mode/reason） |
| 消息状态 | `…/sentinel/messages/session-1f4bcc01-….jsonl` | 23 行；`received → handled`，被打断那条是 `remindedAtTurn=10` |
| 去重表 | `…/sentinel/seen.json` | 1 条指纹 `m-1ynfjao-49` |
| 老账本（只读） | `…/ledger/session-1f4bcc01-….jsonl` | 30+ 行（declare/amend/accept/route/action/card/queue…）；**本轮只读不写** |

> 本目录已留：`audit-会话行-最后读数.jsonl`、`messages-会话行-最后读数.jsonl`、`ledger-会话行-最后读数.jsonl`、6 份 `snapshot-*.txt`、6 张 `shot-*.png`、脚本 `round-t87b-clean.mjs`。

---

## 五、★ 污染取证（这轮为什么被串 + 下一轮怎么防）

1. **网页默认打开的是「最近一个会话」**，我的脚本这轮**没有点「新建会话」**（上一轮 t63 点了，才拿到干净的 `session-73257ba8`）⇒ **我的消息全部落进了 ver-3b 的 t96 会话 `session-1f4bcc01`**（turn6–11 是我的，turn1–5 是他的）。
2. 更糟的是**模型行为也被带跑**：会话上下文里还留着上一位验证者的指令（「继续用目标契约插件：在这一轮里连续做两次 goal_item…」「t96-no-such-binary-one --version」等）⇒ **我的 turn8「连续跑四次同一条失败命令」被无视**，模型改去调了 goal_item ⇒ **④ 的场景根本没发生**。
3. 幸而 **⑥ 的场景与上下文无关**（打断 + 同一句重发），所以它拿到了**干净的真机证据**。
4. **下一轮的硬前提（写进脚本）**：① **点「新建会话」**；② **确认真的生成了新的 session** —— 开跑前先记下 `sentinel/messages/` 的 session 集合，跑完对比，**新增的才是我的**；③ 若新消息仍落进旧会话 ⇒ 立刻停，别把场景跑成别人的。

---

## 六、局限与边界（如实写）

1. 只测了 web（dsh 0.2.2-rc.2 ≠ 桌面 0.2.2-rc.5 ⇒ 读数不代表桌面端）。
2. 只测了 1 个会话、11 个回合（其中 5 回合是别人的）；**④ repeat 必须在真正的新会话里重测**。
3. ② waiting 因 `dsh-agent-teams` 缺失**不可造**（切前老问题，**未碰 profile**）。
4. 老账本只读；新状态只落在 `storages/dsh-goal-contract/sentinel/`（audit.jsonl / messages/ / seen.json）✅ 与总纲「状态隔离」一致。
5. 本轮**没有改任何源码**；实例我**没有重启**（按队长要求留给 t98），ego 空间已关（只关我自己的 `goal-contract-sentinel-t87b-web`）。
