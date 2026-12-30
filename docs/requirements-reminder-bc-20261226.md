# 提醒 B+C 与宿主 0.4 小兼容 —— 需求与接口契约（2026-12-26）

> ⚠️ **历史需求文档（已被 2026-12-29 里程碑提醒改造取代）**：本文正文记录的是 2026-12-26 的 B+C 口径（就绪提醒 / 极短进度行 / 陈旧兜底 16 步 / 状态 v3）。2026-12-29 起：**就绪提醒与极短进度行的对话注入已删除**（面板达标徽章与 `goal_milestone(list)` 任务证据保留）；**陈旧兜底改为同时满足 24 个模型步且 3 个轮次**；新增 **【目标收尾确认提醒】**（全部里程碑/验收项已勾选或豁免但目标未真正完成时，首次下个模型步立即一次，此后每 24 个模型步且 3 个轮次一次，直到目标标记完成；新增未完成里程碑后暂停并回到未勾项提醒逻辑）；状态升为 v4。**现行口径以 [README.md](../README.md)、[README.en.md](../README.en.md)、[DESIGN-nonblocking-ask.md](./DESIGN-nonblocking-ask.md) 与 [CHANGELOG.md](../CHANGELOG.md) 的未发布说明为准**；本文只作历史设计/实现记录，不得再作为现行实现或验收依据，下文正文不改写。

| 项 | 值 |
| --- | --- |
| 文档性质 | requirements / **历史需求文档**（原 2026-12-26 B+C 口径；已被 2026-12-29 里程碑提醒改造取代，现行口径见上方注） |
| 日期 | 2026-12-26 |
| 工作位置 | worktree `dsh-093a788e-111a`（分支同名，基线快照 `98c984b`，插件版本仍为 **0.5.8**） |
| 决策依据 | 用户已批准并选定 **B + C（v1 安全自动化）**；本轮明确**不做 auxiliary-model**；同时修两项宿主 **0.4.0-alpha.1** 小兼容 |
| 取代范围 | 取代 [requirements-milestone-reminder-trigger-20261223.md](./requirements-milestone-reminder-trigger-20261223.md) 中「正常里程碑更新提醒只靠最终回复完成句触发」「冷却中命中当场丢弃」「状态 v2 无待发」的现行口径；旧文档降为历史记录，不再作为实现/验收依据。一次性「里程碑未过提醒」逐字文案、水位语义、不按冷却卡等**不变** |
| 依据材料 | [research-reminder-timing-20261226.md](./research-reminder-timing-20261226.md)（触发为何低）、[2026-12-16-里程碑更新提醒调研结论.md](./2026-12-16-里程碑更新提醒调研结论.md) 与 [v3](./2026-12-16-里程碑更新提醒调研结论-v3.md)（旧完成句/步数冻结数据）、history 中 `src/auto-check.js` 的增删记录 |
| 同步文档（非本任务） | t8 负责 `README.md` / `README.en.md` / `CHANGELOG.md`；本任务不写它们 |

> **一句话口径**：提醒的时机从「主代理最后一句像完成」改为「**可观察的状态变化**」——AgentTeams 绑定任务达标（`已达标·待确认`）、每回合首步的极短进度行、长期无更新的陈旧兜底；冷却只限频，未解决的事件留在状态里不丢。C v1 **只识别、只显示、只给证据线索，绝不写账本、绝不自动 accept、绝不绕过验收**。

---

## 0. 结论摘要（先看这一页）

1. **B（提醒换触发）**
   - 旧「最终回复完成词」触发在运行层**退场**：`index.js` 不再因为主代理说了「已完成 / 测试通过」而发里程碑更新提醒；旧的内存命中、24 步/4 turn 双冷却、冷却中命中当场丢弃、固定 179 字泛提醒都**不再驱动运行层**（相关纯函数仅作为旧导出兼容保留）。
   - 新触发三类：**就绪提醒**（绑定任务全部通过 → 某个未勾目标是「已达标·待确认」，点名里程碑与任务证据）；**陈旧兜底**（仍 active、仍有未勾项，连续 16 个模型步没有验收更新且距上次提醒注入也 ≥16 步 → 带未勾清单提醒一次，之后每 16 步最多再提）；**极短进度行**（每回合第一个模型步、且状态指纹变化后，注入一行 ≤120 Unicode 码点的进度）。
   - 节流按**未解决状态**：就绪事件先记进持久状态 `readyPending`；冷却中不丢，冷却满足且仍成立才提醒；同一目标同一任务签名只提醒一次，目标被勾/豁免/不再就绪/任务签名变化后才作废或重新计为新事件。
   - 统一出口不变：所有新注入都走 `injectWithAudit`，`class: "milestone-reminder"`，共用设置页的「里程碑更新提醒」总开关；关掉时仍写审计 `injected:false`、`chars:0`，不注入、不更新冷却、不补发。
2. **C（v1 安全自动化）**
   - 数据源：**只读**当前根会话工作区 `<workspaceRoot>/.agent-teams/<teamId>/team.json`（默认状态目录；不递归 `archive/`；不写、不改、不锁、不调用 AgentTeams 工具）。
   - 选团队：`captainSessionId === 当前根会话 id` 的**有效团队中 `createdAt` 最大者**（并列取 `teamId` 字典序最大）；坏的 / 超长的 / 读失败的候选跳过，全部不可用则降级。
   - 绑定：任务 `coverageOf: string[]` 的每一项按「验收键 `m1/a1` → 里程碑 id `m1` → 规范化后的精确里程碑标题 / 精确验收原文（claim）」解析；指向已勾/已豁免/非 pending 目标的引用忽略。一个目标可绑定多个任务。
   - 判定：目标仍**未勾、未豁免、未结案**且目标 active+started 才评估；绑定任务**非空且全部 `status === "completed"`**，且每个任务的 `verdict` 为空或 `"pass"`（质量任务 `requirements` / `review` / `verification` 特别强调这一点），该目标才是 **`ready` → 标签逐字「已达标·待确认」**。任一绑定任务 failed / cancelled / 其它非 completed → 该目标 `blocked`；completed 但 verdict 非空且不等于 `pass`（如 `needs_revision` / `reject`）→ `blocked`；仍在 pending / claimed / in_progress → `pending`。`pending` / `blocked` 都不是达标，不给「已达标·待确认」。
   - 只显示，不改账：C 不调用 `goal_milestone(action:"accept")`、不写账本、不改 `checked` / 计数 / 面板勾选写回；**验收永远走既有判据**（机器判据 / 验收员 / 用户确认）。
   - 露出位置：`goal_milestone(action:"list")` 返回 `taskReadiness` 并渲染可读行（含证据线索与可执行下一步）；声明成功的 `goal_lifecycle` 回执追加 `coverageOf` 绑定引导（`bindingGuidance`）；state 载荷在回调接线时带 `taskReadiness`；面板在对应里程碑/验收条目旁显示徽章。
3. **0.4 小兼容**
   - `package.json` 的 `peerDependencies["@deepseek-ai/schemastery"]` 从 `^3.18.4` 改为 **`^3.18.4 || ^3.20.2-alpha.3`**。证据：公开 npm 上 `@deepseek-ai/dsh@0.3.0-rc.5` 依赖 `~3.20.1`，`@deepseek-ai/dsh@0.4.0-alpha.1` 依赖 `~3.20.2-alpha.3`、`0.4.0-alpha.2` 依赖 `~3.20.2-alpha.4`。旧宿主（3.18.4–3.x 正式版，含本机 desktop 3.20.0 / web 3.18.5）继续被第一段覆盖；第二段只额外打开 `3.20.2` 的预发布族。
   - 新会话事件 `environment/change`：补兼容回归测试，证明它不改变本插件步数计数、不触发/破坏投影刷新、不影响助手文本与里程碑链路（现有 `session/event` 只认 `assistant/message`、`projection.apply` 对未知事件原样返回同一引用；若测试发现隐含假设再补最小忽略逻辑）。
   - **不接 `auxiliary-model`**：不新增该依赖 / 配置 / 工具 / 模型调用；抽取模型与验收员链路原样不动。
   - **不改版本号**（仍 0.5.8）、不发布、不推远端、不重启、不 commit、不改主检出、不写 `.agent-teams` 状态。
4. **历史红线**：`src/auto-check.js` 只存在于 0.3.0–0.5.2（`v0.3.0`…`v0.5.2` 标签均有该文件；`v0.5.3` 起没有），与老空转引擎一起在 0.5.3 删除。它**不改账本**却让老判定把通过项当 `done:true`、把判不了的当「待核对 / 不算还有活」。本轮**不得**复活旧模块、旧名、旧逻辑；新 C 绝不把 `blocked` / `pending` / 判不了当达标，绝不伪造已勾选。

---

## 1. 现状证据（0.5.8 基线，只读核实）

### 1.1 现行触发链路（为什么低）

- `src/index.js` 的 `agent/turn-stopping`：取本回合最终可见回复正文 → `isMilestoneReminderEligible` → `extractCompletionSentences(replyText)` 命中至少一句 → 判 24 步 / 4 turn 双冷却 → 冷却满足只在内存 `milestonePendingHits` 记一条；冷却中**当场丢弃**（不落盘、不补发）。
- 紧接的下一模型步 `agent/pre-step`：取出并删除内存命中 → 复核资格与冷却 → 有命中才用固定 `MILESTONE_REMINDER_TEXT`（179 码点）走 `injectWithAudit`；实际注入才更新 `lastInjectedStep / lastInjectedTurn / lastInjectedAt`。
- `src/milestone-reminder.js` 纯函数：完成词表、句级排除、切句、`collectPendingMilestoneItems`、资格、双冷却、文案、状态 v2 归一化。状态文件 `<stateDir>/milestone-reminder.json`，v2 白名单字段 `stepSeq / lastInjectedStep / lastInjectedTurn / lastInjectedAt / pendingFailedReminder / acceptanceFailedWatermark`。
- 一次性「里程碑未过提醒」在 pre-step 由 `pendingFailedReminder` 与持久水位 `acceptanceFailedWatermark` 驱动，逐字文案、不按冷却卡、不更新更新提醒冷却。**本轮保留其行为**。

### 1.2 调研读数（[research-reminder-timing-20261226.md](./research-reminder-timing-20261226.md)）

| 事实 | 会话 A / B 读数 | 对设计的含义 |
| --- | --- | --- |
| 真实完成不在最终回复里 | B 有 19 个合格回合，18 个有最终回复，**仅 1 个命中（约 5.6%）**，且是计划句误命中（「完成后……测试通过」）；至少 **8 个回合**明确汇报真实进展（已落地 / 全过 / 审计通过 / 已修），最终回复 0 命中 | 固定词表追不全；任务/验证事件比「主代理怎么说话」可靠 |
| 冷却不是低触发主因，但会丢事件 | B 首次（唯一）注入在步 128 / turn 16，结束在步 142；只走了 14 步，不够 24 步；会话 A 无未勾项时 0 次注入是正确静默 | 冷却只能限频；未解决状态要持久化，不能「命中即丢」 |
| 泛提醒不可执行 | B 提醒后模型确实查了清单、4 次尝试验收，**全部被拒**（2 次机器判证据退出码 1；2 次验收员说只是转述、无法核对）→ 0/4 勾选；A 的「未过提醒」带具体缺口，模型补可核对原文后 2/2 成功 | 提醒必须点名条目、给证据线索与可执行下一步；达标显示与验收记账解耦 |
| 审计底数 | 2026-12-20 至 12-26「里程碑更新提醒」实际注入仅 21 次、4 个会话 | 提醒稀有是系统性的，不是个案 |

### 1.3 旧方案数据（[2026-12-16 v3](./2026-12-16-里程碑更新提醒调研结论-v3.md)）

- 旧规则误报高：长冻结会把一次误报的损失放大 80 步；N=80 时 44 次真实任务完成中只有 6 次在 16 步内收到提醒，全天约 5 次。若继续走「完成句 + 长冻结」，精度与及时性不可兼得。
- `dsh-tool-todo` 的陈旧提醒（仍有未完成项 + 自上次写入/提醒过了 N 条消息 + 带未完成片段）是兜底的直接参照；`dsh-repeat-tool-reminder` 证明宿主支持在工具结果后紧跟上下文——本插件在 `pre-step` 消费同一步观测到的状态变化，等效于「下一模型步立刻看到」。

### 1.4 旧 `auto-check` 核实（历史只读）

| 项 | 核实结果 |
| --- | --- |
| 存在区间 | `git log --all -- src/auto-check.js`：`5b6a1c4`（2026-12-03，自动核对模块 + 9 条测试）引入；`d0c17f1`、`1c84603`、`fb2fc1a` 演进；`0604a12`（2026-12-16，t35「删 idle-guard 老引擎」）整个删除。`git cat-file -e v0.3.0:src/auto-check.js` … `v0.5.2` 均为存在；`v0.5.3` 起不存在；删除时 `package.json` 已是 0.5.3 |
| 当年做什么 | `collectOpenMilestones` 收未勾里程碑 → `runAutoCheck` 用注入的 `runEvidenceCommand` 跑证据命令 → `passed` / `pending`；`applyAutoCheckToMilestones` 把结果并进**老空转判定看到的清单** |
| 病根 | `passed` → 判定视图里 `done:true, autoCheck:'passed'`，文案写「证据命令全过，已自动记为完成（不用你手点）」——**账本没有写 accept**；`pending`（无证据 / 无执行器 / 超时 / 环境失败 / 执行异常 / 非 0）→ `needsHuman:true`，文案明确「不算还有活、也不算做完」→ 注水判定不再把它当待办。即：不改账本却让判定当完成；判不了当不算活 |
| 遗留旧名（只作历史，禁止在 `src/` 新代码出现） | `runAutoCheck` / `applyAutoCheckToMilestones` / `formatAutoCheckNotice` / `collectOpenMilestones` / `isAutoCheckable` / `normalizeEvidence` / `AUTO_CHECK_REASONS` / `[自动核对]` / `[待核对]` 文案 |
| 本轮禁令 | 不复活旧模块或旧名；不复用「改判定视图不改账本」做法；不复用「判不了就 needsHuman 不算活」；不把 `pending` / `blocked` / 降级 / 读失败当达标；不把「已达标·待确认」写成账本 `done:true` / `checked:true`；未勾项在进度行、陈旧兜底、收尾闸眼里**仍是未勾** |

---

## 2. 范围

### 2.1 本轮做（B + C v1 + 0.4 小兼容）

- B：任务/验证事件触发的就绪提醒；每回合首步极短进度行（≤120 码点、变化才更新）；陈旧兜底（带未勾清单）；按未解决状态节流不丢事件；状态 v3（兼容 v2）；保留总开关与统一审计；旧完成句运行路径退场。
- C v1：只读团队、coverageOf 绑定、就绪/阻止判定、`goal_milestone list` + 声明回执引导 + 状态载荷 + 面板徽章 + 证据线索/可执行下一步；全部安全降级。
- 小兼容：schemastery peer 范围；`environment/change` 兼容测试；不改版本号、不发布。

### 2.2 明确不做

- **不做 `auxiliary-model`**（不接、不引用、不新增依赖/配置/调用；验收员和抽取模型的现有接线不动）。
- **不自动 accept / 不自动标完成 / 不代用户确认**：C 永远只显示「已达标·待确认」与线索；不写账本、不改契约、不写 note、不调 `goal_ask`、不改勾选写回与计数。
- 不改既有验收判据、验收员链路、收尾闸、未过提醒文案/水位语义、其它提醒类（目标创建提醒、待用户决定提醒、轮次控制等）。
- 不新增工具、不新增 action、不改工具 description 的 700 码点约束、不放松证据规则。
- 不新增轮询/定时器/模型调用；C 的面板徽章随既有状态取数（挂载、刷新信号、工具调用后的重取）更新；v1 不为「任务完成的瞬间主动推面板」新增推送通道（`goal_milestone(list)` 本身会触发既有投影刷新信号）。
- 不发布、不推送、不重启宿主、不改主检出、不改 `.agent-teams` 状态、不 commit、不改版本号。

---

## 3. B 需求细则（事件触发 / 进度行 / 陈旧兜底 / 状态化节流）

### 3.1 观测与时机

- 每个 `agent/pre-step`（模型步）里，`src/index.js` 在既有里程碑块中：
  1. 读账本 `contract` / `entries`（读失败：本步不做新提醒决策、不改状态、不写该类审计；下一步重试）。
  2. 计算资格与未勾项：复用 `isMilestoneReminderEligible(contract, entries)` 与 `collectPendingMilestoneItems(contract, entries)`（语义不变）。
  3. 资格满足时计算 `taskReadiness`（见 §4/§5.1）：用当前根会话工作区读团队（只读）。资格不满足时传 `null`。
  4. 调 `planMilestoneReminderStep` 得到观测后的 `entry` 与至多 3 个待执行动作；随后逐个动作走 `injectWithAudit`，再调 `commitMilestoneReminderAction` 按实际结果落状态。
- 事件不是新监听器：任务/验证的结果写在 `team.json`，下一个模型步一开始就能看到并提醒——正好是模型能据以行动的时点，不需要等主代理最终回复。
- 旧 `turn-stopping` 里程碑评估分支、`milestonePendingHits`、旧 pre-step 消费分支全部移除；`milestoneFinalReply` 记录保留给「待用户决定提醒」使用，不再喂里程碑更新提醒。

### 3.2 资格（新提醒通用）

仅当全部成立：能读到契约；`collectPendingMilestoneItems(contract, entries).length > 0`；`reduceGoalState(entries)` 为 `state === 'active'` 且 `started === true`；`completionRequestOf(entries).pending !== true`；`waitingHumanOf(entries).waiting !== true`。不满足 → 本步不产生就绪/陈旧/进度动作，并清除就绪待处理与进度指纹状态（见 §5.2 planner）。

### 3.3 极短进度行（每回合首步、变化才更新）

- 触发条件（全部满足）：资格满足；`allowProgress === true`；`fingerprint !== ''` 且 `fingerprint !== entry.lastProgressFingerprint`。
  - `allowProgress`：`currentTurn > 0` 时仅当 `entry.lastProgressTurn !== currentTurn`（本回合还没发过进度行）；`currentTurn <= 0`（宿主回合号取不到）时退化为 `true`，此时仅由指纹去重保证「每步不刷屏」。
  - 指纹由当前未勾清单（key + 标题）与就绪目标（key + 通过任务签名）决定；只在清单或就绪状态变化时变；与时间、步号无关。
- 注入：`injectWithAudit`，`class:"milestone-reminder"`，`reason` 以 `目标进度行（未勾 N 项；状态变化）` 开头（确切格式见 §5.2）；正文为 `buildMilestoneProgressLine(...).text`。
- 文案：单行、**≤ `MILESTONE_PROGRESS_LINE_MAX_CODEPOINTS = 120` 个 Unicode 码点**（按 `Array.from(text).length` 计，不按 UTF-16 单元）；必须以 `【目标进度】` 开头，必含 `未勾 N 项`；有就绪目标时含 `已达标·待确认 R 项`；尽量含 `下一项：<key> <短标题>`；可含短提示 `goal_milestone(action:"list")`。超出 120 时依次缩短标题、去掉尾提示，绝不截断计数、key 或 surrogate pair。示例（非逐字固定，只约束必含项）：
  `【目标进度】未勾 4 项｜已达标·待确认 1 项｜下一项：m2 实现｜goal_milestone(action:"list") 看证据`
- 去重与落盘：只有 `injected:true`（或开关关闭被抑制，见 §3.7）时提交 `lastProgressFingerprint = fingerprint`、`lastProgressTurn = currentTurn`、`lastProgressAt = now`。进度行**不更新** `lastInjectedStep / lastInjectedTurn / lastInjectedAt`（不占就绪/陈旧提醒的冷却）；进度行不写账本、不计入验收。
- 回合中途状态变化：`allowProgress` 为 false（本回合已发过）→ 本回合不再刷进度行，下一回合首步指纹不同再发；紧急的可交事项由就绪提醒当步处理。
- 不发场景：资格不满足；指纹未变（含新回合但状态没变、重启后指纹仍在状态里）；`allowProgress` false；开关关闭时到点仍审计 `injected:false` 且只抑制一次（见 §3.7）。

### 3.4 就绪提醒（任务/验证事件达标）

- 输入：`taskReadiness.items` 中 `state === "ready"` 的目标（由 §4 判定，只含未勾/未豁免/active 的目标）。其中 planner 的 `readyKeys` / 指纹取全部有效 ready 项（可含父节点，§5.2.3.6）；**就绪提醒正文只列 `readyPending` 中尚未提醒的待发 ready 项**（已进 `readyNotified` 的已提醒项不进正文），见下。
- 状态机：`readyPending` 存「已就绪但还没提醒过 / 冷却中未送达」的目标；`readyNotified` 存「当前这一轮就绪已提醒过（或开关关闭被抑制）」的目标。每次观测：
  - 已在 `readyNotified` 且仍 ready、通过任务签名相同 → 保持，不再提醒；
  - 不再 ready（被勾、豁免、暂停、任务签名变化、目标不再 active 等）→ 从 `readyNotified` / `readyPending` 移除；若之后再次 ready（或签名变化后仍 ready）→ 记为新事件进 `readyPending`；
  - 新 ready → 进 `readyPending`（`{key, taskIds, sinceStep}`）。
- 冷却：`milestoneNudgeCoolingDown({ currentStep, lastInjectedStep })`，默认 `MILESTONE_NUDGE_MIN_STEPS = 4`：上次实际提醒注入后的 4 个模型步内不重复注入；冷却中事件**留在 `readyPending` 不丢**，冷却满足且仍 ready 时再发。冷却只对就绪/陈旧提醒注入生效，进度行不占它。
- 动作与文案：`readyPending` 非空且不冷却 → planner 取 `readyPending` 前至多 3 条生成 `action.keys / action.notified`（`action.notified` 即这批待发前列，与正文输入同源同序）。**正文只列当前尚未提醒的待发 ready 项**：`src/index.js` 按 `currentEntry.readyPending`（planner 观测后的待发列表，顺序即 planner 的 readyPending 顺序，前 3 条 = `action.keys`）依次从 `taskReadiness.items` 中取出对应 key 的 ready 项组成 `orderedItems`（仅待发项；`readyPending` 为空 / 匹配不到时回退按 `action.keys` 顺序），连同 `pendingItems`（算未勾 N）传给 `buildTaskReadinessNotice(..., { maxItems: 3 })` 生成正文。已进 `readyNotified` 的已提醒项**不再进正文**；函数自取入参前至多 3 条并提示「另有 N 条」，该 N **只统计本次未提醒的其余待发项**（入参待发项数减前 3，不含已提醒项）；父节点 ready 项按 §4.3 节点专用口径。`injectWithAudit` 后 `commitMilestoneReminderAction` 把 `action.keys` 从 `readyPending` 移除、把 `action.notified` 写入 `readyNotified`。超过 3 条的其他待发就绪目标**留在 `readyPending`**，下一轮冷却满足后再提醒，不丢。（t6-F3：当前实现直接提交 planner 的 `action.notified`，未做与 builder 实际选中项的额外一致性核对；两者当前同源同序，属已知低危、后续可选，见 §5.6.1。）
- 文案要求（`buildTaskReadinessNotice`）：以 `【已达标·待确认】` 开头；逐字包含「已达标·待确认」；叶子/独立里程碑点名 `targetKey`、标题与通过任务 id；**父节点（`nodeOnly:true`）只写「节点 m1 绑定任务已通过（已达标·待确认）；仅指该节点，其下未勾验收子项 m1/a1、m1/a3 仍未勾」，并保留未勾总数 N（用 `pendingItems` 计）**，不写成整个里程碑/其未勾子验收已达标；说明不会自动勾选、验收仍按既有判据；引导 `goal_milestone(action:"list")` 看证据线索并用 `goal_milestone(action:"accept", …)` 提交；≤ `TASK_READINESS_NOTICE_MAX_CODEPOINTS = 600` 码点；不把 pending/blocked 目标写成达标。（此段是 pre-step 就绪提醒**正文**的通知口径；父节点句带「仅指该节点」「其下未勾验收子项 … 仍未勾」限定、不含整条父里程碑 accept 模板，不是 `label` / 徽章 / list 行 / `nextStep` 的达标标签；唯一裁决见 §4.3 末。）
- 审计 `reason`：`任务/验证事件达标·待确认（未勾 <keys>；团队 <teamId>；任务 <taskIds>）`（`keys`、`taskIds` 只列本次 action.notified 内的目标/任务）。
- `injected:true` 才更新 `lastInjectedStep / lastInjectedTurn / lastInjectedAt`；开关关闭被抑制的处理见 §3.7；`injected:false` 且非开关关闭（如 decision 形状不可注入）不提交、事件保留。

### 3.5 陈旧兜底（带未勾清单）

- 触发：资格满足；本步没有就绪动作；`milestoneStaleDue({ currentStep, lastPendingChangeStep, lastInjectedStep, lastStaleAttemptStep })` 为真：
  - `currentStep - lastPendingChangeStep >= MILESTONE_STALE_MIN_STEPS (16)`；且
  - `currentStep - max(lastInjectedStep || 0, lastStaleAttemptStep || 0) >= 16`。
- `lastPendingChangeStep`：未勾清单签名（key + 标题）变化或目标首次变为 eligible 时更新为当前步；`accept` / 豁免 / 新增里程碑 / amend / declare 等都会改变清单而重置计时。就绪提醒或陈旧提醒的实际注入会更新 `lastInjectedStep`，因此提醒刚注入后陈旧至少再等 16 步。进度行不重置它。
- 正文：`buildMilestoneStaleReminder({ pendingItems, readyKeys, staleSteps: currentStep - lastPendingChangeStep, maxItems: 5 })`；`【里程碑更新提醒·兜底】` 开头，说明连续 N 个模型步没有验收更新且仍有未勾项，邀请 `goal_milestone(action:"list")` 对照清单，能交的按既有判据提交、做不了的如实告知；列出**未勾清单**（最多 5 条：`key + 标题`；就绪项标「已达标·待确认」；其余用 `…其余 N 项用 goal_milestone(action:"list") 查看`）；≤ `MILESTONE_STALE_REMINDER_MAX_CODEPOINTS = 800` 码点；标题单项截到 40 码点；不把任何项写成已完成。
- 审计 `reason`：`陈旧兜底：已连续 N 个模型步没有验收更新且仍有未勾项（未勾 <全部 pending keys>）`，N 为实际步差。注入走统一出口，class 同上。
- 落状态：每次「到点尝试」（无论实际注入还是开关关闭被抑制）设 `lastStaleAttemptStep = currentStep`；实际注入才更新 `lastInjected*`。若开关开着但 decision 不可注入（`injected:false` 且非关闭）不记 attempt、不更新冷却，下一步重试。
- 同状态不重复刷屏：陈旧注入后，若清单不变且无新就绪事件，下一次最早在 16 步后；一回合内可因多个模型步重复最多约每 16 步一次，但清单/就绪/验收变化重置节奏。

### 3.6 状态化冷却与事件不丢（v3 摘要）

- 冷却只做限频：就绪事件存 `readyPending`，`readyNotified` 记已提醒；陈旧用 `lastPendingChangeStep / lastStaleAttemptStep / lastInjectedStep` 计间隔。
- 事件发生在冷却中：留在 `readyPending`；冷却满足且仍 ready → 提醒；期间目标被勾/豁免/不再就绪 → 观测时移除（已解决，不再提醒）。
- 状态文件：`<stateDir>/milestone-reminder.json`，**version 3**，完整字段见 §5.2.4；可读 v1/v2，读入归一化为 v3，不回填旧完成句事件、不恢复旧 `pendingReminder`。
- 目标不 eligible 时清理就绪待处理/已提醒与进度指纹（见 §5.2.3），避免暂停期间攒下旧提醒、恢复后重发过期进度行。

### 3.7 总开关与统一审计

- 开关不变：`INJECTION_TOGGLE_CLASSES` 中 `milestone-reminder`，默认开；设置页「插话开关（事件类）」的「里程碑更新提醒」一行及其 hint 不动。它统一管：**就绪提醒、陈旧兜底、进度行、一次性未过提醒**。
- 所有新注入只经 `injectWithAudit`（唯一出口）；审计行 `class:"milestone-reminder"`，字段沿用 `at / sessionId / turn / class / text / chars / reason / injected`。按 `reason` 前缀可区分四类：`任务/验证事件达标`、`陈旧兜底：`、`目标进度行（`、`验收未过提醒：`。
- 开关关着时到点仍调用 `injectWithAudit` → 写 `injected:false`、`chars:0`、`reason` 末尾附「该类注入被设置页开关关掉」；不注入。
- 被抑制（`suppressed = injectionToggles['milestone-reminder'] === false`）时：
  - 就绪：本次目标照常从 `readyPending` 移入 `readyNotified`（本事件不再重试），**不更新** `lastInjected*`；之后新的就绪事件仍会按冷却写 `injected:false` 审计；重开开关不补发旧事件，新事件才提醒。
  - 陈旧：`lastStaleAttemptStep = currentStep`，不更新 `lastInjected*`；重开不补发，到了下一个 ≥16 步窗口且仍无更新才会再次到点。
  - 进度行：仍记 `lastProgressFingerprint / lastProgressTurn / lastProgressAt`（只抑制当前指纹，不刷审计），不更新 `lastInjected*`；重开后需状态再变化才发，不补发旧行。
- 开关开着且实际注入：就绪/陈旧更新 `lastInjectedStep / lastInjectedTurn / lastInjectedAt`；进度只更新自己的 `lastProgress*`。一次性未过提醒行为不变（不按冷却卡、不更新更新提醒冷却、每次到点清 `pendingFailedReminder`）。

### 3.8 旧完成句路径退场（明确）

- **退场**：`src/index.js` 的运行路径不再 import/调用 `extractCompletionSentences`、`milestoneReminderCoolingDown`、`milestoneReminderText`、`MILESTONE_REMINDER_TEXT`；删除 `milestonePendingHits`；删除 `turn-stopping` 中里程碑完成句评估与标记；删除 `pre-step` 中旧命中消费与旧更新提醒注入。主代理只在最终回复说「已完成 / 测试全绿」且没有任务事件、进度变化或陈旧到期 ⇒ **不发任何里程碑更新提醒**（旧路径不保留第二套兜底、不做双发）。
- **兼容保留（仅导出，不驱动运行层）**：`milestone-reminder.js` 继续导出旧常量/旧函数（`MILESTONE_REMINDER_MIN_STEPS=24`、`MIN_TURNS=4`、`MILESTONE_REMINDER_TEXT`、`extractCompletionSentences`、`milestoneReminderCoolingDown`、`milestoneReminderText` 等）供旧调用方/旧单测引用；`MILESTONE_REMINDER_STATE_VERSION` 改为 3；旧函数语义保持不变但**现行口径不再使用**。旧固定 179 字文案不再自动注入；现行提醒文案以 §3.3–§3.5 为准。
- **降级而不是回退**：读不到团队 / 坏文件 / 没有绑定 / taskReadiness 为 `inactive`、`no-team`、`degraded`、`unavailable` 时，只是没有就绪提醒；进度行与陈旧兜底照常工作，**不回退到完成词检测**。账本读失败时该步不提醒、不推进状态，不抛错。

---

## 4. C 需求细则（v1 安全自动化：绑定任务 → 已达标·待确认）

### 4.1 数据源与选团队（只读）

- 唯一来源：`<workspaceRoot>/.agent-teams/<teamId>/team.json`，`workspaceRoot` 是当前根会话的工作区根（与 AgentTeams 写入用的 `captain.session.header.cwd` 同义；本插件经 `sessionWorkspaceOf` / `session.header.cwd` / `workingDirectory.get(session)` 解析，**不得**用 `process.cwd()` 当会话根）。`stateDir` 固定 `.agent-teams`（默认值）；不读自定义目录。
- 只扫一层：`readdirSync(workspaceRoot/.agent-teams, { withFileTypes: true })`，只取 `isDirectory()` 且目录名不以 `.` 开头且不等于 `archive` 的条目（不跟符号链接、不递归 `archive/`、不读 `inbox/`）；按目录名降序取前 `TASK_READINESS_MAX_TEAM_FILES = 200` 个候选。
- 每个候选只读 `team.json`；`stat.size > TASK_READINESS_MAX_TEAM_BYTES (4 MiB)` 跳过；`JSON.parse` 失败、根不是对象、`captainSessionId` 不是字符串、`createdAt` 存在但不是有限数 → 跳过并计入 `skipped`。
- 过滤 `captainSessionId === sessionId`（当前根会话 id，去首尾空白精确比较）；在剩下的有效团队中取 `createdAt` 最大者（缺失按 0）；并列取目录名（`teamId`）字典序最大者。返回 `team` 为解析后的原始对象（供计算），`teamId` 为目录名。
- 若目录不存在 / 没有匹配团队 → `status:"no-team"`；若存在候选但全部读失败/坏 JSON/超长 → `status:"degraded"`；入参无效（`sessionId` 为空或 `workspaceRoot` 不是非空字符串）→ `status:"degraded"`, `reason:"invalid-input"`；`workspaceRoot` 不是可用绝对目录 → `status:"degraded"`, `reason:"no-workspace"`。**任何情况不抛错、不写盘、不建目录。**
- 团队状态文件的读取是纯只读快照：不缓存跨调用（每次现读），不锁文件；读到一半写入中的坏 JSON 按坏候选跳过/降级，下一次重读恢复。

### 4.2 coverageOf 绑定

- 读取 `team.tasks`（非数组 → 视为空）。对每个任务：`id` 非空字符串、`coverageOf` 数组中的字符串逐项解析（忽略非字符串/空串；同一任务重复引用同一目标只算一次绑定）。
- 目标全集由契约 + 账本当前状态决定，id 回退规则与 `collectPendingMilestoneItems` 一致：里程碑 `String(owner.id).trim() || 'm'+(index+1)`；验收条目 `String(entry.id).trim() || 'a'+(j+1)`。`milestoneId`、`acceptanceId` 均为 trim 后的字符串。
- 引用解析优先级（对 `raw.trim()` 后的 `s`）：
  1. **验收键**：`s` 等于某个验收目标的 `milestoneId + "/" + acceptanceId` → 绑定该验收叶子。
  2. **里程碑 id**：`s` 精确等于某个里程碑的 `milestoneId`（大小写敏感）→ 绑定该里程碑节点（即使它有子验收条目）。
  3. **精确标题 / 验收原文**：对 `s` 与候选文本做同一规范化（Unicode NFC、去首尾空白、内部连续空白折叠为单个半角空格）后精确相等：
     - 与里程碑 `title` 相等 → 绑定该里程碑节点；
     - 与验收条目 `claim ?? title` 相等 → 绑定该验收叶子；
     - 若同时命中多个目标 → **歧义，不绑定任何目标**（不得猜；计入忽略，不影响其它引用）。
  4. 都不命中（例如任务还覆盖了别的用户约束）→ 忽略，不算错误、不降级。
- 目标层绑定关系：`m1` 级绑定只作用于里程碑节点 `m1`；`m1/a1` 或精确验收原文只作用于叶子 `m1/a1`。绑定到父节点**不会**自动让子验收条目显示达标，反之亦然；每个目标只看指向自己的绑定任务。
- 只有**仍未勾、未豁免、未结案**的目标才进入绑定评估（见 §4.4）；指向已处理目标的引用被忽略（不报错、不显示）。

### 4.3 就绪判据（精确）

对每个未处理目标，取其绑定任务集合 `B`：

| 条件 | 结果 |
| --- | --- |
| `B` 为空 | 目标不进入 `items`（未绑定） |
| 任一 `t ∈ B`：`status` 为 `failed` 或 `cancelled` | `t` 记 `blocked`；目标 `blocked` |
| 任一 `t ∈ B`：`status === "completed"` 但 `verdict` 为非空字符串且不是 `"pass"`（如 `needs_revision` / `reject` / 其它） | `t` 记 `blocked`；目标 `blocked` |
| 否则任一 `t ∈ B`：`status !== "completed"`（`pending` / `claimed` / `in_progress` / 未知） | `t` 记 `pending`；目标 `pending` |
| 全部 `t ∈ B`：`status === "completed"` 且 `verdict` 为空（缺失 / `null` / `""` / 纯空白）或 `"pass"` | `t` 记 `passed`；目标 **`ready`** |

- 目标状态优先级：`blocked` > `pending` > `ready`。全局 `status`：有任一 blocked → `"blocked"`；否则有任一 ready → `"ready"`；否则有任一 pending → `"pending"`；否则（团队找到了但无绑定）→ `"unbound"`。
- 「质量任务」= `kind ∈ {"requirements","review","verification"}`（与 AgentTeams 的 verdict kinds 一致），在任务项里 `quality: true/false`。verdict 规则对任何绑定任务生效，特别覆盖质量任务：完成的 review/verification/requirements 若 `verdict` 是 `needs_revision` / `reject` 等 → 阻止；`verdict` 缺失或 `pass` → 可通过（与「quality verdict 为空或 pass」一致）。
- 一个任务只按自身状态判定；**失败/阻止的任务只阻止它绑定的那些目标，不污染其它目标的 ready**。同一目标只要有一个绑定任务未通过，就不能显示达标。
- 就绪判据完全来自 `team.json` 的 `status/verdict`；**不**读模型口吻、不跑新判定、不调用 AgentTeams 工具、不改它任何字段。
- **父节点口径（唯一，t2/t3/t4/t6/t7 共用）**：`m1` 级绑定命中「仍有未勾验收子项的里程碑节点」时，该 item 的 `state` 仍可为 `ready`（planner 仍提醒一次、指纹仍纳入、`readyKeys` 含它），但 `nodeOnly: true`、`pendingChildKeys: ['m1/a1', …]`，且 **`label` 必须为 `''`**（不给完整「已达标·待确认」标签）；`evidenceHints` 仍保留节点绑定任务的通过记录；`nextStep` 只写节点口径「节点 m1 的绑定任务已通过；其下验收子项仍未勾（m1/a1、…）：请先按既有判据逐条验收子项，不要直接 accept 整个里程碑节点」——**不带「（已达标·待确认）」括号注记**（t11-F3），**不得**输出 `goal_milestone(action:"accept", milestoneId:"m1", …)` 的整条 accept 模板。父节点 ready 只代表该节点自身的绑定任务通过，不代表其未勾子验收已达标。验收叶子、无子项的独立里程碑保持 `nodeOnly:false` / `pendingChildKeys:[]` / `label:"已达标·待确认"` 与原 accept 模板。进度行 `readyCount` 与可选就绪标记只数 targetKey 本身是未勾项的 ready（见 §3.3 / §5.2.3）；面板徽章只认完整 `label === "已达标·待确认"`，因此不会给父节点误显示完整徽章。**禁令范围**：`label`、`summary`、面板徽章、`goal_milestone(list)` 行与 `nextStep` 一律不给父节点完整「已达标·待确认」标签，也不引导 accept 整条父里程碑；唯一可在父节点上出现「（已达标·待确认）」措辞的是 pre-step 就绪提醒**正文**里带限定的节点专用通知句（§5.1.5 / §3.4），见下段唯一裁决。

**两处用途不同、唯一裁决（父节点「已达标·待确认」措辞）**：同一个 `ready` 父节点在两处出现，口径各管各的，不得互相套用。

- **pre-step 就绪提醒正文**（`buildTaskReadinessNotice`，§3.4 / §5.1.5）：这是通知，不是账本结论，也不是整条父里程碑的达标标签。它可保留带限定的节点专用通知句「节点 m1 绑定任务已通过（已达标·待确认）；仅指该节点，其下未勾验收子项 m1/a1、m1/a3 仍未勾（任务 … completed）」——「仅指该节点」「其下未勾验收子项 … 仍未勾」把达标限定在节点自身，且正文不给 `goal_milestone(action:"accept", milestoneId:"m1", …)` 整条父里程碑 accept 模板。抬头「【已达标·待确认】以下 N 项绑定任务已通过…」与通用尾注是通知的固定结构（§3.4 / §5.1.5），不改。
- **`label`、`summary`、面板徽章、`goal_milestone(list)` 行、`nextStep`**：一律不给父节点完整「已达标·待确认」标签，也不引导 accept 整条父里程碑。具体：`label` 为空串（`summary` 只出计数，不把父节点写成整条达标）；面板不给完整徽章；list 父节点行只写节点专用标签 `[节点绑定已通过·子验收未勾]` + canonical `item.nextStep`（§4.5）；`nextStep` 只写节点口径且不带「（已达标·待确认）」括号注记（t11-F3）。
- **裁决**：只有满足「仅指该节点 / 其下未勾验收子项 … 仍未勾 / 不含整条父里程碑 accept 模板」限定的 pre-step 就绪提醒**正文**可保留该措辞；其余任何位置（`label`、`summary`、徽章、list 行、`nextStep`）一律禁止。因此正文里出现完整达标标签，不等于给父节点发了完整达标标签或徽章；通知正文与 `label` / 徽章 / list 行 / `nextStep` 不是同一个东西——不得用通知句改写 list 行或 `nextStep`，也不得用 list 行口径删掉通知正文里的节点句。

### 4.4 显示与不显示（用户可见）

| 场景 | `taskReadiness` 表现 | 面板 / list / 提醒 |
| --- | --- | --- |
| 目标 active+started，有未勾项，团队有效，目标绑定任务全部通过；验收叶子或无子项的独立里程碑 | 目标 `state:"ready"`，`nodeOnly:false`，`label:"已达标·待确认"`，`readyKeys` 含它 | 面板徽章「已达标·待确认」；`goal_milestone(list)` 渲染 `[已达标·待确认]` + 任务依据 + 证据线索 + 可执行 accept `nextStep`（§4.5 紧凑行）；pre-step 就绪提醒正文（§5.1.5） |
| 父节点 `m1` 级绑定全部通过，但其下仍有未勾验收子项（`m1/a1` 等） | 父节点 `state:"ready"`、`nodeOnly:true`、`pendingChildKeys:['m1/a1',…]`、**`label:""`**、`readyKeys` 含 `m1`；子项各自仍 pending/未 ready（不被父节点传染） | 面板不给完整徽章；list 父节点行只写节点专用标签 `[节点绑定已通过·子验收未勾]` + 任务依据 + 证据线索 + 逐字 canonical `item.nextStep`（要求逐条验收子项，不引导 accept 整条父里程碑；**不含完整「已达标·待确认」标签、「已达标」「待确认」字样或整条 accept 模板**，见 §4.5）；pre-step 就绪提醒**正文**按 §5.1.5 节点专用通知句写「节点 m1 绑定任务已通过（已达标·待确认）；仅指该节点，其下未勾验收子项 … 仍未勾」并保留未勾子项/未勾 N；进度行 readyCount 不计父节点；两处口径的唯一裁决见 §4.3 末 |
| 绑定中有 failed/cancelled 或 verdict 非空非 pass | 目标 `state:"blocked"`，`label:""` | 不给「已达标·待确认」；list 可显示 `[被阻止]` 与原因；不提醒就绪 |
| 绑定中有 pending/claimed/in_progress | 目标 `state:"pending"`，`label:""` | 不给「已达标·待确认」；list 可显示 `[待完成]`；不提醒就绪 |
| 目标已勾（`checked` / 整条 done）、全部豁免、结案 | 不进入 `items`，不在 `readyKeys` | 无徽章、无达标文案、无提醒 |
| 目标非 active（paused / complete / 等拍板 / 待确认完成 / 未开始）、或已无未勾项 | 顶层 `status:"inactive"`，`items:[]`，`readyKeys:[]` | 全部旧行为；无徽章无提醒 |
| 无团队 / 无匹配 captain / 目录不存在 | `status:"no-team"`，`items:[]` | 降级为现行行为，不报错 |
| 坏 JSON / 超长 / 不可读 / 入参无效 | `status:"degraded"`，`items:[]`，`degraded:true` | 降级为现行行为，不报错、不抛异常 |
| 已勾/豁免的目标仍有绑定引用 | 忽略该引用 | 不影响其它目标；不产生达标提示 |
| 团队有效但没有任何绑定命中未处理目标 | `status:"unbound"`，`items:[]` | 降级为现行行为 |

- 面板：只在 `state === "ready"` 且 `label === "已达标·待确认"`（即 `nodeOnly !== true`）的未勾/未豁免目标旁显示徽章；父节点 `nodeOnly:true`（label 为空）与 `pending` / `blocked` 不显示完整徽章。**`checked`、计数、进度条、`acceptance-done/pending` 等一律不因 taskReadiness 改变**；`toggleAcceptance` 写回逻辑一个字不改。
- `goal_milestone(action:"list")`：返回的 `taskReadiness` 仅描述本次 `filtered` 里程碑（按 `status` / `milestoneId` 过滤后）相关项；渲染在原有 message / nextStep 之后**追加**任务联动块；没有任何绑定项时输出与旧版逐字节相同。list 行模板见 §4.5：叶子/无子项里程碑用 `[已达标·待确认]` + 可执行 accept `nextStep`；父节点只用节点专用标签 `[节点绑定已通过·子验收未勾]` + canonical `item.nextStep`，无完整达标标签、无整条 accept 模板。
- **唯一达标标签**：逐字 `已达标·待确认`（中间是间隔号 `·`，无空格）。待处理用 `[待完成]`、阻止用 `[被阻止]`，不得使用「已达标」「待确认」以外的近义变体；`pending` / `blocked` 行里也不要出现完整达标标签。父节点 ready 行的**节点专用标签**逐字为 `[节点绑定已通过·子验收未勾]`（方括号内是 `节点绑定已通过·子验收未勾`，只在 `goal_milestone(list)` 父节点行使用；旧「`[节点绑定通过]`」列表标签已废止，不得再用；该行同样不出现完整达标标签或「已达标」「待确认」字样）。
- **两处口径不得混用**：pre-step 就绪提醒**正文**的节点专用通知句（可含「（已达标·待确认）」，带「仅指该节点」等限定，§5.1.5）与 `label` / `summary` / 徽章 / list 行 / `nextStep` 的禁令，以 §4.3「两处用途不同、唯一裁决」为准。

### 4.5 证据线索与可执行下一步

- 每个 `ready` 目标在结构化项里给：
  - `evidenceHints[]`（每个通过任务一条，最多 `TASK_READINESS_MAX_BOUND_TASKS = 20` 条）：`kind:"team-task"`、`teamId`、`path:".agent-teams/<teamId>/team.json"`、`pointer:"tasks[id=<taskId>]"`、`taskId`、`taskKind`、`subject`（≤80 码点）、`status:"completed"`、`verdict`（`""` 或 `"pass"`）、`outputExcerpt`（任务 `output` 去空白后的前 ≤160 码点，空则 `""`）、`fields`（该任务实际非空的字段名子集，来自 `output` / `acceptanceResults` / `commandsRun` / `changedPaths`）。
  - `nextStep`：可直接照抄的下一步形状。`ready` 的验收叶子（有 `acceptanceId`）：
    `用 goal_milestone(action:"accept", milestoneId:"m1", acceptanceId:"a1", evidence:"<引用任务 t2、t4 的通过记录原文；见 .agent-teams/<teamId>/team.json>") 提交验收；仍按既有判据判定。`
    `ready` 的无子项独立里程碑：去掉 `acceptanceId`，其余同形。
    `ready` 的父节点（`nodeOnly:true`，仍有未勾子项）：**不给整条 accept 模板**，只给
    `节点 m1 的绑定任务已通过；其下验收子项仍未勾（m1/a1、m1/a3）：请先按既有判据逐条验收子项，不要直接 accept 整个里程碑节点。`（t11-F3：不带「（已达标·待确认）」括号注记）
    `nextStep` 总长 ≤300 码点。
  - `pending` 的 `nextStep` 形如 `尚未达标：等待绑定任务完成（t5）。`；`blocked` 形如 `被阻止：绑定任务未通过或已失败（t8）。`（不出现完整达标标签，不含 accept 调用）。
- `goal_milestone(list)` 渲染（追加块；只在 `taskReadiness.items.length > 0` 时输出）：
  - 首行：`任务联动（AgentTeams，团队 <teamId>；只读，不会自动勾选；验收仍走既有判据）：`
  - `ready` 叶子 / 无子项里程碑行（紧凑单行）：`- [已达标·待确认] <targetKey> <标题> — 任务 <通过任务 ids> 已通过；证据线索：<path> → <pointers>；下一步：<item.nextStep>`
    - `<path>` / `<pointers>` 取自 `evidenceHints`（正常形如 `.agent-teams/<teamId>/team.json` 与 `tasks[id=t2]、tasks[id=t4]`；无 hints 时退回任务 id 派生的 `tasks[id=<id>]`）。文本行只有「任务 <通过 ids> 已通过；证据线索：<path> → <pointers>；下一步：<item.nextStep>」，**不再**在行尾追加旧模板「（看 output / acceptanceResults / commandsRun 等实际非空字段）」字段提示；字段线索仍在结构化 `taskReadiness.items[].evidenceHints[].fields`（见本节末 C-low 登记）。
    - 常规长度下 `item.nextStep` 完整逐字保留（可照抄的 `goal_milestone(action:"accept", milestoneId:…, …)` 调用）；整行（含标签、任务依据、证据线索、nextStep）≤300 码点。超过 300 码点时逐级收紧标题 / 任务 ids / 路径 / 指针（省略处带 `…`），行尾追加 `（详见结构化 taskReadiness）`；只有收紧到最紧仍放不下才裁 `nextStep` 尾部（`…`），届时完整 `nextStep` / 证据线索从结构化项取。
  - `ready` 父节点行（`nodeOnly:true`，仍有未勾子项；与上面同为紧凑单行）：`- [节点绑定已通过·子验收未勾] <targetKey> <标题> — 任务 <通过任务 ids> 已通过；证据线索：<path> → <pointers>；下一步：<item.nextStep>`
    - **只写节点专用标签 `[节点绑定已通过·子验收未勾]`**；不得使用完整 `[已达标·待确认]` 标签，整行不得出现「已达标」「待确认」字样，也不得说整个里程碑/子项已达标。数据形状上 canonical `item.label` 为空串（§4.3 / §5.1.6），该标签只由 list 渲染按父节点口径给出。
    - 「下一步：」后**逐字**（trim、单行折叠空白后）等于 canonical `item.nextStep`：`节点 m1 的绑定任务已通过；其下验收子项仍未勾（m1/a1、m1/a3）：请先按既有判据逐条验收子项，不要直接 accept 整个里程碑节点。`——不带「（已达标·待确认）」括号注记，不含 `action:"accept"` / `goal_milestone(action:"accept", …)` 整条 accept 模板，不引导 accept 整条父里程碑；整行 ≤300 码点（超长时同上：省略 + `（详见结构化 taskReadiness）`）。旧形状（缺 `nodeOnly` / `pendingChildKeys`，或 `nextStep` 仍带旧「（已达标·待确认）」括号注记 / 整条 accept 模板）由渲染层按同一口径剥注记或派生兜底，结果与 canonical 等值。
    - pre-step 就绪提醒**正文**的节点专用通知句（可含「（已达标·待确认）」，带「仅指该节点」「其下未勾验收子项 … 仍未勾」限定）是另一处用途，不是本行模板；唯一裁决见 §4.3 末与 §5.1.5。
  - `pending` 行：`- [待完成] <targetKey> <标题> — 任务 <id> <status>；尚未达标。`
  - `blocked` 行：`- [被阻止] <targetKey> <标题> — 任务 <id> <status> / verdict=<verdict 或「空」>；被阻止，未通过前不会达标。`
  - 每行只截取结构化字段；不输出完整长 `output` / 命令输出 / 凭据；`evidenceHints` 的 excerpt 最多 160 码点；每个 ready 目标整行 ≤300 码点（含标签、任务依据、证据线索、nextStep；压缩时行尾 `（详见结构化 taskReadiness）`），渲染总追加长度整块 ≤2000 码点（整块含首行与省略尾注；放不下的目标**整条省略**，以 `…另有 N 项用结构化 taskReadiness 查看` 收尾，不截断前面已保留行的可照抄 nextStep）。

> **已知低危 / 备注（C-low，t7 文档收口登记；不改代码、不回退实现）**：旧文档在 list 文本行尾写的「（看 output / acceptanceResults / commandsRun 等实际非空字段）」提示已随 t2/F4 紧凑行定形被移除，这是**低危文案收窄**，不是证据能力丢失——结构化 `taskReadiness.items[].evidenceHints[].fields` 仍逐任务给出实际非空的字段名子集（来自 `output` / `acceptanceResults` / `commandsRun` / `changedPaths`），`outputExcerpt` / `pointer` / `path` 与 `nextStep` 仍全量保留在结构化项里；需要时按 `pointer` 到 `.agent-teams/<teamId>/team.json` 的 `tasks[id=…]` 读 `output` 等原文。本轮只把文档改成实际紧凑内容，不把旧字段提示加回渲染文本。另：旧「`[节点绑定通过] …（已达标·待确认）`」父节点列表行模板与旧 `list 只写「节点 m1 绑定任务已通过（已达标·待确认；子验收仍未勾）」` 说法均已废止，按本节的 `[节点绑定已通过·子验收未勾]` 行与 §5.1.5 通知句分别表述。
- 声明引导：`goal_lifecycle(action:"declare")` 成功回执（含重复声明按修订落账的成功回执）新增字段 `bindingGuidance`（值 = `TASK_BINDING_GUIDANCE_TEXT`）并在 `message` 末尾以 `\n\n` 追加同一段文本；失败/拒绝回执不加。文本逐字（源码唯一来源 `src/task-readiness.js` 的 `TASK_BINDING_GUIDANCE_TEXT`）：
  ```
  【任务绑定引导】如果用 AgentTeams 把里程碑分派给成员：在 agent_teams_create_task（或规划阶段的 agent_teams_edit_plan update_task）的 coverageOf 里填里程碑 id（如 "m1"）、验收键（如 "m1/a1"）或精确的里程碑标题/验收原文。绑定任务全部 completed 且质量任务（requirements / review / verification）verdict 为空或 pass 时，goal_milestone(action:"list") 与面板会显示「已达标·待确认」并给出证据线索；它不会自动勾选，验收仍按既有判据走 goal_milestone(action:"accept")。
  ```
  该文本只引导写 `coverageOf`（AgentTeams 0.1.34 的 `agent_teams_create_task` 与 `agent_teams_edit_plan` 的 update_task 参数表均有 `coverageOf: string[]`），不要求改 AgentTeams 代码或工具 description。

### 4.6 安全边界（不自动写 accept / 不改账本 / 不绕过验收）

- 允许：读 `team.json`；读账本算未勾/active；在内存、注入审计、工具返回值、state 载荷、面板里显示达标/阻止/线索。
- **禁止**：调用 `ledger.append` 写 accept / waive / phase / note / 任何条目；调用 `goal_milestone(action:"accept")` 或复用其内部写路径；改 `contract` / `entries` / `checked` / `done`；把 `ready` 当已验收；在 `acceptanceCounts` / 进度百分比 / `completion` 判定里把 ready 当 done；改收尾闸或验收员规则；替用户/验收员下结论。
- C 的 `ready` 只是「任务侧证据已具备、待你确认提交」：目标在账本仍是未勾，仍是 `collectPendingMilestoneItems` 的 pending 项，仍计入进度行 `未勾 N 项`，仍可触发陈旧兜底；只有既有 `goal_milestone(action:"accept", …)` 按原判据（机器 checks / 验收员 / 用户确认）通过后才真正勾选。
- 读盘/解析/回调异常全部 fail-open：不抛穿工具调用、不影响 pre-step/turn-stopping/state 路由的其它逻辑；不写任何错误到账本；不因 C 失败而阻止模型调用 accept 或其它工具。

### 4.7 降级矩阵（全部「不报错、旧行为」）

| 输入 / 故障 | 结果 |
| --- | --- |
| 回调未注入 / 路径解析不到工作区 | `buildStatePayload` 不带 `taskReadiness` 字段（旧载荷逐字节相同）或 `degraded` 空对象；工具 list 给 `degraded`/`unavailable` 空对象，不渲染任务块 |
| `.agent-teams` 不存在 / 无匹配 captain | `no-team` 空对象 |
| 目录存在但候选全坏 / 全超长 / 不可读 | `degraded` 空对象（`degraded:true`） |
| 最新有效团队 JSON 残缺（`tasks` 非数组、任务缺 id/status/verdict、coverageOf 非数组等） | 不抛错；缺字段按无绑定/非 completed 处理，结果可为 `unbound` / `pending` / `blocked`，绝不会伪造 `ready` |
| 正在写入的半截 JSON | 当坏候选跳过；有其它有效团队可用则用，否则 `degraded` |
| 目标非 active / 已无未勾项 | `inactive` |
| 账本读失败（list / state callback / index） | 工具返回既有错误回执或空 `degraded`；state 回调失败省略字段/仍 200；pre-step 不提醒、不改状态 |
| 面板收到缺失/坏形状 `taskReadiness` | 不渲染徽章；旧 DOM / 计数 / 写回不变 |

---

## 5. 接口与数据形状契约（按文件 / 写区）

> 以下名字、签名、字段名、常量值、上限与状态形状是**冻结契约**；实现者不得自行改名或降上限。新增字段按此拼写。所有返回对象必须 JSON-safe（无函数、无 Map/Set、无循环引用、无 `undefined` 值字段——缺省用 `''`/`0`/`[]`/`null`），坏输入不抛错。

### 5.1 `src/task-readiness.js`（新纯模块；**implementer-1 / t2 拥有**，测试 `test/task-readiness.test.mjs`）

依赖只允许 `./rules.js`、`./ledger.js` 的纯函数；不 import `index.js` / `state-route.js` / `tools.js` / `milestone-reminder.js`。除 `readCaptainTeam` 做只读 `fs` 外全部纯函数；**无写盘、无账本写、无模型调用**。

#### 5.1.1 常量

| 常量 | 值 |
| --- | --- |
| `TASK_READINESS_STATE_DIR` | `'.agent-teams'` |
| `TASK_READINESS_TEAM_FILE` | `'team.json'` |
| `TASK_READINESS_VERSION` | `1` |
| `TASK_READINESS_LABEL` | `'已达标·待确认'` |
| `TASK_READINESS_NOTICE_HEADLINE` | `'【已达标·待确认】'` |
| `TASK_READINESS_STATUSES` | frozen `['ready','pending','blocked','unbound','inactive','no-team','degraded','unavailable']` |
| `TASK_READINESS_ITEM_STATES` | frozen `['ready','pending','blocked']` |
| `QUALITY_TASK_KINDS` | frozen `['requirements','review','verification']` |
| `TASK_READINESS_MAX_TEAM_FILES` | `200` |
| `TASK_READINESS_MAX_TEAM_BYTES` | `4 * 1024 * 1024`（4 MiB） |
| `TASK_READINESS_MAX_ITEMS` | `50` |
| `TASK_READINESS_MAX_BOUND_TASKS` | `20` |
| `TASK_READINESS_MAX_ID_CHARS` | `80` |
| `TASK_READINESS_MAX_TITLE_CHARS` | `120` |
| `TASK_READINESS_MAX_SUBJECT_CHARS` | `80` |
| `TASK_READINESS_MAX_EXCERPT_CHARS` | `160` |
| `TASK_READINESS_MAX_NEXT_STEP_CHARS` | `300` |
| `TASK_READINESS_NOTICE_MAX_ITEMS` | `3` |
| `TASK_READINESS_NOTICE_MAX_CODEPOINTS` | `600` |
| `TASK_BINDING_GUIDANCE_TEXT` | §4.5 的逐字文本 |

码点一律按 `Array.from(str).length` 计；截断用码点安全方式（不得切坏 surrogate pair），被截文本末尾加 `…`。

#### 5.1.2 `readCaptainTeam(input)`

```js
readCaptainTeam({ workspaceRoot, sessionId, stateDir = TASK_READINESS_STATE_DIR, now = Date.now() } = {})
```

返回 `TeamRead`（永不抛错）：

```js
{
  ok: boolean,                 // 仅 status === 'found' 时为 true
  status: 'found' | 'no-team' | 'degraded',
  reason: '' | 'invalid-input' | 'no-workspace' | 'no-state-dir' | 'no-matching-team' | 'read-failed',
  teamId: string,              // 目录名；未找到为 ''
  captainSessionId: string,    // 找到时为团队值，否则 ''
  createdAt: number,           // 找到时为数值（缺失按 0），否则 0
  team: object | null,         // 找到时为解析后的 team.json 对象，否则 null
  scanned: number,             // 检查过的候选目录数（0..200）
  skipped: number,             // 读失败/坏 JSON/超长被跳过的候选数
  readAt: number               // 传入的有限 now，否则 0
}
```

- `stateDir` 只允许默认值 `.agent-teams`（工作区内固定一层，契约 §4.1）；传其它任何值（`my-teams`、`../outside`、绝对路径、`./.agent-teams` 等）一律 `degraded` / `reason:'invalid-input'`，不读工作区外、不读自定义目录；`evidenceHints.path` 因此恒为 `.agent-teams/<teamId>/team.json` 且与实际读取位置一致。（t9-F2 收紧）
- `no-team` 用于：输入有效但目录不存在（`reason:'no-state-dir'`）或没有匹配 captain 的有效团队（`reason:'no-matching-team'`）。`degraded` 用于：入参无效（`invalid-input`，含非法 `stateDir`）、工作区不是可用绝对目录（`no-workspace`）、`.agent-teams` 存在但不是目录/读不了、或存在候选但全部被跳过（`read-failed`）。找到有效团队时即使另有坏候选被跳过，也 `ok:true,status:'found',reason:''`。
- 只按 §4.1 读一层、只读 `team.json`、不跟随符号链接、不改任何文件/目录；读取用同步只读 API 并整体 try/catch。

#### 5.1.3 `listPendingReadinessTargets(contract, entries)`

纯函数；返回按契约顺序的未处理目标数组（坏输入 → `[]`）：

```js
[{ targetKey: 'm1',      kind: 'milestone',  milestoneId: 'm1', acceptanceId: '',   title: '里程碑标题' },
 { targetKey: 'm1/a1',   kind: 'acceptance', milestoneId: 'm1', acceptanceId: 'a1', title: '验收原文(claim ?? title)' }]
```

- 里程碑节点：`stateItem.closed === true`、整条已勾（`stateItem.checked === true`；有子验收时按 reduceAcceptanceState 的整条语义）或全部验收条目已勾/豁免 → 不算未处理，不列出；有子验收但整条未 done/未全豁免 → 里程碑节点本身也列出（供 `m1` 级绑定），其未勾未豁免的子叶各自列出（供 `m1/a1` 级绑定）。无子验收的里程碑未勾即列出。
- 验收叶子：`leaf.checked === true` 或 `entry.waived === true` 不列出。
- `title`：里程碑取 `owner.title`，验收取 `entry.claim ?? entry.title ?? ''`，trim 后字符串；不改写原文（仅用于显示/绑定规范化时另算）。
- `milestoneId` / `acceptanceId` 回退规则同 §4.2，`targetKey` 为 `milestoneId` 或 `milestoneId + '/' + acceptanceId`。

#### 5.1.4 `computeTaskReadiness(input)`

```js
computeTaskReadiness({ contract, entries, teamRead = null, now = Date.now() } = {})
```

返回规范化的 `TaskReadiness`（§5.1.6）。判定顺序：

1. `contract`/`entries` 坏 → `emptyTaskReadiness('inactive')`（或 team 缺失时的对应状态）。用 `reduceGoalState(entries)`：`state !== 'active' || started !== true` → `emptyTaskReadiness('inactive')`。`completionRequestOf(entries).pending === true` 或 `waitingHumanOf(entries).waiting === true` 时，建议也归 `inactive`（目标在等拍板/等确认完成，不给达标提示）。
2. `pendingTargets = listPendingReadinessTargets(contract, entries)`；为空 → `inactive`。
3. `teamRead` 不是对象 → `emptyTaskReadiness('unavailable')`；`teamRead.status === 'no-team'` → `emptyTaskReadiness('no-team')`；`teamRead.status === 'degraded'` → `emptyTaskReadiness('degraded')`（`degraded:true`）；`teamRead.status !== 'found'` 或 `teamRead.team` 不是对象 → `unavailable`。
4. 团队有效：解析 `tasks`（非数组按 `[]`）、`coverageOf` 绑定（§4.2），逐目标判状态（§4.3）。只输出至少有一个有效绑定的目标（`ready`/`pending`/`blocked`）；无任何绑定 → 顶层 `status:'unbound'`，仍带 `teamId/teamName/teamCreatedAt`。有绑定则组 `items`（按 `pendingTargets` 顺序），全局 status 按 §4.3，`summary` 计数，`readyKeys` 只含 `state === 'ready'` 的 `targetKey`。`items` 超过 `TASK_READINESS_MAX_ITEMS` 截断并 `truncated:true`；每项 `tasks`/`evidenceHints` 最多 `TASK_READINESS_MAX_BOUND_TASKS`；`truncated` 也在这两处超限时为 true。
5. 每项结构见 §5.1.6。`label` 仅 `ready` 时为 `TASK_READINESS_LABEL`，其余 `''`。`evidenceHints` 仅 `ready` 时生成；`tasks` 所有状态都列出（绑定依据，最多 20 条）。`nextStep` 按 §4.5 模板。
6. `generatedAt = Number.isFinite(now) ? now : 0`；`version: 1`；`degraded:false`（除非 status degraded/unavailable）。

任务项 `TaskReadinessTask`：

```js
{
  id: string,                    // ≤80 码点
  subject: string,               // ≤80 码点
  kind: string,                  // 原样（缺失为 ''）
  quality: boolean,              // kind ∈ QUALITY_TASK_KINDS
  status: string,                // 原样（缺失为 ''）
  verdict: string,               // trim 后原样（缺失/null 为 ''）
  outcome: 'passed' | 'pending' | 'blocked',
  reason: '' | 'not-completed' | 'task-failed' | 'task-cancelled' | 'verdict-not-pass'
}
```

`outcome` 规则：`status === 'completed'` 且（`verdict === ''` 或 `verdict === 'pass'`）→ `passed`；`status` 为 `failed` → `blocked`/`task-failed`；`status` 为 `cancelled` → `blocked`/`task-cancelled`；`status === 'completed'` 且 verdict 非空非 pass → `blocked`/`verdict-not-pass`；其余 → `pending`/`not-completed`。（优先级：failed/cancelled 先于 verdict。）

`TaskReadinessItem` 与 `evidenceHint` 见 §5.1.6 / §4.5。

#### 5.1.5 其余函数

- `emptyTaskReadiness(status = 'unavailable', { teamId = '', teamName = '', teamCreatedAt = 0 } = {})` → 规范空对象：`version:1`、合法 `status`（不在允许的降级状态集合 `unavailable|inactive|no-team|degraded|unbound` 内则取 `unavailable`）、给定团队字段、`generatedAt:0`、`items:[]`、`summary:{items:0,ready:0,pending:0,blocked:0}`、`readyKeys:[]`、`degraded: status==='degraded' || status==='unavailable'`、`truncated:false`。永不抛错。
- `normalizeTaskReadinessPayload(raw)` → 规范 `TaskReadiness`。`raw` 为 `null`/`undefined`/非对象 → `emptyTaskReadiness('unavailable')`；对象则重建白名单字段、逐项校验（非法项丢弃：`targetKey` 空或 `state` 不在枚举、`milestoneId` 空；`label` 由 `state` 与 `nodeOnly` 强制：只有 `state==='ready' && nodeOnly!==true` 才给 `已达标·待确认`，`nodeOnly` 的 ready 项即使原值带完整标签也清空——防伪造；`readyKeys`/`summary` 由 `items` 重算；字符串按上限裁剪；数字取有限非负否则 0；布尔取 `=== true`；未知字段丢弃；`status` 必须 ∈ `TASK_READINESS_STATUSES`，非法则按 items 推导或 `unavailable`；非 active/degraded 状态强制清空 items）。父节点字段：`pendingChildKeys` 逐项 trim、去空去重、≤20 条（超出置 `truncated:true`）；`nodeOnly = kind==='milestone' && (raw.nodeOnly===true || pendingChildKeys.length>0)`；验收叶子强制 `nodeOnly:false` / `pendingChildKeys:[]`。对 `computeTaskReadiness` 的合法输出应幂等（内容相等）。绝不抛错。
- `filterTaskReadinessByMilestoneIds(taskReadiness, milestoneIds)` → 先规范化；只保留 `item.milestoneId` 在 `milestoneIds`（数组或 Set）内的 `items`，重算 `summary` / `readyKeys` / `status`（原顶层非活动状态保持；过滤后无 items 且原本有绑定 → `unbound`）；`truncated` 保留原值或重算，均可。不修改入参。
- `buildTaskReadinessNotice({ teamId = '', items = [], pendingItems = [] } = {}, { maxItems = TASK_READINESS_NOTICE_MAX_ITEMS } = {})` → string。过滤 `state === 'ready'` 且 `targetKey` 非空的项，按入参顺序取前 `maxItems`（夹在 1..`TASK_READINESS_NOTICE_MAX_ITEMS`）；无 → `''`。输出以 `TASK_READINESS_NOTICE_HEADLINE` 开头，必含「已达标·待确认」、通过任务 id、以及 `goal_milestone(action:"list")` / `goal_milestone(action:"accept", …)` 下一步指引；超过 maxItems 条注明还有几条用 list 查看；总长 ≤600 码点。**父节点口径**：对 `nodeOnly:true`（或带 `pendingChildKeys`）的里程碑项必须写 `节点 m1 绑定任务已通过（已达标·待确认）；仅指该节点，其下未勾验收子项 m1/a1、m1/a3 仍未勾（任务 … completed）`，不展开整条里程碑标题、不说整个里程碑已达标、不给 `goal_milestone(action:"accept", milestoneId:"m1", …)` 整条 accept 模板；可选入参 `pendingItems`（`collectPendingMilestoneItems` 的输出，或 `{key}`/字符串数组）给出「当前目标仍有 N 项未勾项仍未勾（不会自动勾选）」；叶子/独立里程碑沿用普通条目行。不抛错、不写任何东西。这里的「节点 m1 绑定任务已通过（已达标·待确认）；仅指该节点，其下未勾验收子项 … 仍未勾」只属于 **pre-step 就绪提醒正文**的节点专用通知句（带限定、无整条父里程碑 accept 模板），不是给父节点的完整达标标签：`label`、`summary`、面板徽章、`goal_milestone(list)` 行与 `nextStep` 一律不给父节点完整「已达标·待确认」标签、不引导 accept 整条父里程碑——唯一裁决见 §4.3 末，list 行模板见 §4.5。
- `TASK_BINDING_GUIDANCE_TEXT` 逐字见 §4.5。

#### 5.1.6 规范 `TaskReadiness` 形状（state 载荷 / list / client 共用）

```js
{
  version: 1,
  status: 'ready'|'pending'|'blocked'|'unbound'|'inactive'|'no-team'|'degraded'|'unavailable',
  teamId: '', teamName: '', teamCreatedAt: 0,
  generatedAt: 0,                 // 计算时刻 ms；state 载荷里是易变字段，不进投影指纹
  items: [{
    targetKey: 'm1' | 'm1/a1',
    kind: 'milestone' | 'acceptance',
    milestoneId: 'm1', acceptanceId: '' | 'a1',
    nodeOnly: false,                 // true 仅当 kind==='milestone' 且其下仍有未勾验收子项（父节点绑定只代表节点自身）
    pendingChildKeys: [],            // 父节点仍未勾的子验收键（如 ['m1/a1','m1/a3']；≤20；非父节点 []）
    title: '里程碑标题或验收原文(≤120 码点)',
    state: 'ready' | 'pending' | 'blocked',
    label: '已达标·待确认' | '',      // 只有 state==='ready' && !nodeOnly 才给完整标签；nodeOnly ready 强制 ''
    tasks: [ /* TaskReadinessTask，≤20 */ ],
    evidenceHints: [ /* 仅 ready；≤20；每项见 §4.5 */
      { kind:'team-task', teamId, path:'.agent-teams/<teamId>/team.json', pointer:'tasks[id=t2]',
        taskId:'t2', taskKind:'implementation', subject:'…', status:'completed', verdict:'',
        outputExcerpt:'…', fields:['output','acceptanceResults'] } ],
    nextStep: '…(≤300 码点)'
  }],
  summary: { items: 0, ready: 0, pending: 0, blocked: 0 },
  readyKeys: ['m1'],
  degraded: false,
  truncated: false
}
```

- `items[].tasks` 里的任务顺序 = `team.json` 的 `tasks` 顺序；`items` 顺序 = 契约顺序。`teamName` 取 `team.name`（字符串，trim，≤80 码点，否则 `''`）。

### 5.2 `src/milestone-reminder.js`（**implementer-2 / t3 拥有**，测试 `test/milestone-reminder.test.mjs`）

保持纯函数模块：只 import `./rules.js`、`./ledger.js`；**不 import `task-readiness.js`**（保证 t2/t3 可并行）；不 import `index.js`；无 IO、无 Date.now 以外副作用（`now` 由入参给，默认 `Date.now()` 仅用于打时间戳字段，不参与触发逻辑）。所有函数坏输入不抛错、降级；返回 JSON-safe。

#### 5.2.1 旧导出（全部保留；语义除注明外不变）

`MILESTONE_REMINDER_CLASS='milestone-reminder'`；`MILESTONE_REMINDER_MIN_STEPS=24`；`MILESTONE_REMINDER_MIN_TURNS=4`；`MILESTONE_REMINDER_STATE_FILE='milestone-reminder.json'`；`MILESTONE_REMINDER_STATE_VERSION=3`（**唯一变更值**）；`MILESTONE_REMINDER_HEADLINE`；`MILESTONE_FAILED_REMINDER_HEADLINE`；`MILESTONE_REMINDER_TEXT`；`MILESTONE_FAILED_REMINDER_TEXT`；`MILESTONE_COMPLETION_MARKERS`；`MILESTONE_COMPLETION_EN_MARKERS`；`MILESTONE_SENTENCE_EXCLUDE_WORDS`；`MILESTONE_SENTENCE_EXCLUDE_EN_WORDS`；`extractCompletionSentences(replyText)`；`collectPendingMilestoneItems(contract, entries)`；`isMilestoneReminderEligible(contract, entries)`；`milestoneReminderCoolingDown({currentStep,currentTurn,lastInjectedStep,lastInjectedTurn})`（旧 24/4 纯函数，仅兼容保留，运行层不再调用）；`milestoneReminderText(pendingItems)`（旧固定文案，仅兼容保留）；`normalizeMilestoneReminderState(raw)`（返回 v3 形状，见 §5.2.4）。

#### 5.2.2 新常量

| 常量 | 值 | 含义 |
| --- | --- | --- |
| `MILESTONE_NUDGE_MIN_STEPS` | `4` | 就绪/陈旧提醒两次**实际注入**之间的最小模型步差（冷却只限频） |
| `MILESTONE_STALE_MIN_STEPS` | `16` | 未勾清单无变化且无提醒注入的陈旧阈值（模型步） |
| `MILESTONE_PROGRESS_LINE_MAX_CODEPOINTS` | `120` | 进度行最大 Unicode 码点数 |
| `MILESTONE_PROGRESS_LINE_HEADLINE` | `'【目标进度】'` | 进度行抬头 |
| `MILESTONE_STALE_REMINDER_HEADLINE` | `'【里程碑更新提醒·兜底】'` | 陈旧兜底抬头 |
| `MILESTONE_STALE_REMINDER_MAX_ITEMS` | `5` | 陈旧文案列出的未勾项上限 |
| `MILESTONE_STALE_REMINDER_MAX_CODEPOINTS` | `800` | 陈旧文案上限 |
| `MILESTONE_READY_TRACK_LIMIT` | `100` | `readyPending` / `readyNotified` 各最多保留条数（归一化截断） |

达标标签在进度行/陈旧文案中逐字使用 `已达标·待确认`（内部字面量；与 `TASK_READINESS_LABEL` 必须一致，由各自单测断言）。

#### 5.2.3 新纯函数

1. **`milestoneNudgeCoolingDown({ currentStep, lastInjectedStep } = {})` → boolean**
   - `lastInjectedStep` 非有限或 `<= 0` → `false`（从未注入不冷却）；`currentStep` 非有限 → `true`（保守挡住）；否则 `currentStep - lastInjectedStep < MILESTONE_NUDGE_MIN_STEPS`。坏输入不抛。

2. **`milestoneStaleDue({ currentStep, lastPendingChangeStep, lastInjectedStep = 0, lastStaleAttemptStep = 0 } = {})` → boolean**
   - 所有值转有限数；`currentStep` / `lastPendingChangeStep` 非有限或后者 `<= 0` → `false`。`gapChange = currentStep - lastPendingChangeStep`；`lastNudge = Math.max(旧 lastInjectedStep 有效值或 0, lastStaleAttemptStep 有效值或 0)`；`gapNudge = currentStep - lastNudge`。返回 `gapChange >= 16 && gapNudge >= 16`。不抛。

3. **`milestoneProgressFingerprint({ contract, entries, taskReadiness = null } = {})` → string**
   - 若 `isMilestoneReminderEligible(contract, entries)` 为假 → `''`。
   - 否则把「未勾项 `key` + `title`（`collectPendingMilestoneItems` 顺序）」与「`taskReadiness.items` 中 `state==='ready'` 且 `targetKey` 非空的 `targetKey` + 通过任务签名（见下）」组成规范串，取其稳定短哈希（≤128 字符、确定性；同输入同输出，不同未勾集合/标题/就绪状态/任务签名应不同）。坏 `taskReadiness` 当作无就绪项。不读盘、不看时间/步号。
   - 任务签名：`item.tasks` 中 `outcome === 'passed'` 的 `id` 按原顺序以 `,` 连接；为空时用 `targetKey`。

4. **`buildMilestoneProgressLine({ contract, entries, taskReadiness = null } = {})` → `{ text, fingerprint, pendingCount, readyCount }`**
   - 不 eligible → `{ text:'', fingerprint:'', pendingCount:0, readyCount:0 }`。
   - `pendingItems = collectPendingMilestoneItems`，`pendingCount = pendingItems.length`；`readyCount` = `taskReadiness.items` 中 `state==='ready'`、`targetKey` 为非空字符串、且 `targetKey` **属于 `pendingItems` 的 key 集合**（即该 ready 项本身就是未勾项：验收叶子 `m1/a1`，或无子项的里程碑 `m2`）的项数；同一 key 去重只计一次。**父里程碑节点 ready 不计入 `readyCount`**：带未勾验收子项的父节点（如 `m1`）不在 `pendingItems` 里，既不计入 `已达标·待确认 R 项`，也不会把任何未勾子验收标成就绪、不会在「下一项」上带 `（已达标·待确认）`；但 planner 的 `readyKeys` / `readyPending` / readiness 提醒（提醒一次，任务签名变化再提醒）与 `fingerprint` 仍按 §3.3 / §5.2.3.3 / §5.2.3.6 含父节点（父节点就绪 / 任务签名变化仍算状态变化，可触发进度行）。坏 / 过期 readiness 中不在 `pendingItems` 里的 ready 项同样不计；空 `targetKey` / 非 ready 不计。>80 码点病态 key 的已知边界见本节末 t5-F4。
   - `fingerprint = milestoneProgressFingerprint(...)`；`text` 必须单行、以 `MILESTONE_PROGRESS_LINE_HEADLINE` 开头、含 `未勾 ${pendingCount} 项`；`readyCount > 0` 时含 `已达标·待确认 ${readyCount} 项`；含 `下一项：${key}`（优先第一个未就绪的 pending 项，否则第一个 pending 项；可附截短标题 ≤24 码点；就绪的下一项可标 `（已达标·待确认）` 若放得下）；可附尾提示 `｜goal_milestone(action:"list") 看证据`。超 120 码点时先缩短/去掉标题，再去掉尾提示，保留抬头、计数、就绪计数与下一项 key；最终 `Array.from(text).length <= 120`。不抛错。
   - 文案示例（仅示例，实现可微调连接符，但必含项与上限是硬约束）：`【目标进度】未勾 4 项｜已达标·待确认 1 项｜下一项：m2 实现｜goal_milestone(action:"list") 看证据`

5. **`buildMilestoneStaleReminder({ pendingItems = [], readyKeys = [], staleSteps = MILESTONE_STALE_MIN_STEPS, maxItems = MILESTONE_STALE_REMINDER_MAX_ITEMS } = {})` → string**
   - 有效 pending 项（key 非空）为空 → `''`。`maxItems` 夹在 `1..10`；每项标题截到 40 码点；总长 ≤800 码点（超出时减少列出条数并注明其余用 list 查看）。
   - 文本以 `MILESTONE_STALE_REMINDER_HEADLINE` 开头，说明已连续 `staleSteps` 个模型步没有验收更新且仍有未勾项，提示用 `goal_milestone(action:"list")` 对照清单、能交的按既有判据提交 `goal_milestone(action:"accept", …)`、做不了的如实告知；列出未勾清单（`· ${key} ${短标题}`；`readyKeys` 内的项标 ` [已达标·待确认]`，仅此标记可用达标标签）；超过 maxItems 时追加 `…其余 ${n} 项用 goal_milestone(action:"list") 查看。`。不出现「已自动记为完成」等虚假已勾措辞，不调工具、不写账本。ready 标记与清单 key 的规范化差异见本节末 t5-F3。

6. **`planMilestoneReminderStep({ entry, contract, ledgerEntries, taskReadiness = null, currentStep = 0, currentTurn = 0, allowProgress = true, now = Date.now() } = {})` → `Plan`**
   - 输入 `entry` 为某会话的 v3 状态项（坏/缺 → 默认值）；`ledgerEntries` 为账本条目数组；`taskReadiness` 可空/坏（当作无就绪）。不修改任何入参。
   - 返回：
     ```js
     {
       entry,          // 观测后的 v3 会话状态项（新对象；未提交注入结果）
       changed: boolean, // entry 相对入参是否有变化（用于决定是否落盘）
       actions: Action[], // 0..2 个，顺序固定：readiness → stale → progress（readiness/stale 互斥）
       pendingCount: number,
       pendingKeys: string[],
       readyKeys: string[],   // 当前有效就绪目标 key（已过滤 targetKey 非空）
       fingerprint: string    // 当前进度指纹；不 eligible 为 ''
     }
     ```
   - **步骤 A（资格）**：`eligible = isMilestoneReminderEligible(contract, ledgerEntries)`；`pendingItems = eligible ? collectPendingMilestoneItems(contract, ledgerEntries) : []`。不 eligible：把 `entry.readyPending=[]`、`readyNotified=[]`、`lastPendingSignature=''`、`lastPendingChangeStep=0`、`lastProgressFingerprint=''`、`lastProgressTurn=0`、`lastProgressAt=0`（其余字段保留），`changed` 按实际差异；返回空 actions、`pendingCount:0`、`readyKeys:[]`、`fingerprint:''`。这样暂停/收尾/等拍板期间不攒事件，恢复后不会补发过期进度行或旧就绪提醒。
   - **步骤 B（未勾签名）**：`sig` = `pendingItems` 的 `${key}\u0001${title}` 以 `\u0002` 连接的规范串（或等价稳定签名；存入 `lastPendingSignature` 前截到 ≤128 字符，如短哈希）。若 `entry.lastPendingSignature !== sig`：置 `lastPendingSignature = sig`、`lastPendingChangeStep = currentStep`（首见目标也在此初始化计时）。
   - **步骤 C（就绪集同步）**：从 `taskReadiness.items` 取 `state === 'ready'` 且 `targetKey` 为非空字符串的项（同一 key 去重取第一个）；每项算 `taskIds`（§5.2.3.3 任务签名）。
     - `readyNotified` 仅保留：key 仍在当前 ready 且 `taskIds` 相同的条目；否则删除（key 不再 ready，或同 key 签名变了 → 视为新事件）。
     - `readyPending` 仅保留：key 仍当前 ready 且 `taskIds` 相同的条目；已存在但 `taskIds` 变了则替换为新 `{key, taskIds, sinceStep: currentStep}`；不再 ready 的删除。
     - 当前 ready 中既不在 `readyNotified` 也不在 `readyPending` 的：追加 `{ key, taskIds, sinceStep: currentStep }` 到 `readyPending`。
     - `readyPending` 按当前 ready 的入参顺序排序；`readyNotified` 保持既有顺序（新加入的追加到末尾）。两者各截到 `MILESTONE_READY_TRACK_LIMIT = 100`（超出的丢弃最旧/末尾，实际契约项远小于此）。
     - `readyKeys` = 当前 ready 的 key 列表（顺序同入参）。`tasks` 缺失/坏 → 该 ready 项仍视为 ready，`taskIds` 回退为 `targetKey`。
   - **步骤 D（动作选择）**：令 `cooling = milestoneNudgeCoolingDown({ currentStep, lastInjectedStep: entry.lastInjectedStep })`。
     - **readiness**：若 `readyPending.length > 0 && !cooling`：取前至多 `3` 条（固定常量 3，与 `task-readiness.js` 的 `TASK_READINESS_NOTICE_MAX_ITEMS` 同值；本模块不 import 它）；`notified = 这些条目的 {key, taskIds}`；`keys = 它们的 key`；`taskIdsAll = 它们 taskIds 去重以 '、' 连接`；action：
       ```js
       { type: 'readiness', keys, notified,
         reason: `任务/验证事件达标·待确认（未勾 ${keys.join('、')}；团队 ${teamId}；任务 ${taskIdsAll}）` }
       ```
       `teamId = taskReadiness.teamId`（字符串，空则 `''`）。**不在此处生成正文**（由 index.js 用 `buildTaskReadinessNotice` 生成，见 §5.6）。若 `readyPending` 为空且无其它动作 → 无 readiness action。已 `readyNotified` 的不再产生动作（「仅一次」）；若 `taskIds` 变化/重新 ready → 已在步骤 C 回到 `readyPending` → 新的一次提醒（「变化后再提」）。
     - **stale**：仅当没有 readiness action 且 `pendingItems.length > 0` 且 `milestoneStaleDue({ currentStep, lastPendingChangeStep: entry.lastPendingChangeStep, lastInjectedStep: entry.lastInjectedStep, lastStaleAttemptStep: entry.lastStaleAttemptStep })`：`staleSteps = currentStep - entry.lastPendingChangeStep`；`text = buildMilestoneStaleReminder({ pendingItems, readyKeys, staleSteps, maxItems: MILESTONE_STALE_REMINDER_MAX_ITEMS })`；若 `text !== ''` push：
       ```js
       { type: 'stale', text, keys: pendingItems.map(i => i.key),
         reason: `陈旧兜底：已连续 ${staleSteps} 个模型步没有验收更新且仍有未勾项（未勾 ${pendingItems.map(i=>i.key).join('、')}）` }
       ```
     - **progress**：`fp = milestoneProgressFingerprint({ contract, entries: ledgerEntries, taskReadiness })`；若 `allowProgress === true` 且 `fp !== ''` 且 `fp !== entry.lastProgressFingerprint`：`line = buildMilestoneProgressLine(...)`；若 `line.text !== ''` push：
       ```js
       { type: 'progress', text: line.text, fingerprint: fp,
         reason: `目标进度行（未勾 ${pendingItems.length} 项；状态变化）` }
       ```
     - 动作顺序固定 `[readiness?, stale?, progress?]`；readiness 与 stale 不同时出现；progress 可与其中之一同时出现（进度行只在回合首步且指纹变化时出现）。`plan.entry` 不包含任何注入结果（`lastInjected* / lastProgress* / lastStaleAttemptStep / readyNotified 的本次提交` 都由 commit 做）。
   - 不抛错：任何子步骤抛错 → 整体 catch 返回 `{ entry: normalize(entry), changed:false, actions:[], pendingCount:0, pendingKeys:[], readyKeys:[], fingerprint:'' }`。

7. **`commitMilestoneReminderAction({ entry, action, injected = false, suppressed = false, currentStep = 0, currentTurn = 0, now = Date.now() } = {})` → v3 状态项**
   - 先归一化 `entry`；`action` 不是合法对象/`type` 不在三类 → 原样返回归一化副本。`injected/suppressed` 取 `=== true`；`currentStep/currentTurn/now` 转有限数（非法用 0 / 传入 now）。不抛错。
   - `type === 'readiness'`：从 `readyPending` 删除 `action.keys` 中的 key；把 `action.notified`（有效 `{key, taskIds}`）写入/更新到 `readyNotified`（`at: now`）；若 `injected === true` 置 `lastInjectedStep = currentStep`、`lastInjectedTurn = currentTurn`、`lastInjectedAt = now`；`suppressed` 时也执行移除/写 notified（该事件不再重试），但**不更新** `lastInjected*`；`injected === false && suppressed === false` → 不改任何字段（事件留在 `readyPending` 下次重试）。
   - `type === 'stale'`：若 `injected || suppressed` 置 `lastStaleAttemptStep = currentStep`；若 `injected` 同时更新 `lastInjected*`；`suppressed` 不更新 `lastInjected*`；两者皆 false 不改。
   - `type === 'progress'`：若 `injected || suppressed` 置 `lastProgressFingerprint = String(action.fingerprint ?? '')`（≤128）、`lastProgressTurn = currentTurn`、`lastProgressAt = now`；`suppressed` 同样记（只抑制当前指纹，避免关开关后每步重复审计）；**永不**改 `lastInjected*`；两者皆 false 不改。

> **已知低危边界（t5 审计 F3 / F4；只登记，本轮不修行为；正常 key 不受影响）**
> - **F3（low，stale 的 ready 标记与清单 key 的规范化不一致）**：`buildMilestoneStaleReminder` 判断未勾项是否 ready，用 `raw.key.trim()` 与 `readyKeys`（trim 后）比对；而清单行显示的 key 经 `singleLine` 折叠内部空白 / 换行为单个空格。正常 key（不含内部空白或换行）两种形态一致，不受影响。含内部空白或换行的病态 key 两种形态不同：`readyKeys` 若取折叠后的展示形态（或与 pending 原始 key 的空白形态不一致），该项就不会命中 ` [已达标·待确认]` 标记（同源原始 key 仍可命中，只是展示键与比对键不一致）。不修行为，仅登记。
> - **F4（info，>80 码点病态 key 不计 `readyCount`）**：`currentReadyTargets` 把 ready key 截到 `MILESTONE_STATE_TRACK_KEY_MAX = 80` 码点（`fingerprint` 用截断后的 key），而 `pendingItems` 的 key 不截；因此超过 80 码点的病态 key 因两 key 不相等，其 ready 项不计入 `buildMilestoneProgressLine` 的 `readyCount`，也不会带「下一项」的就绪标记。≤80 码点的正常 key 两侧等价，不受影响。不修行为，仅登记。

#### 5.2.4 状态文件 v3（`normalizeMilestoneReminderState(raw)` 输出形状）

```js
{
  version: 3,
  sessions: {
    [sessionId]: {
      // ── v2 继承（语义不变）──
      stepSeq: 0,                     // 非负有限数；pre-step 每步 +1 持久化续算
      lastInjectedStep: 0,            // 最近一次就绪/陈旧提醒「实际注入」所在步（0=从未）；进度行不写
      lastInjectedTurn: 0,
      lastInjectedAt: 0,
      pendingFailedReminder: false,   // 一次性未过提醒待发（不变）
      acceptanceFailedWatermark: -1,  // 整数 >=0；否则 -1（不变）
      // ── v3 新增 ──
      lastProgressFingerprint: '',    // 字符串，≤128 码点
      lastProgressTurn: 0,            // 非负有限数
      lastProgressAt: 0,
      lastPendingSignature: '',       // 字符串，≤128 码点；首次 eligible 时初始化
      lastPendingChangeStep: 0,       // 非负有限数；0=尚未初始化
      lastStaleAttemptStep: 0,        // 非负有限数；最近一次陈旧到点尝试（含开关关闭被抑制）
      readyPending: [ { key: 'm1', taskIds: 't2,t4', sinceStep: 12 } ],   // ≤100 条
      readyNotified: [ { key: 'm1', taskIds: 't2,t4', at: 1700000000000 } ] // ≤100 条
    }
  }
}
```

归一化规则：

- 坏输入 / 非对象 / `sessions` 非普通对象 → `{ version:3, sessions:{} }`。旧 v1 / v2 可直接读入，输出 `version` 一律为 3；保留 `stepSeq / lastInjected* / pendingFailedReminder / acceptanceFailedWatermark`（类型/默认规则同 v2），新字段缺省取零值/空数组。旧 `pendingReminder`、任何未知字段一律忽略丢弃，不恢复待发；`sessions` 的 `__proto__ / constructor / prototype` 与空 key 跳过；每项用 `Object.defineProperty` 风格安全写入普通对象（防原型污染）。
- 数值字段：仅当 `typeof === 'number' && Number.isFinite && >= 0` 才取值，否则 0；`acceptanceFailedWatermark` 仅整数 `>=0`，否则 `-1`；布尔仅 `=== true`。
- 字符串字段：仅字符串才保留，否则 `''`；`lastProgressFingerprint / lastPendingSignature` 截到 ≤128 码点；`readyPending[].key` ≤80 码点，`taskIds` ≤200 码点；`readyNotified[].key/taskIds` 同限；`at` 非负有限数否则 0；`sinceStep` 同。数组非数组 → `[]`；非对象项丢弃；同一数组内重复 key 只保留第一条；各截到 `MILESTONE_READY_TRACK_LIMIT = 100`。
- 输出只含上述白名单键，顺序固定；`JSON.stringify` 后可直接落盘；`normalizeMilestoneReminderState(normalizeMilestoneReminderState(x))` 幂等。

### 5.3 `src/tools.js`（**implementer-3 / t4 拥有**，测试 `test/tools.test.mjs`、`test/tool-descriptions.test.mjs`、`test/task-readiness-tools.test.mjs`）

- 新增 import：从 `./task-readiness.js` 引入 `readCaptainTeam`、`computeTaskReadiness`、`filterTaskReadinessByMilestoneIds`、`emptyTaskReadiness`、`TASK_READINESS_LABEL`、`TASK_BINDING_GUIDANCE_TEXT`（以及需要的常量）。不得写盘/写账本。
- 可选依赖注入：`buildGoalToolDefinitions({ ..., taskReadinessOf = null })` 与 `registerGoalTools(ctx, { ..., taskReadinessOf = null })` 都要收下并转发（与现有 `sessionWorkspace` / `reviewEvidence` 等同一「收下并转发」纪律）。`index.js` 会传入其 `taskReadinessOf(sessionId)`（§5.6）；未注入（单测/旧调用方）时 list 自行按下面回退计算。
- **`handleMilestoneList`**：
  - 保存 `historyEntries = await ledger.history(goalId)`（已在 line 11694 调用处）供计算 readiness；在成功分支（有 contract、state 归约成功）计算 `taskReadiness`：
    ```js
    let full;
    try {
      if (typeof taskReadinessOf === 'function') full = await taskReadinessOf(goalId);
      else {
        const workspaceRoot = resolveTaskReadinessWorkspace(exec); // 见下
        const teamRead = readCaptainTeam({ workspaceRoot, sessionId: goalId, stateDir: '.agent-teams' });
        full = computeTaskReadiness({ contract, entries: historyEntries, teamRead, now: now() });
      }
    } catch { full = emptyTaskReadiness('degraded'); }
    const taskReadiness = filterTaskReadinessByMilestoneIds(full, filtered.map((m) => String(m.id ?? '')));
    ```
    `resolveTaskReadinessWorkspace(exec)`：优先 `typeof sessionWorkspace === 'function' ? sessionWorkspace(exec) : ''`；否则/空时取 `workspaceRootOf(exec)` 且仅 `trusted === true` 的 `root`；都没有 → `''`（→ readCaptainTeam 给 degraded）。**不得**回退 `process.cwd()`。
  - 成功返回对象新增 `taskReadiness`（`filtered` 的里程碑范围，见上）。错误早退分支（账本读不出 / 无契约 / 非法 status / 无该 milestoneId）可保持原样不新增字段。
  - `MILESTONE_OUTPUT.schema.properties` 增加 `taskReadiness: { type: 'object', description: '…（只读任务联动：ready/pending/blocked 与证据线索；不会自动勾选）' }`；其余 status 枚举、`required:['ok']`、`additionalProperties:true` 不变。不新增 action/参数；不改 evidence 规则或 reviewer 链路。
  - 渲染：在现有 `nextStep` 文本之后（两处：全局无豁免早退路径与完整路径）追加 §4.5 的任务联动块；仅当 `value.taskReadiness.items.length > 0`。没有任何绑定项时渲染输出与旧版逐字节相同。完整路径的结构化 JSON `payload` 可附带 `taskReadiness`（非空时）；早退路径不输出 JSON。确保 `[已达标·待确认]` 块只在真正 ready 项出现；`pending` / `blocked` 行不得含完整达标标签。旧 `message`、`progress`、`nextStep` 字符串不改（除非仅追加任务联动行，不重写旧字段）。
- **`handleDeclare`**：成功返回对象新增 `bindingGuidance: TASK_BINDING_GUIDANCE_TEXT`；`message` 末尾追加 `\n\n${TASK_BINDING_GUIDANCE_TEXT}`（在原有全部提醒之后、保持原有段落逐字不变）。失败/拒绝回执不加、不改。重复声明走修订成功同样加。`GOAL_OUTPUT.schema.properties`（及 `GOAL_LIFECYCLE_OUTPUT` 如需要）声明 `bindingGuidance: { type:'string', description:'…coverageOf 绑定引导…' }`；`MILESTONE_OUTPUT` 声明 `taskReadiness`。不改工具 description（700 码点守卫）。
- 不自动写账本：list / declare 新增部分只读/文本，不调用 `ledger.append`，不改任何 checked/done；`handleDeclare` 的账本写入逻辑原样。

### 5.4 `src/state-route.js` + `src/projection.js`（**implementer-4 / t5 拥有**，测试 `test/state-route.test.mjs`、`test/projection.test.mjs`、`test/task-readiness-state.test.mjs`）

- `buildStatePayload({ ..., taskReadiness } = {})`：
  - `taskReadiness === undefined`（未传）→ 返回对象**不含** `taskReadiness` 键，其余输出与旧版逐字节相同（旧测试/旧调用方零变化）。
  - 传了任何其它值（对象 / `null` / 坏值）→ 返回 `taskReadiness: normalizeTaskReadinessPayload(taskReadiness)`（import 自 `./task-readiness.js`；`null`/坏 → `emptyTaskReadiness('unavailable')`）。放在顶层返回对象白名单中。`goalContractStateFingerprint` **不改**（不纳入 taskReadiness；`generatedAt` 易变，纳入会导致每次指纹变化）。
- `createStateRouteHandler({ ..., taskReadinessOf = null })`：
  - GET 状态路由在已有 `contract / ownEntries` 处，调用回调拿值：
    ```js
    let taskReadiness; // undefined = 不传字段
    if (typeof taskReadinessOf === 'function') {
      try { taskReadiness = await taskReadinessOf(wanted); } catch { taskReadiness = undefined; }
    }
    ```
    然后把 `...(taskReadiness === undefined ? {} : { taskReadiness })` 传给 `buildStatePayload`。回调抛错 → 省略字段、状态路由仍 200、其它字段照常（fail-open）。回调返回 `null` → 字段存在且为规范化空对象（`unavailable`）。仅以请求的 `wanted` 调用，不查别的会话。
- `registerStateRoute(ctx, { ..., taskReadinessOf = null })`：收下并**转发**给 `createStateRouteHandler`（三处纪律：收、转、用）。`index.js` 的 `registerStateRoute(ctx, {...})` 调用处新增该回调（§5.6）。
- `createGoalContractStatePayloadReader({ ..., taskReadinessOf = null })`（`src/projection.js`）：同样在 `buildStatePayload` 之前调用；回调缺失 → 不传字段；抛错 → `undefined` 不传；返回对象/`null` → 传。`readGoalContractState` 返回的载荷与状态路由同形。`index.js` 构造 reader 时转发 `taskReadinessOf`（§5.6）。
- 不 import `index.js`；不写盘；不改投影事件 `apply` 对 `environment/change` 等未知事件的「原样返回同一引用」行为；不改现有 schema 对未知视图字段的放行（视图 schema 本就 `z.any()`/宽松，无需新增封闭字段导致旧客户端失败）。
- 测试重点：未传字段不存在且旧断言不变；传合法对象字段透传且幂等；传 null/坏值归一化为空对象；回调返回值/抛错/缺失三种；两个请求不同会话不串；投影 reader 同样带出；GET 仍 200。

### 5.5 `src/client.js` + `dist/client.js`（**implementer-2 / t7 拥有**，测试 `test/task-readiness-client.test.mjs`、`test/client-boot.test.mjs`、`test/panel.test.mjs`）

开工前按工作区规则加载 `frontend-design` skill。只改 `src/client.js`，再用 `node src/client.js` 重建 `dist/client.js`（不得手改产物）。

- 纯校验/透传：新增并导出 `readTaskReadiness(value)`（名字可微调但必须有纯函数单测）→ 合法对象才返回净化后的 `{ version, status, teamId, teamName, generatedAt, items, summary, readyKeys, degraded }`（只保留面板需要的字段：`items[].targetKey/kind/milestoneId/acceptanceId/title/state/label/tasks[{id,status,verdict,outcome}]/evidenceHints[{taskId,subject,outputExcerpt,fields}]`，长度上限同 §5.1；坏值/缺失 → `null`）。不抛错。
- 透传点：
  - `pickGoalStateFields(data)`：当 `readTaskReadiness(data.taskReadiness)` 非 null 时 `picked.taskReadiness = …`（写完重取时保留最新徽章数据）。
  - `applyResult` 的 `freshData` 整份来自状态路由，天然带 `taskReadiness`；`goalStateCache` 保留。
  - `mergeGoalProjectionLive(baseData, live)`：若 `live.taskReadiness` 合法则采用，否则保留 `base.taskReadiness`（逐字段判空，不丢旧值）。
  - 首屏缓存/重取/投影视图若带来新的合法 `taskReadiness` 则更新，缺失/坏形状不覆盖已有合法值（或保留旧值）；不新增 hook/定时器/请求。
- 徽章渲染（纯增量，仅当有 `state === 'ready'` 且带精确 `label === '已达标·待确认'` 的项）：
  - 元素：`h('span', { 'data-role':'task-readiness-badge', 'data-target-key': item.targetKey, 'data-task-ids': item.tasks.filter(t=>t.outcome==='passed').map(t=>t.id).join(','), title: '任务依据：t2、t4 已通过（completed，verdict 为空或 pass）；不会自动勾选，仍需按既有判据验收', style: 轻量徽章样式… }, '已达标·待确认')`。文本必须是纯文本节点逐字 `已达标·待确认`；`data-target-key` 供测试定位；`title`/`data-task-ids` 带任务依据（id 从任务项来，不拼超长 subject）。
  - 位置：沿用现有 `acceptanceCounts.rows` 树。对每个父行（`data-role="acceptance-item"`，其 `milestoneId` = 契约里程碑 id 或 `m${row.index+1}` 回退）：若存在 `targetKey === milestoneId` 的 ready 项，在该父行 `<label data-role="acceptance-item-row">` 内、`data-role="acceptance-item-text"` 之后追加徽章（放在子项容器之前）。对每个子项 `<label data-role="acceptance-milestone">`（`acceptanceId` = 子项 id 或 `a${mIndex+1}` 回退）：若存在 `targetKey === `${milestoneId}/${acceptanceId}`` 的 ready 项，在该子 label 内、文本/判定 span 之后追加徽章。仅匹配当前未勾/未豁免显示项；已勾项（`mChecked` / `checked` true）即使收到 ready 项也不渲染（双重保险）。
  - `data-role="task-readiness-badge"` 是新增节点；无 ready 项 / 无字段 / 旧服务端 / 坏形状时一个节点也不加，旧 DOM、文本、计数全部不变。
- 禁止改动：`toggleAcceptance` 的勾选写回逻辑与参数；`acceptanceCounts` / `formatAcceptanceCounts` / `formatAcceptanceProgressView` / `formatContractCompletion` 的计数与完成判定；`checked`、`disabled`、`onChange`；`acceptance-progress`、`acceptance-milestone-progress-v5`、`acceptance-item-progress-v5`、`acceptance-done/pending` 的文本与条件；既有 `data-role` 名称与层级。不新增写回路由/按钮。不把 ready 当 checked。
- 重建：`node src/client.js` 生成 `dist/client.js`（带 source-sha256 头）；`node src/client.js --check` 必须通过；`scripts/check-client-build.mjs`（若存在）应绿。
- 测试建议：`test/task-readiness-client.test.mjs` 用假 React/harness 或导出纯 helper 验证：ready 项出徽章且文本/`data-role`/任务依据正确；pending/blocked/已勾/已豁免/非 active 不出；缺字段/旧载荷不渲染且旧 DOM 不变；计数与 `toggleAcceptance` 回调收到的参数不变；`pickGoalStateFields` / `mergeGoalProjectionLive` 透传与坏形状保留旧值。

### 5.6 `src/index.js` + `package.json` + 兼容测试（**implementer-1 / t6 拥有**）

写区：`src/index.js`、`package.json`、`test/milestone-reminder-wiring.test.mjs`、`test/injection-v4-index.test.mjs`、`test/injection-v4-behavior.test.mjs`、`test/task-readiness-wiring.test.mjs`、`test/host-0-4-compat.test.mjs`（确切文件名 `test/host-0-4-compat.test.mjs`；参见 §8 连带影响）。

#### 5.6.1 入口接线（`apply` 内）

- import 新增：从 `./task-readiness.js` 取 `readCaptainTeam / computeTaskReadiness / emptyTaskReadiness / buildTaskReadinessNotice / TASK_READINESS_NOTICE_MAX_ITEMS`；从 `./milestone-reminder.js` 取 `planMilestoneReminderStep / commitMilestoneReminderAction / normalizeMilestoneReminderState`（及既有 failed 提醒常量）；**移除** `extractCompletionSentences / milestoneReminderCoolingDown / milestoneReminderText / MILESTONE_REMINDER_TEXT` 的运行层 import 与使用（若其它无关逻辑仍用某名字则保留，但里程碑块不得再用）。
- 定义异步回调 `taskReadinessOf(sessionId)`（放 apply 内、ledger 就绪后可调用；闭包读当前 `ledger` 与 `ctx`）：
  1. `id = String(sessionId ?? '').trim()`；空 → `Promise.resolve(emptyTaskReadiness('unavailable'))`。
  2. try 读 `contract = await ledger.read(id)`、`entries = await ledger.history(id)`；读失败 → `emptyTaskReadiness('degraded')`。
  3. 解析该会话工作区根：经宿主 `workingDirectory.get(session)` / `session.header.cwd` / 已知可信根（与 `sessionWorkspaceOf` 同源；从 `ctx` 的 agents/sessions 句柄取 session），要求绝对路径且确实是目录，绝不用 `process.cwd()` 顶替；取不到 → `emptyTaskReadiness('degraded')`。
  4. `teamRead = readCaptainTeam({ workspaceRoot, sessionId: id, stateDir: '.agent-teams' })`；`return computeTaskReadiness({ contract, entries, teamRead, now: Date.now() })`。
  5. 整体 try/catch → 出错 `emptyTaskReadiness('degraded')`；**永不 reject**。不写账本/不写团队状态。
- 注入点：
  - `registerGoalTools(ctx, { ..., taskReadinessOf })`（在现有调用处加一行；t4 的 `registerGoalTools` 需转发，见 §5.3）。
  - `registerStateRoute(ctx, { ..., taskReadinessOf })`（t5 需收下并转发；index 调用处加）。
  - `createGoalContractStatePayloadReader({ ..., taskReadinessOf })`（t5 新增参数；index 在 `readPayload` 里构造 reader 处加）。
- `agent/pre-step` 里程碑块重写（保持整块 try/catch fail-open、只 debug 不影响本轮；顺序建议）：
  1. 读取 `injectionToggles`、`currentStep`（`milestoneEntry.stepSeq`，已在前面 +1）、`currentTurn`（`injectionContext.turn`）已有。
  2. 读账本 entries（已读一次，失败则本步跳过新逻辑与 failed 提醒？failed 水位逻辑保持原样：读失败不推进水位）。contract 可按需 `await ledger.read(sessionId)`（失败同样不推进/不注入）。
  3. **一次性未过提醒**：保留现有水位更新与 `pendingFailedReminder` 注入逻辑与逐字文案；注入位置可保持在新动作之后；行为断言不变（不按冷却、不更新 lastInjected*、清待回复等）。
  4. 新提醒：`taskReadiness = null`；若 contract 可读且账本 entries 可读：
     - 用 `sessionWorkspaceOf(payload, { hostDirectoryOf, headerCwdOf, rememberedOf })` 得工作区根；根有效时 `readCaptainTeam({workspaceRoot, sessionId, stateDir:'.agent-teams'})` → `computeTaskReadiness({contract, entries, teamRead, now: Date.now()})`；任一步出错/根空 → `emptyTaskReadiness('degraded')`（或 `unavailable`）。即使目标当前不 eligible 也可不算（planner 会清状态）；为性能可先 `isMilestoneReminderEligible` 再读团队，不 eligible 时传 `null`。
     - `allowProgress = currentTurn > 0 ? Number(milestoneEntry.lastProgressTurn) !== currentTurn : true`（`currentTurn` 为既有 `injectionContext.turn` / `currentTurns`；取不到为 0）。
     - `plan = planMilestoneReminderStep({ entry: milestoneEntry, contract, ledgerEntries: entries, taskReadiness, currentStep, currentTurn, allowProgress, now: Date.now() })`；若 `plan.changed` 把 `plan.entry` 写回 `milestoneReminderState.sessions[sessionId]` 并标 dirty。
     - 对 `plan.actions` 依序逐个处理（同一 pre-step 内 action 基于同一 `plan.entry` 观测结果；commit 更新 entry 后再看下一个 action；动作语义互不重叠）：
       - `readiness`（**唯一读法**：正文只列当前未提醒的待发 ready 项；`action.notified` 与 `buildTaskReadinessNotice` 输入同源同序）：planner 的 `readyKeys` / 指纹仍取全部有效 ready 项（可含父节点，§5.2.3.6），但**正文只取 `readyPending` 中尚未提醒的 ready 项**——已进 `readyNotified` 的已提醒项**不再进正文**。`src/index.js` 以 commit 前的 `currentEntry.readyPending`（planner 观测后的待发列表，顺序即 planner 的 readyPending 顺序，前 3 条 = `action.keys`）为序，从 `taskReadiness.items` 中匹配 `state === 'ready'` 且 `targetKey` 相同的项放入 `orderedItems`（只含待发项；`readyPending` 为空 / 匹配不到时回退按 `action.keys` 顺序；**不是**把全部 ready 项都传入）；另传 `pendingItems`（即 `collectPendingMilestoneItems` 的结果，算「未勾 N 项」；也可传 plan.pendingKeys 派生的 `{key}` 数组）：`text = buildTaskReadinessNotice({ teamId: taskReadiness?.teamId ?? '', items: orderedItems, pendingItems }, { maxItems: TASK_READINESS_NOTICE_MAX_ITEMS })`。函数自行取入参前至多 3 条（`maxItems` 夹在 1..3）并输出「另有 N 条」：**该 N 只统计本次入参中未被列出的其余待发项**（`ready.length - selected.length`；已提醒项不在入参，故不计入）。`action.notified` 取 planner 的待发前列（`readyPending` 前至多 3 条）；`action.keys` 与 `buildTaskReadinessNotice` 实际列出的前 3 条当前同源同序、一一对应。父节点 ready 项带 `nodeOnly:true`/`pendingChildKeys`，正文自动用节点专用口径；`text === ''` 则跳过（不提交，事件保留）。若将来排序出现偏差，契约要求仍是「只提交函数实际列出的前 3 个 key 为 notified，其余保留 pending」。
         - **已知低危（t6-F3，本轮只登记、不改代码；不改变上面的契约要求）**：实现直接以 planner 的 `action.notified`（`readyPending` 前至多 3 条）提交 `readyNotified`，没有把 `buildTaskReadinessNotice` 实际选中的前 3 个 key 与 `action.notified` 逐一做一致性核对。当前两者同源同序（同按 `readyPending` 顺序，前 3 条即 `action.keys`），实际一致、无实害；额外的一致性核对属低危防御性加固，列为后续可选。
       - `stale` / `progress`：`text = action.text`。
       - `out = injectWithAudit(decision, { stateDir: diagnosticDir, sessionId, turn: currentTurn, toggles: injectionToggles, className: MILESTONE_REMINDER_CLASS, text, reason: action.reason })`；`decision = out.decision`；`suppressed = injectionToggles?.[MILESTONE_REMINDER_CLASS] === false`；`entry = commitMilestoneReminderAction({ entry: currentEntry, action, injected: out.injected === true, suppressed, currentStep, currentTurn, now: Date.now() })` 写回状态并标 dirty（仅当 commit 改变了什么；若 `out.injected === false && !suppressed`（decision 不可注入）commit 不改，事件保留；`plan.entry` 观测变更已落）。`injected:true` 可 logger.info 一条（带 action.type/step/turn）。
     - 若 `milestoneStateDirty` → `writeMilestoneReminderState(diagnosticDir, milestoneReminderState, { logger })`（沿用既有唯一写函数）。注意：`milestoneSessionStateOf` 若返回的是 `sessions[sessionId]` 的引用，替换为 `plan.entry/commit` 新对象时要 `milestoneReminderState.sessions[sessionId] = entry`。
  5. 旧的「② 消费 `milestonePendingHits`」整段删除；`milestonePendingHits` 声明删除；`turn-stopping` 内里程碑 `extractCompletionSentences`/冷却/`milestonePendingHits.set` 整段删除；`milestoneFinalReply` 在 `session/event` 的记录与 `turn-stopping` 里给「待用户决定提醒」的 `finalReply` 保留（别误删另一消费者）。
  6. `session/event` 监听：对 `environment/change` 等未知事件安全忽略（当前 `if (event?.type !== 'assistant/message') return` 已忽略）；确认新检测器 `getSentinelRuntime()?.onAssistantText(session,event)` 对该事件不抛/不改计数（测试覆盖；若需显式忽略可加白名单早退，但不吞其它事件）。`pre-step` 步数只在模型步 +1，`environment/change` 不是模型步，不得推进 `stepSeq` / `currentTurns` / 提醒状态。
- 审计 reason 常量/拼接按 §3.3–§3.5 / §5.2.3 逐字；不得复用旧 reason「命中可能的完成句且存在未勾项…」。旧 `lastInjected*` 由新 commit 更新；读旧 v2 有值则作为冷却起点（最多影响升级后前 4 步就绪提醒、16 步陈旧，不是数据丢失）。

#### 5.6.2 `package.json`（只改这一处 + 不改版本号）

```json
"peerDependencies": {
  "@deepseek-ai/schemastery": "^3.18.4 || ^3.20.2-alpha.3"
}
```

- `version` 保持 `"0.5.8"`；`engines.dsh` 保持 `">=0.2.1-alpha.4"`（已容纳 0.4.0-alpha.1）；`peerDependenciesMeta` 仍 optional；不增删依赖；不加 `auxiliary-model` 相关字段/脚本/依赖；`scripts` 不动。
- 为什么不是 `^3.20.2-alpha.3` 单独：会丢掉使用 3.18.4–3.20.1 的旧宿主（本机 web 3.18.5、desktop 3.20.0；宿主 0.3.0-rc.4/rc.5 要 ~3.20.1）。为什么不是只 `^3.18.4`：semver 的 caret 不匹配 3.20.2 预发布族（`~3.20.2-alpha.3` 解析为 3.20.2-alpha.3/alpha.4/3.20.2），宿主 0.4.0-alpha.1 会报 peer 不满足。两段并集同时容纳旧宿主与 0.4.0-alpha.1 / 0.4.0-alpha.2 的版本族。

#### 5.6.3 兼容测试 `test/host-0-4-compat.test.mjs`

- 读 `package.json`：`version === '0.5.8'`；`peerDependencies['@deepseek-ai/schemastery'] === '^3.18.4 || ^3.20.2-alpha.3'`；`engines.dsh` 未变；`dependencies` / `peerDependencies` 不含 `auxiliary-model` 或类似新增键。若测试环境能 import semver 可加范围断言；否则在注释写明由 `npm view` 证据与精确字符串钉住（见 §9 命令）。可另用一段纯 JS 的极小范围说明或只断言两段都存在。
- `environment/change`：
  1. `createGoalContractProjectionDefinition(...)`（`src/projection.js`）的 `apply(state, { type:'environment/change', data: { /* 任意环境快照 */ } })` 不抛错，返回原 state（或至少 `refreshSeq`、`pending`、`payload`、`goalCallIds`、`visibleAt` 完全不变，引用相同最佳）；连续夹在 `turn/end` / `assistant/message` 等正常事件之间不影响后续正常刷新。
  2. `src/sessionlog.js` 的 `parseSessionEventLines` / `readSessionEvents` / `lastTurnAssistantText`（按现有导出与夹具格式）面对夹有 `environment/change` 行的 JSONL 仍能解析并取到最后一段助手正文；未知事件不被当成 `assistant/message`。
  3. 运行层：用 `apply` 按现有 wiring 测试的 fake ctx 启动，向注册的 `session/event` 处理器喂 `environment/change`（含空/怪异 data 变体）不抛错、不改 `milestone-reminder.json` 的 `stepSeq` / 冷却 / 就绪状态、不写注入审计；之后 pre-step / turn-stopping / 正常 assistant/message 流仍工作（至少原有 milestone 相关计数不被该事件推进）。
  4. 若发现现有代码任何位置对该新事件有隐含假设（例如把 `env/change` 误当助手消息或模型步），做**最小忽略逻辑**（早退/白名单），仍保持未知事件不抛错；不因此引入 auxiliary-model 或其它新依赖。
- 顺带在 `test/milestone-reminder-wiring.test.mjs` / `test/injection-v4-*` 更新旧完成句/冷却/审计顺序断言为新口径；新增 `test/task-readiness-wiring.test.mjs` 覆盖回调/缓存/超时/工具与状态注入（见 §5.6.4）；`test/goal-ask-followup-wiring.test.mjs` 的旧「同回合里程碑更新提醒消费者」断言改写为「旧完成句消费者退场、待用户决定提醒完整保留」；`scripts/evidence-0.5.0.mjs` 的 `[2.3]` 与 `test/evidence-script.test.mjs` 反证同步到 B+C 新口径（旧导出仅兼容、新常量 nudge 4/stale 16/进度 ≤120/状态 v3/运行层实录；反证改坏 `MILESTONE_NUDGE_MIN_STEPS`、`MILESTONE_PROGRESS_LINE_MAX_CODEPOINTS` 或把旧符号塞回 `index.js` 活代码都必须让 `[2.3]` 红）。

#### 5.6.4 `taskReadinessOf` 回调的有界等待与短 TTL 缓存（t12 F1/F2 收口）

`src/index.js` 导出 `createTaskReadinessCache({ compute, ttlMs, timeoutMs, maxSessions, now, logger } = {})` → `{ read(sessionId), invalidate(sessionId?), clear(), stats() }`，以及常量：

| 常量 | 值 | 含义 |
| --- | --- | --- |
| `TASK_READINESS_CACHE_TTL_MS` | `2000` | 按会话复用 taskReadiness 的短 TTL（毫秒）；TTL 内重复 GET / reader / 工具 list 不再重读团队 + 账本 |
| `TASK_READINESS_AWAIT_TIMEOUT_MS` | `800` | 单次 `taskReadinessOf(sessionId)` await 的硬超时；超时返回 `undefined`（状态路由/reader 省略字段、仍 200）+ 一行 warn，不挂住关键路径 |
| `TASK_READINESS_CACHE_MAX_SESSIONS` | `100` | 缓存最多保留的会话数；超出按插入顺序淘汰最旧（防无限增长） |

- `read(sessionId)`：`id` 非空字符串 trim 后使用；缓存命中（`expiresAt > now`）直接返回值且**不调用 compute**；不同会话缓存键隔离；同一会话并发调用共享同一个在途 promise（**单飞**，compute 只调一次）。TTL 到期立即删除旧缓存并重新 compute；**刷新失败/超时返回 undefined，绝不回退过期旧值**（不亮错徽章）。
- 有界等待：`await Promise.race([在途 promise, timeoutMs 定时器])`；超时返回 undefined 并 warn（含「任务联动」「超时」）；在途 promise 内部已 catch，不产生未处理 rejection；它之后若成功会写入缓存供下一次使用（不丢结果、不重复 compute）。compute 同步抛错/异步 reject → warn + undefined；返回 `undefined` 不缓存（下次重试）；返回 `null` 原样缓存（状态路由按约定落 `unavailable` 空对象）。定时器 `unref()`（若支持）并在 finally `clearTimeout`。
- 注入回调：`apply` 内 `let taskReadinessEngine = null; const taskReadinessOf = (sessionId) => taskReadinessEngine === null ? Promise.resolve(undefined) : taskReadinessEngine.read(sessionId)`；ledger 建好后初始化引擎，compute 只读：`ledger.read/history` → 按会话 id 解析工作区（session handle / agents 服务的 session.header.cwd / workingDirectory.get，均失败按无工作区降级；绝不用 `process.cwd()`）→ `readCaptainTeam({workspaceRoot, sessionId, stateDir:'.agent-teams'})` → `computeTaskReadiness({contract, entries, teamRead, now})`；读账本失败 → `emptyTaskReadiness('degraded')`；初始化失败只 warn，回调恒返回 undefined（省略字段）。
- 失效：`session/event` 收到任何 `tool/*` 事件时 `invalidate(sessionId)`；`tools/post-execute` 里目标工具写成功后 `invalidate(evtSid)` 再 publish；`invalidate('')`/无参清全部。`invalidate` 不抛。带代次保护：失效前已在途的旧 compute 结果不得回写缓存、其 finally 不得误删失效后的新在途 promise；失效后的下一次 read 立刻重新 compute（不被旧在途拖住）。其它事件（`assistant/message`、`environment/change` 等）不失效、不改状态。
- 读数约定：`test/task-readiness-wiring.test.mjs` 用统计 `fs.readFileSync(*/team.json)` 次数证明首次 list 读 1 次、TTL 内两次 GET 读盘次数保持 1、其它会话单独 +1、TTL 到期 +1、`tool/call` 失效 +1；用假时钟 `Date.now` 注入到期不等待真实 2 秒；超时用 `timeoutMs=40` 的单元测试证明 40ms 左右返回 undefined + warn + 迟到成功入缓存无未处理 rejection。实际默认值：TTL **2000ms**、超时 **800ms**、缓存上限 **100 会话**。

---

## 6. 触发 / 不触发速查表

| 场景 | 预期 |
| --- | --- |
| 绑定任务全部 completed、verdict 空或 pass；目标未勾；目标 active；开关开；首次 | 下一模型步注入就绪提醒（`已达标·待确认`，点名目标+任务，≤600 码点），审计 class `milestone-reminder`、reason `任务/验证事件达标·待确认…`、`injected:true`；状态 `readyNotified` 记之；不写 accept |
| 同一把任务再次 pre-step（状态/任务签名未变） | 不再提醒（仅一次）；进度行指纹没变也不重复 |
| 就绪后用 `accept` 勾掉 → 再查 | 目标不再 ready，不在 `readyKeys`；`readyNotified` 观测时清除；不再提醒；账本 accept 是模型/用户自己走的既有验收 |
| 任务 t5 原 pending → 完成；或新增绑定任务并完成（taskIds 变化） | 原 pending 目标变 ready 或签名变化 → 新事件进 `readyPending`；上一条已提醒但签名变化也算新事件；冷却满足即再提醒 |
| 就绪事件发生在冷却内（距上次提醒注入 <4 步） | 不进审计、不丢弃：留在 `readyPending`；第 4 步后仍 ready 且资格满足 → 注入一次 |
| 冷却内目标被勾/豁免/暂停 | 观测时从 `readyPending`/`readyNotified` 删除 → 永不补发 |
| 绑定含 failed / cancelled | 目标 `blocked`；不显示徽章、不提醒就绪；list `[被阻止]` 说明；进度行可显示 ready 计数不含它；陈旧兜底仍把该目标当未勾项（不认为做完） |
| review/verification completed 但 verdict `needs_revision`/`reject` | 同上 blocked（verdict 非空非 pass） |
| 质量任务 completed 且未写 verdict（为空） | 可通过（与「为空或 pass」一致） |
| 一个目标绑 t4（completed/pass）+ t8（failed） | 目标 blocked（全部通过才 ready） |
| m4 绑 failed，m1 绑全通过 | m1 仍 ready（只阻止自己的目标）；全局 status `blocked` 但 `readyKeys` 含 m1；徽章只给 m1 |
| 目标已勾 / 全豁免 / 结案 / 非 active / 暂停 / 等拍板 / 待确认完成 | 不出现在 `items` / `readyKeys`；不提醒；state `inactive`（非 active 或无可提醒项时） |
| 没有 `.agent-teams` / 没有 captain 匹配团队 | `no-team`；无提醒、无徽章、list 无任务块；进度行与陈旧兜底照常（基于未勾项） |
| team.json 坏 JSON / 超过 4 MiB / 不可读；或唯一有效团队残缺 | `degraded` 或 `unbound`；不抛错、不达标；旧行为 |
| 只读 `archive/` 里的旧团队、其它会话的团队 | 不使用（不递归 archive；captainSessionId 不等） |
| 主代理最终回复只说「已完成。」/「测试全绿。」，没有任务事件/清单变化/陈旧到期 | 不发更新类提醒（旧完成句路径已退场）；不双发 |
| 进度行：同一回合第 2 个模型步，状态未变 | 不发（每回合首步 + 指纹去重） |
| 进度行：新回合首步，状态未变（指纹仍在状态里，含重启后） | 不发 |
| 进度行：新回合首步，状态变了（新 accept/任务就绪/清单变化） | 发一行 ≤120 码点，进度指纹更新；不更新 `lastInjected*` |
| 目标 active、未勾项、16 个模型步无清单变化且期间无提醒注入 | 发陈旧兜底一次，带未勾清单（≤5 条）；`lastStaleAttemptStep`/`lastInjected*` 更新 |
| 陈旧刚发后 15 步内 | 不再发；第 16 步仍无变化可再发 |
| 期间有 accept/waive/add/amend 导致清单变化 | `lastPendingChangeStep` 重置为当前步；陈旧重新计时 16 步 |
| 开关关闭时到点（就绪/陈旧/进度） | 仍写审计 `injected:false`、`chars:0`、reason 带关闭说明；不注入；不更新 `lastInjected*`；就绪事件/当前进度指纹标记为已抑制；重开不补发，新事件/新变化才再提醒 |
| 开关关闭时发生新就绪事件 | 到点（冷却满足；旧 lastInjected 未更新）写 `injected:false` 并把该事件记入 `readyNotified`（抑制一次），不重复刷审计；之后新事件仍会写审计 |
| 一次性未过提醒：新 reject / 验收相关 owe | 行为逐字不变：下一模型步一次、共用开关/class、不按冷却、不更新 `lastInjected*`；与就绪/陈旧/进度可在同一步各自独立审计/注入 |
| 状态 v2 旧文件 | 读入归一化为 v3；保留 `stepSeq/lastInjected*/pendingFailedReminder/acceptanceFailedWatermark`；新字段默认零值；不恢复 `pendingReminder`、不回填旧完成句命中、不因升级立即补发旧提醒；首次 eligible 初始化 `lastPendingChangeStep` 与就绪集 |
| 状态坏 JSON / 不可写 | 读降级为 `{version:3,sessions:{}}`；写失败只 warn；不阻断本轮、不抛错 |
| `environment/change` 会话事件 | 忽略：不推进步数/轮次、不改提醒/就绪状态、不触发投影刷新、不破坏助手正文解析 |

---

## 7. 各实现任务验收用例（最低集合）

> 所有测试遵守工作区规则：临时夹具经 `test/_dsh-sandbox.mjs` 的 `createSandboxOnce` 落 DSH 草稿区并整根回收；不写系统 Temp、不写真实 `.agent-teams` / `~/.dsh/storages`；不依赖外网。

- **t2 `test/task-readiness.test.mjs`**：纯函数（选定团队/最新 createdAt/并列）；覆盖 m1、m1/a1、精确标题、精确 claim、空白规范化、歧义不绑、未知引用忽略、父不传染子；ready/pending/blocked 三态与全局 status；verdict `''`/`pass`/`needs_revision`/`reject`/未知；failed/cancelled/pending/in_progress；一票否决；一个目标失败不污染另一个；已勾/部分勾/豁免/全部豁免/closed；非 active（paused/complete/waiting/等确认完成）；无团队、目录缺失、坏 JSON、超长（写一个 >4MiB？可 mock 或小上限常量不测真实大文件则用常量+构造超长统计/跳过逻辑）、缺字段、权限不可读（可用不存在/目录同名模拟）、symlink 跳过、archive 忽略、其它 captain 忽略；空绑定 `unbound`；items/tasks 上限与截断标记、字符串截断码点安全；`buildTaskReadinessNotice` 上限/标签/任务 id/不含非 ready；`normalizeTaskReadinessPayload` 坏形状/幂等/原型污染键；`filterTaskReadinessByMilestoneIds`；`emptyTaskReadiness`；`TASK_BINDING_GUIDANCE_TEXT` 含 coverageOf 三种写法与「不自动勾选」。断言所有返回 `JSON.parse(JSON.stringify(x))` 可行，且调用前后临时目录字节/文件列表不变（只读）。
- **t3 `test/milestone-reminder.test.mjs`**：旧导出仍存在与旧行为回归；`STATE_VERSION===3`；新常量值；`milestoneNudgeCoolingDown` 边界（0/从未/3 vs 4/坏值）；`milestoneStaleDue`（15 vs 16、lastInjected/lastStaleAttempt 各自挡住、lastPendingChangeStep 0）；`milestoneProgressFingerprint` 资格/稳定性/变化敏感性；`buildMilestoneProgressLine` 资格、单行、≤120 码点（含长标题/emoji/就绪进度的极限）、必含抬头/计数/下一项 key/就绪计数、不 eligible 空形状；`buildMilestoneStaleReminder` 未勾清单、≤5 条、超过提示、ready 标记仅 ready、≤800 码点、空→''；`planMilestoneReminderStep`：首次 ready 动作、已 notified 不再动作、冷却中 pending 不动作且保留、冷却后仍 ready 动作、`taskIds` 变化再提醒、目标不再 ready 移除、readiness 优先于 stale、陈旧到期与清单变化重置、进度每回合 allowProgress/指纹变化、actions 顺序；不 eligible 清就绪/指纹；`commitMilestoneReminderAction` injected/suppressed/false 三态对四类字段的影响，进度行不更新 lastInjected，stale suppressed 设 attempt，readiness suppressed 移 notified；`normalizeMilestoneReminderState` v1/v2→v3 字段、坏形状、原型键、重复 key、上限、忽略 pendingReminder、幂等、JSON 可序列化；无 IO（纯模块不 import fs）。
- **t4 `test/tools.test.mjs` + `test/tool-descriptions.test.mjs` + `test/task-readiness-tools.test.mjs`**：list 带 `taskReadiness`（注入 callback 与未注入回退两条都测）；ready 渲染含 `[已达标·待确认]`、任务依据、path/pointer、nextStep 可照抄；pending/blocked 不出现完整达标标签且说明原因；无绑定/无团队/坏数据渲染与旧输出逐字一致；status/milestoneId 过滤后 taskReadiness 范围一致；结构化 `taskReadiness` 字段与 output schema 校验通过（可复用 `test/_schema-assert.mjs`/tool-registry 守卫）；declare 成功回执有 `bindingGuidance` 且 message 末尾含引导、失败回执没有；旧 message/nextStep/progress/evidence 断言回归；不自动写账本（调用前后账本条目数不变，list 不写、declare 仅原有写入）；不改工具 description 长度（tool-descriptions 测试）。
- **t5 `test/state-route.test.mjs` + `test/projection.test.mjs` + `test/task-readiness-state.test.mjs`**：`buildStatePayload` 未传字段不存在（与旧 deepEqual）；传合法/坏/null 归一化；`createStateRouteHandler` 注回调后 GET 200 带字段；回调 async/抛错/缺省/返回 undefined/null 各情形；不同 sessionId 回调参数正确且不串；投影 reader 同形；旧载荷/指纹测试不变。
- **t6 `test/milestone-reminder-wiring.test.mjs`、`test/injection-v4-index.test.mjs`、`test/injection-v4-behavior.test.mjs`、`test/task-readiness-wiring.test.mjs`、`test/host-0-4-compat.test.mjs`**：§6 速查表关键行端到端；特别注意旧完成句不再触发且 `src/index.js` 无旧符号；状态文件 v3 形状与 v2 读入；就绪审计与通知文本；进度行回合首步/变化；陈旧 16 步；开关关闭审计 injected:false/chars:0 且不补发；一次性未过提醒保持；坏团队/无团队/账本读失败 fail-open；不自动 accept（账本无新条目）；host 兼容如上。
- **t7 `test/task-readiness-client.test.mjs`、`test/client-boot.test.mjs`、`test/panel.test.mjs`**：见 §5.5；另 `node src/client.js --check`。
- **verifier（独立）**：全量 `node --test test/`；定向与对抗按 t15–t17；核对 `git status` 仅预期改动、无临时物、版本仍 0.5.8、无 auxiliary-model、无 `.agent-teams` 写操作、旧 auto-check 名不回流。

---

## 8. 写区、并行边界与连带影响

| 归属 | 文件（写区） |
| --- | --- |
| t1（本任务，只写文档） | `docs/requirements-reminder-bc-20261226.md` |
| implementer-1（t2） | `src/task-readiness.js`、`test/task-readiness.test.mjs` |
| implementer-2（t3） | `src/milestone-reminder.js`、`test/milestone-reminder.test.mjs` |
| implementer-3（t4） | `src/tools.js`、`test/tools.test.mjs`、`test/tool-descriptions.test.mjs`、`test/task-readiness-tools.test.mjs` |
| implementer-4（t5） | `src/state-route.js`、`src/projection.js`、`test/state-route.test.mjs`、`test/projection.test.mjs`、`test/task-readiness-state.test.mjs` |
| implementer-1（t6） | `src/index.js`、`package.json`、`test/milestone-reminder-wiring.test.mjs`、`test/injection-v4-index.test.mjs`、`test/injection-v4-behavior.test.mjs`、`test/task-readiness-wiring.test.mjs`、`test/host-0-4-compat.test.mjs` |
| implementer-2（t7） | `src/client.js`、`dist/client.js`、`test/task-readiness-client.test.mjs`、`test/client-boot.test.mjs`、`test/panel.test.mjs` |
| implementer-3（t8，文档） | `README.md`、`README.en.md`、`CHANGELOG.md`（未发布条目；不写版本号） |
| 不属任何实现写区 | 版本号、发布说明、`.agent-teams/**`、`~/.dsh/**`、主检出、远端、证据脚本/未列测试（见下） |

- 同一文件只归一个 implementer；t2/t3/t4/t5 可并行（t3 不 import t2，t4 依赖 t2 接口、t5 依赖 t2 的 `normalizeTaskReadinessPayload`）；t6 依赖 t2/t3/t4/t5 落地的导出；t7 依赖 t5 的载荷形状但可先按字段契约编码。
- **连带受影响、但不在 t2–t7 写区清单内的既有文件（需队长扩围或另立任务，否则全量回归会红）**：
  1. `test/goal-ask-followup-wiring.test.mjs`：其第 715 行起用例断言「同回合最终回复 → 里程碑更新提醒与待用户决定提醒两消费者都读到」，并 import `MILESTONE_REMINDER_TEXT` 做旧更新提醒断言；旧完成句路径退场后须改写为「待用户决定提醒不受影响；里程碑更新提醒不再由最终回复触发」，属 t6 同源接线改动，建议扩给 implementer-1。
  2. `scripts/evidence-0.5.0.mjs`：`[2.3]` 段仍断言状态 `version === 2`、旧 179 字文案注入、24 步/4 turn 冷却、旧默认行为；需按新口径改写（可保留旧纯函数回归但不作为现行注入断言），建议给 implementer-2 或 t6 任一（该脚本读 `src/milestone-reminder.js` 导出并在临时副本做突变反证）。
  3. `test/evidence-script.test.mjs`：其反证用例把 `MILESTONE_REMINDER_MIN_STEPS` 24→0 并期望 `[2.3]` 红；若 evidence 脚本改写后旧常量不再驱动运行层，此反证须改为针对新阈值/新状态机，随 2 一并处理。
  - 另外 `docs/releases/*`、README 中的现行口径由 t8 负责；旧文档 `requirements-milestone-reminder-trigger-20261223.md` 只在顶部由 t8（或文档任务）加「已被本文取代」小注，正文不改写。本任务不改旧文档。
- 任何实现者不得顺手改其它人的写区；发现别人文件需要改动 → 报告队长/对应实现者，不自行越界。

---

## 9. 验收命令

```powershell
# ── 各实现任务定向（在 worktree 根执行）──
node --test test/task-readiness.test.mjs
node --test test/milestone-reminder.test.mjs
node --test test/tools.test.mjs test/tool-descriptions.test.mjs test/task-readiness-tools.test.mjs
node --test test/state-route.test.mjs test/projection.test.mjs test/task-readiness-state.test.mjs
node --test test/milestone-reminder-wiring.test.mjs test/injection-v4-index.test.mjs test/injection-v4-behavior.test.mjs test/task-readiness-wiring.test.mjs test/host-0-4-compat.test.mjs
node --test test/task-readiness-client.test.mjs test/client-boot.test.mjs test/panel.test.mjs
node src/client.js --check
node scripts/check-client-build.mjs   # 若该脚本存在

# ── 文档守卫（t8 更新 README/CHANGELOG 后；t1 新文档至少应让 docs 守卫绿）──
node --test test/docs-exempt.test.mjs test/temp-doc-gate.test.mjs
node scripts/check-readme-consistency.mjs   # 若脚本存在

# ── 独立验证：定向 + 全量回归（最终以实际读数留档）──
node --test test/
node scripts/evidence-0.5.0.mjs   # 改写后；读数见验证报告

# ── 0.4 兼容独立证据（公开 npm 元数据；只读）──
npm view "@deepseek-ai/dsh@0.3.0-rc.5" dependencies --json
npm view "@deepseek-ai/dsh@0.4.0-alpha.1" dependencies --json
npm view "@deepseek-ai/dsh@0.4.0-alpha.2" dependencies --json
# 核实值：0.3.0-rc.5 → ~3.20.1；0.4.0-alpha.1 → ~3.20.2-alpha.3；0.4.0-alpha.2 → ~3.20.2-alpha.4
# 本机 profile 实装：desktop 3.20.0、web 3.18.5（均被 ^3.18.4 覆盖）

# ── 历史红线 / 范围 / 版本核对（只读）──
git grep -n -E "runAutoCheck|applyAutoCheckToMilestones|formatAutoCheckNotice|collectOpenMilestones|isAutoCheckable|AUTO_CHECK_REASONS" -- src/   # 期望 0 命中
git grep -n -F -e "[自动核对]" -e "[待核对]" -- src/   # 期望 0 命中（-F 固定串，别用正则字符类）
# 旧完成句/旧冷却/旧命中/旧文案符号：raw grep 会同时扫到历史说明注释 —— 当前命中 3 行，全部是 src/index.js 的 `//` 注释
# （现状 L5998 / L11024 / L13594，行号随文件改动可能漂移），说明旧路径已移除；这是合法历史说明，不是回流，
# 不得为让 raw grep 归零而删注释或改 src/。期望：raw 命中只落在注释行。
git grep -n -E "extractCompletionSentences|milestonePendingHits|MILESTONE_REMINDER_TEXT|milestoneReminderCoolingDown|milestoneReminderText" -- src/index.js
# 真正查「常驻活代码 0 命中」必须先剥离注释，以仓内守卫 T6-L2 用例为准（同一算法、同一符号表；见下方口径说明）：
node --test --test-name-pattern="T6-L2" test/milestone-reminder-wiring.test.mjs   # 期望 pass：剥离注释后活代码 0 命中
git diff -- package.json        # 只应有 peerDependencies 的 schemastery 一行变化；version 仍 0.5.8
git status --short              # 仅预期改动；无临时物、无 .agent-teams 改动、无 node_modules 变化
```

- **旧完成句/旧冷却符号的判定口径（t10；t4-low 文档修正，只改文档，不改 `src/` / 测试）**：上面那条 `git grep … -- src/index.js` 是 **raw grep**，会把注释一起扫到——当前命中 **3 行**，全部是 `src/index.js` 里的历史说明注释（现状 **L5998 / L11024 / L13594**；行号以后可能随其它改动漂移，判据是「raw 命中全部落在注释行」而不是某个固定行号）。它们解释旧完成句/旧冷却/旧命中已移除，**不是旧路径回流**；不得为让 raw grep 归零去删这些注释或改 `src/index.js`。真正常驻活代码的检查必须先**剥离注释**：与 `test/milestone-reminder-wiring.test.mjs` 的 **`T6-L2 源码退场：src/index.js 不再引用旧完成句/旧冷却/旧命中/旧文案（只允许注释提及历史）`**（现约 L226-233）同口径——先去掉 `/* … */` 块注释与 `//` 行注释，再对旧符号表 `extractCompletionSentences`、`milestoneReminderCoolingDown`、`milestoneReminderText`、`milestonePendingHits`、`MILESTONE_REMINDER_TEXT` 做**大小写敏感**的包含判定；期望剥注释后活代码 **0 命中**。照抄验证：`node --test --test-name-pattern="T6-L2" test/milestone-reminder-wiring.test.mjs` 通过（只跑该用例时预计 `tests 1 / pass 1 / fail 0 / skipped 0`）。旧路径是否真的退场，以 §6 速查表与 wiring 行为用例（最终回复写完成句不触发旧提醒/旧冷却/旧待发）为准，单看 raw grep 不是判据。
- 每条实现任务完成时报告实际命令、通过/失败数、退出码；全量失败若是上述连带旧断言，按 §8 处理而不是改弱断言或跳过。
- 文档守卫若因新文档中的历史引用（如旧工具名/旧 auto-check 名）报警：按守卫规则处理（历史说明标注「已废止/仅历史」或加入文档豁免的合理说明），不得改写旧文档正文；最终以实际守卫输出为准。

---

## 10. 明确不改变的边界（给审查/验证对照）

1. 版本号 `0.5.8` 不变；CHANGELOG 仅 t8 写「未发布」条目、不写新版本号、不建 release note、不发布、不推送、不重启、不 commit。
2. `src/auto-check.js` 不复活；`src/` 无旧名；不写任何「不改账本却标完成」的路径；`ready` 永不映射为 `checked/done`。
3. `auxiliary-model` 不接；无新模型调用、无新依赖、无新设置/工具/路由。
4. `.agent-teams` 永远只读；不改主检出、不改团队状态、不改 AgentTeams 插件；真实用户状态文件不被测试读写。
5. 既有功能回归：`goal_milestone` 的 accept/waive/add/list 旧返回字段、旧进度计数、旧文案（无绑定项时逐字节相同）；`goal_lifecycle` 旧字段/旧行为（仅追加 `bindingGuidance` 与 message 末尾引导）；未过提醒逐字文案/水位；目标创建提醒、待用户决定提醒、召回、轮次控制、验收员、收尾闸、投影、面板写回均不动。
6. 验收严格性不降级：C 不新增免证据通道、不改变任何 judge/rubric/checks 的处理；`已达标·待确认` 只是任务侧证据就绪的展示标签，不是账本结论。

---

## 11. 修订记录

| 日期 | 变更 |
| --- | --- |
| 2026-12-26 | 首版：冻结 B+C 与 0.4.0-alpha.1 小兼容；取代 0.5.8 方案 A 的纯完成句/冷却丢弃口径；定义 `task-readiness.js`、`milestone-reminder.js` v3、tools/state/client/index 接口与写区 |
| 2026-12-26 | t7 文档收口（t1 复审 A/B/C/E，只改文档）：§4.3 末新增「两处用途不同、唯一裁决」并限定禁令到 `label` / `summary` / 徽章 / list 行 / `nextStep`；§4.4/§4.5/§5.1.5 互相引用；§4.5 list 行模板对齐 t2/F4 紧凑实现（叶子 `[已达标·待确认]` + 可执行 accept `nextStep`；父节点 `[节点绑定已通过·子验收未勾]` + 逐字 canonical `item.nextStep`，无完整达标标签/无整条 accept 模板；每行 ≤300 码点、整块 ≤2000 码点）；旧「（看 output / acceptanceResults / commandsRun 等实际非空字段）」行尾提示与旧「[节点绑定通过] …（已达标·待确认）」模板删除并登记 C-low（结构化 `evidenceHints[].fields` 仍给字段线索）；README 中/英同步 |
| 2026-12-26 | t10 文档小修（t4-low，只改文档）：§9 旧符号核对改为与 `test/milestone-reminder-wiring.test.mjs` 的 `T6-L2` 剥注释守卫同口径——raw `git grep … -- src/index.js` 会命中 3 行历史说明注释（现状 L5998 / L11024 / L13594），不是回流、不删注释不改代码；活代码 0 命中以剥注释后的 `T6-L2` 用例为准（`node --test --test-name-pattern="T6-L2" test/milestone-reminder-wiring.test.mjs`），raw grep 符号表补 `milestoneReminderText` 与守卫对齐 |
