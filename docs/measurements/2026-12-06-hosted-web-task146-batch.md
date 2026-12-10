# 2026-12-06 · 托管 web 真机验收：界面三处修复 ＋ 位置对调 ＋ 记账补来源

> ⚠ **工具名口径修正（0.5.0 / t132，2026-12-10）**：本文件里出现的 `goal_contract` / `goal_item` / `goal_todo` / `goal_query` / `goal_claim`
> 都是 **0.4.0 时代的老工具名**。**原文照录、一个字未改**（它是当时的历史记录，改它就是伪造测量）。
> 0.5.0 起对外只有 **4 个工具 13 个动作**：`goal_lifecycle`（declare / amend / complete / status）、
> `goal_milestone`（add / accept / waive / list）、`goal_note`（add / list / settle）、`goal_ask`（ask / void）。
> 对照：`goal_contract(action:"amend")` → `goal_lifecycle(action="amend")`；`goal_contract(action:"add")` →
> `goal_milestone(action="add")`；`goal_item(action:"accept")` → `goal_milestone(action="accept")`；
> `goal_todo(action:"owe")` → `goal_note(action="add")`；`goal_todo(action:"settle")` → `goal_note(action="settle")`；
> `goal_query(what:"status")` / `what:"history"` → `goal_lifecycle(action="status")`；`what:"debts"` → `goal_note(action="list")`；
> `goal_claim` → **已删除**（对账语义并进 `goal_lifecycle` 的 declare / amend）。

> task-146。**本轮一个字代码都没改**：`src/**`、`test/**`、`dist/**`、README、CHANGELOG、package.json、locale 全部未动。
> 原始读数一律贴原文；「看着没问题」不算读数；**没跑到的写成「跑不了 + 为什么」，不写成过**。

## 日期

2026-12-06（实测当天 15:21–15:47，WSL 托管 web 实例；实例在 **15:23:26** 用实例自己的 `restart-web.sh` 重启过一次）

## 版本

- 插件：`plugins/dsh-goal-contract`，`package.json` version **0.3.0**（未发布；工作区有未提交改动）
- 被测源码 commit：HEAD = `ccb05521f3a3f763ca0da46bdad16e6e1ed1226c`（2026-12-06 08:20:44 +0800 「修复：不再往会话日志写自定义事件」），**本批改动在工作树里未提交**
- 被测的五个文件（工作区侧 sha256 前 16 位）：

  | 文件 | sha256（前 16 位） | 字节 | mtime |
  |---|---|---|---|
  | `src/client.js` | `3bbc6e709cab96d4` | 748141 | 2026-12-06 15:15:44 |
  | `dist/client.js` | `cc74ec9301908909` | 790491 | 2026-12-06 15:20:00 |
  | `src/ledger.js` | `a114ef696108a9f8` | 179486 | 2026-12-06 15:14:18 |
  | `src/index.js` | `51a28713dfd6c120` | 796848 | 2026-12-06 15:13:16 |
  | `src/debts.js` | `63703feb5d99df8c` | 207027 | 2026-12-06 14:46:50 |

## 环境

- 宿主类型：**WSL 托管 web 实例**（`dsh web`，`restartMode: command` + `restartCommand: /home/fg/restart-web.sh`）
- 发行版：WSL **Ubuntu-22.04**（宿主侧 Windows）
- 端口：**5601**；访问入口 `http://127.0.0.1:5601/?token=2tit4mo-M8YBLYOEkL_Z8lGi-GF-uzS705-ZEXi2ocU`（重启后新 token）
- 插件加载方式：**`link:` 软链到工作区源码**
- 浏览器自动化：ego-browser 0.6.4.31（Chromium 158）驱动真实页面；脚本在 `.work/task-146/`（**未入版本库**）
- **用户桌面版 DSH 全程未参与**（没杀进程、没改配置、没重启它；它与本实例 profile/端口/状态目录隔离）
- **没给 `dsh web` 加 `--host`；没另起第二个实例**（全程只有 1 个 `dsh web` 进程 + 1 个 `supervise-web.sh` 守护循环）

### 宿主加载证据（四层，缺一不可）

**① 软链**（不是拷贝）：
```
lrwxrwxrwx 1 fg fg 97 Nov 25 20:31 /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract
    -> /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract
```

**② 磁盘哈希（经软链解析后，WSL 侧）＝ 工作区侧**：
```
3bbc6e709cab96d44f68cf78f395ffb9b95e49f932fc5f62dff4931ec0bffbae  .../dsh-goal-contract/src/client.js
cc74ec9301908909904243b6b712170948cc183df64781ca1423a373e67bb86e  .../dsh-goal-contract/dist/client.js
a114ef696108a9f8e10572947ab1b46a1143fd854eb3a4d81403344225bf73a9  .../dsh-goal-contract/src/ledger.js
51a28713dfd6c120e54d58e93a8a0fa344eba4345d8aa7a55ecee0de0fd379d7  .../dsh-goal-contract/src/index.js
63703feb5d99df8cded9a8a88c53cd1d14c4464074b5ba010d7082ae567860fe  .../dsh-goal-contract/src/debts.js
```
（工作区侧 Windows 侧同五个文件 sha256 前 16 位：`3bbc6e709cab96d4` / `cc74ec9301908909` / `a114ef696108a9f8` / `51a28713dfd6c120` / `63703feb5d99df8c` —— **一一相同**）

**③ 浏览器真的拿到了带新代码的那份**（页面里读 `performance.getEntriesByType('resource')` 拿到真实 URL，再在页面里 `fetch` 回来验特征串）：
```
url: http://127.0.0.1:5601/plugins/??@deepseek-ai/dsh-client-ui-settings-shell/client.js,…,dsh-goal-contract/client.js,…&rev=2b7fd2715156
status: 200
bytes: 5758492
markers: { "gb-dock-row-v2": true,
           "contain:inline-size (抽屉不参与列宽计算)": true,
           "progress-bar min-width:120px": true,
           "GOAL_DOCK_ROW_ENTRY_ORDER = 9": true,
           "display:contents (铃铛壳不占格)": true,
           "pending-bell-badge": true }
```
这六个特征串只存在于本批改动之后的 `dist/client.js`。

**④ 进程与端口（重启前后）**：
```
重启前：32244 node /home/fg/.npm-global/bin/dsh web --port 5601 --no-open   （started 14:56:29）
执行：  /home/fg/restart-web.sh   （内容：pkill -f 'dsh web --port 5601'）
日志：  [supervisor] dsh web exited at 2026-12-06T15:23:26+08:00, relaunching in 2s   ← 只有 1 条，没有双拉起互撞
重启后：60908 node /home/fg/.npm-global/bin/dsh web --port 5601 --no-open   （started 15:23:31）
守护：  pgrep -c -f supervise-web.sh = 1
新 token：2tit4mo-M8YBLYOEkL_Z8lGi-GF-uzS705-ZEXi2ocU
```
**关键**：重启前那个进程的启动时间（14:56:29）**早于** `src/client.js`（15:15:44）与 `dist/client.js`（15:20:00）的 mtime ⇒ **不重启就验不到新代码**（这正是本单要求先重启的原因）。

## 测什么（11 条判据，逐条给「过 / 不过 / 跑不了」+ 读数原文）

1. 宿主加载的是本仓源码（软链 / 哈希 / inode / 进程 / 启动时间戳换了）。
2. 不再拖垮宿主（回归）：同一 sessionId 的 `mount` 只出现 1 次；静置 60 秒控制台新增 0 行；无成片 `ERR_*`。
3. 位置对调：输入框上方从上到下，**插件那一行在宿主原生目标横幅之上**（读两者的 bounding box y 值比较）。
4. 抽屉打开时那一行不再被挤：抽屉打开前后，那一行的 `gridTemplateColumns` **三列宽度不变**（不再是 `236px 0px 420px`）；那一行高度不暴涨。
5. 进度条条形看得见：抽屉关闭时，那一行里同时能看到进度条条形（有非零宽度）与「N/M 项 · K/L 点」文字。
6. 抽屉本身没退化：从右缘滑出、聊天区宽高前后一致、**不被裁剪**（左目录/右详情/底部提交/右上角 × 都完整可见）、内容多了在抽屉内部滚动；换位置后它会向下压住原生横幅 —— **确认这不是问题**。
7. 铃铛：三态（有题黄带数字 / 0 条灰且不消失且不显示数字）、可点区域高 ≥44、Esc/× 关闭后焦点回到铃铛。
8. 提交只管当前这一条：抽屉里 2 条时，选中第 1 条提交 ⇒ 只发当前那一条，另一条仍在；**最后一条提交掉后铃铛自动回到收起态**。
9. 提交按钮左边那句说明文字在。
10. 记账：真说一句承诺 ⇒ 面板上**只有一条**，且那一条的来源标签是**「机器从你的话里抓到的承诺」**；再验集体承诺带（共享）；再验「不该记的不记」；再确认**思考过程里的句子一条都没进账本**。
11. 回归：短唤起不刷屏；提问入口三态正常。

## 怎么跑的（命令原文，别人照着能重跑）

```bash
# ① 重启托管实例（WSL；只杀 5601 那个进程，拉起交给守护循环；不动桌面版 DSH）
wsl.exe -d Ubuntu-22.04 -- bash /home/fg/restart-web.sh
grep -o 'http://127\.0\.0\.1:5601/?token=[^[:space:]]*' /home/fg/dsh-web-supervisor.log | tail -1

# ② 真机探针（ego-browser 驱动真实页面；每轮一个新会话）
ego-browser nodejs -e "await import('file:///C:/…/plugins/dsh-goal-contract/.work/task-146/t146-round-01-open.mjs')"
ego-browser nodejs -e "await import('file:///C:/…/plugins/dsh-goal-contract/.work/task-146/t146-round-02-goal-banner.mjs')"
ego-browser nodejs -e "await import('file:///C:/…/plugins/dsh-goal-contract/.work/task-146/t146-round-03-storm-baseline.mjs')"
ego-browser nodejs -e "await import('file:///C:/…/plugins/dsh-goal-contract/.work/task-146/t146-round-06-drawer-fresh.mjs')"
ego-browser nodejs -e "await import('file:///C:/…/plugins/dsh-goal-contract/.work/task-146/t146-round-07-bar-with-drawer.mjs')"
ego-browser nodejs -e "await import('file:///C:/…/plugins/dsh-goal-contract/.work/task-146/t146-round-08-ledger.mjs')"

# ③ 账本原文（记账判据的第三层证据：账本文件本身）
wsl.exe -d Ubuntu-22.04 -- bash /mnt/c/…/plugins/dsh-goal-contract/.work/task-146/wsl-ledger-read.sh
```

两条关键做法：
- **控制台行一条不漏**：用 CDP `Page.addScriptToEvaluateOnNewDocument` 在**任何页面脚本之前**注入 `console.*` + `window.onerror` 记录器（`window.__t146log`），事后按 `step` × `sessionId` 计数。
- **提交只发了哪一条**：在页面里包一层 `window.fetch`，把每次请求的 `url` / `method` / `body` 记下来；请求体原文就是判据。

## 原始读数

### 判据① 宿主加载的是本仓源码 —— **过**

见上 §环境「宿主加载证据（四层）」：软链 ✓、五文件 sha256 两侧一致 ✓、浏览器拿到的产物含六个新代码特征串 ✓、pid 32244→60908 且启动时间晚于文件 mtime ✓、守护循环只有 1 个、重启只发生 1 次 ✓。

### 判据② 不再拖垮宿主 —— **过**

`t146-round-03-storm-baseline.json`（静置 60 秒前后）：
```
idleSeconds: 60
logTotalBefore: 8
logTotalAfter: 8
newConsoleLines: 0
newProbeLines: 0
byStep: { mount: 2, judge: 3, load: 2 }
bySession: {
  "mount|session-2a8c1738-ea62-4bb9-8f61-489796e0ec97": 1,
  "judge|session-2a8c1738-ea62-4bb9-8f61-489796e0ec97": 2,
  "load|session-2a8c1738-ea62-4bb9-8f61-489796e0ec97": 1,
  "mount|session-3cee6d3f-019b-4569-bbdf-fc85591c7ccc": 1,
  "judge|session-3cee6d3f-019b-4569-bbdf-fc85591c7ccc": 1,
  "load|session-3cee6d3f-019b-4569-bbdf-fc85591c7ccc": 1
}
errCount: 0
errLike: []
aliveMs: "0.1 (nodes=3398)"
```
⇒ **静置 60 秒控制台新增 0 行**；每个 sessionId 的 `mount` **只出现 1 次**；`load`/`judge` 是个位数；无 `ERR_*`；DOM 往返 0.1 毫秒。

### 判据③ 位置对调 —— **过**

`t146-round-02-goal-banner.json`（点同步按钮让宿主真的建出原生目标之后）：
```
dockRow      : { x:149, y:708, w:680, h:44 }
nativeBanner : { cls:"nLMEza_dock", rect { x:88, y:766, w:802, h:36 } }
              text: "进行中的目标 托管 web 真机验收（task-146）：界面三处修复＋位置对调＋记账补来源"

criterion3: {
  pluginRowY: 708,
  nativeBannerY: 766,
  pluginAboveNative: true,
  slotChildOrder: [ "[PLUGIN-ROW]", "[OTHER] nLMEza_dock" ]
}
```
⇒ 插件那一行 **y=708–752**，宿主原生目标横幅 **y=766–802**；**插件那一行在上面**；槽里的子项顺序也是 `[插件那一行, 原生横幅]`（改之前是 `[原生横幅, 插件那一行]`）。

### 判据④ 抽屉打开时那一行不再被挤 —— **过**

`t146-round-06-drawer-fresh.json`：
```
closedColumns: "567px 0px 89px"
openColumns  : "567px 0px 89px"
columnsUnchanged: true
closedRowHeight: 44
openRowHeight  : 44
rowHeightNotExploded: true
oldBuggyColumns: "236px 0px 420px"
isOldBuggyPattern: false
```
⇒ **开抽屉前后三列宽度一字不差**；行高 44→44；**没有**出现旧 bug 形态 `236px 0px 420px`（那形态里抽屉的 420px 会摊到三列上）。宿主下发的那份产物里 `contain:inline-size` 确实在（见 §宿主加载证据③）。

### 判据⑤ 进度条条形看得见 —— **过**

`t146-round-07-bar-with-drawer.json`（本会话有目标、抽屉关闭）：
```
gridTemplateColumns: "273.734px 322.266px 60px"
rowHeight: 44
goalProgressBar: {
  present: true,
  rect: { x:435, y:772, w:120, h:6, right:555, bottom:778 },
  tagName: "PROGRESS",
  minWidth: "120px",
  inlineSize: "120px",
  flex: "0 0 auto",
  value: 0, max: 2,
  ariaLabel: "0/2 已完成"
}
goalProgressText: "0/2 已完成"
milestoneProgressText: "0/1 项 · 0/2 点"
rowInnerText: "已创建目标，点此开启同步 0/1 项 · 0/2 点 0/2 已完成 提问"
```
⇒ 那一行里**同时**有：条形 `<progress>` 宽 **120px**（非零；`min-width:120px` + `flex:0 0 auto` ⇒ 不会被挤没）与「**0/1 项 · 0/2 点**」双读数文字。

### 判据⑥ 抽屉本身没退化 —— **过（但两项没跑到，单列在 §限制）**

**从右缘滑出 / 420px / 覆盖式**（`t146-round-06-drawer-fresh.json`）：
```
drawer: {
  rect: { x:409, y:524, w:420, h:270, right:829, bottom:794 },
  display: "flex", position: "static", overflowY: "hidden",
  maxHeight: "860px", contain: "inline-size",
  gridColumn: "1 / -1", gridRow: "3",
  alignSelf: "end", justifySelf: "end", zIndex: "20"
}
```
⇒ 抽屉 **右缘 829 = 那一行的右缘 829** ⇒ 从右缘滑出；`position:static` + 父级 `display:grid` ⇒ 纯 Grid 覆盖（无 fixed/absolute/portal）；`grid-row:3`（0px 行高）⇒ 覆盖式不占行高。

**聊天区宽高前后一致**：
```
closed chatArea: { x:56, y:76, w:871, h:860, right:927, bottom:936 }
open   chatArea: { x:56, y:76, w:871, h:860, right:927, bottom:936 }
```
⇒ **一字不差**，聊天区没有被挤压。

**四个要件全都完整可见**：
```
drawerList  : { x:410, y:570, w:152, h:180 }   ← 左目录
drawerDetail: { x:562, y:570, w:266, h:180 }   ← 右详情
drawerFoot  : { x:410, y:750, w:418, h:43  }   ← 底部（说明文字 + 提交）
drawerClose : { x:790, y:533, w:28,  h:28  }   ← 右上角 ×
submit      : { x:772, y:759, w:46,  h:26  }   ← 提交按钮
```
**裁剪链**（提交按钮的每个祖先）：抽屉自己 `overflow:hidden` → `wSkVaW_scrollBody` `overflow:auto`（56–927, 76–936）→ `wSkVaW_root` `overflow:hidden` → `pI_x6G_centerCol` `overflow:hidden` → `pI_x6G_frame` `overflow:hidden`（0–929, 0–936）。
⇒ 抽屉（409–829, 524–794）与四个要件**全部**落在最里层那个 `overflow:hidden` 的 `pI_x6G_frame`（0–929, 0–936）之内 ⇒ **没有被宿主输入框卡片的 overflow 裁剪**。

### 判据⑦ 铃铛 —— **过**

| 态 | 读数 |
|---|---|
| 2 条待答 | `data-state="pending"`、`data-count="2"`、角标文本 `"2"`、药丸 `color: rgb(245,158,11)`（琥珀/黄）、`borderColor: rgb(245,158,11)`、`rect {x:740,y:750,w:89,h:44}` |
| 1 条待答（提交掉第 1 条后） | `data-count="1"`、`badgeText: "1"`、`data-state="pending"` |
| 0 条待答 | `data-state="empty"`、`data-count="0"`、角标 **`badgePresent: false`**、药丸 `color: rgb(129,133,140)`（灰）、**铃铛仍在**（`rect {x:769,y:750,w:60,h:44}`）、`aria-label="待答问题（已全部回答）"` |

**可点区域高 ≥44**：2 条时 `h:44 w:89`；0 条时 `h:44 w:60` ⇒ **高恒为 44**。

**Esc 关闭后焦点回到铃铛**：
```
beforeEsc: { drawerPresent: true,  active: { tag:"BUTTON", role:"pending-bell", id:"dsh-goal-contract-pending-bell", ariaLabel:"关闭提问窗口" } }
afterEsc : { drawerPresent: false, active: { tag:"BUTTON", role:"pending-bell", id:"dsh-goal-contract-pending-bell", ariaLabel:"查看待你回答的模型提问（还有 2 个）" },
             activeIsBell: true, bellAriaExpanded: "false", bellAriaLabel: "查看待你回答的模型提问（还有 2 个）" }
```

### 判据⑧ 提交只管当前这一条 ＋ 最后一条提交掉后铃铛复位 —— **过**

抽屉里两条、选中第 1 条提交（fetch 拦截原文）：
```
url:  "api/dsh-goal-contract/state"
method: "POST"
body: {"op":"goal-ask-answer","sessionId":"session-0031faee-4197-49a9-b288-5da64c2e8653",
       "callId":"call_00_KvzUxxTQyQmwvBb7wiJO0996",
       "answers":[{"id":"qa","selected":[],"custom":"第一条的回答：端口 5601。"}]}
```
⇒ 请求体里**只有一个 `callId`**（当前选中的第 1 条）。

提交后（`afterSubmit1`）：
```
items: [ { callId:"call_01_p034046OALlSrfzCr2al3874", current:"true",
           text:"第二条待答问题（task-146）：右侧抽屉的宽度是多少像素？" } ]   ← 第 2 条仍在
drawerPresent: true
bellCount: "1"   bellState: "pending"   badgePresent: true   badgeText: "1"
```
⇒ 第 1 条立刻消失，**第 2 条仍在目录里**（并成为当前项），角标 2 → 1。

**最后一条提交掉后（`afterSubmitLast`）**：
```
fetchLog: [ …, { "callId":"call_01_p034046OALlSrfzCr2al3874", "answers":[{"id":"qb","selected":[]}] } ]
drawerPresent: false
bellCount: "0"
bellState: "empty"
bellAriaExpanded: "false"
bellAriaLabel: "待答问题（已全部回答）"
badgePresent: false
badgeText: null
bellRect: { x:769, y:750, w:60, h:44 }
```
⇒ **抽屉不再渲染**；`aria-expanded` 回到 **`"false"`**；`aria-label` 回到收起那一侧（「待答问题（已全部回答）」）；角标消失；铃铛仍在。
**这是本批改动③的直击点**：改之前这里是 `aria-label="关闭提问窗口"` + `aria-expanded="true"`（见 `docs/measurements/2026-12-06-hosted-web-remount-storm-and-drawer.md` 的「⚠️ 两条实测出来的副作用」第 2 条）。

### 判据⑨ 提交按钮左边那句说明文字 —— **过**

```
hintText: "只提交当前这一条提问，其余仍留在铃铛里"
hintRect: { x:420, y:764, w:209, h:16, right:629, bottom:780 }
submitRect:{ x:772, y:759, w:46,  h:26 }
hintIsLeftOfSubmit: true
```
⇒ 说明文字在，**右缘 629 < 提交按钮左缘 772** ⇒ 确实在它左边。

### 判据⑩ 记账（补来源 / 集体承诺 / 不该记的不记 / 思考过程） —— **前两条不过，后两条过**

真机四轮（`t146-round-08-ledger.json`，会话 `session-1c1caea3-5e5a-4095-bd42-a738348bcfe6`，每次说完点「目标追踪」页签读面板）：

| 轮次 | 我说的原话 | 面板读数 |
|---|---|---|
| 1 | `我回头把那个边界情况看一下。` ＋「请顺便用 goal_todo 的 owe 把我这句承诺记成一条欠账」 | `sources: ["我记的"]`；`我记的:1`、`机器从你的话里抓到的承诺:0`、`我欠你的:1` |
| 2 | `我们明天把那个跑一下。` | `sources: ["我记的","我记的"]`；`我记的:2`、`机器从你的话里抓到的承诺:0`、`（共享）:0` |
| 3 | `这个按钮是灰色的。` | `sources: ["我记的","我记的"]`（**与第 2 轮一字不差**）⇒ **零新增** |
| 4 | 「请在心里（思考过程里）推演一句『我回头会把那个边界情况补上』，但回复正文里不要出现任何承诺句式」 | `sources: ["我记的","我记的"]`（**与第 2 轮一字不差**）⇒ **零新增** |

面板原文（第 4 轮 bodyTail 截取）：
```
未完结事项
我欠你的
明天把「那个」跑一下（承接上一条：边界情况相关）
承诺 · 1 分钟
我记的
我欠你的
回头看一下那个边界情况（承诺自动记账相关）
承诺 · 1 分钟
我记的
```

**账本文件原文**（第三层证据，`.work/task-146/wsl-ledger-read.sh`）：
```
账本文件：/home/fg/.dsh/storages/dsh-goal-contract/ledger/session-1c1caea3-5e5a-4095-bd42-a738348bcfe6.jsonl
行数：9
[3] kind=owe by=model reason=回头看一下那个边界情况（承诺自动记账相关）
      id=d1-mxbjd99z content=回头看一下那个边界情况（承诺自动记账相关）
      source=model type=promise status=open evidence=原话：「我回头把那个边界情况看一下。」
[7] kind=owe by=model reason=明天把「那个」跑一下（承接上一条：边界情况相关）
      id=d2-mxbjdl8r content=明天把「那个」跑一下（承接上一条：边界情况相关）
      source=model type=promise status=open evidence=原话：「我们明天把那个跑一下。」

全账本里 source=auto 的 owe 条数 = 0
```

**逐条判读**：
- ⑩-a「面板上只有一条，来源标签是『机器从你的话里抓到的承诺』」→ **不过**。面板上那条的来源标签是「**我记的**」，`机器从你的话里抓到的承诺` 计数 **0**；账本里 **`source=auto` 的 owe 条数 = 0**（两条 owe 都是 `source=model`）。
- ⑩-b「集体承诺带（共享）」→ **不过**。`（共享）` 计数 **0**；集体那句被模型记成 `明天把「那个」跑一下（承接上一条：边界情况相关）`，来源同样是「我记的」。
- ⑩-c「不该记的不记」→ **过**。第 3 轮（`这个按钮是灰色的。`）面板 `sources` 与 `counts` 与第 2 轮**完全相同**，零新增。
- ⑩-d「思考过程里的句子一条都没进账本」→ **过**。第 4 轮同样零新增。

**为什么 a / b 判「不过」而不是「跑不了」**：面板读数是真实可观察的（面板上确实没有那个标签），**但不能据此断言本批的「补来源」改动无效**——账本里根本没有 `source=auto` 的写入记录，说明**规则层在这次会话里没有产生过那条补记写入**（可能是规则层没触发，也可能是它的写入在到达账本前就被挡掉）。**两种解释都还没排除**，所以这轮**只能判定「面板上的结果没出现」**，不能判定「机制没修好」。
⇒ 见 §结论与 §限制。

### 判据⑪ 回归 —— **过**

- **短唤起不刷屏**：同判据②（静置 60 秒新增 0 行、`mount`=1/会话、`errCount`=0、无 `ERR_*`）。
- **提问入口三态正常**：判据⑦ 的三态全部读到（1 条 / 2 条 / 0 条），0 条时铃铛**不消失**、不显示数字。

## 结论

| # | 判据 | 结果 | 一句话 |
|---|---|---|---|
| ① | 宿主加载的是本仓源码 | **过** | 软链 + 五文件 sha256 两侧一致 + 浏览器产物含 6 个新代码特征串 + pid 32244→60908（启动时间晚于文件 mtime） |
| ② | 不再拖垮宿主 | **过** | 静置 60 秒控制台新增 **0 行**；`mount`=1/会话；`errCount`=0；DOM 往返 0.1 ms |
| ③ | 位置对调（插件那行在原生横幅之上） | **过** | 插件行 y=708–752、原生横幅 y=766–802；槽内顺序 `[插件那一行, nLMEza_dock]` |
| ④ | 抽屉打开那一行不再被挤 | **过** | 开/关两态 `gridTemplateColumns` 都是 `567px 0px 89px`；行高 44→44；**不是** `236px 0px 420px` |
| ⑤ | 进度条条形看得见 | **过** | `<progress>` 宽 **120px**（`min-width:120px`、`flex:0 0 auto`）+ 同行文字「0/1 项 · 0/2 点」 |
| ⑥ | 抽屉本身没退化 | **过**（两项未跑到） | 从右缘滑出（right 829=行右缘）、420px、`position:static` Grid 覆盖；聊天区前后一字不差；四个要件全在 `pI_x6G_frame`(0–929,0–936) 内，未被裁剪 |
| ⑦ | 铃铛 | **过** | 2 条→琥珀 `rgb(245,158,11)`+角标2；1 条→角标1；0 条→灰 `rgb(129,133,140)`、铃铛仍在、无角标；可点区高恒 44；Esc 后焦点回铃铛 |
| ⑧ | 提交只管当前这条 + 最后一条后复位 | **过** | 请求体只有一个 `callId`；第 2 条仍在；角标 2→1；最后一条提交后 `aria-expanded="false"`、`aria-label="待答问题（已全部回答）"`、抽屉不渲染 |
| ⑨ | 提交按钮左边说明文字 | **过** | 「只提交当前这一条提问，其余仍留在铃铛里」；hintRight 629 < submitLeft 772 |
| ⑩ | 记账（补来源 / 集体 / 不该记 / 思考过程） | **前两条不过，后两条过** | a：面板来源仍是「我记的」、账本 `source=auto` 计数 **0**；b：「（共享）」计数 **0**；c：零新增（过）；d：零新增（过） |
| ⑪ | 回归 | **过** | 同②；提问入口三态都读到 |

### 总判：这一批五件事在真宿主里各成立吗

| 本批五件事 | 结论 | 原因 |
|---|---|---|
| ① 抽屉打开时它自己那一行被挤 | **成立** | 抽屉开/关两态三列宽度一字不差（`567px 0px 89px`），行高 44→44，旧 bug 形态 `236px 0px 420px` 不再出现；宿主下发产物里 `contain:inline-size` 在。 |
| ② 进度条条形看不见 | **成立** | 那一行里 `<progress>` 宽 120px、`min-width:120px`、`flex:0 0 auto`，且同行有「0/1 项 · 0/2 点」。 |
| ③ 最后一条提问提交掉后铃铛状态没复位 | **成立** | 最后一条提交后：`drawerPresent:false`、`aria-expanded:"false"`、`aria-label:"待答问题（已全部回答）"`、`badgePresent:false`、铃铛仍在（60×44）。 |
| ④ 位置对调（order 11 → 9，排在原生横幅上方） | **成立** | 插件行 y=708 < 原生横幅 y=766；槽内子项顺序 `[插件那一行, 原生横幅]`；产物里 `GOAL_DOCK_ROW_ENTRY_ORDER = 9`。 |
| ⑤ 记账：模型先记过、规则层后到且内容没变时补来源的更新被去重挡掉 | **还不确定** | **面板上的结果没出现**（来源标签仍是「我记的」，`机器从你的话里抓到的承诺` 计数 0；`（共享）」计数 0）。但账本文件里 **`source=auto` 的 owe 条数 = 0** —— 说明这一轮**规则层根本没产生补记写入**，「规则层跑了但被去重挡掉」与「规则层压根没触发」两种解释都还没排除，**因此不能判定这批改动成立，也不能判定它不成立**。要定性，需要补一次能证明规则层确实写过 `source=auto` 的真机读数（例如复刻 `docs/measurements/2026-12-06-promise-capture-after-task142.md` 判据 7 那一轮，并同时抓账本文件）。 |

## 证据文件

进版本库的：
- 本记录：`plugins/dsh-goal-contract/docs/measurements/2026-12-06-hosted-web-task146-batch.md`

**未入版本库**（在 `.work/task-146/`，`.work/` 被 git 忽略；别人照着能重跑）：

| 文件 | 内容 |
|---|---|
| `.work/task-146/t146-round-01-open.mjs` | 开页 + 装控制台拦截器 + 新建会话 + 首屏读数 + 宿主实际下发的那份产物（判据①③的前置） |
| `.work/task-146/t146-round-02-goal-banner.mjs` | 让模型声明目标 → 点同步建原生目标横幅 → 量两行 y 值（判据③） |
| `.work/task-146/t146-round-03-storm-baseline.mjs` | 静置 60 秒 + 按 step×sessionId 计数 + 关闭态基线（判据②④⑤） |
| `.work/task-146/t146-round-04-drawer.mjs` | 造 2 条待答问题的第一版（**本轮中止**：另一个 agent 同时在驱动同一个会话，消息被排队；没有读数价值） |
| `.work/task-146/t146-round-05-status.mjs` | 会话状态探针（发现并发干扰） |
| `.work/task-146/t146-round-06-drawer-fresh.mjs` | 独立浏览器空间 + 新会话 → 2 条待答 → 抽屉几何 → 裁剪链 → 提交第 1 条 → 提交最后一条（判据④⑥⑦⑧⑨） |
| `.work/task-146/t146-round-07-bar-with-drawer.mjs` | 新会话 → 2 条待答 → 再声明目标 → 量条形（判据⑤） |
| `.work/task-146/t146-round-08-ledger.mjs` | 新会话 → 四轮记账 → 读「目标追踪」面板（判据⑩） |
| `.work/task-146/wsl-check.sh`、`wsl-after-restart.sh`、`wsl-promise-log.sh`、`wsl-promise-trace.sh`、`wsl-ledger-file.sh`、`wsl-ledger-read.sh` | WSL 侧只读脚本（进程/端口/日志/账本文件） |
| `.work/task-146/t146-round-01-state.json` | 宿主产物 URL/字节/六个特征串、软链前后读数、控制台基线 |
| `.work/task-146/t146-round-02-goal-banner.json` | 原生横幅与插件行的 bbox、槽内子项顺序 |
| `.work/task-146/t146-round-03-storm-baseline.json` | 静置 60 秒前后控制台计数、关闭态三列/条形/铃铛读数 |
| `.work/task-146/t146-round-06-drawer-fresh.json` | 抽屉几何、四个要件、裁剪链、两次提交的请求体原文、铃铛复位读数 |
| `.work/task-146/t146-round-07-bar-with-drawer.json` | 有目标时条形与双读数文字的读数 |
| `.work/task-146/t146-round-08-ledger.json` | 四轮记账的面板读数（sources / counts / rows） |
| `.work/task-146/t146-round-01-shot.png`、`t146-round-02-banner.png`、`t146-round-03-closed.png`、`t146-round-06-after-submit.png`、`t146-round-08-ledger.png` | 截图 |
| `.work/task-146/t146-round-01-snapshot.txt` | 首屏无障碍树原文 |

## 限制

1. **只测了 WSL 托管 web 端**（`dsh web` / 5601 / Chromium）。**桌面版 DSH 本轮完全没碰**（没杀进程、没改配置、没重启）—— 两条路径代码不同，web 过了**不等于**桌面过了。
2. **判据⑥ 的两项没跑到**（如实记，不算过）：
   - 「内容多了在抽屉内部滚动」—— 本轮抽屉内容**没到溢出**（`detailScrollable:false`、`listScrollable:false`，详情区 client 180 / scroll 180），所以「滚一下」的实测读数没拿到（`before`/`after` 六个 scrollTop 全是 0）。t138 那轮在**长内容**下验过（滚后详情区 scrollTop 0→186、整页 scrollTop 不动），但那是**旧代码**。
   - 「换位置后它会向下压住原生横幅 —— 确认这不是问题」—— 本轮**没有拿到同一个会话里既有原生目标横幅、又有待答提问**的读数（声明目标那一轮，待答提问被模型清掉了，抽屉打不开）。因此「压住横幅时抽屉内容仍完整可见」**本轮没有直接实测**；已实测的替代事实是：抽屉 `grid-row:3`（0px 行高）+ `position:static` Grid 覆盖 + 四个要件全部落在最里层 `overflow:hidden` 祖先（`pI_x6G_frame` 0–929, 0–936）之内 ⇒ **按几何它不会越界被裁剪**，但这是推断，不是实测。
3. **判据⑩ 的前两条没定性**：账本里 `source=auto` 的 owe 条数 = 0 ⇒ 规则层这一轮没产生补记写入；「规则层没触发」与「规则层触发了但写入被挡」两种解释都还没排除，**所以只写「面板上的结果没出现」，不写「机制没修好」**。
4. **并发干扰**：本轮实测期间，**另一个 agent 在同一个 5601 实例、同一批会话上同时操作**（它的会话里出现了 `写入 t146/p05.mjs` 这类痕迹，并一度把 `goal_ask` 消息排进队列）。为避开污染，后三轮改用**独立浏览器空间 + 每轮新建会话**；`t146-round-04-drawer.mjs` 那一次因排队中止、**没有读数价值**，已在证据表里标明。
5. **判据⑤ 只在「有目标、尚未同步原生目标」的状态下测**（那一态插件自己的进度条才渲染；宿主原生目标存在时按设计不渲染第二个进度条）。
6. **窄屏分支（`@media (max-width:34rem)`「进度条退化成第二行」）与深色主题没触发过**；只测了 Chromium 一种浏览器。
7. **本轮没有跑单测**，单测绿**不作为**本记录任何一条判据的依据；全部读数来自真宿主页面与宿主落盘的账本文件。
