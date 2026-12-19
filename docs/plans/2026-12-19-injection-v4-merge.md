# 2026-12-19 注入整改 v4 ·「轮次控制 · 软提示」合流契约（t1 初稿 + 用户最新变更）

> ## ⚠ 用户最新变更（2026-12-19 20:42，优先于本文件其余内容）
>
> 用户看完旧 shortfall 的 118 字原文后明确：“这个整个去掉吧！实际情况是几乎都是不准的，不准的东西不留了”。**旧 shortfall（「轮次控制 · 软提示」/ 用户驳回/自我验收/交付没达到预期）整条删除，不再保留、不再合流。**
>
> 以下初稿中凡涉及 shortfall 保留、合并、`soft.shortfall`、对应文案/设置行/测试的内容全部作废，按此覆盖：
> - 删除 `src/shortfall.js`（整文件）与 `src/round-control-soft.js` 的 `shortfallSoftText`/`selfAcceptSoftText`；删除 `src/index.js` 中所有 shortfall import/接线/模型判定/去重/`shortfall-seen.json`/Config `shortfall` 段及 v2 `soft.shortfall`。
> - 「只提醒（不拦）」只有 **4 行**：工具连续报同一个错(soft.toolFail)、循环检测(soft.loop)、文本重复提醒(soft.textRepeat)、空转提醒(soft.idle)。不再有「交付没达到预期提醒」行，不再有 `soft.shortfall`。
> - v2 配置唯一形状：`{version:2, soft:{toolFail,loop,textRepeat,idle}, hard:{textRepeat}}`；旧 `shortfall.threshold` 丢弃。
> - `round-control` 仍是新四条软提醒的内部审计 class（toolFail/loop/idle/文本重复提前+截断后）；文案只有 §3 中 toolFail、loop、idle、textRepeat 两句 5 个工厂有效，shortfall/selfAccept 两节作废。
> - 旧 shortfall 相关测试全部删除/改写为“不复活”断言，不得保留或 make-green 假保留。
> - 其余保留：旧 stuck 硬指令删除、toolFail/loop 只提醒不拦截、idle 只提醒一次、textRepeat 是唯一硬拦截、6 个事件类开关、写锁残项清理、问题 14 的「等你拍板」提示退场留停等机制。
>
> 以下为 t1 初稿原文（历史/实现细节仍可参考，但 shortfall 相关以本框为准）。

- 状态：定稿（只读审计 + 契约；本文件不改任何 `src/**`、`test/**`、`dist/**`）。
- 审计对象：新工作树 `dsh-injection-soft-v4-20261219`（HEAD `81686dd`，基于 `origin/master`）与只读审计文件 `C:\Users\Administrator\.dsh\storages\dsh-goal-contract\injections.jsonl`。
- 一句话结论：**旧 `round-control` 里只有「stuck 卡住强制指令」该退场；`shortfall`（用户驳回 / 自我验收未通过）是活的、必须保留，并把它与新软提醒合并成唯一的「轮次控制 · 软提示」家族**——同一个头 `【轮次控制 · 软提示】`、同一个审计 class `round-control`、同一张设置卡「轮次控制」里的「只提醒（不拦）」一组，每个触发器只有**一个**开关。

---

## 1. 审计读数（真实数字，不是估计）

### 1.1 `injections.jsonl` 总量与分类

文件 109,092 字节，557 行全部可解析（0 行坏数据），共 11 个 class：

| class | 行数 | 与本契约的关系 |
|---|---:|---|
| recall | 192 | 保留（六类事件开关之一） |
| detector-notice | 73 | **要清理**：全是新检测器 `kind=idle`（空转）的提醒；v4 后空转软提醒改走 `round-control` |
| round-control | **69** | **本次合流核心**：39 + 10 软提示（活）+ 20 old stuck（要删） |
| unhandled-message | 62 | v4 后不再注入（消息未处理提醒退场） |
| goal-create-reminder / closing-list / subagent-interrupt / milestone-reminder | 35 / 27 / 12 / 12 | 保留 |
| pending-question | 30 | v4 后不再注入（被 v4 列为旧注入） |
| session-status-line | 24 | v4 后不再注入 |
| idle-guard | **21** | 全是「等你拍板」的 28 字暂停提示（见 §1.3） |

> 注：`task-notice` 在本机审计里 0 行（写锁释放通知从未真正触发过），本轮随旧写锁残项一并清掉。

### 1.2 旧 `round-control` 的 69 行拆解（实测）

| 来源 | 行数 | 审计 `chars` | 不同会话数 | 时间范围（UTC） | 判定 |
|---|---:|---|---:|---|---|
| 软提示 · 抽取模型判定没达到预期 | **39** | 全部 118 | 15 | 2026-12-12 07:41:29 → 2026-12-19 11:01:50 | **活的，保留** |
| 软提示 · 词表那一侧 | **10** | 全部 118 | 7 | 2026-12-12 08:17:16 → 2026-12-19 09:25:38 | **活的，保留** |
| old stuck「轮次控制触发（安全模块）」 | **20** | 307/315/325/326/390/391/397/409 不等 | 17 | 2026-12-12 02:11:39 → 2026-12-18 05:21:24 | **要删除**（与 toolFail/loop 重叠，见 §2.3） |

- 49 条软提示全是 **118 字**：把 `src/shortfall.js` 的 `shortfallNoticeText(3, 3)` 直接 import 出来量，长度正好 118（`【轮次控制 · 软提示】\n这件事累计已经没干好 3 次（阈值 3 次）。\n这是提醒，不是拦截……` 旧长文）。⇒ 这 49 条就是旧 `round-control` 里的 shortfall 阈值提醒，不是 stuck、也不是空转。
- 20 条 stuck 长度 307–409 字，与 `stuck.js` 的 `stuckInstruction(...)`（带「立刻停下 / 去查资料 / 汇报 / 写账本」强制指令）一致；它们的 `reason` 是「轮次控制触发（事件触发 · 安全模块）」，由 `src/index.js` pre-step 里 `detectStuck → stuckInstruction → className='round-control'` 注入（现约 12955–13001、13181–13187 行）。
- 结论：本机从未出现「stuck 与 shortfall 同时注入」的重复，但它们**共用同一个审计 class / 同一个前缀 / 同一个设置开关**，模型无法从头上区分「这是旧卡住强制指令」还是「这是用户驳回软提示」。这正是不该继续共存的理由。

### 1.3 `idle-guard` 的 21 行 = 「等你拍板」暂停提示（v3 已确认清提示、留停等）

21 行全部：`class=idle-guard`、`reason=等人类拍板（安全模块 · 事件触发）`、`chars=28`、`injected=true`，4 个会话，2026-12-16 15:51:17Z → 2026-12-18 12:37:49Z。

- 28 字正好等于 `WAITING_HUMAN_STOP_MESSAGE = '二审说这条得你来定，目标已经停在这里等你拍板，不再空跑。'`（实测长度 28）。
- 产出点：`src/index.js` `agent/turn-stopping` 的「等你拍板」分支（现约 15131–15172）判断 `waitingHumanOf(history).waiting` → `disarmNativeGoal(...)` + `idleNoticePending.set(sessionId, WAITING_HUMAN_STOP_MESSAGE)`；下一轮 pre-step（现约 12247–12273）`takeIdleNotice` → `injectWithAudit({ className: 'idle-guard', ... })`。**与空转判定无关**。
- 处理：**停等机制（`waitingHumanOf` → `disarmNativeGoal` 停原生目标 + `idle-audit.jsonl` 留痕）照旧保留**；只删 `idleNoticePending.set(... WAITING_HUMAN_STOP_MESSAGE)` 与 pre-step 的 `idle-guard` 注入块（连带 `WAITING_HUMAN_STOP_MESSAGE` 常量、`takeIdleNotice`、`canInjectWaitingNotice`/`INJECT_SOURCE_WAITING_HUMAN` 若无他用一并收）。`idle-guard` 不再是任何注入的 class。

### 1.4 `detector-notice` 的 73 行全是空转（新检测器）

- 73 行全部 `reason=新检测器命中（kind=idle，事件触发）`。`chars` 分布：**36×6**（= `IDLE_STOP_MESSAGE` 长度 36：空转停轮后的「先暂停目标」句）、**66×44**（= `idleHintText(1)`/`(3)`：`【空转提醒】…`/`【空转升级】…`）、**77×19**（= `idleHintText(2)`：`【空转提醒·第二次】…`）、176×4（历史版本文案）。
- 真实触发链：`agent/turn-stopping`（index 15096）→ `runSentinelTurnEnd`（7792）→ `runtime.onTurnEnd`（7824）→ `detectIdleV2`（`idle-v2.js` 595；层1 等待 / 层2 终态豁免，层4 多窗口燃烧率 + 迟滞才判 `idle`）→ `decideIdleAction`（`idle-guard.js` 485；hint/escalate/stop）→ 写入 `sentinelNoticePending`（7841）→ 下一轮 pre-step（12382–12419）经 `injectionClassOfDetectKind('idle') → 'detector-notice'` 注入。stop 分支走 `handleSentinelIdleStop`（7720）：disarm + 写 `idle-interrupted` 异常账本 + 下发 `IDLE_STOP_MESSAGE`。
- 结论：**空转今天并不在 `round-control` 名下，也没有任何 shortfall 重叠**；v4 把空转改成「只提醒、不拦、一次连续空转只提醒一次」后，它自然并入 `round-control` 软提醒家族（class 从 `detector-notice` 迁到 `round-control`）。

### 1.5 `toolFail` / `loop` / `textRepeat` 的真实触发点

| 检测器 | 记录点 | 判定/动作点 | 现状动作 | 本机阈值 |
|---|---|---|---|---|
| toolFail（工具连续报同一个错） | `tools/post-execute`（index 14381–14383）`recordInterruptCall`（10470–10489）喂两个 tracker | `tools/pre-execute`（13790 起）`judgeInterruptCall`（10502–10520）：只读工具名单 `READONLY_TOOL_NAME_SET` 排除 | 命中 ⇒ 只清 `fail` 计数（13915）→ `noteInterruptAnomaly` 写 `tool-fail-interrupted` 异常账本（10543）→ `stopTurnOnInterrupt` 调 `agent.cancel({kind:'hook', reason:'goal-contract/forced-interrupt-toolFail'}, {keepInbox:true})`（10643）→ `return {kind:'deny', reason: interruptDenyText(verdict)}`（17025） | 6（`stuck-config.json`） |
| loop（循环检测） | 同上（同一 tracker 实例的 loop 判定） | 同上 `judgeInterruptCall`；**不受只读白名单限制** | 同上：只清 `loop`（13915）→ `loop-interrupted` 异常账本 → `agent.cancel` 停轮 → deny `interruptDenyText`（`【轮次控制 · 已拦截这一步】`） | 5 |
| textRepeat（文本重复） | `llm/stream`（14976 注册 `createStreamBreaker`）：按 delta / 周期块计数（`src/stream-breaker.js`） | 到上限 `max` 时 `onBreak`（stream-breaker 472；handler index 14904） | **硬截断**：吐终止 chunk 正常收尾（不是 `cancel`）→ `noteTextRepeatAnomaly` 写 `text-repeat-interrupted` 账本 + `pendingTextRepeatNotes` 下一轮 pre-step 注入（class `repeat-correction`，文案头 `【轮次控制】…已在输出流里截断`） | 50 |
| textRepeat 提前软提醒 | 同上；`soft = max(1, limit − 5)`（`SOFT_WARN_LEAD=5`） | `onSoftWarn`（stream-breaker 445；handler index 14945） | 不截断；`pendingTextRepeatWarnings` 下一轮 pre-step 注入（class `repeat-soft`，头 `【轮次控制·预警】…`，`buildTextRepeatSoftWarningNote` 5776）+ `text-repeat-warning` 账本 | 50 ⇒ 45 次预警 |
| textRepeat 旧副路（要清） | `session/event` assistant/message（15046）→ `interruptOnTextRepeat`（14642） | `detectTextRepeat`（`interrupt.js` 432） | 自 2026-11-27 起**不再 cancel**，只往会话 append 一条 `【轮次控制 · 已停止本轮】` 说明（14666–14694），由流内截断兜底；与 `llm/stream` 是两套判据 | — |

- 阈值来源：`tools/post-execute` 每次都把 entry 喂 `trackers.fail.record(entry)` 与 `trackers.loop.record(entry)`；`interruptTrackerOf`（9412–9426）按配置签名重建 tracker。`DEFAULT_TOOL_FAIL_MAX=6`、`DEFAULT_LOOP_MAX=3`（`interrupt.js` 31/34）；本机 `stuck-config.json` 存的是 **toolFail 6 / loop 5 / textRepeat 50 / shortfall 3 / enabled true**。
- `interruptDenyText` 与 `stopTurnOnInterrupt` 是 toolFail/loop 的「硬拦 + 停轮」路径，**与 stuck 是两套独立实现、却在语义上完全重叠**（都是「同一工具同一个错反复发生就按强制动作处理」）：old stuck 用 `stuckRecords/stuckFingerprint/detectStuck`（pre-step 判，发 `【轮次控制】同一个问题已经连续 N 轮没有进展…立刻停下…` 指令 + `loose-end` 欠账），toolFail/loop 用 `createInterruptTracker`（post-execute 记，pre-execute 拒 + cancel）。同一份工具失败数据被记了两遍、按两套阈值判两遍，这是**真正的重复**。
- `LEGACY_SIGNATURE_JUDGE = false`（index 13014）之后的 `detectRepetition` 分支已死；`detectRepetition`（stuck.js 466）只剩测试引用。`detectStuck/stuckFingerprint/stuckInstruction`（stuck.js）与 `DEFAULT_STUCK_CONFIG.threshold/action/sameTurnMax/sameTurnAction` 只服务 old stuck 强制指令路径。
- 本机额外事实：状态目录**没有** `injection-toggles.json`（所有按类开关都是默认开）；`idle-rhythm.json` 为 `{rhythm:'r4-hint2-stop6', enabled:true}`；`stuck-config.json` 即上列值（旁边 `stuck-config.json.restored` 是旧备份，不被读取）。

### 1.6 shortfall 是活的，触发源与「空转」无关

- pre-step 每轮调用（index 12535–12559）：① `injectShortfallModelReminder`（3096–3112）先消费**上一轮**抽取模型判定；② `scheduleShortfallModelJudge`（2994–3038）把待判队列异步交给抽取模型（fire-and-forget，绝不 await）；③ `injectShortfallReminder`（2742–2765）走词表快速路径 + 自我验收标记路径。三处都经 `injectWithAudit`，审计统一 `className: 'round-control'`，reason 分别「抽取模型判定没达到预期」/「词表那一侧」。
- 计数来源（`createShortfallWiring` 2260 起，`step` 2382–2498）：
  - A. 最后一条 assistant 消息含 `自我验收未通过`（协议标记，`SELF_ACCEPT_FAIL_MARKER`）→ 计数 +1；同一条只记一次；当场可发 `selfAcceptReminderText(detail)`（index 2134–2143，头 `【轮次控制 · 软提示 · 提醒】`）。
  - B. 用户原话命中 explicit 词表（`judgeUserReject`）→ 计数 +1；同轮同句只记一次；vague/none 以及最新 assistant 正文入待判队列交抽取模型。
  - C. 累计达阈值 `shortfall.threshold`（默认 3）→ `shortfallNoticeText(count, threshold)`（shortfall.js 418–426）→ 计数归零。`selfAccept` 即时提醒与阈值提醒同轮最多一条，**阈值优先**（2486）。
- 与空转：零共享代码、零共享数据源、零共享触发时机（shortfall 在 `agent/pre-step`，空转在 `agent/turn-stopping → pre-step`）。**重叠只在名字/开关/文案层**，不在判定层——所以「合并」是合并家族、文案、class、设置，不是合并检测器。

---

## 2. 最终合并判定（contract）

### 2.1 保留 shortfall 检测（不改判定内核的输入/计数语义）

- 49 条真实记录（39 抽取模型 + 10 词表）证明它在生产里持续命中，是唯一能识别「用户/模型自己反复承认这活没干好」的机制；删掉它等于静默丢掉 49 条 + 未来的所有驳回提醒。
- 保留：协议标记 `自我验收未通过` / `用户验收未通过` 逐字不动；`judgeSelfAcceptFail`、`judgeUserReject`（含 explicit/vague 两档、英文词边界、排除表）、`createShortfallCounter`、`createShortfallWiring`、`scheduleShortfallModelJudge/consumeShortfallModelVerdicts`、`shortfall-seen.json` 去重、阈值 3（可调）。
- 改动只有三处：① 文案换成 §3 的短模板；② 归属「只提醒（不拦）」组，开关从旧按类开关改成 `soft.shortfall.enabled` + `soft.shortfall.max`；③ 模型可读的审计 class 保持 `round-control`（不再有第二个用户可见的「轮次控制提醒」开关）。
- 死代码备注：`selfAcceptConfirmText` / `userRejectConfirmText`（shortfall.js 373/392）在全仓生产代码里**零调用**（只有定义与测试引用）→ 可删（与 t6 同步）；不属必需保留。

### 2.2 删掉 old stuck 强制指令整路（与 toolFail/loop 的重复）

- 删除生产路径：`detectStuck` / `stuckFingerprint` / `stuckInstruction` / `DEFAULT_STUCK_*` 旧字段 / pre-step 的 `detectStuck` 块（12956–13001）/ `stuckFiredIn` / `stuckRecords` / 该路写出的 `loose-end` 欠账 / `LEGACY_SIGNATURE_JUDGE=false` 与 `detectRepetition` 调用死分支 / `卡住提醒` 那条 `round-control` 注入（13181–13187）。
- 理由：与 toolFail/loop 两套判据读同一份工具失败、语义重叠；且 old stuck 的文案是「**按当前配置：立刻停下 / 必须查 3 份资料 / 必须用 goal_note 记结论**」——v4 明确工具同错、循环检测只提醒不拦截，这类强制指令必须连根删，不能只改 class。
- 涉及常量/导出只保留仍被别处使用的；`stuck.js` 最终只剩纯函数（若某函数确认零生产引用也零必要测试，可一并删，t3 在 output 列明保留理由）。

### 2.3 toolFail / loop：保留检测，改为「真实执行后达阈值 → 下一轮只提醒一次」

- 删除 `tools/pre-execute` 里的 `judgeInterruptCall → stopTurnOnInterrupt → deny interruptDenyText` 整段（含 `noteInterruptAnomaly` 写「被拦截」账本、`resetHitInterruptCounters` 的 pre-execute 清零调用、`interruptDenyText`、`stopTurnOnInterrupt`）。
- 新判定点：`tools/post-execute` 的真实结果已经喂进 `record(entry)` 之后，由 tracker 在**本次真实执行使计数首次达到阈值**时返回一个提醒事件；同一调用至多一条。
- 隔离：toolFail 与 loop 各自独立计数/阈值；只有真正命中的那个检测器清零自己的链/窗口（重新累计），另一检测器不受影响；**同一次调用两者同时达阈值时只发一条，优先级 toolFail > loop，并同时消费两者本次已达阈值的状态**（否则下一次会立刻补发 loop，同一现场连喊两句）。
- 只读工具：toolFail 仍排除 `READONLY_TOOL_NAME_SET`（计数照记、不据此提醒）；loop 不排除。被拒绝/拦下的调用（`rejected:true`）仍不算失败、不动 fail 链；loop history 保持现行「所有调用都登记」的口径（用户审批拒绝 ≠ 重复调用）。`errorText` 空 / 未知 ⇒ fail 旧链断开、不累计（现行口径不变）。
- 事件模型（接口契约，t3 实现、t4 消费）：`record(entry)` 返回 `null` 或 `{ kind:'toolFail'|'loop', count:number, threshold:number }`；不抛错；命中后内部已重置对应计数。`judge` 不再被生产调用（t3 可删；如需保留只能作纯测试工具，不得出现在 index 调用链）。
- 阈值：沿用 `soft.toolFail.max`（默认 6，区间 3–10）与 `soft.loop.max`（默认 3，区间 1–6；本机已存 5 必须保留）。只读工具与 `cua_run_code` 内部子调用：只统计宿主 `tools/post-execute` 递进来的顶层调用；若发现 `cua_run_code` 内部子工具（至少 `cua.scroll`）也以独立名字进入该钩子，t4 在 record 前排除这些内部名，并在 output 写明实测证据。
- 提醒落地时机：`record` 产生事件后先存进「待发」表（每会话独立）；在**下一个** `agent/pre-step` 经 `injectWithAudit` 以 `class='round-control'` 注入最新一条（若同一步 toolFail 与 loop 都有待发，按优先级只发一条并清两条待发，避免同头两句）。不占 `sentinelStepInjection` 的步级唯一名额（软提示不是「每步只一条」那套短唤起）。
- 用户可见痕迹：**不再**为 toolFail/loop 写 `tool-fail-interrupted` / `loop-interrupted` 异常账本（那些文案说「被拦截」，v4 不再发生）；旧账本记录是历史只读数据，不重写。模型侧唯一可见就是 §3 的软提示。

### 2.4 空转（idle）：保留检测（只留层4 多窗口燃烧率），只提醒一次，不拦不停

- 保留 `detectIdleV2` 的层1 等待（宿主 running 子代数 > 0）/ 层2 终态豁免 / 层4 多窗口 + 迟滞判定。
- 删除：`decideIdleAction` 的 hint/escalate/stop 三档输出、`idleHintText` 旧三句、`IDLE_RHYTHM_PROFILES`/`idle-rhythm.json`/`idleEnabled` 独立开关、`handleSentinelIdleStop`（disarm + `idle-interrupted` 异常账本 + 下发 `IDLE_STOP_MESSAGE`）、`idleV2HintText`/`decideIdleV2Action` 旧策略（如确认无生产引用整段删）、`IDLE_STOP_MESSAGE`、`takeIdleNotice`、`WAITING_HUMAN_STOP_MESSAGE`。
- 新口径：`detect-runtime` 在「连续 idle 段」**第一次**判 `idle` 时产出一条提醒信号（§3 空转软文案）；同一连续段后续再判 idle 不再产出；一旦判 `not-idle`/等待/终态（连续段中断）立即复位，下次新 idle 段重新一次。等待态/终态仍不提醒、不拦截。
- 开关：`soft.idle.enabled`（只决定模型上下文注不注入，检测照跑）。旧的 `idle-rhythm.json` 不再读/写；`GET /api/dsh-goal-contract/idle-rhythm` 路由删除。
- 「等你拍板」（§1.3）不是空转：停等机制保留，只删提示注入与 `idle-guard` class。
- 模型侧注入：`class='round-control'`，不再用 `detector-notice`；`unhandled-message`（kind=message 的旧提醒）按 v4 不再注入，`detector-notice`/`unhandled-message` 类整体退场。

### 2.5 textRepeat：唯一硬拦截保留；提前/事后两句并入同一类软提醒

- **硬截断不动**：`stream-breaker` 在 `llm/stream` 内按上限产出终止 chunk（`finish stop`，正常收尾），不改成 `cancel`；`onBreak` 仍写 `text-repeat-interrupted` 异常账本（用户可见红条数据源）；阈值档位 15/30/50/75/100 保留，本机 50 保留。`hard.textRepeat.enabled` 默认 true；关闭⇒ `max=Infinity`、无截断、无预警。
- 软提醒（提前）：`onSoftWarn` 的触发沿用 `soft=max(1,limit−5)`；文案改 §3；注入 class 从 `repeat-soft` 改为 `round-control`；是否生效还要看 `soft.textRepeat.enabled`（默认 true）：关 ⇒ 不写 `pendingTextRepeatWarnings`、不写 `text-repeat-warning` 账本（旧账本的「已提醒模型收住」不能是假话）、不注入。检测/硬截断不受 `soft.textRepeat.enabled` 影响。
- 截断后说明（事后）：`onBreak` 仍写 `pendingTextRepeatNotes`（此处不因软开关关闭而丢——它是解释「为什么停了」的事实；`soft.textRepeat.enabled=false` 时同样不注入模型、只保留用户侧账本与硬截断本身）。文案改 §3，注入 class 从 `repeat-correction` 改为 `round-control`。
- `soft.textRepeat.enabled` 的依赖关系写明：它只是硬文本重复检测器的模型侧提醒开关；硬开关关掉时检测器不跑，软提醒自然也无从产生。设置卡上两行都保留、各自独立框，但说明要写清这层关系（见 §5）。
- 清理：删除 `interruptOnTextRepeat`（session/event 副路，只写不实的「已停止本轮」说明）与 `interrupt.js` 的旧 `detectTextRepeat`（若无其他调用）；`repeat-correction`、`repeat-soft` 两个 class 彻底退场。

---

## 3. 软文案定稿（唯一出处：`src/round-control-soft.js`，t3 建、t4 用）

所有模型侧软提示（toolFail/loop/idle/shortfall/textRepeat 提前与事后）统一：
- 头固定 `【轮次控制 · 软提示】`，正文一行（或至多一个头 + 一段话），不出现「已拦截 / 已被停 / 强制打断 / 立刻停下」等假话（只有文本重复**事后**那句可以写「已被截断，这一轮已停下」，因为它真的发生了）。
- 不再出现旧头：`【轮次控制 · 软提示 · 提醒】`、`【轮次控制】`、`【轮次控制·预警】`、`【轮次控制 · 已拦截这一步】`、`【轮次控制 · 已停止本轮】`、`【空转提醒】/【空转提醒·第二次】/【空转升级】`。
- 审计 class 一律 `round-control`。

模块导出契约（t3 实现，名字/签名固定，t4 按此 import）：

| 导出 | 用途 |
|---|---|
| `ROUND_CONTROL_SOFT_CLASS = 'round-control'` | 审计/注入 class |
| `ROUND_CONTROL_SOFT_HEADER = '【轮次控制 · 软提示】'` | 统一头 |
| `toolFailSoftText({ toolName, count })` | toolFail 阈值提醒 |
| `loopSoftText({ toolName, count })` | loop 阈值提醒 |
| `idleSoftText()` | 空转首次提醒（无参数） |
| `textRepeatWarningSoftText({ count, limit })` | 文本重复提前预警 |
| `textRepeatBrokenSoftText({ count, unit })` | 文本重复截断后说明 |
| `shortfallSoftText({ count })` | shortfall 阈值提醒（自验收/驳回/模型判定共用） |
| `selfAcceptSoftText(detail)` | shortfall 自我验收即时提醒 |

定稿文案（逐字）：

1. **toolFail** `toolFailSoftText`（v4 原文，逐字）：
   `【轮次控制 · 软提示】工具「{工具名}」已连续 {次数} 次报同一个错。请自行判断是否异常；若确实有问题，建议转换思路，不要原样反复尝试。`
2. **loop** `loopSoftText`（v4 原文，逐字；参数名已按 v4 带回工具名）：
   `【轮次控制 · 软提示】检测到工具「{工具名}」最近 {次数} 次调用结果相同（或 A→B 来回摆）。请自行判断是否在原地打转；若确实如此，建议转换思路，不要原样反复尝试。`
3. **idle** `idleSoftText`（v4 原文，逐字）：
   `【轮次控制 · 软提示】检测到最近几轮没有新的进展。请自行判断是否在空转；若确实如此，建议转换思路，不要原样反复尝试。`
4. **shortfall 阈值** `shortfallSoftText`（用户/队长定稿模板，逐字）：
   `【轮次控制 · 软提示】最近已有 {次数} 次交付没达到预期（用户驳回或自我验收未通过）。请自行判断问题出在哪；若确实如此，建议调整做法，不要换个说法重复提交。`
   - `src/shortfall.js` 的 `shortfallNoticeText(count, threshold)` 保留原名/签名作薄包装（忽略 threshold），内部返回 `shortfallSoftText({ count })`，不再保留旧 118 长文。
5. **shortfall 自我验收即时** `selfAcceptSoftText(detail)`：
   - detail 为空：`【轮次控制 · 软提示】你上一轮自己标记了「自我验收未通过」。请自行判断问题出在哪；若确实如此，建议调整做法，不要换个说法重复提交。`
   - detail 非空：`【轮次控制 · 软提示】你上一轮自己标记了「自我验收未通过」（你自己的说明：{detail}）。请自行判断问题出在哪；若确实如此，建议调整做法，不要换个说法重复提交。`
   - `selfAcceptReminderText(detail)`（index.js 导出）保留为薄包装调用它（或 t4 直接调用 `selfAcceptSoftText`）；旧头 `【轮次控制 · 软提示 · 提醒】` 删除。标记词 `自我验收未通过` 必须逐字保留（它是判定协议的一部分；注入文本 role 不是 assistant，不会被 `judgeSelfAcceptFail` 误计）。
6. **textRepeat 提前预警** `textRepeatWarningSoftText`（v4 原文，逐字）：
   `【轮次控制 · 软提示】刚才那段输出已连续重复 {次数} 次（上限 {上限} 次）。请自行判断是否在重复；若确实如此，建议换个说法，不要原样再贴一遍。`
   - 括号内只写次数与上限；不得出现「已截断 / 已打断」。`limit` 不可得时整段括号省略。
7. **textRepeat 截断后** `textRepeatBrokenSoftText`（v4 原文，逐字）：
   `【轮次控制 · 软提示】刚才那段输出因连续重复 {次数} 次已被截断。请回到原任务，换个说法继续，不要原样反复尝试。`
   - `unit` 不写进文案（避免把重复片段又贴一遍）；签名保留 `{ count, unit }`，unit 可忽略。

> 说明：§3 中 toolFail、loop、textRepeat 提前/截断后四句以用户已拍板的 v4 原文为准（2026-12-19 20:31 队长修订）；空转句、shortfall 阈值句与自我验收即时句也已对齐，执行者不得再自行改措辞。

审计 `reason` 约定（`injectWithAudit` 的 `reason` 字段，便于审计按触发源统计）：
- toolFail：`轮次控制 · 软提示（工具连续同错，事件触发）`
- loop：`轮次控制 · 软提示（循环检测，事件触发）`
- idle：`轮次控制 · 软提示（空转，事件触发）`
- textRepeat 提前：`轮次控制 · 软提示（文本重复预警，事件触发）`
- textRepeat 事后：`轮次控制 · 软提示（文本重复已截断，事件触发）`
- shortfall 词表：保持 `轮次控制 · 软提示（词表那一侧，事件触发）`
- shortfall 模型：保持 `轮次控制 · 软提示（抽取模型判定没达到预期，事件触发）`

---

## 4. 注入守卫与 class / 开关模型

### 4.1 `injectWithAudit` 的单一规则

- 用户可开的按类开关只剩 **6 个事件类**（留在 `injection-toggles.json`，客户端/服务端逐字一致）：
  `subagent-interrupt`、`recall`、`closing-list`、`milestone-reminder`、`goal-create-reminder`、`goal-ask-followup`。
- `round-control` **不再是按类开关**：它从 `INJECTION_TOGGLE_CLASSES` / `INJECTION_TOGGLE_KEYS` 退出，也不再出现在设置页「安全提醒」卡。它是**内部审计 class**：`injectWithAudit` 对 `round-control` 不做 toggle 查询（定义 `INJECTION_INTERNAL_CLASSES = ['round-control']`，命中时 `enabled=true`），是否调用由各触发器的 `soft.*.enabled` 在调用方决定（关 ⇒ 不调用、不注入、不写该行审计）。
- 后果：旧 `injection-toggles.json` 里若有 `round-control: false` 之类的残值，**一律忽略**，不会压住新软提示（本机没有该文件，不受影响）；下次保存时 `writeInjectionTogglesFile` 只写 6 个合法键。
- 退休 class（生产不再产出）：`repeat-correction`、`repeat-soft`、`idle-guard`、`detector-notice`、`unhandled-message`、`session-status-line`、`pending-question`、`task-notice`。历史审计行只读保留，不改写。
- `injectionClassOfDetectKind` 不再需要（message/idle 都不再走这个分类）→ 删或改到无引用；`safety` 卡（idle-guard / round-control 两行）整张删。

### 4.2 软提醒的唯一开关 = 「轮次控制」卡的每一行

| 触发器 | 唯一开关字段 | 阈值字段 | 说明 |
|---|---|---|---|
| toolFail 只提醒 | `soft.toolFail.enabled` | `soft.toolFail.max`（3–10，默认 6） | 关掉只是不发提醒；计数/tracker 照跑 |
| loop 只提醒 | `soft.loop.enabled` | `soft.loop.max`（1–6，默认 3） | 同上；本机保留 5 |
| textRepeat 提前提醒 | `soft.textRepeat.enabled` | 无（跟随硬阈值 − 5） | 关掉只是不预警（也不写预警账本）；硬截断不受影响 |
| idle 只提醒 | `soft.idle.enabled` | 无 | 关掉只是不注入；判定照跑；不再有节奏档 |
| 交付没达到预期提醒（shortfall） | `soft.shortfall.enabled` | `soft.shortfall.max`（1–5，默认 3） | 关掉只是不注入阈值/即时提醒；计数与抽取模型调用照旧（沿用旧按类开关「只影响提醒」口径） |
| 文本重复硬截断 | `hard.textRepeat.enabled` | `hard.textRepeat.max`（15/30/50/75/100，默认 30） | 唯一会停的项；关掉=不截断、不预警 |

- 不再存在的开关：旧总闸 `enabled`（卡头 `turnEnabled`）、旧 zone 总闸 `interruptEnabled`、`idle-rhythm.json` 的 `enabled`/节奏档位、`injection-toggles.json` 的 `round-control`/`idle-guard`/`repeat-soft`/`repeat-correction`/`detector-notice`/`unhandled-message`/`session-status-line`/`pending-question`/`task-notice`。
- 关闭时是否写 `injected:false` 审计行：不写（开关关 = 该触发器不产事件）。

### 4.3 唯一配置真相（文件 / 字段 / 优先级）

- **唯一可写真相**：`<stateDir>/stuck-config.json`（文件名保留历史名，避免迁移用户已存值；内容升为 `version:2` 的「轮次控制」配置）：

```json
{
  "version": 2,
  "soft": {
    "toolFail":   { "enabled": true, "max": 6 },
    "loop":       { "enabled": true, "max": 5 },
    "textRepeat": { "enabled": true },
    "idle":       { "enabled": true },
    "shortfall":  { "enabled": true, "max": 3 }
  },
  "hard": {
    "textRepeat": { "enabled": true, "max": 50 }
  }
}
```

- 优先级：面板落盘 `stuck-config.json` → 宿主配置 `Config.roundControl`（同形，默认值如下，全部 `.volatile()`）→ 内置默认。`Config` 里旧的 `stuck` / `shortfall` / `idle` 三个键删除（宿主会剥掉旧键，不报错）；不再用 `idle.stop`。
- 默认值：`soft.toolFail {true,6}`、`soft.loop {true,3}`、`soft.textRepeat {true}`、`soft.idle {true}`、`soft.shortfall {true,3}`、`hard.textRepeat {true,30}`。取值范围：toolFail.max 3–10；loop.max 1–6；shortfall.max 1–5；hard.textRepeat.max 1–100 的整数（界面只给 15/30/50/75/100 五档）。非法值整次写入拒绝（返回 `null`/400），不要静默夹取。
- 读迁移（`readStuckOverride`/归一化函数里做一次，纯函数 `migrateLegacyStuckConfig(raw)` 最好放在 index 或 `round-control-soft.js` 之外的纯模块由 t4 决定）：

| 旧位置 | 新位置 | 本机实际值 |
|---|---|---|
| `interrupt.toolFail.{enabled,max}` | `soft.toolFail.{enabled,max}` | true / 6 |
| `interrupt.loop.{enabled,max}` | `soft.loop.{enabled,max}` | true / 5 |
| `interrupt.textRepeat.{enabled,max}` | `hard.textRepeat.{enabled,max}`（`soft.textRepeat.enabled` 新字段默认 true） | true / 50 |
| `shortfall.threshold`（文件内）或宿主 `shortfall.threshold` | `soft.shortfall.max`（`soft.shortfall.enabled` 默认 true） | 3 |
| 无（新增） | `soft.idle.enabled` ← 旧 `idle-rhythm.json` 的 `enabled`（boolean 才采用，否则 true） | 旧文件 enabled=true |
| `enabled`（旧总闸）、`threshold`、`action`、`sameTurnMax`、`sameTurnAction` | 丢弃，不再读 | — |

- 旧 `idle-rhythm.json`：停止读写，留在磁盘不碍事。
- `injection-toggles.json`：只认 6 个事件类键（读时只取合法键；写在保存时只落合法键）；不承载轮次控制任何开关。
- `shortfall-seen.json`：保持现状（去重原话，3.8MB 本机文件），不动。

### 4.4 GET / POST 接口（t4↔t5 契约）

- 面板读：沿用状态载荷 `state.stuck`，形状 = 上面的 v2 对象（`{version, soft:{...}, hard:{textRepeat:{...}}}`）。不再有 `stuck.shortfallThreshold`、`stuck.enabled`、`stuck.interrupt`、独立 `idleRhythm` 字段。`GET /api/dsh-goal-contract/idle-rhythm` 删除。
- 面板写：`POST /api/dsh-goal-contract/stuck-config`（`STUCK_CONFIG_ROUTE_PATH` 不变），请求体是 v2 的**部分补丁**：

```json
{ "soft": { "toolFail": { "enabled": true, "max": 6 }, "shortfall": { "enabled": true, "max": 3 } },
  "hard": { "textRepeat": { "enabled": true, "max": 50 } } }
```

  省略的字段沿用现值；`version` 由服务端写 2。响应 `{ok:true, stuck:<完整 v2>, ...}`；非法值 400 `stuck-config-rejected`；写盘失败 500。
- `updateStuckConfig(patch)`（index.js）：接受上述 patch 形状，合并→校验→`writeStuckOverride` 落盘→换内存→`shortfallWiring.setThreshold(patch 生效后的 soft.shortfall.max)`；返回完整 v2 或 `null`。旧的 `shortfallThreshold`/`interrupt` 入参形状一并删除，不做双读。

---

## 5. 设置页映射（客户端 `src/client.js`）

一张卡 `data-role='stuck-card'`，标题「轮次控制」，**卡头右侧不再有复选框/总闸**（旧 `turnEnabled`、旧 `interruptEnabled` 都不存在；行的勾选框就是唯一开关）。

副标题（真话）：「同一个问题反复没进展时只发提醒；只有文本重复到上限会截断并停下。」（具体措辞 t5 可微调，含义不得夸大拦截。）

**A 区：只提醒（不拦）** — `data-role='round-control-soft-zone-title'`（或沿用 `stuck-shortfall-zone-title`），徽章「不拦」，副标题「只加一句提醒，不拒绝调用、不停轮」。五行同样式（复选框 + 名称 + 一行说明 + 可选阈值下拉）：

| 行序 | 名称（label） | 控件与 `data-role` | 字段 | 说明要点 |
|---|---|---|---|---|
| 1 | 工具连续报同一个错 | 复选框 `soft-toolFail-enabled` + 阈值下拉 3–10 `soft-toolFail-max` | `soft.toolFail.enabled/max` | 同一个工具连续报同一个错到这么多次，只提醒，不拦、不停 |
| 2 | 循环检测 | 复选框 `soft-loop-enabled` + 阈值下拉 1–6 `soft-loop-max` | `soft.loop.enabled/max` | 参数与结果反复相同或来回摆动，只提醒 |
| 3 | 文本重复提醒 | 复选框 `soft-textRepeat-enabled` | `soft.textRepeat.enabled` | 接近上限前提醒一次、截断后说明原因；只影响提醒，硬截断看下面「文本重复」 |
| 4 | 空转提醒 | 复选框 `soft-idle-enabled` | `soft.idle.enabled` | 连续几轮没有新进展时提醒一次；同一段空转不重复，恢复后重置；不拦不停；无节奏下拉 |
| 5 | 交付没达到预期提醒 | 复选框 `soft-shortfall-enabled` + 阈值下拉 1–5 `soft-shortfall-max` | `soft.shortfall.enabled/max` | 旧「用户驳回几次后提醒」改名；来源=用户驳回 + 自我验收未通过 + 抽取模型判定，累计到次数提醒一句；只提醒，不拦。旧说明「由抽取模型判断，不靠关键词」不准确（有明确词快速路径 + 模型自认），要改 |

**B 区：强制打断（会停）** — 标题沿用 `data-role='stuck-interrupt-zone-title'`，徽章「会停」，副标题「命中后这一轮直接停下（截断输出流）」。**只剩一行**：

| 名称 | 控件与 `data-role` | 字段 | 说明要点 |
|---|---|---|---|
| 文本重复 | 复选框 `hard-textRepeat-enabled` + 下拉 15/30/50/75/100 `hard-textRepeat-max` | `hard.textRepeat.enabled/max` | 同一段输出连续重复到上限就截断本轮并停下；下面「文本重复提醒」只是它的提前/事后提醒 |

- 删除：旧 zone1 单行「软提示 / 用户驳回几次后提醒」结构、旧 zone2 的 toolFail/loop/idle 行及「总闸：关掉后下面四项全部不生效」、「空转拦截当前是关的」note、`IDLE_RHYTHM_OPTIONS`/`stuck-interrupt-idle`/`stuck-idle-rhythm`、`INTERRUPT_KINDS` 里的 toolFail/loop（若保留常量只留 textRepeat 或拆成 `HARD_INTERRUPT_KINDS=['textRepeat']`，`STUCK_INTERRUPT_KINDS` 旧名不留）、`STUCK_CONFIG_ROUTE_PATH` 保留、`IDLE_RHYTHM_ROUTE_PATH` 删除。
- 删除 `INJECTION_TOGGLE_CARDS` 的 `safety` 卡（`idle-guard`、`round-control` 两行）；`event` 卡只留 6 行：`subagent-interrupt`、`recall`、`closing-list`、`milestone-reminder`、`goal-create-reminder`、`goal-ask-followup`。删除 `repeat-correction`（文本重复纠偏）、`repeat-soft`（文本重复软提醒）、`detector-notice`（检测器提醒）、`unhandled-message`、`session-status-line`、`pending-question`、`task-notice` 行。
- `SETTINGS_DETECTOR_NOTE` 改为真实口径：「轮次控制与自动续跑只有你能关；模型侧没有开关。」（不再写「空转拦截」）。
- 保存按钮/反馈保留；保存后只提交 v2 的 `soft`/`hard`；不再提交 `enabled`/`interrupt`/`shortfall`/`idleRhythm`/`idleEnabled`。
- 客户端普通脚本不能 import，服务端常量仍以 `rules.js` 与 `client.js` 两份逐字一致为守卫（六类清单、字段名一致）。

---

## 6. 逐文件实施拆分与依赖（谁能并行、谁等谁）

| 任务 | 负责人 | 独占写区 | 要做什么（按本契约） | 依赖 |
|---|---|---|---|---|
| t1 | implementer-1 | 本文件 | 契约定稿 | —（已完成） |
| t2 | implementer-2 | `docs/plans/2026-12-19-injection-v4-inventory.md` | 旧项/符号/测试盘点 | 无，与 t1 并行 |
| t3 | implementer-1 | `src/round-control-soft.js`（新）、`src/interrupt.js`、`src/stream-breaker.js`、`src/shortfall.js`、`src/idle-guard.js`、`src/idle-v2.js`、`src/detect-runtime.js`、`src/stuck.js`、`test/injection-v4-soft-core.test.mjs` | §3 文案工厂；tracker 改 `record→event`；idle 首次只提醒；textRepeat 文案/软回调；shortfall 文案；删旧策略/节奏/强制指令/旧 detectTextRepeat | 先读本文件；**与 t4 可同时开工**（接口名已固定） |
| t4 | implementer-2 | `src/index.js`、`src/rules.js`、`test/injection-v4-index.test.mjs` | 去 pre-execute deny/cancel、post-execute→待发→pre-step 注入；idle 接线只注入一次；textRepeat 两处改 class/文案；shortfall 合流；删旧 stuck/旧注入/旧写锁/task-notice/白算；v2 配置读写 `updateStuckConfig`；六类白名单 + 内部 class `round-control` | 与 t3 并行；`round-control-soft.js` 导出名以 §3 为准；完成后把 `updateStuckConfig` patch/返回、`state.stuck` v2 告诉 t5/implementer-3 |
| t5 | implementer-3 | `src/client.js`、`src/state-route.js`、`dist/client.js`、`test/injection-v4-settings.test.mjs` | §5 卡片与开关；删 safety 卡/旧行；GET/POST v2、删 `/idle-rhythm`、清写锁残项；重建 `dist/client.js` | 与 t3/t4 并行；字段按 §4.3/4.4；读取 `state.stuck` v2；不要 import 被 t3 删掉的 idle-guard 常量（删 `IDLE_RHYTHM_*` 引用） |
| t6 | implementer-4 | `test/**` | 全量测试清理/新守卫（见 §7） | **等 t3/t4/t5 完成并合并**；读 t2 盘点与本文件 |

- 没有两个 implementer 写同一个文件；前端/后端契约在 §4.3、§4.4、§5 已钉死，t3/t4/t5 三条线可同时改。
- 实际合拢顺序：t3/t4 完成后先对齐 `round-control-soft.js` 导出与 index 调用；t4/t5 完成后对齐 GET/POST 字段；t5 最后重建 `dist/client.js`；t6 最后跑全量。
- 跨文件删除的临时断链（t3 删了 `idle-guard.js` 常量而 t4/t5 还没改完）在合并前允许存在，各自只保证 `node --check` 通过；最终以 t6 全绿为准。

### 6.1 需同步清理的「v4 旧注入/旧写锁/死代码」清单（与 round-control 相关部分）

- t4（index.js/rules.js）：`session-status-line` 整块；`pending-question` 陪伴注入调用（`handlePendingCompanion` 注入侧；能留的账本/状态结算留）；`captureText/capture reminder` 白算（store 更新/自动流转保留）；`promiseTip=''` 死分支；`pendingBriefs`/`sweepWriteLocks`/`writeLock` 释放通知（写锁释放通知 + `task-notice` class 一起删；t2 盘点会标出 `src/tools.js` 里是否还有 17 处写锁命中需要另一人处理——本表只提醒：`tools.js` 不在任何 implementer 写区，t4 不要越界改它，如确有生产写锁机制仍在 `tools.js` 被调用，报队长另拆）。
- t5（client.js/state-route.js）：`safety` 卡、`INJECTION_TOGGLE_CARDS`/`KEYS` 旧行；`idle-rhythm` 路由与常量；client 里 `INTERRUPT_CHECK_IDS` 的 `tool-fail-interrupted`/`loop-interrupted`/`idle-interrupted`：v4 不再新写这些记录；历史账本可能仍在，显示时可保留只读或移出红条，**不得**继续宣传「已强制打断」给新事件；`text-repeat-interrupted` 保留。
- t6（test）：见 §7。

---

## 7. 测试影响清单（供 t6；t3/t4/t5 只写自己的新测试文件）

### 7.1 必须新增的守卫/行为测试（建议文件：`test/injection-v4-*.test.mjs`）

1. 文案逐字：7 个工厂输出与 §3 一致；头全是 `【轮次控制 · 软提示】`；源码 grep 不得再出现 `【轮次控制 · 软提示 · 提醒】`、`【轮次控制·预警】`、`【轮次控制】同一个`、`【轮次控制 · 已拦截这一步】`、`【轮次控制 · 已停止本轮】`、`【空转提醒】`、`【空转升级】`、旧 118 字长文（`这件事累计已经没干好`）。
2. shortfall 还活着：`createShortfallWiring` 在阈值 3 的第 3 次 hit 产出 `shortfallSoftText({count:3})`；自我验收即时一句走 `selfAcceptSoftText`；`injectShortfallReminder/injectShortfallModelReminder` 在 `injectWithAudit` 审计里 class 为 `round-control`（用假 stateDir 读回 jsonl）；阈值优先于即时。
3. tracker 新语义：真实 record 累计到阈值返回一次事件并清零自己；另一检测器不受影响；toolFail 与 loop 同调用同时达阈值只出一条（toolFail 优先）；只读工具不触发 toolFail 但可触发 loop；`judge` 不再被 index 调用、`stopTurnOnInterrupt`/`interruptDenyText`/`noteInterruptAnomaly` 不再存在。
4. idle：同一连续 idle 段只产一次信号，`not-idle` 后复位；等待/终态不产；源码不再有 `handleSentinelIdleStop`、`IDLE_RHYTHM_PROFILES`、`decideIdleAction(` 的生产调用、`idle-rhythm` 路由；`disarmNativeGoal` 的「等你拍板」调用仍在、`WAITING_HUMAN_STOP_MESSAGE` 注入已删。
5. textRepeat：硬截断测试保留并绿（`stream-breaker` 到上限终止 chunk、正常收尾语义不变）；提前句/事后句新文案；`soft.textRepeat.enabled=false` 时不写预警、不注入，但硬截断照常；`hard.textRepeat.enabled=false` 时不截断。
6. 配置/设置：`INJECTION_TOGGLE_CLASSES`（rules）与 `INJECTION_TOGGLE_KEYS`（client）逐字等于六类；`INJECTION_TOGGLE_CARDS` 只有 event 卡 6 行、无 safety 卡；卡片两区行数 5+1、字段/阈值选项正确；GET `state.stuck` 为 v2；POST 部分补丁合并并保留 6/5/50/3；读迁移测试：旧 `stuck-config.json`（含 6/5/50/3）→ v2；旧 `round-control:false` toggle 不压新软提示；`injectWithAudit` 对 `round-control` 不查 toggle 且写审计。
7. 源码级白名单：`src/` 不再出现 `repeat-correction`、`repeat-soft`、`idle-guard'`（作为 class）、`detector-notice`、`unhandled-message`、`session-status-line`、`pending-question`、`task-notice` 作为生产 class 名（测试里引用历史字符串的除外）；`stuck.js` 不再导出被删的旧强制指令；`detectRepetition`/`LEGACY_SIGNATURE_JUDGE` 无生产引用。

### 7.2 受影响旧测试文件（t6 逐个处理）

| 测试文件 | 主要影响 |
|---|---|
| `shortfall.test.mjs` | 旧 `shortfallNoticeText` 长文断言 → 新短模板；`selfAcceptConfirmText`/`userRejectConfirmText` 若删则删对应断言；标记/词表/计数器测试保留 |
| `shortfall-wiring.test.mjs` | `injectShortfall*` 文案/审计 class/阈值优先保留；旧头断言改新头；round-control toggle 不再作为门 |
| `shortfall-model.test.mjs` | 判定/流水线保留；若断言旧提醒文本则更新 |
| `stuck-wiring.test.mjs`、`stuck.test.mjs` | old stuck 注入/`stuckInstruction`/`detectStuck`/`detectRepetition` 行为退场：删旧用例或改为「旧路不再存在」；`stuck.js` 若精简只留被保留纯函数 |
| `interrupt.test.mjs`、`interrupt-wiring.test.mjs`、`interrupt-exit-code.test.mjs`、`round-control-fail-fix.test.mjs`、`lane-fail-counter.test.mjs`、`lane-fail-wire.test.mjs`、`lane-tool-anomaly.test.mjs` | `judge`/`interruptDenyText`/`stopTurnOnInterrupt`/deny/cancel/`noteInterruptAnomaly` 旧行为断言全部重写为 `record→event→软提示`；`buildToolFailInterruptRecord`/`buildLoopInterruptRecord` 若删则删引用 |
| `text-repeat.test.mjs`、`stream-breaker.test.mjs`、`repetition.test.mjs` | 硬截断保留；软提醒文案/class 改新；`buildTextRepeatSoftWarningNote` 旧文断言改新；旧 `detectTextRepeat`/`interruptOnTextRepeat` 断言清理 |
| `lane-settings-cards.test.mjs`、`client-settings-toggles.test.mjs`、`state-route-interrupt-upper.test.mjs`、`stuck-interrupt-options.test.mjs`、`state-payload-limit.test.mjs`、`route-path-consistency.test.mjs` | 卡片两区结构/字段/阈值/选项、六类开关、POST `stuck-config` v2、`idle-rhythm` 路由删除、route 常量、`SETTINGS_DETECTOR_NOTE` 新文；`IDLE_RHYTHM_OPTIONS` 与 `IDLE_RHYTHM_PROFILES` 逐字断言删除 |
| `injection-toggle.test.mjs`、`injection-zero.test.mjs` | `INJECTION_TOGGLE_CLASSES` 六类；旧 class/repeat-soft 借用断言改；`injectionClassOfDetectKind` 若删则删 |
| `idle-guard.test.mjs`、`idle-guard-legacy-retired.test.mjs`、`sentinel-idle-v2.test.mjs`、`sentinel-runtime.test.mjs`、`sentinel-wiring.test.mjs`、`t245-idle-stop.test.mjs`、`idle-anomaly-registration.test.mjs`、`idle-subagent-waiting.test.mjs`、`idle-backfill-running-subagent.test.mjs`、`sentinel-activity.test.mjs` | 空转只提醒一次/恢复重置/等待终态豁免保留；旧三句/节奏/stop-disarm/`idle-interrupted`/`IDLE_STOP_MESSAGE`/`WAITING_HUMAN_STOP_MESSAGE` 注入断言删或改；「等你拍板」停等机制（disarm、不注入）新增/保留断言；`sentinel-wiring` 中 `detector-notice`/`unhandled-message` 改或删 |
| `lane-b-detectors.test.mjs`、`lane-drop-tool-brief.test.mjs`、`injection-classes-removed` 类守卫（若在 `rules.test.mjs`/`mechanism-guards.test.mjs`） | 旧注入类/旧简报/写锁残项断言同步到 v4 六类；新增白名单见 §7.1 |
| `goal-ask-followup-wiring.test.mjs`、`goal-create-reminder-wiring.test.mjs`、`milestone-reminder-wiring.test.mjs` | 这些守卫把 `round-control`/`repeat-soft`/`repeat-correction`/`detector-notice` 当旧 class 列举或当白名单长度断言，需要改为六类清单；保留各自新类断言 |
| `debts.test.mjs`、`client-onboarding-hints.test.mjs`、`interrupt-notify-onboarding.test.mjs`、`dock-row-bell.test.mjs` | `tool-fail-interrupted`/`loop-interrupted`/`idle-interrupted` 不再新写；历史记录只读显示/红条 id 列表按 t5 决策更新；`text-repeat-interrupted`/`text-repeat-warning` 保留 |
| `acceptance-6-10-evidence.mjs`、`no-test-only-switches.test.mjs`、`client-onboarding-hints.test.mjs`、`tools.test.mjs`、`goal-ask-followup-wiring` 等 | 引用 `detectStuck`/`stuckInstruction`/旧文案处同步；no-test-only-switches 确保新开关都有生产消费点（`soft.*`/`hard.*` 全部被读取） |

> 上表基于对 `test/*.mjs` 的符号扫描（`round-control|shortfall|stuck|STUCK_INTERRUPT_KINDS|stuck-card|repeat-soft|repeat-correction|detector-notice|idle-guard|idleV2|toolFail|textRepeat|WAITING_HUMAN_STOP_MESSAGE|SETTINGS_DETECTOR_NOTE|INJECTION_TOGGLE|interruptDenyText|…`）；t6 以实际 `git diff` 与测试失败为准，不以此表替代逐条核对。

---

## 8. 验收判据（谁怎么算过）

- **文案**：§3 七个工厂逐字命中；全仓源码搜索旧头/旧长文为 0（历史审计 jsonl 与测试里作为「不得出现」的反例除外）。
- **行为**：三种旧硬拦截（old stuck 强制指令、toolFail deny+cancel、loop deny+cancel、空转 stop）在生产代码 0 调用；唯一会停的路径只剩 `llm/stream` 的文本重复截断；shortfall 三来源（自我验收标记、词表 explicit、抽取模型判定）计数与阈值提醒照旧且经 `round-control` 审计；idle 连续段只提醒一次；textRepeat 提前/事后两句进 `round-control`。
- **配置**：`stuck-config.json` v2 唯一真相；本机旧值迁移后为 toolFail 6 / loop 5 / textRepeat(硬) 50 / shortfall 3 / 各 soft 开关 true；`idle-rhythm.json` 不再被读写；`injection-toggles.json` 只含 6 个事件类；没有第二个开关能关同一条软提醒。
- **实测（队长/verifier）**：本地宿主验证（待实现完成后另做）应看到新注入审计行 `class='round-control'` 且 reason 为 §3 的七种之一、chars 为新文案长度（旧 118 与 307–409 不再新增）；`idle-guard`/`detector-notice`/`repeat-soft`/`repeat-correction` 不再新增；`tool-fail-interrupted`/`loop-interrupted`/`idle-interrupted` 不再新增。
- 本任务（t1）验证：本文件存在且 ≥1500 字符（`node -e …` 退出 0）；未改任何源码/测试。
