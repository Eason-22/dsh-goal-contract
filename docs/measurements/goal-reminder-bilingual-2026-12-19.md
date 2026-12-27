# 提醒与双语关键词（2026-12-19 方案）集成实测记录

> 历史实测记录（0.5.5）：文中的「泛词 / 线索」过滤与「完成句 × 未勾项」对应口径只反映 2026-12-19 当时的「共有实词、按条匹配」旧门槛；该旧门槛已在 0.5.8 被方案 A 彻底废止（完成句本身的英文词族与否定 / 问句 / 计划排除规则仍保留），现行口径见 [0.5.8 现行需求](../requirements-milestone-reminder-trigger-20261223.md) 与中英文 README。以下正文不改写，只作历史留档。

| 字段 | 值 |
| --- | --- |
| 日期 | 2026-12-19（Asia/Shanghai） |
| 版本 | `dsh-goal-contract` **0.5.5**（`package.json` 未改、不抬版本）；源码基线 `50c0909`，本轮改动全部落在 worktree `dsh-5cea72a8-24c9` 的工作区并做一条本地提交（不 push / 不打 tag / 不发布） |
| 方案依据 | `G:/桌面/dsh-goal-contract-提醒与双语关键词完整实施方案-2026-12-19.md`；本轮唯一权威口径 [requirements-reminder-bilingual-20261219.md](../requirements-reminder-bilingual-20261219.md) |
| 环境 | Windows 10（`win32 10.0.19045 x64`）、Node `v24.22.1`、插件以源码目录 + `link:` 方式验证（worktree 内直接 import `src/index.js`）；另引用各验证任务在 WSL2 Ubuntu-22.04（Node `v24.15.0`）的复跑读数（见下） |
| 测什么 | 对照方案 §7.3 验收清单，核对①目标完成冻结 2 turn 与已完成分支文案、②里程碑更新提醒冷却丢弃与中英完成句、③空转删层 3 / `detectFrom` 档位 / 强制打断三项独立、④独立「待用户决定提醒」、⑤其余关键词双语补齐、⑥设置页/客户端/README/证据/全量回归 |
| 怎么跑的 | 在最新工作树根目录依次运行下列命令（命令原文见「二、命令与原始读数」），只读核对任务状态与 git 状态；最终实测记录写入本文件后做本地提交 |
| 结论 | **通过**：全部 verify 命令 exit 0、全量测试 0 fail、证据脚本 16/16、客户端产物同步、README 一致性通过；三路 verifier 全通过、全部 reviewer `verdict=pass` 且无未解决 blocker |
| 证据文件 | 本文件；实现与设计口径见 [requirements-reminder-bilingual-20261219.md](../requirements-reminder-bilingual-20261219.md)；各验证/审查任务的原始读数记录在 AgentTeams 任务输出与各自复跑日志中（未入库的临时日志已在此摘录关键读数） |

> 说明：本轮是**集成验收**，不修改业务源码；下方数字均为 2026-12-19 在本工作树实跑所得，未写死任何会随代码漂移的扫描读数（如错误路径 catch 数量以扫描器现算为准）。

---

## 一、本轮实现摘要

1. **目标完成后创建提醒冻结 2 个 turn（`goal-create-reminder`）**
   - `goal_lifecycle(action:"complete")` 成功写入 `complete` 时由 `onStatusChanged` 优先记下完成回合 `T`；`pre-step` 首次看到 `complete` 且无起点时以当前回合兜底记录；完成记录 `at` 变化视为再次完成并重置起点；非 complete（restart / 追加里程碑 / amend 拉回 active 等）立即清冻结。
   - `T` 回合余下模型步、`T+1`、`T+2` 静默；从 `T+3` 起重新具备资格，仍只认正偶数回合：实测 `T=3→第6回合`、`T=4→第8回合`、`T=5→第8回合`。
   - 已完成分支改用逐字《目标已完成·后续提醒》（`restart` / `goal_milestone(action:"add")` / `amend`；明确不要再把 `declare` 当新建目标），不再出现旧《目标创建提醒》文案；其它状态分支的时机与 210 码点旧文案不变。
   - `goal-create-reminder.json` 白名单 5 键（原 3 键 + `completedFreezeStartTurn` / `completedAt`），旧状态无新字段时兼容；读失败 fail-open 不提醒；开关关闭写 `injected:false` 审计并记本 turn 已评估。
2. **里程碑更新提醒冷却期命中当场丢弃（`milestone-reminder`）**
   - turn-stopping 判出「最终回复完成句 × 未勾项实线线索」后先判冷却：未同时满足 24 个模型步且 4 个 turn ⇒ 本次命中直接丢弃，不写待发、不排下次；冷却满足后的新命中只在内存等紧接的一个模型步，pre-step 再核目标资格与开关后注入一次；到点没有新命中就不发（不补发旧命中）。
   - 状态文件 v2 彻底移除 `pendingReminder`：`normalizeMilestoneReminderState` 只重建 6 键；旧 v1/v2 文件带该字段一律忽略丢弃、不恢复待发；上次实际注入时间只在真正 `injected` 时更新；开关关闭不更新冷却。
   - 未过提醒（新验收 `reject` / `reviewer-down:` / `milestone-lock:` 相关 owe）仍按原逻辑下一个模型步一次性注入、按持久水位不翻旧账，不按 24/4 冷却卡。
   - 完成句中文新增「验收通过」、否定新增「未验收通过」；英文完成 / 验收通过 / 否定 / 问句 / 切句 / 停用词 / 泛词按词边界覆盖（`All tests passed`、`Acceptance passed` 等命中；`not passed yet`、`will fix next` 等不命中）。
3. **空转口径清理 + 档位修复 + 强制打断独立**
   - `detectIdleV2` 只保留：等待态豁免 → 终态豁免 → 多窗口燃烧率（长窗 8 轮填满、无推进占比 > 0.6 且最近 1 轮无推进；迟滞 0.3）→ not-idle。层 3 证据式重复（4/3/3/6 阈值、常量、导出与分支）整条删除。
   - `decideIdleAction` 真正读取档位 `detectFrom`：`r4-hint2-stop6` 第 1–3 次 continue、第 4/5 次 hint、第 6 次 stop；默认 `r3-hint2-stop5` 第 1–2 次 continue、第 3/4 次 hint、第 5 次 stop；无限档第 3 次起每轮 hint。
   - 强制打断前三项（工具连续同错 / 循环检测 / 文本重复）保留，继续独立按设置阈值工作；空转里的旧 `goal_ask` 卡旁路整套删除。
4. **独立「待用户决定提醒」（`goal-ask-followup`，第 15 个注入类，默认开）**
   - 只看主会话 root 的最终回复**末尾 500 个 Unicode 码点**；中英关键词命中「向用户要决定」后记一条待提醒（每会话一条，新问句重置起点），落盘 `goal-ask-followup.json` 跨重启。
   - 触发（先到者）：提问后紧接的下一 turn 结束时 `turn-stopping` 只置 `dueNextStep`，下一次 `pre-step` 才注入；或累计模型步差到 12 时在对应模型步开头到期；每个待提醒只到期一次。
   - 用户先回复（含卡片回答 / 自动结算）、本 turn 或期间模型已调用 `goal_ask(action:"ask")`、当前已有挂起问题 ⇒ 清待提醒、不注入；与里程碑更新提醒共用同一次最终回复读取（两个消费者互不吃掉）。
   - 统一出口 `injectWithAudit`：`class=goal-ask-followup`、文案逐字 127 码点、审计 `reason` 固定；开关关闭仍写 `injected:false, chars:0` 并清待提醒不重试；不要求目标 active，子会话不注入。
5. **其余双语词表与设置/文档/证据**
   - 完成确认：英文肯定/否定词补齐，`not done` 先判否定，`no problem` / `not bad` 等良性短语不被误判 reject；`no problem, go ahead` 仍 approve。
   - 纯应答 `PURE_ACK_TEXTS` 补英文常用应答；明确无需处理 `NO_ACTION_PHRASES` 补英文（保留有问号不算、排除 `nothing to do with`）；用户驳回 `judgeUserReject` 补英文 explicit/vague 并排除否定语境；`isLazyAckReason` 补整句英文敷衍短语。
   - 线索停用词 `stripCueStopWords` 补英文并按词边界保护路径/文件名/带点标识符（`Send it.`/`Nothing to do.` 句末停用词可剥离，`a.js`/`Node.js`/`v1.2`/`i.e.` 不被误剥）。
   - 设置页：`INJECTION_TOGGLE_CLASSES` 14→15 类，`src/client.js` 镜像末尾 `goal-ask-followup`（label「待用户决定提醒」，默认开），`dist/client.js` 重建并与源同步；空转拦截旧「第二轮固定 ask 卡提示」说明删除并更新。
   - README 中英文、CHANGELOG 未发布条目、权威需求/旧需求取代标注与证据脚本（15→16 项）同步；README 明确中英关键词覆盖范围与边界。

---

## 二、命令与原始读数（2026-12-19 集成验收实跑）

### 1. 全量测试：`node --test test/`

```text
EXIT=0
ℹ tests 3659
ℹ suites 0
ℹ pass 3658
ℹ fail 0
ℹ cancelled 0
ℹ skipped 1
ℹ todo 0
ℹ duration_ms 104280.9004
```

唯一 skipped：`﹣ 真实 Cordis 里能挂载本插件 (0.1361ms) # 本机找不到 @deepseek-ai/cordis，跳过真实挂载`。
`goal-ask-followup.test.mjs` 的中文调研样本离线回测在本机（临时样本可用）实际运行通过：`✔ P2 中文调研样本离线回测（临时文件可用时）：32/32 正例命中、0/140 负例误报`。

### 2. 证据脚本：`node scripts/evidence-0.5.0.mjs`

```text
EVIDENCE_EXIT=0
...
[2.3] ✔ 里程碑更新提醒 / 未过提醒（软提醒文案 B 逐字不点名 + 命中不排序不截断 + 24 步/4 turn 双冷却、命中丢弃不补发 + 中文验收通过/未验收通过 + 英文完成句正反例 + 状态 v2 无 pendingReminder/v1 兼容 + 未过提醒一次性） —— 运行层：冷却中(23步)命中丢弃且无待发键=true｜到点(24步)无新命中不补发=true｜新命中且冷却满足后注入文案 B 一次并更新冷却=true｜新 reject 后未过提醒一次(不按冷却卡/不改更新冷却/水位→1)=true｜无新事件不重复=true
[2.4] ✔ 目标创建提醒 rev2（逐字新文案 210 码点 + 没有正在推进的目标的正偶数轮才注入 + 完成后冻结 2 turn 与《目标已完成·后续提醒》逐字 + 同 turn 不重复 + 旧交付证据零残留）+ Goals and milestones 系统提示段已移除 + 15 类开关顺序 —— 完成冻结/已完成分支：T=3→第6回合命中=6、T=4→第8回合命中=8、T=5→第8回合命中=8（T 回合余下步与 T+1/T+2 静默、逐字《目标已完成·后续提醒》、不出现旧创建文案）
[2.5] ✔ 待用户决定提醒（独立类 goal-ask-followup + 第 15 类开关默认开 + 逐字文案 127 码点 + 中英关键词正反例 + 尾部 500 码点 + 12 模型步或下一 turn 结束先到且只到期一次） —— 文案逐字=true（127 码点）｜独立类 goal-ask-followup 第 15 位默认开=true｜中文正/反例=true/true｜英文正/反例=true/true｜尾部窗口=true｜下一 turn 结束先到且只到期一次=true｜累计第 12 步先到=true｜用户先回复清除不注入=true
[5.2] ✔ 守卫读数（错误路径 + 裸 await） —— 通过（错误路径未表态 0 处；具体 catch 数量以扫描器现算，不在本文档写死）｜handler 裸 await 新增 0 处 / 已护栏 57 处
[5.1] ✔ 旧工具名 0 残留 —— 模型可见面里 7 个旧工具名命中 0 处
[4.1] ✔ 4 工具 14 动作 —— 注册名 goal_lifecycle(5) / goal_milestone(4) / goal_note(3) / goal_ask(2)
[4.2] ✔ 每回合 0 注入 —— 4 轮 class 计数 [0,0,0,0]

合计 16 条：16 通过 / 0 未通过
```

（脚本全量输出逐项见运行日志；此处摘录与 §7.3 直接相关的原始行。）

### 3. 客户端产物同步：`node scripts/check-client-build.mjs`

```text
CLIENT_EXIT=0
[dsh-goal-contract] 客户端产物与源码同步（源哈希 0606c7c037b2a18b）：...\dist\client.js
```

### 4. README 一致性：`node scripts/check-readme-consistency.mjs`

```text
README_EXIT=0
[dsh-goal-contract] ✓ ① 模型选型第 4 条：点名了表格里「能正常产出 JSON 的候选」中准确率最低的 DeepSeek-R1-0528（58%），「准确率最低」已限定在「能正常产出 JSON 的候选」里
[dsh-goal-contract] ✓ ② 能力表「验收可勾选（结案）」逐字引用了面板原文「还差 N 个里程碑 / 阶段没勾」
[dsh-goal-contract] README 两处措辞与同页表格 / 面板文案一致。
```

### 5. 证据与读数守卫测试：`node --test test/evidence-script.test.mjs test/measurements-claims.test.mjs`

```text
EXIT=0
ℹ tests 9
ℹ pass 9
ℹ fail 0
ℹ skipped 0
ℹ todo 0
```

### 6. 集成前各模块 verify（队长/验证任务记录汇总，均 exit 0）

- t16 前置 verify 抽样（t4 主接线记录）：`node --test test/goal-create-reminder-wiring.test.mjs test/milestone-reminder-wiring.test.mjs test/injection-toggle.test.mjs test/goal-ask-followup-wiring.test.mjs` → tests 82 / pass 82 / fail 0；`node --test test/sentinel-runtime.test.mjs test/mechanism-guards.test.mjs` → tests 78 / pass 78 / fail 0。
- t26 补修 verify：`node --test test/goal-confirm-gate.test.mjs test/shortfall.test.mjs test/milestone-reminder.test.mjs` → tests 91 / pass 91 / fail 0。
- t19/t23 交叉复跑（WSL2 Ubuntu-22.04，Node v24.15.0）：`test/milestone-reminder.test.mjs + milestone-reminder-wiring.test.mjs` → 44 pass / 0 fail；`test/goal-ask-followup.test.mjs` → 33 pass / 1 skipped（唯一 skip 是中文调研样本临时文件只存在 Windows `%TEMP%`，WSL 读不到，测试自带 skip 守卫按预期跳过，不是失败）。

---

## 三、独立验证结论（三路 verifier，均为 pass）

| 验证任务 | 范围 | 关键读数与结论 |
| --- | --- | --- |
| t7 · verifier-1 | 目标完成冻结、里程碑冷却丢弃、验收通过/双语完成句 | **验证通过（4 条验收全过）**。实跑契约命令 115/115 pass、exit 0；另跑 `goal-confirm-gate + reminder + tools` 228/228、证据脚本 16/16 exit 0。隔离副本变异验证判别力（不动工作区源码）：M1 冻结失效→7 红、M2 已完成分支改回旧文案→6 红、M5/M6 删「验收通过」/「未验收通过」→2 红、M7 清空英文完成词表→4 红、M10 冷却不丢弃（≈旧实现）→9 红、M12 完整旧行为（pendingReminder 保留并补发）→6 红。逐字核对：方案 §2.2 引文与 `src/index.js` 常量 264 码点逐字相等。 |
| t8 · verifier-2 | 空转删层 3 与档位修复、强制打断三项独立 | **验证通过**。层 3 彻底删除（`src` 全仓 0 命中 4/3/3/6 常量与 `IDLE_V2_LAYER_REPEAT`/`REPEAT_*`），等待态/终态/层 4 燃烧率保留；四档 `detectFrom` 真实生效：`r4-hint2-stop6` = continue×3, hint, hint, stop；默认 `r3-hint2-stop5` = continue×2, hint, hint, stop；`r3-hint1-stop4` = continue×2, hint, stop；不限档第 3 轮起每轮 hint。旧 `goal_ask` 卡旁路（`IDLE_ASK_CARD_PROMPT`/`idleAskCardDue` 等）已删除。 |
| t9 · verifier-3 | 待用户决定提醒独立类/状态/关键词、双语缺口与设置文档一致 | **独立验证通过**（5 条 verify 命令全 exit 0；全量 `test/index.js` 3653 pass / 0 fail / 1 skip）。中文调研集复跑 32/32 正例命中、0/140 误报（172 条全标）；新类独立、开关 15 类同序、hint 四处逐字一致、dist 哈希同步。提出 3 条不阻塞 finding：F1 `let me know` 客套英文误报 / F2 `double-check` 类请求漏报（随后由 t21 补修并 t23 复审 pass）、F3 两份旧文档仍写旧空转口径（随后由 t20/t22 清掉）。 |

---

## 四、独立审查结论（只读审查，全部 `verdict=pass`、无未解决 blocker）

| 审查任务 | 审查对象 | 结论摘要 |
| --- | --- | --- |
| t10 · reviewer-1 | 空转删层 3 / 档位 / 旧 goal_ask 旁路清理与强制打断独立（t1） | **verdict=pass，无 blocker**（只读，审查前后工作树一致）。 |
| t11 · reviewer-2 | 主接线：完成冻结 2 turn、里程碑冷却丢弃、新提醒接入 + 共享最终回复 | **verdict=pass**（附 3 条 low 非阻塞 finding，不阻断本轮）。 |
| t12 · reviewer-3 | 待用户决定提醒纯模块（中英关键词/状态/计时，t3/t21） | **verdict=pass，无 blocker**；中文沿用 172 条调研句式族，英文按词边界并收紧 `let me know` / 补请求动词。 |
| t13 · reviewer-1 | 双语完成词/否定/问句/线索与意图词表（t2） | **verdict=pass，无 blocker**；其英文否定/句号边界等 F1–F3 由 t26 补修并经 t27 复审 pass。 |
| t14 · reviewer-2 | 设置页客户端新开关行/旧空转说明删除/构建一致（t5） | **verdict=pass**（2 条 low 非阻塞；其中 `docs/settings-ui-diff.md` §5 旧句由 t28 清掉）。 |
| t15 · reviewer-3 | README/需求/CHANGELOG/证据脚本同步与双语声明（t6） | **verdict=pass（attempt 2），无 blocker**；实测证据已登记，跨平台复跑（WSL Ubuntu-22.04，Node v24.15.0）。 |
| t19 · reviewer-3 | 里程碑状态彻底移除旧 `pendingReminder` 字段与旧断言（t18） | **verdict=pass，无 blocker**；模块内该字段命中 0，旧 v1/v2 带该字段归一化后丢弃不出现在结果里，测试改写为反证。 |
| t23 · reviewer-3 | 英文客套误报与请求漏报修复（t21） | **verdict=pass，无 blocker**；三条客套复现均 false、真正选择语句仍 true，15 条请求正例 + 14 条反例全过，中文 32/32 正例与 0/140 负例不回归。 |
| t27 · reviewer-1 | 英文良性句不当拒绝、驳回词否定语境、停用词句号边界补修（t26） | **verdict=pass，无 blocker**；良性句不再 reject、混合句仍正确、15/15 真实否定仍 reject、带点标识符不被误剥；记录 N1/N2 为 low 非阻塞后续建议。 |

---

## 五、方案 §7.3 验收清单逐条核对

| 验收点 | 判据 | 本轮证据 |
| --- | --- | --- |
| 目标完成冻结 2 turn | 回放 T=3/4/5：T+1/T+2 无创建提醒，T+3 起第一个偶数轮有；restart/add/amend 清冻结；再完成重计 | `test/goal-create-reminder-wiring.test.mjs` T-GC16（T=3→6、4→8、5→8，逐字新文案）、T-GC17（旧状态无起点按首次看到起算）、T-GC18（restart/追加里程碑/amend 清冻结、再次完成重算）、T-GC19（完成记录 at 变化重置）、T-GC20（complete→amend）、T-GC21（开关关审计）、T-GC22（真实 complete 工具优先记起点）；证据脚本 `[2.4]` 同读数；t7 验证 115/115 与变异反证。 |
| 里程碑冷却丢弃 | 冷却中命中不写待发；跨 24 步+4 turn 无新命中不发；新命中才发；旧 `pendingReminder` 不补发；`stepSeq` 连续跨重启 | `test/milestone-reminder-wiring.test.mjs`（20/20）：23/24 步与 3/4 turn 边界、冷却丢弃、到点不补发、新命中才注入、旧状态带 `pendingReminder` 忽略且写回无该键、失格丢弃、重启 stepSeq 续算且无待发可捡、损坏降级、未过提醒/水位原用例；`test/milestone-reminder.test.mjs` 状态白名单 6 键反证；证据脚本 `[2.3]` 运行层读数；t19 审查 pass。 |
| 验收通过 | 「验收通过」命中，「未验收通过」绝不命中；英文完成/验收通过测试全过；中文原有样本不回归 | `test/milestone-reminder.test.mjs` 中英文正反例全过（含 `All tests passed` / `Acceptance passed` 命中、`not passed yet` / `will fix next` 不命中、词边界与问句）；证据脚本 `[2.3]` 中文验收通过/英文正反例=true；t2/t13/t7 验证通过。 |
| 空转口径 | 删层 3 后仅重复动作不再判 idle；多窗口燃烧率阈值仍成立；强制打断三项仍按设置阈值独立拦截；等待/终态豁免不变 | `test/sentinel-idle-v2.test.mjs`（层 3 删除/层 4 燃烧率阈值/等待/终态）、`test/interrupt.test.mjs` 等强制打断回归 69/69（t1 记录）、`test/sentinel-runtime.test.mjs` 62/62（层 3 删除后不判 idle、燃烧率读数真实）；证据脚本 `[2.1]/[2.2]` 空转清理 0 残留；t8 验证通过、t10 审查 pass。 |
| 空转档位 | `r4-hint2-stop6` 前 3 次不提示、第 4/5 次提示、第 6 次停；其他档位按各自设置；`detectFrom` 不再死 | `test/idle-guard.test.mjs`、`test/sentinel-runtime.test.mjs` 的 `driveIdleHint` 走层 4 + 档位 detectFrom（默认档第 10 回合首次提示）及 t1/t8 记录的四档逐轮行为；证据脚本客户端/说明同步；t8 验证通过、t10 审查 pass。 |
| goal_ask 独立提醒 | 中文 32 正/140 负回测；英文人工正反例；主会话限制、已挂起/已调 goal_ask 不触发；用户先回复不发；12 步/下 turn 结束触发一次；开关审计；与里程碑同回合互不抢 | `test/goal-ask-followup.test.mjs` 34/34（Windows 样本可用时含 32/32、0/140 回测）；`test/goal-ask-followup-wiring.test.mjs` 16/16（中英命中、反例、尾部 500、下一 turn 结束、12 步先到、用户回复/卡片回答/自动结算、goal_ask、pending 问题、独立开关、root-only、跨重启续算、坏状态、与里程碑共用同一次最终回复、审计 7 键/class/chars=127/reason）；证据脚本 `[2.5]`；t9 验证通过；t12/t23 审查 pass。 |
| 双语审计 | README/en 写明中英支持与覆盖范围；完成确认/纯应答/无需处理/用户驳回英文用例；中文旧测试全绿 | README.md / README.en.md 对应节声明中英覆盖与边界；`test/goal-confirm-gate.test.mjs`、`test/shortfall.test.mjs`、`test/sentinel-activity.test.mjs`、`test/sentinel-message-state.test.mjs`、`test/milestone-reminder.test.mjs` 英文用例与中文旧断言全过；`check-readme-consistency.mjs` exit 0；t26 补修 + t27 审查 pass。 |
| 文档/客户端/证据 | 中英 README 同步、旧说法 0 残留（历史留档注明）；设置页 15 类镜像一致；`src/client.js` 与 `dist/client.js` 一致；证据脚本全过；全量 `node --test test/` 0 fail；图谱收口 ok | README/README.en/CHANGELOG/需求/旧文档取代标注同步；`test/client-settings-toggles.test.mjs` 镜像 15 类与 hint 逐字、`check-client-build.mjs` 源哈希 `0606c7c037b2a18b` 同步；证据脚本 16/16 exit 0；全量 3659 tests / 3658 pass / 0 fail / 1 skipped（Cordis 不可用）exit 0。**CodeKG 收口**：按队长指令集成任务不自行 `start/finish`；基线 `run_id=20261219-070621-8d8178` 由队长在干净 detached worktree（`C:/Users/Administrator/AppData/Local/Temp/gc-codekg-bilingual-1505`，`50c0909`）拍摄，待本次本地提交后由队长将该临时 worktree reset 到新 commit 再 `finish` 对照基线收口；本条不在本记录中预先声称 ok。 |

---

## 六、改动范围、版本与提交检查

- **版本**：`package.json` 未修改（`git diff -- package.json` 为空），`version` 仍为 **0.5.5**；无 BOM（读取 `package.json` 前 3 字节非 `EF BB BF`）；不改版本号、不 push、不打 tag、不发布。
- **改动范围**（`git status --short` 核对，全部为本轮预期改动）：
  - 源码：`src/index.js`、`src/rules.js`、`src/milestone-reminder.js`、`src/idle-v2.js`、`src/idle-guard.js`、`src/detect-runtime.js`、`src/goal-ask-followup.js`（新）、`src/client.js`、`src/activity.js`、`src/ledger.js`、`src/message-state.js`、`src/shortfall.js`。
  - 客户端产物：`dist/client.js`（与 `src/client.js` 同步）。
  - 测试：新增 `test/goal-ask-followup.test.mjs`、`test/goal-ask-followup-wiring.test.mjs`；更新 `test/index.js`、`test/goal-create-reminder-wiring.test.mjs`、`test/milestone-reminder.test.mjs`、`test/milestone-reminder-wiring.test.mjs`、`test/sentinel-runtime.test.mjs`、`test/sentinel-idle-v2.test.mjs`、`test/sentinel-activity.test.mjs`、`test/sentinel-message-state.test.mjs`、`test/sentinel-replay.test.mjs`、`test/idle-*.test.mjs`、`test/t245-idle-stop.test.mjs`、`test/goal-confirm-gate.test.mjs`、`test/shortfall.test.mjs`、`test/tools.test.mjs`、`test/client-settings-toggles.test.mjs`、`test/lane-settings-cards.test.mjs`、`test/evidence-script.test.mjs`、`test/mechanism-guards.test.mjs`。
  - 文档/证据：`README.md`、`README.en.md`、`CHANGELOG.md`、`docs/requirements-reminder-bilingual-20261219.md`（新）、`docs/requirements-milestone-reminder-acceptance-20261219.md`、`docs/requirements-simplify-20261217.md`、`docs/idle-guard-verification.md`、`docs/platform-matrix.md`、`docs/settings-ui-diff.md`、`docs/measurements/milestone-acceptance-fix-2026-12-19.md`、`docs/measurements/round-control-fix-2026-12-19/verify-host.md`、本文件、`scripts/evidence-0.5.0.mjs`、`scripts/sentinel-replay.mjs`。
  - 无无关文件、无临时日志入仓（本验收命令输出写在系统临时目录，未入库）。
- **提交**：完成本文件后 `git add` 本轮改动并做一条本地提交；提交 hash 与提交后 `git status` 状态见 AgentTeams 交付回执（避免在文件内自引用 commit hash）。

---

## 七、已知限制与后续（如实记录，不阻断本轮）

1. **英文关键词无同规模线上样本**：英文规则以人工构造正/反例单元测试覆盖（多种句式、词边界、大小写、中英混排、缩写/路径保护），没有与中文同规模的英文线上样本或准确率数据，不宣称英文准确率；中文调研集回测为样本内回测（172 条标注：32 正例全部命中、0/140 误报），不是盲测。
2. **未做真实桌面/托管 Web 设置页的点击实测**：客户端新开关与旧说明删除的验证来自服务端/客户端镜像逐项同序测试、渲染树单测、`check-client-build.mjs` 源哈希同步与证据脚本，不等于真机 UI 点击验收；本轮未在真实桌面宿主重新加载插件做端到端界面实测。
3. **未做真海量/长时线上回放**：空转多窗口、里程碑冷却丢弃、goal-ask 12 步/下一 turn 结束均以单元测试 + 运行层集成测试 + 证据脚本 + 隔离副本变异反证；未用最近两天的真实会话做大规模离线回放（中文 172 条调研样本用于纯关键词分类回测，非宿主运行层回放）。
4. **环境边界**：全量测试在 Windows 10 + Node v24.22.1 实跑；WSL2 Ubuntu-22.04（Node v24.15.0）的读数来自部分验证任务的同命令复跑（记录见上），全量套件未在 Linux 重跑；`真实 Cordis 里能挂载本插件` 因本机无 `@deepseek-ai/cordis` 被测试自带守卫 skip（1 skipped），不是失败。
5. **后续非阻塞建议**：英文 `thoughts` / `take another look` 等更多口语请求变体召回可继续扩充；空转/提醒相关 hint 文案中的精确触发数字说明保持谨慎；t27 记录的 N1/N2（例如 `judgeUserReject` 否定语境排除短语按整句 none 的快速预筛边界——主语义仍交抽取模型判定，不丢投诉）保留为后续优化；这些均不改变已通过的本轮验收结论。
6. **里程碑状态兼容**：状态版本仍为 2（不升版本），旧 v1/v2 文件继续可读；旧 `pendingReminder` 仅是历史字段，归一化与写回均不再产生。
7. **图谱收口**：CodeKG `finish` 由队长在本地提交后按基线 `run_id=20261219-070621-8d8178` 执行，本记录未声称其已 ok。
