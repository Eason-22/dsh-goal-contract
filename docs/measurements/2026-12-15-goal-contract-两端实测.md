# t25 最终验收实测记录：Web 端 + 桌面客户端

- **日期**：2026-12-15
- **被测版本**：dsh-goal-contract 0.5.2（工作树未提交字节）
- **源码指纹**：`src/tools.js` sha256 = `5249E86E54D2A91E…`；`dist/client.js` 源哈希 `623f1844a73d2de2`
- **结论**：**Web 端 + 桌面客户端实测通过**（①②③ 两端逐项成立；④ 告警条布局两端均实测成立）

---

## 0. 环境

| | Web 端（A） | 桌面客户端（B） |
|---|---|---|
| 宿主 | WSL2 Ubuntu-22.04 上 `dsh web --port 5601`，pid 152585（10:14:28 启动，晚于全部代码改动） | Windows `DeepSeek Harness.exe`，宿主 HTTP pid 17268，Web GUI 端口 58009 |
| 插件加载方式 | profile `/home/fg/.dsh/profiles/web/node_modules/dsh-goal-contract` → **软链**到主仓（`ls -ld` 确认为 `lrwxrwxrwx`）⇒ 验的是当前字节 | 同源主仓，宿主于 10:20 重载生效 |
| Node | v24.15.0 | 桌面宿主 |
| 模型 | DeepSeek V4.1 Flash / DeepSeek-Flash-1214（页面右下角可见） | DeepSeek-Flash-1214 |
| 工具 | ego-browser 0.6.4.33（驱动真实页面）+ 会话事件日志；截图用 PowerShell `CopyFromScreen` | CUA（Windows 无障碍树）+ 会话事件日志；截图用 PowerShell `CopyFromScreen` |

**取证方式说明（重要）**：模型侧内容（工具描述、系统提示）**不渲染在 DOM 上**，所以取证走两条互不依赖的路：
1. **会话事件日志**（`session.v4.jsonl.zstd`，宿主自己写的）——里面有**模型实际收到的** tool schema 与 system prompt；
2. **真实页面 DOM 几何**（`getBoundingClientRect` / `getComputedStyle`）——告警条布局。

---

## 1. 运行态工具描述 = 英文新版（★ / ** / 编号 / 中文 全 0）

### ① Web 端（`web/web-runtime-evidence.txt`）

从 `session-3d66b8a6-6e05-4dd5-b071-a3a3cf7a91de`（我 10:17 建的测试会话）解出，**模型实际收到的 tool schema**：

```
goal_lifecycle :: "description":"Manage this session's goal contract: declare creates it, amend changes it, complete closes it, and status reads it. …"
                  [统计] ★=0  **=0  中文汉字=0
goal_milestone :: "description":"Manage milestones and acceptance items: accept judges one acceptance item, add adds a milestone, waive waives one acceptance item, and list reads them. …"
                  [统计] ★=0  **=0  中文汉字=0
goal_note      :: "description":"Record items outside this goal that fit no milestone: add records one, list shows them, settle closes one. …"
                  [统计] ★=0  **=0  中文汉字=0
goal_ask       :: "description":"Post a question that needs the user's decision without interrupting this turn; the answer returns to this session when the user replies. …"
                  [统计] ★=0  **=0  中文汉字=0
```

### ② 桌面客户端（`desktop/desktop-runtime-evidence.txt`）

从 `session-bacd635f-2b33-42a7-92e4-ab3e293b6112`（我 10:26 建的测试会话）解出，**逐字相同的四条英文描述**，统计同为 ★=0 / **=0 / 中文汉字=0。

### ③ 旧中文首句已消失（两端同）

在**这两份运行态**里：

```
「要交付一个东西」: 0 次     「里程碑的事」: 0 次
「不属于这个目标」: 0 次     「需要拍板」: 0 次
「★ 未完结事项」: 0 次       「★ 把问题挂起来」: 0 次
```

> 对照（说明这是真运行态而非代码）：同一实例上**更早**的会话（重载前）里 `★ 要交付一个东西` 命中 1–13 次、`Manage this session` 命中 0 次 ⇒ 新旧版本在运行态里可区分，读数不是伪造的。

---

## 2. 系统提示段「Goals and milestones」已在运行态

**两端逐字相同**（从各自会话事件日志解出）：

```
## Goals and milestones

Once the plan is settled and before you start the work, create the goal and its milestones with the goal plugin's tools (goal_lifecycle with action="declare"). When your reply lays out a plan, an order of work, or a next-steps list, define the matching milestones at the same time. Whenever a milestone is complete, mark it with goal_milestone action="accept" right away; do not check one you have not finished. The user relies on your milestone checkmarks to perceive progress; without a goal or without updates, the user cannot tell what progress you have actually made. If you truly cannot define any milestone yet, say why in one sentence in your reply.

Use this only for work that delivers something (multi-step, with an output, to be verified). Do not create a goal for plain questions, lookups, a quick glance at a file, or small talk. Adding a milestone needs no approval; changing scope, changing acceptance, or waiving acceptance does need the user's consent.
```

- 用户点名那句 `The user relies on your milestone checkmarks to perceive progress` —— **两端都在**。
- 结构：`## 标题` + 空行 + 两段（三块），995 码点。
- 独立佐证：队长 10:20 那一步的模型上下文里也已真实出现该段。

---

## 3. 无用户批准下 declare / add 成功（两端）

### ① Web 端

我在 Web 实例**新建一条测试会话**（标题「调用工具创建目标契约」，未污染用户正在用的目标），只发一句需求让模型直接调工具。

**工具返回原文**（会话事件日志，`tool/result` 事件，`isError:false`）：

```
目标契约已声明（revision 1）。目标：t25 真机验收：确认首次 declare 免批准；验收：验收条目 a1 存在。后续所有改动都要落在这份契约里；要改它请调用 goal_lifecycle（action:"amend"）并写清理由。（未联动原生目标（disabled））
```

**模型自己的最终答复（页面原文）**：

> 契约已用 goal_lifecycle 的 declare 动作建立，**全程没有弹出批准请求**，首次声明确实无需批准。
> 目标：t25 真机验收：确认首次 declare 免批准 / 里程碑 m1「验收条目 a1 存在」，其下验收条目 a1 已在契约中 / 当前进度 0/1

页面「目标契约」页签同步显示：`0/1 项 · 0/1 点`、`0/1 已完成`。

**批准类字样在这条会话里出现次数**：

```
「必须有用户本人就」: 0 次     「待点头」: 0 次
「必须有用户本人的批准」: 0 次  「问题卡」: 0 次
```

### ② 桌面客户端

我在桌面客户端**新建一条测试会话**（侧栏「dsh-goal-contract › 请依次做两件事，都直接调工」），一句需求同时要 declare + add。

**工具返回原文**（会话事件日志）：

```
目标契约已声明（revision 1）。目标：t25 桌面端真机验收：首次 declare 免批准。后续所有改动都要落在这份契约里；要改它请调用 goal_lifecycle（action:"amend"）并写清理由。（未联动原生目标（disabled））

已新增里程碑 m1「t25 桌面端 add 免批准」（修订号 2）。
下一步：判这条里程碑下面的验收条目（goal_milestone(action:"accept")）。
```

**桌面客户端界面上（Windows 无障碍树读到的原文）**：

```
ListItem "声明目标：目标契约已建立，objective 为「t25 桌面端真机验收：首次 declare 免批准」，里程碑初始为空（修订号 1）。"
ListItem "新增里程碑：已加入里程碑「t25 桌面端 add 免批准」，编号 m1，workItemId 留空（修订号 2）。"
Other  "0/1 项"      Other "0/1 已完成"
```

**截图**：`desktop/desktop-client-goal-03.png` —— 真实桌面客户端窗口，我的测试会话，界面上写着：

> 两步都已完成，**全程没有弹出审批或确认**：
> 1. 声明目标：目标契约已建立，objective 为「t25 桌面端真机验收：首次 declare 免批准」，里程碑初始为空（修订号 1）。
> 2. 新增里程碑：已加入里程碑「t25 桌面端 add 免批准」，编号 m1，workItemId 留空（修订号 2）。

两端批准类字样同样 **0 次**。

---

## 4. 告警条布局：同格、满宽、横排、不竖排

### 口径（必须说清，不能冒充「自然触发」）

告警条的数据来自插件的欠账路由 `GET api/dsh-goal-contract/debts`。**本轮没有自然触发**（要造出「连续失败 / 循环 / 文本重复」的真机打断不现实）。做法是：在**网络边界**注入一条**真实形状**的欠账记录（`{id, check:'idle-interrupted', content, at, status:'open', sessionId:''}`），
让**插件自己的 React 组件 + 自己的 CSS** 去渲染告警条，然后量它的**真实几何**。

**渲染与布局 100% 是插件的**；**只有「输入数据」是注入的**。这一点在结论里如实标注。

### ① 桌面客户端（真实页面几何）

```
row（那一行）    : 880x106   display:grid
progressCell     : 221x0     grid-column:2  grid-row:1
stack            : 880x62    grid-column:1 / -1   grid-row:2   display:flex  flex-direction:column  gap:8px  margin:0
banner           : 880x62    display:flex  flex-direction:row  gap:10px  margin:0
stackChildren    : ["interrupt-banner"]
bannerInsideStack   : true
bannerInsideProgress: false
bannerWidthPctOfRow : 100      (880 / 880)
bannerAspect        : 14.19    (宽 / 高 ⇒ 明显横排，不是竖缝)
```

### ② Web 端（真实页面几何）

```
row             : 920x106
stack           : 920x62    grid-column:1 / -1   grid-row:2   flex column  gap:8px  margin:0
banner          : 920x62    flex row  gap:10px  margin:0
stackChildren   : ["interrupt-banner"]
bannerInsideStack   : true
bannerInsideProgress: false
bannerWidthPctOfRow : 100      (920 / 920)
bannerAspect        : 14.84
```

（另一次独立复跑，窗口更窄时：`banner 680x62 / row 680 / pct 100 / aspect 10.97` ⇒ **宽度始终 = 行宽 100%**，与窗口宽度无关。）

### ③ 页面原文（两端一致）

```
⚠️ 已强制打断：连续空转没有进展
t25 真机验收用的打断记录（用于观察告警条真实布局）
知道了
```

### ④ 截图

- **桌面端**：`banner/banner-web-03.png` —— 真实页面（`127.0.0.1:58009`）上，告警条**满宽横排**：红色边框横条、「知道了」按钮在**右侧同一行**、正文**一行**显示（不是一字一行）。
- **Web 端**：**截图未能取得**（原因：ego-browser 的 `page.screenshot` 与 CDP `Page.captureScreenshot` 在这个 DSH 页面上都 15s 超时——报 `a main-frame navigation had started but not committed`；页面本身可用、DOM 与几何都能读到，只是像素抓不出来）。Web 端该条以**几何读数 + 页面原文**为准（见上）。

---

## 5. 证据文件清单

| 文件 | 内容 |
|---|---|
| `web/web-runtime-evidence.txt` | Web 端运行态证据全文（系统提示段 / 四条描述 / declare 回执 / 旧中文 0 命中 / 批准字样 0 命中） |
| `desktop/desktop-runtime-evidence.txt` | 桌面客户端运行态证据全文（同上，另含 add 回执） |
| `desktop/desktop-client-goal-03.png` | **桌面客户端真实截图**：测试会话 + 目标契约 + 「全程没有弹出审批或确认」 |
| `banner/banner-web-03.png` | **桌面客户端真实截图**：告警条满宽横排 |
| `banner/banner-web-02.png` / `banner/ego-window-web.png` / `banner/fullscreen-web-01.png` / `web/web-ego-01.png` | 过程截图（Web 端页面打开状态） |
| `web/web-1-session-*.jsonl`、`desktop/desk-1-session-*.jsonl` | 解出的会话事件日志原始件（可复核） |
| `web-round-01..04.mjs`、`desktop-round-01.mjs`、`banner-*.mjs`、`shot-web.mjs` | 探针脚本（可重跑） |
| `find-runtime-evidence.sh`、`dump-session.sh`、`dump-and-extract.sh`、`dump-desktop-sessions.sh`、`extract-web1.sh`、`extract-desktop1.sh` | 取证脚本（WSL 里用 `zstdcat` 解 `.jsonl.zstd`） |

---

## 6. 本轮没覆盖什么（限制）

1. **告警条不是自然触发**的（数据在网络边界注入）。布局结论（满宽 / 横排 / 同格 / 不在进度格）由**真实页面几何**给出；「真机连续失败触发出来的告警条长什么样」本轮未覆盖。
2. **Web 端告警条没有像素截图**（ego/CDP 截图 15s 超时），只有几何 + 页面原文。
3. 「知道了」按钮**点下去**的行为（关掉整批）本轮只在单测层有覆盖（`client-onboarding-hints.test.mjs`），真机上**未点**。
4. 引导卡（`onboarding-card`）与告警条**同格**这一点：结构上已验证（两者同为 `goal-dock-stack` 的子节点，stack 是 `grid-column:1/-1; grid-row:2`），但本轮真机上引导卡未同时出现（机器级「已看过」状态已置），所以**没有**「两卡同格同屏」的照片。
5. 首次 declare 免闸只验了**首次**；已有契约后的 amend / waive / 降级仍要批准这一点，本轮**真机未测**（单元层由 t21 全量 3488/3488 覆盖）。
