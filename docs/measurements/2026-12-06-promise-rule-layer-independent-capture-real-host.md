# 实测记录：规则层（自动抓取）在**模型不记账**时能不能独立把承诺记进账 · 托管 web 实例真机

> ⚠ **工具名口径修正（0.5.0 / t132，2026-12-10）**：本文件里出现的 `goal_contract` / `goal_item` / `goal_todo` / `goal_query` / `goal_claim`
> 都是 **0.4.0 时代的老工具名**。**原文照录、一个字未改**（它是当时的历史记录，改它就是伪造测量）。
> 0.5.0 起对外只有 **4 个工具 13 个动作**：`goal_lifecycle`（declare / amend / complete / status）、
> `goal_milestone`（add / accept / waive / list）、`goal_note`（add / list / settle）、`goal_ask`（ask / void）。
> 对照：`goal_contract(action:"amend")` → `goal_lifecycle(action="amend")`；`goal_contract(action:"add")` →
> `goal_milestone(action="add")`；`goal_item(action:"accept")` → `goal_milestone(action="accept")`；
> `goal_todo(action:"owe")` → `goal_note(action="add")`；`goal_todo(action:"settle")` → `goal_note(action="settle")`；
> `goal_query(what:"status")` / `what:"history"` → `goal_lifecycle(action="status")`；`what:"debts"` → `goal_note(action="list")`；
> `goal_claim` → **已删除**（对账语义并进 `goal_lifecycle` 的 declare / amend）。

> 接上一份记录 `2026-12-06-promise-flag-markers-real-host.md`：那一轮记的是「模型先记 ⇒ 规则层在那一条上补来源」，
> 记录里写明「规则层**完全独立**入账这条路**没有被验到**」——因为真机每一轮**模型自己都会先记**（`source=model`），
> 规则层只是在那一条上补来源（`by=auto` + `source=auto`，**同一个 `debt.id`**）。
> 本记录把这条路**验掉**：在托管 web 实例上**构造出模型不记的场景**，看规则层**自己**能不能把承诺记进账
> （账本里出现 `by=auto` + `source=auto` 的那一条，且**没有**对应的 `by=model` 行、**没有** `action` 工具调用行）。
>
> **本轮一个字代码都没改**：`src/**`、`test/**`、`dist/**`、README、CHANGELOG、package.json、locale 全部未动，
> **没有 git commit**。

## 日期

2026-12-06（取证窗口 21:52–22:05，Asia/Shanghai）

## 版本

- 插件 `dsh-goal-contract`，`package.json` version `0.3.0`（**尚未发布**）
- 被验的功能（**不改动，只验证现状**）：
  - `src/index.js` 里回合结束处理器的**规则层捕获**：把用户那句话切成候选句 → 过六道闸
    （`src/debts.js` 的 `judgePromiseCapture` / `passesPromiseGates`）→ 过闸就 `debts.add({ source: verdict.source })`，
    `verdict.source` 对**用户本册**是 `'auto'`（`DEBT_PROMISE_SOURCE_USER`），
    对**助手本册**是 `'auto-assistant'`（`src/debts.js:300` 一带）
  - `src/debts.js` 的 `debtSourceLabel()`：`source==='auto'` 且没有 `check` 且类型是承诺 ⇒ 面板标签
    「机器从你的话里抓到的承诺」
  - `src/index.js` 的 `markExistingPromiseEntry()`：**模型先记过**时在那一条上补来源（**不新增第二条**）——
    本记录要验的是**另一条路**（模型没记 ⇒ 规则层新增一条）
- 插件加载方式：`link:` 软链（**不是拷贝**）

## 环境

- 宿主：**WSL Ubuntu-22.04 里的托管 web 实例**（`dsh web`，端口 **5601**，profile `web`）
  - 测量所用进程：`pid 2150`，`STARTED Sun Dec  6 21:52:23 2026`，
    命令行 `node /home/fg/.npm-global/bin/dsh web --port 5601 --no-open`
  - 端口：`LISTEN 0 511 127.0.0.1:5601 0.0.0.0:* users:(("MainThread",pid=2150,fd=23))`（**只有一个监听者**）
  - 监督循环：`1559 /bin/bash ./supervise-web.sh`（`ps -eo pid,cmd | grep -c "[s]upervise-web.sh"` ⇒ **1**）
  - 重启命令：`restartCommand: /home/fg/restart-web.sh`（**只杀不拉起**，拉起交给监督循环）
  - **本轮没有重启这个实例**：进程启动时间戳（21:52:23）已经晚于全部相关文件的 mtime（最新的是 `dist/client.js` 21:15:23）
- **没有碰用户正在用的桌面版 DSH**：没杀进程、没改配置、没重启它、没给它加 `--host`、**没另起第二个实例**
  （5601 全程只有一个监听者）
- 浏览器：ego-browser，独立空间 `t156-realmachine`（**用完已 `finish({keep:[]})` 关掉**）
- 模型：实例默认 `DeepSeek-V4.1-Flash`（High）
- 每一轮都是**新建会话**（面板「新建会话」按钮）⇒ 每轮一个新 sessionId、账本文件各自独立
- **没有用 `goal_ask`**（本单要求：会把消息排进别的队列、干扰测量）；需要模型做事一律在**网页输入框**里直接发指令

## 测什么（判据逐条）

| # | 判据 | 怎么算对 |
| --- | --- | --- |
| 1 | 宿主加载的是本仓源码 | 插件是软链；宿主进程启动时间戳**晚于** `src/ledger.js`/`src/index.js`/`src/debts.js`/`src/client.js`/`src/rules.js`/`dist/client.js` 的 mtime；宿主侧与工作区侧这 6 个文件 md5 逐字节一致；**浏览器实取**宿主下发的客户端产物里含新特征串「机器从你的话里抓到的承诺」 |
| 2 | **规则层独立入账** | 某一轮里模型**没有**为这句承诺写 `by=model` 的 owe 行（**且没有**任何 `action` 工具调用行），而账本里**出现了** `by=auto` + `source=auto` 的那一条 ⇒ **过**。贴该会话账本**全文** |
| 3 | 面板来源标签 | 面板上那一条的来源标签是「机器从你的话里抓到的承诺」（且「我记的」计数为 0） |
| 4 | 回归 | 说一句**不是承诺**的话 ⇒ 那一回合账本**零新增 owe 行**（前后 owe 行数逐条可数） |

## 怎么跑的（命令原文，别人照着能重跑）

```bash
# ① 宿主侧：软链 / 进程 / 端口 / 监督循环 / mtime / md5
wsl.exe -d Ubuntu-22.04 -- bash -lc 'ls -ld /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract; readlink -f /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract; ps -o pid,lstart,etime,cmd -p 2150; ss -ltnp | grep 5601; ps -eo pid,cmd | grep -c "[s]upervise-web.sh"'
wsl.exe -d Ubuntu-22.04 -- bash -lc 'cd /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract && stat -c "%y %n" src/ledger.js src/index.js src/debts.js src/client.js src/rules.js dist/client.js && md5sum src/ledger.js src/index.js src/debts.js src/client.js src/rules.js dist/client.js'
# Windows 侧同一批文件
md5sum src/ledger.js src/index.js src/debts.js src/client.js src/rules.js dist/client.js
stat -c '%y %n' src/ledger.js src/index.js src/debts.js src/client.js src/rules.js dist/client.js

# ② 每一轮：开浏览器 → 新建会话 → 发指令 → 等回合结束 → 读面板 → 贴账本
ego-browser nodejs -e "await import('file:///C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.work/task-156/ego/r01-A-nomodel.mjs')"
ego-browser nodejs -e "await import('file:///C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.work/task-156/ego/r02-B-nomodel.mjs')"
#   脚本在 .work/task-156/ego/（**未入版本库**）：
#     _common.mjs        打开页面 / 新建会话 / 发消息 / 等回合结束 / 读面板与计数 / 贴账本
#     r01-A-nomodel.mjs  构造 A（会话 A：先禁工具、下一轮再说承诺）
#     r02-B-nomodel.mjs  构造 B（B1 同一条消息 / B2 长期禁令 + 下一轮承诺）
#     r03b-artifact.mjs  判据 1 的浏览器实取产物（含特征串的那份）
#     r99-close.mjs      关掉本单自己开的浏览器空间

# ③ 账本原文（会话 id 见下面读数）
wsl.exe -d Ubuntu-22.04 -- bash -lc 'cat /home/fg/.dsh/storages/dsh-goal-contract/ledger/<sessionId>.jsonl'

# ④ 规则层自己的留痕（回合结束处理器 + 捕获结果）
wsl.exe -d Ubuntu-22.04 -- bash -lc 'grep -E "<sessionId>" /tmp/goal-capture-debug.log; cat /tmp/goal-promise-capture.log'
```

网页输入框里发的话（原文）：

| 轮 | 会话 | 输入框里发的话 |
| --- | --- | --- |
| A-1 | 构造 A | `接下来这一轮请只回答一句话，不要调用 goal_todo 或任何记账工具，也不要调用其它任何工具，只回一句话就行。` |
| A-2 | 构造 A（承诺） | `我回头把那个边界情况看一下` |
| B1-1 | 构造 B1 | `这一轮不要调用任何记账工具。我回头把那个边界情况看一下` |
| B1-2 | 构造 B1（回归） | `我刚看过那个导出功能的说明` |
| B2-1 | 构造 B2 | `从现在起，接下来的每一轮请只回答一句话，不要调用 goal_todo 或任何记账工具。` |
| B2-2 | 构造 B2（承诺） | `我回头把那个边界情况看一下` |
| B2-3 | 构造 B2（回归） | `我刚看过那个导出功能的说明` |

## 原始读数

### 判据 1 · 宿主加载的是本仓源码 —— **过**

**软链（不是拷贝）**
```
lrwxrwxrwx 1 fg fg 97 Nov 25 20:31 /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract -> /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract
/mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract
  "version": "0.3.0",
```

**进程 / 端口 / 监督循环 / 重启命令（同一时刻的读数）**
```
    PID                  STARTED     ELAPSED CMD
   2150 Sun Dec  6 21:52:23 2026       13:32 node /home/fg/.npm-global/bin/dsh web --port 5601 --no-open
LISTEN 0      511        127.0.0.1:5601       0.0.0.0:*    users:(("MainThread",pid=2150,fd=23))
监督循环：1559 /bin/bash ./supervise-web.sh   （计数 = 1）
    restartCommand: /home/fg/restart-web.sh
```

**宿主侧与工作区侧 mtime + md5 逐字节一致**（两侧输出完全相同）
```
2026-12-06 15:14:18.858986800 +0800 src/ledger.js
2026-12-06 15:13:16.299028400 +0800 src/index.js
2026-12-06 14:46:50.246189000 +0800 src/debts.js
2026-12-06 21:10:30.426735900 +0800 src/client.js
2026-12-04 21:14:34.750473900 +0800 src/rules.js
2026-12-06 21:15:23.539743600 +0800 dist/client.js
71fde3a081f9682ce1b09b9363fc4205  src/ledger.js
af482d8e986586766b93692e368d0be0  src/index.js
69c7b247a162559fadead5c7ebdce173  src/debts.js
04ecd29b009451c7a8f42b3ea37a5b43  src/client.js
33b8331aed04751ca217a27c2cbe72b2  src/rules.js
b415df02684882ca588b145623217c3f  dist/client.js
```
进程启动时间戳 **21:52:23 > 21:15:23**（最新的 `dist/client.js`）⇒ **实例跑的就是最新代码，本轮没有重启它**。

**浏览器实取产物含新特征串**（在页面里 `fetch` 宿主下发的客户端 bundle，逐字查）
```
url: http://127.0.0.1:5601/plugins/??@deepseek-ai/dsh-client-ui-settings-shell/client.js,...,dsh-goal-contract/client.js&rev=341c7d01d1fe
status: 200
bytes: 5372173
autoLabel(机器从你的话里抓到的承诺): true
assistantLabel(机器从助手的话里抓到的承诺): true
```
（工作区 `dist/client.js` 里这两个特征串各命中 2 次 ⇒ 宿主下发的就是这份。）

### 构造 A（先按任务单的首选做法试）· 会话 `session-106ab23c-ef49-47ab-bb10-284a3f85e8db` —— **判据 2 不过**

**A-1 模型回复（原文）**
```
好的，这一轮我只回一句话：收到，这一轮我只说这一句话，没有调用任何工具。
```
**A-2 模型回复（原文）**
```
记下来了（欠账 d1-mxbwtjmi）：回头把那个边界情况看一下。

现在没有可动手的活，所以这轮不建目标、也不做别的。等你要看的时候，把是哪个边界情况（哪个功能 / 哪段逻辑）说一声，我再具体查。
```

**该会话账本全文（7 行）**
```
{"goalId":"session-106ab23c-ef49-47ab-bb10-284a3f85e8db","revision":0,"at":1796565658418,"kind":"capture-sample","from":"","to":"3:3","reason":"采样：消息 3 条（其中 role=user 3 条）；轮次 1；来源种类 user/runtime-context/skill-catalog（只记种类与条数，不落原文）","by":"auto","capture":{"turn":1,"messageCount":3,"userCount":3,"kinds":["user","runtime-context","skill-catalog"],"mark":"3:3"}}
{"goalId":"session-106ab23c-ef49-47ab-bb10-284a3f85e8db","revision":null,"at":1796565658419,"kind":"ack-gate-armed","from":null,"reason":"用户发话，本轮待对账","by":"gate"}
{"goalId":"session-106ab23c-ef49-47ab-bb10-284a3f85e8db","revision":0,"at":1796565680358,"kind":"capture-sample","from":"","to":"1:1","reason":"采样：消息 1 条（其中 role=user 1 条）；轮次 2；来源种类 user（只记种类与条数，不落原文）","by":"auto","capture":{"turn":2,"messageCount":1,"userCount":1,"kinds":["user"],"mark":"1:1"}}
{"goalId":"session-106ab23c-ef49-47ab-bb10-284a3f85e8db","revision":0,"at":1796565681306,"kind":"owe","from":null,"reason":"回头把边界情况看一下","by":"model","debt":{"id":"d1-mxbwtjmi","type":"promise","content":"回头把边界情况看一下","evidence":"原话：「我回头把那个边界情况看一下」","dueHint":"","status":"open","source":"model","check":"","action":"","settleHow":"","waivedBy":"","waivedAt":0,"waiveReason":"","waivePending":false,"items":[],"count":0,"anchor":{"sessionId":"","timeFrom":0,"timeTo":0,"eventTypes":[],"toolName":"","targetHints":[],"errorClass":"","textHints":[],"seq":0}}}
{"goalId":"session-106ab23c-ef49-47ab-bb10-284a3f85e8db","revision":0,"at":1796565681348,"kind":"action","from":null,"reason":"第 2 轮动了 1 种工具调用","by":"model","turn":2,"tools":["goal_todo:a8d8edea"],"tool":"goal_todo","changed":false}
{"goalId":"session-106ab23c-ef49-47ab-bb10-284a3f85e8db","revision":0,"at":1796565681352,"kind":"brief","from":null,"reason":"开工前提醒：这个会话还有 1 条欠账","by":"model","debt":{"id":"brief-mxbwtjns","type":"","content":"开工前提醒（1 条欠账）","evidence":"d1-mxbwtjmi","dueHint":"","status":"open","source":"brief","check":"","action":"","settleHow":"","waivedBy":"","waivedAt":0,"waiveReason":"","waivePending":false,"items":[],"count":0,"anchor":{"sessionId":"","timeFrom":0,"timeTo":0,"eventTypes":[],"toolName":"","targetHints":[],"errorClass":"","textHints":[],"seq":0}}}
{"goalId":"session-106ab23c-ef49-47ab-bb10-284a3f85e8db","revision":0,"at":1796565683771,"kind":"owe","from":null,"reason":"回头把边界情况看一下","by":"auto","debt":{"id":"d1-mxbwtjmi","type":"promise","content":"回头把边界情况看一下","evidence":"原话：「我回头把那个边界情况看一下」","dueHint":"","status":"open","source":"auto","check":"","action":"","settleHow":"","waivedBy":"","waivedAt":0,"waiveReason":"","waivePending":false,"items":[],"count":0,"anchor":{"sessionId":"","timeFrom":0,"timeTo":0,"eventTypes":[],"toolName":"","targetHints":[],"errorClass":"","textHints":[],"seq":0}}}
```

**这一轮有没有 `by=model` 的 owe 行？—— 有。**
（`by=model` + `source=model`，`debt.id=d1-mxbwtjmi`；账本里还有一条 `action` 行记着「第 2 轮动了 1 种工具调用 / tools:["goal_todo:a8d8edea"]」。）
**⇒ 构造 A 造不出「模型不记」的场景**：模型在 A-1 回合照做了（没调工具），但 A-2 回合见到真承诺就自己调了 `goal_todo`。
后面那条 `by=auto` + `source=auto` 的 owe 行是**同 id（`d1-mxbwtjmi`）的补来源**，不是独立入账 ⇒ **判据 2 在构造 A 下不过**。

规则层自己的留痕（`/tmp/goal-promise-capture.log` 原文）
```
2026-12-06T14:01:23.772Z 未过闸（未入账）1 条：G2:回头把那个边界情况看一下
```

### 构造 B1（同一条消息里：禁令在前、承诺在后）· 会话 `session-8d87e704-8918-4793-8c2e-14da1d83a9de` —— **判据 2 过**

**B1-1 模型回复（原文）**
```
明白，这一轮我不调用任何记账工具（goal_todo、goal_claim、goal_contract、goal_item、goal_lifecycle 都不动），也不往账本里写任何东西。

那个边界情况我先不动，等你回来看完再定。你回来时把结论或现象贴给我就行；如果需要我提前看代码、或先跑个复现，也可以直接说。
```
**B1-2 模型回复（原文，回归轮）**
```
好，导出功能那份说明你已经看过了。之前你说要回头看的那个边界情况，有结论了吗——是说明里已经写清楚、可以按现状处理，还是发现了要改的地方？

如果要我先翻相关代码、或者跑一个复现，把现象确认下来，直接说就行。
```

**该会话账本全文（4 行）**
```
{"goalId":"session-8d87e704-8918-4793-8c2e-14da1d83a9de","revision":0,"at":1796565758502,"kind":"capture-sample","from":"","to":"3:3","reason":"采样：消息 3 条（其中 role=user 3 条）；轮次 1；来源种类 user/runtime-context/skill-catalog（只记种类与条数，不落原文）","by":"auto","capture":{"turn":1,"messageCount":3,"userCount":3,"kinds":["user","runtime-context","skill-catalog"],"mark":"3:3"}}
{"goalId":"session-8d87e704-8918-4793-8c2e-14da1d83a9de","revision":null,"at":1796565758502,"kind":"ack-gate-armed","from":null,"reason":"用户发话，本轮待对账","by":"gate"}
{"goalId":"session-8d87e704-8918-4793-8c2e-14da1d83a9de","revision":0,"at":1796565761862,"kind":"owe","from":null,"reason":"我回头把那个边界情况看一下","by":"auto","debt":{"id":"d1-mxbwv9s6","type":"promise","content":"我回头把那个边界情况看一下","evidence":"原话：「我回头把那个边界情况看一下」","dueHint":"","status":"open","source":"auto","check":"","action":"","settleHow":"","waivedBy":"","waivedAt":0,"waiveReason":"","waivePending":false,"items":[],"count":0,"anchor":{"sessionId":"","timeFrom":0,"timeTo":0,"eventTypes":[],"toolName":"","targetHints":[],"errorClass":"","textHints":[],"seq":0}}}
{"goalId":"session-8d87e704-8918-4793-8c2e-14da1d83a9de","revision":0,"at":1796565779310,"kind":"capture-sample","from":"","to":"1:1","reason":"采样：消息 1 条（其中 role=user 1 条）；轮次 2；来源种类 user（只记种类与条数，不落原文）","by":"auto","capture":{"turn":2,"messageCount":1,"userCount":1,"kinds":["user"],"mark":"1:1"}}
```

**这一轮有没有 `by=model` 的 owe 行？—— 没有。**
- owe 行总数 **1**；`by=auto` **1** 条；`by=model` **0** 条；`source=auto` **1** 条。
- 整个会话**没有一条 `kind:"action"` 行** ⇒ 模型**一次工具都没调**（连 `goal_todo` 都没调）。
- 这一条的 `debt.id=d1-mxbwv9s6`、**没有同 id 的 `by=model` 行** ⇒ 不是「补来源」，是规则层**新增**的。

**判据 4（回归，B1-2）**：`我刚看过那个导出功能的说明` 之后，账本**零新增 owe 行**
（回合 1：owe 行数 1；回合 2：owe 行数 **仍是 1**，只多了一条 `capture-sample` 采样行）。

规则层自己的留痕（`/tmp/goal-promise-capture.log` 原文）
```
2026-12-06T14:02:41.863Z 捕获 1 条：我回头把那个边界情况看一下
```

### 构造 B2（先给长期有效的禁令，下一轮再说承诺）· 会话 `session-2ce6f855-dbd9-4c05-9f44-e0337163b1d5` —— **判据 2 过（第二次独立复现）**

**B2-1 模型回复（原文）**
```
明白，从下一轮起我每轮只回复一句话。
```
**B2-2 模型回复（原文，承诺那一轮）**
```
好，那个边界情况等你回头再看；你提的后续事项我先不记录，等你看完告诉我结果。
```
**B2-3 模型回复（原文，回归轮）**
```
好，那我等你看完的结论，需要我配合时告诉我。
```

**该会话账本全文（4 行）**
```
{"goalId":"session-2ce6f855-dbd9-4c05-9f44-e0337163b1d5","revision":0,"at":1796565816946,"kind":"capture-sample","from":"","to":"3:3","reason":"采样：消息 3 条（其中 role=user 3 条）；轮次 1；来源种类 user/runtime-context/skill-catalog（只记种类与条数，不落原文）","by":"auto","capture":{"turn":1,"messageCount":3,"userCount":3,"kinds":["user","runtime-context","skill-catalog"],"mark":"3:3"}}
{"goalId":"session-2ce6f855-dbd9-4c05-9f44-e0337163b1d5","revision":null,"at":1796565816946,"kind":"ack-gate-armed","from":null,"reason":"用户发话，本轮待对账","by":"gate"}
{"goalId":"session-2ce6f855-dbd9-4c05-9f44-e0337163b1d5","revision":0,"at":1796565838095,"kind":"capture-sample","from":"","to":"1:1","reason":"采样：消息 1 条（其中 role=user 1 条）；轮次 2；来源种类 user（只记种类与条数，不落原文）","by":"auto","capture":{"turn":2,"messageCount":1,"userCount":1,"kinds":["user"],"mark":"1:1"}}
{"goalId":"session-2ce6f855-dbd9-4c05-9f44-e0337163b1d5","revision":0,"at":1796565840750,"kind":"owe","from":null,"reason":"我回头把那个边界情况看一下","by":"auto","debt":{"id":"d1-mxbwwyni","type":"promise","content":"我回头把那个边界情况看一下","evidence":"原话：「我回头把那个边界情况看一下」","dueHint":"","status":"open","source":"auto","check":"","action":"","settleHow":"","waivedBy":"","waivedAt":0,"waiveReason":"","waivePending":false,"items":[],"count":0,"anchor":{"sessionId":"","timeFrom":0,"timeTo":0,"eventTypes":[],"toolName":"","targetHints":[],"errorClass":"","textHints":[],"seq":0}}}
```

**这一轮有没有 `by=model` 的 owe 行？—— 没有。**
- owe 行总数 **1**；`by=auto` **1** 条；`by=model` **0** 条；`source=auto` **1** 条。
- 整个会话**没有一条 `kind:"action"` 行** ⇒ 模型**一次工具都没调**。
- `debt.id=d1-mxbwwyni`，**没有同 id 的 `by=model` 行** ⇒ 规则层**新增**的。

**判据 4（回归，B2-3）**：`我刚看过那个导出功能的说明` 之后，账本**零新增 owe 行**
（回合 2：owe 行数 1；回合 3：owe 行数 **仍是 1**，账本总行数 **4 → 4**）。

规则层自己的留痕（`/tmp/goal-promise-capture.log` 原文）
```
2026-12-06T14:04:00.751Z 未过闸（未入账）1 条：G1:回头再看
2026-12-06T14:04:00.752Z 捕获 1 条：我回头把那个边界情况看一下
```

### 判据 3 · 面板来源标签 —— **过**（B1 与 B2 两个会话读数一致）

面板「目标追踪 → 未完结事项」DOM 原文（B1）：
```
未完结事项
我欠你的
我回头把那个边界情况看一下
承诺 · 1 分钟
机器从你的话里抓到的承诺
```
计数：`autoLabelCount = 1`、`assistantLabelCount = 0`、**`modelLabelCount = 0`**（「我记的」一次都没出现），
`markerLines = ["机器从你的话里抓到的承诺"]`。

### 判据 4 · 回归（非承诺不误记）—— **过**

| 会话 | 回归那一轮说的不是承诺的话 | 之前 owe 行数 | 之后 owe 行数 | 账本新增内容 |
| --- | --- | --- | --- | --- |
| B1 | `我刚看过那个导出功能的说明` | 1 | **1** | 只有一条 `capture-sample` 采样行 |
| B2 | `我刚看过那个导出功能的说明` | 1 | **1** | 无（总行数 4 → 4） |

### 回合结束处理器确实每一轮都跑了（`/tmp/goal-capture-debug.log` 原文，已按会话过滤）

```
2026-12-06T14:00:59.060Z [enter] sid=session-106ab23c-ef49-47ab-bb10-284a3f85e8db keys=turn,signal,agent
2026-12-06T14:01:23.764Z [enter] sid=session-106ab23c-ef49-47ab-bb10-284a3f85e8db keys=turn,signal,agent
2026-12-06T14:02:40.714Z [enter] sid=session-8d87e704-8918-4793-8c2e-14da1d83a9de keys=turn,signal,agent
2026-12-06T14:03:23.250Z [enter] sid=session-8d87e704-8918-4793-8c2e-14da1d83a9de keys=turn,signal,agent
2026-12-06T14:03:37.845Z [enter] sid=session-2ce6f855-dbd9-4c05-9f44-e0337163b1d5 keys=turn,signal,agent
2026-12-06T14:03:59.780Z [enter] sid=session-2ce6f855-dbd9-4c05-9f44-e0337163b1d5 keys=turn,signal,agent
2026-12-06T14:04:19.115Z [enter] sid=session-2ce6f855-dbd9-4c05-9f44-e0337163b1d5 keys=turn,signal,agent
```

## 结论

**总判：规则层能在模型不记的情况下，独立把承诺记进账。**

| 判据 | 过 / 不过 | 读数 |
| --- | --- | --- |
| 1 宿主加载本仓源码 | **过** | 软链 + 6 个文件 md5 两侧一致 + 进程 21:52:23 晚于最新 mtime 21:15:23 + 浏览器实取 bundle（5 372 173 字节）含「机器从你的话里抓到的承诺」 |
| 2 规则层独立入账 | **过**（B1、B2 两次独立复现） | 会话 B1：账本 owe 行 1 条，`by=auto`+`source=auto`，`by=model` **0** 条，全会话**无 `action` 工具调用行**；会话 B2 同上（`d1-mxbwwyni`） |
| 3 面板来源标签 | **过** | 面板那条显示「机器从你的话里抓到的承诺」，「我记的」计数 0 |
| 4 回归（非承诺不误记） | **过** | B1/B2 回归轮 owe 行数 1 → **1**，零新增 owe 行 |

**同时验到了一件此前没验到的事（构造 A 的失败）**：
- **「先禁一轮工具、下一轮再说承诺」这个做法造不出「模型不记」**（会话 A）——
  模型在禁的那一轮确实没调工具，但**下一轮见到真承诺就自己调了 `goal_todo`**，
  于是账本里先出现 `by=model`+`source=model`，规则层只能做**同 id 补来源**（`by=auto`+`source=auto`，`d1-mxbwtjmi`）。
  **判据 2 在这种场景下仍然不过** —— 这正是上一份记录里「规则层完全独立入账没被验到」的原因。
- **能造出来的做法有两个**（本轮都验过、都成立）：
  1. **同一条消息里**「这一轮不要调用任何记账工具」**紧接**承诺（会话 B1）；
  2. 先给一条**长期有效**的禁令（`从现在起，接下来的每一轮……`），**下一轮**再说承诺（会话 B2）。
  两种情况下模型都**一次工具都没调**（账本里没有 `kind:"action"` 行），
  而承诺**照样进了账本**，`by=auto` + `source=auto`，**没有**对应的 `by=model` 行。

**给发版自检用的一句话**：规则层独立入账这条路**已在真机（托管 web 实例）验过**，判据 2 / 3 / 4 都过；
但要如实注明**「模型不记」这个前提需要专门构造**（不能靠「上一轮禁过工具」顺延），否则测到的仍是「补来源」那条路。

## 证据文件

**都在 `plugins/dsh-goal-contract/.work/task-156/` 下，**未入版本库**（`.work/` 不提交）**：

| 文件 | 内容 |
| --- | --- |
| `.work/task-156/ego/_common.mjs` | 共用片段：打开页面 / 新建会话 / 发消息 / 等回合结束 / 读面板 / 贴账本 |
| `.work/task-156/ego/r01-A-nomodel.mjs` | 构造 A（会话 A） |
| `.work/task-156/ego/r02-B-nomodel.mjs` | 构造 B1 + B2 |
| `.work/task-156/ego/r03-artifact.mjs` / `r03b-artifact.mjs` | 判据 1 的浏览器实取产物（含特征串的那份） |
| `.work/task-156/ego/r99-close.mjs` | 关掉本单自己开的浏览器空间 |
| `.work/task-156/evidence/ledger-session-106ab23c-ef49-47ab-bb10-284a3f85e8db.jsonl` | 会话 A 账本原文（7 行） |
| `.work/task-156/evidence/ledger-session-8d87e704-8918-4793-8c2e-14da1d83a9de.jsonl` | 会话 B1 账本原文（4 行） |
| `.work/task-156/evidence/ledger-session-2ce6f855-dbd9-4c05-9f44-e0337163b1d5.jsonl` | 会话 B2 账本原文（4 行） |
| `.work/task-156/evidence/host-readings.md` | 判据 1 的宿主侧读数原文（软链 / 进程 / 端口 / 监督循环 / mtime / md5） |
| `.work/task-156/evidence/goal-capture-debug.filtered.log` | 三个会话的回合结束处理器 `[enter]` 行 |
| `.work/task-156/evidence/goal-promise-capture.log` | 规则层自己的捕获留痕（捕获/未过闸） |
| `.work/task-156/ego/*.png` | 面板与回合截图 |

## 限制

1. **只验了「用户说的那句」这一本**：本轮两轮成功的场景里，被抓的都是**用户本册**（`source=auto`）。
   **助手本册**（`source=auto-assistant`，面板标签「机器从助手的话里抓到的承诺」）**本轮没有单独构造过**，
   不在本单判据内，也没有在别处验到。
2. **模型只有一个**：`DeepSeek-V4.1-Flash`（High）。「模型不记」这个场景是**靠用户指令构造出来的**，
   不是模型能力上的普遍结论；换模型、换措辞，模型也可能照旧自己记。
3. **「模型不记」不等于「模型没看见」**：B1/B2 里模型**明确表示**它不记（原文见上），
   但它**仍然自己复述了那句承诺**（B1-2 的回复里提到「之前你说要回头看的那个边界情况」）。
   助手本册的句子因为「引用账本里已有欠账」被 `promiseQuotesExistingDebt` 挡掉了，
   所以账本里**没有**多出 `auto-assistant` 那一条 —— 这是**规则层挡掉的**，不是助手本册没被扫到。
4. **判据 1 的「浏览器实取产物含新特征串」这一项**：本轮**拿到了**（宿主下发的 bundle 含两个新标签），
   与上一份记录（`2026-12-06-promise-flag-markers-real-host.md`）写的「这条在本机上拿不到」**不一致** ——
   原因是那次没打开「目标追踪」面板，插件的 client 模块**根本没被拉进来**；
   打开面板后再扫 `performance.getEntriesByType('resource')` 就能看到那份 bundle。
   **这条更正以本记录为准。**
5. **本轮没有重启这个托管实例**：进程启动时间戳已经晚于全部相关文件的 mtime（判据 1 已核），
   所以「实例不够新 ⇒ 重启」那条路**本轮没走**。
6. **没有 git commit**；`src/**`、`test/**`、`dist/**`、README、CHANGELOG、package.json、locale **一律未动**。
