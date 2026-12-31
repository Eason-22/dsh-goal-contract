/**
 * 入口垫片（不是测试用例本身）。
 *
 * 为什么需要它：本机 Node（v24.22.1）的 `node --test <目录>` **不展开目录**，
 * 而是把目录当成一个入口模块直接跑（最小复现：空目录里只放 a.test.mjs，
 * `node --test test/` 会 MODULE_NOT_FOUND 报 "Cannot find module ...\test"）。
 * 于是目录解析会落到这里，由它把全部用例显式装进来，让约定的验收命令
 * 在工作区根目录照常工作：
 *
 *     node --test plugins/dsh-goal-contract/test/
 *
 * 单独跑某一份也照旧：node --test plugins/dsh-goal-contract/test/smoke.test.mjs
 *
 * ⚠ 防复发（这条才是本文件存在的另一半理由）
 *   目录里每多一份 `*.test.mjs`，这里就必须多一次引用。否则新用例**根本不在
 *   验收命令里**，测试全绿只是假绿灯。下面那段自检拿 fs 列目录、用正则读本
 *   文件源码对账，漏引当场 throw，让它立刻变红。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

// ── 必跑用例：一份都不能少，缺一份就是漏跑 ────────────────────────────────
import './smoke.test.mjs';
import './path-kind-prefix.test.mjs';
import './upstream.test.mjs';
// ★★ 2026-11-27 补：这一份一直没被引用 —— 它那 23 例（含块重复判据的新用例）
//    从来没进过验收命令。垫片自检当时写了「目录里每份 *.test.mjs 都要被引用」，
//    但报错被 node:test 吞成 uncaughtException、不改 fail 计数（见下面的自检改造）。
import './stream-breaker.test.mjs';
// ★★ task-95：取会话句柄（agents 服务要走 reflect 层，不能直接 ctx.agents）。
import './goal-contract-session-handle.test.mjs';
// ★★ task-99：取会话对象优先走宿主 sessions 服务（权威）+ 发布失败必须把异常原文落盘。
import './publish-diagnostic.test.mjs';
// ★★ 2026-11-28 真机事故：真实分片回归夹具（turn 458/459 命中、460 不命中）。
//   日志只读；日志不在本机时用例 skip，不会把验收命令跑红。
import './real-stream-fixture.test.mjs';
import './text-repeat-anomaly.test.mjs';
import './ledger.test.mjs';
// 分片账本后端（shardLedgerPort）：一个目标一个 .jsonl，append 只追加一行（O(1)）。
import './ledger-shard.test.mjs';
// ★★ 2026-12-03：账本「等你拍板」标记的读侧（waitingHumanOf / WAITING_HUMAN_MARK）。
import './ledger-waiting-human.test.mjs';
// ★★ 2026-12-18 修复②：完成申请读侧 completionRequestOf（amend / declare 后旧 pending 作废）。
//   ★ 为什么必须登记：t1 新增后漏登记，垫片自检当场变红（跑不到它 = 假绿灯）。
import './ledger-completion-request.test.mjs';
// 账本一次性迁移（domainLedgerPort 路径 C）：整本 ledger.json → 分片目录；幂等 + 失败回退。
import './ledger-migrate.test.mjs';
import './tools.test.mjs';
// ★★★ v5（0.5.0）/ P3-1：老路由动作（append/queue/skip/replace/reopen/settleQueue）已下线 —— 替掉 4 个老文件。
import './route-retired.test.mjs';
// ★★★ v5（0.5.0）/ P3-1：工具面收口的机械守卫（4 工具 13 动作 / 老名字零注册 / N2 scope 只有一种形状）。
import './tool-registry.test.mjs';
// ★★★ task-A-2：goal_query（goal_status + goal_history + goal_debts 三合一）—— 6 条行为级用例。
import './goal-query.test.mjs';
// ★★★ task-A-3：goal_todo（goal_owe + goal_settle + goal_settle_queue 三合一）—— 7 条行为级用例。
import './note-tool.test.mjs';
import './goal-lifecycle.test.mjs';
// ★★★ 0.5.3（第二块）：**完成要用户确认 / 恢复免确认**的判别力用例（10 条，含一条真变异的反证）。
//   ★ 新增用例必须在本垫片里引用，否则验收命令 `node --test plugins/dsh-goal-contract/test/` 跑不到它。
import './goal-confirm-gate.test.mjs';
// ★★★ 0.5.3 真机修复（t23）：goal_lifecycle 每条输出路径的嵌套枚举值 ⊆ output.schema 声明（restart 的 resynced）。
import './goal-lifecycle-output-enum.test.mjs';
// ★★★ 0.5.3 真机修复（t24）：同步按钮状态以账本权威读侧为唯一来源（restart 后不许再显示「已完成」；待确认单独一态）。
import './sync-button-restart-state.test.mjs';
import './goal-item.test.mjs';
import './goal-contract.test.mjs';
import './rules.test.mjs';
import './state-route.test.mjs';
import './state-route-auth.test.mjs';
// ★★ task-11：准入闸取 connection 那一步不许把请求打死（真机 400 空体的根因）。
//   ctx.get 抛错 / tctx.connection 是抛错 getter —— 两种都得「拿不到闸就放行」。
import './state-route-gate-ctx.test.mjs';
import './panel.test.mjs';
import './critic.test.mjs';
import './client-boot.test.mjs';
// ★★★ v5（0.5.0）/ P3-1：面板 v5 改版（方案 / 里程碑为父 / note）—— 新增用例必须在本垫片里引用，
//   否则验收命令 `node --test plugins/dsh-goal-contract/test/` 跑不到它。
import './client-v5-panel.test.mjs';
// ★★ v5（0.5.0）/ t37：设置页按 v5-preview 重排（插话开关 / 安全拦截两张全宽卡 + 每卡保存）。
import './debts.test.mjs';
import './debts-query.test.mjs';
// ★★ t39（2026-11-28 真机事故）：「异常提醒」越界 → goal_debts 整只工具报废（70 个会话）。
//   产出侧拆出 anomalies 数组 + DEBT_KINDS 白名单兜底 —— 5 条行为级用例。
import './debts-anomaly-split.test.mjs';
// ★★ task-34：面板「异常提醒」分组从上线起一直是空的（服务端白名单把 anomaly 整条滤掉）。
//   放行 anomaly + 白名单过滤仍在 + 「还有 N 条没清」不计入异常提醒 —— 3 条行为级用例。
import './debts-anomaly-filter.test.mjs';
import './board.test.mjs';
// ★★★ t150：占用看板整套已删除（用户 2026-12-11 明确要求）——
//   原来这里导入的 `lane-board-implicit.test.mjs` 测的就是「写文件时自动登记占用 + 只提示不拦」
//   那套行为；机制连名字一起删了，用例文件也一起删（**测的是已删除机制，无法保留**）。
import './tabs.test.mjs';
import './closed.test.mjs';
import './tool-failed.test.mjs';
// ★ lane-tool-anomaly：「工具可能坏了」是**异常提醒**（不是欠账）—— 6 条行为级用例。
import './lane-tool-anomaly.test.mjs';
// ★ lane-anomaly-complete：goal_complete 成功回执末尾提一嘴异常提醒（纯提醒、不挡收尾）—— 4 条行为级用例。
import './lane-anomaly-complete.test.mjs';
// ★ lane-anomaly-group：面板第 2 列把「异常提醒」**单独分一组**显示（欠账组在上 / 异常组在下，
//   异常提醒**不计入**「还有 N 条没清」那个数）—— 5 条行为级用例。
import './lane-anomaly-group.test.mjs';
// ★ lane-drop-tool-brief：「上一轮工具失败简报」这条注入已删除（用户 2026-11-26 拍板）——
//   三条「删干净」+ 一条对照组（简报通道 pendingBriefs 必须留着，写锁释放通知还在用它）。
import './lane-drop-tool-brief.test.mjs';
// ★ lane-debt-trigger：欠账提醒触发点改成「目标全部里程碑完成时汇总一次」（2026-11-26 用户决策）—— 5 条纯函数级用例。
import './lane-debt-trigger.test.mjs';
// ★ lane-capture-merge：同一轮捕获到多条提醒 → **合并成一条**注入（不许一句一句刷屏）—— 6 条用例（含 1 条真机链路）。
import './lane-capture-merge.test.mjs';
// ★ lane-bug-keyword：「bug / 坏了 / 不对 / 要修」不许只落进未完结事项（④ 兜底）—— 必须先进里程碑 —— 5 条用例。
import './lane-bug-keyword.test.mjs';
import './max-goal-rounds.test.mjs';
import './goal-change-gate.test.mjs';
// 验收员（里程碑二审）的**行为级**用例：真调用 reviewMilestoneEvidence，不只看源码字样。
import './acceptance-reviewer.test.mjs';
// 甲方案①（2026-11-23）：验收员挂掉/未评审 → 不落完成 + owed 欠账 +「请提示用户」。
import './reviewer-down.test.mjs';
// 甲方案②（2026-11-23）：报告隔离 —— 验收员只看宿主采集事实，模型自述（label）不进二审输入。
import './report-isolation.test.mjs';
// 甲方案③（2026-11-23）：判据锁契约 + 一条一断言 —— 只许用契约判据、逐条列断言、不得新增要求。
import './critic-locked-criteria.test.mjs';
// 甲方案④（结构化声明 + 机器核对前置）：命令/文件/记录/语义四类声明，机器先核、全过才调语义评审
import './structured-claims.test.mjs';
// 承诺自动取证（契约第⑥条）：宿主扫模型自己说过的话。
import './promise-capture.test.mjs';
// 会话日志取证（契约第⑥条的真正数据源）：从 session.v4.jsonl.zstd 读最后一轮助手输出。
import './sessionlog.test.mjs';
// t98：多帧 zstd 会话日志必须逐帧读全（Node 某些版本只解第一帧 ⇒ 统计恒 0 条 ⇒ 假结论）。
import './sessionlog-frames.test.mjs';
// 卡住闸（契约第⑩条）：同一问题连续 N 轮没进展 → 强制按配置执行动作。
// 卡住闸的端到端接线（纯逻辑单测证明不了「事件接对了没有」）。
// ★ 契约第⑥条**行为实测**（2026-11-07 验收员点名要的）：
//   欠账没清就每 3 轮反复提醒（方案 C），清空后停止 —— 真的跑 7 轮看注入几次。
import './reminder.test.mjs';
// 动作轨迹采集（2026-11-07 用户拍板「先采数据」）：证明工具调用真的落进账本。
import './action-trace.test.mjs';
// 「同一动作反复重试」判据（第⑩条第二种）：拿真实账本数据当回归样本。
// P0-1 / P0-2 的验收测试（欠账带 id、临时文件实时核对）。
import './debt-id.test.mjs';
import './temp-file-gone.test.mjs';
// P0-3a：amend 换契约后，旧 ✅ 不许按序号继承。
import './acceptance-reset.test.mjs';
// task-19：验收结案（kind='acceptance-closed'）—— 结案后旧验收不再算「进行中」。
import './acceptance-closed.test.mjs';
// ★ task-20：goal_route 的 replace 前置检查（旧验收没结案就别换目标：没做完 → 拒且账本零写入；全做完 → 自动结案）。
import './route-replace-closes-acceptance.test.mjs';
// P0-5：目标变更闸在重启后不许锁死会话。
import './gate-after-restart.test.mjs';
// 上架通用性（契约第⑧条）：源码零生态名、依赖零他人插件、多端两半都在。
import './universality.test.mjs';
import './fallback-schema.test.mjs';
import './platform-portability.test.mjs';
import './contract-freshness.test.mjs';
import './contract-trace.test.mjs';
import './reviewer-parse.test.mjs';
import './reviewer-retry.test.mjs';
// ★ 2026-12-19（复核 §4.3）：思考字数与 finish 原因 / 截断识别 / 关键读数留痕。
// ★★ 0.5.7（t3）：验收员不设输出/超时上限 —— 全文输入、不传 maxTokens、外部取消/降级仍算未评审。
import './reviewer-truncation.test.mjs';
import './reviewer-unbounded.test.mjs';
// ★★ 0.5.7（t4）：固定具名验收员（每会话同一人、可冷恢复）—— 垫片登记由 t19 统一落，避免并行冲突。
import './reviewer-agent.test.mjs';
// ★★ 0.5.7（t5）：固定验收员接入里程碑验收路径的集成用例（t19 补登进垫片）。
import './reviewer-agent-integration.test.mjs';
import './critic-fallback.test.mjs';
// ★★ 2026-12-03：二审三档（pass / insufficient / needs-human）+「连续 2 次不够就转人档」。
//   不加这一行 = 这两个文件不在验收命令里，测试全绿只是假绿灯（本文件末尾自检会抓）。
import './critic-three-verdicts.test.mjs';
import './security-hardening.test.mjs';
// 2026-11-09 修「里程碑更新不了」的三条确定性缺陷（每条都有真读数，不是读源码断言）：
//   ① 账本写入：rename 退避重试 + 跨进程文件锁（真的起 3 个 node 进程并发写）；
//   ② goal_accept：环境类失败（子进程没起来）不算补证失败、不写 reject、不锁死里程碑；
//   ③ 面板勾选：服务端按契约原文取 text（不采信客户端），写回后必须能归约成已勾选。
import './ledger-concurrent.test.mjs';
import './accept-env-failure.test.mjs';
// ★ task-21：goal_accept 的 evidence 省略时回落到契约里那条里程碑写的命令。
import './accept-evidence-fallback.test.mjs';
import './accept-evidence.test.mjs';
import './temp-doc-gate.test.mjs';
import './promise-noise.test.mjs';
// ★★ t48：六道纯规则闸（七条真实样本 + 每道闸的反例）。
// ★★ t49：同一份文件里还钉了 C —— 六道闸的**跨轮去重**（下一轮再说同一句话不许记第二条）。
// ★★ t50：还有**归属闸**（注入区域不算承诺，样本 8/9）+ 逗号分句 + 主体剥离。
import './promise-gate.test.mjs';
import './inject-message-id.test.mjs';
// ★★ t51：欠账评分与 P0/P1/P2 档位（未结清列表按轻重排）。
import './debt-priority.test.mjs';
// ★★ t52：跨会话写锁（任务级单锁 + 无限等待 + 释放后通知 + shell 绕过如实标注）。
// ★★★ t150/t154：原来这里有「合并闸 / 占用看板 / 提示文案」那组用例的引用注释 ——
//   占用看板已整套删除（登记、提示、读侧都删了），那组用例随机制一起下线；
//   写锁的用例仍在上面（lock-conflict），它测的是「持有者还在不在」，与占用无关。

// ★★★ t57：全工具 render 契约守卫（返回值必须是内容数组，不是字符串）。
import './render-contract.test.mjs';
// ★★ t58：账本改名重试的退避 / 抖动 / 报文（累计等待毫秒数）。
import './rename-backoff.test.mjs';
// ★★★ t69：这里还钉了「注入参数必须层层转发」的接线守卫 + 降级闸工具层三条守卫
//   （未注入 → 拒 / 注入 false → 拒 / 注入 true → 放行）。
//   起因：`downgradeApproved` 只注到了 registerGoalTools、中间层没转发 → 真机上降级闸
//   永远拿不到许可，用户说了「可以降」也过不去。同一个病已复发三次，所以守卫是**遍历键名**比对的。
import './downgrade-gate.test.mjs';
import './debt-dedupe.test.mjs';
// ★★★ t35：老判定（legacy）已下架 ⇒ `auto-check.test.mjs`（自动核对 = 老引擎的判据之一）随老引擎一起删。
import './no-legacy-tool-names.test.mjs';



import './goal-tool-name-example-runs.test.mjs';
// ★★★ t194（机制一 / 机制二 / 机制三）：**模型可见文案单源 + 示例可照抄可跑通 +
//   写侧未知字段一律拒**（第十二轮审查 F1/F2/F3 做成机制的用例，不单独打补丁）。
import './model-text-mechanism.test.mjs';
// ★★★ t195 机制二：**行为契约矩阵**（4 工具 × 13 动作 × 每条真实返回路径，逐格真调）。
//   它并入了五把旧尺（13 动作输出校验 / 可见参数表 / goalId 声明 / 短名 / 旧词），
//   旧的那几把已删 —— 行为契约只留这一处真相。
import './behavior-contract-matrix.test.mjs';
// ★★★ t196 机制三：**错误路径必须表态**（每个 catch 都要 fail-closed 或标 degrade）。
import './error-path-policy.test.mjs';
// ★★★ t196 机制三：**守卫注册表 + 变异自证**（每条守卫必须能被改坏触发，报告真实数量）。
import './guard-registry.test.mjs';
// ★★★ t198 机制五（P0）：**零引用 / 幽灵分支 / 异步写读一致 / 测试质量**四条机制。
import './mechanism-guards.test.mjs';
import './capture-dedupe-restart.test.mjs';
import './auto-turn-ack.test.mjs';
import './acceptance-recalc.test.mjs';
import './history-numbering.test.mjs';
import './phase-trace.test.mjs';
import './debt-growth.test.mjs';
import './docs-exempt.test.mjs';
import './collectors.test.mjs';
// ★★★ t202（t203）：归属判定改**规则版**（默认，不调模型）+ 模型版做对照组 +
//   抽取失败也必须落点（无模型 / 超时 / 非法 JSON / 字段缺失都写一条 queue）。
import './goal-card-rule-route.test.mjs';
import './member-tools.test.mjs';
import './agentdriven-scope.test.mjs';
import './evidence-matching.test.mjs';
// ★★ t39：schema 漂移的全工具守卫（产出侧字段 ⊆ output.schema 声明）。
import './output-schema-drift.test.mjs';
import './acceptance-write.test.mjs';
// A5：证据命令的 cwd 必须优先取会话工作区（真机上拿到的是 .dsh/profiles/desktop）。
import './accept-evidence-cwd.test.mjs';
// A4：amend 只是插入/重排时，未改动的验收项必须保住已勾选（按文本匹配，不是按序号）。
import './amend-keep-checked.test.mjs';
import './amend-migrate-done.test.mjs';
// ★★ task-17：goal_amend 的「替换保护」——丢了已勾进度必须被拒（confirmReplace 放行 +
//    acceptance-replaced 留痕 + appendMilestones 只加不删 + 两条路不能一起走）—— 8 条用例。
import './amend-replace-guard.test.mjs';
// ★★ B层★★★-2：里程碑补证锁死时返回结构化 A/B/C 出路（补证/改措辞/弃）。
import './milestone-lock-options.test.mjs';
// B层★（task-166）：补证锁死自动记欠账（幂等）。
import './milestone-lock-debt.test.mjs';
// B层★（task-168）：goal_complete 欠账闸与 goal_debts 主清单同口径（coveredByMilestone 判定对齐）。
import "./complete-debt-coverage.test.mjs";
// ★ 2026-12-19（复核 §4.5）：收尾闸与里程碑提醒/清单同一把尺 —— 顶层无子验收的独立里程碑未勾也拦。
import './complete-gate-bare-milestones.test.mjs';
// ★ 2026-12-19（复核 §4.6）：验收通过后，同身份的过期 owed 欠账（reviewer-down / milestone-lock）自动结清。
import './acceptance-owe-auto-settle.test.mjs';
// ★★ B层★★-1：多条证据（证据数组）的分项结论（五面覆盖 + 严格 schema 兼容）。
import './multi-evidence.test.mjs';
// 证据数组被序列化成 JSON 字符串时的还原（2026-11-24 真机踩坑：白试 5 次才定位）。
import './evidence-json-string.test.mjs';
// 审法默认「只用代码核对」（2026-11-23 甲方案）：关掉二审时命令证据照过、
// 语义断言被退回要它换机器可核的证据、而「模型失效」仍按未评审处理（两者不许混）。
import './code-first-review.test.mjs';
// B层★★-2：纯文字验收条目自动包可勾子项（id 稳定 / 按 id 可勾 / 落盘契约不变 / 老形状不变）。
import './plain-accept-auto.test.mjs';
// M1：用户发话后「先对账再干活」的硬闸（首调拦截 + 留痕 + 抗重启）。
import './ack-gate.test.mjs';
// ★★ 目标路由闸（goal-route-gate）的用例**并在本文件里**
//   （test/goal-change-gate.test.mjs —— 两道「闸」放一起：
//    目标变更闸 + 目标路由闸）。
//   ★ 单开一个测试文件会多出一条 file_added 的越界（契约 allow 里的
//     `file_added:test.*` 匹配不到 `test/xxx.test.mjs` 这种带目录的路径）。
import './goal-change-gate.test.mjs';
// ★★ t31：goal_route 的第六个动作 replace（整段替换目标文字）的用例。
import './goal-route-replace.test.mjs';
// ★★ t32：replace 的 100 字上限硬校验（按码点算；append 等其它动作不受限）。
import './goal-route-replace-length.test.mjs';
// ★★ t33：原生目标同步的 agentId 透传（工具层包装函数 + 面板写路由）。
import './native-sync-agentid.test.mjs';
// ★★ task-18：goal_route 的 reopen / add —— 原生目标重同步的账本留痕
//   （各留一条 native-resync / 降级如实写 / 留痕失败不拖垮这次路由）。
import './goal-route-native-resync.test.mjs';
// ★★ 2026-12-01（commit a4c15e0）：goal_amend 把看板从「已完成」拉回「进行中」时，
//   原生目标那一侧也必须跟着回来（completed → active，留一条 native-resync）；
//   进行中时改 allow/deny 不许碰原生目标；子代理会话连读都不许碰 goals 服务。
import './goal-amend-native-resync.test.mjs';
// ★ task-5：当前队列只留 open —— noted（已并入目标）/ dropped 不再出现在队列里。
import './queue-open-only.test.mjs';
// ★ task-6：写侧看得见 noted —— 队列状态结算（settleQueueStatus）不再只认 open。
// ★ task-18：settleQueueStatus 的兜底结算 / 失败留痕 / texts 全空早退（四个场景）。
// ★ task-7：面板队列的显示层截断（几百字的原话在面板上要能一眼扫完；数据层一个字都不动）。
import './queue-truncate.test.mjs';
// ★ task-21：队列展示区 —— 没销掉的记录看得见（有 N 条没销掉）+ 已结案的目标标出来。
import './queue-failure-visible.test.mjs';
// ★★ task-132：面板「未完结事项」那几行的来源标签 —— 有来源就要**看得见字**，没来源不许渲染空标签。
import './queue-source-label.test.mjs';
// ★ task-22：兜底结算按文字相似度挑最像的一条（全都不像才退回最后一条 open）。
// ★ task-23：直接销账的独立入口 goal_settle_queue（按 id / 按文字挑；挑不中时账本一条都不写）。
// ★ task-9：汇报格式写进插件注入（目标 + 里程碑表格）—— 首句引导文案 + pre-step 一行提示。
import './report-format-tip.test.mjs';
// task-2：注入上下文硬预算上限（injection-budget）。
import './injection-budget.test.mjs';
// ★ task-12：面板「允许 / 禁止」两行的路径清单默认收起（显示层折叠，数据层一个字都不动）。
import './contract-paths-collapse.test.mjs';
// ★ task-11：goal_status 只读仪表盘（目标 + 里程碑完成度）——只读，账本一个字都不动。
import './goal-status.test.mjs';
// ★ task-15：回合末真结算了新想法 → 下一轮注入一句提醒（不拦工具，但别忘）。
import './turn-end-tip.test.mjs';
// ★ task-16：同步按钮右侧的「里程碑完成度」进度条（同步开了才显示；目标浮窗原样保留）。
import './goal-sync-progress.test.mjs';
// ★ task-31：三个工具 description 的「判据 + 正例/反例」文案钉住（goal_amend / goal_route / goal_accept）。
import './tool-descriptions.test.mjs';
// ★ lane-settings-cards：设置页三张独立功能卡（安全闸 / 轮次控制 / 强制打断）——源码守卫 + 渲染取证。
// ★ task-44：二审卡片里「控件在，但当前状态下不能用」的两种情形 ——
//   思考强度不支持时**禁用占位**（不许静默消失）+ 轮数在代码核对模式下**置灰并说明**。
import './settings-disabled-states.test.mjs';
// ★ task-40：文本重复的次数下拉改成 15/30/50/75/100 五档离散值 —— 可选集合自洽 + 服务端上限 ≥ 100。
// ★ task-42：服务端**保存路由** parseInterruptPatch 的「按 kind 取上限」—— textRepeat 能存 100，
//   且 toolFail/loop 的上限没被顺手放大。
// ★ lane-c1：goal_accept 的「可照抄的证据模板」——三种形态的**真字段名** + 分隔符禁令 + 一次只标一条。
import './lane-c1-accept-template.test.mjs';
// ★ lane-evidence-template：goal_accept 的**完整可照抄模板**（命令/文件/数组 + 三条禁令）落参数 schema + 工具 description 码点守门。
import './lane-evidence-template.test.mjs';
// ★ lane-acceptance-encode：验收条件的参数编码 —— 对象不许被摊平成伪 XML（老式字符串数组照旧能用）。
import './lane-acceptance-encode.test.mjs';
// ★ lane-b：三个轮次检测器的纯函数（工具连续失败 / 循环 / 文本重复 + 用户驳回分档）。
//   ★ 由主代理统一登记 —— 并行车道各自新增测试文件时必须在这里登记，否则全量报
//     「测试文件未被 index.js 引用」的 uncaughtException（看起来像崩溃，实际只是漏登记）。
// ★ 强制打断两个检测器（工具连续失败 / 循环检测）的**纯逻辑**零件（record / judge / reset）—— 15 条用例。
import './interrupt.test.mjs';
// ★ 强制打断**接进运行时**（post-execute 记录 → pre-execute 拦截 → 文案）—— 8 条端到端用例（含 5 组对照组）。
// ★★ 2026-12-19 失败判定扩大修复：报错正文/签名归一化、空正文未知、拒绝回执身份、写落地口径、设置行/横幅/dist 文案守卫。
import './round-control-fail-fix.test.mjs';
// ★ 强制打断第三个检测器「文本重复」：纯函数判据 + 真打断接线（session/event → agent.cancel）—— 16 条用例。
// ★ lane-ui2：「修改目标 / 修改里程碑」编辑区**只许内联**的源码守卫（浮层 / portal / 会话容器全禁）。
import './lane-ui2-popover.test.mjs';
// ★ lane-ui3：「目标契约」面板里验收条 + 里程碑**不许渲染两遍**（卡片内一份、卡片外不许重播）。
import './lane-ui3-dup-render.test.mjs';
// ★ lane-ledger-count：「目标和里程碑变更台账」**不许只显示 5 条**（12 条就渲染 12 条 + 自己的滚动容器）。
import './lane-ledger-count.test.mjs';
// ★ lane-capture-seen：捕获提醒去重状态的纯函数层（指纹 → 上次提醒时刻 + 30 分钟时间窗，零 fs 依赖）。
import './lane-capture-seen.test.mjs';
// ★ lane-capture-persist：捕获提醒去重状态的**落盘接线**（capture-seen.json 读写 + 重启后不再重复提醒）。
import './lane-capture-persist.test.mjs';
// ★ 里程碑 14：欠账挂靠「已完成验收」→ goal_debts 把这类条目挪进 coveredByMilestone。
import './debt-milestone.test.mjs';
import './goal-cache-background.test.mjs';
// ★ task-34：验收条目上的可选 trigger（用户原话摘录）——写侧收、读侧带回、goal_status 回显、渲染逐字不变。
import './acceptance-trigger.test.mjs';
// ★ 里程碑 15：目标做完后引导开新目标（goal_status 的 newGoalPrompt）—— 只是引导，不是闸。
import './goal-new-goal-prompt.test.mjs';
// ★ task-36：goal_amend 里「改代码里的某个值」≠「改验收条」的边界（第二层判据）。
// ★ task-37：原生 update_goal(status=complete) 被拒 —— 完成与否由用户判断，模型不许自己宣布收尾。
import './native-complete-gate.test.mjs';
// ★ task-38：同步按钮第四态「同步丢了」（开关还开着，但 DSH 原生目标已经不在了）。
import './sync-button-lost.test.mjs';
// ★ 里程碑5（防作假自检）：哨兵诱饵 + 变异自证（交假证据必须被拒）。
import './anti-fake.test.mjs';
// ★ #85：目标完成后把「未完结事项（新想法）」逐项摆出来裁决。
import './ideas-on-complete.test.mjs';
// ★ #85 补充：收尾时把「后来已经做过了」的那批另列一区（只标注，不销账）。
//   ★ 垫片自检要求目录里每份 *.test.mjs 都被本文件引用，否则新用例根本不在验收命令里。
import './queue-done-hints.test.mjs';
// ★★ 0.5.7：里程碑验收员不设自动超时/总时长预算（慢模型仍走完；外部取消才中止并降级）；旧路径 timeoutMs 仍生效。
import './reviewer-budget.test.mjs';
// ★ #98 同步按钮按「目标生命周期」显示（已完成 / 已暂停 / 推进中）。
import './sync-goal-lifecycle.test.mjs';
// ★ 2026-12-19 迁移：旧独立失败计数器已退场；lane-fail-counter 改为测唯一还活着的 toolFail 计数器
//   （旧导出零残留 + 只读白名单 + 阈值 3/6/10 + 会话/工具隔离 + 按 kind 清零 + 同错连续口径）。
// ★ 2026-12-19 迁移：lane-fail-wire 改为走真实 apply 钩子的 toolFail 接线对照
//   （同错 6 次拦 / 异错不拦 / 拒绝回执不喂计数 / 退出码非 0 不触发 / 只读白名单 / 开关关掉无旧文案拦截）。

// ★ lane-milestone-count：面板上的「勾」与底下那个数字必须是同一个数（2026-11-26 用户报障）—— 6 条用例。
import './lane-milestone-count.test.mjs';
// ★ lane-queue-visible：「系统自动兜底记下的队列条目」（kind=route/action=queue、无 queue.id）也要在面板「你说的待定」里看得见 —— 5 条用例（归约含它 / 对照组 / 确定性 / 已结算不显示 / 混合 5 条）。
import './lane-queue-visible.test.mjs';

// ★ shortfall：轮次控制 · 软提示的判定内核（自我验收标记 / 用户驳回分级 / 次数计数 / 三段文案，纯函数零件、尚未接线）—— 19 条用例。
// ★ shortfall-wiring：把上面那个内核**接进 pre-step**（模型自认 / 用户驳回 / 达阈值 + 防重复 + 待判队列）—— 11 条行为级用例（含真跑 pre-step 的端到端三条）。
// ★ shortfall-model：软提示接上**抽取模型**的语义判断（批量 JSON 判定 + 异步流水线 + 队列上限）—— 6 条行为级用例（全用假 llm 桩，不发真请求）。

// ★ acceptance-replace-guard：**canonical milestones 入口**上的验收替换闸（替换掉已勾的条目 ⇒ 拒绝；没有问句卡的 confirmReplace ⇒ 仍拒绝；有卡 ⇒ 放行 + acceptance-replaced 留痕；没勾的条目照旧放行；整份重抄不许抹掉已挣到的勾）—— 5 条用例。
import './acceptance-replace-guard.test.mjs';

// ★ injection-zero（v5 / P3-3）：注入清理（每回合固定注入 = 0 + 状态行 + 收尾清单 + 审计 + 按类开关）—— 6 条用例。
// ★ log-bounded（v5 / P3-3 / t62）：探针降噪 + 追加型日志封顶轮转（探针不写 stderr + 路径跟 stateDir +
//   10MB×3 轮转 + 注入审计同一 helper + 写侧非阻塞 + 读侧 200 行口径照旧）—— 9 条用例。
import './log-bounded.test.mjs';
// ★ injection-toggle（v5 / P3-3 / t41）：按类开关 + 注入审计的**回归**（六个死开关逐个可关 + 注入条数与审计行数一一对应 + 状态行只在第一轮 + 开关写回通道 + 类名一一对应）—— 16 条用例。
// ★ recall-events（v5 / P2-2）：按线索召回（五类事件 + ≤3 条×80 字 + surfaced 去重 + 零线索零注入）—— 8 条用例。
import './recall-events.test.mjs';
// ★ lane-panel-render-real：「目标契约」面板的**真实账本渲染守卫**（假 React 抓不到的那类）+ 错误边界守卫 —— 5 条用例。
import './lane-panel-render-real.test.mjs';
// ★ lane-undeclared-ref：`xxxRef.current` 用到的 ref 必须真的声明过（纯静态扫描）—— 3 条用例。
//   2026-11-26 面板整块空白的真凶就是这个：`tableRef` 从未声明 → ReferenceError。
import './lane-undeclared-ref.test.mjs';
// ★★ 2026-11-27：ctx.tools.guard 抛错必须 fail-open（否则所有工具都会
//    `Error: tool call aborted before dispatch`，整个会话动不了且不留任何日志）。
import './lane-guard-failopen.test.mjs';
// ★★ 2026-11-27：守卫对畸形入参不许抛（行为级，真的把 guard 回调抓出来喂）。
//   仓库里其它 harness 都把 guard 写成空实现 → 这个回调从来没被测过。
import './lane-guard-robust.test.mjs';
// ★★ task-33：goalContract 投影（src/projection.js）之前**零测试覆盖** ——
//   它的 `apply` 有一条官方硬要求：「对不关心的事件必须返回**同一个 state 引用**」。
//   这份用例把那条钉住（同一引用 / 新状态带 payload / 指纹去抖 / publisher 不重复写）。
import './projection.test.mjs';

import './idle-guard.test.mjs';
// ★★★ t35：老判定（legacy）复辟必红（老引擎导出/活代码/模块都不许再回来；留下的产品能力不许被误删）。

// ★★ 2026-12-04：自建提问卡（goal_ask / 待答清单 / 答案 steer 回填）+ 架构优化这一批新增的 6 份用例。
//   垫片自检要求目录里每份 *.test.mjs 都必须在这里引用，否则验收命令跑不到它（假绿灯）。
import './goal-ask.test.mjs';
// ★★ T125：作废必须落账（作废 → 写结算记录 → 读出来那条不在「还等着答」的那堆里；写失败不影响本轮），7 条用例。
//   垫片自检要求目录里每份 *.test.mjs 都必须在这里引用，否则验收命令跑不到它（假绿灯）。
import './goal-ask-void-settle.test.mjs';
import './answer-steer.test.mjs';
import './projection-pending.test.mjs';
// ★★★ t35：老判定（legacy）已下架 ⇒ `idle-guard-pending.test.mjs`（老引擎的「挂起待答问题」结构判据）随老引擎一起删。
import './panel-pending.test.mjs';
// ★★ task-139：一行三段（同步按钮 ｜ 进度条 ｜ 铃铛）＋ 右侧抽屉这版新界面的验收断言 —— 7 条用例，
//   含「组件身份必须稳定」那道防「拖垮宿主」的闸。
//   垫片自检要求目录里每份 *.test.mjs 都必须在这里引用，否则验收命令跑不到它（假绿灯）。
import './dock-row-bell.test.mjs';
// ★★ task-127：浮窗取数口径统一（状态路由是唯一权威）+ 投影的 PTC 子调用分支也认作废 —— 8 条用例。
//   垫片自检要求目录里每份 *.test.mjs 都必须在这里引用，否则验收命令跑不到它（假绿灯）。
import './panel-pending-source.test.mjs';
import './schema-guard.test.mjs';
// ★★ t13b：循环依赖守卫（rules.js ↔ ledger.js 拆环后的防复发闸）—— 6 条用例。
//   垫片自检要求目录里每份 *.test.mjs 都必须在这里引用，否则验收命令跑不到它（假绿灯）。
import './no-circular-import.test.mjs';
// ★★ t14：路由 / 操作名常量两端一致性守卫（client.js ↔ state-route.js）—— 7 条用例。
//   垫片自检要求目录里每份 *.test.mjs 都必须在这里引用，否则验收命令跑不到它（假绿灯）。
import './route-path-consistency.test.mjs';
// ★★ 2026-12-05 发 0.3.0 前垫片自检发现漏引，补上；此前一直没进验收命令（T43 提问卡陪伴逻辑：用户在场作废 / 正文答复识别 / 撤问 / 用户离开提醒，6 条用例）。
import './companion-logic.test.mjs';
// ★★ 2026-12-05 发 0.3.0 前垫片自检发现漏引，补上；此前一直没进验收命令（多条证据里某条失败要把那条命令的真实输出带给模型 + 输出上限截断说明，5 条用例）。
import './multi-evidence-output.test.mjs';
// ★★ 2026-12-05 发 0.3.0 前垫片自检发现漏引，补上；此前一直没进验收命令（面板读数与进度条读数必须完全相等，2026-12-05 新加的 8 条用例）。
import './progress-count-parity.test.mjs';
// ★★ task-102：对外说明「读数句」守卫 —— README.md / README.en.md / CHANGELOG.md 里
//   带读数的句子必须能对上一份 docs/measurements/ 下的实测记录，对不上就红并点名是哪一句。
//   垫片自检要求目录里每份 *.test.mjs 都必须在这里引用，否则验收命令跑不到它（假绿灯）。
import './measurements-claims.test.mjs';
// ★★ 2026-12-06：承诺识别的评测三件套（正例 / 负例 / 待确认三桶，共 96 句）。
//   改前基线读数与改后读数都记在 docs/measurements/2026-12-06-promise-capture-eval.md。
//   这份文件必须在这里引用，否则整仓验收命令跑不到它（垫片自检会当场报漏引）。
import './promise-eval-corpus.test.mjs';
// ★★★ t230：助手侧承诺精度闸（31 条真实误抓 + 10 条真承诺的回归门槛）。
import './promise-assistant-precision.test.mjs';
// ★★★ t246：账本**坏行** —— 跳过坏行、保住其余，并且**点名**（行号 / 原因）。
//   垫片自检要求目录里每份 *.test.mjs 都必须在这里引用，否则验收命令跑不到它（假绿灯）。
import './t246-ledger-bad-line.test.mjs';
// ★★★ t239 机制③：被跟踪的文本文件必须是 LF（CRLF 守卫 + 反证）。
import './line-endings.test.mjs';
import './route-gate-diagnostic-not-error.test.mjs';
// ★★★ t233：把精度闸接进**生产入口**（源码级守卫 + 真机 31/10 端到端复算 + 用户侧零变化）。
import './promise-production-wiring.test.mjs';
// ★★★ t234：助手侧**召回**补洞（review t232 的 F1 时间词 / F2 动作词 / F3 条件从句 /
//   F5 回声豁免 + F4 英文最小覆盖；精度不回退：31 条真实误抓仍 ≤2）。
//   垫片自检要求目录里每份 *.test.mjs 都必须在这里引用，否则验收命令跑不到它（假绿灯）。
import './promise-assistant-recall.test.mjs';
// ★★★ t244：三条回执 / 批准类缺陷（里程碑 id 回执说谎 / 改 claim 绕过批准闸 /
//   豁免回执修订号旧）；每条都带「改坏必红」。
import './t244-receipt-truth.test.mjs';
// ★★ t12（t245）：两条机制补洞 —— ① `data/` 的过期清理**接进启动流程**
//   （以前那三件套全仓零调用点 ⇒ data/ 只增不删）；② 默认模式（active）下
//   「空转就停」必须**真的 disarm**（以前新检测器没有 stop 分支 ⇒ 整条路不可达）。
//   两条都带「改坏必红」用例（把接线掐掉 ⇒ 对应用例当场变红）。
import './t245-data-cleanup.test.mjs';
// ★★ 2026-12-06：会话事件那条链换掉之后（不再往会话日志写自定义事件）：
//   ① 「待答结算」落插件自己的状态文件：**一个会话一份**（pending-settle/<会话id>.json）
//      + readPendingEntries 合并 + 清理（会话目录不在了才删）+ 文件名安全 + answer 不截断（24 条用例）。
//   ② 面板的「刷新信号」refreshSeq：变了才重新取数、**不许轮询**（12 条用例）。
//   垫片自检要求目录里每份 *.test.mjs 都必须在这里引用，否则验收命令跑不到它（假绿灯）。
import './pending-settle-file.test.mjs';
import './panel-refresh-signal.test.mjs';
// ★★ 2026-12-06：承诺的**显示标记**（「（共享）」/「（无期限）」）—— 文案 + 判重不被标记稀释。
//   ① 账本里已有带标记的承诺时，同一件事再说一遍不许记第二遍（G6 判重口径不被标记撑掉）。
//   ② 标记文案四种情形（共享 / 无期限 / 两个都有 / 都没有）。
//   垫片自检要求目录里每份 *.test.mjs 都必须在这里引用，否则验收命令跑不到它（假绿灯）。
import './promise-flag-marker.test.mjs';
// ★★ 2026-12-06：承诺的**来源标签**（面板上「谁记的」）+ **每回合承诺申报短唤起**。
//   ① 面板来源标签四种情形（规则层抓到的承诺 / 模型记的 / 自动检查项 / 机器自动发现）。
//   ② 每回合短唤起：人类回合念一次、同回合不重复、用户再发话再念一次、自动续跑轮不念。
//   垫片自检要求目录里每份 *.test.mjs 都必须在这里引用，否则验收命令跑不到它（假绿灯）。
import './promise-source-label.test.mjs';
// ★★ 2026-12-06（task-126）：承诺记**两本** —— 用户说的 / 助手说的话（用户拍板 B）。
//   ① 用户说的承诺入账且带（共享）/（无期限）标记；
//   ② 助手说的那句进助手那一本（source=auto-assistant），不再冒充用户承诺；
//   ③ 同一句话用户说一次、助手说一次 ⇒ 两条都在（互不判重）；同本内照旧判重；
//   ④ 守卫：账本 source 取值 ⊆ 声明的允许集合，且都在工具 output schema 允许范围内；
//   ⑤ 面板「未完结事项」那几行真的渲染出来源标签。
//   垫片自检要求目录里每份 *.test.mjs 都必须在这里引用，否则验收命令跑不到它（假绿灯）。
import './promise-two-books.test.mjs';
// ★★ task-174：首次引导「已看过」状态 + 二审「未评审」标记（服务端那半）。
import './onboarding-state.test.mjs';
// ★★ task-175：空转拦截写 idle-interrupted 记录 + 子代理被打断通知主代理
//   + onboarding 两处偏差（读失败 / 写失败 ⇒ 不弹）。
import './interrupt-notify-onboarding.test.mjs';
// ★★ task-176：客户端那八件事（引导浮窗 / 设置页横幅与提示 / 铃铛说明 / 红条按会话过滤）—— 14 条用例。
//   垫片自检要求目录里每份 *.test.mjs 都必须在这里引用，否则验收命令跑不到它（假绿灯）。
import './client-onboarding-hints.test.mjs';
// ★★ task-177：首次引导卡**从「目标契约」面板搬到输入框上方那一行** —— 8 条用例
//   （面板里不再渲染它 / dock 行里渲染它 / 两个按钮都写「已看过」/ 面板没挂载时给人话路径提示
//     / 面板挂着时走面板那个动作 / 不挡干活 / 没有新增插槽注册 / 判据来自状态路由）。
//   垫片自检要求目录里每份 *.test.mjs 都必须在这里引用，否则验收命令跑不到它（假绿灯）。
import './panel-onboarding-dock.test.mjs';
// ★★ task-178：引导卡换成**用户定稿文案**（三步有序列表 + 界面名加粗）+ **只留一个「我知道了」** —— 5 条用例
//   （标题正文逐字 / 三步逐字 + 有序列表 / 界面名加粗 / 只剩一个按钮 / 源码里搜不到旧按钮与跳转逻辑）。
//   垫片自检要求目录里每份 *.test.mjs 都必须在这里引用，否则验收命令跑不到它（假绿灯）。
import './onboarding-final-copy.test.mjs';
// ★★ 2026-12-19 改写（替换旧 task-180「退出码非 0 算失败」断言）：工具失败的唯一判定口径 ——
//   isError:true / 有效 error 才算失败；退出码非 0、正文 `[exit code: 1]`、空 error 都不算；
//   退出码 1 的正常命令连 6 次不触发 toolFail；真正宿主失败同错 6 次仍被拦；文案真实计数；
//   并含新工具失败追踪器入口的对照。
//   垫片自检要求目录里每份 *.test.mjs 都必须在这里引用，否则验收命令跑不到它（假绿灯）。
import './interrupt-exit-code.test.mjs';
// ─────────────────────────────────────────────────────────────────────────────
// ★★★ t70：把**新检测（sentinel）与验收链路**的新用例登记进垫片。
//
//   为什么必须登记（垫片自检的规矩）：目录里每多一份 *.test.mjs，这里就必须多一次引用，
//   否则 `node --test test/` **根本跑不到它** —— 跑出来的是**假绿灯**。
//   （t26 / t29 / t30 各自新增了用例但没登记，垫片自检当场变红，一直没清。）
//
//   这一批 11 份（一次性清干净）：
//   · 验收链路（t29）：勾不上诊断 / 可证伪预检 / 正式偏差单；
//   · 新检测内核（t25 / t26 / t28 / t3）与离线回放（t30）。
// ─────────────────────────────────────────────────────────────────────────────
// 验收链路（t29 · 施工总纲 §15.5）
import './accept-diagnosis.test.mjs';
import './acceptance-preflight.test.mjs';
import './deviation.test.mjs';
// 新检测内核（t25 会话活动 / t26 验收预检 / t3 四层空转 / t28 运行层）
import './sentinel-activity.test.mjs';
import './sentinel-message-state.test.mjs';
import './sentinel-accept-precheck.test.mjs';
import './sentinel-idle-v2.test.mjs';
// ★★ Issue #9：idle-v2 临时路径归一化线性化回归（旧正则二次回溯卡死；含 100 万字符无空白
//   token 的隔离子进程用例）。新增用例必须在本垫片登记，否则垫片自检当场变红、验收命令跑不到它。
import './idle-volatile-normalize.test.mjs';
// ★★★ t34：老判定（legacy）下架 —— 旧配置自动迁到新判定（幂等 + 不读坏 + 判别力）。
//   ★ 为什么单列一行：新增后没登记，垫片自检当场变红（跑不到它 = 假绿灯）。
import './sentinel-legacy-migration.test.mjs';
import './sentinel-wiring.test.mjs';
// ★★★ t37（中-4 判别力）：`completionPending` 必须按**全量账本**算（不受回包 200 条裁剪影响）。
//   ★ 为什么单列一行：新增后没登记，垫片自检当场变红（跑不到它 = 假绿灯）。
import './completion-pending-full-ledger.test.mjs';
// 面板（t56）：勾不上诊断区 + 偏差单展示（t34：检测器开关那张卡已随老判定下架删掉）。
//   ★ 为什么单列一行：t56 新增后没登记，垫片自检当场变红（跑不到它 = 假绿灯）。
import './sentinel-panel.test.mjs';
// 离线回放（t30）
import './sentinel-replay.test.mjs';
// ★★★ v5（0.5.0）/ P2-1：未完结事项（note）—— 形状与工具行为 / 旧欠账读侧兼容 / 四类来源静默捕获。
//   ★ 为什么单列三行：新增后没登记，垫片自检当场变红（跑不到它 = 假绿灯）。
import './note-contract.test.mjs';
import './note-legacy-debts.test.mjs';
import './note-capture.test.mjs';
// ★★★ v5（0.5.0）/ P2-1：总纲 §6.4 点名的 P2 验收文件（§6.6 的验证命令 `node --test test/v5-*.test.mjs` 跑它）。
import './v5-note.test.mjs';
// ★★★ t101：**证据脚本**（scripts/verify-tests.mjs）自己的回归用例 ——
//   钉住三条行为：有失败 exit 1 / 全过 exit 0 / 1 通过 + 1 skipped exit 0 且报出 SKIPPED。
//   ★ 为什么必须登记：垫片自检要求目录里每份 *.test.mjs 都被引用，
//     不登记它当场变红，而且验收命令 `node --test test/` 根本跑不到它（= 假绿灯）。
import './verify-tests-script.test.mjs';
// ★★★ t123：**测试专用开关的静态守卫** —— 禁止用例用 `idleOptions` / `requireFullWindow`
//   这类「只有测试才会传」的开关把不可达场景伪造成可达（t115 事故的机制性防线）。
//   ★ 为什么必须登记：垫片自检要求目录里每份 *.test.mjs 都被引用，
//     不登记它当场变红，而且验收命令 `node --test test/` 根本跑不到这道守卫。
import './no-test-only-switches.test.mjs';

// ★★★ t225：证据清单脚本（scripts/evidence-0.5.0.mjs）的用例 —— 14 行读数 / 判据式退出 / 干净检出可跑。
import './evidence-script.test.mjs';

// ── 2026-12-12 性能清亮（批次：T1~T4）新增的用例登记 ──────────────────────
//   ★ 垫片自检的规矩：目录里每多一份 *.test.mjs，这里就必须多一次引用，
//     否则 `node --test test/` 跑不到它 ⇒ 假绿灯。
//   · publisher-gate.test.mjs：可见水位闸（没变就不构建；异常一律降级构建）。
//   · apply.test.mjs：apply() 这一层的接线用例（闸接在生产路径上）。
//   · state-payload-limit.test.mjs：状态回包瘦身（只发最近 N 条 + 裁剪字段）。
//   · ledger-read-cache.test.mjs：分片账本读缓存（一次状态构建只读一遍）。
//   · projection-visible-watermark.test.mjs：投影的可见水位闸（可见数据变了才刷新）+ 回包裁剪。
//   · client-fetch-dedupe.test.mjs：客户端按会话的取数仓库（同一个刷新信号只发一次请求 + 裁剪提示）。
import './publisher-gate.test.mjs';
import './apply.test.mjs';
import './state-payload-limit.test.mjs';
import './ledger-read-cache.test.mjs';
import './projection-visible-watermark.test.mjs';
import './client-fetch-dedupe.test.mjs';
import './system-prompt-section-removed.test.mjs';
// ★★ 2026-12-15（t10）：空转判定第 1 层「等待态」接上**子代理运行状态**
//   （子代理还在跑 ⇒ 一直算等待、不判空转）+ 读取层的失败兜底。
//   垫片自检要求目录里每份 *.test.mjs 都被本文件引用，否则验收命令跑不到它（假绿灯）。
import './idle-subagent-waiting.test.mjs';
// ★★ 2026-12-19（t18 / t17）：等待态覆盖「被打断补记」路径 —— 真实 apply 的 agent/pre-step
//   补记时也读取运行中子代理数（同一来源/超时/树根限制）+ 对照（running=0/读取失败仍判空转、
//   正常收尾等待保持、非树根不采用、未处理消息提醒不被吞、懒读取对照、旧调用形状兼容）。
//   垫片自检要求目录里每份 *.test.mjs 都被本文件引用，否则验收命令跑不到它（假绿灯）。

// ── 2026-12-17 简化目标契约 + 里程碑更新提醒（t2 / t3 / t4）新增用例登记 ─────
//   ★ 垫片自检的规矩：目录里每多一份 *.test.mjs，这里就必须多一次引用，
//     否则 `node --test test/` 跑不到它 ⇒ 假绿灯。
//   · plan-removal.test.mjs：服务端移除执行方案 / 执行文档整套的守卫（impl-A）。
//   · state-notes-payload.test.mjs：state.notes 全量归约 / 去重 / 截断仍在（impl-A）。
//   · milestone-contract.test.mjs：迁出的 canonical milestones 与批准闸非方案用例（impl-A）。
import './plan-removal.test.mjs';
import './state-notes-payload.test.mjs';
import './milestone-contract.test.mjs';
//   · milestone-reminder.test.mjs / milestone-reminder-wiring.test.mjs：里程碑提醒（陈旧兜底 + 目标收尾确认）纯函数 + 运行层接线（2026-12-29 改造）。
//   · temp-artifact-tempdir.test.mjs：系统临时目录 temp-artifact 口径（impl-B）。
//   · plan-runtime-removal.test.mjs：运行层移除执行方案钩子 / 不清理旧 data 的守卫（impl-B）。
import './milestone-reminder.test.mjs';
import './milestone-reminder-wiring.test.mjs';
import './temp-artifact-tempdir.test.mjs';
import './plan-runtime-removal.test.mjs';
//   · client-two-cols-changes.test.mjs：两列面板 / 改动记录浮窗迁移 / 消费 state.notes（impl-C）。
import './client-two-cols-changes.test.mjs';

// ── 2026-12-17 目标创建提醒 + 去掉系统提示段（t2 / t3 / t4）新增用例登记 ───────
//   ★ 垫片自检的规矩：目录里每多一份 *.test.mjs，这里就必须多一次引用，
//     否则 `node --test test/` 跑不到它 ⇒ 假绿灯。
//   · goal-create-reminder.test.mjs：目标创建提醒纯模块（2026-12-17 rev2：新文案 210 码点 / 只认正整数 turn / 无目标+正偶数轮 due / 3 键状态）。
//   · goal-create-reminder-wiring.test.mjs：目标创建提醒运行层接线（rev2：只在主会话且无目标的双数轮注一次 / 奇数轮不注 / 同 turn 不重复 / 旧交付证据已删 / 开关审计 / turn 缺失不猜奇偶）。
//   · system-prompt-section-removed.test.mjs：Goals and milestones 系统提示段已移除的防复活守卫（impl-B；旧 system-prompt-goals-milestones.test.mjs 已删）。
import './goal-create-reminder.test.mjs';
import './goal-create-reminder-wiring.test.mjs';

// ── 2026-12-19 模块4：待用户决定提醒（goal-ask-followup）纯模块新增用例登记 ─────
//   ★ 垫片自检的规矩：目录里每多一份 *.test.mjs，这里就必须多一次引用，
//     否则 `node --test test/` 跑不到它 ⇒ 假绿灯。
//   · goal-ask-followup.test.mjs：独立注入类 goal-ask-followup / 逐字 127 码点文案 /
//     中英双语“向用户要决定”句式（末尾 500 码点；中文 172 条调研样本离线回测 + 英文人工五类正反例）/
//     下一 turn 结束或累计 12 模型步到期 / 用户回复·goal_ask·pending 清除 / 只到期一次 / 状态归一化与坏输入不抛。
import './goal-ask-followup.test.mjs';
//   · goal-ask-followup-wiring.test.mjs：待用户决定提醒运行层接线（独立类/开关/状态；末 500 字命中；
//     下一 turn 结束或累计 12 模型步先到注入一次；用户回复/已调 goal_ask/pending 清除；与里程碑共用最终回复读取）。
import './goal-ask-followup-wiring.test.mjs';

// ── 可选用例：目录里存在才加载 ────────────────────────────────────────────
// 将来新增可选用例时写在这里；文件不存在就直接跳过，不会把垫片写崩。
const OPTIONAL_CASES = [];

const HERE = path.dirname(fileURLToPath(import.meta.url));

for (const name of OPTIONAL_CASES) {
  if (fs.existsSync(path.join(HERE, name))) {
    await import(`./${name}`);
  }
}

// ── 防复发自检：目录里的每份用例都必须被本垫片引用 ─────────────────────────
// ═══════════════════════════════════════════════════════════════════════════
// ★★★ 2026-12-19 注入整改 v4：新行为/设置/白名单守卫
// ═══════════════════════════════════════════════════════════════════════════
import './injection-v4-soft-core.test.mjs';
import './injection-v4-index.test.mjs';
import './injection-v4-settings.test.mjs';

// ★★★ 2026-12-19 v4 新增守卫：
import './sentinel-audit-resilience.test.mjs';
// ★★★ 2026-12-19 v4 白名单/行为守卫：
import './injection-v4-whitelist.test.mjs';
import './injection-v4-behavior.test.mjs';

// ── 2026-12-26 临时落点统一收口（方案 A / AGENTS §15）────────────────────────
//   ★ 垫片自检的规矩：目录里每多一份 *.test.mjs，这里就必须多一次引用，
//     否则 `node --test test/` 跑不到它 ⇒ 假绿灯。
//   · temp-sandbox-guard.test.mjs：test/ 与 scripts/ 临时落点静态守卫 + 代表族/负例/回收失败可见性机器断言。
import './temp-sandbox-guard.test.mjs';

// ── 2026-12-26 B+C 任务联动 + 宿主 0.4 小兼容新增用例登记 ─────────────────────
//   ★ 垫片自检的规矩：目录里每多一份 *.test.mjs，这里就必须多一次引用，
//     否则 `node --test test/` 跑不到它 ⇒ 假绿灯。
//   · task-readiness.test.mjs：C 核心纯模块（只读团队 / coverageOf 绑定 / 就绪判据 / 证据线索 / 归一化）。
//   · task-readiness-state.test.mjs：状态载荷接线 taskReadiness（state-route + projection reader；回调可空 / 抛错降级 / 不串会话）。
//   · task-readiness-tools.test.mjs：goal_milestone(list) 任务联动块 + goal_lifecycle 成功回执 bindingGuidance。
//   · task-readiness-client.test.mjs：面板徽章纯校验/透传/渲染（ready 才出徽章，不自动勾选）。
//   · task-readiness-wiring.test.mjs：index 运行层接线（只读任务联动数据、预算、缓存失效、不自动 accept；不再单独注入就绪提醒）。
//   · host-0-4-compat.test.mjs：宿主 0.4 小兼容（schemastery peer 范围 + environment/change 未知事件原样返回）。
import './task-readiness.test.mjs';
import './task-readiness-state.test.mjs';
import './task-readiness-tools.test.mjs';
import './task-readiness-client.test.mjs';
import './task-readiness-wiring.test.mjs';
import './host-0-4-compat.test.mjs';
// ── P3 收尾清单构建器真实行为用例（300 字上限常量被删会当场 ReferenceError 变红）──
import './closing-list.test.mjs';
const SHIM_SOURCE = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8');

/**
 * 从本文件源码里解析出「被引用」的用例名。
 *  - 静态引用：任何 './xxx.test.mjs' 形式的引号串；
 *  - 可选登记：OPTIONAL_CASES 数组里登记的 xxx.test.mjs。
 * @param {string} source
 * @returns {Set<string>}
 */
function referencedCaseNames(source) {
  const names = new Set();
  for (const m of source.matchAll(/['"]\.\/([^'"]+\.test\.mjs)['"]/g)) {
    names.add(path.basename(m[1]));
  }
  const optional = source.match(/OPTIONAL_CASES\s*=\s*\[([^\]]*)\]/);
  if (optional) {
    for (const m of optional[1].matchAll(/['"]([^'"]+\.test\.mjs)['"]/g)) {
      names.add(path.basename(m[1]));
    }
  }
  return names;
}

const referenced = referencedCaseNames(SHIM_SOURCE);
const onDisk = fs.readdirSync(HERE).filter((f) => f.endsWith('.test.mjs'));
const missing = onDisk.filter((f) => !referenced.has(f));

// ★★ 2026-11-27 改造：这里原来是直接 `throw`。
//
// 但 node:test 会把模块顶层的 throw 吞成 uncaughtException，只输出一行
// `ℹ Error: A resource generated asynchronous activity after the test ended...`，
// **fail 计数一点不变**。实测后果：这道自检明明在喊「stream-breaker.test.mjs 没被引用」，
// 而报表照样是「fail 11（全是既有失败）」，谁也不会注意到 —— 那 23 个用例
// 就这么漏在验收命令外面，长达数月。
//
// 改成一条真测试：漏引用会直接让 fail 计数 +1，报表当场变红。
test('★★★ 垫片自检：目录里每份 *.test.mjs 都必须被本文件引用', () => {
  assert.deepEqual(
    missing,
    [],
    `测试文件未被 index.js 引用: ${missing.join(', ')}`
      + '（新增用例后必须在本垫片里引用，否则验收命令 node --test '
      + 'plugins/dsh-goal-contract/test/ 跑不到它）',
  );
});
