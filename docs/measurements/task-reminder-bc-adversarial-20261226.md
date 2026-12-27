# 提醒 B+C 独立对抗 / 边界验证报告（t4 · verifier-2 · 2026-12-26）

| 项 | 值 |
| --- | --- |
| 报告性质 | verification（独立验证，非实现、非审查） |
| 被验对象 | `plugins/dsh-goal-contract` 工作树 `dsh-093a788e-c150`，基线提交 `575e373`（含 6354de0 + t11/t2/t1/t12 收口 76f8687 + t7 文档收口 99607de + t8 小修 e61d678） |
| 契约 | `docs/requirements-reminder-bc-20261226.md`（§4 C v1 / §5 接口形状 / §6 速查表） |
| 隔离环境 | 一次性隔离副本 `C:\Users\Administrator\.dsh-scratch\work\goal-reminder-bc\t4-verify-20261226-2000\repo`（对抗探针用）与 `…\repo-full`（全量回归用），两者均为 `git clone --no-hardlinks` 的独立检出 |
| 执行方式 | 全部经仓内 vendored 共享沙箱启动器 `test/support/dsh-test-sandbox/bin/dsh-sandbox.mjs run --owner dsh-goal-contract --task goal-reminder-bc-t4 --label <label> -- <cmd>`；临时落点由启动器指向 `~/.dsh-scratch/…`，运行根由启动器整根回收 |
| 本轮纪律 | 活工作树**未**跑任何全量/清理类测试；未使用任何删除类命令（无 Remove-Item / rm / rmdir / del / cleanup / Move-Item 隔离）；未改生产代码与测试；未 push、未改版本号、未动 `.agent-teams/` 与主检出 |
| 本次模型配置 | 验证执行模型 = MiniMax-M3.1-Flash（DSH 内置）；运行时 = DeepSeek Harness（Web GUI）；Node = v24.22.1；平台 = Windows；沙箱 = 本仓 vendored dsh-test-sandbox |
| 结论 | **通过（pass）**：本轮覆盖范围内未发现阻塞缺陷；发现 1 条 low（文档命令口径）+ 3 条 info 残余风险，见 §5 |

---

## 1. 结论摘要

1. **B + C 的对抗/边界口径全部实测通过**：29 条自建对抗探针 29/29 通过；定向 10 个仓内套件 162/162 通过；干净副本全量 3525 tests / 3523 pass / **0 fail** / 2 skipped（exitCode 0）。
2. **探针不是摆设**：7 例「故意改坏实现」的变异反证全部当场转红（各自命中预期的用例），证明断言有判别力（§4）。
3. **父子口径、就绪判定、不自动 accept、只读 `.agent-teams`、开关关闭不补发、冷却不丢事件**在实现里都能被独立复现，行为与契约一致。
4. **一处 low 文档口径**：`requirements §9` 的验收命令 `git grep … -- src/index.js 期望 0 命中` 与实现现状有出入（实现保留了 3 行提及旧符号的**注释**；仓内守卫按「剥注释后活代码 0 命中」判定并通过）。见 §5-L1。
5. 本报告只写本文件；对抗探针**未**进入仓内测试目录（避免触发仓内「每份 *.test.mjs 必须接沙箱 / 必须被垫片引用」两条守卫），复现方式见 §6。

---

## 2. 覆盖矩阵（验收条目 → 实测用例 → 读数）

| 验收条目 | 对应用例 | 读数 | 结论 |
| --- | --- | --- | --- |
| coverageOf 别名（`m1` / `m1/a1` / 精确标题 / 精确 claim / 空白规范化） | T4-01 | 命中 `{m1/a1, m2, m3}`；标题 `  里程碑三  ` 归一后命中 m3；claim `甲一` 命中 m1/a1 | ✅ |
| 标题歧义不绑定 | T4-02 | m5/m6 同名 ⇒ 两个目标**都不绑定**（items 只剩 m4），不猜 | ✅ |
| 未知引用忽略 / 同任务重复引用只算一次 | T4-02 | `['x9','用户其它约束']` 忽略；`['m4','m4']` 只产生 1 条绑定 | ✅ |
| 父不传染子 / 子不传染父 | T4-03 | `m1` 级绑定只出 `m1`；`m1/a1` 级绑定只出 `m1/a1` | ✅ |
| 缺字段 / 坏任务 / `tasks` 非数组 | T4-04 | 缺 coverageOf、缺 id、coverageOf 非数组、空/非字符串引用、`tasks` 非数组 ⇒ 一律 `unbound`，**不伪造 ready** | ✅ |
| 绑定任务状态矩阵 | T4-05 ~ T4-10 | 见下表 | ✅ |
| 轮次异常（status/verdict 带空白、大小写） | T4-08 | `'  completed  '` + `'  pass  '` ⇒ ready（trim）；`'Completed'` ⇒ pending；`'PASS'` ⇒ blocked | ✅（大小写敏感为契约口径，见 §5-L2） |
| 父节点 nodeOnly 口径（canonical） | T4-11 | `nodeOnly:true`、`pendingChildKeys:['m1/a1','m1/a2']`、`label:''`、nextStep 无「已达标」、无 `action:"accept"`、≤300 码点 | ✅ |
| 叶子 canonical | T4-12 | `nodeOnly:false`、`label:'已达标·待确认'`、nextStep 含 `goal_milestone(action:"accept"` 与 `acceptanceId:"a1"` | ✅ |
| 伪造 nodeOnly 防御 | T4-13 | 父节点携带完整标签 ⇒ 归一化时清空；验收叶子强制 `nodeOnly:false`/`pendingChildKeys:[]`；ready 叶子补齐标签 | ✅ |
| 不改账本（纯函数只读） | T4-14 | 调用前后账本条目逐字相同（`JSON.parse(JSON.stringify())` 深比较） | ✅ |
| 就绪提醒正文节点口径 | T4-15 | 含「仅指该节点」「仍未勾」「m1/a1」；**不含** `milestoneId:"m1"` 整条父里程碑 accept 模板；≤600 码点 | ✅ |
| 正文「另有 N 条」只算未提醒待发项 | T4-16 | 4 条 ready ⇒ 列前 3 + 「另有 1 条」，第 4 条不入正文 | ✅ |
| 就绪只提醒一次 | T4-17 | 注入后 `readyNotified=[m2]`、同签名再观测无 readiness 动作 | ✅ |
| 冷却 4 步不丢事件 | T4-18 | 冷却内无 readiness 动作但 `readyPending` 仍含 `m3`；第 4 步冷却满足后仍 ready ⇒ 提醒 | ✅ |
| 签名变化再提醒 | T4-19 | 任务签名 `t10` → `t10,t11` ⇒ 新 readiness 动作，notified.taskIds 含 t11 | ✅ |
| 开关关闭（suppressed）不补发 | T4-20 | 事件移入 `readyNotified`、`lastInjectedStep` 保持 0、之后不再产生 readiness 动作 | ✅ |
| 不可注入（既非 injected 也非 suppressed）保留事件 | T4-21 | `readyPending` 保留、`readyNotified` 空、冷却不变 | ✅ |
| 陈旧兜底 16 步 | T4-22 | 第 15 步不到点、第 16 步到点（抬头 `【里程碑更新提醒·兜底】`、reason 前缀 `陈旧兜底：`、≤800 码点）；到点后记 `lastStaleAttemptStep` | ✅ |
| 进度行：回合首步 / 指纹变化 / ≤120 | T4-23 | 指纹变才发；同指纹不发；`allowProgress:false` 不发；正文 ≤120 码点；**不更新** `lastInjected*` | ✅ |
| 进度行父子口径不串 | T4-24 | 父节点 ready ⇒ `readyCount=0`、正文无「已达标·待确认」 | ✅ |
| 不 eligible 清状态 | T4-25 | 暂停 ⇒ 无动作、`readyPending` 清空、进度指纹清空（恢复不补发旧行） | ✅ |
| 不自动 accept / 不改账本 / 只读 `.agent-teams`（真机接线） | T4-29 | list 前后账本条目数与 kind 序列不变、无 `accept` 条目；`.agent-teams` 目录树逐字节不变 | ✅ |
| list 渲染父子口径 + 行长 | T4-29 | 父节点行 `- [节点绑定已通过·子验收未勾] …`（行内无「已达标」「待确认」、无 `action:"accept"`）；叶子行 `- [已达标·待确认] m2 …`；所有 `- [` 行 ≤300 码点 | ✅ |
| 0.4 小兼容：schemastery peer 范围 | T4-26 + 仓内 `H0-1` | `peerDependencies['@deepseek-ai/schemastery'] === '^3.18.4 || ^3.20.2-alpha.3'`；`version === '0.5.8'` | ✅ |
| 0.4 小兼容：无 auxiliary-model | T4-26 | dependencies / peerDependencies / devDependencies / scripts 全部扫描无 `auxiliary[-_]?model` | ✅ |
| 0.4 小兼容：`environment/change` 三路安全 | T4-28 + 仓内 `H0-2/3/4` | 投影不认识该事件（`src/projection.js` 0 命中 ⇒ 原样返回同一引用）；index 只认 `assistant/message`；运行层不推进步数/轮次/审计 | ✅ |
| 旧完成句路径零回流 | T4-27 | `src/index.js` **活代码**（剥注释后）0 命中 `extractCompletionSentences` / `milestonePendingHits` / `MILESTONE_REMINDER_TEXT` / `milestoneReminderCoolingDown` / `milestoneReminderText` | ✅ |
| 旧 auto-check 名零回流 | T4-27 | `src/` 全树（含注释）0 命中 `runAutoCheck` / `applyAutoCheckToMilestones` / `formatAutoCheckNotice` / `collectOpenMilestones` / `isAutoCheckable` / `AUTO_CHECK_REASONS` / `[自动核对]` / `[待核对]` | ✅ |

### 2.1 绑定任务状态矩阵实测（T4-05 ~ T4-10）

| 绑定任务 `status` / `verdict` | 目标 `state` | `outcome` / `reason` | 达标标签 |
| --- | --- | --- | --- |
| `completed` + verdict 缺失 / `null` / `''` / `'   '` | `ready` | `passed` / `''` | `已达标·待确认` |
| `completed` + `verdict:'pass'` | `ready` | `passed` | `已达标·待确认` |
| `completed` + `verdict:'needs_revision'` / `'reject'` / `'unknown-verdict'` / `'PASS'` | `blocked` | `blocked` / `verdict-not-pass` | 无（`label:''`） |
| `failed` | `blocked` | `blocked` / `task-failed` | 无 |
| `cancelled` | `blocked` | `blocked` / `task-cancelled` | 无 |
| `pending` / `claimed` / `in_progress` / 未知 / 空 | `pending` | `pending` / `not-completed` | 无 |
| 同一目标：1 个 completed + 1 个 failed | `blocked`（一票否决） | — | 无 |
| 不同目标：m4 绑 failed、m2 绑 completed | m4 `blocked`、m2 `ready`；全局 `status:'blocked'`，`readyKeys` 仍含 m2 | — | 仅 m2 |

---

## 3. 实测读数汇总

| 运行 | 命令（均在隔离副本内，经共享沙箱启动器） | 结果 |
| --- | --- | --- |
| 对抗探针 | `node --test test/zz-t4-adversarial-verify.test.mjs`（探针文件只在隔离副本内） | **tests 29 / pass 29 / fail 0 / skipped 0**，duration 199 ms，run-summary `exitCode:0`、`cleanup.ok:true` |
| 定向仓内套件 | `node --test test/task-readiness.test.mjs test/milestone-reminder.test.mjs test/task-readiness-tools.test.mjs test/task-readiness-state.test.mjs test/task-readiness-wiring.test.mjs test/task-readiness-client.test.mjs test/milestone-reminder-wiring.test.mjs test/host-0-4-compat.test.mjs test/injection-v4-index.test.mjs test/injection-v4-behavior.test.mjs` | **tests 162 / pass 162 / fail 0 / skipped 0**，duration 1973 ms，run-summary `exitCode:0`、`cleanup.ok:true` |
| 全量回归（干净副本 `repo-full`，不含探针文件） | `node --test test/` | **tests 3525 / pass 3523 / fail 0 / skipped 2**，duration 117.0 s，run-summary `exitCode:0`、`cleanup.ok:true`（2 skipped = 本机无 `@deepseek-ai/cordis` 的真实挂载用例） |
| 全量回归（含探针的副本 `repo`） | `node --test test/` | tests 3525 / pass 3521 / **fail 2** —— 两条失败**全部**由探针文件自身触发仓内两条守卫（`test/temp-sandbox-guard.test.mjs`：探针未接本仓沙箱包装器；`test/index.js`：垫片未引用探针文件），与被验实现无关；探针未入库即无此问题 |
| 变异反证 | 见 §4 | 7 / 7 例当场转红 |
| 源码一致性 | 隔离副本 `src/{task-readiness,milestone-reminder,tools}.js` 与工作树同文件 SHA256 逐一相同（`same=True`） | 探针确实跑在被验代码上 |

补充读数：变异实验结束后把三个源文件从 pristine 备份逐字节拷回，哈希与工作树一致（`same=True`），确认实验未残留改坏。

---

## 4. 反证（变异）读数：证明探针有判别力

方法：在隔离副本内**故意改坏**实现（每次只改一处，跑完立刻从 pristine 备份逐字节还原），看探针是否当场红。

| 变异 | 改坏点 | 探针读数 | 转红用例 |
| --- | --- | --- | --- |
| `parent-label` | `src/task-readiness.js`：父节点也给完整标签 `label: state === 'ready' ? LABEL : ''` | pass 26 / **fail 3** | T4-11、T4-13、T4-29 |
| `ambiguous-bind` | 同文件：标题歧义时也绑定第一个（`length >= 1`） | pass 28 / **fail 1** | T4-02 |
| `nudge-min-steps` | `src/milestone-reminder.js`：`MILESTONE_NUDGE_MIN_STEPS = 1` | pass 27 / **fail 2** | T4-18、T4-23 |
| `verdict-case` | `src/task-readiness.js`：verdict 判大小写不敏感 | pass 28 / **fail 1** | T4-06 |
| `suppressed-keeps-pending` | `src/milestone-reminder.js`：开关关闭时把事件退回 pending（可补发） | pass 28 / **fail 1** | T4-20 |
| `stale-threshold` | `src/milestone-reminder.js`：`MILESTONE_STALE_MIN_STEPS = 8` | pass 27 / **fail 2** | T4-22、T4-23 |
| `progress-limit` | `src/milestone-reminder.js`：`MILESTONE_PROGRESS_LINE_MAX_CODEPOINTS = 200` | pass 28 / **fail 1** | T4-23 |

结论：每一处机制改坏都被对应用例当场点名，探针具备判别力（不是「恒绿」的摆设）。

---

## 5. Findings（不含阻塞缺陷）

| # | 级别 | 问题 | 期望 / 实际 | 建议 |
| --- | --- | --- | --- | --- |
| L1 | low（文档口径，非实现缺陷） | `docs/requirements-reminder-bc-20261226.md` §9 的验收命令写 `git grep -n -E "extractCompletionSentences\|milestonePendingHits\|MILESTONE_REMINDER_TEXT\b\|milestoneReminderCoolingDown" -- src/index.js  # 期望 0 命中`，但实现保留了 3 行**提及旧符号历史**的注释（`src/index.js:5998 / 11024 / 13594`）⇒ 照抄该命令会看到 3 条命中并误判「旧路径回流」。仓内守卫 `test/milestone-reminder-wiring.test.mjs:226` 已按正确口径实现（剥注释后查活代码 ⇒ 0 命中，实测通过）。 | 期望：文档命令与实现现状一致；实际：命令口径偏严 | 把 §9 该行补一句「注释里的历史提及不算命中（与 `test/milestone-reminder-wiring.test.mjs` T6-L2 同口径：剥注释后查活代码）」。属文档收口范围（t7/t8 口径），不影响实现。 |
| L2 | info（残余风险） | `status` / `verdict` 判大小写敏感：`'Completed'` ⇒ `pending`、`'PASS'` / `'Pass'` ⇒ `blocked`。 | 期望：契约 §4.3 只写 `completed` / `pass`；实际：大小写不同即不通过 | 判定方向保守（不会误报达标，只会让目标停在 pending/blocked、少一次提醒）。若 AgentTeams 侧可能写出非小写 verdict，建议上游统一小写；本轮不改行为，仅登记。 |
| L3 | info（残余风险） | `coverageOf` 的标题/claim 绑定是「规范化后精确相等」；写法有差异（标点、全角半角、多一个字）会被当**未知引用静默忽略**（不报错、不降级）。 | 期望：宁可忽略也不猜（契约 §4.2 第 4 条）；实际：用户可能以为绑上了而实际没绑 | 本轮不做；将来若要更友好，可在 list 里对「有 coverageOf 但一个目标都没命中」给一行提示。 |
| L4 | info（三处口径并存但各有依据） | `readyKeys` **含**父节点 `m1`（§5.2.3.6：父节点就绪是真事件），而 list 父行用节点专用标签（§4.5）、进度行 `readyCount` **不计**父节点（§5.2.3.4）。 | 期望：三者互不矛盾；实际：实测确认互不矛盾（T4-24 / T4-29） | 维持现状；仅提醒后续改动不要把这三处口径合并成一处。 |
| L5 | info（自造期望被实现纠正） | 我最初的两条期望写错，被实现纠正：① 以为 `readyKeys` 只含叶子（实际含父节点）；② 别名用例的键集合多写了 `m1`。 | 期望（我）vs 实际（实现） | 已在 §2 矩阵按契约更正，不是缺陷。 |

未发现：自动 accept / 改账本 / 写 `.agent-teams`、父子口径串味、冷却丢事件、开关关闭补发、陈旧阈值提前/推迟、进度行超长、旧完成句或旧 auto-check 名回流、auxiliary-model 接入、版本号漂移。

---

## 6. 复现方式

```powershell
# 1) 一次性隔离副本（不碰活工作树）
$root = "$env:USERPROFILE\.dsh-scratch\work\goal-reminder-bc\t4-verify-<唯一目录>"
git clone --no-hardlinks <工作树路径> "$root\repo"
git clone --no-hardlinks <工作树路径> "$root\repo-full"   # 全量回归用这份（不含探针文件）

# 2) 对抗探针（探针文件副本在 $root\repo\test\zz-t4-adversarial-verify.test.mjs）
cd "$root\repo"
node test/support/dsh-test-sandbox/bin/dsh-sandbox.mjs run --owner dsh-goal-contract `
  --task goal-reminder-bc-t4 --label adversarial-t4 -- node --test test/zz-t4-adversarial-verify.test.mjs

# 3) 定向套件
node test/support/dsh-test-sandbox/bin/dsh-sandbox.mjs run --owner dsh-goal-contract `
  --task goal-reminder-bc-t4 --label targeted -- node --test test/task-readiness.test.mjs `
  test/milestone-reminder.test.mjs test/task-readiness-tools.test.mjs test/task-readiness-state.test.mjs `
  test/task-readiness-wiring.test.mjs test/task-readiness-client.test.mjs test/milestone-reminder-wiring.test.mjs `
  test/host-0-4-compat.test.mjs test/injection-v4-index.test.mjs test/injection-v4-behavior.test.mjs

# 4) 全量回归（干净副本）
cd "$root\repo-full"
node test/support/dsh-test-sandbox/bin/dsh-sandbox.mjs run --owner dsh-goal-contract `
  --task goal-reminder-bc-t4 --label full -- node --test test/
```

探针与变异脚本**不入仓**（只在本轮一次性副本内），以免触发仓内「每份 `*.test.mjs` 必须接本仓沙箱 / 必须被 `test/index.js` 垫片引用」两条守卫，也避免污染正式测试面。

## 7. 本轮未覆盖 / 已知限制

- 未做真机（真实 DSH 宿主 + 真实 AgentTeams 团队目录）交互实测：本轮为纯函数 / 接线级验证；真机侧依赖由仓内 `T6-C4/T6-C5` 等套件覆盖。
- 未重复验证已在 t1/t2 复审登记的口径项（如 §5.1.5 通知句的「已达标·待确认」措辞在通知正文允许、在 list 行禁止的**唯一裁决**）——本轮只从「实现行为符合契约」角度独立复测（T4-11 / T4-15 / T4-29 一致通过），未做文档措辞层评审。
- 未验证 `.agent-teams` 目录被外部同时写入时的竞态（契约只要求读到半截 JSON 时降级；本轮按静态坏 JSON 覆盖）。
