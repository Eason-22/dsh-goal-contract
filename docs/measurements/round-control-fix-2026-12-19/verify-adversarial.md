# 验证3 · 独立黑盒对抗 + 「故意改坏必红」变异检验

- 角色：verifier-3（只验证，不改实现；工作区产品代码/测试/文档零改动）
- 验证对象：worktree `dsh-70bf661c-ccea`（基线 `de351d8`，含 t1/t4/t11/t15/t3 的未提交改动）
- 日期：2026-12-19
- 实验环境：全部实验在系统临时目录的副本里做（`%TEMP%\dsh-verify3-lab-1` 为工作区只读副本；`%TEMP%\dsh-verify3-mut\M1..M6` 为逐项注入旧缺陷的隔离副本）
- 结论摘要：**通过（有条件）** —— 独立黑盒 72 项全部符合预期；6 类旧缺陷被改回后**每一类都有 ≥2 条新测试变红**；发现 3 条非阻断残留边界/口径分歧（详见 §5），未发现阻断问题。

---

## 1. 我独立扫描了哪些入口/导出/字符串（真实数量）

只读扫描脚本：`%TEMP%\dsh-verify3-lab-1\scan.mjs`（读工作区，不写）。

| 扫描项 | 实际结果 |
|---|---|
| `src/` 下 `.js` 文件 | 30 个（含 `src/upstream/`） |
| `test/*.test.mjs` | 264 个；`test/index.js` 里 `round-control-fail-fix` / `lane-fail-wire` / `interrupt-exit-code` **均已登记** |
| `src/index.js` 导出函数 | **116** 个；其中判定相关 13 个：`interruptResultIsError` / `interruptResultErrorText` / `interruptResultIsRejection` / `interruptDenyText` / `resetHitInterruptCounters` / `buildToolFailInterruptRecord` / `buildLoopInterruptRecord` / `buildIdleInterruptedRecord` / `subagentInterruptReasonText` / `buildSubagentInterruptNoticeText` / `recordSubagentInterrupt` / `takeSubagentInterruptNotice` / `applyErrorLogPath` |
| `src/activity.js` 导出函数 | **27** 个；失败/报错相关 6 个：`stableResultFingerprint` / `stableErrorSignature` / `resultTextOf` / `toolErrorTextOf` / `isErrorResult` / `applyToolResult` |
| `src/interrupt.js` 导出 | **6** 个：`DEFAULT_TOOL_FAIL_MAX` / `DEFAULT_LOOP_MAX` / `isInterruptDenialText` / `createInterruptTracker` / `DEFAULT_TEXT_REPEAT_MAX` / `detectTextRepeat` |
| `src/idle-v2.js` 导出 | **46** 个（判定相关：`idleV2ErrorSignature` / `idleV2WriteLanded` / `idleV2RepeatEvidence` / `detectIdleV2` / `idleV2BurnWindows` / `idleV2WindowAdvance` / `idleV2ActionPairs` 内部） |

### 1.1 旧计数器 / 旧口径字符串在 `src/` 的实际命中数

| 字符串 | src 命中 | 位置 | test 命中 |
|---|---|---|---|
| `createFailCounter` | **0** | — | 2（只在 `lane-fail-counter.test.mjs` 的“旧名零残留守卫”清单里） |
| `failCounter` | **0** | — | 1（同上） |
| `FAIL_INTERRUPT_THRESHOLD` | **0** | — | 1（同上） |
| `FAIL_COUNTER_SESSION_TTL_MS` | **0** | — | 1（同上） |
| `FAIL_COUNTER_FALLBACK_SESSION` | **0** | — | 1（同上） |
| `formatFailInterruptDenial` | **0** | — | 1（同上） |
| `failInterruptDenial` | **0** | — | 1（同上） |
| `【连续失败拦截】` | **1** | `src/interrupt.js:145`（拒绝回执**识别**用的匹配模式，保留有据） | 14（全是“旧文案不许出现”的守卫断言） |
| `工具连续失败被拦截` | **0** | — | 0 |

⇒ 旧独立失败计数器**已整体退场**，src 内 0 命中；`【连续失败拦截】`仅作为“识别历史拒绝回执”的匹配模式保留 1 行（有注释说明理由）。

### 1.2 仍存活的“工具连续失败”字样（src 内 23 处，逐条核对）

- 注释/文档性用法（无害）：`interrupt.js` 4、`stuck.js` 3、`debts.js` 4（`debts.js:187/189/449/683/4104`）、`index.js` 6（`133/246/8968/10279/11095/13438/16249/16255` 的注释）。
- **用户可见/模型可见的残余旧措辞（2 处，非阻断，待队长裁决）**：
  1. `src/index.js:6189` `SUBAGENT_INTERRUPT_REASONS['tool-fail-interrupted'] = '工具连续失败'` —— 通知主代理时的**稳定类别名**（reviewer-1 已裁决保留），与新口径「同一个工具连续报同一个错」语义不完全一致（丢了“同一个错”这层限定）。
  2. `src/debts.js:4187` `TOOL_FAILURE_POLICY_REASON` 里写「同一工具连续失败 **3** 次的那条是异常提醒」—— 既用旧措辞，次数也写成 3（现行阈值是 6）。这是**结清理由串**（会落在账本里）。

### 1.3 失败判定/正文提取的**实现份数**（扫描结果）

| 口径 | 份数 | 位置 |
|---|---|---|
| “算不算失败” | **2 份** | `src/index.js:interruptResultIsError`（接线层用）与 `src/activity.js:isErrorResult`（采集层用）—— 见 §5.1 分歧 |
| “取报错正文” | **3 份** | `index.js:interruptResultErrorText`（error→content→meta）、`activity.js:toolErrorTextOf`（error→content→meta，**与 index 已对齐**）、`debts.js:toolFailureText`（**content→meta**，不读 error 载荷） |

---

## 2. 独立黑盒对抗（72 项，全部由我自己构造，不复用仓库里的任何测试文件）

脚本：`%TEMP%\dsh-verify3-lab-1\bb.mjs`（只 import 公开导出 + 真实插件入口 `apply`）。
最终读数：**70 项检查 / 0 失败**（另有 2 条 INFO 记录：§5.1 的口径分歧、§5.2 的第三方拒绝残留边界），`node bb.mjs` 退出码 0。
分布：唯一失败定义 28（21 不该失败 + 7 必须失败）、正文取值 10、状态机 17、空转 11、产物/文案 3、口径一致性 1。

### 2.1 唯一失败定义（21 个“不该失败” + 7 个“必须失败”）

**不该算失败（全部实测通过）**：命令 `meta.opsShell.exitCode=1`、`value.exitCode=3`、正文行首 `[exit code: 1]`、网页文本含“error/失败”、子代理报告形状（`value.status='failed'`）、只读结果含 “denied/not allowed”、`isError:false` 且带**非空** `error` 载荷、`isError:false` 且 `error` 为非空字符串；
旧“空 error 口子”全查：`''` / `false` / `0` / `null` / `undefined` / `{}` / `{message:''}` / `{message:'   '}` / `{code:''}` / `[]` / `['']` / `{info:{}}` / 无 error 字段 —— **一律不算失败**。

**必须算失败（全部实测通过）**：`isError:true`（带/不带正文）、`isError:true` + `error.message` / `content` 文本 / `meta` 文本、无 `isError` + 非空 error 字符串、无 `isError` + `Error` 实例、无 `isError` + `{code:'E_X'}`。

### 2.2 报错正文取值（两层一致）

`interruptResultErrorText` 与 `toolErrorTextOf` 在 10 种宿主形状上**逐字一致**：error 载荷优先 / content 兜底 / meta 兜底 / 纯字符串 content / 去 `Error:` 信封；空白文本块、空文本块、空对象 content、只有 `value.stdout` 的失败 **一律取到空串** ⇒ 不产生签名（实测签名 `''`，**不是** `e-0-0`）。

### 2.3 同一错连续状态机（走真实 `apply` 接线，`tools/post-execute` → `tools/pre-execute`）

| # | 场景 | 实测结果 |
|---|---|---|
| S3a | 同工具同一错 6 次（第 7 次拦） | **拦**，文案含「同一工具连续 6 次报同一个错」，无旧措辞；命中后清零、下一次放行 |
| S3b | 同工具**不同错**连续 8 次 | 不拦 |
| S3c | A,B,A,B 交替 8 次 | 不拦 |
| S3d | 5×A + 1×B + 1×A | 不拦（换错断链） |
| S3e | 5 失败 + 1 成功 + 5 失败 | 不拦；再失败第 6 次才拦（成功清零） |
| S3f | 未知失败（空正文）连续 8 次 | 不累计不拦 |
| S3g | 报错里时间/临时路径/UUID/编号/耗时各不同 | 归一化后仍同一个错 ⇒ **拦**（真实次数 6） |
| S3h | 两个工具的同一个错 | 不合并；工具 A 命中后工具 B 不连坐 |
| S3i | 阈值 `max=3` / `max=10` | 3 ⇒ 第 4 次拦（文案「连续 3 次」）；10 ⇒ 第 11 次拦（文案「连续 10 次」） |
| S3j | 只读白名单 | `read` 连错 10 次**不被 toolFail 拦**；同会话写工具连错 6 次**被拦**（对照组） |
| S3k | `toolFail.enabled=false` | 6 次真失败**不拦**，返回值与 guard 里都**无**「【连续失败拦截】」 |
| S3l | 拒绝回执 | 12 条拒绝回执不累计；5 真失败 + 1 拒绝**不顶到 6**；第 6 次真失败才拦；命中清零后 6 条拒绝回执**不能暗中充数**，须重新实打实失败 6 次才拦 |
| S3n | 命中清零“只清自己”（`resetHitInterruptCounters`） | `toolFail` ⇒ 只清 fail；`loop` ⇒ 只清 loop；未知 kind ⇒ 一个都不清 |
| S3p | 真实接线下的跨工具独立性 | 工具 A 命中清零后，工具 B 已攒的 5 次**仍在**，B 第 6 次失败照样被拦 |
| S3r | 3×A + 1×未知 + 3×A | 不拦（未知失败断链） |
| S3o | 真循环（同参数同结果） | 第 4 次调用前被拦，文案「同一动作连续 3 次没有新输出」（loop 口径未被 toolFail 改坏） |

> 说明：用户可见的拒绝文案是 `interruptDenyText`（写“同一工具连续 N 次报同一个错 / 同一动作连续 N 次没有新输出”），**阈值数字只出现在内部 `judge` 的 reason 里**（`interrupt.js` 的「（阈值 M）」），界面文案里只有**真实次数**。这一点符合“真实表达同工具同错连续及其数字”。

### 2.4 空转（层3 / 层4）

| # | 场景 | 实测结果 |
|---|---|---|
| S4a | 3 次**相同**退出码 1（isError:false） | **不判层3**（verdict=not-idle） |
| S4b | 3 次真正宿主失败（同一个错） | **命中层3**，证据「同一动作→同一报错反复 3 次」 |
| S4c | 8 次不同命令（退出码 1 但有正常输出/新读数） | **不判层4**，燃烧率 0 |
| S4d | 8 轮完全无推进 | **仍命中层4**（阈值未被改坏） |
| S4e | 等待态（runningSubagents>0）/ 终态 | waiting（层1）/ terminal（层2）**未被改坏** |
| S4f | `idleV2ErrorSignature` | 只认 `isError===true`；正文 `[exit code:1]` / `denied` / 空正文 ⇒ 空串 |
| S4g | `idleV2WriteLanded` | 只认 `isError===true`（退出码非 0 的写算落盘 = 已写明的已知代价） |
| S4h | 采集层：未知失败（空正文） | `ok=false`，`errorSignature=''`，`resultFingerprint=''`（不产生伪签名） |
| S4i | 采集层：退出码 1 但 isError:false | `ok=true`，无报错签名 |
| S4j | 整链（采集 → detect-runtime → 空转）：3 次空正文失败 | **不产生**层3「同一报错」证据 |
| S4k | 整链：3 次真失败（同一个错、同参数） | **产生**层3「同一动作→同一报错反复 3 次」 |

### 2.5 文案与产物

- `src/` 内无「工具连续失败被拦截」旧标题（逐文件 30 个 js 全查，0 命中）。
- `src/client.js` 与 `dist/client.js`：新标签「工具连续报同一个错」各 11 处；旧标签「工具连续失败」**各 0 处**。
- **产物同步实测**：在临时副本里跑 `node src/client.js` 重新构建，重建产物与工作区 `dist/client.js` **SHA256 完全一致**（`A4A8661E83190BED37B950A8AAA15D198038E1F51422BAAA216F9FC16EFD0E93`，源哈希 `6e463d65fb1bbde3`）⇒ 产物与源码同步，不是“只改了源码”。
- 拦截原因文案：`interruptDenyText({kind:'toolFail',count:6})` 含「同一工具连续 6 次报同一个错」；异常提醒 `buildToolFailInterruptRecord` 含「同一个工具连续报同一个错被拦截」与真实次数 6。

---

## 3. 「故意改坏必红」变异检验（工作区外，6 类旧缺陷）

方法：把**当前工作区副本**拷到 `%TEMP%\dsh-verify3-mut\M<n>`，逐项注入旧缺陷，然后跑对应的新自动测试（隔离副本内，工作区零改动）。

| 变异 | 注入内容（还原基线旧行为） | 跑的新测试文件 | 读数（tests/pass/fail） | **变红用例数（去重）** | 变红的用例名 |
|---|---|---|---|---|---|
| **M1** 退出码非 0 算失败 | `interruptResultIsError` 在 `isError===false` 早退**之前**加回 `meta.opsShell.exitCode` / `value.exitCode` / 正文 `[exit code: N]` 判失败 | interrupt-exit-code / lane-fail-wire / sentinel-activity / sentinel-runtime / round-control-fail-fix / interrupt | 147 / 141 / **6** | **6** | 新口径：宿主真实形状+退出码1 ⇒ 不算失败；新口径：退出码非 0 的三个来源都不再判失败；非命令工具正文 `[exit code: 1]` ⇒ 不算失败；不许误伤：goal_* 拒绝载荷顶层 exitCode；反证：退出码1连着6次第7次也不拦；接线⑥ 退出码非0不触发 toolFail |
| **M2** 只按工具名任意失败计数 | `interrupt.js` 计数不再比较归一化签名（`count = previous ? previous.count+1 : 1`） | interrupt / lane-fail-wire / interrupt-wiring / lane-fail-counter | 58 / 54 / **4** | **4** | 同一工具连续 6 次不同错 → 不拦；A→B→A→B 交替 8 次 → 不拦；⑥ 唯一计数口径（不同错断链从 1 起算）；接线③ 同上 |
| **M3** 拒绝回执计入失败 | `interrupt.js` 的 `rejected` 恒为 false（拒绝也累计、命中清零后回填） | interrupt / lane-fail-wire / round-control-fail-fix | 49 / 47 / **2** | **2** | 被拒绝/拦下的回执不算失败也不清零已有链、命中清零后不能暗中充数（interrupt）；接线⑤ 拒绝/拦截回执不喂失败计数 |
| **M4** 旧计数器/开关失效 | `judgeInterruptCall` 去掉 `cfg.toolFailEnabled` 判断（关掉开关仍然拦） | lane-fail-wire / lane-fail-counter / interrupt-wiring | 32 / 30 / **2** | **2** | 对照组②：`interrupt.toolFail.enabled=false` ⇒ 不拦（开关真的管用）；接线⑧ 旧计数器退场（开关关掉后不拦、无旧文案） |
| **M5** 空转重新按退出码/正文字样猜失败 | 把 `idleV2ErrorSignature` **整段还原成基线实现**（`/\[exit code: [1-9]\|error\|错误\|失败\|拒绝\|not allowed\|denied/i` 猜失败 + 挑行 + 截断 100） | sentinel-runtime / sentinel-activity / round-control-fail-fix / interrupt-exit-code | 112 / 108 / **4** | **4** | ② stableErrorSignature（易变内容归一）；② 前 100 字符相同后面不同必须不同签名（不截断）；② idleV2ErrorSignature 只认 isError；新口径对照：真正宿主失败仍算失败且有归一化签名 |
| **M6** 空正文产生共用签名 `e-0-0`（旧空 error 口子） | `stableErrorSignature` 空正文时也产出签名 | round-control-fail-fix / sentinel-activity / interrupt / lane-fail-wire | 73 / 71 / **2** | **2** | ① toolErrorTextOf 空正文 ⇒ 空串（绝不产生 e-0-0）；③ 空正文的宿主失败 errorSignature 与 resultFingerprint 都为空 |

**结论：6 类旧缺陷被改回后，每一类都有 ≥2 条新测试变红 —— 没有“改坏仍绿”的漏测项。**
（第一次跑 M1 时我把退出码判断加在了 `isError===false` 早退**之后**，导致变异实际未生效、测试全绿 —— 这正是“变异必须真的还原旧行为”的自检点；修正插入位置后 M1 立即变红 6 条。记录在此以免后人重复同一误操作。）

---

## 4. 「范围诚实」：我做了什么 / 没做什么

**做了**：
- 用**公开导出**（`interruptResultIsError` / `interruptResultErrorText` / `interruptResultIsRejection` / `interruptDenyText` / `resetHitInterruptCounters` / `buildToolFailInterruptRecord` / `stableErrorSignature` / `toolErrorTextOf` / `isErrorResult` / `applyToolResult` / `idleV2ErrorSignature` / `idleV2WriteLanded` / `detectIdleV2` / `buildIdleV2Rounds`）与**真实插件入口 `apply()`**（真 `tools/post-execute` → 真 `tools/pre-execute` 钩子）做黑盒；
- 独立扫描了 `src/` 30 个 js、`test/` 264 个用例文件、上述导出清单与旧字符串命中数（§1）；
- 6 类变异全部在**临时隔离副本**里做，工作区产品文件**零改动**（本文件是本任务唯一写入物）。

**没做 / 做不到（如实说明）**：
- **未做真机（真实宿主）实测**：本任务限定「不得修改工作区」「实验在临时副本」，真机对照实测由 t8/verifier-2 承担；本记录的读数**全部来自本地 Node 进程**，不是宿主真机。
- 未起真实 Cordis 宿主（缺 `@deepseek-ai/cordis`），因此 `apply()` 走的是**假 ctx**（与仓库测试同一种构造），事件钩子真实、宿主环境是桩。
- 未覆盖：子代理打断通知链路（`recordSubagentInterrupt` / `takeSubagentInterruptNotice`）的端到端行为；面板 UI 文案渲染（只做了字符串层核对 + dist 重建一致性核对）。
- 未改动、未修任何实现或测试（本任务 in-scope 只有本证据文件）。

---

## 5. 发现（无阻断；3 条非阻断残留/分歧，待队长裁决）

### 5.1 「唯一失败定义」仍有两份实现，且在**纯数字结构化载荷**上会分歧（非阻断）
- `src/index.js:interruptResultIsError`：`{error:{code:500}}` ⇒ **算失败**；
- `src/activity.js:isErrorResult`（采集层用）：同一形状 ⇒ **不算失败**（它把 number 型字段当“无信息”）。
- 实测分歧形状：`{error:{code:500}}`、`{error:{attempt:1}}`（index=true / activity=false）。
- 实际影响有限：这类形状的 `toolErrorTextOf` 取不到正文 ⇒ 签名与正文都是空 ⇒ 轮次控制按“未知”断链、层3 跳过，**不会**产生误拦；但它说明 §14「一个决定只有一条路」在这条口径上**还没收干净**（t11 的 F5 明确留作后续：`index.js` / `debts.js` 应收敛复用 `activity.isErrorResult`）。
- 建议（不在本任务改）：把两处收敛为一份导出，或在 `isErrorResult` 里明确“数字字段算有效错误载荷”。

### 5.2 第三方闸 / 用户拒绝的**纯文本**回执仍按普通失败计数（非阻断，已知残留边界）
- 实测：`{isError:true, error:{message:'update_task rejected: cannot be taken over yet'}}` ⇒ `interruptResultIsRejection` = **false** ⇒ 连错 6 次**会被拦**。
- 能识别的只有：结构化 `ApprovalError` / `APPROVAL_*` / `ABORTED*`，以及插件自己与宿主审批的固定文案名单（`src/interrupt.js` 的 `DENIAL_RECEIPT_PATTERNS` 16 条）。
- 严重度评估：**低到中**。这类拒绝本来多为“一闪而过”的状态校验（AgentTeams 的 `rejected` / `not the owner`），出现 6 次连续同错才会被拦，误伤窗口窄；但一旦命中，会以“工具连续失败”的名义停轮，说服力不足。

### 5.3 两处用户可见的旧措辞 / 旧次数（非阻断）
- `src/index.js:6189` `SUBAGENT_INTERRUPT_REASONS['tool-fail-interrupted'] = '工具连续失败'`（reviewer-1 已裁决保留为稳定类别名）。
- `src/debts.js:4187` `TOOL_FAILURE_POLICY_REASON` 中「同一工具连续失败 **3** 次的那条是异常提醒」—— 措辞旧 + 次数写成 3（现行阈值 6），该串会写进账本。
- 另：`src/debts.js:toolFailureText` 是**第三份**正文提取实现（content→meta，不读 error 载荷），与 `index.js`/`activity.js` 的 error→content→meta 不同源；只影响账本里“人话失败原因”的展示，不影响判定。

---

## 6. 验收对照

| 验收项 | 判定 | 证据 |
|---|---|---|
| 独立黑盒覆盖唯一失败定义（含空 error 口子与正文标记）、同错连续状态机全部边界、空转层3/层4与真循环对照、拒绝不计数与命中后需满 6 次、旧计数器开关退场、用户文案与产物真实一致 | **通过** | §2：70 项独立检查全部通过（唯一失败定义 28、正文取值 10、状态机 17、空转 11、产物/文案 3、口径一致性 1） |
| ≥5 类故意改坏的变异检验，逐项记录变红名称与数量 | **通过** | §3：6 类（M1–M6）全部被守，变红用例数 6/4/2/2/4/2（去重后仍 ≥2） |
| 所有实验在临时副本/独立脚本中做且不改工作区产品文件 | **通过** | §4：实验目录 `%TEMP%\dsh-verify3-lab-1` 与 `%TEMP%\dsh-verify3-mut\*`；工作区仅新增本证据文件 |
| 输出中文证据记录与任务摘要；发现如实列出 | **通过** | 本文件 + 任务摘要（通过；3 条非阻断残留/分歧） |

---

## 附：本次用到的临时物（结束时可清理）

- `%TEMP%\dsh-verify3-lab-1\` —— 工作区副本 + `bb.mjs`（72 项黑盒）+ `bb-out.txt`（完整读数）+ `scan.mjs`（扫描）+ `mutate.mjs`（变异驱动）+ `mutation-report.json`
- `%TEMP%\dsh-verify3-mut\M1..M6\` —— 6 个变异隔离副本
