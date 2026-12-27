# 目标提醒 B+C 与宿主 0.4 小兼容 —— 最终集成与交付报告（t6 · 2026-12-26）

| 字段 | 内容 |
| --- | --- |
| 日期 | 2026-12-26 |
| 结论 | **通过（可交付本地分支；未发布、未推送、未改版本号、未重启）**。t1/t2 复审与修复闭环有据，t3/t4/t5 三份独立验证全部通过且无阻塞发现；本报告登记全部已知低危/残余，不把跳过当通过。 |
| 工作树 | `plugins/dsh-goal-contract/.agents/worktrees/dsh-093a788e-c150`（分支 `dsh-093a788e-c150`，本地分支，未 push） |
| 版本 | 插件 `dsh-goal-contract` **0.5.8**（`package.json` `version` 未改；`peerDependencies["@deepseek-ai/schemastery"] = "^3.18.4 || ^3.20.2-alpha.3"`；`engines` 未改；无 `auxiliary-model`） |
| 本报告入库前最终 HEAD | `7f0ea33`（`7f0ea33af8a5e17f9cfadfd6f1142497d3cda210`，`docs(measurements): record independent UI replay verification for goal-reminder BC (t5)`） |
| 恢复点 / 起始读数 | 恢复点 `6354de0`（`feat(goal-contract): recover B+C recovery point after worktree incidents`）；工作树恢复时基线 `76f8687`，之后由本轮后续提交推进至 `7f0ea33` |
| 被测最终树 | `7f0ea33` 的 `git clone --no-hardlinks` 隔离副本（scratch，只读对照；全量/定向均不在活工作树运行） |
| 三份独立验证报告 | [t3 全量回归](./task-reminder-bc-fullsuite-20261226.md)（`575e373`）、[t4 对抗/边界](./task-reminder-bc-adversarial-20261226.md)（`2518908`）、[t5 回放](./task-reminder-bc-ui-replay-20261226.md)（`7f0ea33`） |

> 读数口径：早期消息里出现过的 `3524 / 3522 / 2` 是 t2 复审在 t8 新增反证用例之前的中间读数；最终收口读数为 **tests 3525 / pass 3523 / fail 0 / skipped 2**（t3、t9、t6 三次独立隔离全量一致），见 §4.1。

---

## 1. 交付摘要（用户可见变化）

### 1.1 B：里程碑提醒改由「可观察的状态变化」触发

- **就绪提醒（任务/验证事件达标）**：AgentTeams 绑定任务全部 `completed` 且质量任务（`requirements` / `review` / `verification`）`verdict` 为空或 `pass` 时，在下一模型步通过既有 `injectWithAudit` 注入一次「已达标·待确认」就绪提醒；点名目标与任务证据，只读、只提醒。父节点按 §1.2 节点口径。
- **极短进度行**：每回合首个模型步、且状态指纹变化后注入一行（≤120 Unicode 码点）的进度摘要（含录取的未勾项与就绪项）；同指纹不重复，不占提醒冷却。
- **陈旧兜底**：目标仍 active、仍有未勾项、连续 16 个模型步没有验收更新且距上次提醒注入也 ≥16 步，带未勾清单提醒一次；之后每 16 步最多再提醒。只提醒，不写账本。
- **状态化冷却、事件不丢**：就绪事件先持久化为 `readyPending`，冷却中不丢；冷却满足且仍成立才提醒，提醒后记入 `readyNotified`，同一目标同一任务签名只提醒一次；目标被勾/豁免/不再就绪/任务签名变化后才作废或作为新事件。暂未轮到的待发项留在 `readyPending`，后续再提醒。
- **统一开关与审计**：三类新注入共用设置页「里程碑更新提醒」总开关与审计 `class: "milestone-reminder"`；关掉时审计 `injected:false` / `chars:0`、不注入、不更新冷却、不补发。
- **旧路径退场**：运行层不再因最终回复「已完成/测试通过」等完成句触发里程碑更新提醒；旧内存命中、步数/回合双冷却、冷却中命中当场丢弃、固定泛提醒不再驱动运行层（旧纯函数仅作旧导出兼容保留）。

### 1.2 C v1：只读识别 + 证据线索 + 待确认，绝不自动 accept

- **数据源只读**：读当前根会话工作区 `<workspaceRoot>/.agent-teams/<teamId>/team.json`（默认状态目录，不递归 `archive/`，不写/不改/不锁，不调用 AgentTeams 工具）。选 `captainSessionId === 当前根会话` 的有效团队中 `createdAt` 最大者；坏 JSON/超长/不可读/无工作区等全部降级为现行行为，不报错。
- **绑定**：任务 `coverageOf: string[]` 每项按「验收键 `m1/a1` → 里程碑 id `m1` → 规范化后精确标题 / 精确验收原文」解析；已勾/豁免/非 pending 的引用忽略；一个目标可绑定多个任务。
- **判据**：目标仍未勾、未豁免、未结案且 active+started；绑定任务非空且全部 `status === "completed"`，每个 `verdict` 为空或 `"pass"` ⇒ **ready，标签逐字「已达标·待确认」**；任一任务 failed/cancelled 或 completed 但 verdict 非空且非 pass ⇒ blocked；任一任务未完成 ⇒ pending。`pending` / `blocked` 不给达标标签；失败任务只阻止它绑定的目标，不污染其它目标。
- **用户可见位置**：
  - `goal_milestone(action:"list")`：原有输出之后追加任务联动块；叶子/无子项独立里程碑 ready 行是紧凑单行——`- [已达标·待确认] <targetKey> <标题> — 任务 <ids> 已通过；证据线索：<path> → <pointers>；下一步：<可照抄的 goal_milestone(action:"accept", …) 调用>`；结构化 `taskReadiness.items[].evidenceHints[]` 给 `path`/`pointer`/`status`/`verdict`/`outputExcerpt`/`fields`。每个 ready 行 ≤300 码点、整块 ≤2000 码点；超长按码点收紧并注明 `（详见结构化 taskReadiness）`，不切坏代理对，不输出 `output`/`commandsRun` 正文。
  - `goal_lifecycle(action:"declare")` 成功回执追加 `bindingGuidance`（与 `TASK_BINDING_GUIDANCE_TEXT` 逐字一致）并在 `message` 末尾追加；失败/拒绝不加。它只引导在任务 `coverageOf` 里写绑定，不改 AgentTeams。
  - **面板徽章**：state 载荷带 `taskReadiness`，客户端仅在目标 `state === "ready"` 且完整 `label === "已达标·待确认"`（即 `nodeOnly !== true`）的未勾/未豁免目标旁显示完整徽章；`pending` / `blocked` / 缺字段 / 坏载荷不显示；`checked`、计数、进度条、`acceptance-done/pending` 与 `toggleAcceptance` 写回一字不改。
  - **父节点口径（t1-B / t5-F1 同一处）**：父里程碑 `m1` 级绑定通过但其下仍有未勾验收子项时，结构化项 `state:"ready"`、`nodeOnly:true`、`pendingChildKeys` 列出子项、**`label:""`**；面板不给完整徽章、进度行 `readyCount` 不计父节点；`nextStep` 只写节点口径（要求逐条验收子项、不引导 accept 整条父里程碑，不带「（已达标·待确认）」括号注记）；list 父节点行只用节点专用标签 **`[节点绑定已通过·子验收未勾]`** + 逐字 canonical `item.nextStep`，整行不含完整达标标签 /「已达标」「待确认」字样 / 整条 accept 模板。**唯一可由父节点出现「（已达标·待确认）」措辞的是 pre-step 就绪提醒正文**里带「仅指该节点 / 其下未勾验收子项 … 仍未勾 / 无整条父里程碑 accept 模板」限定的节点专用通知句（契约 §5.1.5；t7 `99607de` 在 requirements §4.3 末与 §4.5 写成唯一裁决，中英 README 同步）。
- **绝不自动写**：C 不调用 `goal_milestone(action:"accept")`、不写账本 / `checked` / 计数 / 面板勾选写回；`ready` 仍计入未勾项，仍可触发陈旧兜底；验收永远走既有机器判据 / 验收员 / 用户确认。

### 1.3 宿主 0.4 小兼容与边界

- `peerDependencies["@deepseek-ai/schemastery"]` 从 `^3.18.4` 放宽为 `^3.18.4 || ^3.20.2-alpha.3`：旧宿主（3.18.4–3.x 正式版，含本机 desktop 3.20.0 / web 3.18.5）与 0.4.0-alpha.1/alpha.2 的 `3.20.2` 预发布族同时被覆盖。
- 新会话事件 `environment/change`：补兼容回归测试——投影 `apply` 对未知事件原样返回、会话日志解析不受污染、运行层不推进步数/冷却/就绪状态、不写注入审计；后续正常事件流仍工作。
- **不接 `auxiliary-model`**（无新依赖/配置/工具/模型调用）；**不改版本号（仍 0.5.8）**、不发布、不推远端、不重启宿主、不改主检出、不写 `.agent-teams`。
- 历史红线：`src/auto-check.js` 未复活，旧名活代码零引用；不伪造已勾选。

---

## 2. 恢复提交链与完成范围

恢复点与后续本地提交（`git log --oneline`，全部在本地分支 `dsh-093a788e-c150`，未 push）：

| 提交 | 说明 |
| --- | --- |
| `98c984b` | `wip(goal-contract): snapshot 0.5.8 working tree before acceptance automation`（事故前 wip 快照，非本轮交付） |
| `6354de0` | `feat(goal-contract): recover B+C recovery point after worktree incidents`：事故后恢复点，承载 B+C 全量实现、文档、兼容测试与守卫（`src/task-readiness.js` 新增、`milestone-reminder.js` v3、`tools.js` / `state-route.js` / `projection.js` / `client.js` + `dist/client.js` 接线、`index.js` 重写与 `host-0-4-compat.test.mjs` 等） |
| `8eeffdb` | `docs(goal-contract): align readyCount wording and register t5 F3/F4 boundaries (t11)`：对齐 `readyCount` 口径、登记审计遗留边界（`t5-F3/F4`） |
| `1617dd8` | `fix(goal-contract): align parent ready rows with canonical nextStep and cap ready lines at 300 codepoints (t2/t21)`：列表父节点行 / 每行 ≤300 码点实现与正反例 |
| `269a29d` | `test(goal-contract): retire dormant untracked-file exemption in t198 guards (t19 closeout)`：撤掉临时未跟踪文件豁免并加反证 |
| `76f8687` | `docs(goal-contract): clarify readiness notice lists only pending-ready items (t12)`：就绪提醒正文只列当前未提醒的待发项（收口 t6-F2） |
| `e61d678` | `test(goal-contract): anchor exemption evidence lines to current src and require registered word; note removed mechanism name (t8)`：收口 t2-F1/F2 |
| `99607de` | `docs(goal-contract): align list row templates with compact render and split parent wording scopes (t7)`：收口 t1-A/B/C/E，唯一裁决入文档 |
| `575e373` | t3 独立全量报告入库 |
| `2518908` | t4 独立对抗/边界报告入库 |
| `56b98c3` | `docs(goal-contract): align section 9 retired-symbol check with comment-stripping live-code guard (t10)`：收口 t4-L1 文档口径 |
| `7f0ea33` | t5 独立回放报告入库（本报告入库前 HEAD） |
| 本报告提交 | 仅 `docs/measurements/task-reminder-bc-integration-20261226.md`，由 t6 本地提交；提交 id 见队长回报 / `git log -1` |

完成范围：原恢复任务（t1–t9 那批 B+C 实现、测试与文档收口）的产物已在 `6354de0` 及其后的本地提交中；第四支团队续完复审与收口：t1（复审 A）、t2（复审 B）、t7（文档收口 `99607de`）、t8（守卫小修 `e61d678`）、t9（复审 t8，pass）、t3（独立全量，pass，`575e373`）、t4（独立对抗/边界，pass，`2518908`）、t10（文档小修 `56b98c3`）、t5（独立回放，pass，`7f0ea33`）与 t6（本报告）。

---

## 3. 审查 / 复审闭环

| 任务 | 执行者 | 结论 | 关键读数与处置 |
| --- | --- | --- | --- |
| t1 复审 A（列表修复 `1617dd8`） | reviewer-3 | **通过**（F3/F4 实现通过；附口径问题，交上游收口） | 隔离副本定向 `tests 202 / pass 202 / fail 0`（run-summary exitCode 0）。详见 §3.1 |
| t2 复审 B（守卫收口） | reviewer-1 | **通过**（守卫本体）；另报 1 条 medium F1 + 1 条 low F2 | 当时隔离全量 `3524 / 3522 / 2 / 0 fail`（t8 加用例前的中间读数）；6 文件守卫子集 `251 / 251`。F1/F2 → t8 → t9 通过 |
| t8 小修（`e61d678`） | implementer-4 | 完成 | 仅 `test/universality.test.mjs`、`test/mechanism-guards.test.mjs`（+99/-7）；沙箱定向 `28 / 28`、exitCode 0、cleanup ok；反证：行号漂移、登记词换错、原文缺词均报红 |
| t9 复审 t8 | reviewer-1 | **通过（verdict=pass）** | 隔离全量 `3525 / 3523 / 0 fail / 2 skipped`；`universality + mechanism-guards 28/28`；10 条证据行逐条真址 + 含登记词；两条自建反证当场红；F2 仅保留原因注释、无恢复豁免/机制；留 N1 low 建议 |
| t7 文档收口（`99607de`） | implementer-1 | 完成 | 仅 requirements + 中英 README（+39/-20）；t7 报文档守卫 `34 / 33 pass / 1 skipped / 0 fail`（无 `@deepseek-ai/cordis`） |
| t10 文档小修（`56b98c3`） | implementer-1 | 完成 | 仅 requirements（+8/-1）；T6-L2 `1 / 1 pass`；文档守卫 `48 / 47 pass / 1 skipped / 0 fail` |

### 3.1 t1 复审 A 的发现与闭环

- **通过项**：① 父节点 ready 行 nextStep 取 canonical `item.nextStep`（clean 形态逐字相等）；旧形状括号注记被剥离、旧「通过，但其下」归一为「通过；其下」；敌意 nextStep（含完整达标标签/`action:"accept"`）走同口径派生兜底；父节点行标签 `[节点绑定已通过·子验收未勾]`，全行不含「已达标」「待确认」、`action:"accept"`；叶子/无子项独立里程碑保持完整 `[已达标·待确认]` + 可照抄 accept nextStep。② 每行 ≤300 码点（实测对抗夹具最大 = 300），长 nextStep / 20 长任务 id / 长路径+pointer / 200 emoji 标题 / 敌意 targetKey 均按码点截断且 `isWellFormed`；超长统一以 `…（详见结构化 taskReadiness）` 收尾，保留任务依据、证据路径+首个 pointer、可执行调用开头+定位参数；结构化 10 项全量保留（9 行渲染 + 1 条溢出提示），整块实测 1985 ≤2000；不含正文/敏感尾部。
- **A medium（文档/实现口径不一致）**：requirements §4.5 旧行模板（带「看 output / acceptanceResults / commandsRun…」提示、旧父节点模板）与 README 中英仍写旧模板；实现已紧凑化。→ **t7 已收口**：§4.3/§4.4/§4.5 与中英 README 对齐实现，旧模板删除并注明 C-low。
- **B medium / t5-F1 medium（同一处）**：`src/task-readiness.js:1034 buildTaskReadinessNotice` 父节点行仍带完整「已达标·待确认」措辞，与列表/徽章/进度行口径冲。→ **按 t7 文档唯一裁决登记为口径差异（非阻断，不是漏改）**：pre-step 就绪提醒正文是带「仅指该节点 / 其下未勾验收子项仍未勾 / 无整条父里程碑 accept 模板」限定的通知句，契约 §5.1.5 明文保留；list 行、徽章、`nextStep`、`label`、`summary` 一律禁父节点完整达标标签、不引导 accept 整条父里程碑。两处用途不同，不改生产代码或测试。
- **C low**：ready 行不再在文本里提示「看 output / acceptanceResults / commandsRun 等实际非空字段」。→ **t7 登记为 C-low 文案收窄，非证据能力丢失**：结构化 `evidenceHints[].fields` 仍逐任务给实际非空字段名子集，`outputExcerpt`/`pointer`/`path`/`nextStep` 全量保留；不回退实现。
- **D info 残余**：叶子 ready 项在坏载荷下 `nextStep` 为空/缺失时行尾为「下一步：」空值且不加 `（详见结构化 taskReadiness）`（截断标记 false）；canonical 正常路径不会产生空 nextStep，仅注入/坏载荷可能，本轮不改。
- **E info**：父节点标签字面量三处不一致（旧 requirements「[节点绑定通过]」/ 任务书 / 实现与测试「[节点绑定已通过·子验收未勾]」）。→ t7 与 README 统一为实现字面量。

### 3.2 t2 复审 B 的发现与闭环

- **通过本体**：守卫收口——窄豁免 256 格扫 0 违规、豁免 10 格 4 文件；t198 零引用 33=白名单 33（外 0）、只测试用 67=白名单 67（外 0）；未跟踪 new-file.js 导出仍报零引用 2 个；T-A6 与 lane ① 均过。
- **F1 medium**：`test/universality.test.mjs` 里 `src/tools.js` 的 3 条证据行号漂移 85 行（登记 4844/4913/6109，实际 4929/4998/6194），且 `validateEcosystemExemptions` 不校验原文 ⇒ 静默通过。→ **t8 `e61d678` 修复**：3 条漂移证据行按真实原文更新为 4929/4998/6194（原就正确的第 1 条 4466 保留）；`validateEcosystemExemptions` 可注入 registry 并回登记行号原文，按该文件登记词逐词大小写敏感 `includes` 校验，证据摘录本身也须含登记词。→ **t9 复审通过**（含两条自建反证红），留 N1 low 残余。
- **F2 low**：`test/mechanism-guards.test.mjs` 旧机制名注释需说明保留原因。→ **t8 `e61d678`** 在注释下一行追加「保留原因：解释已移除的临时豁免，非活跃机制 —— 旧名只用于说明删除前的口径，不得据此恢复豁免/机制。」未恢复任何机制/豁免（`PENDING_UNTRACKED`/`identifierOccurrences`/`PENDING_SELF_USE_ROWS` 全仓 0 命中）。→ **t9 核对通过**。
- **F3 计数口径**：`3524 / 3522 / 2` 为 t8 加反证用例之前的读数；最终以 t3、t9、t6 的一致读数 `3525 / 3523 / 2` 为准（见 §4.1）。

### 3.3 t9 复审 t8 的遗留建议（N1 low，新发现）

- N1：豁免证据摘录只校验「含该文件登记词」，未校验摘录文字与源码原行逐字一致。属低优先级加固建议，本轮不改代码，登记为已知低危残余。

---

## 4. 独立验证与最终复跑读数

### 4.1 独立验证三份报告（均存在、均 verdict=pass）

| 任务 / 执行者 | 结论 | 主要读数 | 报告 / 提交 |
| --- | --- | --- | --- |
| t3 · verifier-1 | **pass**（独立全量 + 范围/泄漏/文档） | 隔离 `git clone --no-hardlinks`（含 `.git`）全量 `node --test test/index.js`：**tests 3525 / pass 3523 / fail 0 / skipped 2 / todo 0 / cancelled 0**，`duration_ms 110689.2824`，run-summary exitCode 0、cleanup.ok true。基线 `6354de0` 同入口：tests 3521 / pass 3519 / fail 0 / skipped 2，exit 0 ⇒ 本轮净增 4 条用例、零失败。2 条 skipped 名称/原因与基线逐字相同（环境性：P2 临时调研样本不可用；本机无 `@deepseek-ai/cordis`），不计入通过。相对 `6354de0` 改动仅 9 文件（`src/tools.js`、4 个 test、requirements、中英 README + 本报告）；version 0.5.8；无 data/tmp 残留、无主检出泄漏、未 push/未改版本/未动 `.agent-teams`。含报告副本的文档守卫 tests 41 / pass 41 / fail 0 / skipped 0，exit 0。 | [task-reminder-bc-fullsuite-20261226.md](./task-reminder-bc-fullsuite-20261226.md) · `575e373` |
| t4 · verifier-2 | **pass**（B+C 对抗/边界/父子/开关/0.4 兼容，不改生产代码或测试） | 自建对抗探针 **29/29**；定向 10 套件 **162/162**；干净副本全量 **3525 / 3523 pass / 0 fail / 2 skipped**；7 例变异反证全部当场转红（证明探针有判别力）。覆盖 coverageOf 别名/歧义/父子互不传染/缺字段；状态矩阵 completed+空或 pass→ready、needs_revision/reject/failed/cancelled→blocked、pending/claimed/in_progress→pending、一票否决不污染其它目标；父节点 nodeOnly（label 空、无 accept 模板）；就绪只提醒一次/签名变化再提/冷却 4 不丢 readyPending/开关关闭 suppressed 不补发且不更新 `lastInjected*`/不可注入保留事件；陈旧 15→16 到点；进度行 ≤120 码点且回合首步+指纹变化才发且不占冷却；不自动 accept/不改账本/不写 `.agent-teams`；schemastery 两段 peer、`environment/change` 三路安全、无 auxiliary-model；旧完成句/旧 auto-check 名零回流。1 条 low（L1）+ 3 条 info 残余（L2–L4），见 §5。 | [task-reminder-bc-adversarial-20261226.md](./task-reminder-bc-adversarial-20261226.md) · `2518908` |
| t5 · verifier-3 | **pass**（状态载荷→客户端徽章回放、工具文案可执行性、提醒/开关审计） | 三段自写回放（隔离副本 + 组件级渲染）：客户端徽章 **18/18**、工具文案 **10/10**、提醒/进度/开关 **13/13**。仓内定向回归（隔离副本经沙箱）：**tests 285 / pass 285 / fail 0 / skipped 0**，exitCode 0。报告入库后文档守卫 **13/13**。父节点 m1 行 175 码点、不含「已达标」「待确认」、不含 `action:"accept"`，下一步逐字等于 canonical nextStep；叶子行 256、独立里程碑行 239、pending 行 46、blocked 行 77（均 ≤300）；任务块整块 854 ≤2000，完整标签在块内只出现 2 次，`task.output` 正文 0 泄漏；`bindingGuidance` 与常量逐字一致；canonical 载荷下客户端 `summary.ready` 与徽章数恒等；父节点不进客户端 readyKeys（服务端 readyKeys 含父节点＝两处用途不同口径）；就绪提醒只提醒一次、冷却期不出；开关关着时审计行 `injected:false` / `chars:0`、reason 含「该类注入被设置页开关关掉」、且 `lastInjectedStep/At` 不推进。**未做真机 UI 实测**（详见 §5、§7）。 | [task-reminder-bc-ui-replay-20261226.md](./task-reminder-bc-ui-replay-20261226.md) · `7f0ea33` |

### 4.2 t6 最终复核（本报告入库前 HEAD `7f0ea33`）

**(a) 活工作树只读检查**

- `node src/client.js --check`（在活工作树根执行；源码已确认 `--check` 只校验不写盘）：输出 `[dsh-goal-contract] 客户端产物与源码同步（源哈希 fa24270bc234ff08）：…\dist\client.js`，退出码 **0**。执行前后 `git status --short --ignored` 均为空（clean）。
- `package.json`：`version=0.5.8`；`peerDependencies={"@deepseek-ai/schemastery":"^3.18.4 || ^3.20.2-alpha.3"}`；`engines={"node":">=24","dsh":">=0.2.1-alpha.4"}`；依赖中无 auxiliary-model；工作树无 `data/` 目录；`git status --short --ignored` 无临时物/未跟踪物。
- 主检出 `plugins/dsh-goal-contract`：分支 `master`，HEAD 仍 `ba0c9df`（未改）；其 `git status --short` 的 135 项为开轮前既有的 0.5.8 wip 状态（t3 报告 §4 已核对与本轮无关），主检出不含本轮 requirements/测量报告；t6 未对主检出做任何写入。

**(b) 最终树隔离副本定向回归（t6 自跑）**

- 一次性副本：`~/.dsh-scratch/work/goal-reminder-bc/t6-final-20261226-2015/repo`（`git clone --no-hardlinks --branch dsh-093a788e-c150`，clone HEAD `7f0ea33`；未复用旧副本，未删除任何目录）。
- 命令（在副本根执行）：

```
node test/support/dsh-test-sandbox/bin/dsh-sandbox.mjs run --owner implementer-3 --task t6-targeted -- node --test test/tools.test.mjs test/tool-descriptions.test.mjs test/task-readiness-tools.test.mjs test/universality.test.mjs test/mechanism-guards.test.mjs
```

- 读数：**tests 230 / suites 0 / pass 230 / fail 0 / cancelled 0 / skipped 0 / todo 0**，`duration_ms 4720.2054`；沙箱 run-summary `exitCode:0`、`cleanup.ok:true`、`errors:[]`（run root `~/.dsh-scratch/work/t6-targeted/20261226T121050Z-28d492da`）；外层进程退出码 0。原始日志：`~/.dsh-scratch/work/goal-reminder-bc/t6-final-20261226-2015/targeted.log`。

**(c) 最终树隔离副本全量复跑（t6 自跑，补强最新读数）**

- 命令（同一副本根执行）：

```
node test/support/dsh-test-sandbox/bin/dsh-sandbox.mjs run --owner implementer-3 --task t6-fullsuite -- node --test test/index.js
```

- 读数：**tests 3525 / suites 0 / pass 3523 / fail 0 / cancelled 0 / skipped 2 / todo 0**，`duration_ms 130205.1711`；日志中 `✖` / `not ok` 行计数 **0**；沙箱 run-summary `exitCode:0`、`cleanup.ok:true`、`errors:[]`（run root `~/.dsh-scratch/work/t6-fullsuite/20261226T121117Z-f58bb2fb`）；外层进程退出码 0。原始日志：`~/.dsh-scratch/work/goal-reminder-bc/t6-final-20261226-2015/fullsuite.log`。
- 与 t3（`99607de`，`3525 / 3523 / 0 / 2`）、t9（`99607de`，`3525 / 3523 / 0 / 2`）两次独立全量一致。`99607de` 之后只有文档/报告类提交（`575e373`、`2518908`、`56b98c3`、`7f0ea33`、本报告），没有生产代码或测试改动。

**(d) 收口时提交范围核对**

- `6354de0..7f0ea33` 相对恢复点仅：`src/tools.js`（t2 列表父节点/≤300 修复）、`test/task-readiness-tools.test.mjs` / `test/milestone-reminder.test.mjs` / `test/mechanism-guards.test.mjs` / `test/universality.test.mjs`（正反例/守卫）、`docs/requirements-reminder-bc-20261226.md` + `README.md` + `README.en.md`（文档收口）、三份独立验证报告。不涉及 `package.json`、`cordis.patch.yml`、`dist/client.js`、`.agent-teams/`；版本仍 `0.5.8`。
- 本报告入库前活工作树 `git status --short --ignored` 为空；t6 只新增本报告文件并仅提交它，不改生产代码/测试、不重复已完成的实现、不删除/清理任何文件。

**(e) 文档守卫（含本报告入库内容）**

- 见 §4.3。

### 4.3 含本报告的文档 / 一致性守卫读数

t6 在隔离副本 `~/.dsh-scratch/work/goal-reminder-bc/t6-final-20261226-2015/repo`（clone @`7f0ea33`）把本报告复制进去并 `git add` 纳入该副本索引（只影响 scratch 副本），然后经共享沙箱运行文档/一致性守卫：

```
node test/support/dsh-test-sandbox/bin/dsh-sandbox.mjs run --owner implementer-3 --task t6-docguard-final -- node --test test/docs-exempt.test.mjs test/temp-doc-gate.test.mjs test/measurements-claims.test.mjs test/line-endings.test.mjs test/universality.test.mjs test/mechanism-guards.test.mjs
```

读数：**tests 55 / suites 0 / pass 55 / fail 0 / cancelled 0 / skipped 0 / todo 0**；沙箱 run-summary `exitCode:0`、`cleanup.ok:true`、`errors:[]`；外层进程退出码 0；日志无 `✖` / `not ok` 行。读数在最终文本入库前复跑一致；原始日志：`~/.dsh-scratch/work/goal-reminder-bc/t6-final-20261226-2015/docguard-final.log`（首轮 `docguard.log` 同为 55/55）。

本报告文件字节核对：`CR=0`、纯 LF、无 BOM（`line-endings` 守卫在纳入索引的副本里通过）。加上本报告后，文档读数/出处守卫（`measurements-claims`）、文档豁免/临时文档守卫、行尾守卫、零引用豁免守卫与已删机制名守卫全绿。

---

## 5. 已知低危、残余风险与口径裁决（全部登记，不隐去）

> 下面把「实现审计遗留 t5-F3/F4」与「独立验证三（verifier-3）的 F1/F2/F3」分开列名，避免同名混淆。没有任何未关闭的阻塞或 medium 缺陷：被标 medium 的要么已修复（t2-F1），要么是已按契约裁决的口径差异（t1-B = t5-F1）。

| 编号 | 级别 | 状态 | 说明 |
| --- | --- | --- | --- |
| t1-B = 验证三 t5-F1 | medium（口径差异，非缺陷） | **已按契约/t7 唯一裁决登记，非阻断** | `buildTaskReadinessNotice`（`src/task-readiness.js:1034`）就绪提醒正文父节点行仍含「（已达标·待确认）」，与 list 行/徽章/进度行的父节点禁令不同；契约 §5.1.5 要求正文保留带「仅指该节点 / 其下未勾验收子项仍未勾 / 无整条父里程碑 accept 模板」限定的通知句，t7 `99607de` 在 requirements §4.3 末唯一裁决；不改代码、测试、不回退。 |
| t2-F1 | medium | **已修复并复审通过** | 3 条豁免证据行号漂移（4844/4913/6109 → 实际 4929/4998/6194）+ 不校验原文；t8 `e61d678` 对齐并校验登记词/摘录含词，t9 复审 pass（含两条反证红）。 |
| t2-F2 | low | **已修复** | 已删机制名注释补保留原因（t8），t9 核对无恢复豁免/机制。 |
| 验证三 t5-F2 | low | 已知低危，登记不改 | **敌意载荷下** `summary.ready=4`、可见徽章=1、差 3：客户端净化层不知道契约勾选/豁免态，徽章按渲染时契约行过滤挡住、计数不过滤。canonical 载荷（服务端可信产出）下两者恒等（徽章 2 = summary.ready 2），不夸大。 |
| 验证三 t5-F3 | info | 按设计，登记 | 服务端 `readyKeys` 含父节点 m1，客户端净化后不含；两处用途不同（planner 提醒口径 vs 面板徽章口径），不合并。 |
| 实现审计 t5-F3 | low | 已知低危，仅登记（`8eeffdb` 入档） | `buildMilestoneStaleReminder` 的 ready 标记用 `raw.key.trim()` 与 `readyKeys` 比对，而清单展示 key 经 `singleLine` 折叠内部空白/换行；正常 key 一致，含内部空白/换行的病态 key 可能不命中 ` [已达标·待确认]`。不改行为。 |
| 实现审计 t5-F4 | info | 已知边界，仅登记（`8eeffdb` 入档） | `currentReadyTargets` 按 `MILESTONE_STATE_TRACK_KEY_MAX = 80` 码点截断 key，而 `pendingItems` 不截；>80 码点病态 key 不计入进度行 `readyCount`、不带「下一项」就绪标记；≤80 正常 key 等价。 |
| t6-F1 | low | 基线遗留，仅登记 | `package.json` 的 `scripts` 中 `"check:env"` 键重复（现文件原行 61 指向 `scripts/close-out.mjs env`，65 指向 `scripts/env-parity-check.mjs`）；JSON 取后者，`npm run check:env` 实际只跑 env-parity-check，close-out 的 env 校验被静默遮蔽。该重复在恢复前基线 `98c984b` 已存在、非本轮引入，契约 §5.6.2 明确本轮 scripts 不动；建议后续去重并各留独立名字。 |
| t6-F2 | low（docs 措辞歧义） | **已修复（t12 `76f8687`）** | 旧措辞易误读为「全部 ready 项排在前面」；t12 统一为唯一读法：就绪提醒正文只列当前 `readyPending` 中尚未提醒的 ready 项，已入 `readyNotified` 的不再进正文，「另有 N 条」只统计本次未提醒的其余待发项；`action.notified` 取 planner 待发前列。requirements §3.4/§5.6.1。 |
| t6-F3 | low | 已知低危，仅登记不改 | 契约要求若排序出现偏差只把 builder 实际列出的前 3 个 key 标 notified；实现直接提交 planner 的 `action.notified`（`readyPending` 前至多 3 条），未与 `buildTaskReadinessNotice` 实际前 3 逐 key 核对。当前同源同序、一一对应无实害；额外一致性核对为可选防御加固，缺一致性命中时无自动对账。requirements §5.6.1 已登记。 |
| t6-F4 | info | 符合契约 | 旧完成句纯函数仅作旧导出兼容保留，运行层零引用；符合「旧导出仅兼容」边界。 |
| t4-L1 | low（文档口径） | **已修复（t10 `56b98c3`）** | requirements §9 旧符号 `git grep` 期望 0 命中未剥注释，照抄会看到 3 条历史说明注释命中（`src/index.js` 5998/11024/13594）；仓内守卫（T6-L2）按剥注释活代码判定通过。t10 改为与 T6-L2 同口径并注明注释不是回流、不删注释不改代码；实测 T6-L2 `1/1`，守卫 `48/47/1`。 |
| t4-L2 | info（残余） | 登记不改 | `status` / `verdict` 大小写敏感：`'Completed'`⇒pending、`'PASS'`/`'Pass'`⇒blocked。方向保守（不会误报达标，只会晚提醒）；契约 §4.3 只写小写 `completed`/`pass`；建议上游统一小写。 |
| t4-L3 | info（残余） | 登记不改 | `coverageOf` 标题/claim 绑定是规范化后精确相等；标点/全半角/多字差异被当未知引用静默忽略（不报错、不降级）。符合「宁可忽略也不猜」；将来可考虑 list 对「有 coverageOf 但零命中」提示。 |
| t4-L4 | info（口径说明） | 维持现状 | `readyKeys` 含父节点（真事件），list 父行用节点专用标签，进度行 `readyCount` 不计父节点；实测互不矛盾（T4-24/T4-29）。后续改动不要把三处口径合并成一处。 |
| t4-L5 | info（非缺陷） | 验证方自纠 | 验证方最初两条期望写错，被实现纠正（`readyKeys` 含父节点；别名键集合多写 `m1`），已按契约更正，不是缺陷。 |
| t9-N1 | low（新发现建议） | 登记不改 | 豁免证据摘录仍不校验与源码原行逐字一致，只校验含登记词；现有 10 条证据均真实含词，反证能抓行号漂移与缺词；逐字一致性可作后续加固。 |
| t1-C-low | low（文案收窄） | 已登记，不回退 | ready 行文本不再带「看 output / acceptanceResults / commandsRun 等实际非空字段」提示；结构化 `evidenceHints[].fields` 仍给出实际非空字段名，`outputExcerpt`/`pointer`/`path`/`nextStep` 全量保留，字段线索未丢失。 |
| t1-D | info（残余） | 登记不改 | 叶子 ready 项在坏/注入载荷下 `nextStep` 空/缺失时行尾「下一步：」为空且不加结构化指针；canonical 路径不产生。 |
| 验证三 t5 残余：真机 UI | 范围限制（非缺陷） | **未做，如实声明** | 本轮未在真实 DSH 宿主/浏览器打开目标页签、注入真实 AgentTeams 绑定并观察徽章像素/交互；「徽章出没」是 `createGoalPanel` / `readTaskReadiness` 真实现的组件级渲染回放（假 React 逐节点读数）。真实宿主上的就绪提醒注入也只做纯逻辑回放，未做「真实 AgentTeams 绑定 → 提醒落地」整链真机实测。报告 §8 已声明，不冒充真机结论。 |

---

## 6. 明确未做 / 边界

1. **不发布、不推送、不改版本号、不重启宿主、不建 tag/release note**；所有提交只在本地分支 `dsh-093a788e-c150`，版本保持 **0.5.8**。
2. **不接 `auxiliary-model`**：无新增依赖/配置/工具/模型调用；抽取模型与验收员链路原样不动。
3. **不自动 accept / 不写账本**：C 只读 `team.json`、只显示与给线索；不调用 `goal_milestone(action:"accept")`、不改 `checked`/计数/进度条/面板写回/验收闸；`.agent-teams` 永远只读，t6 不改团队状态、不删/不清任何文件。
4. **不改主检出、不动 AgentTeams 插件**：主检出 `master` 仍 `ba0c9df`；本轮只改分支工作树内已列明文件。
5. **未做真机 UI 实测**（见 §5 末行）；未在活工作树跑全量测试（全量只在隔离副本；client `--check` 只读校验在活树）。
6. **不修已知低危**：t6-F1/F3、t5-F3/F4、t4-L2/L3、t9-N1、t1-D、验证三 F2 等本轮只登记，待后续单处理；t6-F2、t2-F1/F2、t4-L1 已闭环。

---

## 7. 探针与事故摘要（四次清空、autorestart、删除护栏）

> 原始出处：队长现场记录 `incident-timeline.md`（只读，scratch 路径 `C:\Users\Administrator\.dsh-scratch\work\goal-reminder-bc\monitor-20261226\incident-timeline.md`，t6 未改）。时间均为 Asia/Shanghai (+08)。**持久化后台探针自 19:08:33 才启动：前三次没有探针原始日志落盘，只有队长现场/文件 mtime/会话事件证据；第四次有探针原始行。**

| 次数 | 时间（+08） | 证据强度与来源 | 读数摘要 |
| --- | --- | --- | --- |
| 第 1 次 | **16:20:53.006** | 队长现场记录 + 会话事件（无持久探针） | 队长会话日志 `workspace-root/change`（`2026-12-26T08:20:53.006Z`）工作根由旧工作树 `dsh-093a788e-072c` 退回主仓；随后旧工作树 072c 与主仓 `.agent-teams/goal-reminder-bc` 不存在，主仓 `.git` 的 HEAD/config/index/logs 等控制文件缺失（objects/refs/packed-refs/ORIG_HEAD 仍在）。另一会话 trial-s2a（4ec3 团队）16:20:52/16:20:58 清理命令被删除护栏拒绝日志仍在各自会话记录；16:30 左右用 `git read-tree HEAD` 重建 index 并起新工作树 111a。 |
| 第 2 次 | **约 17:40:25–26** | 队长磁盘 mtime 检查 + 队友会话日志佐证（无持久探针） | 队长约 17:50 读到 `.git/worktrees/<111a>/` 目录 mtime **17:40:25.641**、`.agents/worktrees` mtime **17:40:26**、残留空 `data` **17:41:14**；reviewer-2 17:40:53 grep 报路径不存在、implementer-3 17:40:57 编辑 `src/tools.js` 报路径不存在；旧工作树 111a 全部 src/test/docs 消失，主仓 `.git` 当时仍完整，`.agent-teams/goal-reminder-bc` 消失。 |
| 第 3 次 | **约 17:55:03–04** | 队长磁盘 mtime + 会话事件 + 同秒另一会话日志（无持久探针） | 主插件目录 mtime **17:55:03.9194842+08:00**；队长会话日志 `workspace-root/change` `2026-12-26T09:55:04.552Z`（17:55:04.552）退回主仓；主仓 `.agents`、`.git/HEAD|config|index|logs` 已缺失、objects/refs 仍在。同秒另一会话 reviewer-2（autorestart-sleep-fix，session `54d5bf59…`）在自有 scratch 的 `Remove-Item` 于 `09:55:03Z` 被删除护栏拒绝、`09:55:04Z` 收到拒绝文案；之前 17:55:02–03 队长仅在只读检索。 |
| 第 4 次 | **19:23:48.307** | **持久探针 events.jsonl 原始行**（旧 monitor pid 18204）+ sentinel + 队员会话日志 | 见 §7.1 精确读数。 |

### 7.1 第四次（19:23:48.307）精确读数

- 探针原始文件：`C:\Users\Administrator\.dsh-scratch\work\goal-reminder-bc\monitor-20261226\events.jsonl`（旧 monitor pid 18204，监听旧工作树 `dsh-093a788e-37ae`；探针只读工作区、输出全部写 scratch 镜像）。
- `2026-12-26T11:23:42.868Z`（19:23:42.868）heartbeat：`worktree:true, srcIndex:true, teamDir:true, teamFile:true, gitHead:true, gitIndex:true`。
- **`2026-12-26T11:23:48.307Z`（19:23:48.307）`ALERT-DISAPPEARED`**：`changed:["srcIndex","teamDir","teamFile"]`；`before` 六项全 true；`after:{worktree:true,srcIndex:false,teamDir:false,teamFile:false,gitHead:true,gitIndex:true}`。探针脚本 `monitor.mjs` 每 250ms 快速探活并仅在 true→false 时记 ALERT；`srcIndex` 即旧工作树 `src/index.js`、`teamDir/teamFile` 即 `.agent-teams/goal-reminder-bc` 目录与 `team.json`。
- `11:23:49.240Z` team-summary `team=<none>`；独立哨兵 `sentinel.mjs`（旧 job）输出 `SENTINEL-ALERT 2026-12-26T11:23:49.254Z missing=worktreeIndex path=…dsh-093a788e-37ae\src\index.js`。
- **同毫秒事件**：队员 reviewer-1（session `6d08d3be-f93c-4fa6-bc87-e4c9b6fc3391`）于 `2026-12-26T11:23:47.784Z` 发起 pwsh 命令（在其自有 scratch `t4-review-20261226-1930` 内 `if (Test-Path $m) { Remove-Item -Recurse -Force $m }`），**`2026-12-26T11:23:48.308Z` 收到 `Error: 停。这一步是【删除】…先挪进隔离区…`**（文末原话；其目标路径不在被清的工作树/docs）。随后 `11:23:48.312Z step/end`、`11:23:49.484Z turn/end`；此前 19:20:45–19:23:48 该队员一直在做只读评审、多轮工具调用。
- 清空结果：旧工作树 `37ae` 只剩 `data/` 目录残留；`.git/worktrees` 中该工作树注册被移除，`.agent-teams/goal-reminder-bc` 消失；主 `.git` 控制文件这次完好。
- 恢复：从已提交恢复点 `76f8687` 新建工作树 `dsh-093a788e-c150`；scratch 镜像保留 936 文件（探针日志另见 `mirror-copy` 记录，19:23 前累计 957 次复制）。新 monitor pid 14372 于 `11:28:54.889Z` 启动，`11:28:55.155Z` initial-state 见新工作树存在，`11:29:04.577Z` teamDir/teamFile 就绪；此后 events.jsonl 持续记录到本报告写作时无新 ALERT。

### 7.2 dsh-autorestart 背景读数（与删除护栏是两条线索，不单独定罪）

- `C:\Users\Administrator\.dsh\storages\dsh-autorestart\state.json`（t6 只读）：`restart.requestedAt=1798283331899` = **2026-12-26T11:08:51.899Z / 19:08:51.899 +08**，`restart.bySessionId="session-fad7b0ea-a437-4e9a-9104-9f71cf2f6531"`，`reason="the change needs a restart: the manifest of dsh-autorestart changed after this process started"`；`lastApply.at=1798283331908`（19:08:51.908 +08）`action/did="restart-queued"`；`restartPhase.phase="waiting"`，约 19:25 读数 `blocked=3`。即另一个会话（autorestart-sleep-fix，session-fad7…）在 19:08:51 请求重启宿主（更新 dsh-autorestart 到 1.2.7），排队等待空闲而被阻塞。
- `paused-teams.json`：队长约 19:25 现场读到 `goal-reminder-bc: {generation:1280, at:1798284045684 (=11:20:45.684Z / 19:20:45.684 +08), status:"pausing", sessionId:"session-093a788e-e84d-4e1f-9210-bfe38a6f614e"}`。该文件随后被 dsh-autorestart 反复刷新为新的 pausing 记录：`1798284630852` = 11:30:30.852Z、`1798285138716` = 11:38:58.716Z、`1798285260439` ≈ 11:41:00.439Z（之后仍可能刷新）；t6 约 19:39 读到的是 `at=1798285138716`（19:38:58.716）pausing。**19:20:45.684 是队长当时读到的现场值，现文件已被覆盖、不可再直接读到旧条**；本报告如实标注，不伪称现文件可读旧值。
- 关联判断：AgentTeams pause 源码说明为软暂停（取消 captain/member、写 team.json），而 worktree/team 目录具体由哪段代码删除尚未在源码层完全钉死。可复核证据是：**第四次「删除护栏拒绝结果 + 某活跃动作结束」与工作树/团队目录清空发生在同一毫秒（19:23:48.307/.308）**，且同期存在 **autorestart 19:08:51 请求重启、19:20:45 把本队标为 pausing** 的流程。两条都列为证据/待查因，**不写成已证实单一代码行删除**；前三次也分别有「另一会话清理命令被删除护栏拒绝」或工作根退回主仓的同期记录（见上表）。

### 7.3 对后续团队的现场防护（t6 遵守）

- 任何成员禁止在命令/脚本写删除动作（`Remove-Item`/`rm`/`rmdir`/`del`/cleanup/隔离区移动等）；不清理目录、只新建唯一 scratch；t6 全程只用普通 `write`/`edit` 写本报告，用 `git clone` 到新 scratch 副本，经共享沙箱运行测试（沙箱自管其 run root 清理），未在活工作树跑全量、未删除/清理任何文件。
- 一次性副本与日志留 scratch：`~/.dsh-scratch/work/goal-reminder-bc/t6-final-20261226-2015/`；探针/镜像 `~/.dsh-scratch/work/goal-reminder-bc/monitor-20261226/` 只读；`incident-timeline.md` 只读引用未改。
- t6 期间活工作树保持存在；本报告入库后 HEAD 为本报告提交（其父 `7f0ea33`），分支 `dsh-093a788e-c150`。

---

## 8. 最终结论

- **交付判定：通过。** t1–t5、t7、t9 全部 completed 且没有未解决阻塞 findings；t1/t2 复审意见均有文档收口或修复 + 复审证据；t3 全量、t4 对抗、t5 回放三份独立报告真实存在、结论均通过、读数可复核。
- **最终验证读数**：隔离全量 **tests 3525 / pass 3523 / fail 0 / skipped 2**（t3、t9、t6 三次一致；基线 3521/3519/2，净增 4 条用例零失败；2 条 skipped 为环境性且基线同款，不计入通过）；t6 定向 **230 / 230**；客户端同步 `--check` 退出码 0（源哈希 `fa24270bc234ff08`）；版本 0.5.8；活工作树 clean、无临时物。
- **交付物**：本地分支 `dsh-093a788e-c150` 至本报告提交；三份独立验证报告 + 本最终集成报告；不发布、不推送、不改版本、不重启、不接辅助模型、不自动 accept。
- **已知低危/残余**：全部列于 §5（含 t5-F3/F4、t6-F1/F3、t4-L2/L3、t9-N1、t1-D、验证三 F2 等），无隐瞒；真机 UI 未做已如实声明。
