# 里程碑提醒与验收员链路 —— 2026-12-19 复核后新口径（唯一权威）

> ⚠️ **已被 0.5.8 方案 A 取代（仅里程碑更新提醒的触发门槛，旧门槛已废止）**：本文 §1.1 中「共有的必须是实词线索」「匹配只回答哪些未勾项被命中」的按条匹配门槛（`matchPendingMilestones` / `contentCluesOf` / `MILESTONE_GENERIC_CLUES`）已在 0.5.8 被彻底删除；现在只要目标资格满足、最终可见回复含至少一句明确完成句即命中，不再看对应哪一条。现行口径以 [docs/requirements-milestone-reminder-trigger-20261223.md](./requirements-milestone-reminder-trigger-20261223.md) 与中英文 README（[README.md](../README.md) / [README.en.md](../README.en.md)）为准。本文其它仍有效的口径（一次性未过提醒、验收员链路、收尾闸等）继续有效；涉及旧门槛的原文（含各处「现行 / 仍有效」标注）只作历史留档，均随本注失效，不得再作为实现或验收依据。

| 项 | 值 |
| --- | --- |
| 文档性质 | requirements / 复核后唯一权威需求口径（中文） |
| 日期 | 2026-12-19 |
| 代码基线 | dsh-goal-contract 0.5.5（worktree `dsh-5cea72a8-24c9`，HEAD `783435f`） |
| 复核方案 | `G:/桌面/dsh-goal-contract-里程碑线复核与完整修复方案-2026-12-19.md` |
| 取代对象 | [docs/requirements-simplify-20261217.md](./requirements-simplify-20261217.md) 中与里程碑更新提醒冲突的旧口径（§1.D、§2.4、§2.5 相关行、§3.2 相关测试说明、§4.3 的 T-D3/T-D6/T-D8、§5 的 ACC-D3/ACC-D4、§7 第 5 条、§8 相关说明） |
| 本轮版本 | 不抬版本号（`package.json` 仍为 0.5.5）；只落 worktree |

> ⚠️ **取代声明（2026-12-19 提醒与双语关键词方案）**：本文档中与「里程碑更新提醒冷却待发 / 状态 v2 字段 / 完成句与双语」冲突的部分——§1.1 的待发落盘表述、§1.3、§1.4、§1.5 的待发审计说明、§6、§7、§8 的 A2 等——**已被 [docs/requirements-reminder-bilingual-20261219.md](./requirements-reminder-bilingual-20261219.md) 取代**：最终口径为冷却期命中当场丢弃、不落盘待发、无新命中不补发；状态 v2 彻底没有 `pendingReminder`；完成句补「验收通过 / 未验收通过」与英文词族。本文档中未被取代的部分（里程碑未过提醒、验收员额度 / 截断 / 加额重试 / 未评审回执、收尾闸与验收通过后过期欠账结清、设置页 hint）继续有效。
> **权威声明**：里程碑未过提醒、验收员未评审 / 截断重试、收尾闸与验收通过后过期欠账结清的口径以本文档为准；里程碑更新提醒冷却 / 双语口径以 `requirements-reminder-bilingual-20261219.md` 为准。
> 本文档只记录已落地并经测试核实的真实行为；发现实现与本文档不一致时，先按复核方案判定，再由对应实现者修代码或由队长修订本文档，不允许文档与代码各说各话。

---

## 1. 里程碑更新提醒（`milestone-reminder`）

### 1.1 触发评估与匹配

- **只在目标仍进行中且存在未勾的里程碑 / 验收条目时评估**：`isMilestoneReminderEligible(contract, entries)` 为真当且仅当：
  1. `collectPendingMilestoneItems(contract, entries).length > 0`（有可读契约且存在未勾项；已勾、已豁免、已结案不算）；
  2. `reduceGoalState(entries)` 为 `state === 'active'` 且 `started === true`；
  3. `completionRequestOf(entries).pending !== true`（等你确认完成不算可提醒）；
  4. `waitingHumanOf(entries).waiting !== true`（等你拍板挂起不算可提醒）。
- **amend / declare 之后旧「等你确认完成」作废**：`completionRequestOf` 记为 `superseded`、不再 pending；修订后的新契约恢复可评估，之后新产生的 pending 完成申请仍会挡住更新提醒。
- **证据只取助手给用户看的最终回复正文**：不读推理过程、工具调用、工具输出、`planSourceText` 或持久化日志兜底。回复按中文 / 英文句末标点与换行切句；只有同时满足「含明确完成表达（`MILESTONE_COMPLETION_MARKERS`）」「不是问句」「不含否定 / 失败 / 待办 / 计划 / 将来 / 不确定语境词（`MILESTONE_SENTENCE_EXCLUDE_WORDS`）」的句子才算完成句。
- **共有的必须是实词线索**：完成句与该未勾项（里程碑标题或验收条目 claim）至少共享 1 个码点长度 ≥2 的实词线索（去停用词后的话题词 / 拉丁与数字标识符 / 中文二元滑窗，且剔除 `MILESTONE_GENERIC_CLUES` 里的泛词）。只凭「完成 / 测试 / 通过 / 验证 / 修复 / 实现 / 合并 / 发布 / 上线 / 全绿」这类泛词不算命中；没有共有线索、问句、否定 / 失败 / 计划句、已勾 / 已豁免项都不命中。
- **匹配只回答「哪些未勾项被命中」**：`matchPendingMilestones({ replyText, pending })` 按 pending 原顺序返回**全部**命中项（每项含 `key/kind/milestoneId/acceptanceId/title/sentence/sharedClues`），不按分数排序、不截断条数、不再返回 `score`。命中项只用于决定「要不要提醒」——**不落盘、不进审计理由**（最终口径已无待发标记：冷却中命中当场丢弃，只有冷却满足后的新命中短暂留在内存等紧接的下一模型步）；审计理由里的 key 来自 `collectPendingMilestoneItems` 列出的当时全部未勾项，不是命中项。**文案里不出现任何命中项**。完成句的最终词表与英文覆盖见 `requirements-reminder-bilingual-20261219.md` §2.3。

### 1.2 软提醒文案 B（逐字，唯一生效文案）

```
【里程碑更新提醒】检测到可能有工作事项已经完成了。请你自己判断：如果确实有里程碑已经完成，就马上用 goal_milestone(action:"list") 查看未勾项，再用 goal_milestone（action:"accept"，milestoneId、证据按实际填）提交验收，让用户看到真实进度；如果还没完成，或这条提醒不对，直接忽略本条即可，不影响你继续做事。
```

- 由 `MILESTONE_REMINDER_TEXT` 常量逐字持有；`milestoneReminderText(matches)` 对任意含有效 `key` 的命中数组都返回该固定文本，空数组 / 非法输入返回 `''`。
- **不再出现**「你刚才说的事已完成」这类硬断言；**不点名**任何里程碑 / 验收条目，**不拼接** `milestoneId="…"` / `acceptanceId="…"`；**不再有**「一次最多提两条」「按分数排序」「标题截 40 字」「单条 / 双条两套模板」。
- 已删除的旧常量 / 函数：`MILESTONE_REMINDER_MAX_ITEMS`、`MILESTONE_REMINDER_TITLE_MAX`、`displayTitleOf`、`idsLabelOf`（源码与测试零残留；旧文档里的历史原文不算）。
- 不自动勾选、不阻断工具调用或回合、不要求回复、不新增大模型调用；文案只给线索，核对与提交验收由模型自己决定。

### 1.3 双冷却与命中生命周期（⚠️ 已被 `requirements-reminder-bilingual-20261219.md` §2.1 取代：不再有待发）

- **双冷却阈值不变**：距上次**实际注入**至少 **24 个模型步** AND 至少 **4 个 turn**（`milestoneReminderCoolingDown`）；从未实际注入（`lastInjectedStep <= 0 || lastInjectedTurn <= 0`）不冷却。模型步序号按会话累计、持久化、重启续算，不是每轮重置的 step。
- **最终口径：冷却期命中当场丢弃**：回合末（`agent/turn-stopping`）命中后先判冷却：两个条件没有同时满足 ⇒ 本次命中当场丢弃——不写待发、不排下次、不保留候选，本步不注入、不写该类审计。冷却条件都满足后，只有**新的**最终回复再次命中才在紧接的下一模型步有资格注入（该步仍复核目标 active、仍有未勾项、不在等拍板 / 待确认完成、开关开启）；到点无新命中不补发旧命中。
- **开关关闭**：不更新冷却、不产生补发队列；到点仍走统一注入出口写 `injected:false, chars:0` 审计。只有实际注入成功才更新 `lastInjectedStep / lastInjectedTurn / lastInjectedAt`。
- **已撤掉待发机制**：`pendingReminder` 不再落盘（旧 v1 / v2 文件带着它读入即忽略丢弃）；此前中间版「冷却中保留待发、跨重启保留、到期补发」的口径已被取代。

### 1.4 状态文件（v2，旧 v1 可读；无 `pendingReminder`）

`<stateDir>/milestone-reminder.json` 形状（`normalizeMilestoneReminderState` 规整，坏输入回落到 `{version:2, sessions:{}}` 不抛）：

```json
{
  "version": 2,
  "sessions": {
    "<sessionId>": {
      "stepSeq": 0,
      "lastInjectedStep": 0,
      "lastInjectedTurn": 0,
      "lastInjectedAt": 0,
      "pendingFailedReminder": false,
      "acceptanceFailedWatermark": -1
    }
  }
}
```

- **没有 `pendingReminder`**：状态版本仍为 2，但彻底移除该字段；旧 v1 / v2 原始数据若带它，归一化时一律忽略丢弃、不出现在结果里、不恢复待发。
- `pendingFailedReminder`：是否有待发的一次性未过提醒（布尔）。
- `acceptanceFailedWatermark`：账本中已见过的验收未过事件计数；`-1` = 尚未初始化。
- 旧 v1 状态（只有 `stepSeq / lastInjectedStep / lastInjectedTurn / lastInjectedAt`）可直接读：老字段保留，新字段默认 `pendingFailedReminder:false`、`acceptanceFailedWatermark:-1`；升级后不因旧账本补发提醒。
- 状态按会话独立；只保留白名单键与非负有限数值。

### 1.5 统一注入出口 / 开关 / 审计

- 类名固定 `milestone-reminder`；更新提醒与未过提醒**共用这一个类**与设置页同一个开关 `INJECTION_TOGGLE_DEFAULTS['milestone-reminder'] === true`（默认开启）。
- 所有注入与关闭审计都走 `injectWithAudit`：注入成功写 `injections.jsonl`（`class:"milestone-reminder"`、`injected:true`、`chars` = 文案码点数）；开关关闭写 `injected:false`、`chars:0`、理由含该类注入被设置页开关关掉。
- 冷却中命中（已丢弃、本步不注入）、无命中、目标不满足条件、没有新未过事件时**不产生**该类审计行。
- 更新提醒审计理由包含的是**当时全部未勾项的 key**（来自 `collectPendingMilestoneItems`，如 `未勾 m1/a1`，**不是命中项**）供排障，但注入正文不含这些名字；最终口径不落盘待发标记、不存标题、不存命中列表或匹配段落；未过提醒审计理由标明「验收未过提醒」。
- 整块 fail-open：提醒处理出错只记调试日志，不影响本轮与工具调用；提醒本身不写账本 accept / 阶段 / note / 欠账。

---

## 2. 一次性「里程碑未过提醒」

### 2.1 触发事件（只认账本形状）

一条账本条目算一次「验收未过事件」当且仅当：

1. `kind === 'reject'` 且带验收载荷 `accept`（对象）；或
2. `kind === 'owe'`，`debt.type === 'owed'`，且 `debt.check` 以 `reviewer-down:`（验收员未评审欠账）或 `milestone-lock:`（连续补证未过欠账）开头。

无关欠账（普通 `owed` / 临时文件 / 其他前缀）、非验收的 `reject`、`accept` / `declare` / `amend` 等不算未过事件。

### 2.2 水位与一次性

- 每个模型步读账本统计未过事件总数 `failureCount`，与状态里的 `acceptanceFailedWatermark` 比较：
  - 水位为 `-1`（首次遇到旧账本 / 升级前已有记录）⇒ 先记 `acceptanceFailedWatermark = failureCount`，**不置待提醒、不翻旧账补提醒**；
  - `failureCount > 水位` ⇒ 水位推进到 `failureCount` 并置 `pendingFailedReminder = true`；
  - `failureCount === 水位` ⇒ 不动；
  - `failureCount < 水位`（账本被重置 / 换新）⇒ 水位回落到当前值，不制造提醒。
- 下一个模型步若 `pendingFailedReminder === true`，走统一注入出口注入下方逐字文案一次，然后清为 `false` 并落盘；**没有新的未过事件不再提**；之后每条新未过事件重新提醒一次。
- **不按 24 步 / 4 turn 冷却限制**，也**不更新**里程碑更新提醒的 `lastInjectedStep / lastInjectedTurn / lastInjectedAt`；同一步若更新提醒也命中到期，按现有顺序（先更新提醒、再未过提醒）各自走统一出口，互不吞掉。
- 与更新提醒共用 `class:"milestone-reminder"` 与同一个开关；开关关闭时同样写 `injected:false` 审计并清掉 `pendingFailedReminder`（重开后需有新事件才会再提醒）。
- 不自动勾选、不阻断、不写 note / 欠账、不新增模型调用。

### 2.3 文案（逐字）

```
【里程碑未过提醒】你刚才的验收没有通过（被拒或未评审），那些里程碑还不算完成。请用 goal_milestone(action:"list") 看未勾项：能补证的继续补证；做不了或需要用户拍板的，就如实告诉用户还差什么，不要把没过的说成已完成。
```

- 由 `MILESTONE_FAILED_REMINDER_TEXT` 常量逐字持有；未过提醒只在这一处使用。

---

## 3. 验收员链路（额度 / 截断 / 加额重试 / 回执）

### 3.1 输出额度与流读取

- 里程碑验收员单次输出上限为 **2048**（`REVIEWER_MAX_TOKENS`），从 800 抬上来；软信号二审保持 **400**、提问判定保持 **200**，不动。
- `collectStream(stream)` 保留旧返回字段 `text` / `error` 语义不变，**只新增**：
  - `reasoningChars`：`reasoning-delta` 分片累计字数（按码点计，与 `excerptModelText` / 正文字数同口径）；
  - `finishKind`：宿主 `finish.reason.kind`（宿主 `FinishReasonMap` 明确为 `stop` / `tool-calls` / `max-tokens` / `aborted` / `error`；为兼容其他 provider，读取时把 `max-tokens` / `max_tokens` / `length` / `max_output_tokens` 等别名归一成 `max-tokens`，`tool-call(s)` 归 `tool-calls`，`abort/cancel(l)ed` 归 `aborted`）。
- 不强行关闭思考；不改用户设置；不改变软信号二审与提问判定的行为。

### 3.2 失败分类（仍全部归「未评审」）

解析不通过（或正文为空 / 不合法）时按事实分类：

- `finishKind === 'max-tokens'` ⇒ 报「返回的不是合法 JSON（输出被上限截断（思考 X 字、正文 Y 字））」；正文 0 字时追加「，思考占满了额度」；**不再叫「空回复：模型什么也没回」**。
- `finishKind === 'aborted'` ⇒ 报被中止（输出中途停住，思考 X 字、正文 Y 字）。
- 正常结束（`stop` 等）且正文为空 ⇒ 才叫「空回复：模型什么也没回」；普通非法 JSON / 形状不对 / 结论词不在白名单按原有分类如实描述。
- 调用返回 `error` 或抛出异常各按各的报「调用失败：…」。
- 以上都算 `degraded`（未评审），**不等于通过**：不写 `accept`、不落完成、仍记一条 `owed` 欠账、回执请模型提示用户。

### 3.3 截断时自动加额重试

- 每条路线第一次调用用 **2048**。加额触发口径**只有两种**：① `finishKind === 'max-tokens'`（宿主明确说到输出上限；别名已归一）；② 明确的 JSON 半截——解析器判 `TRUNCATED`、原文确实还有未闭合的 `{`，且解析错误落在 end-of-input（或解析器明确报「没有闭合（缺 }）」）。满足任一种则该路线第二次自动把额度抬到 **4096**（`REVIEWER_MAX_TOKENS_BOOSTED`，封顶，不再无限抬）；普通非法 JSON / 形状不对 / 结论词不在白名单不加额，仍用 2048（如 `{"a":{"b":1}` 虽有未闭合括号但解析错误不是 end-of-input ⇒ 不加额）。
- 主路线与兜底路线各自独立：都有 2 次机会、都可在截断时加额；**主路线 2 次 + 兜底 2 次 = 共 4 次封顶**；第一次就给合法结论时只调 1 次。
- 整次验收的 **120 秒总预算**与「预算到点就停」不变；单次超时与 abort 行为不变；兜底路线仍存在。重试不会让失败变成通过。

### 3.4 未评审回执（单条 + 多条两条分支一致）

`review?.degraded` 时，单条证据与多条证据的失败回执都写：

- 开头如实说明「验收员未评审（原因）」或「验收员失效（原因）——这些证据没有经过有效二审」；原因不含末尾「关键读数」段（读数只进告警与欠账证据，不塞进工具回执）。
- 保留三句：**请提示用户**、这条里程碑**不算完成**（没有写入账本）、已记一条欠账（同一条里程碑只记一条，用 `goal_note(action:"list")` 查看）。**去重只针对未结（`status !== 'done'`）的同 check 欠账**：旧欠账已自动/手动结清后再次未评审，必须新记一条 `open` 欠账（新 id，同 check；内容带「同身份第 N 次」以便落盘），回执 `debtId` 指向新那条（`recordMilestoneLockDebt` 同一口径）。
- 新增逐字：「**未评审≠被拒，不占补证次数；验收员恢复或修好后，同一份证据可以原样再交。**」
- 仍保留原有出路说明「换一条新证据、用户拍板（byUser）或验收员恢复后再交都行，这条不拦你继续干别的活。」
- 未评审不写 `reject`、不写拒绝指纹、不占补证次数；同一份证据原样再交、验收员恢复后通过时正常落 `accept`。

### 3.5 关键读数留痕

- 每次调用记录：路线（主路线 / 兜底路线及 provider/model）、第几次、耗时 ms、maxTokens、finish 原因（无 finish 帧则注明）、思考字数、正文字数、原文摘录上限（`REVIEW_RAW_EXCERPT_MAX = 240`）。**思考字数 / 正文字数 / 原文摘录统一按码点计数与切分**（`collectStream` 与 `excerptModelText` 都用 `Array.from`，emoji 等增补平面字符不被 UTF-16 长度算成 2 字或被切半）。
- 失败告警（`logger.warn`）与最终失败告警附带 `｜关键读数：…`；未评审的 `degraded` 原因（`reason`）末尾带同样读数，随欠账证据摘要落盘（`goal_note(action:"list")` 可查）。
- 工具回执（会话正文）不包含这段关键读数；不加新字段、不加新 UI。

---

## 4. 收尾闸与验收通过后自动结清过期欠账

### 4.1 收尾闸覆盖无子验收里程碑

- `goal_lifecycle(action:"complete")` 的验收闸改为复用 `collectPendingMilestoneItems(currentContract, ledgerHistory)` 的同一份待办单元口径，不再只统计「带子里程碑的验收条」：
  - 有子验收条目的里程碑：逐条子验收看是否已勾 / 已豁免 / 已结案；
  - **没有子验收条目的独立里程碑**：整条算 1 条，已勾 / 已豁免 / 已结案不算；**老形状纯文本验收条（如 `acceptance:['跑通测试']`）落盘后同样按独立里程碑计**，受同一收尾闸约束（未勾同样拒绝 complete，不再按「旧式验收条不拦」放行）；
  - 已勾、已豁免、已结案均不算待办。
- 还有待办 ⇒ **拒绝本次完成**（不写完成记录），返回 `ok:false`、`pendingMilestones`（`item/itemTitle/id/title`）、`openCount`、逐条列出还差哪几个；写一条 `kind:'complete-blocked'` 留痕（`source` 账本欠账记录类型为 `complete-blocked`，含 `count/items`）。
- 拒绝文案按待办有没有子验收条目分措辞：一律提示用 `goal_milestone(action:"accept")` 逐条补齐（带 `milestoneId`）；**只有带子验收条目的待办才提示可用 `goal_milestone(action:"waive")` 并写清理由（需用户批准，仅适用于带验收条目的里程碑）**；独立里程碑（无子验收条目）不能用 waive，文案只说做不完就留着或用 `goal_note(action:"add")` 记一条未完结事项——与实际可用动作一致（`goal_milestone(action:"waive")` 对零验收条目的里程碑会明确拒绝）。再调 `complete`；本次没有写入账本。
- 带子验收条目的 v5 路径的 `pendingMilestones` 形状 / id（0.4.0 投影叶子 `legacyId` 优先）与行为不变。
- 全部勾完或豁免 ⇒ 正常进入完成确认流程（仍要用户点头，规则不变）。

### 4.2 通过后自动结清过期 owed 欠账

- 记账身份键与 `recordReviewerDownDebt` / `recordMilestoneLockDebt` 完全一致：`itemTitle + ' | ' + milestoneId` 的 FNV-1a 32 位十六进制哈希，用于生成 `reviewer-down:<hash>` 与 `milestone-lock:<hash>`。
- 新增 `settleExpiredAcceptDebts({ goalId, itemTitle, milestoneId })`，在四个 `accept` **成功出口**调用：
  1. 单条证据通过；
  2. 多条证据通过；
  3. `byUser:true` 用户当面确认；
  4. `judge:model/machine` 冻结判据通过。
- 只结清同时满足以下条件的欠账：`check` 等于该身份两种前缀之一、`type === 'owed'`、`status !== 'done'`；以 `debts.settle({ action:'done', why:'该里程碑后来验收通过，过期欠账自动结清', source:'auto' })` 写 `done` 留痕（账本 settle 记录理由包含该说明），不删除历史。
- **未通过不结**：验收失败 / 被拒 / 未评审 / submit 前欠账照旧 open、照旧挡完成。其他类型、其他身份（其他条目 / 里程碑哈希）的欠账不动；用户仍可手动结清或豁免。
- 记账去重（`recordReviewerDownDebt` / `recordMilestoneLockDebt`）**只对未结（`status !== 'done'`）的同 check 欠账生效**；同身份旧欠账已结清后再次未评审 / 再次锁死 ⇒ 必须新记一条 `open` 欠账（新 id、同 check 或新 check 均可），回执 `debtId` 指向新那条，新的 open 欠账照旧挡完成。账本对「已终结内容」的闭卷去重通过在同身份重复发生时给内容加「（同身份第 N 次）」序号避开（仍按 check 幂等）。
- 身份键仍是「验收条标题 + ' | ' + 里程碑 id」的 FNV-1a 哈希（不改成不稳定序号）；若验收通过时匹配不到同身份欠账、但存在同前缀（`reviewer-down:` / `milestone-lock:`）且身份不同的未结 owed 欠账，或结清失败 ⇒ 必须写一条可读 `logger.warn`，点明「有同前缀但身份不同的欠账待人工确认」并列出欠账 id/check。
- 不用 `coveredByMilestone` 把欠账藏起来。

---

## 5. 设置页与构建产物

- `src/client.js` 的注入类开关卡（`INJECTION_TOGGLE_CARDS` 的 event 卡）中「里程碑更新提醒」一行的 hint 逐字为：

```
里程碑可能完成、或验收被拒/未评审时，提醒你自己核对并补交验收；不会自动勾选，也不会拦你。关掉只是不再提醒。
```

- `test/client-settings-toggles.test.mjs` 的逐字 hint 断言同步为同一句；不改 key、label、默认值、保存通道与其他行。
- `dist/client.js` 由 `npm run build:client`（即 `node src/client.js`）重建同步，不手改。

---

## 6. 证据脚本、测试与文档同步

- `scripts/evidence-0.5.0.mjs` 的 `[2.3]` `checkMilestoneReminder` 已按最终口径更新（详见 `requirements-reminder-bilingual-20261219.md` §8），至少覆盖：
  - 文案 B 逐字相等、`milestoneReminderText` 空输入 → `''`、文案不含条目名 / `milestoneId=` / 旧硬断言；全仓相关源码不再引用已删除的旧常量 / 旧函数；
  - 未过提醒文案逐字相等；
  - 中文「验收通过」命中 /「未验收通过」不命中；英文完成句 / 验收通过正例与否定 / 计划 / 问句反例、大小写与词边界；中文旧正反例不变；多个未勾项命中时按 pending 原顺序返回全部命中项（不按分数排序、不截断）；
  - 双冷却真值表（23/24 步、3/4 turn）；
  - amend / declare 作废旧完成申请使资格恢复、新 pending 仍挡住；
  - 状态 v2 规整、v1 兼容默认值、**彻底没有 `pendingReminder`**（旧数据带该字段被忽略）、未过待提醒 / 水位在规整后保留；
  - 运行层实录：冷却中命中当场丢弃 → 到点无新命中不补发 → 新最终回复命中且冷却满足后注入文案 B 一次并更新冷却；新 reject 后下一个模型步（即使更新提醒仍在冷却）注入未过提醒一次并推进水位、不更新更新提醒冷却、注入审计同为 `milestone-reminder` 类。
- `[2.5]` 新增待用户决定提醒检查（独立类 / 开关 / 常量逐字 / 中英正反例 / 尾部 500 码点 / 12 模型步或下一 turn 结束先到且只到期一次）；检查总数由 15 条增至 **16 条**。
- `test/evidence-script.test.mjs` 同步 16 行读数、exit 0、干净检出可跑与变异反证（改坏冷却阈值 / 文案 / 状态等必须让 `[2.3]` 报红）；如新增断言需同步此测试。
- 权威测试文件（由对应实现任务维护，不在本文档任务写区）：`test/milestone-reminder.test.mjs`、`test/milestone-reminder-wiring.test.mjs`、`test/reviewer-truncation.test.mjs`、`test/reviewer-retry.test.mjs`、`test/reviewer-budget.test.mjs`、`test/reviewer-down.test.mjs`、`test/acceptance-reviewer.test.mjs`、`test/complete-gate-bare-milestones.test.mjs`、`test/acceptance-owe-auto-settle.test.mjs`、`test/client-settings-toggles.test.mjs`。
- README 中英文的「里程碑更新提醒 / 未过提醒」「二审（验收员）」「收尾要你点头」等章节事实与本文档 / `requirements-reminder-bilingual-20261219.md` 一致；README 不含被取代的旧说法（一次最多提两条 / 共有实词线索点名 / 冷却期待发保留与跨重启补发 / 你刚才说的事已完成），并已写明中英关键词覆盖范围与边界。
- 旧需求定稿冲突段已标注「已被 2026-12-19 复核方案 / 提醒与双语关键词方案取代」并指向对应权威新文档；里程碑冷却与双语口径以 `requirements-reminder-bilingual-20261219.md` 为唯一权威。

---

## 7. 取代关系对照（旧需求定稿 → 新口径）

| 旧需求定稿位置 | 2026-12-17 旧口径 | 2026-12-19 新口径（本文档） |
| --- | --- | --- |
| §1.D 第 5 条、§2.4.4 | 冷却挡下的旧证据直接丢弃、不排队补发；单槽候选 | 最终口径（`requirements-reminder-bilingual-20261219.md` §2.1）：冷却期命中当场丢弃、不落盘待发、无新命中不补发（中间版的待发保留已被取代） |
| §1.D 第 6 条、§2.4.1、§2.4.3、§2.4.6 | 最多 2 条、按分数排序、标题截 40 字、点名条目、两套模板、含「你刚才说的事已完成」 | 文案 B 软提醒逐字，不点名、不截断、不排序；旧常量 / 函数删除（§1.1 / §1.2） |
| §2.4.1、§2.4.4 | 状态版本 1，仅 4 个冷却字段 | 状态版本 2，字段 `stepSeq / lastInjectedStep / lastInjectedTurn / lastInjectedAt / pendingFailedReminder / acceptanceFailedWatermark`，**无 `pendingReminder`**，v1 可读、旧数据带 pendingReminder 忽略丢弃（§1.4） |
| §2.4.7 | 设置 hint「你说某条里程碑已做完、却还没勾选时…」 | 新 hint「里程碑可能完成、或验收被拒/未评审时…」（§5） |
| §4.3 T-D3 / T-D6 / T-D8、§5 ACC-D3 / ACC-D4 | 至多 2 条按分数排序、冷却丢弃不补发、v1 状态形状 | 全部命中不排序不截断；冷却期命中当场丢弃、无新命中不补发；状态 v2 无 pendingReminder 并兼容 v1（§1.3 / §1.4 / §6） |
| 旧需求未涉及 | 无未过提醒 | 一次性里程碑未过提醒（§2） |
| 旧需求未涉及 | 验收员旧额度 / 无截断识别 / 无加额 / 未评审回执只说换新证据 | 2048 额度、识别截断、截断加额到 4096 重试、未评审≠被拒可原样重交（§3） |
| 旧需求未涉及 | 收尾闸只看带子验收条目的里程碑；通过后旧 owed 不结清 | 收尾闸覆盖无子验收里程碑；通过后自动结清同身份过期 owed（§4） |

---

## 8. 验收判据（可观察行为）

| 编号 | 判据 |
| --- | --- |
| A1 | 注入的更新提醒逐字等于 §1.2 文案 B；无「你刚才说的事已完成」、无条目名 / `milestoneId`；源码与测试不再引用旧常量 / 旧函数；空 / 无效命中返回空串 |
| A2 | 冷却中命中当场丢弃、不落盘待发；到点无新命中不补发；两冷却条件都满足后只有新的最终回复命中才在紧接的下一模型步注入一次并更新冷却；开关关闭写 `injected:false` 审计且不更新冷却；状态 v2 不含 `pendingReminder`，旧 v1 / v2 带该字段读入被忽略；旧 v1 状态可读且其余默认值不变 |
| A3 | 更新提醒不自动勾选、不改账本、不阻断工具调用 / 回合、不新增模型调用 |
| C1 | 新 `reject`（带 accept 载荷）或新的验收相关 `owe`（`reviewer-down:` / `milestone-lock:`）后，下一个模型步注入一次 §2.3 逐字未过提醒；无新事件不重复；新事件再次提醒；开关关闭写 `injected:false` 不注入；旧账本首见只记水位不补提醒；无关欠账不算；不受 24/4 冷却限制、不更新更新提醒冷却 |
| B1 | `finishKind === 'max-tokens'` 且正文空 / 不合法 ⇒ 原因说「输出被上限截断（思考 X 字、正文 Y 字）」（正文 0 字含「思考占满了额度」），不说「模型什么也没回」；正常 stop 空正文才叫空回复；有正文但 JSON 半截仍叫截断 |
| B2 | 第一次截断、第二次完整 JSON ⇒ 第二次 maxTokens 大于第一次（2048 → 4096）且最终通过；普通非法 JSON 仍按 2 次 / 路线、总 4 次封顶、不加额；120 秒预算到点即停；第一次合法只调 1 次；两条路线都在；软信号 400、提问 200 不变 |
| B3 | degraded 时不写 accept、仍记 owed、回执含「未评审≠被拒，不占补证次数；验收员恢复或修好后，同一份证据可以原样再交」（单条、多条两处）；同一份证据未评审后重交能过；未评审绝不放行；关键读数只在告警 / 欠账证据摘要，不在工具回执 |
| D1 | 顶层里程碑没有子验收、只勾一部分时调 `complete` ⇒ 被拒并逐条列出还差哪些，写 `complete-blocked` 留痕，提示 accept / waive；全部勾完或豁免可正常进入完成确认；带子验收的 v5 路径行为不变 |
| E1 | 未评审 / 连续补证未过 ⇒ 后来验收通过：同身份 `reviewer-down:` / `milestone-lock:` owed 欠账变 `done` 并留痕，`complete` 不再被它挡；未通过时欠账照旧 open、照旧挡；其他类型 / 身份欠账不动 |
| F1 | 本轮 `scripts/evidence-0.5.0.mjs` 退出 0（共 16 条检查）；`test/evidence-script.test.mjs`、`test/client-settings-toggles.test.mjs`、`node scripts/check-readme-consistency.mjs` 通过；README 中英文与 CHANGELOG 新条目、本需求文档及 `requirements-reminder-bilingual-20261219.md` 口径一致；设置页 hint 新文案在 `src/client.js` 与 `dist/client.js` 一致 |
