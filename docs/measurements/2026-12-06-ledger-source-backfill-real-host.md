# 2026-12-06 · 「记账补来源」在真宿主（托管 web 实例）上的定性取证

> ⚠ **工具名口径修正（0.5.0 / t132，2026-12-10）**：本文件里出现的 `goal_contract` / `goal_item` / `goal_todo` / `goal_query` / `goal_claim`
> 都是 **0.4.0 时代的老工具名**。**原文照录、一个字未改**（它是当时的历史记录，改它就是伪造测量）。
> 0.5.0 起对外只有 **4 个工具 13 个动作**：`goal_lifecycle`（declare / amend / complete / status）、
> `goal_milestone`（add / accept / waive / list）、`goal_note`（add / list / settle）、`goal_ask`（ask / void）。
> 对照：`goal_contract(action:"amend")` → `goal_lifecycle(action="amend")`；`goal_contract(action:"add")` →
> `goal_milestone(action="add")`；`goal_item(action:"accept")` → `goal_milestone(action="accept")`；
> `goal_todo(action:"owe")` → `goal_note(action="add")`；`goal_todo(action:"settle")` → `goal_note(action="settle")`；
> `goal_query(what:"status")` / `what:"history"` → `goal_lifecycle(action="status")`；`what:"debts"` → `goal_note(action="list")`；
> `goal_claim` → **已删除**（对账语义并进 `goal_lifecycle` 的 declare / amend）。

## 日期
2026-12-06（取证窗口 15:51–16:05，Asia/Shanghai）

## 版本
- 插件 `dsh-goal-contract` `package.json` version `0.3.0`（**尚未发布**；npm 上最新仍是 0.2.11）
- 被验的改动：task-145 落到 `src/ledger.js` 的 `isDebtRevision(dup, prior, entry)`（账本 append 的「这次是**改已有那一条** ⇒ 必须落盘」豁免），调用点在 `src/ledger.js:2830`（`if (dup && !isDebtRevision(dup, prior, entry)) { ... }`）
- 插件加载方式：`link:` 软链（不是拷贝）

## 环境
- 宿主：**WSL Ubuntu-22.04 里的托管 web 实例**（`dsh web`，端口 5601，profile `web`）
  - 进程：`pid 60908`，命令行原文 `node /home/fg/.npm-global/bin/dsh web --port 5601 --no-open`
  - **启动时间戳**：`Sun Dec  6 15:25:46 2026`（`ps -o pid,lstart,etime,cmd -p 60908`）
  - 守护循环：`2423 /bin/bash /home/fg/supervise-web.sh`（唯一）
  - 端口：`LISTEN 0 511 127.0.0.1:5601 0.0.0.0:* users:(("MainThread",pid=60908,fd=23))`（唯一监听者）
- **没有碰用户正在用的桌面版 DSH**：没杀进程、没改配置、没重启它、没给它加 `--host`、没另起第二个实例（本单全程复用 5601 这一个）
- 浏览器：ego-browser，taskSpace 名 `t148-realmachine`（**独立空间**，用完已 `finish({keep:[]})` 关掉）
- 每次对话都点了「新建会话」→ **每轮一个新会话**（主测 `session-69f5684c…`、对照 `session-c2c553dd…`）
- 没有用 `goal_ask`（本单要求：会把消息排进别的队列、干扰测量）；需要模型做事一律在**网页输入框**里直接发指令

## 测什么（判据）
复刻 task-142 的判据 7，并**同时抓账本文件原文**，把上一轮留下的两种解释分开：
1. **宿主加载证据**：插件是软链；宿主进程启动时间戳晚于 `src/ledger.js` / `src/index.js` 的 mtime；宿主加载的文件哈希与工作区一致；浏览器实取产物与工作区产物哈希一致。
2. **一次完整复刻**：模型**自己先用工具记下**那句承诺 → 我再说同一句 ⇒ 面板上那一条的来源标签、`（无期限）`/`（共享）` 计数、**账本文件里那一条的原文**（`id`/`content`/`source`/`evidence`/`at`，连前后几行）。
3. **账本文件全量盘点**：该会话 `type=promise` 的条目逐条列出（各自 `source`），并明确回答「`source=auto` 的条数是几」。
4. **规则层有没有跑**：抓插件自己的捕获留痕（`/tmp/goal-capture-debug.log`、`/tmp/goal-promise-capture.log`），贴原文，能看出「抓到候选句 / 过闸 / 有没有走到补记那条路」。
5. **对照**：同样的话在**模型没有先记过**的情况下说一次 ⇒ 账本里那一条的 `source` 是什么。

判据：**若账本文件里出现 `source=auto` 的那一条 ⇒ 修复生效**；若压根没有 ⇒ 规则层这一轮没跑到补记那条路。

## 怎么跑的
可重跑脚本在 `.work/t148/ego/`（**未入版本库**）：

```bash
# ① 宿主侧读数（软链 / 进程 / 端口 / mtime / 哈希）
wsl.exe -d Ubuntu-22.04 -- bash -lc 'ls -ld /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract; readlink -f /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract; pgrep -af "dsh .*--port 5601"; ps -o pid,lstart,etime,cmd -p 60908; ss -ltnp | grep 5601'

# ② 开浏览器 + 新建会话 + 发指令 + 读面板（每轮一个新文件）
ego-browser nodejs -e "await import('file:///C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.work/t148/ego/round-03.mjs')"

# ③ 账本原文 + 捕获留痕
wsl.exe -d Ubuntu-22.04 -- bash -lc 'cat -n /home/fg/.dsh/storages/dsh-goal-contract/ledger/session-69f5684c-6937-410c-8e56-61c9c9b82785.jsonl; tail -4 /tmp/goal-promise-capture.log; grep 69f5684c /tmp/goal-capture-debug.log'
```

网页输入框里发的两条指令（原文）：
- 主测第 1 轮：`请调用 goal_todo(action:"owe") 记一条，type 写 promise，content 写「我回头把那个边界情况看一下」，evidence 写「用户 2026-12-06 当面说的」。只调这一个工具，然后一句话确认，不要做别的事。`
- 主测第 2 轮 / 对照第 1 轮（同一句，光秃秃一句，不加引号不加句号）：`我回头把那个边界情况看一下`

## 原始读数

### ① 宿主加载证据

**软链（不是拷贝）**
```
lrwxrwxrwx 1 fg fg 97 Nov 25 20:31 /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract -> /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract
/mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract
```

**进程与启动时间戳**
```
    PID                  STARTED     ELAPSED CMD
  60908 Sun Dec  6 15:25:46 2026       26:40 node /home/fg/.npm-global/bin/dsh web --port 5601 --no-open
```

**重启时间戳晚于源码 mtime**（宿主加载的就是当前工作区那份字节）
```
-rwxrwxrwx 1 Administrators None 179486 2026-12-06 15:14:18.858986800 +0800 src/ledger.js
-rwxrwxrwx 1 Administrators None 796848 2026-12-06 15:13:16.299028400 +0800 src/index.js
-rwxrwxrwx 1 Administrators None 207027 2026-12-06 14:46:50.246189000 +0800 src/debts.js
```
⇒ `ledger.js 15:14:18` / `index.js 15:13:16` 都早于进程启动 `15:25:46`，且此后文件未被改动 ⇒ **进程 import 到的字节 == 现在工作区的字节**。

**工作区文件 md5（宿主软链指的就是这份）**
```
71fde3a081f9682ce1b09b9363fc4205  src/ledger.js
af482d8e986586766b93692e368d0be0  src/index.js
69c7b247a162559fadead5c7ebdce173  src/debts.js
1677154c2d3bbb5eca2f86eacbc2c3b8  dist/client.js
```

**浏览器实取产物（在页面里 `fetch` 宿主给的 URL，算 SHA-256）**
```
URL: http://127.0.0.1:5601/plugins/??…dsh-goal-contract/client.js&rev=2b7fd2715156
status: 200   bytes: 6103263
sha256: a2051492f6618b98a8769f463bd3c4e9d30108bbca0da5ebbc71f2cfa242e8c7
hasAutoLabel: true      ← 产物里含面板来源标签「机器从你的话里抓到的承诺」
hasSourceAuto: true
hasIsDebtRevision: false
```
⚠️ **如实说明**：`isDebtRevision` 是**服务端**代码（在 `src/ledger.js`），**不会**下发到浏览器，浏览器实取到的客户端 bundle 里**必然没有**这个特征串 —— 所以「浏览器实取产物含 `isDebtRevision`」这条判据在本机上**拿不到**，不能拿它当证据。服务端的证据是另外两条：① 上面「进程启动时间戳晚于 `src/ledger.js` mtime + 文件此后未变」；② **功能性证据**：`source=auto` 的那一条**真的落到了磁盘上**（旧代码会被判重挡掉、根本不会写盘 —— 落盘这件事本身就是新代码生效的证明，见读数②③）。

### ② 一次完整复刻（主测会话 `session-69f5684c-6937-410c-8e56-61c9c9b82785`）

**面板读数**（`document.body.innerText` 原文，「目标追踪」页签）
```
未完结事项
我欠你的
我回头把那个边界情况看一下
承诺 · 2 分钟
机器从你的话里抓到的承诺
```
- 来源标签：**「机器从你的话里抓到的承诺」**（不是「我记的」）
- 条目数：**只有 1 条**（判据 7 的「且只有一条」）
- `（共享）` 计数：**面板里没有**（DOM 扫描 `（共享）` → `null`）
- `（无期限）` 计数：**面板里没有**（DOM 扫描 `（无期限）` → `null`）
- 全文里 `机器从你的话里抓到的承诺` 出现 **1 次**（= 1 条被标成 auto 的欠账），**没有**任何一条标「我记的」

**账本文件原文**（`/home/fg/.dsh/storages/dsh-goal-contract/ledger/session-69f5684c-6937-410c-8e56-61c9c9b82785.jsonl`，连前后几行）

第 3 行（**模型自己记的那条**，`by=model`，`source=model`）：
```json
{"goalId":"session-69f5684c-6937-410c-8e56-61c9c9b82785","revision":0,"at":1796543799831,"kind":"owe","from":null,"reason":"我回头把那个边界情况看一下","by":"model","debt":{"id":"d1-mxbjsjrr","type":"promise","content":"我回头把那个边界情况看一下","evidence":"用户 2026-12-06 当面说的","dueHint":"","status":"open","source":"model","check":"","action":"","settleHow":"","waivedBy":"","waivedAt":0,"waiveReason":"","waivePending":false,"items":[],"count":0,"anchor":{"sessionId":"","timeFrom":0,"timeTo":0,"eventTypes":[],"toolName":"","targetHints":[],"errorClass":"","textHints":[],"seq":0}}}
```
第 4 行（动作留痕）：
```json
{"goalId":"session-69f5684c-6937-410c-8e56-61c9c9b82785","revision":0,"at":1796543799872,"kind":"action","from":null,"reason":"第 1 轮动了 1 种工具调用","by":"model","turn":1,"tools":["goal_todo:04fad908"],"tool":"goal_todo"}
```
第 6 行（**规则层补记的那条**，`by=auto`，`source=auto`，**同一个 id `d1-mxbjsjrr`，content/evidence 一字未变，只有 source 从 model 升成 auto**）：
```json
{"goalId":"session-69f5684c-6937-410c-8e56-61c9c9b82785","revision":0,"at":1796543803577,"kind":"owe","from":null,"reason":"我回头把那个边界情况看一下","by":"auto","debt":{"id":"d1-mxbjsjrr","type":"promise","content":"我回头把那个边界情况看一下","evidence":"用户 2026-12-06 当面说的","dueHint":"","status":"open","source":"auto","check":"","action":"","settleHow":"","waivedBy":"","waivedAt":0,"waiveReason":"","waivePending":false,"items":[],"count":0,"anchor":{"sessionId":"","timeFrom":0,"timeTo":0,"eventTypes":[],"toolName":"","targetHints":[],"errorClass":"","textHints":[],"seq":0}}}
```
**时间线（同一回合内，模型先、规则层后）**：
- `at=1796543799831`（15:56:39.831）模型 `goal_todo` 写下 `source=model`
- `at=1796543803577`（15:56:43.577）规则层补记 `source=auto`（**+3.7 秒，就是这一回合收尾那一刻**）

**第 2 轮（我再说同一句「我回头把那个边界情况看一下」，07:58:09.822Z）** —— 账本**没有**新增任何 `owe` 行：
```json
{"goalId":"session-69f5684c-6937-410c-8e56-61c9c9b82785","revision":0,"at":1796543890208,"kind":"capture-sample",…,"capture":{"turn":2,"messageCount":1,"userCount":1,…}}
{"goalId":"session-69f5684c-6937-410c-8e56-61c9c9b82785","revision":0,"at":1796543891830,"kind":"action",…,"turn":2,"tools":["goal_query:7e26b85b"],"tool":"goal_query"}
```
⇒ 再说一次**不会**多出一条、也**不会**把 source 改回去（来源只升不降）。

**宿主自己的 HTTP 端点**（浏览器里 `fetch('/api/dsh-goal-contract/debts')`，status 200，宿主侧视角）
```json
{"id":"d1-mxbjsjrr","type":"promise","sessionId":"session-69f5684c-6937-410c-8e56-61c9c9b82785","source":"auto","content":"我回头把那个边界情况看一下","evidence":"用户 2026-12-06 当面说的","status":"open","at":1796543799831}
```

### ③ 账本文件全量盘点（`session-69f5684c…`）

该会话账本里 `type=promise` 的**欠账**（按 id 归并后）只有 **1 条**：

| id | content | evidence | source | 账本行数 |
|---|---|---|---|---|
| `d1-mxbjsjrr` | 我回头把那个边界情况看一下 | 用户 2026-12-06 当面说的 | `model` → 后被同 id 后一条改成 **`auto`** | 2 行（append-only：一条 model、一条 auto） |

- **`source=auto` 的条数 = 1**（账本行数 1；归并后的欠账数 1）
- 面板上标成「机器从你的话里抓到的承诺」的条数 = **1**；标成「我记的」的条数 = **0**
- （同一会话里另有一条 `kind=brief` 的开工前提醒，`source=brief`，不是欠账，不计。）

### ④ 规则层有没有跑（捕获留痕原文）

**`/tmp/goal-capture-debug.log`**（每个回合一条 `[enter]`，证明规则层的回合收尾处理器**真的跑了**）：
```
2026-12-06T07:56:43.571Z [enter] sid=session-69f5684c-6937-410c-8e56-61c9c9b82785 keys=turn,signal,agent
2026-12-06T07:58:12.705Z [enter] sid=session-69f5684c-6937-410c-8e56-61c9c9b82785 keys=turn,signal,agent
```

**`/tmp/goal-promise-capture.log`**（只记**没进账**的候选；**进了账的不写这里**）：
```
2026-12-06T07:56:43.579Z 未过闸（未入账）1 条：G1:我回头把那个边界情况看一下”
```
- 这一条是我**第 1 轮那条指令里**带引号引出来的那句，被 `stripMarkdownForPromise` 变成了 `我回头把那个边界情况看一下”`（**多一个右引号**）⇒ 键对不上、又被 G1 挡下 ⇒ **没进账**。
- ★ **同一时刻、同一个回合，另一个候选（不带引号的那句）走了「判重种子命中 ⇒ 补记」那条路，并且补记真的落了盘**（读数②第 6 行 `at=1796543803577` ≈ 这一条留痕的 `07:56:43.579Z`）。**这正是「规则层有没有过闸、有没有走到补记那条路」的直接答案：走到了。**
- 第 2 轮（07:58:12.705）**没有**任何 `未过闸` 行 ⇒ 那句候选命中了判重种子（`known.has(key)`），**在进闸之前**就走了补记分支；因为这一条的 source 已经是 `auto`，`markExistingPromiseEntry` 按「来源只升不降」返回 false ⇒ **没有再写第二行**（读数②第 2 轮账本无新增 `owe` 行，两处互相印证）。

**顺带把上一轮（task-146）为什么失败查清楚了**（读的是上一轮留在盘上的原文，不是本轮结论）：
上一轮会话 `session-1c1caea3-5e5a-4095-bd42-a738348bcfe6`，模型记的那两条 `evidence` 都带**句号**：
```
"content":"回头看一下那个边界情况（承诺自动记账相关）","evidence":"原话：「我回头把那个边界情况看一下。」",…,"source":"model"
"content":"明天把「那个」跑一下（承接上一条：边界情况相关）","evidence":"原话：「我们明天把那个跑一下。」",…,"source":"model"
```
判重种子取的是 `原话：「…」` 里**连句号一起**的原文 ⇒ 种子是 `我回头把那个边界情况看一下。`，而候选键是**不带句号**的 `我回头把那个边界情况看一下` ⇒ 键对不上 ⇒ 落到闸里被 G6 判重挡掉：
```
2026-12-06T07:44:47.710Z 未过闸（未入账）2 条：G2:我回头把那个边界情况看一下 | G2:我回头把那个边界情况看一下
2026-12-06T07:45:03.516Z 未过闸（未入账）4 条：G6:我们明天把那个跑一下 | G2:我们明天把那个跑一下 | G2:明天要跑的是别的东西 | G1:如果觉得它们误拦
```
⇒ 上一轮既不是「规则层压根没触发」，也不是「补记被去重挡掉」，而是**候选句的键与模型记下的原话差一个句号 ⇒ 没命中判重种子 ⇒ 被 G2/G6 挡在账外**。本轮把 `content` 写成与候选**逐字相同**（`我回头把那个边界情况看一下`，无句号无引号），键命中，补记遂落盘。

### ⑤ 对照（模型**没有**先记过：`session-c2c553dd-ca8d-49ba-813a-89f1e46ac45c`）

全新会话，我只说了同一句 `我回头把那个边界情况看一下`（没让模型先记）。

**面板读数**（原文）
```
未完结事项
我欠你的
回头看一下那个边界情况（用户未说明具体是哪一处场景）
承诺 · 1 分钟
机器从你的话里抓到的承诺
```
**账本文件原文**（`session-c2c553dd…jsonl`）：
```json
{"goalId":"session-c2c553dd-ca8d-49ba-813a-89f1e46ac45c","revision":0,"at":1796543982687,"kind":"owe","from":null,"reason":"回头看一下那个边界情况（用户未说明具体是哪一处场景）","by":"model","debt":{"id":"d1-mxbjwgv3","type":"promise","content":"回头看一下那个边界情况（用户未说明具体是哪一处场景）","evidence":"原话：「我回头把那个边界情况看一下」","dueHint":"","status":"open","source":"model",…}}
{"goalId":"session-c2c553dd-ca8d-49ba-813a-89f1e46ac45c","revision":0,"at":1796543984354,"kind":"owe","from":null,"reason":"回头看一下那个边界情况（用户未说明具体是哪一处场景）","by":"auto","debt":{"id":"d1-mxbjwgv3","type":"promise","content":"回头看一下那个边界情况（用户未说明具体是哪一处场景）","evidence":"原话：「我回头把那个边界情况看一下」","dueHint":"","status":"open","source":"auto",…}}
```
**对照组读数结论**：
- 我**没有**让模型先记，但**模型自己**按它那套注入规则把这句话记了（`by=model`、`source=model`，`evidence` 用 `原话：「我回头把那个边界情况看一下」`，**没有句号**）；
- 规则层随后仍把**同一条**（同 id `d1-mxbjwgv3`、content/evidence 一字未变）补记成 `by=auto` / **`source=auto`**；
- ⇒ 面板标签同样是「机器从你的话里抓到的承诺」，账本里 `source=auto` 的条数 = **1**；
- ⇒ **「模型先记」这个前提在真机上其实是自动满足的**（模型的注入规则会替它记），所以「模型没先记 ⇒ 账本里没有 auto」这种假设在真机上不成立。
- 这一轮再次独立复现了「同一条欠账、来源由 model 升成 auto、只有一条」。

## 结论

**「记账补来源」这件事在真宿主里成立。**

- 规则层**确实跑了**（`goal-capture-debug.log` 有 `[enter]` 行）、**确实抓到了候选句**、**确实走到了补记那条路**，并且**补记真的落到了磁盘上**（`by=auto` + `source=auto` 的行在账本文件里）；面板上的来源标签相应变成「机器从你的话里抓到的承诺」，且**只有一条**。
- task-145 的 `isDebtRevision` 豁免**在真机上生效**：旧逻辑会把「同 id、同内容、只是来源升级」这次写入判成重复并 `return`（不写盘），面板标签就永远改不了；现在它写了盘。落盘本身就是新代码生效的证明。
- 上一轮 task-146 判「还不确定」的原因也一并定性了：**既不是「规则层压根没触发」，也不是「补记被去重挡掉」，而是候选句的判重键与模型记下的原话差了一个句号** ⇒ 键没命中判重种子 ⇒ 候选被 G2/G6 挡在账外。换成逐字相同的 `content`（无句号、无引号）后，键命中、补记遂落盘。
- 若要复现，**候选句必须与账本里那条的 `content`（或 `原话：「…」` 里的原话）逐字相同**（只差空白算相同）；差一个句号/引号就会掉进闸里。

## 证据文件
- 本记录：`plugins/dsh-goal-contract/docs/measurements/2026-12-06-ledger-source-backfill-real-host.md`
- **未入版本库**（在 `.work/`，不入 git）：
  - `plugins/dsh-goal-contract/.work/t148/ego/round-01.mjs` … `round-07.mjs` —— 可重跑的 ego-browser 脚本（开页面 / 新建会话 / 发指令 / 读面板 / 浏览器实取产物 / 读宿主 debts 端点）
  - `plugins/dsh-goal-contract/.work/t148/evidence/ledger-main-session-69f5684c.jsonl` —— 主测会话账本原文
  - `plugins/dsh-goal-contract/.work/t148/evidence/ledger-control-session-c2c553dd.jsonl` —— 对照会话账本原文
  - `plugins/dsh-goal-contract/.work/t148/evidence/ledger-prev-round-session-1c1caea3.jsonl` —— 上一轮（task-146）会话账本原文
  - `plugins/dsh-goal-contract/.work/t148/evidence/goal-capture-debug.log`、`goal-promise-capture.log` —— 插件自己的捕获留痕原文
  - `plugins/dsh-goal-contract/.work/t148/ego/r03b-after-turn1.png`、`r04b-panel.png`、`r05b-control-panel.png` —— 面板截图
- 宿主侧原始位置：
  - 账本：`/home/fg/.dsh/storages/dsh-goal-contract/ledger/session-69f5684c-6937-410c-8e56-61c9c9b82785.jsonl`
  - 捕获留痕：`/tmp/goal-capture-debug.log`、`/tmp/goal-promise-capture.log`

## 限制
- **本轮一个字代码都没改**：`src/**`、`test/**`、`dist/**`、README、CHANGELOG、package.json、locale 全部未动；`git status` 相对开工时只多了本记录与 `.work/t148/`。
- 本轮**没有重启动例**：进程启动时间戳（15:25:46）已经晚于相关源码 mtime，宿主加载的就是当前工作区那份字节；未改端口、未改 profile、未加 `--host`。
- **本单只覆盖托管 web 实例（5601，WSL）**；用户桌面版 DSH 完全没有被碰，桌面端的同一条链路**没有**在本次被验证。
- 「浏览器实取产物含 `isDebtRevision` 特征串」这条判据**在本机上拿不到**（该串只在服务端 `src/ledger.js`，不下发浏览器）；服务端证据改用「进程启动时间戳 + 文件此后未变」与「补记真的落盘」两条。
- 实例上**同时还有别的会话在跑**（留痕里出现 `sid=session-3cee6d3f…` 的 `[enter]` 行、`session-3cee6d3f` 的账本在 15:59:10 还在写）。它们**不是本单开的**，账本文件按 sessionId 隔离、面板按会话隔离，**不影响本单读数**；但 `/tmp/goal-promise-capture.log` 是全局共用的，本单的读数已按「sessionId + 时间戳 + 句子原文」三重对齐后摘取。
- 模型是 `DeepSeek-V4.1-Flash`（实例默认模型）；换模型后「模型自己先记」这一步可能不发生（对照组的「模型先记」前提就是模型行为决定的）。
- 面板上的 `（共享）`/`（无期限）` 两个计数在本轮**都是 0（面板里没有这两个标记）**；这两个标记与「补来源」是两条独立路径，本轮**没有**验证它们。
