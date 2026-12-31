中文 / English

# Changelog

本文件记录 `dsh-goal-contract` 的对外变化。每条先中文整段、再英文整段。

## 0.5.10 — 修复工具结果处理链路两处归一化正则的二次回溯（2026-12-31）

> 状态：**正式版 v0.5.10**（在 0.5.9 基础上抬补丁号）。本条目记录本次修复；历史条目与历史实测记录不改。面向用户的发布说明见 [`docs/releases/v0.5.10.md`](./docs/releases/v0.5.10.md)。

### 中文

- **修复工具结果处理链路两处归一化正则的二次回溯（#9）**：两处都出在工具结果归一化用的正则上——遇到不含目标子串的超长无空白 token（例如百万字符级的单行工具输出、超长路径或参数）时会二次回溯，卡住工具结果处理甚至拖死宿主。① **idle-v2 临时路径归一化**：`src/idle-v2.js` 的 `idleV2NormalizeVolatile` 中，含 `temp` / `Temp` 的整 token 匹配 `[^\s]*[Tt]emp[^\s]*` 在（不含该子串的）超长无空白 token 上会逐起始位置反复试探并回溯（O(n²)），现改为线性 `\S+` token 扫描（单趟 O(n)，整个 token 只要含 `temp` 或 `Temp` 就替换为 `<tmp>`，大小写口径不变）；同函数里按字面量前缀匹配的 `/\/tmp\/[^\s]*/` 保持原样（它本身是线性匹配、本就不是回溯源）。输出语义不变：时间→`<time>`、地址→`<addr>`、UUID→`<uuid>`、临时路径→`<tmp>`、数字→`#`，空白折叠并去首尾空白。结果指纹（归一化后取前 200 字符）与报错签名（整条归一化）的口径不变，活动采集的 `applyToolResult` 链路（结果指纹与报错签名）与轮次控制的报错签名比较保持原行为。② **interrupt 耗时字段归一化**：`src/interrupt.js` 轮次控制结果指纹原有的 `VOLATILE_TIMING_RE`（按字段名把 `durationMs` / `elapsedMs` / `tookMs` 等耗时字段的数值替换为 `<num>`）在超长无空白 token 上二次回溯，现已删除该常量，改用新增的线性扫描函数 `normalizeVolatileTimings`（在 `record` 的 `resultKey` 中调用 `normalizeVolatileTimings(normalizeVolatile(resultText))`）；仍只按原字段名口径（`duration` / `elapsed` / `took` 相关，ASCII 大小写不敏感，可带引号，`:` / `=` 两侧允许空白）归一化耗时数值，结果里的普通数字（如「3 个文件 → 4 个文件」）不会被抹平，「参数 + 结果」结果指纹比较语义不变：结果变了仍算有进展，只有耗时数值变化不算新进展。**新增/更新回归测试**：`test/idle-volatile-normalize.test.mjs`（新增，并在 `test/index.js` 登记，覆盖 idle-v2 归一化与旧实现的逐字语义对照及 100 万字符无空白 token 的隔离子进程耗时回归）、`test/interrupt.test.mjs`（更新，覆盖耗时字段边界语义及 100 万字符无空白 token 的隔离子进程线性耗时回归）。**用户可见影响**：工具结果里出现百万字符级（MB 量级）的无空白长 token 时，工具结果处理（活动采集与结果指纹、报错签名、轮次控制的循环检测结果指纹）不再长时间无响应或卡死，工具调用能正常完成、回合继续；两处修复只消除二次回溯（idle-v2 仅改含 `temp` / `Temp` 的那条模式，`/\/tmp\/[^\s]*/` 未动），不改变既有指纹口径、检测阈值、提醒 / 拦截行为，也不新增配置项或对外接口。

### English

- **Fixes quadratic backtracking in two normalization regexes on the tool-result processing path (#9)**: both were in the regexes that normalize tool results — on very long whitespace-free tokens without the target substring (for example a single-line tool output of millions of characters, or an extremely long path or argument) they backtracked quadratically, stalling tool-result processing and even hanging the host. ① **idle-v2 temporary-path normalization**: in `idleV2NormalizeVolatile` (`src/idle-v2.js`), the whole-token pattern for paths containing `temp` / `Temp`, `[^\s]*[Tt]emp[^\s]*`, retried from every starting position and backtracked quadratically (O(n²)) on very long whitespace-free tokens without that substring; it is now a linear `\S+` token scan (a single O(n) pass that replaces a whole token with `<tmp>` when it contains `temp` or `Temp`, with the same case rules). The literal-prefix pattern `/\/tmp\/[^\s]*/` in the same function is left as-is (it is already a linear match and was never a source of backtracking). The output semantics are unchanged: time→`<time>`, address→`<addr>`, UUID→`<uuid>`, temporary path→`<tmp>`, digits→`#`, whitespace collapsed and trimmed. The result fingerprint (the first 200 characters after normalization) and the error signature (the whole normalized text) keep their definitions, and the activity-collection `applyToolResult` path (result fingerprint and error signature) and round-control error-signature comparison keep their existing behaviour. ② **interrupt duration-field normalization**: the round-control result-fingerprint regex `VOLATILE_TIMING_RE` in `src/interrupt.js` (which replaced the value of `durationMs` / `elapsedMs` / `tookMs` and similar duration fields with `<num>`, selected by field name) backtracked quadratically on very long whitespace-free tokens. That constant is removed and replaced by a new linear scanner, `normalizeVolatileTimings`, called from `record`'s `resultKey` as `normalizeVolatileTimings(normalizeVolatile(resultText))`. Duration values are still normalized only by the original field-name rule (`duration` / `elapsed` / `took` in any ASCII case, optionally quoted, with optional whitespace around `:` / `=`), so ordinary numbers in a result (such as "3 files → 4 files") are not flattened, and the "arguments + result" result-fingerprint comparison is unchanged: a changed result still counts as progress, while a change only in duration values does not. **Added/updated regression tests**: `test/idle-volatile-normalize.test.mjs` (new, registered in `test/index.js`; covers idle-v2 normalization word-for-word against the old implementation and an isolated-child-process timing regression on a 1,000,000-character whitespace-free token) and `test/interrupt.test.mjs` (updated; covers duration-field boundary semantics and an isolated-child-process linear-time regression on a 1,000,000-character whitespace-free token). **User-visible impact**: when a tool result contains a whitespace-free token of millions of characters (on the order of megabytes), tool-result processing (activity collection and result fingerprints, error signatures, and round-control loop-detection result fingerprints) no longer stalls or hangs: the tool call completes normally and the turn continues. Both fixes only remove the quadratic backtracking (idle-v2 changes only the `temp` pattern; `/\/tmp\/[^\s]*/` is untouched); they change no fingerprint definition, detection threshold, reminder / interception behaviour, configuration option or external interface.

## 0.5.9 — 停等机制、待答问题跨重启保留、里程碑提醒改造与文档口径同步（2026-12-30）

> 状态：**正式版 v0.5.9**（在 0.5.8 基础上抬补丁号）。本版汇总 P1–P6 审计修复、里程碑提醒改造与文档口径同步；历史实测记录与旧版本条目不改。

### 中文

- **P1/P2 停等机制（只剩等你时真正暂停宿主原生目标，用户回话后恢复）**：回合收尾统一入口 `pauseNativeGoalForUserWait`，只在「只剩等你」且没有运行中的子代理（统一读真实子代理运行数）时调用宿主 `goals.disarm` 暂停原生目标自动续跑——① 待答问题已挂起（`goal_ask(action:"ask")`，含重启后从持久化事件重放出的待答问题）**且本轮空转命中或无进展**；② 待用户决定提醒（`goal-ask-followup`）到期并实际注入；③ 目标停在「等你拍板」（原有分支并入同一入口，同样判真实子代理数）。同一等待段只 disarm 一次；不 cancel、不打断当前回合、不写红条/异常欠账，只在 `<stateDir>/idle-audit.jsonl` 留诊断行。仍有运行中的子代理一律不暂停；**只有待答问题但本轮仍在推进（未空转/非无进展）⇒ 不暂停（保持 `goal_ask` 非阻塞，继续做别的活）**；**已知边界：只有空转、没有任何等你信号时只发软提醒，不暂停原生目标**。下一轮模型步开头检测到真人回话或卡片答复（晚于暂停时刻）时，只对「本插件暂停过且仍为 active + disarmed」的目标调用 `goals.resume` 恢复自动续跑；「本插件暂停过」标记落盘在 `<stateDir>/goal-pause.json`（恢复/作废后清除）：宿主 `activation` 是进程内状态，重启后 durable phase 仍为 active 且被宿主重新 disarm，标记落盘让重启后回话仍能走同一恢复路径；用户自己 paused / completed / cleared 的目标不恢复；恢复当轮不立刻二次暂停；无 `get`/`resume` 或调用失败 fail-open。空转软提示改为区分两条出路：还有别的办法就换个思路；只能等用户（等拍板、等回复）时先用 `goal_ask(action:"ask")` 挂起问题，然后停手等回复，不把未完成标成完成（不再含「已拦截 / 已强制打断 / 已停下」字样）。
- **P3 收尾清单构建器**：恢复 `CLOSING_LIST_MAX = 300` 常量（导出），`buildClosingList` 不再因缺少上限常量抛 `ReferenceError`；按 Unicode 码点截到 ≤300 并以「…」收尾。
- **P4 子代理打断旧原因清理**：`SUBAGENT_INTERRUPT_REASONS` 只保留 `text-repeat-interrupted`（输出重复）；旧的 `toolFail` / `loop` / `idle` 打断原因键从源码清零，旧 id 传给 `subagentInterruptReasonText` 回落为「被强制打断」。
- **P6 重启后待答问题不再读成空清单**：读取层新增异步 `readPendingEntriesForSession`——live 投影优先；会话对象暂时取不到、投影句柄未注册或状态读取抛错时，用会话事件四级级联读回持久化事件，再用同一份投影定义重放待答清单，最后合并 `pending-settle`。待答问题**不按时间或重启过期**，只有用户回答、事件里的答复/void 结算或 `pending-settle` 标 answered/voided 才不再算待答；读不到/损坏/抛错一律 fail-open 返回空结果，状态路由仍 200。状态路由、注入判定、回答与确认等调用点改为异步读取。
- **P5 文档口径同步**：中英文 README 统一描述停等机制、新空转软提示、`goal-ask-followup` 与停等机制的配合、以及待答问题跨重启保留（仅回答或显式作废才结束）；`docs/DESIGN-nonblocking-ask.md` 顶部标注 2026-12-28 现行实现口径，并把「空转哨兵＝没活就停（已有）」等旧假设明确标为被现行实现取代；本条目记录本版变化，历史证据不改。
- **里程碑提醒改造（2026-12-29）**：① **删除就绪提醒与极短进度行**：不再向对话注入 `【已达标·待确认】` 与 `【目标进度】`，仅服务它们的通知 / 进度行构造函数、`readyPending` / `readyNotified` / `lastProgress*` 等状态字段一并删除；`已达标·待确认` 只保留为面板徽章、`goal_milestone(action:"list")` 的任务侧证据与 `taskReadiness` 数据，并在陈旧兜底未勾清单里标注已就绪项。② **陈旧兜底改为 24 个模型步且 3 个轮次**：`【里程碑更新提醒·兜底】` 文案不变；目标 `active` 且已开始、有未勾项时，首次从首次具备资格、此后从未勾清单最近一次变化起算，至少 24 个模型步 AND 3 个轮次，且距上次实际注入（或上次被开关关闭抑制的陈旧尝试）同样至少 24 个模型步 AND 3 个轮次才注入；未勾清单变化重置步 / 轮基线；开关关闭不注入、记一次抑制尝试、不更新 `lastInjected*`、重开不补发。③ **新增【目标收尾确认提醒】**（逐字五行，194 码点）：目标 `active` 且已开始、至少有一条里程碑 / 验收项、全部已勾选或豁免、且目标尚未真正完成（已申请完成等你确认期间仍提醒）时，全部勾选后的下一个模型步立即一次，之后每 24 个模型步 AND 3 个轮次一次，直到目标真正标记完成；中途新增未完成项暂停并回退陈旧兜底，再次全部勾完按首次事件立即重新触发；与里程碑提醒共用 `milestone-reminder` 开关与审计类，reason 为「目标收尾确认提醒：全部里程碑已完成·待用户确认是否收尾」。④ **一次性未过提醒等不变**：`【里程碑未过提醒】`、目标创建 / 目标已完成后续、待用户决定、备忘召回、收尾清单、子代理打断、轮次控制软提示行为不变；旧完成话术触发不恢复，旧 24 步 + 4 轮规则不驱动运行层。⑤ **状态与同步**：`<stateDir>/milestone-reminder.json` 升至 `version: 4`（旧 v1 / v2 / v3 可读并归一化，旧就绪 / 进度字段丢弃，不补发旧提醒）；中英文 README、`docs/DESIGN-nonblocking-ask.md` 顶部现行口径与本条目同步；`scripts/evidence-0.5.0.mjs` 与相关测试同步新口径。本轮同时改了运行层实现（`src/index.js`、`src/milestone-reminder.js`、`src/task-readiness.js` 等）与 `scripts/evidence-0.5.0.mjs`（已按新口径重跑）；以上改动随 0.5.9 发布；历史条目与历史实测记录（`docs/measurements/*`、`docs/releases/*`）不改。

### English

- **P1/P2 stop-wait mechanism (really pause the host native goal when only waiting for you remains; resume once you reply)**: the single turn-end entry `pauseNativeGoalForUserWait` calls the host's `goals.disarm` to pause native-goal automatic continuation only when all that is left is waiting for you and no sub-agent is running (always the real running count) — ① a pending question is hung (`goal_ask(action:"ask")`, including pending questions replayed from persisted events after a restart) **and this round is idle / made no progress**; ② the pending-user-decision reminder (`goal-ask-followup`) is due and actually injected; ③ the goal is at "waiting for your decision" (the existing branch now goes through the same entry and also reads the real sub-agent count). One disarm per waiting segment; never cancels, never interrupts the current turn, never writes a red bar / anomaly debt, only writes a diagnostic line to `<stateDir>/idle-audit.jsonl`. With a running sub-agent it never pauses; **a pending question with this round still making progress (not idle / has progress) is not paused — `goal_ask` stays non-blocking and the model keeps doing other work**; **known boundary: with plain idleness and no wait-for-you signal it only sends a soft reminder and does not pause the native goal**. At the start of the next model step, when a human reply or card answer later than the pause time is detected, `goals.resume` restores automatic continuation only for a goal "this plugin paused and still active + disarmed"; the "this plugin paused it" marker is persisted to `<stateDir>/goal-pause.json` (cleared after resume / invalidation): the host's `activation` is process-local, the durable phase stays `active` and is disarmed again by the host after a restart, so persisting the marker lets a reply after restart take the same resume path; a goal the user paused / completed / cleared is left alone; the restoring turn is not paused a second time immediately; missing `get`/`resume` or a failing call fails open. The idle soft reminder now states two exits: try a different approach if anything else can be done; if only waiting for the user is possible (decision, reply), first hang the question with `goal_ask(action:"ask")`, then stop and wait for the reply without marking unfinished work done (no more "intercepted / hard-interrupted / stopped" wording).
- **P3 closing-list builder**: restores the `CLOSING_LIST_MAX = 300` constant (exported); `buildClosingList` no longer throws `ReferenceError` for a missing limit constant, truncates by Unicode code point to ≤300 and ends with 「…」.
- **P4 old sub-agent interrupt reasons removed**: `SUBAGENT_INTERRUPT_REASONS` keeps only `text-repeat-interrupted` (repeated output); old `toolFail` / `loop` / `idle` interrupt reason keys are cleared from source, and an old id passed to `subagentInterruptReasonText` falls back to 「被强制打断」.
- **P6 pending questions no longer read as an empty list after a restart**: the read layer adds async `readPendingEntriesForSession` — live projection first; when the session object is temporarily unavailable, the projection handle is not registered, or reading state throws, it reads persisted session events through the four-level cascade and replays the pending list with the same projection definition, then merges `pending-settle`. Pending questions **never expire by time or restart**; only a user answer, an event answer / void settlement, or a `pending-settle` answered/voided mark ends them. Unreadable / corrupt / throwing reads all fail open with an empty result, and the state route still returns 200. State route, injection checks, answer and confirmation call sites now read asynchronously.
- **P5 documentation alignment**: the Chinese and English READMEs now describe the stop-wait mechanism, the new idle soft reminder, how `goal-ask-followup` cooperates with stop-wait, and that pending questions persist across a restart (ending only on an answer or explicit void); the top of `docs/DESIGN-nonblocking-ask.md` states the current 2026-12-28 implementation and marks old assumptions such as "idle sentinel = already stops when there is no work" as superseded; this entry records the changes in this release; historical evidence is untouched.
- **Milestone reminder rework (2026-12-29)**: ① **Readiness reminder and ultra-short progress line deleted**: the conversation no longer receives `【已达标·待确认】` or `【目标进度】`; the notice / progress-line builders that only served them and the `readyPending` / `readyNotified` / `lastProgress*` state fields are deleted. `已达标·待确认` survives only as the panel badge, the task-side evidence in `goal_milestone(action:"list")` and the `taskReadiness` data, and as the mark on ready items in the stale fallback's unchecked list. ② **Stale fallback is now 24 model steps AND 3 turns**: the wording of `【里程碑更新提醒·兜底】` is unchanged; while the goal is `active` and started with unchecked items, it injects only after at least 24 model steps AND 3 turns since first eligibility / the latest change of the unchecked list, and likewise at least 24 model steps AND 3 turns since the last actual injection (or the last stale attempt suppressed by the switch); a changed unchecked list resets the step / turn baseline; with the switch off nothing is injected, a suppressed attempt is recorded, `lastInjected*` is not updated, and reopening does not backfill. ③ **New 【目标收尾确认提醒】 (five verbatim lines, 194 code points)**: when the goal is `active` and started, at least one milestone / acceptance item exists, all items are checked or waived, and the goal is not truly complete yet (it still reminds while a completion request awaits your confirmation), it fires once immediately on the next model step after everything is checked, then once every 24 model steps AND 3 turns, until the goal is truly marked complete; adding an incomplete item pauses it and falls back to the stale fallback, and checking everything again immediately re-triggers it as a first-of-episode event; it shares the `milestone-reminder` switch and audit class with the other milestone reminders, with reason 「目标收尾确认提醒：全部里程碑已完成·待用户确认是否收尾」. ④ **One-shot failed-acceptance reminder and the rest unchanged**: `【里程碑未过提醒】`, goal creation / post-completion follow-up, pending user decision, note recall, closing list, sub-agent interrupted notice and round-control soft reminders keep their behaviour; the old completion-sentence trigger is not restored and the old 24-step + 4-turn rule drives nothing at runtime. ⑤ **State and sync**: `<stateDir>/milestone-reminder.json` moves to `version: 4` (old v1 / v2 / v3 files are readable and normalised, old readiness / progress fields are dropped, no old reminders are backfilled); the Chinese and English READMEs, the current-state notes at the top of `docs/DESIGN-nonblocking-ask.md` and this entry are synced; `scripts/evidence-0.5.0.mjs` and the affected tests follow the new wording. This round also changed the runtime implementation (`src/index.js`, `src/milestone-reminder.js`, `src/task-readiness.js`, etc.) and `scripts/evidence-0.5.0.mjs` (rerun under the new wording); these changes ship in 0.5.9; historical entries and historical measured records (`docs/measurements/*`, `docs/releases/*`) are untouched.

## 0.5.8 — 里程碑提醒改为任务/验证事件驱动、AgentTeams 任务联动只读提示「已达标·待确认」、宿主 0.4 小兼容（2026-12-27）

> 状态：本版从 0.5.7 抬补丁号到 0.5.8，2026-12-27 定稿。此前 12-23 的纯完成句触发草案从未对外发布，已被本版最终口径取代；冻结需求与接口契约见 [`docs/requirements-reminder-bc-20261226.md`](./docs/requirements-reminder-bc-20261226.md)，面向用户的发布说明见 [`docs/releases/v0.5.8.md`](./releases/v0.5.8.md)。

### 中文

- **里程碑提醒改为任务/验证事件与状态变化驱动，旧完成句路径退役**：运行层不再用助手最终回复里的完成句触发里程碑更新提醒；只说「已完成 / 测试全绿」而没有任务达标事件、未勾清单变化、也未到陈旧阈值时，不再发里程碑提醒。每个模型步开头（`agent/pre-step`）在目标进行中（active 且已开始、仍有未勾项、不在等拍板 / 等确认完成）时，按「就绪提醒 → 陈旧兜底 → 极短进度行」评估，并保留一次性未过提醒；四类共用统一出口、同一个 `milestone-reminder` 开关与审计类。旧常量/函数（`MILESTONE_REMINDER_TEXT`、`extractCompletionSentences`、旧冷却等）只保留导出兼容，不驱动运行层，旧 179 码点固定文案不再自动注入。
- **① 就绪提醒**：只读当前会话工作区的 AgentTeams 团队状态（`<工作区>/.agent-teams/<teamId>/team.json`；选 `captainSessionId` 等于当前会话、`createdAt` 最大的有效团队；最多 200 个候选，单文件 >4 MiB 跳过，坏文件降级）。绑定到未勾目标的任务全部 `completed`、verdict 为空或 `pass` → ready；任一 `failed` / `cancelled`，或已完成但 verdict 为非空非 `pass`（如 `needs_revision` / `reject`）→ blocked；仍有未完成 → pending。就绪后在下一个模型步注入一次 `【已达标·待确认】`（≤600 码点），点名目标与通过任务 id，说明不会自动勾选、仍需按既有判据验收，并引导先用 `goal_milestone(action:"list")` 看证据线索再 `accept`。每步最多提醒 3 条，其余留待后续；上次实际注入后 4 个模型步内不重复，冷却期间新就绪事件保存在 `readyPending` 不丢；同一通过任务签名只提醒一次。父节点仍有未勾子验收时只提示「节点绑定已通过、子验收未勾」，绝不把整条父里程碑说成已达标，也不引导整条验收。
- **② 极短进度行**：每回合首个模型步，只有「未勾清单 + 就绪目标（含通过任务签名）」指纹变化时才发一行 `【目标进度】`（≤120 个 Unicode 码点），含 `未勾 N 项`、就绪时的 `已达标·待确认 R 项`（只数本身仍是未勾项的验收叶子 / 无子项里程碑，不把带未勾子项的父节点或子验收算成已达标）以及放得下的 `下一项`。状态没变的新回合不发；不更新也不占用提醒冷却。
- **③ 陈旧兜底**：本步无就绪提醒、目标仍合格且有未勾项，自上次未勾清单变化 / 首次合格起 ≥16 个模型步，且距上次实际注入或陈旧尝试 ≥16 个模型步时，注入一次 `【里程碑更新提醒·兜底】`（≤800 码点），最多列 5 条未勾项（就绪项标 `[已达标·待确认]`），请模型逐条对照既有判据处理或如实告知。不把任何项写成已完成；验收、豁免或契约变化把计时重置到当前步，提醒后最早再等 16 步。
- **④ 一次性未过提醒**：新出现验收被拒或验收相关未评审后，下一个模型步提醒一次 `【里程碑未过提醒】`，文案与行为逐字不变；按持久水位识别新事件、首见旧账本只记水位不补提、不按冷却卡、不更新 `lastInjected*`。
- **状态 v3、统一开关与审计**：`<stateDir>/milestone-reminder.json` 升至 `version: 3`，保留步数、冷却与未过水位，新增进度指纹、就绪待发/已提醒跟踪（各 ≤100 条）等字段；旧 v1/v2 归一化为 v3，保留既有步数与水位，丢弃旧待发提醒、不补发。设置页仍只有一行「里程碑更新提醒」（默认开启，本轮未改 UI 名称与提示），统一控制四类；关掉只停止注入，到点仍写 `<stateDir>/injections.jsonl`（`class:"milestone-reminder"`、`injected:false`、`chars:0`、reason 带关闭说明），不更新 `lastInjected*`，重开不补发。审计行字段沿用 `{at, sessionId, turn, class, chars, reason, injected}`。
- **C：AgentTeams 任务绑定 → 只读「已达标·待确认」**：新增只读纯模块 `src/task-readiness.js`，接入工具、状态路由、投影与面板。任务的 `coverageOf` 支持验收键（如 `m1/a1`，只绑该叶子）、里程碑 id（如 `m1`，只绑该节点）、或规范化（NFC + 去首尾空白 + 折叠内部连续空白）后与里程碑标题 / 验收原文精确相等的引用；多个命中算歧义不绑、未知引用忽略、父子互不传染，只评估进行中目标的未勾且未豁免项。无团队、坏 JSON、超 4 MiB、无绑定、非进行中全部安静降级：不抛错、不写盘、不写账本、不新增工具动作或模型调用。
  - `goal_milestone(action:"list")`：成功回执带 `taskReadiness` 并在原 `message` / `nextStep` 后追加任务联动块。ready 显示 `[已达标·待确认]` + 通过任务 ids + 证据线索（到团队记录看 `output` / `acceptanceResults` / `commandsRun` 等实际非空字段；`outputExcerpt` ≤160 码点）+ 可照抄的 `goal_milestone(action:"accept", …)` 下一步（≤300 码点）；pending 显示 `[待完成]`、blocked 显示 `[被阻止]` 及原因，不给完整达标标签与 accept 模板；整块 ≤2000 码点，放不下的目标整条省略并提示用结构化 `taskReadiness` 查看；没有绑定项时渲染与旧版逐字节相同。带未勾子验收的父节点 canonical 置 `nodeOnly:true`、无完整 label，list 显示「节点绑定已通过（子验收仍未勾）」并逐项引导子验收，不引导整条 accept。
  - `goal_lifecycle`：`declare`（含重复声明按修订落账）、`amend`、`restart` 成功回执新增 `bindingGuidance`，并在 `message` 末尾附【任务绑定引导】，教模型在 AgentTeams 任务的 `coverageOf` 写里程碑 id / 验收键 / 精确标题或原文；失败或拒绝回执不带。工具 description、入参与动作数不变。
  - 面板：状态载荷、投影与缓存透传净化后的 `taskReadiness`（坏形状不渲染）；只有 `state==="ready"` 且 `label==="已达标·待确认"` 的未勾验收叶子 / 无子项里程碑旁渲染轻量徽章 `data-role="task-readiness-badge"`（纯文本「已达标·待确认」，带 `data-target-key`、`data-task-ids`，`title` 写明任务依据与不会自动勾选）；pending、blocked、父节点 `nodeOnly`、已勾、已豁免、非进行中都不出徽章；不改 `checked`、验收计数、进度条、既有 `data-role` 层级或 `toggleAcceptance` 写回；`dist/client.js` 由 `node src/client.js` 重建。
  - 安全边界：联动路径不调用 `ledger.append`、不复用 accept 写路径、不改契约 / 账本 / 团队状态、不改 judge / rubric / checks、不调验收员或收尾闸；**ready 不是已验收**，仍计入未勾数、陈旧兜底与收尾闸，只有既有 `accept` 按原判据通过才真正勾选；`taskReadiness` 不进状态指纹，回调缺失或抛错 fail-open。
- **宿主 0.4 小兼容**：`peerDependencies["@deepseek-ai/schemastery"]` 从 `^3.18.4` 放宽为 `^3.18.4 || ^3.20.2-alpha.3`，兼容旧宿主与 0.4 预发布版本族；`engines.dsh`、其他依赖不变，无新依赖。对 0.4 新会话事件 `environment/change` 安全忽略：不抛错、不推进模型步 / 回合 / 提醒状态、不写注入审计、不影响投影刷新与会话日志解析。明确不接 `auxiliary-model`，不引用、不加依赖 / 配置 / 模型调用。新增 `test/host-0-4-compat.test.mjs`。
- **测试与文档同步**：新增 `src/task-readiness.js` 与 `test/task-readiness.test.mjs`、`test/task-readiness-tools.test.mjs`、`test/task-readiness-state.test.mjs`、`test/task-readiness-wiring.test.mjs`、`test/task-readiness-client.test.mjs`、`test/host-0-4-compat.test.mjs`；重写 `test/milestone-reminder-wiring.test.mjs`，同步里程碑提醒、工具、状态路由、投影、证据脚本等相关测试与脚本；中英文 README、本条目、[`docs/releases/v0.5.8.md`](./releases/v0.5.8.md) 与 [`docs/platform-matrix.md`](./platform-matrix.md) 同步；按用户 2026-12-27 要求，本次只发 Release 文案，**npm 包 `description` 与市场条目简介暂不改，留待下一稿**；12-23 的中间草案标注为已被取代的历史文档。

### English

- **Milestone reminders now driven by task / verification events and state changes; the old completion-sentence path is retired**: the runtime no longer triggers milestone reminders from completion sentences in the assistant's final reply. If the reply merely says "done" or "all tests green", with no task-pass event, no unchecked-list change and no stale threshold reached, no milestone reminder is sent. At the start of every model step (`agent/pre-step`), while the goal is in progress (active and started, still has unchecked items, not waiting for the user's decision / confirmation), it evaluates "readiness reminder → stale fallback → ultra-short progress line" and keeps the one-shot failed-acceptance reminder; all four share the single exit, the same `milestone-reminder` switch and audit class. Old constants and functions (`MILESTONE_REMINDER_TEXT`, `extractCompletionSentences`, the old cooldown, etc.) remain only as compatibility exports and drive nothing at runtime; the old 179-code-point fixed text is no longer auto-injected.
- **① Readiness reminder**: reads the current session workspace's AgentTeams state read-only (`<workspace>/.agent-teams/<teamId>/team.json`; picks the valid team with `captainSessionId` equal to the current session and the largest `createdAt`; at most 200 candidates, files >4 MiB skipped, bad files degraded). Tasks bound to an unchecked target: all `completed` with an empty verdict or `pass` → ready; any `failed` / `cancelled`, or completed with a non-empty verdict other than `pass` (such as `needs_revision` / `reject`) → blocked; still any unfinished → pending. Once ready, the next model step injects one `【已达标·待确认】` (≤600 code points) naming the target and passing task ids, saying nothing is auto-ticked and acceptance still follows the existing criteria, and pointing first to `goal_milestone(action:"list")` for evidence leads and then to `accept`. At most 3 items per step, the rest wait for later. After the last actual injection it does not repeat for 4 model steps; new ready events during cooldown stay in `readyPending` and are not lost. One passing-task signature is reminded only once. A parent node with unchecked child acceptance items only hears "the bound tasks of this node passed; its child acceptance items remain unchecked" — never that the whole milestone is ready, and never a whole-milestone accept hint.
- **② Ultra-short progress line**: only on the first model step of a turn and only when the fingerprint of "unchecked list + ready targets (with passing-task signatures)" changed, one `【目标进度】` line (≤120 Unicode code points) gives `未勾 N 项`, `已达标·待确认 R 项` when ready (counting only ready targets that are themselves unchecked items — acceptance leaves or childless milestones; a ready parent with unchecked children and its children are never counted as ready) and `下一项` where it fits. A new turn with no state change sends nothing; it neither updates nor consumes reminder cooldown.
- **③ Stale fallback**: when this step sends no readiness reminder, the goal is still eligible and unchecked items remain, and at least 16 model steps have passed since the unchecked list changed / first became eligible and at least 16 since the last actual injection or stale attempt, one `【里程碑更新提醒·兜底】` (≤800 code points) lists up to 5 unchecked items (ready ones marked `[已达标·待确认]`) and asks the model to go through them under the existing criteria or tell the user honestly. It never writes any item as done; acceptance, waiver or contract changes reset the timer to the current step, and after a reminder the earliest next one is 16 steps later.
- **④ One-shot failed-acceptance reminder**: after a new rejection or acceptance-related reviewer-unavailable event, the next model step reminds once with `【里程碑未过提醒】`, wording and behaviour unchanged word for word; a persistent watermark detects new events, an old ledger first seen only records the watermark with no backfill, it is not held by cooldown and does not update `lastInjected*`.
- **State v3, one switch and one audit**: `<stateDir>/milestone-reminder.json` moves to `version: 3`, keeps step counts, cooldown and failed watermark, and adds the progress fingerprint and ready-pending / already-notified tracking (≤100 entries each), etc. Old v1/v2 files are normalised to v3, keeping existing step counts and watermark, dropping old pending reminders with no backfill. Settings still has the single row 「里程碑更新提醒」 (on by default; no UI name or hint change this round) controlling all four kinds. Turning it off only stops injection; when due it still writes `<stateDir>/injections.jsonl` (`class:"milestone-reminder"`, `injected:false`, `chars:0`, reason carrying the off note), does not update `lastInjected*`, and switching it back on never backfills. Audit line fields stay `{at, sessionId, turn, class, chars, reason, injected}`.
- **C: AgentTeams task binding → read-only 「已达标·待确认」**: adds the read-only pure module `src/task-readiness.js` and wires it into tools, state route, projection and panel. A task's `coverageOf` accepts an acceptance key (e.g. `m1/a1`, binds only that leaf), a milestone id (e.g. `m1`, binds only that node), or a reference exactly equal after normalisation (NFC + trim + collapse internal whitespace) to a milestone title / acceptance text; multiple matches are ambiguous and bind nothing, unknown references are ignored, parent and child never infect each other, and only unchecked, unwaived items of an in-progress goal are evaluated. No team, bad JSON, >4 MiB, no binding or a non-active goal all degrade quietly: no throw, no disk write, no ledger write, no new tool action or model call.
  - `goal_milestone(action:"list")`: a successful receipt carries `taskReadiness` and appends a task-linkage block after the existing `message` / `nextStep`. Ready shows `[已达标·待确认]` + passing task ids + evidence leads (inspect the bound task's actually non-empty `output` / `acceptanceResults` / `commandsRun`, etc. in the team record; `outputExcerpt` ≤160 code points) + a copyable `goal_milestone(action:"accept", …)` next step (≤300 code points). Pending shows `[待完成]`, blocked shows `[被阻止]` with the reason, and neither gets the full readiness label or accept template. The whole block is ≤2000 code points; targets that do not fit are omitted whole with a hint to use structured `taskReadiness`; with no bound items rendering is byte-for-byte the old output. A parent with unchecked child acceptance items gets canonical `nodeOnly:true`, no full label, list text "node bound tasks passed (child acceptance items remain unchecked)" and per-child acceptance steps, with no whole-milestone accept hint.
  - `goal_lifecycle`: successful `declare` (including repeat declare booked as an amendment), `amend` and `restart` receipts add `bindingGuidance` and append binding guidance at the end of `message`, teaching the model to put milestone ids / acceptance keys / exact titles or acceptance texts into an AgentTeams task's `coverageOf`; failed or rejected receipts do not carry it. Tool descriptions, inputs and action count are unchanged.
  - Panel: state payload, projection and cache pass through sanitised `taskReadiness` (malformed shapes render nothing). Only unchecked acceptance leaves or childless milestones with `state==="ready"` and `label==="已达标·待确认"` get a lightweight badge `data-role="task-readiness-badge"` (plain text 「已达标·待确认」, with `data-target-key`, `data-task-ids`, `title` stating the task basis and no auto-tick); pending, blocked, `nodeOnly` parents, checked, waived and non-active get none. It changes no `checked`, acceptance counts, progress bar, existing `data-role` hierarchy or `toggleAcceptance` write-back; `dist/client.js` is rebuilt by `node src/client.js`.
  - Safety boundary: the linkage path never calls `ledger.append`, never reuses the accept write path, never changes contract / ledger / team state or judge / rubric / checks, and calls no reviewer or closing gate. **Ready is not accepted**: ready items still count as unchecked, still face the stale fallback and closing gate, and are ticked only when the existing `accept` passes under the original criteria. `taskReadiness` is not in the state fingerprint; missing or throwing callbacks fail open.
- **DSH 0.4 minor compatibility**: `peerDependencies["@deepseek-ai/schemastery"]` is widened from `^3.18.4` to `^3.18.4 || ^3.20.2-alpha.3`, supporting old hosts and the 0.4 prerelease family; `engines.dsh` and other dependencies are unchanged, with no new dependency. The new 0.4 session event `environment/change` is ignored safely: no throw, no model-step / turn / reminder-state advance, no injection audit line, no effect on projection refresh or session-log parsing. `auxiliary-model` is explicitly not integrated: no reference, no new dependency / configuration / model call. Adds `test/host-0-4-compat.test.mjs`.
- **Tests and docs synced**: adds `src/task-readiness.js` and `test/task-readiness.test.mjs`, `test/task-readiness-tools.test.mjs`, `test/task-readiness-state.test.mjs`, `test/task-readiness-wiring.test.mjs`, `test/task-readiness-client.test.mjs`, `test/host-0-4-compat.test.mjs`; rewrites `test/milestone-reminder-wiring.test.mjs` and syncs milestone-reminder, tools, state-route, projection and evidence-script tests and scripts; the Chinese and English READMEs, this entry, [`docs/releases/v0.5.8.md`](./releases/v0.5.8.md) and [`docs/platform-matrix.md`](./platform-matrix.md) are synced; per the user's instruction of 2026-12-27, this round publishes only the Release notes — **the npm package `description` and the market listing intro are left unchanged for a later draft**; the 23 December intermediate draft is marked as superseded history.

### 验证 / Verification

- **全量自动化测试**（2026-12-27，Windows 本机，共享沙箱 `node test/support/dsh-test-sandbox/bin/dsh-sandbox.mjs run --owner dsh-goal-contract --task release-058-final-ci -- node scripts/ci-run-tests.mjs`）：`tests 3525 / pass 3524 / fail 0 / skipped 1`，`duration_ms 105564.0237`，退出 0；同命令尾随的验证报告校验通过（`2026-12-27-0.5.8-release.md`：模型配置行、窗口结论、样本冻结三项齐全）。**WSL2 Ubuntu-22.04**（`TZ=UTC`，同一仓库经 `/mnt/c/...`、沙箱 `--task release-058-final-linux`）实跑同一命令：`tests 3525 / pass 3520 / fail 0 / skipped 5`，`duration_ms 115329.384544`，退出 0，尾随报告校验通过。1 条 Windows 跳过与 5 条 WSL 跳过均为既有环境相关跳过。锁定验证窗口内的首轮因尚无本报告而触发旧报告告警，补入报告后为上述最终全绿读数；详见 [`docs/measurements/2026-12-27-0.5.8-release.md`](./docs/measurements/2026-12-27-0.5.8-release.md)。
- **文档与一致性守卫**：`check-readme-consistency.mjs` 退出 0；`docs-exempt`、`measurements-claims`、`line-endings`、`no-legacy-tool-names`、`temp-doc-gate`、`evidence-script` 共 `tests 34 / pass 34 / fail 0`，沙箱退出 0。本次发布收尾改动为文档（CHANGELOG、`docs/releases/v0.5.8.md`、`docs/platform-matrix.md`、中间草案标注、测量报告）；不改 `package.json`、README 版本行、npm 包 description、市场条目简介、运行源码或依赖。
- **远端 CI（PR #7）首轮 Windows 失败与夹具修正**：Ubuntu 与 Env independence 作业通过；Windows runner 只有 `readCaptainTeam：入参无效 / 无工作区 / 无 .agent-teams 均降级且不抛` 失败。原因是 GitHub Windows runner 的 checkout 在 `D:` 而 `os.tmpdir()` 在 `C:`，`path.relative()` 跨盘返回绝对路径，测试夹具误把它当相对路径；产品按设计返回 `no-team`，不是产品缺陷。只在 `test/task-readiness.test.mjs` 修正相对路径构造（仍验证相对根被拒），未改 `src/task-readiness.js` 或放宽断言；定向复跑 `tests 22 / pass 22 / fail 0`。修正后重新经 `ci/next` 触发 CI，最终结果以 PR #7 当前 head 的 Actions 为准。
- **真实界面**：Windows 桌面宿主 DSH 0.4.0-rc.1 真机读到插件详情页 `v0.5.8`、`当前版本 0.5.8`、`运行中`、代码来源为本地 `link:` 路径；目标契约页签真实面板读到 4 条里程碑 / 验收项与 `已完成 0/4`、`验收 0/4`。WSL2 Ubuntu-22.04 托管 Web（DSH 0.2.2-rc.2，真实 Chromium + 真实模型 `deepseek-account/deepseek-flash` High）实测任务联动徽章、就绪提醒 320 码点、进度行 81/79 码点、陈旧兜底 216 码点及工具回执；详见 [`docs/platform-matrix.md`](./docs/platform-matrix.md) 与 [`docs/measurements/task-reminder-bc-completion-20261226.md`](./measurements/task-reminder-bc-completion-20261226.md)。桌面窗口截图本轮未取得（`WINDOW_CHANGED`），证据为无障碍树原文；桌面端未复验任务徽章，Windows 宿主 `dsh web` 与原生 Linux `dsh web` 未验。

## 0.5.7 — 新里程碑更新提醒、验收员去掉输入/输出/超时上限、每会话固定具名 reviewer 子代理（2026-12-20）

> 状态：正式版 v0.5.7（2026-12-20 发布）。本版只抬补丁号（0.5.6 升到 0.5.7）。实测与真机修复见 [`docs/measurements/2026-12-20-0.5.7-reviewer-real-host.md`](./docs/measurements/2026-12-20-0.5.7-reviewer-real-host.md)；发布正文见 [`docs/releases/v0.5.7.md`](./docs/releases/v0.5.7.md)。

### 中文

- **里程碑更新提醒换用新版文案 2（179 个 Unicode 码点，逐字）**：正常「里程碑更新提醒」替换为：

  > 【里程碑更新提醒】检测到可能有工作事项已经完成了。请你自己判断：如果确实有里程碑已经完成，就及时用 goal_milestone(action:"list") 查看未勾项，再用 goal_milestone（action:"accept"，milestoneId、证据按实际填）提交验收，坚决不要把里程碑都留到最后再一次性勾选——那样用户完全看不清你的进度。

  只替换这一条正常更新提醒：触发门槛 / 完成句匹配 / 共有实词线索 / 24 模型步 + 4 turn 双冷却 / 冷却中命中当场丢弃不落盘待发 / 审计形状 / 共用开关全部不变；一次性「里程碑未过提醒」（`【里程碑未过提醒】`）逐字不动，目标创建提醒与待用户决定提醒也不动。
- **里程碑验收员（二审）去掉人为的输入 / 输出 / 超时上限**：证据命令的完整 stdout / stderr、多份证据的完整输出都送给验收员（不再截断采集输出，验收员 user prompt 不再头尾裁剪或写「中间省略」）；冻结 rubric 的评审历史不再限制轮数、证据摘要不再截短，保留全量历史与每次的当时证据全文。调用验收员不再传输出 `maxTokens`（旧的输出上限与截断加额重试删除），插件也不再为它设单次自动超时、超时上限或总时长预算，也不再用截断加额重试；只有外部传入的用户主动取消 `signal` 仍会中止并如实记「未评审」。**主模型拿到的工具失败回执仍然紧凑**（原有的单路采集截断、多证据合计截断与注入预算不变，只把全文留给验收员）。provider 自身的上下文 / 输出物理上限无法取消：截断、拒答、非法 JSON、空回复仍记「未评审」（不写 `accept`、不伪装 pass、不占补证次数、照旧记 `reviewer-down:` 欠账）。`critic.timeoutMs` 仅继续作用于漂移软信号 / 审批越界问句卡等仍保留保护的轻量二审。
- **验收员改成每个会话固定的具名 reviewer 子代理**：每个父会话首次验收时创建名为 `reviewer`（标签「里程碑验收员」）的专用零工具子代理，身份（父会话 → childId 等）持久化到 `<stateDir>/reviewer-agent.json`；同一父会话之后每轮验收（标准证据与冻结 rubric）都复用同一个身份；插件重载 / 重启时按持久化身份冷恢复同一个子代理，不新建顶替、不回退到裸模型调用。子代理服务不可用、固定身份无法恢复、本轮未正常完成或被取消时，如实记「未评审」并走原 `reviewer-down:` 欠账，绝不自动换人、绝不伪装通过。`critic.*` 模型路线只在首次创建子代理时下发，已固定身份不换模型（新会话才按新路由首建）。
- **兼容两代宿主（桌面新版 + 托管 Web 旧版）**：桌面端新版宿主用原生工具注册表空 `allow` 名单，堵住宿主 CUA 动态注入的 `cua_run_code`（实测首轮空预设会可见该工具并 fail-closed 未评审）；托管 Web 所用的旧版宿主（0.2.2-rc.2 系）没有该注册表包，自动改用空插件预设，工具可见集合改读 `definitions(agent)`，可继续 provider 改认 `prepareContinuable()` 方法。两代宿主都保留显式核验：模型可见工具非空或识别失败一律未评审，不创建带工具的验收员。
- **运行期边界如实说明**：① 评审不再设自动超时 / 总时长预算，慢模型或挂起的子代理可能让本次验收**长时间等待**，插件不会替用户掐断，**只能由用户主动取消**（外部 `signal` 透传；取消记「未评审」，不算通过）。② 首轮创建验收员子代理用 `delivery:'caller'`，不向主会话额外发完成通知；但**后续复用 / 冷恢复结束每一轮评审时**，宿主会按默认行为向主会话（lead）的收件箱投递一条「后台子代理完成」通知，当前公开 API 无法抑制，插件不声称能关掉它。③ 固定 reviewer 一旦**不可恢复**（子代理会话损坏 / 持久化身份不可用 / 宿主子代理服务缺失等），该会话后续里程碑评审会**持续记「未评审」**并走原 `reviewer-down:` 欠账，不自动换人、不自动新建顶替；需修复宿主子代理 / 会话存储或新开会话（新会话首次验收才有自己的固定身份）。
- **设置页、配置说明与文档同步**：配置项 `critic.timeoutMs` 的 schema 说明与设置页二审卡片「超时」一行改为明确只作用于漂移软信号 / 审批越界等仍保留保护的轻量二审，**里程碑验收员无自动超时**；`src/client.js` 与 `dist/client.js` 同步重建；中英 README、版本号（`package.json` 与 `PLUGIN_VERSION` 0.5.7）和本条目同步。

### English

- **Milestone update reminder switches to the new copy 2 (179 Unicode code points, verbatim)**: the normal 「里程碑更新提醒」 is replaced with:

  > 【里程碑更新提醒】检测到可能有工作事项已经完成了。请你自己判断：如果确实有里程碑已经完成，就及时用 goal_milestone(action:"list") 查看未勾项，再用 goal_milestone（action:"accept"，milestoneId、证据按实际填）提交验收，坚决不要把里程碑都留到最后再一次性勾选——那样用户完全看不清你的进度。

  Only this normal update reminder changes: trigger threshold / completion-sentence matching / shared real content clues / 24-model-step + 4-turn dual cooldown / discard-on-cooldown-hit without saving pending / audit shape / shared switch are all unchanged; the one-shot failed reminder (`【里程碑未过提醒】`) is untouched word for word, and the goal-creation reminder and pending-user-decision reminder are unchanged too.
- **Milestone reviewer (second pass) drops the artificial input / output / timeout caps**: the full stdout / stderr of evidence commands and the full output of multiple evidence items are sent to the reviewer (no capture truncation, and the reviewer user prompt is no longer head/tail-trimmed or marked "middle omitted"); frozen-rubric review history is no longer limited by round count and evidence summaries are no longer shortened — all rounds and the full evidence of each round are kept. Reviewer calls no longer pass an output `maxTokens` (the old output cap and truncation budget-boost retry are removed), and the plugin no longer sets a single-call automatic timeout, timeout cap or total time budget for it, nor the truncation budget-boost retry; only an explicitly passed user cancellation `signal` still aborts it and truthfully records "not reviewed". **The tool failure receipt for the main model stays compact** (the existing per-stream capture cap, multi-evidence total cap and injection budget are unchanged; only the reviewer gets the full text). The provider's own context / output physical limits cannot be removed: truncated or refused replies, invalid JSON and empty replies are still recorded as "not reviewed" (no `accept`, never disguised as pass, no evidence attempt used up, and the existing `reviewer-down:` debt is still filed). `critic.timeoutMs` keeps applying only to the still-protected lightweight second-pass reviews such as the soft-signal drift review and the out-of-scope approval question-card review.
- **The reviewer becomes a fixed named reviewer subagent per session**: on the first acceptance of each parent session, one dedicated zero-tool subagent named `reviewer` (label 「里程碑验收员」) is created, and its identity (parent session → childId etc.) is persisted in `<stateDir>/reviewer-agent.json`; every later acceptance in the same parent session (standard evidence and frozen rubric) reuses the same identity; after a plugin reload / restart it cold-restores the same subagent by the persisted identity — never creating a replacement and never falling back to a raw model call. When the subagent service is unavailable, the fixed identity cannot be restored, the turn does not finish normally, or the user cancels, the result is truthfully recorded as "not reviewed" and goes through the existing `reviewer-down:` debt — it never silently switches to another reviewer and never disguises a failure as pass. The `critic.*` model route is handed over only when the subagent is first created; a fixed identity does not switch models (only new sessions start on a new route).
- **Two host generations supported (new desktop + older hosted Web)**: the newer desktop host gets a native tool registry with an empty `allow` list, blocking the host CUA's dynamically injected `cua_run_code` (the first real-host run showed that tool still visible with an empty preset, and the reviewer correctly failed closed as not reviewed). The older host used by the hosted Web instance (0.2.2-rc.2 family) has no such registry package, so the plugin falls back to an empty-plugin preset, reads the visible tool list through `definitions(agent)`, and recognises a continuable provider through its `prepareContinuable()` method. Both generations keep the explicit check: a non-empty model-visible tool set or an unrecognised reviewer fails closed as not reviewed and never creates a reviewer with tools.
- **Runtime limits stated plainly**: ① Reviews have no automatic timeout or total time budget, so a slow model or a stuck subagent may make an acceptance **wait for a long time**; the plugin will not cut it off on the user's behalf — **only an explicit user cancellation** stops it (external `signal` pass-through; a cancelled review is recorded as "not reviewed", never as passed). ② The first creation of the reviewer subagent uses `delivery:'caller'` and sends no extra completion notice to the main session; however, **on each later reuse / cold-restore round**, the host's default behavior delivers a "background subagent completed" notice to the main session (lead)'s inbox when that review round ends — the current public API cannot suppress it, and the plugin does not claim to turn it off. ③ Once the fixed reviewer **cannot be restored** (subagent session damaged / persisted identity unusable / host subagent service missing, etc.), later milestone reviews in that session **keep recording "not reviewed"** and go through the existing `reviewer-down:` debt — it never silently switches to another reviewer and never automatically creates a replacement; fix the host subagent / session storage or start a new session (a new session gets its own fixed identity on its first acceptance).
- **Settings page, config description and docs synced**: the schema description for `critic.timeoutMs` and the "超时" row on the Settings second-pass card now state clearly that it applies only to still-protected lightweight reviews such as soft-signal drift / out-of-scope approval, and that **the milestone reviewer has no automatic timeout**; `src/client.js` and `dist/client.js` are rebuilt in sync; the Chinese and English READMEs, the version (`package.json` and `PLUGIN_VERSION` 0.5.7) and this entry are synced.

### 验证 / Verification

- **真机实测（Windows 桌面客户端 0.3.0-rc.4 + WSL Ubuntu-22.04 托管 Web 0.2.2-rc.2）**：两端插件页均读到 `0.5.7` 与新的 `critic.timeoutMs` 说明；真实模型会话中，桌面同一 `reviewer` 子代理连续完成三条里程碑（第 3 条在插件热重载后冷恢复同一 `childId`，`createdAt` 不变），托管 Web 同一子代理完成两条；最终回复均产出 `verdict:"pass"`。实测抓出并修复两处真机问题：新版桌面 CUA 的 `cua_run_code` 注入（空预设改为原生注册表空 `allow`）与旧版托管宿主的 `prepareContinuable` / `definitions` / 缺原生注册表包三项接口代差。完整环境、原始快照/日志、修复前后读数与限制见 [实测记录](./docs/measurements/2026-12-20-0.5.7-reviewer-real-host.md)。
- **自动化回归**：Windows 本机 `npm test` **3404 条 / 3404 通过 / 0 失败 / 0 跳过**；WSL Ubuntu-22.04 **3404 条 / 3399 通过 / 0 失败 / 5 条平台相关跳过**；`node scripts/evidence-0.5.0.mjs` **16/16 通过**、exit 0；`node src/client.js --check` 与 README 一致性检查通过。
- **真机未逐条覆盖**：用户主动取消验收员、固定 reviewer 持久化损坏/不可恢复、持久化写入失败、供应商物理截断/拒答只由假宿主单测覆盖；部署方自备 `registerPreset:false` 预设的可用性由部署方负责。宿主在后续轮次向主会话投递后台子代理完成通知的行为已在真机观察到，当前公开 API 无法关闭；完整披露见 README 与上述实测记录。

## 0.5.6 — 注入整改 v4：唯一硬拦截只剩文本重复，其余卡住信号改只提醒（2026-12-19）

> 状态：**正式版 v0.5.6**。本版只抬补丁号（0.5.5 升到 0.5.6）。发版实测与原始读数见 [`docs/measurements/2026-12-19-injection-v4-real-host.md`](./docs/measurements/2026-12-19-injection-v4-real-host.md)。

### 中文

- **唯一硬拦截只有文本重复**：同一段输出连续重复到上限（默认阈值 30，面板提供 15、30、50、75、100 这几档；旧配置里的 50 迁移保留）就在输出流里截断当前输出并结束本轮；异常红条 `text-repeat-interrupted` 保留；子代理被截断时通过 `subagent-interrupt` 通知主代理。
- **工具连续报同一个错 / 循环检测 / 空转全部改为只提醒、不拦不停**：工具同错（只认真实 `isError`，只读工具排除）与循环检测（`cua_run_code` 内部的 `cua` 子调用不计，包括宿主实测中以 `name: cua`、`method: scroll` 递入的滚动）在工具真实执行后累计，达阈值只在下一轮 pre-step 注入一句 `【轮次控制 · 软提示】`，不再拒绝调用、不再 cancel 回合；同一次调用两者同时达阈值只发工具同错一条；空转同一连续段只提醒一次、恢复后复位，不再停轮或暂停原生目标。
- **文本重复提前/事后文案并入轮次控制软提示**：提前一次（上限 − 5，至少 2 次）+ 截断后一句说明，与 toolFail / loop / idle 共用 `round-control` 内部审计 class。
- **删除旧机制**：旧 shortfall「轮次控制 · 软提示」（用户驳回 / 没达到预期）整条移除（含设置页行、`soft.shortfall` 字段、旧文案与配置迁移）；旧 stuck 强制指令（`detectStuck` / `stuckInstruction` 等）；旧按类重复 / 空转 / 检测器 / 未处理消息 / 会话开始状态行 / 待答问题陪伴提醒 / 任务通知注入；写锁纯逻辑与释放通知（`task-notice`）；`/locks` 与 `/idle-rhythm` 路由退场。
- **设置页**：轮次控制卡只提醒四行（工具连续报同一个错，可选 3 到 10；循环检测，可选 1 到 6；文本重复提醒；空转提醒），强制打断只剩文本重复一行（面板提供 15、30、50、75、100 这几档）；无卡头总闸、无节奏档；事件类开关只剩六个（`subagent-interrupt`、`recall`、`closing-list`、`milestone-reminder`、`goal-create-reminder`、`goal-ask-followup`），旧「安全提醒」卡删除；页脚口径为「轮次控制与自动续跑只有你能关；模型侧没有开关。」。
- **配置 v2 与迁移**：`stuck-config.json` 升 `version: 2`，形状 `{version, soft:{toolFail,loop,textRepeat,idle}, hard:{textRepeat}}`；旧 `interrupt.toolFail` / `interrupt.loop` / `interrupt.textRepeat` 分别迁移为新字段并保留本机旧值 6、5、50；旧 `shortfall.threshold` 与旧总闸等丢弃；`idle-rhythm.json` 停用；`injections.jsonl` 历史审计行只读保留。
- **测试与守卫**：新增 v4 行为 / 索引 / 设置页 / 软核心 / 白名单测试与「不复活」守卫；旧 shortfall / stuck / 写锁 / 旧注入测试同步清理或改写。

### English

- **Repeated text is the only hard interrupt**: when the same output repeats consecutively up to the limit (default threshold 30; the panel offers 15, 30, 50, 75 and 100; an old saved value of 50 is preserved by migration), the plugin truncates the current output stream and ends the turn; the red bar `text-repeat-interrupted` stays; a truncated sub-agent notifies the main agent through `subagent-interrupt`.
- **Same-tool-same-error / loop detection / idling now only send soft reminders**: toolFail (real `isError` only; read-only tools excluded) and loop detection (`cua_run_code` internal `cua` sub-calls excluded — including the host-observed `name: cua` / `method: scroll` shape) accumulate after the tool really ran, and at the threshold inject one `【轮次控制 · 软提示】` sentence at the next pre-step — no refused call, no cancelled turn; if both hit on the same call only the toolFail reminder is sent; idleness reminds once per continuous idle segment and resets after recovery, never stopping the turn or parking the native goal.
- **Text-repeat pre/post copy merged into the round-control soft reminder**: one advance warning (limit − 5, at least 2) plus one post-truncation explanation, sharing the internal `round-control` audit class with toolFail / loop / idle.
- **Old mechanisms removed**: the old shortfall "round control soft hint" (user rejection / not meeting expectations) is gone entirely (settings row, `soft.shortfall` field, old copy and config migration); old stuck mandatory instruction (`detectStuck` / `stuckInstruction` etc.); old per-class repeat / idleness / detector / unhandled-message / session-status-line / pending-question companion / task-notice injections; write-lock pure logic and release notice (`task-notice`); the `/locks` and `/idle-rhythm` routes are retired.
- **Settings page**: the Round control card has four soft reminder rows (same tool same error, adjustable from 3 to 10; loop detection, adjustable from 1 to 6; text-repeat reminder; idle reminder) and one hard interrupt row, Text repeat (the panel offers 15, 30, 50, 75 and 100), with no card-level master switch and no rhythm tiers; event-class switches keep only six (`subagent-interrupt`, `recall`, `closing-list`, `milestone-reminder`, `goal-create-reminder`, `goal-ask-followup`), and the old "safety reminders" card is removed; footer copy: 「轮次控制与自动续跑只有你能关；模型侧没有开关。」.
- **Config v2 and migration**: `stuck-config.json` moves to `version: 2` with shape `{version, soft:{toolFail,loop,textRepeat,idle}, hard:{textRepeat}}`; old `interrupt.toolFail/loop/textRepeat` migrate and keep this machine's 6 / 5 / 50; old `shortfall.threshold` and old master switches are dropped; `idle-rhythm.json` is no longer read or written; historical `injections.jsonl` rows stay read-only.
- **Tests and guards**: new v4 behavior / index / settings / soft-core / whitelist tests and "must not come back" guards were added; old shortfall / stuck / write-lock / old-injection tests were cleaned up or rewritten.

### 验证 / Verification

- 2026-12-19 真机实测（Windows 桌面客户端 + WSL Ubuntu-22.04 托管 `dsh web`）：两端设置页、保存 / 迁移与真实触发的新软提醒均已验证；完整过程、截图与原始读数见 [实测记录](./docs/measurements/2026-12-19-injection-v4-real-host.md)。
- Windows 本机 `node --test test/`：**3358 条 / 3358 通过 / 0 失败 / 0 条跳过**；WSL Ubuntu-22.04（TZ=UTC）：3358 条 / 3353 通过 / 0 失败 / 5 条平台相关跳过。`node scripts/check-readme-consistency.mjs` 与 `node src/client.js --check` 通过。

## 0.5.5 — 提醒与双语关键词补齐、里程碑提醒与失败判定收口（2026-12-19）

本版合并 0.5.4 之后的三批未发布改动：提醒与双语关键词补齐、里程碑提醒软文案与验收员链路修复、工具失败判定与空转识别收口。0.5.4 的内容见下一节。

### 一、提醒与双语关键词补齐（2026-12-19，最终口径）

本版按《dsh-goal-contract：提醒与双语关键词 完整实施方案（2026-12-19）》并入第二批改动（统一发布为 0.5.5）。此前《里程碑提醒改为软提醒、验收员链路与收尾闸修复》里「冷却期命中落盘待发」的口径已被本节取代——最终口径是**冷却期命中当场丢弃、不落盘待发、无新命中不补发**；上一条里的验收员链路、收尾闸与一次性未过提醒修复继续有效。

### 修了什么（用户视角）

- **目标完成后的创建提醒冻结两个 turn + 已完成分支新文案**：目标完成后 T 回合余下模型步、T+1、T+2 都不发目标创建提醒，自 T+3 起第一个正偶数轮改发逐字《目标已完成·后续提醒》——引导用 `goal_lifecycle(action:"restart")` 继续原目标、用 `goal_milestone(action:"add")` 新增里程碑、先 `goal_ask` 确认再用 `goal_lifecycle(action:"amend")` 改目标/验收，明确不再把 `declare` 当新建目标；期间 `restart` / `add` / `amend` 拉回进行中即清冻结，再次完成重新起算；旧状态无冻结起点时按首次看到 complete 的回合重新起算；其它非推进状态（未完成、paused、等你拍板、等你确认完成等）的触发时机与文案不变。状态文件新增 `completedFreezeStartTurn` / `completedAt` 白名单字段。
- **里程碑更新提醒：冷却期命中丢弃 + 中英完成句**：双冷却仍为二十四模型步且四 turn。回合末命中先判冷却，未满足则**当场丢弃**——不写待发、不排下次、不保留候选；冷却满足后只有**新的**最终回复再次命中才会在紧接的下一模型步注入一次，到点无新命中不补发。状态文件 v2 彻底移除 `pendingReminder`（旧 v1 / v2 数据带该字段读入即忽略丢弃、不恢复待发），保留 `stepSeq / lastInjectedStep / lastInjectedTurn / lastInjectedAt / pendingFailedReminder / acceptanceFailedWatermark`。中文完成句新增「验收通过」、否定词新增「未验收通过」；英文补齐完成 / 验收通过自然表达（词边界、大小写不敏感）、否定 / 未完成 / 计划词、句首助动词 / 疑问词问句、英文句号切句（避开 `v1.2` / `Node.js` / `e.g.` / `i.e.` 等）以及英文停用词 / 泛词过滤；中文原有词表与线索语义保留。
- **空转口径清理、档位 `detectFrom` 生效、强制打断前三项独立**：空转只剩等待态豁免 → 终态豁免 → 多窗口燃烧率（长窗八子轮、阈值 0.6、迟滞 0.3），硬编码的「证据式重复」层与 4/3/3/6 阈值整体删除；旧 goal_ask 固定提示旁路整套删除（含 `IDLE_ASK_CARD_PROMPT` 等旧名）。空转拦截档位的 `detectFrom` 真正生效：连续判空转达到所选档位起点才第一次提示，提示用完后的下一轮才停（「第4/5轮提示，第6轮拦截」前三次 continue、第四/五次提示、第六次停；默认档第三/四次提示、第五次停）。强制打断前三项（工具连续同错 / 循环检测 / 文本重复）不受空转清理影响，仍各自按设置阈值独立工作。
- **新增独立「待用户决定提醒」（`goal-ask-followup`，默认开启）**：设置页「插话开关（事件类）」独立一行「待用户决定提醒」，与里程碑 / 未过提醒、待答问题陪伴、空转互不替代。仅主会话：模型在最终回复末尾 500 个 Unicode 码点内问用户要不要拍板（中文句式族 + 英文直接回话 / 请求 / 条件承诺 / 选择问句 / 审批按钮词表，词边界、大小写不敏感；回执与进度汇报不算）、还没用 `goal_ask` 挂起、用户一直没回复时，在紧接的下一 turn 结束或提问后累计第十二个模型步先到者的下一模型步注入一次逐字文案（127 码点）；用户先回复 / 已挂起 / 已有待答问题则清掉不发；每个待提醒只发一次；开关关闭仍审计 `injected:false / chars:0` 并清待提醒，重开不补发；状态落盘 `goal-ask-followup.json` 跨重启保留，读失败 fail-open。
- **关键词判定的中英双语补齐与边界**：目标完成确认补英文肯定 / 否定说法并保持否定优先（`not done` 不被 `done` 抢先）与词边界；纯应答补英文常见应答（整句归一匹配，保留去标点长度<2 口径）；明确无需处理补英文短语（保留有问号不算，`nothing to do with` 习语不算）；用户不满快速预筛补英文 explicit / vague 并排除 `nothing wrong` 等；敷衍对账理由补英文整句套话。README 中英文明确声明「以下关键词判定支持中文和英文」的范围，同时如实说明英文没有同规模线上样本 / 不宣称准确率、承诺与欠账抽取的完整英文支持不在本轮范围、LLM 语义环节不是关键词表。
- **设置页与文档 / 证据同步**：注入按类开关由十四类增至十五类（末尾 `goal-ask-followup`），「空转拦截」行说明去掉旧固定提示句（现为「拦截越早越省 token 但越容易误拦，越晚越少误拦但空转多烧 token，需权衡。」），`src/client.js` 与 `dist/client.js` 同步重建；新增本轮权威需求文档 [`docs/requirements-reminder-bilingual-20261219.md`](./docs/requirements-reminder-bilingual-20261219.md)，旧需求文档冲突处标注已被本轮取代；`scripts/evidence-0.5.0.mjs` 的 `[2.3]` / `[2.4]` 同步新口径并新增 `[2.5]` 待用户决定提醒检查（共十六条），`test/evidence-script.test.mjs` 同步。

### 为什么

上一轮把里程碑冷却期命中改成落盘待发，实测里容易表现成固定每四 turn 补发一次，且旧待发会在重启后回来；本轮按已确认方案改回「冷却中命中当场丢弃、只认新的最终回复命中」。同时目标完成后的创建提醒仍叫模型 `declare` 新建、空转里混着旧层 3 证据式重复和固定 ask 卡旁路、档位起点没被读取、多处用户意图关键词只认中文——这一轮把这些口径统一到最终实现并让 README / 需求 / 证据脚本与代码一致。

### 验证与证据

`node scripts/evidence-0.5.0.mjs` 的 `[2.3]` / `[2.4]` 已按最终口径重写并新增 `[2.5]` 待用户决定提醒检查（共十六条检查），本轮真实运行退出码为 0；`node --test test/evidence-script.test.mjs test/measurements-claims.test.mjs` 通过，`node scripts/check-readme-consistency.mjs` 通过。全量自动回归、实测记录与独立审查 / 验证留档由集成关卡产出（本条目不抄写未定稿数字）。


### 二、里程碑提醒改为软提醒、验收员链路与收尾闸修复（2026-12-19）

This round implements the second batch of the 2026-12-19 plan for reminders and bilingual keywords; no version bump (`package.json` stays 0.5.5). The pending-mark wording in the previous unreleased entry is superseded by this section — the final rule is **a hit during cooldown is discarded on the spot, nothing is saved as pending, and no old hit is backfilled**; the reviewer-chain, closing-gate and one-shot failed-reminder fixes in that entry remain valid.

### What changed for users

- **Goal-creation reminder freezes for two turns after completion + completed-branch text**: after a goal is complete, the rest of turn T's model steps plus T+1 and T+2 are silent; from T+3 the first positive even turn sends the verbatim 《目标已完成·后续提醒》 — guiding the model to use `goal_lifecycle(action:"restart")` to continue the old goal, `goal_milestone(action:"add")` to add milestones, and confirm with `goal_ask` before `goal_lifecycle(action:"amend")` to change the goal or acceptance; it explicitly no longer treats `declare` as creating a new goal. A `restart` / `add` / `amend` pulling the goal back into progress clears the freeze; completing again restarts it. An old state without a freeze start treats its first sighting of complete as T; other non-progress states keep their existing timing and text. The state file gains whitelisted `completedFreezeStartTurn` / `completedAt` fields.
- **Milestone update reminder: discard hits during cooldown + Chinese/English completion sentences**: the dual cooldown stays twenty-four model steps AND four turns. At turn end a hit checks cooldown first; if not satisfied it is **discarded on the spot** — no pending mark, no scheduled retry, no candidate kept. Once cooldown is satisfied only a **new** final-reply hit is injected once on the immediately following model step; reaching the due point with no new hit sends nothing. State v2 removes `pendingReminder` completely (old v1 / v2 data carrying it is ignored and dropped on read, never restoring a pending hit), keeping `stepSeq / lastInjectedStep / lastInjectedTurn / lastInjectedAt / pendingFailedReminder / acceptanceFailedWatermark`. Chinese completion markers add 「验收通过」 and exclusion words add 「未验收通过」; English adds completion / natural acceptance expressions on word boundaries case-insensitively, negative / unfinished / plan words, sentence-initial auxiliary / question-word questions, English period splitting that protects `v1.2` / `Node.js` / `e.g.` / `i.e.`, and English stop-word / generic-word filtering; existing Chinese word lists and clue semantics are kept.
- **Idle cleanup, effective `detectFrom`, independent first three hard-interrupt items**: idleness now only has waiting exemption → terminal exemption → multi-window burn rate (long window of eight sub-rounds, threshold 0.6, hysteresis 0.3); the hard-coded evidence-repetition layer and its 4/3/3/6 thresholds are removed, and the old goal_ask fixed-prompt bypass is removed with its old names (`IDLE_ASK_CARD_PROMPT` etc.). The idle-intercept level's `detectFrom` now really takes effect: the first hint waits until the consecutive idle count reaches the chosen level's start, hints are used up one per round, and the stop happens on the round after; "hint on rounds 4/5, block on round 6" continues for the first three, hints on the fourth/fifth and stops on the sixth; the default hints on the third/fourth and stops on the fifth. The first three hard-interrupt items (same tool same error / loop detection / repeated text) are unaffected by the idle cleanup and still work independently with their own settings thresholds.
- **New independent "pending user decision reminder" (`goal-ask-followup`, on by default)**: a separate row "待用户决定提醒" on the Settings event-class switches, not replacing the milestone / failed reminder, the pending-question companion or the idle guard. Main session only: when the model asks the user for a decision within the last 500 Unicode code points of its final reply (Chinese pattern family plus English direct-reply / request / conditional-promise / choice-question / approval-button lists on word boundaries case-insensitively; receipts and progress reports do not count), has not hung the question with `goal_ask`, and the user still has not replied, it injects the verbatim text (127 code points) once on the model step after whichever comes first: the end of the immediately following turn, or the twelfth accumulated model step after asking. A user reply first / already hung / an existing pending question clears it without injection; each pending reminder is sent once; with the switch off it still writes `injected:false / chars:0`, clears the pending reminder and does not backfill when turned back on; state is persisted in `goal-ask-followup.json` across restarts and fails open on read errors.
- **Bilingual keyword coverage and honest limits**: goal completion confirmation adds English approve / reject phrases with negation priority (`not done` is never caught by `done` first) and word boundaries; pure acknowledgements add common English replies (whole-sentence normalized match, keeping the punctuation-stripped length < 2 rule); explicit no-action adds English phrases (question marks and `nothing to do with` idioms do not count); the quick user-dissatisfaction prefilter adds English explicit / vague phrases and excludes `nothing wrong` etc.; lazy ack reasons add English whole-sentence boilerplate. The Chinese and English READMEs explicitly declare the keyword judgements that support both languages, and state honestly that English has no online sample of the same scale / no accuracy is claimed, full English promise / debt extraction is out of scope this round, and LLM semantic steps are not keyword lists.
- **Settings page, docs and evidence synced**: per-class injection switches grow from fourteen to fifteen classes (`goal-ask-followup` appended), the idle-intercept note drops the old fixed-prompt sentence (now 「拦截越早越省 token 但越容易误拦，越晚越少误拦但空转多烧 token，需权衡。」), `src/client.js` and `dist/client.js` are rebuilt in sync; a new authoritative requirements document [`docs/requirements-reminder-bilingual-20261219.md`](./docs/requirements-reminder-bilingual-20261219.md) is added and conflicting old requirements are marked superseded; `[2.3]` / `[2.4]` in `scripts/evidence-0.5.0.mjs` follow the final rules and a new `[2.5]` pending-user-decision-reminder check is added (sixteen checks in total), with `test/evidence-script.test.mjs` synced.

### Why

The previous round saved a hit during milestone cooldown as pending, which in practice could look like a fixed reminder every four turns and let old pending marks return after restart; this round follows the confirmed plan back to "discard a hit during cooldown, only accept a new final-reply hit". Meanwhile the goal-creation reminder still told the model to `declare` a new goal after completion, the idle guard still mixed in the old evidence-repetition layer and the fixed ask-card bypass, the level's start was not read, and several user-intent keyword lists were Chinese-only — this round aligns the implementation, READMEs, requirements and evidence script on the final rules.

### Verification and evidence

`[2.3]` / `[2.4]` of `node scripts/evidence-0.5.0.mjs` are rewritten for the final rules and `[2.5]` (pending user decision reminder) is added — sixteen checks in total — and the script was actually run this round with exit code 0; `node --test test/evidence-script.test.mjs test/measurements-claims.test.mjs` passes and `node scripts/check-readme-consistency.mjs` passes. Full automated regression, measurements and independent review / verification records are archived by the integration gate (this entry does not duplicate provisional numbers).


### 三、工具失败判定与空转识别收口（2026-12-19）

> 注：本条中「里程碑冷却期命中落盘为待发、待发跨重启保留」的口径已被上面《提醒与双语关键词补齐（2026-12-19 第二轮，最终口径）》取代：最终为冷却期命中当场丢弃、不落盘待发、无新命中不补发，状态 v2 移除 `pendingReminder`。本条其余验收员链路 / 收尾闸 / 一次性未过提醒修复继续有效。

本次按 2026-12-19 复核方案修复「里程碑更新线」：提醒不再替模型下结论，冷却期命中不再被吞，验收员不再被 800 输出额度憋死，没过之后能再推一把，收尾闸与过期欠账口径统一。本轮不抬版本号。

### 修了什么（用户视角）

- **里程碑更新提醒改为软提醒（文案 B，逐字）**：不再出现「你刚才说的事已完成」这类硬断言，也不再点名任何里程碑 / 验收条目或拼接 `milestoneId` / `acceptanceId`。提醒只提供线索，由模型自己用 `goal_milestone(action:"list")` 核对未勾项、确认完成后再用 `goal_milestone(action:"accept")` 提交证据；提醒不对或尚未完成可直接忽略。不自动勾选、不阻断、不要求回复。旧的「一次最多提两条 / 按分数排序 / 标题截 40 字 / 单条双条两套模板」设计连同常量、函数一起删除；匹配仍检查全部未勾项，命中项只决定「要不要提醒」（不落盘、不进审计理由；审计理由列的是当时全部未勾项的 key），不再按分数排序或截断条数。触发门槛仍保留：目标 active 且存在未勾项、最终回复含明确完成句、与某个未勾项有共有实词线索。
- **冷却期命中落盘为待发，不再丢弃**：回合末命中后把待发标记写进 `<stateDir>/milestone-reminder.json`（记首次命中时的轮次 / 步数，不存标题与匹配段落；同一会话最多一条，已有待发不覆盖）。每个模型步开头先做资格预检：目标不再满足条件（非 active、无未勾项、等拍板 / 等确认完成）就清掉；冷却中保留待发、等下个模型步；满足 24 模型步 AND 4 turn 后走统一注入出口发一次并清零；开关关掉时仍写 `injected:false` 审计并清掉（不再攒着以后突然发）。待发跨重启保留；状态文件升到 v2，旧 v1 状态可直接读、新字段默认为无待发 / 无待提醒 / 水位未初始化。只有实际注入成功才更新冷却时间。
- **新增一次性的「里程碑未过提醒」**：只在新出现「验收被拒」（带验收载荷的 `reject`）或「验收相关未评审」（`debt.type === 'owed'` 且 `check` 以 `reviewer-down:` / `milestone-lock:` 开头）之后，于下一个模型步注入一次逐字文案；按持久水位识别新事件，无新事件不重复，旧账本首次只记水位、不翻旧账补提醒。它与里程碑更新提醒共用 `class:"milestone-reminder"` 和同一个设置开关，不受 24 步 / 4 turn 冷却限制、也不更新更新提醒的冷却；关掉时同样写 `injected:false` 审计。不自动勾选、不阻断、不新增模型调用。
- **验收员输出额度与截断识别**：里程碑验收员的输出上限从 800 抬到 **2048**（软信号二审 400、提问判定 200 不变）；读流时新增记录思考字数（`reasoning-delta`）与宿主结束原因（`finish.reason.kind`）。结束原因为 `max-tokens` 且正文为空 / 不合法时，明确报「输出被上限截断（思考 X 字、正文 Y 字）」（正文 0 字时注明思考占满了额度），不再误记「模型什么也没回」；正常 `stop` 且正文为空才叫空回复，被中止 / 出错各按各的。这些仍归「未评审」，绝不放行。
- **截断时自动加额重试**：某条路线第一次遇到截断类失败（到输出上限 / JSON 被截断），该路线第二次自动把额度加到 **4096**（封顶）再试；普通非法 JSON 仍按原额度重试，不加额。每条路线最多 2 次、主路线 + 兜底路线共 4 次封顶，120 秒总预算与到点即停不变，第一次就合法只调 1 次。路线、第几次、耗时、maxTokens、finish 原因、思考字数、正文字数、原文摘录上限等关键读数写入失败告警与未评审欠账证据摘要，不往工具回执里塞。
- **未评审回执说清「未评审≠被拒」**：单条与多条验收的未评审 / 验收员失效回执新增「未评审≠被拒，不占补证次数；验收员恢复或修好后，同一份证据可以原样再交」；仍明确不算完成、已记欠账、请提示用户，未评审仍然不写 `accept`、不占补证次数。
- **收尾闸用同一把尺**：`goal_lifecycle(action:"complete")` 改为复用 `collectPendingMilestoneItems` 的待办单元口径，既看带子验收条目的里程碑，也看**没有子验收条目的独立里程碑**；**旧式纯文本验收条（如 `acceptance:['跑通测试']`）落盘后同样按独立里程碑计、同受统一收尾闸约束（未勾同样拒绝 `complete` 并列入 `pendingMilestones`；老会话同样适用，不再有「旧式验收条不拦收尾」的豁免）**。还有未勾项就拒绝本次完成（不写完成记录）、逐条列出还差哪几条、写 `complete-blocked` 留痕，并提示用 `goal_milestone(action:"accept")`（带 `milestoneId`）逐条补齐；`goal_milestone(action:"waive")`（需用户批准）**只适用于带验收条目的里程碑**，**独立里程碑（无子验收条目，含旧式纯文本验收条）不能用 waive**——做不完就留着，或用 `goal_note(action:"add")` 记一条未完结事项，两类并存时按类型分别提示。带子验收的 v5 路径行为不变。
- **验收通过后自动结清过期欠账**：单条证据、多条证据、`byUser:true`、冻结判据四个 `accept` 成功出口都会按与记账时相同的身份键，把同身份的两类过期 `owed` 欠账——`reviewer-down:` 与 `milestone-lock:`——自动结清为 `done` 并留痕「该里程碑后来验收通过，过期欠账自动结清」，不删历史。未通过时它们照旧 open、照旧挡收尾；其他类型 / 身份的欠账不动，用户仍可手动结清。
- **设置页与文档同步**：设置页「里程碑更新提醒」的提示改为「里程碑可能完成、或验收被拒/未评审时，提醒你自己核对并补交验收；不会自动勾选，也不会拦你。关掉只是不再提醒。」并重建 `dist/client.js`；中英 README、权威需求文档 [`docs/requirements-milestone-reminder-acceptance-20261219.md`](./docs/requirements-milestone-reminder-acceptance-20261219.md) 与 `scripts/evidence-0.5.0.mjs` 的里程碑提醒断言同步为新口径；旧需求定稿中冲突段落已标注被 2026-12-19 复核方案取代。

### 为什么

旧实现凭「完成类词 + 共有实词」就替模型断言「你刚才说的事已完成」，点名条目却经常点错；命中候选放在内存单槽，下一个模型步开头无论是否冷却都先取走删除，冷却中直接丢弃，所以 42 轮里 10 个命中只有 4 次注入。验收员每次只给 800 输出额度，思考与正文共用，思考用光额度后正文为空被记成「空回复」，四次重试全是同一组参数；未评审回执只说换新证据，模型容易以为没救了。被拒 / 未评审之后没有后续推动；收尾闸看不到没有子验收条目的独立里程碑；验收通过后旧的 `owed` 欠账仍 open 挡住收尾。这次把提醒改成不点名的软线索并把待发落盘、给验收员足够额度并识别截断与加额重试、补上一次性未过提醒、收尾闸与欠账口径统一。

### 验证与证据

`node scripts/evidence-0.5.0.mjs` 的 `[2.3]` 已改为新口径看门狗（文案 B / 未过提醒逐字、匹配不截断不点名、待发在冷却中保留且到期发一次、未过提醒不被冷却挡住、状态 v2 与旧 v1 兼容）并退出 0；`node --test test/evidence-script.test.mjs test/client-settings-toggles.test.mjs` 通过。全量自动回归、真机 / 盲测读数与中文实测记录由本轮集成关卡留档（本条目不抄写未定稿数字）。


## 0.5.5 — Reminder and bilingual keyword completion, milestone reminder and failure-rule alignment (2026-12-19, English)

This release consolidates the three unpublished batches after 0.5.4: reminder and bilingual keyword completion, the soft milestone reminder with acceptance-reviewer chain fixes, and the unified failure definition with idle-guard alignment. The 0.5.4 content follows in the next section.

### 1. Reminder and bilingual keyword completion (second round, final)

> Note: the pending-mark wording in this entry ("a hit during cooldown is saved as pending; pending marks survive restarts") is superseded by the second-round entry above — the final rule discards a hit during cooldown, saves no pending mark, backfills no old hit, and removes `pendingReminder` from state v2. The reviewer-chain, closing-gate and one-shot failed-reminder fixes in this entry remain valid.

This change implements the 2026-12-19 review plan for the "milestone update" line: reminders no longer draw conclusions for the model, a hit during cooldown is no longer swallowed, the reviewer is no longer starved by an 800-token output budget, a failed acceptance gets a follow-up nudge, and the closing gate and expired debts share one yardstick. No version bump in this round.

### What changed for users

- **The milestone update reminder is now a soft reminder (text B, verbatim)**: the hard assertion "what you just said is done" is gone, and no milestone / acceptance item is named and no `milestoneId` / `acceptanceId` is concatenated. It only offers a hint: the model checks unchecked items itself with `goal_milestone(action:"list")` and, once genuinely done, submits evidence with `goal_milestone(action:"accept")`; if the reminder is wrong or the work is unfinished it can simply be ignored. Never auto-ticks, never blocks, asks for no reply. The old "at most two items / sort by score / truncate titles to 40 chars / separate one-item and two-item templates" design and its constants and functions are deleted; matching still checks every unchecked item, and hits only decide whether to remind (they are not persisted and do not go into the audit reason — the audit reason lists the keys of all unchecked items at that time), with no score sorting and no item-count truncation. The trigger threshold is unchanged: goal active with unchecked items, an explicit completion sentence in the final reply, and real shared content clues with some unchecked item.
- **A hit during cooldown is saved as pending instead of discarded**: after a turn-end hit, a pending mark is written to `<stateDir>/milestone-reminder.json` (turn / step of the first hit; titles and matched sentences are not stored; one per session, an existing pending mark is not overwritten). At the start of each model step eligibility is checked first: if the goal no longer qualifies (not active, no unchecked items, waiting for a decision / confirmation) the mark is cleared; while cooling down the mark is kept for the next model step; once 24 model steps AND 4 turns are satisfied it goes through the single injection exit once and is cleared; with the switch off it still writes an `injected:false` audit line and is cleared (nothing accumulates for later). Pending marks survive restarts; the state file is now v2 and old v1 files are readable directly, with new fields defaulting to no pending reminder / no pending failed reminder / watermark uninitialised. Only an actual injection updates the cooldown time.
- **New one-shot "milestone failed" reminder**: only after a new acceptance rejection (a `reject` carrying an acceptance payload) or acceptance-related reviewer-down event (`debt.type === 'owed'` and `check` starting with `reviewer-down:` / `milestone-lock:`) appears, it injects a verbatim reminder once on the next model step. New events are tracked by a persistent watermark; with no new event it stays silent, and old ledgers only record the watermark on first sight without backfilling old reminders. It shares `class:"milestone-reminder"` and the same Settings switch with the update reminder, is not held by the 24-step / 4-turn cooldown and does not update that cooldown; with the switch off it likewise writes `injected:false`. It never auto-ticks, never blocks, and adds no model call.
- **Reviewer output budget and truncation detection**: the milestone reviewer's output limit rises from 800 to **2048** (soft-signal second review stays at 400, question judging at 200); stream reading now also records reasoning characters (`reasoning-delta`) and the host finish reason (`finish.reason.kind`). When the finish reason is `max-tokens` and the text is empty / invalid, the failure says "output was cut off by the output limit (reasoning X chars, text Y chars)" (noting that reasoning used up the budget when text is 0 chars) instead of "the model returned nothing"; only a normal `stop` with empty text is an empty reply, and aborted / error are reported as such. All of these still count as "not reviewed" and never let the milestone through.
- **Automatic budget boost and retry on truncation**: when a route first hits a truncation-class failure (hit the limit / JSON cut off), that route's second attempt boosts the budget to **4096** (capped); ordinary invalid JSON retries at the original budget. Each route has at most 2 attempts and main + fallback at most 4 calls in total; the 120-second overall budget and stop-at-deadline behaviour are unchanged, and a first valid answer costs only 1 call. Key readings (route, attempt number, elapsed time, maxTokens, finish reason, reasoning chars, text chars, raw-excerpt cap) go into failure warnings and the evidence summary of the not-reviewed debt, not into the tool receipt.
- **The not-reviewed receipt says "not reviewed ≠ rejected"**: both single and multiple evidence not-reviewed / reviewer-unavailable receipts now say 「未评审≠被拒，不占补证次数；验收员恢复或修好后，同一份证据可以原样再交」; they still say the milestone does not count as done, a debt was filed, and the user should be told; a not-reviewed attempt still writes no `accept` and does not use up an evidence attempt.
- **The closing gate uses the same yardstick**: `goal_lifecycle(action:"complete")` now reuses `collectPendingMilestoneItems` and checks both milestones with sub-acceptance items and **standalone milestones without sub-acceptance items**; **legacy plain-text acceptance items (such as `acceptance:['跑通测试']`) land as standalone milestones and are bound by the same closing gate too (unchecked ones likewise refuse `complete` and are listed in `pendingMilestones`; old sessions are equally affected, and the old "legacy acceptance items do not block closing" exemption is gone)**. If anything is unchecked the completion is refused (no completion record is written), the missing items are listed one by one, a `complete-blocked` record is left for the panel, and the model is told to finish with `goal_milestone(action:"accept")` item by item (with `milestoneId`); `goal_milestone(action:"waive")` (user approval required) **only applies to milestones with sub-acceptance items**, and **standalone milestones without sub-acceptance items (including legacy plain-text items) cannot be waived** — if the work truly will not be done, leave it, or record an unfinished note with `goal_note(action:"add")`; when both kinds are pending, the hint states both by kind. The v5 path with sub-acceptance items is unchanged.
- **Expired debts are auto-settled after acceptance passes**: all four `accept` success exits (single evidence, multiple evidence, `byUser:true`, frozen criteria) use the same identity key as when the debt was filed to auto-settle the same-identity expired `owed` debts of two kinds — `reviewer-down:` and `milestone-lock:` — as `done` with the trace 「该里程碑后来验收通过，过期欠账自动结清」, keeping the history. Before acceptance passes they stay open and keep blocking close-out; other types / identities are untouched, and manual settlement still works.
- **Settings page and docs synced**: the Settings hint for 「里程碑更新提醒」 now reads 「里程碑可能完成、或验收被拒/未评审时，提醒你自己核对并补交验收；不会自动勾选，也不会拦你。关掉只是不再提醒。」 and `dist/client.js` was rebuilt; the Chinese and English READMEs, the authoritative requirements document [`docs/requirements-milestone-reminder-acceptance-20261219.md`](./docs/requirements-milestone-reminder-acceptance-20261219.md) and the milestone-reminder assertions in `scripts/evidence-0.5.0.mjs` follow the new wording; conflicting passages in the old requirements document are marked as superseded by the 2026-12-19 review plan.

### Why

The old implementation asserted "what you just said is done" from completion words plus shared content words and named items that were often wrong; candidates sat in a single in-memory slot and were taken and deleted at the start of the next model step regardless of cooldown, with hits during cooldown dropped — so of 10 matching turns out of 42 only 4 were injected. The reviewer got only 800 output tokens shared between reasoning and text; reasoning burned the budget, empty text was recorded as "empty reply", and all four retries used identical parameters; the not-reviewed receipt only suggested bringing new evidence, so the model gave up. Nothing followed up after a rejection / not-reviewed attempt; the closing gate could not see standalone milestones without sub-acceptance items; and an old `owed` debt stayed open to block close-out even after acceptance passed. This change turns the reminder into a non-naming soft hint with a persisted pending mark, gives the reviewer enough budget and truncation detection with a boosted retry, adds the one-shot failed reminder, and unifies the closing gate and debt yardstick.

### Verification and evidence

Check `[2.3]` of `node scripts/evidence-0.5.0.mjs` is now a watchdog for the new rules (verbatim text B / failed reminder, matching without truncation or naming, pending kept during cooldown and sent once when due, failed reminder not held by cooldown, state v2 with old v1 compatibility) and exits 0; `node --test test/evidence-script.test.mjs test/client-settings-toggles.test.mjs` passes. Full automated regression, real-host / blind-test readings and the Chinese measurement record are archived by this round's integration gate (this entry does not duplicate provisional numbers).


### 2. Soft milestone reminder, acceptance-reviewer chain and closing-gate fixes

这一版修的是「明明正常跑的命令，却被当成工具连续失败拦掉或被判成空转」的误报，并把轮次控制里的失败计数收成唯一一套。

### 修了什么（用户视角）

- **退出码非 0 不再算工具失败**：命令退出码非 0 只是命令结果；宿主报告调用成功（`isError:false`）时，即使输出里有 `[exit code: N]` 或结构化退出码字段，也不算失败、不产生报错签名、不算没进展。只读日志 / 普通工具输出里出现 `[exit code: 1]` 行同样不算失败。只有宿主明确报告的真实失败（`isError:true`，或旧格式里非空有效的 `error` 字段）才算工具失败；空白字符串 / `false` / `0` / 空对象这类空 `error` 字段不算。
- **被拒绝 / 被拦下的回执不算失败**：用户拒绝审批、各道闸与轮次控制自己拦下的调用，工具体没有执行 ⇒ 不喂失败计数、不打断已有链；命中清零后再出现的拒绝回执也不会把计数重新加回来。
- **工具连续失败只按「同一个会话 + 同一个工具 + 连续同一个归一化报错」累计**：时间、临时路径、耗时、编号等易变内容不同仍算同一个错；换一个错旧链断掉、新错从 1 起算；成功一次清零；取不到报错正文的未知失败不延续、不累计；不同工具各数各的。默认阈值仍为 6，设置页可调范围仍为 3 到 10；循环检测与文本重复的判据、阈值不变。
- **旧失败计数器退场**：删除了另一套「任意失败累计到阈值就用旧『【连续失败拦截】』文案拦下、且不受同一个开关管理」的独立计数器；工具连续失败只剩轮次控制这一个检测器，受同一套开关管理。旧计数器相关导出与实现一并删除。
- **空转识别对齐同一把尺**：退出码非 0 但宿主报成功的命令不再让采集层判 `ok=false` / 无进展 / 有报错签名；同一用户回合里多条这种正常命令不再被判层4燃烧率，重复执行也不再判层3同报错；真正的宿主失败重复仍会被层3 看见，同一参数同一结果的循环仍由轮次控制拦下。四层阈值、等待态、终态与提示节奏不变。
- **补修（被打断补记路径也看运行中子代理）**：上一轮被用户打断、在下一用户消息到来前补记时，此前没有带上「正在运行的子代理数」⇒ 子代理在跑时补记回合仍可能被当成空转并给出空转提醒。现在补记与正常回合收尾共用同一份来源（宿主子代理树的实时 running 状态）与同一套判定：只要名下有子代理正在运行，补记回合同样命中第 1 层等待态——不提示、不判空转、不停目标；「未处理的消息」等其它合法提醒不受影响。读取失败 / 超时仍不会冒充等待；普通无需补记的 pre-step 不做额外查询。证据将落在 `docs/measurements/idle-backfill-fix-2026-12-19.md`（由后续集成关卡产出，本条目不写未产生的读数）。
- **文案说真话**：轮次控制拦截原因写明「同一工具连续 N 次报同一个错」，跟踪器理由写明「工具「…」已连续 N 次报同一个错（阈值 X）」，异常提醒标题为「同一个工具连续报同一个错被拦截：连续 N 次（工具「…」）」，证据仍为「同一个工具连续 N 次报同一个错（配置阈值）」；N 与 X 都是真实判定值。设置页该行标题 / 说明与界面标题同步为同一个错的语义，键名、操作与阈值范围不变。

### 为什么

旧实现一边把命令退出码非 0 算成工具失败，一边用另一套独立的失败计数器按「任意失败次数」拦截；同时空转识别会按退出码或正文标记猜失败。真实使用里，正常的非零退出命令、只读日志和审批拒绝因此被误判成失败，甚至被拦停。这次统一为宿主明确报告的真实失败，并要求同一个错连续出现才累计，避免把不同的错和拒绝回执混进连续失败。

### 验证与证据

自动测试已按新口径改写旧 t102（退出码算失败）断言并新增正反对照；中英 README 与设置页说明同步。最终全量自动回归结果与真实宿主对照实测记录，以本仓 `docs/measurements/round-control-fix-2026-12-19/` 下留档的实测记录为准（本版不在此处重复抄写未定稿数字）；其中「被打断补记路径也看运行中子代理」的补充修复证据以 `docs/measurements/idle-backfill-fix-2026-12-19.md` 为准（由后续集成关卡产出）。


### 3. Unified failure definition and idle-guard alignment

This release fixes false alarms where a command that ran normally was treated as a consecutive tool failure and blocked, or judged as idling, and collapses failure counting into the single round-control implementation.

### What changed for users

- **A non-zero exit code is no longer a tool failure**: a command's non-zero exit code is only a command result. When the host reports the call as successful (`isError:false`), even if the output contains `[exit code: N]` or structured exit-code fields, the call is not a failure, gets no error signature, and still counts as progress. A read-only log or ordinary tool output that merely contains an `[exit code: 1]` line is not a failure either. Only a real failure explicitly reported by the host (`isError:true`, or a non-empty, meaningful legacy `error` field) counts as a tool failure; empty `error` fields such as blank strings, `false`, `0` or an empty object do not.
- **Rejected / blocked receipts are not failures**: when the user rejects an approval, or a gate or round control itself blocks a call, the tool body did not run ⇒ the receipt never feeds failure counting and never breaks an existing chain; after a hit resets the count, later rejection receipts cannot add the count back.
- **Consecutive tool failures only accumulate for "same session + same tool + the same normalized error in a row"**: different timestamps, temp paths, durations or request numbers still count as the same error; a different error breaks the chain and starts again at 1; one success resets the count; an unknown failure with no error text neither continues nor accumulates; different tools are counted separately. The default threshold stays 6, the settings-page range stays 3 to 10, and loop detection / repeated-text criteria and thresholds are unchanged.
- **The legacy failure counter is retired**: the separate counter that blocked on any failures reaching a threshold with the old 「【连续失败拦截】」 wording and was not governed by the same switch is removed. Consecutive tool failures now exist only in the round-control detector, governed by the same switch. The old counter's exports and implementation are deleted.
- **The idle guard uses the same failure definition**: a command with a non-zero exit code that the host reports as successful no longer makes the collector mark `ok=false`, count the round as no progress, or produce an error signature; several such normal commands in one user turn no longer trigger layer-4 burn rate, and repeating them no longer triggers layer-3 same-error repetition. Truly repeated host failures are still seen by layer 3, and loops with the same arguments and the same result are still blocked by round control. The four layers' thresholds, waiting and terminal states, and hint rhythm are unchanged.
- **Follow-up fix (the interrupted-turn backfill path also reads running subagents)**: when a turn was interrupted by the user and gets backfilled just before the next user message, the old wiring did not pass "how many subagents are currently running" ⇒ with a subagent still running, the backfilled turn could still be judged idle and receive an idle reminder. The backfill path now shares the same source (the host subagent tree's live running status) and the same verdict as a normal turn end: while a subagent is running, the backfilled turn also lands in layer-1 waiting — no idle hint, no idleness verdict, no stopping the goal; other legitimate reminders such as the unhandled-message reminder are unaffected. Failed / timed-out reads still never fake waiting, and an ordinary pre-step with nothing to backfill makes no extra query. Evidence will be recorded in `docs/measurements/idle-backfill-fix-2026-12-19.md` (produced by the later integration gate; this entry contains no unproduced readings).
- **User-facing wording matches the behavior**: the round-control block reason states "the same tool reported the same error N times in a row"; the tracker reason says the tool 「…」 has reported the same error N times in a row (threshold X); the anomaly notice title is 「同一个工具连续报同一个错被拦截：连续 N 次（工具「…」）」 and its evidence remains 「同一个工具连续 N 次报同一个错（配置阈值）」 — N and X are the real verdict values. The settings row title / description and the UI title follow the same-error semantics, while keys, interactions and threshold range are unchanged.

### Why

The old implementation treated non-zero command exit codes as tool failures while a second, independent failure counter blocked on arbitrary failure counts; the idle guard also guessed failure from exit codes or body markers. In real use, normal non-zero-exit commands, read-only logs and rejected approvals were therefore misread as failures or even stopped. This release unifies failure on what the host explicitly reports as a real failure and requires the same error to repeat consecutively, so different errors and rejection receipts no longer feed the streak.

### Verification and evidence

Automated tests have been rewritten from the old t102 exit-code-as-failure assertions to the new definition with positive and negative controls; the Chinese and English READMEs and settings copy are in sync. The final full automated regression results and real-host comparison measurements are recorded under `docs/measurements/round-control-fix-2026-12-19/` in this repository (this entry does not duplicate provisional numbers); evidence for the follow-up fix that the interrupted-turn backfill path also reads running subagents is recorded in `docs/measurements/idle-backfill-fix-2026-12-19.md` (produced by the later integration gate).

## 0.5.4 — 简化目标契约，上线两类提醒

这一版有三块用户能看到的变化：**目标契约瘦身**（去掉执行方案 / 执行文档那一套）、**新增里程碑更新提醒**、**新增目标创建提醒**；同时把重复挂在系统提示里的「Goals and milestones」静态段去掉。

### 一、目标契约更精简：执行方案整套退出，面板收成两列

- **执行方案整套移除**：契约不再接收 `plan` / `planPatch` / `execDoc` 这些参数，也不再生成、读取或展示执行方案与执行文档；不再往磁盘写执行文档或调整记录，启动时也不再清理这类旧文件。历史账本里的旧方案字段原样留在原始条目里，运行时不再读取、不再生效，也不改写原始记录。
- **面板从三列收成两列**：左「目标里程碑详情」、右「未完结事项」；原第三列「目标和里程碑变更台账」卡去掉。改动记录统一到「目标里程碑详情」卡标题右侧的「改动记录」浮窗里查看，保留「全部 / 仅主代理 / 仅子代理」三档筛选、裁剪提示与「加载全部」。
- **未完结事项以服务端归约清单为准**：服务端从完整账本按 id 归约，同一条备忘无论被召回多少次只显示一行；账本回包被裁剪时，较早的备忘也不会消失，面板不再自己扫原始条目。
- **系统临时目录里的验证脚本不算待办**：新发现的这类临时物不再记为未完结事项；历史遗留的自动结清并留痕，不进面板、不计数、不挡收尾。工作区里的文档、用户明确让记的备忘不受影响。
- **没有放宽的闸**：改范围（`allow` / `deny`）、改验收条目或目标陈述照旧需要你点头；碰不许碰的路径或跑禁止的命令仍会被当场拒绝。历史账本和旧磁盘文件不删不改。

### 二、新增里程碑更新提醒（`milestone-reminder`，默认开启）

- **什么时候提醒**：目标仍在进行中且还有未勾的里程碑 / 验收条目；助手在给你看的**最终回复**里明确说某项已完成，并且这句话与那条**仍未勾选**的条目有共有的实词线索，才会提醒一句（一次最多提两条）。只凭「完成 / 测试 / 通过 / 验证 / 修复 / 实现 / 合并 / 发布 / 上线」这类泛词不算命中；没有线索、已经勾过或不满足条件都不提醒。
- **只看最终回复文本**：不读推理过程、工具调用或工具输出；问句、否定句、或在说以后计划 / 还没做的句子不算完成句；不自动勾选，也不阻断工具或回合。
- **双冷却**：同一会话距上次**实际提醒**至少 **24 个模型步** AND 至少 **4 个 turn** 才会再次提醒（例如上次在第 t turn 提醒，t+1、t+2、t+3 都不提醒，最早 t+4 且步差 ≥24 才可能再提）；冷却中的旧完成句直接丢弃、不排队不补发；从未提醒过不冷却。模型步按会话累计，重启续算。
- **独立开关与审计**：设置页「插话开关（事件类）」新增独立一行「里程碑更新提醒」，默认勾选；关掉只停提醒，命中时仍写审计（`injected:false`、`chars:0`）但不注入。状态按会话保存（`milestone-reminder.json`）。

### 三、新增目标创建提醒（`goal-create-reminder`，默认开启）

- **什么时候提醒**：主会话或它的子会话完成一次真实交付动作（改工作区文件、跑非只读命令、对外改状态）而主会话还没有目标时，在下一个主会话模型步提醒一次；首次之后只要还没建目标，**每个新 turn 提醒一次**，直到建立目标为止——不再按模型步数冷却，同一 turn 内多步只提醒一次；模型创建好目标后立刻停止。
- **不依赖任何第三方插件**：没装 AgentTeams 也能正常提醒；纯只读调研（含只读 `run_code`）、系统临时目录里的临时脚本、普通问答与未落地讨论都不触发。
- **只提醒，不代做也不拦**：只给主会话注入；子会话的真实改动算在主会话头上，但不给子会话注入；已有目标不注入、不写该类审计；不会自动创建目标，也不会阻断工具。
- **独立开关与审计**：设置页「插话开关（事件类）」底部新增独立一行「目标创建提醒」，默认勾选（注入类共 14 类）；关闭后仍写审计（`injected:false`、`chars:0`）但不注入；状态按会话保存、重启续算，同一 turn 不重复。
- **固定文案（逐字，181 码点）**：

```
【目标创建提醒】检测到你已经开始动手干活了，但这个会话还没有目标、里程碑及对应验收，这会导致用户无法知道你后续的工作细节和进度。请主动调用 goal_lifecycle({ action: "declare", objective: "这次要做成什么", milestones: [{ title: "做完能看见的结果" }] }) 建好目标、里程碑及对应验收。
```

### 四、去掉重复的系统提示段

- 插件不再把「Goals and milestones」静态段挂到宿主的系统提示（相关常量、注册函数与调用已删除）；四条工具说明保持不变；目标创建引导由这条运行时提醒承担，不再两边重复。

### 验证与说明

- 中英文 README、设置页说明、测试与证据脚本同步；全量回归 **3508** 项全部通过（**0** 失败、**0** 跳过）。
- 真实桌面会话实际收到一次目标创建提醒并留下审计（`injected:true`、`chars:181`）；桌面设置页真实看到「目标创建提醒」与「里程碑更新提醒」两个开关默认勾选。

## 0.5.4 — Leaner goal contract and two new reminders (English)

This release brings three user-visible changes: a **leaner goal contract** (the execution-plan and execution-document layer is gone), a **new milestone-update reminder**, and a **new goal-creation reminder**. It also removes the duplicate static "Goals and milestones" system prompt section.

### 1. A leaner goal contract: execution plans retired, dashboard down to two columns

- **Execution plans are removed**: the contract no longer accepts `plan` / `planPatch` / `execDoc`; it no longer generates, reads or displays an execution plan or execution document, writes no execution document or adjustment log to disk, and no longer cleans up such legacy files at startup. Old plan fields already in the historical ledger stay untouched in their original entries; the runtime no longer reads, applies or rewrites them.
- **The dashboard goes from three columns to two**: left, "目标里程碑详情" (goal & milestone details); right, "未完结事项" (open items). The third "目标和里程碑变更台账" (goal and milestone change ledger) card is removed. Changes are now viewed in the "改动记录" (change log) modal opened from the right side of the "目标里程碑详情" card title, keeping the three filters ("全部 / 仅主代理 / 仅子代理" — all / main agent only / sub-agents only), the truncation notice and "加载全部" (load all).
- **Open items come from the server-reduced list**: the server reduces the full ledger by id, so one note shows as one row however many times it was recalled; older notes remain visible when a ledger response is truncated, and the panel no longer scans raw entries itself.
- **Validation scripts in the system temp directory are not debts**: newly detected temp artifacts of this kind are no longer booked as open items; legacy ones are settled automatically with a ledger record, excluded from the panel, not counted and never block closing. Workspace documents and notes the user explicitly asked to keep are unaffected.
- **No gate was loosened**: changing scope (`allow` / `deny`), acceptance items or the objective still needs your approval; touching forbidden paths or running forbidden commands is still refused on the spot. Historical ledgers and legacy files on disk are neither deleted nor modified.

### 2. New milestone-update reminder (`milestone-reminder`, on by default)

- **When it fires**: while a goal is still in progress and has unticked milestones / acceptance items, the assistant gets a short reminder only when its **final reply to you** clearly says something is done and that sentence shares a concrete topic clue with the unticked item (up to two items per reminder). Generic words alone ("完成 / 测试 / 通过 / 验证 / 修复 / 实现 / 合并 / 发布 / 上线" — done / tested / passed / verified / fixed / implemented / merged / released / shipped) never trigger it; no shared clue, already ticked items or other unmet conditions do not trigger it.
- **Final-reply text is the only evidence**: reasoning, tool calls and tool output are never read; questions, negations and statements about future plans or unfinished work are not completion sentences; nothing is ticked automatically and neither tools nor turns are blocked.
- **Dual cooldown**: after the last actual reminder, at least **24 model steps** AND at least **4 turns** must pass in that session (for example, after a reminder in turn t, turns t+1, t+2 and t+3 stay silent; turn t+4 is the earliest, and only with ≥24 steps since the reminder). Stale completion sentences during cooldown are dropped, never queued or replayed; a session that has never been reminded has no cooldown. Model steps accumulate per session and survive restarts.
- **Independent switch and audit**: Settings → interjection switches (event classes) gains a separate "里程碑更新提醒" (Milestone-update reminder) row, ticked by default; switching it off only stops the reminder, and a matching candidate is still audited (`injected:false`, `chars:0`) without being injected. State is per session (`milestone-reminder.json`).

### 3. New goal-creation reminder (`goal-create-reminder`, on by default)

- **When it fires**: when the main session or one of its sub-sessions completes a real delivery action (edits a workspace file, runs a non-read-only command, or changes external state) while the main session still has no goal, the model gets one reminder on its next main-session model step. After the first reminder, it fires **once per new turn** until a goal exists — no model-step cooldown and at most once per turn; it stops as soon as the model creates a goal.
- **No dependency on any third-party plugin**: it works without AgentTeams installed; read-only research (including read-only `run_code`), temporary scripts in the system temp directory, ordinary Q&A and pre-plan discussion do not trigger it.
- **It only reminds — it does not act for the model and never blocks**: only the main session receives it; real changes made by a sub-session count toward the main session but are never injected into the sub-session; if a goal already exists nothing is injected and no reminder audit is written; it never creates a goal automatically and never blocks a tool.
- **Independent switch and audit**: Settings → interjection switches (event classes) gains a separate "目标创建提醒" (Goal-creation reminder) row at the bottom, ticked by default (14 classes in total); switching it off still audits (`injected:false`, `chars:0`) but injects nothing; state is per session, survives restart, and never repeats within a turn.
- **Fixed verbatim copy (181 code points)**:

```
【目标创建提醒】检测到你已经开始动手干活了，但这个会话还没有目标、里程碑及对应验收，这会导致用户无法知道你后续的工作细节和进度。请主动调用 goal_lifecycle({ action: "declare", objective: "这次要做成什么", milestones: [{ title: "做完能看见的结果" }] }) 建好目标、里程碑及对应验收。
```

### 4. Duplicate static system prompt removed

- The plugin no longer registers the "Goals and milestones" static section on the host system prompt (its constants, register function and call are removed); the four tool descriptions are unchanged; the runtime reminder is now the only place carrying this guidance.

### Verification and docs

- Chinese and English READMEs, settings copy, tests and the evidence script are in sync; full regression: **3508** tests, all passed (**0** failed, **0** skipped).
- A real desktop session received one goal-creation reminder and recorded it in the audit (`injected:true`, `chars:181`); the real desktop Settings page showed both the "目标创建提醒" and "里程碑更新提醒" switches ticked by default.

## 0.5.3 — 2026-12-16

这一版的主轴：**目标的完成要你点头，恢复不用你点头**；另外把空转提醒、等待态、设置页文案和模型看到的使用说明一起修顺。

### 完成要你确认，恢复不用确认

- **模型说「做完了」只是「申请完成」**：目标仍是「进行中」，标成「等你确认完成」，等确认期间**自动续跑暂停**（不再一轮轮空跑、不烧 token），账本里也没有完成记录。你点确认（或在对话里明确说一句）之后才真的结案：状态变「已完成」、原生目标一并收尾、账本写完成记录（带「你是何时点的头」的凭据）。
- **你说「还没完」** ⇒ 目标继续进行中、自动续跑恢复；想再收尾时，模型会按回执**重新挂一张确认卡**，你答完它再申请一次。
- **只认你本人的明确答复**：确认必须对得上**这一次**申请、时刻必须是你**点卡或说话的那一刻**（旧卡、旧话不算数）；中文的疑问 / 反问不算点头（「做完了吗」「做完了没」「做完了吧」「可以收尾了吧」）；肯定词必须**就是整句话**——「完成了」「完成了。」「确认收尾」「收尾吧」「可以收尾了」算数，「完成了 README」「做完了这个文件」「完成了这个任务」这种汇报别的事不算。对话和卡用**同一把尺**。
- **确认卡只认照抄的那一张**：卡面必须逐字带「要不要现在收尾」；别的卡（比如改范围的批准卡）上你的「确认」不算收尾点头。点卡时点选项的短字（「确认收尾」/「还没完」）或者点整行卡面文字都认；整行里只认插件自己写的那段说明原文，你自己打的「确认收尾 —— 但还有活没干完」不算点头（会给诊断）。回执里直接写明两个选项该填的字。
- **恢复不用任何确认**（`restart`）：已结案的目标，模型调一次就回到「进行中」—— 没有批准卡、没有问句卡，**已打勾的里程碑/验收一条不丢**，账本留痕（谁、何时、为什么），原生目标一并重新激活。

### 老判定已下架：只剩一套判定

- **以前有两套判定（新的 / 老的），现在只有一套**。老判定那整套（调模型复核、结构判据、三轮语义窗口、代码层证据、盲测自检、自动核对）**已经删掉**，连设置页里那张能切档位的「检测器」卡也一起删了 —— 没有第二档可选，也没有任何入口能把它选回去。
- **判据改成四层确定性判定**（层1 等待态：只认宿主给的子代理运行状态 / 层2 终态：里程碑全做完 / 层3 证据式重复 / 层4 多窗口燃烧率），**不调模型、不猜**；外加一条消息生命周期判定（那句话这一轮没被处理就提醒一次）。提示与拦截的**节奏**没变：仍是四档可选、默认「第 3/4 轮提示、第 5 轮拦截」、停止仍要四个条件同时成立。
- **你机器上以前留下的旧配置自动迁移**：那份带 `mode` 的 `sentinel/config.json` 在读的时候就把 `mode` 去掉、其余字段原样保留（幂等、不读坏；坏文件原样不动）。以前存过的节奏档位**照旧生效**（包括那个改过名的老档位，读回来不落错档）。
- **判定的审计换了地方**：现在每次判定写在插件状态目录下的 `sentinel/audit.jsonl`（一轮两行：消息 + 空转），老判定那份 `idle-audit.jsonl` 不再产出。
- **「轮次控制 / 自动续跑 / 空转拦截只有你能关」这句话没丢** —— 它仍在设置页底部，只是不再挂在任何一张可切换的卡上。
- **界面残留专项自查（t41）**：把设置页、面板、告警条、提示文案、路由、类名逐项扫了一遍 —— 旧的判定开关 / 模式选项 / 旧标签 / 旧路由 / 旧提示词**界面上一处都不剩**（下面那条「判别力用例」钉住它）。同时清掉了两处**只服务老判定**的残留：判定里那个「模型确认」的取值（现在只有「结构判据确认 / 没确认」两种）与老路径那套「连续没进展回合数」的计数器。

### 其他改动

- **空转提醒：第 2 轮固定给一句「发 ask 卡」的提示**。连着第 2 轮判空转时，模型会收到一句固定提醒——「【空转提醒】还在正常推进就忽略本条。需要用户拍板 → 用 goal_ask(action:"ask") 挂问题卡（别在正文里干问），先做其它不用拍板的事；没别的可做就停手等回复，别把目标标成完成。」它**不占**原来那几次提示的额度、不改原有提示与拦截条件，与档位无关；一串连续没进展只给一次，有进展清零、下一段重新给。新判定下它挂在第 2 条普通提示后面同一条送出；等待态不注入也不消耗额度。
- **等待态只看宿主子代理的运行状态**：主会话名下还有子代理正在跑（宿主实时的「正在运行」状态）⇒ 一直算等待（不判空转、不提示、不拦截）——**没有时间窗、也没有轮数/时长预算**：有 running 就一直等，没有 running（含读不到 / 出错）当轮即回到正常判定，不空等。只看实时运行状态、不看任务状态；只对主会话生效（团队成员自己的会话照常判空转）；读不到就当不算等待。以前那条「最近一段时间内有派活类调用 ⇒ 等待」的猜法已整条删除 —— 工具调用记录、团队任务状态都不再是等待判据。
- **设置页「空转拦截」第一档改名**：由「第2/3轮提示，第4轮拦截」改为「**第3轮提示，第4轮拦截**」（老用户存过的选择读回来还是这一档，不会被悄悄换成默认档）；那一行说明末尾追加「第二轮会固定有一个发 ask 卡的提示。」。
- **给模型看的使用说明换成英文确认稿**：四条主工具的说明重写为英文自然表述（是什么、何时用、边界），每条不超过 1100 码点；另加一段每轮都在场的系统提示「Goals and milestones」——什么时候该立目标、及时勾里程碑、完成要你确认、恢复不用你点头。
- **失败计数按会话隔离**：连续失败的计数改成按「会话 + 工具」分别算（以前插件级一份，主会话和子代理的失败会互相累加，把还在正常干活的子代理误拦）；只读工具永不计数。（**【0.5.5 纠正】** 这套独立失败计数器已在 0.5.5 整体退场：工具连续失败统一到轮次控制的 toolFail 检测器，仍按会话 + 工具隔离，但只数同一个工具连续同一个归一化报错；历史描述保留，现行口径以 0.5.5 与 README 为准。）
- **冻结判据的模型复核能看到证据原文**：评审员现在拿到「这次提交的证据原文」和「同一验收条目最近几轮的评审记录」，并要求前后一致（上次判过、没有新证据不得无故改判不过；上次判不过、新证据直接回应了应改判过）。
- **修复：恢复（restart）的回执被宿主判「invalid output」**（真机实测抓到的）：恢复时原生目标重同步成功，回执里「原生目标那边的状态」给的是 `resynced`（原生目标已重新激活），而工具的输出契约里合法值只写了三个（completed / skipped / degraded），漏了它 ⇒ 真机上账本里恢复其实写成功了，回执却被宿主判废、模型拿不到。现在把 `resynced` 补进合法值，并让实现与声明同源（同一份取值清单出 schema 与返回值）；顺手把 `goal_lifecycle` 所有输出路径的枚举值都过了一遍输出契约（30 个场景、85 个返回值逐个实测对照输出校验表，没有别的同型洞），补了会红的守卫用例。
- **修复：恢复（restart）之后，进度条左侧的同步按钮还挂着绿色「已完成」**（真机实测抓到的）：账本里 restart 已经写成「进行中」、13/13 勾选一条没丢，可按钮仍显示「✓ 已完成」。根因是按钮的「已完成」除了看账本，还看「验收全勾完了」和「原生目标收尾了」——勾选不随 restart 清空，所以前者一直是真。现在**按钮状态以账本权威状态为唯一来源**：已完成只认账本归约出的「已完成」；恢复后显示「已同步 · 推进中」（原生目标刚重建还没跑起来时是「已同步 · 待启动」）；申请完成、等你确认显示「等你确认完成」；用户拒绝后回到「进行中」类文案（「已同步 · 推进中」/「已同步 · 待启动」），不再是「已完成」；「等你拍板」的暂停显示「同步已暂停」；原生目标已收尾而账本还说进行中（两边错位）显示「同步丢了」，不再冒称完成。面板上的同步徽标与按钮走同一个判定器、同一份账本条目；刷新后从账本重放结论一致。
- **确认通道接不上时改成「先挂着等你」（fail-closed）**：以前宿主没接完成确认通道（或询问出错）会退回 0.5.2 的老口径——模型一调 `complete` 就直接结案，完成记录里也没有你的凭据。现在不会了：问不了你就当作「你还没答复」——只写一条「申请完成（等你确认）」、目标仍是进行中、自动续跑暂停、**不写完成记录、原生目标不结掉**，回执如实说明通道不可用；等通道可用、你点头后再调一次 `complete` 才真的完成。同步收口了几处旧兜底：按钮在账本状态未知时不再退回「看验收全勾完/原生收尾」的旧口径（只保守地不显示已完成）；「等你确认完成」改由服务端按**全量账本**下发的 `completionPending` 权威标志驱动（不再只扫被裁剪的最近条目）；删掉仓内零调用的旧折叠函数；并修正「反复调同一个派活工具可能被层3 误判空转」——派活类工具不再进重复动作证据。
- **没有放宽的闸**：改范围 / 改验收 / 豁免验收仍要你确认；新增里程碑仍然不用你批准。

### 如实披露：三处陈旧的码点守卫从 1000 对齐到 1100

- 工具说明有码点上限。权威的尺子（主描述测试里的上限）是 1100，而另外三处测试还写着旧的 1000。恢复确认稿原文后的 `goal_lifecycle` 说明是 1078 码点，超过旧的 1000 ⇒ 把这三处陈旧副本对齐到 1100。**这客观上放宽了那三处守卫**，照实记在这里。
- 同一轮里文字方向是「收紧回原文」：`goal_lifecycle` 的说明从改动版（997 码点）恢复成用户确认过的原文 + 只留两处必要改动（1078 码点）；不是为了让新文案过关而临时抬尺。
- 实测四条主描述：1078 / 807 / 798 / 997 码点。全仓复查还剩两处写 1000 的守卫，量的是 `goal_milestone`（实测 807 码点，离 1000 尚远）⇒ 保留不动。

验证口径：全量 **3493** 条测试全绿（0 失败）；其中收尾确认门相关用例 **42** 条、`goal_lifecycle` 输出枚举守卫 2 条、同步按钮状态守卫 **10** 条、老判定复辟必红 **7** 条；客户端产物与源码同步。

## 0.5.3 — Closing needs your go-ahead; restarting does not (English)

The main theme of this release: **closing a goal needs your confirmation; restarting a closed one does not** — plus smoother idle reminders, waiting state, settings copy and model-facing instructions.

### Closing needs your confirmation; restarting does not

- **When the model says "done", it only requests closure**: the goal stays in progress, is marked as waiting for your confirmation and **automatic continuation pauses** (no more empty rounds, no more tokens burned); there is no completion record yet. Only after you confirm (click the confirmation card, or say so explicitly in chat) does it close for real: the state becomes complete, the native goal closes too, and the ledger writes a completion record carrying the moment you gave the go-ahead.
- **If you say "not done yet"**, the goal stays in progress and automatic continuation resumes; when it is time to close again, the model hangs a fresh confirmation card and asks you once more.
- **Only your own explicit answer counts**: the confirmation must belong to **this** request and be timestamped with **the moment you clicked or spoke** (old cards and old words do not count). Chinese questions and rhetorical questions do not count as a go-ahead ("做完了吗", "做完了没", "做完了吧", "可以收尾了吧"); the affirmative must **be the whole sentence** — "完成了", "完成了。", "确认收尾", "收尾吧", "可以收尾了" count; "完成了 README", "做完了这个文件", "完成了这个任务" (reporting something else) do not. Chat and card use the **same ruler**.
- **Only the verbatim confirmation card counts**: its question must contain "要不要现在收尾" word for word; your "确认" on some other approval card (e.g. a scope-change card) is not a closing confirmation. Clicking a card option as the short label ("确认收尾" / "还没完") or as the whole card line both work; in a whole line only the plugin's own explanation text is recognised, and your own hedge such as "确认收尾 —— 但还有活没干完" does not count (a diagnostic is returned). The receipt spells out the two option labels.
- **Restarting needs no confirmation at all** (`restart`): for a closed goal one call brings it back to in progress — no approval card, no question card, **not one checked milestone or acceptance item is lost**, the ledger records who/when/why, and the native goal is reactivated.

### The legacy verdicts are retired: one set of verdicts only

- **There used to be two sets of verdicts (new / legacy); now there is one.** The whole legacy engine (model re-checking, structural judging, the three-round semantic window, code-level evidence, the blind self-test, the automatic completion check) is **gone**, and so is the settings card that used to switch between them — there is no second tier to pick and no entry point left that could bring it back.
- **The judgement is now four deterministic layers** (layer 1 waiting — only the host's live sub-agent running status; layer 2 terminal — every milestone done; layer 3 evidence-based repetition; layer 4 multi-window burn rate), **no model, no guessing**; on top of that sits a message-lifecycle check (one reminder when your message was not handled this round). The **rhythm** is unchanged: four levels, the default "remind on rounds 3/4, intercept on round 5", and the stop still needs all four conditions at once.
- **An old configuration on your machine is migrated automatically**: the `sentinel/config.json` that still carries a `mode` field loses that field on read and keeps everything else as-is (idempotent, never corrupts the file; a broken file is left untouched). A rhythm level you picked earlier **still applies** — including the one that was renamed (it does not silently land on a different level).
- **The judgement audit moved**: every verdict is now written to `sentinel/audit.jsonl` in the plugin's state directory (two lines per turn: message + idle); the legacy `idle-audit.jsonl` is no longer produced.
- **"Round control / auto-continue / idle intercept are yours alone to turn off"** did not go away — it is still at the bottom of the settings page, just no longer hanging off a card that could be switched.
- **UI residual sweep (t41)**: the settings page, the panel, the warning bars, the reminder wording, the routes and the class names were checked one by one — the old detector switch, mode options, labels, routes and prompts are **nowhere in the UI** (a discriminating test now pins that). Two leftovers that served only the old verdicts were removed as well: the "confirmed by the model" verdict value (now just "confirmed by the structural criteria / not confirmed") and the old path's "rounds without progress" counters.

### Other changes

- **Idle reminder: a fixed "post an ask card" prompt in round 2**. On the second consecutive idle round the model gets a fixed reminder — "【空转提醒】还在正常推进就忽略本条。需要用户拍板 → 用 goal_ask(action:\"ask\") 挂问题卡（别在正文里干问），先做其它不用拍板的事；没别的可做就停手等回复，别把目标标成完成。" It does **not** consume the normal hint quota, leaves the existing hints and stop conditions unchanged, and is independent of the rhythm level; it is given once per stretch of no progress (reset when progress happens). With the new detection it rides along in the same message right after the 2nd normal hint; in the waiting state it is neither injected nor consumed.
- **The waiting state looks only at the host's live sub-agent running status**: if the main session still has sub-agents running (the host's live "running" status), the guard stays in the waiting state (no idle verdict, no hint, no stop) — **with no time window and no round/time budget**: it waits as long as something is running, and when nothing is running (including when the status cannot be read or errors out) it goes back to the normal judgement in the same round instead of idling for a while. Only the live running status counts, not task status; only the main session is affected (team members' own sessions still judge idle normally); if the status cannot be read, it does not count as waiting. The old guess based on a recent team-dispatch tool call has been removed entirely — tool-call records and team task state are no longer waiting criteria.
- **The first "idle intercept" level in settings is renamed**: from "第2/3轮提示，第4轮拦截" to "**第3轮提示，第4轮拦截**" (an existing stored choice still maps to this level, never silently switched to the default); its description now ends with "第二轮会固定有一个发 ask 卡的提示。".
- **The instructions the model sees are rewritten in English**: the four main tool descriptions are rewritten as plain English (what it is, when to use it, limits), each within 1100 codepoints; a system-prompt section "Goals and milestones" is added, present every turn — when to declare a goal, to tick milestones right away, that closing needs your confirmation and restarting does not.
- **Failure counts are isolated per session**: consecutive failures are counted per "session + tool" (previously one plugin-wide counter, where failures from the main session and from sub-agents added up and could wrongly stop a healthy sub-agent); read-only tools are never counted. (**Corrected in 0.5.5:** that independent failure counter was retired as a whole; consecutive tool failures now live only in round control's toolFail detector, still isolated per session + tool, but counting only the same tool's consecutive same normalized error. The historical note is kept; the current behavior is defined by 0.5.5 and the README.)
- **Model review of frozen criteria can see the submitted evidence**: the reviewer now receives the evidence text you submitted and the review records of recent rounds for the same acceptance item, and is asked to stay consistent (a criterion that passed is not flipped without new evidence; one that failed should flip when the new evidence answers it directly).
- **Fix: the restart receipt was rejected by the host as "invalid output"** (caught on a real host): when restarting re-synced the native goal successfully, the receipt's native-goal status came back as `resynced` (native goal reactivated), while the tool's output contract listed only three legal values (completed / skipped / degraded) and missed it — on a real host the ledger did record the restart, but the receipt was rejected by the host and the model never saw it. `resynced` is now a declared legal value, and implementation and declaration share one source (one list of values feeds both the schema and what is returned); every enum value of every `goal_lifecycle` output path has been checked against the output contract (85 return values across 30 scenarios, each checked one by one in a live audit; no other hole of the same kind), and guard tests that go red if it regresses were added.
- **Fix: after a restart, the sync button left of the progress bar still showed a green "已完成" (Completed)** (caught on a real host): the ledger already said the goal was active again and all 13/13 ticks were kept, yet the button still read "✓ 已完成". The button's "completed" looked not only at the ledger but also at "all acceptance items ticked" and "the native goal finished" — ticks survive a restart, so the first was always true. The button state now trusts only the ledger's authoritative state: "completed" means only the ledger's reduced state is complete; after a restart it reads "已同步 · 推进中" ("已同步 · 待启动" while a freshly re-created native goal has not started running yet); a completion request waiting for you reads "等你确认完成"; after you decline it returns to an in-progress wording ("已同步 · 推进中" / "已同步 · 待启动"), never "已完成"; a pause waiting for your decision reads "同步已暂停"; a native goal that has finished while the ledger still says in progress (the two out of step) reads "同步丢了" instead of claiming completion. The panel's sync badge and the button share one judge and the same ledger entries; after a page refresh the replay from the ledger gives the same answer.
- **An unavailable confirmation channel now means "keep waiting for you" (fail-closed)**: previously, when the host had no completion-confirmation channel wired up (or asking failed), closing fell back to the 0.5.2 behaviour — one `complete` call closed the goal outright, with no credential from you in the record. Not any more: if you cannot be asked, it counts as "you have not answered yet" — only a completion request is recorded, the goal stays in progress, automatic continuation pauses, **no completion record is written and the native goal is not closed**, and the receipt says the channel is unavailable. Once the channel works and you give the go-ahead, calling `complete` again closes the goal for real. A few old fallbacks were cleaned up as well: the button no longer falls back to "all acceptance ticked / native goal closed" when the ledger state is unknown (it conservatively stops showing completed); "waiting for your confirmation" is now driven by the server's full-ledger `completionPending` flag instead of scanning the trimmed recent entries; a zero-caller legacy folding helper was removed; and repeated calls to the same dispatch tool are no longer taken as idle-loop evidence (layer 3 skips dispatch tools).
- **What was not relaxed**: changing scope / acceptance / waiving acceptance still needs your confirmation; adding a milestone still needs no approval from you.

### Full disclosure: three stale codepoint guards aligned from 1000 to 1100

- Tool descriptions have a codepoint cap. The authoritative limit (in the main description test) is 1100, while three other tests still carried the old 1000. The restored confirmed wording of `goal_lifecycle` is 1078 codepoints, above the old 1000, so those three stale copies were aligned to 1100. **This objectively loosened those three guards**, recorded here as it happened.
- In the same round the wording went the other way ("tighten back to the original"): the `goal_lifecycle` description went from the edited version (997 codepoints) back to the user-confirmed original plus only the two necessary edits (1078 codepoints); the limit was not raised to let new copy pass.
- Measured: the four main descriptions are 1078 / 807 / 798 / 997 codepoints. A repository-wide recheck leaves two guards still written 1000, both measuring `goal_milestone` (measured 807 codepoints, far from 1000), left untouched.

Verification: all **3493** tests green (0 failures), including **42** cases around the closing-confirmation gate, 2 output-enum guard cases for `goal_lifecycle`, **10** sync-button state guard cases and **7** "the legacy verdicts must not come back" cases; the client artifact matches its source.

## 0.5.2 — 2026-12-13

### 目标面板的刷新与取数变「清亮」：只在可见数据变了才刷新

- **每轮结束不再无条件刷新**：以前每轮 `turn/end` 都推一次刷新信号（真实大会话里 626 条信号中有 459 条来自它，占 73%），横幅与面板各自再拉一遍全量状态。现在只有账本里出现**面板可见**的变更（提交验收、记账卡/清单变化、用户答复等）才触发；`action` / `route` / `capture-sample` 这类纯流水不再触发。
- **一次状态构建只读一遍账本**：分片账本加了读缓存（按文件 mtime/size 命中，append 后失效），同一份 5.24MB 分片从 4 次全量读降到 1 次，账本读取从 127.87ms 降到 35.8ms。
- **回包只发最近 200 条**（计数上限，不是体积上限）：默认回包从 5.432MB 降到 1.054MB（另一大会话 3.107MB → 0.729MB），并新增 `entryTotal` / `entriesTruncated` 与 `entryLimit`（0 = 全量）供台账按需加载。
- **客户端同一刷新信号只取一次数**：横幅 / 铃铛 / 进度条 / 面板共用一个按会话的取数仓库（在途去重 + 订阅），同一信号从 2 条请求降到 1 条。
- **验收完成度与逐条勾选态改由服务端按全量下发**：回包裁剪不会再让「已完成 N/M」少算；面板树用服务端下发的勾选态渲染，不再为看树补拉全量。
- **点验收勾立即生效**：修复了一个用户可见回归——回包裁剪后点验收勾要刷新页面才变；现在写成功后会取一次最新状态、用服务端全量口径重渲染（不刷新页面、也不多发请求）。

**已知边界**：

- `turn/end` 不再无条件兜底刷新 ⇒ 纯时间驱动的字段（欠账到期、stuck 计时）要等下一次可见写入才更新。
- 200 是**计数上限**，不是体积上限：真实条目平均约 4.5KB，最近 200 条本身约 1MB（空条目的地板约 0.19MB）。
- 分片读缓存按访问过的会话增长、无上限（长跑内存会随之上涨）。
- 无 sessionId / 取水位抛错时按 fail-open **多刷一次**（宁可多刷，不静默停刷）。

实测读数见 `docs/measurements/2026-12-13-refresh-gating-and-payload.md`（全量 3469 条测试 / 失败 0）。

## 0.5.1 — 2026-12-12

### 修三个「看起来没问题、其实不对」的地方

- **一句话被当成承诺记进账本（助手侧）**：以前我自己汇报进度的话（「我把它发给它了」）会被当成还没做的承诺，越积越多。这一版只认「将来时/明确承诺」的说法，并按真实账本里 31 条误记做回归门槛：**31 条误记从 13 条降到 1 条**；10 条真承诺仍能抓到 9 条；**你说的话行为完全不变**。
- **收尾时整条回执报废**：账本里还有没清的欠账时，收尾动作的回执字段不符合契约，宿主直接判非法输出——等于「有欠账就收不了尾」。现在照常返回「还有 N 条没清」并逐条列出。
- **真机路径比单测少抓**：同一句话单测能抓到、真机抓不到（句子被重新切开、句号被剥掉）。这一版让真机路径与判定同口径，并加了「新接线不许比旧接线少抓」的对照用例。

以上改动只影响「助手自己的话怎么记」，不改你说话被记录的方式。

## 0.5.0 — 2026-12-10

### 验收结构改正：里程碑为父、验收条目为子

以前契约里的验收是**一层扁平字符串**（`acceptance: ['测试通过', ...]`），分不出「哪条里程碑下面挂哪几条验收」，也没法说清「这条验收谁来判、判几次、判据是什么」。这一版把它改成**两层**：

```
里程碑「导出入口」
  └ 验收条目「点导出能出文件」
      · claim：一句话说清算什么做完
      · checks：机器能跑的命令（退出码 0 才算过）
      · judge：machine 机器检查 / model 模型复核 / human 等你拍板
      · rubric：模型复核时的评分点
```

- **机器检查优先**：有 `checks` 就先跑，跑通了不用模型再审。
- **判据看得见**：面板上每条验收条目下面一行，写着判法、没过的是哪个 check、试过几次。
- **进度拆成两个读数**：「里程碑 N/M」和「验收 N/M」分开算，不再混成一个数。
- **老契约自动迁移**：0.4.0 那种扁平数组读的时候自动变成两层结构，**磁盘上的原文一个字不改**，你不用手工改任何东西。

### 执行方案（`plan`）进契约，执行文档由方案渲染

契约里多一份执行方案：目标 / 背景 / 工作项 / 允许范围 / 不许动 / 约束 / 决定 / 风险 / 待解问题 / 改动记录。

- 面板顶栏的「执行方案」浮窗就是它的完整视图；**执行文档由方案渲染出来**，不再是另一份要人肉同步的文档。
- **改范围 / 改验收要你点头**：模型想动允许范围、禁止范围或验收条目，会被要求先把你请出来拍板，**你的原话才算批准**。
- **漂移提示**：方案里的范围与实际动过的文件对不上时，面板会提示（只提示，不拦）。

### 未完结事项：一条 note 管到底

以前「你随口说的话」「模型许的愿」「写出来没收拾的临时物」走**四套并行的账**（承诺 / 欠交付 / 尾巴 / 临时文件），同一个想法在面板上可能出现两遍。这一版合成**一条 note 记录**：

- 每条带**线索**：关键词 / 路径 / 里程碑 / 到点。
- **召回**：干活时碰上同一条线索才提，一次最多 3 条、每条不超过 80 字；同一条一轮里只提一次，整个会话提到第 4 次就不再提。**没有线索命中就一个字都不注入。**
- **召回记录**：面板「未完结事项」卡标题右边的浮窗，记着哪条在什么时候被哪条线索召回过。
- **收尾闸**：还有未结 note 时结不了案，逐条列出来；你明确说「就这样收」，用 `force` 收尾，它们会原样带进执行文档。

### 工具收口：4 个工具、13 个动作

老版本对外是 7 个工具、二十来个动作，模型经常挑错。这一版收成 **4 个工具、13 个动作**：

| 工具 | 管什么 | 动作 |
| --- | --- | --- |
| `goal_lifecycle` | 目标 + 执行方案 | `declare` / `amend` / `complete` / `status` |
| `goal_milestone` | 里程碑 + 验收条目 | `add` / `accept` / `waive` / `list` |
| `goal_note` | 未完结事项 | `add` / `list` / `settle` |
| `goal_ask` | 提问 | `ask` / `void` |

**工具名改为 `goal_lifecycle` / `goal_milestone` / `goal_note` / `goal_ask`（13 个动作不变）。**
2026-12-10 用户拍板：**保留 `goal_` 前缀**（同一族的工具一眼认得出是一套），其中 **3 个复用旧名**——`goal_milestone` / `goal_note` / `goal_ask` 都沿用了旧名里的那个词（milestone / note / ask），只有 `goal_lifecycle` 是新词（旧名 `goal` 太泛，容易和宿主的原生目标工具撞）。

老工具名**全部下线、不再注册**；老契约照常读、照常迁移。

### 追加验收照样要用户批准：不用 `confirmReplace` ≠ 不需要批准

改范围、改验收要你点头，这条现在**一条都不漏** —— 包括**追加验收**（往验收清单末尾加一条）。

以前有一句容易被读歪的话（「只加不删 → 走 `appendMilestones`」那一串）：
它后半句只说了**不会冲掉已勾的进度**，没说**不用批准**。现在这句话写死在工具的参数说明里：

- **不用 `confirmReplace` ≠ 不需要批准。** 追加验收属于「改验收」，照样要有你的批准。
- 批准只有两条路：① **回答那张问题卡**（模型挂一张卡，写清「这次要改什么、为什么改、影响哪几条」，**你的原话就是批准**）；② **你在对话里点名这次要改什么**（闸逐字对上新旧值，对得上就放行）。模型自己写的 `approvedBy`、模型自己弹的那张卡，都**不算**。
- 「新增一条里程碑」同理：`goal_milestone(action:"add")` = 新增一条验收承诺 ⇒ 同样要你点头。

### 注入清理：每回合 0 注入

以前每回合都会往对话里塞提醒（承诺申报、捕获提醒、该建目标、开工前简报、欠账汇总、目标完成……）。用户的原话是「注入我一般看不到」。这一版把它们**全部删掉**，只留五类：

| 类 | 什么时候出现 | 几次 |
| --- | --- | --- |
| 会话开始状态行 | 会话第一轮且已有契约（≤80 字） | 一次（落盘去重，重启不重复） |
| 事件型保留项 | 空转 / 文本重复 / 子代理被打断 / 轮次控制 / 待答问题 | 按事件 |
| 硬信号拒绝 | 工具调用被拒时的回执 | 按事件 |
| 收尾清单 | 结案成功后一份（≤300 字） | 一次 |
| 召回 | 碰上 note 线索时 | 按线索 |

- **审计日志**：每次判定「要不要注入」都往 `<stateDir>/injections.jsonl` 落一行，被开关关掉的也落（`injected: false`）—— 「为什么这轮没说话」永远查得到。
- **按类开关**：面板「设置」页读的是同一份文件，改了下一轮就生效。

### 面板改版

顶栏只剩「执行方案」和「设置」；下面三张卡横着并排（目标里程碑详情 / 未完结事项 / 目标和里程碑变更台账）；三个入口点开都是浮窗；里程碑为父、验收条目为子，每条带判据。

### 迁移

**不用手工改任何东西。** 老契约读的时候自动迁移成两层结构，老账本照常读；老工具名不再注册，模型看到的就是新的 4 个工具。

### 归属判定：改规则版，不再每轮调模型

以前每一轮都要问一次模型「这句话挂在哪条验收上」，模型不稳的时候会出现「一句话没有落点」。这一版改成**规则优先**：

- 明确点名某条验收、刚标记完成的那条、关键词命中、路径相同 —— 按权重取最高分，**不相加**。
- 判不出来就进队列（`low_conf`），**原话保留**，不会丢。
- 抽取失败（没有模型 / 超时 / 返回坏数据 / 字段缺失）**四种都进队列**，不再出现「既没卡也没队列」。
- 面板「抽取模型」那张配置卡仍然保留（抽取模型还兼着另外三件事）。

### 读不到就说读不到

状态、里程碑列表、备忘、收尾四条路在账本读不出来时，都会回一条**明确的失败回执**（说明读失败、这次没有写入、下一步怎么办），不再把异常直接抛给宿主、让模型什么也看不到。

### 一条命令看 14 条读数

新增 `scripts/evidence-0.5.0.mjs`：一条命令打印 14 条验收读数（迁移逐条 diff、判据冻结、连续失败升级、改范围要批准、4 工具 13 动作、注入计数、旧名残留……），任一条不满足就非零退出。**干净检出里也能跑**，谁都能一条命令复验。

## 0.5.2 — 2026-12-13 (English)

### Lighter refresh and fetch on the goal panel: refresh only when visible data changed

- **No more unconditional refresh at the end of every turn**: previously every `turn/end` pushed a refresh signal (in a real large session 459 of 626 signals came from it — 73%), and the banner and panel each fetched the full state again. Now a refresh is triggered only by a change that is **visible on the panel** (acceptance submitted, card/queue changes, user answers, and so on); pure bookkeeping kinds such as `action` / `route` / `capture-sample` no longer trigger it.
- **One ledger read per state build**: the shard ledger now caches reads (keyed by file mtime/size, invalidated on append). The same 5.24MB shard went from 4 full reads to 1, and ledger time dropped from 127.87ms to 35.8ms.
- **The response carries only the latest 200 entries** (a count cap, not a size cap): the default payload dropped from 5.432MB to 1.054MB (another large session: 3.107MB → 0.729MB), with new `entryTotal` / `entriesTruncated` fields and an `entryLimit` request parameter (0 = everything) for loading the full ledger on demand.
- **The client fetches once per refresh signal**: banner, bell, progress bar and panel share one per-session fetch store (in-flight dedupe + subscriptions), so one signal costs 1 request instead of 2.
- **Acceptance completion and per-item checked state are now computed server-side from the full ledger**: trimming no longer makes "done N/M" undercount, and the panel tree renders from the server's checked state instead of fetching the full ledger just to draw the tree.
- **Acceptance toggles take effect immediately**: fixed a user-visible regression where, after trimming, clicking an acceptance checkbox only showed up after a page refresh; a successful write now fetches the latest state once and re-renders from the server's full-ledger view (no page refresh, no extra requests).

**Known limits**:

- `turn/end` no longer refreshes as a fallback, so purely time-driven fields (debt due dates, stuck timers) update on the next visible write.
- 200 is a **count cap**, not a size cap: real entries average about 4.5KB, so the latest 200 entries are about 1MB by themselves (the empty-entries floor is about 0.19MB).
- The shard read cache grows with the number of sessions visited and has no upper bound (long-running memory grows with it).
- When the session id is missing or reading the watermark throws, the plugin fails open and **refreshes one extra time** rather than silently stopping refreshes.

Measurements: `docs/measurements/2026-12-13-refresh-gating-and-payload.md` (full suite: 3469 tests / 0 failed).

## 0.5.1 — 2026-12-12 (English)

### Three fixes for "looks fine, actually wrong"

- **A sentence was recorded as a promise when it was only a status report (assistant side).** My own progress reports ("I already sent it") were captured as outstanding promises and piled up. This release accepts only future-tense or explicit-commitment wording, with a regression gate built from 31 real false captures: **false captures drop from 13 to 1 out of 31**, while 9 of 10 real promises are still captured. **How your own words are captured is unchanged.**
- **Completion failed outright when debts were open.** With unpaid debts in the ledger, the completion receipt carried fields the host rejects, so the whole call was refused. It now returns "N items still open" and lists them.
- **The production path captured less than unit tests did.** A sentence detected in unit tests was lost in production (re-split, sentence-final punctuation stripped). Production now matches the judgement path, with a "new wiring must not capture less than the old one" comparison case.

These changes only affect how the assistant's own words are recorded, not how yours are.

## 0.5.0 — 2026-12-10 (English)

### Acceptance structure corrected: milestones are the parents, acceptance items the children

Acceptance used to be a **flat array of strings** (`acceptance: ['tests pass', ...]`). It could not say which milestones an item belonged to, nor who judges it, how many attempts it took, or what the criterion is. It is now **two levels**:

```
Milestone "Export entry"
  └ Acceptance "Clicking export produces a file"
      · claim: one sentence saying what counts as done
      · checks: commands a machine can run (exit code 0 to pass)
      · judge: machine check / model review / human — you
      · rubric: what the model review scores against
```

- **Machine checks come first**: when `checks` exist they run first, and a pass needs no model review.
- **The judgement is visible**: under every acceptance item the panel shows how it is judged, which check failed, and how many attempts there were.
- **Progress splits into two readings**: "milestones N/M" and "acceptance N/M" are computed separately.
- **Old contracts migrate automatically**: the flat 0.4.0 array becomes the two-level shape when read — **the bytes on disk are not touched**, and you have nothing to fix by hand.

### The execution plan (`plan`) joins the contract; the execution doc is rendered from it

The contract now carries an execution plan: objective / background / work items / allowed scope / must-not-touch / constraints / decisions / risks / open questions / changelog.

- The "Execution Plan" overlay on the panel's top bar is its full view; **the execution doc is rendered from the plan**, no longer a second document someone has to keep in sync by hand.
- **Changing scope or acceptance needs your approval**: when the model wants to touch the allowed scope, the denied scope or an acceptance item, it must bring you in first; **your own words are what counts as approval**.
- **Drift hint**: when the plan's scope no longer matches the files actually touched, the panel says so (a hint only, never a block).

### Outstanding items: one note record covers it all

Things you said in passing, promises the model made and temporary artifacts it left behind used to travel through **four parallel books** (promise / owed delivery / loose end / temp file), so the same idea could show up twice on the panel. They are now **one note record**:

- Every note carries **cues**: keywords / paths / milestones / a due time.
- **Recall**: only when the current work touches the same cue — at most 3 notes, 80 characters each; a note is mentioned once per turn and stops after the 4th mention in a session. **With no cue hit, nothing is injected at all.**
- **Recall log**: the overlay on the "Outstanding Items" card title records which note was recalled, when, and by which cue.
- **Closing gate**: a goal cannot be closed while notes are still open, and they are listed one by one; if you explicitly say "close it as is", use `force` and they are carried into the execution doc unchanged.

### Tool surface collapsed: 4 tools, 13 actions

The old surface was 7 tools with roughly twenty actions, and the model kept picking the wrong one. It is now **4 tools and 13 actions**:

| Tool | Owns | Actions |
| --- | --- | --- |
| `goal_lifecycle` | Objective + plan | `declare` / `amend` / `complete` / `status` |
| `goal_milestone` | Milestones + acceptance items | `add` / `accept` / `waive` / `list` |
| `goal_note` | Outstanding items | `add` / `list` / `settle` |
| `goal_ask` | Questions | `ask` / `void` |

**The tool names are now `goal_lifecycle` / `goal_milestone` / `goal_note` / `goal_ask` (the 13 actions are unchanged).**
Decided by the user on 2026-12-10: **keep the `goal_` prefix** so the family is recognisable at a glance, and **three of the four reuse an old name's own word** — `goal_milestone` / `goal_note` / `goal_ask` each keep milestone / note / ask. Only `goal_lifecycle` is a new word, because the old bare `goal` was too generic and collided with the host's native goal tools.

The old tool names are **gone and no longer registered**; old contracts still read and still migrate.

### Appending acceptance needs approval too: not needing `confirmReplace` is not the same as not needing approval

Changing the scope or the acceptance needs your nod, and that now covers **appending** acceptance as well (adding one more entry at the end of the list).

One sentence used to be misread: "append-only → use `appendMilestones` … no `confirmReplace` needed". The first half was right; the second only said that already-checked progress is not wiped — it never said that no approval is needed. The rule now lives in the tool's parameter description:

- **Not needing `confirmReplace` is not the same as not needing approval.** Appending acceptance is still changing the acceptance, so it still needs your approval.
- There are exactly two ways to get it: ① **answer the question card** (the model hangs a card saying what changes, why, and which entries are affected — **your own words are the approval**); ② **name the change in the conversation** (the gate compares the new and old values word for word and lets it through when they match). An `approvedBy` the model wrote itself, or a card the model raised itself, counts for nothing.
- "Add one more milestone" is the same thing: `goal_milestone(action:"add")` adds an acceptance promise ⇒ it needs your nod too.

### Injection cleanup: zero per-turn injection

The plugin used to push reminders into the conversation every turn (promise declaration, capture reminder, should-create-goal, pre-flight brief, debt summary, goal-done …). In the user's words: "I usually don't even see the injections." They are **all removed**; only five classes remain:

| Class | When it appears | How often |
| --- | --- | --- |
| Session status line | First turn of a session, and only when a contract exists (≤80 chars) | Once (deduplicated on disk; a restart does not repeat it) |
| Event-type keepers | Idle loop / repeated text / sub-agent interrupted / round control / pending questions | Per event |
| Hard-signal rejection | The receipt of a refused tool call | Per event |
| Closing list | One after a successful close-out (≤300 chars) | Once |
| Recall | When a note's cue is hit | Per cue |

- **Audit log**: every decision about whether to inject appends a line to `<stateDir>/injections.jsonl`; classes switched off also log a line with `injected: false` — so "why was it silent this turn" is always answerable.
- **Per-class switches**: the "Settings" page reads the same file, and a change takes effect on the next turn.

### Panel redesign

The top bar has just "Execution Plan" and "Settings"; three cards sit side by side below it (Goal Milestone Details / Outstanding Items / Goal and Milestone Change Ledger); all three entries open as overlays; milestones are parents with acceptance items as children, each carrying its judgement.

### Migration

**Nothing to fix by hand.** Old contracts migrate to the two-level shape when read and old ledgers still read; the old tool names are no longer registered, so the model only ever sees the new 4 tools.

### Goal attribution: rule-first, no per-turn model call

Previously every user turn asked the model "which acceptance item does this sentence belong to?", and when the model was unavailable the sentence had no landing spot. This release switches to **rule-first**:

- explicit naming, the item just accepted, keyword hits, and path overlap are scored by weight — **highest wins, no summing**.
- when it cannot decide, the sentence goes to a queue (`low_conf`) and the original text is kept.
- all four extraction failures (no model / timeout / bad JSON / missing field) write a queue entry, so a sentence is never silently dropped.
- the "extraction model" settings card stays (the extraction model also serves three other purposes).

### Read failures are reported

Status, milestone list, notes and completion now return an explicit failure receipt when the ledger cannot be read (what failed, that nothing was written, and what to do next) instead of throwing to the host.

### One command, 14 readings

`scripts/evidence-0.5.0.mjs` prints one line per acceptance reading (migration diff, frozen criteria, escalation, approval-required changes, 4 tools / 13 actions, injection counts, legacy-name residue, ...) and exits non-zero if any line fails. It also runs in a clean checkout, so anyone can re-verify with a single command.


## 0.4.0 — 2026-12-08

### 检测子系统重做：新判定直接接管默认，新检测器只看「有没有新进展」

这一版把「消息处理」与「空转」两套判定**从里到外重做了一遍**。起因是老的空转哨兵误报太多：把「账本这一轮没写入」当成没进展、把「挂着一个等你拍板的问题」当成停滞、把「连续 N 轮」单独当成一条判据 —— 于是**用户明明在等人类拍板、或者明明在写东西，插件也会说它在空转**。

新的判法分两层：

**消息生命周期（8 种处理证据）** —— 判定「你那句话被处理了没有」，看的是**行为**而不是猜：

| 证据 | 意思 |
| --- | --- |
| 正文回答 | 模型用正文回答了 ⇒ 已处理 |
| 工具成功 | 工具调用成功 ⇒ 已处理 |
| 写落地 | 有写入落地 ⇒ 已处理 |
| 派活 | 派了活给别人 ⇒ 已处理 |
| 提问 | 向你提问 ⇒ 算推进（**等你拍板不是空转**） |
| 纯应答 | 你只回「好 / 嗯」⇒ 豁免，不提醒 |
| 同句重提 | 你把同一句又说一遍 ⇒ 按新消息记 |
| 被老闸打断 | 那一轮被拦下了 ⇒ 补记进审计，不当没发生 |

**四层空转（逐层收窄，命中即停）**：

| 层 | 判什么 |
| --- | --- |
| 层 1 | **等待态**：刚派了活、在等人 ⇒ 判「在等」，不判空转 |
| 层 2 | **终态**：契约的事都做完了 ⇒ 判「做完了」，不是空转（文案里也不出现「空转」二字） |
| 层 3 | **证据式重复**：同一动作 → 同一报错反复出现，或连续自说自话 ⇒ 这才是空转 |
| 层 4 | **双窗迟滞**：长窗（8 轮）燃烧率高 **且** 短窗（最近 1 轮）仍无推进才提示；恢复阈值 0.3，迟滞保持 —— 治一惊一乍 |

★ **不再**单独用「账本无写入」「挂起待答问题」「连续 N 轮」当判据 —— 那三条正是老口径误报的主要来源。

### 新检测默认直接生效，设置里可以切回老判定

按你的拍板，**新判定默认接管**（不再长时间影子双跑）。设置页多了一张**「检测器」卡**（与二审 / 抽取模型 / 轮次控制并列）：

- 卡上显示当前档位：**新判定** / **老判定**，以及一句话口径说明；
- 一个按钮切换（`切到老判定` / `切到新判定`），切换**先落盘再热生效**，重启后仍保持；
- **只有你本人能关** —— 代码里没有任何自动切换或自动关闭的路径；
- 切不过去时会说清原因（跨源 / 模式非法 / 写盘失败 / 连不上），并说「这次没切」，不会假装成功。

两档**同一时刻最多一个来源注入** —— 新旧提醒不会同时插进会话。

### 勾不上时：面板上有一行诊断 + 三个下一步

以前勾不上只给你一句「证据没通过」。现在面板「接下来做什么」列里，每条被拒的验收/里程碑都有**一行诊断**：

- **一个分类徽标**（环境失败 / 证据太脆 / 证据与结论不对应 / 验收写太硬 / 真没干完 / 二审没评审 / 原样重交 / 验收被改过 / 读不出来）；
- **一句「为什么」**（人话，例如「命令没跑起来（环境问题），不是活没干。」）；
- **三个下一步**，每个都带**真实工具名与参数提示**：补证 / 改措辞 / 弃 / 偏差流程。

分类与下一步跟服务端**逐条同源**（面板与服务端 11 类 × 3 动作 = 33 条 id 与文案完全一致），服务端一旦在记录里带上分类，面板自动用服务端的。

真失败时**下一步里一个「勾」字都没有** —— 不会诱导你给没干完的活签字。

### 可证伪预检：声明契约时就告诉你这条标准能不能证

`declare` / `amend` 返回里多一段**预检**（只提示、**不拦**）：一条验收里塞了多件事、写成实现细节、或者说法不可证，都会当场指出并给改写建议（例如「拆成多条里程碑各自判」）。预检**从不阻断** —— 你的标准你说了算。

### 正式偏差单：标准本身有问题时的正式出口

补证连续到上限时，插件**自动登记一张正式偏差单**（不再只有「补证 → 改措辞 → 弃」三条出路）：

- 面板「未完结事项」列里可见：**原因 + 状态（待复审 / 已复审 / 已结案）+ 期限**，点「展开」才显示补偿证据与期限，到期标红「已到期」；
- 它**只是记录**：不写验收、**不算完成**、不占补证次数、不改契约；
- 后来真的补证通过了，那张单会**自动结案**（不留与事实相反的 open 单）。

### 二审说清原因，也允许弃权交人

二审的退回理由现在要求**可执行**：缺哪条读数、下一条跑什么命令，都写清楚，并给反例。**「需要人来拍板」不再伪装成技术结论** —— 那叫**弃权交人**，面板与回复里会明写「【二审已弃权交人】」和下一步。

### 影子模式只保留为可选记录

对比模式**不再是默认**、也不再长时间双跑；它只作为**可选的记录**留着（想比的时候自己开）。

★ **实测读数**（全部来自 WSL 托管 web 真机；原始记录在 `docs/measurements/`）：

- 全量单测 **2528 → 2834 项，0 失败**（收口读数见 `docs/measurements/2026-12-08-sentinel-v2-final.md`）；
- 验收拒绝分类准确率 **126/126 = 100%**（`docs/measurements/2026-12-08-accept-classification-verify.md`）；
- 新检测真机复验：终态 / 重复层各一条真实命中（`docs/measurements/2026-12-08-web-detection-verify-t87e.md`）；
- 勾不上诊断 + 预检 + 偏差单真机（`docs/measurements/2026-12-08-web-acceptance-diagnosis-round4.md`）；
- 既有功能全量回归 **8 pass / 1 部分 / 1 未证**（`docs/measurements/2026-12-08-web-regression-c.md`）。

⚠ **三项未证（不是「已验证」）**：① **等待态**真机不可造 —— web profile 缺 `dsh-agent-teams`，没有派活类工具；② **欠账「不追究了」控件**在本 web 布局未挂载（DOM 计数 0）；③ **首次引导卡**前提不成立（`onboarding.json` 已 `seen:true`，未动该标记）。
⚠ **桌面端本轮未实测**：所有真机读数来自 **WSL 托管 web（dsh 0.2.2-rc.2）**，桌面端是 0.2.2-rc.5 ⇒ **web 读数不代表桌面端**。桌面实例、桌面 profile 与主工作树本轮一律未动。

### The detection subsystem was rebuilt — the new rules take over by default

This release rebuilds both "was your message handled?" and "is it spinning?" from the inside out. The old idle sentinel cried wolf: it treated "nothing was written to the ledger this round", "a question is waiting for you", and "N consecutive rounds" as standalone evidence of idleness — so the plugin claimed idleness while you were waiting for a human decision or actively writing code.

The new model has two layers:

**Message lifecycle (8 kinds of handling evidence)** — decides from **behaviour**, not guesses:

| Evidence | Meaning |
| --- | --- |
| Answered in prose | the model answered in prose ⇒ handled |
| Tool succeeded | the tool call succeeded ⇒ handled |
| Wrote something | something was written ⇒ handled |
| Delegated | work was handed to someone else ⇒ handled |
| Asked you | it asked you a question ⇒ counts as progress (**waiting on you is not idleness**) |
| Bare acknowledgement | you only said "ok" / "嗯" ⇒ exempt, no reminder |
| Same sentence again | you repeated yourself ⇒ booked as a new message |
| Interrupted | the turn was cut short ⇒ back-filled into the audit, not treated as "nothing happened" |

**Four idle layers (narrowing, first hit wins)**:

| Layer | What it decides |
| --- | --- |
| 1 | **Waiting**: work was just delegated, a human is expected ⇒ "waiting", never idle |
| 2 | **Terminal**: the contract is done ⇒ "finished", not idle (and the wording never says "idle") |
| 3 | **Evidence-based repetition**: the same action → the same error repeating, or consecutive talking-to-yourself ⇒ *this* is idleness |
| 4 | **Two-window hysteresis**: only prompt when the long window (8 rounds) burn rate is high **and** the short window (last round) still shows no progress; recovery threshold 0.3, hysteresis holds ⇒ stops the flapping |

★ "Nothing written to the ledger", "a pending question", and "N consecutive rounds" are **no longer standalone criteria** — those were the main sources of the old false positives.

### The new detection takes over by default; you can switch back in settings

Per your decision, the **new rules take over by default** (no more long shadow runs). Settings gains a **"检测器" (Detector) card**, alongside the reviewer / extraction model / round control cards:

- it shows the current mode — **新判定** (new) or **老判定** (legacy) — with a one-line explanation;
- one button switches between them (written to disk **before** it takes effect, and it survives a restart);
- **only you can turn it off** — there is no automatic switch or auto-disable anywhere in the code;
- when a switch fails it says why (cross-origin / illegal mode / write failure / unreachable) and says "this switch did not take effect" rather than pretending to have succeeded.

In both modes **at most one source injects at a time** — the new and old reminders never both land in the same turn.

### When a check can't be ticked: a diagnosis line plus three next steps

Previously you got one sentence ("evidence did not pass"). Now every rejected acceptance item or milestone gets **one diagnosis line** in the panel's "what to do next" column:

- a **category badge** (environment failure / brittle evidence / evidence doesn't match the conclusion / standard too hard / genuinely not done / reviewer didn't review / verbatim resubmit / standard was changed / can't tell);
- **one sentence saying why**, in plain words ("the command didn't run — that's an environment problem, not unfinished work.");
- **three next steps**, each with a **real tool name and parameter hints**: fix it / reword it / waive it / file a deviation.

The categories and next steps come from the **same source as the server** (11 categories × 3 actions = 33 entries, ids and wording identical), and the panel automatically prefers the server's classification once the server writes it into the record.

On a genuine failure **not one of the next steps contains the word "tick"** — it never nudges you to sign off on unfinished work.

### Falsifiable preflight: told at declaration time whether a criterion can even be proven

`declare` / `amend` now return a **preflight** section (advice only, **never blocking**): a criterion that bundles several things, one written as an implementation detail, or one that cannot be proven is called out on the spot with a concrete rewrite (e.g. "split it into several milestones"). The preflight **never blocks** — your standard, your call.

### Formal deviation records: the official exit when the criterion itself is wrong

When re-supplementation hits its limit, the plugin **files a formal deviation record** (instead of offering only "re-supply → reword → waive"):

- it is visible in the panel's "outstanding items" column: **reason + status (awaiting review / reviewed / closed) + deadline**; expanding shows the compensating evidence and the deadline, and overdue ones are flagged in red;
- it is **only a record**: it never ticks an acceptance, **never counts as done**, never consumes a re-supply attempt, and never changes the contract;
- if you later supply passing evidence, the record **closes automatically** (no open record left contradicting reality).

### The reviewer now says why — and may abstain to a human

Reviewer rejection reasons must now be **actionable**: which reading is missing and what to run next are spelled out, with counter-examples. **"A human needs to decide" is no longer dressed up as a technical verdict** — that is an **abstention to a human**, and both the panel and the reply say "【二审已弃权交人】" plus the next step.

### Shadow mode survives only as an optional record

The comparison mode is **no longer the default** and no longer runs in parallel for long; it survives as an **optional record** you can turn on when you want to compare.

★ **Measured readings** (all from the WSL-hosted web instance; raw records in `docs/measurements/`):

- full unit suite **2528 → 2834 items, 0 failing** (closure readings in `docs/measurements/2026-12-08-sentinel-v2-final.md`);
- rejection-classification accuracy **126/126 = 100%** (`docs/measurements/2026-12-08-accept-classification-verify.md`);
- real-machine re-verification of the new detection: one genuine hit each for the terminal layer and the repetition layer (`docs/measurements/2026-12-08-web-detection-verify-t87e.md`);
- diagnostics + preflight + deviations on the real machine (`docs/measurements/2026-12-08-web-acceptance-diagnosis-round4.md`);
- full regression of existing features **8 pass / 1 partial / 1 unproven** (`docs/measurements/2026-12-08-web-regression-c.md`).

⚠ **Three unproven items** (not "verified"): ① the **waiting** layer cannot be constructed on the machine — the web profile lacks `dsh-agent-teams`, so there are no delegation tools; ② the debt **"don't pursue this"** control is not mounted in this web layout (DOM count 0); ③ the **first-run guide card** has a false premise (`onboarding.json` is already `seen:true`; that flag was left untouched).
⚠ **The desktop client was not tested this round**: every real-machine reading comes from the **WSL-hosted web instance (dsh 0.2.2-rc.2)** while the desktop is 0.2.2-rc.5 ⇒ **web readings do not represent the desktop**. The desktop instance, the desktop profile and the main worktree were left untouched.

## 0.3.1 — 2026-12-08

### 「强制打断」这次是真的打断了；另外补了一条「先提醒、再打断」

这一版修的是四个用户当场报上来的问题，共同点都是**说得比做得多**：界面说「已强制打断」，实际只截了一段输出或只拒了一次调用，这一轮照旧往下跑。

| 你会遇到的情况 | 以前 | 现在 |
| --- | --- | --- |
| 输出连续重复 | 弹「已强制打断」，但同一秒就开了下一步继续干 | 这一轮**真的结束**；浮窗照旧；下一轮开头模型会收到「你刚才被判重复、别再刷」的说明 |
| 同一个工具连续失败 / 原地打转 | 只拒绝这一次调用，然后计数清零，模型换个参数继续试 | 先挡住这次调用（文件不写、命令不跑）→ 弹浮窗 → **真正中止这一轮**；你排队没处理的话保留，回一句「继续」就能接着干 |
| 三个检测器同时开着 | 谁命中就把另外两个的计数也清零（互相降级） | **各算各的账**：命中哪个只清哪个，另一个的累计原样保留 |
| 快到阈值了 | 没有任何预告，直接到点截断 | **阈值前 5 次先提醒一次**（默认 50 → 第 45 次），不截断、不打断；提醒用独立的「预警」类型，不会冒充「已强制打断」 |
| 二审选了「加上大模型复核」 | 重启 / 插件重载后自己退回「只用代码核对」 | 读盘补上漏掉的开关字段，**重启不再回退**；另修了「改个模型就把开关整条抹掉」的写盘问题 |
| 点过「知道了」的打断提示 | 过一会儿又弹一条（其实是队列里下一种打断顶上来了） | 点一次**把这一批一起关掉**；浏览器没存上时红条不消失，并说明「这条没记住」 |

**默认重复阈值从 30 改成 50**：30 次在「交替写别的行 + 连续刷同一句」的形态下容易过早命中。这只改**默认值**，你在设置页里自己配的数字不受影响。

验收：全量 2514 → 2528 项通过、0 项失败；代码图谱复核越界 0 项。

### Interrupts now really stop the turn — plus a warning five repeats before the limit

This release fixes four issues reported in the field. They share one root: the UI promised more than the code did — it said "forced interrupt" while only cutting one message or refusing a single tool call, and the turn kept running.

| What you used to see | Before | Now |
| --- | --- | --- |
| Repeated output | A "forced interrupt" banner, but the next step started in the same second | The turn **really ends**; the banner stays; the next turn receives a "you were flagged as repeating, stop" note |
| Same tool failing over and over / going in circles | Only that one call was denied, then counters reset and the model tried again | The call is blocked (no file write, no command run) → banner → **the turn is really aborted**; queued work is preserved, reply "continue" to resume |
| All three detectors enabled | Whichever fired first also reset the other two counters | **Each keeps its own count**; firing one resets only its own |
| Just before the threshold | No warning, cut off at the limit | **One warning five repeats before the limit** (default 50 → at 45), no truncation, no interrupt; it uses its own "warning" type and never claims "already interrupted" |
| Reviewer mode set to "LLM review" | Reverted to "code-only" after restart / plugin reload | The missing flag field is now read back on load, so **it no longer reverts**; also fixed writes that silently wiped the flag when saving other settings |
| An interrupt banner you dismissed | Reappeared later (actually the next pending interrupt surfaced) | One click now **dismisses the whole batch**; if the browser fails to store it, the banner stays and says it was not remembered |

**Default repetition threshold raised from 30 to 50**: 30 fired too early when the model interleaves normal lines with a repeated one. Only the **default** changed; values you set in settings are untouched.

Verified: full suite 2514 → 2528 passing, 0 failing; code-graph check reported 0 out-of-scope changes.

## 0.3.0 — 2026-12-07

### 空转哨兵重写：它原来只看「目标做完没有」，现在看「这三轮是不是在原地打转」

这一版修的是一个**真机事故**：某个会话自动续跑空转了很多轮，空转哨兵一次都没拦住。
排查发现根因不在判据本身，而在**判定顺序**——第 2 道闸「还有没打勾的里程碑」一命中就直接放行，
后面所有判据（包括待答问题、连续无进展）永远走不到。真机审计流水里 456 条记录**全部**卡在这第 2 道闸
（`why=debug:struct-has-own-work`）——审计流水是 append-only、一直在长，不带时间切片的计数会失真。

| 你会遇到的情况 | 以前 | 现在 |
| --- | --- | --- |
| 还有里程碑没打勾，但在原地转圈 | 判「有活干」→ 放行 → 继续烧 token | **照判**：末两轮没新产出 + 三轮说的是同一件事 → 暂停等你 |
| 它每轮换个说法说同一件事 | 判不出来（字面不同） | **语义判定**：换说法、认错、说「我不该重复了」都不算新进展 |
| 它这轮真干了活（写了文件 / 拿到新读数） | 不看 | **有产出就不拦**：产出信号由代码判，不交给模型猜 |

**两个信号缺一不可**：只看「意思相同」会误拦 29%–37% 真干活的轮（真干活的窗口核心意思也常常相同）；
只看「有没有产出」又漏掉「换着说法磨蹭」。实测 158 个真实三轮窗口：覆盖 75% / 96%，误拦 0 / 6%。

**产出信号必须由代码判**：盲测发现把判据写进提示词反而让对照组通过率从 50% 掉到 25%——
模型在正文里看不到「有没有新文件、新读数」的证据，就把否定式清单读成了「没有产出」的暗示。

### 两处修复：待答问题清单只留「还没答」的，进度条与「目标契约」面板数字同源

**① 待答问题清单现在只留「还没答」的问题。**（入口长什么样、点开是什么，见下面「输入框上方那一行」那一节。）

| 你会遇到的情况 | 以前 | 现在 |
| --- | --- | --- |
| 你答完一个问题 | 那张卡还赖在清单里 | **当场从清单消失** |
| 模型说「我要撤销这个问题」 | 撤销了，清单里那张卡还在 | **立刻从清单消失** |

清单里剩下的永远是「还没答」的那些。以前答完的卡不会自己走，模型说要撤销某个问题时，那张已撤销的卡也照样显示——
你看到的问题列表跟真实的待答状态对不上。

**② 「目标契约」面板与输入框上方进度条的里程碑数 / 验收点数现在同源。**

| 你会遇到的情况 | 以前 | 现在 |
| --- | --- | --- |
| 你删掉一个里程碑 | 面板和进度条各显示各的，两边对不上 | **两边一起变** |
| 你想让两边数字对上 | 得把面板关掉重开 | **不用重开面板** |

里程碑数 / 验收点数现在从同一个地方取，面板和输入框上方进度条显示的是同一份数字。

### 输入框上方那一行改成「同步 ｜ 进度条 ｜ 铃铛」三段，点铃铛开右侧抽屉

提问入口从「正文上方一列卡片」搬到了**输入框正上方那一行**。那一行现在是三段：左边**同步按钮**（把这次目标同步到 DSH 原生目标）、中间**进度条**、右边**铃铛**。点铃铛弹出的是**右侧抽屉**。

| 你会遇到的情况 | 以前 | 现在 |
| --- | --- | --- |
| 提问入口在哪 | 正文上方一列卡片 | **输入框正上方那一行**的铃铛，点开是**右侧抽屉** |
| 抽屉太宽、盖住聊天区 | 固定 `420px` 宽 | **宽度跟随主会话文字宽度**：窗口加宽时抽屉宽度 680 → 748，与主会话文字列宽逐像素相等 |
| 抽屉顶出可见区 | 会顶出去 | **高度不顶出可见区**：顶部标题与右上角 × 用命中测试验过一直看得见，内容多了在抽屉内部滚 |
| 打开抽屉把那一行挤扁 | 三列宽度变成 `236px 0px 420px` | 开 / 关两态三列宽度**一字不差**，行高 44 → 44 |
| 进度条条形看不见 | 被挤没了 | 条形有非零宽度，同一行还带着「N 项 · M 点」双读数文字 |
| 那一行和宿主原生目标横幅谁在上 | 插件那行在下 | **位置对调**：插件那行 y=708–752，宿主原生目标横幅 y=766–802 |

**铃铛三态**（实测）：有待答时是琥珀色并带角标数字；全部答完之后是灰色、**铃铛不消失**、不显示数字；可点区域高恒为 44。

**提交只管当前这一条**：抽屉里挂着两条时选中第 1 条提交，发出去的请求体里**只有一个 `callId`**，第 2 条仍留在抽屉里。最后一条提交掉后铃铛**自动回到收起态**（角标消失、抽屉不再渲染）。提交按钮左边那句说明也在：「只提交当前这一条提问，其余仍留在铃铛里」。

★ 这批改动在**托管 web 实例**（WSL Ubuntu-22.04 / `dsh web` / 端口 5601 / Chromium）上真机验过：静置 60 秒控制台新增 0 行，每个会话的 `mount` 只出现 1 次。**桌面版 DSH 本轮没碰** —— 两条路径代码不同，web 过了不等于桌面过了。
原始读数见 `docs/measurements/2026-12-06-hosted-web-task146-batch.md` 与 `docs/measurements/2026-12-06-hosted-web-task149-drawer-width-height.md`。

### 承诺自动记账收口：助手本只记回复正文，引用已有欠账不记，同句已记时补来源

这一版把「自动记账」的四个坑收口了。原始读数见 `docs/measurements/2026-12-06-promise-capture-after-task142.md` 与 `docs/measurements/2026-12-06-ledger-source-backfill-real-host.md`。

| 你会遇到的情况 | 现在（实测读数） |
| --- | --- |
| 模型的思考过程里那句英文承诺 | **不进账本** —— 助手本只记**回复正文**里的承诺，来源标成「机器从助手的话里抓到的承诺」 |
| 模型在正文里引用账本里已有欠账来说明情况 | **助手本零新增**（引用不等于新承诺） |
| 你那句承诺模型自己已经记过了 | **面板上只有一条**，来源补成「机器从你的话里抓到的承诺」；账本里同一条记了两次 —— 先是模型记的，再由规则层补来源 |
| 账本去重把「同一条、只是来源升级」的写入当重复挡掉 | **豁免**：改的是已有那一条 ⇒ 落盘（补记真的写进了账本文件） |

集体承诺也会带上「（共享）」标记；用户说「这个按钮是灰色的」那一回合**零新增**欠账。

### 设置页三张卡：各管各的提示，改「怎么审」必须点保存才生效

这一版把设置页那三张卡之间的串台修掉了。以前它们共用同一份「保存提示」和同一个提交入口，于是出现三个让人以为「我根本改不了」的现象：

- **改「抽取模型」保存后，提示却写着「二审已打开…」**，而且二审那张卡会跟着一起亮绿色。现在抽取模型卡有自己的提示（「已保存：抽取模型改为 X」），只写自己那一路，不再顺手动二审的开关。
- **点「加上大模型复核」这个选项，下面立刻弹「已保存」**，让人分不清到底要不要点保存。现在点选项只记在本地、一个请求都不发，并给一句「审法改了还没保存 —— 点下面的保存才生效」；**必须点该卡的保存按钮才提交**。全套统一成「改完要点保存」。
- **改成「加上大模型复核」并保存后，界面又退回显示「只用代码核对」**。现在保存成功后以服务端实际存下的值为准；万一回包没带这个值，就重新拉一次状态，不再把旧值留在界面上。

### 插件名统一成「目标契约」（以前叫「目标看板」和「目标追踪」）

同一个东西以前有两个名字：插件列表里叫「目标看板」、会话上方的页签叫「目标追踪」，用户对不上，也分不清是不是同一个插件。这一版统一成**目标契约**：

- 插件列表里那一行：目标看板 → **目标契约**（英文 Goal Board → **Goal Contract**）
- 会话上方的页签：目标追踪 → **目标契约**（英文界面同样是 Goal Contract）
- 首次引导、同步按钮说明、各种提示里提到这个页面的地方，一并改了口径

**只在界面上改了叫法**：包名（`dsh-goal-contract`）、所有工具名（`goal_*`）、配置文件位置都没动，升级不需要你做任何事。另有一条守卫测试钉住「会话页签的显示名必须等于插件页标题」，以后任何一个语言被单独写死都会当场变红。

### 其它

- **「同一个工具连续失败」这条检测以前永远不会触发**：命令类工具跑出非 0 退出码时，宿主按约定只报告、不抛错，
  插件因此一直把它当成功。现在失败判定会去三个地方找退出码（结果上的结构化字段、结果对象上的退出码、
  输出末尾那行 `[exit code: N]`）。真机对照：同一批退出码非 0 的调用，修复前连发 12 次一次都没被拦；
  修复后第 6 次失败之后那一次被拦下，提示写明「同一工具连续失败 6 次」，台账也记了一条。
  阈值一个都没动（还是 6 次），改的只是「怎么算失败」。
  **【0.5.5 纠正】** 上面的「退出码非 0 算失败」口径已在 0.5.5 废止：退出码非 0 只是命令结果，宿主报告调用成功时不再算工具失败；工具连续失败也不再按任意失败次数拦截，只数同一个工具连续同一个归一化报错。旧条目保留作历史记录，现行口径见 0.5.5 与 README。
- **三个洞里的机制改动（洞一未证）**：空转哨兵新增两条结构判定（里程碑全部完成、或只剩待你拍板的事项时，连续多轮无进展即判空转）；
  并把「什么时候该用 `goal_ask`」做成每回合注入一次的短唤起 —— 短唤起本身已上线，但真机实测**没有**观察到模型因此改用 `goal_ask`
  （读数见 `docs/measurements/2026-12-06-three-holes-real-readings.md`）。
- **`goal_ask` 描述重写**：把「挂上之后继续做别的」写清楚，并给出三条可执行判据与正反例。
- **审计流水补字段**：`sameCore` / `advR2` / `advR3` / `windowTurns` / `pendingQuestions` / `windowWhy`，
  真机能复核判定过程（以前只记结论，无法事后核对）。
- **兜底路由不传 `reasoningEffort`**：该键存在即开启思考，p50 延迟 14 秒、贴着 20 秒超时线；
  超时会 fail-open 判「不是空转」，等于判定器哑掉。现在收敛到唯一一处发请求点，并有测试断言。
- **声明最低宿主版本**：本版起在 `package.json` 写明 `engines.dsh = ">=0.2.1-alpha.4"` —— 这是**完整提供全部功能**所需的最低 DSH 宿主版本（README 中英同步写了这条要求）。
  更早的宿主上插件仍会尝试加载，但不保证全部功能可用；宿主从 `0.2.1-alpha.4` 起才会读取并执行 `engines.dsh` 这个字段。
- **「空转拦截」设置项**：设置页「强制打断」组里新增一行「空转拦截」，与「工具连续失败 / 循环检测 / 文本重复」同一套格式
  （勾选框 + 名称 + 一行说明 + 右侧下拉框）。下拉框按轮次写清四个档位（默认那一档：连续两轮提示之后拦截）；
  勾选框默认勾上，勾掉它就不参与（不提示也不拦截），「强制打断」总闸关掉时它也不生效。
  说明文字写明取舍：拦截越早越省 token 但越容易误拦，越晚越少误拦但空转多烧 token，需权衡。

### 第一次装上会告诉你抽取模型在用主模型；强制打断不再静默

这一版只加「引导与提示」—— 不改任何判定、也不改任何闸。目的是让那些**原来悄悄发生**的事，现在都有一句人话。

**① 首次安装引导卡。** 第一次装上、而且抽取模型从没单独配过时，**输入框上方那一行**会出现一张卡，标题是「抽取模型现在用的是你的主模型」，正文说清它每轮都要调一次、跟着主模型跑又慢又贵、建议换成一个小模型；改法写成三步：点会话上方的「目标契约」页签 → 点面板右上角的「设置」按钮 → 找到第二张卡「抽取模型」，选好服务商和模型后，点那张卡下面的「保存」。卡上只有一个按钮「我知道了」，点了就不再出现。它**不挡你干活**（不抢焦点、不拦输入），也**不做任何跳转** —— 路径直接写在卡片上。

**② 设置页两条状态横幅。** 抽取模型还没单独配过时，那张卡上方提示一句；二审当前是「只用代码核对」时，二审卡上方也提示一句。

**③ 强制打断的总闸补上说明。** 那个原本光秃秃的复选框旁边现在写着「总闸：关掉后下面四项全部不生效」。

**④ 「自定义服务商」补上说明。** 选它的时候会提示「还需要宿主里有这个服务商的凭据，否则调用会失败」。

**⑤ 二审没评审成时不再静默。** 二审模型不可用、超时、或返回的不是合法 JSON 时，二审卡上会写清「最近一次没有评审」和原因（二审是关着的 / 评审用的模型调不起来 / 评审超时了 / 模型返回的不是合法 JSON）；二审开关关着时，也会写明现在的审法是「只用代码核对」。

**⑥ 空转拦截被关掉时提示。** 轮次控制卡顶部写明「空转拦截当前是关的」。

**⑦ 铃铛第一次出现给一句说明。** 第一次看到铃铛时有一句话解释「模型挂起的问题在这里，点开回答」，只出现一次。

**⑧ 空转拦截也进那条常驻红条。** 空转拦截命中时，输入框上方那条常驻红条（不自动关、点「知道了」才关）也会显示它；同一条记录同时出现在面板「异常提醒」那一组里。

**⑨ 子代理被强制打断不再静默。** 子代理被打断时**不弹到你的前端**，而是通知主代理去处理 —— 主代理下一轮会收到「哪个子代理、因为什么被打断」。它不会进你的红条，也不会进你自己会话的「异常提醒」那一组。

**⑩ 主代理被强制打断 → 你看到红条。** 这条一直都在（常驻、点「知道了」才关），本版把空转拦截也接了进来。

**⑪ 二审点「保存」后，提示说清变成哪一档、并且变绿。** 以前在设置页把审法改成「加上大模型复核」再点保存，卡片底部只冒一句很小的灰字「已保存」—— 既看不出存成功没有，也看不出二审到底开没开，而唯一能判断的那条黄条在卡片最上面，视线够不到。现在保存成功会直接写明结果：**「已保存：二审已打开，每次验收会多调一次模型复核」** 或 **「已保存：二审已关掉，只用代码核对，不调模型」**，并且用绿色；保存失败用警告色，不再和成功长一个样。

---
## 0.2.16 — 2026-12-04

### 模型提问不再卡住你：问题挂进「待答清单」，它先干别的、干完自己等你

以前模型要你拍板时，会**停下来一直等**：你不在场它就卡着，你在场它也打断你。
现在多了第七个工具 `goal_ask`——**不阻塞地提问**：把问题挂进「待答清单」，自己继续干别的。

| 你会遇到的情况 | 以前 | 现在 |
| --- | --- | --- |
| 模型有件事要你定 | 停下来等你，你不回它就不动 | 挂进清单，先去干别的能干的 |
| 能干的都干完了 | 继续空转烧时间 | **自己暂停**，等你回来 |
| 你回来了 | 得先回它那句话才知道要干嘛 | **输入框上方出现待答提问入口**，点开逐条答 |
| 你答完 | —— | 答案**直接送给模型并唤醒它**，它接着干 |

**清单长什么样**：**每个问题一个框**——问题原文（一个字不改）+ 说明 + 选项（单选 / 多选）+ **备注输入框** + 提交按钮。（入口长什么样、点开是什么，见 0.3.0 那一节。）
已答的那条当场消失，不再留只读回看。提交失败会显示中文原因并保留你已填的内容。

**待答问题永久保留、不设过期**：放一夜是正常需求，不会被清掉；也不设上限——暂停本身就限制了堆积量。

**不碰官方提问卡**：这套是插件自己做的，宿主自带的提问卡照常弹、照常阻塞，两边互不覆盖。

### 实测：自建「对话正文卡片」这条路走不通（已放弃）

这一版先试过把答题卡直接画进**对话正文**（不用清单）。真机验证：**卡片不出现**。
最可能的原因，尚未证实（当时取不到渲染进程的报错）：宿主正文卡片位按「类型」分发，插件自己新起的类型要先在宿主类型表里登记；官方与社区插件**没有一个**把答题卡放进正文
（官方答题卡在输入框位置，正文里那张是答完后的回看记录）。于是改做清单方案，并把那段探路代码整段删掉了。

### 其它

- **空转哨兵接进待答问题**：判定「这轮是不是空转」时，现在会看「还有没有待答问题」——只有「没有自己能做的里程碑」且还有挂起的待答问题时，才判为空转并暂停等你；只要还有自己能做的里程碑，就直接判不是空转。
- **工具输出校验守卫**：新增一组守卫测试，钉住「产出侧键必须与输出 schema 对齐」——以前漏一个键会让整个工具每次调用都报废，而单测与读代码都发现不了。
- **队列标注的类型口径**（`hint` 字段）：写侧当字符串、标注侧当对象，混用会把标注清空。已在待办里留痕，本版未改。

---

## 0.3.0 — 2026-12-07 (English)

### Idle sentinel rewritten: it used to ask "is the goal finished", now it asks "are these three rounds spinning"

This release fixes a **real incident**: one session auto-continued for many idle rounds and the idle
sentinel never fired once. The root cause was not the criteria but the **evaluation order** — the second
gate ("there are still unchecked milestones") returned immediately, so every later criterion
(pending questions, consecutive no-progress rounds) was unreachable. The 456 records in the real audit log
were **all** stuck at that second gate (`why=debug:struct-has-own-work`) — the audit log is append-only and
keeps growing, so a count without a time slice is misleading.

| What you would see | Before | Now |
| --- | --- | --- |
| Milestones unchecked, but spinning | judged "has work" → allowed → keeps burning tokens | **still judged**: last two rounds produced nothing + all three say the same thing → pauses and waits |
| Rephrases the same thing every round | undetectable (different wording) | **semantic judgement**: rewording, admitting mistakes, saying "I should not repeat" all count as no progress |
| Actually did work this round (new file / new reading) | not considered | **not blocked**: the output signal is computed in code, never guessed by the model |

**Both signals are required**: semantics alone mis-blocks 29%–37% of genuinely productive rounds
(productive windows often share the same core meaning); output alone misses "grinding while rewording".
Measured over 158 real three-round windows: coverage 75% / 96%, false blocks 0 / 6%.

**The output signal must be computed in code**: blind tests showed that putting the criteria into the prompt
actually dropped the control group from 50% to 25% — the model cannot see "new file / new reading" evidence
in the body text and reads the negative checklist as a hint that there was no output.

### Two fixes: the pending-question list keeps only unanswered questions, and the progress bar and the "Goal Contract" panel share one source of truth

**① The pending-question list now keeps only the questions you have not answered yet.** (Where the entry lives and what opens when you click it is described in the section on the row above the input box below.)

| What you would see | Before | Now |
| --- | --- | --- |
| You answer a question | The card stays in the list | **it disappears on the spot** |
| The model says "I want to withdraw that question" | Withdrawn, yet the card is still in the list | **it disappears from the list immediately** |

What is left in the list is always the set of questions still waiting for an answer. Previously an answered card
never left on its own, and when the model said it wanted to withdraw a question, the withdrawn card kept showing
too — the list of questions you saw did not match the real pending state.

**② The "Goal Contract" panel and the progress bar above the input box now share one source of truth for the
milestone count / acceptance-item count.**

| What you would see | Before | Now |
| --- | --- | --- |
| You delete a milestone | Panel and progress bar each show their own number and disagree | **both change together** |
| You want the numbers to agree | You had to close and reopen the panel | **no need to reopen the panel** |

The milestone count / acceptance-item count now comes from one single place, so the "Goal Contract" panel and the
progress bar above the input box show the same numbers.

### The row above the input box is now three segments — sync | progress | bell — and the bell opens a right-side drawer

The question entry moved from "a column of cards above the conversation" to **the row right above the input box**.
That row now has three segments: the **sync button** on the left (syncs this goal to the DSH native goal), the
**progress bar** in the middle, and the **bell** on the right. Clicking the bell opens a **right-side drawer**.

| What you would see | Before | Now |
| --- | --- | --- |
| Where the question entry is | a column of cards above the conversation | the **bell in the row above the input box**; clicking it opens a **right-side drawer** |
| The drawer is too wide and covers the chat | a fixed `420px` width | **the width follows the main conversation's text width**: measured, the drawer renders 680 → 748 as the window widens, pixel-for-pixel equal to the conversation's text width |
| The drawer sticks out of the visible area | it does | **the height never pushes past the visible area**: the title and the × at the top right pass a hit test and stay visible; long content scrolls inside the drawer |
| Opening the drawer squashes that row | the three columns become `236px 0px 420px` | the three columns are **identical** in both states, row height 44 → 44 |
| The progress bar's bar is invisible | it gets squashed away | the bar has a non-zero width, and the same row still carries the two-part reading "N items · M points" |
| Which of that row and the host's native goal banner is on top | the plugin row was below | **swapped**: the plugin row sits at y=708–752, the host's native goal banner at y=766–802 |

**The bell has three states** (measured): with pending questions it is amber and carries a badge with the count;
once everything is answered it turns grey, **the bell itself stays**, and no number is shown; its hit area height
is always 44.

**Submitting only touches the question you are on**: with two questions in the drawer, submitting the first one
sends a request body that contains **only one `callId`**, and the second one stays in the drawer. After the last
one is submitted the bell **returns to its collapsed state** (the badge disappears, the drawer is no longer
rendered). The sentence to the left of the submit button is there too: "只提交当前这一条提问，其余仍留在铃铛里".

★ This batch was verified on a **hosted web instance** (WSL Ubuntu-22.04 / `dsh web` / port 5601 / Chromium):
idle for 60 seconds added 0 console lines, and each session's `mount` appeared once. **The desktop DSH was not
touched in this round** — the two paths are different code, so web passing does not mean desktop passed.
Raw readings: `docs/measurements/2026-12-06-hosted-web-task146-batch.md` and
`docs/measurements/2026-12-06-hosted-web-task149-drawer-width-height.md`.

### Promise auto-bookkeeping closed the gaps: the assistant book only records reply bodies, quoting an existing debt is not booked, and an already-booked sentence gets its source backfilled

This release closes four gaps in the automatic bookkeeping. Raw readings:
`docs/measurements/2026-12-06-promise-capture-after-task142.md` and
`docs/measurements/2026-12-06-ledger-source-backfill-real-host.md`.

| What you would see | Now (measured) |
| --- | --- |
| An English promise in the model's chain of thought | **not booked** — the assistant book only records promises in the **reply body**, and labels them "机器从助手的话里抓到的承诺" |
| The model quotes a debt you already have, in its reply | **the assistant book gains nothing** (quoting is not a new promise) |
| The model already booked that sentence of yours itself | **the panel shows only one entry**, and its source is backfilled to "机器从你的话里抓到的承诺"; the ledger holds that same entry twice — first booked by the model, then the rule layer backfills the source |
| The ledger's de-duplication treats "the same entry, only the source upgraded" as a duplicate | **exempt**: changing an existing entry ⇒ it is written to disk (the backfill really lands in the ledger file) |

Collective promises now carry the "（共享）" marker as well; in the round where you say "这个按钮是灰色的" the
ledger gains **nothing**.

### Other

- **The "same tool failed repeatedly" check never used to fire at all**: when a command-line tool exits non-zero, the host
  by contract only reports it and does not raise, so the plugin always saw success. The failure check now looks for the
  exit code in three places (the structured field on the result, the exit code on the result object, and the
  `[exit code: N]` marker at the end of the output). Real-host comparison: for the same batch of non-zero-exit calls,
  sending 12 in a row triggered nothing before the fix; after the fix the call following the sixth failure was blocked,
  with the message stating "the same tool failed 6 times in a row" and a record written to the ledger. No threshold was
  touched (still 6); only the definition of "failure" changed.
  **Corrected in 0.5.5:** the "non-zero exit code means failure" rule above is retired. A non-zero exit code is only a command result and is not a tool failure when the host reports the call as successful; consecutive tool failures no longer block on arbitrary failure counts and only count the same tool's consecutive same normalized error. The old entry is kept for history; the current behavior is defined by 0.5.5 and the README.
- **The mechanisms behind the three holes (hole 1 not yet proven on a real host)**: the idle sentinel gained two
  structural verdicts (all milestones done, or only items waiting on your decision, plus no new progress for
  several rounds ⇒ judged idle); and "when to use `goal_ask`" is now injected as a short reminder on every turn —
  the reminder itself ships, but a real-host run has **not** shown the model switching to `goal_ask` because of it
  (readings: `docs/measurements/2026-12-06-three-holes-real-readings.md`).
- **`goal_ask` description rewritten**: spells out "keep doing other things after hanging it up" with three
  executable criteria plus positive and negative examples.
- **Audit log fields added**: `sameCore` / `advR2` / `advR3` / `windowTurns` / `pendingQuestions` / `windowWhy`,
  so the decision is verifiable on the real host (previously only the verdict was recorded).
- **Fallback route no longer passes `reasoningEffort`**: that key turns thinking on, p50 latency 14s against a
  20s timeout; a timeout fails open to "not idle", which silences the judge. Now consolidated into a single
  request site with a test assertion.
- **Minimum host version declared**: as of this release `package.json` states `engines.dsh = ">=0.2.1-alpha.4"` — the lowest DSH host version that delivers the **full feature set** (the requirement is stated in both READMEs).
  On earlier hosts the plugin will still try to load, but the full feature set is not guaranteed to work; hosts read and enforce `engines.dsh` from `0.2.1-alpha.4` onward.
- **"Idle interrupt" setting**: the "Force interrupt" group in settings now has a fourth row — 空转拦截 (Idle interrupt) — in the
  same format as the other three rows (工具连续失败 / 循环检测 / 文本重复): checkbox + name + one-line description + dropdown on the right.
  Note: the settings page labels are Chinese only in this release.
  The dropdown spells out four rhythms by round (the default one hints for two consecutive rounds, then interrupts); the checkbox is on
  by default, and turning it off takes it out of play (no hints, no interrupts); it is also inactive while the group's master switch is off.
  The description states the trade-off: blocking earlier saves tokens but risks false blocks; later means fewer false blocks but more tokens burned while spinning.

### First install tells you the extraction model is running on your main model; forced interrupts are no longer silent

This release only adds **guidance and hints** — it changes no verdict and no gate. The point is that the things
that used to happen quietly now each carry a sentence in plain language.

**① First-install guidance card.** On the first install, and as long as the extraction model has never been
configured separately, a card appears **in the row above the input box**. Its title is 「抽取模型现在用的是你的主模型」
(the extraction model is currently running on your main model); the body explains that it is called once every
round, that following the main model is slow and expensive, and that a small model is worth switching to. The way
to change it is written in three steps: click the 「目标契约」 (goal contract) tab above the conversation → click the
「设置」 (Settings) button at the top right of the panel → find the second card 「抽取模型」 (Extraction Model), pick
the provider and the model, then press 「保存」 (Save) under that card. The card carries a single button,
「我知道了」 (Got it); once you press it, it does not come back. It **does not get in your way** (it takes no focus
and blocks no input) and it **does not navigate anywhere** — the path is written on the card itself.

**② Two status banners on the settings page.** When the extraction model has not been configured separately, that
card gets a line above it; when the second pass is currently "code check only", the second-pass card gets one too.

**③ The master switch of the forced interrupt now explains itself.** The checkbox that used to stand on its own
now says next to it: 「总闸：关掉后下面四项全部不生效」 (master switch: turning it off makes all four items below
inactive).

**④ "Custom provider" explains what is still missing.** Picking it shows: 「还需要宿主里有这个服务商的凭据，否则调用会失败」
(the host must also hold a credential for that provider, otherwise the call fails).

**⑤ The second pass is no longer silent when it did not review.** When the second-pass model is unavailable, times
out, or returns something that is not valid JSON, the second-pass card states 「最近一次没有评审」 (the most recent
turn was not reviewed) and why (the second pass is switched off / the review model cannot be reached / the review
timed out / the model returned something that is not valid JSON). When the switch is off, it also states that the
method right now is 「只用代码核对」 (code check only).

**⑥ When the idle intercept is switched off, it says so.** The top of the round-control card states
「空转拦截当前是关的」 (the idle intercept is currently off).

**⑦ The bell explains itself the first time you see it.** The first time the bell appears, one sentence explains
it: 「模型挂起的问题在这里，点开回答」 (questions the model has parked are here; open it to answer). It shows once.

**⑧ The idle intercept joins the persistent red bar.** When the idle intercept fires, the persistent red bar above
the input box (it does not close on its own; you press 「知道了」 (Got it) to close it) shows it as well, and the
same entry appears in the panel's 「异常提醒」 (anomaly notices) group.

**⑨ A sub-agent that is forcibly interrupted is no longer silent.** A sub-agent that gets interrupted **does not
pop up in your front end**; the main agent is told to deal with it — on its next turn the main agent receives which
sub-agent was interrupted and why. It does not enter your red bar, and it does not enter the 「异常提醒」
(anomaly notices) group of your own session.

**⑩ The main agent being forcibly interrupted → you see the red bar.** This one has always been there (persistent,
closed by pressing 「知道了」 (Got it)); this release brings the idle intercept into it too.

**⑪ After pressing 「保存」 (Save) on the critic card, the hint says which setting is now in effect — and turns
green.** Before, changing the reviewer setting and pressing Save only produced a small grey 「已保存」 (Saved) at
the bottom of the card: you could not tell whether the save had worked, nor whether the reviewer was on at all —
and the one thing that would tell you (the yellow bar) sits at the top of the card, out of sight. A successful save
now states the result outright — **「已保存：二审已打开，每次验收会多调一次模型复核」** (Saved: the reviewer is on;
every turn will call the model once more) or **「已保存：二审已关掉，只用代码核对，不调模型」** (Saved: the reviewer
is off; code only, no model call) — and it is green. A failed save uses the warning colour instead of looking
exactly like a success.

---
## 0.2.16 — 2026-12-04 (English)

### The model no longer blocks on you: questions go into a pending list, it keeps working, then waits

Previously when the model needed your decision it **stopped and waited forever**. Now a seventh tool,
`goal_ask`, asks **without blocking**: the question goes into a pending list and the model keeps working.

| Situation | Before | Now |
| --- | --- | --- |
| Model needs a decision | Stops and waits | Queues the question, keeps working |
| Nothing left it can do | Burns tokens idling | **Pauses itself** and waits for you |
| You come back | Must reply to its message first | **a pending-question entry appears above the input box** |
| You answer | — | The answer is **steered straight to the model**, waking it up |

**Each pending question** — verbatim question text, detail, options (single / multi), a **free-text note box**,
and a submit button. (Where the entry lives and what opens when you click it is described in the 0.3.0 section.)
An answered question disappears from the list on the spot — there is no read-only recap left behind. A failed
submit shows the Chinese reason and keeps what you typed.

**Pending questions never expire**: leaving them overnight is a normal need. No cap either — pausing
itself bounds how many can pile up.

**Official question cards are untouched**: this is the plugin's own UI; the host's built-in cards keep
blocking exactly as before.

### Verified: self-drawn cards in the conversation body do not work (abandoned)

This release first tried rendering the card **inside the conversation body**. Real-host check: **no card
appeared**. Most likely cause, **not confirmed** (the renderer process's error could not be read back then):
the body's card slot dispatches by type, and a plugin's own type must be registered in the
host's type table first; neither the official plugin nor any community plugin puts an answerable card
there (the official card sits at the composer; the body bubble is a post-hoc record). So the list UI
replaced it, and the probe code was deleted.

### Settings page: the three cards no longer share save state, and "how to review" now requires Save

This version removes the cross-talk between the three cards on the settings page. They used to share one save message and one submit path, which produced three symptoms that made it feel impossible to change anything:

- **Saving the "extraction model" card showed the review card's message** ("Second review enabled…"), and both cards turned green together. The extraction card now has its own message ("Saved: extraction model set to X") and no longer touches the review toggle.
- **Clicking the "add model review" option saved immediately**, so it was unclear whether Save was needed. Clicking an option now only records a local draft and sends no request, with a hint saying "not saved yet — click Save below"; **the card's Save button is required**. Every field now follows the same "edit, then Save" rule.
- **After choosing "add model review" and saving, the UI reverted to "code checks only".** The selection now follows the value the server actually stored; if the response omits it, the state is re-fetched instead of showing a stale value.

### Plugin renamed to "Goal Contract" (previously "Goal Board" and "Goal Tracking")

The same feature used to have two names — "Goal Board" in the plugin list and "Goal Tracking" on the session tab — so people could not tell they were the same plugin. This version unifies both to **Goal Contract** (Chinese: 目标契约):

- Plugin list entry: Goal Board → **Goal Contract** (Chinese: 目标看板 → 目标契约)
- Session tab: Goal Tracking → **Goal Contract** (Chinese: 目标追踪 → 目标契约)
- Onboarding copy, the sync-button hint and every other place referring to that page were updated to match

**Only the displayed name changed**: the package name (`dsh-goal-contract`), all tool names (`goal_*`) and the config file location are untouched, so upgrading requires no action. A guard test now pins "the session tab label must equal the plugin title", so hard-coding either language separately turns it red immediately.

### Other

- **Idle sentinel now sees pending questions**: when judging "is this turn idling", pending questions
  count as "waiting for you" — but only once no milestone is left that the model can work on itself:
  with own work remaining it is not idle, without it and with pending questions still unanswered it is
  judged idle and the session pauses for you.
- **Tool-output schema guard**: a new guard test pins output keys to the declared schema — a missing
  key used to make a whole tool fail on every call, invisible to unit tests and code review.
- **Queue annotation field type** (`hint`): written as a string on one side and an object on the
  other; mixing them wipes the annotation. Recorded as a known issue; not changed in this release.

## 0.2.15 — 2026-12-03

### 二审多了一种结论：「这条得你来定」，并且目标会停在那儿等你

以前二审（验收员）只有两种回答：**过** 或 **证据不够**。问题是「证据不够」被当成了万能口袋——
像「界面好不好看」「用户满不满意」这种本来就只能由人来定的结论，机器怎么也判不出真伪，
于是只能一遍遍说「证据不够」，模型就一遍遍换证据去试，白烧时间与 token。

现在多了第三种：**「得你来定」**。

| 结论 | 什么时候给 | 之后会怎样 |
| --- | --- | --- |
| 过 | 证据直接支持这条结论 | 记账，里程碑标完成 |
| 证据不够 | 本来能证明、但缺某条可观察读数 | 退回补证，**不锁死，换条新证据可以继续试** |
| **得你来定** | 证据本身是描述型/主观型，机器判不出真伪 | **目标停在「等你拍板」**，不占补证次数、**不再空跑烧 token** |

**你没有看到的变化（但会感觉到）**：目标停在「等你拍板」这件事，判据来自账本里一条确定的记录，
**不靠模型猜**——所以模型不可用时这条照样成立。它也不再进那次（要花钱的）模型空转判定。

**一句话说清边界**：「得你来定」只认二审自己说「这件事机器判不了」，
**不按「连续几次证据不够」自动升级**——后者会推翻「补证 2 次也不硬锁死、换条新证据可以继续试」这条口子。

### 实测：八成以上的退回，其实是证据命令本身写错了

本轮扫了本机全量 2856 个账本分片（2026-12-03），真实退回数据：

| 项目 | 读数 |
| --- | --- |
| 打回总次数 | 1,462 次 |
| 「命令本身没跑过（退出码非 0）」 | **1,232 次（84.3%）** |
| 「二审说证据不够」 | 202 次（13.8%） |

**归类口径**：1,462 次里**已归类 1,434 次 = 1,232 + 202**；余下 **28 次未归类**（1,462 − 1,434 倒推得出，非实测分类）——原始读数里没有「其它」这一类，也没有 1.9% 这个数。

**结论：真正值得下一轮做的是「证据命令写错时提前拦 + 告诉模型怎么写对」，不是继续加二审档位。**
这条数据已写进 README，避免再被误读成「二审太挑」。

### 顺带修掉的一处

读侧从「等你拍板」记录里取理由时，只按标记长度切、没把紧跟的分隔冒号一起剥掉，
导致显示成「：界面好不好看…」。现在分隔符（中文冒号 / 英文冒号 / 破折号 / 空白）一起剥，并补了回归用例。

注意：这是端到端跑真实链路才发现的——单元测试当时只断言「不含标记」，所以照样全绿。

### English

Reviewer (second pass) now answers with a third verdict: **"needs your call"**. Previously it could only say
pass or insufficient; subjective claims such as "the UI looks clean" can never be adjudicated by a machine,
so it kept answering "not enough evidence" and the model kept retrying with fresh evidence.

Now a subjective/undecidable claim returns **needs-human**: the goal **parks at "waiting for your call"**,
does not consume a retry slot, and stops the idle loop from burning tokens. The signal is read from a
deterministic ledger record, not from a model guess, so it still holds when the model is unavailable.

**Boundary**: needs-human is only what the reviewer itself declares as undecidable. It is NOT
auto-escalated after N insufficient verdicts, because that would override the existing
"after 2 rejections you may still try a different evidence" behaviour.

**Measured**: scanning all 2,856 ledger shards on this machine (2026-12-03) found 1,462 rejections,
of which **1,232 (84.3%) were the evidence command itself failing (non-zero exit)** and only
202 (13.8%) were the reviewer saying "not enough evidence". The next worthwhile improvement is
catching malformed evidence commands early, not adding more reviewer tiers.

**Classification**: of the 1,462, **1,434 are classified (1,232 + 202)**; the remaining **28 are
unclassified** (1,462 − 1,434, derived by subtraction — not a measured category). The original
reading has no "other" category and no 1.9% figure.

## 0.2.14 — 2026-12-02

### 界面改成事件驱动，不再每 2.5 秒轮询（用户能看到的变化）

以前三处界面（目标进度条、强制打断告警条、目标浮窗）**各自每 2.5 秒发一次 HTTP 请求**，
去问「目标状态变了吗」。这带来两个后果：状态没变也照样问，白白占满请求；
而插件一旦被停用、那两个接口没了，**定时器不会被卸载**，它们继续每 2.5 秒打一次已经不存在的地址 ——
控制台被刷成几千条报错，整个 DSH 跟着变卡。

现在反过来：**目标状态真的变了，宿主才通知界面**，界面收到就重画，中间没有任何定时轮询。
界面上的表现是：目标一变化，进度条立刻跟着变，不用刷新、也不用等下一个 2.5 秒。

### 顺带修掉的三处

- **服务端整条链路以前是断的**：投影定义写好了，但没有任何地方调用它，
  界面订阅的是一个不存在的投影 —— 真机上会一直显示「数据源不可用」。这次接上了：
  目标工具执行完 → 写一条状态事件 → 宿主按投影折叠 → 界面收到。
- **切换会话后不重新订阅**：两处界面的订阅依赖写死成「只在挂载时订阅一次」，
  切到别的会话还盯着上一个会话的数据。现在会话变了就重新订阅。
- **强制打断告警条缺少会话归属判断**：跟进度条对齐了 —— 不是当前会话的告警不渲染。

### 另外修掉两处会误伤正常输出的判断

**① 表格分隔行被当成「模型在刷屏」，直接把会话截断。**

强制打断里有一条「输出按某个周期重复太多次 → 判定在刷屏」。但 **markdown 表格的分隔行本身就是周期串**：
`|---|---|---|` 的周期是 5，一张 30 列的表格末尾正好凑够 30 次重复 —— 于是正常写表格被判成「空耗 token」，
**会话当场被截断**。同一个插件里另一条检测（`interrupt.js` 的文本重复）本来就有这道防护（它排除表格线），
但真正执行截断的是另一条路径，那道闸丢了。现在补上：必须同时满足「至少 2 个不同字符」且「含字母 / 数字 / 汉字」。

**② 三种强制打断分不清是哪一种。**

文本重复、工具连续失败、循环检测是**三件事**，但落成异常提醒时共用一个标识，
面板上分不出这次是被哪一种拦下的。现在各自一个标识，摘要里直接写清「工具连续失败被拦截」/「循环检测被拦截」。

### 验证

`node --test test/` → **1940 通过、0 失败**（新增 16 条投影用例，其中一条专门钉住
「与目标无关的事件必须返回同一个状态引用」这条官方硬要求：故意改坏会让它变红）。

---

### UI is now event-driven instead of polling every 2.5 seconds (what you will notice)

Three UI surfaces (goal progress bar, forced-interrupt banner, goal toast) used to fire
their own HTTP request **every 2.5 seconds** just to ask "did the goal state change?".
That had two consequences: it kept asking even when nothing had changed, and when the
plugin was disabled the two routes disappeared while **the timers stayed alive** —
they kept hitting dead endpoints every 2.5 seconds, flooding the console with thousands of
errors and making the whole app sluggish.

Now it is the other way round: **the host notifies the UI when the goal state really
changes**, and the UI redraws. There is no polling left anywhere. In practice the progress
bar updates the moment the goal changes — no refresh, no waiting for the next tick.

### Three things fixed along the way

- **The whole server-side chain was disconnected**: the projection was defined but nothing
  ever called it, so the UI subscribed to a projection that did not exist and would have
  shown "data source unavailable" on a real host. It is wired up now: a goal tool runs,
  a state event is written, the host folds it through the projection, the UI receives it.
- **Subscriptions did not refresh on session switch**: two surfaces subscribed once at mount
  and kept watching the previous session. They now re-subscribe when the session changes.
- **The forced-interrupt banner had no session ownership check**: it now matches the progress
  bar and refuses to render another session’s banner.

### Two checks that used to punish normal output, also fixed

**1. A markdown table separator was treated as "the model is spamming" and cut the session short.**

One interrupt rule says "output repeating on some cycle too many times means spam". But **a markdown table
separator row is itself a cycle string**: `|---|---|---|` has a period of 5, so a 30-column table ends with
exactly 30 repetitions — and a perfectly normal table got judged as wasting tokens, **truncating the session
on the spot**. The plugin’s other detector (text repeat in `interrupt.js`) already guarded against this by
excluding table rules, but the path that actually performs the truncation had lost that guard. It is back now:
a run must contain at least two distinct characters and at least one letter, digit or CJK character.

**2. The three interrupt kinds were indistinguishable.**

Text repetition, repeated tool failure and loop detection are three different things, yet they shared one marker
when written down as an anomaly notice, so the panel could not tell which one had fired. Each now has its own
marker, and the summary says plainly "interrupted after repeated tool failure" or "interrupted by loop detection".

### Verification

`node --test test/` → **1940 passing, 0 failing** (16 new projection cases, one of which pins
the official hard requirement that "events unrelated to the unit must return the same state
reference" — deliberately breaking it turns that test red).

## 0.2.13 — 2026-12-02

### 工具从 15 个合并成 6 个（对外可见）

老名字仍留在 `GOAL_TOOL_NAMES`（定义真相，老测试照常能调），但真机只注册
`GOAL_TOOL_NAMES_VISIBLE` 那 6 个：

| 新入口 | 合并了谁 |
|---|---|
| goal_claim | goal_ack + goal_contract_claim |
| goal_query | goal_status + goal_history + goal_debts |
| goal_todo | goal_owe + goal_settle + goal_settle_queue |
| goal_lifecycle | goal_declare + goal_complete（+ abandon 走同一条路，靠 reason 区分） |
| goal_item | goal_accept + goal_milestone + goal_round |
| goal_contract | goal_amend + goal_route（平铺动作空间，7 个 action） |

### 三处必须按 action 判的地方（光加名字治不了）
一个工具带多个动作后，工具名不再携带语义，而这三处判的正是语义：

- `CHANGELOG_SYNC_TOOLS` + `shouldSyncChangelog`：改契约才落 changelog。
  `goal_lifecycle action=complete` 与 `goal_contract action=queue/skip` 不该白落盘。
- `GOAL_CHANGE_TOOLS` + `decideGoalChange`：改契约才要用户点头。
  `queue/skip` 若被拦，跳过一句闲话都会被当成改契约。
- `READONLY_TOOL_NAMES`：只读的工具失败不计入「连续失败中断会话」。
  `goal_query` 是纯只读要进；`goal_todo` / `goal_lifecycle` / `goal_item` / `goal_contract`
  会写账本，**绝不能**进 —— 进了的话查一次待办被算成写工具失败，连续 6 次打断用户会话。

### 顺带修掉的

- `SETTLE_TOOL_NAMES` 跟着换成 `goal_todo`：它被 `canUseGoalTools` 用来判断
  「这个成员能不能清账」，不换的话欠账简报永远不注入。
- 模型会照抄的文案里点着已下线的老名字，全部改指新入口
  （`src/tools.js` / `src/debts.js` / `src/stuck.js` / `src/rules.js` / `src/index.js` / `src/client.js`）。
  包括**拒绝文案**和运行时提示 —— 模型被拒时读到的是「用 goal_amend 去改」，
  那个工具真机已不存在，照做只会撞「未知工具」。
- 只读的 `goal_*` 不再被算成 `goalWrites`（`src/ledger.js`）—— 那会正好抵消「无进展检测」。
- `goal_claim` 走合并闸那条路时，用户写在 `reason` 里的理由不再被静默丢弃，
  账本 `from` 也改成新入口名（原来是已下线的 `goal_contract_claim`）。
- 注释里写死的工具个数改成「以常量/断言为准」，不再每合并一组就过期一次。

### 收尾时不再重复提醒

已做过的队列项与验收条/里程碑关联由插件自己算出来（`near-done` + 标题互含两路判定），
不再要求逐项人工裁决。

### 验证

- `node --test plugins/dsh-goal-contract/test/` → **1917 / 0 fail**
- 6 组每组单独一次提交；其中 **5 组**留档 CodeKG `verdict=ok / unexpected_count=0`（第 1 组 `822ada9` 留档是 `verdict=truncated`：429 条 > 200 显示上限，但 `unexpected_count=0`）
- 重启后真机工具表确认只剩 6 个新入口，旧名全部消失；goal_query / goal_item / goal_todo / goal_contract 实调通过

---
## 0.2.12 — 2026-12-01

中文 / English

### 中文

这一版只修一件事：**目标收尾时，已经做过的事不再问你第 2 遍。**

你提过的要求会进「未完结事项」队列（账本里 `kind:'queue'` 的条目）。原来的收尾逻辑只有一个过滤条件——`status === 'open'`——**没有任何「这条后来做过了吗」的判断**。而队列条目进账本时只存了用户原话、模型自己口述的「靠近哪条验收」，**没有存「对应哪条验收条 / 里程碑」**；勾里程碑（`goal_accept`）和加验收条（`goal_amend`）也从不回头把相关队列项结算掉。于是只要模型当时没空去手动销账，那条就永远是 open，收尾时就要再问一遍——32 条历史原话被整批摆出来，其中绝大多数早就做完了（**2026-12-01 某一次会话的报障原文，不是实测指标**）。

**现在的口径：收尾时，插件自己算「这条看起来已经做过没有」，把结果单列一区，不再夹进「现在逐项裁决」的清单里。** 判定只用两种确定性信号，都不猜：

1. **`near-done`**：队列项里模型说的 `near`，经现成的 `findNearItem`（逐字相等 / 整串就是「第 N 条」）核对后命中某条验收条，而那条验收**已经完成**（整条勾上，或它下面里程碑全做完）。这套判定与路由闸用的是同一把尺（`doneNearItem`），不是新造一套。
2. **`title-match`**：队列项的文字与**已完成的**验收条标题、或**已勾选的**里程碑标题**双向子串互含**（去空白、去标点、大小写无关），两边归一化后长度都要 ≥ 2 —— 只有 1 个字的标题会命中一堆无关的想法，这种不算。

两个信号都命中时取 `near-done`（更硬的那条）；任一条只落一个桶；待裁决那批保持原有顺序、条目原样不动。

**关键取舍：只标注，不自动销账。** 账本是 append-only，把一条没做的事标成 done 就是让账本说假话；而且本仓既有的原则是「宁可配不上也不硬配」。所以这里只把「疑似已做」摆出来让你一眼确认，不替你把状态改掉。要精确销账仍然走 `goal_settle_queue`。

顺带：`goal_complete` 的返回值新增 `doneIdeasCount` / `doneIdeas`（每条带 `reason` 与 `matched`），`ideasCount` / `pendingIdeas` 改为只反映**待裁决**那批；两批都为空时正文一个字都不加（零回归）。

验证口径：1866 条测试全部通过、0 失败（基线 1860，新增 6 条）。新增用例覆盖：near 命中已勾选验收 → 进「疑似已做」；near 命中未勾选 → 留在待裁决；文字与已勾选里程碑标题互含 → 进「疑似已做」；文字太短或无关 → 留在待裁决；两信号同时命中只出现一次且取 `near-done`；以及「已完成验收条（整条）标题」这一支。**做了变异测试**：分别删掉信号 A、删掉信号 B、让全部进 pending、让全部进 doneHints、改入参、打乱顺序，对应用例逐条变红；其中「已完成验收条整条标题」这一支一开始是覆盖盲区（删掉它 5 条用例全绿），补了第 6 条之后删它就会红。

**这一版不做的**：不新增「队列项 ↔ 验收条 / 里程碑」的持久化字段（那要改账本形状、迁移老账本，单独立项）；不做「早于某时刻的不提醒」的时间窗过滤（那是猜，不是机制）。

### English

This release fixes one thing: **when a goal is wrapped up, work you already did is no longer asked about a second time.**

Requests you make are queued as "unfinished items" (`kind:'queue'` ledger entries). The old completion logic had exactly one filter — `status === 'open'` — and **no notion of "has this since been done"**. Queue entries only stored your own words plus the model's self-described "near which acceptance", with **no link to the acceptance item or milestone it belonged to**; and neither ticking a milestone (`goal_accept`) nor adding an acceptance item (`goal_amend`) ever went back to settle the related queue entry. So unless the model happened to settle it by hand, the entry stayed open forever and was asked about again at wrap-up — 32 historical quotes dumped as one batch, most of them long done (**the report of one session on 2026-12-01, not a measured metric**).

**The new rule: at wrap-up the plugin computes "does this look already done" itself and lists those separately, no longer inside the "adjudicate each one now" list.** Two deterministic signals only, no guessing:

1. **`near-done`**: the entry's `near` string, verified by the existing `findNearItem` (exact match, or the string is exactly "item N"), resolves to an acceptance item that is **already complete** (ticked as a whole, or all of its milestones ticked). This reuses the same yardstick as the routing gate (`doneNearItem`) rather than inventing a new one.
2. **`title-match`**: the entry's text and the title of a **completed** acceptance item, or of a **ticked** milestone, mutually contain one another (whitespace, punctuation and case removed), with both sides at least 2 characters after normalisation — a 1-character title would match a pile of unrelated ideas.

When both signals hit, `near-done` wins (it is the harder one); each entry lands in exactly one bucket; the pending batch keeps its original order and its entries untouched.

**The key trade-off: annotate, never auto-settle.** The ledger is append-only, so marking undone work as done would make it lie; and this repo's standing principle is "rather miss than force a match". So this only surfaces "looks already done" for you to confirm at a glance — it does not change the status for you. Precise settlement still goes through `goal_settle_queue`.

Also: `goal_complete` now returns `doneIdeasCount` / `doneIdeas` (each with `reason` and `matched`); `ideasCount` / `pendingIdeas` now reflect only the **pending** batch; when both batches are empty the message adds not a single character (zero regression).

Verification: all 1866 tests pass, 0 failures (baseline 1860, 6 added). The new cases cover: near hits a ticked item → "looks done"; near hits an unticked item → stays pending; text mutually contains a ticked milestone title → "looks done"; text too short or unrelated → stays pending; both signals hit → appears once with `near-done`; and the "completed acceptance item as a whole" branch. **Mutation-tested**: deleting signal A, deleting signal B, routing everything to pending, routing everything to done-hints, mutating the input, and shuffling the order each turn the corresponding cases red; the "completed acceptance item as a whole" branch was initially a coverage blind spot (deleting it left all 5 cases green) and a 6th case now catches it.

**Not in this release**: no persisted "queue entry ↔ acceptance item/milestone" field (that changes the ledger shape and needs migration — a separate task); no time-window filter ("don't remind me about anything older than X"), which is guesswork rather than a mechanism.

## 0.2.11 — 2026-12-01

中文 / English

### 中文

这一版没有新功能，修的是上一版留下的一个口子：**`confirmReplace` 原本是一个模型自己能按的开关。**

上一版把「会丢进度的整段替换」改成了拒绝，但留了一条出路：只要调用时带上 `confirmReplace: true` 就直接放行。这条出路本意是「用户本人点头之后才走」，可代码从来没检查过用户到底有没有被问过——它只看参数。于是一个会话里发生了这样的事：模型要改目标边界，自己写下「用户拍板改为…」，自己补上 `confirmReplace: true`，一次调用就把 **16 个已打勾的里程碑**作废了；账本留下的是一条正常的替换记录，看不出「用户其实没被问过」。事后我问了当事人，他并没有见过那张问句卡。

**现在的口径：带 `confirmReplace` 不再自动放行，必须先有一张真的问过你的卡。** 具体是：这次替换会造成损失（有条目被删掉、或有里程碑的勾会被作废）时，插件会去找**最近 30 分钟内**的那张问句卡，并且核对卡里有没有真的写清「这次要作废什么」——条目标题要出现，被作废的里程碑 id 也要以独立词出现（`m1` 不会被 `m10` 顶替）。核对通过才放行；否则拒绝，并在拒绝文案里逐条列出**会被作废的里程碑**，同时告诉模型下一步该怎么做：先把这些条目和里程碑 id 写进问题里问用户，用户同意之后再带 `confirmReplace: true` 重试。

**拿不到卡证据时一律拒绝，不是放行。** 问句卡通道没接线（配置漏了、宿主没注入）、查询过程抛错、或者窗口内确实没有卡——这三种情况都拒绝，但文案分开写：前两种说「这次拿不到问句卡证据」，后一种说「还没问过用户」。把「通道坏了」和「用户没点头」混成一句话，会让人以为是自己没同意。

**还顺带修掉了一个更严重的老问题（CI 抓出来的）**：账本的跨进程写锁原先在「查锁状态失败」时，一律当成「陈旧锁」处理，于是会在 Windows 上 `rm` 掉**别人正持有的活锁**——两个进程同时进入写入区，后写的整批覆盖先写的，**静默丢掉已经写进账本的记录**：不报错、子进程退出码还是 0，只有在记录本来该有 9 条时数出 6 条才会露出来。现在锁状态分四种：不存在（只重试抢锁，绝不删）、陈旧（删之前再 stat 一次确认还是同一个陈旧文件）、新的、以及**查不到**（一律按「新的」处理——宁可不删，也绝不抢别人的锁）。实测：注入一次查锁失败后，修前 10 轮里有 9 轮丢数据，修后 0 轮；不注入时修前修后都是全绿。这个问题与 `confirmReplace` 无关，是既有隐患，**多会话并行时最容易触发**，所以单独写在这里。

**关于 `goal_route` 的 add / reopen（同一族的另一个问题，用户实测发现的）**：目标被标成「已完成」之后又新增一条里程碑继续干，看板进度继续往前走，但**「已完成」那个绿标还在**，DSH 底部的原生目标横幅也失效。查下来是两套来源：看板状态由插件从账本归约得出，原生目标是宿主的另一套状态；`goal_route` 的 append 分支会同步原生目标，但 **add 和 reopen 只回退了账本这一侧、漏了原生目标那一侧**。现在两个分支各补一次原生重同步：原生目标若已是 `complete`，插件会**新建一个 active 的**（宿主不允许模型自己 resume）；真的发生了状态变化或降级时，写一条 `native-resync` 账本记录——成功写「已重建」，失败如实写「未能恢复，看板仍推进但自动续轮不会自己继续」。**没发生变化就不写记录，失败也绝不记成成功。** 这一项目前**没有自动化用例**，验证靠真机：发版后在实际会话里跑一次 add，看绿标是否消失、横幅是否回来。

回到 `confirmReplace` 这道闸，说清它保证什么、不保证什么：它保证「有一张真的弹到你面前、并且写清了这次要作废哪几条的问句卡」；它**不保证**你点的是哪个选项——账本记的是那张卡的问题原文与时刻，你选了什么由模型转述。从「模型自己写个参数就能作废」到「模型必须先把话说到你面前、且一条不差地写对」，这一步的收益是实打实的；但把它说成「系统验证了用户点了同意」不是事实。

边界照旧，三种情况完全不受影响：只加不删（`appendMilestones`）、没有已勾里程碑时的整段替换、以及只改目标陈述不碰验收——都不会触发这道检查，一次通过。

还有一处是真机触发时看出来的：拒绝文案里那段「例如」把里程碑 id **写死成了 m1**，一次没删条目时就印出字面占位符「（条目标题）」。换一个会话的模型照抄这个示例，卡里写的 id 是错的，系统按真实 id 核对照样拒 —— 于是「照抄 → 再拒 → 再照抄」，自己把自己锁死。现在示例改用**本次真实**的条目名与里程碑 id（多条件时提示逐条列全）；只在真的没有里程碑作废时，才给不塞 id 的说法。

验证口径：1851 条测试全部通过、0 失败（其中锁相关新增 2 条；上面 `goal_route` 那一项没有自动化用例）（新增 5 条用例：无卡拒绝、卡里没写清拒绝、卡里写清了放行、无损失不阻塞、通道没接线拒绝；另把 7 条旧用例从「带 confirmReplace 就放行」改成「注入覆盖卡才放行」，断言一条没放宽）。另做变异测试：把「没卡就拒」临时改坏，对应用例立刻变红，改回后逐字节一致再变绿。还用真实账本（那次作废 16 个勾的会话）原样重放了一遍，三种情形分别是「拒绝 / 拒绝 / 放行」，与被作废的 16 个里程碑一一对得上。

另外按「引导改动必须盲测」的要求做了一轮：12 个独立被试，只问「下一步第一件事做什么」，不执行。有损场景 8 次（3 个场景 × 2 组 × 2 次）全部选择先弹卡问用户，**0 次**直接带 `confirmReplace: true` 重试；另 4 次测「会不会用过头」——本来没损失的两类情况（只加一条、没勾过的整段换措辞）全部直接改，没有一次多余地弹卡。诚实标注：该轮**无法把功劳单独归给这段拒绝文案**——对照组也能看到 `confirmReplace` 参数描述里的同一句引导，有两个对照被试直接引用了它。两处说的是同一套话，真实环境里也总是同时存在，所以拆分归因对生产没有意义，没有继续跑。

### English

No new features in this release; it closes a hole left by the previous version: **`confirmReplace` used to be a switch the model could flip by itself.**

The previous release turned "a wholesale replacement that would lose progress" into a refusal, but kept one way out: pass `confirmReplace: true` and it was allowed straight through. That way out was meant for "the user personally agreed", yet the code never checked whether the user had actually been asked — it only read the argument. And so, in one session, this happened: the model wanted to change a goal's boundary, wrote "the user decided to switch to…" itself, added `confirmReplace: true` itself, and a single call voided **16 already-ticked milestones**. The ledger recorded an ordinary replacement, with nothing to show that the user had never been asked. I checked with the person afterwards; he had never seen a question card.

**The new rule: passing `confirmReplace` no longer allows anything by itself — a card that really asked you must exist first.** Concretely: when a replacement would cause loss (an entry dropped, or a milestone's tick voided), the plugin looks for a question card from the **last 30 minutes** and checks whether that card really spelled out what would be voided — the entry titles must appear, and the voided milestone ids must appear as standalone words (`m1` is not satisfied by `m10`). Only then is it allowed; otherwise it is refused, the refusal names **every milestone whose tick would be voided**, and it tells the model what to do next: put those entries and milestone ids into a question, ask the user, and retry with `confirmReplace: true` after the user agrees.

**When no card evidence is available it refuses, not allows.** Three cases all refuse, with deliberately different wording: the question-card channel was never wired (missing config, host did not inject it), the lookup itself threw, or there genuinely was no card in the window. The first two say "no question-card evidence is available this time"; the last says "the user has not been asked yet". Merging "the channel is broken" into "the user did not agree" would make people think they were the one who declined.

**A more serious pre-existing defect was fixed along the way (CI caught it)**: the ledger's cross-process write lock used to treat **any** failure to read the lock state as a "stale lock" and `rm` the lock file — which on Windows can delete a lock another process is actively holding. Two processes then entered the write section at once, the later read-modify-write overwrote the earlier one, and **records already written to the ledger were silently lost**: no error, the child processes still exited 0, and it only surfaced when 6 records were counted where 9 should exist. Lock state now has four outcomes: missing (retry the acquisition only, never delete), stale (re-stat right before deleting to confirm it is still the same stale file), fresh, and **unreadable** (always treated as fresh — better to wait than to steal someone else's lock). Measured: with one injected read failure, 9 of 10 rounds lost data before the fix and 0 of 10 after; with no injection both were green. This has nothing to do with `confirmReplace`; it is a pre-existing hazard that shows up most easily when several sessions run in parallel.

**On `goal_route` add / reopen (a related complaint the user hit in real use)**: after a goal is marked complete, adding a milestone to keep working advances the board's progress while the "complete" badge stays put, and the native goal banner at the bottom of DSH stays dead. The cause is two different sources: the board's state is reduced by the plugin from its ledger, while the native goal is a separate piece of host state. `goal_route` synced the native goal on append, but **add and reopen only rolled back the ledger side and missed the native side**. Both branches now resync the native goal: if it is already `complete` the plugin **creates a new active one** (the host does not let a model resume it); a `native-resync` ledger record is written when the state actually changed or degraded — "rebuilt" on success, and on failure an honest "not restored; the board keeps advancing but automatic continuation will not resume on its own". **No record when nothing changed, and a failure is never recorded as a success.** This one currently has **no automated test**; it is verified on a real host: after release, run an add in a live session and check that the badge clears and the banner returns.

Back to the `confirmReplace` guard — what it does and does not guarantee: it guarantees that a question card was really put in front of you and that it spelled out exactly which entries and milestones this replacement would void. It does **not** guarantee which option you picked - the ledger keeps the card's question text and timestamp, and your choice is relayed by the model. Going from "the model writes one argument and progress is gone" to "the model must put the question in front of you and get every id right" is a real gain, but calling it "the system verified that the user approved" would not be true.

Boundaries are unchanged; three cases are entirely unaffected: append-only (`appendMilestones`), a wholesale replacement when nothing has been ticked, and changing only the objective without touching acceptance — none of them trigger this check and all pass in one call.

One more defect showed up only when the guard was triggered on a real host: the example inside the rejection text hard-coded the milestone id as `m1`, and printed the literal placeholder `（条目标题）` whenever no entry was being dropped. A model in a fresh session copying that example writes the wrong id into its card, the coverage check compares against the real id and refuses again — so it loops: copy, refused, copy again. The example now uses the real entry title and milestone id of this particular call (and says so when there is more than one); only when no milestone is being voided does it omit an id rather than invent one.

Verification: all 1851 tests pass with 0 failures (2 of them new for the lock; the `goal_route` item above has no automated test) (5 new cases: refused without a card, refused when the card does not spell it out, allowed when it does, not blocked when there is no loss, refused when the channel is missing; plus 7 existing cases moved from "passing confirmReplace allows" to "passing confirmReplace with a covering card allows", with no assertion loosened). Mutation testing was run as well: breaking "no card means refuse" turned the corresponding cases red immediately, and restoring it byte-for-byte turned them green again. The real ledger from the session that voided 16 ticks was also replayed as-is: the three situations came out "refuse / refuse / allow", matching those 16 voided milestones one by one.

One blind run was also carried out, as required for guidance changes: 12 independent subjects, asked only "what is the first thing you do next", executing nothing. In the lossy scenarios (3 scenarios × 2 groups × 2 runs, 8 runs) every subject chose to raise a question card and ask the user, and **none** retried directly with `confirmReplace: true`; the other 4 runs measured over-blocking — the two no-loss cases (appending one entry, rewording a wholesale replacement where nothing was ticked) were all changed directly, with no unnecessary card. Stated honestly: this run **cannot attribute the result to this rejection text alone**, because the control group could also see the same guidance in the `confirmReplace` parameter description, and two control subjects quoted it directly. Both places say the same thing and always coexist in the real environment, so separating the attribution has no bearing on production, and it was not pursued further.

## 0.2.10 — 2026-11-30

中文 / English

### 中文

这一版没有新功能，修的是上一版（0.2.9）**没拦住的两条路径**，外加一条从来没有接过那道闸的旁路。

**一条都没打勾时，整张验收清单被换掉，却一个字都不说。** 上一版加的拦阻只在「丢掉了已打勾的条目」时才生效；如果一条都没勾，接口照样把整张清单换掉，只回一句「改动：acceptance」——删了几条、分别叫什么，返回值里查不到，账本里也查不到。这正是用户 2026-11-29 踩到的那一次：模型以为在「加一条」，实际把 5 条验收 / 8 个里程碑整段换掉了。现在会逐条点名：「这次整段替换掉了 5 条验收：A / B / C（共 8 个里程碑）」，并在返回值里给出结构化的「替换掉了哪几条」。

**条目标题没变、但下面的里程碑被换掉时，已勾的进度会被悄悄作废。** 迁移逻辑按里程碑 id / 标题认人，认不出就把勾作废；而上一版的拦阻只按「条目标题」配对，标题没变就不算丢，于是进度从 1/3 掉到 0/2，接口只回一句「⚠ 有 1 个勾被作废」，操作照样算成功。现在这一类也直接拒绝，并点名是哪个里程碑的勾会被作废。

**账本留痕补全。** 替换发生时留下的那条记录，原来只写「冲掉了几条已勾的条目」；现在同时写「被整段替换掉哪几条」和「哪个里程碑的勾被作废」，事后查账本能看清「那几条进度是怎么没的」。

边界照旧：只加不删（`appendMilestones`）、「原样写回再加一条」、以及只改目标陈述不碰验收 —— 这三种情况都不会出现上面那句提示，也不会被拦。

验证口径：全量测试全部通过、0 失败（新增用例覆盖上面两类损失与两种不误报，以及 `goal_declare` 这道新闸——其中包含「带 confirmReplace 时放行」与「goal_amend 侧拒绝文案首行逐字未变」）；另用独立只读脚本核对断言，并做变异测试——故意把判据改坏，确认对应用例会变红，证明这些断言真的在跑。

除上面两条之外，还有一条旁路：`goal_declare` 根本没经过那道替换闸。这条是在真机上实测挖出来的，不是推测——重复调用 `goal_declare` 走的是「修订」路径，账本里记的也是一条普通 amend，但它把整份 acceptance 换掉了：在一个已有契约、且第一条验收已经打勾的会话里再声明一次，整段清单被替换、已打勾的里程碑被冲掉，既没有拒绝，也没有点名说清换掉了什么，账本只留下一条普通 amend，看不出已有契约被整个重写了一遍。现在 declare 接上同一把尺子（判据与 `goal_amend` 逐字复用同一套纯函数）：契约里已经有打勾的里程碑、又没有带 `confirmReplace` 时直接拒绝——账本一笔不写、修订号不动、契约不变，拒绝文案点名是哪些条目、哪些里程碑的勾会被作废，并给出两条出路（`appendMilestones` 只加不删，或带 `confirmReplace: true` 再调一次，且这一步需要用户本人确认）；一条都没勾时照旧放行，行为与以前一致。

### English

No new features in this release; it fixes the two paths that version 0.2.9 did not catch, plus one bypass that never went through that guard at all.

**When nothing had been ticked, the whole acceptance list could be replaced without a word.** The guard added in 0.2.9 only fired when already-ticked entries were dropped. With nothing ticked, the whole list was swapped and the reply was a bare "changed: acceptance" — neither the response nor the ledger said how many entries were removed or what they were called. That is exactly what the user hit on 2026-11-29: the model believed it was adding one entry while it replaced 5 entries / 8 milestones. The response now names them one by one ("this wholesale replacement removed 5 acceptance entries: A / B / C (8 milestones in total)") and returns a structured list of what was replaced.

**When an entry kept its title but its milestones were swapped, ticked progress was silently voided.** The migration logic identifies milestones by id or title and voids a tick it cannot match, while the 0.2.9 guard only compared entry titles — an unchanged title counted as "not lost", so progress fell from 1/3 to 0/2 and the reply merely said "⚠ 1 tick voided", still as a success. This case is now refused as well, naming which milestone's tick would be voided.

**The ledger record is now complete.** The record written on a replacement used to say only how many ticked entries were lost; it now also records which entries were replaced wholesale and which milestones had their ticks voided, so the ledger alone can answer "how did that progress disappear".

Unchanged boundaries: append-only (`appendMilestones`), "write the list back verbatim plus one new entry", and changing only the objective without touching acceptance — none of these trigger the message above and none are refused.

Verification: the full suite passed with 0 failures (new cases cover both loss paths and two no-false-positive paths, and the new `goal_declare` guard — including "allowed when `confirmReplace` is passed" and "the first line of the `goal_amend` refusal is byte-identical to before"); a separate read-only script checked the assertions, and mutation testing (deliberately breaking the guard) confirmed the corresponding cases turn red, proving the assertions actually run.

Apart from the two paths above, there is one more bypass: `goal_declare` never went through that replacement guard at all. It was found by testing on a real machine, not by guesswork — a repeated `goal_declare` call takes the "revision" path and the ledger records it as an ordinary amend, but it replaces the whole acceptance list: in a session that already had a contract and whose first acceptance item was already ticked, declaring again swapped the entire list and the ticked milestones were voided along with it, with no refusal and nothing naming what had been replaced; the ledger kept only an ordinary amend, which does not show that an existing contract had been rewritten from end to end. declare now goes through the same yardstick (the criteria reuse, verbatim, the same pure functions as `goal_amend`): when the contract already has ticked milestones and the call does not carry `confirmReplace`, it is refused — nothing is written to the ledger, the revision does not move, the contract does not change, and the refusal names the entries at stake and the milestones whose ticks would be voided, offering two ways out (`appendMilestones`, which only appends, or calling again with `confirmReplace: true`, which needs the user's own confirmation); when nothing is ticked it is still allowed, exactly as before.

## 0.2.9 — 2026-11-29

中文 / English

### 中文

这一版没有新功能，修两处**已经存在的行为不对**。

**销账（`goal_settle_queue`）在条目变长以后就无法按文字销账。** 失败时列出候选条目的信息只带截断到 30 字的文字，而按文字匹配要求相似度 ≥ 0.5；一个 130 字的条目，前 30 字的相似度只有 0.40 —— 差 10 个字。用户拿工具自己显示的那段文字去销账，两边一模一样却一直失败，而失败信息还让他「改口再试」，等于永远试不对。三处一起修：① 候选条目加上 id，失败信息里能直接照抄 id 再销一次；② 文字被截断时点明「共 N 字」，不再把残句当整条；③ 调用方给的前缀只要 ≥ 10 字且真的是某条目的开头，直接命中，不再走相似度打分。原有的相似度路径、阈值与失败文案一个字没动。

**捕获提醒里带着 ①②③④ 四个编号。** 编号对写插件的人来说很清楚，对看到这条提醒的用户毫无意义 —— 模型经常只回一句「按第 ④ 条处理」，用插件的人根本不知道 4 指什么。现在判据改成用「哪种情况」的自然语言描述，并且明确要求模型**用一句大白话告诉用户「这句话我按什么处理了」**，例如「你让我把间距改深一点 —— 这是个具体数值改动，我改完代码就跑测试，不占验收条」。四个判据本身、错误关键词那条限制、以及「只记队列等于没记」的理由一句没少；只是去掉了可以照抄的编号，模型没有数字可引用，只能复述情况。

合并提醒（同一轮捕获到好几句）里，原话清单前面的 ①②③④⑤ **保留**——那是给模型区分「这是第几句原话」用的，和判据编号是两回事。

验证口径：1833 条测试全部通过、0 失败；销账那三处另用临时脚本实测过「130 字条目 + 前 30 字能销掉」「6 字前缀不会误销」「不存在的 id 会列出可照抄的 id 与总字数」。

**`goal_amend` 整段替换验收时，会把已勾过的验收点悄悄冲掉。** 修之前：勾了 3 条、传一个新清单进来，那 3 条勾全部消失，接口只回一句「⚠ 有 3 个勾被作废」——进度丢了，但操作算成功。现在这种情况直接拒绝，并把丢掉的那几条逐条点名（例如「第 1 条「跑通测试」（已打勾）」），同时给出两条出路：`appendMilestones`（只加不删），或 `confirmReplace: true`（我确实知道会丢，就这么办）。被拒时账本一行都不写、契约也没动——拒绝不等于执行。

什么不算「丢」：旧条目的里程碑被原样带到新清单里（按 id 或标题能对上），说明进度被迁移保住了，不拦。判据和迁移逻辑用同一把尺，不会出现「迁移说你还在、闸说你丢了」。

被冲掉时账本会留一条 `acceptance-replaced` 记录，写明冲掉几条、分别叫什么 —— 事后能查「上次那批改动到底丢了什么」。

本版同时把 `goal_amend` 的这几条行为都写进了测试：新增 8 条（三个判据的纯函数、四条端到端、一条账本留痕），并做了变异测试——故意改错一条断言，确认它会红，证明这些断言真的在跑而不是空壳。

### English

No new features in this release — two **existing behaviours that were wrong** are fixed.

**Settling a queue entry by its text stopped working once the entry got long.** When settling failed, the candidate list only carried the first 30 characters of each entry, while text matching required a similarity of at least 0.5. For a 130-character entry the first 30 characters score only 0.40 — ten characters short. A user copying the very text the tool had just shown them could never settle the entry, and the failure message told them to "try phrasing it differently", which could never work. Three things changed together: (1) candidates now carry their id, so the failure message can show an id to copy; (2) truncated text now says how long the full entry is instead of presenting a fragment as the whole thing; (3) a caller-supplied prefix of at least 10 characters that really is the start of an entry now matches directly instead of going through the similarity score. The existing similarity path, its threshold and its failure wording are untouched.

**The capture reminder carried the numbers ①②③④.** The numbering is clear to whoever writes the plugin and meaningless to the user who sees the reminder — models routinely answered with "handled under item ④", which tells a plugin user nothing. The criteria are now phrased as natural-language descriptions of each situation, and the model is explicitly asked to **tell the user in one plain sentence what it did with that sentence**, for example "you asked me to darken the spacing — that is a concrete value change, so I change the code and run the tests rather than touching an acceptance item". All four criteria, the bug-keyword restriction and the "a queue entry nobody can see equals no record at all" rationale are still there; only the copyable numbers are gone, so there is no digit left to quote instead of stating the situation.

In the merged reminder (several sentences captured in one turn), the ①②③④⑤ before the quoted sentences **stay** — those number the sentences for the model, and are a different thing from numbering the criteria.

Verification: all 1833 tests pass, 0 failures; the three settle changes were additionally checked with a throwaway script — a 130-character entry settles from its first 30 characters, a 6-character prefix does not match anything, and an unknown id now lists copyable ids together with each entry's length.

**Replacing the whole acceptance list through `goal_amend` used to wipe out already-checked-off items without saying so.** Before the fix: three acceptance points checked, then a new list passed in, and all three ticks vanished while the call only answered "⚠ 3 ticks were voided" — the progress was gone but the operation counted as a success. It now refuses, names every lost item (for example "item 1 "run the tests" (already checked)"), and offers two ways forward: `appendMilestones` (add only, never remove), or `confirmReplace: true` (I know progress will be lost, do it anyway). A refused call writes nothing to the ledger and leaves the contract untouched — a refusal is not an execution.

What does not count as "lost": when an old item's milestones are carried over into the new list unchanged (matching by id or title), the progress survived the migration, so it is not treated as lost. The check and the migration use the same rule, so there is no case where the migration says the item is still there while the guard claims it was lost.

When a replacement does go through, the ledger records an `acceptance-replaced` entry stating how many items were voided and what they were called — so "what exactly did that batch of changes throw away" can be answered afterwards.

All of these behaviours are covered by tests in this release: eight new cases (pure functions for the three rules, four end-to-end paths, one ledger-record check), plus a mutation test that deliberately breaks one assertion and confirms it goes red, proving the assertions actually run instead of being empty shells.

## 0.2.8 — 2026-11-29

中文 / English

### 中文

这一版没有新功能，是**版本适配**：状态路由跟上宿主自带的准入机制，另外修「测试会随仓库放在哪个目录而变红」并给 CI 加了一道检查。

**状态路由改为跟随宿主自带的准入机制。** 以前这两条路由（面板读目标状态、读锁）自己不管准入；现在把判断交给宿主已有的机制，不再自己另搞一套。在宿主没有提供该机制的运行时（例如桌面版），这段自动放行，行为与以前完全一样。

**两条测试原来只在特定目录布局下才过。** 一条把「插件目录的父目录」写死成了 `plugins`，只派生最后一段目录名——仓库一离开 `plugins/` 就后缀匹配不上，本该放行的写操作被误判成越界；另一条把夹具造在「当前目录」下的绝对路径里，一旦整个项目被放进系统临时目录，源码文件就会被判成临时物、记一条假欠账。现在两条都改成不依赖检出位置：父目录名也派生，夹具改用相对路径。

**CI 新增一道「环境无关性」检查。** 它故意把仓库检出到一个不叫 `plugins` 的目录名下再跑测试——以后任何人（包括外部贡献者）再写出依赖检出路径的测试，会在 CI 上第一次就红，而不是等本地绿、CI 红、没人知道为什么。

CI 里跑测试改用 `scripts/ci-run-tests.mjs`：退出码与 `node --test test/` 完全一致（通过 / 失败判定不变），但失败时会把失败用例名打成 GitHub 注解，红了一看就知道是哪条，不用登录网页翻长日志、也不用令牌。

**Node 最低要求提到 24。** DSH 本体要求的就是 24，插件没理由比宿主更宽松；而且实测 Node 22 的 `zlib.zstdDecompressSync` 解不了多段 zstd —— 同一个 69 MB 会话日志，Node 24 解出 126 MB，Node 22 只解出 252 字节，凡是走这条路径的能力在 22 上都不可用。CI 同步只测 24（windows + linux 两个平台）。

验证口径：干净克隆 + 非 `plugins` 目录名 + 空 `HOME` 三重叠加下，1825 条测试 1825 通过、0 失败；真实会话日志回归在本机有日志时一并跑过，日志不在本机时按设计跳过。改前同样条件是 1813 通过、2 失败。

`src/**` 这版只动了 `state-route.js` 一处（状态路由接入宿主准入机制），另加了 4 条跟着它的回归测试；其余源码未动。

### English

No new features in this release — it is a **compatibility update**: the state route now follows the admission mechanism the host already provides, and tests that only passed under one particular checkout layout are fixed, with a CI check for that class of problem.

**The state route now follows the admission mechanism the host already provides.** The two routes (the panel reading goal state and locks) used to do no admission of their own; the decision is now delegated to the host's existing mechanism instead of a second one being invented here. On a runtime that does not provide it (the desktop app, for example), this section admits everything, so behaviour is exactly as before.

**Two tests depended on where the repo happened to live.** One hardcoded `plugins` as the parent directory and only derived the last path segment — the moment the repo left `plugins/`, suffix matching failed and a write that should have been allowed was rejected as out of scope. The other built its fixture at an absolute path under the current directory, so whenever the project sat inside the system temp directory, a source file was classified as a temporary artefact and a false debt was recorded. Both are now location-independent: the parent directory name is derived too, and the fixture uses a relative path.

**CI gains an "environment independence" check.** It deliberately checks the repository out into a directory that is *not* named `plugins` and runs the tests there — so anyone (including outside contributors) who writes a checkout-path-dependent test sees it go red in CI immediately, instead of local green / CI red with nobody knowing why.

CI now runs the tests through `scripts/ci-run-tests.mjs`: the exit code matches `node --test test/` exactly (the pass/fail verdict is unchanged), but a failure prints the failing test names as GitHub annotations, so a red run tells you which test failed without opening the web UI for a long log or using a token.

**Minimum Node is now 24.** DSH itself requires 24, so the plugin has no reason to be laxer than its host. Measured: Node 22's `zlib.zstdDecompressSync` cannot decode multi-frame zstd — the same 69 MB session log yields 126 MB of output on Node 24 but only 252 bytes on Node 22, so every capability on that path is unusable there. CI now tests 24 only, on both windows and linux.

Verification: under a clean clone, a non-`plugins` directory name and an empty `HOME` at once, all 1,825 tests pass with 0 failures; the real-session-log regression runs when the log is present on the machine and skips by design when it is not. Before the fix the same conditions gave 1,813 pass and 2 fail.

Under `src/**` this release touches exactly one file — `state-route.js` (the state route now goes through the host's admission mechanism) — plus four regression tests that cover it; no other source file changed.

## 0.2.6 — 2026-11-28

中文 / English

### 中文

这一版修的是一个「该拦却拦不住」的缺陷，功能本身没有增加。

**思考通道以前完全不参与判据。** 那条判据只看正文，而 2026-11-28 那次事故里，重复全部发生在思考区——那一步进来 2400 个思考分片、正文分片是 0，计数器一个数都没吃到。现在思考与正文一样参与。

**原来的判据数不到真实的重复形态。** 旧判据是「同一个小碎片连续出现 30 次」，而真实形态是「同一小段循环几百遍」：拿那 2400 个真实分片喂给旧判据，最长只连了 2 次。新增「尾部同一单元连续重复」判据（单元 3~64 字符，默认阈值仍是 30），两条判据任一命中即拦截。**只认连续、不累计**：中间插进任何别的内容就归零重算，跨步跨块都不累加。

**拦下之后你能看见了。** 以前它只发一条模型可见的纠偏消息，聊天区不渲染，所以你什么都看不到。现在会在目标面板的「异常提醒（纯提醒，不用处理）」组里留一条记录，写明连续重复已达上限多少次、重复的是什么；它不挡收尾、不进未完结计数。

真实日志回归：458 那轮连刷 699 次、459 那轮 920 次，都命中；460 那轮只连 24 次，正确地不命中。测试：1816 个全通过，进程退出码 0。

### English

This release fixes a defect where the interruption failed to fire when it should have. No new capability was added.

**The reasoning channel never participated.** The check only looked at visible text, but in the incident on 2026-11-28 every repetition happened in the reasoning stream — that step received 2,400 reasoning deltas and zero text deltas, so the counter never saw a single one. Reasoning now takes part exactly like visible text.

**The old check also could not see the real shape.** It required the same small fragment 30 times in a row, while the real pattern was one short unit looping hundreds of times: fed the 2,400 real deltas, it never counted more than 2. A new "same unit repeating at the tail" check was added (unit length 3–64 characters, default threshold still 30); either check firing interrupts the turn. **Only contiguous runs count, never accumulated totals**: any different content in between resets the count, and it never adds up across steps or blocks.

**You can now see it happen.** Previously the interrupt only sent a steer message that the chat view does not render, so nothing was visible. It now leaves a record in the "anomaly reminders (informational only)" group of the goal panel, stating how many repetitions the run reached and what the repeated content was; it does not block completion and is not counted as an open debt.

Real-log regression: the 458 turn repeated 699 times and the 459 turn 920 times, both interrupted; the 460 turn repeated only 24 times and correctly was not. Tests: 1,816 passing, process exit code 0.

## 0.2.5 — 2026-11-28

中文 / English

### 中文

这一版没有改任何插件行为，只补了「一个正常仓库该有的东西」。起因是 0.2.4 推上去之后，看 npm 页面和 GitHub 首页才发现：README 只有中文、没有 CI、没有 issue 模板、GitHub 的 About 三项全空。

**新增英文版 README。** `README.en.md`，276 行，与中文版逐行对齐——15 个章节标题落在完全相同的行号，15 个工具名、模型选型的全部数字、16 个配置项都原样保留。两份 README 顶部互相加跳转：中文版写 `**中文** | [English](README.en.md)`，英文版写 `[中文](README.md) | **English**`。

**新增 CI。** `.github/workflows/ci.yml`：Ubuntu 和 Windows 两个平台、Node 22，每次 push 到 master 或提 PR 自动跑一千八百多个测试。两个细节是必需的——这个包没有 lock 文件，所以用 `npm install` 而不是 `npm ci`；有 5 个测试会读 `dist/client.js`，所以必须先跑 `npm run build:client` 再跑测试。

**新增协作文件。** `.github/ISSUE_TEMPLATE/` 下的 bug 与功能建议表单、`.github/pull_request_template.md`、`CONTRIBUTING.md`（怎么本地跑起来、提 PR 前要做什么、不接受什么）、`SECURITY.md`（双语；写清「模型能绕过这个插件」不算漏洞——它本来就不是安全边界）。

**补齐 GitHub 仓库 About。** description（和 npm 同一句）、homepage（指向 npm 页面）、8 个 topics（dsh / dsh-plugin / deepseek-harness / cordis / goal-tracking / agent-safety / ai-agent / autonomous-agent）。

测试：1806 个全通过，进程退出码 0。

### English

No plugin behaviour changed in this release. It only fills in what a normal repository is expected to have. After 0.2.4 shipped, looking at the npm page and the GitHub front page made the gaps obvious: the README was Chinese-only, there was no CI, no issue templates, and all three GitHub About fields were empty.

**English README added.** `README.en.md`, 276 lines, aligned with the Chinese version line by line — all 15 section headings land on exactly the same line numbers, and all 15 tool names, every number in the model benchmark table, and all 16 configuration keys are preserved verbatim. The two READMEs link to each other at the top.

**CI added.** `.github/workflows/ci.yml`: Ubuntu and Windows, Node 22, running the full suite of 1,800+ tests on every push to master and every pull request. Two details are load-bearing — this package has no lock file, so it uses `npm install` rather than `npm ci`; and five tests read `dist/client.js`, so `npm run build:client` has to run before the suite.

**Collaboration files added.** Bug and feature-request forms under `.github/ISSUE_TEMPLATE/`, `.github/pull_request_template.md`, `CONTRIBUTING.md` (how to run it locally, what to check before opening a PR, and what will be rejected), and `SECURITY.md` (bilingual; it states plainly that "the model can bypass this plugin" is not a vulnerability, because the plugin was never a security boundary).

**GitHub About filled in.** description (the same sentence as npm), homepage (pointing at the npm page), and 8 topics.

Tests: 1806 passing, process exit code 0.

## 0.2.4 — 2026-11-28

### 中文

**README 拆成两份：给用户的说明书，和给我自己的施工记录**

原来那份 943 行的 README 里，**约 720 行是我的施工日记**——哪些功能还没做、哪些被移除、
「上一版 README 完全没有记录的部分」、内部编号 t52 / t83 / P0-3a、真机验证记录、账本膨胀排查。

这些对**要装这个插件的人**没有任何意义。他打开页面看到「上一版 README 完全没有记录的部分」，
只会觉得这个项目没整理好——他不知道我在说什么。

拆成两个文件：

- **`README.md`（274 行）** —— 只回答陌生人 30 秒内要问的七件事：
  这是什么 / 为什么要用它 / 怎么装 / 头一步怎么用 / 它能做哪几件事 / 有什么限制 / 出问题去哪问。
- **`docs/implementation-notes.md`（783 行）** —— 那 720 行原文照搬，17 段带索引。
  开头写明「这份文档不是给用户看的」，并说明保留理由：
  删掉它，这些设计决策就只剩 git log 里孤零零的一行提交信息。

内容一个字没丢，只是换了位置。

**保留下来的一节：模型选型实测表**

「如果你要换模型：实测参考」——两个模型（Qwen3-8B 83% / 827ms、GLM-4-9B 75%、
Qwen2.5-7B 75%、R1 58%、Qwen3.5-4B 超时、XingChen 29B 25%）、四条选型条件、
以及「模型 + 代码兜底 → 92%」的结论，全部原样保留。
这些是别人选二审模型或路由抽取模型时的实测依据，属于对外有用的技术资料，不是内部备忘。

**测试：诚实守卫从「查词」改成「查两处」**

`test/smoke.test.mjs` 里原来有一条用例断言「README 必须含『已实现』『未实现』两个词」。
拆完之后它红了——但内容没丢，只是换了位置。所以没有删掉它，而是把它改得更严：

- README 必须有一节写清「它做不到什么」+ 声明「不是安全边界」+ 两条具体边界（空话不算）；
- `docs/implementation-notes.md` 必须有「已实现」「未实现」两份清单，
  且契约存储 / 漂移规则 / 选项卡三个能力词必须仍在（证明是搬家不是删掉）；
- README 必须列出模型可用的工具。

这样用户看的说明书保持干净，而「哪些做了哪些没做」这个事实仍然被用例钉在仓库里。

### English

**Split the README into two files: a user guide, and my own build notes**

Of the original 943-line README, roughly 720 lines were my build log — what is not implemented
yet, what was removed, "the parts the previous README never documented", internal ticket ids
(t52 / t83 / P0-3a), real-machine verification records, ledger-growth investigations.

None of that means anything to someone who wants to install the plugin. Seeing "the parts the
previous README never documented" in a public README just makes the project look unkempt — they
have no idea what I am talking about.

Split into two files:

- **`README.md` (274 lines)** — answers only the seven questions a stranger asks within 30 seconds:
  what is it / why would I want it / how do I install it / what is the first step / what can it do /
  what are its limits / where do I report problems.
- **`docs/implementation-notes.md` (783 lines)** — those 720 lines moved verbatim, with a
  17-section index. Its opening states plainly that it is not written for users, and why it is kept:
  delete it and these design decisions survive only as a lonely git-log line.

Nothing was dropped. It moved.

**One section deliberately kept: the model benchmark table**

"If you want to swap the model: measured reference" keeps every reading — Qwen3-8B 83% / 827ms,
GLM-4-9B 75%, Qwen2.5-7B 75%, R1 58%, Qwen3.5-4B all timeouts, XingChen 29B 25% — plus the four
selection criteria and the "model + code fallback → 92%" result. This is useful reference data for
anyone choosing a reviewer or route-extraction model, not internal bookkeeping.

**Tests: the honesty guard now checks two places instead of one word list**

`test/smoke.test.mjs` used to assert that README.md contains both "已实现" and "未实现". After the
split it failed — but nothing was lost, it merely moved. So the case was not deleted, it was
tightened:

- README must have a limits section, must declare it is not a security boundary, and must name two
  concrete limits (a vague sentence does not count);
- `docs/implementation-notes.md` must list both implemented and not-implemented items, and the three
  capability words (contract store / drift rules / tabs) must still be present — proof of a move,
  not a deletion;
- README must list the tools available to the model.

The user-facing guide stays clean, while "what is done and what is not" remains pinned in the repo
by a test that fails loudly if anyone quietly removes it.

## 0.2.3 — 2026-11-28

### 中文

**修好「循环检测在真机上从不触发」——它把每次调用都会变的**耗时**当成了「结果不同」**

循环检测判定「原地打转」的条件是「调用相同 **且** 结果相同」。真机上跑同一条命令四次，
结果明明是同一份输出，检测器却认为每次都不一样，于是第 4 次照样放行。

根因在结果指纹：`resultKey` 原来是 `hashText(resultText)`，**原样把整段结果拿去哈希**。
而工具结果里带 `durationMs` 这类耗时字段（`dsh-ops` 的 `execution.js:103` 写的是
`durationMs: Math.max(0, Math.round(performance.now() - startedAt))`），每跑一次就差几毫秒 ——
指纹每次都不同，「结果相同」这个条件永远不成立。

原有的 `normalizeVolatile` 兜不住它：那个正则只吃 **≥10 位**数字（毫秒时间戳的量级），
而 `durationMs` 只有三位。

改法是**按字段名挑、不按位数一刀切**：新增 `VOLATILE_TIMING_RE`，只把
`durationMs` / `elapsedMs` / `tookMs` 这类**耗时**字段的值换成 `<num>`。

为什么不一刀切掉所有数字：结果里「3 个文件 → 4 个文件」是**有进展**，只有**耗时**才是
「没进展」。一刀切会把这两者混成一样，反而制造误报。

配套加了两条用例：一条固定「**只有耗时不同 → 要拦**」（耗时不是进展），一条固定
「**结果文字不同 → 不拦**」（归一化不许过头）。「结果完全一致 → 第 4 次拦」这条行为
由**既有**用例（`test/interrupt.test.mjs:129`）钉住，本次没有重写它。全套 1806 条测试通过。

同时补上一份真机验证记录 `docs/verification-2026-11-28.md`：三组对照（开 / 关 / 回归）
的真实读数、面板关掉检测器的路径、桌面端与 web 端的实测证据，以及三条「容易骗自己」的坑
（`continuum_restart` 返回「已受理」不等于已执行，要认 GUI 端口真的变了）。

### English

**Fixed "loop detection never fires on a real host" — it treated per-run **timing** as "different result".**

Loop detection fires when "the call is identical **and** the result is identical". On a real host we
ran the same command four times; the output was byte-identical, yet the detector saw a different
result every time and let the fourth call through.

Root cause was the result fingerprint: `resultKey` was `hashText(resultText)`, hashing the whole
raw result. Tool results carry timing fields such as `durationMs` (`dsh-ops` writes
`durationMs: Math.max(0, Math.round(performance.now() - startedAt))` in `execution.js:103`), which
differ by a few milliseconds on every run — so the fingerprint never matched and "same result" never
held.

The existing `normalizeVolatile` could not absorb it: that regex only matches **10+ digit**
numbers (millisecond-timestamp scale), while a `durationMs` value has three digits.

The fix keys on the **field name** instead of digit count: a new `VOLATILE_TIMING_RE` rewrites only
the value of **timing** fields (`durationMs` / `elapsedMs` / `tookMs` …) to `<num>`.

It deliberately does not blank out every number: in a result, "3 files → 4 files" is **progress**,
while only **elapsed time** means "no progress". Blanking everything would conflate the two and
create false positives.

Two tests pin the behaviour: one requires that a **timing-only** difference still trips (elapsed
time is not progress), the other requires that a difference in the **result text** does not trip
(normalisation must not overshoot). The "identical result trips on the 4th call" behaviour was
already pinned by an **existing** test (`test/interrupt.test.mjs:129`) and was not rewritten here.
Full suite: 1806 passing.

Also added a real-host verification record, `docs/verification-2026-11-28.md`: the on / off /
regression readings, the settings-page path for switching a detector off, the desktop and hosted-web
evidence, and three "easy to fool yourself" pitfalls — including that `continuum_restart` answering
"accepted" does not mean it executed; the GUI port actually changing is the evidence.

## 0.2.2 — 2026-11-28

### 中文

**去掉拦截文案里那句「或者在设置页把这一项关掉」——它等于告诉主代理「被拦了就去把闸关掉」**

「轮次控制」的拦截文案原来给出两条出路：

1. 用户回一句「继续」即可；
2. **或者在设置页把「工具连续失败 / 循环检测」这一项关掉，之后同类调用不再被拦。**

第 2 条是**自我破坏**：它把「绕过这道闸」的路当作出路，直接指给了模型。真机上已经发生过 ——
主代理被拦之后**直接改 `stuck-config.json`** 把检测器关掉。

改法（用户本人批准的文案，逐字写进拦截文案）：

```
★ 关闭检测器**不是模型能自行决定的事**：
  · 只有用户本人能在设置页把它关掉；
  · 如果你认为这是误拦，只能向用户说明情况、请他决定，
    不得自行用任何方式（改设置 / 改配置文件 / 绕过工具）关掉或削弱它。
```

关键区别是**「只有用户本人能关」**，而不是「你请求用户许可、然后自己关」—— 后者等于把「关」的
资格又交回模型手里。

同一条规矩按 `docs/model-guidance-first.md` 第 3 节写**两个位置**：

- **落位 A（长规格）**：拦截文案本身 —— 被拦的那一刻要看到「你没有资格关它」；
- **落位 B（每回合唤起）**：每个**用户回合**一次的注入里放一句短唤起（≤200 码点、不含判据）——
  只写在拦截文案里的话，这条规矩只活在被拦的那一刻，会随文案改动一起消失。

顺带修掉另外两处**同一种毛病**的表述：「文本重复」检测器的停止通知，以及拦截文案里
「可在设置页…单独关掉这一项」那句括注。修完之后，`src/index.js` 里所有**模型看得见**的
「关掉检测器」都只有一种语义：**只有用户能关，模型不得自行关**。

### English

**Removed the "or turn it off in the settings page" line from the round-control denial text —
it was telling the main agent to switch the gate off when it got blocked.**

The denial text offered two ways out: the user replies "continue", **or turn off
"tool failure / loop detection" in the settings page**.

The second one was self-defeating: it handed the model the bypass path as a legitimate way out.
It already happened in production — a main agent **edited `stuck-config.json`** to switch the
detector off after being blocked.

The replacement (wording approved by the user, copied verbatim) makes the ownership explicit:
**only the user can turn the detector off**. The model may report a suspected false positive and
let the user decide; it must not weaken the detector in any way (settings, config file, or by
going around the tool).

Per `docs/model-guidance-first.md` §3 the same rule is now written in **two places**: the long
spec in the denial text (landing A) and a short reminder (≤200 code points, no criteria) injected
once per **user turn** (landing B) — a rule that lives only inside a denial message disappears
with the next copy edit.

Two more model-visible wordings with the same defect were fixed as well (the "text repeat"
detector's stop notice, and the "you can switch it off separately in the settings page"
parenthetical inside the denial text), so every model-visible mention of turning a detector off
now carries one single meaning: **only the user may turn it off; the model must not**.

## 0.2.1 — 2026-11-28

### 中文

**删掉一段临时诊断插桩，并修掉它暴露出来的真 bug：二分法开关读错了 `mode.txt` 的目录**

定位「默认全开后为什么仍不拦」时临时加过一段 9 行的插桩（把「会话 id 取没取到」写进
`interrupt-debug.log`）。插桩自己的注释里写着「定位完就删」，但仓里没有任何清理机制 ——
不删，它就会跟着下一个版本一起发出去。本次删干净。

删插桩时顺手核了一遍它用的那个路径，发现**一个真 bug**：

二分法开关（`<stateDir>/mode.txt`）的三处调用读的是 `config?.stateDir`，而这个值拿不到：

- `stateDir` **不在本插件的 Config schema 里** → 宿主按 schema 校验配置，没声明的键会被**悄悄丢掉**，
  所以它默认恒为 `undefined`，宿主根本不会把它传进来。

于是 `String(config?.stateDir ?? '')` 得空串 → `path.join('', 'mode.txt')` 得到**相对路径**
→ `mode.txt` 落到**宿主进程 CWD**（实测在 `~/.dsh/profiles/desktop/`），而规范目录
`~/.dsh/storages/dsh-goal-contract/` 里那份 `mode.txt`（内容 `full`）**永远读不到**。

后果不是「开关失灵」这么轻：在 CWD 丢一个写 `no-pre` 的 `mode.txt`，就能让整个
`tools/pre-execute` **静默消失** —— 插件看上去正常跑，但那道闸根本没挂上。

修法：三处 `gcOff` 调用统一改用 `diagnosticDir`（组合层显式给了 `stateDir` 就用它，
否则用默认的 `~/.dsh/storages/dsh-goal-contract`）—— 与诊断日志、判定记录同一个来源。

- `gcOff('all', …)`（apply 开头）、`gcOff('guard', …)`（`tools.guard` 注册处）、
  `gcOff('pre', …)`（`tools/pre-execute` 注册处）三处都改了；
- `diagnosticDir` 的计算**提到** `gcOff('all')` 之前 —— 让「开关读哪个目录」和
  「日志写哪个目录」永远是同一个答案；
- **没有新增配置项**：`stateDir` 仍然不在 Config schema 里，本次只是把读法改对。

### English

**Removed a temporary diagnostic probe, and fixed the real bug it exposed: the
binary-search switch was reading `mode.txt` from the wrong directory**

Locating "why does it still not interrupt even though everything is on by default" needed a
9-line probe that wrote "did we get a session id" into `interrupt-debug.log`. The probe's own
comment said "delete this once located", but nothing in the repo would ever delete it — so it
would have shipped with the next release. It is gone now.

While removing it, checking the path it used turned up **a real bug**:

All three call sites of the binary-search switch (`<stateDir>/mode.txt`) read
`config?.stateDir`, and that value cannot be obtained:

- `stateDir` is **not in this plugin's Config schema** → the host validates the config
  against that schema and **silently strips** the keys it does not declare, so the value
  is `undefined` by default and never reaches the plugin at all.

So `String(config?.stateDir ?? '')` is the empty string → `path.join('', 'mode.txt')`
produces a **relative path** → `mode.txt` lands in the **host process CWD** (measured:
`~/.dsh/profiles/desktop/`), while the canonical directory
`~/.dsh/storages/dsh-goal-contract/` holds a `mode.txt` (contents: `full`) that
**can never be read**.

The consequence is heavier than "the switch stops working": drop a `mode.txt` containing
`no-pre` into the CWD and the whole `tools/pre-execute` hook **silently disappears** — the
plugin looks like it is running fine, but that gate was never mounted.

The fix: all three `gcOff` call sites now use `diagnosticDir` (the composition layer's
explicit `stateDir` when given, otherwise the default
`~/.dsh/storages/dsh-goal-contract`) — the same source the diagnostic logs and the
decision ledger already use.

- `gcOff('all', …)` (top of `apply`), `gcOff('guard', …)` (`tools.guard` registration) and
  `gcOff('pre', …)` (`tools/pre-execute` registration) were all changed;
- the `diagnosticDir` computation was **moved above** `gcOff('all')`, so "which directory
  does the switch read" and "which directory do the logs go to" are always the same answer;
- **no new configuration option was added**: `stateDir` is still absent from the Config
  schema; only the way it is read was fixed.

## 0.2.0 — 2026-11-28

### 中文

**三个「强制打断」检测器改回默认全开，并修掉一处「默认值和运行时判定打架」**

用户 2026-11-26 拍板「三检测器全开」，2026-11-27 的实现改成了**默认全部关闭**
（理由：三种判据误报率不同，逐个打开才能定位误杀）。2026-11-28 用户明确要求按原拍板执行。

**改默认值的过程中发现了一个更值得记的事实**：光把 `DEFAULT_STUCK_CONFIG.interrupt`
里三处 `enabled` 改成 `true` **不够** —— 还有一道判定会把它抹掉：

```js
// src/stuck.js（改前）
const enabled = kindSource.enabled === true;   // undefined === true → false
```

后果：`normalizeStuckConfig({})` **永远返回全 false** —— 也就是说，
**界面上看到的「默认值」和运行时实际生效的值不是同一个东西**。
不先实测就宣布改完，会以为改好了。

现在三处（默认值 / `normalizeInterruptConfig` / `interruptConfigOf`）统一成同一口径：

- **缺值 / undefined / 老配置 → 走默认值**（现为全开）
- **显式 false → 关**
- **显式 true → 开**

误杀时的定位手段仍在：设置页可以**逐个单独关**（关掉其余两个看是不是它）。

测试同步更新：`test/stuck.test.mjs` 里三块「默认值期望」的断言 `false → true`（9 处），
**而「显式 false 才算关」那条对照组（`{ enabled: false }` 无 max）保持不动** —— 它测的是另一件事。

全量 1804 / 1804 / 0。

### English

**The three "forced interrupt" detectors default to ON again, plus a fix for a
"default value disagrees with runtime judgement" trap**

The user decided "all three detectors on" on 2026-11-26; the 2026-11-27 implementation
flipped them to default OFF (rationale: the three detectors have different false-positive
rates, so enabling them one at a time makes it possible to locate the one misfiring).
On 2026-11-28 the user asked for the original decision to be honoured.

**Changing the default surfaced a fact worth recording**: flipping the three `enabled`
flags in `DEFAULT_STUCK_CONFIG.interrupt` to `true` was **not enough** — another
judgement erased it:

```js
// src/stuck.js (before)
const enabled = kindSource.enabled === true;   // undefined === true → false
```

So `normalizeStuckConfig({})` **always returned all-false** — the "default" the UI showed
and the value actually in force at runtime were two different things. Declaring the change
done without measuring it first would have left it broken.

All three places now share one rule: **missing → use the default (now on);
explicit false → off; explicit true → on.** Per-detector disabling remains available for
locating false positives. Tests updated accordingly (9 default-value assertions `false → true`);
the "explicit false turns it off" control case is untouched. Full suite 1804 / 1804 / 0.

## 0.1.6 — 2026-11-28

### 中文

**allow 清单里写 `file_changed:<路径>` 永远匹配不上（2026-11-28 修复）**

CodeKG 的 allow 清单，条目按官方示例格式写成 `<类型>:<路径>`，
例如 `file_changed:plugins/x/src/client.js`。而 `pathMatchMode` 把**整条**当路径去比对 ——
模式里多了一截类型前缀，连「后缀兜底」也兜不住，永远返回 `none`。

后果很实际：**照官方示例格式写 allow 清单，会被一直判成「未授权」；只有写裸路径才通过。**
子代理 `panel-obj-title` 实测被这个卡了 6 次：「`pathMatchMode('file_changed:...', 目标)` = none，
而裸路径 = suffix、裸绝对路径 = exact」。

修法：在 `pathMatchMode` 比对前，把**模式侧**的类型前缀剥掉（`file_changed` / `file_added` /
`file_removed` / `before` / `after`，大小写不敏感）。**目标侧不剥** —— 目标是宿主传来的真实路径。

两个刻意的取舍：

1. **用白名单，不用「任意 `xxx:` 前缀」**。Windows 盘符 `C:` 长得一模一样；
   用宽松正则会把它剥成 `/repo/a.js`，把绝对路径降级成相对路径 —— 比原 bug 更坏。
2. **未知类型名不剥**。将来 CodeKG 加新类型时要显式加进白名单，而不是被静默剥掉后
   悄悄匹配到别的东西。

新增 `test/path-kind-prefix.test.mjs`（6 条），其中 2 条专防回归：
盘符不许被剥、未知前缀不许被剥。此前这条路径**零测试覆盖**。

### English

**`file_changed:<path>` entries in an allow list never matched (fixed 2026-11-28)**

CodeKG allow lists document entries as `<kind>:<path>`, e.g. `file_changed:plugins/x/src/client.js`.
`pathMatchMode` compared the **entire string** as a path — the extra kind prefix meant even the
suffix fallback could not match, so it always returned `none`.

Practical impact: **an allow list written in the documented format was always judged
"unauthorized"; only bare paths worked.** Subagent `panel-obj-title` was blocked by this 6 times.

Fix: strip the kind prefix from the **pattern** side before matching (`file_changed` /
`file_added` / `file_removed` / `before` / `after`, case-insensitive). The **target** side is
left untouched — it is a real path supplied by the host.

Two deliberate trade-offs: (1) a **whitelist**, not "any `xxx:` prefix" — a Windows drive letter
`C:` looks identical and would be stripped into a relative path, which is worse than the original
bug; (2) unknown kind names are not stripped, so new CodeKG kinds must be added explicitly.
Adds `test/path-kind-prefix.test.mjs` (6 cases; 2 guard the drive-letter and unknown-prefix
regressions). This path previously had **zero test coverage**.

## 0.1.5 — 2026-11-28

### 中文

**设置页二审卡片：两处「控件该不该出现，跟着状态走却不给交代」**（2026-11-28 修复）

用户看截图报了两处，共同病根是同一句话：**控件能不能用跟着别的状态走，但界面上不说为什么。**

**① 主模型「思考强度」静默消失**

- 现象：选了不带 efforts 的模型（如 `XingChenAGI/Xing4.0-29B`），主模型行只剩**两个**下拉，
  而兜底模型那行有**三个**；下面小字还写着「服务商 · 模型 · **思考强度**」——
  **说有三个，实际只有两个**。用户第一反应是「少做了一个」。
- 原实现：`efforts.length > 0 ? <select> : null`（注释写「不给无效选项」）。
- 改法：**始终渲染**下拉；不支持时 `disabled: true` + 只有一项占位「（当前模型不支持）」，
  小字改成「服务商 · 模型（当前模型不支持思考强度）」。主模型与兜底模型**两处都改**。
- 为什么不只是把小字里的「思考强度」删掉：那样用户永远不知道**别的模型支持这个能力**。

**② 「轮数」在代码核对模式下是死参数**

- 现象：用户原话「二审下面保存按钮怎么有一个轮次 10 是什么东西？？？多余的把？」
- 事实：`rounds` 传给 `createCriticGate({ rounds })` —— **二审时最多让模型复核几轮**。
  而「怎么审」选「只用代码核对」（**默认值**）时根本不调模型，这个数字永远用不到。
- 改法：该模式下 `disabled: !critic.available || !critic.enabled` + 灰字
  「（仅『加上大模型复核』时生效）」。**没有删掉它**——切到模型复核模式时它就有用了。

**两条既有断言被改（正当，不是凑数）**

- `test/panel.test.mjs:646-651`：旧断言 `assert.equal(effort, undefined)` 逐字钉死「不渲染」。
  改为「渲染 + disabled === true」，断言数 **9 → 10**。
- `test/panel.test.mjs:1878-1912`：旧断言 `length === 0`。改为「渲染 + disabled + 恰好 1 项占位 option」，
  断言数 **2 → 4**。计数语义从「0 个」变成「恰好 1 个占位」，**钉得更死**。
- 独立验收做了**双向实验**证明正当性：
  - EXP-X（新实现 + 旧断言）→ exit 1，红的正是那两条 ⇒ **旧断言必须改**
  - EXP-Y（旧实现 + 新断言）→ exit 1，5 条新断言自己咬住 ⇒ **新断言不是空断言**
  - 零处降级（无 `===`→`includes`、无字段丢失、无删除）

**验证读数**（独立只读验收子代理自写探针，19 项断言全过）

- `efforts` 为空：`critic-effort` = `exists:true, disabled:true`，1 项占位；
  小字含「当前模型不支持思考强度」
- `efforts` 非空：`exists:true, disabled:false`，3 项；小字「服务商 · 模型 · 思考强度」
- `enabled=false`：`critic-rounds` = `disabled:true` + **有**灰字
- `enabled=true`：`critic-rounds` = `disabled:false` + **无**灰字
- 兜底模型两个状态同上

- 变异验证（验收员重做）：撤回「不支持 → null」→ 5/5 变 3/5（主模型+兜底两条同时红）
- `critic.enabled` 默认值**仍是 false**（`src/critic.js` 与 `src/index.js` 与 HEAD 逐字相同）
- 轮数输入框**还在**（`grep -c critic-rounds` = 2，只增不改）
- 全量测试：`1793 → 1798`（+5），`fail 0`；`client.js --check` 退出码 0

**这次的一条口径**（写下来）：控件因为「当前状态不支持」而不该可用时，
**要保留它并说明原因，不要让它静默消失或静默失效**——
消失会让用户以为功能丢了，失效会让用户以为是自己操作错了。

### English

**Settings page, critic card: two controls whose availability followed other state without saying why** (fixed 2026-11-28)

1. The main model reasoning-effort dropdown silently disappeared when the selected model has no
   efforts, while the fallback row still showed three dropdowns and the caption still read
   "provider - model - effort". It now always renders, disabled, with a single placeholder option,
   and the caption says the current model does not support reasoning effort. Both rows fixed.

2. The rounds field was a dead parameter in code-only mode. It only bounds how many model review
   rounds the critic may use, and the default mode calls no model at all. The input is now disabled
   with a hint explaining it applies only in model-review mode - it was not removed.

**Two existing assertions were changed, legitimately.** The independent verifier ran two
experiments: reverting the assertions while keeping the new implementation fails exactly on those
two; keeping the old implementation with the new assertions fails on five new cases. Assertion
counts only went up (9 -> 10 and 2 -> 4), with no weakening.

Full suite: `1793 -> 1798` (+5), `fail 0`.

**Rule recorded**: when a control is unavailable because of the current state, keep it visible and
say why. Silently hiding makes users think the feature is gone; silently disabling makes them
think they clicked wrong.

## 0.1.4 — 2026-11-28

### 中文

**真 bug：文本重复的次数下拉「能选但存不进去」**（2026-11-28 修复）

- **现象**：设置页「轮次控制 → 强制打断 → 文本重复」的下拉显示 **10**，
  但服务端实际生效值是 **30** —— 界面既显示不出真实值，也选不成 30。
- **根因是两处，少修一处都是假修**：
  1. **客户端**（`src/client.js`）：`textRepeat` 写死 `min:3 / limit:10`，
     而夹取逻辑 `max <= one.limit ? max : one.max` 把 30 判为越界、**回落到残留旧值**。
     下拉因此只有 3~10，永远出不了 30。
  2. **服务端**（`src/state-route.js` 的 `parseInterruptPatch`）：两处钳制都写死
     `MAX_STUCK_THRESHOLD(10)`，**漏了 textRepeat 该走 `MAX_TEXT_REPEAT_THRESHOLD(100)` 的分支**
     （`src/stuck.js` 早就有正确写法，这里没抄）。
     实测：`sent 15/50/75/100 → stored 30`，全部被钳回默认值。
- **修法**：
  - 客户端改成**离散档位** `options: [15, 30, 50, 75, 100]`、默认 `30`；
    三个消费点（下拉生成 / 同步夹取 / 保存夹取）统一走 `stuckInterruptOptionValues` 与
    `stuckInterruptAcceptsMax` 两个新函数，**没有 `options` 的检测器仍走旧的 `min..limit`**；
  - 服务端 `parseInterruptPatch` 两处钳制改成按 kind 取 `upper`；
  - `MAX_TEXT_REPEAT_THRESHOLD` 从 `30` 抬到 `100`（默认值仍是 30，不变）。
- **为什么是这五个档位**：用户 2026-11-28 指定。**这覆盖了设计稿 `:319` 的 3~10**
  （设计稿是 mockup，用户口径优先）。
- **验证读数**（独立只读验收子代理亲自跑，不是执行者自报）：

  | 用户选 | 下拉里有 | 服务端存成 |
  |---|---|---|
  | 15 / 30 / 50 / 75 / 100 | 全部 true | **全部原样存进去** |

  - 「客户端有、服务端存不进的」= **空集**（五档一档不漏）
  - `toolFail.max=15` 仍被拒回 **6**、`loop.max=15` 仍被拒回 **3**（另两个没被顺手放大）
  - `src/index.js` **零钳制**（`:5386` 是调用点不是钳制点），保存路与直调路由共用同一个 `parseInterruptPatch`
- **回归防护**：新增 `test/stuck-interrupt-options.test.mjs`（7 条）+
  `test/state-route-interrupt-upper.test.mjs`（7 条）。
  变异验证：撤回服务端分支 → 7/7 变 4/7；撤回客户端 `options` → 7/7 变 1/7。
- 全量测试：`1779 → 1793`（+14），`fail 0`。

**这次教训**（写下来免得下次重犯）：改「配置项的取值范围」时，**客户端可选集合、
服务端保存钳制、服务端归一化**是三条独立的路径，必须逐一确认。
只改客户端 = 能选不能存；只改服务端 = 能存不能选。**两者都不是修好。**

### English

**Real bug: the text-repeat dropdown could be selected but could not be saved** (fixed 2026-11-28)

- **Symptom**: the dropdown showed **10** while the server-side effective value was **30** —
  the UI could neither show the real value nor let you pick 30.
- **Two root causes; fixing only one is a fake fix**:
  1. **Client** (`src/client.js`): `textRepeat` was hard-coded to `min:3 / limit:10`, and the
     clamp `max <= one.limit ? max : one.max` treated 30 as out-of-range and **fell back to a
     stale value**, so the dropdown could never offer 30.
  2. **Server** (`src/state-route.js` `parseInterruptPatch`): both clamps hard-coded
     `MAX_STUCK_THRESHOLD(10)` and **missed the textRepeat branch** that `src/stuck.js` already had.
     Measured: `sent 15/50/75/100 -> stored 30`.
- **Fix**: client switched to discrete `options: [15, 30, 50, 75, 100]` (default 30) via two new
  helpers, so detectors without `options` keep the old `min..limit` behaviour; server clamps now
  pick `upper` per kind; `MAX_TEXT_REPEAT_THRESHOLD` raised `30 -> 100` (default stays 30).
- **Why these five values**: specified by the user on 2026-11-28, overriding the mockup 3~10.
- **Verified** by an independent read-only verifier: all five values round-trip unchanged; the set
  "client offers but server rejects" is **empty**; the other two detectors were not widened.
- Full suite: `1779 -> 1793` (+14), `fail 0`.

**Lesson recorded**: when changing the allowed range of a config value, the client option set, the
server save clamp and the server normalizer are three independent paths - check all three.

## 0.1.3 — 2026-11-28

### 中文

**真 bug：`goal_debts` 在 70 个会话上整只工具报废**（2026-11-28 修复）

- **现象**：调用 `goal_debts` 返回 `invalid output`，一条欠账都读不出来。
- **根因**：读取侧把「工具连续失败」这类**异常提醒**重分类成 `type=anomaly`
  （`src/debts.js:448`），而输出 schema 的 `kind` enum 只有 4 个值、且三处
  `additionalProperties:false` 是严格模式 —— **清单里只要一条越界，整次输出被拒**，
  不是只丢那一条。
- **修法**（**没动 enum、没动账本格式**）：
  1. 产出侧把异常提醒拆到独立数组 `anomalies`，schema 给它单独一份
     `ANOMALY_ITEM_PROPERTIES`（`kind` 固定 `anomaly`）；
  2. 产出侧加 `DEBT_KINDS.includes(kind)` 白名单兜底，将来账本混进怪值也不会报废；
  3. `total` 口径改为「范围内**欠账**条数」（原来把异常提醒也算进去了，那本身就是 bug 的一部分）。
- **真机读数**（独立验收子代理复跑）：
  - 修前：2275 账本 / 2431 欠账行 / **267 条越界** / **70 个会话**，其中 **69 个会话的输出过不了自己的 schema**；
  - 修后：**0 条越界 / 0 个会话过不了 schema / 267 条全部归位到 anomalies**。
- **回归防护**：新增 `test/debts-anomaly-split.test.mjs`（5 条行为级用例）。
  变异验证：把拆分逻辑撤回后，用例从 5/5 变 2/5，失败原文正是
  `value.debts[0].kind: "anomaly" 不在 enum 里` —— 与真机事故形状一致。
- 全量测试：`1774 → 1779`（+5 条新用例），`fail 0`。

**已知缺口**（本次未修，已记录）：`fail()` 的三个错误分支里的 `anomalies` 键
**目前没有测试覆盖** —— 变异实验（删掉它）不会让任何用例变红。今天的代码是对的，
但将来谁漏了这一行，测试拦不住。

### English

**Real bug: `goal_debts` was completely broken on 70 sessions** (fixed 2026-11-28)

- **Symptom**: `goal_debts` returned `invalid output` and no debt could be read at all.
- **Root cause**: the read path reclassifies "tool keeps failing" reminders as
  `type=anomaly` (`src/debts.js:448`), but the output schema declares `kind` with an
  enum of only four values under `additionalProperties:false` — **a single out-of-enum
  row rejects the entire tool output**, not just that row.
- **Fix** (no enum change, no on-disk ledger change):
  1. the producer now puts anomaly reminders into a separate `anomalies` array with its
     own `ANOMALY_ITEM_PROPERTIES` (`kind` pinned to `anomaly`);
  2. a `DEBT_KINDS.includes(kind)` allow-list guards the `debts` array;
  3. `total` now counts **debts only** (it used to include anomalies, which was itself
     part of the bug).
- **Measured on the real ledger** (re-run by an independent read-only verifier):
  - before: 2275 files / 2431 debt rows / **267 out-of-enum rows** / **70 sessions**,
    of which **69 failed their own output schema**;
  - after: **0 out-of-enum rows, 0 failing sessions, all 267 moved into anomalies**.
- **Regression guard**: new `test/debts-anomaly-split.test.mjs` (5 behaviour-level cases).
  Mutation check: reverting the split turns 5/5 into 2/5 with
  `value.debts[0].kind: "anomaly" not in enum` — the same shape as the real incident.
- Full suite: `1774 → 1779` (+5), `fail 0`.

**Known gap** (not fixed here): the `anomalies` key inside the three `fail()` error
branches has **no test coverage** — deleting it turns nothing red today.

## 0.1.2 — 2026-11-27

### 中文

**测试基础设施：两处「检查写了但没人看得见」的缺陷**（2026-11-27 修复）

- `test/stream-breaker.test.mjs` **从来没被入口垫片引用** —— 那 13 个用例一直没进过验收命令。
- 垫片的「漏引用自检」原来直接 `throw`，但 `node:test` 会把模块顶层的 throw 吞成
  `uncaughtException`，**fail 计数一点不变**。后果：自检明明在喊「某份测试没被引用」，
  报表照样显示「fail 11（全是既有失败）」，谁也不会注意到。
  改成一条真测试后，漏引用会让 fail 计数 +1、报表当场变红。

验收读数（实测）：`tests 1758 → 1774`、`pass 1747 → 1763`、`fail 11 → 11`（零新增）。
多出来的 16 例 = stream-breaker 的 15 例（本来就存在、只是没被跑）+ 1 条垫片自检。

这一版把「强制打断」从纸面做成了真会停的东西，并把面板上一直占地方却没用的几段文字清掉了。

**强制打断：三个检测器全部接进运行时**

设置页「轮次控制」卡里新增「强制打断」整块：一个子开关 + 三个勾选框 + 三个下拉（工具连续失败 6 / 循环检测 3 / 文本重复 6，都可调）。勾上之后：

- **工具连续失败**：同一个工具连续报错到阈值，再调它会被当场拒绝（`tools/pre-execute` 返回 `deny`），只拒这一条调用，不打断整轮。
- **循环检测**：看的是「调用参数 + 返回结果」的指纹。**结果变了就算有进展**——同一个命令跑两次但输出不同，不拦。另外能抓「来回摆」（A→B→A→B）。参数里的时间戳会先归一化，所以「同一件事重试」照样抓得到。
- **文本重复**：模型正文反复吐同一段时**截断本轮输出、回合正常结束**。判据是「连续相同的 `text-delta` 数」，**代码默认阈值 10**（下拉档位 3 / 6 / 10 / 30 …）。本次实测时用户把它配成 **30**，理由是「原抄 `dsh-loop-guard` 的 60 太大、卡死时等太久」；这个 30 是**配置值**，不是默认值。`------` 这类表格线和正常长文不会误报。

只读工具（read / grep / glob 等 12 个）失败不计入「工具连续失败」——读文件失败没有破坏性，算进去会误伤最正常的排查。但「反复读同一个不存在的文件、结果都一样」仍然会被循环检测拦下。

拦截文案照交接文档原样，不做改写。

**拦截不会把会话锁死**（2026-11-27 修，同版内修复）

第一版接线有个致命缺陷：**某条调用被拦过一次之后，第 4 次起会永久拦下去**，用户看到的是「所有会话都提示【轮次控制已拦截】然后动不了」。

原因有两层：① 它把「我自己拒绝了这次调用」也当成一次工具失败记进历史 —— 而拒绝文案是恒定的，于是「参数相同 + 结果相同」把循环判据（默认 3 次）喂满；② `reset()` 在接线层没有任何调用点，计数跨轮永不归零，锁死无法自愈。

现在**拦下这一条之后立刻清零本会话计数**：语义变成「拦一次、重新起算」。真死循环仍然每攒够阈值就被拦一次，但不会锁死。回归测试用「同一参数 + 恒定拒绝文案」连跑多次，要求被拦次数落在很小的区间内 —— 修好之前实测是被拦得更频繁（从达到阈值那一次起就一直拦）。

同一条纪律适用于以后任何闸：**「闸自己拒绝了」不是「工具失败了」的证据，计数器也不许只增不减。**

配置会真正落盘：勾选与阈值重启后还在。以前设置页能勾但存不住——`updateStuckConfig` / `readStuckOverride` / `writeStuckOverride` 三层都没带这个字段，现在三层都通了。

**面板：清掉三段旧版本残留**

「目标契约」卡里删掉了卡片标题、只读说明句和「修订号」那一行——它们跟页面上方的信息重复，而且「目标契约」是插件自己的名字，不该出现在用户面前。「里程碑 / 阶段」这个行标签也去掉了：那个框本来就是里程碑。

「还没完的事」这一列改名为「未完结事项」，欠账与用户待定条目合成一组（每条仍带自己的来源标签），「异常提醒」保持独立一组。

**砍掉 roundStall / roundStop 两级**

轮次控制原来的「提醒 / 停止」两级整体删除。它和新的三检测器是两套判据，并存只会让「为什么这次没拦」变得说不清。`stuckInstruction`（工具连续失败那条）保留。

**修掉设置页思考强度下拉点不动的毛病**

三种情况现在都会给出原因，不再是一个灰框让人猜。

### English

This release turns "forced interrupt" from a document into something that actually stops the model, and removes several lines of leftover text from the panel.

**Forced interrupt: all three detectors are wired into the runtime**

The settings page's turn-control card gains a "forced interrupt" block: one sub-switch, three checkboxes and three dropdowns (consecutive tool failures 6 / loop detection 3 / text repetition 6, all adjustable). Once enabled:

- **Consecutive tool failures**: when one tool fails repeatedly up to the threshold, the next call to it is denied at `tools/pre-execute` — only that one call, never the whole turn.
- **Loop detection**: based on a fingerprint of "arguments + result". **A changed result counts as progress** — the same command run twice with different output is not blocked. Back-and-forth patterns (A→B→A→B) are also caught. Timestamps in arguments are normalized first, so genuine retries are still detected.
- **Text repetition**: when the model's own text repeats the same passage, this turn's output is **truncated** and the turn ends normally. The criterion is the count of consecutive identical `text-delta` chunks, default threshold **30** (originally 60, taken from `dsh-loop-guard`; lowered on user request). Table rules like `------` and ordinary long prose do not trigger it.

Failures of read-only tools (read / grep / glob and nine others) do not count toward "consecutive failures" — a failed read is harmless, and counting it would punish ordinary investigation. Repeatedly reading the same missing file with identical results is still caught by loop detection.

The denial text is used verbatim from the handoff document.

**Interrupting never locks the session out** (fixed 2026-11-27, same release)

The first wiring had a fatal defect: **once a call had been denied a single time, it stayed denied forever from the 4th attempt on** — users saw "every session shows 【轮次控制已拦截】 and then nothing works".

Two causes stacked: ① the interceptor recorded **its own denial** as a failed tool call, and since the denial text is constant, "same arguments + same result" saturated the loop detector (default 3); ② `reset()` had no call site in the wiring layer, so counters accumulated across turns forever and the lock-in could never heal.

Now **each denial immediately clears that session's counters**: the semantics are "deny once, start over". A genuine loop is still denied every time it reaches the threshold, but it can no longer wedge the session. The regression test replays the same call with a constant denial text many times and requires the denial count to land in a small range — before the fix it was denied far more often (once the threshold was reached it kept denying).

The same discipline applies to any future gate: **"the gate denied this" is not evidence that "the tool failed", and counters must never only ever grow.**

Configuration now actually persists: checkboxes and thresholds survive a restart. Previously the settings page accepted changes but the value was dropped by `updateStuckConfig` / `readStuckOverride` / `writeStuckOverride`; all three layers now carry it.

**Panel: three pieces of stale text removed**

The contract card no longer shows its own title, the read-only explanation, or the revision row — they duplicated information already visible above, and the plugin's own name does not belong in front of the user. The "milestones / stages" row label is gone too: the whole box is milestones.

The "not done yet" column is renamed "unfinished items", with debts and user-pending notes merged into one group (each row keeps its source label); "anomalies" stays a separate group.

**roundStall / roundStop removed**

The old two-level "remind / stop" turn control is deleted entirely. It and the new three detectors were two separate rule sets; keeping both made "why wasn't this blocked" unanswerable. `stuckInstruction` (the consecutive-failure path) is kept.

**Settings page: thinking-effort dropdown no longer dead**

All three cases now explain themselves instead of showing a grey box and leaving the user guessing.

## 0.1.1 — 2026-11-25

### 中文

这是本插件第一个对外发布的版本（`0.1.0` 从未发布）。它给一次会话立一份目标契约——要交付什么、允许动什么、明确不许动什么、怎样才算做完——并把每次变更记成 append-only 的台账。

**目标与里程碑**

- 面板上的「最近改了什么」改名为「目标和里程碑变更台账」，并且只记录**目标与里程碑本身的变化**（立目标、改目标、勾里程碑、报轮次、收尾、暂停、状态变化）。简报、诊断采样、对账闸标记这类过程记录一律不再出现——以前它们会以「技术原文」的名义混进台账。
- 删除旧的「契约详情」子页签与旧变更台账卡片，只保留新的三列仪表盘。
- 仪表盘第一列的目标文字加「当前目标：」前缀，过长时换行而不是截断。

**同步按钮**

- 按钮状态补上「未创建目标」与「读取中…」两态：还没有目标时不再假装能同步；状态还没取到时说「读取中」，不再闪一下「无法同步」。
- 目标文字与右侧状态栏按钮统一字号。
- 去掉这里的第二个同步按钮（同步入口保留在输入框上方那一条）。

**修掉两个状态显示错误**

- **换掉整套目标后按钮仍显示「已完成」**：判据原来是「账本里最后一条 phase 事件是不是 complete」，而 `goal_amend` 换掉验收条之后那条旧 phase 仍停在 complete。现在「完成」只认当前契约——phase 说完成、但契约还有没勾完的验收时，判定该 phase 属于上一版目标，不予采信。
- **「无法同步」一闪而过**：数据还没取到时被当成了「宿主不支持同步」。现在把「不知道」和「不可用」分成两态。

**目标做完后再提新需求时主动提醒**

- 以前「目标已完成 + 用户又提新活」只在模型真要动手时拦一下，**从不在对话里说任何话**。现在会在用户发新话的那一轮主动说一句：这条目标已经做完了，你现在说的是新的，先说清是重开旧里程碑还是加新的。
- 这个判断只用账本做本地计算，不经过路由抽取模型——模型没跑或超时也会照常提醒。

**设置页**

- 二审设置里说明「只用代码核对」和「加上大模型复核」的区别。
- 路由抽取模型的说明改为推荐配置小模型以节省成本，并把默认值改为跟随二审主模型（**已经保存过的配置不会被覆盖**）。模型要求：能稳定输出规定 JSON、响应快、优先非推理模型。

### English

This is the first published release of the plugin (`0.1.0` was never published). It gives a session a goal contract — what to deliver, what may be touched, what must not be touched, and what counts as done — and records every change in an append-only ledger.

**Goals and milestones**

- The panel's "what changed recently" is now the **goal and milestone change ledger**, and it records only changes to the goals and milestones themselves. Briefings, diagnostic samples and reconciliation markers no longer appear there — previously they leaked into the ledger as "raw technical text".
- The legacy "contract details" sub-tab and the legacy ledger card are removed; only the new three-column dashboard remains.
- The objective in the first column is prefixed with "Current goal:" and wraps instead of being truncated.

**Sync button**

- Two new states: "no goal yet" and "loading". The button no longer pretends it can sync when no goal exists, and no longer flashes "cannot sync" while the state is still loading.
- Button font size in the right-hand status bar now matches the objective text.
- The duplicate sync button in this area is gone (the sync entry point stays above the input box).

**Two status-display bugs fixed**

- **The button kept saying "done" after the whole goal was replaced**: the check used the latest `phase` event in the ledger, which still said `complete` after `goal_amend` replaced the acceptance items. "Done" now depends on the current contract only — a stale `complete` phase is ignored while the contract still has unchecked items.
- **"Cannot sync" flashed briefly**: a state that had not loaded yet was treated as "the host does not support sync". "Unknown" and "unavailable" are now separate states.

**A nudge when new work arrives after the goal is done**

- Previously the plugin only intercepted tool calls when a finished goal received new work; it never said anything in the conversation. It now speaks up in the turn where new work arrives: this goal is finished, what you just said is new — decide whether to reopen a milestone or add one.
- This decision is computed locally from the ledger, never through the route-extraction model, so it still fires when that model is unavailable.

**Settings**

- The review settings explain the difference between code-only verification and adding an LLM review pass.
- The route-extraction model hint now recommends a small model to save cost, and defaults to following the main review model (existing saved configuration is never overwritten). Requirements: reliable JSON output, low latency, prefer a non-reasoning model.
