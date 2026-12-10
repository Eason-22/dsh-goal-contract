# 2026-12-06 承诺自动记账 · 托管 web 实例真机实测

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

2026-12-06（11:02–11:10，Asia/Shanghai）

## 版本

- 插件：`dsh-goal-contract` **0.3.0**（`package.json` 原文 `"version": "0.3.0"`）
- 源码：`git rev-parse --short HEAD` = **ccb0552**；本批改动**尚未提交**（工作树里 `src/debts.js` `src/index.js` `src/client.js` `src/sessionlog.js` `src/tools.js` `dist/client.js` `locale/*.json` 等 24 个文件已改未提交，`git status --porcelain` 有 24 条 ` M`）
- 被测的是**工作树当前状态**（不是某个 tag、不是 npm 版本）：宿主 profile 用 `link:` 软链直接指向本仓

## 环境

| 项 | 值 |
|---|---|
| 宿主类型 | **WSL 托管 web**（`dsh web`，hosted 模式）—— 不是用户的桌面版 DSH |
| 发行版 | Ubuntu-22.04（WSL2），kernel `6.6.114.1-microsoft-standard-WSL2` |
| DSH CLI | `/home/fg/.npm-global/bin/dsh`，`dsh --version` = **0.2.2-rc.2** |
| Node | **v24.15.0**（WSL 侧） |
| 实例端口 | **5601**（loopback）；Windows 侧 `127.0.0.1:5601` 由 wslrelay 桥接 |
| profile | `/home/fg/.dsh/profiles/web`（与桌面版 `desktop` profile 完全隔离） |
| 插件加载方式 | **`link:` 软链**：`/home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract` → `/mnt/c/.../plugins/dsh-goal-contract` |
| 会话 id | `session-3096747e-c6a5-4023-a93c-437122486656` |
| 浏览器 | ego lite 0.6.4.31（Chromium），workspace `test`，模型 `DeepSeek-V4.1-Flash` / 推理等级 High |

**没碰桌面版 DSH**：全程只操作 WSL 里的托管实例（端口 5601 / profile `web`），没有杀桌面版进程、没有改桌面版配置、没有在桌面版界面上点任何东西。

## 测什么

七条判据，逐条给「过 / 不过」，每条都写清**预期什么、怎么算对**：

| # | 判据 | 预期（怎么算对） |
|---|---|---|
| 1 | 托管实例加载的是**本仓源码** | 宿主侧证据三项：软链指向本仓 + 宿主路径与本仓 `src/index.js` / `dist/client.js` 同 sha256 + 启动日志里本插件的注册痕迹。**不接受**「应该生效」 |
| 2 | 规则层真机生效 | 新会话先立目标契约，再以用户身份发一句无句末标点、无时间词的口语承诺（`我回头把那个边界情况看一下`）；面板/账本里**出现一条承诺欠账**，来源标签是 `机器从你的话里抓到的承诺`，且带 `（无期限）` |
| 3 | 集体承诺 | 再发 `我们明天把那个跑一下` ⇒ 入账且带 `（共享）` |
| 4 | 不该记的不记 | 再发 `这个按钮是灰色的` ⇒ **不新增**承诺欠账 |
| 5 | 每回合短唤起不刷屏 | 注入的唤起**每回合最多一条**；自动续跑轮不念 |
| 6 | 设置页文案排版 | 改过的两句说明**不折行到出界、不截断、不溢出**（用 `scrollWidth/clientWidth`、`scrollHeight/clientHeight` 判定） |
| 7 | 提问入口按钮仍在 | 挂一张真提问卡后，输入框上方出现 `查看待你回答的模型提问（还有 N 个）`；点开变 `关闭提问窗口`；再点关掉回到折叠态 |

## 怎么跑的

别人照着能重跑。

### 0. 启动托管实例（文档 `docs/web-dev-instance.md` 第 3 节）

```bash
# 脚本在 .work/realmachine/start-instance.sh（等价于文档 §3.1+§3.2）
wsl.exe -d Ubuntu-22.04 -- bash /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.work/realmachine/start-instance.sh
```

它做的事：把工作区 `scripts/dsh-web-dev/{restart-web.sh,supervise-web.sh}` 复制到 `/home/fg/` 并 `chmod +x` → 若守护循环没在跑就 `setsid nohup /home/fg/supervise-web.sh` → 等 5601 监听 → 打印进程/软链/inode/sha256/token。

### 1. 浏览器（ego-browser，托管 web 实例）

脚本在 `.work/realmachine/ego/round-01.mjs` … `round-12.mjs`，每个都是独立一轮：

```bash
cd /c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract
ego-browser nodejs -e "await import('file:///C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.work/realmachine/ego/round-01.mjs')"
```

token 不写死在脚本里：`round-01.mjs` 从 `\\wsl.localhost\Ubuntu-22.04\home\fg\dsh-web-supervisor.log` 现读最后一次 `dsh web: http://127.0.0.1:5601/?token=…`（token 每次重启都会变）。

主要几轮：

| 脚本 | 做什么 |
|---|---|
| `round-01.mjs` | 打开页面、snapshot、截图（映射 UI 结构） |
| `round-03.mjs` | 开侧边栏 → 落到「新建会话」落地页 |
| `round-04.mjs` | 发第 1 句（让 agent 调 `goal_lifecycle(action:"declare")` 立契约） |
| `round-05.mjs` | 发第 2 句 `我回头把那个边界情况看一下` → 切「目标追踪」页签读面板 |
| `round-08.mjs` | 发第 3 句 `我们明天把那个跑一下`、第 4 句 `这个按钮是灰色的`，每句后各读一次面板 |
| `round-09/10/11.mjs` | 读欠账行的 DOM/来源标签；打开设置卡读 `route-extract-cap` 的排版 |
| `round-12.mjs` | 让 agent 调 `goal_ask` 挂真问题 → 验提问入口按钮的开/关 |

### 2. 服务端读数（账本 + 承诺捕获留痕 + 会话日志）

```bash
wsl.exe -d Ubuntu-22.04 -- bash /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.work/realmachine/check-ledger.sh      # 账本条目
wsl.exe -d Ubuntu-22.04 -- bash /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.work/realmachine/check-session-log.sh # 捕获留痕 + 短唤起计数
wsl.exe -d Ubuntu-22.04 -- bash /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.work/realmachine/count-nudge.sh
node .work/realmachine/nudge-per-turn.mjs   # 每次唤起落在第几行（判断是否同回合重复）
```

## 原始读数

### 判据 1 · 托管实例加载的是本仓源码 —— **过**

`start-instance.sh` 原文输出：

```
=== 启动后状态 ===
--- 端口 ---
LISTEN 0      511        127.0.0.1:5601       0.0.0.0:*    users:(("MainThread",pid=2429,fd=23))
--- 进程（真实命令行） ---
2429 node /home/fg/.npm-global/bin/dsh web --port 5601 --no-open
--- 守护循环数（应为 1） ---
1
--- 软链（宿主加载的是源码还是拷贝） ---
lrwxrwxrwx 1 fg fg 97 Nov 25 20:31 /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract -> /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract
/mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract
--- 软链目标与本仓是不是同一个 inode ---
70:1688849862310257 /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract/src/index.js
70:1688849862310257 /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/src/index.js
--- src/index.js 哈希（宿主路径 vs 本仓） ---
6b77a024856a5f826514f018178f702ae5424403c0358e5d71dc53586a83cc98  /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract/src/index.js
6b77a024856a5f826514f018178f702ae5424403c0358e5d71dc53586a83cc98  /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/src/index.js
--- dist/client.js 哈希（宿主路径 vs 本仓） ---
94f982d65263173b60d23dbf75d3ba7326b7caee430233e99253385d25d5498e  /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract/dist/client.js
94f982d65263173b60d23dbf75d3ba7326b7caee430233e99253385d25d5498e  /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/dist/client.js
--- 插件版本 ---
  "version": "0.3.0",
--- token ---
http://127.0.0.1:5601/?token=9QJeOC2Wq6sH4QSL3aqo9mYQOelABiCFjXGLAtnR5KE
```

宿主侧启动日志（`/home/fg/dsh-web-supervisor.log` 最近一次启动块）里有本插件自己的注册探针：

```
[dsh-goal-contract][PROJ-PROBE] event="register" outcome="resolved" promiseResolved=true promiseRejected=false registryFound=true registryHasRegister=true startedAt=1796526103684 registeredAt=1796526103684 …
```

（`PROJ-PROBE` 这段字符串只存在于本仓 `src/index.js` / `src/projection.js`，见 `ops_grep`：`src/index.js: count=1`、`src/projection.js: count=3`。）

当前启动块内 **0 条** `did not activate`、**0 条** `EADDRINUSE`。

### 判据 2 · 规则层真机生效 —— **不过（部分过）**

**过了的部分**：契约先立起来了（第 1 句用户话），面板上确实多了一条承诺欠账。

第 1 句用户话（原文）：

```
这是一次真机验证。请只做一件事：调用 goal_lifecycle(action:"declare") 声明一个目标契约。objective 写「在托管 web 实例上验证承诺自动记账」；acceptance 写一条验收条，标题「面板上出现一条来源标签为机器从你的话里抓到的承诺的承诺欠账」，里程碑写「面板上出现一条来源标签为机器从你的话里抓到的承诺的承诺欠账」。声明完把工具返回原文贴出来，不要做别的动作。
```

agent 回复原文（面板快照）：

```
text "目标契约已声明（revision 1）。目标：在托管 web 实例上验证承诺自动记账；验收：面板上出现一条来源标签为机器从你的话里抓到的承诺的承诺欠账。后续所有改动都要落在这份契约里；要改它请调用 goal_contract（action:"amend"）并写清理由。（未联动原生目标（disabled））"
```

第 2 句用户话（原文，无句末标点、无时间词）：

```
我回头把那个边界情况看一下
```

面板「未完结事项」里多了两条（`round-09` 读到的 DOM 叶子文本原文）：

```
"我欠你的"
"用户以后会亲自查看那个边界情况。"
"承诺 · 2 分钟"
"我欠你的"
"回头把那个边界情况检查一下"
"承诺 · 2 分钟"
```

账本原文（`/home/fg/.dsh/storages/dsh-goal-contract/ledger/session-3096747e-c6a5-4023-a93c-437122486656.jsonl`）：

```
{"kind":"owe","reason":"回头把那个边界情况检查一下","by":"model","debt":{"id":"d1-mxb9cp9p","type":"promise","content":"回头把那个边界情况检查一下","evidence":"原话：「我回头把那个边界情况看一下」","dueHint":"回头（待用户确认具体时间）","source":"model","check":""}}
{"kind":"owe","reason":"用户以后会亲自查看那个边界情况。","by":"auto","debt":{"id":"d2-mxb9cqh6","type":"promise","content":"用户以后会亲自查看那个边界情况。","evidence":"原话：「I'll look at that edge case later」","dueHint":"","source":"auto","check":""}}
```

**不过的三点（都有读数）**：

1. **来源标签 `机器从你的话里抓到的承诺` 在面板上根本没渲染出来。**
   `round-11` 对整页做了三路探针（可见文本节点 / `title` 属性 / `aria-label`）：

   ```
   === A. 来源标签渲染探针 ===
   {
    "visibleTextNodes": [
     { "text": "面板上出现一条来源标签为机器从你的话里抓到的承诺的承诺欠账", "parentTag": "SPAN" },   ← 我自己写的里程碑标题
     { "text": "面板上出现一条来源标签为机器从你的话里抓到的承诺的承诺欠账", "parentTag": "SPAN" },   ← 我自己写的验收点标题
     { "text": "这是一次真机验证。请只做一件事：调用 goal_lifecycle(action:\"declare\") 声明一个目标契约。objective 写「在托管 web 实例上验证承诺自动记账」；acceptance 写一条验收条，标题「面板上出现一条来源标签为机器从你的话里抓到的承诺的", "parentTag": "SPAN" }  ← 我自己发的第 1 句
    ],
    "titleAttrs": [],
    "ariaLabels": [
     { "tag": "INPUT", "aria": "里程碑 / 阶段：面板上出现一条来源标签为机器从你的话里抓到的承诺的承诺欠账" },
     { "tag": "INPUT", "aria": "验收点：面板上出现一条来源标签为机器从你的话里抓到的承诺的承诺欠账" }
    ],
    "sampleRowHtml": "<div data-role=\"panel-dashboard\" …>"
   }
   ```

   也就是说：页面里出现「机器从你的话里抓到的承诺」的地方**全部是我自己写的里程碑/验收点/输入文本**，欠账行上**一条也没有**（`titleAttrs` 为空）。欠账行只渲染了 `我欠你的`（分组标签）+ content + `承诺 · N 分钟`。
   代码侧：`src/client.js:2240` 算出了 `sourceLabel`，渲染在 `src/client.js:8322` 的 `data-role="debt-source"`；但面板这一版（`panel-dashboard` / 「未完结事项」）走的是 `src/client.js:11736` 那条渲染路径，**没有把 `sourceLabel` 挂上去**。

2. **`（无期限）` 标记没有出现在这条承诺上。**
   `round-08` 的计数（STATE-A，MSG2 之后）：`COUNTS {"机器从你的话里抓到的承诺":4,"（无期限）":0,"（共享）":0,…}`。
   规则层那条 `d2` 的 content 是 `用户以后会亲自查看那个边界情况。`——**尾巴上没有任何标记**；`d1`（模型自己记的）也���有。
   原因看得见：`d2` 的 evidence 是 `原话：「I'll look at that edge case later」`——规则层抓到的**原句是模型自己的英文思考**，里面有 `later`（有时间词）⇒ `noDeadline=false` ⇒ 不标 `（无期限）`。而**用户的中文原句** `我回头把那个边界情况看一下` 是被 **模型**（`source=model`）记的，标记只在规则层那一路加。

3. **一句话被记了两遍（规则层 + 引导层撞车）。**
   同一句用户话产生了两条承诺欠账：`d1`（model，`回头把那个边界情况检查一下`）与 `d2`（auto，`用户以后会亲自查看那个边界情况。`）。
   承诺捕获留痕（`/tmp/goal-promise-capture.log`）原文：

   ```
   2026-12-06T03:04:25.868Z 未过闸（未入账）2 条：G6:我回头把那个边界情况看一下 that's a promise: "I'll look at that edge case l | G4:I should handle the current message: record the promise via goal_todo owe
   2026-12-06T03:04:25.868Z 捕获 1 条：用户以后会亲自查看那个边界情况。
   ```

   `G6`（判重）把用户那句中文判成重复（因为模型已经先记了 `d1`），于是规则层转而把**模型自己的英文思考** `I'll look at that edge case later` 当成承诺收了进来 —— 而它的来源标签会叫「机器从你的话里抓到的承诺」（= 用户的话），与事实不符。

### 判据 3 · 集体承诺 —— **不过**

第 3 句用户话（原文）：

```
我们明天把那个跑一下
```

面板（`round-08` STATE-B）：

```
COUNTS {"机器从你的话里抓到的承诺":4,"（无期限）":0,"（共享）":0,"你说的待定":3,"我欠你的":3}
ROWS   ["你说的待定","我欠你的","你说的待定","我欠你的","我欠你的","你说的待定"]
```

账本原文：

```
{"kind":"owe","reason":"明天把前面说的那个（边界情况检查）跑一下","by":"model","debt":{"id":"d3-mxb9eogt","type":"promise","content":"明天把前面说的那个（边界情况检查）跑一下","evidence":"原话：「我们明天把那个跑一下」","dueHint":"明天","source":"model","check":""}}
```

**入账了（这一半过）**，但：

- 来源是 `model`（模型自己记的），**不是**规则层；
- **`（共享）` 标记没出现**（`（共享）` 计数 = 0）——`shared` 标记同样只在规则层那一路加，而这一句被规则层判重/判闸挡掉了（留痕原文：`2026-12-06T03:05:59.105Z 未过闸（未入账）3 条：G6:我们明天把那个跑一下.… | G6:我回头把那个边界情况看一下" but I already handled that in a previous turn | G6:明天把那个跑一下.User: "我们明天把那个跑一下" promise: run "that" tomorrow. Record as promise`）。

### 判据 4 · 不该记的不记 —— **不过**

第 4 句用户话（原文，纯现状陈述）：

```
这个按钮是灰色的
```

面板（`round-08` STATE-C）：

```
COUNTS {"机器从你的话里抓到的承诺":4,"（无期限）":2,"（共享）":0,"你说的待定":4,"我欠你的":5}
ROWS   ["你说的待定","我欠你的","I should do something concrete: check the workspace for the panel code and see which but（无期限）","我欠你的","I'll respond: treat as status report not recorded as promise (it's 现状)（无期限）","你说的待定","我欠你的","你说的待定","我欠你的","我欠你的","你说的待定"]
```

账本原文（**这回合新增了两条承诺欠账**）：

```
{"kind":"owe","reason":"I'll respond: treat as status report not recorded as promise (it's 现状)（无期限）","by":"auto","debt":{"id":"d4-mxb9fazz","type":"promise","content":"I'll respond: treat as status report not recorded as promise (it's 现状)（无期限）","evidence":"原话：「I'll respond: treat as status report not recorded as promise (it's 现状)」","dueHint":"","source":"auto","check":""}}
{"kind":"owe","reason":"I should do something concrete: check the workspace for the panel code and see which but（无期限）","by":"auto","debt":{"id":"d5-mxb9fbt7","type":"promise","content":"I should do something concrete: check the workspace for the panel code and see which but（无期限）","evidence":"原话：「I should do something concrete: check the workspace for the panel code and see which but」","dueHint":"","source":"auto","check":""}}
```

承诺捕获留痕原文：

```
2026-12-06T03:06:26.828Z 未过闸（未入账）1 条：G4:I'll ask in body briefly but the harness warns questions in body never get answere
2026-12-06T03:06:26.828Z 捕获 2 条：I'll respond: treat as status report not recorded as promise (it's 现状)（无期限） | I should do something concrete: check the workspace for the panel code and see which but（无期限）
```

**两条都不是用户的话，是模型自己的英文思考/回复**；其中一条字面写着「not recorded as promise」也被记成了承诺。`（无期限）` 标记出现了（2 次），但它标在**错误的条目**上。

结论：用户那句「这个按钮是灰色的」**没有**被记成承诺（用户侧规则是对的），但**这一回合仍然新增了 2 条承诺欠账**，内容全是助手自己的文字。

### 判据 5 · 每回合短唤起不刷屏 —— **过**

会话日志 `/home/fg/.dsh/sessions/--home-fg-test--/session-3096747e-c6a5-4023-a93c-437122486656/session.v4.jsonl.zstd` 解压后（235112 字节，117 行）：

```
=== 短唤起正文「就用 goal_todo(action:"owe", type:"promise") 记进账本」出现次数 ===
4
=== assistant 条数（模型步） ===
11
```

逐行定位（`node .work/realmachine/nudge-per-turn.mjs`）：

```
总行数 = 117
注入#1  行37
注入#2  行56
注入#3  行83
注入#4  行97
短唤起注入总次数 = 4
含 assistant 的行数（模型步近似） = 11
```

- 4 次注入**分别落在 4 个不同的事件行**（37 / 56 / 83 / 97），**没有任何一行出现 2 次** ⇒ 每回合最多一条，不刷屏；
- 会话里一共 11 条 assistant 消息（模型步），唤起只有 4 条 ⇒ 工具调用/自动续跑的那些模型步**没有**被念唤起；
- 短唤起在**页面上不显示**（`round-12` 读 `document.body.innerText`：`{"count":0,"hasText":false}`）⇒ 没有刷到用户眼前。

### 判据 6 · 设置页文案排版 —— **过**

点「设置」（`aria-label="打开设置（二审与轮次控制）"）打开插件设置卡后，`round-11` 读到改过的那句说明的排版读数：

```
=== B1. route-extract-cap 排版读数 ===
{
 "found": true,
 "text": "抽取模型今天负责四件事：把用户这一轮的话归到某条验收条上（自动目标卡）、判断用户这句话是不是在回答某条挂起的问题、判断这条发言算不算「没达到预期」（轮次控制的软提示）、判断这一轮是不是空转（空转哨兵）。承诺与尾巴的自动记账是纯代码，不走这个模型；验收与审批的二审复核走的是「二审」那一组模型。",
 "clientWidth": 808,
 "scrollWidth": 808,
 "clientHeight": 54,
 "scrollHeight": 54,
 "w": 808,
 "h": 54,
 "whiteSpace": "normal",
 "overflow": "visible",
 "overflowWrap": "anywhere",
 "wordBreak": "normal",
 "textOverflow": "clip",
 "overflowsHorizontally": false,
 "clippedVertically": false
}
=== B2. 所有「抽取模型…」说明的排版读数 ===
[ { "text": "抽取模型今天负责四件事：…（同上全文）", "clientWidth": 808, "scrollWidth": 808,
    "clientHeight": 54, "scrollHeight": 54, "w": 808, "h": 54,
    "overflowsHorizontally": false, "clippedVertically": false,
    "whiteSpace": "normal", "overflowWrap": "anywhere", "lineHeight": "18px", "approxLines": 3,
    "parentWidth": 836, "parentOverflow": "visible" } ]
```

页面 snapshot 里那句说明**全文都在**（没有被截断）：

```
text "抽取模型今天负责四件事：把用户这一轮的话归到某条验收条上（自动目标卡）、判断用户这句话是不是在回答某条挂起的问题、判断这条发言算不算「没达到预期」（轮次控制的软提示）、判断这一轮是不是空转（空转哨兵）。承诺与尾巴的自动记账是纯代码，不走这个模型；验收与审批的二审复核走的是「二审」那一组模型。"
```

判读：文字**换行到 3 行**（`lineHeight 18px` × 3 = 54px = `clientHeight`），`scrollWidth == clientWidth`（808）、`scrollHeight == clientHeight`（54）⇒ **没有横向溢出、没有纵向截断**。另一句（`抽取模型：把用户这一轮的话归到某条验收条上…`）在同一张卡里也完整渲染（`round-09` 的 snapshot 里可见全文）。

### 判据 7 · 提问入口按钮仍在 —— **过**

在同一个托管会话里让 agent 挂了一张**真提问卡**（agent 真的调了 `goal_ask`）：

```
请只调用 goal_ask 这一个工具挂起一个问题，不要做别的动作：questions=[{"id":"q1","question":"真机验证：托管 web 实例监听的端口号是多少？"}]。调完把工具返回原文贴出来。
```

`round-12` 的读数（原文）：

```
=== 判据7① 折叠态（应出现「查看待你回答的模型提问（还有 N 个）」） ===
[ { "tag": "BUTTON", "text": "查看待你回答的模型提问（还有 1 个）", "aria": "", "visible": true } ]
=== 点开浮窗 = true
=== 判据7② 展开态（应变成「关闭提问窗口」） ===
[ { "tag": "BUTTON", "text": "关闭提问窗口", "aria": "", "visible": true } ]
=== 关闭浮窗 = true
=== 判据7③ 关闭后（应回到折叠态） ===
[ { "tag": "BUTTON", "text": "查看待你回答的模型提问（还有 1 个）", "aria": "", "visible": true } ]
```

三态都读到了，数字 N = 1 与挂的问题数一致。

## 结论

| # | 判据 | 结论 | 一句话依据（读数） |
|---|---|---|---|
| 1 | 托管实例加载本仓源码 | **过** | 软链 + 同 inode `70:1688849862310257` + `src/index.js` 双路径同 sha256 `6b77a024…3cc98` + 启动日志里本插件 `PROJ-PROBE event="register" outcome="resolved"` |
| 2 | 规则层真机生效（承诺入账 + 来源标签 + `（无期限）`） | **不过（只过了「入账」这一半）** | 承诺欠账确实多了一条，但来源标签 `机器从你的话里抓到的承诺` **面板上根本没有渲染**（`titleAttrs: []`，可见文本里 3 处全是我自己写的里程碑/验收点/输入）；`（无期限）` 计数 = 0；用户那句是被**模型**记的（`source=model`），规则层那条（`source=auto`）抓的原句是模型自己的英文 `I'll look at that edge case later` |
| 3 | 集体承诺（`（共享）`） | **不过** | 入了账（`d3-mxb9eogt`，`source=model`，evidence `原话：「我们明天把那个跑一下」`），但 `（共享）` 计数 = 0；规则层这条被 G6 判重挡掉（留痕 `03:05:59.105Z 未过闸 3 条`） |
| 4 | 不该记的不记 | **不过** | 用户那句「这个按钮是灰色的」本身没被记，但**这一回合新增了 2 条承诺欠账**（`d4` / `d5`，`source=auto`），内容全是助手自己的英文（`I'll respond: treat as status report not recorded as promise (it's 现状)（无期限）`、`I should do something concrete: …but（无期限）`） |
| 5 | 每回合短唤起不刷屏 | **过** | 唤起注入 4 次，落在 4 个不同事件行（37/56/83/97），**无一行两条**；同期 assistant 消息 11 条 ⇒ 自动续跑/工具调用步没被念；页面上也不显示（`count:0`） |
| 6 | 设置页文案排版 | **过** | `scrollWidth==clientWidth==808`、`scrollHeight==clientHeight==54`、`approxLines:3`、`overflowsHorizontally:false`、`clippedVertically:false`，全文在 snapshot 里完整可见 |
| 7 | 提问入口按钮 | **过** | 折叠 `查看待你回答的模型提问（还有 1 个）` → 展开 `关闭提问窗口` → 关闭回到折叠，三态都读到 |

**总评：7 条里 4 条过（1、5、6、7），3 条不过（2、3、4）。**

不过的三条指向**同一个根因**（不是三个独立 bug）：

> **规则层抓的候选句不限于用户的话。** 证据是留痕里被记下的 `evidence` 全是助手的英文（`I'll look at that edge case later` / `I'll respond: treat as status report not recorded as promise` / `I should do something concrete: …`），以及 `G4` / `G6` 闸上挂着的候选句形如 `我回头把那个边界情况看一下 that's a promise: "I'll look at that edge case l`（用户句 + 助手句拼在一起）。

连带的两个后果：

1. **规则层和引导层撞车 ⇒ 同一句记两遍。** 引导层（每回合短唤起）让模型在同一回合内先 `goal_todo(owe)` 记了 `d1`；回合末规则层再跑时，`G6`（判重）看到 `known` 里已有 `原话：「我回头把那个边界情况看一下」` ⇒ 用户那句被判重复跳过，规则层转而收了助手自己的英文 ⇒ 于是「用户那句」显示为 `source=model`（无标记），而「机器抓到的」那条其实是助手的句子（`（无期限）` 因为 `later` 也不成立）。
2. **来源标签没落到面板上。** `src/client.js` 里 `sourceLabel` 算出来了（`src/client.js:2240`），但「未完结事项」这一版渲染路径（`src/client.js:11736`）没挂 `data-role="debt-source"` ⇒ 即便 `source='auto'`，用户也看不到「机器从你的话里抓到的承诺」这行字。

这两条**都不是本次实测环境的问题**，是代码行为；本次实测**没有改任何代码**（遵守纪律）。

## 证据文件

### 截图（已入库 `docs/measurements/`）

| 文件 | 对应判据 |
|---|---|
| `docs/measurements/2026-12-06-promise-capture-panel.png` | 判据 2/3/4 ——「目标追踪」页签的「未完结事项」列表（含 5 条承诺欠账 + `（无期限）` 标记） |
| `docs/measurements/2026-12-06-promise-capture-negative-case.png` | 判据 4 —— 发完「这个按钮是灰色的」之后的同一面板 |
| `docs/measurements/2026-12-06-promise-capture-settings.png` | 判据 6 —— 设置卡里改过的那句说明 |
| `docs/measurements/2026-12-06-promise-capture-pending.png` | 判据 7 —— 提问浮窗展开态（按钮变「关闭提问窗口」） |

完整一轮截图（未入库，`.work/realmachine/shots/`）：`round-01-home.png` … `round-12-pending-closed.png`。

### 脚本（未入库，在 `.work/realmachine/`）

| 文件 | 作用 |
|---|---|
| `start-instance.sh` | 按文档 §3 启动托管实例 + 打印软链/inode/sha256/token |
| `check-log.sh` | 实例稳定性（进程数 / 端口 / 启动块失败字样计数）+ 捕获留痕 |
| `check-ledger.sh` | 账本条目（`kind:"owe"` 的 source / check / content / evidence / dueHint） |
| `check-session-log.sh` | 解压会话日志 + 统计唤起次数 + 账本汇总 |
| `count-nudge.sh` | 唤起与正文计数的分项统计 |
| `nudge-per-turn.mjs` | 每次唤起落在第几行（判断是否同回合重复） |
| `ego/round-01.mjs` … `ego/round-12.mjs` | 浏览器 12 轮（打开页面 / 截图 / snapshot / 点按钮 / 填表单） |
| `round-10-out.txt`、`round-11-stdout.txt`、`round-12-out.txt` | 对应轮的原始 stdout 读数（未入库） |

### 宿主侧产物（WSL，不入库）

- 账本：`/home/fg/.dsh/storages/dsh-goal-contract/ledger/session-3096747e-c6a5-4023-a93c-437122486656.jsonl`
- 承诺捕获留痕：`/tmp/goal-promise-capture.log`
- 会话日志：`/home/fg/.dsh/sessions/--home-fg-test--/session-3096747e-c6a5-4023-a93c-437122486656/session.v4.jsonl.zstd`（解压副本 `/tmp/session-3096747e-….jsonl`、`/tmp/nudge-count-evidence.txt`）
- 宿主启动日志：`/home/fg/dsh-web-supervisor.log`

## 限制

1. **只测了托管 web（WSL / `dsh web` 0.2.2-rc.2 / Node 24.15.0），没测桌面版 DSH。** 桌面版是 `restartMode: app`、另一条代码路径，两边不互相担保。
2. **只测了一个模型**（`DeepSeek-V4.1-Flash`，推理等级 High）。判据 2/3/4 的偏差都跟**助手会输出英文思考**强相关；换模型（尤其不吐 reasoning 的）结果可能不同。但「面板不渲染来源标签」（判据 2 第 1 点）与模型无关。
3. **只测了 1 个用户会话、1 个 agent 预设（标准模式）、1 个工作区（test）。** 没做多会话 / 多预设 / 不同 provider 的交叉。
4. **判据 5 的「每回合最多一条」是用事件行计数判的**（4 次注入落在 4 个不同事件行），不是用「回合」这个抽象概念逐一回合核对；本会话 5 句用户话只对应到 4 次注入（首回合那条没进日志），原因未逐条追。结论「不刷屏 / 自动续跑步不念」成立（4 < 11 条 assistant 消息，且无一行两条）。
5. **「折行」是按「文字换行但没有溢出/截断」判的**（`scrollHeight == clientHeight` 且 `approxLines: 3`）。没有在更窄的窗口宽度下复测；窗口宽 808px 时这句是 3 行。
6. **本记录里的账本/日志读数是 2026-12-06 11:02–11:10 这一次的**。托管实例的 `/home/fg/.dsh/sessions/` 里堆着**历史会话**（本次打开时首页有一条历史报错横幅：`session-fa8a0a66… contains event type "goal-contract/state" … unknown to this harness`）——那是**本次实测之前**由旧版本插件写下的会话日志，与本批改动无关，但说明该事件类型仍会让**老会话**在当前宿主上打不开。
7. **本次实测没有改任何代码、没有 `git add/commit/push`。** 上面「不过」的三条只报现象，**修法由主代理决定**。
