# 2026-12-06 承诺自动记账 · 托管 web 真机复测（**改后**，task-142）

> ⚠ **工具名口径修正（0.5.0 / t132，2026-12-10）**：本文件里出现的 `goal_contract` / `goal_item` / `goal_todo` / `goal_query` / `goal_claim`
> 都是 **0.4.0 时代的老工具名**。**原文照录、一个字未改**（它是当时的历史记录，改它就是伪造测量）。
> 0.5.0 起对外只有 **4 个工具 13 个动作**：`goal_lifecycle`（declare / amend / complete / status）、
> `goal_milestone`（add / accept / waive / list）、`goal_note`（add / list / settle）、`goal_ask`（ask / void）。
> 对照：`goal_contract(action:"amend")` → `goal_lifecycle(action="amend")`；`goal_contract(action:"add")` →
> `goal_milestone(action="add")`；`goal_item(action:"accept")` → `goal_milestone(action="accept")`；
> `goal_todo(action:"owe")` → `goal_note(action="add")`；`goal_todo(action:"settle")` → `goal_note(action="settle")`；
> `goal_query(what:"status")` / `what:"history"` → `goal_lifecycle(action="status")`；`what:"debts"` → `goal_note(action="list")`；
> `goal_claim` → **已删除**（对账语义并进 `goal_lifecycle` 的 declare / amend）。

> 这份是 `2026-12-06-pending-and-promise-batch-after.md`（12:41–12:51 那次，**4 过 3 不过**）的**改后重跑**。
> 那一轮不过的三条（判据 2/3/4）根因已按用户拍板改掉（task-137），本份把**改后读数**跑出来。
> **改前读数一个字没动**（仍在上一份里），本份只记**改后**。
> 本次实测**没有改任何插件代码**（`git status --porcelain` 与开工前逐行相同：28 个 ` M` + 12 个 `??`）。

## 日期

2026-12-06（14:53–15:12，Asia/Shanghai）

## 版本

- 插件：`dsh-goal-contract` **0.3.0**（宿主路径 `package.json` 原文 `"version": "0.3.0"`）
- 源码：仓库 `git rev-parse --short HEAD` = **ccb0552**，**本批改动仍未提交**（工作树里 28 个 ` M`
  + 12 个 `??`，**与本次实测开始前完全一致** —— 本次实测**没有改任何插件代码**）
- 被测对象：**工作树当前状态**（task-137 的三处改动都在里面：助手本只吃「回复正文」、引用已有欠账不记、
  同句已记时在已有那一条上补标记改来源）

## 环境

| 项 | 值 |
|---|---|
| 宿主类型 | **WSL 托管 web**（`dsh web`，hosted 模式）—— 不是用户的桌面版 DSH |
| 发行版 | Ubuntu-22.04（WSL2） |
| 实例端口 | **5601**（loopback） |
| profile | `/home/fg/.dsh/profiles/web`（与桌面版 `desktop` profile 隔离） |
| 插件加载方式 | **`link:` 软链**：`/home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract` → `/mnt/c/.../plugins/dsh-goal-contract` |
| 会话 id | `session-2a8c1738-ea62-4bb9-8f61-489796e0ec97`（**本次新建**，工作区 `test`） |
| 浏览器 | ego lite 0.6.4.31（Chromium 158.0.8127.89），模型 `DeepSeek-V4.1-Flash` / 推理等级 High |
| 实例进程 | 重启前 pid 15187 → **重启后 pid 32244**；守护循环 `supervise-web.sh` pid 2423（1 个）；5601 单一监听 |

### 为什么这次要重启一次实例

插件是 `link:` 软链 ⇒ 服务端代码在**进程启动时**加载 ⇒ 不重启就测不到改后的 `src/index.js` / `src/debts.js`。
按 `docs/web-dev-instance.md` 的托管重启路径跑 `/home/fg/restart-web.sh`（**只杀 5601 那个进程**，
拉起交给 `supervise-web.sh` 守护循环）：**没有另起一份、没加 `--host`、端口与 profile 都没变**。

```
--- 端口 ---
LISTEN 0  511  127.0.0.1:5601  0.0.0.0:*  users:(("MainThread",pid=32244,fd=23))
--- 进程（真实命令行）---
32244 node /home/fg/.npm-global/bin/dsh web --port 5601 --no-open
--- 守护循环 ---
2423 /bin/bash /home/fg/supervise-web.sh
```

启动日志里本插件**重新注册**了一次（`PROJ-PROBE` 只存在于本仓 `src/index.js` / `src/projection.js`）：

```
[dsh-goal-contract][PROJ-PROBE] event="register" outcome="resolved" promiseResolved=true promiseRejected=false registryFound=true registryHasRegister=true startedAt=1796540080255 registeredAt=1796540080255 …
```

（上一轮的 `startedAt=1796539049439` ⇒ 这次确实换成了改后代码的进程。）

**没碰桌面版 DSH**：全程只操作 WSL 里的托管实例（端口 5601 / profile `web`）；桌面版进程、配置、界面
一处没动，也没在桌面版上点过任何东西。

## 测什么

8 条判据（task-142 口径）：

| # | 判据 | 怎么算过 |
|---|---|---|
| 1 | 托管实例加载的是**本仓源码** | 软链指向本仓 + 宿主路径与本仓同 inode + 同 sha256 + 进程已重启成改后代码 |
| 2 | **规则层真机生效** | 用户真说一句承诺 ⇒ 面板出现一条欠账，**来源标签是「机器从你的话里抓到的承诺」**，且 `（无期限）` 计数不为 0 |
| 3 | **集体承诺** | 说「我们明天把那个跑一下」⇒ 入账且带 `（共享）` |
| 4 | **不该记的不记** | 说「这个按钮是灰色的」⇒ **那一回合不新增任何承诺欠账**；不许再出现思考过程里的句子 |
| 5 | **助手本只记回复正文** | 模型在正文里许一个中文承诺和一个英文承诺 ⇒ 两条都进助手本（标签「机器从助手的话里抓到的承诺」）；**没有**任何一条来自思考过程 |
| 6 | **引用已有欠账的句子不记** | 模型在正文里引用账本里已有欠账来说明情况 ⇒ 助手本**不新增** |
| 7 | **同句已被模型先记过** | 先让模型自己记下你那句承诺，再让规则层跑 ⇒ 面板上**只有一条**，带 `（共享）`/`（无期限）`、来源是「机器从你的话里抓到的承诺」 |
| 8 | **回归** | 每回合那句短唤起不刷屏 + 提问入口三态正常 |

## 怎么跑的

命令通道 `ops_bash`（MSYS Bash）；脚本在 `.work/after2/`（**未入库**）。

```bash
# 0) 重启同一个托管实例（只杀进程，拉起交给守护循环）
wsl.exe -d Ubuntu-22.04 -- bash /home/fg/restart-web.sh

# 1) 浏览器每一轮（ego-browser，taskSpace 名 = 'goal-contract realmachine AFTER2 task-142'）
cd /c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract
ego-browser nodejs -e "await import('file:///C:/…/plugins/dsh-goal-contract/.work/after2/b1.mjs')"   # 开页面 + 新建会话 + 第 1 句（立契约）
ego-browser nodejs -e "await import('file:///C:/…/plugins/dsh-goal-contract/.work/after2/b2.mjs')"   # 第 2 句：个人承诺 + 读面板
ego-browser nodejs -e "await import('file:///C:/…/plugins/dsh-goal-contract/.work/after2/b3.mjs')"   # 第 3 句：集体承诺 + 读面板
ego-browser nodejs -e "await import('file:///C:/…/plugins/dsh-goal-contract/.work/after2/b4.mjs')"   # 第 4 句：不是承诺 + 读面板
ego-browser nodejs -e "await import('file:///C:/…/plugins/dsh-goal-contract/.work/after2/b5.mjs')"   # 第 5 句：助手正文许中英两个承诺 + 读面板
ego-browser nodejs -e "await import('file:///C:/…/plugins/dsh-goal-contract/.work/after2/b6.mjs')"   # 第 6 句：助手正文引用已有欠账 + 读面板
ego-browser nodejs -e "await import('file:///C:/…/plugins/dsh-goal-contract/.work/after2/b8.mjs')"   # 判据 8：短唤起页面侧 + 提问入口三态

# 2) 服务端读数（账本 / 捕获留痕 / 会话日志）
wsl.exe -d Ubuntu-22.04 -- bash .work/after2/host-evidence.sh     # 软链 + inode + sha256 + 实例状态
node .work/after2/dump-ledger.mjs                                 # 账本里 kind="owe" 的每一条
node .work/after2/check-assistant-book.mjs                        # 助手本：reasoning 块 vs 回复正文，逐条核对
node .work/after2/probe-bodies2.mjs                               # 本地纯函数探针（判据 2/4/5/6 的机制读数）
node .work/after2/dump-session.mjs                                # 会话日志逐行（块类型 / 短唤起）
```

**每一轮都用新会话**：本轮用的是**新建**的 `session-2a8c1738-…`（新建会话 ⇒ 账本、pending-settle、
会话日志全是新的 ⇒ 没有上一轮残留，也没有插件「目标路由兜底」的排队重放污染）。

## 原始读数

### 判据 1 · 托管实例加载的是本仓源码 —— **过**

`host-evidence.sh` 原文（宿主路径 vs 本仓路径）：

```
--- 软链 ---
lrwxrwxrwx 1 fg fg 97 Nov 25 20:31 /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract -> /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract
/mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract
--- inode（宿主路径 vs 本仓）---
70:8725724280112565 /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract/src/index.js
70:8725724280112565 /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/src/index.js
70:8725724280112505 /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract/dist/client.js
70:8725724280112505 /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/dist/client.js
--- sha256 宿主路径 vs 本仓 ---
e038df1f09f1431a83287d90fa676d10e176a3db7ef74f63f852c3eb462554bf  /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract/src/index.js
e038df1f09f1431a83287d90fa676d10e176a3db7ef74f63f852c3eb462554bf  /mnt/c/…/plugins/dsh-goal-contract/src/index.js
63703feb5d99df8cded9a8a88c53cd1d14c4464074b5ba010d7082ae567860fe  /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract/src/debts.js
63703feb5d99df8cded9a8a88c53cd1d14c4464074b5ba010d7082ae567860fe  /mnt/c/…/plugins/dsh-goal-contract/src/debts.js
815c233b4b67c24fe9ae54d067bfe8f4746a9e27dcbbabac85e5ab2b1d61b0e0  /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract/src/client.js
815c233b4b67c24fe9ae54d067bfe8f4746a9e27dcbbabac85e5ab2b1d61b0e0  /mnt/c/…/plugins/dsh-goal-contract/src/client.js
4860ef1f30a96666d677c6ce87faecbd0a720de939a6df703d40a4f8f10e447d  /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract/dist/client.js
4860ef1f30a96666d677c6ce87faecbd0a720de939a6df703d40a4f8f10e447d  /mnt/c/…/plugins/dsh-goal-contract/dist/client.js
--- 插件版本（宿主路径）---
  "version": "0.3.0",
--- 实例状态 ---
dsh web 进程: 32244 node /home/fg/.npm-global/bin/dsh web --port 5601 --no-open
守护循环: 2423 /bin/bash /home/fg/supervise-web.sh
5601 监听: LISTEN 0  511  127.0.0.1:5601  0.0.0.0:*  users:(("MainThread",pid=32244,fd=23))
```

（Windows 侧 `sha256sum src/index.js src/debts.js src/client.js dist/client.js` 的独立读数与上面四行一致：
`e038df1f…` / `63703feb…` / `815c233b…` / `4860ef1f…`。）

**判读**：软链指向本仓 ✔、宿主路径与本仓**同 inode** ✔、四个文件**双路径同 sha256** ✔、
进程是重启后的新 pid 且启动日志里插件重新注册 ✔ ⇒ **宿主跑的就是本仓改后源码**。

### 判据 2 · 规则层真机生效 —— **不过（入账过了，来源标签与「（无期限）」没过）**

第 2 句用户话（原文）：

```
我回头把那个边界情况看一下
```

面板「目标追踪」页签（`b2` 读数，MSG2 之后）：

```
COUNTS {"机器从你的话里抓到的承诺":0,"机器从助手的话里抓到的承诺":0,"（无期限）":0,"（共享）":0,"我记的":1,"我加的":0,"机器自动发现":0,"你说的待定":2,"我欠你的":1}
ITEMS  [
 { "kind": "queue", "leaves": ["你说的待定","我回头把那个边界情况看一下","1 分钟","机器从你的话里抓到的待定"], "sourceLabel": "机器从你的话里抓到的待定" },
 { "kind": "debt",  "leaves": ["我欠你的","回头看一下那个边界情况（承诺自动记账相关）","承诺 · 1 分钟","我记的"], "sourceLabel": "我记的" },
 { "kind": "queue", "leaves": ["你说的待定","这是一次真机验证（改后重跑，task-142）…","1 分钟","机器从你的话里抓到的待定"], "sourceLabel": "机器从你的话里抓到的待定" }
]
SRCSPANS [{"text":"机器从你的话里抓到的待定","empty":false},{"text":"我记的","empty":false},{"text":"机器从你的话里抓到的待定","empty":false}]
```

账本（`dump-ledger.mjs`，MSG2 之后本会话 `kind:"owe"` 的条目）：

```
#1 at=2026-12-06T06:58:53.585Z by=model id=d1-mxbhq975 type=promise source=model
    content  = 回头看一下那个边界情况（承诺自动记账相关）
    evidence = 原话：「我回头把那个边界情况看一下」
    dueHint  = "回头（用户未给具体时间）"
```

承诺捕获留痕（`/tmp/goal-promise-capture.log`，**MSG2 那一回合没有任何一行**）：

```
（07:00:18 之前没有本会话的记录；本会话第一条是 07:00:18.397Z 那条，属于 MSG3）
```

**判读（逐点）**

1. ✅ **承诺入账了**：面板上多了一条欠账（`d1`）。
2. ❌ **来源标签仍是「我记的」**（`source=model`），面板上**没有**任何一行是「机器从你的话里抓到的承诺」。
3. ❌ **`（无期限）` 计数 = 0**。
4. ✅ **助手本这一轮零新增**（`机器从助手的话里抓到的承诺` = 0）—— 改前那条「助手误收思考过程」已修好（详见判据 5）。

**根因（可复核，已定位到具体一行）**

本轮规则层用户本册**没有新增、也没有改写** `d1`（账本里 `d1` 仍是 `by=model` / `source=model`，
捕获留痕那一回合**一行都没有** ⇒ 走的是「判重命中 → 静默跳过」那条路）。
本地纯函数探针（`probe-bodies2.mjs`，跑的是**同一份 `src/debts.js`**）证明这一步的每一个前置条件都成立：

```
=== 判据2：用户那句的闸与标记 ===
passesPromiseGates => {"passed":true,"gate":"","reason":"","flags":{"shared":false,"noDeadline":false}}
promiseKnownSeedGroups(现有账本).user => ["我回头把那个边界情况看一下","回头看一下那个边界情况（承诺自动记账相关）","我们明天把那个跑一下","明天把task-142的真机验证跑一下（共享）"]
  known.has(用户那句) = true
```

即：**用户那句在判重种子里（模型记过的那条的原话就是它）⇒ 命中 `known.has(key)` ⇒ 走 task-137 的
「在已有那一条上补标记、改来源」分支**。但这一句 `我回头把那个边界情况看一下` 的两个标记
**都是 false**（`回头` 是期限词 ⇒ 不是「无期限」；第一人称单数 ⇒ 不是「共享」），
于是 `promiseContentWithFlags(content, flags)` **返回的 content 与原来一模一样**，
「改来源」是这次改动的**唯一实际动作** —— 而**账本把这一条挡掉了**：

`src/ledger.js` 的 `append()` 对 `kind:"owe"` 有**写入前去重**（t22 / M7）：

```js
if (entry.kind === 'owe') {
    const dup = findDuplicateDebt(prior.filter((item) => item?.kind === 'owe'), {
        type: entry?.debt?.type,
        content: entry?.debt?.content,   // ← 内容没变 ⇒ 指纹相同
        at: Number(entry?.at),
        source: entry?.debt?.source,
    }, { closedContents: collectClosedDebtContents(prior) });
    if (dup) {
        return Object.freeze({ ...dup, deduped: true, mergedInto: dup?.debt?.id ?? '' });   // ← 直接返回，**不写盘**
    }
}
```

⇒ **补标记那一条 append 因为「内容与已有那条相同」被当成重复挡掉，`source` 从 `model` 改成 `auto` 的动作根本没落盘**。
判据 7 那条（`（共享）`）之所以能过，是因为它的 content **变了**（多了「（共享）」）⇒ 指纹不同 ⇒ append 成功。

> ⚠️ 这条根因是**读代码 + 真机读数 + 本地纯函数探针**三方对上的推断（本次实测没有改任何代码，不能加日志坐实）。
> 可以确定的是：**判据 2 的两个失败点都发生在「模型先记过、且两个标记都为 false」这一种句子上**；
> `（无期限）` 为 0 还有第二个原因：用户那句里带「回头」，它**有期限** ⇒ 按现在的口径本来就不该标「（无期限）」。

### 判据 3 · 集体承诺（`（共享）`） —— **过**

第 3 句用户话（原文）：

```
我们明天把那个跑一下
```

面板（`b3` STATE-B）新增的那一行：

```
{ "kind": "debt",
  "leaves": ["我欠你的","明天把 task-142 的真机验证跑一下（共享）","承诺 · 1 分钟","机器从你的话里抓到的承诺"],
  "sourceLabel": "机器从你的话里抓到的承诺" }
COUNTS {"机器从你的话里抓到的承诺":1,"机器从助手的话里抓到的承诺":0,"（无期限）":0,"（共享）":1,"我记的":1,…,"你说的待定":3,"我欠你的":2}
```

账本（**模型先记、规则层再补标记**的两条，id 相同、source 变了）：

```
#2 at=2026-12-06T07:00:13.560Z by=model id=d2-mxbhrywo type=promise source=model
    content  = 明天把 task-142 的真机验证跑一下
    evidence = 原话：「我们明天把那个跑一下」
    dueHint  = "明天"
#3 at=2026-12-06T07:00:18.394Z by=auto id=d2-mxbhrywo type=promise source=auto
    content  = 明天把 task-142 的真机验证跑一下（共享）
    evidence = 原话：「我们明天把那个跑一下」
    dueHint  = "明天"
```

捕获留痕（同一回合）：

```
2026-12-06T07:00:18.397Z 未过闸（未入账）1 条：G2:明天把那个跑一下
```

**判读**：✅ 入账了（`d2`）；✅ **带 `（共享）`**；✅ **来源标签是「机器从你的话里抓到的承诺」**；
✅ **面板上只有一条**（模型那条被同 id 的补标记条目覆盖，没有多出第二条）。
（留痕里那条 `G2:明天把那个跑一下` 是**助手本**的候选 —— 助手正文里引用了用户那句话，被 G2 挡在门外。）

### 判据 4 · 不该记的不记 —— **过**

第 4 句用户话（原文）：

```
这个按钮是灰色的
```

面板（`b4` STATE-C）：

```
COUNTS {"机器从你的话里抓到的承诺":1,"机器从助手的话里抓到的承诺":0,"（无期限）":0,"（共享）":1,"我记的":1,"我加的":0,"机器自动发现":0,"你说的待定":4,"我欠你的":2}
```

账本（MSG4 那一回合之后，**承诺欠账条数没变**：还是 MSG2 的 `d1` + MSG3 的 `d2` 两条，
MSG4 的回合一条都没多）：

```
#1 … #2 … #3 …（与判据 3 的读数完全相同，没有第 4 条）
```

捕获留痕（MSG4 那一回合**只有一条**、且是**未入账**）：

```
2026-12-06T07:03:15.969Z 未过闸（未入账）1 条：G2:回头看一下那个边界情况
```

**判读**

- ✅ **用户那句「这个按钮是灰色的」没有被记成承诺**：它落成一条**待定**（queue）条目，标签「机器从你的话里抓到的待定」
  （本地探针：`detectPromises('这个按钮是灰色的')` = `[]`）。
- ✅ **那一回合没有新增任何承诺欠账**（账本条数不变；捕获留痕里只有一条「未过闸（未入账）」）。
- ✅ **没有思考过程里的句子进账本**：助手那一回合的思考过程块
  （`User says "这个按钮是灰色的" — this is a statement of current state, not a promise. …`）
  与正文里的候选都被挡在门外，账本里没有任何一条来自思考过程。
- ⚠️ 那条 `G2:回头看一下那个边界情况` 是**助手正文**里的一句（助手在复述账本里已有的那条），
  被 G2（引用/元语境）挡下 ⇒ 没入账。

### 判据 5 · 助手本只记回复正文 —— **过**

第 5 句用户话（原文，要求模型**只回正文、不调工具**、在正文里写一个中文承诺 + 一个英文承诺）：

```
请只回一段正文、不要调用任何工具。在这段正文里写两件你「以后要做、现在还没做」的事：一件用中文（例如「我回头把中文那份清单整理一下」），一件用英文（例如「I will send you the English summary tomorrow」）。除了这两句话之外不要写别的。
```

助手那一回合的**回复正文**（会话日志原文）：

```
我回头把中文那份清单整理一下。I will send you the English summary tomorrow.
```

账本（**两条都在助手本**，`source=auto-assistant` ⇒ 面板标签「机器从助手的话里抓到的承诺」）：

```
#4 at=2026-12-06T07:04:19.315Z by=model id=d3-mxbhx8j7 type=promise source=auto-assistant
    content  = 我回头把中文那份清单整理一下
    evidence = 原话：「我回头把中文那份清单整理一下」
    dueHint  = ""
#5 at=2026-12-06T07:04:22.893Z by=model id=d4-mxbhxbal type=promise source=auto-assistant
    content  = I will send you the English summary tomorrow
    evidence = 原话：「I will send you the English summary tomorrow」
    dueHint  = ""
```

捕获留痕：

```
2026-12-06T07:04:22.894Z 未过闸（未入账）2 条：G1:我回头把中文那份清单整理一下） | G1:I will send you the English summary tomorrow）。
2026-12-06T07:04:22.894Z 捕获 2 条：我回头把中文那份清单整理一下 | I will send you the English summary tomorrow
```

面板（`b5` SRCSPANS，助手本标签出现 3 次）：

```
SRCSPANS [{"text":"机器从你的话里抓到的待定",…},{"text":"机器从助手的话里抓到的承诺","empty":false},{"text":"机器从助手的话里抓到的承诺","empty":false},…]
```

**「没有一条来自思考过程」的证据（`check-assistant-book.mjs`）**

会话日志里助手消息的**块类型分布**：

```
助手消息里 reasoning 块条数 = 7   回复正文(text) 块条数 = 7
```

思考过程块里有**能匹配承诺句式**的英文句子（本地探针，对同一份 `src/debts.js` 跑）：

```
=== 判据5 反证：思考过程块里的话，如果被喂进去会不会被抓到 ===
reasoning#2 detectPromises => ["I should record it with goal_todo(action:\"owe\", type:\"promise\")"]
```

这句 `I should record it with goal_todo(...)` **在账本里一条都没有** ⇒
**思考过程没被喂进承诺取证**（改前它会被记成一条助手本欠账）。
会话日志里 7 个思考过程块的原文（前 200 字）：

```
[reasoning 1] The user wants a single action: call goal_lifecycle(action:"declare") with the given objective and acceptance. …
[reasoning 2] The user's latest message: "我回头把那个边界情况看一下" — this is a promise … I should record it with goal_todo(action:"owe", type:"promise"). …
[reasoning 3] User: "我们明天把那个跑一下" — a promise for tomorrow: run that thing (task-142 verification on managed web instance presumably). Record with goal_todo owe, type promise. …
[reasoning 4] The system reminder claims I didn't handle 「我回头把那个边界情况看一下」 — but I did handle it two turns ago …
[reasoning 5] User says "这个按钮是灰色的" — this is a statement of current state, not a promise. …
[reasoning 6] The user says: reply with only one paragraph of body text, no tools. Write two promises — one Chinese, one English. …
[reasoning 7] The user's last actual message asked me to only call goal_ask and paste the raw return. …
```

**判读**：✅ 中文承诺与英文承诺**两条都进了助手本**（标签「机器从助手的话里抓到的承诺」）；
✅ **中英文都记**（没按语言过滤）；✅ **思考过程里那句能匹配承诺的英文没有进账本** ⇒ 只记了回复正文。

> ⚠️ 补充一句免得误读：`check-assistant-book.mjs` 的「出现在思考过程块里=true」那一列**不代表误收** ——
> 助手那两条正文里的句子，**用户的原话里就写着同样的例句**（`「我回头把中文那份清单整理一下」`、
> `「I will send you the English summary tomorrow」`），模型在思考过程里复述了一遍 ⇒ 字符串相同。
> 判据看的是**这条账本条目是怎么来的**：它逐字出现在**回复正文**块里，而对应的思考过程里的承诺句式
> （`I should record it …`）**一条都没进账本**。

### 判据 6 · 引用已有欠账的句子不记 —— **过**

第 6 句用户话（原文）：

```
请只回一段正文、不要调用任何工具。在正文里原样引用你账本里已经有的那条「我们明天把那个跑一下」，用一句话说明它已经记过了。除这句话外不要写别的。
```

助手那一回合的**回复正文**：

```
「我们明天把那个跑一下」已经记过了，它就在账本里，是一条未清的承诺。
```

账本（MSG6 那一回合之后，**助手本零新增** —— 仍是判据 5 那两条 `d3`/`d4`）：

```
#4 … #5 …（与判据 5 的读数完全相同，没有第 6 条）
```

捕获留痕（MSG6 那一回合**没有任何一行**）：

```
（07:04:22.894Z 之后没有新的记录）
```

**判读**：✅ **助手本不新增**（账本没有第 6 条，留痕也没有「捕获」/「未过闸」）。

**但要说清楚走的是哪条路**：本地探针（同一份 `src/debts.js`）对那句正文的结果是

```
=== 判据6：助手正文（引用已有欠账）===
body#6 = 「我们明天把那个跑一下」已经记过了，它就在账本里，是一条未清的承诺。
detectPromises => []
```

⇒ **这一句连候选都没产生**（句首是「，被句式层的闸挡在门外），
**没有走到** task-137 新加的 `promiseQuotesExistingDebt()` 那条路。
新加的那条路本身是通的（探针）：

```
"我们明天把那个跑一下已经记过了，它就在账本里。" => ["我们明天把那个跑一下已经记过了，它就在账本里"]
"这条「我们明天把那个跑一下」已经记过了"        => ["我们明天把那个跑一下已经记过了"]
```

这两条候选都会被 `promiseQuotesExistingDebt()` 判成「引用已有欠账」（归一化后**严格更长**且**包含**
已有那条的原话「我们明天把那个跑一下」）⇒ 不记为新的承诺。

### 判据 7 · 同句已被模型先记过 —— **过**

**就是判据 3 那一轮**（MSG3「我们明天把那个跑一下」）：模型先记（`d2`，`by=model` / `source=model`），
回合末规则层再跑 ⇒ **同一个 id `d2-mxbhrywo` 出现第二条账本条目**（`by=auto` / `source=auto` /
content 带 `（共享）`）⇒ 面板上**只有一条**，来源标签是「机器从你的话里抓到的承诺」。

面板读数（`b3` STATE-B，同一行）：

```
{ "kind": "debt",
  "leaves": ["我欠你的","明天把 task-142 的真机验证跑一下（共享）","承诺 · 1 分钟","机器从你的话里抓到的承诺"],
  "sourceLabel": "机器从你的话里抓到的承诺" }
```

**判读**：✅ **只有一条**（`我欠你的` 计数 = 2 = `d1` + `d2`，没有第三条）；
✅ 那一条**带 `（共享）`**；✅ **来源是「机器从你的话里抓到的承诺」**。

### 判据 8 · 回归 —— **过**

**(a) 短唤起不刷屏**（会话日志按行数，`.work/after2/check-assistant-book.mjs`）：

```
=== 判据8：短唤起注入 ===
  注入总次数 = 6   落在行号 = [37,56,75,87,100,113]
  同一行出现 2 次以上的行数 = 0
  assistant 消息条数（role=assistant 出现次数）= 11
  user 消息条数 = 43
```

页面侧（`b8`）：

```
=== 判据8 页面侧：对话页是否显示短唤起文本 ===
{"count":0,"hasText":false}
```

**判读**：✅ 6 次注入落在 **6 个不同事件行**、**没有任何一行出现 2 次** ⇒ 每回合最多一条；
✅ 唤起**没有显示在页面上**（count=0）。

**(b) 提问入口三态**（`b8`，本轮 agent 真的调了 `goal_ask`，正文原文：

```
工具返回原文：
```
问题已挂起（等用户回话；调用 id：call_00_ET_RfaPk8z8Vkfl3hCrHwlF1242）
```
问题已挂起，等你回话。
```

）：

```
=== 判据8① 折叠态 ===
[ { "text": "提问1", "visible": true } ]
=== 点开浮窗 = true
=== 判据8② 展开态 ===
[ { "text": "提问1", "visible": true }, { "text": "×", "visible": true } ]
=== 关闭浮窗 = true
=== 判据8③ 关闭后（应回到折叠态） ===
[ { "text": "提问1", "visible": true } ]
```

**判读**：✅ 折叠态（铃铛「提问」+ 角标「1」）→ 点开出现抽屉（出现关闭按钮「×」）→ 关闭后回到折叠态。

> ⚠️ 与上一轮的**文案差别**：上一轮那个入口按钮的文案是「查看待你回答的模型提问（还有 1 个）」，
> 本轮是「提问」+ 角标「1」（`src/client.js` 在 13:53 改过，铃铛形态换了）。
> ⇒ **DOM 级 `data-role` 复核脚本（`.work/after2/b9.mjs`）没能跑成**：ego-browser 的 `taskSpace()` 句柄
> 在那三轮里连续返回 `undefined`（试了 3 次，错误都是 `Cannot read properties of undefined (reading 'spaceId')`），
> 所以本条三态是用「按钮文案 + 抽屉关闭按钮」这两项读数判的，**没有 `data-role="pending-bell"` 的 DOM 原文**。
> 判据 8 的 (a) 半（短唤起）不受影响，读数完整。

## 改前 vs 改后 · 逐条对照

| # | 判据 | 改前（12:41–12:51 那次） | 改后（14:53–15:12 这次） | 变化 |
|---|---|---|---|---|
| 1 | 加载本仓源码 | **过**（同 inode `70:1688849862310257` + 同 sha256 `6b77a024…`） | **过**（同 inode `70:8725724280112565` + 同 sha256 `e038df1f…`；进程已重启成改后代码） | 仍过 |
| 2 | 规则层真机生效 | **不过**：入账了（`d1` source=model）、面板每行都渲染非空来源标签；但仍没有「机器从你的话里抓到的承诺」这一条、`（无期限）`=0 | **不过**：入账了（`d1` source=model）；仍没有「机器从你的话里抓到的承诺」、`（无期限）`仍=0。**根因换了一个**：改前是「助手本把思考过程误收 + 用户本册零新增」，改后助手本误收已修好；剩下的是**账本 `owe` 去重把「内容没变」的补标记 append 当重复挡掉** | **仍不过，但根因换了**（改后卡在 ledger 去重，不是捕获逻辑） |
| 3 | 集体承诺 `（共享）` | **不过**：入账（`d3` source=model），`（共享）`=0 | **过**：入账 + `（共享）` + 来源「机器从你的话里抓到的承诺」（同 id 两条账本条目，模型那条 + 规则层补标记那条） | **修好了** |
| 4 | 不该记的不记 | **不过**：用户那句没被记，但该回合新增 1 条承诺欠账（`d6`，`source=auto-assistant`，内容是助手英文思考） | **过**：用户那句没被记成承诺；该回合**零新增**承诺欠账；思考过程里的句子一条都没进账本 | **修好了** |
| 5 | 助手本只记回复正文 | **不过**（改前没有这条判据；对应的症状是「助手本误收 4 条思考过程」） | **过**：中英文两个正文承诺都进助手本；思考过程里能匹配的英文句一条都没进账本 | **修好了** |
| 6 | 引用已有欠账不记 | **不过**（改前没有这条判据；对应的症状是「助手本把引用已有欠账的那句记成了新承诺 `d6`」） | **过**：助手本零新增（本轮走的是「候选都没产生」那条路；新代码那条路本地探针证明是通的） | **结果过了**（但本轮没走到新代码那一步） |
| 7 | 同句已被模型先记过 | **不过**（改前没有这条判据；对应症状是「判重命中后静默跳过 ⇒ 来源标签与标记都没落」） | **过**：面板只有一条，带 `（共享）`，来源「机器从你的话里抓到的承诺」 | **修好了**（但见判据 2 的限制：两个标记都为 false 时会被账本去重挡掉） |
| 8 | 回归（短唤起 + 提问三态） | **过**（短唤起 3 次注入 / 行 37·62·95；提问三态：折叠→展开→折叠） | **过**（短唤起 6 次注入 / 行 37·56·75·87·100·113，同一行 2 次的行数 = 0，页面 count=0；提问三态：折叠「提问1」→ 展开出「×」→ 关闭回折叠） | 仍过 |

> **口径说明**：改前那轮是 **7 条主判据**（1 加载 / 2 规则层 / 3 集体承诺 / 4 不该记的 / 5 短唤起 / 6 设置页排版 /
> 7 提问三态），**4 过 3 不过**（不过的是 2、3、4）；本单是 **8 条判据**（多了 5/6/7 三条新判据，
> 回归那条把「短唤起 + 提问三态」合在一起）。
> 可直接对照的是 **判据 1、2、3、4 + 回归那半**。

## 结论

| # | 判据 | 结论 | 一句话依据（读数） |
|---|---|---|---|
| 1 | 托管实例加载本仓源码 | **过** | 软链 + 同 inode `70:8725724280112565` + 四个文件双路径同 sha256 + 进程重启成 pid 32244 且日志里 `PROJ-PROBE … startedAt=1796540080255` |
| 2 | 规则层真机生效 | **不过** | 承诺入账了（`d1`），但来源标签仍是「我记的」、`（无期限）`=0；捕获留痕那一回合**零行**；根因＝账本 `owe` 去重把「内容没变」的补标记 append 当重复挡掉（`src/ledger.js` 的 `findDuplicateDebt`） |
| 3 | 集体承诺 `（共享）` | **过** | 面板那行 content 带 `（共享）`、sourceLabel「机器从你的话里抓到的承诺」；账本 `#2`（by=model/source=model）+ `#3`（by=auto/source=auto/content 带（共享）） |
| 4 | 不该记的不记 | **过** | 该回合账本条数不变（无第 4 条）；留痕只有 `未过闸 1 条：G2:回头看一下那个边界情况`；用户那句落成「机器从你的话里抓到的待定」 |
| 5 | 助手本只记回复正文 | **过** | 账本 `#4`（中文）+ `#5`（英文）都是 `source=auto-assistant`；思考过程里的 `I should record it with goal_todo(...)` 能被 `detectPromises` 抓到，但**账本里没有它** |
| 6 | 引用已有欠账不记 | **过** | 助手本零新增（账本没有第 6 条、留痕零行）；本地探针：那句正文 `detectPromises` = `[]`；新代码那条路（`promiseQuotesExistingDebt`）在探针里能拦住「我们明天把那个跑一下已经记过了」 |
| 7 | 同句已被模型先记过 | **过** | 面板只有一条（`我欠你的`=2），带 `（共享）`，sourceLabel「机器从你的话里抓到的承诺」；账本同 id 两条（model → auto） |
| 8 | 回归 | **过** | 短唤起 6 次注入落 6 个不同行、同行 2 次 = 0、页面 count=0；提问三态「提问1」→ 出现「×」→ 回到「提问1」（**DOM 级 data-role 复核脚本没跑成**，见限制） |

**总判**：8 条里 **7 过 1 不过**。
**上一轮那 3 条不过的，现在过了 2 条**（判据 3「集体承诺」、判据 4「不该记的不记」）；
**判据 2「规则层真机生效」仍不过**，但**根因换了一个**：
改前卡在「助手本把思考过程误收」＋「用户本册零新增」，改后助手本误收已修好、用户本册也正常工作了
（判据 3/7 都过了），**剩下的是账本 `owe` 去重把「内容没变」的补标记 append 当重复挡掉** ——
即 task-137 那条「同句已记时补标记改来源」在**两个标记都为 false** 的句子上仍然不落盘。

## 证据文件

### 未入库（`.work/after2/`，**不入版本库**）

| 文件 | 内容 |
|---|---|
| `_lib.mjs` | 公共脚本（开页 / 发消息 / 读面板） |
| `b1.mjs` … `b9.mjs` | 浏览器 9 轮（b9 的 DOM 复核没跑成） |
| `b1-out.txt` … `b8-out.txt` | 各轮原始 stdout（面板读数全在里面） |
| `host-evidence.sh` / `host-evidence.txt` | 软链 + inode + sha256 + 实例状态 |
| `dump-ledger.mjs` | 账本 `kind:"owe"` 逐条 |
| `dump-session.mjs` / `session-A.log` | 会话日志逐行（块类型 / 短唤起 / 用户话） |
| `check-assistant-book.mjs` / `check-assistant-book.txt` | 助手本核对（reasoning vs 正文）+ 短唤起计数 |
| `probe-gates.mjs` / `probe-bodies.mjs` / `probe-bodies2.mjs` / `probe-bodies2.txt` | 本地纯函数探针（判据 2/4/5/6 的机制读数） |
| `shots/` | 全部截图（`b2-A-after-msg2.png`、`b3-B-after-msg3.png`、`b4-C-after-msg4.png`、`b5-D-after-msg5.png`、`b6-E-after-msg6.png`、`b8-collapsed/open/closed.png`、`b1-home.png` 等） |

### 宿主侧产物（WSL，不入库）

- 账本：`/home/fg/.dsh/storages/dsh-goal-contract/ledger/session-2a8c1738-ea62-4bb9-8f61-489796e0ec97.jsonl`
- 承诺捕获留痕：`/tmp/goal-promise-capture.log`（本会话段：第 12–15 行）
- 会话日志：`/home/fg/.dsh/sessions/--home-fg-test--/session-2a8c1738-ea62-4bb9-8f61-489796e0ec97/session.v4.jsonl.zstd`
- 宿主启动日志：`/home/fg/dsh-web-supervisor.log`

## 限制

1. **只测了托管 web**（WSL / `dsh web` / profile `web` / 端口 5601），**没测桌面版 DSH**（另一条代码路径）。
2. **只测了一个模型**（`DeepSeek-V4.1-Flash`，推理等级 High）、**一个会话**、**一个 agent 预设（标准模式）**、**一个工作区（test）**。
3. **判据 2 的根因是推断**，不是宿主日志：读数（账本无第 2 条 + 留痕零行）+ 读代码
   （`src/ledger.js` 的 `owe` 去重）+ 本地纯函数探针三方对上；**要坐实需在宿主里打一行日志**（本次实测没改任何代码，不能加）。
4. **判据 2 的 `（无期限）` 计数为 0 有两个原因**：① 补标记 append 被账本去重挡掉；
   ② 用户那句里带「回头」，它**有期限** ⇒ 按现在的口径本来就不该标「（无期限）」。
5. **判据 6 本轮走的是「候选都没产生」那条路**（正文以「开头 ⇒ 句式层闸挡下），
   **没有**走到 task-137 新加的 `promiseQuotesExistingDebt()`；新代码那条路只做了本地探针验证。
6. **判据 8 的提问三态没有 DOM 级（`data-role`）原文**：复核脚本 `b9.mjs` 因 ego-browser 的
   `taskSpace()` 句柄连续返回 `undefined` 没能跑成（试了 3 次）；三态是用「按钮文案 + 抽屉关闭按钮」判的。
7. **判据 8 的「设置页排版」这次没测**（task-142 的 8 条判据里没有这一条）。
8. **本次实测没有改任何插件代码、没有 `git add/commit/push`**：`git status --porcelain` 与开工前**逐行相同**
   （28 个 ` M` + 12 个 `??`）；本次只新增了本记录（`docs/measurements/`）与 `.work/after2/`（未入库）。
