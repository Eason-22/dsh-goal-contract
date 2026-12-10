# t90 · V6 WSL web 实测 C — 既有功能全量回归（**最终报告**）

> ⚠ **工具名口径修正（0.5.0 / t132，2026-12-10）**：本文件里出现的 `goal_contract` / `goal_item` / `goal_todo` / `goal_query` / `goal_claim`
> 都是 **0.4.0 时代的老工具名**。**原文照录、一个字未改**（它是当时的历史记录，改它就是伪造测量）。
> 0.5.0 起对外只有 **4 个工具 13 个动作**：`goal_lifecycle`（declare / amend / complete / status）、
> `goal_milestone`（add / accept / waive / list）、`goal_note`（add / list / settle）、`goal_ask`（ask / void）。
> 对照：`goal_contract(action:"amend")` → `goal_lifecycle(action="amend")`；`goal_contract(action:"add")` →
> `goal_milestone(action="add")`；`goal_item(action:"accept")` → `goal_milestone(action="accept")`；
> `goal_todo(action:"owe")` → `goal_note(action="add")`；`goal_todo(action:"settle")` → `goal_note(action="settle")`；
> `goal_query(what:"status")` / `what:"history"` → `goal_lifecycle(action="status")`；`what:"debts"` → `goal_note(action="list")`；
> `goal_claim` → **已删除**（对账语义并进 `goal_lifecycle` 的 declare / amend）。

- **任务**：t90 — V6：WSL web 实测 C（既有功能全量回归，改过与没改过都测）
- **验证者**：ver-1b（attempt 3，`9281a0e8-5ad0-460d-a32e-8fbfa698e81a`）
- **工作树**：`plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e`
- **时间**：2026-12-09 10:07 – 10:45 (+08:00)（attempt 3；attempt 1/2 的记录见 §6）
- **范围**：**只测 web**（WSL 托管实例 127.0.0.1:5601）。桌面客户端 / 桌面实例 / 桌面 profile / 主工作树源码**一律未动**。
- **结论**：**10 组里 8 组 pass、1 组部分、1 组未证（前提不成立）**；**legacy 回退真实生效已证**（审计行 `mode=legacy`）。两处未证/部分都写清了原因，**没有伪造通过**。

---

## 1. 环境与「跑的是工作树」的证明

| 项 | 读数 |
|---|---|
| 实例 | WSL `Ubuntu-22.04`，`dsh web --port 5601 --no-open` |
| **pid** | **112295**，起于 **Wed Dec 9 09:53:25 2026** ⇒ **晚于全部源码 mtime**（`src/detect-runtime.js` 09:39:20、`src/activity.js` 09:39:11、`src/tools.js` 08:21:19）✅ 跑的是当前字节 |
| 5601 监听 | `LISTEN 127.0.0.1:5601 users:(("MainThread",pid=112295))` ✅ |
| token | 现读 `46siwjvZWE3fnTulimy1rl08J-io75lha1qDA9p6EI4`（实例启动日志），带它请求根路径 **303** ✅ |
| **inode（跑的确实是工作树）** | profile 解析到的 `dist/client.js` inode **37154696926463377** / 921632 字节 ＝ 工作树那份；主工作树那份 **14918173767404282** / 865258 字节 ⇒ **不等** ✅ |
| dist 同步 | `node scripts/check-client-build.mjs` ⇒ **退出码 0**，源哈希 `8094d0748b1bab3a` |
| **本机全量回归（当前字节）** | **`npm test` ⇒ tests 2834 / pass 2833 / fail 0 / skipped 1 / 退出码 0**（42.0s）；skip 的仍是「真实 Cordis 里能挂载本插件」（本机缺 `@deepseek-ai/cordis`，环境跳过） |
| web 侧 dsh 版本 | 0.2.2-rc.2（≠ 桌面 0.2.2-rc.5 ⇒ 读数不代表桌面端） |
| 实例自带老问题 | `dsh-agent-teams` 激活失败（软链指向的目录不存在）—— 切前就有，未动 profile |

### 1.1 开跑前的安全闸（串会话的教训）

- 上轮三家（t87/t89/t90）共用一个实例**串过会话**（别家的提示词被塞进来还改了目标契约）。
- 本轮做法：① **静默窗口闸** —— 每 30s 扫一次账本，**连续 4 次（≈2 分钟）无他人写入**才放行（10:11:10 达成）；② **隔离会话** —— 每场都新建独立会话，且用**唯一标记**（`t90V6-独立会话-20260909` / `t90V6-L`）反查 sessionId，账本逐条按 sessionId 过滤。
- **本轮我的两场会话**：
  - `session-dd7db12c-4f0d-4cb9-8159-e2a59d4ddcb5`（标记 `t90V6-独立会话-20260909`）—— 14 条账本
  - `session-815ce80b-4695-408c-864e-7cc43c5bd0c7`（标记 `t90V6-L`）—— 18 条账本
- ⚠ **残留串会话的实况（如实记）**：在我 p1 那个页面里出现过一个**不是我发起的审批请求**（「允许本次操作使用 danger-full-access 权限：plugin_manager」），侧栏会话列表里也出现别人的会话（「声明 t87d4 终端」= ver-2 的 t87 会话）。⇒ **共享实例的会话可见性本身是串的**，本轮靠「独立会话 + 标记反查 + 账本按 sessionId 过滤」把证据隔离出来。

---

## 2. 十组逐项判定

| # | 组 | 判定 | 证据（插件自己写下的东西 + 页面原文） |
|---|---|---|---|
| ① | **7 个工具各真实调用一次** | ✅ **pass** | 工具返回原文（页面代码块，存 `blocks-07`/`snapshot-25/26/29/31`）：**declare**「目标契约已声明（revision 1）。目标：t90V6-独立会话-20260909；验收：node -v 能输出版本号、插件面板的三列能打开」/ **goal_ask**「问题已挂起（等用户回话；调用 id：call_2462c303b8034d7aaec12d6f）…状态：等待用户回答」/ **claim**「已记录一次「允许范围内的探索」（revision 不变，仍是 1）。理由：t90 web 实测：声明目标」/ **query status**「完成度：0/2（0%）[ ] 1. node -v 能输出版本号 [ ] 2. 插件面板的三列能打开」/ **amend**「目标契约已修订（revision 2，改动：acceptance）」/ **append**「已并入目标（append）：目标末尾追加了「本轮只做只读回归，不改实现」…revision 3」/ **milestone**+**round** 成功 / **accept**「里程碑 1 已完成（证据退出码 0）：node -v｜验收员通过：命令退出码为 0，输出 v24.15.0」/ **owe**「已记一条欠账（承诺）：t90 实测：把 web 端实测记录归档…欠账 id：d1-mxfiatoy」。账本 kind 统计（按 sessionId 过滤）：`declare / ack / ack-gate-armed / action / amend / capture-sample / card / milestone / owe / phase / queue / route / round / accept` 全部出现过。**queue/skip 的路由记录**：「目标路由：skip —— 桌面端不在本轮范围」。 |
| ② | **面板三列 + 顶部通栏** | ✅ **pass** | 三列**自己量的 DOM 坐标**（不引用别人写在旧会话里的读数）：`grid-template-columns: 523px 523px 523px`，容器 `x=294 y=144 width=1593`；三个 heading：**目标里程碑详情 / 未完结事项 / 目标和里程碑变更台账**；顶部通栏 `text "当前目标：t90V6-独立会话-20260909"`（y=101）。存 `panel-15-三列坐标.json` / `shot-28-面板三列.png` |
| ③ | **设置页三张卡读写** | ✅ **pass** | 设置页 heading 实测：`["设置","二审只记录、不拦截","抽取模型独立功能","轮次控制","检测器"]` —— **三张卡 + 第四张「检测器」卡都在**。**真写**：二审「超时」spinbutton **120 → 130 → 点该卡「保存」** → 页面出现插件自己写的成功文案「**已保存：二审已打开，每次验收会多调一次模型复核**」→ **改回 120 并保存** → 读回 `critic-config.json` = `timeoutMs: 120000`（**复原**） |
| ④ | **输入行同步 / 进度 / 铃铛抽屉** | ✅ **pass** | dock 行实测 `gb-dock-row gb-dock-row-v2` 三格 `235.172px 360.828px 60px`；**原生同步按钮点完变「已同步 · 待启动」**；进度 `progressindicator "1/3 已完成"`；**铃铛抽屉**：点开后抽屉正文「待答问题 / × / 请确认当前检测档位 / 只提交当前这一条提问，其余仍留在铃铛里 / 提交」—— 那个待答问题**正是我自己 goal_ask 挂的那个**；**作答一次**后按钮标签从「查看待你回答的模型提问（还有 1 个）」变成「**待答问题（已全部回答）**」 |
| ⑤ | **欠账自动捕获与豁免** | ⚠️ **部分**（捕获 pass / 豁免未证） | **捕获已证（两层）**：① **自动捕获** —— 面板「未完结事项」列自动长出 3 条「你说的待定」，来源标签分别是「**模型路由记下的待定**」「**机器从你的话里抓到的待定**」「机器从你的话里抓到的待定」；② **真欠账** —— `goal_todo(owe)` 真写出一笔，插件自己的账本里有 `owe | t90 实测：把 web 端实测记录归档`，面板里那行显示「**我欠你的** t90 实测：把 web 端实测记录归档 承诺 · 1 分钟 我记的」，插件自己的 `api/dsh-goal-contract/debts` 接口也返回了它。**豁免未证（原因说清）**：「不追究了」控件（`createDebtWaiveControls`，aria-label「不追究这条欠账」）只在**「未完结事项（一览）」欠账看板卡**（`data-role="debt-board-list"`）里渲染；该卡在本 web 布局里**没有挂载**（DOM 里 `debt-board-list` 计数 = **0**，页面只有 dashboard 的 `panel-col-debts` 合并列，是**只读行**）。穷举搜过 `[aria-label]` / `placeholder` / 按钮文字三处，`不追究|豁免` **全部 0 命中** ⇒ **该控件在此界面不可达，记未证，不伪造** |
| ⑥ | **原生目标同步开关** | ✅ **pass** | 点之前按钮 aria-label：「已创建目标，点此开启同步：本会话已创建目标，点此开启同步（把目标同步到 DSH 原生目标）」→ 点之后 dock 行变成「**已同步 · 待启动**」；插件自己写的 `native-sync.json` 里出现 `"session-43e4cf54-…": true`（上轮）与我这两场的会话条目。**一处如实说明**：该按钮此刻渲染尺寸是 **0×0**（dock 行被宿主压扁），我用 **DOM click**（同一个插件按钮、同一 handler）触发，随后以「dock 文本变成『已同步 · 待启动』」+ 插件写的状态文件为准 |
| ⑦ | **首次引导卡（如未看过）** | ❌ **未证（前提不成立）** | 插件自己的 `onboarding.json` = `{"seen": true, "seenAt": 1796629066907}` ⇒ **早就看过了**，插件不会再显示那张卡；新会话首屏正文里 `引导 / 开始使用 / 快速上手 / 第一次` **0 命中**。**按队长指示不动 seen 标记** ⇒ 如实记未证 |
| ⑧ | **空转拦截设置行仍在** | ✅ **pass** | 设置页正文原样：「**空转拦截** / 拦截越早越省 token 但越容易误拦，越晚越少误拦但空转多烧 token，需权衡。/ 第2/3轮提示，第4轮拦截 / 第3/4轮提示，第5轮拦截 / 第4/5轮提示，第6轮拦截 / 第3轮起每轮提示，不拦截 / 保存」—— 行与四个档位都在 |
| ⑨ | **legacy 模式可切回并生效** | ✅ **pass** | **档位（用插件自己的 `api/dsh-goal-contract/sentinel` GET 路由读，不拿 UI 文案当证据）**：切前 `mode:"active"` → 点设置页「切到老判定」后 `mode:"legacy"`（`available:true, consistent:true`）；设置页文案同步变成「检测器 / 当前模式：老判定 / 老判定：回到旧规则…/ 切到新判定」。**行为证据（审计行）**：我那场 `session-815ce80b…` 的 **turn=3 两行 `mode=legacy`**（`kind=message verdict=handled` / `kind=idle verdict=not-idle`），而 turn=1/2 是 `mode=active` ⇒ **切换在真机上真生效**。**复原**：`mode` 切回 **`active`**（GET 路由读回 `mode:"active"`，写盘 `updatedAt=1796783235525`），盘上 `sentinel/config.json` = `{"mode":"active"}` ✅ |
| ⑩ | **页面无错误条** | ✅ **pass** | 6 个错误关键词（`cannot get required service` / `authentication required` / `TypeError` / `ReferenceError` / `Unhandled` / `Cannot read properties`）在**每一份 snapshot** 里命中 **0 处**；共 **30 张截图**存档 |

---

## 3. legacy 回退的完整取证链（验收条「legacy 回退真实生效」）

```
① 切前（插件 GET 路由）：{"mode":"active","available":true,"consistent":true,
   "configFile":"/home/fg/.dsh/storages/dsh-goal-contract/sentinel/config.json"}
② 设置页点「切到老判定」：ok
③ 切后（同一 GET 路由）：{"mode":"legacy", ... "state":{"mode":"legacy", ...}}
④ 老判定下跑一个真实回合（页面消息「请只回一句：老判定档位下的普通回合。不调用任何工具。」）
⑤ sentinel/audit.jsonl（我这场 session-815ce80b…）：
     turn=1 kind=message mode=active  verdict=handled   action=none
     turn=1 kind=idle    mode=active  verdict=not-idle  action=continue
     turn=2 kind=message mode=active  verdict=handled   action=none
     turn=2 kind=idle    mode=active  verdict=not-idle  action=continue
     turn=3 kind=message mode=legacy  verdict=handled   action=none     ← ★
     turn=3 kind=idle    mode=legacy  verdict=not-idle  action=continue ← ★
⑥ 复原：POST 同一条路由 {"mode":"active"} → {"ok":true,"mode":"active","hotApplied":true,"writtenAt":1796783235525}
⑦ 读盘确认：sentinel/config.json = {"mode":"active","updatedAt":1796783235525} ✅
```

★ **第⑤步是行为证据**（审计行自己写的 `mode=legacy`），**不是** UI 上「当前模式：老判定」那句文案 —— 文案只作为第③步的辅证。

---

## 4. 未证项清单与原因（**收口前请照单核对**）

| 未证/部分项 | 判定 | 原因 | 要补它需要什么 |
|---|---|---|---|
| ⑤ 欠账**豁免**（「不追究了」控件） | **未证** | 该控件只在「未完结事项（一览）」欠账看板卡（`data-role="debt-board-list"`）里渲染，而**该卡在本 web 布局里没有挂载**（DOM 计数 0；页面只有 dashboard 的只读 `panel-col-debts` 合并列）。穷举 `[aria-label]`/`placeholder`/按钮文字三处均 0 命中 | 要么把欠账看板挂到某个可达位置，要么换个能看到它的宿主视图 |
| ⑦ 首次引导卡 | **未证（前提不成立）** | `onboarding.json` 已 `seen:true`，插件不会再显示该卡；按队长指示**不动 seen 标记** | 清 seen 标记（属改插件状态，需明确授权）后重开新会话 |
| ⑤ 欠账**豁免**之外的「欠账自动捕获」 | **pass** | —— | —— |
| ⑥ 原生目标同步按钮的**渲染尺寸为 0×0** | **观察（非未证）** | dock 行被宿主压扁导致该按钮零尺寸，我用 DOM click（同一按钮、同一 handler）触发，以 dock 文案变化 + 插件写的状态文件为准 | 若要求「真鼠标点击」，需要宿主把 dock 行展开 |

---

## 5. 证据清单（`docs/measurements/2026-12-08-web-regression-c/`）

- **脚本**（每轮一个，可重跑）：`lib.mjs` / `round-12`…`round-32`，另有 attempt-1 的 `round-01`…`round-11`；`node --check` 全部通过
- **snapshot 原文**：24 份 `snapshot-*.txt`（首屏 / 隔离会话首屏 / declare / goal_ask / 提问抽屉 / 已作答 / 面板三列 / 设置页 / 设置页写后 / 原生同步 / 老判定 / 老判定回合 / 复原 / 欠账区 / 未完结事项列 / 豁免穷举 …）
- **截图**：30 张 `shot-*.png`
- **结构化读数**：`panel-15-三列坐标.json`（三列坐标 + 顶部通栏 + heading）/ `settings-19-卡片.json`（四张卡 + 空转档位原文）/ `legacy-29-档位读数.json` + `legacy-30-复原读数.json`（三次 GET 路由读数）/ `waive-31-穷举.json` + `waive-32-欠账看板.json`（豁免控件穷举）/ `debts-22-欠账区.json` / `drawer-12-提问抽屉.json` / `diag-23-页面状态.json`
- **插件自己写下的痕迹**：账本 `session-dd7db12c-….jsonl`（14 条）/ `session-815ce80b-….jsonl`（18 条）/ `sentinel/audit.jsonl`（我这两场共 10 行，含 turn=3 的两行 `mode=legacy`）/ `sentinel/config.json` / `native-sync.json` / `critic-config.json`

---

## 6. attempt 1 / attempt 2 的记录（不重复劳动，也不掩盖）

- **attempt 1**（2026-12-08 23:08–23:30）：跑完了 10 组里的一部分（面板三列、设置页读写、空转行、无错误条、原生同步、legacy **切换动作**），但被队长叫停（三家串会话）。当时**遗留了 `sentinel/config.json = legacy`**（共享状态）⇒ 后来被别的 agent 复原成 `active`（23:31）。**attempt 1 的读数是旧字节上的**（当时 `src/tools.js` 还是 08:21 之前的版本），本报告不采信它作为收口依据。
- **attempt 2**（2026-12-09 08:17–08:30）：队长未放行（t87/t96 未收口、实例正被别人重启）⇒ 只做了**不碰共享实例**的活：`npm test` = **2823/2822/0/1**（当时字节）、`check-client-build` 退出 0、并确认共享档位已被复原为 `active`。
- **attempt 3**（本报告）：t87/t98 都干净收口后开跑，**所有读数都在当前字节上重取**。

---

## 7. 收口基线（供队长直接引用）

```
本机全量      ⇒ npm test = tests 2834 / pass 2833 / fail 0 / skipped 1 / 退出码 0（42.0s）
dist 同步     ⇒ node scripts/check-client-build.mjs 退出码 0（源哈希 8094d0748b1bab3a）
实例          ⇒ pid 112295 起于 09:53:25（晚于全部源码 mtime）；token 现读 46siwjvZ…（带它 303）
跑的是工作树  ⇒ dist/client.js inode 37154696926463377 == 工作树那份，≠ 主工作树 14918173767404282
十组判定      ⇒ ①pass ②pass ③pass ④pass ⑤部分（捕获pass/豁免未证）⑥pass ⑦未证(前提不成立)
                ⑧pass ⑨pass ⑩pass   —— 8 pass / 1 部分 / 1 未证
legacy 回退   ⇒ 审计行 turn=3 mode=legacy（行为证据）+ 复原后 config.json mode=active（读盘确认）
页面无错误条  ⇒ 24 份 snapshot 里 6 个错误关键词命中 0 处，30 张截图
```

★ **给收口的一条提醒**：看板提示「t88/t86 的 verdict 覆盖的字节已不存在」—— 核过了：`src/client.js` 自 t80（19:45:43）起**未再改过**，看板说的 sha256 变化是**相对 git HEAD**（HEAD 那份是 39a7a7d 的旧 dist）；真正在 t88 之后动过的是**服务端**三份（`src/tools.js` 08:21 = t97、`src/activity.js` + `src/detect-runtime.js` 09:39 = t101/t102），它们**不影响 dist**，但影响真机行为 —— 本轮 web 实测就是在**这批新字节**上做的。
