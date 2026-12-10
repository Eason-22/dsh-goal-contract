# 2026-12-05 · 托管 web 端：提交失败显示中文原因 + 保留已填内容（含待答浮窗其余四条用例）

> ⚠ **工具名口径修正（0.5.0 / t132，2026-12-10）**：本文件里出现的 `goal_contract` / `goal_item` / `goal_todo` / `goal_query` / `goal_claim`
> 都是 **0.4.0 时代的老工具名**。**原文照录、一个字未改**（它是当时的历史记录，改它就是伪造测量）。
> 0.5.0 起对外只有 **4 个工具 13 个动作**：`goal_lifecycle`（declare / amend / complete / status）、
> `goal_milestone`（add / accept / waive / list）、`goal_note`（add / list / settle）、`goal_ask`（ask / void）。
> 对照：`goal_contract(action:"amend")` → `goal_lifecycle(action="amend")`；`goal_contract(action:"add")` →
> `goal_milestone(action="add")`；`goal_item(action:"accept")` → `goal_milestone(action="accept")`；
> `goal_todo(action:"owe")` → `goal_note(action="add")`；`goal_todo(action:"settle")` → `goal_note(action="settle")`；
> `goal_query(what:"status")` / `what:"history"` → `goal_lifecycle(action="status")`；`what:"debts"` → `goal_note(action="list")`；
> `goal_claim` → **已删除**（对账语义并进 `goal_lifecycle` 的 declare / amend）。

> **本记录由 `.work/release-030/web/README-证据.md` 迁入**（原始单号 task-60，执行者 `web-verify`；原始文档写于 2026-12-05）。
> 迁移原因：那份证据是「提交失败显示中文原因 + 保留已填内容」这两条对外承诺（`CHANGELOG.md:77`）
> 在**整个仓库里唯一**的原始读数，而它原先在 `.work/` 下 —— `.gitignore` 忽略、不进版本库、不进 npm 包，读者拿到包查不到。
>
> **原始读数一律贴原文**：snapshot 原文逐字贴、命令输出逐字贴、表格逐字搬；
> 「看着没问题」「通过」这类说法不算读数。

## 日期

**2026-12-05**（原始实测当天）。

证据文件在该目录下的 mtime 区间为 **2026-12-05 21:32 – 21:56**（`instance-up.sh` / `instance-check.sh` 21:32 起，
最后一轮探针 `round-19-preserve.mjs` 21:54、`README-证据.md` 与 `verify-readings.mjs` 21:56 收尾）。

> 记录迁入 `docs/measurements/` 的日期是 **2026-12-06**（task-108），但**日期字段写的是原始实测当天 2026-12-05** —— 迁入不改变实测日期。

## 版本

- 插件版本：`package.json` version **`0.3.0`**（**当时尚未发布**）。
  宿主侧读数（profile 里的软链目标）原文：`"version": "0.3.0"`。
- 源码 commit：仓库 HEAD **`01984927577e8f83515459a58af5638b9358d28c`**
  （`fix: 面板投影缓存有界 + 投影盖回取数逐字段判空`，提交时间 **2026-12-05 20:53:33 +0800**）。
  ★ 实测跑在 21:32–21:56，**晚于**该提交 ⇒ 被测的是**这个 commit ＋ 当时的未提交工作区改动**。
  原始证据文档**没有记录**当时工作区的 diff 内容，**本记录也不补写**（补不了就不编）。
- 被测的客户端产物：`dist/client.js`，宿主侧与工作区 sha256 **逐字相同**：
  `063f346370db19483d57946f92d8823bf85c78c1e0001ede92a955b8e6d090fc`。
- ★ 该产物**此后已被重建**：迁入本记录时（2026-12-06）工作区 `dist/client.js` 的 sha256 是
  `232ee65d00424a138baf94add2502f08f9d677887b224e534dbb4f052e92d56e`（**与被测那次不同**）。
  ⇒ 上面那串 sha256 是**这次实测当时**的读数，不是当前值。

## 环境

- 宿主：**WSL 托管 web 实例** —— `dsh web --port 5601 --no-open`，发行版 **Ubuntu-22.04**，profile **`web`**，
  **没有加 `--host`**（直连 `127.0.0.1`，不暴露到局域网）。
- OS：WSL Ubuntu-22.04（宿主侧 Windows 11）。
- 插件加载方式：**`link:` 软链指向工作区源码**（不是 npm 安装的副本）——
  宿主侧读数原文：`/home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract -> /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract`。
- 浏览器自动化：**ego lite（Chromium）**，TaskSpace `goal-contract-030-web`（收尾已关闭本轮开的空间）。
- Windows→WSL 桥接：`netstat` 有 `127.0.0.1:5601 LISTENING`；`Invoke-WebRequest` → `status=200`。
- ★ **桌面版 DSH 未参与本次实测**。

## 测什么

本轮 5 条用例，覆盖四类（正常 / 边界 / 失败 / 回归）。**判据逐条写清**（表为原始证据文档原文）：

| # | 用例 | 类别 | 判据类型 | 结论 |
|---|---|---|---|---|
| A | 待答浮窗：已答 / 已撤销的问题不出现；点提交后那张卡**当场消失** | 正常 | 看得见 + 点得动 | ✅ 通过 |
| B | 「目标追踪」面板与输入框上方进度条的里程碑数 / 验收点数**一致** | 正常 | 看得见 | ✅ 通过 |
| C | 删掉一个里程碑后**两边同时变**（不用重开面板） | 边界（实时刷新） | 点得动 | ❌ **未通过（见 §2 C）** |
| D | `goal_ask` 挂起 → 用户回答 → 模型被唤醒接着干（回归） | 回归 | 看得见 | ✅ 通过 |
| E | **提交失败时显示中文原因并保留已填内容** | 失败 | 看得见 + 点得动 | ✅ 通过 |

四类覆盖：正常 A/B、边界 C、失败 E、回归 D。

**用例 E 的判据（本次迁入的主目标）**：

1. **看得见中文原因**：服务端拒绝（那条提问已经不在待答清单里 ⇒ 404）时，
   错误提示**就地显示在提交按钮下面**，文案是中文，不是错误码、不是英文。
2. **保留已填内容**：失败后**同一张卡**里，用户已经勾选的选项**仍勾着**、已经写进备注框的字**还在**，
   卡片**不消失**（可以改、可以重新提交）。
3. **触发路径必须是真实入口**：同一个问题在**另一个标签页**先被答掉 ⇒ 回到本标签页（客户端视图未刷新、卡还在）
   点「提交」⇒ 服务端按「那条提问已经不在待答清单里」拒绝。

> E 对应的对外承诺原文（`CHANGELOG.md:77`）：
> 「已答的卡当场从浮窗消失，不再留只读回看。**提交失败会显示中文原因并保留你已填的内容。**」

## 怎么跑的

**① 起 / 体检托管 web 实例（幂等；不动用户桌面版 DSH：不同 profile / 端口 / 状态目录）**

```bash
wsl.exe -d Ubuntu-22.04 -- bash /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.work/release-030/web/instance-up.sh
wsl.exe -d Ubuntu-22.04 -- bash /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.work/release-030/web/instance-check.sh
```

`instance-check.sh` 第 1–2 节查进程 / 端口，第 5、6 节查「profile 里是软链」与「宿主侧加载的 `dist/client.js` 哈希 vs 工作区」。

**② 逐轮跑（每轮一个新文件；**token 要现读 —— 重启就换**）**

```bash
cd /c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.work/release-030/web
ego-browser nodejs -e "await import('file:///C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.work/release-030/web/round-07-counts.mjs')"
# round-07 / 11 / 12 / 13 / 14 / 15 / 17 / 18 / 19 —— 依次是 §2 里的 B / C / A / D / E 各步
```

**用例 E 的两轮具体命令**（脚本已随本记录入库，见「证据文件」）：

```bash
ego-browser nodejs -e "await import('file:///C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.work/release-030/web/round-18-fail-two-tabs.mjs')"
ego-browser nodejs -e "await import('file:///C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.work/release-030/web/round-19-preserve.mjs')"
```

- `round-18-fail-two-tabs.mjs` 头部注释原文：
  「// Round 18 —— 用例④：提交失败时显示中文原因 + 保留已填内容。
  // 手法：p1 里填好那张卡 → 另开 p2（同一场会话）把同一条问题答掉（服务端已不在待答清单）
  //      → 回到 p1（视图未刷新、卡还在）点提交 → 服务端 404 → 应当显示中文原因、已填内容还在。」
- `round-19-preserve.mjs` 头部注释原文：
  「// Round 19 —— 用例④的另一半：提交失败后**已填内容要保留**（选项仍勾着、备注字还在）。
  // 读法不靠 data-probe（React 重渲染会抹掉），改成每次都从「提交」按钮往上找那张卡。」

**③ 收尾：关掉本轮自己开的浏览器空间**

```bash
ego-browser nodejs -e "await import('file:///C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.work/release-030/web/round-99-cleanup.mjs')"
```

**④ 机器可查：一条命令验完所有断言（只读快照原文，不联网、不碰浏览器）**

```bash
node docs/measurements/2026-12-05-web-pending-submit-failure-and-preserved-input/verify-readings.mjs
```

## 原始读数

### 0. 前置：实例加载的确实是 0.3.0（宿主侧证据，不是读代码）

| 读数 | 值 | 出处 |
|---|---|---|
| profile 里的插件 | `lrwxrwxrwx … /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract -> /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract` | `instance-check.sh` 第 5 节 |
| 软链目标的 `package.json` | `"version": "0.3.0"` | 同上 |
| 宿主侧 `dist/client.js` sha256 | `063f346370db19483d57946f92d8823bf85c78c1e0001ede92a955b8e6d090fc` | 同上 |
| 工作区 `dist/client.js` sha256 | `063f346370db19483d57946f92d8823bf85c78c1e0001ede92a955b8e6d090fc`（**逐字相同**） | 同上 |
| 插件激活 | `[dsh-goal-contract][PROJ-PROBE] event="register" outcome="resolved"` | `/home/fg/dsh-web-supervisor.log` |
| 进程 / 端口 | supervisor=1，`dsh web`=1（pid 1964），`LISTEN 127.0.0.1:5601` | `instance-check.sh` 第 1–2 节 |
| Windows→WSL 桥接 | `netstat` 有 `127.0.0.1:5601 LISTENING`；`Invoke-WebRequest` → `status=200` | 直连可达 |

复跑：

```bash
wsl.exe -d Ubuntu-22.04 -- bash /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.work/release-030/web/instance-check.sh
```

> 注：托管实例里的 agent 自己在正文中说「本机装的是 0.2.2-rc.2」——那是**它自己工作目录**里的版本，
> 与 web profile 里加载的插件无关（它查的是 `/home/fg` 下的工作区，不是 `node_modules` 里的软链）。
> 宿主侧证据以上表为准。

### A ✅ 待答浮窗：已答 / 已撤销的不出现；提交后当场消失

**触发（真实入口）**：web 会话输入框发指令 → agent 自己调 `goal_ask` 挂起问题
（正文回执原文：`goal_ask · {"questions": [{"id": "plan-choice", "question": "这次演练用哪个方案？", …}]}`、
`goal_ask · {"questions": [{"id": "time-slot", "question": "演练安排在哪个时段？", …}]}`、
`goal_ask · {"questions": [{"id": "scope-confirm", "question": "第三个问题：请确认演练范围？", …}]}`）。

**看得见**：输入框上方出现入口按钮 `button "还有 1 个问题"`（snapshot 命中原文：`button [ref=229, loc=role:button[name="还有 1 个问题"]]` / `text "还有 1 个问题"`）。

**点得动**：点入口 → 浮窗渲染出答题卡（问题原文一字不改 + 选项 + 备注框 + 提交按钮）：

```
text "这次演练用哪个方案？"
text "用 A 方案"
text "用 B 方案"
button "提交"
```

勾选项 → `radioChecked [true, false]`；写备注 → `notes ["备注：先按 A 方案走"]`。

**点完提交那张卡当场消失**（同一页前后读数对比）：

| 读数 | 提交前 | 提交后（2.5 秒内） |
|---|---|---|
| 浮窗里是否还有「这次演练用哪个方案？」 | `true` | **`false`** |
| 浮窗里「提交」按钮数 | 1 | **0** |
| 浮窗里单选框数 | 2 | **0** |
| 入口按钮 | 「还有 1 个问题」 | **消失（整条不在页面里）** |

**已答 / 已撤销的不出现**：答完并让 agent `goal_ask(voidCallIds)` 作废后刷新页面，入口读数
`还有 2 个问题` →（再答一条）→ **`还有 1 个问题`**；已答的两条（`plan-choice`、`time-slot`）
与已作废的一条（`scope-confirm`，回执原文「已作废 1 条挂起的问题（调用 id：call_00_B6MCI2gsjoJRx1UmybuG9880）」）
都不在浮窗里；剩下的唯一一张卡是 agent 自己新挂的那条（`version-gap`）。

### B ✅ 面板与进度条同源（数字一致）

同一时刻两处读数（都在 web 页面里读，不是读代码）：

| 读数 | 声明 2 条 / 5 个里程碑后 | 删掉 1 个里程碑后（刷新） |
|---|---|---|
| 输入框上方进度条（`[data-role="milestone-progress"]` 的 `aria-label`） | `0/2 项 · 0/5 点` | `0/2 项 · 0/4 点` |
| 「目标追踪」面板树底 `已完成 N/M` | `已完成 0/2` | `已完成 0/2` |
| 「目标追踪」面板树底 `K/L 点` | `0/5 点` | `0/4 点` |
| 面板里程碑条数（树里的「验收点」勾选框） | 5 | 4 |

snapshot 命中原文（同一帧里两处）：

```
progressindicator "0/2 项 · 0/4 点"
text "0/2 项 · 0/4 点"
  text "已完成 0/2"
  text "0/4 点"
```

⇒ 里程碑数（4）、验收点数（2）两处**逐字相同**，同源成立。

### C ❌ 删掉一个里程碑后「不用重开面板就两边同时变」——**未通过**

**触发（真实入口）**：web 会话里让 agent 真调 `goal_contract(action="amend")` 删掉里程碑 m3。
服务端确实改成功（正文回执原文）：

```
目标契约已修订（revision 2，改动：acceptance）。
第 1 条「浮窗只留未答问题」现有 m1「已答的问题不出现」、m2「已撤销的问题不出现」，m3「提交后当场消失」已删除；
第 2 条「面板与进度条同源」的 m1、m2 原样保留。
```

**实际（面板一直开着，没关过没重开过）**：

- amend 完成 6 分钟后面板与进度条**仍是旧数**：`进度条 0/2 项 · 0/5 点`、面板 `已完成 0/2` + `0/5 点`、树里仍 5 个里程碑；
- `waitForFunction(/修订\s*2\s*次/)` 等了 **300 秒超时**；
- **刷新页面后**才变成 `0/2 项 · 0/4 点` / `已完成 0/2` / `0/4 点`、4 个里程碑、台账「修订 2 次」。

**结论**：**「同源」成立（两处数字一致），但「不用重开面板就同时变」在 web 端不成立**——
客户端这一轮没有拿到契约修订的刷新，数字要整页刷新才更新。CHANGELOG 0.3.0 里承诺的
「删掉一个里程碑 → 面板和进度条一起变，不用重开面板」，**web 端实测没达到**。

> 同一现象在「待答问题」入口上也看得见：入口的计数同样是刷新后才变（`还有 2 个问题` 是在刷新后才读到的）。

> ★ **这条结论只对 2026-12-05 当天成立。** 该缺陷后来被修掉，并在 **2026-12-06** 复测通过 ——
> 见同目录 `docs/measurements/2026-12-06-panel-live-update-and-pending-entry.md`（用例①：
> 面板未重开、页面未刷新时，`0/2 项 · 0/4 点` → `0/2 项 · 0/3 点`，
> 且 `performance.getEntriesByType('navigation').length = 1` 证明不是刷新出来的）。
> 本记录保留 2026-12-05 的**原始读数**，不追改。

### D ✅ 回归：`goal_ask` 挂起 → 用户回答 → 模型被唤醒接着干

**触发**：浮窗里勾「用 A 方案」+ 备注「先按 A 方案走」→ 点「提交」（真实点击）。

**看得见**（web 会话正文，答复送达后的**新一轮**模型输出，原文摘录）：

```
The user answered plan-choice: "用 A 方案" with note "先按 A 方案走". The second question (time slot) is unanswered — don't ask again.
1. 你答的「先按 A 方案走」已经落进契约文档
```

第二条答复同样送达并被模型处理：

```
The user answered time-slot: 上午, with note "先只跑浮窗用例". That's a scope decision: only run the floating-window case.
```

⇒ 答案**送到了模型、模型被唤醒并接着干**（它把答案写进了目标执行文档、回执 revision 3）。

### E ✅ 失败路径：中文原因 + 保留已填内容

**触发**：同一个问题在**另一个标签页**（p2）先被答掉 → 回到 p1（客户端视图未刷新、卡还在）→ 点「提交」。
服务端按「那条提问已经不在待答清单里」拒绝（404）。

**看得见**（snapshot 命中原文，错误就贴在提交按钮下面）：

```
button [ref=519, loc=role:button[name="提交"]]
  text "提交"
  text "这个问题已经不在待答清单里"
```

★ 上面的 `button` / `text` 两行是原始证据文档给的摘录；**完整上下文**（同一份 snapshot 原文，
`snapshot-18-提交失败中文原因.txt` 第 1024–1029 行**逐字**）：

```
                textbox [ref=518, loc=css:textarea[placeholder="备注（可选）：再补充一句"]]
                  text "备注：这一条是留着看失败提示的"
              button [ref=519, loc=role:button[name="提交"]]
                text "提交"
              alert
                text "这个问题已经不在待答清单里"
```

⇒ 错误提示是 `alert` 节点，**就贴在提交按钮下面**；中文文案 **「这个问题已经不在待答清单里」**；
**同一帧里备注框的字还在**（`备注：这一条是留着看失败提示的`）。

**保留已填内容**（失败后立刻读同一张卡）：

| 读数 | 失败前 | 失败后 |
|---|---|---|
| 单选框勾选态 | `[true, false, false]` | **`[true, false, false]`（还勾着）** |
| 备注框内容 | `备注：这一条是留着看失败提示的` | **`备注：这一条是留着看失败提示的`（还在）** |
| 卡片是否还在 | 在 | 在（可改可重提交） |

★ **上面这张表是原始证据文档里的读数**（来自 `round-19-preserve.mjs` 失败后那次 `cardOf()` 读取）。
其中：
- **备注框内容**这一行，在落盘的 snapshot 原文里**可独立核对**（`snapshot-19-提交失败后内容保留.txt`
  第 1024–1029 行同上面那段，`verify-readings.mjs` 的 **E1** 断言就是查这两行）；
- **单选框勾选态 `[true, false, false]`** 那一行**只在当时打印到会话控制台、没有落盘** ——
  ego lite 的 snapshot 格式**不标 `checked`**（实测：快照里只有 `radio [ref=515]` 这样的节点，没有勾选标记）。
  ⇒ 这一格的落盘证据是**截图**（`shot-19-提交失败后内容保留.png`，见「证据文件」），
  数字本身**只有原始汇报里那一份**。

### 副作用读数（旧值 → 新值）

| 动作（真实入口） | 旧值 | 新值 | 读法 |
|---|---|---|---|
| agent 调 `goal_lifecycle(declare)` | 面板无目标；入口按钮「未创建目标」 | 面板 `当前目标：web 端 0.3.0 验收演练`、`已完成 0/2` + `0/5 点`；进度条 `0/2 项 · 0/5 点` | DOM 读数 + snapshot |
| agent 调 `goal_contract(amend)` 删 1 个里程碑（服务端） | revision 1 / 5 个里程碑 | revision 2 / 4 个里程碑（**刷新后**才显示） | 台账「修订 2 次」+ 树里 4 个验收点 |
| 用户在浮窗里提交答案 | 浮窗 1 张卡、入口「还有 1 个问题」 | 浮窗 0 张卡、入口消失 | 同一页前后读数 |
| 答完 + 作废后再刷新 | 入口「还有 2 个问题」 | 入口「还有 1 个问题」（只剩 agent 自己新挂的那条） | 入口按钮文本 |
| 另一个标签页答掉同一条后，本标签页提交 | 卡片可提交 | 卡片保留 + 中文错误「这个问题已经不在待答清单里」 | snapshot 原文 |

### 机器可查：一条命令验完所有断言

原始证据文档里的实测输出（exit=0）：

```
PASS  A1  待答入口按钮存在（看得见）
PASS  A2  浮窗里那张卡有「提交」按钮（点得动）
PASS  A3  点提交后：那张卡与入口当场消失（同一页前后）
PASS  B1  面板与进度条同源（同一帧两处一致）
PASS  B2  删一个里程碑（刷新后）两处一起变
PASS  C1  【已知缺陷】amend 后不刷新面板，两处仍是旧数 0/5
PASS  D1  答复送达模型、模型被唤醒接着干（回归）
PASS  E1  提交失败：中文原因 + 已填内容保留
8/8 条断言通过（其中 C1 断言的是「缺陷仍存在」）
```

> C1 是**故意**断言「缺陷还在」。
> ★ **实测更正（2026-12-06 迁入时核对）**：那个缺陷**后来确实被修掉了**（见 §2 C 后的说明），
> **但 C1 现在仍然 PASS** —— 因为这条断言查的是**静态快照原文**（`snapshot-09-amend后状态.txt` 里
> 仍保存着 2026-12-05 当天的旧读数 `0/5 点`），它**不重跑浏览器、不看现在的行为**。
> ⇒ 「缺陷已修」这件事**不能**靠 C1 的退出码发现，只能靠 2026-12-06 那份记录；
> 这条命令在本记录目录里恒为 8/8 PASS，**不构成「现在行为仍然如此」的证据**。

**本记录迁入 `docs/measurements/` 之后，在新位置重跑同一条命令的输出（2026-12-06，exit=0）**：

```
PASS  A1  待答入口按钮存在（看得见）   [snapshot-12-待答入口.txt]
PASS  A2  浮窗里那张卡有「提交」按钮（点得动）   [snapshot-13-待答浮窗.txt]
PASS  A3  点提交后：那张卡与入口当场消失（同一页前后）   [snapshot-14-提交后.txt]
PASS  B1  面板与进度条同源（同一帧两处一致）   [snapshot-07-两处读数一致.txt]
PASS  B2  删一个里程碑（刷新后）两处一起变   [snapshot-11-刷新后读数.txt]
PASS  C1  【已知缺陷】amend 后不刷新面板，两处仍是旧数 0/5   [snapshot-09-amend后状态.txt]
PASS  D1  答复送达模型、模型被唤醒接着干（回归）   [snapshot-15-答复送达模型.txt]
PASS  E1  提交失败：中文原因 + 已填内容保留   [snapshot-19-提交失败后内容保留.txt]

8/8 条断言通过（其中 C1 断言的是「缺陷仍存在」）
```

⇒ 迁入后这份证据**自洽可查**：命令、快照原文、断言脚本全在本记录目录下，
不再依赖 `.work/`（`.work/` 未入版本库）。

## 结论

**web 端：用例 5 条，4 条通过、1 条未通过（正常 A/B 2 条过、边界 C 1 条不过、失败 E 1 条过、回归 D 1 条过）**
**本版动作的副作用读数：面板/进度条 `0/2 项 · 0/5 点` →（删 1 个里程碑后刷新）`0/2 项 · 0/4 点`；浮窗卡片 1 张 → 提交后 0 张；入口「还有 2 个问题」→「还有 1 个问题」**
**页面重新可用**：实例全程可用（`dsh web` 进程 1 个、5601 监听、`status=200`），收尾已关闭本轮开的浏览器空间（`closedManagedLabels: ['p1']`，未碰任何非本轮标签页）。
**证据**：截图（`shot-*.png`）+ snapshot 原文（`snapshot-*.txt`）+ 读数（本节）+ 可重跑脚本（`round-*.mjs`）

**发版门结论**：0.3.0 的两项用户可见改动里，
- 「待答浮窗只留没答的 / 提交后当场消失」——**web 端通过**；
- 「面板与进度条同源」——**同源部分通过，但『不用重开面板就同时变』在 web 端不通过**（需整页刷新才更新数字）。
  按「全绿才算过」的口径，**web 端不能判全绿**；这一条要么在插件里补「契约修订后客户端刷新」、
  要么在发版说明里写明 web 端需刷新。

**逐条落到本次迁入的目标上（用例 E）**：

- **「提交失败会显示中文原因」——通过（web 端，0.3.0）**。
  原文：页面 `alert` 节点里是中文「这个问题已经不在待答清单里」，就贴在提交按钮下面。
- **「保留你已填的内容」——通过（web 端，0.3.0）**。
  原文：失败后同一张卡里，单选框仍勾着（`[true, false, false]`）、备注框的字仍是
  「备注：这一条是留着看失败提示的」、卡片还在（可改可重提交）。
- **触发路径是真实入口**：服务端真的返回了拒绝（那条提问已经不在待答清单里 ⇒ 404），
  不是脚本注入的假错误。
- **机器可查**：E1 断言（`text "这个问题已经不在待答清单里"` + `text "备注：这一条是留着看失败提示的"`）
  在本记录目录里跑得通。

## 证据文件

**★ 本记录目录（已入版本库；相对本文件所在目录）**：
`docs/measurements/2026-12-05-web-pending-submit-failure-and-preserved-input/`

| 文件 | 是什么 | 入库情况 |
|---|---|---|
| `verify-readings.mjs` | 一条命令验完 8 条断言的机器检查（只读快照原文） | **已拷入**（与 `.work` 原件 sha256 逐字相同） |
| `snapshot-18-提交失败中文原因.txt` | 用例 E「中文原因」页面的可访问性快照原文 | **已拷入** |
| `snapshot-19-提交失败后内容保留.txt` | 用例 E「已填内容保留」页面的可访问性快照原文（E1 断言读的就是它） | **已拷入** |
| `shot-18-提交失败中文原因.png` | 用例 E 失败态截图（929×936，105082 字节） | **已拷入** |
| `shot-19-提交失败后内容保留.png` | 用例 E 失败后已填内容仍在的截图（929×936，105093 字节） | **已拷入** |
| `shot-18-p1提交前.png` | p1 提交前（对照） | **已拷入** |
| `shot-18-p2已作答.png` | p2 已作答（制造服务端拒绝的那一步） | **已拷入** |
| `shot-19-提交前.png` | 提交前（对照） | **已拷入** |
| `snapshot-07-两处读数一致.txt` | 用例 B 同一帧两处读数 | **已拷入** |
| `snapshot-09-amend后状态.txt` | 用例 C amend 后仍是旧数 | **已拷入** |
| `snapshot-11-刷新后读数.txt` | 用例 C 刷新后两处一起变 | **已拷入** |
| `snapshot-12-待答入口.txt` | 用例 A 入口按钮存在 | **已拷入** |
| `snapshot-13-待答浮窗.txt` | 用例 A 浮窗里有「提交」按钮 | **已拷入** |
| `snapshot-14-提交后.txt` | 用例 A 提交后卡与入口当场消失 | **已拷入** |
| `snapshot-15-答复送达模型.txt` | 用例 D 答复送达模型 | **已拷入** |
| `round-17-fail-submit.mjs` | 失败路径的认卡 / 填 / 撤销探针 | **已拷入** |
| `round-18-fail-two-tabs.mjs` | 两标签页制造服务端拒绝（用例 E 触发） | **已拷入** |
| `round-19-preserve.mjs` | 失败后读回已填内容（用例 E 后半段） | **已拷入** |
| `instance-up.sh` | 拉起托管 web 实例 | **已拷入** |
| `instance-check.sh` | 实例体检（版本 / 进程 / 端口 / 产物哈希） | **已拷入** |

**拷贝方式与核对**：以上 21 个文件**逐字节拷贝**（`cp -p`），并逐个比对源与目标的 sha256 —— **21/21 全部相同**（不一致数 = 0）。
例：`verify-readings.mjs` 源与目标同为 `7c1799a2f8a5205fed018ea3501e071ef787ff4bc97f9ff8977172531179d379`；
`snapshot-19-提交失败后内容保留.txt` 同为 `c538390d5635746bf6375a00fdb3e65567d108246ce12fa3fbf7dac7ad2099dd`。
**原位置仍在**（`.work/release-030/web/`，未删、未改），原件与拷贝件是同一份内容。

**★ 未入版本库（仍只在 `.work/` 下）**：

| 文件 | 为什么没进 |
|---|---|
| `.work/release-030/web/README-证据.md` | **本记录的来源文档**；内容已全部搬进本文件（含逐字读数），原件保留在 `.work/` 未动 |
| `.work/release-030/web/snapshot-01-首屏.txt`、`snapshot-02b-新建会话后.txt`、`snapshot-05-发送后状态.txt`、`snapshot-06-面板读数.txt`、`snapshot-10-对话正文.txt`、`snapshot-17-提交失败中文原因.txt` | 本轮其余轮次的快照原文，**不是本记录五条用例的判据来源**；未拷入（判据读数已全部引在本文件里） |
| `.work/release-030/web/shot-01-首屏.png`、`shot-02b-新建会话后.png`、`shot-05-发送后状态.png`、`shot-06-面板读数.png`、`shot-07-两处读数一致.png`、`shot-09-amend后状态.png`、`shot-10-对话正文.png`、`shot-11-刷新后读数.png`、`shot-12-待答入口.png`、`shot-13-待答浮窗.png`、`shot-14-提交前.png`、`shot-14-提交后.png`、`shot-15-Q3已填.png`、`shot-15-撤销后未刷新.png`、`shot-15-答复送达模型.png`、`shot-16-刷新后.png`、`shot-17-刷新后.png`、`shot-17-提交前.png`、`shot-17-提交失败中文原因.png`、`shot-17-撤销后未刷新.png` | 同上：本轮其余轮次的截图；**用例 E 的 5 张已拷入**（E 之外的这批截图未拷入） |
| `.work/release-030/web/round-01.mjs` … `round-16-fail-submit.mjs`（01–16、99 段） | 本轮其余轮次的探针脚本；**用例 E 的 3 个已拷入** |
| `.work/release-030/web/ego-browser-skill.txt` | ego-browser skill 文档的本地副本（与本插件无关） |

> `.work/` 整目录被 `.gitignore` 忽略（`.gitignore:8`），**不入版本库、不进 npm 包** —— 这正是本单要修的那条硬伤：
> 唯一支撑「失败显示中文原因 + 保留已填内容」的读数曾躺在那里，读者拿到包查不到。

**★ 读者去哪查**：
- **克隆仓库的读者**：`docs/measurements/2026-12-05-web-pending-submit-failure-and-preserved-input.md`
  + 同目录附件（上面的相对路径），跑 `node docs/measurements/2026-12-05-web-pending-submit-failure-and-preserved-input/verify-readings.mjs` 即可自核。
- **只装 npm 包的读者**：`package.json` 的 `files` 字段当前**只列** `src` / `dist` / `locale/*.json` / `icon.svg` /
  `cordis.patch.yml` / `README.md` / `README.en.md` / `ORIGIN.md` / `CHANGELOG.md` —— **不含 `docs`**。
  实测（`npm pack --dry-run`，2026-12-06）：tarball 共 **41** 个文件，`grep -i "docs|measurements"` **零命中**。
  ⇒ **这份记录随仓库走、不随 npm 包走**；「npm 包里的读者也能查到实测记录」这件事**还没有解决**（本单不许改 `package.json`，故只如实记下）。

## 限制

- **只覆盖托管 web 端**（WSL `dsh web`）；**桌面版 DSH 未参与本次实测**。
- **只测了「提交失败」这一种失败**（服务端按「那条提问已经不在待答清单里」拒绝 ⇒ 404）。
  网络中断、超时、5xx、鉴权失败等其它失败原因**没有测**。
- **「保留已填内容」里「单选框仍勾着」这一格只有一份读数**：来自当时打印到会话控制台的
  `radioChecked` 值，**没有落盘成文本**（ego lite 的 snapshot 不标 `checked`）；
  落盘的证据是截图 + 备注框那行文本断言。**别把 `[true, false, false]` 当成可复算的数字**。
- **用例 C 的结论只对 2026-12-05 当天成立**：那天「不用重开面板就同时变」在 web 端**没达到**；
  该缺陷后来修掉并于 2026-12-06 复测通过（见 `docs/measurements/2026-12-06-panel-live-update-and-pending-entry.md`）。
  本记录保留当天原始读数，不追改。
  ★ **`verify-readings.mjs` 的 C1 现在仍然是 PASS**（它查的是静态快照原文，不重跑浏览器）⇒
  **这条命令恒为 8/8 PASS，不能拿它的退出码判断「现在的行为」**；「缺陷已修」只能查 2026-12-06 那份记录。
- **失败路径的读数依赖「两个标签页」这个手法**（p2 先答掉、p1 后提交）。**单标签页**下如何制造同样的服务端拒绝，
  本轮**没有测**。
- **第 ④ 步的机器检查只覆盖快照原文里的字符串**（`must` / `mustNot` 逐条 `includes`），
  **不做** DOM 状态比对、不重跑浏览器、不联网 ⇒ 它能证明「这份快照原文里确实有那句话」，
  **不能**证明「当时页面真的长那样」以外的任何事。
- **本记录只覆盖 2026-12-05 那一轮**（5 条用例）；本轮其余轮次的快照 / 截图 / 探针脚本**未入库**（见「证据文件」）。
- ★ **本记录与 npm 包的关系**：`package.json` 的 `files` 未含 `docs` ⇒ **只装 npm 包的读者查不到这份记录**
  （实测见「证据文件」末段）。本单不许改 `package.json`，因此这一条**只如实记下、未解决**。
