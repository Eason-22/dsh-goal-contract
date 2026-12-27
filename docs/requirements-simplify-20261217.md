# 「简化目标契约 + 里程碑更新提醒」实施契约（定稿）

> ⚠️ **已被 0.5.8 方案 A 取代（仅里程碑更新提醒的触发门槛，旧门槛已废止）**：本文中「句级明确完成句必须与当前仍未勾选的条目有共有实词线索（不能只凭泛词命中）、按条对应；匹配不到不提醒」的旧门槛，已在 0.5.8 被彻底删除。现行口径为「目标资格满足 + 最终可见回复含至少一句明确完成句即命中，不再按具体条目做任何对应 / 匹配」，以 [docs/requirements-milestone-reminder-trigger-20261223.md](./requirements-milestone-reminder-trigger-20261223.md) 与中英文 README（[README.md](../README.md) / [README.en.md](../README.en.md)）为准；本文中各处对旧门槛所写的「仍有效 / 现行」标注均随本注失效，涉及旧门槛的旧口径只作历史留档，不得再作为实现或验收依据。

| 项 | 值 |
| --- | --- |
| 文档性质 | requirements / 可直接执行的中文实施契约（定稿） |
| 作者 | implementer-4（需求/契约负责人，任务 t1） |
| 日期 | 2026-12-17 |
| 工作树 | `plugins/dsh-goal-contract/.agents/worktrees/dsh-c180627a-d7f8` |
| 分支 / 基线 | `dsh-c180627a-d7f8` / `77d78e9`（0.5.3） |
| 本任务唯一写区 | `docs/requirements-simplify-20261217.md`（仅新增这一份文档） |
| 下游执行者 | impl-A = implementer-1；impl-B = implementer-2；impl-C = implementer-3 |
| 不在本契约范围 | 改版本号、commit、push、发版、改 profile、碰主检出、真机重载 |

> 本契约把用户已拍板的改造钉成**可观察行为 + 精确接口 + 唯一写区**。实现时若现行代码与本契约冲突，以本契约为准；若要变更口径，先由队长修订本契约，不允许实现者各自另定口径。

> ⚠️ **已被 2026-12-19 复核方案取代（仅里程碑提醒相关口径）**：本契约中与「里程碑更新提醒」有关的原始口径——§1.D、§2.4、§2.5 相关行、§3.2 的 `milestone-reminder` 测试说明、§4.3 的 T-D3 / T-D6 / T-D8、§5 的 ACC-D3 / ACC-D4、§7 第 5 条、§8 相关说明——已被 2026-12-19 复核方案取代。**里程碑与验收员复核口径见 [docs/requirements-milestone-reminder-acceptance-20261219.md](./requirements-milestone-reminder-acceptance-20261219.md)；其中里程碑冷却 / 状态字段 / 双语相关口径已被 [docs/requirements-reminder-bilingual-20261219.md](./requirements-reminder-bilingual-20261219.md) 取代：冷却期命中当场丢弃、不落盘待发、无新命中不补发，状态 v2 彻底移除 `pendingReminder`，完成句补「验收通过 / 未验收通过」与英文词族。未过提醒、验收员 2048 额度 / 截断识别 / 加额重试 / 未评审回执、收尾闸覆盖无子验收里程碑、通过后自动结清过期 owed 欠账仍以那份复核文档为准。** 以下旧文本仅作 2026-12-17 历史留档，与本文档冲突之处一律以新文档为准，不得再作为实现或验收依据；本契约其余部分（执行方案移除、面板两列、未完结事项等）仍然有效。

---

## 1. 用户拍板口径（不得改口径）

### A. 整套移除「执行方案」

1. 目标契约只保留既有承诺面：`objective` / `allow` / `deny` / `milestones`（验收条目，及其既有 `acceptance` 只读派生投影）等。
2. 删除 `plan`、`planPatch`、`execDoc` 参数与返回字段；删除方案结构 / 版本 / changelog / 工作项 `workItemId` 校验 / `plan.scope` 与 `plan.workItems` 相关的审批判定。
3. 删除方案漂移抽取（turn 末 LLM plan-hint/drift 及附注读写）；删除执行文档 / 调整记录落盘（`exec-doc.md` / `changelog.md`）、启动时过期清理、state 里的 `execDoc` payload 及对 `plan.js`、`changelog-store.js`、`changelog.js` 的导入。
4. 删除面板顶部「执行方案」按钮及其浮窗 / 方案渲染 / 执行文档展示；删除会话状态行和 status 输出里的方案版本 / 方案字段。
5. 历史账本里已有的 `plan` / `execDoc` **原样留在原始账本条目里**，但不再读取、不再生效、不再展示。旧数据目录不再自动清理或删除（默认保留，迁移清理另议）。
6. 「改动记录」浮窗保留（数据来自账本 declare / amend 变化，不依赖磁盘文档）。

### B. 面板收成两列

- 左列「目标里程碑详情」（卡标题右侧保留「改动记录」入口）+ 中列「未完结事项」。
- 删除右列「目标和里程碑变更台账」卡。
- 把原右卡的「全部 / 仅主代理 / 仅子代理」筛选与「加载全部」入口挪进「改动记录」浮窗，功能不丢。
- 窄屏仍可塌成一列；README / 测试同步。

### C. 未完结事项

1. 服务端从**完整账本**归约（复用 `notes.js` 现有 `reduceNotes` / `notesFromEntries`，不另写一套）出按 id 去重、取最后状态的 notes 清单，经 state payload 下发；字段名与形状在本契约钉死。
2. 客户端主列 / 任何未完结事项展示**只用这份**，不再扫原始 `state.entries`（修复同一条被 `surfaced` 事件画 31 行、`entries` 截断丢旧 note）。
3. 系统临时目录（`os.tmpdir()` 下）里的验证脚本 `temp-artifact` 不再记成要用户处理的未完结事项：新捕获不创建；历史遗留的此类未结项自动结清留痕或从 open 列表排除，**且不得再挡收尾 / 面板**。

### D. 新增「里程碑更新提醒」（⚠️ 本节部分口径已被 2026-12-19 复核方案取代，见新文档；以下为 2026-12-17 历史原文）

- 注入类名定死为 `milestone-reminder`；默认开启、可在设置关闭。（仍有效）
- 每次判定走现有统一注入出口 `injectWithAudit` 并写 `injections.jsonl`；关掉也写 `injected:false`。（仍有效）
- 仅在目标仍进行中且存在未勾的里程碑 / 验收条目时评估。（仍有效）
- 证据只取助手给用户看的**最终回复文本**；句级明确完成句必须与当前**仍未勾选**的条目有共有**实词**线索（不能只凭「完成 / 测试 / 通过」等泛词命中）；匹配不到不提醒；已勾的不提。（仍有效；命中项现在只决定是否提醒，不再点名）
- 冷却：每会话独立、跨轮累计；距上次提醒至少 **24 个模型步** AND 至少 **4 个 turn**；上次在第 t turn 注入，t+1/t+2/t+3 不注入，最早 t+4；双条件同时满足才可注入；~~被冷却挡下的旧证据直接丢弃、不排队补发~~（**已被 2026-12-19 提醒与双语关键词方案取代，最终口径**：冷却中命中当场丢弃、不落盘待发、无新命中不补发；旧 v2 的「落盘待发保留」版本也已被取代，见 [requirements-reminder-bilingual-20261219.md](./requirements-reminder-bilingual-20261219.md) §2.1）；步数按会话累计模型步序号（不是每轮重置的 step）。（仍有效）
- ~~文案：一句短提醒，只提命中的那一条（必要时最多 2 条）仍未勾的条目，并给出下一步 `goal_milestone(action:"accept")` 与附证据的指引；不列清单、不自动勾选、不阻断。~~（**已被 2026-12-19 复核方案取代**：改为不点名条目的软提醒文案 B，逐字文案与约束见新文档 §1.2；「最多 2 条 / 实词线索点名」退场）
- 独立注入开关类名 / 中文标签、设置页 class 列表镜像（client 里同一份）同步纳入。（仍有效；新增的一次性未过提醒共用同一个开关，设置 hint 改为新文案，见新文档 §2 / §5）

### E. 实现写区固定划分（并发不重叠）

- impl-A implementer-1：服务端移除执行方案 + C 的 state payload / 工具层读侧口径。
- impl-B implementer-2：运行层移除 + D 全部 + C 的 temp-artifact 捕获 / 清理口径。
- impl-C implementer-3：全部界面（两列、改动记录迁移、消费 `state.notes`、设置页开关镜像）+ 构建产物 + README 同步。
- 每个文件唯一归属，见 §3；共享常量 / 接口见 §2.5，只有一套口径。

### F. 测试 / 验证 / 真机验收

- 给定可重跑命令（全量 `node --test test/`、相关定向测试、`node --check`、`node src/client.js` 后 dist 幂等）；每个验收点写成可观察行为。
- 必须覆盖：旧账本兼容、notes 去重及超 200 条仍保留、temp-dir 临时物不出现 / 不挡收尾、提醒正反例、双冷却边界（23 vs 24 步、3 vs 4 turn）、开关关掉仍审计、非 active / 已勾不提醒、~~冷却内丢弃不补发~~（**最终口径恢复为冷却中命中当场丢弃、不落盘待发、无新命中不补发；并保留未过提醒 / 验收员 / 收尾闸 / 自动结清与中英双语口径，见 [requirements-reminder-bilingual-20261219.md](./requirements-reminder-bilingual-20261219.md) §2 / §8**）。
- UI 真机验收在集成 / 队长重载后做（本契约与实现阶段不重载）。

### G. 版本 / 提交 / 发版不在本任务

- 不改 `package.json` 版本、不改 `CHANGELOG.md`、不提交、不推送、不发版、不碰 profile 与主检出。

---

## 2. 精确契约

### 2.1 A —— 整套移除执行方案

#### 2.1.1 契约数据形状（运行时）

改造后运行时 canonical 契约（`ledger.read()` / `buildStatePayload().contract` / 工具输入输出）只含：

```js
{
  objective: string,
  allow: string[],
  deny: string[],
  milestones: ContractMilestone[],   // 真相
  acceptance: AcceptanceItem[]       // 既有 0.4.0 只读派生投影（保留，给旧读侧）
}
```

- `ContractMilestone` 去掉 `workItemId`，为 `{ id, title, trigger, acceptance: ContractAcceptanceEntry[] }`（其余既有字段保持原样）。
- `ContractAcceptanceEntry` 及其判据（`claim/checks/judge/rubric/done/waived/...`）**不动**。
- 运行时契约对象**不得**出现键：`plan`、`planPatch`、`execDoc`、`workItemId`；也不得出现 `plan.*`（`version/status/changelog/scope/workItems/constraints/decisions/openQuestions/risks/background/id`）的读取分支。
- 原始账本条目不可改写：历史 declare / amend 的原始 JSONL 行里已有的 `plan` / `execDoc` / `workItemId` 原样保留在磁盘；只有运行时规范化结果不再带出它们。新写入的 declare / amend / complete 快照不再带 `plan` / `execDoc`；旧契约在 amend 后新快照自动不再携带旧 `plan`。
- 所以以下三处一起改（缺一处旧 plan 就会从读侧或后续 amend 快照继续泄漏）：
  - `src/ledger.js` `normalizeContract()`：返回值删掉 `plan` 键（忽略入参 / 基线里的 `plan`）。
  - `src/rules.js` `migrateAcceptanceToMilestones(contract)`：不得因 `...rest` 把旧 `plan` / `execDoc` 带出来；返回规范契约字段，`plan` / `execDoc` 键不存在。
  - `src/ledger.js` `contractOfEntries()` 仍用 `migrateAcceptanceToMilestones` + 派生 `acceptance` 投影；读旧账本结果无 `plan` / `execDoc`。

#### 2.1.2 工具参数 / 白名单 / 校验（src/tools.js）

- `GOAL_TOOL_PARAMS` 删除 `plan`、`planPatch`、`execDoc` 三个属性；删除 `PLAN_SCHEMA`、`EXEC_DOC_PARAM_DESCRIPTION`、`missingExecDocSections`、`execDocRejectionMessage` 及 `writeExecDoc` / `plan.js` 全部导入。
- `DECLARE_ALLOWED_KEYS` 最终为：
  `['objective', 'allow', 'deny', 'acceptance', 'milestones', 'confirmReplace', 'plainReason']`
- `AMEND_ALLOWED_KEYS` 最终为：
  `['reason', 'objective', 'allow', 'deny', 'acceptance', 'milestones', 'approvedBy', 'appendMilestones', 'confirmReplace', 'plainReason']`
- `MILESTONE_ACTION_KEYS.add` 最终为 `['title', 'acceptance', 'approvedBy']`；`MILESTONE_TOOL_PARAMS` 删除 `workItemId`；`MILESTONES_SCHEMA` 不声明 `workItemId`。
- 传 `plan` / `planPatch` / `execDoc`（任何 action）或给里程碑 / `goal_milestone(action:"add")` 传 `workItemId`，一律按现有「未知字段」规则**明确失败并点名该字段**，账本一个字节不写、不落任何磁盘文档。
- `GOAL_TOOL_DESCRIPTION`、参数 describe、`force` 说明等**模型可见文案**不得再出现 `plan`、`planPatch`、`execDoc`、`执行方案`、`执行文档`、`方案版本`、`workItemId`。`force` 说明改成不提执行文档的既有语义（未结项仍记 carryover 留痕留给下一轮），实现者可在同义范围内改写，但不得承诺写文档。
- 工具输出（JSON 与 output.schema）删除所有方案相关键：`plan`、`planVersion`、`hasPlan`、`planScope`、`recentChanges`、`execDocPath`，以及 milestone 列表项里的 `workItemId`。`goal_lifecycle(action:"status")` 不再返回/声明这些字段；`goal_milestone(action:"list")` 每条里程碑不再返回 `workItemId`。
- 工具回执文案删除所有执行文档 / 方案版本片段：不得出现「目标执行文档已写入」「按方案渲染并写入」「没写进去」「方案版本 N」「plan 与 execDoc 只能给一个」等；`declare` / `amend` / `complete` 不再写任何磁盘文档，不再有写入失败提示。
- `nextStep` 不再读 `plan` / `planProgress`：按既有 `totalCount/doneCount` 口径生成，无非方案分支。`recentChanges` 及其计划 changelog 映射删除。

#### 2.1.3 删除的方案逻辑

- 删除 `normalizePlan` / `planPatchInto` / `renderPlanExecDoc` / `applyPlanVersion` / `classifyContractChange` / `planImpactOf` / `planScopeOf` / `planWorkItemsOf` / `planProgressOf` / `planExecDocMissing*` / `PLAN_STATUSES` / `PLAN_EXEC_DOC_SECTIONS` 的全部调用与导入。
- declare：删除 plan 规范化、plan 互斥、`declarePlanChanged`、`declareHasPlan`、版本 +1、changelog 追加、方案渲染写盘、`execDocWriter` / `execDocPath` / 失败文案。
- amend：删除 `plan` / `planPatch` 处理、`nextPlan`、`planChanged`、WBS / plan.scope 审批判定、plan 版本 +1 / changelog 追加 / `impact`、方案渲染写盘、execDoc 拦截；空修订判定只看现有非 plan 字段（`changed` / `appendMilestones`；若传 plan 等字段会在白名单阶段先被拒）。
- **保留的批准闸口径**：`approvedByClaimed || change.scopeChanged（仅 allow / deny） || acceptanceTouched（验收承诺面 id/claim/checks/judge/rubric 变化）`。删除 `wbsTouched` 与 reasons 里的「方案 scope」。改 allow / deny / 验收仍需宿主记录的批准；只改措辞不需要；`approvedBy` 自己填不算批准。
- complete：删除 `completedContract.plan.status='complete'`、`renderPlanExecDoc` / `writeExecDocument`；`force:true` 的 carryover 账本留痕保留（但不再写执行文档）。
- waive：删除 plan 版本 bump / changelog（如现行 waive 路径有 `planNow` 等）；waive 的既有批准 / 账本留痕不变。
- 任何地方不再调用 `writeExecDoc` / `writeChangelogDoc` / `goalDirPath` 于工具层。

#### 2.1.4 删除的模块

- `git rm`（工作树删除）`src/plan.js`、`src/changelog-store.js`、`src/changelog.js`。
- 删除后 `src/**` 不得有任何 `import ... from './plan.js' | './changelog-store.js' | './changelog.js'`。
- `test/` 中仅测试这些已删模块的文件删除（归属见 §3）。

#### 2.1.5 运行层移除（src/index.js + src/rules.js）

- `src/index.js` 删除以下导出函数及其实现（全仓零引用）：`writePlanHintNote`、`writePlanDriftNote`、`shouldSyncChangelog`、`changelogTextOf`、`changelogFilePathOf`、`syncChangelogDoc`、`runChangelogCleanupOnce`；删除模块级 `changelogCleanupRan`。
- `src/index.js` 删除对 `changelog.js` / `changelog-store.js` / `plan.js` 的导入；删除对 rules 的 `PLAN_HINT_NOTE_PREFIX`、`PLAN_HINT_EXTRACT_SYSTEM`、`PLAN_HINT_TIMEOUT_MS`、`buildPlanHintPrompt`、`parsePlanHint`、`PLAN_HINT_DRIFT_NOTE_PREFIX`、`PLAN_HINT_DRIFT_MAX` 的导入。
- `src/index.js` `tools/result` / 契约工具成功钩子里删除 `shouldSyncChangelog(...)` 与 `void syncChangelogDoc(...)` 整段（仅删除这一路，不碰原生目标 / 快照通知）。
- `src/index.js` `apply()` 启动处删除 `void runChangelogCleanupOnce(PLUGIN_ROOT, {...})` 及节流读数；**不新增任何清理旧 data 目录的替代逻辑**。`runLedgerRetentionOnce`（账本分片 30 天保留）不属于执行方案，原样保留。
- `src/index.js` `agent/turn-stopping` 删除整个「计划 / 进度建议抽取」块（现行约 15389–15479 行）：不调 LLM stream、不构造 workItems、不写 plain-notes、不写 `plan-hint:` / `plan-drift:`。承诺捕获、自动检查、临时物清账等其余块保留。
- `src/rules.js` 删除以下导出及实现：`PLAN_HINT_TIMEOUT_MS`、`PLAN_HINT_NOTE_PREFIX`、`PLAN_HINT_EXTRACT_SYSTEM`、`PLAN_HINT_DRIFT_NOTE_PREFIX`、`PLAN_HINT_DRIFT_MAX`、`buildPlanHintPrompt`、`resolvePlanDriftTitle`、`parsePlanHint`。
- `src/rules.js` `buildSessionStatusLine`：删除 `planVersion` 入参处理与「方案 vN」片段；输出仍为 `目标：… ｜ 进度 done/total ｜ 未结 note N 条 ｜ 下一步：…`（有则输出，仍 ≤ `SESSION_STATUS_LINE_MAX`）。
- `src/index.js` 状态行调用处不再传 `planVersion`；不再读取 `statusContract.plan.version`。
- `src/index.js` 审批闸 `goal_change` 相关（如 `goalChangeTargetsOf` 等）不得再以 `plan` / `plan.scope` / `plan.workItems` / `execDoc` 作放行或目标依据；删除仅服务 execDoc 的 `planGiven` / `baselinePlan` 分支。
- `src/rules.js` 契约里程碑规范化：`normalizeContractMilestone` / `normalizeContractMilestones` 的白名单删除 `workItemId`（写侧传它 = 未知字段拒绝）；`tolerantContractMilestone`、`migrateAcceptanceToMilestones`、`emptyContract` 等产物不再带 `workItemId`；旧账本读取时含 `workItemId` 走容错忽略，不抛错、不回显。
- 旧 `plain-notes.json` 里历史 `plan-hint:*` / `plan-drift:*` 键**不删文件、不清洗**，但不再读取、不再注入、不再展示。`plain-notes` 的旧人话附注通用通道（若其它功能仍在用）不在本契约移除范围。

#### 2.1.6 状态路由 / state payload（src/state-route.js）

- 删除 `import { EXEC_DOC_FILE_NAME, goalDirPath, readExecDoc } from './changelog-store.js'`。
- 删除 `execDoc` 输入参数、`normalizeExecDocPayload`、`buildExecDocPayload`、`EXEC_DOC_MAX_BYTES` / 截断提示等只为执行文档存在的代码；`buildStatePayload()` 返回值与出入参不再有 `execDoc` 键（`'execDoc' in payload === false`）。调用处删除 `pluginRoot` 仅为此用途的传参（若 `pluginRoot` 另有别用则保留其余）。
- 不读 `exec-doc.md` / `changelog.md`；不因旧文件缺失报错。

#### 2.1.7 界面移除（src/client.js + dist/client.js）

- 顶栏删除「执行方案」按钮：不再有 `data-role="panel-plan-btn"`、`PANEL_PLAN_BUTTON_LABEL`、「打开执行方案」文案；顶栏保留目标一句话、状态、进度、已结案提示、`设置` 按钮（`panel-dashboard-settings`）。
- 删除 `v5Plan*` 变量、`v5PlanBody`、`v5PlanModal`、`execDocInfo` / `execDocExists` / `execDocContent` / `execDocPath` 及全部方案渲染 / 执行文档展示（`goal-page-plan`、`panel-plan-plan`、`panel-plan-empty`、`panel-plan-version`、`panel-plan-objective/background/workitems/scope-in/scope-out/constraints/decisions/changelog`、`panel-plan-notes(-empty/note)`、`panel-plan-next`、`panel-plan-execdoc` 全部消失）。
- `docOverlay` 状态合法值只剩 `'' | 'changes' | 'recall'`：删除 `'plan'` / `'execdoc'` / `'changelog'` 旧分支与映射；`panelOverlay` 只渲染改动记录 / 召回记录两个 `role="dialog"`。
- 删除常量导出 `PANEL_PLAN_BUTTON_LABEL`、`PANEL_CHANGE_LEDGER_CARD_TITLE`；保留 `PANEL_CHANGES_MODAL_TITLE = '改动记录'`、`PANEL_RECALL_MODAL_TITLE`、`DASHBOARD_PENDING_TITLE = '未完结事项'`。
- 相关注释 / README 同步成两列，不再教已删入口。

### 2.2 B —— 面板收成两列 + 改动记录迁移

#### 2.2.1 仪表盘（src/client.js）

- `data-role="panel-dashboard-cols"` 的容器保持 CSS `display: grid; gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))'`（窄屏自动塌一列，不引入 JS 量宽 / 不加新定位）。
- 子列**恰好两个**：
  1. `data-role="panel-col-next"`，标题 `panel-col-next-title` 文案 `目标里程碑详情`；标题行右侧保留 `panel-changes-btn`（`aria-label="打开改动记录"`，按钮文案 `改动记录`），点击 `setDocOverlay(docOverlay === 'changes' ? null : 'changes')`；内含 `contractCard`、拒绝诊断、`panel-next-empty` 等既有内容不动。
  2. `data-role="panel-col-debts"`，标题 `panel-col-debts-title` 文案 `未完结事项`；标题行右侧保留 `panel-recall-btn`（召回记录浮窗入口，行为不变）；内含欠账 / 待定 / note / 异常提醒 / 偏差单等既有内容不动（note 数据源见 §2.3）。
- 删除整个第三列 `data-role="panel-col-recent"`（含 `panel-col-recent-title`、`panel-recent-empty`、`panel-recent-scroll`、`panel-recent-item`）。仪表盘不再渲染 `ledger-filter-chips`、`ledger-truncation*`、`ledger-load-all`。
- 保留 `LEDGER_FILTERS`（`[{id:'all',label:'全部'},{id:'root',label:'仅主代理'},{id:'member',label:'仅子代理'}]`）、`DEFAULT_LEDGER_FILTER`、`filterLedgerRows`、`formatLedgerTruncationNotice`、`loadAllEntries()`（`entryLimit: 0` 请求）、`readCachedGoalStateIsFull`、`ledgerIsAtHardLimit` 逻辑；它们仍用于改动记录浮窗。

#### 2.2.2 「改动记录」浮窗

- 由 `panel-changes-btn` 打开：`panelOverlay({open: docOverlay==='changes', title:'改动记录', overlay:'changes', pageRole:'goal-page-changes', ...})`；关闭 / 遮罩点击行为不变。
- 内容 `v5ChangesBody`（`data-role="goal-page-changes"`）顶部按顺序包含：
  1. 筛选组：`data-role="ledger-filter-chips"`、`role="group"`、`aria-label="台账筛选"`，遍历 `LEDGER_FILTERS` 生成按钮 `data-role="ledger-filter-all|ledger-filter-root|ledger-filter-member"`，文案 `全部 / 仅主代理 / 仅子代理`；`aria-pressed` + 选中态样式保留；`onClick` 调 `setLedgerFilter(one.id)`；只改显示不重新取数。
  2. 裁剪提示块（仅 `ledgerTruncationNotice !== ''` 时渲染）：`data-role="ledger-truncation"` 内含 `ledger-truncation-text`（文案同现有 `formatLedgerTruncationNotice`）与——当 `ledgerIsAtHardLimit !== true`——按钮 `data-role="ledger-load-all"` 文案 `加载全部`、点击 `loadAllEntries()`。已在硬上限时不显示按钮（保留现有诚实口径）。
  3. 变更列表 `data-role="panel-changes-body"`：空则 `panel-changes-empty`「还没有变更记录」；否则 `v5Changes`（即经 `filterLedgerRows(timeline, ledgerFilter)` 的 `visibleRows`）逐条 `panel-change-item`，字段 `timeShort / revisionLabel / sourceLabel / why|reason / what` 渲染不变。
- 浮窗内容随 `ledgerFilter` 变化实时过滤；`ledger-load-all` 仍发 `{sessionId, entryLimit:0}` 并刷新缓存（`client-fetch-dedupe` 既有契约不变）。
- 召回记录浮窗 `panel-recall-btn` / `data-overlay="recall"` 原样保留。全仓不再存在 `data-overlay="plan"` 或 `goal-page-plan` 节点。

#### 2.2.3 文档同步

- `README.md` / `README.en.md` 更新：不再宣称执行方案 / 执行文档 / 漂移提示 / 调整记录落盘；写明面板两列（目标里程碑详情 + 未完结事项）、改动记录浮窗含筛选与「加载全部」、未完结事项以服务端归约为准、系统临时目录验证脚本不算待办、~~里程碑更新提醒（默认开启，24 步 + 4 turn 双冷却，可在设置关闭，关掉仍审计但不注入）~~（⚠️ **里程碑提醒与验收员口径已被 2026-12-19 复核方案取代**：README 需写明软提醒文案 B 不点名、冷却中命中当场丢弃不落盘待发且无新命中不补发、一次性未过提醒共用开关、验收员 2048 / 截断识别 / 加额重试 / 未评审≠被拒可原样重交、收尾闸覆盖无子验收里程碑与通过后自动结清过期欠账，见新文档 §1–§8）。两文语言不同、事实一致；不改版本号 / 不写发版记录。

### 2.3 C —— 未完结事项服务端归约 + 系统临时目录口径

#### 2.3.1 复用 notes.js 精确导出（impl-B 负责新增）

在 `src/notes.js` 顶部引入 Node 内置 `node:os`、`node:path`（仍是叶子模块，不 import 任何仓内文件），新增并导出：

```js
/** 系统临时目录里的验证脚本临时物：自动结清时写进账本的理由（固定文案）。 */
export const TEMP_DIR_ARTIFACT_CLEAR_REASON =
  '系统临时目录里的验证脚本不是待办，自动结清留痕';

/**
 * 这个路径是否在系统临时目录「里面」。
 * - target 必须是非空字符串、且是绝对路径（相对路径一律 false，不按 cwd 猜）。
 * - tmpDir 默认 os.tmpdir()；两边先 path.resolve 再 path.relative。
 * - 严格在目录下：target === tmpDir → false；rel 为 '' 或以 '..' 开头或 path.isAbsolute(rel) → false。
 * - Windows 路径大小写差异按 path.relative 的结果判断；不抛错，坏输入返回 false。
 */
export function isUnderSystemTempDir(target, { tmpDir = os.tmpdir() } = {}) // -> boolean

/**
 * 这条 note 是不是「系统临时目录里的临时物」：
 *   note.source === 'temp-artifact'
 *   AND cue.paths 里至少有一条非空路径
 *   AND 所有非空路径都满足 isUnderSystemTempDir(path)。
 * 非对象 / 坏形状一律 false，不抛错。
 */
export function isSystemTempArtifactNote(note, { tmpDir = os.tmpdir() } = {}) // -> boolean

/**
 * 「还需要用户处理的未结事项」：
 *   filterOpenNotes(notes).filter((note) => !isSystemTempArtifactNote(note, options))
 * 保留既有顺序；不改入参；非数组按 [] 处理。
 */
export function actionableOpenNotes(notes, { tmpDir = os.tmpdir() } = {}) // -> any[]
```

口径边界：

- 只针对 `source === 'temp-artifact'`；用户明确让记的 `user-request` / `model-promise` / `assumption` 即使路径在临时目录也**不排除**。
- `temp-doc`（工作区 `docs/` 下临时文档）路径不在 `os.tmpdir()` 下，**不在此排除范围**，照旧记 temp-artifact 待办。
- 若 `cue.paths` 同时含系统临时目录与工作区路径，不属于「系统临时目录临时物」（不排除）。
- 判断基于 `os.tmpdir()` 真实值，不写死 `/tmp`；测试可注入 `tmpDir`。

#### 2.3.2 新捕获不创建（src/index.js）

- `agent/turn-stopping` 自动检查的 `if (isTempArtifactCandidate(candidate))` 分支：先判候选路径（`candidate.evidence`，即 `checkTempLeftover` / `checkTempDoc` 给的路径）是否 `isUnderSystemTempDir(String(candidate.evidence ?? '').trim())`；是则**直接 `continue`**：不调用 `captureNote`、不写 note / 欠账 / 任何账本条目、不写日志噪音（可 debug），不影响其它候选。
- `captureNote()` 本身加同一道防线：当 `source === 'temp-artifact'` 且构造的 cue.paths 所有非空路径都在系统临时目录下时，不写账本，返回 `{ ok: true, skipped: true }`（无 `noteId`；不抛错）。其余来源 / 非系统临时目录路径行为不变。
- `isTempArtifactCandidate` 仍识别 `check === 'temp-leftover' || check === 'temp-doc'`，不删这个判定。

#### 2.3.3 历史遗留：自动结清留痕 + 读侧立即排除

- **读侧立即排除（即使还没结清）**：任何「未结清单 / 未结数 / 收尾闸 / 面板」都不得把 `isSystemTempArtifactNote` 为真的 note 当成要用户处理的 open 项：
  - `src/tools.js` `createNoteService().open(sessionId)` 返回 `actionableOpenNotes(filterOpenNotes(await list(sessionId)))`（即所有调用 `notes.open()` 的收尾闸、`notesOpen` 计数、状态输出自动排除）。
  - `goal_note(action:"list")`：`wanted === 'open'` 只列可处理未结项；`wanted === 'all'` / `'done'` 等仍可看到已结清留痕（`done`），未结的此类项不出现在 open / actionable 视图；`openCount` 与 message 里的「未结 N 条」按可处理未结项计。
  - `goal_lifecycle(action:"status")`、`goal_milestone(action:"list")` 的 `notesOpen` / notes 相关读侧凡统计未结项都排除此类（已结清的 done 历史不挡）。
  - `src/state-route.js` `state.notes` 用 `actionableOpenNotes(...)` 归约（见 §2.3.4）。
  - `src/tools.js` 的收尾闸 `pendingNotes = realNotes(await notes.open(goalId))` 由此天然排除；此类历史遗留**未结也不得挡 complete**，不需要 force。
- **自动结清留痕（src/index.js）**：`agent/turn-stopping` 既有 `tempFileNotesToClear(await notes.list(sessionId))` 清账循环旁，追加扫描 `notes.list(sessionId)` 中所有 `isSystemTempArtifactNote(note)` 且 `status === 'open'` 的条目；逐条调用
  `notes.settle({ sessionId, id: note.id, status: 'done', reason: TEMP_DIR_ARTIFACT_CLEAR_REASON })`。
  成功追加一条 `kind:'note'`, `note.event:'settle'`, `status:'done'`, `reason` 为上述固定文案的账本事件（append-only，保留原 add 历史）；不删原数据、不改写旧行。失败只 debug，不阻断回合。已结清的不重复 settle。清理不依赖文件是否还存在（即使临时验证脚本仍在磁盘也结清，因为它不是待办）。
- 旧账本里的此类未结项在下次 turn 结束前即使未 settle，也因读侧排除而**不进面板、不计数、不挡收尾**；settle 后账本可查结清留痕。

#### 2.3.4 `state.notes` 精确形状与归约（src/state-route.js）

- 在 `buildStatePayload()` 中用**完整账本**归约：`allEntries` 是裁剪前的全量条目（`entries` 参数，不是 `visibleEntries`）；`debts` 是传入的完整归约欠账（用于旧欠账兼容投影）。
- 归约唯一实现：
  ```js
  const reducedNotes = notesFromEntries(allEntries, Array.isArray(debts) ? debts : []);
  const openNotes = actionableOpenNotes(reducedNotes);
  ```
  不新写归约循环；`notesFromEntries` 已做按 id 去重、最后事件说了算、旧欠账投影。
- 返回对象新增字段 `notes`（始终是数组，永不为 `undefined` / `null`），**只含可处理的 open 项**，顺序沿用 `notesFromEntries` 的 `createdAt` 升序（同时间保持原顺序）。每项顶层键**固定为以下 8 个**，不多不少：

  ```ts
  {
    id: string,              // String(note.id ?? '')
    text: string,            // String(note.text ?? '')
    status: 'open',          // 恒为 'open'（已结 / 已作废 / 被排除的不在这份里）
    source: string,          // String(note.source ?? '')
    cue: {                   // 规整后的线索对象（缺省空值）
      milestone: string,
      paths: string[],
      keywords: string[],
      at: string
    },
    surfacedCount: number,   // Array.isArray(note.surfaced) ? note.surfaced.length : 0
    createdAt: number,       // Number(note.createdAt) || 0
    legacy: boolean          // note.legacy === true
  }
  ```

  （说明：顶层键为 `id/text/status/source/cue/surfacedCount/createdAt/legacy` 共 8 个；`cue` 内部 4 键 `milestone/paths/keywords/at`。实现与测试按这 8 个顶层键断言。）
- `state.notes` 必须由 `allEntries` 计算：即使 `entriesTruncated === true`、`entries` 只剩最近 200 条，开头的老 open note 仍出现在 `state.notes`。
- `state.entries` / `plainNotes` / 其它既有字段保持不变；`state.notes` 是新增字段（不改旧字段语义）。`projection.js` 的 wire payload 透传 `buildStatePayload` 结果即自动带上 `notes`。

#### 2.3.5 客户端展示（src/client.js）

- 删除从 `state.entries` 扫 `kind === 'note'` 构造 `v5NoteRows` 的整段；改为只读 `state.notes`：
  ```js
  const stateNoteRows = (Array.isArray(state?.notes) ? state.notes : []).map((note) => ({...}));
  ```
  不再 `filter(status==='open')` 二次判状态（服务端已只给 open）；不做 `entries` 回退扫描（老服务端没带 `state.notes` ⇒ 视为空数组，零行）。
- 线索人话格式沿用现状：`cue.keywords` → `cue.milestone` → `cue.paths` → `cue.at` 用 `、` 连接；空则「（未记线索）」。
- `panel-col-debts` 中 note 行沿用现有 DOM：`panel-note-item`（`data-kind="note"`）、标签 `备忘 · 未结`、正文 `${id ? '['+id+'] ' : ''}${text}`、`panel-note-cue` 文案 `线索：…${surfacedCount>0 ? ' · 已召回 N 次' : ' · 还没召回过'}`、`source` 非空才渲染 `panel-note-source`「来源：…」。一行对应 `state.notes` 一笔（同 id 的 31 个 surfaced 事件只来 1 个对象、`surfacedCount:31`，界面只 1 行）。
- `v5Notes` 这个由 entries 扫出的变量彻底删除；全仓 `src/client.js` 不再出现按 `kind === 'note'` 从 `state.entries` 取未完结事项的代码；任何「未完结事项」展示只用 `state.notes`。
- 空态判据继续把 `stateNoteRows.length === 0` 计入总空态（与欠账 / 异常组一起）。

### 2.4 D —— 里程碑更新提醒（`milestone-reminder`）

> ⚠️ **已被 2026-12-19 复核方案取代**：本小节（§2.4.1–§2.4.7）的旧文案、旧排序 / 截断、旧丢弃语义、旧状态 v1 与旧 hint 已全部退场；唯一权威新口径见 [requirements-milestone-reminder-acceptance-20261219.md](./requirements-milestone-reminder-acceptance-20261219.md) §1 / §2 / §5。以下旧文本仅作 2026-12-17 历史留档，不得作为实现或验收依据（双冷却 24 步 AND 4 turn 的阈值本身与「仅在 active 且有未勾项时评估」等未冲突部分仍有效）。

#### 2.4.1 新增纯模块 `src/milestone-reminder.js`（impl-B）

> ⚠️ **以下常量 / 签名是 2026-12-17 旧口径，已被 2026-12-19 复核方案取代**（见新文档 §1）：`MILESTONE_REMINDER_MAX_ITEMS`、`MILESTONE_REMINDER_TITLE_MAX` 已删除；`MILESTONE_REMINDER_STATE_VERSION` 已升为 2；`matchPendingMilestones` 不排序、不截断、不返回 `score`；`milestoneReminderText(matches)` 返回逐字文案 B；`normalizeMilestoneReminderState` 新增 `pendingFailedReminder / acceptanceFailedWatermark` 并兼容 v1（⚠️ **已被 2026-12-19 提醒与双语关键词方案最终口径取代**：状态 v2 彻底没有 `pendingReminder`，旧数据带该字段读入即忽略丢弃；冷却中命中当场丢弃、不落盘待发、无新命中不补发，见 [requirements-reminder-bilingual-20261219.md](./requirements-reminder-bilingual-20261219.md) §2）。旧文本保留仅作历史对照。

纯函数模块：确定性、零 IO、不改入参、坏输入不抛错（返回空结果 / false）。可 import `./rules.js` 的线索纯函数与停用词表（`CUE_TOPIC_WORDS` / `topicWordsOf` / `latinWordsOf` / `stripCueStopWords`）与 `./ledger.js` 的归约纯函数（`reduceAcceptanceState`、`reduceGoalState`、`completionRequestOf`、`waitingHumanOf`），不 import `index.js`；不引入环（rules.js 不 import 本模块）。导出签名与常量全部定死：

```js
export const MILESTONE_REMINDER_CLASS = 'milestone-reminder';
export const MILESTONE_REMINDER_MIN_STEPS = 24;          // 冷却：至少 24 个模型步
export const MILESTONE_REMINDER_MIN_TURNS = 4;           // 冷却：至少 4 个 turn
export const MILESTONE_REMINDER_MAX_ITEMS = 2;           // ⚠️ 已被 2026-12-19 复核取代：已删除
export const MILESTONE_REMINDER_TITLE_MAX = 40;          // ⚠️ 已被 2026-12-19 复核取代：已删除
export const MILESTONE_REMINDER_STATE_FILE = 'milestone-reminder.json';
export const MILESTONE_REMINDER_STATE_VERSION = 1;       // ⚠️ 已被取代：现为 2（新增待发 / 未过提醒 / 水位）
export const MILESTONE_REMINDER_HEADLINE = '【里程碑更新提醒】';

/** 句级「明确完成句」的正向完成表达（子串命中，按此表唯一口径；不得只靠再加泛词放宽）。 */
export const MILESTONE_COMPLETION_MARKERS = Object.freeze([
  '已完成', '做完了', '完成了', '已交付', '交付完成',
  '已修复', '修复完成', '修好了', '已改完', '改完了',
  '已实现', '实现完成', '已通过', '验证通过', '审查通过', '测试通过',
  '全绿', '已合并', '合并完成', '已发布', '发布完成', '发版成功',
  '已上线', '上线成功',
]);

/**
 * 一句话里出现这些词即视为否定 / 失败 / 待办 / 计划 / 将来 / 不确定语境 ⇒ 整句不作为完成证据。
 * 判定是「子串出现即排除」（保守：宁可少提醒）。实现按此数组替入常量，不另写第二套近义词。
 */
export const MILESTONE_SENTENCE_EXCLUDE_WORDS = Object.freeze([
  '尚未', '还未', '还没', '未完成', '没完成', '未通过', '没通过', '不通过',
  '未修复', '没修复', '未实现', '没实现', '未交付', '没交付', '未合并', '没合并',
  '失败', '报错', '红了', '不行', '不对', '不算', '不能', '无法', '没有', '没能', '未能',
  '并非', '不是', '待办', '待做', '待完成', '待修复', '待验证', '待交付', '待确认',
  '还需', '仍需', '还要', '需要继续', '接下来', '下一步', '后续', '稍后', '回头',
  '计划', '打算', '预计', '即将', '将要', '准备', '争取', '希望', '目标是',
]);

/**
 * 问句判据（任一命中即不是完成句）：句末 '?'/'？'；或含以下问句词。
 * 由 extractCompletionSentences 内部固定为常量，不允许测试/调用方关闭。
 */
// ['?', '？', '吗', '嘛', '是否', '能否', '可否', '是不是', '有没有', '为什么',
//  '怎么', '如何', '何时', '几时', '哪些', '哪个', '哪条', '哪一项', '哪项', '谁能', '会不会', '能不能', '可不可以']

/** 泛词黑名单：只凭这些词重合不算「共有实词线索」。同时用于从线索里剔除。 */
export const MILESTONE_GENERIC_CLUES = Object.freeze([
  '完成', '已完成', '做完', '做了', '测试', '通过', '已通过', '验证', '审查', '检查',
  '修复', '修好', '实现', '合并', '发布', '上线', '交付', '全绿', '成功', '发版',
  '绿灯', '正常', '没问题', '确认', '已经', '全部', '所有', '可以', 'ok', 'pass',
  'passed', 'done', 'green', 'test', 'tests', 'passing',
]);

/** 切句并筛出「明确完成句」：返回按原文顺序的句子数组（保留句末标点；空 / 非字符串 → []）。 */
export function extractCompletionSentences(replyText) // -> string[]

/** 句子 / 标题 → 共有实词线索数组（去重、保持首次出现顺序；算法见 §2.4.3）。 */
export function contentCluesOf(text) // -> string[]

/**
 * 从契约 + 账本归约出当前仍未勾的里程碑 / 验收条目（待提醒目标）。
 * @returns {Array<{key:string, kind:'milestone'|'acceptance', milestoneId:string, acceptanceId:string, title:string}>}
 */
export function collectPendingMilestoneItems(contract, entries) // -> pending[]

/** 目标仍进行中且存在未勾项才可评估：见 §2.4.2 判据。 */
export function isMilestoneReminderEligible(contract, entries) // -> boolean

/**
 * ⚠️ 以下为已被 2026-12-19 复核方案取代的旧签名：现按 pending 原顺序返回全部命中项，
 * 不按 score 排序、不截断、不返回 score（见新文档 §1.1）。
 * 句级匹配：对每个明确完成句与每个 pending 条目做共有实词线索匹配。
 * 返回命中条目（每项附 sentence / sharedClues / score），按 score 降序、最长共有线索码点数降序、
 * pending 原顺序升序排序，最多截取 MILESTONE_REMINDER_MAX_ITEMS 条；无命中 → []。
 * @returns {Array<{key,kind,milestoneId,acceptanceId,title,sentence,sharedClues:string[],score:number}>}
 */
export function matchPendingMilestones({ replyText, pending } = {}) // -> matches[]

/**
 * 双冷却判定。lastInjectedStep <= 0 或 lastInjectedTurn <= 0 ⇒ 从未注入过 ⇒ false（不冷却）。
 * 否则：当前未冷却 ⇔ (currentStep - lastInjectedStep >= 24) AND (currentTurn - lastInjectedTurn >= 4)。
 * 返回 true = 仍在冷却 / 应挡下。
 */
export function milestoneReminderCoolingDown({ currentStep, currentTurn, lastInjectedStep, lastInjectedTurn } = {}) // -> boolean

/** ⚠️ 已被 2026-12-19 复核方案取代：现返回逐字软提醒文案 B，不取名、不截断（见新文档 §1.2）。生成注入文案（§2.4.6 逐字模板）；matches 为空 → ''。只取排序后的前 2 条。 */
export function milestoneReminderText(matches) // -> string

/** ⚠️ 已被 2026-12-19 提醒与双语关键词方案最终口径取代：现为 v2，字段为 pendingFailedReminder / acceptanceFailedWatermark，彻底没有 pendingReminder（旧数据带该字段读入即丢弃），旧 v1 可读（见 requirements-reminder-bilingual-20261219.md §2.2）。规整落盘状态（坏形状回落 {version:2, sessions:{}}；只保留白名单键与非负有限数值）。 */
export function normalizeMilestoneReminderState(raw) // -> {version:1, sessions: Record<string,{stepSeq,lastInjectedStep,lastInjectedTurn,lastInjectedAt}>}
```

#### 2.4.2 触发资格（仅 active 且存在未勾项）

`isMilestoneReminderEligible(contract, entries)` 当且仅当全部成立返回 `true`：

1. `contract` 是对象且契约有可读的里程碑 / 验收（`collectPendingMilestoneItems(contract, entries).length > 0`；无契约 / 无未勾项 → false）。
2. `reduceGoalState(entries)`：`state === 'active'` 且 `started === true`（`paused` / `complete` 等非 active 一律 false；没声明过目标 false）。
3. `completionRequestOf(entries).pending !== true`（「等你确认完成」的待确认态不算可提醒）。
4. `waitingHumanOf(entries).waiting !== true`（等你拍板的挂起态不算可提醒）。

`collectPendingMilestoneItems(contract, entries)` 口径（不另造 done 判定，复用 `contractMilestones(contract)` 与 `reduceAcceptanceState(entries, contract)`）：

- `owners = contractMilestones(contract)`（老契约由既有迁移逻辑得到新形状）。
- `state = reduceAcceptanceState(Array.isArray(entries) ? entries : [], contract)`；`state.items[index]` 对应 `owners[index]`。
- 对每个 owner（`milestoneId = String(owner.id ?? '') || 'm' + (index+1)`）：
  - `stateItem?.closed === true` ⇒ 整条跳过（已结案不算待办）。
  - owner 有验收条目（`owner.acceptance.length > 0`）：遍历条目 j，`leaf = stateItem?.milestones?.[j]`；`done = leaf?.checked === true`；`waived = entry.waived === true`；仅 `done !== true && waived !== true` 的条目成为一个 pending：
    `{ key: milestoneId + '/' + acceptanceId, kind: 'acceptance', milestoneId, acceptanceId: String(entry.id ?? '') || 'a'+(j+1), title: String(entry.claim ?? entry.title ?? '').trim() }`。
  - owner 没有验收条目：仅 `stateItem?.checked !== true` 时成为 pending：
    `{ key: milestoneId, kind: 'milestone', milestoneId, acceptanceId: '', title: String(owner.title ?? '').trim() }`。
- 已勾（`checked === true`）、已豁免（`waived === true`）、已结案的不进 pending；不返回任何已完成项。

#### 2.4.3 证据来源与句子 / 线索匹配

**证据来源（只看最终回复文本）**：

- 在 `src/index.js` 的 `session/event` 监听器里（现有 `assistant/message` 分支），为每个会话维护 `milestoneFinalReply`：只在 `bodyText = assistantReplyBodyText(event.data)` 非空时更新（该函数已只取用户可见正文 `text` 块，天然不含 `reasoning` / 工具调用 / 工具输出）。
- 记录 `{ turn: Number.isFinite(Number(event.data?.turn)) ? Number(event.data.turn) : 0, step: Number.isFinite(Number(event.data?.step)) ? Number(event.data.step) : 0, texts: string[] }`（按会话 key）。同一会话同一 `turn` 且同一 `step` → `texts.push(bodyText)`；`turn` 或 `step` 变化 → 替换为新记录（只保留最新一步的正文）。非 `assistant/message` 事件不更新。
- 在 `agent/turn-stopping` 主处理器（必须 await、不能放进 fire-and-forget IIFE）读取并 `delete` 本会话记录；没有记录 ⇒ 视为本轮无最终回复证据、不评估、清掉本会话待注入候选。最终回复文本 = `texts.join('\n')` 经既有 `stripInjectedRegions(...).text` 去掉注入区域后的结果；不再从 `reasoning` / `planSourceText` / 工具输出 / 持久化日志兜底取证据。
- `extractCompletionSentences(replyText)` 切句：按中文 / 英文句末标点 `。！？!?；;` 与换行 `\r?\n` 切分，句末标点保留在所属句子里（问句判据要靠它）；每句 `trim()` 后非空才保留。逐句保留当且仅当：
  1. 含 `MILESTONE_COMPLETION_MARKERS` 至少一个子串；
  2. 不含问句判据：句末（trim 后最后一个字符）为 `?` 或 `？`，或包含问句词表中的任一词（`吗/嘛/是否/能否/可否/是不是/有没有/为什么/怎么/如何/何时/几时/哪些/哪个/哪条/哪一项/哪项/谁能/会不会/能不能/可不可以`）→ 排除；
  3. 不含 `MILESTONE_SENTENCE_EXCLUDE_WORDS` 任一词（否定 / 失败 / 待办 / 计划 / 将来 / 不确定）→ 命中则排除。
- 返回的句子保留原文（不裁剪），用于内部匹配。

**共有实词线索算法 `contentCluesOf(text)`**（唯一一套，必须复用仓内停用词 / 话题词 / 拉丁词提取）：

1. `source = String(text ?? '')`；空 → `[]`。
2. `stripped0 = stripCueStopWords(source)`（仓内既有时间词 / 虚词表 `CUE_STOP_WORDS`）。
3. 从 `stripped0` 中把 `MILESTONE_GENERIC_CLUES` 的每个词（英文不区分大小写）替换为空格（抹掉泛词后再取线索），得 `body`。
4. 收集候选并去重（保持首次出现顺序）：
   - **话题词**：`topicWordsOf(stripped0)` 中不在 `MILESTONE_GENERIC_CLUES`（小写比较）的词（仓内 `CUE_TOPIC_WORDS`）。
   - **拉丁 / 数字标识符**：`latinWordsOf(source)` 小写化后、长度 ≥ 2、不在 `MILESTONE_GENERIC_CLUES` 的词。
   - **中文二元线索**：对 `body` 中每一段连续汉字（`[\u4e00-\u9fff]`，长度 ≥ 2）取全部相邻 2 字滑窗；丢弃包含任一虚字（`CJK_FUNCTION_CHARS = '的了着过和与及或把被就让给向对从于为而之其这那哪吗呢吧啊也都很还再又已未没不'`）的 2 字串；丢弃在 `MILESTONE_GENERIC_CLUES` 里的；其余保留。
5. 仅保留码点长度 ≥ 2 的线索；返回去重数组。不做同义词扩展、不调模型、不分词库。

**匹配判据与阈值**：

- 对每个明确完成句 `sentence` 求 `S = new Set(contentCluesOf(sentence))`；对每个 pending 条目 `item` 求 `T = new Set(contentCluesOf(item.title))`；`shared = [...S].filter((x) => T.has(x))`。
- **命中 ⇔ `shared.length >= 1`**，且因 `MILESTONE_GENERIC_CLUES` 已在两端剔除，任一共享线索都不是「完成 / 测试 / 通过 / 验证 / 修复 / 实现 / 合并 / 发布 / 上线 / 交付 / 全绿 / 成功 / 已通过」等泛词；每个线索长度 ≥ 2。
- 每条命中取`该句`生成候选，同一 pending 条目被多句命中时只保留**得分最高**的一条（`score = shared.length`；同分取更长的最长共享线索、再取更靠前的句子）。（仍有效：单条命中内部仍取最佳句子）
- ⚠️ **已被 2026-12-19 复核方案取代**：~~`matchPendingMilestones` 结果排序：`score` 降序 → `sharedClues` 中最长线索码点数降序 → pending 原顺序升序；截取前 `MILESTONE_REMINDER_MAX_ITEMS = 2` 条。~~ 现改为**按 pending 原顺序返回全部命中项，不按分数排序、不截断、不返回 `score`**；命中项只决定「要不要提醒」（不落盘、不进审计理由；审计理由列的是当时全部未勾项的 key），不再点名条目（见新文档 §1.1 / §1.2）。空 `replyText` / 空 `pending` → `[]`（仍有效）。
- 首条命中对象形状：`{key, kind, milestoneId, acceptanceId, title, sentence, sharedClues}`（`sharedClues` 去重字符串数组；不再含 `score`）。

**正例（必须命中）**：

| pending 条目 title | 最终回复句（明确完成句） | 共享实词线索示例 |
| --- | --- | --- |
| `里程碑更新提醒接入统一注入出口` | `已完成：里程碑更新提醒已经接入统一注入出口。` | `提醒`、`注入`、`出口` 等 ≥1 |
| `面板收成两列` | `面板已经收成两列，已完成。` | `面板`、`收成`、`两列` 等 ≥1 |
| `修复 dist/client.js 构建产物不同步` | `dist/client.js 的构建产物不同步问题已修复。` | `dist/client.js`、`构建`、`产物`、`同步` 等 ≥1（拉丁标识符大小写归一） |
| `里程碑更新提醒`（验收条目 claim） | `里程碑更新提醒已实现。` | `提醒` 等（`已实现` 是完成标记不作线索） |

**反例（必须不提醒）**：

| 场景 | 输入 | 期望 |
| --- | --- | --- |
| 只有泛词 / 完成表达 | pending `运行 node --test test/ 全绿`；回复 `测试已全绿。` | `[]`（测试 / 全绿 / 通过类均被剔除；`node` / `test` 在回复中不出现，`全绿` 被剔除） |
| 只有完成句无共有实词 | pending `面板收成两列`；回复 `已完成。` / `都做完了。` | `[]` |
| 问句 | 回复 `已完成：面板收成两列？` / `面板收成两列完成了吗？` | 排除该句；`[]` |
| 否定 / 失败 | 回复 `还没有完成：面板收成两列。` / `面板收成两列的验证未通过。` | 排除；`[]` |
| 计划 / 待办 / 将来 | 回复 `接下来完成面板收成两列。` / `已经修好了接口，还要继续补面板收成两列。` | 排除；`[]` |
| 已完成 / 已豁免条目 | 契约有 `面板收成两列` 但账本已 accept（`checked:true`）或 `waived:true` | 该条不在 `pending`，`[]`；不提醒已勾项 |
| 已勾项与未勾项并存 | 已勾 `面板收成两列`，未勾 `里程碑更新提醒接入统一注入出口`；回复只提面板 | 不提醒（命中的已勾项被过滤，未勾项无线索） |
| 非进行中目标 | 账本 `pause` / `complete` / `completion-requested` 待确认 / `waiting-human` 暂停 | `isMilestoneReminderEligible === false`，不评估不注入 |
| 无 pending | 所有里程碑 / 验收已勾或已豁免 | `collectPendingMilestoneItems` 空，不评估不注入 |

#### 2.4.4 双冷却（每会话独立、跨轮累计、持久化）

> ⚠️ **已被 2026-12-19 提醒与双语关键词方案最终口径取代**（见 [requirements-reminder-bilingual-20261219.md](./requirements-reminder-bilingual-20261219.md) §2）：本节下方的落盘状态 v1、单槽内存候选、「旧证据直接丢弃、不排队补发」「回放禁令」、开关关闭消费候选等均已退场；此前一度改成的「落盘待发保留、到期补发」也已被最终口径取代。现行口径是：回合末命中先判冷却，冷却中命中**当场丢弃**——不写待发、不留候选、不补发、本步不注入不写审计；两个冷却条件都满足且出现新的最终回复命中，才在紧接的下一模型步经统一出口注入一次；开关关掉写 `injected:false` 审计且不更新冷却；状态 v2 彻底没有 `pendingReminder`，旧 v1 / v2 带该字段读入即忽略丢弃。**双冷却阈值（24 模型步 AND 4 model turn）与「只有实际注入成功才更新冷却 / 开关关闭不算上次提醒」仍有效**；以下仅历史留档。

- 两个维度**同时满足**才可注入：距上次实际注入 `当前模型步序号 - lastInjectedStep >= 24` **AND** `当前 turn - lastInjectedTurn >= 4`。
- 上次注入记为第 `t` turn：`t+1`、`t+2`、`t+3` 均不可注入，最早 `t+4`；任何连续 4 个 turn 最多注入一次。此前从未实际注入（`lastInjectedStep <= 0 || lastInjectedTurn <= 0`）⇒ 不冷却，可立即注入（只要当前有命中候选）。
- 边界真值表（假设 `lastInjectedStep = 100, lastInjectedTurn = 10`）：

| currentStep | currentTurn | 步差 | turn 差 | 冷却中？ |
| --- | --- | --- | --- | --- |
| 123 | 20 | 23 | 10 | **是**（23 < 24） |
| 124 | 20 | 24 | 10 | 否（24 ≥ 24 且 10 ≥ 4，可注入） |
| 200 | 13 | 100 | 3 | **是**（3 < 4） |
| 200 | 14 | 100 | 4 | 否（可注入） |
| 123 | 13 | 23 | 3 | 是 |
| 100 | 10 | 0 | 0 | 是 |

- **模型步序号**：按会话累计的模型步序号（不是每轮重置的 `event.data.step`，不是账本 turn）。在 `src/index.js` 每次 `agent/pre-step` 处理本会话时自增 1 并落盘；初始从状态文件读 `stepSeq` 续算（插件重载不倒退、不重新从 0 开始），`stepSeq` 只增不减。
- **turn 序号**：注入发生时的 `agent/pre-step` 轮次号 = 现有 `injectionContext.turn`（即 `currentTurns.get(sessionId)`：优先宿主 `payload.turn` 数值，缺省按既有自增 pre-step 兜底）。`turn` 也跨 turn 累计（宿主给的轮次号单调递增；不是 `event.data.step`）。
- **落盘状态文件（⚠️ 已被 2026-12-19 提醒与双语关键词方案最终口径取代：现为 v2，含 `pendingFailedReminder` / `acceptanceFailedWatermark`，彻底没有 `pendingReminder`，见 requirements-reminder-bilingual-20261219.md §2.2；以下 v1 形状仅历史留档）**：`<stateDir>/milestone-reminder.json`（`stateDir` 即插件诊断/状态目录 `diagnosticDir`；文件名常量 `milestone-reminder.json`）。形状固定：
  ```json
  {
    "version": 1,
    "sessions": {
      "<sessionId>": {
        "stepSeq": 0,
        "lastInjectedStep": 0,
        "lastInjectedTurn": 0,
        "lastInjectedAt": 0
      }
    }
  }
  ```
  读失败 / 文件不存在 / 损坏 ⇒ 按 `{version:1,sessions:{}}` 降级（不抛）；写失败只 debug（不阻断本轮，不连累注入判定）。只保留以上白名单键。每个会话独立记录，不共享冷却。运行时计数与待注入候选放在 `apply()` 的闭包状态里（不要做成跨 apply 实例的模块级全局 Map，避免不同实例 / 测试串状态）。
- **判冷却与更新时机（仍有效）**：在 `agent/pre-step` **注入那一刻**判定（不是 turn-stopping 判定）；只有实际注入成功（`injectWithAudit` 返回 `injected === true`）才更新 `lastInjectedStep = 当前 stepSeq`、`lastInjectedTurn = 当前 injectionContext.turn`、`lastInjectedAt = Date.now()` 并落盘。开关关闭导致 `injected === false` **不算**上次提醒，不更新冷却时间（⚠️ 已被 2026-12-19 取代：开关关闭时仍写审计并**清掉待发标记**，不再有「消费掉本次候选」的单槽说法）。
- ~~**旧证据直接丢弃、不排队补发**：turn-stopping 只计算匹配并写「单槽候选（每会话最多 1 个，新评估覆盖旧候选；无命中 / 不合法目标则清空）」；下一个 `agent/pre-step` **无论结果如何都先取走并删除该候选**：~~ **已被 2026-12-19 复核方案取代**（见新文档 §1.3）：
  - ~~冷却中（`milestoneReminderCoolingDown === true`）⇒ 丢弃候选、不调注入、不写审计、不排队，之后的步数即使达到 24 / 4 也不得把这条旧证据补发；~~ ⇒ 最终口径（2026-12-19 提醒与双语关键词方案，已取代中间版的「保留落盘待发」）：冷却中命中**当场丢弃**、不落盘待发、不注入、不写审计，到点无新命中不补发；
  - 开关关 / 空文本 / 文本不合法 ⇒ 不注入，但走统一出口写审计（`injected:false, chars:0`），并清掉待发（仍有效；待发不再是内存单槽候选）；
  - 只有实际注入成功才写冷却时间（仍有效）。
- ~~**回放禁令**：冷却期内如果又来了新完成句，只按新评估覆盖候选；到下个 pre-step 若仍冷却中同样丢弃。任何情况下都不缓存多条证据、不延迟补发。~~ **最终口径（已被 2026-12-19 提醒与双语关键词方案确认，中间版的待发队列已退场）**：冷却中命中当场丢弃，不缓存、不排队、不补发；冷却满足后只认新的最终回复命中。

#### 2.4.5 统一注入出口 / 开关 / 审计

- 在 `src/rules.js` 的 `INJECTION_TOGGLE_CLASSES` 末尾追加 `'milestone-reminder'`（位置：`'pending-question'` 之后；`INJECTION_TOGGLE_DEFAULTS` 自动生成全部 `true`，故默认开启）。
- 在 `src/index.js` `agent/pre-step` 的注入块（拿到 `injectionToggles` 与 `injectionContext` 之后）调用现有唯一出口：
  ```js
  const out = injectWithAudit(decision, {
    stateDir: diagnosticDir,
    sessionId,
    turn: injectionContext.turn,
    toggles: injectionToggles,
    className: MILESTONE_REMINDER_CLASS,      // 'milestone-reminder'
    text: milestoneReminderText(pending.matches),
    reason: `命中未勾的里程碑/验收条目：${pending.matches.map((m) => m.key).join('、')}`,
  });
  decision = out.decision;
  ```
  不自己往 `decision.messages` 塞消息、不自己写 `injections.jsonl`。
- 审计行沿用 `normalizeInjectionAudit` 形状：`{ at, sessionId, turn, class: 'milestone-reminder', chars, reason, injected }`；注入时 `injected:true`、`chars` = 文案码点数；关掉时 `injected:false`、`chars:0`、`reason` 末尾含 `该类注入被设置页开关关掉`；整个判定走 `appendBoundedLine` 异步封顶写入（测试读取前 `await flushBoundedAppends()`）。冷却中命中（已丢弃、本步不注入） / 无命中 / 非 active 目标不产生 `milestone-reminder` 审计行。
- 不自动调用 `goal_milestone(action:"accept")`、不改契约 / 账本 / 进度、不写任何 note / 欠账、不取消或阻断工具调用 / turn；只追加一条 system 来源消息（`injectedSessionMessage` 生成稳定 id）。任何提醒相关异常 try/catch fail-open，只 debug / warn，不影响 turn 结束与下一步。

#### 2.4.6 注入文案（逐字模板）

> ⚠️ **以下整节（`displayTitle` / `idsLabel`、旧 1 条 / 2 条模板、含「你刚才说的事已完成」的硬断言、点名条目与「最多 2 条」）已被 2026-12-19 复核方案取代**：`displayTitleOf` / `idsLabelOf` 与 `MILESTONE_REMINDER_MAX_ITEMS` / `MILESTONE_REMINDER_TITLE_MAX` 已删除。**唯一生效文案是文案 B（逐字）：**

```
【里程碑更新提醒】检测到可能有工作事项已经完成了。请你自己判断：如果确实有里程碑已经完成，就马上用 goal_milestone(action:"list") 查看未勾项，再用 goal_milestone（action:"accept"，milestoneId、证据按实际填）提交验收，让用户看到真实进度；如果还没完成，或这条提醒不对，直接忽略本条即可，不影响你继续做事。
```

- `milestoneReminderText(matches)` 对任意含有效 `key` 的命中数组返回上述固定文本；空 / 非法输入返回 `''`。**不点名条目、不拼 `milestoneId` / `acceptanceId`、不截断标题、不按条数分模板**。新口径全文见新文档 §1.2。以下旧模板仅作历史留档：

设 `displayTitle(item)` = `Array.from(titleStr).slice(0,39).join('') + '…'` 当标题码点数 > 40；否则原样 `titleStr`；空标题回落 `id`（`milestoneId`）/`'（未命名）'`。
设 `idsLabel(item)`：`kind === 'acceptance'` → `` `milestoneId="${milestoneId}", acceptanceId="${acceptanceId}"` ``；否则 → `` `milestoneId="${milestoneId}"` ``。

- 命中 1 条（旧，已废弃）：
  ```
  【里程碑更新提醒】你刚才说的事已完成，但「{title}」还没勾选：请核对后用 goal_milestone(action:"accept") 并附证据（{idsLabel}）；不自动勾选，也不阻断。
  ```
- 命中 2 条（最多 2 条，旧，已废弃）：
  ```
  【里程碑更新提醒】你刚才说的事已完成，但「{title1}」和「{title2}」还没勾选：请逐条核对后用 goal_milestone(action:"accept") 并附证据（{idsLabel1}；{idsLabel2}）；不自动勾选，也不阻断。
  ```
- `matches` 为空 → `''`。文案只列命中的 pending 条目（≤2），不列全部待办清单、不列已完成 / 已豁免项、不写完成句原文。测试对 1 条 / 2 条断言上述逐字模板。（⚠️ 整段旧断言已被取代，见上述新文档 §1.2）

#### 2.4.7 设置页独立开关（src/client.js）

> ⚠️ **hint 已被 2026-12-19 复核方案取代**（见新文档 §5）：旧 hint「你说某条里程碑已做完、却还没勾选时，提醒你补勾并附证据。关掉只是不再提醒；不会自动勾选。」已改为下方向量值，且 `dist/client.js` 已重建；更新提醒与新增的未过提醒共用这一个开关。

- 客户端镜像常量 `INJECTION_TOGGLE_KEYS`（`src/client.js`）末尾追加 `'milestone-reminder'`，顺序与服务端 `INJECTION_TOGGLE_CLASSES` **逐项相等**（现有守卫 `client-settings-toggles.test.mjs` 钉住）。
- `INJECTION_TOGGLE_CARDS` 的 `'event'` 卡（标题 `插话开关（事件类）`）`rows` 末尾追加一行（独立开关，默认开启）：
  ```js
  Object.freeze({
    key: 'milestone-reminder',
    label: '里程碑更新提醒',
    hint: '里程碑可能完成、或验收被拒/未评审时，提醒你自己核对并补交验收；不会自动勾选，也不会拦你。关掉只是不再提醒。',
  }),
  ```
- 保存仍走现有 `POST api/dsh-goal-contract/injection-toggles` 按类写回通道，只影响注入不改变目标状态 / 判定；关掉后审计仍写 `injected:false`（并清掉待发 / 待提醒）。
- 现有 `POST api/dsh-goal-contract/injection-toggles` 写回路由 / `readInjectionTogglesFile` 自动按 `INJECTION_TOGGLE_CLASSES` 白名单接受新键，不需要另开路由。

### 2.5 跨任务共享接口（唯一口径汇总）

| 共享项 | 定死值 / 形状 | 定义方（写实现） | 消费方 |
| --- | --- | --- | --- |
| 注入类名 | `'milestone-reminder'` | B：`src/milestone-reminder.js` 的 `MILESTONE_REMINDER_CLASS`、`src/rules.js` `INJECTION_TOGGLE_CLASSES` 末尾 | B index 注入、C client 镜像、A 无 |
| 开关默认 | `INJECTION_TOGGLE_DEFAULTS['milestone-reminder'] === true` | B rules | B index / C 设置页 |
| 中文标签 / 提示 | `里程碑更新提醒` / §2.4.7 hint 逐字（⚠️ 已被 2026-12-19 复核方案取代：新 hint 见新文档 §5） | C client | 设置页测试 |
| 客户端镜像 key | `INJECTION_TOGGLE_KEYS` 末尾 `'milestone-reminder'`，与服务端数组逐项相等 | C client（服务端 B） | C 测试 |
| `state.notes` | 顶层键 `notes`，恒数组，只含可处理 open 项；每项 8 键 `id,text,status:'open',source,cue{milestone,paths,keywords,at},surfacedCount,createdAt,legacy` | A state-route | C client / 面板 / 投影透传 |
| state.notes 归约 | `actionableOpenNotes(notesFromEntries(allEntries, debts))`，`allEntries` 是全量 | A state-route（调用 B notes） | C 只读消费 |
| notes 共享 helper | `isUnderSystemTempDir(target,{tmpDir})`、`isSystemTempArtifactNote(note,{tmpDir})`、`actionableOpenNotes(notes,{tmpDir})`、`TEMP_DIR_ARTIFACT_CLEAR_REASON` 文案逐字 §2.3.1 | B `src/notes.js` | A tools/state-route；B index |
| 提醒纯模块 | `src/milestone-reminder.js`，常量与函数签名 §2.4.1（⚠️ 已被 2026-12-19 复核方案取代：`matchPendingMilestones` 返回全部命中项、不排序不截断；`milestoneReminderText(matches)` 返回逐字文案 B；见新文档 §1） | B | B index 接线 + B 测试 |
| 提醒状态文件 | `<stateDir>/milestone-reminder.json`，`{version:1,sessions:{[sessionId]:{stepSeq,lastInjectedStep,lastInjectedTurn,lastInjectedAt}}}`（⚠️ 已被 2026-12-19 提醒与双语关键词方案最终口径取代：现为 v2，含 `pendingFailedReminder / acceptanceFailedWatermark`，彻底没有 `pendingReminder`，见 requirements-reminder-bilingual-20261219.md §2.2） | B index | B 测试 |
| state payload 无 `execDoc` | `'execDoc' in buildStatePayload(...) === false` | A state-route | A 测试 / C 不读 |
| 工具白名单 | declare/amend/add 最终键表 §2.1.2；无 plan/planPatch/execDoc/workItemId | A tools | A 测试 / B rules 契约规范化 |
| 移除标识符 | `planPatch`, `execDoc`, `exec-doc`, `changelog-store`, `renderPlanExecDoc`, `writeExecDoc`, `PLAN_HINT_`, `runChangelogCleanupOnce`, `syncChangelogDoc`, `shouldSyncChangelog`, `workItemId`, `panel-plan-btn`, `panel-col-recent`, `PANEL_PLAN_BUTTON_LABEL`, `PANEL_CHANGE_LEDGER_CARD_TITLE` 等（详见 §4） | A+B+C | 全量验收 grep |

---

## 3. 写区表（每个文件唯一归属，互不重叠）

> 规则：实现者**只许写本表归属给自己的路径**；新增文件必须先在本表（下方按归属列出允许新增文件名）。不在表里的文件不得改；`git rm` 仅能删表内归属自己的文件。测试文件即使引用别人的源码，也只由表内归属者修改，源码实现由该源码归属者改。

### 3.1 impl-A（implementer-1）

| 路径 | 动作 | 说明 |
| --- | --- | --- |
| `src/tools.js` | 改 | 删 plan/planPatch/execDoc/workItemId 参数、字段、校验、审批分支、渲染写盘；读侧用 `actionableOpenNotes` 口径；新增 notes 不管（state 在 state-route） |
| `src/state-route.js` | 改 | 删 execDoc payload / `changelog-store.js` 导入；新增 `state.notes` 归约输出 |
| `src/ledger.js` | 改（**新增归属，见 §8 注意 1**） | `normalizeContract` 不再返回 `plan`；运行时契约不带 plan/execDoc |
| `src/plan.js` | 删除 | 整套移除 |
| `src/changelog-store.js` | 删除 | 整套移除 |
| `src/changelog.js` | 删除 | 整套移除 |
| `test/plan-removal.test.mjs` | 新增 | A 服务端移除守卫（模块不存在、工具无 plan/execDoc/workItemId、旧账本兼容、旧 data 不被写、无文档落盘） |
| `test/state-notes-payload.test.mjs` | 新增 | `state.notes` 归约 / 去重 / surfaced 31→1 / 超 200 条截断仍在 / settle 排除 / temp-dir 排除对照 / 无 `execDoc` 键 |
| `test/milestone-contract.test.mjs` | 新增 | 从旧 `plan-contract.test` / `plan-approval-gate.test` 迁出的**非 plan** 契约承诺面用例（canonical milestones 接受、claim 改动仍需批准、approve 后落库、条款冲突拒绝等） |
| `test/tools.test.mjs` | 改 | 删 execDoc/plan 相关用例；保留并增补白名单 / 输出无 plan |
| `test/goal-lifecycle.test.mjs` | 改 | 删 `plan` 在册、调整记录落盘闸等用例；保留生命周期动作 |
| `test/goal-lifecycle-output-enum.test.mjs` | 改 | 输出 schema 删除 plan 相关后仍过 schema |
| `test/goal-status.test.mjs` | 改 | status 输出无 `plan/planVersion/hasPlan/planScope/recentChanges`；无方案字段形状 |
| `test/goal-contract.test.mjs` | 改 | 删 `plan/planPatch/execDoc` 字段表 / `shouldSyncChangelog` 断言；加未知字段拒绝（plan/planPatch/execDoc） |
| `test/goal-item.test.mjs` | 改 | 删 `shouldSyncChangelog` / 调整记录落盘相关；保留 goal_item 行为 |
| `test/goal-change-gate.test.mjs` | 改 | 删 execDoc 放行 / plan 相关用例与 `changelog-store.js` 导入；保留授权 / 审批闸 |
| `test/t244-receipt-truth.test.mjs` | 改（如需） | 与 tools 审批 / 回执口径同步（不改判据口径） |
| `test/plan-contract.test.mjs` | 删除或改写迁移 | plan-only 用例删；仍有效非 plan 用例迁 `test/milestone-contract.test.mjs` |
| `test/plan-approval-gate.test.mjs` | 删除或改写迁移 | 同上（保留 allow/deny/claim 批准用例到新文件） |
| `test/plan-execdoc.test.mjs` | 删除 | 已删模块 plan-execdoc 专用 |
| `test/execdoc-sections.test.mjs` | 删除 | 已删机制专用 |
| `test/lane-execdoc-write.test.mjs` | 删除 | 已删机制专用 |
| `test/lane-changelog.test.mjs` | 删除 | 已删模块专用 |
| `test/lane-changelog-store.test.mjs` | 删除 | 已删模块专用 |
| `test/state-route.test.mjs` | 改 | 删 execDoc 断言；保留路由行为；可补 notes 透传 |
| `test/state-payload-limit.test.mjs` | 改（如需） | 全量派生口径仍覆盖 `state.notes` 不被裁剪 |
| `test/schema-guard.test.mjs` | 改（如需） | 工具 schema 键集合随删除更新 |
| `test/output-schema-drift.test.mjs` | 改（如需） | 工具输出漂移守卫随删除更新 |
| `test/contract-trace.test.mjs` | 改（如需） | tools/ledger 契约追踪 |
| `test/route-replace-closes-acceptance.test.mjs` | 改（如需） | tools 里程碑替换闸 |
| `test/route-retired.test.mjs` | 改（如需） | tools 旧路由动作 |

impl-A **不得**改：`src/index.js`、`src/rules.js`、`src/notes.js`、`src/milestone-reminder.js`、`src/client.js`、`dist/client.js`、`README*.md` 以及未列出的测试。

### 3.2 impl-B（implementer-2）

| 路径 | 动作 | 说明 |
| --- | --- | --- |
| `src/index.js` | 改 | 删执行方案落盘 / 清理 / 漂移 / plain-notes 抽取 / import；新增 temp-artifact 不捕获 + 自动结清；新增里程碑提醒接线 + 状态文件 + 最终回复捕获 |
| `src/rules.js` | 改 | 删 plan-hint 常量/函数、workItemId 规范化、`migrateAcceptanceToMilestones` 的 plan、状态行 planVersion；`INJECTION_TOGGLE_CLASSES` 加 `'milestone-reminder'` |
| `src/notes.js` | 改 | 新增 §2.3.1 四个导出（叶子，仅可 import Node 内置） |
| `src/milestone-reminder.js` | 新增 | D 纯模块（常量 / 匹配 / 冷却 / 文案） |
| `test/milestone-reminder.test.mjs` | 新增 | 纯模块正反例、阈值、线索、句子排除、pending 归约、冷却真值表、文案逐字（⚠️ 已被 2026-12-19 复核方案取代：文案改文案 B 逐字、不点名；匹配全部命中不排序不截断；新增未过提醒 / 状态 v2 / v1 兼容断言，见新文档 §6 / §8） |
| `test/milestone-reminder-wiring.test.mjs` | 新增 | 运行层：最终回复来源 / 仅 active / 已勾不提醒 / 23-24 步、3-4 turn 边界、~~冷却丢弃不补发~~ / 开关关掉仍审计 / 默认开启 / 重启累计（⚠️ 已被 2026-12-19 提醒与双语关键词方案最终口径取代：冷却中命中当场丢弃、不落盘待发、无新命中不补发；状态 v2 无 pendingReminder；保留一次性未过提醒，见 requirements-reminder-bilingual-20261219.md §2 / §8） |
| `test/temp-artifact-tempdir.test.mjs` | 新增 | temp-dir 路径谓词、新捕获不创建、历史自动 settle 留痕、不挡收尾、非 temp-dir / 非 temp-artifact 对照 |
| `test/plan-runtime-removal.test.mjs` | 新增 | 运行层移除守卫：index 不再导出计划函数 / 不调 plan LLM / 启动不清理旧 data / 状态行无方案版本 |
| `test/plan-hint-drift.test.mjs` | 删除（可改写为上述移除守卫后删） | 原测试已删功能；文件不再保留旧名字 |
| `test/t245-data-cleanup.test.mjs` | 删除或改写为「启动不清理旧数据目录」 | 原功能按用户拍板删除，不能继续期待删除 |
| `test/injection-toggle.test.mjs` | 改 | 新类 `milestone-reminder` 进开关表 / 卡片 / 审计；删过时断言 |
| `test/injection-zero.test.mjs` | 改 | 删状态行 planVersion 断言；按新类表调整；保持每回合固定注入 0 |
| `test/injection-budget.test.mjs` | 改（如需） | 注入预算仍适用 |
| `test/inject-message-id.test.mjs` | 改（如需） | 注入消息 id / 来源守卫覆盖新提醒通道 |
| `test/note-capture.test.mjs` | 改（如需） | 捕获静默 / 去重 / temp 口径 |
| `test/note-contract.test.mjs` | 改（如需） | note 形状与白名单 |
| `test/note-legacy-debts.test.mjs` | 改（如需） | 旧欠账投影 / 计数口径 |
| `test/note-tool.test.mjs` | 改（如需） | note 工具 + 新排除项不破坏既有 |
| `test/v5-note.test.mjs` | 改（如需） | note 收尾闸 / force carryover（不再写执行文档）等仍绿 |
| `test/recall-events.test.mjs` | 改（如需） | 召回事件与 action state.notes 无关但运行层共用 |
| `test/reminder.test.mjs` | 改（如需） | 每回合零注入仍成立 |
| `test/turn-end-tip.test.mjs` | 改（如需） | 回合末零噪音仍成立 |
| `test/rules.test.mjs` | 改（如需） | 规则纯函数随移除 / 新开关更新 |
| `test/capture-dedupe-restart.test.mjs` | 改（如需） | 捕获去重跨重启 |
| `test/promise-assistant-recall.test.mjs`、`test/promise-assistant-precision.test.mjs`、`test/promise-capture.test.mjs`、`test/promise-eval-corpus.test.mjs`、`test/promise-flag-marker.test.mjs`、`test/promise-gate.test.mjs`、`test/promise-noise.test.mjs`、`test/promise-production-wiring.test.mjs`、`test/promise-source-label.test.mjs`、`test/promise-two-books.test.mjs` | 改（如需） | 承诺捕获运行层；turn-stopping 改动不得回归 |
| `test/sentinel-*.test.mjs`（`sentinel-accept-precheck`、`sentinel-activity`、`sentinel-idle-v2`、`sentinel-injection-gate`、`sentinel-legacy-migration`、`sentinel-message-state`、`sentinel-panel`、`sentinel-replay`、`sentinel-runtime`、`sentinel-wiring`） | 改（如需） | 运行层 turn-stopping / pre-step 改动不得回归 |

impl-B **不得**改：`src/tools.js`、`src/state-route.js`、`src/ledger.js`、`src/client.js`、`dist/client.js`、`README*.md` 以及未列出的测试。

### 3.3 impl-C（implementer-3）

| 路径 | 动作 | 说明 |
| --- | --- | --- |
| `src/client.js` | 改 | 删执行方案入口/浮窗/渲染；两列；改动记录浮窗迁移筛选 + 加载全部；只消费 `state.notes`；设置页镜像新开关 |
| `dist/client.js` | 由 `node src/client.js` 生成 | 禁止手改；与源码同步后保留生成结果 |
| `README.md` | 改 | 同步新功能 / 移除口径（§2.2.3） |
| `README.en.md` | 改 | 同事实英文版 |
| `test/client-two-cols-changes.test.mjs` | 新增 | 两列结构无第三列/无执行方案入口；改动记录浮窗筛选/加载全部；窄屏 CSS；`state.notes` 渲染（31 surfaced 只 1 行 / 不读 entries / 截断仍在） |
| `test/client-boot.test.mjs` | 改 | 产物启动断言中受移除 / 迁移影响的项 |
| `test/client-fetch-dedupe.test.mjs` | 改 | 台账裁剪提示 / 加载全部源码守卫迁至改动记录浮窗后仍断言入口存在 |
| `test/client-onboarding-hints.test.mjs` | 改（如需） | 引导 / 设置提示不回归 |
| `test/client-settings-toggles.test.mjs` | 改 | 新类在两卡之一有开关；服务端 / 客户端类名清单逐项相等；默认开 / 关掉写回 |
| `test/client-v5-panel.test.mjs` | 改 | 删执行方案 / 三列 / 台账卡旧断言，改两列 + 改动记录浮窗 + notes 渲染 |
| `test/panel.test.mjs` | 改 | 面板渲染 / 源码守卫中删旧台账卡、三列、执行方案断言；加两列与新浮窗 |
| `test/panel-onboarding-dock.test.mjs` | 改（如需） | 引导 dock 不回归 |
| `test/panel-pending-source.test.mjs` | 改（如需） | 待答来源不回归 |
| `test/panel-pending.test.mjs` | 改（如需） | 待答问题不回归 |
| `test/panel-refresh-signal.test.mjs` | 改（如需） | 刷新信号不回归 |
| `test/lane-panel-render-real.test.mjs` | 改（如需） | 真实账本整树渲染仍过；notes 数据需符合新 state |
| `test/lane-ui2-popover.test.mjs` | 改（如需） | 定位硬约束 / 空态 / 宽度守卫仍过 |
| `test/lane-ui3-dup-render.test.mjs` | 改（如需） | 验收条只渲染一次仍过 |
| `test/lane-ledger-count.test.mjs` | 改 | 第三列台账已删：改为验证改动记录浮窗全量渲染 / 筛选与加载全部 |
| `test/lane-settings-cards.test.mjs` | 改（如需） | 设置页三张卡 / 行结构仍过 |
| `test/tabs.test.mjs` | 改（如需） | 页签 / 子页不回归 |
| `test/render-contract.test.mjs` | 改（如需） | 工具 render 数组守卫仍过 |

impl-C **不得**改：`src/` 除 `src/client.js` 外的任何源码、`dist/client.js` 手改、A/B 的测试、未列出的测试。

### 3.4 其他 / 不在任何实现写区

- `docs/requirements-simplify-20261217.md`：implementer-4 本次唯一新增，已定稿。
- `package.json`、`CHANGELOG.md`、`locale/**`、`.github/**`、`scripts/**`、`tools/**`、`docs/**`（除本契约外）、profile、主检出：任何实现者不改。
- 未在 3.1–3.3 列出的测试：不归任何实现者写；若全量跑出受影响，由队长改派 / 改契约后再动。

---

## 4. 测试与验证命令

### 4.1 通用命令（每个实现者完工自查，队长集成复查）

在 worktree 根目录（PowerShell，Windows 环境）执行：

```powershell
# 1) 全量测试（硬门槛：全部通过，0 fail）
node --test test/

# 2) 改动源码 + 产物的语法检查
@('src/tools.js','src/state-route.js','src/ledger.js','src/index.js','src/rules.js','src/notes.js','src/milestone-reminder.js','src/client.js','dist/client.js') |
  ForEach-Object { node --check $_; if ($LASTEXITCODE -ne 0) { exit 1 } }
# 注：按实际仍存在的改动文件检查；已删的 plan.js/changelog*.js 不在列表里（若文件不存在则不应纳入）

# 3) 生成客户端产物并确认幂等（第二遍无 diff / 哈希不变）
node src/client.js
$h1 = (Get-FileHash dist/client.js -Algorithm SHA256).Hash
node src/client.js
$h2 = (Get-FileHash dist/client.js -Algorithm SHA256).Hash
if ($h1 -ne $h2) { throw 'dist/client.js 构建不幂等' }

# 4) 移除口径源码守卫（全仓 src 应无命中；git grep 无匹配时退出码 1 属正常）
git grep -n -E 'planPatch|execDoc|exec-doc|changelog-store|from ''\./plan\.js''|from ''\./changelog\.js''|PLAN_HINT_|buildPlanHintPrompt|parsePlanHint|resolvePlanDriftTitle|writePlanHintNote|writePlanDriftNote|runChangelogCleanupOnce|syncChangelogDoc|shouldSyncChangelog|changelogTextOf|changelogFilePathOf|renderPlanExecDoc|writeExecDoc|readExecDoc|normalizePlan|planPatchInto|applyPlanVersion|classifyContractChange|planWorkItemsOf|planScopeOf|planProgressOf|planVersion|hasPlan|planScope|recentChanges|workItemId|PANEL_PLAN_BUTTON_LABEL|PANEL_CHANGE_LEDGER_CARD_TITLE|panel-plan-btn|goal-page-plan|panel-plan-|panel-col-recent|目标是.*方案|执行方案|执行文档|方案版本|方案 v' -- src
# 期望：无输出。若残留合理字面量（例如 README 以外的历史注释），由所属实现者清理，不放宽守卫。

# 5) 本任务（t1）只允许契约文档新增：git status --porcelain 只应出现 ?? docs/requirements-simplify-20261217.md；git diff --stat 为空
git status --porcelain
```

> 说明：第 4 条正则里的单引号在 PowerShell 单引号字符串中写成 `''`；也可用等价 `node -e` 脚本做守卫（实现者可放在自己的测试文件里）。最终验收以测试文件里的守卫断言为准，命令行是快速复核。

### 4.2 定向测试（实现完工各自跑；队长集成后全量再跑）

```powershell
# impl-A
node --test test/plan-removal.test.mjs test/state-notes-payload.test.mjs test/tools.test.mjs test/goal-lifecycle.test.mjs test/goal-lifecycle-output-enum.test.mjs test/goal-status.test.mjs test/goal-contract.test.mjs test/goal-item.test.mjs test/goal-change-gate.test.mjs test/milestone-contract.test.mjs test/t244-receipt-truth.test.mjs test/state-route.test.mjs test/state-payload-limit.test.mjs test/schema-guard.test.mjs test/output-schema-drift.test.mjs test/contract-trace.test.mjs

# impl-B
node --test test/milestone-reminder.test.mjs test/milestone-reminder-wiring.test.mjs test/temp-artifact-tempdir.test.mjs test/plan-runtime-removal.test.mjs test/injection-toggle.test.mjs test/injection-zero.test.mjs test/injection-budget.test.mjs test/inject-message-id.test.mjs test/note-capture.test.mjs test/note-contract.test.mjs test/note-legacy-debts.test.mjs test/note-tool.test.mjs test/v5-note.test.mjs test/rules.test.mjs test/recall-events.test.mjs test/turn-end-tip.test.mjs test/reminder.test.mjs

# impl-C
node --test test/client-two-cols-changes.test.mjs test/client-boot.test.mjs test/client-fetch-dedupe.test.mjs test/client-settings-toggles.test.mjs test/client-v5-panel.test.mjs test/client-onboarding-hints.test.mjs test/panel.test.mjs test/panel-pending.test.mjs test/panel-pending-source.test.mjs test/panel-onboarding-dock.test.mjs test/panel-refresh-signal.test.mjs test/lane-panel-render-real.test.mjs test/lane-ui2-popover.test.mjs test/lane-ui3-dup-render.test.mjs test/lane-ledger-count.test.mjs test/lane-settings-cards.test.mjs test/tabs.test.mjs test/render-contract.test.mjs
```

> 被 impl-A / impl-B 删除的旧测试文件名若不再存在，从对应命令里去掉即可；任何**保留**的定向文件必须绿。全量 `node --test test/` 仍是最终硬门槛。

### 4.3 必须存在的用例矩阵（可观察行为）

| 编号 | 归属测试文件 | 用例（可观察断言） |
| --- | --- | --- |
| T-A1 | `plan-removal.test.mjs` | `src/plan.js` / `src/changelog-store.js` / `src/changelog.js` 不存在；`src` 中无相关 import / 导出；旧测试文件已删 |
| T-A2 | `plan-removal.test.mjs`、`tools.test.mjs`、`goal-contract.test.mjs` | 工具 schema / 输出不含 `plan`、`planPatch`、`execDoc`、`workItemId`、`planVersion`、`hasPlan`、`planScope`、`recentChanges`；declare/amend 传 `plan`/`planPatch`/`execDoc` 或 milestone 传 `workItemId` → 明确失败点名，账本零写入 |
| T-A3 | `goal-change-gate.test.mjs`、`milestone-contract.test.mjs`、`t244-receipt-truth.test.mjs` | 改 `allow`/`deny` 或验收承诺面（含 claim）仍需宿主批准；只改措辞不需要；`approvedBy` 自填不算；不再有 plan.scope / WBS 审批理由；批准后落库 |
| T-A4 | `plan-removal.test.mjs`、`plan-runtime-removal.test.mjs` | declare / amend / complete / waive 不创建也不修改 `exec-doc.md` / `changelog.md` / `data/<goalId>`；预置旧 data 目录文件在 apply 与工具调用后内容与 mtime 不变（不被自动清理）；账本分片保留不在此断言 |
| T-A5 | `plan-runtime-removal.test.mjs` | index 不再导出 `writePlanHintNote` / `writePlanDriftNote` / `shouldSyncChangelog` / `changelogTextOf` / `changelogFilePathOf` / `syncChangelogDoc` / `runChangelogCleanupOnce`；rules 不再导出 `PLAN_HINT_*` / `buildPlanHintPrompt` / `parsePlanHint` / `resolvePlanDriftTitle`；turn-stopping 传带 LLM 的 ctx 时 LLM.stream 调用次数为 0、账本 / 状态目录不出现 `plan-hint:`/`plan-drift:` 附注键；历史 plain-notes 文件不被删或改写 |
| T-A6 | `goal-status.test.mjs`、`plan-runtime-removal.test.mjs`、`injection-zero.test.mjs` | `goal_lifecycle(action:"status")` 返回与 schema 无方案字段；`buildSessionStatusLine({objective, done,total, notesOpen,nextStep, planVersion: 9})` 输出不含「方案 v」；index 状态行注入不含方案版本 |
| T-A7 | `plan-removal.test.mjs`、`state-notes-payload.test.mjs` | 手工旧账本 declare `to` 含 `plan{...}` + `execDoc` + milestone `workItemId`：`ledger.read()` 不抛、无 `plan`/`execDoc`/`workItemId` 键；`ledger.history()` 原始旧条目逐字节仍有 `plan`；随后 amend objective 成功，新快照 `to` 无 `plan`，旧条目原始数据仍保留；`buildStatePayload` 无 `execDoc` 键 |
| T-C1 | `state-notes-payload.test.mjs` | 同一 note id：1 条 add + 31 条 `surfaced`（或 `surface`）事件 → `state.notes.length === 1`，`status === 'open'`，`surfacedCount === 31`，`text/cue/source` 正确；键集合恰为 §2.3.4 的 8 键；`cue` 四键规整 |
| T-C2 | `state-notes-payload.test.mjs`、`state-payload-limit.test.mjs` | add→settle done / dropped → 不在 `state.notes`；add 后 `complete`? 不涉及；250 条以上账本：最早一条 note add 在开头，后面追加 ≥ 210 条非 note 条目，路由默认裁剪后 `entries.length <= 200` / `entriesTruncated === true`，但 `state.notes` 仍含该老 note（按全量 `allEntries` 算） |
| T-C3 | `state-notes-payload.test.mjs`、`client-two-cols-changes.test.mjs`、`client-v5-panel.test.mjs` | 服务端 `actionableOpenNotes` 对照：旧欠账投影 legacy 可作 note 出现（如适用）；系统临时目录 `source:'temp-artifact'` 且 `cue.paths` 全在 `os.tmpdir()` 的 open note 不出现在 `state.notes`；同形状但路径在工作区仍出现；非 temp-artifact 即使路径在 tmpdir 仍出现。客户端：`state.entries` 里塞 31 条同 id surfaced 事件但 `state.notes:[]` → 0 行 `panel-note-item`；给 `state.notes` 1 条 → 仅 1 行、id/正文/cue/召回次数/来源正确；`state.entries` 有 note 而 `state.notes` 缺失 → 0 行（不扫 entries） |
| T-C4 | `temp-artifact-tempdir.test.mjs` | `isUnderSystemTempDir` / `isSystemTempArtifactNote` / `actionableOpenNotes` 正反例：`<tmpDir>/verify-abc.mjs` true；`<tmpDir>2/x.mjs` false；相对路径 false；workspace 路径 false；只有 source temp-artifact 且全部非空路径在 tmpDir 才 true。新捕获：turn 结束自动检查写了一个位于 os.tmpdir() 下仍存在的验证脚本 → 账本不新增 note / 欠账（对照：工作区 docs 下 temp-doc 仍捕获）；`captureNote({source:'temp-artifact', cue:{paths:[tmp文件]}})` 返回 `{ok:true, skipped:true}` 且零账本写入 |
| T-C5 | `temp-artifact-tempdir.test.mjs`、`note-tool.test.mjs`、`v5-note.test.mjs` | 预置历史账本：open 的 temp-artifact note（路径在 tmpDir）→ `state.notes` 不含；`goal_note(action:"list")` 默认/open 不含、`openCount` 不计；`goal_lifecycle(action:"status")` 的 `notesOpen` 不计；无 `force` 的 `complete` 成功（不被挡）；驱动 turn-stopping 后账本追加该 note 的 `settle` 事件（`status:'done'`, `reason === TEMP_DIR_ARTIFACT_CLEAR_REASON`），原 `add` 行仍在；再次 turn-stopping 不重复 settle；结清后 `state.notes` 仍不含（不在 open 视图），`list status:'done'` 能查到留痕；对照：工作区普通 open note 仍挡 complete、仍出现在 `state.notes` |
| T-D1 | `milestone-reminder.test.mjs`、`milestone-reminder-wiring.test.mjs` | `collectPendingMilestoneItems` 对 canonical 两层（里程碑+验收条目）、老式 acceptance、无子项里程碑都正确；已勾/已豁免/已结案不算 pending；仅一个未勾项时 eligible true；`paused` / `complete` / `completion-requested` 待确认 / `waiting-human` / 无契约 / 全勾 → eligible false，集成链路无注入消息且无 `milestone-reminder` 审计行 |
| T-D2 | `milestone-reminder.test.mjs` | 明确完成句正例：`已完成`、`已交付`、`已修复`、`已实现`、`已通过`、`全绿`、`已合并`、`已发布`、`发版成功`、`上线`、`交付完成`、`验证通过`、`审查通过` 等命中表内表达；问句（`？`/`?`/`吗`/`是否`…）、否定 / 失败（`尚未`/`没有`/`未通过`/`失败`…）、待办 / 计划 / 将来（`待`…/`还需`/`接下来`/`计划`/`即将`…）整句排除；多句回复只取合格句作证据 |
| T-D3 | `milestone-reminder.test.mjs`、`milestone-reminder-wiring.test.mjs` | ⚠️ **已被 2026-12-19 复核方案取代**（见新文档 §1.1 / §1.2 / §8）：§2.4.3 正例全部命中对应条目；反例全部不命中；只靠泛词（`测试`/`全绿`/`完成`/`通过`）不命中；共享线索含实际实词；命中项只用于决定是否提醒（不落盘、不进审计理由；审计理由列的是当时全部未勾项的 key）；~~至多 2 条按分数排序；文案逐字符合 §2.4.6（1 条 / 2 条 / `milestoneId` / `acceptanceId` / 截断 40 字）~~ ⇒ 现行改为按 pending 原顺序返回全部命中项、不排序不截断；注入文案逐字等于文案 B 且不点名 / 不含 `milestoneId`；不自动勾选（accept 记录数不变）、不阻断（turn-stopping/pre-step 正常返回）仍有效 |
| T-D4 | `milestone-reminder.test.mjs` | `milestoneReminderCoolingDown` 真值表：步 23 挡 / 24 放行；turn 3 挡 / 4 放行；从未注入不挡；两条件 AND；`lastInjectedStep = 100,lastInjectedTurn = 10` 的 6 行逐项断言（仍有效） |
| T-D5 | `milestone-reminder-wiring.test.mjs` | 端到端：活跃目标 + pending + 构造 `session/event` `assistant/message`（含 `reasoning` 块与正文块，turn/step 已知）+ `turn-stopping` + 下一 `pre-step` → 注入消息逐字为提醒文案；审计一行 `{class:'milestone-reminder',injected:true,chars, turn, sessionId}`；`reasoning`/工具输出里的完成句不触发；同一会话上次注入在 `(step100,turn10)` 后，`(123,20)` 冷却中命中不注入（差 23 步，命中当场丢弃、不落盘待发）；`(124,20)` 仅步数到点而无新命中也不注入（不补发）；之后新的最终回复命中且冷却满足才注入一次并更新冷却；`(200,13)` 不注入（差 3 turn），`(200,14)` 有新的命中才可注入（差 4 turn）；`t+1/t+2/t+3` 不注入，`t+4` 且步差 ≥24 且出现新命中才注入（⚠️ 2026-12-19 提醒与双语关键词方案最终口径，见 requirements-reminder-bilingual-20261219.md §2.1） |
| T-D6 | `milestone-reminder-wiring.test.mjs` | ⚠️ **已被 2026-12-19 复核方案取代**（见新文档 §1.3 / §8）：~~冷却内收到新完成句：在冷却中 `turn-stopping` 生成候选 → 下一 `pre-step` 不注入且候选被消费；之后不再有完成句，仅把步数 / turn 推进到满足 24 步 + 4 turn → 仍不注入、没有第二条 `milestone-reminder` 审计行（旧证据不排队补发）；同一 turn 多次评估只覆盖单槽候选不累积~~ ⇒ 现行：冷却中命中落盘为待发并**保留**，每个模型步仍不注入、不写审计，待步数 ≥24 且 turn 差 ≥4 后注入文案 B 一次、写一条 `injected:true` 审计并清零待发；同一 turn 多次评估只保留首次待发标记（同一会话最多一条，不累积） |
| T-D7 | `milestone-reminder-wiring.test.mjs`、`injection-toggle.test.mjs` | 默认开启（不写开关文件时注入）；写 `injection-toggles.json` `{"milestone-reminder":false}` → 有匹配时不追加注入消息，但 `injections.jsonl` 有 `milestone-reminder` 行 `injected:false`、`chars:0`、reason 含开关说明；`injected:false` 不更新冷却时间（关掉期间多次匹配可多次审计 false，不注入）；重新打开后按上次实际注入算冷却；`INJECTION_TOGGLE_CLASSES` 含且仅含既有 + 新类、`INJECTION_TOGGLE_DEFAULTS['milestone-reminder'] === true`（仍有效；2026-12-19 起开关关闭还清掉待发 / 待提醒，未过提醒共用此开关，见新文档 §1.3 / §2 / §8） |
| T-D8 | `milestone-reminder-wiring.test.mjs` | ~~状态文件 `<stateDir>/milestone-reminder.json` 形状 `{version:1,sessions:{sid:{stepSeq,lastInjectedStep,lastInjectedTurn,lastInjectedAt}}}`~~（⚠️ **已被 2026-12-19 提醒与双语关键词方案最终口径取代**：现为 v2，含 `pendingFailedReminder / acceptanceFailedWatermark`，彻底没有 `pendingReminder`，旧 v1 / v2 带该字段读入即丢弃；见 requirements-reminder-bilingual-20261219.md §2.2）；同 stateDir 下两个会话各自注入互不影响冷却；重新 `apply` 后 `stepSeq` 续算不从 0 重置；冷却字段跨重启保留，冷却中命中丢弃不补发；文件损坏降级不抛（仍有效） |
| T-B1 | `client-two-cols-changes.test.mjs`、`client-v5-panel.test.mjs`、`panel.test.mjs` | 仪表盘恰两列：`panel-col-next`（标题「目标里程碑详情」，内部标题行有 `panel-changes-btn` 文案「改动记录」）+ `panel-col-debts`（标题「未完结事项」，含 `panel-recall-btn`）；无 `panel-col-recent` / `panel-recent-*` / 「目标和里程碑变更台账」；顶栏无 `panel-plan-btn` / 「执行方案」，设置按钮仍在；整树无 `goal-page-plan` / `panel-plan-*` / `panel-plan-execdoc`；网格样式仍 `repeat(auto-fit, minmax(240px, 1fr))`，无新增定位（除既有 PANEL-OVERLAY 豁免段） |
| T-B2 | `client-two-cols-changes.test.mjs`、`client-fetch-dedupe.test.mjs`、`lane-ledger-count.test.mjs` | 点 `panel-changes-btn` → `panel-overlay[data-overlay="changes"]` 标题「改动记录」；内含 `ledger-filter-chips` 三个按钮 `ledger-filter-all/root/member` 文案「全部/仅主代理/仅子代理」；点击 `root`/`member` 后 `panel-change-item` 行集合与 `filterLedgerRows` 一致、`aria-pressed` 切换；裁剪态下浮窗内有 `ledger-truncation` 文本与 `ledger-load-all` 按钮，点击触发 fetch `body.entryLimit === 0`；硬上限时不显示 `ledger-load-all`；空记录显示 `panel-changes-empty`；仪表盘主视图内不再有 `ledger-filter-*` / `ledger-load-all`；召回浮窗仍可用 |
| T-B3 | `client-settings-toggles.test.mjs` | `INJECTION_TOGGLE_KEYS` 与 `INJECTION_TOGGLE_CLASSES` 逐项相等且末尾 `'milestone-reminder'`；`INJECTION_TOGGLE_CARDS` 的 event 卡含 `injection-toggle-row-milestone-reminder`、label「里程碑更新提醒」、hint 逐字；默认勾选；取消勾选保存 → POST body `{"toggles":{"milestone-reminder":false}}` → 读回 false；其它类不受影响；`readInjectionTogglesFile` 接受该类 |
| T-E1 | 全量命令 | `node --test test/` 全部通过；改动文件 `node --check` 全过；`node src/client.js` 后 dist 哈希不变；`git grep` 移除标识符无命中；`git status --porcelain` 仅本契约文档（t1）/ 各实现者仅其写区文件（实现阶段）；版本号 / CHANGELOG 未动 |

---

## 5. 验收对照（客观证据）

| 验收项 | 契约要求 | 可观察证据 / 命令 | 负责 | 状态 |
| --- | --- | --- | --- | --- |
| ACC-A1 | 删除 plan / planPatch / execDoc 参数与返回字段，方案结构 / 版本 / changelog / workItemId / 审批工作项逻辑全去 | T-A1、T-A2、T-A3 测试通过；`git grep` 无命中；旧 plan 模块文件不存在 | A（+B rules） | 待实现 |
| ACC-A2 | 删除方案漂移抽取、执行文档 / 调整记录落盘、启动清理、state execDoc、相关导入模块 | T-A4、T-A5、T-A7 通过；全量测试无写 `data/` 文档 / 无 plan LLM 调用 | A+B | 待实现 |
| ACC-A3 | 面板顶部执行方案按钮 / 浮窗 / 方案渲染 / 执行文档展示删除；状态行与 status 无方案版本字段 | T-A6、T-B1 通过 | A（状态行/status）+ B（rules）+ C（UI） | 待实现 |
| ACC-A4 | 旧账本已有 plan/execDoc 原样留、不读取/生效/展示；旧 data 目录不自动清理删除 | T-A7（原始旧条目逐字节保留、运行时无键、amend 后新快照不带 plan）、T-A4（旧文件不动）通过 | A+B | 待实现 |
| ACC-A5 | 改动记录浮窗保留，数据来自账本 declare/amend，不依赖磁盘文档 | T-B2 通过；浮窗仅有账本行；`data/` 无文件亦可用 | C | 待实现 |
| ACC-B1 | 面板恰两列（目标里程碑详情含改动记录入口 + 未完结事项），第三列台账卡删除 | T-B1 通过；DOM 角色断言 | C | 待实现 |
| ACC-B2 | 筛选全部/仅主代理/仅子代理与加载全部迁入改动记录浮窗，功能不丢 | T-B2 通过（点击筛选改变行集合、加载全部发 `entryLimit:0`、硬上限不给按钮） | C | 待实现 |
| ACC-B3 | 窄屏仍可塌成一列；README / 测试同步 | 源码 CSS `repeat(auto-fit, minmax(240px, 1fr))` 断言；README 关键词/事实核对；全量测试 | C | 待实现 |
| ACC-C1 | 服务端从完整账本归约（复用 notes.js）按 id 去重取最后状态，经 state payload 下发固定字段 | T-C1、T-C2 通过；`state.notes` 8 键形状断言 | A（+B notes） | 待实现 |
| ACC-C2 | 客户端只用 state.notes，不扫 state.entries；同 id surfaced 31 条只画 1 行；超 200 条截断仍保留老 note | T-C3、T-C2 通过；`src/client.js` 无 entries→note 扫描 | C（+A） | 待实现 |
| ACC-C3 | 系统临时目录 temp-artifact：新捕获不创建、历史自动结清留痕或排除、不挡收尾/面板 | T-C4、T-C5 通过；T-C3 服务端排除断言 | B（+A tools/state） | 待实现 |
| ACC-D1 | 仅 active 且存在未勾项评估；已勾不提；证据只看最终回复（非 reasoning/工具） | T-D1、T-D5 通过 | B | 待实现 |
| ACC-D2 | 明确完成句 + 共有实词线索（阈值钉死、正反例） | T-D2、T-D3、T-D7（文案）通过 | B | 待实现 |
| ACC-D3 | 双冷却 24 步 + 4 turn、跨轮累计、每会话独立；23/24 与 3/4 边界；~~冷却内证据丢弃不补发~~（⚠️ **最终口径见 2026-12-19 提醒与双语关键词方案**：冷却中命中当场丢弃、不落盘待发、无新命中不补发，见 requirements-reminder-bilingual-20261219.md §2.1；中间版的待发保留已被取代） | T-D4、T-D5、T-D6、T-D8 通过（按新口径改写） | B | 待实现 |
| ACC-D4 | ~~文案一句短提醒仅命中项（≤2）、给 `goal_milestone(action:"accept")` + 附证据指引、不列清单/不自动勾选/不阻断~~（⚠️ **已被 2026-12-19 复核方案取代**：改为不点名的软提醒文案 B，逐字见新文档 §1.2；不自动勾选 / 不阻断仍有效） | T-D3（按新口径：文案 B 逐字 + 不点名 + accept 记录数不变 + 返回正常）通过 | B | 待实现 |
| ACC-D5 | 独立开关类名/中文标签/设置页镜像；默认开启；关掉仍写 `injected:false` 审计；统一出口 | T-D7、T-B3 通过；`injectWithAudit` 为唯一写入点 | B（rules/index）+ C（client） | 待实现 |
| ACC-E1 | 三个实现写区互不重叠、跨任务接口唯一口径 | §3 写区表核对；实现阶段 `git status --porcelain` 每个改动文件只落在自己的表内；T-C1/T-C3/T-B3 共用接口断言一致 | 全 | 待实现 |
| ACC-F1 | 全量 + 定向 + 语法 + dist 幂等；所有必需用例存在并通过 | §4.1–4.3 命令重跑；T-E1 通过 | 全 | 待实现 |
| ACC-G1 | 本任务 t1 只新增本契约文档，不改源码/测试/profile、不提交 | 执行 `git status --porcelain` 仅 `?? docs/requirements-simplify-20261217.md`；`git diff --stat` 为空；`git log --oneline -1` 仍为 `77d78e9` | implementer-4 | **已核（写文档后复核）** |
| ACC-UI | 真机 UI 验收 | **集成 / 队长重载后**做：加载插件 → 打开目标契约面板：两列、无「执行方案」、左列标题右侧「改动记录」打开浮窗且含三筛选 / 加载全部、未完结事项与 `state.notes` 一致且不重复、设置页有「里程碑更新提醒」开关；控制台/状态路由 `notes` 可见；关开关后在匹配完成句会话核对 `injections.jsonl` 有 `injected:false` 且无提醒消息；开启时一条完成句 + 未勾项在满足冷却后注入一次提醒且不自动勾选；留截图 / 无障碍树读数。t1 不执行重载 | 队长 / C 配合 | 待集成 |

---

## 6. 实施顺序与依赖

1. **t1 本契约定稿**（implementer-4，已完成）：只写 `docs/requirements-simplify-20261217.md`；不 commit、不 reload。
2. **并行启动三个实现任务**（由队长按 §3 写区派发 / 认领）：
   - **impl-B 优先落共享前置**：先改 `src/notes.js` 新增 §2.3.1 四个导出（A 的 tools/state-route 依赖它），同时改 `src/rules.js` 的 `INJECTION_TOGGLE_CLASSES` / 契约规范化（去掉 workItemId & plan 泄漏）与 `src/milestone-reminder.js`（C 的镜像与 B 的接线都用定死常量）。B 继续 index 移除与提醒接线、写测试。
   - **impl-A**：删 `src/plan.js` / `src/changelog-store.js` / `src/changelog.js` 与工具层 / 状态路由 / ledger 修改；`tools.js` / `state-route.js` 直接 `import { actionableOpenNotes } from './notes.js'`（B 落好即可跑；**禁止**在 A 处复制谓词作兜底）；补新测试、调整被影响旧测试。
   - **impl-C**：按定死接口改 `src/client.js`（两列 / 改动记录浮窗 / 只读 `state.notes` / 设置页镜像新开关），同步改 UI 测试与新增测试；最后执行 `node src/client.js` 生成 `dist/client.js` 并确认幂等；同步 README。
3. **交叉测试协作**：测试文件归属者改测试、源码归属者改源码（例如 A 改 `goal-lifecycle.test` 的 `shouldSyncChangelog` 断言，B 删 index 实现；B 改 `injection-zero.test` 的状态行断言与 rules；C 改 `client-settings-toggles.test` 与 client 镜像）。任何一方不得越界直接改对方源码来让测试变绿；接口按 §2.5 定死，发现口径缺口先通知队长改契约。
4. **各自完工验证**：运行 §4.2 定向测试 + §4.1 语法/dist/移除守卫；把结果交回任务 output 与队长。
5. **队长集成复核**：全量 `node --test test/`、§4.1 移除 grep、检查三方 `git status` 无越界 / 无版本号 / 无 CHANGELOG 改动、按 §5 验收逐项核对；必要时返修。
6. **集成后真机验收**（队长重载 / 宿主真实页面，见 ACC-UI）：用户视角核对两列、改动记录筛选与加载全部、未完结事项、提醒开关与注入审计；本阶段不 commit / 不发版，发版另单。

依赖关系摘要：

- A → B：`notes.js` 新增导出（`actionableOpenNotes` 等）必须先存在；B → A：`state.notes` 消费方是 C，C 可先按形状编码，集成时需 A 落好。
- B → C：`'milestone-reminder'` 类名与中文标签 / 开关默认值由 B 的 rules 与契约固定，C 镜像；client 产物不 import 服务端文件，必须照抄同一份清单。
- C → A/B（测试）：UI 测试读取 `state.notes` 形状、设置页清单，依赖 A/B 接口最终一致；契约已钉死，可并行写。
- 运行时顺序：B turn-stopping 捕获最终回复并归约 pending 候选 → B 下一个 pre-step 自增 `stepSeq`、取冷却、调用 `injectWithAudit` → `injections.jsonl`；与 A 的 state route 无关（不写 state）。（⚠️ **已被 2026-12-19 提醒与双语关键词方案最终口径取代**：现行 turn-stopping 命中后先判冷却，冷却中命中当场丢弃、不写待发也不留内存候选；冷却满足后的新命中只存内存等紧接的下一模型步，pre-step 读后即删、预检资格并经统一出口注入一次；另按待提醒注入一次性未过提醒、更新未过水位；见 requirements-reminder-bilingual-20261219.md §2。）

---

## 7. 已知不做 / 历史兼容

1. **版本 / 提交 / 发版**：不改 `package.json` 版本号、不改 `CHANGELOG.md`、不 commit、不 push、不发布、不碰 profile 与主检出；真机重载由队长在集成后安排。
2. **旧数据目录**：`data/<goalId>/exec-doc.md`、`changelog.md` 等旧文件默认**原样保留**，不自动清理、不删除、不迁移、不改写；「迁移清理」另议。旧 `plain-notes.json` 里的 `plan-hint:*` / `plan-drift:*` 键不读取、不生效、不展示、不删除。
3. **历史账本**：原始 JSONL 行一律不改写；历史 declare / amend 里的 `plan` / `execDoc` / `workItemId` 原样留；运行时读侧规范化不再暴露、不再参与任何判定 / 审批 / 渲染，后续新快照不继承。旧契约的 `acceptance` 投影 / 老式验收字符串仍按既有迁移兼容逻辑可读。
4. **不回头做旧方案兼容**：不保留 `plan` / `planPatch` / `execDoc` 的「忽略但放行」分支（白名单直接拒）；不留旧 UI 入口、旧字段、旧测试名字、旧导出做兼容壳（「删掉机制连名字一起删」）。确有非 plan 价值的旧用例（canonical milestones 接受、claim 批准等）迁移到 `test/milestone-contract.test.mjs`，不重复计数。
5. **提醒不做的事**：不调模型判断完成（纯确定性句子 + 共有实词线索）；不读 reasoning / 工具输出 / planSourceText / 持久化日志兜底；不自动 `accept`、不改契约 / 账本 / 不写 note；不阻断工具或 turn、~~不排队补发~~（⚠️ **最终口径（2026-12-19 提醒与双语关键词方案）**：冷却中命中当场丢弃、不落盘待发、不排队、不补发，只在紧接的下一模型步处理新的命中；见 requirements-reminder-bilingual-20261219.md §2.1）；不列全部待办清单；不提醒已勾 / 已豁免 / 非 active 目标；不做跨会话聚合冷却；不做按标题以外的语义同义词扩展；提醒文案本身仍为中文固定文案（关键词判定中英覆盖见新文档 §5 / §6）。
6. **临时物口径边界**：只排除 `source === 'temp-artifact'` 且全部非空 `cue.paths` 在 `os.tmpdir()` 下的 note；工作区 `docs/` 的 temp-doc、工作区其它临时文件、用户明确要求记的 note 不在排除范围。自动 settle 用固定 done 理由留痕，不删原事件、不静默丢账。
7. **其它保留不动**：账本分片 30 天保留 `runLedgerRetentionOnce`、pending-settle 清理、原生目标同步、审批闸（对 allow/deny/验收）、note / 召回 / 发送器 / 设置页其余开关与卡片、`plain-notes` 其它既有用途（若有）均不在本次移除范围；`locale/**` 不新增 key（中文标签在 client 卡片常量内与现有一致）。
8. **真机验收**：本契约与代码实现阶段不执行重载；UI 真机验收在集成 / 队长重载后进行并留证据。

---

## 8. 与现行代码的冲突 / 需要队长注意的点

1. **`src/ledger.js` 需要纳入 impl-A 写区（原 E 列表未点名）**：现行 `normalizeContract()` 返回 `plan`（读基线 / 入参），`contractOfEntries()` 依赖 `migrateAcceptanceToMilestones` 的 `...rest` 会把旧 `plan` 带回运行时契约；若不改 ledger.js，旧账本的 plan 会继续出现在 `state.contract.plan` 并被下一次 amend 快照继承，违背「不再读取 / 生效 / 展示」。本契约把它归 impl-A（只做去 plan 规范化，不改账本格式），请队长在派发时确认；`rules.js` 侧 `migrateAcceptanceToMilestones` 的去 plan / execDoc / workItemId 由 impl-B 做（跨 A/B 协同，互不重叠）。
2. **`test/plan-hint-drift.test.mjs` 归 impl-B，不归 A**：它虽然以 `plan-` 开头，实际 import `src/index.js` + `src/rules.js`（B 写区），测的是 turn 末漂移抽取与 rules 纯函数。B 删除该文件（或先改写为移除守卫后按新名落盘）并新增 `test/plan-runtime-removal.test.mjs`。
3. **`test/t245-data-cleanup.test.mjs` 归 impl-B**：它测的 `runChangelogCleanupOnce` 实现位于 `src/index.js`（B 写区）；功能按用户拍板删除，测试必须删除或改写为「启动不再清理旧目录」的守卫，不能保留期待删除旧文件的断言。
4. **测试引用与源码归属错位**：`goal-contract.test.mjs`、`goal-item.test.mjs`、`goal-lifecycle.test.mjs` 由 A 管测试但引用 `index.js` 的 `shouldSyncChangelog`（B 删除实现）；`injection-zero.test.mjs` 由 B 管测试但引用 `buildSessionStatusLine` 的 `planVersion`（B 同时改 rules/index，自洽）；`client-fetch-dedupe.test.mjs` / `lane-ledger-count.test.mjs` 由 C 管测试但涉及 `state-route.js` 的裁剪字段（A 保持 `entryTotal` / `entriesTruncated` / `allEntries` 语义不变，只新增 `state.notes`）。三方按表协作，不改对方源码。
5. **`workItemId` 不仅在 `tools.js`，也在 `rules.js` 契约规范化里**：现行 `normalizeContractMilestone` 白名单 / `tolerantContractMilestone` / 迁移默认输出均带 `workItemId`。只删 tools 的参数会残留 / 旧账本读侧仍暴露。契约已要求 B 在 rules 写侧删除、读侧容错忽略；验收 grep `workItemId` 在 `src` 零命中（旧账本原始数据除外，磁盘数据本身不在 `src`）。
6. **`migrateAcceptanceToMilestones` 的 `...rest` 陷阱**：仅删 `plan:` 那一行不够，旧 contract 的 `plan` 键还在 `rest` 里。B 必须显式从返回对象剔除 `plan` / `execDoc`（按白名单重建 `objective/allow/deny/milestones` 即可）；A 的 `normalizeContract` 同步删 `plan`。两处都做才能保证干净的「历史原样留、运行时不读」。
7. **`runtime-removal` 与状态行 `planVersion`**：现行 `index.js` 约 12318 行给 `buildSessionStatusLine` 传 `planVersion: statusContract?.plan?.version`，B 必须同时删该调用处与 rules 内输出分支；A/B 边界不重叠（rules/index B，status 工具 A）。
8. **共享 helper 依赖顺序**：A 的 `src/tools.js` / `src/state-route.js` 要 import B 在 `src/notes.js` 新增的 `actionableOpenNotes`；并行期间 A 的定向测试在 B 未落该导出前会暂时 `SyntaxError`，这是预期集成依赖，不是 A 改用本地副本的理由。建议队长让 B 先提交（工作树落盘）notes.js 导出，再让 A 跑定向测试。
9. **旧测试批量删除导致覆盖迁移**：`plan-contract.test.mjs` / `plan-approval-gate.test.mjs` 中仍有非 plan 的核心用例（canonical milestones 真相应、claim 改动批准、批准后落库、冲突字段拒绝等），A 删除前必须迁入新 `test/milestone-contract.test.mjs`，不能连带丢失审批覆盖；其余纯已删模块测试可整文件删。
10. **state.notes 顶层键数**：§2.3.4 列表实为 8 个顶层键（`id/text/status/source/cue/surfacedCount/createdAt/legacy`）；文中已注明，实现 / 测试以此为准，避免把 `cue` 内部键误算成顶层键。
