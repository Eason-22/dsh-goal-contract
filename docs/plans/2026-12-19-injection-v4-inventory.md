# 2026-12-19 v4 注入整改 · 注入类旧功能与测试落点盘点

> 本文件是 t2 的只读盘点产物（唯一写入文件）。基于 worktree `dsh-injection-soft-v4-20261219`，基线 `origin/master` = `81686dd`。
> 行号均为当前基线（81686dd）下的行号；实现开工后行号会漂移，以符号名为准。

## 0. 工作树 / 主检出 / 基线测试

| 项 | 只读核对结果 |
|---|---|
| 新工作树 | `...\plugins\dsh-goal-contract\.agents\worktrees\dsh-injection-soft-v4-20261219`；分支 `dsh-injection-soft-v4-20261219`；HEAD `81686dd219d8f100b3ff1ed0d8a323e3803139b2` = `origin/master`；`git status` 干净（盘点前） |
| 主检出 | `...\plugins\dsh-goal-contract`；分支 `master`；HEAD `4eecddcc86dcb9ce018be2e0da066e1371065909`（落后新工作树 1 个 merge commit）；内容与 81686dd 无差异（`git diff --stat 4eecddc 81686dd` 为空）；工作区**不干净**：存在 3 个未跟踪文档 `docs/2026-12-16-里程碑更新提醒调研结论.md`、`-v2.md`、`-v3.md`（未动） |
| 其他 | 当前会话 cwd 是另一 worktree `dsh-5cea72a8-24c9`（53163a7），与本任务无关；本任务所有读取/写入均指向上面的 `dsh-injection-soft-v4-20261219` |

### 基线 `node --test test/`

- 命令：在 `dsh-injection-soft-v4-20261219` 根执行 `node --test test/`
- 结果：**exit 0**；`tests 3659` / `pass 3658` / `fail 0` / `skipped 1` / `cancelled 0` / `todo 0`；`duration_ms 108231.5274`（约 108.2 秒；墙钟 108.3 秒）
- 输出记录在 `%TEMP%\injection-v4-baseline-tests.txt`（临时文件，不在仓库内）；运行后工作树仍干净，未写生产文件。

### 测试基础设施

- `test/` 下 `*.mjs` 共 **283** 个：`*.test.mjs` **270** 个 + helper **13** 个（`acceptance-6-10-evidence.mjs`、`acceptance-6-evidence.mjs`、`mutation-proof.mjs`、`probe-critic-mode.mjs`、`probe-dashboard.mjs`、`promise-diagnose.mjs`、`promise-ledger-evidence.mjs`、`_assertion-diff-report.mjs`、`_error-path-scan.mjs`、`_legacy-debt.mjs`、`_mechanism-scan.mjs`、`_schema-assert.mjs`、`_test-diff-report.mjs`）。
- `test/index.js` 是**垫片入口**：共 **271 条** `import './…test.mjs'`，去重后 **270** 个文件 = 磁盘上全部 `*.test.mjs`；唯一重复是 `goal-change-gate.test.mjs`（L116、L274，ES module 缓存只跑一次）。`complete-debt-coverage.test.mjs` 用双引号在 L253 引用。
- 垫片末尾 `referencedCaseNames` + `test('★★★ 垫片自检…')`（L668–L713）会扫描本文件源码，**少引一个文件即 fail**；删/改名测试文件时必须同步改 `test/index.js`。
- 注入相关 import 在垫片里的位置（节选，均可在 `test/index.js` 查到）：`text-repeat-anomaly` L40、`lock-conflict` L189、`injection-zero` L398、`injection-toggle` L403、`stuck` L134、`stuck-wiring` L136、`repetition` L143、`reminder` L139、`turn-end-tip` L309、`shortfall*` L388–L392、`interrupt` L335、`interrupt-wiring` L337、`round-control-fail-fix` L339、`text-repeat` L341、`lane-b-detectors` L333、`lane-drop-tool-brief` L108、`lane-fail-counter` L377、`lane-fail-wire` L380、`recall-events` L405、`answer-steer` L432、`companion-logic` L451、`idle-guard` L422、`idle-guard-legacy-retired` L424、`t245-idle-stop` L486、`idle-anomaly-registration` L520、`client-settings-toggles` L83、`lane-settings-cards` L315、`milestone-reminder` L629–L630、`goal-create-reminder` L642–L643、`goal-ask-followup` L651–L652、`panel-pending` L435、`panel-pending-source` L442、`sentinel-*` L552–L569。

## 1. 注入类总表（当前 15 类）

单一出口：`injectWithAudit`（`src/index.js:4482-4522`）→ 查开关 `injectionToggleEnabled`（`src/rules.js:4908-4915`）+ 写 `injections.jsonl`（`appendInjectionAudit` `src/index.js:4426-4438`）+ 仅此处调用 `injectedSessionMessage` 追加 system 消息。
类清单（服务端）：`INJECTION_TOGGLE_CLASSES` `src/rules.js:4851-4888`；默认值全 true：`INJECTION_TOGGLE_DEFAULTS` `src/rules.js:4897-4899`。
类清单（客户端镜像，不能 import 服务端，逐字复制）：`INJECTION_TOGGLE_KEYS` `src/client.js:15879-15896`；`test/client-settings-toggles.test.mjs:502-503` 等断言两端逐项相等且长度为 15（有多处写死 15 / 顺序 / 相邻关系）。

| 类名 | 任务书分组 / 建议动作 | 生产产出点（全部经过 `injectWithAudit`） | 写入 / 产生源 | 设置页行（`src/client.js`） | 规则定义（`src/rules.js`） |
|---|---|---|---|---|---|
| `repeat-correction` | 清理组：旧文本重复纠偏注入；文本重复**硬拦截保留**，此类提示建议删/并入新文案 | `index.js:11946-11962`（`className: 'repeat-correction'` L11955） | `pendingTextRepeatNotes.set` L14928-14936（stream-breaker `onBreak`） | key L15880；event 卡 L15940「文本重复纠偏（提醒）」 | L4852 |
| `repeat-soft` | 清理组：旧文本重复软提醒注入；按 v4 文案口径决定删除或替换 | `index.js:11974-11991`（class L11984） | `pendingTextRepeatWarnings.set` L14969；文案 `buildTextRepeatSoftWarningNote` L5776-5793（`onSoftWarn` L14945-14974） | key L15881；event 卡 L15945「文本重复软提醒」 | L4853 |
| `idle-guard` | 清理组；空转改「只提醒不拦截」，但本类目前只对应两条**旧**注入（测试 seam + 等你拍板），需拆清 | ① 测试 seam `idle-notice-inject.request`：`index.js:12222-12241`（class L12234，text=`IDLE_STOP_MESSAGE`）；② 等人类拍板 `takeIdleNotice(idleNoticePending…)`：L12247-12273（class L12263） | ② 唯一写入 `idleNoticePending.set(sessionId, WAITING_HUMAN_STOP_MESSAGE)` L15149（turn-stopping waiting-human 早退分支 L15141-15182；同时 `disarmNativeGoal` L15148） | key L15882；safety 卡 L16003「空转暂停提示」 | L4854 |
| `round-control` | 清理组/合流核心：同一类当前混了**三个**生产者（stuckTip + shortfall 词表 + shortfall 模型），与「轮次控制 · 软提示」重叠，交 t1 定稿 | ① 卡住提醒 `index.js:13181-13194`（stuckTip，class L13185，经 preworkTexts 在 L13268-13276 注入）；② 词表短提示 `injectShortfallReminder` L2742-2765（class L2756）；③ 抽取模型短提示 `injectShortfallModelReminder` L3096-3112（class L3103） | ① `stuckRecords` → `detectStuck` L12962 → `stuckInstruction` L12977 + 写欠账 L12988-12998；②③ `createShortfallWiring` L7931；pre-step 调用 L12540/L12555、`scheduleShortfallModelJudge` L12549 | key L15883；safety 卡 L16008「轮次控制提醒」；另有**轮次控制卡的软提示 zone** L11730-11791（阈值下拉、只提醒说明） | L4855 |
| `session-status-line` | 清理组（v5 新增的状态行注入，v4 列在清理名单） | `index.js:12332-12365`（class L12356；inject 成功才 `markSessionStatusSeen` L12362） | 触发 L12333-12339：非空契约 + 第一轮 + 未落盘见过；文案 `buildSessionStatusLine` `rules.js:4958-4978`，上限 `SESSION_STATUS_LINE_MAX=80` L4940 | key L15885；event 卡 L15925「会话开始状态行」 | L4857 |
| `unhandled-message` | 清理组（sentinel 新检测器提醒） | `index.js:12381-12424`：类名由 `injectionClassOfDetectKind(kind)` L12397 计算，inject L12398-12406 | `sentinelNoticePending.set` L7841（`detect-runtime.onTurnEnd` 返回 `injected:true` + `kind='message'`）与补记 `onUserMessage` L11801-11808；产生侧 `detect-runtime.js:1209,1238-1241` | key L15889；event 卡 L15955「未处理消息提醒」 | L4870；映射函数 L4929-4933（`kind==='message'` → `unhandled-message`） |
| `detector-notice` | 清理组（sentinel 空转提醒） | 同一条注入点 `index.js:12397-12406`（kind 非 message ⇒ detector-notice） | `detect-runtime.js:1222,1238-1241`（`kind='idle'`，文本来自 `decideIdleAction` 的 hintText）；`handleSentinelIdleStop` `index.js:7726-7729`（kind=DETECT_KIND_IDLE，text=`decision.idle.stopText ?? IDLE_STOP_MESSAGE`）；补记 L11803 | key L15888；event 卡 L15960「检测器提醒」 | L4864；映射函数 L4929-4933（默认分支） |
| `task-notice` | 清理组（旧写锁残项的通知出口） | `index.js:13181-13194` 的 `task-notice` part（text=`toolBrief`=`pendingBriefs.get(sessionId)` L13076）；循环注入 L13266-13281 | `pendingBriefs.set` 唯一写点 `injectLockNotices` L10309-10321 ← `releaseTaskWriteLock` L10258-10261 / `sweepWriteLocks` L10280-10290；见 §3.3 | key L15890；event 卡 L15965「任务通知」 | L4872 |
| `pending-question` | **待删**（任务书标注）；需与 goal_ask/待答面板功能区分 | `index.js:12570-12598` 的 `inject` 回调（class L12593）→ `injectWithAudit(...).decision` L12591-12596 | `handlePendingCompanion` `index.js:1522` 起；pre-step 调用 L12570；文案 `buildPendingAbsenceNotice` 等（同文件） | key L15891；event 卡 L15970「待答问题陪伴提醒」 | L4876 |
| `recall` | **保留** | `index.js:11921-11929`（class L11926） | `pendingRecallLines` L9798 / set L9912（`runNoteRecall` L9835）；触发：里程碑变化/用户关键词/到点/路径/收尾（L11882-11914、14175-14194） | key L15886；event 卡 L15930「备忘召回」 | L4858 |
| `closing-list` | **保留** | `index.js:12299-12308`（class L12304） | `closingListPending.set(sessionId, true)` L14308（tools/result 成功 + `goal_lifecycle action=complete`）；文案 `buildClosingList` `rules.js:4986-5016`（`CLOSING_LIST_MAX=300` L4947） | key L15887；event 卡 L15935「收尾清单」 | L4859 |
| `subagent-interrupt` | **保留** | `index.js:12447-12455`（class L12452；先 `takeSubagentInterruptNotice` L12436，预算裁剪 L12438-12443） | `rootInterruptNotices` 写入 `noteInterruptToRoot` L9201；调用点：空转停 L7750、toolFail/loop 停 L10597、文本重复停 L14806；`takeSubagentInterruptNotice` 定义 L6317 | key L15884；event 卡 L15950「子代理被打断提示」 | L4856 |
| `milestone-reminder` | **保留** | `index.js:12686-12694`（更新提醒，class=`MILESTONE_REMINDER_CLASS`）与 `12712-12719`（未过提醒，共用同一类） | turn-stopping 评估完成句/未过事件：`index.js:15666-15707` 写 `milestonePendingHits`（内存，紧接一个模型步）；状态/常量在 `src/milestone-reminder.js:32-48`（`MILESTONE_REMINDER_CLASS='milestone-reminder'`、文案头 L42/L44） | key L15892；event 卡 L15975「里程碑更新提醒」 | L4879 |
| `goal-create-reminder` | **保留** | `index.js:12885-12895`（class=`GOAL_CREATE_REMINDER_CLASS`） | 主会话 root + 正偶数 turn + 无推进中目标；状态/冻结逻辑 L12813-12908；模块 `src/goal-create-reminder.js:21-25` | key L15893；event 卡 L15980「目标创建提醒」 | L4883 |
| `goal-ask-followup` | **保留** | `index.js:12784-12790`（class=`GOAL_ASK_FOLLOWUP_CLASS`） | 主会话 root，每次模型步 `advanceGoalAskFollowupStep` L12773；状态落盘 `goal-ask-followup.json`；模块 `src/goal-ask-followup.js:80-99`（文案 L96） | key L15895；event 卡 L15985「待用户决定提醒」 | L4887 |

补充：`INJECTION_CLASSES_REMOVED`（`src/rules.js:4832-4842`）当前列出 v5 已删的 9 类：`detector-toggle`、`goal-ask-reminder`、`promise-declare`、`capture-reminder`、`goal-overlong`、`goal-done`、`should-create-goal`、`debt-summary`、`preflight-brief`。生产代码无消费者（只有 `injection-zero.test.mjs` 与 `goal-ask-followup-wiring.test.mjs` 引用），属于待处理的口径清单：如果 v4 删掉更多类，建议把它更新为新的「不许再出现」清单并保留负向断言；如果不再需要，连同测试内引用一起删。

### 1.1 各类测试落点（按类）

| 类 | 直接/间接钉住它的测试（文件:代表断言） | 建议动作 |
|---|---|---|
| `repeat-correction` | `text-repeat.test.mjs`（22 例：接线⑥ L363「命中后下一轮 pre-step 注入纠偏文案」；⑦ L458 软提醒注入；⑩ L633 源码级待注入表）；`stream-breaker.test.mjs`（26 例：⑫ L401 不许 steer；软提醒 L454 起）；`injection-toggle.test.mjs`；`client-settings-toggles.test.mjs` | 保留文本重复硬拦截的行为用例；若删类/改文案，改接线⑥⑦⑧⑨⑩与开关断言；`stream-breaker` 纯逻辑用例保留 |
| `repeat-soft` | `text-repeat.test.mjs:458,560,613,633`；`stream-breaker.test.mjs:454-570`；`injection-toggle.test.mjs:670-712`（源码级：sentinel 不再借用 `repeat-soft`，`className:'repeat-soft'` 只出现 1 处）；`text-repeat-anomaly.test.mjs`（3 例：异常提醒归类） | 与 repeat-correction 同步；`injection-toggle` L670-712 源码计数会随类删除失效，要重写 |
| `idle-guard` | `injection-toggle.test.mjs:287-314`（关掉 idle-guard ⇒ seam 注入不注入+审计）；`injection-zero.test.mjs:293-317`（源码守卫 `/takeIdleNotice\(idleNoticePending, sessionId\)/` 仍事件触发）；`idle-guard.test.mjs`（19 例：提示文案/策略/节奏/放弃 ask 卡）；`idle-guard-legacy-retired.test.mjs`（7 例：老引擎导出不许复活）；`t245-idle-stop.test.mjs`（3 例：运行层 stop + 真 disarm）；`lane-settings-cards.test.mjs`（11 例含 idle 行/档位/双层开关）；`idle-anomaly-registration.test.mjs`（11 例：空转异常归类）；`idle-subagent-waiting.test.mjs`、`idle-backfill-running-subagent.test.mjs`、`sentinel-*` 也大量使用 idle 判定 | 按新「空转只提醒不拦截」重写策略断言；`idle-guard-legacy-retired` 里的「产品能力保留」断言需保留/更新；`injection-zero` 的源码守卫与 `injection-toggle` idle 用例要随出口改写 |
| `round-control` | `stuck.test.mjs`（9 例：配置/指纹/文案）；`stuck-wiring.test.mjs`（7 例：pre-step 注入【轮次控制】+记欠账 L53-88、只触发一次 L90、不误报 L126）；`shortfall.test.mjs`（21 例）、`shortfall-wiring.test.mjs`（11 例）、`shortfall-model.test.mjs`（7 例）；`round-control-fail-fix.test.mjs`（14 例：错误签名/稳定计数/设置行/客户端 dist 同步）；`lane-settings-cards.test.mjs`（轮次控制卡、软提示 zone）；`injection-toggle.test.mjs`（class 列表/安全卡）；`client-settings-toggles.test.mjs`（安全卡文案、15 项）；`stuck-interrupt-options.test.mjs` | **合流主战场**：t1 契约出来后统一删/改这组。特别留意 `stuck-wiring.test.mjs:177` 强断 `detectRepetition` 必须在 index 导入（若删死代码要改）；`shortfall-wiring.test.mjs` ⑪ 源码守卫要求没有 deny/cancel |
| `session-status-line` | `injection-zero.test.mjs:163-181`（第一轮注入一次、≤80 字、落盘去重）；`injection-toggle.test.mjs:351-391`（第一轮才注入 + 对照组）；`injection-zero.test.mjs:342+` 纯函数；`plan-runtime-removal.test.mjs` 也提到；`milestone-reminder-wiring.test.mjs:239` 顺带断言 | 若删类：删/改上述用例；`buildSessionStatusLine` 若保留纯函数可保留纯函数组 |
| `unhandled-message` / `detector-notice` | `injection-toggle.test.mjs:478-637`（审计类名与开关类一一对应；F6 L670-712）、`:714+`（未处理消息关得掉）；`injection-zero.test.mjs:293-317`；`sentinel-wiring/runtime/message-state/idle-v2/injection-gate/activity/replay/accept-precheck`（检测器本体）；`idle-subagent-waiting` / `idle-backfill-running-subagent`；`round-control-fail-fix`（idleV2 签名） | 若删除这两类：需替换 sentinel 的注入出口/开关契约，`injection-toggle` 大段要重写；纯检测器内核测试视 v4 是否仍保留检测器而定 |
| `task-notice` | `lock-conflict.test.mjs`（17 例：锁仓写入/释放/清扫/`pendingBriefs` 通知 L396、LOCKS 路由）；`lane-drop-tool-brief.test.mjs`（4 例：对照组强断 `pendingBriefs` 保留给写锁通知）；`route-path-consistency.test.mjs:45`（服务端独有 `LOCKS_ROUTE_PATH`）；`state-route-gate-ctx.test.mjs:63,127,170,208`（locks 路由同源校验）；`panel.test.mjs:3083,3094`（`createDebtLockSection`） | 见 §3.3；若删写锁整套：删 `lock-conflict.test.mjs`、改 `lane-drop-tool-brief` 对照断言、改路由/面板测试与 `mechanism-guards` 白名单 |
| `pending-question` | `companion-logic.test.mjs`（11 例：T43 ①–⑥ 陪伴提醒/结算、task-161/165 文案轮数）；`injection-zero.test.mjs:293-317`（`handlePendingCompanion(` 源码守卫）；`client-settings-toggles.test.mjs`（15 项/行）；`milestone-reminder-wiring.test.mjs:243`、`goal-create-reminder-wiring.test.mjs:286,290`、`goal-ask-followup-wiring.test.mjs:243-247` 的顺序断言；`goal-ask-followup.js:359` 的 `cleared='pending-question'` 只是清除原因，不等于本注入类；`panel-pending.test.mjs`（15 命中）、`panel-pending-source.test.mjs`（5 命中）主要测**待答面板/结算 UI**，不要误删 | 若按任务书删 `pending-question` 提醒：改 `rules.js` 列表、`index.js:12591` 注入回调（及 `inject` 参数是否改裸注入）、`injection-zero` 源码守卫、客户端 15 项顺序断言、companion-logic 中断言注入的用例。**待答问题功能本身**（goal_ask/answer-steer/面板）测试保留 |
| `recall` / `closing-list` / `subagent-interrupt` / `milestone-reminder` / `goal-create-reminder` / `goal-ask-followup` | 见 §5 保留组；各自私有测试：`recall-events.test.mjs`（12）、`injection-zero.test.mjs:183-234` + `reminder.test.mjs`（1）、`interrupt-notify-onboarding.test.mjs`（5 次 takeSubagentInterruptNotice）、`milestone-reminder.test.mjs` + `-wiring.test.mjs`（20 例）、`goal-create-reminder.test.mjs` + `-wiring.test.mjs`（22 例）、`goal-ask-followup.test.mjs` + `-wiring.test.mjs`（16 例） | 原则保留；类清单/顺序/数量一变，所有写死 15 项或相邻关系的断言都要同步改（见下） |

**写死类清单/顺序的测试（类表一变就会红）**：
- `test/client-settings-toggles.test.mjs:502-518`、`:604-650`、`:772-808`（`EXPECTED_KEYS` 15 项、`length===15`、`pending-question`/`milestone-reminder`/`goal-create-reminder`/`goal-ask-followup` 相邻断言、每类恰好一行）。
- `test/goal-ask-followup-wiring.test.mjs:239-255`（`classes.length===15`、完整顺序数组）。
- `test/milestone-reminder-wiring.test.mjs:239-248`（末尾 `goal-ask-followup`、`goal-create-reminder`、紧跟 `pending-question`）。
- `test/goal-create-reminder-wiring.test.mjs:280-295`（`milestone-reminder` 紧跟 `pending-question`、逐项 class 列表）。
- `test/injection-toggle.test.mjs:39-46`（`SIX_DEAD_SWITCHES`）、`:670-712`（`repeat-soft` 源码出现次数）。
- `test/injection-zero.test.mjs:235-317`、`:342+`（`INJECTION_CLASSES_REMOVED`、`INJECTION_TOGGLE_CLASSES`、纯函数/开关）。

## 2. 不走类名、但走统一出口/回执的文案

### 2.1 `【轮次控制 · 软提示】`（shortfall：任务书点名的重叠核实对象）

- 文案：`src/shortfall.js:418-425`（第一行 `'【轮次控制 · 软提示】'` L420）；另有二次确认文案 `selfAcceptConfirmText` L373-380、`userRejectConfirmText` L392-399 与判定词表 `judgeSelfAcceptFail` L186 / `judgeUserReject` L259 / 计数器 `createShortfallCounter` L313。
- 出口：**不是独立类**，走 `injectWithAudit` 的 `round-control` 类：
  - 词表侧 `index.js:2742-2765`（`injectShortfallReminder`；class L2756；reason `轮次控制 · 软提示（词表那一侧，事件触发）`）
  - 模型侧 `index.js:3096-3112`（`injectShortfallModelReminder`；class L3103；reason `…抽取模型判定没达到预期…`）
  - pre-step 调用 `index.js:12540`（模型结果消费）、`:12549`（`scheduleShortfallModelJudge` 异步判）、`:12555`（词表侧 `injectShortfallReminder`）
  - 接线工厂 `createShortfallWiring` `index.js:2260` 起；`noticeOf` L2363-2367（达阈值后 `counter.reset()`，所以是**累计 N 次后清零**的提醒，不是持续态）；配置阈值 `resolveShortfallThreshold` L2155-2159；`createShortfallWiring` 挂载 L7931-7940；`setShortfallWiring` L2721。
- 设置页（在「轮次控制」卡内，`createStuckCardSection`）：
  - 状态 `shortfallThreshold` `client.js:11473`；回填 L11525-11528；保存校验 1~5 L11580-11584；POST body `shortfall:{threshold}` L11608。
  - 渲染 zone L11730-11791：`data-role='stuck-shortfall-zone-title'` L11730、badge「不拦」L11738、subtitle「只加一句提醒，不阻止任何动作」L11750、`stuck-shortfall-row` L11754、label「用户驳回几次后提醒」L11766、`stuck-shortfall-threshold` L11777、note L11784-11791。
- 路由：同 `POST /api/dsh-goal-contract/stuck-config`：`state-route.js:4365-4372` 解析 `shortfall.threshold` → `patch.shortfallThreshold`；`index.js:9465-9477` `updateStuckConfig` 校验并写 `stuck-config.json`（`{shortfall:{threshold}}`，`readStuckOverride` L3968-3970、`writeStuckOverride` L4012-4014）并 `shortfallWiring.setThreshold`。
- 测试：`shortfall.test.mjs`（21 例）、`shortfall-wiring.test.mjs`（11 例，含预筛/阈值/去重/接线）、`shortfall-model.test.mjs`（7 例，含假 llm 判定/队列上限/端到端）；`round-control-fail-fix.test.mjs` 中错误签名部分与 shortfall 无关；`lane-settings-cards.test.mjs` 与 `client-settings-toggles.test.mjs` 有设置页软提示 zone 断言（如 `stuck-shortfall-*`、`idleRythm` 等）。
- 与其它检测的重叠事实（供 t1 合流判断，本单不下结论）：
  1. **同出口同开关同 reason 前缀**：shortfall 与旧 `stuckInstruction` 卡住提醒共用类 `round-control` 与设置页同一张「轮次控制」卡；审计里只能靠 reason 区分。
  2. **「没达到预期」的来源**：shortfall 吃的是「用户驳回 / 模型自认没做好」的累计次数（由抽取模型 + 词表判定，阈值 1~5）；`stuck.js` 的 `detectUserReject`（旧纯函数，现只被 `lane-b-detectors.test` 测）也是用户驳回词表，**没有**接到 shortfall 或 stuck-wiring 上（生产未调用），属于同类语义的旧残留。
  3. **同轮/跨轮卡住**：`detectStuck`（`index.js:12962`）按「工具失败指纹连续 N 轮 / 同回合 sameTurnMax」触发 `stuckInstruction` + 欠账（class `round-control`）；`interrupt.js` 的 toolFail/loop tracker（`index.js:10502` `judgeInterruptCall`）按「同工具连续同错 / 同参数+同结果循环」在 pre-execute **直接 deny + cancel**（不走注入类，走 §2.2）。两套计数源不同（`stuckRecords` 最近 40 条 vs tracker 内存），可同时命中，存在重复提醒/重复记账风险。
  4. **空转提醒**：`detect-runtime` 的 idle 判定 → `decideIdleAction` 产生 hint（kind=idle → `detector-notice` 注入）与 stop（`handleSentinelIdleStop` 再走 `disarmNativeGoal` + `detector-notice` + `idle-interrupted` 异常）；`shortfall` 的「模型自认没做好」与空转的「反复没推进」不是同一根因，但都可能在「没产出」场景同时触发，需 t1 决定是否互斥/降噪。
  5. **无类 + 有类并存**：shortfall 走 `round-control` 类（可关）；若 v4 要把「轮次控制软提示」统一成新出口，已有的 3 个生产者（stuckTip / shortfall 词表 / shortfall 模型）都要迁移，否则审计与开关仍分裂。

### 2.2 `【轮次控制 · 已拦截这一步】` / `interruptDenyText`

- 文案本体：`index.js:17025-17051` `export function interruptDenyText(verdict)`；首行 L17032 `'【轮次控制 · 已拦截这一步】'`；原因只分 `toolFail`（同一工具连续 N 次报同一个错）与 `loop`（同一动作连续 N 次没有新输出）。
- 调用链（工具回执，**不是** `injectWithAudit`）：`index.js:13882-13945` pre-execute 调 `judgeInterruptCall` L13892 → 命中后 `stopTurnOnInterrupt(execution, verdict)` L13938（`agent.cancel({kind:'hook', reason:'goal-contract/forced-interrupt-…'}, {keepInbox:true})`；定义 L10643-10675）→ `return { kind:'deny', reason: interruptDenyText(interruptVerdict) }` L13939。`judgeInterruptCall` 定义 L10502-10520（只看 `toolFailEnabled` + 非只读工具；`loopEnabled`）。命中后只清命中那个 tracker：`resetHitInterruptCounters` L17078-17095（调用 L13915）。异常提醒写入 `noteInterruptAnomaly` L10543-10602（check id `tool-fail-interrupted` / `loop-interrupted`）。
- `interrupt.js`：
  - `DENIAL_RECEIPT_PATTERNS` L142-159 第一行 `/^【轮次控制 · 已拦截这一步】/` L143；`isInterruptDenialText` L167-172（`index.js:16994-16997` `interruptResultIsRejection` 用它跳过拒绝回执，避免把被拦的调用算成工具失败）。
  - 追踪器 `createInterruptTracker` L180；`detectTextRepeat` L432（**这才是生产用文本重复纯函数**；`stuck.js` 同名函数是旧口径，生产不用）。
- 文本重复还有一条**独立**的「停止说明」写入会话：`interruptOnTextRepeat` `index.js:14642-14717` 在 `session/event` 命中时 `session.append('user/message', noticeText)`，首行 `'【轮次控制 · 已停止本轮】'` L14672，但不 cancel（真正停机由 `stream-breaker` 的 `llm/stream` 截断负责，`onBreak` L14904 / `onSoftWarn` L14945）。若 v4 只留文本重复硬拦截，这条「已停止本轮」文案与 `interruptDenyText` 的「已拦截这一步」是两个不同出口，别混改。
- 测试：`interrupt.test.mjs`（26 例：toolFail 6 次拦/断链/归一化签名/拒绝回执跳过；loop 3 次/摆动/阈值；reset/畸形/fail-open）；`interrupt-wiring.test.mjs`（17 例：pre-execute deny、cancel 真被调、deny 文案逐字 L344、源码三件套 L434、修 D L501-561）；`lane-fail-counter.test.mjs`（6 例：计数器唯一口径、resetHitInterruptCounters、白名单）；`lane-fail-wire.test.mjs`（9 例：真实入口 deny 与放行、退出码/拒绝回执）；`round-control-fail-fix.test.mjs`（14 例：错误签名/`idleV2ErrorSignature`/拒绝识别/设置行标题/源码+dist 同步）；`stuck-interrupt-options.test.mjs`（7 例：阈值档位/上限/三消费点 options）；`state-route-interrupt-upper.test.mjs`（上限钳制）；`lane-b-detectors.test.mjs`（23 例：`stuck.js` 的旧 detectLoop/detectTextRepeat/detectUserReject 纯函数，**不测 interrupt.js**）。
- 建议：v4 说工具同错/循环检测不再硬拦截 → `interrupt-wiring`/`lane-fail-wire` 里断言 `kind:'deny'`、`agent.cancel`、`interruptDenyText` 的用例要改写成「只提醒不拦」；`interrupt.test`/`lane-fail-counter` 的纯计数/去重逻辑可保留但断言词改成提醒；`interruptDenyText` 若只服务被删的 deny 出口则随 `interrupt.js:143` 的拒绝识别一起清理（除非未来仍作为 deny 回执保留）。

### 2.3 `【文本重复…】`（保留的唯一硬拦截相关文案）

- 没有字面 `【文本重复` 开头的模板；实际文案有四处：
  1. 异常提醒（已截断，账本 anomaly）：`buildTextRepeatAnomalyRecord` `index.js:5692-5714`，content L5700「文本重复被拦截（已截断本轮）…」，check id `text-repeat-interrupted`（`debts.js:169`）。
  2. 异常提醒（软预警，anomaly）：`buildTextRepeatSoftWarningRecord` `index.js:5735-5761`，content L5747「文本重复预警（**还没截断**）…」，check id `text-repeat-warning`（`debts.js:184`）。
  3. 给模型的纠偏注入（`repeat-correction`）：`pendingTextRepeatNotes` 写入 `index.js:14928-14936`，文案头 `'【轮次控制】刚才那段输出被判定为**连续重复**，已在输出流里截断。\n'` L14929。
  4. 给模型的软提醒注入（`repeat-soft`）：`buildTextRepeatSoftWarningNote` `index.js:5776-5793`，文案头 `'【轮次控制·预警】…'` L5786。
- 硬拦截/停机实现：`stream-breaker.js`（`createStreamBreaker` / `createDeltaCounter` / `onBreak` / `onSoftWarn`；`SOFT_WARN_LEAD=5` 等），`index.js:14722-14982` 注册 `llm/stream`；`interrupt.js:detectTextRepeat`（按行/块连续重复，阈值默认 30）也在 `interruptOnTextRepeat` 用于写「已停止本轮」说明（不停机）。
- 异常 id 还出现在 `client.js:2371-2385` `INTERRUPT_CHECK_IDS`（`text-repeat-interrupted`、`tool-fail-interrupted`、`loop-interrupted`、`idle-interrupted`）与 `debts.js:448-453` 的标签表。
- 测试：`text-repeat.test.mjs`（22 例：判据/防误报/接线/不 steer/软提醒）、`stream-breaker.test.mjs`（26 例）、`text-repeat-anomaly.test.mjs`（3 例）、`lane-b-detectors.test.mjs:147-222`（旧 `stuck.js` detectTextRepeat 口径，小心与 interrupt.js 的 detectTextRepeat 区分）、`round-control-fail-fix.test.mjs`（错误签名复用 `activity.js`，与文本重复无直接关系）。

### 2.4 `【用户答复】`（answer-steer，保留）

- 文案：`src/answer-steer.js:86`（`buildAnswerMessage` L77-138；`ANSWER_SOURCE_KIND='goal-question-reply'` L33）；消息形状 `{id: randomUUID(), role:'user', source:{kind, callId, outcome:'answered'}, content:[{type:'text', text}]}`。
- 出口：`deliverAnswer` L148 起用 `agent.steer(...)` 直接送回模型；**不进** `injectWithAudit`、不经过 pre-step decision；路由常量 `APPROVAL_DECISION_OP`/`GOAL_ASK_ANSWER_OP`（见测试 L177）。
- 测试：`answer-steer.test.mjs`（17 例：消息形状/原问题逐字/未答明说/脏输入/steer 错误/路由写回/同源校验/回调未接等），全部保留；`state-route.test.mjs` / `panel-pending*` 有相关路由/面板用例。

## 3. 旧机制代码逐项核实

### 3.1 `src/idle-guard.js` 与 `src/detect-runtime.js`

| 符号（idle-guard.js） | 定义 | 生产调用情况 | 备注 / 测试 |
|---|---|---|---|
| `IDLE_STOP_MESSAGE` | L28 | **仍被调用**：`index.js:212` 导入；`index.js:12235` 测试 seam 注入；`index.js:7727` 作为 `stopText` 兜底；`detect-runtime.js:210` 导入，L1263 `stopText` 直接赋值 | 文案「除了需要你拍板的内容…先暂停目标…」；测试 `idle-guard.test.mjs:43`、`t245-idle-stop.test.mjs`、`idle-guard-legacy-retired.test.mjs` |
| `disarmNativeGoal` | L42 | **仍被调用**（2 处，均不查注入开关）：`index.js:7724`（`handleSentinelIdleStop` 空转 stop）；`index.js:15148`（等你拍板 waiting-human） | `index.js:212` 导入；测试 `idle-guard.test.mjs:46-78`（异步/无 goals/抛错）、`t245-idle-stop.test.mjs` |
| `takeIdleNotice` | L66 | **仍被调用**：`index.js:12247`，只取 `idleNoticePending`（当前唯一写入是 waiting-human L15149） | 取出即删；测试 `idle-guard.test.mjs:81-115` |
| `IDLE_MAX_HINTS` / `IDLE_HINT_COOLDOWN_ROUNDS` / `IDLE_ESCALATE_REPEAT_ROUNDS` | L87/L95/L97 | 只在 idle-guard 内部被 `IDLE_RHYTHM_PROFILES` 使用（L141-168、L551-553）；无外部导入 | 与档位策略绑定 |
| `IDLE_RHYTHM_PROFILES` / `IDLE_DEFAULT_RHYTHM_ID` / `IDLE_RHYTHM_ID_ALIASES` / `idleRhythmProfileById` / `normalizeIdleRhythm` | L131/L174/L187/L200/L223 | **仍被调用**：`state-route.js:100-105`（GET/POST 路由选项、校验、写档位）；`detect-runtime.js` 经 `decideIdleAction` 读档位/算法使用；客户端另存一份镜像 `IDLE_RHYTHM_OPTIONS`/`IDLE_DEFAULT_RHYTHM_ID` `client.js:11271-11282`（`lane-settings-cards.test.mjs:383` 断言逐字相同） | 默认档 `r3-hint2-stop5`（第3/4轮提示、第5轮拦截）；档位里 `stops:true/false`、`stopEnabled`/`detectFrom`/`maxHints`/`hintCooldownRounds`；测试 `idle-guard.test.mjs:218-313,331-…`、`lane-settings-cards.test.mjs`、`sentinel-legacy-migration.test.mjs:249-259` |
| `readIdleRhythmProfile`/`writeIdleRhythmProfile`/`readIdleEnabled`/`writeIdleEnabled`/`setIdle…`/`getIdle…`/`idleRhythmConfigPath`/`IDLE_RHYTHM_FILE_NAME`/`IDLE_ENABLED_DEFAULT` | L231-407 | **仍被调用**：state-route GET/POST L4288-4320、4389-4434；idle-guard 内部 `getIdleEnabled`/`getIdleRhythmProfile` 在 `decideIdleAction` 被调用 | 落盘 `idle-rhythm.json`（**默认** stateDir，不传 stateDir，见 state-route L4408 注释） |
| `idleHintText` | L442-465 | **模块内仍被调用**：`decideIdleAction` 返回 hint；未被其它模块 import、无测试直接引用 | 若 v4 改「只提醒一次」文案，这里与 `idleV2HintText`（死）是两份文案 |
| `createIdlePolicyState` / `decideIdleAction` | L467/L485-590 | **仍被调用**：`detect-runtime.js:208` 导入 `decideIdleAction`，在 `onTurnEnd` 的 L1156 用 `policy = decideIdleAction(policyInput)` 算节奏；`index.js:7411` 把 `plain?.idle?.stop !== false` 作为 `stopEnabled` 传给 `createDetectRuntime` | `detect-runtime.js:22-25` 明确：**节奏用老口径**，`idle-v2` 只提供 verdict（L1119、1146-1156）；`policy.action === 'hint'/'escalate'` → `idleText`（L1160-1161）→ `decision.text`（L1238）→ index 的 `sentinelNoticePending`（kind=idle → `detector-notice`）；`policy.action === 'stop'` → `idleStop`（L1167）→ `decision.idle.stop/stopText`（L1262-1263）→ index `handleSentinelIdleStop` L7720-7761（disarm + 注入 stopText → `detector-notice` + 写 `idle-interrupted` 异常 + `noteInterruptToRoot`） |
| `idleV2HintText` | `idle-v2.js:726` | **死代码（生产）**：只被 `idle-v2.js` 内部 `decideIdleV2Action` L781/L819 调用；`decideIdleV2Action` 本身无生产调用者 | `decideIdleV2Action` `idle-v2.js:749-824` 只出现在 `sentinel-idle-v2.test.mjs:65,356,478-479`（4 处）及 `detect-runtime.js:24` 注释；生产只用 `createIdleV2State`、`detectIdleV2`（`detect-runtime.js:201` 导入）与 `activity.js:58` 的 `idleV2ErrorSignature`/`idleV2ResultFingerprint`。若删需同步 `sentinel-idle-v2.test.mjs` 的直调用例 |
| 其他 idle-v2 导出 | — | 无外部生产调用点（部分在 idle-v2 内部被 `detectIdleV2` 使用）：`idleV2WritePaths`、`idleV2IsDispatchTool`、`idleV2IsTerminalItem`、`idleV2IsTerminalTask`、`idleV2AllMilestonesTerminal`、`idleV2OwnWorkCount`、`idleV2BurnWindows`、`idleV2ReadingTokens`、`idleV2WindowAdvance`、`createIdleV2PolicyState` 等 | 其中 `idleV2WindowAdvance`/`idleV2WriteLanded`/`idleV2ErrorSignature` 被 `sentinel-idle-v2.test` 或 `round-control-fail-fix.test` 直接调用；删除前先确认测试引用 |

**重要事实**：当前「空转拦截（stop）」是活的：默认档第 5 次判空转 + 四条件成立 ⇒ `detect-runtime` 报 `decision.idle.stop=true` ⇒ `handleSentinelIdleStop` 调 `disarmNativeGoal` 真停原生目标；设置页 `stuck-interrupt-idle-enabled` 是哨兵自己的 `idle-rhythm.json.enabled`（`decideIdleAction` 的 `enabled` 参数间接读），而「安全提醒」卡的 `idle-guard` 开关只关**注入**（`injectWithAudit`）不关停轮（`client-settings-toggles.test.mjs:423-452` 有源码断言钉住）。v4「空转改只提醒不拦截」需要改的是 `decideIdleAction` 的 stop 产出 / `handleSentinelIdleStop` / 设置页档位与徽章文案，而不只是 `idle-guard` 开关。

### 3.2 `src/stuck.js` / 旧轮次控制判据

| 符号 | 定义 | 生产调用情况 | 备注 / 测试 |
|---|---|---|---|
| `detectStuck` | `stuck.js:306` | **仍被调用**：`index.js:12962`（pre-step `verdict = stuckConfig.enabled===false ? {hit:false} : detectStuck(stuckRecords.get(sessionId) ?? [], {threshold, maxPerTurn})`），命中 → `stuckInstruction` + `debts.add`（content「轮次控制触发…」） | `stuckRecords` 由 tools/result 失败时写入 `index.js:14344-14350`（`stuckFingerprint` L272）；`sameTurnMax`/`sameTurnAction` 分支 L12974-12976；测试 `stuck.test.mjs:64-143`、`stuck-wiring.test.mjs:53-151`、`acceptance-6-10-evidence.mjs` |
| `stuckInstruction` | `stuck.js:387-…` | **仍被调用**：`index.js:12977`（detectStuck hit）与 `index.js:13035`（只在死分支 `LEGACY_SIGNATURE_JUDGE` 里） | 产出 `【轮次控制】…` 文案（`stuck.js:394/396`）与动作说明；测试 `stuck.test.mjs:97`、`acceptance-6-10-evidence.mjs` |
| `LEGACY_SIGNATURE_JUDGE` | `index.js:13014` | **死代码**：`const LEGACY_SIGNATURE_JUDGE = false;`，后面 `if (LEGACY_SIGNATURE_JUDGE && …)` 整块（L13015-13052）永不执行；里面仍调用 `detectRepetition` L13024、`stuckInstruction` L13035、写欠账 L13041-13048 | 注释自述 t79 停用旧判据；建议删整块 + 导入 `detectRepetition`（`index.js:155`）+ 可能保留 `detectRepetition` 函数看测试要求。注意 `stuck-wiring.test.mjs:177` **强断** `imported.includes('detectRepetition') === true`，删导入会先把它改红；`stuck-wiring.test.mjs:206-223` 用 `seedActions` 直接写 `ledger.json`（旧格式）测不命中，可能也要随死分支删除/改写 |
| `detectRepetition` | `stuck.js:466` | 仅被上面的死分支引用 + `repetition.test.mjs`（6 例纯函数） | 若删函数：删/改 `repetition.test.mjs`；若保留：至少删 `index.js` 死分支与导入，并改 `stuck-wiring.test.mjs:177` |
| `detectLoop` / `detectTextRepeat` / `detectUserReject`（stuck.js 版） | `stuck.js:624` / `:807` / `:860` | **生产无调用者**：`detectLoop`/`detectUserReject` 全仓 0 外部引用；`stuck.js:detectTextRepeat` 与 `interrupt.js:detectTextRepeat` 同名，但 index 用的是 `interrupt.js` 的（`index.js:170` 改名 `detectAssistantTextRepeat`），`text-repeat.test.mjs:29` 也是从 `interrupt.js` 导入 | 仅 `lane-b-detectors.test.mjs`（23 例）验证这三个纯函数。属候选死代码；删需同步该测试 |
| `INTERRUPT_KINDS` / `DEFAULT_STUCK_CONFIG.interrupt` | `stuck.js:65` / `:85-98` | **仍被调用**：index 配置归一化 `normalizeStuckConfig`（`index.js:155` 导入；默认三检测器全开：toolFail 6、loop 3、textRepeat 30，见 `stuck.js:85-98`）；state-route 读默认值/上限；`judgeInterruptCall` 读配置（`index.js:10507` `interruptConfigOf`） | v4 只留 textRepeat 硬拦截 ⇒ 需改默认/UI/`INTERRUPT_KINDS` 消费者；相关测试：`stuck.test.mjs:145-…`、`stuck-interrupt-options.test.mjs`、`state-route-interrupt-upper.test.mjs`、`lane-settings-cards.test.mjs`、`round-control-fail-fix.test.mjs` |
| `normalizeStuckConfig` / `stuckFingerprint` | `stuck.js:198` / `:272` | **仍被调用**：index 导入（L155），配置归一化 L9458、`stuckFingerprint` L14344；state-route 导入做配置；`stuckFingerprint` 在 `stuck-wiring`/`stuck.test` 测试 | 若拆掉旧 `detectStuck` 链，`stuckFingerprint`/`normalizeStuckConfig` 的保留与否取决于新配置模型；`state-route-interrupt-upper` 还测 `normalizeStuckConfig` 的上限 |
| `STUCK_ACTIONS` / `SAME_TURN_ACTIONS` / `DEFAULT_STUCK_MAX_SAME_TURN` / `DEFAULT_LOOP_THRESHOLD` / `DEFAULT_TEXT_REPEAT_THRESHOLD` | `stuck.js:25/50/47/523/526` | 仅测试/同模块内部使用（`STUCK_ACTIONS`、`SAME_TURN_ACTIONS` 被 `acceptance-6-10-evidence.mjs` 与 `stuck.test` 引用；阈值被 `lane-b-detectors` 引用） | 若清理旧纯函数，一并评估 |

### 3.3 task-notice / 写锁（`sweepWriteLocks` / `pendingBriefs`）所有引用与测试

**完整链路**：
1. 锁仓与纯逻辑在 `src/tools.js:4790-5069`：`LOCK_HEARTBEAT_MS=30s` L4810、`LOCK_NOTICE_PREFIX='【写锁】'` L4813、`pathWithinScope` L4842、`lockCovers`、`createLockStore` L4872、`acquireWriteLock` L4883、`releaseBySession` L4992、`releaseByTask` L5010、`sweepOrphanHolds` L5031、`lockStatus` L5053（返回 `{holds,pending,shellBypassNote,…}`）。
2. `src/index.js`：
   - import `acquireWriteLock` 等 L332-334（`lockStatus as readLockStatusOf` L334），`setLocksReader` 来自 state-route L344。
   - `writeLocks = createLockStore()` L10223；`decideWriteLock` L10231-10249；`releaseTaskWriteLock` L10258-10262（调用 `injectLockNotices`）；`sweepWriteLocks` L10280-10290（写 `lockSweepCount/lockSweepReleased` L10286-10287；调用 `injectLockNotices`）；`lockSweepCount/lockSweepReleased` L10293-10294；`setLocksReader(() => readWriteLockStatus())` L10297；`injectLockNotices` L10309-10321（唯一 `pendingBriefs.set(target, …)` L10317）；`readWriteLockStatus` L10324-10331；`pendingBriefs` L10356。
   - 调用点：pre-step `sweepWriteLocks(null)` L13064；pre-execute `sweepWriteLocks(null)` L14091；写工具前 `decideWriteLock(...)` L14112-14118 → 冲突 `lockDecision.ok === false` 只 `ledger.append(kind:'note', reason:'write-lock-observed', …)` L14127-14143（**t55 起只记账、不拒绝**）；任务终态 `releaseTaskWriteLock(...)` L14155-14164（终态 status ∈ completed/failed/cancelled/done）；pre-step 读 `toolBrief = pendingBriefs.get(sessionId) ?? ''` L13076 → prework `task-notice` L13189-13193 → 注入循环 L13268-13276 → `pendingBriefs.delete(sessionId)` L13264。
3. `src/state-route.js`：`LOCKS_ROUTE_PATH='/api/dsh-goal-contract/locks'` L1134；`buildLocksPayload` L1143；`locksReader`/`setLocksReader` L1175-1185；`readLocksPayload` L1192-1194；GET 路由处理 L4119-4133（同源校验、无 reader 时空数组）。**客户端没有任何代码调用它**（`client.js` 无 `LOCKS_ROUTE_PATH`/`activeHolds`/`sweepCount` 引用；`route-path-consistency.test.mjs:45` 明确写「服务端多出来的 `LOCKS_ROUTE_PATH` 客户端不用，不算一对」）。
4. `src/client.js`：`createDebtLockSection` L3080-3129（渲染写锁持有/排队，读 `DEBT_LOCK_SHELL_BYPASS_NOTE` `debts.js`）**没有任何生产渲染调用点**（只在 `panel.test.mjs:3083,3094` 与 `mechanism-guards.test.mjs:161` 白名单里）。`DEBT_LOCK_SHELL_BYPASS_NOTE` 被 client/debts/tools 引用（同上）。
5. 测试：
   - `test/lock-conflict.test.mjs`（17 例）：纯锁仓冲突/同会话不锁/无限等待/任务终结释放/会话结束释放/进程消失清扫/无死锁/释放通知文案/路径归一化/shell 绕过说明/快照/`releaseBySession`/拒绝文案；`t53 真实 pre-execute` L285（**标题仍写「真的返回 deny」但 t55 起已改**：L312-318 断言跨会话写同文件放行 `undefined`，只要求 `readLocksPayload().waiting.length >= 1` 留有观察记录）；`t54 安全阀 sweepCount` L343；`t54 面板路由 LOCKS_ROUTE_PATH + payload` L377；`t54 通知注入 pendingBriefs` L396。若删写锁整套：此文件整体删除/重写。
   - `test/lane-drop-tool-brief.test.mjs`（4 例）：前 3 例守「失败简报已删」；第 4 例 L58-90 **对照组**强断 `pendingBriefs` 通道及其 `set/get/delete` 仍存在、且写锁释放通知仍用它。若 v4 删写锁/pendingBriefs，此例必须改（或者整文件删，前 3 例可保留）。
   - `test/state-route-gate-ctx.test.mjs:25,63,127,170,208` 用 `LOCKS_ROUTE_PATH` 做状态路由同源/gate 用例（5 处）；`test/route-path-consistency.test.mjs:45` 把 `LOCKS_ROUTE_PATH` 列为服务端独有；`test/panel.test.mjs:3083,3094` 直接测死组件 `createDebtLockSection`；`test/mechanism-guards.test.mjs:161` 在「零引用导出」白名单里保留 `createDebtLockSection`；`test/injection-toggle.test.mjs` 把 `task-notice` 列入 15 类；`test/client-settings-toggles.test.mjs` 有「任务通知」行（L15965）。
   - `test/tools.test.mjs` / `state-route.test.mjs` 等可能间接导入 `tools.js` 的 lock 导出（`mechanism-guards` 的零引用检查会扫描导出调用点）。
   - 涉及 `test/injection-zero.test.mjs:293-317` 的 `eventGated` 列表没有直接列 task-notice，但列了 `stuckFiredIn` 等。

**建议**：如果 v4 要清「旧写锁残项」，候选清理面是：`task-notice` 类 + prework task 分支 + `pendingBriefs` + `injectLockNotices` + `releaseTaskWriteLock`/`sweepWriteLocks` 通知侧 + `write-lock-observed` 记账 + `LOCKS_ROUTE_PATH` 路由 + `createDebtLockSection` + `tools.js` 锁纯逻辑（视是否要保留「观察记录」）。若只删通知而保留观察，则 `pendingBriefs` 无其它消费者，可一并删（`lane-drop-tool-brief` 对照组的保留理由随之消失）。

### 3.4 其它点名项

| 项 | 位置与现状 | 引用 / 测试 | 建议 |
|---|---|---|---|
| `GOAL_ASK_EVERY_TURN_REMINDER*` | `rules.js:4761` `GOAL_ASK_EVERY_TURN_REMINDER`、`:4801` `GOAL_ASK_EVERY_TURN_REMINDER_PRESENT`、`:4810` `goalAskEveryTurnReminderFor`；相关门槛 `ABSENCE_WORDING_MIN_ROUNDS=2` `:4779` | **生产无调用者**：`index.js:143` 只在注释提「选择器在 rules.js」；`projection.js:53` 只导入 `ABSENCE_WORDING_MIN_ROUNDS`（用于待答清单结尾两行，L933-973）；测试 `companion-logic.test.mjs`（11 处引用 `goalAskEveryTurnReminderFor`）与 `injection-toggle.test.mjs`（1 处）。每回合短唤起本身在 v5 已删 | 若确认不再使用：删两个文案常量 + 选择器（`ABSENCE_WORDING_MIN_ROUNDS` 保留给 projection），同步删/改 `companion-logic.test.mjs` 相关断言与 `injection-toggle` 引用 |
| `promiseTip=''` | `index.js:13089` 恒为空串；用于早退条件 L13132、指纹拼接 L13145；注释 L13180 说明「待确认承诺恒为空（§5.1 #7 已删）⇒ 不进清单」 | 源码检索 `promiseTip` 在 `test/` **0 命中**；相关 `promisePending` 队列仍在 pre-step L13080-13082 维护（面板/排障） | 删死变量与恒真/恒假分支（早退判断、指纹 `promise:` 段）；保留 `promisePending` 的老化/采集（若面板还在读）；跑 `injection-toggle.test.mjs:638+` 死常量守卫、`mechanism-guards` 零引用导出检查 |
| `captureText` | `index.js:12503-12515`：把 `captureStep.remind` 的 quotes 拼成 `captureMergedNoticeText(...)` 或首条 text；随后仅 `if (captureText !== '') logger.debug(...)`（v5 已不注入捕获提醒 L12506-12515） | `captureMergedNoticeText` 定义 `index.js:1797`；只在此处 + 测试 `lane-capture-merge.test.mjs`（6 例）、`lane-bug-keyword.test.mjs`（5 例）；`captureStore.step` 的 flow（自动流转）与去重仍保留 L12475-12489 | 可删 `captureText` 计算与 `captureMergedNoticeText`（若无其它调用者）；但 `lane-capture-merge`/`lane-bug-keyword` 的用例需按「已不注入」重写或删（保留 capture 去重/自动流转的测试）；`inject-message-id.test.mjs:166,216,242,291,378` 还测旧捕获提醒文案/注入（部分可能已 v5 改过，实现前核对） |
| `INJECTION_CLASSES_REMOVED` | `rules.js:4832-4842`；生产无 import（`index.js:437` 注释记录 t41 删过未用导入） | 测试 `injection-zero.test.mjs`（2 处）、`goal-ask-followup-wiring.test.mjs`（2 处） | 更新为新 v4 的「已删类不许再出现」清单继续当防复活守卫，或若不再需要则删除导出及测试引用 |
| `INJECTION_TOGGLE_CLASSES` / 客户端镜像 `INJECTION_TOGGLE_KEYS` | `rules.js:4851-4888` / `client.js:15879-15896` | 客户端镜像不能 import 服务端；`client-settings-toggles.test.mjs:502` 等守卫逐字相同；`injection-zero.test.mjs` 也引用 | 任何类增删**两处必须同步**（顺序也要一致，测试多处断言顺序）；改完 `dist/client.js` 要重建（`node src/client.js`，测试断源哈希，`client-settings-toggles.test.mjs:765-767`） |
| `state-route.js` 中 `INJECTION_TOGGLE_FILE_NAME='injection-toggles.json'`、`INJECTION_AUDIT_LOG_NAME='injections.jsonl'` | L1558-1575 | `readInjectionTogglesFile` L1846-1865、`writeInjectionTogglesFile` L1882-1901、`parseInjectionTogglesRequestBody` L1910-1930；`injectionAuditLogPath` L1569、`readInjectionAuditFile` L2150-2178；`buildStatePayload` L3050/3113-3117；state 路由 L4816-4817 | 日志封顶唯一写入口 `appendBoundedLine`（10MB×3，`LOG_MAX_BYTES` L1591、`LOG_KEEP_FILES` L1594）；测试 `log-bounded.test.mjs`（含 injection audit 12 处）、`state-route.test.mjs`（33 处 injectionAudit）、`state-payload-limit.test.mjs`（1） |
| `DEBT_LOCK_SHELL_BYPASS_NOTE` / `createDebtLockSection` | `client.js:3080`；`debts.js` / `tools.js` 也有该说明常量 | 仅 `panel.test.mjs:3083,3094`、`mechanism-guards.test.mjs:161` | 若删写锁，`createDebtLockSection` 与相关说明/白名单一起清；否则保留 |

## 4. 设置页、路由与配置文件速查

| 设置面 | 客户端位置（`src/client.js`） | 服务端读写 | 路由 / 存储 |
|---|---|---|---|
| 两张按类开关卡（event 13 行 + safety 2 行） | `INJECTION_TOGGLE_CARDS` L15918-16018；渲染 `renderInjectionToggleCards` L16109-16194；面板挂载 L15244-15253；保存逻辑 L13541-13614；错误文案 L16077-16098 | 读/写/请求体解析 `state-route.js:1846-1930`；state payload 带 `injectionToggles` + `injectionAudit` L3113-3117、L4816-4817 | `GET/POST /api/dsh-goal-contract/injection-toggles`（`INJECTION_TOGGLES_ROUTE_PATH` state-route L251，处理 L4495-4549）→ `<stateDir>/injection-toggles.json`；客户端路径常量 `client.js:15867`（无前导斜杠） |
| 轮次控制卡（`createStuckCardSection`） | 组件 L11384-11960；面板挂载 L12247；`STUCK_INTERRUPT_KINDS` L11284-11322；`IDLE_RHYTHM_OPTIONS`/`IDLE_DEFAULT_RHYTHM_ID` L11271-11282 | 读 `stuck: loadStuck()` state payload（`state-route.js:4820`）；保存 `STUCK_CONFIG_ROUTE_PATH` POST `client.js:11576-11617` | `POST /api/dsh-goal-contract/stuck-config`（state-route L185、处理 L4325-4444）→ `stuck-config.json`（index `readStuckOverride` L3948 / `writeStuckOverride` L4004）+ `idle-rhythm.json`（idle-guard） |
| └ 软提示 zone（shortfall） | title/badge/subtitle/row/select/note L11729-11791；state/校验/提交 L11473,11525-11528,11580-11584,11608 | state-route 解析 `shortfall.threshold` L4368-4372；index `updateStuckConfig` L9465-9477；`resolveShortfallThreshold` L2155；`shortfallWiring.setThreshold` L9477 | 同一 POST `stuck-config`；配置字段 `shortfallThreshold` → `{shortfall:{threshold}}` |
| └ 强制打断 zone（toolFail/loop/textRepeat） | title/badge L11807-11826；总闸 checkbox L11839-11845；三行遍历 L11866-11908；行结构 renderInterruptRow L11400-11448 | state-route `parseInterruptPatch` L4375-4385；index `updateStuckConfig` 归一化 `normalizeStuckConfig` L9458；默认值 `stuck.js:68-99`；上限 `MAX_STUCK_THRESHOLD=10`/`MAX_TEXT_REPEAT_THRESHOLD=100`；state-route 校验上限（`state-route-interrupt-upper.test.mjs`） | 同一 POST `stuck-config`；`interrupt:{toolFail,loop,textRepeat:{enabled,max}}`；文本重复档位 15/30/50/75/100 |
| └ 空转拦截行（idle） | 行 L11909-11938（`stuck-interrupt-idle-row`/`-enabled`/`-rhythm`）；读取 `GET IDLE_RHYTHM_ROUTE_PATH` L11497-11516；默认关/开与保存 L11491-11494,11506,11612-11615 | `GET /api/dsh-goal-contract/idle-rhythm` state-route L4288-4320（返回 `rhythm/defaultRhythm/enabled/options`）；POST stuck-config 里 `idleRhythm`/`idleEnabled` L4388-4434 → `writeIdleRhythmProfile`/`writeIdleEnabled`（写 `idle-rhythm.json`）；index 创建 runtime 传 `stopEnabled: plain?.idle?.stop !== false` L7411 | 写路由仍是 `stuck-config`；GET 专用 `idle-rhythm`；文件 `idle-rhythm.json`（默认 stateDir） |
| 注入审计面板/数据 | 客户端没有专用 `injectionAudit` 渲染函数（仅注释 L15912 提及「注入审计那一页的小字」；审计在 state payload 里，由面板/其他消费） | `readInjectionAuditFile` L2150（tail 200 行）；`normalizeInjectionAudit` rules L5026-5039 | `<stateDir>/injections.jsonl`，封顶轮转 10MB×3 |
| 写锁状态 | `createDebtLockSection` L3080（未渲染，死导出） | `LOCKS_ROUTE_PATH` L1134；GET L4119-4133；`buildLocksPayload` L1143；`setLocksReader` index L10297 | `GET /api/dsh-goal-contract/locks`（客户端未调用） |

（`state-route.js` 状态 payload 的 `stuck: loadStuck()` 位于 L4820；`statePayload` 中 `injectionToggles`/`injectionAudit` 见 L3113-3117。）

## 5. 测试落点与建议分组

### 5.1 保留为主（仅随类表/文案/顺序做小改）

- 注入框架：`injection-budget.test.mjs`（6；纯预算函数 + 一条源码级「开工前注入通道接了硬闸」，若 prework 改道需改后者）、`log-bounded.test.mjs`（injection audit 封顶/轮转，12 处引用）、`state-route.test.mjs`（injectionAudit 33 处）、`state-payload-limit.test.mjs`。
- 保留的类：`recall-events.test.mjs`（12）、`answer-steer.test.mjs`（17）、`interrupt-notify-onboarding.test.mjs`（子代理中断通知，5）、`milestone-reminder.test.mjs` + `milestone-reminder-wiring.test.mjs`（20）、`goal-create-reminder.test.mjs` + `goal-create-reminder-wiring.test.mjs`（22）、`goal-ask-followup.test.mjs` + `goal-ask-followup-wiring.test.mjs`（16）、`goal-ask-void-settle.test.mjs`、`pending-settle-file.test.mjs`、`panel-pending.test.mjs` / `panel-pending-source.test.mjs`（待答面板与结算，非注入类）、`note-*`/`v5-note`/`projection*` 等非本单主题。
- 文本重复硬拦截：`text-repeat.test.mjs`（22）、`stream-breaker.test.mjs`（26）、`text-repeat-anomaly.test.mjs`（3）——逻辑保留；引用旧 `repeat-*` 类断言处改。
- 通用守卫：`mechanism-guards.test.mjs`、`model-text-mechanism.test.mjs`、`error-path-policy.test.mjs`、`no-test-only-switches.test.mjs`、`no-circular-import.test.mjs`、`line-endings.test.mjs`、`no-legacy-tool-names.test.mjs`、`behavior-contract-matrix.test.mjs`、`tools.test.mjs` 等——不专门守注入，但改完必须重跑并随新代码调整白名单/文案扫描（如 `mechanism-guards.test.mjs:161` 白名单、`model-text-mechanism` 文案唯一性会抓重复手抄文案）。

### 5.2 必改（钉住了 v4 要变的行为或类表）

| 测试文件 | 当前守卫 | 为什么必改 / 建议 |
|---|---|---|
| `injection-toggle.test.mjs`（15 例） | 15 类开关/审计类一一对应；`SIX_DEAD_SWITCHES` L39；`repeat-soft` 源码计数 L670-712；未处理消息开关 L714；死常量 L638 | 类表/出口一变就红；重写类清单与各注入点断言；保留「开关+审计」「读/写、同源」框架用例 |
| `injection-zero.test.mjs`（9 例） | 9 个已删类不出现；事件触发五类源码锚（含 `takeIdleNotice…`、`handlePendingCompanion(`、`stuckFiredIn`）；固定注入已删 | 更新 `INJECTION_CLASSES_REMOVED`/类表/源码锚；保留「每回合固定注入=0」「审计格式」「纯函数」 |
| `client-settings-toggles.test.mjs` | 15 项顺序/相邻、每类一行、label/hint 逐字、安全卡「两处 seek 源码」断言 L423-452、客户端镜像=服务端、dist 源哈希 | 类表/文案/安全卡语义一变全改；dist 重新构建后哈希自动匹配 |
| `lane-settings-cards.test.mjs`（11 例） | 三张卡、轮次控制两个 zone、三检测器行+idle 行、软提示 zone、`IDLE_RHYTHM_OPTIONS` 与服务端逐字相同、默认档/开关/路由 | 设置页重排/改文案/删 shortfall 或改 idle 行都要改；注意 `lane-settings-cards.test.mjs:383` 的镜像逐字断言 |
| `stuck.test.mjs`（9 例） | 配置默认/归一化（三检测器全开）、指纹、`detectStuck`、`stuckInstruction`、interrupt 配置 | 若 `INTERRUPT_KINDS` 只剩 textRepeat 或旧 detectStuck 退场，需要按新配置/新判定重写 |
| `stuck-wiring.test.mjs`（7 例） | 旧轮次控制 pre-step 注入【轮次控制】+欠账（L53-88）、只触发一次、不误报、t36 强断 `detectRepetition` 导入（L177）、t39 全仓接线 | 旧注入若改新软提醒，重写前三例；删死分支后改 L177/L206 |
| `repetition.test.mjs`（6 例） | `stuck.js` `detectRepetition` 纯函数 | 若删旧判据/函数：删；若保留则不动 |
| `interrupt.test.mjs`（26 例） | toolFail/loop 追踪器「拦」的判定 | 若保留检测器但只提醒：断言措辞改「提醒」；若整模块重写：按新纯逻辑重写 |
| `interrupt-wiring.test.mjs`（17 例） | pre-execute deny + `agent.cancel` + `interruptDenyText` 逐字 + 源码三件套 | 必须重写为「只提醒不拦截」；新提醒文案逐字另行断言 |
| `lane-fail-counter.test.mjs`（6 例） | 旧计数器已退场、只读白名单、阈值、`resetHitInterruptCounters` | 视新检测器实现保留/改写 |
| `lane-fail-wire.test.mjs`（9 例） | 真实入口 deny；新文案/计数；拒绝回执 | 必须重写与 deny 相关用例 |
| `round-control-fail-fix.test.mjs`（14 例） | 错误签名纯函数、`interruptResultIsRejection`、设置行标题（旧「工具连续失败」「原地报错」清零）、client/dist 同步 | 保留签名/拒绝识别用例；改设置标题/行文案断言与 dist 重建 |
| `stuck-interrupt-options.test.mjs`（7 例） | 三检测器默认值都在可选集、文本重复 5 档、上限 100、三消费点 options | 若 toolFail/loop 不再作为「强制打断」配置，需改默认/清单/消费点断言 |
| `state-route-interrupt-upper.test.mjs` | 配置上限钳制 | 随 `INTERRUPT_KINDS`/上限变化调整 |
| `shortfall.test.mjs` / `shortfall-wiring.test.mjs` / `shortfall-model.test.mjs`（21/11/7 例） | 词表/自认/用户驳回/计数/抽取模型判定/pre-step 注入【轮次控制 · 软提示】/源码守卫不 deny | t1 核实重叠后：若合流成统一软提示，按新契约重写或删掉重复用例；若保留 shortfall 作为唯一软提示，则仅改类名/文案与设置断言 |
| `idle-guard.test.mjs`（19 例） | `IDLE_STOP_MESSAGE` 逐字、`disarmNativeGoal`、`takeIdleNotice`、策略四条件、四档逐轮行为、运行层 detectFrom | 对「空转只提醒不拦截」：stop 策略/四条件/`disarmNativeGoal` 的空转路径要改；文案/档位纯函数可保留并改断言；`idle-guard-legacy-retired.test.mjs` 的「产品能力保留」也要同步 |
| `idle-guard-legacy-retired.test.mjs`（7 例） | 老引擎导出零残留、`src` 活代码无旧名、`IDLE_CONFIRM_*`、无 auto-check、mode 单档、四档/默认档/别名/暂停动作仍在（L184+） | 若 v4 删老引擎停轮能力/档位，需要改「产品能力保留」那一组；零残留守卫保留 |
| `t245-idle-stop.test.mjs`（3 例） | 运行层空转 stop 报出四条件与老提示、默认模式真 disarm、stop=false 对照 | 空转不拦截后：stop 路径不再或不产生；改为验证「只提醒、不 disarm」；保留等待拍板分支的 disarm 测试（如有） |
| `lane-settings-cards.test.mjs` 中 idle 部分（③⑥⑦⑧⑨⑩⑪） | idle 行与三检测器同结构、档位读写/默认/总闸 AND | 若 idle 不再有「拦截」语义，设置名/下拉/徽章/保存字段需按新设计重写 |
| `idle-anomaly-registration.test.mjs`（11 例） | `idle-interrupted` check id 两处一致、归 anomaly、面板分组 | 若空转不再「拦截」、不再写 `idle-interrupted`，需删/改这批用例；若保留诊断提醒则按新 id 调整 |
| `lock-conflict.test.mjs`（17 例） | 写锁整套 + 通知 + LOCKS 路由 | 若清写锁残项：删或彻底重写；只保留仍需要的观察记录测试（如有） |
| `lane-drop-tool-brief.test.mjs`（4 例） | 失败简报删干净 + 对照组强断 `pendingBriefs` 留给写锁通知 | 若删写锁/pendingBriefs：去掉对照组或整文件删；前 3 条「已删」守卫可保留 |
| `route-path-consistency.test.mjs`、`state-route-gate-ctx.test.mjs`、`panel.test.mjs` | 路由路径/同源校验/`createDebtLockSection` | 删 `LOCKS_ROUTE_PATH` 或死组件时同步改；`route-path-consistency` 的路径对表会随常量变化 |
| `companion-logic.test.mjs`（11 例） | T43 陪伴提醒/结算、task-161/165 文案与轮数、`GOAL_ASK_EVERY_TURN_REMINDER*` 选择器 | 删 `pending-question` 注入或删 `GOAL_ASK_EVERY_TURN_REMINDER*` 时改；只保留结算/待答功能的用例 |
| `goal-ask-followup-wiring.test.mjs` / `milestone-reminder-wiring.test.mjs` / `goal-create-reminder-wiring.test.mjs` | 各自私有行为 + 类表长度/顺序断言（见 §1.1） | 若类表顺序/数量变，只改这些文件中写死清单的断言；其余保留 |
| `inject-message-id.test.mjs`（9 例） | 注入消息 id + 旧捕获提醒文案/端到端注入（L166+） | 若删 `captureText`/`captureMergedNoticeText`，核对 166/216/242/291/378 是否还成立（v5 后可能只是纯函数/旧路径）；注入 id helper 本身保留 |
| `lane-capture-merge.test.mjs` / `lane-bug-keyword.test.mjs` | 捕获合并文案纯函数与捕获埋点 | 若删 `captureMergedNoticeText` 或 `captureText`：删/改；若只删注入不删纯函数：保留纯函数部分 |
| `panel-pending.test.mjs` / `panel-pending-source.test.mjs` | 待答面板/结算/投影 | 与 `pending-question` **注入类**无关，除非 v4 连陪伴提醒/待答功能一起删才动 |
| `goal-change-gate.test.mjs` 等在 `test/index.js` 重复 import | 垫片只在 L116、L274 各写一次 `import './goal-change-gate.test.mjs'` | 顺手可去重（不影响行为，非本单必须） |

### 5.3 只守旧行为、可优先考虑删/重写的文件（候选）

| 文件 | 只守什么 | 建议 |
|---|---|---|
| `repetition.test.mjs` | `stuck.js` `detectRepetition`（旧工具签名重复判据，生产已停用） | `detectRepetition` 删除则整文件删；保留函数则保留 |
| `lane-b-detectors.test.mjs` | `stuck.js` 三个旧纯函数 `detectLoop`/`detectTextRepeat`/`detectUserReject`（生产 0 调用） | 若 v4 清死代码：整文件删；若要保留其中一个（如作为新检测器逻辑）需逐段搬走/改写测试 |
| `lock-conflict.test.mjs` | 跨会话写锁整机制（t52/t53/t54，t55 后已不拒绝） | 写锁残项清理则整文件删（或只保留与新方案一致的部分） |
| `lane-drop-tool-brief.test.mjs` | 失败简报已删 + `pendingBriefs` 对照组 | 前三条保留；第四条随写锁通道删除而删/改 |
| `shortfall*.test.mjs` | shortfall 词表/模型/接线 | 仅在 t1 决定「全部清理」时删；若「合流保留」则改写成统一软提示测试，不要直接丢覆盖 |
| `interrupt-wiring.test.mjs` / `lane-fail-wire.test.mjs` | toolFail/loop 的 deny + cancel 行为（v4 明确不再硬拦截） | 优先改写成「只提醒不拦」，而不是删（保留检测/去重覆盖）；其中纯 `interruptDenyText` 逐字/源码三件套可删 |
| `t245-idle-stop.test.mjs` | 空转 stop + disarm（v4 改只提醒） | 改成「不 disarm、只提醒」对照；等待拍板的 disarm 另处保留 |
| `panel.test.mjs` 的 `createDebtLockSection` 两个用例（L3083/3094） | 死 UI 导出 | 删写锁时同步删，并从 `mechanism-guards.test.mjs:161` 白名单移除 |

### 5.4 改动后必须跑/注意的同步点

1. 任何 `src/client.js` 改动后：`node src/client.js`（= `npm run build:client`）重建 `dist/client.js`；`client-settings-toggles.test.mjs:765-767` 校验内嵌源 sha256，`round-control-fail-fix.test.mjs:369` 校验标题/说明与 dist 同步。
2. 任何类增删：`rules.js INJECTION_TOGGLE_CLASSES` ↔ `client.js INJECTION_TOGGLE_KEYS` ↔ `INJECTION_TOGGLE_CARDS` ↔ `INJECTION_TOGGLE_DEFAULTS` ↔ 状态路由校验（`buildInjectionTogglesRequestInit` 也只认 `INJECTION_TOGGLE_KEYS`）五处同步；测试多处写死 15/顺序。
3. 任何注入点：必须走 `injectWithAudit`（`index.js:4482`）；`inject-message-id.test.mjs` 源码守卫会检查注入通道收口与唯一出口。
4. 任何测试文件增删改名：同步 `test/index.js`（垫片自检 L705）与 `test/index.js` 注释；删除测试后 `node --test test/` 基线应相应减少例数（当前 3659）。
5. 任何文案/常量删除：`model-text-mechanism.test.mjs`（文案唯一性/示例可运行）、`mechanism-guards.test.mjs`（零引用导出/白名单）、`error-path-policy.test.mjs`（每个 catch 表态）、`no-test-only-switches.test.mjs`（测试专用开关白名单）会做全仓扫描；预计需随之调整白名单或删除注释里的旧名字（活代码不许残留已删名字）。
6. 本盘点未修改任何 `src/`、`test/`、`dist/` 或配置；写入后工作树只多 `docs/plans/2026-12-19-injection-v4-inventory.md`。
