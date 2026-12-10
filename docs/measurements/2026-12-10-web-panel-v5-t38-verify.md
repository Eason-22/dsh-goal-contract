# web 端真面板实测 · t38 验证报告（v5-preview 验收）

- 验证者：verifier-2（**只读验证**：仓库文件一个没改；只动过**测试实例的 profile 软链**与实例进程，见 §0.2）
- 被测对象：t36 主界面 + t37 设置页（产物 = `dist/client.js`，构建时刻 2026-12-10 10:46:25，source-sha256 `b56e39670639e47e`）
- 规格：`docs/ui-preview/v5-preview.html`
- 方法：`dsh-hosted-ui-verify`（三层证据：触发 / 痕迹 / 结果），探针脚本 `round-01..07.mjs` 全在 `%TEMP%/dsh-verify-t38/`
- 时点：2026-12-10 10:57 ~ 11:05 (+08:00)

---

## 〇、环境三件套与两处必须先说的事

### 0.1 实例 / 端口 / token（现读）

```
$ wsl.exe -d Ubuntu-22.04 -- cat /home/fg/.dsh/storages/dsh-autorestart/access.json
{ "bootId": "6a632756-3ced-4dbb-b2a3-87f20a192588", "pid": 586422, "port": 5601,
  "url": "http://127.0.0.1:5601/?token=kLU9NZUNUml4wDt8B1yNr2K0lbXIHkHeXSA9rWXuCiM", ... }

$ powershell -NoProfile -Command "netstat -ano | Select-String ':5601'; Invoke-WebRequest http://127.0.0.1:5601/"
  TCP  127.0.0.1:5601  LISTENING  17376
  resp: 远程服务器返回错误: (401) 未经授权      ← TCP 通、只是要 token

PID 稳定性（间隔 6 秒两次）：586422 / 586422   ← 一致，无崩溃循环
插件激活（守护日志）：[dsh-goal-contract][PROJ-PROBE] event="register" outcome="resolved"
唯一没激活的插件是 dsh-agent-teams（web profile 里没装这个包），与本插件无关
```

### 0.2 ⚠ 我动过测试环境（**没有动仓库任何文件**）

开工时 `web` profile 的插件软链指向**另一个 worktree**：

```
改前：/home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract
      -> /mnt/c/.../plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e   ← 12-08 的旧检出
      那个检出里 src/client.js 含「执行方案」= 0 处（老面板：顶栏是「目标执行文档」「调整记录」）
```

⇒ 按 skill 第 1 节「插件必须是软链，否则验的是旧代码」，我把软链重指到**被测 worktree** 并重启实例：

```
$ wsl.exe -d Ubuntu-22.04 -- ln -sfn /mnt/c/.../worktrees/dsh-080c1904-94df \
      /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract
改后：-> /mnt/c/.../plugins/dsh-goal-contract/.agents/worktrees/dsh-080c1904-94df
$ wsl.exe -d Ubuntu-22.04 -- pkill -f "dsh web --port 560[1]"   # 守护循环 supervise-web.sh 自己拉起
```

**还原命令**（若要回到旧检出）：
`wsl.exe -d Ubuntu-22.04 -- ln -sfn /mnt/c/.../worktrees/dsh-d8193892-092e /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract` + 再 pkill 一次。

改前那版实例的**第一手证据**留着（`shot-01-opened.png` / `snapshot-01.txt`）：顶栏是「目标执行文档」「调整记录」「设置」。

---

## 一、验收逐条（每条 = 触发 / 痕迹 / 结果）

### ① 顶栏只有「执行方案」「设置」；执行方案浮窗含方案 + 未完结事项 + 下一步 —— **部分通过（1 条硬缺陷）**

**触发**：真鼠标点 `button[aria-label="打开执行方案"]`。
**痕迹（snapshot 原文，snapshot-02.txt:60 / :69）**：

```
button "打开执行方案" [ref=59, loc=css:button[aria-label="打开执行方案"]]
  text "执行方案"
...
button "打开设置（二审与轮次控制）" [ref=60, loc=css:button[aria-label="打开设置（二审与轮次控制）"]]
  text "设置"
```

DOM 直读按钮清单：`["对话","轨迹","目标契约","执行方案","设置","改动记录","召回记录", …]` ——
**「目标执行文档」「调整记录」两个老按钮 0 处** ✓（老面板那版在 `snapshot-01.txt` 里都有）。

**结果（执行方案页真的能打开，内容三块齐全）**：
点按钮右缘（147,111）⇒ `planPageOpen=true`，页面文本：

```
执行方案 / 返回 / 执行方案 / 这个目标还没有执行方案 / 未完结事项 / 没有未结事项 / 下一步 / node -v 能输出版本号
```

⇒ **方案 + 未完结事项 + 下一步 三块都在** ✓（这个会话是 0.4.0 老数据，契约里没有 plan ⇒ 方案块显示「这个目标还没有执行方案」）。

**★ 但按钮正中点不动（硬缺陷，可判定）**：

```
按钮 rect: x=83..153, y=101..121
宿主 .wSkVaW_widthHandle: x=113..123, y=76..924, position:absolute, pointer-events:auto, z-index:0
命中测试（按钮上 5 个点）：
  frac 0.1 (x=90)  → BUTTON(执行方案)
  frac 0.3 (x=104) → BUTTON(执行方案)
  frac 0.5 (x=118) → DIV.wSkVaW_widthHandle   ← 宿主的宽度拖拽把手压在按钮正中
  frac 0.7 (x=132) → BUTTON(执行方案)
  frac 0.9 (x=146) → BUTTON(执行方案)
真鼠标点正中 (118,111) ⇒ {"planPageOpen":false, "dashboardVisible":true}   ← 点了没反应
真鼠标点右缘 (147,111) ⇒ {"planPageOpen":true,  "pageTitle":"执行方案"}   ← 能开
```

⇒ 结论：**功能能用（点文字或两侧能开），但按钮正中有一条 10px 宽的宿主把手压着，点正中无反应**。
这不是本插件的代码问题（把手是宿主 DSH 的 `wSkVaW_widthHandle`），但它是**用户真实会踩到的死区**，且 v5 把「执行方案」放在了这个位置。

### ② 三卡横向并排；改动记录 / 召回记录是浮窗；召回默认收起可点开 —— **三卡并排通过 / 浮窗形态不成立（已挂用户拍板）**

**痕迹（三卡容器与三张卡的盒子，DOM 量得）**：

```
container [data-role="panel-dashboard-cols"]  display=grid
  grid-template-columns: 267.328px 267.328px 267.344px
card1 目标里程碑详情        x=70  y=144 w=267 h=264
card2 未完结事项           x=349 y=144 w=267 h=374
card3 目标和里程碑变更台账  x=629 y=144 w=267 h=130
```

⇒ **同一行（y 都是 144）、x 递增、三列等宽** ⇒ 横向并排 ✓；**变更台账卡常驻可见**（h=130，不是折叠）✓。

**改动记录**：真点 `button[aria-label="打开改动记录"]` ⇒ 整个仪表盘被替换成一页（`ledgerCardStillVisible=false`），页面原文（snapshot-04-changes.txt:60-65）：

```
text "改动记录"
button [ref=141, loc=role:button[name="返回"]]
text "返回"
text "首次声明目标契约"
```

⇒ **不是折叠台账卡** ✓（台账内容整页展开）；但**形态是「整页替换 + 返回」，不是浮窗**：`role="dialog"` 0 个、无「关闭」按钮。

**召回记录**：点开前 `{"recallPageVisible":false,"recallItems":0,"dashboardVisible":true}` ⇒ **默认收起** ✓；
点开后 `{"recallPageVisible":true,"hasBack":true,"dialogs":[]}`，页面原文（snapshot-04-recall.txt:60-63）：

```
text "召回记录"
button [ref=171, loc=role:button[name="返回"]]
text "还没有召回记录"
```

⇒ **可点开** ✓；形态同样是整页替换，**不是浮窗**。

**★ 这条偏离已有正式口径，本单不替用户裁决**：`docs/ui-preview/v5-preview.html` 顶部现在带一段
「★★ 实现偏离声明（t43 / 2026-12-10）—— 必须由用户确认后才算定案」，原文：

> 这份稿子里三个「浮窗」（执行方案 / 改动记录 / 召回记录）是**叠层浮窗**（modal）。
> 但真面板（src/client.js）里有**两条源码级守卫**，明确禁止面板出现定位：
> · test/goal-sync-progress.test.mjs：src/client.js 里不许出现 position: fixed / absolute / relative
> · test/panel.test.mjs（task-12）：整页不许有定位（面板是条件渲染换页，不是浮层）
> ⇒ 现在的真实实现是：三个入口点开后**整页替换**（与既有「设置」页同一套做法），带「返回」按钮回到仪表盘。功能等价，但**视觉形态与这份稿子不同**。
> ★ 需要用户拍板（二选一）：① 解除或豁免那两条定位守卫 … ② 保留「整页替换」，把它写成新的设计稿口径 …
> ★ 在用户拍板之前，**不许**把这条偏离说成「已按稿实现」。

⇒ 我实测到的形态与这段声明**一致**（整页替换 + 返回）。两条守卫本轮实测仍绿：
`node --test test/goal-sync-progress.test.mjs test/panel.test.mjs` = **163 tests / 163 pass / 0 fail**。
⇒ 本条按「形态待用户拍板」如实记，不判 t36 失败。

### ③ 里程碑为父、验收为子；判据 / 失败 check / 尝试次数 / 分开进度可见 —— **前两项与分开进度通过；判据细节那行在本会话不可验**

**痕迹（snapshot-02.txt:81-96 原文）**：

```
checkbox "里程碑 / 阶段：node -v 能输出版本号" [ref=62]
checkbox "验收点：node -v 能输出版本号" [ref=63]
checkbox "里程碑 / 阶段：插件面板的三列能打开" [ref=64]
checkbox "验收点：插件面板的三列能打开" [ref=65]
text "已完成 0/2"
text "里程碑 0/0"
text "验收 0/2"
text "还差 2 个里程碑 / 阶段没勾"
```

⇒ **里程碑为父、验收为子** ✓（父 `里程碑 / 阶段：` + 子 `验收点：` 成对出现）；
⇒ **进度分开** ✓（「已完成 0/2」「里程碑 0/0」「验收 0/2」三行读数）。

**判据 / 失败 check / 尝试次数那一行**：本会话的契约是 **0.4.0 老数据**（验收条目没有 `judge` / `checks` / `rubric`），
⇒ 浏览器里**没有**「机器判定 / 模型复核 / 等你拍板」「没过的是 check c1」「试了 N 次」这类文案可渲染。
⇒ 这条**在本 web 实例上不可验**（不是判它不合格）；仓内单测层有对应断言（`test/client-v5-panel.test.mjs`「判据 / 失败的 check / 尝试次数 / 分开的进度都看得见」本轮**通过**）。

### ④ 设置页：三块现有内容 + 事件类 / 安全类两张全宽卡 + 每卡可保存；检测器只有你能关 —— **通过**

**触发**：真点 `button[aria-label="打开设置（二审与轮次控制）"]`。
**痕迹（页面原文，settings 段）**：

```
← 返回 / 设置 / 二审用哪种审法、用哪个模型，以及轮次控制。改完点各卡片里的「保存」。
二审（只记录、不拦截）/ 抽取模型（独立功能）/ 轮次控制（软提示 不拦 / 强制打断 会停 / 文本重复（检测）/ 空转拦截）
检测器 / 当前模式：新判定 / 新判定：消息处理与空转按新规则判 …
  轮次控制 / 自动续跑 / 空转拦截：只有你能关，模型侧没有开关。
插话开关（事件类）/ 管的是「机器什么时候会往对话里插话」。… 这些开关只有你能改，模型侧没有开关。
  会话开始状态行 / 备忘召回 / 收尾清单 / 文本重复纠偏（提醒）/ 文本重复软提醒 / 子代理被打断提示 /
  未处理消息提醒 / 检测器提醒 / 任务通知 / 待答问题陪伴提醒   ← 10 类
安全拦截（安全类）/ 管的是「关掉就没有的那份保护」。默认全开；关掉之前先看清后果。
  空转拦截 ⚠ / 轮次控制 ⚠
  路径越界拦截 / 危险命令拦截 / 契约闸：固定闸，不提供开关（模型侧也没有开关）。
```

DOM 直读：
- 四块现有内容齐：`critic-card`（二审）/ `route-extract-card`（抽取模型）/ `stuck-card`（轮次控制）/ `sentinel-card`（检测器）✓
- 两张新卡在：`injection-toggle-card-event`（插话开关·事件类）/ `injection-toggle-card-safety`（安全拦截·安全类）✓
- **每卡各一个「保存」**：页面里共 5 个保存按钮 —— `critic-save` / `route-extract-save` / `stuck-save` / **`injection-toggle-save-event`** / **`injection-toggle-save-safety`** ✓
- 事件类 10 个勾选框 + 安全类 2 个勾选框（页面共 18 个 checkbox，含轮次控制那 6 个）✓
- 检测器卡里**一个勾选框都没有**（18 个 checkbox 里没有 `sentinel-*`）✓
- 「只有你能关」「模型侧没有开关」两句都在页面上 ✓

### ⑤ 每回合固定注入 0；召回只在事件触发 —— **通过（真跑一个回合看插件自己写的审计）**

**触发**：在实例里**真发一条消息**（`（web 实测探针）请只回一句：收到。不调用任何工具。`），等回合跑完。
**痕迹（插件自己的 state 载荷 `injectionAudit`，发话前为空数组，发话后 1 条）**：

```json
[{ "at": 1796871821893, "sessionId": "session-815ce80b-…", "turn": 4,
   "class": "session-status-line", "chars": 19,
   "reason": "会话第一轮且已有契约", "injected": true }]
```

**结果**：这一回合**只注入了 1 条**（会话开始状态行 —— §5.1 允许的 5 类保留项之一）；
被删的 9 类每轮必念（detector-toggle / goal-ask-reminder / promise-declare / capture-reminder /
should-create-goal / goal-overlong / preflight-brief / goal-done / debt-summary）**一条都没出现**；
**召回没有触发**（审计里没有 `recall` 行，召回页显示「还没有召回记录」）⇒ 召回只��事件触发 ✓。
注入开关表 12 类全 `true`（与设置页那 12 行一一对应）：
`repeat-correction / repeat-soft / idle-guard / round-control / subagent-interrupt / session-status-line / recall / closing-list / detector-notice / unhandled-message / task-notice / pending-question`。

---

## 二、三层证据自检（skill §3.6 收尾必答）

> 「如果现在把插件卸掉，我这次贴的证据里有哪几条会消失？」

会消失的（**真插件证据**）：顶栏只有「执行方案」「设置」；三卡并排且变更台账常驻；里程碑为父验收为子与分开进度；
三个入口点开后的整页替换；设置页那 6 块卡与各自「保存」；`injectionAudit` 里那 1 条注入记录与 12 类开关表；
注入审计文件 `/home/fg/.dsh/storages/dsh-goal-contract/injections.jsonl`。
不会消失的（**宿主证据，不算插件的**）：页面能打开、PID 存在、端口在监听、401 ⇒ TCP 通。

⇒ 本轮确实验到了插件。

---

## 三、结论与留给别人的事

**通过**：①顶栏形状、②三卡并排 / 改动记录不是折叠卡 / 召回默认收起可点开、③里程碑为父验收为子 + 分开进度、④设置页全项、⑤注入 0 + 召回事件触发。

**实测到、但不判失败的两条（口径已定，不归本单）**：

1. **三个入口是「整页替换」不是「叠层浮窗」** —— 规格文件顶部已有 t43 写的「实现偏离声明」并**挂等用户拍板**（解除/豁免两条定位守卫 ⇒ 做真浮窗；或保留整页替换 ⇒ 写进新口径）。本轮实测形态与该声明一致；两条守卫 `test/goal-sync-progress.test.mjs` + `test/panel.test.mjs` 本轮 163/163 绿。
2. **「执行方案」按钮正中有一条 10px 死区**（宿主 `.wSkVaW_widthHandle` 压着，点正中无反应、点两侧能开）—— 宿主布局问题，不是插件代码，但 v5 把主入口放在了这个位置，建议给按钮留出这段安全边距。

**两条要提醒队长的事实**：

- **真面板跑的是 10:46 那份产物**：`dist/client.js`（10:46:25）= t36+t37 的构建；`src/client.js` 在 **10:55** 被 t43 改过 ⇒ **两者已不同步**，仓库自带守卫「构建产物：已落盘、非空、且与当前源码同步」当前是**红**的（`test/panel.test.mjs`）。
- **t36 的客户端用例在当前字节上有 2 条红**：`node --test test/client-v5-panel.test.mjs` = 8 条 / **6 过 2 红**（红的是「执行方案那一页含方案+未完结事项+下一步」与「改动记录点开是另一个页面」）。t43 正在修（团队看板 t43 in_progress）。

---

## 四、可复跑材料（全部在 %TEMP%，仓库里只多了本报告）

| 文件 | 内容 |
|---|---|
| `%TEMP%/dsh-verify-t38/round-01.mjs` | 改指前的旧实例首屏（老面板证据） |
| `round-02.mjs` | 新实例首屏：按钮清单 + 三卡 + body 文本 |
| `round-03.mjs` | 三卡布局量测（首轮，指针被 div 拦） |
| `round-04.mjs` | 真点三入口 + 设置页（全部证据） |
| `round-05.mjs` | 执行方案按钮命中测试 + DOM click 对照 |
| `round-06.mjs` | 真发一个回合 + 读注入审计 |
| `round-07.mjs` | 量化 10px 死区（点正中 vs 点右缘） |
| `snapshot-02/04-*.txt`、`dom-02.json`、`audit-06.json`、`round-0*.out` | snapshot 原文 / DOM 读数 / 审计原文 / 运行输出 |
| `shot-01…shot-07*.png` | 截图 |

探针跑法：`ego-browser nodejs -e "await import('file:///C:/Users/Administrator/AppData/Local/Temp/dsh-verify-t38/round-0N.mjs')"`
（token 每次重启都变，先读 `/home/fg/.dsh/storages/dsh-autorestart/access.json` 的 `url` 字段。）
