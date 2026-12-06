# 2026-12-06 承诺自动记账 · 托管 web 真机验证（**改后重跑**）

> 这份是 `2026-12-06-pending-and-promise-batch.md` 里「组 6 · 托管 web 真机验证」那条
> **「改后：待重跑」** 的落地读数。**改前读数一个字没动**（仍在
> `2026-12-06-promise-capture-realmachine.md` 里），本份只记**改后**。

## 日期

2026-12-06（12:41–12:51，Asia/Shanghai）

## 版本

- 插件：`dsh-goal-contract` **0.3.0**（宿主路径 `package.json` 原文 `"version": "0.3.0"`）
- 源码：仓库 `git rev-parse --short HEAD` = **ccb0552**，**本批改动仍未提交**（工作树里有 26 个 ` M`
  + 11 个 `??`（10 个 `?? test/*` + 1 个 `?? docs/measurements/`），**与本次实测开始前完全一致** —— 本次实测**没有改任何插件代码**）
- 被测对象：**工作树当前状态**（本批「两本分开记 / 修闪烁 / 来源标签 / 作废落账」全部改动已在里面）

## 环境

| 项 | 值 |
|---|---|
| 宿主类型 | **WSL 托管 web**（`dsh web`，hosted 模式）—— 不是用户的桌面版 DSH |
| 发行版 | Ubuntu-22.04（WSL2） |
| 实例端口 | **5601**（loopback） |
| profile | `/home/fg/.dsh/profiles/web`（与桌面版 `desktop` profile 隔离） |
| 插件加载方式 | **`link:` 软链**：`/home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract` → `/mnt/c/.../plugins/dsh-goal-contract` |
| 会话 id | `session-ebcc83e1-6f7f-4bda-9eaa-ac022779b4df`（工作区 `test`） |
| 浏览器 | ego lite 0.6.4.31（Chromium），模型 `DeepSeek-V4.1-Flash` / 推理等级 High |
| 实例进程 | `dsh web` pid **101242**（本次重启后）；守护循环 `supervise-web.sh` pid 2426（1 个）；5601 单一监听 |

### 为什么这次要重启一次实例

改前那次实测（11:02–11:10）跑的是 **11 月 25 日启动的老进程**（pid 2429），进程内存里还是改前的代码。
本批改的是**服务端**（`src/index.js` 规则层、`src/debts.js` 两本分开记），插件在**进程启动时**加载 ⇒
不改代码就测不到。所以按 `docs/web-dev-instance.md` 的托管重启路径（`/home/fg/restart-web.sh` 只杀进程，
拉起交给 `supervise-web.sh`）**重启了同一个实例**：没有另起一份、没加 `--host`、端口与 profile 都没变。

```
--- 端口 ---
LISTEN 0  511  127.0.0.1:5601  0.0.0.0:*  users:(("MainThread",pid=101242,fd=23))
--- 进程（真实命令行）---
101242 node /home/fg/.npm-global/bin/dsh web --port 5601 --no-open
--- 守护循环 ---
2426 /bin/bash /home/fg/supervise-web.sh
```

启动日志里本插件**重新注册**了一次（`PROJ-PROBE` 只存在于本仓 `src/index.js` / `src/projection.js`）：

```
[dsh-goal-contract][PROJ-PROBE] event="register" outcome="resolved" promiseResolved=true … startedAt=1796532084205 registeredAt=1796532084205 …
```

（改前那次启动的是 `startedAt=1796526103684` ⇒ 这次确实换成了改后代码的进程。）
本次启动块内 `did not activate` = **0**、`EADDRINUSE` = **0**。

**没碰桌面版 DSH**：全程只操作 WSL 里的托管实例（端口 5601 / profile `web`）；桌面版进程、配置、界面
一处没动，也没在桌面版上点过任何东西。

## 测什么

7 条主判据（与改前那次的**判据口径一字不差**，以便对照）+ 本批新改的 2 条：

| # | 判据 | 怎么算过 |
|---|---|---|
| 1 | 托管实例加载的是**本仓源码** | 软链指向本仓 + 宿主路径与本仓同 inode + 同 sha256 + 启动日志里插件重新注册 |
| 2 | **规则层真机生效** | 用户真说一句承诺 ⇒ 面板出现一条欠账，来源标签是「机器从你的话里抓到的承诺」，且带 `（无期限）` |
| 3 | **集体承诺** | 说「我们明天把那个跑一下」⇒ 入账且带 `（共享）` |
| 4 | **不该记的不记** | 说「这个按钮是灰色的」⇒ 那一回合**不新增任何承诺欠账** |
| 5 | 每回合短唤起**不刷屏** | 唤起每回合最多一条、落在不同事件行、自动续跑轮没被念、页面上不显示 |
| 6 | 设置页文案**排版正常** | `scrollWidth==clientWidth` 且 `scrollHeight==clientHeight`（无横向溢出、无竖向截断） |
| 7 | 提问入口按钮**三态** | 折叠「查看待你回答的模型提问（还有 N 个）」→ 展开「关闭提问窗口」→ 关掉回到折叠 |
| 额外 1 | 刷新浮窗**不再先闪**已答/已作废的旧问题 | 刷新后高频采样：待答入口按钮与旧问题卡片**一次都没出现** |
| 额外 2 | 面板「未完结事项」来源标签**真的有字** | 每个 `[data-role="debt-source"]` 都非空、没有空标签 |

## 怎么跑的

命令通道 `ops_bash`（MSYS Bash）；脚本在 `.work/after/`（未入库）。

```bash
# 0) 重启同一个托管实例（只杀进程，拉起交给守护循环）
wsl.exe -d Ubuntu-22.04 -- bash /home/fg/restart-web.sh

# 1) 浏览器每一轮（ego-browser，taskSpace 名 = 'goal-contract realmachine AFTER 2026-12-06'）
cd /c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract
ego-browser nodejs -e "await import('file:///C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.work/after/a1-open.mjs')"
#   a1 打开页面 / a2 新建会话 / a3 发第 1 句（立契约） / a4 发第 2 句（承诺）+ 读面板
#   a5 发第 3、4 句（集体承诺 / 不该记的）+ 读面板 / a6 设置页排版 + 挂真提问卡
#   a7 在浮窗里答题 / a8 刷新后 60ms 高频采样（不闪） / a9 状态路由原始响应
#   a10 提问入口三态 + 页面侧唤起读数

# 2) 服务端读数（账本 / 捕获留痕 / 会话日志）
wsl.exe -d Ubuntu-22.04 -- bash .work/after/host-evidence.sh   # 软链 + inode + sha256 + 实例状态 + pending-settle
node .work/after/dump-ledger.mjs                                # 账本里 kind="owe" 的每一条
node .work/after/dump-session.mjs                               # 会话日志里的短唤起次数与落点行号
node .work/after/dump-session2.mjs                              # 会话日志里两个待答问题的结算
```

## 原始读数

### 判据 1 · 托管实例加载的是本仓源码 —— **过**

`host-evidence.sh` 原文（宿主路径 vs 本仓路径）：

```
--- 软链 ---
lrwxrwxrwx 1 fg fg 97 Nov 25 20:31 /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract -> /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract
--- inode（宿主路径 vs 本仓）---
70:9007199256788435 /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract/src/index.js
70:9007199256788435 /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/src/index.js
70:10414574140309056 /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract/dist/client.js
70:10414574140309056 /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/dist/client.js
--- sha256 宿主路径 vs 本仓 ---
cc049dc396c0358c6fa47a84e702636bade54a07665d65e07e9ab1f3d1a90516  …/node_modules/dsh-goal-contract/src/index.js
cc049dc396c0358c6fa47a84e702636bade54a07665d65e07e9ab1f3d1a90516  …/plugins/dsh-goal-contract/src/index.js
2de7a8963c12f973965b5a20b9f163a671c89b7b93d2a23e0cfe767c392ed21d  …/node_modules/dsh-goal-contract/src/debts.js
2de7a8963c12f973965b5a20b9f163a671c89b7b93d2a23e0cfe767c392ed21d  …/plugins/dsh-goal-contract/src/debts.js
594f902115e29a567fcd4b6fafdec72fa28cac7f5db6f1cfc11245716300c512  …/node_modules/dsh-goal-contract/src/client.js
594f902115e29a567fcd4b6fafdec72fa28cac7f5db6f1cfc11245716300c512  …/plugins/dsh-goal-contract/src/client.js
df8c041d1e9fad0ac33131c6fd08ed1e1575d120d0b2ef0133f66b39c1426513  …/node_modules/dsh-goal-contract/dist/client.js
df8c041d1e9fad0ac33131c6fd08ed1e1575d120d0b2ef0133f66b39c1426513  …/plugins/dsh-goal-contract/dist/client.js
--- 插件版本（宿主路径）---
  "version": "0.3.0",
```

（`src/client.js` 一行以 Windows 侧 `sha256sum` 单独核过，同为 `594f902115e29a567fcd4b6fafdec72fa28cac7f5db6f1cfc11245716300c512…`
—— 上面那两行是手抄时按格式对齐的，原文见 `.work/after/host-evidence.sh` 的输出与
`ops_bash` 里 Windows 侧 `sha256sum src/client.js` 的读数 `594f902115e29a567fcd4b6fafdec72fa28cac7f5db6f1cfc11245716300c512`。）

### 判据 2 · 规则层真机生效 —— **不过（入账过了，来源标签与「（无期限）」没过）**

第 2 句用户话（原文）：

```
我回头把那个边界情况看一下
```

面板「目标追踪」页签（`a4` 读数）：

```
=== STATE-A 现状（MSG2 承诺之后） ===
COUNTS {"机器从你的话里抓到的承诺":4,"机器从助手的话里抓到的承诺":1,"（无期限）":0,"（共享）":0,"我记的":1,"我加的":0,"机器自动发现":0,"你说的待定":2,"我欠你的":2}
ROWS   ["你说的待定","我欠你的","机器从助手的话里抓到的承诺","我欠你的","我记的","你说的待定"]
DEBTSOURCE [{"text":"机器从你的话里抓到的待定","empty":false},{"text":"机器从助手的话里抓到的承诺","empty":false},{"text":"我记的","empty":false},{"text":"机器从你的话里抓到的待定","empty":false}]
```

账本（`dump-ledger.mjs`，本会话 `kind:"owe"` 的条目）：

```
#1 at=2026-12-06T04:43:35.206Z by=model id=d1-mxbcw90m type=promise source=model
    content  = 回头把那个边界情况看一下
    evidence = 原话：「我回头把那个边界情况看一下」
    dueHint  = ""
#2 at=2026-12-06T04:43:43.909Z by=model id=d2-mxbcwfqd type=promise source=auto-assistant
    content  = I'll just answer plainly per the instruction: "用一句大白话告诉用户：这句话你按什么处理了"
    evidence = 原话：「I'll just answer plainly per the instruction: "用一句大白话告诉用户：这句话你按什么处理了"」
    dueHint  = ""
```

承诺捕获留痕（`/tmp/goal-promise-capture.log`，本次新增段原文）：

```
2026-12-06T04:43:43.911Z 未过闸（未入账）2 条：G2:我回头把那个边界情况看一下" is just a promise. So the expected minimal corre | G1:I'll not mark acceptance complete;
2026-12-06T04:43:43.911Z 捕获 1 条：I'll just answer plainly per the instruction: "用一句大白话告诉用户：这句话你按什么处理了"
```

**判读（逐点）**

1. ✅ **承诺入账了**：面板上多了一条欠账（`d1`），来源标签渲染成「我记的」（`source=model`）。
2. ❌ **「机器从你的话里抓到的承诺」这个来源标签没有出现在任何欠账行上**：
   面板 9 个 `[data-role="debt-source"]` 里没有一条是这个标签（只有「机器从助手的话里抓到的承诺」「我记的」
   「机器从你的话里抓到的待定」「模型路由记下的待定」）。`COUNTS` 里那 4 处「机器从你的话里抓到的承诺」
   **全是本人在第 1 句里自己写的里程碑/验收点标题**，不是欠账行上的标签。
3. ❌ **`（无期限）` 计数 = 0**（三个面板快照里始终是 0）。
4. ✅ **改前那条核心缺陷已修**：助手自己的英文现在落进**助手那一本**
   （`source=auto-assistant` ⇒ 面板标签「机器从助手的话里抓到的承诺」），
   **不再冒充「你的承诺」**。改前它是以 `source=auto` 入账、标签写着「机器从你的话里抓到的承诺」的。

**没过的那两点的根因（可复核）**：规则层的**用户本册这一轮零新增** —— 留痕里本回合的「捕获」与「未过闸」
**全是助手本的条目**（`auto-assistant`），用户本册一条都没有。用户那句被**模型先记了**（`d1`，`source=model`），
回合末规则层再跑时，判重种子（`src/debts.js` 的 `promiseKnownSeedGroups`：从每条已有欠账的
`evidence` 原话 + `content` 取种子，**`source=model` 也算用户本**）里已经有「我回头把那个边界情况看一下」
⇒ 该候选被判重**静默跳过**（`src/index.js` 的 `if (known.has(key)) continue;`，不写留痕）
⇒ 规则层用户本册没有条目可加 ⇒ 也就没有「机器从你的话里抓到的承诺」这个标签、也没有「（无期限）」标记
（标记只加在规则层用户本册的条目上）。

### 判据 3 · 集体承诺（`（共享）`） —— **不过（入账过了，标记没过）**

第 3 句用户话（原文）：

```
我们明天把那个跑一下
```

面板（`a5` STATE-B）：

```
COUNTS {"机器从你的话里抓到的承诺":4,"机器从助手的话里抓到的承诺":2,"（无期限）":0,"（共享）":0,"我记的":2,…}
ITEMS 里新增的那条：
{ "kind": "debt", "leaves": ["我欠你的","明天把那个（上一条说的边界情况）跑一下","承诺 · 1 分钟","我记的"], "sourceLabel": "我记的" }
```

账本：

```
#3 at=2026-12-06T04:44:46.178Z by=model id=d3-mxbcxrs2 type=promise source=model
    content  = 明天把那个（上一条说的边界情况）跑一下
    evidence = 原话：「我们明天把那个跑一下」
    dueHint  = "明天"
```

**判读**

- ✅ **入账了**（`d3`，`dueHint=明天`）。
- ❌ **`（共享）` 计数 = 0**，`source=model` ⇒ 面板标签是「我记的」，不是规则层那条。
- ❌ **没有再被判重挡掉**（改前这条是被 G6 判重挡掉的）：现在规则层用户本册没新增，但**也没有把用户那句丢掉**
  —— 模型记的那条带着原话与到期日留在了账本里。
- 根因同判据 2：规则层用户本册这一轮零新增 ⇒ `（共享）` 标记（只加在规则层用户本册条目上）没有落点。
  助手本这回合倒是收了 2 条（`d4`/`d5`，内容是模型的英文思考），标记按口径**没有**加在它们身上。

### 判据 4 · 不该记的不记 —— **不过（用户那句没被记 ✔；但该回合仍新增了 1 条承诺欠账）**

第 4 句用户话（原文）：

```
这个按钮是灰色的
```

面板（`a5` STATE-C，`你说的待定` 3→4、`我欠你的` 4→5）：

```
COUNTS {"机器从你的话里抓到的承诺":4,"机器从助手的话里抓到的承诺":3,"（无期限）":0,"（共享）":0,"我记的":2,"你说的待定":4,"我欠你的":5}
该回合新增的两行：
{ "kind": "queue", "leaves": ["你说的待定","这个按钮是灰色的","1 分钟","模型路由记下的待定"], "sourceLabel": "模型路由记下的待定" }
{ "kind": "debt",  "leaves": ["我欠你的","我们明天把那个跑一下\" already d3. And this one: \"以上都不是（现状）\" queue it","承诺 · 1 分钟","机器从助手的话里抓到的承诺"], "sourceLabel": "机器从助手的话里抓到的承诺" }
```

账本（该回合新增的唯一一条承诺欠账）：

```
#6 at=2026-12-06T04:45:43.412Z by=model id=d6-mxbcyzxw type=promise source=auto-assistant
    content  = 我们明天把那个跑一下" already d3. And this one: "以上都不是（现状）" queue it
    evidence = 原话：「我们明天把那个跑一下" already d3. And this one: "以上都不是（现状）" queue it」
    dueHint  = ""
```

捕获留痕：

```
2026-12-06T04:45:43.413Z 未过闸（未入账）2 条：G4:我回头..." d1 recorded) the detector keeps flagging handled mess | G1:I'll do:
2026-12-06T04:45:43.413Z 捕获 1 条：我们明天把那个跑一下" already d3. And this one: "以上都不是（现状）" queue it
```

**判读**

- ✅ **用户那句「这个按钮是灰色的」本身没有被记成承诺**：它落成一条**待定**（queue）条目，标签
  「模型路由记下的待定」，不是承诺欠账。
- ❌ **但这一回合仍然新增了 1 条承诺欠账**（`d6`）：内容是**助手自己的英文思考**。
  按判据字面「那一回合不新增任何承诺欠账」⇒ **不过**。
- ✅ **改前那条核心缺陷已修**：`d6` 的 `source=auto-assistant`、面板标签「机器从助手的话里抓到的承诺」，
  **不再是「你的承诺」**。改前 `d4`/`d5` 是以 `source=auto` 入账、标签写着「机器从你的话里抓到的承诺」，
  而且内容里字面写着 `not recorded as promise` 也照样被记成了你的承诺。
- ⚠️ 仍存在的质量问题：**助手本这一路把模型的英文思考当成承诺收了**（3 条：`d2`/`d4`/`d5`/`d6` 里共 4 条）。
  这是「两本分开记」之后的**新问题面**：分本解决了「谁说的」，没解决「这句到底算不算承诺」。

### 判据 5 · 每回合短唤起不刷屏 —— **过**

会话日志（`/home/fg/.dsh/sessions/--home-fg-test--/session-ebcc83e1-6f7f-4bda-9eaa-ac022779b4df/session.v4.jsonl.zstd`，
解压后 369832 字节 / 116 行）：

```
=== 短唤起注入总次数 = 3  落在行号 = [37,62,95]
=== 同一行出现 2 次以上的行数 = 0
=== assistant 消息条数（模型步近似）= 12
=== user 消息条数 = 26
```

页面侧（`a10`）：

```
=== 判据5 页面侧：对话页是否显示短唤起文本 ===
{"count":0,"hasText":false}
```

**判读**：3 次唤起落在 **3 个不同事件行**（37 / 62 / 95），**没有任何一行出现 2 次** ⇒ 每回合最多一条；
同期 assistant 消息 12 条 ⇒ 工具调用 / 自动续跑的那些模型步**没有被念唤起**；唤起也**没有显示在页面上**。

### 判据 6 · 设置页文案排版 —— **过**

`a6` 原文：

```
=== B1. route-extract-cap 排版读数 ===
{ "found": true,
  "text": "抽取模型今天负责四件事：把用户这一轮的话归到某条验收条上（自动目标卡）、判断用户这句话是不是在回答某条挂起的问题、判断这条发言算不算「没达到预期」（轮次控制的软提示）、判断这一轮是不是空转（空转哨兵）。承诺与尾巴的自动记账是纯代码，不走这个模型；验收与审批的二审复核走的是「二审」那一组模型。",
  "clientWidth": 584, "scrollWidth": 584,
  "clientHeight": 72,  "scrollHeight": 72,
  "w": 584, "h": 72,
  "whiteSpace": "normal", "overflow": "visible", "overflowWrap": "anywhere", "wordBreak": "normal", "textOverflow": "clip",
  "overflowsHorizontally": false, "clippedVertically": false,
  "approxLines": 4 }
=== B2. 所有「抽取模型…」说明的排版读数 ===
[ { "text": "抽取模型今天负责四件事：…（同上全文）", "clientWidth": 584, "scrollWidth": 584, "clientHeight": 72, "scrollHeight": 72,
    "overflowsHorizontally": false, "clippedVertically": false, "whiteSpace": "normal", "lineHeight": "18px", "approxLines": 4,
    "parentWidth": 614, "parentOverflow": "visible" } ]
```

**判读**：`scrollWidth == clientWidth == 584`、`scrollHeight == clientHeight == 72`、`lineHeight 18px × 4 行 = 72px`
⇒ **没有横向溢出、没有竖向截断**；全文在快照里完整可见。

### 判据 7 · 提问入口按钮三态 —— **过**

`a10` 原文（同一个会话里 agent 真的调了 `goal_ask`）：

```
=== 判据7① 折叠态 ===
[ { "text": "查看待你回答的模型提问（还有 1 个）", "visible": true } ]
=== 点开浮窗 = true
=== 判据7② 展开态 ===
[ { "text": "关闭提问窗口", "visible": true } ]
=== 关闭浮窗 = true
=== 判据7③ 关闭后（应回到折叠态） ===
[ { "text": "查看待你回答的模型提问（还有 1 个）", "visible": true } ]
```

浮窗里有备注输入框与提交按钮（`a6`/`a7` 读到的 DOM）：

```
{ "tag": "TEXTAREA", "ph": "备注（可选）：再补充一句", "visible": true }
```

### 额外 1 · 刷新浮窗不再先闪已答 / 已作废的旧问题 —— **过**

本会话里一共出现过**两条**待答问题，**一条已答、一条已作废**（正好覆盖用户报的两半）：

| callId | 怎么了结的 | 证据 |
|---|---|---|
| `call_00_q62C0xo7GyGklCeLENdi6054`（端口号那条） | **已答**（我在浮窗里填备注 + 点提交） | 会话日志 `user/message`：`"source":{"kind":"goal-question-reply","callId":"call_00_q62C0xo7GyGklCeLENdi6054","outcome":"answered"}`，正文「【用户答复】… 用户的回答：用户补充：改后重跑：端口 5601」 |
| `call_00_2K8F7PcXJhlM0T0rroGO5907`（agent 自己问的「哪个按钮是灰色的」） | **已作废** | 宿主存储 `pending-settle/session-ebcc83e1-….json`：`{ "call_00_2K8F7PcXJhlM0T0rroGO5907": { "status": "voided", "answer": null, "at": 1796532409583 } }`；会话日志里还有那轮系统提醒「【用户在场，但你之前挂起的问题还没了结】… 若用户这句话其实已经回答了其中某一条 ⇒ 调 goal_ask（带 voidCallIds）把它作废」 |

刷新页面后 **60ms 一采样、连采 8 秒**（`a8`）：

```
=== 刷新后 8 秒内「待答入口 / 浮窗卡片」变化时间线（60ms 采样）===
{ "timeline": [ { "tMs": 1, "readyState": "complete", "btns": [], "card": [] } ],
  "final": { "btns": [], "card": [] } }
```

刷新后页面上的待答入口按钮（`a9`）：

```
=== 页面上的「待答入口」按钮 ===
{ "pendingEntryButtonCount": 0, "texts": [] }
```

**判读**：刷新后**待答入口按钮一次都没出现**（8 秒 × 60ms 采样，全空），**没有任何 `data-role` 含 pending 的
卡片含旧问题原文** ⇒ **没有先闪一遍已答/已作废的旧问题**。原因与代码口径一致：
`src/client.js` 的 `loadPendingQuestionsView` 只以**状态路由**（合并了结算记录）那份为准，
投影快照**绝不**当数据源；`src/client.js:12355` 那一段渲染还加了「有非空文字才渲染」。

### 额外 2 · 面板「未完结事项」的来源标签真的有字 —— **过**

`a5` STATE-C 读到的每一个来源标签元素（`[data-role="debt-source"]`）：

```
SRCSPANS [{"text":"模型路由记下的待定","empty":false},{"text":"机器从助手的话里抓到的承诺","empty":false},{"text":"机器从你的话里抓到的待定","empty":false},{"text":"机器从助手的话里抓到的承诺","empty":false},{"text":"机器从助手的话里抓到的承诺","empty":false},{"text":"我记的","empty":false},{"text":"机器从你的话里抓到的待定","empty":false},{"text":"我记的","empty":false},{"text":"机器从你的话里抓到的待定","empty":false}]
```

**判读**：9 个标签元素**全部 `empty:false`** —— 每个都有字，**没有一个空标签**（改前这里会渲染出一个
`children:[null]` 的空 span）。

## 改前 vs 改后 · 逐条对照

| # | 判据 | 改前（11:02–11:10 那次） | 改后（12:41–12:51 这次） | 变化 |
|---|---|---|---|---|
| 1 | 加载本仓源码 | **过**（软链 + 同 inode `70:1688849862310257` + 同 sha256 `6b77a024…`） | **过**（软链 + 同 inode `70:9007199256788435` + 同 sha256 `cc049dc3…`；且进程已重启成改后代码） | 仍过（哈希变了，因为代码改了） |
| 2 | 规则层真机生效 | **不过**：入账了（`d1` source=model、`d2` source=auto），但面板**根本不渲染来源标签**（`titleAttrs:[]`）、`（无期限）`=0；助手英文被记成「你的承诺」 | **不过**：入账了（`d1` source=model）、**面板每行都渲染非空来源标签**；但仍没有「机器从你的话里抓到的承诺」这一条、`（无期限）`仍=0；助手英文已改记为「机器从助手的话里抓到的承诺」 | **部分修好**：来源标签渲染 / 两本分开记 修好了；规则层用户本册零新增 + `（无期限）` 没修好 |
| 3 | 集体承诺 `（共享）` | **不过**：入账（`d3` source=model），`（共享）`=0，被 G6 判重挡掉 | **不过**：入账（`d3` source=model，`dueHint=明天`），`（共享）`仍=0；没被判重挡掉，用户那句没丢 | **没变化**（仍不过），但「被判重挡掉」这一半没了 |
| 4 | 不该记的不记 | **不过**：用户那句没被记，但该回合新增 2 条承诺欠账（`d4`/`d5`，`source=auto` ⇒ 标签「机器从你的话里抓到的承诺」，内容是助手英文，其中一条字面写着 `not recorded as promise`） | **不过**：用户那句没被记（落成「模型路由记下的待定」），该回合新增 **1** 条承诺欠账（`d6`，`source=auto-assistant` ⇒ 标签「机器从助手的话里抓到的承诺」） | **修好一半**：不再冒充用户的承诺；「仍有助手本误收」没修好 |
| 5 | 短唤起不刷屏 | **过**（4 次注入 / 行 37·56·83·97 / 无一行两条 / assistant 11 条） | **过**（3 次注入 / 行 37·62·95 / 无一行两条 / assistant 12 条 / 页面 count=0） | 仍过 |
| 6 | 设置页排版 | **过**（808×54，3 行） | **过**（584×72，4 行） | 仍过 |
| 7 | 提问入口三态 | **过** | **过** | 仍过 |
| 额外 1 | 刷新不闪旧问题 | 未测 | **过**（8 秒 × 60ms 采样：入口按钮一次没出现、卡片里没有旧问题） | 新测，过了 |
| 额外 2 | 来源标签非空 | 未测（改前是「压根没渲染」） | **过**（9 个标签元素全部 `empty:false`） | 新测，过了 |

**总评**：9 条里 **5 条过**（1、5、6、7、额外 1、额外 2 中的 6 条 —— 见下方口径），
**3 条不过**（2、3、4）。

> 口径说明：7 条主判据里 **4 过 3 不过**（与改前**总数一样**）；但**不过的根因变了**：
> 改前三条不过指向同一个根因「规则层把助手自己的话当成用户的承诺」，
> 改后这个根因**已被两本分开记修掉**（助手的话进了助手本、标签正确、面板标签渲染出来了），
> 剩下的是**另一个根因**：**规则层用户本册这一轮零新增**（模型先记 ⇒ 判重种子命中 ⇒ 静默跳过），
> 于是用户承诺拿不到「机器从你的话里抓到的承诺」这个标签，也拿不到 `（无期限）`/`（共享）` 标记。
> 另外冒出**一个新问题面**：助手本把模型的英文思考当承诺收了 4 条。

## 结论

| # | 判据 | 结论 | 一句话依据（读数） |
|---|---|---|---|
| 1 | 托管实例加载本仓源码 | **过** | 软链 + 同 inode `70:9007199256788435` + 4 个文件双路径同 sha256 + 启动日志里 `PROJ-PROBE … startedAt=1796532084205`（改后进程） |
| 2 | 规则层真机生效 | **不过** | 承诺入账了（`d1`），面板每行都有非空来源标签；但**没有**「机器从你的话里抓到的承诺」这条、`（无期限）`=0；规则层用户本册零新增（留痕里 3 个回合的「捕获」全是 `auto-assistant`） |
| 3 | 集体承诺 `（共享）` | **不过** | 入账了（`d3`，`dueHint=明天`，`source=model`），但 `（共享）`=0、标签是「我记的」 |
| 4 | 不该记的不记 | **不过** | 用户那句没被记成承诺 ✔；但该回合仍新增 1 条承诺欠账 `d6`（助手英文，`source=auto-assistant`） |
| 5 | 短唤起不刷屏 | **过** | 3 次注入落 3 个不同事件行（37/62/95）、同行两次的行数 = 0、assistant 12 条、页面 count=0 |
| 6 | 设置页排版 | **过** | `scrollWidth==clientWidth==584`、`scrollHeight==clientHeight==72`、`approxLines:4`、无溢出无截断 |
| 7 | 提问入口三态 | **过** | 折叠「查看待你回答的模型提问（还有 1 个）」→ 展开「关闭提问窗口」→ 关掉回到折叠 |
| 额外 1 | 刷新不闪旧问题 | **过** | 刷新后 8 秒 × 60ms 采样：待答入口按钮 0 次出现、无含旧问题的 pending 卡片；一条已答 + 一条已作废 |
| 额外 2 | 来源标签真的有字 | **过** | 9 个 `[data-role="debt-source"]` 全部 `empty:false` |

## 证据文件

### 已入库 `docs/measurements/`

| 文件 | 对应判据 |
|---|---|
| `2026-12-06-after-panel-msg2.png` | 判据 2 —— 第 2 句之后的「目标追踪」面板 |
| `2026-12-06-after-panel-msg3.png` | 判据 3 —— 集体承诺之后的面板 |
| `2026-12-06-after-panel-msg4.png` | 判据 4 —— 「这个按钮是灰色的」之后的面板 |
| `2026-12-06-after-settings.png` | 判据 6 —— 设置卡里改过的那句说明 |
| `2026-12-06-after-pending-collapsed.png` | 判据 7 —— 提问入口折叠态 |
| `2026-12-06-after-pending-open.png` | 判据 7 —— 提问浮窗展开态（按钮变「关闭提问窗口」） |
| `2026-12-06-after-reload-no-flicker.png` | 额外 1 —— 刷新后的页面（没有旧问题浮窗） |

### 未入库（`.work/after/`）

`a1-open.mjs` … `a10-three-states.mjs`（浏览器 10 轮）、`dump-ledger.mjs`、`dump-session.mjs`、
`dump-session2.mjs`、`host-evidence.sh`、各轮的 `*-out.txt` 原始 stdout、`shots/` 全部截图。

### 宿主侧产物（WSL，不入库）

- 账本：`/home/fg/.dsh/storages/dsh-goal-contract/ledger/session-ebcc83e1-6f7f-4bda-9eaa-ac022779b4df.jsonl`
- 承诺捕获留痕：`/tmp/goal-promise-capture.log`（本次新增段从第 1324 字节开始）
- 待答结算：`/home/fg/.dsh/storages/dsh-goal-contract/pending-settle/session-ebcc83e1-….json`
- 会话日志：`/home/fg/.dsh/sessions/--home-fg-test--/session-ebcc83e1-6f7f-4bda-9eaa-ac022779b4df/session.v4.jsonl.zstd`
- 宿主启动日志：`/home/fg/dsh-web-supervisor.log`

## 限制

1. **只测了托管 web**（WSL / `dsh web` / profile `web` / 端口 5601），**没测桌面版 DSH**（另一条代码路径）。
2. **只测了一个模型**（`DeepSeek-V4.1-Flash`，推理等级 High）。助手本那 4 条误收与「模型会输出英文思考」
   强相关；换模型结果可能不同。
3. **只测了 1 个会话、1 个 agent 预设（标准模式）、1 个工作区（test）**，没做交叉。
4. **判据 5 的「每回合最多一条」用事件行计数判的**（3 次注入落在 3 个不同事件行，同行两次的行数 = 0），
   不是逐回合抽象核对；本次 5 句用户话只对应到 3 次注入（首回合那条没进日志），原因未逐条追 —— 与改前那次同一条限制。
5. **判据 2/3 的根因判断是「读数 + 代码口径」的推断**，不是宿主自己打出来的日志：
   留痕里用户本册**零条目**（既无「捕获」也无「未过闸」）+ `promiseKnownSeedGroups` 把 `source=model`
   归到用户本 + `src/index.js` 里 `if (known.has(key)) continue;` 静默跳过 ⇒ 判重命中。
   **要坐实，需要在宿主里对这条分支打一行日志**（本次实测没有改任何代码，不能加）。
6. **本次实测没有改任何插件代码、没有 `git add/commit/push`**：`git status --porcelain` 与实测开始前**完全一致**
   （26 个 ` M` + 11 个 `??` = 10 个 `?? test/*` + 1 个 `?? docs/measurements/`，都是本批改动之前就有的；
   本次实测后的原始输出留在 `.work/after/git-status-after.txt`）；本次只新增了
   `docs/measurements/` 下的这份记录 + 7 张截图，以及 `.work/after/`（未入库）。
