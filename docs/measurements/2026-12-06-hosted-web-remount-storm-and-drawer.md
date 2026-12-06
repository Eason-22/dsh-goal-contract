# 2026-12-06 · 托管 web 真机验收：重挂载风暴是否消失 ＋ 一行三段 / 铃铛三态 / 抽屉覆盖几何

> task-138。**本轮一个字代码都没改**：`src/**`、`test/**`、`dist/**`、README、CHANGELOG、package.json、locale 全部未动
> （`git status --short` 前后完全一致，见 §限制）。
> 原始读数一律贴原文；「看着没问题」不算读数。

## 日期
2026-12-06（实测当天 14:22–14:40，WSL 托管 web 实例；实例在 14:37 用实例自己的 `restart-web.sh` 重启过一次并复验）

## 版本
- 插件：`plugins/dsh-goal-contract`，`package.json` version **0.3.0**（未发布；工作区有未提交改动）
- 被测的客户端产物：`dist/client.js`，**785317 字节**，md5 **`d2ffd570845353cf492c35ca6e857672`**（前 12 位 `d2ffd5708453`，与任务单给的一致）
- 被测的源码：`src/client.js`，743183 字节，md5 `8a8c8c86b4c420a5d348b1237c538645`
- 宿主实际下发给浏览器的那份插件客户端产物：见 §环境「宿主加载证据」

## 环境
- 宿主类型：**WSL 托管 web 实例**（`dsh web`，`restartMode: command` + `restartCommand: /home/fg/restart-web.sh`）
- 发行版：WSL **Ubuntu-22.04**（宿主侧 Windows）；WSL 内 Node **v24.15.0**
- 端口：**5601**（唯一监听者）；访问入口 `http://127.0.0.1:5601/?token=…`
- 插件加载方式：**`link:` 软链到工作区源码**
  ```
  lrwxrwxrwx 1 fg fg 97 Nov 25 20:31 /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract
      -> /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract
  ```
- 被测会话：`session-ebcc83e1-6f7f-4bda-9eaa-ac022779b4df`（已有 1 条待答问题）、`session-2f05f733-6d11-4195-aac5-f2059b7df207`（本轮新建，专门造 2 条待答问题）
- 浏览器自动化：ego-browser（Chromium）驱动真实页面；脚本在 `.work/t138/`（**未入版本库**）
- **用户桌面版 DSH 全程未参与**（没杀进程、没改配置、没重启它；它与本实例 profile/端口/状态目录隔离）

### 宿主加载证据（三层，缺一不可）
1. **软链**：上面那条 `ls -ld`（不是拷贝，是 `lrwxrwxrwx` 指向工作区）。
2. **磁盘哈希**：profile 侧与工作区侧是同一份（软链解析后）——
   ```
   d2ffd570845353cf492c35ca6e857672  dist/client.js                              （工作区，Windows 侧）
   d2ffd570845353cf492c35ca6e857672  /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract/dist/client.js   （WSL 侧）
   ```
3. **浏览器真的拿到了带新代码的那份**（页面里读 `performance.getEntriesByType('resource')` 拿到真实 URL，再在页面里 `fetch` 回来验特征串）：
   ```
   url: http://127.0.0.1:5601/plugins/??@deepseek-ai/dsh-client-ui-settings-shell/client.js,…,dsh-goal-contract/client.js,…&rev=3ed6e16a74ba
   status: 200
   bytes: 5755112
   markers: { "gb-dock-row-v2": true, "pending-drawer": true, "PENDING-PROBE": true, "pending-bell-badge": true }
   ```
   这四个特征串只存在于 task-128 之后的新 `dist/client.js`（一行三段 / 右侧抽屉 / 铃铛角标）。
4. **进程与端口（重启前后）**：
   ```
   重启前：2425 node /home/fg/.npm-global/bin/dsh web --port 5601 --no-open
   执行：  /home/fg/restart-web.sh; echo exit=0
   重启后：15187 node /home/fg/.npm-global/bin/dsh web --port 5601 --no-open
   监听：  LISTEN 0 511 127.0.0.1:5601 0.0.0.0:* users:(("MainThread",pid=15187,fd=23))
   守护：  pgrep -c -f '[s]upervise-web.sh' = 1        ← 只有 1 个守护循环
   日志：  [supervisor] dsh web exited at 2026-12-06T14:37:10+08:00, relaunching in 2s   ← 只有 1 条，没有双拉起互撞
   ```
   重启后新 token：`p5t7ZqGzFzWoWdgAjsor_C4zGTuhKOyHSeoKoBgVOdk`

## 测什么（11 条判据，逐条给「过 / 不过」+ 读数原文）
1. **★ 重挂载风暴是否消失**：打开会话静置 60 秒，把控制台里 `[dsh-goal-contract][PENDING-PROBE]` 的行**按 step × sessionId 计数**。同一个 sessionId 的 `mount` 只出现 1 次；`load`/`judge` 是个位数。
2. **宿主是否流畅**：同一时段页面能正常输入、切换会话不卡；控制台没有 `ERR_UNEXPECTED` / `ERR_FAILED` 成片刷屏。
3. **一行三段**：输入框上方那一行里同步按钮最左、进度条中间、铃铛最右；宿主原生目标横幅另占一行且在其上方。
4. **铃铛三态**：有 1 条待答问题 ⇒ 黄色 + 角标显示 1；0 条 ⇒ 灰色、铃铛仍在、不显示数字。
5. **铃铛可点区域 ≥44×44**（读 bounding box）。
6. **抽屉能打开且是覆盖式**：点铃铛后抽屉从右侧出现；聊天区宽度与位置前后完全一致（不挤压）；抽屉没有被宿主输入框卡片的 overflow 裁剪（左目录、右详情、底部提交、右上角 × 全都完整可见）。
7. **抽屉高度**：内容超出时抽屉内部滚动，不撑破主会话窗口。
8. **Esc / × 关闭**：关后焦点回到铃铛。
9. **提交只管当前这一条**：抽屉里有 2 条待答提问时，选中第 1 条、填答案、点提交 ⇒ 只发出当前那一条的 `callId`，第 2 条仍在抽屉目录里；提交成功后第 1 条立刻消失。
10. **提交按钮左边有那句说明文字**（「只提交当前这一条提问，其余仍留在铃铛里」）。
11. **回归**：`goal_ask` 挂起 → 回答 → 模型被唤醒接着干；同步按钮 8 种状态文案没被改。

## 怎么跑的（命令原文，别人照着能重跑）
```bash
# ① 起 / 重启托管实例（WSL；不动桌面版 DSH）
wsl.exe -d Ubuntu-22.04 -- bash -c "cd /home/fg; setsid nohup /home/fg/supervise-web.sh >/dev/null 2>&1 </dev/null & disown"
wsl.exe -d Ubuntu-22.04 -- bash -c "/home/fg/restart-web.sh; echo exit=$?"   # 只杀 5601 那个进程，拉起交给守护循环
grep -o 'http://127\.0\.0\.1:5601/?token=[^[:space:]]*' /home/fg/dsh-web-supervisor.log | tail -1

# ② 真机探针（ego-browser 驱动真实页面；脚本见「证据文件」）
ego-browser nodejs -e "await import('file:///C:/…/plugins/dsh-goal-contract/.work/t138/round-01-open.mjs')"
ego-browser nodejs -e "await import('file:///C:/…/plugins/dsh-goal-contract/.work/t138/round-02-storm.mjs')"
ego-browser nodejs -e "await import('file:///C:/…/plugins/dsh-goal-contract/.work/t138/round-03-drawer.mjs')"
ego-browser nodejs -e "await import('file:///C:/…/plugins/dsh-goal-contract/.work/t138/round-04-close-submit.mjs')"
ego-browser nodejs -e "await import('file:///C:/…/plugins/dsh-goal-contract/.work/t138/round-05-two-pending.mjs')"
ego-browser nodejs -e "await import('file:///C:/…/plugins/dsh-goal-contract/.work/t138/round-06-host-bundle.mjs')"
ego-browser nodejs -e "await import('file:///C:/…/plugins/dsh-goal-contract/.work/t138/round-07-drawer-scroll.mjs')"
ego-browser nodejs -e "await import('file:///C:/…/plugins/dsh-goal-contract/.work/t138/round-08-native-banner.mjs')"
ego-browser nodejs -e "await import('file:///C:/…/plugins/dsh-goal-contract/.work/t138/round-09-after-restart.mjs')"

# ③ 同步按钮 8 态文案有没有被改（源码级对照 HEAD）
git -C plugins/dsh-goal-contract diff -U0 src/client.js | grep -E "^[+-][[:space:]]*(text|aria): '"   # 空 ⇒ 一条可见文案字面量都没改
```

关键做法（两条，与结论直接相关）：
- **控制台行要一条不漏地抓到**：用 CDP `Page.addScriptToEvaluateOnNewDocument` 在**任何页面脚本之前**注入一个 `console.*` + `window.onerror` 的记录器（`window.__t138log`），再按 `step` + `sessionId` 解析计数。事后统计，漏的是首屏挂载那一批。
- **提交只发了哪一条**：在页面里包一层 `window.fetch`，把每次请求的 `url` / `method` / `body` 记下来；请求体原文就是判据。

## 原始读数

### 判据① 重挂载风暴 —— **过**
`round-02-storm.json`（静置 60 秒前后对比）：

```
before: { total: 5 }        ← 页面已加载 5 条控制台消息
after : { logTotal: 5, probeTotal: 4,
          byStep:   { mount: 1, judge: 2, load: 1 },
          bySession:{
            "mount|session-ebcc83e1-6f7f-4bda-9eaa-ac022779b4df": 1,
            "judge|session-ebcc83e1-6f7f-4bda-9eaa-ac022779b4df": 2,
            "load|session-ebcc83e1-6f7f-4bda-9eaa-ac022779b4df": 1
          },
          errCount: 0 }
idleSeconds: 60
```
- **静置 60 秒，控制台消息数 5 → 5（新增 0 行）**；`mount` **只出现 1 次**，`load` 1 次、`judge` 2 次（都是个位数）。
- 四条 PENDING-PROBE 原文（`round-02-console.txt`）：
  ```
  [886ms][warn] [dsh-goal-contract][PENDING-PROBE] {"step":"mount","sessionId":"session-ebcc83e1-…","hasSessionProp":true,…,"faceHasGetSnapshot":true,"faceHasSubscribe":true}
  [886ms][warn] [dsh-goal-contract][PENDING-PROBE] {"step":"judge","sessionId":"session-ebcc83e1-…","stateIsNull":true,…,"count":0,"total":0,"wouldRender":false}
  [10647ms][warn] [dsh-goal-contract][PENDING-PROBE] {"step":"load","sessionId":"session-ebcc83e1-…","snapshotPresent":true,"snapshotHasPendingInfo":true,"httpStatus":200,"routeOk":true,"routeStatus":200,"payloadPendingCount":3,"payloadPendingLength":3,…}
  [10656ms][warn] [dsh-goal-contract][PENDING-PROBE] {"step":"judge","sessionId":"session-ebcc83e1-…","stateHasView":true,"hasPendingInfo":true,"entriesLength":3,"unansweredLength":1,"count":1,"total":3,"wouldRender":true}
  ```
- **重启后再验一次（14:37 用 `restart-web.sh` 重启，新 token 重新开页）**：同样
  ```
  probeByStep: { mount: 1, judge: 2, load: 1 }   probeTotal: 4
  afterRestartPlus30s: { probeTotal: 4, logTotal: 5 }   ← 再静置 30 秒，新增 0 行
  errCount: 0
  ```

### 判据② 宿主是否流畅 —— **过**
```
aliveMs: 2                       ← 静置 60 秒后一次真实 DOM 往返只用 2 毫秒
errCount: 0
errs: []
```
- 静置期间控制台**没有任何** `ERR_UNEXPECTED` / `ERR_FAILED` / `TypeError` / `ReferenceError`；整场只 5 条消息，4 条是 PENDING-PROBE，1 条是别的插件的 `[dsh-tool-visibility] client loaded {...}`。
- 交互证据（后续轮次都能正常打字、发消息、等模型跑完一轮、点按钮、开关抽屉）—— 没有一次超时或卡死。
- 重启后 `errCount` 仍为 **0**。

### 判据③ 一行三段 —— **过**（三段的左右次序与原生横幅独占一行都量到了）
关抽屉时（`round-03-before.json`）：
```
dockRowClass: "gb-dock-row gb-dock-row-v2"
dockRowDisplay: "grid"
dockRowGridCols: "273.734px 293.266px 89px"
sync    : { x: 149, y: 758, w: 274, h: 28 }
progress: { x: 435, y: 761, w: 293, h: 22 }
bellWrap: { x: 740, y: 750, w: 89,  h: 44 }
```
⇒ 同步按钮最左（x=149）→ 进度条中间（x=435）→ 铃铛最右（x=740），同一行（y 750–794，容器 `display:grid`）。

**宿主原生目标横幅另占一行且在其上方**（`round-08-native-banner.json`，点同步按钮让宿主真的建出原生目标之后）：
```
slotCls: "wSkVaW_composerStack"   slotDisplay: "flex"   slotFlexDir: "column"
kids[0] = 宿主原生目标横幅  class="nLMEza_dock"  rect { x:312, y:592, w:578, h:36 }
        text: "进行中的目标 / 真机验收（task-138）：用 goal_ask 挂起新问题 qc… / 已完成 / 2/2 项 · 3/3"
rowBox  = 插件那一行三段    class="gb-dock-row gb-dock-row-v2"  rect { x:312, y:634, w:578, h:160 }
```
⇒ 原生横幅 y=592–628，插件那一行 y=634–794：**横幅独占一行，且在那一行上方**。

### 判据④ 铃铛三态 —— **过**
| 态 | 读数 |
|---|---|
| 1 条待答 | `data-state="pending"`、`data-count="1"`、角标 `pending-bell-badge` 文本 `"1"`、药丸 `color: rgb(245,158,11)`（琥珀/黄）、`borderColor: rgb(245,158,11)` |
| 2 条待答 | `data-state="pending"`、`data-count="2"`、角标文本 `"2"` |
| 0 条待答 | `data-state="empty"`、角标 **`badgePresent: false`**、`badgeText: null`、药丸 `color: rgb(129,133,140)` / `borderColor: rgb(129,133,140)`（灰）、**铃铛仍在**（`bellPresent: true`，rect `{x:769,y:750,w:60,h:44}`） |

### 判据⑤ 铃铛可点区域 ≥44×44 —— **过**
```
bell: { x: 740, y: 750, w: 89,  h: 44 }     ← 有 1 条待答时
bell: { x: 769, y: 750, w: 60,  h: 44 }     ← 0 条待答时（没有角标，宽度收窄，高度仍 44）
bell: { x: 740, y: 710, w: 89,  h: 44 }     ← 重启后复验
```
高度恒为 **44**（宽 ≥44）⇒ 可点区域 ≥44×44。

### 判据⑥ 抽屉覆盖式 + 不被裁剪 —— **过（但有一处副作用，见 §结论）**
**聊天区宽度与位置前后完全一致**（`round-03-before.json` vs `round-03-after.json`）：
```
before  chatArea (class "wSkVaW_scrollBody") { x:56, y:76, w:871, h:860, right:927, bottom:936 }
after   chatArea (class "wSkVaW_scrollBody") { x:56, y:76, w:871, h:860, right:927, bottom:936 }
```
⇒ **一字不差**，聊天区没有被挤压。

**抽屉从右缘出现，420px**：
```
drawer: { x:409, y:524, w:420, h:270, right:829, bottom:794 }
        display:flex  position:static  overflowY:hidden
        text: "待答问题 / × / 真机验证（改后重跑）：托管 web 实例监听的端口号是多少？ / … / 只提交当前这一条提问，其余仍留在铃铛里 / 提交"
```
（抽屉右缘 829 = 那一行的右缘 829 ⇒ 从右缘滑出；`position: static` + 父级 `display:grid` ⇒ 纯 Grid 覆盖，没有 fixed/absolute/portal。）

**四个要件全都完整可见**：
```
drawerList  : { x:410, y:570, w:152, h:180 }   ← 左目录
drawerDetail: { x:562, y:570, w:266, h:180 }   ← 右详情
drawerFoot  : { x:410, y:750, w:418, h:43  }   ← 底部（说明文字 + 提交）
drawerClose : { x:790, y:533, w:28,  h:28  }   ← 右上角 ×
submit      : { x:772, y:759, w:46,  h:26  }   ← 提交按钮
```

**裁剪链**（每个祖先的 overflow 与盒子；抽屉与所有要件都在最里层那个 overflow:hidden 的祖先之内）：
```
clipChainOfSubmit:
  { cls:"",                 overflow:hidden, rect { x:409, y:524, w:420, h:270, right:829, bottom:794 } }   ← 抽屉自己
  { cls:"wSkVaW_scrollBody", overflow:auto,  rect { x:56,  y:76,  w:871, h:860, right:927, bottom:936 } }
  { cls:"wSkVaW_root",       overflow:hidden, rect { x:56,  y:0,   w:873, h:936, right:929, bottom:936 } }
  { cls:"pI_x6G_centerCol",  overflow:hidden, rect { x:56,  y:0,   w:873, h:936, right:929, bottom:936 } }
  { cls:"pI_x6G_frame",      overflow:hidden, rect { x:0,   y:0,   w:929, h:936, right:929, bottom:936 } }
```
⇒ 抽屉 (409–829, 524–794) 与四个要件全部落在 `wSkVaW_scrollBody` (56–927, 76–936) 之内 ⇒ **没有被宿主输入框卡片的 overflow 裁剪**。

### 判据⑦ 抽屉内部滚动 —— **过**（`round-07-drawer-scroll.json`，让 agent 真的挂一个 760 字 detail 的长问题把内容顶到溢出）
```
drawer      : { h:860, maxHeight:"860px", overflowY:"hidden" }     ← max-height 解析自 --dsh-conversation-viewport-height
drawerBody  : { h:770, overflowY:"visible" }
drawerList  : { clientHeight:770, scrollHeight:770, overflowY:"auto" }
drawerDetail: { clientHeight:770, scrollHeight:956, overflowY:"auto" }   ← 内容超出 186px
viewport    : { w:929, h:936 }
composerRect: { x:133, y:816, w:708, h:36, bottom:852 }            ← 输入框没被顶飞
chatScroll  : { clientHeight:860, scrollHeight:4071, scrollTop:3211 }
```
**真滚一下**（`scrollTop = 9999`）：
```
before: { detail: 0,   list: 0, page: 3211 }
after : { detail: 186, list: 0, page: 3211 }
```
⇒ 抽屉详情区自己滚到 186px（正好是溢出量），**整页的 scrollTop 一动没动** ⇒ 是抽屉内部滚动，不是把主会话窗口撑破。

### 判据⑧ Esc / × 关闭后焦点回到铃铛 —— **过**（`round-04-close-submit.json`）
```
beforeEsc : { drawerPresent: true,  activeElement: { tag:"BUTTON", role:"pending-bell", id:"dsh-goal-contract-pending-bell", ariaLabel:"关闭提问窗口" } }
afterEsc  : { drawerPresent: false, activeElement: { …, ariaLabel:"查看待你回答的模型提问（还有 1 个）" }, activeIsBell: true, bellAriaExpanded: "false" }
beforeTimes: { drawerPresent: true }
afterTimes : { drawerPresent: false, activeElement: { …, ariaLabel:"查看待你回答的模型提问（还有 1 个）" }, activeIsBell: true, bellAriaExpanded: "false" }
```

### 判据⑨ 提交只管当前这一条 —— **过**（`round-05-two-pending.json`；两条待答问题由 agent **两次独立的 `goal_ask` 调用**产生）
```
bellAfterAsk: { count: "2", state: "pending" }

drawerBeforeSubmit:
  items: [
    { callId:"call_00_sNI3ipRWqnfL0doCcTGh4920", current:"true",  text:"第一条待答问题：托管 web 实例监听的端口号是多少？" },
    { callId:"call_01_1bq3oTnmkucMoCaivSbB2849", current:"false", text:"第二条待答问题：右侧抽屉的宽度是多少像素？" }
  ]
  submitCallId: "call_00_sNI3ipRWqnfL0doCcTGh4920"
  hint: "只提交当前这一条提问，其余仍留在铃铛里"

提交后抓到的请求体（fetch 拦截，原文）：
  url:  "api/dsh-goal-contract/state"
  method: "POST"
  body: {"op":"goal-ask-answer","sessionId":"session-2f05f733-6d11-4195-aac5-f2059b7df207",
         "callId":"call_00_sNI3ipRWqnfL0doCcTGh4920",
         "answers":[{"id":"qa","selected":[],"custom":"第一条的回答：端口 5601。"}]}

afterSubmit:
  items: [ { callId:"call_01_1bq3oTnmkucMoCaivSbB2849", current:"true", text:"第二条待答问题：右侧抽屉的宽度是多少像素？" } ]
  bellCount: "1"   bellState: "pending"   badgePresent: true   badgeText: "1"
```
⇒ 请求体里**只有一个 `callId`**（就是当前选中的第 1 条）；提交后第 1 条立刻从目录里消失，**第 2 条仍在目录里**（并成为当前项），铃铛角标 2 → 1。

### 判据⑩ 提交按钮左边有说明文字 —— **过**
```
hintText: "只提交当前这一条提问，其余仍留在铃铛里"
hintLeftOfSubmit: { hintRight: 629, submitLeft: 772, hintIsLeft: true }
```

### 判据⑪ 回归 —— **过**
**① `goal_ask` 挂起 → 回答 → 模型被唤醒接着干**（同一会话正文原文，`round-06` 抓的正文尾部）：
```
14:30 已完成，用时 3秒
两条问题已分别挂起（两次独立的 goal_ask 调用，各自一个调用 id）：
1  qa  call_00_sNI3ipRWqnfL0doCcTGh4920  第一条待答问题：托管 web 实例监听的端口号是多少？
2  qb  call_01_1bq3oTnmkucMoCaivSbB2849  第二条待答问题：右侧抽屉的宽度是多少像素？
我没有作答，也没有合并这两条。…

14:30 已完成，用时 6秒
已按你的答复处理：
qa 已结案并作废
问题：托管 web 实例监听的端口号是多少？
你的回答：5601
已用 voidCallIds 把那条挂起记录（call_00_sNI3ipRWqnfL0doCcTGh4920）作废，不会再重复追问。
qb 仍在待答清单里等你
问题：右侧抽屉的宽度是多少像素？（id qb，调用 id call_01_1bq3oTnmkucMoCaivSbB2849）
保持原样挂着，没有重问、也没有替你猜答案。
```
页面正文长度 767 → 1387 字（`bodyLenBefore: 767` ⇒ `bodyLen: 1387`）⇒ 模型确实被唤醒并接着干了。

**② 同步按钮 8 种状态文案没被改** —— **源码级对照（不是 8 态逐个在 UI 上点过）**：
```
$ git diff -U0 src/client.js | grep -E "^[+-][[:space:]]*(text|aria): '"
（空 —— 整个 src/client.js 的 diff 里，一条可见文案字面量都没改）
```
八个状态串在 HEAD 与工作区出现次数完全相同：
```
已同步                   HEAD=2  WORKTREE=2
读取中…                  HEAD=1  WORKTREE=1
无法同步                 HEAD=1  WORKTREE=1
同步丢了                 HEAD=1  WORKTREE=1
已完成                   HEAD=2  WORKTREE=2
同步已暂停                HEAD=1  WORKTREE=1
已创建目标，点此开启同步      HEAD=2  WORKTREE=2
```
真机上另有两个状态亲眼见过（`round-08` / `round-01`）：
```
beforeSync: syncText="已创建目标，点此开启同步"
            syncAria="已创建目标，点此开启同步：本会话已创建目标，点此开启同步（把目标同步到 DSH 原生目标）"
afterSync : syncText="已完成"
            syncAria="已完成：本会话的目标已经完成（原生目标也收尾了），不需要再同步"
```

## 结论
| 判据 | 结果 | 一句话 |
|---|---|---|
| ① 重挂载风暴 | **过** | 静置 60 秒控制台新增 **0 行**；`mount`=1、`load`=1、`judge`=2（全是个位数） |
| ② 宿主流畅 / 无刷屏 | **过** | DOM 往返 **2 ms**；`ERR_UNEXPECTED`/`ERR_FAILED` **0 条** |
| ③ 一行三段 + 原生横幅独占一行在上方 | **过** | sync x=149 / progress x=435 / bell x=740；原生横幅 y=592–628、插件那行 y=634–794 |
| ④ 铃铛三态 | **过** | 1 条→黄 `rgb(245,158,11)`+角标 1；2 条→角标 2；0 条→灰 `rgb(129,133,140)`、铃铛仍在、**无角标** |
| ⑤ 铃铛 ≥44×44 | **过** | 89×44 / 60×44，高恒 44 |
| ⑥ 抽屉覆盖式 + 不被裁剪 | **过**（有副作用，见下） | 聊天区 56/76/871/860 **前后一字不差**；抽屉 420px 在右缘；四个要件全在 `wSkVaW_scrollBody`(56–927,76–936) 内 |
| ⑦ 抽屉内部滚动 | **过** | 详情区 client 770 / scroll 956，滚后 scrollTop 0→**186**，整页 scrollTop 3211 **不动**；抽屉 max-height 解析成 **860px** |
| ⑧ Esc / × 后焦点回铃铛 | **过** | `activeElement` = `pending-bell`，`aria-expanded="false"` |
| ⑨ 提交只管当前这一条 | **过** | 请求体**只有一个 callId**；第 2 条仍在目录里；角标 2→1 |
| ⑩ 提交按钮左边说明文字 | **过** | 「只提交当前这一条提问，其余仍留在铃铛里」，hintRight 629 < submitLeft 772 |
| ⑪ 回归 | **过**（8 态文案是源码级对照） | 模型被唤醒接着干（正文 767→1387 字）；diff 里可见文案字面量改动数 **0** |

### ⚠️ 两条实测出来的副作用（如实记录，不在本单 11 条判据里，未改代码）
1. **抽屉打开时，那一行三段自己的列会被挤**：`gridTemplateColumns` 从 `273.734px 293.266px 89px` 变成 `236px 0px 420px`
   —— 原因：抽屉 `grid-column: 1 / -1` 跨三列，420px 的宽度摊到列上 ⇒ **中间那段进度条宽度变 0（看不见）**，同步按钮从 274px 被压到 236px。
   （聊天区本身没被挤压，已量过一字不差。）
   另有一个极端读数：会话没有契约、同步按钮的长说明文字（"本会话还没有目标：先在「目标追踪」页签里声明目标…"）在只剩 236px 宽的列里换行，`goal-dock-row` 高度从 44px 涨到 **1916px**。
2. **最后一条提交掉之后，铃铛的 aria-label 还停在「关闭提问窗口」**：抽屉元素已经不在了（`pending.unanswered.length === 0` ⇒ 不渲染），但组件里的 `open` 状态没复位 ⇒ `aria-label="关闭提问窗口"`、`aria-expanded` 仍为 `true`。读数：
   ```
   afterSubmit: { drawerPresent:false, bellLabel:"关闭提问窗口", bellState:"empty", bellCount:"0", badgePresent:false }
   ```
   （可见文案「提问」与角标都对，只有 aria-label 与 `aria-expanded` 说岔了。）

### 总判
- **① 现在把这个插件打开还会不会拖垮宿主？—— 不会。** 依据：同一个 sessionId 的 `mount` 只出现 **1 次**（不是反复出现），静置 60 秒控制台**新增 0 行**，`load`/`judge` 是个位数（1/2），无 `ERR_UNEXPECTED`/`ERR_FAILED`，静置后 DOM 往返 **2 ms**；重启实例后复验仍是 `mount=1 / judge=2 / load=1`。
- **② 抽屉的 Grid 覆盖在真宿主里成立吗？—— 成立。** 抽屉是 `position:static` 的 Grid 覆盖（无 fixed/absolute/portal），聊天区宽度与位置前后**一字不差**，抽屉 420px 从右缘滑出，左目录 / 右详情 / 底部提交 / 右上角 × **全部完整可见、没有宿主输入框卡片的 overflow 裁剪**；内容超出时是抽屉内部在滚（详情区 770→956，滚后 scrollTop 186，整页 scrollTop 不动），没有撑破主会话窗口。**唯一副作用**：抽屉开着的时候，它自己那一行三段的列会被挤（进度条宽度变 0），这属于「覆盖式」的代价，不是裁剪。

## 证据文件
进版本库的：
- 本记录：`plugins/dsh-goal-contract/docs/measurements/2026-12-06-hosted-web-remount-storm-and-drawer.md`

**未入版本库**（在 `.work/t138/`，`.work/` 被 git 忽略；别人照着能重跑）：
| 文件 | 内容 |
|---|---|
| `.work/t138/round-01-open.mjs` | 开页 + 装控制台拦截器 + 首屏读数（探针脚本） |
| `.work/t138/round-02-storm.mjs` | 静置 60 秒 + 按 step×sessionId 计数（判据①②） |
| `.work/t138/round-03-drawer.mjs` | 开抽屉前后几何 + 裁剪链（判据③⑥⑦） |
| `.work/t138/round-04-close-submit.mjs` | Esc / × + 焦点 + 提交请求体（判据⑧⑨⑩） |
| `.work/t138/round-05-two-pending.mjs` | 造 2 条待答问题 → 提交只管当前这条（判据⑨） |
| `.work/t138/round-06-host-bundle.mjs` | 宿主实际下发的那份插件客户端产物 + 标记串（宿主加载证据）+ 唤醒正文（判据⑪） |
| `.work/t138/round-07-drawer-scroll.mjs` | 长内容把抽屉顶到溢出 + 真滚一下（判据⑦） |
| `.work/t138/round-08-native-banner.mjs` | 点同步建原生目标 + 量原生横幅那一行（判据③） |
| `.work/t138/round-09-after-restart.mjs` | `restart-web.sh` 重启后复验（判据①②） |
| `.work/t138/round-01-state.json`、`round-02-storm.json`、`round-02-console.txt`、`round-03-before.json`、`round-03-after.json`、`round-04-close-submit.json`、`round-05-two-pending.json`、`round-06-host-bundle-and-banner.json`、`round-07-drawer-scroll.json`、`round-08-native-banner.json`、`round-09-after-restart.json` | 各轮原始读数 |
| `.work/t138/round-01-snapshot.txt`、`round-03-snapshot.txt` | 无障碍树原文 |
| `.work/t138/round-01-shot.png`、`round-03-drawer-open.png`、`round-04-after-submit.png`、`round-05-after-submit.png`、`round-07-drawer-overflow.png`、`round-08-native-banner.png`、`round-09-after-restart.png` | 截图 |

## 限制
1. **只测了 WSL 托管 web 端（`dsh web` / 5601）**。**桌面版 DSH 本轮完全没碰**（没杀进程、没改配置、没重启）—— 两条路径代码不同，web 过了**不等于**桌面过了。
2. **只测了 Chromium（ego-browser）一种浏览器**，没测窄屏（`@media (max-width:34rem)` 那条「进度条退化成第二行」的分支**没触发过**）与深色主题。
3. **同步按钮 8 种状态文案只做了源码级对照**（`git diff` 里可见文案字面量改动数 0 + 8 个串的出现次数一致），**没有在 UI 上把 8 态逐个点出来**；真机上亲眼见到的只有「已创建目标，点此开启同步」「已完成」「未创建目标」三态。
4. **样本来自单台机器、单个实例、单个模型账号**（`DeepSeek-V4.1-Flash`）；没有做多轮重复采样，也没有在「内存打满」的极端负载下复现那次事故。
5. **本轮只改了状态、没动布局**：抽屉打开时那一行三段被挤（进度条宽度变 0）这件事**没改**——本单是验收单，不是施工单；要不要改由主代理和用户定。
6. **判据⑪「回答后模型被唤醒」是在本轮新建的会话里验的**；那台实例上用户原有的会话（`session-ebcc83e1-…`）里那条待答问题也被答过并同样消失了（角标 1→0），但那条会话的唤醒正文没单独抓快照。
