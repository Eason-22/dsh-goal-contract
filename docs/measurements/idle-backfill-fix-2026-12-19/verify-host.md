# 真机审计「子代理在跑仍收到空转提醒」前后对照与修复版宿主加载证明（t21 · 验证 5）

- 验证对象：`dsh-goal-contract` 0.5.5（worktree `dsh-70bf661c-ccea`，含 t17/t18 的「补记路径等待态」修复）对照基线 0.5.4（主检出 `plugins/dsh-goal-contract`，未改动）。
- 验证时间：2026-12-19 08:15–08:50（Asia/Shanghai）。验证人：verifier-2（t21）。
- 本轮**没有改任何产品代码 / 测试 / 文档**，只新增本目录下的证据文件与 `raw/` 里的原始读数；用户的 `~/.dsh` 桌面 profile 与主检出**未动**。

---

## 0. 结论摘要

| 场景 | 修复前 | 修复后 | 档位 | 判定 |
| --- | --- | --- | --- | --- |
| 正常收尾回合 + 子代理在跑 | layer1 / waiting / continue | layer1 / waiting / continue（**真机隔离宿主 + 真子代理**） | ① | 一致，未回归 |
| **被打断补记回合 + 子代理在跑** | **layer3 / idle / hint（误判）+ 注入「空转提醒」** | **layer1 / waiting / continue，不注入、不升级、不停目标** | ①（修复前现场）+ ②（修复后真实插件入口） | 通过 |
| 补记 + running=0 | layer3 / idle / hint + 注入 | layer3 / idle / hint + 注入（**检测器没被整体关掉**） | ② | 通过 |
| 补记 + 读取抛错 | — | layer3 / idle / hint（fail-open，**不冒充等待**） | ② | 通过 |
| 非树根成员 | — | 不采用该来源（`listDescendants` 0 次）→ 照常判空转 | ② | 通过 |
| 补记回合的合法「未处理的消息」提醒 | — | 照常注入（1 条），同时 idle 仍 waiting | ② | 通过 |
| t8 的失败判定修复 | — | 事故主场景在 t21 隔离宿主复跑：7 步全执行、无拦截、turn completed | ① | 无回归 |

**核心限制（如实）**：修复后的**「补记 + 子代理在跑」核心场景在真机上无法自然造出**（原因见 §5.1），该场景的修复后读数来自 **② 真实插件入口回放**（走插件自己的 `apply()` 与 `agent/pre-step` 接线，宿主形状的 subagents/agents 服务，读数取自**插件自己写的审计文件**）。修复前的对应读数是 **① 真机现场**（用户当前桌面会话的真实审计行）。

---

## 1. 来源档位

| 档位 | 含义 |
| --- | --- |
| ① | **真机 DSH 宿主原始事件 / 插件审计**：真实宿主进程写出的 `tool_call`/`tool_result` 事件、插件自己写的 `sentinel/audit.jsonl`、`proj-probe.log`（含宿主 pid 与 sessionId） |
| ② | **真实插件入口回放**：插件自己的 `apply()`（`agent/pre-step` / `tools/result` / `agent/turn-stopping` 钩子）+ 宿主形状的 `subagents`/`agents` 服务；读数取自插件自己写的审计文件 |
| ③ | 纯函数单测（本报告不引用，见 §8 回归与 t7/t18 记录） |

---

## 2. 修复前现场证据（①，用户桌面宿主 = 主检出 0.5.4）

来源：`~/.dsh/storages/dsh-goal-contract/sentinel/audit.jsonl`，会话 `session-70bf661c-f87a-429a-b8ea-bfa2b8f7ecff`（**就是本轮 t21 所在的这个团队会话**）。
用户桌面宿主 `~/.dsh/profiles/desktop` 的 `dsh-goal-contract` 链接指向主检出（`package.json` version = **0.5.4**，未含本次修复），所以下面这些行是**修复前**的读数，**不等于修复后**。

- 原始行留档：[raw/pre-fix-desktop-audit-session-70bf661c.jsonl](raw/pre-fix-desktop-audit-session-70bf661c.jsonl)（24 行，逐行原样）
- 抽取说明：[raw/pre-fix-desktop-audit-extract.md](raw/pre-fix-desktop-audit-extract.md)

**（a）正常收尾回合 → 第 1 层等待（正确）**

```
{"turnNo":12,"kind":"idle","layer":1,"verdict":"waiting","evidence":["还有 2 个子代理正在跑"],"action":"continue","reason":"不是空转｜命中第 1 层"}
{"turnNo":13,"kind":"idle","layer":1,"verdict":"waiting","evidence":["还有 2 个子代理正在跑"],"action":"continue","reason":"不是空转｜命中第 1 层"}
{"turnNo":14,"kind":"idle","layer":1,"verdict":"waiting","evidence":["还有 3 个子代理正在跑"],"action":"continue","reason":"不是空转｜命中第 1 层"}
{"turnNo":17,"kind":"idle","layer":1,"verdict":"waiting","evidence":["还有 1 个子代理正在跑"],"action":"continue","reason":"不是空转｜命中第 1 层"}
{"turnNo":20,"kind":"idle","layer":1,"verdict":"waiting","evidence":["还有 1 个子代理正在跑"],"action":"continue","reason":"不是空转｜命中第 1 层"}
```

**（b）被打断补记回合 → 第 3 层空转（误判，且注入提醒）**

```
{"turnNo":15,"kind":"idle","layer":3,"verdict":"idle","evidence":["同一动作→同一报错反复 3 次：agent_teams_status:dtbtegdybwekeoeibtby ⇒ dxbtdudueledeadwbtbxbwbw"],"action":"hint","reason":"第 1 次提示（连续判定 1 次）｜命中第 3 层｜本回合注入的是消息提醒（这一条没注入）","interrupted":true}
{"turnNo":16,"kind":"idle","layer":3,"verdict":"idle","evidence":["同一动作→同一报错反复 3 次：agent_teams_status:…"],"action":"hint","reason":"第 2 次提示（连续判定 2 次）｜命中第 3 层｜已注入","interrupted":true}
{"turnNo":18,"kind":"idle","layer":3,"verdict":"idle","evidence":["同一动作→同一报错反复 3 次：agent_teams_status:…"],"action":"hint","reason":"第 1 次提示（连续判定 1 次）｜命中第 3 层｜已注入","interrupted":true}
{"turnNo":19,"kind":"idle","layer":3,"verdict":"idle","evidence":["同一动作→同一报错反复 3 次：agent_teams_status:…"],"action":"hint","reason":"第 2 次提示（连续判定 2 次）｜命中第 3 层｜已注入","interrupted":true}
{"turnNo":23,"kind":"idle","layer":3,"verdict":"idle","evidence":["同一动作→同一报错反复 3 次：agent_teams_status:…"],"action":"hint","reason":"第 1 次提示（连续判定 1 次）｜命中第 3 层｜已注入","interrupted":true}
```

同回合的 `message` 行显示补记确实发生了（`reason` 含「这一轮被用户打断（宿主没发回合结束事件），在下一回合开始前补记」），并且 turn 15 的 `message` 行 `action:"inject"`（注入了「未处理的消息」提醒）。

**根因与本轮修复的对应关系**：补记路径（`index.js` 的 `agent/pre-step` → `runtime.onUserMessage` → `backfillInterruptedTurn` → `api.onTurnEnd({interrupted:true})`）原先**没有把「正在运行的子代理数」传下去** ⇒ `detectIdleV2` 按 0 处理 ⇒ 跳过第 1 层等待态、继续往下判成层3 空转。t17 修的就是这条接线（`readRunningSubagentsForSentinel` → `willBackfillInterruptedTurn` → `onUserMessage(payload, {runningSubagents})`）。

---

## 3. 修复后：隔离宿主加载的是当前 worktree（①，宿主侧证据）

完整原始件：[raw/host-load-proof.txt](raw/host-load-proof.txt)

| 证据 | 读数 |
| --- | --- |
| 隔离 DSH_HOME | `C:\Users\Administrator\Documents\deepseek-harness\default-workspace\.verify-t21\home`（**不是**用户的 `~/.dsh`） |
| 隔离 profile | `…/.verify-t21/home/profiles/verify-t21`；`node_modules/dsh-goal-contract` 是 junction，`realpath` = `…\.agents\worktrees\dsh-70bf661c-ccea`（== 修复后 worktree，**true**） |
| 用户桌面 profile | `~/.dsh/profiles/desktop` **未改**（其链接仍指向主检出 0.5.4）——本轮刻意不去动它 |
| 源文件 SHA256 | `src/index.js` fixed `1523d08b…` vs baseline `7508b4a3…`；`src/detect-runtime.js` fixed `5d9a3cf1…` vs baseline `3a7579ea…`；`src/idle-v2.js` `19f3100f…` vs `1944ff0e…`；`src/activity.js` `a332989a…` vs `7a6d8042…`；`src/interrupt.js` `fb1404c3…` vs `2d9d6d25…` |
| 版本 | fixed `package.json` = **0.5.5**；baseline = **0.5.4** |
| 宿主进程 | 插件自己写的 `proj-probe.log`（[raw/isolated-host-proj-probe.log](raw/isolated-host-proj-probe.log)）里有本轮隔离宿主的 **pid 1704 / 4140 / 16876** 与对应 sessionId ⇒ 插件确实挂载在那些宿主进程里 |

---

## 4. 修复后真机（①）：隔离宿主里「真的有一个子代理在跑」

- 会话原始事件：[raw/raw-team-session.jsonl](raw/raw-team-session.jsonl)（真实 `dsh --profile verify-t21 headless --json`，隔离 DSH_HOME）。
- 插件自己写的审计：[raw/isolated-host-plugin-audit.jsonl](raw/isolated-host-plugin-audit.jsonl)

真机里发生了什么：模型用 `agent_teams_create` 建团队并派出成员 `t1`（要跑 45 秒的命令），随后 `agent_teams_status` 显示成员仍在跑，模型**没有等它做完**就结束了这一回合。

插件在该回合结束时写下的审计行（原文）：

```
{"sessionId":"session-f1cb7a82-89b6-45ad-974b-3f3e4c0be561","turnNo":1,"kind":"idle","layer":1,"verdict":"waiting","evidence":["还有 1 个子代理正在跑"],"action":"continue","reason":"不是空转｜命中第 1 层"}
```

**读数**：修复后的插件在**真实宿主 + 真实子代理**下判的是**第 1 层等待 / continue**（不提示、不升级、不停目标）。

---

## 5. 核心场景：被打断补记 + 子代理在跑

### 5.1 为什么修复后这一格只能走 ②（真机造不出来的原因）

- 真机要自然触发「补记」，必须满足：**上一轮被用户打断（宿主没发回合结束事件）** + **下一条用户消息到来**。headless 形态是「一个进程 = 一条任务 = 正常收尾」，没有用户打断通道，也没有第二条用户消息；`--session-id` 续跑会起新进程，插件运行态的 pending 不跨进程。
- 真机要自然触发「子代理在跑」，需要团队插件的成员在**主回合结束时仍在跑**。本轮用隔离 profile 里的 `@nanmicoder/dsh-agent-teams` 做到了这一点（§4），但那一回合是**正常收尾**，不是补记；两个条件在 headless 里无法同时自然满足。
- 因此：核心场景的**修复后**读数取自 **② 真实插件入口回放**（走插件真实 `apply()` 与 `agent/pre-step` 接线 + 宿主形状的 `subagents`/`agents` 服务），**不是**真机。
- 修复前的同一场景有 **① 真机现场**（§2b：桌面宿主 0.5.4 的真实审计行，turn 15/16/18/19/23）。

### 5.2 ② 前后对照（真实 `apply()`；读数来自插件自己写的 `sentinel/audit.jsonl`）

原始件：[raw/probe-fixed.json](raw/probe-fixed.json)、[raw/probe-baseline.json](raw/probe-baseline.json)、探针源码 [raw/probe-idle-backfill.mjs](raw/probe-idle-backfill.mjs)。

| 用例 | 修复前（基线 0.5.4） | 修复后（0.5.5） | 判定 |
| --- | --- | --- | --- |
| **a. 补记 + running>0** | `injectedIdleHints = 1`；审计 `verdict=idle, layer=3, action=hint`，evidence「同一动作→同一观察反复 4 次：ops_read:…」 | `injectedIdleHints = 0`；审计 `interrupted=true, verdict=waiting, layer=1, action=continue`，evidence「还有 1 个子代理正在跑」；服务调用计数 `rootOf=1 / listDescendants=1 / agentsGet=3` ⇒ running 数**真的**来自宿主服务，不是手传 | **通过** |
| b. 补记 + running=0 | `injectedIdleHints = 1`；`idle/layer3/hint` | `injectedIdleHints = 1`；`idle/layer3/hint`（**检测器没被整体关掉**，照常给空转提示） | 通过 |
| c. 补记 + 读取抛错 | `injectedIdleHints = 1`；`idle/layer3/hint` | `injectedIdleHints = 1`；`idle/layer3/hint`（**fail-open，不冒充等待**） | 通过 |
| d. 正常收尾 + running>0 | `waiting/layer1/continue` | `waiting/layer1/continue`（`interrupted=false`） | 通过（未回归） |
| e. 非树根成员 | `idle/layer3/hint`；`listDescendants=0` | `idle/layer3/hint`；`rootOf=1, listDescendants=0`（**不采用该来源**） | 通过 |
| f. 补记回合的合法「未处理的消息」提醒 | `injectedUnhandled = 1`；idle `not-idle` | `injectedUnhandled = 1`（正文含「帮我把周报发给张三」）；message 审计 `verdict=reminder, action=inject, interrupted=true`；**同时 idle 仍 `waiting/layer1/continue`** ⇒ 提醒**没被等待态吞掉** | 通过 |

补充读数：修复后用例 a 的 `reason` = 「不是空转｜命中第 1 层」，且**没有** `injected` 标记（等待态不注入）。

---

## 6. 补记 pre-step 路径的真实耗时（回应 reviewer low L2）

档位：**② 真实插件入口**（走插件真实 `apply()` 的 `agent/pre-step` 接线，含 t17 的 `readRunningSubagentsForSentinel`）。**真机侧无法单独读出这段耗时**：宿主事件流（`tool_call` / `turn_start`）不带毫秒时间戳，插件审计行的 `at` 只覆盖判定本身、不覆盖「读子代理」这一段 ⇒ 数字来自 ② 回放，已如实标注。
探针源码：[raw/probe-latency.mjs](raw/probe-latency.mjs)；读数：[raw/probe-latency-fixed.json](raw/probe-latency-fixed.json)（修复版）、[raw/probe-latency-baseline.json](raw/probe-latency-baseline.json)（基线对照）。每种情形重复 5 次（L3 重复 2 次，每次要等满超时）。

| 情形 | 修复后（0.5.5） | 基线（0.5.4） |
| --- | --- | --- |
| **L1 普通 pre-step（没有 pending ⇒ 懒读取，不查子代理）** | min 2ms / 中位 4ms / max 15ms | min 2ms / 中位 4ms / max 14ms |
| **L2 补记 pre-step（宿主子代理服务正常快返）** | min 2ms / 中位 2ms / max 3ms | min 2ms / 中位 3ms / max 3ms |
| **L3 补记 pre-step（宿主子代理服务挂起 5s）** | **min 3020ms / 中位 3028ms / max 3028ms** ⇒ 正好落在 3s 超时上限；超时后 **fail-open**：审计仍是 `verdict=idle, layer=3, action=hint`（**不冒充等待**） | min 2ms / 中位 3ms / max 3ms（基线补记路径**根本不读**子代理） |
| L4 补记 pre-step（宿主没有 subagents 服务） | min 2ms / max 2ms | min 2ms / max 3ms |
| L5 补记 pre-step（宿主服务抛错） | min 2ms / max 3ms | min 2ms / max 3ms |
| L6 正常收尾 `agent/turn-stopping`（对照：这条路径一直就有读取） | min 3ms / 中位 4ms / max 7ms | min 4ms / 中位 5ms / max 8ms |

**判断（是否可接受）**：
- **常见路径基本无感**：没有 pending 的普通 pre-step 与补记 pre-step（服务正常）都在 **2–15ms**，与基线同量级（差异 <10ms，远小于一次模型往返）。
- **唯一的额外成本**：**只有「发生补记」且「宿主子代理树服务挂起/无响应」**这一种组合下，补记 pre-step 会多等 **≈3s**（3020–3028ms，封顶在 3000ms 的超时上限，不会拖死 pre-step），超时后按 fail-open 判空转（不冒充等待）。基线因为不读所以没有这 3s —— 这是本次修复引入的**有界**成本。
- **可接受**：3s 只出现在「宿主子代理服务无响应」这一异常态，且有硬上限；正常/常见态 ≤15ms。**若仍嫌保守**（例如宿主服务经常假死），可考虑把 `SENTINEL_SUBAGENT_READ_TIMEOUT_MS`（现 3000ms）调小 —— 这是配置取舍，属 owner 决定，**本轮不改实现**。

---

## 7. 无回归（① 真机复跑 + 既有回归）

| 项 | 读数 | 档位 |
| --- | --- | --- |
| t8 事故主场景在 **t21 隔离宿主**复跑 | 6 次 `Write-Output 'stdout-line'; Write-Error 'stderr-line' 2>&1 \| Select-Object -First 5` + 第 7 次正常命令：前 6 次 `status=completed`（正文尾 `[exit code: 1]`），第 7 次 `status=completed`（`final-ok`），`turn_end = {kind:"completed"}`，**无拦截、无停轮**。原始件 [raw/raw-regression-A-events.jsonl](raw/raw-regression-A-events.jsonl) | ① |
| 隔离宿主的基本会话 | [raw/raw-basic-session.jsonl](raw/raw-basic-session.jsonl) | ① |
| 全量自动回归（Windows） | `node --test test/` → tests **3563** / pass **3562** / fail **0** / skipped **1**（既有 smoke：本机缺 `@deepseek-ai/cordis`）/ duration_ms 96225.0761 | ③ |

---

## 8. 跨平台读数（Linux/WSL）与既有平台缺口（如实，不掩盖）

在 WSL2 Ubuntu-22.04（node v24.15.0、git 2.34.1）里跑同一套测试：

| 运行 | 读数 |
| --- | --- |
| **基线主检出 0.5.4**（拷贝到 WSL 原生盘后 `git init`） | tests 3525 / pass 3517 / **fail 3** / skipped 5；3 条红全是 Linux 平台差异：`isUnderSystemTempDir`、`captureNote 防线（source=temp-artifact）`、`T-C3 系统临时目录 temp-artifact` ⇒ **既有平台缺口，与本次修复无关** |
| 修复后 worktree **直接**在 `/mnt/c` 上跑 | 1 条红：`t239 机制③ 行尾守卫`；原因是这个 worktree 的 `.git` 文件里写的是 **Windows 绝对路径**（`C:/Users/…/.git/worktrees/dsh-70bf661c-ccea`），WSL 的 git 读它报 `fatal: not a git repository` ⇒ 守卫拿不到 git 口径（`available=false`）而红 —— **环境差异，非代码回归**（同一工作树在 Windows 上 `git ls-files --eol` 的 `w/(crlf\|mixed)` 命中数 = 0） |
| 修复后 worktree 拷贝到 WSL 原生盘后跑 | fail 5：上面 3 条平台差异 + 行尾守卫（我 t8 的证据文件当时带 CRLF，被 `git add -A` 收进跟踪 ⇒ 红；**已把这批证据文件统一转成 LF**）+ t18 新增用例的「超时」子用例在 Linux 上红（Windows 上绿） |
| 修复后 worktree **只拷被跟踪文件**（Windows 侧 `git ls-files` 清单）+ 两个新增测试文件 到 WSL 原生盘 | **未跑完**：WSL 服务随后无响应（`0x8007274c Wsl/Service/0x8007274c`），连续两次读取日志均超时；该轮**没有产生读数**，不编造 |

**结论与待办**：Windows 上全量绿；Linux 上**不是全绿**，其中 3 条是基线同样红的既有平台缺口，1 条是行尾/环境问题（已由我修掉自己那部分），**剩下 1 条（t18 新增用例的「超时」子用例在 Linux 上红）需要 owner 在发版前确认**（是断言写死了 Windows 时序，还是真跨平台问题）。这条**不是**本轮能改的（验证任务不改实现），已如实上报队长。

---

## 9. 未完成 / 受限项（如实）

1. **修复后的「补记 + 子代理在跑」没有真机读数**（只有 ② 真实插件入口回放 + ① 真机现场作修复前对照）。原因见 §5.1。
2. **Linux 全量不是全绿**：3 条平台差异（基线同样红）+ 1 条 t18 超时子用例（Windows 绿 / Linux 红，待 owner 确认）+ 行尾类环境问题（已把我自己的证据文件转 LF）。
3. **用户桌面宿主仍加载基线 0.5.4**：本轮刻意不动用户的 profile 与主检出，因此**本轮修复在用户当前桌面会话里还没生效**（桌面宿主要更新到 0.5.5 或改链接后才会用上）。
4. **补记 pre-step 的耗时只有 ② 读数**（真机事件流不带毫秒时间戳，单读不出这一段）：常规路径 2–15ms；仅在「宿主子代理服务挂起」时到 ≈3s（封顶 3000ms、fail-open 不冒充等待）。详见 §6。
5. **发版闸的跨平台项（intake_verify ⑥）目前不满足**：已提交真实读数（Windows 全量绿、Linux 的 fail 列表与原因），闸要求 Linux 那次 exitCode=0；因上述既有平台缺口未达成，**不伪称「跨平台已通过」**。

---

## 10. 结论（中文）

1. **根因闭环**：补记路径原先不传 `runningSubagents` ⇒ 补记回合跳过第 1 层等待态、继续判成层3 空转并注入提醒（桌面宿主 0.5.4 的真实审计行 turn 15/16/18/19/23 为证）。t17 把「读运行中子代理数」接到补记路径上（同一读取入口、同一 3000ms 超时、同一树根限制、同一 null 降级），修复后同一场景判 `waiting/layer1/continue` 且不注入提醒（② 真实插件入口，审计行由插件自己写）。
2. **宿主加载修复版有据**：隔离 DSH_HOME 的 profile 里插件 junction 的 realpath 指向 worktree，源文件 SHA256 与基线不同，`proj-probe.log` 里有那些宿主 pid 与 sessionId，插件的审计行就写在那里。
3. **哪些是真机、哪些是回放**：①= 用户桌面宿主的修复前审计行 + 隔离宿主里「真子代理在跑 ⇒ layer1 waiting」的真机审计行 + 隔离宿主里事故主场景复跑；②= 补记路径的核心场景与四组对照；③= Windows 全量回归数字。
4. **没做的**：没有在真机上造出「被打断 + 子代理在跑」的组合（§5.1）；没有动用户的桌面 profile 与主检出；没有改实现。

---

## 11. 复现命令（原文）

```powershell
# 隔离宿主（修复后 worktree）
$iso='C:\Users\Administrator\Documents\deepseek-harness\default-workspace\.verify-t21\home'
$env:DSH_HOME=$iso
$env:ELECTRON_RUN_AS_NODE=1
$dsh='C:\Users\Administrator\AppData\Local\Programs\DeepSeek Harness\DeepSeek Harness.exe'
$cli='C:\Users\Administrator\AppData\Local\Programs\DeepSeek Harness\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh-desktop-host\lib\cli.js'
& $dsh --expose-internals $cli --profile verify-t21 headless --json "<任务>"

# ② 档探针（真实插件入口回放；固定版与基线各跑一次）
node .verify-t21\probes\probe-idle-backfill.mjs "<插件根目录>"
```

---

## 12. 原始件清单（相对本目录）

| 文件 | 内容 | 档位 |
| --- | --- | --- |
| [raw/pre-fix-desktop-audit-session-70bf661c.jsonl](raw/pre-fix-desktop-audit-session-70bf661c.jsonl) | 用户桌面宿主（0.5.4）本会话的 24 行 idle 审计原文（正常收尾 waiting + 补记误判 layer3） | ① |
| [raw/pre-fix-desktop-audit-extract.md](raw/pre-fix-desktop-audit-extract.md) | 上面这些行的来源说明与分类摘录 | ① |
| [raw/host-load-proof.txt](raw/host-load-proof.txt) | 隔离宿主加载修复版的证明（realpath / SHA256 / 版本 / pid+sessionId / 审计行） | ① |
| [raw/isolated-host-plugin-audit.jsonl](raw/isolated-host-plugin-audit.jsonl) | 隔离宿主里插件自己写的审计（含真子代理 ⇒ layer1 waiting） | ① |
| [raw/isolated-host-proj-probe.log](raw/isolated-host-proj-probe.log) | 插件自己写的挂载/会话读数（含宿主 pid 与 sessionId） | ① |
| [raw/raw-team-session.jsonl](raw/raw-team-session.jsonl) | 真机团队会话原始事件（建团队、派成员、状态、收尾） | ① |
| [raw/raw-regression-A-events.jsonl](raw/raw-regression-A-events.jsonl) | 事故主场景在隔离宿主的复跑原始事件（7 步全过） | ① |
| [raw/raw-basic-session.jsonl](raw/raw-basic-session.jsonl) | 隔离宿主基本会话原始事件 | ① |
| [raw/probe-fixed.json](raw/probe-fixed.json) / [raw/probe-baseline.json](raw/probe-baseline.json) | ② 档探针在修复版 / 基线上的读数（含插件审计行） | ② |
| [raw/probe-idle-backfill.mjs](raw/probe-idle-backfill.mjs) | ② 档探针源码（自写，未引用仓内 test） | ② |
| [raw/probe-latency.mjs](raw/probe-latency.mjs) | ② 档补记 pre-step 耗时探针源码 | ② |
| [raw/probe-latency-fixed.json](raw/probe-latency-fixed.json) / [raw/probe-latency-baseline.json](raw/probe-latency-baseline.json) | 补记 pre-step 耗时读数（修复版 / 基线），见 §6 | ② |
