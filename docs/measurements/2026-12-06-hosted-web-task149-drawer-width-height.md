# 2026-12-06 · 托管 web 真机验收：抽屉宽度跟随主会话文字宽度 ＋ 高度不顶出可见区 ＋ 原生横幅在场仍完整可见

> task-149。**本轮一个字代码都没改**：`src/**`、`test/**`、`dist/**`、README、CHANGELOG、package.json、locale 全部未动（本单写区只有 `docs/measurements/` 与 `.work/`）。
> 原始读数一律贴原文；「看着没问题」不算读数；**没跑到的写成「跑不了 + 为什么」，不写成过**。
> 单测绿（`test/dock-row-bell.test.mjs` 12 条全绿）**不等于**真机验过 —— 本记录里的每一条都是浏览器里的真实读数。

## 日期

2026-12-06（实测当天 19:57–20:20，WSL 托管 web 实例；**本轮没有重启实例** —— 开测前核对过进程启动时间戳晚于两个被测文件的 mtime）

## 版本

- 插件：`plugins/dsh-goal-contract`，`package.json` version **0.3.0**（未发布）
- 被测源码 commit：HEAD = `ccb05521f3a3f763ca0da46bdad16e6e1ed1226c`（2026-12-06 08:20:44 +0800「修复：不再往会话日志写自定义事件」）
- **task-147 的改动在工作树里未提交**（本轮不提交、不改动）：

  | 文件 | md5 | sha256 | 字节 | mtime |
  |---|---|---|---|---|
  | `src/client.js` | `eca06565f20788df3ec9f056af00be4e` | `28a167a3abacc1ab3d622a59aec69528b38ae56f8a8eae381e1328da1d9c098e` | 754424 | 2026-12-06 15:48:25 |
  | `dist/client.js` | `8518fdf35fecec734f5317c58c1f1c2a` | `86ee6e4054c5968f2d39481959f30ae87de9d50c3596250b2143218ed317ec98` | 797030 | 2026-12-06 16:03:13 |

- 被测的实现（供复核，未改）：
  - `src/client.js:6006` `PENDING_DRAWER_WIDTH = 'var(--dsh-chat-content-width, 100%)'`
  - `src/client.js:6646-6657` 抽屉内联样式：`width: PENDING_DRAWER_WIDTH; maxWidth:'100%'; maxHeight: PENDING_LIST_MAX_HEIGHT; '--dsh-conversation-viewport-height':'calc(var(--gb-drawer-space) - var(--dsh-composer-height,152px))'`
  - `src/client.js:525` 那一行上：`--gb-drawer-space:var(--dsh-conversation-viewport-height,100dvh)`
  - `src/client.js:559` 抽屉那条规则：`grid-column:1 / -1;grid-row:3;align-self:end;justify-self:end;contain:inline-size;width:var(--dsh-chat-content-width,100%);max-width:100%;max-height:var(--dsh-conversation-viewport-height,320px)`

## 环境

- 宿主类型：**WSL 托管 web 实例**（`dsh web`，`restartMode: command`）
- 发行版：WSL **Ubuntu-22.04**（宿主侧 Windows）
- 端口：**5601**；访问入口 `http://127.0.0.1:5601/?token=5Bq5eYdLyBbcVO1lvRpo3pBokpStnyFhQV_jS-q6Ssk`
- 插件加载方式：**`link:` 软链到工作区源码**
- 浏览器自动化：ego-browser 0.6.4.31（Chromium 158）驱动真实页面；脚本在 `.work/task-149/`（**未入版本库**）
- **用户桌面版 DSH 全程未参与**（没杀进程、没改配置、没重启它）
- **没给 `dsh web` 加 `--host`；没另起第二个实例**（全程只有 1 个 `dsh web` 进程 + 1 个 `supervise-web.sh` 守护循环）
- 本单独占该实例：开测前 `team_task_list` 里**没有任何别的 in_progress 任务**；每轮用**独立的 ego 浏览器空间 + 独立的新会话**

### 宿主加载证据（四层，缺一不可）

**① 软链**（不是拷贝）：
```
lrwxrwxrwx 1 fg fg 97 Nov 25 20:31 /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract
    -> /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract
```

**② 磁盘哈希（经软链解析后，WSL 侧）＝ 工作区侧**：
```
28a167a3abacc1ab3d622a59aec69528b38ae56f8a8eae381e1328da1d9c098e  .../dsh-goal-contract/src/client.js
86ee6e4054c5968f2d39481959f30ae87de9d50c3596250b2143218ed317ec98  .../dsh-goal-contract/dist/client.js
```
（Windows 侧同两个文件 sha256 **逐字相同**：`28a167a3abacc1ab3d622a59aec69528b38ae56f8a8eae381e1328da1d9c098e` / `86ee6e4054c5968f2d39481959f30ae87de9d50c3596250b2143218ed317ec98`）

**③ 浏览器真的拿到了带新代码的那份**（页面里读 `performance.getEntriesByType('resource')` 拿到真实 URL，再在页面里 `fetch` 回来验特征串）：
```
url: http://127.0.0.1:5601/plugins/??@deepseek-ai/dsh-client-ui-settings-shell/client.js,…,dsh-goal-contract/client.js,…&rev=d6fbd3d4c230
status: 200
bytes: 5770740
markers: { "--dsh-chat-content-width": true,
           "--gb-drawer-space": true,
           "var(--dsh-chat-content-width, 100%)": true,
           "calc(var(--gb-drawer-space) - var(--dsh-composer-height,152px))": true,
           "gb-dock-row-v2": true,
           "--dsh-composer-height,152px": true }
```
这六个特征串只存在于本批改动之后的产物里。

**④ 进程与端口（**本轮不需要重启**）**：
```
dsh web 进程：310425 node /home/fg/.npm-global/bin/dsh web --port 5601 --no-open
             （/proc/310425/stat 的 starttime + btime 推算真实启动时刻 = 2026-12-06 19:43:03）
守护循环：    2423 /bin/bash /home/fg/supervise-web.sh
             （ps -eo args | grep -c '[s]upervise-web.sh' = 1）
5601 监听者： LISTEN 0 511 127.0.0.1:5601 0.0.0.0:*  users:(("MainThread",pid=310425,fd=23))   ← 只有 1 个
```
**「这个进程确实是最新代码那次启动起来的」有两层互相独立的依据**：
1. **日志链**：本单用的 token `5Bq5eYdLyBbcVO1lvRpo3pBokpStnyFhQV_jS-q6Ssk` 是监督日志第 **156335** 行发的，紧跟在第 **156332** 行 `[supervisor] dsh web exited at 2026-12-06T19:37:45+08:00, relaunching in 2s` 之后 ⇒ 这个实例是 **19:37:47** 那次拉起的；它之后日志里**再没有**新的 `exited at`（`grep -c 'dsh web exited at'` = 7214，最后一条就是 19:37:45 那条）⇒ **整个实测期间（19:57–20:36）这个进程没换过**，它服务的正是本单所有读数。
2. **时间先后**：19:37:47 **晚于** 两个被测文件的 mtime（`src/client.js` 15:48:25、`dist/client.js` 16:03:13）⇒ 实例跑的就是最新代码。

**关键**：本轮**没有重启实例、没有改端口、没有改 profile**；复用的就是本来在跑的那个。
**读数订正**：早先这里写的是 `ps -eo lstart` 报的 `Sun Dec 6 19:39:03 2026` —— `ps` 的 `lstart` 列在 WSL 里会随读取时刻漂移（同一 pid 连查三次得到 19:39:03 / 19:41:23 / 19:43:00），**不可用作证据**；上表改成 `/proc/<pid>/stat` 推算值，并与监督日志的启动链互相印证。守护循环条数同理：`pgrep -c -f supervise-web.sh` 会把**调用它的那条命令自身**也算进去（读到 2），改用 `ps -eo args | grep -c '[s]upervise-web.sh'` 得 **1**。


## 测什么（10 条判据，逐条给「过 / 不过 / 跑不了」+ 读数原文）

1. 宿主加载的是本仓源码（软链 / 哈希 / 进程 pid 与启动时间戳 / 浏览器实取产物含特征串）。
2. 不再拖垮宿主（回归）：同一 sessionId 的 `mount` 只出现 1 次；静置 60 秒控制台新增 0 行；无成片 `ERR_*`。
3. **★ 抽屉宽度跟随主会话文字宽度**：抽屉渲染宽度 = 主会话文字列宽；左右都留边、不铺满会话区；**改变窗口宽度后抽屉宽度跟着变**（两档以上）。
4. **★ 抽屉高度不顶出可见区**：抽屉顶边在可见区内；顶部标题与右上角 × 关闭按钮都看得见（在视口内且未被裁剪）；抽屉高度 ≤ 会话可见区高 − 输入框那一块。
5. 内容超出时在抽屉内部滚动：**用真实的 wheel 事件**验证内容能滚、且主会话不被连带滚走。
6. 抽屉本身没退化：从右缘出现、聊天区宽高前后一字不差；左目录 / 右详情 / 底部提交 / 右上角 × 四要件全可见、不被裁剪；`position` 仍是 `static`、仍是 `grid-column:1 / -1` + `grid-row:3`。
7. **★ 原生目标横幅在场时抽屉内容仍完整可见**（同时有宿主原生目标横幅和待答提问的会话；先把目标同步出来）。
8. 那一行仍正常：抽屉开/关两态三列宽度一致；进度条条形可见且有非零宽度；铃铛三态与可点区域高 ≥44；Esc/× 关闭后焦点回铃铛。
9. 提交只管当前这一条：抽屉里 2 条时选中第 1 条提交 ⇒ 请求体只有一个 `callId`、另一条仍在；最后一条提交掉后铃铛回到收起态；提交按钮左边那句说明文字在。
10. 回归：短唤起不刷屏；提问入口三态正常。

## 怎么跑的（命令原文，别人照着能重跑）

```bash
# ① 只读环境核对（不重启、不改配置）
wsl.exe -d Ubuntu-22.04 -- ls -ld  /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract
wsl.exe -d Ubuntu-22.04 -- sha256sum /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract/src/client.js \
                                      /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract/dist/client.js
wsl.exe -d Ubuntu-22.04 -- bash -lc "ps -eo pid,lstart,args | grep -E 'dsh .*--port 5601' | grep -v grep"
wsl.exe -d Ubuntu-22.04 -- bash -lc "pgrep -c -f supervise-web.sh"
wsl.exe -d Ubuntu-22.04 -- bash -lc "ss -ltnp | grep 5601"
wsl.exe -d Ubuntu-22.04 -- bash -lc "grep -o 'http://127\.0\.0\.1:5601/?token=[^[:space:]]*' /home/fg/dsh-web-supervisor.log | tail -1"

# ② 真机探针（每轮一个独立浏览器空间 + 一个独立新会话）
ego-browser nodejs -e "await import('file:///C:/…/plugins/dsh-goal-contract/.work/task-149/t149-r1-width-height.mjs')"
ego-browser nodejs -e "await import('file:///C:/…/plugins/dsh-goal-contract/.work/task-149/t149-r2b-native-banner.mjs')"
ego-browser nodejs -e "await import('file:///C:/…/plugins/dsh-goal-contract/.work/task-149/t149-r2d-worst-case.mjs')"
ego-browser nodejs -e "await import('file:///C:/…/plugins/dsh-goal-contract/.work/task-149/t149-r3-bell-states.mjs')"
```

四条关键做法：
- **控制台行一条不漏**：用 CDP `Page.addScriptToEvaluateOnNewDocument` 在任何页面脚本之前注入 `console.*` + `window.onerror` 记录器（`window.__t149log`）。
- **「看得见 / 未被裁剪」用 `document.elementFromPoint` 硬判**：取元素中心点做命中测试，命中元素自己（或其祖先/后代）才算「看得见」。
- **真 wheel**：`page.mouse.move(x, y)` 移到抽屉详情区，再 `page.mouse.wheel(0, 700)`；**不靠改 `scrollTop`** 冒充滚动。
- **改窗口宽度**：先 `Browser.setWindowBounds`（真改浏览器窗口），若 `window.innerWidth` 没变再退回 `Emulation.setDeviceMetricsOverride`；每次都记下实际用的方法与 `innerWidth` 前后值。

## 原始读数

### 判据① 宿主加载的是本仓源码 —— **过**

见上 §环境「宿主加载证据（四层）」：软链 ✓、两文件 sha256 两侧逐字相同 ✓、浏览器实取产物含六个新特征串 ✓、进程 310425 是 19:37:47 那次拉起（监督日志链，**晚于**两文件 mtime）✓、守护循环 1 个、5601 只有 1 个监听者 ✓。**本轮没有重启实例。**

### 判据② 不再拖垮宿主 —— **过**

`t149-r1.json` → `idleRegression`：
```
idleSeconds: 60
logTotalBefore: 11
logTotalAfter: 11
newConsoleLines: 0
newConsoleSample: []
bySession: {
  "(no-session-id)": { "load": 1 },
  "session-d5233dc4-dd17-4a72-b265-cae8c916f776": { "mount": 1, "judge": 1, "load": 1 },
  "session-c252fb50-7e54-4632-be00-6efa68592ba0": { "mount": 1, "judge": 4, "load": 2 }
}
mountCounts: {
  "(no-session-id)": 0,
  "session-d5233dc4-dd17-4a72-b265-cae8c916f776": 1,
  "session-c252fb50-7e54-4632-be00-6efa68592ba0": 1
}
errCount: 0
errLike: []
```
⇒ 静置 60 秒控制台新增 **0 行**；每个 sessionId 的 `mount` **只出现 1 次**；无 `ERR_*`。

### 判据③ 抽屉宽度跟随主会话文字宽度 —— **过**

**（a）第一档（窗口 929×936）**，`t149-r1.json` → `criterion3_4_atWidthA`：
```
windowWidth: 929
chatContentWidthVar: "clamp(680px, calc(873px * .64), 920px)"      ← 宿主写在会话容器上的变量
chatContentWidthVarPx: 680
definerRect: { x:149, y:120, w:680, h:674, right:829, bottom:794 }    ← 定义该变量的那个元素
drawerRect:  { x:149, y:120, w:680, h:674, right:829, bottom:794 }
drawerWidthPx: 680
widthEqualsVarPx: true          ← 抽屉宽 == 变量解析值
widthEqualsDefinerWidthPx: true ← 抽屉宽 == 主会话文字列宽（定义者元素本身 680）
inlineWidth: "680px"
inlineStyle: "box-sizing: border-box; width: var(--dsh-chat-content-width, 100%); max-width: 100%;
              max-height: var(--dsh-conversation-viewport-height);
              --dsh-conversation-viewport-height: calc(var(--gb-drawer-space) - var(--dsh-composer-height,152px));
              overflow: hidden; display: flex; …"
```

**（b）改变窗口宽度 ⇒ 抽屉宽度跟着变（三档）**，`t149-r1.json` → `widthSweep`：

| 窗口宽 | 宿主的 `--dsh-chat-content-width` | 解析后宽度 | **抽屉渲染宽度** | 定义者元素宽 | 抽屉宽 == 文字列宽 | 抽屉 x..right | 那一行 x..right |
|---|---|---|---|---|---|---|---|
| 760 | `clamp(680px, calc(760px * .64), 920px)` | 680（被 680px 下限夹住） | **680** | 680 | **true** | 37..717 | 37..717 |
| 929 | `clamp(680px, calc(873px * .64), 920px)` | 680（被下限夹住） | **680** | 680 | **true** | 149..829 | 149..829 |
| 1449 | `clamp(680px, calc(1169px * .64), 920px)` | 748.16（= 1169×0.64） | **748** | 748 | **true** | 487..1235 | 487..1235 |

⇒ 窗口从 929 加宽到 1449，**主会话文字列宽 680→748，抽屉宽度同步 680→748**；窗口窄到 760 时文字列宽被宿主的 680px 下限夹住，抽屉宽度也就停在 680 —— **抽屉始终等于主会话文字列宽，一像素不差**。

**（c）左右都留边、不铺满会话区**（窗口 929）：
```
会话区（宿主会话滚动区 .wSkVaW_scrollBody）：{ x:56,  y:76,  w:871, h:860, right:927, bottom:936 }
插件那一行（会话文字列宽所在那行）：      { x:149, y:750, w:680, h:44,  right:829, bottom:794 }
抽屉：                                   { x:149, y:120, w:680, h:674, right:829, bottom:794 }
```
- 相对**会话区**：抽屉左缘 149 **>** 会话区左缘 56（右留 927−829=**98px**）；抽屉右缘 829 **<** 会话区右缘 927。⇒ **左右都留边、不铺满会话区**，成立。
- 相对**插件那一行**：左右边距都是 **0px** —— 抽屉**正好铺满主会话文字列宽那一栏**（这正是「宽度跟随主会话文字宽度」的实现口径；宿主的会话区本身在文字列宽两侧还有边）。

### 判据④ 抽屉高度不顶出可见区 —— **过**

`t149-r1.json` → `criterion4_height`（窗口 929×936）：
```
windowInnerHeight: 936
drawerTop: 120          drawerHeight: 674      drawerBottom: 794
chatAreaTop: 76        chatAreaHeight: 860   chatAreaBottom: 936
topInsideChatArea: true          ← 抽屉顶边 120 ≥ 会话可见区顶边 76
titleRect: { x:160, y:135, w:52, h:17, right:212, bottom:152 }
closeRect: { x:790, y:129, w:28, h:28, right:818, bottom:157 }
titleVisible: { inViewport: true, hitTag:"SPAN",  hitRole:"pending-drawer-title", hitIsItselfOrAncestor: true }
closeVisible: { inViewport: true, hitTag:"BUTTON",hitRole:"pending-drawer-close",  hitCls:"gb-focus", hitIsItselfOrAncestor: true }
titleInViewport: true   closeInViewport: true
titleHitIsItself: true  closeHitIsItself: true      ← elementFromPoint 命中它自己 ⇒ 看得见、未被裁剪
heightLeChatArea: true
heightLeChatAreaMinusComposer: true
```
**高度上限是真的按「会话可见区高 − 输入框那一块」算出来的**（`t149-r1.json` → `open.varChain` 原始变量值）：
```
depth 0  role=pending-drawer   --dsh-conversation-viewport-height = "calc(860px - 186px)"
depth 3  role=goal-dock-row    --gb-drawer-space = "860px"   --dsh-composer-height = "186px"
                                  --dsh-conversation-viewport-height = "860px"
```
⇒ 抽屉 `max-height` 计算值 **674px**（`calc(860px − 186px)`），实测抽屉高 **674px**，与会话可见区高 860 − 输入框 186 **精确相等**。三档窗口宽度下抽屉高都是 674、顶边都是 120（见 `widthSweep` 每档的 `drawerTop: 120` / `drawerHeight: 674`）。

### 判据⑤ 内容超出时在抽屉内部滚动（**真实 wheel**）—— **过**

`t149-r1.json` → `criterion5_scrollMetrics` ＋ `wheel`：
```
list:   { clientHeight: 584, scrollHeight: 584,  overflowY:"auto", scrollTop: 0 }   ← 目录没超出
detail: { clientHeight: 584, scrollHeight: 1272, overflowY:"auto", scrollTop: 0 }   ← 详情超出 688px
detailOverflows: true
```
**真实 wheel 事件**（`page.mouse.move` 到详情区中心 → `page.mouse.wheel(0, 700)`）：
```
target: { x:937, y:206 }
before: { detail: 0,   list: 0, chat: 170, doc: 0 }
after:  { detail: 634, list: 0, chat: 170, doc: 0 }
detailMoved: 634     ← 抽屉内部内容真的滚了 634px
chatMoved: 0        ← 主会话一像素没被连带滚走
```
⇒ 抽屉内容能滚（634px），**主会话 scrollTop 前后都是 170，没被连带滚走**。

### 判据⑥ 抽屉本身没退化 —— **过**

`t149-r1.json` → `criterion6_degrade`：
```
chatAreaClosed: { x:56, y:76, w:871, h:860, right:927, bottom:936 }
chatAreaOpen:   { x:56, y:76, w:871, h:860, right:927, bottom:936 }
chatAreaWidthUnchanged: true      chatAreaHeightUnchanged: true
columnsClosed: "273.734px 293.266px 89px"
columnsOpen:   "273.734px 293.266px 89px"     columnsUnchanged: true
position: "static"          positionIsStatic: true
gridColumn: "1 / -1"        gridColumnIsFull: true
gridRow: "3"                gridRowIs3: true
drawerRightVsRowRightPx: 0   ← 抽屉右缘 == 那一行右缘 ⇒ 从右缘出现
visible: {
  title:  { inViewport:true, hitRole:"pending-drawer-title",  hitIsItselfOrAncestor:true },
  close:  { inViewport:true, hitRole:"pending-drawer-close",  hitIsItselfOrAncestor:true },
  list:   { inViewport:true, hitRole:"pending-drawer-list",   hitIsItselfOrAncestor:true },
  detail: { inViewport:true, hitIsItselfOrAncestor:true },
  foot:   { inViewport:true, hitRole:"pending-drawer-foot",   hitIsItselfOrAncestor:true },
  submit: { inViewport:true, hitRole:"pending-submit",       hitIsItselfOrAncestor:true }
}
```
⇒ 聊天区宽高**一字不差**（871×860 前后相同）；三列宽度不变；`position: static`、`grid-column: 1 / -1`、`grid-row: 3`；**左目录 / 右详情 / 底部提交 / 右上角 × 四要件全部命中自己**（没被裁剪）。

### 判据⑦ ★ 原生目标横幅在场时抽屉内容仍完整可见 —— **过（但「压住」这件事本身已经不成立，见读数与总判）**

**造场景**：新会话 → 模型调 `goal_lifecycle` 声明目标（等进度条出现＝目标真落库）→ 点那一行的「同步」按钮把目标同步到宿主原生目标 → 宿主原生目标横幅真的出现 → 模型再调 `goal_ask` 挂待答提问 → 开抽屉。

`t149-r2d.json` → `sync.beforeClick`：
```
{ "text": "已创建目标，点此开启同步",
  "aria": "已创建目标，点此开启同步：本会话已创建目标，点此开启同步（把目标同步到 DSH 原生目标）" }
```
`t149-r2d.json` → `criterion7`：

**（a）正常窗口高（929×936）**
```
nativeBannerText: "进行中的目标"
nativeBannerRect: { x:185, y:772, w:78, h:24, right:263, bottom:796 }
rowRect:          { x:149, y:708, w:680, h:44, right:829, bottom:752 }
drawerRect:       { x:149, y:120, w:680, h:632, right:829, bottom:752 }
drawerMaxHeight: "632px"        drawerViewportHeightRaw: "calc(860px - 228px)"
drawerHeight: 632               saturatedAtMaxHeight: true      ← 内容把抽屉顶到上限了
drawerTop: 120    chatAreaTop: 76    topInsideChatArea: true
topInsideViewport: true          drawerBottomInsideViewport: true
allPartsVisible: true            contentFullyVisible: true      ← 六个部件全部命中自己
itemCount: 1
detailScroll: { clientHeight: 542, scrollHeight: 1398, overflowY:"auto" }   ← 内容超出、内部可滚
drawerCoversNative: { overlapY: 0, overlapX: 78, drawerBottomPx: 752, nativeTopPx: 772, gapPx: 20 }
```
⇒ **抽屉顶到 max-height 上限时，顶部标题与右上角 × 仍全部可见、内容完整、未被裁剪**（六个部件 `elementFromPoint` 全部命中自己）。

**（b）最坏情况：把窗口压矮（929×636），高度预算最紧**
```
rowVars: { gbDrawerSpace:"560px", composerHeight:"228px" }
drawerViewportHeightRaw: "calc(560px - 228px)"     drawerMaxHeight: "332px"
drawerRect: { x:149, y:120, w:680, h:332, right:829, bottom:452 }
drawerHeight: 332     saturatedAtMaxHeight: true
drawerTop: 120        chatAreaTop: 76      topInsideChatArea: true
allPartsVisible: true                       contentFullyVisible: true
detailScroll: { clientHeight: 242, scrollHeight: 1398, overflowY:"auto" }
nativeBannerRect: { x:185, y:472, w:78, h:24, bottom:496 }
drawerCoversNative: { overlapY: 0, overlapX: 78, drawerBottomPx: 452, nativeTopPx: 472, gapPx: 20 }
```
⇒ 窗口压到 636 高（可见区只剩 560px）时，抽屉上限自动收紧到 `calc(560px − 228px)=332px`，**顶边仍在 120（≥ 会话区顶边 76）、标题与 × 仍全部可见、内容完整、内部可滚**。

**（c）★ 一个必须说清的事实：抽屉现在根本压不住原生横幅。**
```
drawerCoversNative.overlapY = 0        （两档窗口都是 0）
drawerBottomPx − nativeTopPx = −20     （抽屉底边比横幅顶边高 20px，gapPx = 20）
```
原因（实测几何）：**位置对调之后，插件那一行在原生横幅的上方**（rowRect y=708..752，横幅 y=772..796），而抽屉是那一行的 grid 子项、`align-self:end` ⇒ 抽屉底边钉在那一行的底边（=752），**只往上长**；横幅在那一行下面 ⇒ 两者**恒有 20px 间隙、零重叠**。
换句话说：**「位置对调后抽屉会压住原生横幅」这个前提在当前实现下已经不成立**（那是 task-146 之前的布局）。本单实测到的真实状态是：**原生横幅在场时，抽屉不压它，而横幅本身完好、抽屉内容也完好**。

**（d）短内容那一档也测了（`t149-r2b.json`）**：横幅在场、抽屉只有 272 高（内容短）时，`allPartsVisible: true`、`contentFullyVisible: true`、`drawerCoversNative.overlapY: 0`、`drawerBottomMinusNativeTopPx: -20` —— 结论一致。

### 判据⑧ 那一行仍正常 —— **过**

`t149-r1.json` → `criterion8_row`：
```
columnsClosed: "273.734px 293.266px 89px"
columnsOpen:   "273.734px 293.266px 89px"      ← 抽屉开/关三列宽度一致
progressBar: { present:true, rect:{ x:435, y:772, w:120, h:6, right:555, bottom:778 },
                minWidth:"120px", inlineSize:"120px" }   progressBarHasWidth: true
bellClosed: { state:"pending", count:"2", ariaExpanded:"false", ariaLabel:"查看待你回答的模型提问（还有 2 个）",
              hitHeight:44, hitWidth:89, badgePresent:true, badgeText:"2" }
bellOpen:   { state:"pending", count:"2", ariaExpanded:"true",  ariaLabel:"关闭提问窗口",
              hitHeight:44, hitWidth:89, badgePresent:true, badgeText:"2" }
bellHitHeight: 44     bellHitHeightGe44: true
```
`t149-r1.json` → `esc`：
```
beforeEsc: { drawerPresent:true,  activeRole:"pending-bell" }
afterEsc:  { drawerPresent:false, activeRole:"pending-bell", activeTag:"BUTTON", bellAriaExpanded:"false" }
focusBackToBell: true
```
⇒ 进度条条形有非零宽度（120×6）；铃铛可点区高 **44 ≥ 44**；**Esc 关闭后焦点回到铃铛**、`aria-expanded` 复位为 `false`。

### 判据⑨ 提交只管当前这一条 —— **过**

`t149-r1.json` → `beforeSubmit` / `afterSubmit1` / `afterSubmitLast`：
```
beforeSubmit.items: [ { callId:"call_00_1DCX8eZwcXX2uO2bmzNe7484", current:"true"  },
                      { callId:"call_01_UC3pW6PxbcX2UsvN4s2H6417", current:"false" } ]
beforeSubmit.submitCallId: "call_00_1DCX8eZwcXX2uO2bmzNe7484"
beforeSubmit.noteCount: 3

afterSubmit1.fetchBodies: [
  {"op":"goal-ask-answer","sessionId":"session-c252fb50-7e54-4632-be00-6efa68592ba0",
   "callId":"call_00_1DCX8eZwcXX2uO2bmzNe7484",
   "answers":[{"id":"t149a1","selected":[]},{"id":"t149a2","selected":[]},{"id":"t149a3","selected":[]}]} ]
afterSubmit1.items: [ { callId:"call_01_UC3pW6PxbcX2UsvN4s2H6417", current:"true" } ]   ← 另一条仍在
afterSubmit1.bellCount:"1"  bellState:"pending"  badgeText:"1"

afterSubmitLast.fetchBodies: [ …上面那条…,
  {"op":"goal-ask-answer","sessionId":"session-c252fb50-7e54-4632-be00-6efa68592ba0",
   "callId":"call_01_UC3pW6PxbcX2UsvN4s2H6417",
   "answers":[{"id":"t149b1","selected":[]},{"id":"t149b2","selected":[]},{"id":"t149b3","selected":[]}]} ]
afterSubmitLast.drawerPresent: false
afterSubmitLast.bellCount: "0"   bellState: "empty"   badgePresent: false
afterSubmitLast.bellAriaExpanded: "false"   bellAriaLabel: "待答问题（已全部回答）"
afterSubmitLast.rowText: "已创建目标，点此开启同步\n0/3 项 · 0/6 点\n0/6 已完成\n提问"
```
⇒ 提交第 1 条时**请求体里只有一个 `callId`**，另一条仍在；**最后一条提交掉后铃铛回到收起态**（`state: empty`、无徽标、`aria-expanded: false`）。

提交按钮左边那句说明文字（`criterion9_hint`）：
```
hintText: "只提交当前这一条提问，其余仍留在铃铛里"
hintRect: { x:160, y:764, w:209, h:16, right:369, bottom:780 }
submitRect:{ x:772, y:759, w:46,  h:26, right:818, bottom:785 }
hintIsLeftOfSubmit: true
```

### 判据⑩ 回归：短唤起不刷屏；提问入口三态正常 —— **过**

`t149-r3.json` → `regression`（独立新会话、独立浏览器空间）：
```
state1（0 条待答）: rowHeight 44, drawerAutoOpened false,
  bell { present:true, state:"empty",  count:"0", ariaExpanded:"false",
         ariaLabel:"待答问题（已全部回答）", hitHeight:44, hitWidth:60,
         pillColor:"rgb(129, 133, 140)", badgePresent:false, badgeText:null }
state2（有 1 条待答）: rowHeight 44, drawerAutoOpened false,
  bell { present:true, state:"pending", count:"1", ariaExpanded:"false",
         ariaLabel:"查看待你回答的模型提问（还有 1 个）", hitHeight:44, hitWidth:89,
         pillColor:"rgb(245, 158, 11)", pillBorderColor:"rgb(245, 158, 11)",
         badgePresent:true, badgeText:"1" }
state3（答完后）: rowHeight 44, drawerAutoOpened false,
  bell { present:true, state:"empty",  count:"0", ariaExpanded:"false",
         ariaLabel:"待答问题（已全部回答）", hitHeight:44, hitWidth:60,
         pillColor:"rgb(129, 133, 140)", badgePresent:false, badgeText:null }

rowHeightNotExploded: true      neverAutoOpened: true
bellHitHeightGe44: true         bellPresentAtZero: true      bellZeroHasNoBadge: true
```
那一行的文案三态（`rowText`）：
```
state1: "未创建目标 本会话还没有目标：… 提问"
state2: "未创建目标 本会话还没有目标：… 提问 1"        ← 有题时多一个角标数字
state3: "未创建目标 本会话还没有目标：… 提问"          ← 答完回到原样
```
⇒ 那一行始终只有 **44px** 高，**不刷屏**；**抽屉不自动弹**（`neverAutoOpened: true`，三态里 `drawerAutoOpened` 全是 false）；铃铛三态都对：**0 条时灰（`rgb(129,133,140)`）、不消失、无角标**，**有题时黄（`rgb(245,158,11)`）＋角标数字**，**答完回到 0 条灰态**；可点区高 **44 ≥ 44**。


## 结论

| 判据 | 结果 | 一句话读数 |
|---|---|---|
| ① 宿主加载本仓源码 | **过** | 软链 + sha256 两侧一致 + 产物含 6 个新特征串 + pid 310425 是 19:37:47 那次拉起（晚于文件 mtime） |
| ② 不再拖垮宿主 | **过** | 静置 60 秒控制台新增 **0** 行；每个 sessionId `mount` = **1**；无 `ERR_*` |
| ③ **宽度跟随主会话文字宽度** | **过** | 抽屉宽 **680 / 680 / 748** ＝ 文字列宽 **680 / 680 / 748**（窗口 760 / 929 / 1449）；相对会话区左右各留 **93px / 98px** |
| ④ **高度不顶出可见区** | **过** | 顶边 **120** ≥ 会话区顶边 76；标题 y=135、× y=129，`elementFromPoint` 命中自己；高 **674** = 860 − 186 |
| ⑤ 抽屉内部滚动（真 wheel） | **过（正常窗口）／压矮那档部分成立** | 正常窗口 929×936：detail scrollTop **0→634**，主会话 **170→170（没动）**；压矮 929×636 那档 detail **0→700** 但主会话被连带滚 **132px**（见 §限制 4） |
| ⑥ 抽屉没退化 | **过** | 聊天区 871×860 前后一致；三列不变；`static` / `1 / -1` / `3`；四要件全部命中自己 |
| ⑦ **原生横幅在场仍完整可见** | **过（但「压住」前提不成立）** | 抽屉顶到 max-height（632px / 压矮后 332px）时六部件全部命中自己、`contentFullyVisible: true`；**与横幅 overlapY = 0、恒差 20px** |
| ⑧ 那一行仍正常 | **过** | 三列开/关一致；进度条 120×6；铃铛高 44；Esc 后焦点回铃铛 |
| ⑨ 提交只管当前这一条 | **过** | 请求体只有一个 `callId`；另一条仍在；最后一条提交后铃铛 `state: empty` |
| ⑩ 回归（不刷屏 / 三态） | **过** | 那一行恒 44px；不自动弹；铃铛三态都对（0 条灰无角标 / 有题黄＋数字 / 答完回落） |

### 总判

**（一）抽屉的宽度跟随与高度不顶出可见区，在真宿主里成立吗？**
**成立。** 宽度：三档窗口宽度下抽屉渲染宽度与主会话文字列宽**逐像素相等**（680/680/748），窗口从 929 加宽到 1449 时两者同步变宽；相对会话区左右都留边（93px / 98px），不铺满。高度：抽屉顶边 120 ≥ 会话可见区顶边 76，顶部标题与右上角 × 用 `elementFromPoint` 命中自己（看得见、未被裁剪），抽屉高 674 恰好等于「会话可见区高 860 − 输入框 186」，窗口压矮到 636 时上限自动收紧到 `calc(560px − 228px)=332px`，标题与 × 依旧可见。

**（二）抽屉压住原生横幅时内容仍完整可见吗？**
**内容完整可见：是；「压住」这件事本身：否 —— 当前布局下抽屉压不住原生横幅（恒差 20px、overlapY=0）。**
实测到的真实状态是：**位置对调之后插件那一行在原生横幅上方，抽屉底边钉在那一行底边、只往上长，所以与下方横幅恒有 20px 间隙、零重叠**；而**当原生横幅在场时（正常窗口高 936 与压矮窗口高 636 两档），抽屉内容全部完整可见、未被裁剪，内部还能滚**。

## 证据文件

**本单写的记录**：`plugins/dsh-goal-contract/docs/measurements/2026-12-06-hosted-web-task149-drawer-width-height.md`（本文件，已入版本库）

**未入版本库的原始证据**（都在 `plugins/dsh-goal-contract/.work/task-149/`）：

| 文件 | 是什么 |
|---|---|
| `t149-r1-width-height.mjs` | 轮次一探针脚本（宽度三档 / 高度 / 真 wheel / 提交 / 60 秒静置） |
| `t149-r1.json` | 轮次一全部读数（含 `criterion3_4_atWidthA` / `widthSweep` / `criterion4_height` / `criterion5_scrollMetrics` / `criterion6_degrade` / `criterion8_row` / `criterion9_hint` / `esc` / `afterSubmit1` / `afterSubmitLast` / `idleRegression`） |
| `t149-r1-closed.png` / `t149-r1-open.png` / `t149-r1-after-submit.png` | 关闭态 / 抽屉打开态 / 提交后 截图 |
| `t149-r1-width-760.png` / `t149-r1-width-929.png` / `t149-r1-width-1449.png` | 三档窗口宽度的截图 |
| `t149-r2b-native-banner.mjs` + `t149-r2b.json` | 轮次二探针与读数（原生横幅在场、抽屉短内容） |
| `t149-r2b-native-banner.png` / `t149-r2b-drawer-over-banner.png` | 原生横幅 / 横幅在场开抽屉 截图 |
| `t149-r2c-max-content.mjs` | 轮次二 c（**本轮跑失败**，见 §限制） |
| `t149-r2c-native-banner.png` | 轮次二 c 的原生横幅截图 |
| `t149-r2d-worst-case.mjs` + `t149-r2d.json` | 轮次二 d：原生横幅在场 + 抽屉顶到 max-height + 窗口压矮（**判据⑦ 的主证据**） |
| `t149-r2d-native-banner.png` / `t149-r2d-drawer-over-banner.png` / `t149-r2d-shrunk-drawer.png` | 横幅 / 横幅在场开抽屉 / 压矮后 截图 |
| `t149-r3-bell-states.mjs` + `t149-r3.json` | 轮次三：铃铛三态 + 短唤起不刷屏 |
| `t149-r3-state1-zero.png` / `t149-r3-state2-one.png` / `t149-r3-state3-zero.png` | 三态截图 |

**探针脚本（别人照着能重跑）**：
```
ego-browser nodejs -e "await import('file:///C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.work/task-149/t149-r1-width-height.mjs')"
ego-browser nodejs -e "await import('file:///C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.work/task-149/t149-r2b-native-banner.mjs')"
ego-browser nodejs -e "await import('file:///C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.work/task-149/t149-r2d-worst-case.mjs')"
ego-browser nodejs -e "await import('file:///C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.work/task-149/t149-r3-bell-states.mjs')"
```
（每个脚本自带 `taskSpace(...)` 独立浏览器空间；用完要关掉自己开的空间。）

**实测证据闸（`intake_verify`）**：本轮已就 `dsh-goal-contract@0.3.0` 提交并通过
```
实测证据闸：`dsh-goal-contract@0.3.0` 通过（这次「intake_verify submit」可以走）。
① 真触发：`goal_lifecycle` 于 2026-12-06T11:54:44.622Z 成功调用一次（callId=call_fcfcc27324e29b6a43bf5b21）
② 版本：磁盘 package.json = `0.3.0`，`ops_bash` 的输出里也出现该版本号（464 字原文）
③ 残留：已声明不适用（本次是只读真机实测，没有需要清成 0 的残留）
④ 写入：`docs/measurements/2026-12-06-hosted-web-task149-drawer-width-height.md` 读回命中 1/1 个关键串；`.work/task-149/t149-r1-width-height.mjs` 读回命中 1/1 个关键串
⑤ 原文：3 条（共 2275 字）
已落盘：`C:/Users/Administrator/.dsh/storages/dsh-intake-gate/verify/dsh-goal-contract@0.3.0.json`
```


## 限制

1. **轮次二 c（`t149-r2c-max-content.mjs`）本轮跑失败**：脚本在「点铃铛开抽屉」那一步抛错
   `page.waitForSelector timed out after 12000ms: [data-role="pending-drawer"]` —— 原因是那一次模型只调了 **1 次** `goal_ask`（脚本硬等 `count === '2'` 没等到就继续点铃铛，铃铛里没有可展开的条目）。**这条失败不影响判据⑦ 的结论**：判据⑦ 的主证据是轮次二 d（`t149-r2d.json`），它把「goal_ask ≥1 条」与「抽屉拉满」两件事都做成了。失败脚本与它的截图 `t149-r2c-native-banner.png` 都留在 `.work/task-149/` 里备查。
2. **轮次二（`t149-r2-native-banner.mjs`）第一次跑失败**：`ABORT: 宿主原生目标横幅没出现 ⇒ 判据⑦ 这轮跑不了`。原因是脚本等目标声明完成的条件写错了（`if (st.rowRect) break` —— 那一行一进页面就存在，于是没等目标真落库就点了同步），同步按钮当时还是「未创建目标」。修正版是 `t149-r2b-*.mjs`（等进度条出现）。
3. **「会话区」的口径**：判据③ 的「左右留边」是相对**宿主会话滚动区**（`.wSkVaW_scrollBody`，x=56..927）量的（左右各 93px / 98px）；相对**插件那一行**（= 主会话文字列宽那一栏，x=149..829）抽屉左右边距是 0px —— 因为抽屉按设计**就是**主会话文字列宽那么宽。两种口径的原始数字都贴在上面，没有含糊过去。
4. **判据⑤ 的「主会话不被连带滚走」**：正常窗口高（929×936）下测得 `chatMoved = 0`（干净通过）。压矮窗口（929×636）+ 横幅在场那一档（`t149-r2d.json` → `wheel`）实测 `detailMoved = 700`、`chatMoved = 132` —— 抽屉内部滚了 700px，**主会话同时被连带滚了 132px**。这一档窗口很矮、主会话剩余滚动余量很小，浏览器把滚轮余量沿滚动链接传给了外层。**这一条按「部分成立」记，不当作完全通过。**
5. **本轮只验了 Chromium（ego-browser 0.6.4.31 / Chromium 158）**；桌面版 DSH 没有参与。
6. **本轮没有测「窗口宽 < 760」的更窄档**：宿主自己的 `--dsh-chat-content-width` 有 680px 下限，再窄只是让会话区横向滚动，抽屉宽度不会变化。
7. **轮次三（铃铛三态）前两次跑失败，第三次才跑成**，原因都在浏览器侧、不是宿主侧：
   - 第一次：`page.waitForSelector timed out after 25000ms: [contenteditable="true"]` —— 首屏没等够就点「新建会话」。
   - 第二次：`page.goto timed out after 90000ms waiting for load` —— 连续几轮开着的 ego 标签页把浏览器拖慢，导航没提交。**核对过实例是健康的**：`curl` 带 token 返回 **303**（= 实例活着、token 有效）、`dsh web` 进程 pid **310425** 全程未变、`pgrep -c -f supervise-web.sh` = **1**。
   - 处置：用 `t149-zz-cleanup.mjs` 关掉**本单自己开的** 5 个空间（B2/B3/B4/C/C2，`closedManagedLabels: ["p1"]`），复查只剩一个**不是本单开的**空间（id 0，名字为空）原样留着；然后换新空间 C3 重跑，**跑成**，读数如上。
   - **本轮全程没有碰过用户桌面版 DSH，也没有另起第二个 `dsh web` 实例**（pid 310425 从 19:41 到现在未变）。

