# 2026-12-06 · 托管 web 真机验「空转拦截」勾选框是真开关（重启后走真实设置页）

## 日期
2026-12-06

## 版本
- 被测插件：`dsh-goal-contract` `0.3.0`（**尚未发布**；本记录只针对工作区这一份源码，不针对任何已发布版本）
- 源码 commit：`99dd05fd06af20b41b2726544add294b199f2bea`（2026-12-06 23:50:03 +0800，提交说明是「0.3.0 补上空转拦截设置项（中英）」）
- 本轮**没有改任何源码**：收尾时 `git status --porcelain` 输出为空（工作树干净）
- 被验的两个源文件（宿主实际加载的就是这两份，位于插件仓的源码目录）：
  ```
  308bb8bac2fbaba6544d6b3bdd98786a  idle-guard.js
  5da4c7a21f9027cc241323c4e4649498  state-route.js
  ```

## 环境
- 宿主：**WSL 里的托管 web 实例**（`dsh web`，端口 5601，profile `web`，`restartMode: command`）
  - `Linux PC-20260130SVWD 6.6.114.1-microsoft-standard-WSL2 #1 SMP PREEMPT_DYNAMIC Mon Dec 1 20:46:23 UTC 2025 x86_64 x86_64 x86_64 GNU/Linux`
  - Node `v24.15.0`；DSH CLI `0.2.2-rc.2`
- 插件加载方式：**`link:` 软链到工作区源码**（不是 npm 拷贝 ⇒ 验的是工作区这一份）
  ```
  lrwxrwxrwx 1 fg fg 97 Nov 25 20:31 /home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract -> /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract
  ```
- 配置文件落盘位置：`/home/fg/.dsh/storages/dsh-goal-contract/`（`idle-rhythm.json` = 空转哨兵自己的配置；`stuck-config.json` = 轮次控制配置）
- 浏览器：ego-browser（Chromium 158.0.8127.89），独立任务空间 `t168 idle-switch verify 2026-12-06`（收尾已关掉）
- **用户正在用的桌面版 DSH 本轮完全没碰**（没有杀进程、没有改它的配置、没有给它装任何东西）

## 测什么（判据）
1. **重启干净**：重启后 `pgrep -af "dsh .*--port 5601"` 只有 **1** 个进程、`pgrep -c -f supervise-web.sh` 只有 **1** 个守护循环；新进程启动时间晚于 `idle-guard.js` 与 `state-route.js` 的 mtime；日志里只多**一条** `relaunching`。
2. **勾选框默认态**：插件设置页「强制打断」区里第四行「空转拦截」的勾选框**默认是勾上的**；下拉默认「第3/4轮提示，第5轮拦截」。
3. **勾掉后不参与**：在真实设置页勾掉「空转拦截」并保存 ⇒ 路由回读 `enabled=false`、磁盘 `idle-rhythm.json` 的 `enabled` 为 `false`。
4. **再勾上后恢复**：勾回来并保存 ⇒ 路由回读 `enabled=true`、磁盘 `enabled` 为 `true`；**档位字段全程没被改动**（仍是 `r3-hint2-stop5` / 「第3/4轮提示，第5轮拦截」）。
5. **总闸关掉时它也不生效**：把「强制打断」的总闸关掉并保存 ⇒ 即使「空转拦截」自己的勾选框仍是勾上的，落盘与回读都是 `enabled=false`（两层：总闸 AND 自己）。
6. **另外三项仍正常**：「工具连续失败」「循环检测」「文本重复」三行的勾选框与下拉在上述全部操作前后都保持原值。

## 怎么跑的
1. 重启（用实例自己的脚本，**只杀不拉起**，拉起交给已在跑的 `supervise-web.sh`）：
   ```bash
   wsl.exe -d Ubuntu-22.04 -- bash /home/fg/restart-web.sh
   ```
2. 取新 token（每次重启都变）：
   ```bash
   wsl.exe -d Ubuntu-22.04 -- bash -c "grep -o 'http://127\.0\.0\.1:5601/?token=[^[:space:]]*' /home/fg/dsh-web-supervisor.log | tail -1"
   ```
3. 浏览器（ego-browser）打开 `http://127.0.0.1:5601/?token=<现读>`，按**真实入口**走到本插件设置页：
   - 左下角「账号菜单」→ 菜单项「设置」→ 宿主设置对话框
   - ★ **本宿主版本的设置对话框里没有「本插件」条目**（实测侧栏只有：账号与余额 / 通用设置 / 模型 / 内置插件 / 自动重启与关机 / Agent 预设 / 侧边卡片；「内置插件 → 全局插件」里能列出本插件条目「目标看板, include:dsh-goal-contract, 已启用」，但点它只是插件清单，不是本插件设置页）
   - ⇒ 本插件设置页的真实入口是：**会话页 →「目标追踪」页签 →「设置」按钮（aria-label `打开设置（二审与轮次控制）`）→ 插件设置浮层 →「轮次控制」卡 →「强制打断」区 → 第四行「空转拦截」**
4. 每一步都用 DOM 读数 + 路由回读 + 磁盘文件三处对照；改动一律通过**点勾选框 + 点卡片里的「保存」按钮**完成（没有直接改文件、没有直接调接口写配置）。
   - 脚本：`plugins/dsh-goal-contract/.work/task-168/round-01.mjs` … `round-21.mjs`（每轮一个文件，命令形如
     `ego-browser nodejs -e "await import('file:///C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.work/task-168/round-15.mjs')"`）

## 原始读数

### ① 重启证据（第 1 次重启）

重启前：
```
=== pgrep -af 'dsh .*--port 5601' ===
2150 node /home/fg/.npm-global/bin/dsh web --port 5601 --no-open
=== pgrep -c -f supervise-web.sh ===
1
=== src mtimes (workspace) ===
2026-12-06 23:24:14.493278200 +0800  .../idle-guard.js
2026-12-06 23:24:52.984135800 +0800  .../state-route.js
=== relaunching total count (before) ===
7216
```

重启后（`bash ~/restart-web.sh` → exit 0）：
```
=== pgrep -af 'dsh .*--port 5601' ===
119144 node /home/fg/.npm-global/bin/dsh web --port 5601 --no-open
--- count of dsh 5601 procs ---
1
--- supervise-web.sh count ---
1
--- new process start time ---
 119144 Sun Dec  6 23:50:00 2026       00:13 node /home/fg/.npm-global/bin/dsh web --port 5601 --no-open
--- relaunching total count NOW ---
7217
--- last 3 relaunching lines ---
156400:[supervisor] dsh web exited at 2026-12-06T21:21:44+08:00, relaunching in 2s
156418:[supervisor] dsh web exited at 2026-12-06T21:51:27+08:00, relaunching in 2s
156463:[supervisor] dsh web exited at 2026-12-06T23:49:58+08:00, relaunching in 2s
```
判读：进程 **1** 个、守护循环 **1** 个、`relaunching` 计数 **7216 → 7217（只多一条）**；新进程启动 **23:50:00** 晚于两个源文件 mtime（23:24:14 / 23:24:52）⇒ **跑的是新代码**。

### ② 默认态（状态 A）

页面（DOM 读数，`data-role` 是插件自己写在行上的标记）：
```
zone 总闸 checked = true
{"dataRole":"stuck-interrupt-toolFail-row","labelText":"工具连续失败同一个工具原地报错，连续出现这么多次","checkboxChecked":true,"selectValue":"6","selectSelectedText":"6 次"}
{"dataRole":"stuck-interrupt-loop-row","labelText":"循环检测「调用 + 结果」连续没新东西，或来回摆动（A→B→A→B）","checkboxChecked":true,"selectValue":"3","selectSelectedText":"3 次"}
{"dataRole":"stuck-interrupt-textRepeat-row","labelText":"文本重复输出按固定周期／固定块重复，或换说法反复搜同一件事","checkboxChecked":true,"selectValue":"30","selectSelectedText":"30 次"}
{"dataRole":"stuck-interrupt-idle-row","labelText":"空转拦截拦截越早越省 token 但越容易误拦，越晚越少误拦但空转多烧 token，需权衡。","checkboxChecked":true,"selectValue":"r3-hint2-stop5","selectSelectedText":"第3/4轮提示，第5轮拦截"}
```
页面快照原文（最终态，同一行的可访问性树节点）：
```
              container
                checkbox [ref=424]
                text "空转拦截"
                text "拦截越早越省 token 但越容易误拦，越晚越少误拦但空转多烧 token，需权衡。"
              combobox [ref=425]
                text "第3/4轮提示，第5轮拦截"
              button [ref=426]
                text "保存"
              text "已保存，下一轮就按新参数判断"
```
路由回读（浏览器同源 GET，哨兵侧读的就是这份）：
```
route GET idle-rhythm status=200 body={"ok":true,"rhythm":"r3-hint2-stop5","defaultRhythm":"r3-hint2-stop5","enabled":true,"options":[{"id":"r2-hint2-stop4","label":"第2/3轮提示，第4轮拦截"},{"id":"r3-hint2-stop5","label":"第3/4轮提示，第5轮拦截"},{"id":"r4-hint2-stop6","label":"第4/5轮提示，第6轮拦截"},{"id":"r3-hint-every-no-stop","label":"第3轮起每轮提示，不拦截"}]}
```
磁盘（此时文件还不存在 ⇒ 之前从没保存过 ⇒ 走的是「文件里没这个键 ⇒ 默认开」的口径）：
```
=== idle-rhythm.json (before restart) ===
(文件不存在：还没保存过 ⇒ 默认档 + 默认开)
```

### ③ 勾掉并保存（状态 B）

动作：`clicked idle checkbox; before=true` → `CLICKED 保存`
页面（保存后）：
```
{"dataRole":"stuck-interrupt-idle-row","labelText":"空转拦截拦截越早越省 token 但越容易误拦，越晚越少误拦但空转多烧 toke","checkboxChecked":false,"selectValue":"r3-hint2-stop5","selectSelectedText":"第3/4轮提示，第5轮拦截"}
zone checked = true
```
路由回读：
```
route GET idle-rhythm status=200 body={"ok":true,"rhythm":"r3-hint2-stop5","defaultRhythm":"r3-hint2-stop5","enabled":false,"options":[ ... ]}
```
磁盘（原文）：
```
=== 状态 B：磁盘上的 idle-rhythm.json（原文）===
{
  "rhythm": "r3-hint2-stop5",
  "enabled": false
}
=== 文件属性 ===
2026-12-06 23:53:35.700644373 +0800  53 bytes  /home/fg/.dsh/storages/dsh-goal-contract/idle-rhythm.json
```
另外三项在同一状态下**没被改动**（`stuck-config.json` 原文）：
```
{
  "enabled": true,
  "threshold": 2,
  "action": "research-after",
  "sameTurnMax": 6,
  "sameTurnAction": "research-docs",
  "shortfall": { "threshold": 3 },
  "interrupt": {
    "toolFail":    { "enabled": true, "max": 6  },
    "loop":        { "enabled": true, "max": 3  },
    "textRepeat":  { "enabled": true, "max": 30 }
  }
}
```

### ④ 再勾上并保存（状态 C）

动作：`idle checkbox before=false` → `CLICKED 保存`
页面 + 路由回读：
```
{"dataRole":"stuck-interrupt-idle-row", ... ,"checkboxChecked":true,"selectValue":"r3-hint2-stop5","selectSelectedText":"第3/4轮提示，第5轮拦截"}
zone checked = true  saveMsg = "已保存，下一轮就按新参数判断"
route GET idle-rhythm status=200 body={"ok":true,"rhythm":"r3-hint2-stop5","defaultRhythm":"r3-hint2-stop5","enabled":true,"options":[ ... ]}
```
磁盘：
```
=== 状态 C：磁盘 idle-rhythm.json 原文 ===
{
  "rhythm": "r3-hint2-stop5",
  "enabled": true
}
```
★ **档位全程未被改动**：`rhythm` 始终是 `r3-hint2-stop5`（页面下拉始终是「第3/4轮提示，第5轮拦截」），勾与不勾都没碰它。

### ⑤ 总闸关掉时它也不生效（状态 D）

动作：`zone checkbox before=true` → `CLICKED 保存`（总闸关掉，「空转拦截」自己的勾选框**仍是勾上的**）
页面：
```
{"dataRole":"stuck-interrupt-toolFail-row","checkboxChecked":true,"selectValue":"6","selectSelectedText":"6 次","dimmed":true}
{"dataRole":"stuck-interrupt-loop-row","checkboxChecked":true,"selectValue":"3","selectSelectedText":"3 次","dimmed":true}
{"dataRole":"stuck-interrupt-textRepeat-row","checkboxChecked":true,"selectValue":"30","selectSelectedText":"30 次","dimmed":true}
{"dataRole":"stuck-interrupt-idle-row","checkboxChecked":true,"selectValue":"r3-hint2-stop5","selectSelectedText":"第3/4轮提示，第5轮拦截","dimmed":true}
zone 总闸 checked = false  saveMsg = "已保存，下一轮就按新参数判断"
```
路由回读（**自己那层还是勾着的，但生效值是 false**）：
```
route GET idle-rhythm status=200 body={"ok":true,"rhythm":"r3-hint2-stop5","defaultRhythm":"r3-hint2-stop5","enabled":false,"options":[ ... ]}
```
磁盘：
```
=== 状态 D：磁盘 idle-rhythm.json 原文 ===
{
  "rhythm": "r3-hint2-stop5",
  "enabled": false
}
=== 状态 D：stuck-config.json 原文 ===
{
  "enabled": true,
  ...
  "interrupt": {
    "toolFail":    { "enabled": false, "max": 6  },
    "loop":        { "enabled": false, "max": 3  },
    "textRepeat":  { "enabled": false, "max": 30 }
  }
}
```
判读：总闸关掉 ⇒ 落盘 `enabled=false`（**总闸 AND 自己**两层），另外三项也一并落 `enabled=false`（max 没动）。

### ⑥ 恢复（状态 E）

动作：总闸重新打开 → 三项自己的勾选框确认仍是勾上的 → `CLICKED 保存`
```
{"dataRole":"stuck-interrupt-toolFail-row","checkboxChecked":true,"selectValue":"6","selectSelectedText":"6 次","dimmed":false}
{"dataRole":"stuck-interrupt-loop-row","checkboxChecked":true,"selectValue":"3","selectSelectedText":"3 次","dimmed":false}
{"dataRole":"stuck-interrupt-textRepeat-row","checkboxChecked":true,"selectValue":"30","selectSelectedText":"30 次","dimmed":false}
{"dataRole":"stuck-interrupt-idle-row","checkboxChecked":true,"selectValue":"r3-hint2-stop5","selectSelectedText":"第3/4轮提示，第5轮拦截","dimmed":false}
zone 总闸 checked = true  saveMsg = "已保存，下一轮就按新参数判断"
route GET idle-rhythm status=200 body={... "enabled":true ...}
```
磁盘（与操作前逐字相同）：
```
{
  "rhythm": "r3-hint2-stop5",
  "enabled": true
}
stuck-config.json：toolFail{true,6} / loop{true,3} / textRepeat{true,30}
```
⇒ **实例配置已回到本轮开工前的原值**。

### ⑦「重启后新进程读到的是磁盘上那份」

把开关勾掉并保存（磁盘 `enabled:false`）后**再重启一次**（第 2 次重启，`pid 124455`（复核读数：`ps -o pid=,etimes=,lstart=` → `124455 262 Sun Dec  6 23:55:37 2026`，同一读数里的当前时间是 `2026-12-06T23:59:57+08:00` ⇒ 启动时刻约在 23:55:35）），用新 token 打开页面：
```
=== 重启后（新进程 pid 124455）路由回读 ===
status=200 body={"ok":true,"rhythm":"r3-hint2-stop5","defaultRhythm":"r3-hint2-stop5","enabled":false,"options":[ ... ]}

=== 重启后页面读到的状态（应当是「空转拦截没勾」）===
{"dataRole":"stuck-interrupt-toolFail-row","checkboxChecked":true,"selectValue":"6","selectSelectedText":"6 次"}
{"dataRole":"stuck-interrupt-loop-row","checkboxChecked":true,"selectValue":"3","selectSelectedText":"3 次"}
{"dataRole":"stuck-interrupt-textRepeat-row","checkboxChecked":true,"selectValue":"30","selectSelectedText":"30 次"}
{"dataRole":"stuck-interrupt-idle-row","checkboxChecked":false,"selectValue":"r3-hint2-stop5","selectSelectedText":"第3/4轮提示，第5轮拦截"}
zone 总闸 checked = true
```
判读：**全新进程**（内存里没有旧值）回读出 `enabled=false`，页面也显示「空转拦截」没勾 ⇒ 生效值确实来自磁盘上那份配置文件。
恢复后再测一次（新进程）：`enabled=true`、页面 `checkboxChecked=true`（同 ⑥）。

## 结论
**「空转拦截」那一行的勾选框在真机上是真开关。**

- 默认勾上、勾掉后 `enabled=false`、再勾上后 `enabled=true`：**三态的「页面 + 路由回读 + 配置文件」三处原文全部一致**，且**档位 `r3-hint2-stop5` /「第3/4轮提示，第5轮拦截」三态全程未被改动**。
- 总闸关掉时，即使「空转拦截」自己的勾选框仍是勾上的，落盘与回读也都是 `enabled=false` ⇒ 两层「总闸 AND 自己」按设计生效。
- 「工具连续失败 / 循环检测 / 文本重复」三项的勾选框与下拉（6 次 / 3 次 / 30 次）在全部操作前后**原值未变**；总闸关掉时它们随总闸一起落 `enabled=false`（max 不变），恢复后回到原值。
- 重启后新进程读到的生效值 = 磁盘上那份配置 ⇒ 这条链路（**页面写 → 服务端落盘 → 哨兵读**）在换上新代码的实例上真的通了。

## 证据文件
- probe 脚本（本轮每轮一个，可照着重跑）：`plugins/dsh-goal-contract/.work/task-168/round-01.mjs` … `round-21.mjs`、`cleanup.mjs`（**未入库**；`.work/` 不进版本库）
- 各状态的结构化读数（未入库）：`plugins/dsh-goal-contract/.work/task-168/state-A-default.json`、`state-B-off.json`、`state-C-on.json`、`state-D-zone-off.json`、`state-E-restored.json`
- 页面快照原文（未入库）：`plugins/dsh-goal-contract/.work/task-168/snapshot-final.txt`
- **截图：未取到**。ego-browser 的 `page.screenshot` 在这个实例上每次都报
  `did not answer Page.captureScreenshot within 15000ms: a main-frame navigation had started but not committed`（宿主页面有未提交的导航）。因此本记录的视觉证据用**可访问性树原文 + DOM 读数**代替截图，已把原文逐段贴在上面。
- 磁盘证据（可直接核对）：`/home/fg/.dsh/storages/dsh-goal-contract/idle-rhythm.json`、`.../stuck-config.json`；日志 `/home/fg/dsh-web-supervisor.log`

## 限制
- **桌面端未参与本轮**。桌面端那一半（那一行的显示名、格式、勾选框长相）由**用户本人目视确认**；本记录只覆盖托管 web 端（WSL `dsh web`，端口 5601）。本记录**不声称**桌面端已验证。
- **没有触发真正的空转回合** ⇒ 本轮验的是「配置写盘 → 服务端/哨兵读」这条链路（路由回读、磁盘文件、新进程读盘），**不是**「模型真的空转了、被提示了、被拦住了」那条行为链。后者要看 `idle-audit.jsonl` 里的判定记录，本轮没造那个场景。
- 截图未取到（原因见上），所以没有「图片」这一层证据，只有树原文与 DOM 读数。
- 入口路径与任务单描述不一致：本宿主版本的设置对话框里**没有「本插件」条目**，本插件设置页是从会话页「目标追踪」页签进的（见「怎么跑的」第 3 步）。若桌面端与 web 端入口不同，那是两端宿主 UI 的差异，不影响本记录里的功能判定。
- 只在**这台机器的这一个托管实例**上验过（单实例、单次），样本量 1。

## 补充：可重跑的活读数脚本（任何人照着能复现上面每一条）

两个脚本都在本轮产物目录里（未入库），一条命令就能把全部读数重打一遍：

- `plugins/dsh-goal-contract/.work/task-168/ev-restart.sh` —— 重启证据（进程唯一性 / 守护循环计数 / 新进程启动时间 / 两个源文件 mtime / relaunching 条数 / 插件软链）
  ```
  bash plugins/dsh-goal-contract/.work/task-168/ev-restart.sh
  ```
  实跑输出（2026-12-06 23:59:57）：
  ```
  === pgrep -af 'dsh .*--port 5601' ===
  124455 node /home/fg/.npm-global/bin/dsh web --port 5601 --no-open
  === 该模式进程个数 ===
  1
  === supervise-web.sh 守护循环个数 ===
  1
  === 新进程启动时间 ===
  124455     262 Sun Dec  6 23:55:37 2026 node /home/fg/.npm-global/bin/dsh web --port 5601 --no-open
  === 当前时间 ===
  2026-12-06T23:59:57+08:00
  === 两个源文件的 mtime ===
  2026-12-06 23:24:14.493278200 +0800  idle-guard.js
  2026-12-06 23:24:52.984135800 +0800  state-route.js
  === 监督日志里最后 4 条 relaunching ===
  [supervisor] dsh web exited at 2026-12-06T21:21:44+08:00, relaunching in 2s
  [supervisor] dsh web exited at 2026-12-06T21:51:27+08:00, relaunching in 2s
  [supervisor] dsh web exited at 2026-12-06T23:49:58+08:00, relaunching in 2s
  [supervisor] dsh web exited at 2026-12-06T23:55:12+08:00, relaunching in 2s
  === 监督日志里 relaunching 总条数（本轮两次重启 ⇒ 应为 7216+2=7218）===
  7218
  === 插件在实例里是软链（加载的是工作区源码）===
  /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract
  ```

- `plugins/dsh-goal-contract/.work/task-168/ev-switch.sh` —— 开关三态 + 总闸关 + 恢复（每一步都打「页面 / 路由 / 磁盘」三处；跑完自动恢复原值）
  ```
  bash plugins/dsh-goal-contract/.work/task-168/ev-switch.sh
  ```
  完整输出存在 `plugins/dsh-goal-contract/.work/task-168/ev-switch-output.txt`（未入库），关键行摘录：
  ```
  ===== 状态 A（默认）=====
  "dataRole": "stuck-interrupt-idle-row", "checkboxChecked": true, "selectValue": "r3-hint2-stop5"
  路由：... "enabled":true ...
  ===== 状态 B（勾掉并保存后）=====
  "dataRole": "stuck-interrupt-idle-row", "checkboxChecked": false, "selectValue": "r3-hint2-stop5"
  路由：... "enabled":false ...
  ===== 磁盘（勾掉后）=====
  { "rhythm": "r3-hint2-stop5", "enabled": false }
  ===== 状态 C（再勾上并保存后）=====
  "dataRole": "stuck-interrupt-idle-row", "checkboxChecked": true, "selectValue": "r3-hint2-stop5"
  路由：... "enabled":true ...
  ===== 磁盘（勾回后）=====
  { "rhythm": "r3-hint2-stop5", "enabled": true }
  ===== 状态 D（总闸关掉后）=====
  "dataRole": "stuck-interrupt-idle-row", "checkboxChecked": true, "selectValue": "r3-hint2-stop5"
  "zoneChecked": false
  路由：... "enabled":false ...
  ===== 磁盘（总闸关掉后）=====
  { "rhythm": "r3-hint2-stop5", "enabled": false }
  ===== 状态 E（恢复后）=====
  "dataRole": "stuck-interrupt-idle-row", "checkboxChecked": true, "selectValue": "r3-hint2-stop5"
  "zoneChecked": true
  路由：... "enabled":true ...
  ===== 磁盘（恢复后）=====
  { "rhythm": "r3-hint2-stop5", "enabled": true }
  ===== 另外三项（强制打断）磁盘原文 =====
  "toolFail": { "enabled": true, "max": 6 }, "loop": { "enabled": true, "max": 3 }, "textRepeat": { "enabled": true, "max": 30 }
  ```
  ★ 三个下拉值在三态里**始终是** `r3-hint2-stop5`（「第3/4轮提示，第5轮拦截」）⇒ 档位没被改动。

### 重启条数怎么核（每次重启只多一条 relaunching）

| 时点 | `grep -c relaunching` 读数 | 说明 |
|---|---|---|
| 本轮开工前（基线） | **7216** | 连续跑了很久的历史累计值 |
| 第 1 次重启后（23:49:58 退出 → 23:50:00 新进程） | **7217** | **+1** |
| 第 2 次重启后（23:55:12 退出 → 约 23:55:35 新进程） | **7218** | **+1** |

⇒ 本轮两次重启，**每次都只产生一条 relaunching**（两条新增行的原文见上：23:49:58 与 23:55:12）。
单次复核命令（各自输出 1）：
```
wsl.exe -d Ubuntu-22.04 -- grep -c 23:49:58 /home/fg/dsh-web-supervisor.log
wsl.exe -d Ubuntu-22.04 -- grep -c 23:55:12 /home/fg/dsh-web-supervisor.log
```

### 九个字段清单（发版 skill「一份记录必须写全的字段」）

**日期 / 版本 / 环境 / 测什么（判据）/ 怎么跑的 / 原始读数 / 结论 / 证据文件 / 限制** —— 本文件按这九段写全，对应小节依次是：`## 日期`、`## 版本`、`## 环境`、`## 测什么（判据）`、`## 怎么跑的`、`## 原始读数`、`## 结论`、`## 证据文件`、`## 限制`。

### 第 3 次重启（复核用：让「每次重启只多一条 relaunching」有最新一条可查）

```
=== 进程 ===
140038 node /home/fg/.npm-global/bin/dsh web --port 5601 --no-open
count=1  supervise=1
 140038      13 Mon Dec  7 00:10:40 2026 node /home/fg/.npm-global/bin/dsh web --port 5601 --no-open
=== 最后一条 relaunching 原文 ===
[supervisor] dsh web exited at 2026-12-06T23:49:58+08:00, relaunching in 2s
[supervisor] dsh web exited at 2026-12-06T23:55:12+08:00, relaunching in 2s
[supervisor] dsh web exited at 2026-12-07T00:10:39+08:00, relaunching in 2s
=== relaunching 总数 ===
7219
```
- 本次重启新增**恰好一条**：`grep -c 2026-12-07T00:10:39 /home/fg/dsh-web-supervisor.log` → **1**；该行原文见上。
- 累计读数：开工前 7216 → 第 1 次 7217 → 第 2 次 7218 → 第 3 次 **7219**（三次重启，三条新增，每次数 +1）。
- 重启后新进程 pid 140038，启动 `Mon Dec 7 00:10:40 2026`，仍晚于两个源文件的 mtime（23:24:14 / 23:24:52）。
