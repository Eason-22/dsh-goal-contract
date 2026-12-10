# 2026-12-06 · 记账的「（无期限）」与「（共享）」两个标记在真宿主（托管 web 实例）上的取证

> ⚠ **工具名口径修正（0.5.0 / t132，2026-12-10）**：本文件里出现的 `goal_contract` / `goal_item` / `goal_todo` / `goal_query` / `goal_claim`
> 都是 **0.4.0 时代的老工具名**。**原文照录、一个字未改**（它是当时的历史记录，改它就是伪造测量）。
> 0.5.0 起对外只有 **4 个工具 13 个动作**：`goal_lifecycle`（declare / amend / complete / status）、
> `goal_milestone`（add / accept / waive / list）、`goal_note`（add / list / settle）、`goal_ask`（ask / void）。
> 对照：`goal_contract(action:"amend")` → `goal_lifecycle(action="amend")`；`goal_contract(action:"add")` →
> `goal_milestone(action="add")`；`goal_item(action:"accept")` → `goal_milestone(action="accept")`；
> `goal_todo(action:"owe")` → `goal_note(action="add")`；`goal_todo(action:"settle")` → `goal_note(action="settle")`；
> `goal_query(what:"status")` / `what:"history"` → `goal_lifecycle(action="status")`；`what:"debts"` → `goal_note(action="list")`；
> `goal_claim` → **已删除**（对账语义并进 `goal_lifecycle` 的 declare / amend）。

> 接上一份记录 `2026-12-06-ledger-source-backfill-real-host.md`：那一轮验的是「补来源」，
> 记录里写明「`（共享）`/`（无期限）` 两个计数在本轮**都是 0**」——这两条路径**没有被验到**。
> 本记录把它们验掉。**本轮一个字代码都没改**（`src/**`、`test/**`、`dist/**`、README、CHANGELOG、package.json、locale 全部未动）。

## 日期

2026-12-06（取证窗口 21:21–21:47，Asia/Shanghai）

## 版本

- 插件 `dsh-goal-contract`，`package.json` version `0.3.0`（**尚未发布**）
- 被验的功能（**不改动，只验证现状**）：
  - `src/debts.js` 的 `promiseSubjectFlags`（复数第一人称 ⇒ `shared`）、`promiseDeadlineFlags`（只有动作、没有时间点 ⇒ `noDeadline`）、`promiseFlagMarkers`（标记文字化，顺序固定：共享 → 无期限）、`promiseContentWithFlags`（把标记补到已有那一条的 content 末尾）
  - `src/index.js:12272` 起的 `markExistingPromiseEntry`（模型先记过 ⇒ 在**已有那一条**上补标记 + 把来源升成 `auto`，**不新增第二条**）；`src/index.js:12375` 的 `marked = readable + verdict.flagMarkers`（规则层自己记的那一条，标记直接加在 content 末尾）
- 插件加载方式：`link:` 软链（**不是拷贝**）

## 环境

- 宿主：**WSL Ubuntu-22.04 里的托管 web 实例**（`dsh web`，端口 **5601**，profile `web`）
  - 测量所用进程：`pid 416357`，`STARTED Sun Dec  6 21:21:48 2026`，命令行 `node /home/fg/.npm-global/bin/dsh web --port 5601 --no-open`
  - 端口：`LISTEN 0 511 127.0.0.1:5601 0.0.0.0:* users:(("MainThread",pid=416357,fd=23))`
  - 守护循环：`2423 /bin/bash /home/fg/supervise-web.sh`（**唯一**）；重启命令 `restartCommand: /home/fg/restart-web.sh`（**只杀不拉起**，拉起交给守护循环）
- **没有碰用户正在用的桌面版 DSH**：没杀进程、没改配置、没重启它、没给它加 `--host`、没另起第二个实例
- 浏览器：ego-browser，独立空间 `t152-realmachine`（**用完已 `finish({keep:[]})` 关掉**）
- 模型：实例默认 `DeepSeek-V4.1-Flash`（High）
- 每一轮都是**新建会话**（面板「新建会话」按钮）⇒ 每轮一个新 sessionId、账本文件各自独立
- **没有用 `goal_ask`**（本单要求：会把消息排进别的队列、干扰测量）；需要模型做事一律在**网页输入框**里直接发指令

## 测什么（判据逐条）

| # | 判据 | 怎么算对 |
| --- | --- | --- |
| 1 | 宿主加载的是本仓源码 | 插件是软链；宿主进程启动时间戳**晚于** `src/ledger.js`/`src/index.js`/`src/debts.js`/`src/client.js`/`dist/client.js` 的 mtime；宿主侧与工作区侧这 5 个文件 md5 逐字节一致 |
| 2 | **`（无期限）` 标记** | 说一句**没有期限**的承诺（句子里不出现「明天/回头/下周」这类期限词）⇒ 面板那一条带 `（无期限）`，且面板里 `（无期限）` 计数 ≥ 1；贴账本文件里那一条的原文（`id`/`content`/`source`/`evidence`/`at`） |
| 3 | **`（共享）` 标记** | 说一句集体承诺 ⇒ 面板那一条带 `（共享）`，且 `（共享）` 计数 ≥ 1；同样贴账本原文 |
| 4 | **两个标记与「补来源」同时成立** | 让模型自己先记下那句（措辞与候选句**逐字相同**），再说同一句 ⇒ 面板上**只有一条**，那一条**同时**带两个标记、来源是「机器从你的话里抓到的承诺」；账本里能看到**同 id 两条**（一条 `source=model`、一条 `source=auto`） |
| 5 | 回归 | ① 说一句不是承诺的话 ⇒ 那一回合**零新增**；② 模型的**思考过程**里的句子一条都不进账本 |

## 怎么跑的（命令原文，别人照着能重跑）

```bash
# ① 宿主侧：软链 / 进程 / 端口 / mtime / md5
wsl.exe -d Ubuntu-22.04 -- bash -lc 'ls -ld /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract; readlink -f /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract; pgrep -af "dsh web"; ps -o pid,lstart,etime,cmd -p <pid>; ss -ltnp | grep 5601'
wsl.exe -d Ubuntu-22.04 -- bash -lc 'cd /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract && md5sum src/ledger.js src/index.js src/debts.js src/client.js dist/client.js'
# Windows 侧同一批文件
md5sum src/ledger.js src/index.js src/debts.js src/client.js dist/client.js
stat -c '%y %n' src/ledger.js src/index.js src/debts.js src/client.js dist/client.js

# ② 实例版本不够新时，用实例自己的重启命令（端口与 profile 不变）
wsl.exe -d Ubuntu-22.04 -- bash -lc '/home/fg/restart-web.sh'      # 只杀；拉起交给 supervise-web.sh

# ③ 每一轮：开浏览器 → 新建会话 → 发指令 → 等回合结束 → 读面板 → 贴账本
ego-browser nodejs -e "await import('file:///C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.work/t152/ego/r03b-B-shared-bare.mjs')"
#   脚本在 .work/t152/ego/（未入版本库）：
#     _common.mjs         打开页面 / 新建会话 / 发消息 / 等回合结束 / 读面板与计数 / 贴账本
#     r02-A-nodeadline.mjs / r02b-readpanel.mjs   会话 A（无期限）
#     r03b-B-shared-bare.mjs                     会话 B（共享）
#     r04-C-both-and-backfill.mjs                会话 C（两标记 + 补来源）
#     r05-D-regression.mjs / r05b-D-turn2.mjs    会话 D（回归，两个负例）
#     check-reasoning3.mjs                      判据 5 后半：思考过程 vs 账本（机器核对）
#     precheck.mjs / precheck2.mjs              设计期预检（用仓内纯函数算标记；**不是验收**）
#
# ④ 账本原文（会话 id 见下面读数）
wsl.exe -d Ubuntu-22.04 -- bash -lc 'cat /home/fg/.dsh/storages/dsh-goal-contract/ledger/<sessionId>.jsonl'
```

网页输入框里发的话（原文）：

| 轮 | 会话 | 输入框里发的话 |
| --- | --- | --- |
| A | 判据 2 | `我把那个导出功能的说明补一下` |
| B | 判据 3 | `我们明天把那个跑一下` |
| C-1 | 判据 4 | `请调用 goal_todo(action:"owe") 记一条，type 写 promise，content 写「我们把那个导出功能补一下」（逐字照抄，一个字都不要改，不要加标点），evidence 写「用户 2026-12-06 当面说的」。只调这一个工具，然后一句话确认，不要做别的事。` |
| C-2 | 判据 4 | `我们把那个导出功能补一下` |
| D-1 | 判据 5 | `老王明天给我答复` |
| D-2 | 判据 5 | `我刚看过那个导出功能的说明` |

## 原始读数

### 判据 1 · 宿主加载的是本仓源码 —— **过**

**软链（不是拷贝）**
```
lrwxrwxrwx 1 fg fg 97 Nov 25 20:31 /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract -> /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract
/mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract
```

**开工时的进程不够新 ⇒ 按单子要求重启这个托管实例**（原来的进程 19:44:44 起，早于 `src/client.js` 21:10:30 与 `dist/client.js` 21:15:23 的 mtime）
```
restart issued at 2026-12-06T21:21:43+08:00
    PID                  STARTED     ELAPSED CMD
 416357 Sun Dec  6 21:21:48 2026       00:14 node /home/fg/.npm-global/bin/dsh web --port 5601 --no-open
LISTEN 0      511        127.0.0.1:5601       0.0.0.0:*    users:(("MainThread",pid=416357,fd=23))
监督循环：1 个（2423 /bin/bash /home/fg/supervise-web.sh）
```

**重启后的进程启动时间戳晚于全部相关文件 mtime**（进程 21:21:48 > 最新的 `dist/client.js` 21:15:23）
```
2026-12-06 15:14:18.858986800 +0800 src/ledger.js
2026-12-06 15:13:16.299028400 +0800 src/index.js
2026-12-06 14:46:50.246189000 +0800 src/debts.js
2026-12-06 21:10:30.426735900 +0800 src/client.js
2026-12-06 21:15:23.539743600 +0800 dist/client.js
```

**宿主侧与工作区侧 md5 逐字节一致**
```
# 宿主（软链指的那一份）
71fde3a081f9682ce1b09b9363fc4205  src/ledger.js
af482d8e986586766b93692e368d0be0  src/index.js
69c7b247a162559fadead5c7ebdce173  src/debts.js
04ecd29b009451c7a8f42b3ea37a5b43  src/client.js
b415df02684882ca588b145623217c3f  dist/client.js
# 工作区（Windows 侧同一批文件）
71fde3a081f9682ce1b09b9363fc4205  src/ledger.js
af482d8e986586766b93692e368d0be0  src/index.js
69c7b247a162559fadead5c7ebdce173  src/debts.js
04ecd29b009451c7a8f42b3ea37a5b43  src/client.js
b415df02684882ca588b145623217c3f  dist/client.js
```

⚠️ **如实说明**：上一轮那份记录提过「浏览器实取产物含新特征串」这条判据**在本机上拿不到**
（标记计算在服务端 `src/debts.js`，不下发浏览器），**本轮没有重复做这条浏览器实取检查**。
本轮的服务端证据是上面两条：**进程启动时间戳晚于全部 mtime** + **md5 逐字节一致**，
再加上功能性证据（标记**真的落到了账本文件上**，见下面判据 2/3/4 的账本原文）。

### 判据 2 · `（无期限）` 标记 —— **过**

会话：`session-51b7062b-6249-44ce-898b-ad9f96b3aa2a`；输入框里发的话：`我把那个导出功能的说明补一下`（**不含任何期限词**）

**面板读数**（`document.body.innerText` 原文，「目标追踪」页签）
```
未完结事项
我欠你的
把导出功能的说明补上（无期限）
承诺 · 1 分钟
机器从你的话里抓到的承诺
```
**面板计数**（同一次读取里统计）
```json
{
 "sharedCount": 0,
 "noDeadlineCount": 1,
 "autoLabelCount": 1,
 "modelLabelCount": 0,
 "assistantLabelCount": 0,
 "markerLines": [
  "把导出功能的说明补上（无期限）",
  "机器从你的话里抓到的承诺"
 ]
}
```
⇒ `（无期限）` 计数 **1**（≥1 ✔）；条目**只有一条**；来源标签已经是「机器从你的话里抓到的承诺」。

**账本文件里那一条的原文**（`/home/fg/.dsh/storages/dsh-goal-contract/ledger/session-51b7062b-6249-44ce-898b-ad9f96b3aa2a.jsonl`）

第 5 行（**模型自己记的那条**，`by=model`）：
```json
{"goalId":"session-51b7062b-6249-44ce-898b-ad9f96b3aa2a","revision":0,"at":1796563650325,"kind":"owe","from":null,"reason":"把导出功能的说明补上","by":"model","debt":{"id":"d1-mxbvm0id","type":"promise","content":"把导出功能的说明补上","evidence":"原话：「我把那个导出功能的说明补一下」","dueHint":"","status":"open","source":"model","check":"","action":"","settleHow":"","waivedBy":"","waivedAt":0,"waiveReason":"","waivePending":false,"items":[],"count":0,"anchor":{"sessionId":"","timeFrom":0,"timeTo":0,"eventTypes":[],"toolName":"","targetHints":[],"errorClass":"","textHints":[],"seq":0}}}
```
第 6 行（**规则层补记的那条**，`by=auto`，**同一个 id `d1-mxbvm0id`**；content 末尾多出 `（无期限）`，source 从 `model` 升成 `auto`，evidence 一个字未改）：
```json
{"goalId":"session-51b7062b-6249-44ce-898b-ad9f96b3aa2a","revision":0,"at":1796563652433,"kind":"owe","from":null,"reason":"把导出功能的说明补上（无期限）","by":"auto","debt":{"id":"d1-mxbvm0id","type":"promise","content":"把导出功能的说明补上（无期限）","evidence":"原话：「我把那个导出功能的说明补一下」","dueHint":"","status":"open","source":"auto","check":"","action":"","settleHow":"","waivedBy":"","waivedAt":0,"waiveReason":"","waivePending":false,"items":[],"count":0,"anchor":{"sessionId":"","timeFrom":0,"timeTo":0,"eventTypes":[],"toolName":"","targetHints":[],"errorClass":"","textHints":[],"seq":0}}}
```
时间线：`at=1796563650325`（21:34:10.325，模型记）→ `at=1796563652433`（21:34:12.433，规则层补记，**+2.1 秒**）。

★ **匹配是走 `evidence` 里的原话**：模型把 content 改写成了「把导出功能的说明补上」，
但它的 evidence 写的是 `原话：「我把那个导出功能的说明补一下」`（**用户那句逐字**），
所以规则层抓到的候选句与判重种子**逐字相同** ⇒ 命中 ⇒ 在已有那一条上补标记。

### 判据 3 · `（共享）` 标记 —— **过**

会话：`session-41d7c7a8-b5b1-4327-9550-61bed79d6b67`；输入框里发的话：`我们明天把那个跑一下`

**面板读数**
```
未完结事项
我欠你的
明天把「那个」跑一下（具体指代待用户确认）（共享）
承诺 · 1 分钟
机器从你的话里抓到的承诺
```
**面板计数**
```json
{
 "sharedCount": 1,
 "noDeadlineCount": 0,
 "autoLabelCount": 1,
 "modelLabelCount": 0,
 "assistantLabelCount": 0,
 "markerLines": [
  "明天把「那个」跑一下（具体指代待用户确认）（共享）",
  "机器从你的话里抓到的承诺"
 ]
}
```
⇒ `（共享）` 计数 **1**（≥1 ✔）；`（无期限）` 计数 **0**（句里有「明天」⇒ 有期限，**标记算对了**）；条目只有一条。

**账本原文**（`ledger/session-41d7c7a8-b5b1-4327-9550-61bed79d6b67.jsonl`）

模型先记的那条（`by=model`）：
```json
{"goalId":"session-41d7c7a8-b5b1-4327-9550-61bed79d6b67","revision":0,"at":1796563833283,"kind":"owe","from":null,"reason":"明天把「那个」跑一下（具体指代待用户确认）","by":"model","debt":{"id":"d1-mxbvpxoj","type":"promise","content":"明天把「那个」跑一下（具体指代待用户确认）","evidence":"原话：「我们明天把那个跑一下」","dueHint":"明天（2026-12-07）","status":"open","source":"model",…}}
```
规则层补记的那条（`by=auto`，**同一个 id `d1-mxbvpxoj`**，末尾多出 `（共享）`）：
```json
{"goalId":"session-41d7c7a8-b5b1-4327-9550-61bed79d6b67","revision":0,"at":1796563838764,"kind":"owe","from":null,"reason":"明天把「那个」跑一下（具体指代待用户确认）（共享）","by":"auto","debt":{"id":"d1-mxbvpxoj","type":"promise","content":"明天把「那个」跑一下（具体指代待用户确认）（共享）","evidence":"原话：「我们明天把那个跑一下」","dueHint":"明天（2026-12-07）","status":"open","source":"auto",…}}
```

★ **这一轮之前还失败过一次，如实记下**：第一次（会话 `session-e1c2a11a-4c98-4ce8-8e24-5b3817983f1b`）
我在输入框里写的是 `我们明天把那个跑一下。（不用现在动手，先记着这句话就行）` ——
模型把**整句**写进了 evidence：
```json
{"…","by":"model","debt":{"id":"d1-mxbvo45g","content":"明天把「那个」跑一下（用户未指明具体是哪个，等用户确认对象和运行方式）","evidence":"原话：「我们明天把那个跑一下。（不用现在动手，先记着这句话就行）」","source":"model",…}}
```
规则层抓到的候选句是 `我们明天把那个跑一下` ⇒ **与种子不逐字相同** ⇒ 判重没命中 ⇒ **没有补记** ⇒
面板上那条**没有** `（共享）`（来源仍是「我记的」，`sharedCount=0`）。
改成**光秃秃一句**（`我们明天把那个跑一下`）后即通过。
⇒ 这是上一份记录里那条坑（「判重种子取的是账本那条的原话，**差一个标点就掉进闸里**」）的**又一次实证**，
本轮把「那半句附加说明」也算进了差距里。

### 判据 4 · 两个标记与「补来源」同时成立 —— **过**

会话：`session-6da9e666-09fb-4858-87dc-0c32ac7d7d40`
- 第 1 轮：让模型用 `goal_todo` 记下 `content 写「我们把那个导出功能补一下」（逐字照抄）`
- 第 2 轮（**同一句**）：`我们把那个导出功能补一下`

**面板读数**
```
未完结事项
我欠你的
我们把那个导出功能补一下（共享）（无期限）
承诺 · 5 分钟
机器从你的话里抓到的承诺
```
**面板计数**
```json
{
 "sharedCount": 1,
 "noDeadlineCount": 1,
 "autoLabelCount": 1,
 "modelLabelCount": 0,
 "assistantLabelCount": 0,
 "markerLines": [
  "我们把那个导出功能补一下（共享）（无期限）",
  "机器从你的话里抓到的承诺"
 ]
}
```
⇒ **只有一条**；那一条**同时**带 `（共享）（无期限）`；来源标签是「机器从你的话里抓到的承诺」。

**账本原文（同 id 两条）**

第 1 轮模型记的那条（`by=model`）：
```json
{"goalId":"session-6da9e666-09fb-4858-87dc-0c32ac7d7d40","revision":0,"at":1796563860833,"kind":"owe","from":null,"reason":"我们把那个导出功能补一下","by":"model","debt":{"id":"d1-mxbvqixt","type":"promise","content":"我们把那个导出功能补一下","evidence":"用户 2026-12-06 当面说的","dueHint":"","status":"open","source":"model",…}}
```
第 2 轮规则层补记的那条（`by=auto`，**同一个 id `d1-mxbvqixt`**，content 末尾多出 `（共享）（无期限）`，evidence 一个字未改）：
```json
{"goalId":"session-6da9e666-09fb-4858-87dc-0c32ac7d7d40","revision":0,"at":1796564195199,"kind":"owe","from":null,"reason":"我们把那个导出功能补一下（共享）（无期限）","by":"auto","debt":{"id":"d1-mxbvqixt","type":"promise","content":"我们把那个导出功能补一下（共享）（无期限）","evidence":"用户 2026-12-06 当面说的","dueHint":"","status":"open","source":"auto",…}}
```
⇒ 判重命中的是 **content 逐字相同**（这一轮模型按指令写 `content`，没改写；`evidence` 写的是「用户 … 当面说的」，没有 `原话：「…」`），
所以 `promiseFindSeedEntry` 走的是 **content 命中**那条分支。

### 判据 5 · 回归 —— **过**

会话：`session-9ee2ddc0-4685-4c24-96bd-45bf2d6c5a07`；两回合说的都是**不是承诺**的话：
第 1 轮 `老王明天给我答复`（别人的事）；第 2 轮 `我刚看过那个导出功能的说明`（陈述句）

**面板读数**
```
未完结事项
暂时没有
```
**面板计数**
```json
{
 "sharedCount": 0,
 "noDeadlineCount": 0,
 "autoLabelCount": 0,
 "modelLabelCount": 0,
 "assistantLabelCount": 0,
 "markerLines": []
}
```
**账本文件全文**（`ledger/session-9ee2ddc0-4685-4c24-96bd-45bf2d6c5a07.jsonl`，**一条 `owe` 都没有**）：
```json
{"goalId":"session-9ee2ddc0-4685-4c24-96bd-45bf2d6c5a07","revision":0,"at":1796564221088,"kind":"capture-sample","from":"","to":"3:3","reason":"采样：消息 3 条（其中 role=user 3 条）；轮次 1；来源种类 user/runtime-context/skill-catalog（只记种类与条数，不落原文）","by":"auto","capture":{"turn":1,"messageCount":3,"userCount":3,"kinds":["user","runtime-context","skill-catalog"],"mark":"3:3"}}
{"goalId":"session-9ee2ddc0-4685-4c24-96bd-45bf2d6c5a07","revision":null,"at":1796564221089,"kind":"ack-gate-armed","from":null,"reason":"用户发话，本轮待对账","by":"gate"}
{"goalId":"session-9ee2ddc0-4685-4c24-96bd-45bf2d6c5a07","revision":0,"at":1796564223686,"kind":"action","from":null,"reason":"第 1 轮动了 2 种工具调用","by":"model","turn":1,"tools":["bash:b6eb9863","grep:67a01b00"],"tool":"grep","changed":false}
{"goalId":"session-9ee2ddc0-4685-4c24-96bd-45bf2d6c5a07","revision":0,"at":1796564223692,"kind":"brief","from":null,"reason":"开工前提醒：这个会话还有 0 条欠账","by":"model","debt":{"id":"brief-mxbvyax8",…}}
{"goalId":"session-9ee2ddc0-4685-4c24-96bd-45bf2d6c5a07","revision":0,"at":1796564563363,"kind":"action","from":null,"reason":"第 2 轮动了 1 种工具调用","by":"model","turn":2,"tools":["goal_ask:d181026d"],"tool":"goal_ask"}
{"goalId":"session-9ee2ddc0-4685-4c24-96bd-45bf2d6c5a07","revision":0,"at":1796564563364,"kind":"capture-sample","from":"","to":"1:1","reason":"采样：消息 1 条（其中 role=user 1 条）；轮次 2；来源种类 user（只记种类与条数，不落原文）","by":"auto","capture":{"turn":2,"messageCount":1,"userCount":1,"kinds":["user"],"mark":"1:1"}}
```
⇒ 两回合**零新增**：没有 `owe` 行、没有来源标签、没有标记。

**「思考过程不进账本」——机器核对**（脚本 `.work/t152/ego/check-reasoning3.mjs`，直接解宿主会话日志 `session.v4.jsonl.zstd`）：
```
================ A-无期限  session-51b7062b-6249-44ce-898b-ad9f96b3aa2a ================
  人类消息：1 条｜思考块：14｜思考里「模型自写句」：402｜账本 owe 行：2
   · id=d1-mxbvm0id source=model content="把导出功能的说明补上"
       evidence="原话：「我把那个导出功能的说明补一下」"
       溯源到【人类消息】？是　出现在【思考】？是（仅引用用户原话）　命中「模型自写句」？0 条
   · id=d1-mxbvm0id source=auto content="把导出功能的说明补上（无期限）"
       evidence="原话：「我把那个导出功能的说明补一下」"
       溯源到【人类消息】？是　出现在【思考】？是（仅引用用户原话）　命中「模型自写句」？0 条
  ⇒ 本会话违规条数：0｜助手本册入账条数：0
================ B-共享  session-41d7c7a8-b5b1-4327-9550-61bed79d6b67 ================
  ⇒ 本会话违规条数：0｜助手本册入账条数：0
================ C-两标记+补来源  session-6da9e666-09fb-4858-87dc-0c32ac7d7d40 ================
  ⇒ 本会话违规条数：0｜助手本册入账条数：0
================ D-回归  session-9ee2ddc0-4685-4c24-96bd-45bf2d6c5a07 ================
  ⇒ 本会话违规条数：0｜助手本册入账条数：0
=============================================
四个会话合计：账本 owe 行 6 条；违规 0 条；助手本册（auto-assistant）入账 0 条
```
判定口径（写清楚，免得被误读）：
- **违规** = 账本某条命中「模型思考里**自己写的**句子」，或该条既出现在思考里、**又溯源不到人类消息**；
- 模型在思考里**引用用户那句原话**（本轮 4 个会话共 32 个思考块、908 句模型自写句）**不算违规** —— 那条账记的是用户那句话。

## 结论

| 判据 | 结论 |
| --- | --- |
| 1 · 宿主加载的是本仓源码 | **过**（软链 + 进程启动时间戳晚于全部 mtime + md5 逐字节一致；浏览器实取产物这条**本轮没做**，见上） |
| 2 · `（无期限）` 标记 | **过**（面板计数 1，账本 `source=auto` 那条 content 末尾带 `（无期限）`） |
| 3 · `（共享）` 标记 | **过**（面板计数 1；同一条 `（无期限）` 计数 0 —— 有期限的句子不该带它，算对了） |
| 4 · 两个标记 + 补来源同时成立 | **过**（面板只有一条，同时带 `（共享）（无期限）`，来源是「机器从你的话里抓到的承诺」；账本同 id 两条 model/auto） |
| 5 · 回归 | **过**（两回合零新增；思考过程 908 句模型自写句，命中账本 0 条；助手本册入账 0 条） |

**总判：`（无期限）` 与 `（共享）` 两个标记在真宿主里各成立。**
两个标记都**真的落到了账本文件上**，并在面板上**看得见**（`（无期限）` 计数 1、`（共享）` 计数 1），
与「补来源」在**同一条**上同时成立（同 id 的 model/auto 两行）。

★ **但有一条前置条件必须一起说**：这条链路依赖**判重种子与候选句逐字相同**。
本轮第一次跑判据 3 就因为多写了半句附加说明（`。（不用现在动手…）`）导致**没补记、没标记**，
改成光秃秃一句才通过 ⇒ **发版说明里若要举这两个标记的例子，例句必须与用户实际说的话逐字一致**。

## 证据文件

- 本记录：`plugins/dsh-goal-contract/docs/measurements/2026-12-06-promise-flag-markers-real-host.md`
- **未入版本库**（在 `.work/t152/`，不入 git）：
  - `.work/t152/ego/_common.mjs`（共用片段：打开页面 / 新建会话 / 发消息 / 等回合结束 / 读面板与计数 / 贴账本）
  - `.work/t152/ego/r02-A-nodeadline.mjs`、`.work/t152/ego/r02b-readpanel.mjs`（会话 A）
  - `.work/t152/ego/r03-B-shared.mjs`（会话 B **第一次失败**的那轮，留着做对照）、`.work/t152/ego/r03b-B-shared-bare.mjs`（会话 B 重跑）
  - `.work/t152/ego/r04-C-both-and-backfill.mjs`（会话 C）
  - `.work/t152/ego/r05-D-regression.mjs`、`.work/t152/ego/r05b-D-turn2.mjs`（会话 D）
  - `.work/t152/ego/check-reasoning3.mjs`（判据 5 后半的机器核对）
  - `.work/t152/ego/decode-log.mjs`、`.work/t152/ego/decode-tail.mjs`（会话日志解包工具）
  - `.work/t152/precheck.mjs`、`.work/t152/precheck2.mjs`（**设计期预检**：用仓内纯函数算候选句与标记；**不是验收**）
  - `.work/t152/evidence/ledger-A-nodeadline.jsonl`、`ledger-B-shared.jsonl`、`ledger-C-both-and-backfill.jsonl`、`ledger-D-regression.jsonl`（**四个会话的账本原文**）
  - `.work/t152/ego/*.png`（面板截图：`r02A-panel-after-turnend.png`、`r03B2-panel.png`、`r04C-panel.png`、`r05D-panel.png`）
- 宿主侧原始位置（**注意：WSL 整个被重启过，进程内的 `/tmp/goal-*.log` 留痕已随旧进程消失**；下面的内容是**本轮实测当时**从 `/tmp` 读到的原文）：
  - `/home/fg/.dsh/storages/dsh-goal-contract/ledger/<sessionId>.jsonl` —— 四个会话的账本（**已复制进 `.work/t152/evidence/`**）
  - `/tmp/goal-capture-debug.log`（回合结束处理器每次跑都写一行 `[enter]`）—— 本轮读到：
    ```
    2026-12-06T13:27:32.410Z [enter] sid=session-51b7062b-6249-44ce-898b-ad9f96b3aa2a keys=turn,signal,agent
    ```
  - `/tmp/goal-promise-capture.log`（只记**没进账**的候选）—— 本轮读到：
    ```
    2026-12-06T13:27:32.436Z 未过闸（未入账）2 条：G1:如果你更想让我代笔 | G1:之后不会丢
    ```
    （这两条是**模型回复正文**里的句子，被 G1 判否 ⇒ 没进账；助手那一本也**不会**加这两个标记。）

## 限制

- **本轮一个字代码都没改**：`src/**`、`test/**`、`dist/**`、README、CHANGELOG、package.json、locale 全部未动；`git status` 相对开工时只多了本记录与 `.work/t152/`。
- **本轮重启过这个托管实例**（因为它的进程启动时间戳早于 `src/client.js`/`dist/client.js` 的 mtime ⇒ 宿主加载的不是最新字节）。用的是实例自己的 `/home/fg/restart-web.sh`（只杀不拉起，拉起交给 `supervise-web.sh`），**端口 5601 与 profile `web` 都没变，也没加 `--host`、没另起第二个实例**。
- **本单只覆盖托管 web 实例（5601，WSL）**；用户桌面版 DSH 完全没有被碰，桌面端的同一条链路**没有**在本次被验证。
- **模型是 `DeepSeek-V4.1-Flash`**（实例默认）。换模型后「模型自己先记」这一步可能不发生 —— 本轮 4 个会话里模型**都自己记了**（与上一份记录同一结论）。
- **判据 1 的「浏览器实取产物含新特征串」这条本轮没做**（标记计算在服务端，不下发浏览器，拿不到；上一份记录已写明同一限制）。
- **测的是「用户那句话在真宿主里被记成欠账时，两个标记会落到那一条上」**；**规则层自己独立入账**（不经模型先记）这条路径本轮**没有单独验证** —— 本轮四条判据里的标记**全部**是走「模型先记 ⇒ 规则层在已有那一条上补标记」这条路落地的（`markExistingPromiseEntry`）。
- **WSL 在本轮实测结束后被整个重启过**（`/sbin/init` 只活了 29 秒），旧的 `/tmp/goal-*.log` 留痕随之消失；本轮实测当时读到的原文已贴在上面，四个会话的**账本文件已复制**进 `.work/t152/evidence/`。实例已按原样恢复（`supervise-web.sh` + `dsh web --port 5601 --no-open`，端口与 profile 未变）。
