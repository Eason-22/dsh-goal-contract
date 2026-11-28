# 真机验证记录 · 2026-11-28

> 本文档记录**目标插件（dsh-goal-contract）**在本机真宿主上的实测读数。
> 每一条都写明「配置是什么、跑了什么、看到什么」，不写推测。

---

## 一、轮次控制（强制打断 · 循环检测）

### 结论

**三组对照全部符合预期。** 循环检测在真机上确实会触发，且拦截文案正确渲染。

### 实验设计

用 `ops_bash` 连续发起**参数完全相同**的调用（`command`、`description`、`timeoutMs` 三者逐字相同），观察第 4 次是否被拦。

`loop.max = 3` → 判定口径：最近 3 次「参数 + 结果」全相同，第 4 次拦。

### 三组读数

| 组 | 磁盘配置 | 内存实际 | 连跑次数 | 第 4 次结果 |
|---|---|---|---|---|
| **对照组** | `loop.enabled = true` | `true` | 4 | **被拦** ✅ |
| **实验组** | `loop.enabled = false` | `false` | 5 | **全部放行** ✅ |
| **回归组** | `loop.enabled = true` | `true` | 4 | **被拦** ✅ |

**配置来源**：`~/.dsh/storages/dsh-goal-contract/stuck-config.json`
```json
{ "interrupt": { "loop": { "enabled": true, "max": 3 } } }
```
**总开关**：`~/.dsh/storages/dsh-goal-contract/mode.txt` = `full`

### 拦截文案（真机原文）

```
Error: 【轮次控制 · 已拦截这一步】
原因：同一动作连续 3 次没有新输出

★ 请注意：**被拦的只是这一次工具调用，会话没有停**，你可以继续往下做。
  这条拦截是「轮次控制」的强制打断出的（这一项在设置页的「轮次控制」卡里，由用户本人管理）。

不允许「换参数再试一次」——同一个思路做 N 次没成，第 N+1 次也不会成。
现在只能做这三件事之一：
  ① 向用户汇报：试过哪几种、各自结果、你现在怀疑什么
  ② 查资料（官方文档 / 同类插件 / 代码图谱）后交叉对比
  ③ 用 goal_owe 记一条拖到下一轮的尾巴（写明为什么这轮做不了）

★ 如果你想按原来的方式继续（用户已确认这不是死循环）：
  · 用户回一句「继续」即可，这一步的计数已被清零，下一次同样的调用会放行；

★ 关闭检测器**不是模型能自行决定的事**：
  · 只有用户本人能在设置页把它关掉；
  · 如果你认为这是误拦，只能向用户说明情况、请他决定，
    不得自行用任何方式（改设置 / 改配置文件 / 绕过工具）关掉或削弱它。
```

**这段文案是 0.2.2 版新改的**（含「关闭检测器不是模型能自行决定的事」那一段）。
**它出现在 `http://127.0.0.1:60249` 这个 web 前端界面里** —— 即 web 端渲染正常。

---

## 二、验证过程中踩到的三个坑（写下来省下一次）

### 坑 1：`continuum_restart` 的「已受理」不等于「已执行」

返回 `phase: "deferred"` / `state: "queued"` 只表示**排上队了**；真正执行的判据是
**GUI 端口变了**（例：`59569 → 60249`）。

**本次代价**：连续提交 4 次重启，其中前几次被后来的请求取代，而我在旧进程里跑验证，
得出「修了也不拦」的错误结论。

**做法**：提交重启后，**先确认端口已变**，再跑验证。

### 坑 2：`stuck-config.json` 改文件 ≠ 生效

- 面板保存（`updateStuckConfig`）→ 立即生效，不用重启；
- 直接编辑 `stuck-config.json` → **必须重启**才进内存。

### 坑 3：「同一动作」包含全部参数

`ops_bash` 的 `description` 也是参数的一部分。为了让测试可读而改
`description: "probe 1 of 4"` / `"2 of 4"` 会让每次调用成为**不同动作**，永不触发循环检测。

**正确写法**：4 次调用的 `command` / `description` / `timeoutMs` **逐字相同**。

---

## 三、结果指纹归一化（本轮修复）

### 修了什么

`src/interrupt.js` 的 `record()`：
```js
// 修前
resultKey: hashText(resultText),
// 修后
resultKey: hashText(normalizeVolatile(resultText).replace(VOLATILE_TIMING_RE, '$1<num>')),
```
新增 `VOLATILE_TIMING_RE`：按键名（`duration` / `elapsed` / `took`）挑耗时字段，值换成 `<num>`。

### 为什么需要

`normalizeVolatile` 只吃**连续 ≥10 位**的数字（`/\d{10,}/g`，毫秒时间戳量级），
而真实工具返回里的 `durationMs` 只有三位数（如 `107`），**匹配不上**。
不单列耗时规则，「结果相同」在带耗时的工具上永远不成立。

### 为什么按键名挑、不按位数一刀切

结果里「3 个文件 → 4 个文件」是**有进展**；只有**耗时**才是「没进展」。
按位数一刀切会把两者混成一样，产生误报。

### 测试

| 测试 | 断言 | 结果 |
|---|---|---|
| 结果里只有耗时不同 → 第 4 次拦 | `blocked?.kind === 'loop'` | ✅ 通过 |
| 结果**文字**不同 → 不拦 | `judge() === null` | ✅ 通过 |

全量：在**真仓根**跑 `node --test test/` → `tests 1806 / pass 1806 / skipped 0 / fail 0`，**退出码 0**。
（`interrupt.test.mjs` 单跑是 `tests 17 / pass 17 / fail 0`，退出码 0。）

---

## 四、面板路径（设置页取消勾选）的真机读数

**这是契约第 8 条要求的对照组**，走的是面板自己的 HTTP 端点
`POST /api/dsh-goal-contract/stuck-config`（`src/client.js:1534` 定义），
**不是改文件 + 重启** —— 面板路径的特征是**立即生效、无需重启**。

| 步骤 | 请求 | 返回 | 磁盘 |
|---|---|---|---|
| 1. 关掉 loop | `interrupt.loop.enabled = false` | `{"ok":true,...}` http=200 | `"enabled": false` ✅ |
| 2. 连跑 4 次同一命令 | — | **4 次全部放行** | — |
| 3. 开回 loop | `interrupt.loop.enabled = true` | `{"ok":true,...}` http=200 | `"enabled": true` ✅ |

**对照结论**：同样的 4 连调用，loop 开时第 4 次被拦、loop 关时全放行。
**面板关得掉、也开得回来，且都不需要重启。**

---

## 五、面板「目标」「修订号」两行已撤掉（核实）

用户 2026-11-26 要求「目标契约到修订号之间的，这个要去掉」。

**核实结果**：`grep -rn "label: '目标'" src/` 与 `grep -rn "label: '修订号'" src/` **均无命中**，
`src/client.js` 里留有当日拍板的注释（只删 `rows` 里那两项，`objective` / `revision` 字段不动，
否则 `hasContract` 会变假、面板会白屏）。

---

## 六、Web 端实测（托管模式，隔离 WSL 实例）

**这一节按 `dsh-hosted-ui-verify` 的三层证据写**（① 触发 ② 痕迹 ③ 结果），
**主角是插件自己**——下面每个节点都是插件注入到宿主页面里的，卸掉插件就没有。

### 环境

| 项 | 值 |
|---|---|
| 实例 | WSL Ubuntu-22.04 里的 `dsh web --port 5601`（**不是**用户在用的桌面版） |
| profile | `/home/fg/.dsh/profiles/web` |
| 插件加载方式 | **软链** → 工作区 `plugins/dsh-goal-contract`（改源码即生效） |
| pid / 端口 | 373500 / 5601 |
| token | 从 `~/.dsh/storages/dsh-autorestart/access.json` **现读**（每次重启会变） |

### 三层证据

**① 触发**：浏览器打开实例 → 点「目标追踪」tab 里的 **「设置（二审与轮次控制）」** 按钮
（snapshot 里是 `button "打开设置（二审与轮次控制）" [ref=91]`）。

**② 痕迹**（插件自己画出来的 DOM 节点，原文照抄）：

```
container
  button "返回目标面板" [ref=107]   text "← 返回"
  heading  text "设置"
  text "二审用哪种审法、用哪个模型，以及轮次控制。改完点各卡片里的「保存」。"
  ...
  text "强制打断"
  text "会停"
  text "命中后这一轮直接停下，不是提醒"
  checkbox [ref=188]   text "工具连续失败"   combobox [ref=189] "6 次"
  checkbox [ref=190]   text "循环检测"       combobox [ref=191] "3 次"
  checkbox [ref=192]   text "文本重复"       combobox [ref=193] "30 次"
  button   [ref=194]   text "保存"
```

**③ 结果**：截图 `.work/web-verify/shot-04-settings-final.png`（87771 字节）。

### 判据与结果

| 判据 | 结果 |
|---|---|
| 实例能打开、无 `authentication required` | ✅ |
| 点设置后进得去（出现「← 返回」+ heading「设置」） | ✅ |
| 「工具连续失败」开关 | ✅ 第 157 行 |
| 「循环检测」开关 | ✅ 第 163 行 |
| 「文本重复」开关 | ✅ 第 169 行（**注意真名是「文本重复」，不是「重复文本」**） |
| 三项各带独立下拉（6 / 3 / 30 次） | ✅ |
| **反向**：面板上没有「目标」行 | ✅ 无命中 |
| **反向**：面板上没有「修订号」行 | ✅ 无命中 |

**三项 3/3 全过。**

### 卸载反证

**「如果现在把插件卸掉，这次贴的证据里有哪几条会消失？」**

- 消失的：那张「轮次控制」卡的三个 checkbox、三个下拉、「强制打断 / 会停」文案、「← 返回」按钮 ← **这些是插件注入的，这才是实测结果**
- 不消失的：页面能打开、左侧菜单、会话列表 ← 这些只证明宿主活着，**不算插件证据**

### 本轮踩到的两个 ego API 坑（省下一次）

1. **`page.click({ ref: 91 })` 不行** —— ego 的 `click()` 收**选择器字符串**，snapshot ref 要写成 `'ref=91'`（或 `'@91'`）。传对象会报 `Page actions require a non-empty selector string`。
2. **快照要 `scope: 'full_page'`** —— 默认只截视口；设置页很长，不用 full_page 会把「轮次控制」卡（在 150-190 行）当成不存在。

---

## 七、尚未验证的部分（如实列出）

| 项 | 状态 | 说明 |
|---|---|---|
| `toolFail`（工具连续失败）**行为**真机验证 | **未做** | UI 渲染已验证；「连续失败 6 次后真拦」没在真机跑过 |
| `textRepeat`（文本重复）**行为**真机验证 | **未做** | 同上（见 `docs/text-repeat-verification-boundary.md` 的边界说明） |
| 托管模式的**命令式重启** | **未验** | 本次只验了 UI 渲染，没触发 `restartMode: command` 那条路径 |

---

## 八、环境

- 宿主：DeepSeek Harness（Windows 桌面版），GUI `http://127.0.0.1:60249`
- 插件加载方式：**软链**（`~/.dsh/profiles/desktop/node_modules/dsh-goal-contract` → 本仓）
- 插件版本：**实测当时的工作树是 `0.2.2`**；本文档随 `0.2.3` 一起发布（抬号发生在实测之后）
- 状态目录：`~/.dsh/storages/dsh-goal-contract/`

> ⚠️ **这个仓的测试套件不可迁移**（2026-11-28 由独立验收代理实测确认）：
> `test/rules.test.mjs:743` 硬编码了真仓绝对路径、`:92` 又用 `path.basename(ROOT)` 派生 allow 条目，
> 而 `test/debts.test.mjs:844` 的 fixture 建在 `process.cwd()` 下。把整个仓复制到 `%TEMP%` 再跑，
> `F-B2` 那条会**必然失败** —— `src/debts.js:823` 先把「路径在系统临时目录下」判成临时物，
> 规则③「`src/temp/` 是源码 → 不算」根本轮不到。
> **结论：「全量绿」只能在真仓根跑出来；在别处跑出的那条 fail 不是回归**（同一副本上父提交与本提交读数完全一致）。
