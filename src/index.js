/**
 * dsh-goal-contract —— 会话目标的「宪法 + 违宪审查」
 *
 * ★ 当前状态：**批次一 · 第 2 单 —— 目标账本 + 五个工具**。
 *   这个文件只做三件事：建账本、注册工具、把服务挂出去。
 *   契约的形状与漂移判定在 `src/ledger.js` 与 `src/tools.js`；
 *   漂移规则、审批卡片**还没做**（见 README.md 的「未实现」清单）。
 *
 * 实现约束（后续单据继续遵守）：
 *   - 只用 node 内置模块；不 import 任何 @deepseek-ai/* 包，
 *     profile 解析时不会因为缺包而挂掉。
 *     （**例外**：配置 schema 用 `@deepseek-ai/schemastery`，但它是**动态加载**的 ——
 *     取不到就走内置的等价构造器，绝不让整个插件因为缺包而挂掉。）
 *   - 不跨仓 import 其它插件的私有模块；写法可以抄，代码不共用
 *     （见 ORIGIN.md 第 1 节的出处说明）。
 *
 * @module dsh-goal-contract
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
// ★★ t34：空转哨兵要判「工作区有没有被改动」⇒ 跑 git（**只读**命令；
//   程序名与参数都是字面量 —— 与 src/debts.js 的 gitStatusPorcelain 同一套口径）。
import { execFileSync } from 'node:child_process';
// ★ 插件根目录要从 `import.meta.url` 推（src/index.js 的上一级就是插件根）——
//   与 src/tools.js / src/state-route.js 里的 PLUGIN_ROOT **同一套算法**。
import { fileURLToPath } from 'node:url';

import {
    ackGateBlockedThisTurn,
    contractIsEmpty,
    createLedger,
    domainLedgerPort,
    reduceGoalState,
reducePhaseTrail,
    // ★★ t30（M14）：采集器四维覆盖（纯投影，重启后照样读得回来）。
    collectorCoverage,
    serviceOf,
    // ★★ t84：目标卡与新想法队列的归约（当前卡片 / 当前队列）。
    reduceAcceptanceState,
    goalCompletion,
    reduceGoalCard,
    // ★★ 2026-12-03：读侧认「等你拍板」标记（二审判出 needs-human 时写进 pause.reason）。
    waitingHumanOf,
    // ★★★ v5（0.5.0）/ P3-2（M1）：**轮次从动作账本自动归约** ——
    //   这三个纯函数以前只有 tools.js 的老 round 动作在用（那个动作已下线）⇒ 死代码。
    //   现在接到空转哨兵的活路径上（见 noProgressStreakFromActions）。
    roundEvidenceFromActions,
    judgeRoundVerdict,
    roundStreak,
    // ★★ t99：账本分片**保留策略**（只保留最近 30 天）—— 启动时清一次。
    pruneLedgerShards,
} from './ledger.js';
// ★★ t84：自动目标卡（模型只抽取四个字段，路由全在代码里）与新想法队列。
import {
    acceptanceTitles,
    buildCardInput,
    buildGoalCard,
    // ★★ t25：Config schema 里 `card.provider` / `card.model` 的默认值
    //   **直接引用 goal-card.js 的常量**（不再各写一份字面量）——
    //   改默认模型只改一处（goal-card.js），schema 跟着走；两处漂了会立刻被用例钉住。
    //   ★ goal-card.js 只 import 叶子模块（injected-markers.js）→ 这里 import 它**不成环**。
    CARD_DEFAULT_MODEL,
    CARD_DEFAULT_PROVIDER,
    // ★★ t202：归属判定改成**规则版**（默认，不调模型）；模型版保留做对照组。
    //   两档产物格式一致（{quote, hint, near, conf}）⇒ 下游完全同一条路。
    //   ★ CARD_ROUTE_MODE_DEFAULT 同时是 Config schema 里 `card.mode` 的默认值（只此一处）。
    CARD_ROUTE_MODE_DEFAULT,
    contractCheckTexts,
    extractByRules,
    extractUserText,
    generateGoalCard,
    resolveRouteMode,
    routeExtraction,
    // ★ 2026-11-11（t84 接地修复）：写账本之前的**接地校验** ——
    //   **唯一硬门是原话接地**（quote 归一化后必须能在用户这一轮的话里找到）；
    //   near 不命中 / 置信度低 / near 留空 → **不挂 note，但一律进队列**
    //   （unmatched / low_conf / unclear）—— 用户的原话不许丢。
    validateExtraction,
} from './goal-card.js';
import { makeQueueId, normalizeQueueEntry } from './queue.js';
// ★★ v5（P3-3 / O2）：捕获侧的**纯口径**（规范化 / 指纹 / 判重）都在叶子模块 notes.js 里。
//   ★★ t114：召回单条的**字数上限**也从这里拿（口径只有一份 —— 不许在 index.js 另写一个 80）。
import { NOTE_RECALL_ITEM_MAX, findDuplicateNote, normalizeNote, noteFingerprint } from './notes.js';
// ★★ 2026-11-26：**调整记录（changelog.md）落盘** —— 接线 `writeChangelogDoc`。
//   ★ `buildChangelog` / `formatChangelogLine`（src/changelog.js）：**纯函数**，
//     把账本条目归约成「一条变更一行」的调整记录（本仓唯一口径，不重新实现）。
//   ★ `writeChangelogDoc`（src/changelog-store.js）：**原子写**（临时文件 → 改名），
//     目录建不出来 / 写不进去**只 warn 不抛**，返回写到的绝对路径。
//   ★ `CHANGELOG_FILE_NAME` / `goalDirPath`：用来算出「文件现在长什么样」（内容比对）。
// ★★ t12：过期清理那三件套（`listTrackedGoals` / `planCleanup` / `applyCleanup`）
//   —— 以前它们**全仓零调用点** ⇒ `data/` 只增不删（真机实测 882 个目录）。
//   现在接进启动流程（见 `runChangelogCleanupOnce`）。
import { buildChangelog, formatChangelogLine } from './changelog.js';
import {
    CHANGELOG_FILE_NAME,
    goalDirPath,
    writeChangelogDoc,
    listTrackedGoals,
    planCleanup,
    applyCleanup,
    INACTIVE_DAYS,
} from './changelog-store.js';
// ★★ 捕获提醒的**去重状态**纯函数层（指纹 → 上次提醒时刻 + 30 分钟时间窗；零 fs 依赖）。
//   纯函数在 capture-seen.js 里（可单测），磁盘接线（读 / 写 capture-seen.json）在本文件里。
import { deserializeSeen, isRecentlySeen, markSeen, serializeSeen } from './capture-seen.js';
// ★ 承诺取证的真正数据源：会话持久化日志（事件层拿不到模型输出，见 sessionlog.js 头部说明）。
import { readLastTurnAssistantText, readSessionEvents, textOfAssistantData } from './sessionlog.js';
// ★ 2026-11-27：③ 文本重复的「停」从 `agent.cancel` 改成**截断 llm/stream**。
//   零依赖：stream-breaker.js 只用本仓自己的代码，不 import 任何 @deepseek-ai/*。
//   判据照抄 dsh-loop-guard：连续 N 个规范化后相同的 text-delta（默认 60）。
import { createStreamBreaker, DEFAULT_DELTA_REPEAT_MAX, SOFT_WARN_LEAD } from './stream-breaker.js';
// ★★ t35：采样摘要的纯函数（构造 / 来源种类 / 按轮去重）—— index.js 只负责 append。
import { buildCaptureSample, captureKindsOf, shouldCaptureSample } from './rules.js';
// ★★ t31（C1）：拿不到 ask / note 的成员（只读成员），不再注入它做不到的指引。
// ★★ t41（t19 审查 F4）：`canUseGoalTools` / `ACK_TOOL_NAMES` / `SETTLE_TOOL_NAMES` 这三个导入
//   在 P3-3 删掉「欠账汇总」那条每回合注入（§5.1 #15）之后**再没人用** ⇒ 整条 import 删掉
//   （rules.js 那两个常量本身留着 —— test/member-tools.test.mjs 还在用）。
// ★★ T36：ask 的**每回合短唤起**文案（单一真相在 rules.js —— 那边只导出，不改它）。
// ★★★ task-161：短唤起有**两种措辞**（按「挂起的问题连续几轮没等到用户回答」选）——
//   选择器在 rules.js（goalAskEveryTurnReminderFor）。
// ★★ t41（t19 审查 F4）：v5 施工总纲 §5.1 #6「goal_ask 提醒」这条**每回合注入已删**
//   ⇒ 这里**不再 import**（那是死导入）。
//   ★★ **文案函数本身留在 rules.js**（工具回执 / 单元测试还要用），不许跟着一起删。
// ★ 轮次控制（契约第⑩条）：同一问题连续 N 轮没进展 → 强制按配置执行动作。
// ★★ t36：`detectRepetition` 以前**漏在这个导入里** —— 调用处抛 ReferenceError，
//   又被外层 catch 吞成「本轮按未触发处理」，于是「同一动作反复做 → 强制提醒」
//   在真机上**从未生效**（2026-11-09 日志实锤：detectRepetition is not defined）。
// ★★★ 2026-11-26：t79 的「intent 连续未进展」两级判据（提醒 / 中断）**已整体删除**
//   （用户拍板 A「全砍」）：判定函数与两段文案一并移除，账本不再按轮次注入提醒 / 中断。
//   现在轮次控制只剩 detectStuck 一条判据（工具连续失败）。
//   detectRepetition 保留导入仅为留档兼容（不再驱动拦截）。
import { INTERRUPT_KINDS, detectRepetition, detectStuck, normalizeStuckConfig, stuckFingerprint, stuckInstruction } from './stuck.js';
// ★★ 强制打断的**判定内核**（2026-11-26 交接文档 2.3）：纯逻辑、零依赖、不碰宿主。
//   ★ 这一层**只判「该不该拦」**；真正的接线（记录 / 拦截 / 文案）在本文件里做。
//   ★ 默认阈值也从这儿取 —— 判定内核与接线用**同一份**默认值，不各写一套。
//   ★★ 「文本重复」的判定函数**在这里**（src/interrupt.js），**不在 stuck.js**：
//   stuck.js 里那个 detectTextRepeat 是**旧口径**（按固定周期/块重复，返回 {hit,times}），
//   本单要的是**两种命中**（整体重复 N 次 + 相邻两段换说法）+ 实时打断，返回 {repeated,count,reason}。
//   ★★ 两者**同名**，所以这里**改名导入**（detectAssistantTextRepeat）：
//   否则 test/stuck-wiring.test.mjs 的 t36 守卫（扫 index.js 源码里出现的 stuck.js 导出名）
//   会判「调用了 stuck.js 的 detectTextRepeat 却没 import」—— 那是同名撞车，不是真缺导入。
import {
    DEFAULT_LOOP_MAX,
    DEFAULT_TEXT_REPEAT_MAX,
    DEFAULT_TOOL_FAIL_MAX,
    createInterruptTracker,
    detectTextRepeat as detectAssistantTextRepeat,
} from './interrupt.js';
import {
    DECISION_NATIVE_GOAL_DEGRADED,
    DECISION_NATIVE_GOAL_MISMATCH,
    DEFAULT_MAX_GOAL_ROUNDS,
    GOAL_TOOL_NAMES,
    GOAL_TOOL_NAMES_VISIBLE,
    NATIVE_GOAL_DEFAULT_ENABLED,
    canDeclareGoalTools,
    createDebtService,
    createNativeGoalSync,
    createNoteService,
    // ★★★ 0.5.3（第二块）：**「确认完成」那张卡的题面**（唯一一份；模型照抄挂给用户）。
    COMPLETION_CONFIRM_CARD_TEXT,
    // ★★★ 0.5.3 第二轮修复：那张卡的**机器可读规格**（**从卡面派生** ⇒ 不会漂）。
    COMPLETION_CONFIRM_QUESTION_MARK,
    COMPLETION_CONFIRM_OPTION_APPROVE,
    COMPLETION_CONFIRM_OPTION_REJECT,
    // ★★★ 0.5.3 第七轮（· R6-A）：两个选项整行的「字 + 插件说明原文」—— 归一化只截**这两句已知说明**。
    COMPLETION_CONFIRM_OPTION_SPECS,
    // ★★★ 0.5.3 第三轮（· R2-F2 / F-A）：**「完成确认」的措辞清单**（唯一一份在 tools.js）。
    //   ★ 肯定词表 / 「指向别的事」词表 / 中文疑问句尾词表 —— 那边是**唯一真相**，这里只 import。
    COMPLETION_STRICT_APPROVE_MARKERS,
    COMPLETION_QUESTION_TAIL_MARKERS,
    // ★★★ 0.5.3 第四轮（· R3-F1）：命令式肯定词（也在 tools.js 那一份）。
    //   ★ 第五轮（R4-F1 / R4-F2）：**卡路径的宽容归档（completionCardAnswerVerdict 等）已删** ——
    //     卡与对话只走这一把尺：{@link completionReplyVerdict}。
    COMPLETION_COMMAND_APPROVE_MARKERS,
    goalIdOf,
    isNativeGoalServiceAvailable,
    registerGoalTools,
    resolveNativeGoalEnabled,
    resolveMaxGoalRounds,
} from './tools.js';
import { judgeIdleTurn, disarmNativeGoal, takeIdleNotice, runIdleBlindSelfTest, IDLE_STOP_MESSAGE, readIdleWindowRounds, decideIdleAction, idleAskCardText, IDLE_ASK_CARD_ROUND, getIdleEnabled } from './idle-guard.js';

/**
 * 目标停在「等你拍板」时，下一轮开头要显示的那句话。
 *
 * ★★ 2026-12-03 用户拍板（选项 A）：二审判出「这条得你来定」之后，目标**停在这里**、
 *   不再一轮轮空跑烧 token。判据来自账本里那条确定的标记（waitingHumanOf），
 *   不靠模型判 —— 模型掉线时这条也得成立。
 * ★ 用大白话写：这句话会直接出现在正文里，用户不是程序员。
 */
export const WAITING_HUMAN_STOP_MESSAGE = '二审说这条得你来定，目标已经停在这里等你拍板，不再空跑。';

/**
 * ★★★ t147（t145 审查 F2 / F10）：**生产路径的调试探针默认全关**。
 *
 * ★ 为什么要这个开关（审查原文）：
 *   ① `console.log('[task85-probe] …')` 在**每次目标 / 里程碑调用**都无条件打 —— 用户的
 *      web 控制台里会被这类行刷屏，且没有任何开关能关掉；
 *   ② 每次回合结束都无条件往 `%TEMP%/goal-capture-debug.log`、
 *      `goal-promise-capture.log` 写文件 —— 用户机器上凭空多出两份**没人清理**的日志。
 *   两者都是排障时加的探针，**不是产品行为**。
 *
 * ★ 为什么不直接删：真机排障时它们是唯一能看到「事件到底触发没有」的读数
 *   （历史上就是靠这些行定位到「发布器压根没被调用」这类问题）。
 *   所以留**默认关闭的开关**：只有显式设 `DSH_GOAL_DEBUG=1`（或 true/yes/on）才打、才写；
 *   默认路径**一个字节都不写、一行都不打**（有用例钉着这条）。
 *
 * @type {boolean}
 */
export const GOAL_DEBUG_ENABLED = (() => {
    const raw = String(process.env.DSH_GOAL_DEBUG ?? '').trim().toLowerCase();
    return raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on';
})();
import { collectOpenMilestones, runAutoCheck, applyAutoCheckToMilestones } from './auto-check.js';
import { runEvidenceCommand } from './tools.js';
import {
    // ★ 2026-11-28：文本重复被拦下时写一条「异常提醒」——
    //   用户原话「代码原本的设计是拦截了要暴露在前端」，而 steer 发的是
    //   source:{kind:'system'} 的消息（DSH 0.1.7 起聊天区不渲染 ⇒ 看不见）。
    ANOMALY_KIND,
    AUTO_CHECK_IDS,
    TEXT_REPEAT_ANOMALY_CHECK_ID,
    // ★ 2026-12-08：文本重复的**软提醒**（提前 5 次，还没截断）—— 与「已截断」那条分开。
    TEXT_REPEAT_WARNING_CHECK_ID,
    // ★ 2026-12-02：另两种强制打断（工具连续失败 / 循环检测）被拦下时写的那两条异常提醒。
    //   三种强制打断是三件事，各用各的 check id —— 面板上才分得清这次是被哪一种拦下的。
    TOOL_FAIL_ANOMALY_CHECK_ID,
    LOOP_ANOMALY_CHECK_ID,
    buildDebtBriefing,
    classifyErrorClass,
    describeDebt,
    // ★ 2026-11-06：turn-stopping 的承诺捕获用的是 detectPromises（单段文本版本）。
    //   ★ 自 t233 起它**只服务用户那一本** —— 助手那一本改用下面的精度闸版。
    //   ★★ t41（t19 审查 F4）：同段里那个「消息数组版本」的导入**从来没用过**
    //     ⇒ 删掉死导入（debts.js 那份函数留着，别动别人的文件）。
    detectPromises,
    // ★★★ t233：**助手那一本的候选收集入口**（t230 落地的精度闸版）。
    //   ★ 与 detectPromises 的分工（见 debts.js 的注释）：detectPromises 是用户侧老口径、
    //     一个字不动；助手侧按句子单元逐句过精度闸（将来时间词 + 动作 + 非汇报/非引述）。
    //   ★ 为什么必须接在这里：t230 只加了函数、没接生产入口 ⇒ 真机上助手侧仍是旧口径
    //     （船长复算：31 条真实误抓里旧口径还抓 13 条、真承诺 10 条只抓 7 条）。
    detectAssistantPromises,
    // ★★ t48：六道纯规则闸 + 「先提醒、后落账」用的待确认区。
    //   命中但没过闸的候选**不进账本**，只进内存队列，让主模型自己用 note 决定 —— 全程不调模型。
    //   ★★ t41：同段里那两个「纯规则闸 / 待确认文案」的导入**从来没用过**
    //     （v5 §5.1 #7「承诺申报」那条每回合注入删了以后没人再调）⇒ 删掉死导入。
    agePromisePending,
    pushPromisePending,
    // ★★ t49：B 的稳定去重键与 C 的跨轮种子。
    //   ★★ t41：这两个导入**从来没用过** ⇒ 删掉死导入（函数本身留在 debts.js）。
    // ★★ task-126：承诺记**两本**（用户说的 / 助手说的）——
    //   ① 判重种子按「谁说的」分组（两组互不判重）；
    //   ② 显示标记（共享 / 无期限）只加在**用户说的**那一条上；
    //   ③ 「这一本该写什么 source」由一处说了算（不许两处各写一遍）。
    promiseKnownSeedGroups,
    stripPromiseFlagMarkers,
    // ★★ task-137：助手那一本只记「回复正文」里的承诺（中英文都记），
    //   思考过程不记；助手引用账本里已有欠账的那句话不当新承诺；
    //   用户那句已被模型先记过时，在已有那一条上补标记、改来源。
    assistantReplyBodyText,
    promiseQuotesExistingDebt,
    // ★★ task-162：助手在正文里**举的例子句**不算它真许的承诺（只作用于助手本）。
    promiseIsExampleSentence,
    promiseFindSeedEntry,
    promiseContentWithFlags,
    judgePromiseCapture,
    PROMISE_BOOK_USER,
    PROMISE_BOOK_ASSISTANT,
    DEBT_PROMISE_SOURCE_USER,
    // ★★ t50：归属闸 + 逗号分句（借鉴 dsh-intent-debt-radar 的成熟机制）。
    stripInjectedRegions,
    pickPromiseClause,
    extractTargetHints,
    normalizeAnchor,
    rankAnchorMatches,
    newAutoDebts,
    openDebts,
    runDebtAutoChecks,
    toolFailureDebtsToClear,
tempFileDebtsToClear,
    // ★★ v5（P3-3 / O2）：临时物改成 note 之后，「文件删了自动清掉」改看 note。
    tempFileNotesToClear,
    toolFailureText,
    writePathOf,
} from './debts.js';

// ★★ t52：跨会话写锁（任务级单锁 + 无限等待 + 释放后通知）。
//   ★ 注意：`writePathOf` 这个名字在 debts.js 那边已经有了（判断「这次工具调用是不是写文件」的另一种语义），
//     所以这里起别名，免得两份实现被混用。
import {
    acquireWriteLock,
    createLockStore,
    lockStatus as readLockStatusOf,
    normalizeRepoPath as normalizeWriteRepoPath,
    releaseBySession,
    releaseByTask,
    sweepOrphanHolds,
    writePathOf as writeToolPathOf,
} from './tools.js';

// ★★ t54：把锁状态读取器注册给路由层 —— `LOCKS_ROUTE_PATH` 的分发分支在 state-route.js，
//   锁仓在本文件；用一次注册把读取器递过去，比两个文件互相 import 干净。
import { parseInterruptPatch, setLocksReader, setSentinelController, readSentinelMode } from './state-route.js';
// ★★★ t31（施工总纲 §5.2 / §6.3 / §7 / §8）：**新检测器的运行层**。
//   `src/detect-runtime.js` 把三个纯判定内核（活动采集 / 消息生命周期 / 四层空转）
//   接成一个可注入的检测器；本文件只做**接线**：把五类宿主事件喂进去、
//   按模式决定谁注入、把它的提醒塞回上下文。
//   ⇒ **边界**：检测器只产文本（注入动作在本文件），模式切换也在本文件
//     （`detect-runtime.js` 的 mode 是只读的、没有 setMode —— 它不自己改模式）。
import {
    createDetectRuntime,
    DETECT_MODE_ACTIVE,
    DETECT_MODE_LEGACY,
    // ★★ t12：stop 分支要把「这是空转提醒」这一类标给注入出口（审计类名靠它分）。
    DETECT_KIND_IDLE,
    INJECT_SOURCE_LEGACY,
    // ★★ t84（F4）：账本读的超时兜底（审计不许被账本读拖住）。
    withSentinelTimeout,
} from './detect-runtime.js';
// ★★ 事件驱动（2026-12-02）：投影定义 + 状态发布器。
//   客户端订阅 goalContract 投影（不轮询）；服务端在状态真变时往会话里写一条事件。
import {
    // ★★ t41（t19 审查 F4）：`GOAL_CONTRACT_PROJECTION_KEY` / `GOAL_CONTRACT_STATE_EVENT_TYPE`
    //   这两个导入**从来没用过** ⇒ 删掉死导入（projection.js 那两份常量本身留着）。
    // ★★★ T43 陪伴逻辑：待答问题的「结算」判定 + 文案（纯函数全在 projection.js）。
    //   ★★ 2026-12-06：「什么算已答 / 什么算作废」**只有这一份** —— index.js 不另判一遍。
    settlePendingQuestion,
    PENDING_JUDGE_SYSTEM_PROMPT,
    PENDING_STATUS_ANSWERED,
    PENDING_STATUS_VOIDED,
    buildPendingAbsenceNotice,
    buildPendingAnsweredNotice,
    buildPendingJudgePrompt,
    buildPendingVoidPromptNotice,
    // ★★★ t133：作废提示要列原问题（复用这一份「题目清单」口径）。
    pendingEntryQuestionLines,
    parsePendingJudgeVerdict,
    createGoalContractStatePayloadReader,
    createGoalContractStatePublisher,
    // ★★ t29 诊断探针（只读读数，不改行为）：注册那边记的「注册成没成 / 句柄长什么样」。
    getGoalContractProjectionProbe,
    projProbeEmit,
    // ★★★ t62：探针的日志目录**跟着 stateDir 走**（以前写死 C:/Users/Administrator/...），
    //   并且默认不再往宿主 stderr 打（要看得显式开 debug 开关 + 限频）。
    configureProjProbe,
    // ★★ t31：按官方 Cordis 口径挂投影注册（`ctx.inject(['sessionProjections'], …)`）。
    attachGoalContractProjection,
    // ★★ task-99：发布失败的**异常原文落盘**通道
    //   （`logger.debug` 在托管 web 实例里一行都不落盘 —— 已证实）。
    writePublishDiagnostic,
} from './projection.js';
// ★★ t5：待答问题的答案 → 一条用户消息（**纯函数**，不碰宿主）。
import {
    ANSWER_ERROR_NO_SESSION,
    deliverAnswer,
} from './answer-steer.js';
// ★★★ t150：占用看板整套已删除（用户 2026-12-11「这三个都删掉」）——
//   这里原来有两条导入：rules.js 那条「多会话才启用看板闸」的判据、tools.js 那张登记表的读侧。
//   它们唯一的消费者就是 pre-execute 里「写文件时提示『这个文件好像有人在弄』」那段 ——
//   那段一起删了，导入随之删掉。★ 连名字一起删：本注释不写那几个旧名字。
import {
    MATCH_MODE_SUFFIX,
    RULE_COORDINATION_ALLOWED,
    RULE_NO_CONTRACT_DEGRADED,
    isHumanUserMessage,
    isHarnessInjectedMessage,
    messageTextOf,
    actionFromExecution,
    // ★★★ t2（修「假欠账」）：欠账判定用的根**不许**是退化根（DSH profile 目录）。
    isDegradedRoot,
    allowMatchMode,
    evaluateAction,
    evaluateNoContract,
    formatDenial,
    formatNoContractDenial,
contractDowngradeReasons,
    // ★★ 目标路由闸（goal-route-gate）：判定函数全在 rules.js（这里是**接线**）。
    decideRouteTrigger,
    isHumanTurnMessages,
    isRouteBlockingTool,
    // ★★ t41（t19 审查 F4）：`routeGatePrompt` 这个导入**从来没用过**
    //   （**文案函数本身留在 rules.js** —— test/goal-change-gate.test.mjs 还在用）。
    // ★★★ task-A-6：合并后的对外入口 `goal` 的**六个路由动作**（= 路由闸的出口）。
    //   ★ 与 rules.js 里的那份**同一个数组**（不许两处各写一遍）。

    // ★★ t1（常驻拦原生改目标）：判据与文案都在 rules.js（这里是**接线**）。
    //   ★ 2026-11-14：**工具身份**改用 isNativeGoalTool（create_goal / get_goal / update_goal
    //     精确名），不再写死 'update_goal' —— 分类器（rules.js 的 classifyToolCallDetail）
    //     早就用的是它，唯独下面那条常驻判定写死了名字 ⇒ `create_goal({objective})`
    //     能从常驻闸溜过去，两条路的宽严就不一致了。
    isNativeGoalTool,
    nativeGoalRewritesObjective,
    nativeGoalObjectiveDenyText,
    nativeGoalSetsComplete,
    nativeGoalCompleteDenyText,
    // ★★ v5（P3-3）：注入清理的口径（纯函数在 rules.js；这里只做接线）。
    //   ★★ t41（t19 审查 F4）：`INJECTION_CLASSES_REMOVED` 这个导入**从来没用过**
    //     （判据「已删的 9 类不许再出现」写在测试里，生产代码不需要它）⇒ 删掉死导入。
    //   ★★ t41：`INJECTION_TOGGLE_CLASSES` / `INJECTION_TOGGLE_DEFAULTS` 两个导入
    //     也**变成死导入**了（开关表改由 state-route.js 那一侧读写）⇒ 一并删掉。
    buildClosingList,
    buildSessionStatusLine,
    injectionClassOfDetectKind,
    injectionToggleEnabled,
    normalizeInjectionAudit,
    ROUTE_PENDING_TTL_MS,
    // ★★ R4：闸与出口**共用**这一个会话 id 取法（两处各取各的 = 宿主形状一变就成了
    //   「有闸无出口」的死锁）。
    sessionIdFrom,
    // ★★ t14/t19：「正文写了计划就要落里程碑」这条硬要求（**同一个常量，两处引用**）：
    //   **工具描述**（src/tools.js 的 milestone —— 模型每一轮都看得见）
    //   + **路由闸提示词**（src/rules.js 的 routeGatePrompt）。
    //   ★ **不在这里 import**：pre-step 的「开工前提醒」注入通道有**去重与空返回契约**
    //   （没欠账 / 没卡住 / 没承诺 → 不注入；且按指纹去重）⇒ 普通回合模型看不到，
    //   塞进去会打红 3 条既有用例（t15 实测，已完全回退；详见 src/index.js 那段注释）。
    // ★★ t15：「计划 / 进度」建议条目的抽取（提示词 + 严格解析）。
    PLAN_HINT_NOTE_PREFIX,
    PLAN_HINT_EXTRACT_SYSTEM,
    PLAN_HINT_TIMEOUT_MS,
    buildPlanHintPrompt,
    parsePlanHint,
    // ★★ v5（P1-2）：方案漂移提示的键前缀与正文上限。
    PLAN_HINT_DRIFT_NOTE_PREFIX,
    PLAN_HINT_DRIFT_MAX,
    acceptanceItems,
    // ★★ v5（P2-2）：按线索召回的**口径**（纯函数在 rules.js；这里只做触发与注入）。
    attachRecallSurfaced,
    buildRecallSurfaceEvent,
    contractMilestones,
    formatRecallLines,
    // ★★ t16（t13-O4）：召回线索的**话题词**挑法（时间词不作线索；优先名词性话题词）。
    latinWordsOf,
    recallClosingSummary,
    recallNotesForEvent,
    recallSurfacedOf,
    stripCueStopWords,
    topicWordsOf,
    // ★★ t2（审批卡片第 1/2 层）：确定性三档分类器 —— **只调用，不重写**。
    CLASSIFY_ASKABLE,
    CLASSIFY_DANGER,
    classifyToolCallDetail,
    // ★★★ 0.5.3（第二块）：**用户对「完成这个目标」的答复**怎么判（approve / reject / 不知道）。
    //   ★ 词面判据是**纯函数**（rules.js）—— 这里只取「用户这一轮的原话」喂给它，不另写一套。
    completionConfirmationVerdict,

} from './rules.js';
// ★★ v5（P1-2）：方案（Plan）的读侧助手 —— **纯函数叶子模块**（不 import 仓内任何文件 ⇒ 不会成环）。
import { planWorkItemsOf } from './plan.js';
import {
    createNativeSyncStore,
    registerStateRoute,
    STATE_ROUTE_PREFIX,
    STATE_ROUTE_PATH,
    // ★★ t15：人话附注文件（plain-notes.json）的现成读法 —— 建议条目就存在这里。
    plainNotesPath,
    readPlainNotes,
    // ★★ v5（P2-2）：召回状态文件（surfaced 去重 + 召回流水 + 到点开关）。
    noteRecallPath,
    // ★★ v5（P3-3）：注入审计与按类开关的**读**在 state-route.js（面板也读它 ⇒ 唯一真相）。
    //   ★★ t41（t19 审查 F4）：`readInjectionAuditFile as readInjectionAudit` 这个别名
    //     **从来没用过**（审计的读侧由面板那一侧负责）⇒ 删掉死导入。
    readInjectionTogglesFile as readInjectionToggles,
    // ★★ t41（t19 审查 F5）：开关的**写**也在 state-route.js（读与写同一份文件 ⇒ 不会对不上）。
    writeInjectionTogglesFile,
    // ★★ t41：这两个文件名住在 state-route.js（读与写都在那一侧 ⇒ 只有一份真相）。
    INJECTION_AUDIT_LOG_NAME,
    // ★★★ t62：追加型日志的**唯一写入口**（异步 + 单文件 10MB × 保留 3 份轮转）。
    //   注入审计以前是「同步追加」且无上限 ⇒ 收口到这里。
    appendBoundedLine,
    // ★★★ t198：读诊断 / 审计文件的**唯一入口**（有界 + 补上还没落盘的那几行）。
    //   读这些文件必须走它 —— 直接 readFileSync 会「刚写完就读不到」。
    readDiagnosticFileSync,
    readNoteRecallState,
    // ★★ task-174：首次引导「已看过」状态（onboarding.json）的现成读法。
    //   ★ 这份状态**只落插件自己的 stateDir 文件** —— 绝不往宿主会话日志写自定义事件类型
    //     （宿主只认 KNOWN_SESSION_EVENT_TYPES，仓库外插件写自定义类型会让会话下次打不开）。
    //   ★★ t41（t19 审查 F4）：`readOnboardingState` 这个导入**从来没用过**
    //     （实际用的是下面那份带 readFailed 标志的）⇒ 删掉死导入。
    // ★★ task-175：同一份状态的**详细口径** —— 多一个 `readFailed` 标志，
    //   用来把「读失败」与「文件不存在」分开（异常时一律按「不弹」处理）。
    readOnboardingStateDetailed,
} from './state-route.js';
import {
  createCriticGate,
  resolveCriticConfig,
  // ★ 二审「单次超时」的上限（面板那个输入框与服务端校验都用它）。
  CRITIC_TIMEOUT_MAX_MS,
  // ★★ t23：路由抽取（目标卡抽取）那一路配置 —— **独立于二审**（面板「路由抽取模型」）。
  resolveRouteExtractConfig,
  reviewMilestoneEvidence,
  reviewSoftSignal,
  // ★★ t2（审批卡片第 3 层）：「要不要弹卡问用户」二审 —— **只产二值**（无放行权）。
  ASK_REVIEW_ASK,
  reviewAskDecision,
  signalFingerprint,
} from './critic.js';
// ★★ 轮次控制 · 软提示的判定内核（src/shortfall.js）—— 纯函数零件，**本单把它接上线**。
import {
    SELF_ACCEPT_FAIL_MARKER,
    judgeSelfAcceptFail,
    judgeUserReject,
    createShortfallCounter,
    shortfallNoticeText,
} from './shortfall.js';

/** 插件名。组合层（cordis.patch.yml）里的包名与此对应。 */
/**
 * 2026-11-13：往会话里注入「系统说的话」时，消息必须带稳定 id。
 * 宿主会把 decision.messages 里的每条消息落成 user/message 事件（surfaceOp: append），
 * 会话校验（assertMessageEventShape）要求 data.id 是非空字符串；缺 id 会让整个会话被判 corrupt，
 * 真机现象是打不开这个会话，报 session event at seq N lacks an identified message。
 * 本插件过去有两个注入点漏了 id（首句引导 / 开工前提醒），是这条故障第三次复发的根因；
 * 所以两条注入通道统一收敛到这个 helper，并由 test/inject-message-id.test.mjs 盯着。
 */
export function injectedSessionMessage(text) {
    return {
        id: randomUUID(),
        role: 'user',
        source: { kind: 'system' },
        content: [{ type: 'text', text }],
    };
}

/**
 * 「用户说过要做的、还没做的 → 让模型自己记进账本」的**每用户回合短唤起**。
 *
 * ★ 这是**第二层**（模型自己申报），第一层是规则层（`src/debts.js` 的承诺取证）：
 *   规则只认句式，委婉 / 比喻 / 跨句 / 英文口语抓不到 ⇒ 那些只能靠模型自己看出来了。
 * ★ 为什么**必须每回合在场**（docs/model-guidance-first.md 第 3.1 节）：
 *   「决定要不要用这个工具」的那条判据不在场，就等于默认「不用」——
 *   工具 description 只有模型已经想起 `goal_note` 时才读得到。
 * ★ 为什么**不放进**「开工前提醒」那条通道：它有**空返回 + 指纹去重**契约
 *   （没欠账 / 没卡住 / 没承诺 ⇒ 一个字都不注入），普通回合模型根本看不到。
 *   本插件唯一「每用户回合必念」的通道是 `agent/pre-step` 里检测器短唤起那一段。
 * ★ 长度：222 码点（短唤起上限 200，但**触发判据必须留在每回合注入里**，
 *   手册允许略超到 380 —— 这里的判据句就是触发判据，不许搬走）。
 * ★ 文案按第 2 节六条手法写：原则 → 后果 → 白/黑名单成对 → 排序 → 反例 → 可执行判据。
 *   判据 / 正例 / 反例的**长规格**在 `goal_note` 的工具说明里（src/tools.js）。
 *
 * @type {string}
 */
export const PROMISE_DECLARE_EVERY_TURN_REMINDER = '★ 用户说过「以后要做、现在还没做」的事，就用 goal_note(action:"add") 记进账本（text 写清是什么，cue 至少给一个线索：关键词 / 里程碑 / 路径） —— 只写在正文里系统看不见，下一次开场就忘了。算承诺 = 有一件还没做的事 + 用户表示以后要做（直说、委婉、比喻、跨句、英文口语都算）；不算 = 用户在讲现状、或让你现在做（「这个按钮是灰色的」「帮我把这段改了」）。一句话里既有承诺又有现在的活，先记承诺再动手。用户已经说过要做的，别再问一遍要不要记。';

// ── ★★★ T43 陪伴逻辑（用户 2026-12-05 拍板的四条）────────────────────────────
//
// ★ ① 提问后 1 轮没回（**只算自动续跑轮**）⇒ 判用户离开了 ⇒ 注入「用户可能离开了」提醒；
//   ② 用户在场（下一轮就在正文回话了）⇒ 那条挂起的问题**立刻了结**（不再挂在待答清单里）；
//   ③ 正文答复怎么认：A 用**抽取模型**（routeExtract 那一路，Qwen3-8B）判
//      「这句话是不是在回答某条待答问题」⇒ 判出来就**直接标已答**（不需要模型主动调工具）；
//      B 兜底：判不出来（超时 / 看不懂）⇒ **一条都不撤**，只注入提示让模型自己撤；
//   ④ 回来就撤：卡片答（既有那条 user/message 通道）或正文答（A 那条通道）都撤掉那条已答问题。
//
// ★ **fail-open（硬约束）**：抽取模型判不出来 / 超时 ⇒ **一条都不撤**（只走 B 兜底），
//   绝不因为判定失败就误撤或误拦。
//
// ★ 抽取模型那一路**永远不传 reasoningEffort**（用户 2026-12-04 拍板口径）：
//   宿主的适配层是 `enable_thinking = !!options?.reasoningEffort` ——
//   只要这个键存在（哪怕是 'low'），思考就开着、延迟 p50 14 秒、贴着超时线。
//   不传这个键 = 思考关着 = 1.1–2.0 秒（T38 实测 32/32 判对）。

/** 每个会话的「陪伴状态」（sessionId → 状态）。 */
const pendingCompanionState = new Map();
/** 只留最近这些会话的状态（别让长跑的宿主把内存撑起来）。 */
const PENDING_COMPANION_STATE_MAX = 200;
/** 抽取模型那一问的硬超时（毫秒）—— 与 idle-guard 的 IDLE_JUDGE_TIMEOUT_MS 同一档。 */
export const PENDING_JUDGE_TIMEOUT_MS = 20000;
/** 抽取模型那一问最多要几个 token（判据很短，够用）。 */
const PENDING_JUDGE_MAX_TOKENS = 512;

/**
 * 取（必要时新建）这个会话的「陪伴状态」。
 *
 * @param {string} sessionId 会话 id。
 * @returns {object|null} 状态记录；会话 id 取不到 ⇒ null。
 */
export function pendingCompanionRecord(sessionId) {
    const id = String(sessionId ?? '').trim();
    if (id === '') return null;
    const existing = pendingCompanionState.get(id);
    if (existing) {
        // 刷新插入顺序（Map 按插入序遍历）⇒ 淘汰时先淘汰最久没动的那个。
        pendingCompanionState.delete(id);
        pendingCompanionState.set(id, existing);
        return existing;
    }
    const fresh = {
        sig: '',            // 当前挂起问题的签名（变了 ⇒ 整份状态重置）
        askTurnId: '',      // 「提问那一轮」的身份（同一轮里不变）
        autoRounds: 0,      // 连续几轮没人回（**只算自动续跑轮**）
        reminded: false,    // 「用户可能离开了」这句提醒念过没有
        judgedKey: '',      // 上一轮判过的用户那句话（同一句话只判一次）
    };
    pendingCompanionState.set(id, fresh);
    while (pendingCompanionState.size > PENDING_COMPANION_STATE_MAX) {
        const oldest = pendingCompanionState.keys().next();
        if (oldest.done === true) break;
        pendingCompanionState.delete(oldest.value);
    }
    return fresh;
}

/**
 * ★★★ 「挂起的问题已经连续几轮没有等到用户回答」——算一遍（**纯函数**，不写状态）。
 *
 * ★ 这是**唯一**一条计数规则（task-161）：
 *   - 人类回合（`humanTurn === true`）⇒ **0 轮**（用户明明在场，绝不能说他离开了）；
 *   - 这批挂起问题刚出现（`askTurnId` 还空）⇒ 0 轮；
 *   - 同一轮里重复算 ⇒ 计数不变（`askTurnId === turnId`）；
 *   - 换了轮（自动续跑轮）⇒ 计数 +1（**只算自动续跑轮**，用户说话的轮不算）。
 *
 * ★ 为什么是纯函数而不是直接读计数器：pre-step 里读它的地方（每回合短唤起）
 *   **早于**陪伴逻辑更新计数的那一步（`handlePendingCompanion` 在同一个 pre-step 的后面），
 *   直接读会**少一轮**。纯函数把「含本轮」的口径一次算清，两边读的是同一条规则。
 *
 * @param {object|null} record 陪伴状态记录（`pendingCompanionRecord` 的那一份）。
 * @param {{humanTurn?: boolean, turnId?: string}} input 这一轮的形状。
 * @returns {number} 已经连续几轮没等到用户回答（**含本轮**；≥ 0 的整数）。
 */
export function pendingAbsenceRoundsAfter(record, { humanTurn = false, turnId = '' } = {}) {
    if (!record || typeof record !== 'object') return 0;
    if (humanTurn === true) return 0;
    const ask = String(record.askTurnId ?? '');
    if (ask === '') return 0;
    const base = Number.isFinite(Number(record.autoRounds)) ? Math.floor(Number(record.autoRounds)) : 0;
    const safe = base > 0 ? base : 0;
    if (ask === String(turnId ?? '')) return safe;
    return safe + 1;
}

/**
 * 读这个会话「挂起的问题已经连续几轮没有等到用户回答」（**只读**，不新建状态）。
 *
 * ★ 与 {@link pendingAbsenceRoundsAfter} 是**同一条规则**，只是多一步「按会话取状态」。
 * ★ 没有状态 ⇒ 0 轮（这个会话还没有挂起的问题 ⇒ 没有「用户不在场」这回事）。
 *
 * @param {string} sessionId 会话 id。
 * @param {{humanTurn?: boolean, turnId?: string}} input 这一轮的形状。
 * @returns {number} 已经连续几轮没等到用户回答（含本轮；≥ 0 的整数）。
 */
export function pendingAbsenceRoundsOf(sessionId, { humanTurn = false, turnId = '' } = {}) {
    const id = String(sessionId ?? '').trim();
    if (id === '') return 0;
    const record = pendingCompanionState.get(id);
    if (!record) return 0;
    return pendingAbsenceRoundsAfter(record, { humanTurn, turnId });
}

/**
 * 取这一轮**用户最后一条真人消息**的正文（**纯函数**）。
 *
 * ★ 判据复用 rules.js 已落地的 isHumanUserMessage（**不另造一套**）：
 *   宿主自己注入的消息（`source.kind='system'`）不算真人 ⇒ 不会把注入当答复。
 *
 * @param {any[]} messages pre-step 的 decision.messages。
 * @returns {string} 用户原话（没有 ⇒ 空串）。
 */
export function lastHumanUserTextOf(messages) {
    const list = Array.isArray(messages) ? messages : [];
    for (let index = list.length - 1; index >= 0; index -= 1) {
        const message = list[index];
        if (!message || typeof message !== 'object') continue;
        if (isHumanUserMessage(message) !== true) continue;
        const text = String(messageTextOf(message) ?? '').trim();
        if (text !== '') return text;
    }
    return '';
}

/**
 * 用户那句话的指纹（去重用：同一句话只判一次）。
 *
 * @param {string} text 用户原话。
 * @returns {string}
 */
export function pendingJudgeKeyOf(text) {
    const value = String(text ?? '');
    let hash = 2166136261;
    for (let index = 0; index < value.length; index += 1) {
        hash ^= value.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    return `${value.length}:${(hash >>> 0).toString(16)}`;
}

/**
 * 往这一轮的上下文里追加一条**系统注入**的消息（**纯函数**）。
 *
 * @param {any} decision pre-step 的 decision。
 * @param {string} text 要注入的正文。
 * @returns {any} 新的 decision（形状不认识 ⇒ 原样返回）。
 */
function appendCompanionMessage(decision, text) {
    if (!decision || typeof decision !== 'object' || !Array.isArray(decision.messages)) return decision;
    const body = String(text ?? '');
    if (body.trim() === '') return decision;
    return { ...decision, messages: [...decision.messages, injectedSessionMessage(body)] };
}

/**
 * 向抽取模型要一段字（**唯一**一处发请求的地方）。
 *
 * ★★★ 这里**永远不传 reasoningEffort**（用户 2026-12-04 拍板口径）：
 *   只要这个键存在，思考就开着、延迟 p50 14 秒、贴着超时线 ⇒ 判定器等于哑了。
 *
 * ★ 超时兜底**两道**（照抄 idle-guard.js 那套已被真机验证过的做法）：
 *   ① AbortController.abort() —— 请求取消；
 *   ② Promise.race 的硬截止 —— abort 只是「请求取消」，**并不保证异步迭代器会结束**
 *      （for await 可能永久挂住，实机卡过十几分钟）⇒ 必须有硬兜底。
 *
 * @returns {Promise<{ok: boolean, text: string, why: string}>} 永不抛错。
 */
async function streamPendingJudgeText({ llm, provider, model, system, userText, budgetMs, maxTokens, sessionId }) {
    let text = '';
    let errorText = '';
    const budget = Math.max(1000, Number(budgetMs) || PENDING_JUDGE_TIMEOUT_MS);
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), budget) : null;
    try {
        const stream = llm.stream({
            provider,
            model,
            ...(String(sessionId).trim() === '' ? {} : { sessionId: String(sessionId).trim() }),
            system,
            messages: [{ role: 'user', content: [{ type: 'text', text: userText }] }],
            temperature: 0,
            maxTokens,
            signal: controller?.signal,
        });
        const collector = (async () => {
            for await (const chunk of stream) {
                if (chunk && chunk.type === 'text-delta' && typeof chunk.text === 'string') {
                    text += chunk.text;
                    continue;
                }
                if (chunk && chunk.type === 'finish' && chunk.reason && chunk.reason.kind === 'error') {
                    errorText = String(chunk.reason.failure?.message ?? chunk.reason.failure?.code ?? 'no-message');
                    return 'error';
                }
            }
            return 'done';
        })().catch(() => 'error');
        let hardTimer = null;
        const deadline = new Promise((resolve) => {
            hardTimer = setTimeout(() => resolve('timeout'), budget);
        });
        const outcome = await Promise.race([collector, deadline]);
        if (hardTimer) clearTimeout(hardTimer);
        if (outcome === 'error') return { ok: false, text, why: '模型调用失败：' + errorText.slice(0, 80) };
        if (outcome === 'timeout') return { ok: false, text, why: `模型超时（${budget} 毫秒）` };
    } catch (error) {
        return { ok: false, text, why: '模型调用出错：' + String(error?.message ?? error).slice(0, 80) };
    } finally {
        if (timer) clearTimeout(timer);
    }
    if (String(text).trim() === '') return { ok: false, text, why: '模型没回内容' };
    return { ok: true, text, why: '' };
}

// ── ★★★ 待答结算（2026-12-06）：**一个会话一份文件** ──────────────────────────
//
// ★★ 为什么不再往会话写事件（用户拍板，背景已核实，这里不重新论证）：
//   宿主读会话日志的硬规则是「事件类型不在宿主已知清单里、且没有 `ignorable:true`
//   ⇒ 整份日志拒绝解释（会话下次打不开）」。`goal-contract/pending-settle` 是本插件
//   自己的自定义类型，普通 `session.append` 写不出 `ignorable` ⇒ 写一条就把会话写坏。
//   ⇒ 结算改落到**插件状态目录**里（与「人话附注」「会话级同步开关」同款做法）。
//
// ★★★ 2026-12-06（用户拍板）：从「**单个文件** `<stateDir>/pending-settle.json`」
//   改成「**一个会话一份文件**」：
//     目录 `<stateDir>/pending-settle/`，文件名 `<清洗后的 sessionId>.json`，
//     内容 `{ "<callId>": { status, answer, at } }`（**不再有外层会话键**）。
//   改掉的是三个真实风险（主代理核实）：
//     ① **写放大** —— 每结算一次都要「读整份 → 改 → 写整份」；
//     ② **跨会话互相覆盖** —— 两个会话同时结算，后写的会把先写的整份盖掉
//        （读-改-写不是原子的）；
//     ③ **旧会话的桶永不清理**。
//   改完之后：每个会话只读只写自己那一份（互不影响）；清理靠「会话目录还在不在」
//   ——那是**可算出来的事实**，不靠时间猜。
//
// ★ 答复原文 `answer` **不限长、原样全存**（用户拍板；**不截断**）。

/** 待答结算的**分文件目录名**（`<stateDir>/pending-settle/`）。 */
export const PENDING_SETTLE_DIR_NAME = 'pending-settle';

/**
 * 待答结算的**老单文件名**（`<stateDir>/pending-settle.json`）。
 *
 * ★ 只用于**读老数据**（迁移兼容）：新写入一律走分文件目录；
 *   老文件**不删**（留给迁移），但也不再写它。
 */
export const PENDING_SETTLE_FILE_NAME = 'pending-settle.json';

/**
 * 清理的**触发阈值 A**：每写满这么多**次**就扫一遍会话目录。
 *
 * ★ 为什么是 50：扫一遍要把 `<DSH_HOME>/sessions/<工作区编码目录>/<会话id>/` 全列出来
 *   （实测这台机器上 5838 个会话目录、分布在 4 个工作区目录下）——
 *   那是**千级 IO**，不能每次写都做。50 次写才扫一次 ⇒ 摊到每次写的成本
 *   ≈ 5838/50 ≈ 117 个目录项；同时保证「死会话的结算文件」最迟在几十次结算之后
 *   被清掉（不会无限堆积）。
 */
export const PENDING_SETTLE_CLEAN_EVERY_WRITES = 50;

/**
 * 清理的**触发阈值 B**：结算目录里的文件数超过这么多就扫一遍。
 *
 * ★ 为什么是 200：结算文件只给「有过待答问题」的会话建，正常活跃会话数远小于 200；
 *   超过就说明有死会话的残留堆积 ⇒ 该扫了。
 *   （读这个目录很便宜 —— 只有它自己的文件 —— 所以每次写顺手看一眼不算贵。）
 */
export const PENDING_SETTLE_CLEAN_MAX_FILES = 200;

/**
 * 待答结算的**分文件目录**（`<stateDir>/pending-settle/`）。
 *
 * ★ 取目录的写法与「人话附注」「会话级同步开关」**同一套**（resolveStateDir）——
 *   不自己拼新路径。
 *
 * @param {string} [stateDir] 插件状态目录（不给或给空串 → 默认的插件状态目录）。
 * @returns {string} 绝对路径（空串 = 没有地方放）。
 */
export function pendingSettleDir(stateDir) {
    const dir = typeof stateDir === 'string' ? stateDir.trim() : '';
    if (dir === '') return '';
    return path.join(resolveStateDir(dir), PENDING_SETTLE_DIR_NAME);
}

/**
 * 待答结算的**老单文件**路径（`<stateDir>/pending-settle.json`）—— **只读**。
 *
 * ★ 只用于「老数据还在、读得出来」的迁移兼容；新写入**不走**这里。
 *
 * @param {string} [stateDir] 插件状态目录（不给或给空串 → 默认的插件状态目录）。
 * @returns {string} 绝对路径（空串 = 没有地方放）。
 */
export function pendingSettlePath(stateDir) {
    const dir = typeof stateDir === 'string' ? stateDir.trim() : '';
    if (dir === '') return '';
    return path.join(resolveStateDir(dir), PENDING_SETTLE_FILE_NAME);
}

/**
 * 把会话 id 变成**安全的文件名**（只留 `[A-Za-z0-9._-]`，其余换成 `_`）。
 *
 * ★ 为什么必须清洗：会话 id 会拼进路径 ⇒ 不清洗就可能拼出 `..`、路径分隔符，
 *   把文件写到目录**外面**去。
 * ★ 判据：一个**安全字符都没有**（全是危险字符）⇒ 返回 `''`（**拒绝写**）；
 *   全是点（`.` / `..` / `...`）也拒绝（这类名字在路径语义里特殊）。
 *
 * @param {string} sessionId 会话 id。
 * @returns {string} 清洗后的文件名（不含 `.json`）；`''` = 这个 id 不能用。
 */
export function pendingSettleFileName(sessionId) {
    const raw = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (raw === '') return '';
    let hasSafe = false;
    let out = '';
    for (const ch of raw) {
        if (/[A-Za-z0-9._-]/.test(ch)) {
            hasSafe = true;
            out += ch;
        } else {
            out += '_';
        }
    }
    // ★ 全是危险字符 ⇒ 拒绝（宁可一个都不写，也不写一个说不清是哪来的文件）。
    if (!hasSafe) return '';
    // ★ 全是点 ⇒ 也拒绝（`.` / `..` 在路径语义里特殊）。
    if (/^\.+$/.test(out)) return '';
    return out;
}

/**
 * 某个会话的**分文件**完整路径（`<stateDir>/pending-settle/<清洗后的 id>.json`）。
 *
 * @param {string} stateDir 插件状态目录。
 * @param {string} sessionId 会话 id。
 * @returns {string} 绝对路径；`''` = 这个 id 不能用（**拒绝读也拒绝写**）。
 */
export function pendingSettleSessionPath(stateDir, sessionId) {
    const dir = pendingSettleDir(stateDir);
    if (dir === '') return '';
    const name = pendingSettleFileName(sessionId);
    if (name === '') return '';
    return path.join(dir, `${name}.json`);
}

/**
 * 把一条结算记录**归一**（形状不对就当没有）。
 *
 * @param {any} rec 原始记录。
 * @returns {{status: string, answer: string|null, at: number}|null}
 */
function normalizeSettleRecord(rec) {
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return null;
    return {
        status: String(rec.status ?? '') === PENDING_STATUS_VOIDED
            ? PENDING_STATUS_VOIDED
            : PENDING_STATUS_ANSWERED,
        answer: typeof rec.answer === 'string' ? rec.answer : null,
        at: Number.isFinite(rec.at) ? rec.at : 0,
    };
}

/**
 * 把一整桶**归一**（callId → 记录）。
 *
 * @param {any} parsed 原始桶。
 * @returns {Record<string, {status: string, answer: string|null, at: number}>|null}
 *   `null` = 形状不对（当没有结算处理）。
 */
function normalizeSettleBucket(parsed) {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const out = {};
    for (const [callId, rec] of Object.entries(parsed)) {
        const one = normalizeSettleRecord(rec);
        if (one) out[callId] = one;
    }
    return out;
}

/**
 * 读**某个会话**的待答结算（**容错**：任何读不到 / 解析不了的情况都只降级，绝不抛）。
 *
 * ★ 2026-12-06：只读**当前会话那一个文件**
 *   （`<stateDir>/pending-settle/<清洗后的 sessionId>.json`）—— 不再读整份
 *   （写放大 + 跨会话互相覆盖的根）。
 * ★ **老单文件兼容**：分文件不存在、但老的 `<stateDir>/pending-settle.json` 在
 *   ⇒ 从老文件里取**这个会话**的桶用，并**顺手写成分文件**（老文件**不删**，留给迁移）。
 *
 * @param {string} stateDir 插件状态目录。
 * @param {string|{sessionId?: string, logger?: any}} sessionId 会话 id
 *   （也接受把 options 传在第二个位置：`{ sessionId, logger }`）。
 * @param {{logger?: any}} [options] 日志出口。
 * @returns {Record<string, {status: string, answer: string|null, at: number}>}
 *   callId → 结算记录（没有就是空对象）。
 */
export function readPendingSettle(stateDir, sessionId, options = {}) {
    let sid = '';
    let opts = options;
    if (typeof sessionId === 'string') {
        sid = sessionId.trim();
    } else if (sessionId && typeof sessionId === 'object') {
        opts = sessionId;
        sid = typeof sessionId.sessionId === 'string' ? sessionId.sessionId.trim() : '';
    }
    const logger = opts?.logger ?? console;
    if (sid === '') return {};
    const file = pendingSettleSessionPath(stateDir, sid);
    if (file === '') return {};
    let text = '';
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空对象（降级）
        if (error?.code !== 'ENOENT') {
            logger?.warn?.(`[${name}] 待答结算读不出来（按没有结算处理）: ${file} — ${error?.message ?? error}`);
            return {};
        }
        // ★ 分文件还没有 ⇒ 看看**老单文件**里有没有这个会话的桶（迁移兼容，不丢数据）。
        return readLegacyPendingSettleBucket(stateDir, sid, { logger });
    }
    let parsed = null;
    try {
        parsed = JSON.parse(text);
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空对象（降级）
        logger?.warn?.(`[${name}] 待答结算 JSON 解析失败（按没有结算处理）: ${file} — ${error?.message ?? error}`);
        return {};
    }
    const bucket = normalizeSettleBucket(parsed);
    if (bucket === null) {
        logger?.warn?.(`[${name}] 待答结算格式不对（按没有结算处理）: ${file}`);
        return {};
    }
    return bucket;
}

/**
 * 从**老单文件**里取某个会话的桶（迁移兼容；老文件**不删**）。
 *
 * @param {string} stateDir 插件状态目录。
 * @param {string} sessionId 会话 id。
 * @param {{logger?: any}} [options] 日志出口。
 * @returns {Record<string, {status: string, answer: string|null, at: number}>}
 */
function readLegacyPendingSettleBucket(stateDir, sessionId, { logger = console } = {}) {
    const legacy = pendingSettlePath(stateDir);
    if (legacy === '') return {};
    let text = '';
    try {
        text = fs.readFileSync(legacy, 'utf8');
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空对象（降级）
        if (error?.code !== 'ENOENT') {
            logger?.warn?.(`[${name}] 老待答结算文件读不出来（按没有结算处理）: ${legacy} — ${error?.message ?? error}`);
        }
        return {};
    }
    let parsed = null;
    try {
        parsed = JSON.parse(text);
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空对象（降级）
        logger?.warn?.(`[${name}] 老待答结算文件 JSON 解析失败（按没有结算处理）: ${legacy} — ${error?.message ?? error}`);
        return {};
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const bucket = normalizeSettleBucket(parsed[sessionId]);
    if (bucket === null || Object.keys(bucket).length === 0) return {};
    // ★ 顺手写成分文件（老文件**不删**，留给迁移；写失败也只 warn，不影响读）。
    writePendingSettleBucket(stateDir, sessionId, bucket, { logger });
    return bucket;
}

/**
 * 把一整桶**原子写**到某个会话的分文件（先写 `.tmp` 再 `renameSync`）。
 *
 * ★ `answer` **原样全存，不截断**（用户拍板）。
 *
 * @param {string} stateDir 插件状态目录。
 * @param {string} sessionId 会话 id。
 * @param {Record<string, {status: string, answer: string|null, at: number}>} bucket
 *   callId → 结算记录。
 * @param {{logger?: any}} [options] 日志出口。
 * @returns {boolean} 写进去了没有（失败只 warn，**绝不抛**）。
 */
function writePendingSettleBucket(stateDir, sessionId, bucket, { logger = console } = {}) {
    const file = pendingSettleSessionPath(stateDir, sessionId);
    if (file === '') return false;
    try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const tmp = `${file}.tmp`;
        fs.writeFileSync(tmp, `${JSON.stringify(bucket, null, 2)}\n`, 'utf8');
        fs.renameSync(tmp, file);
        return true;
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
        logger?.warn?.(`[${name}] 待答结算写不进去（按没结算处理）: ${file} — ${error?.message ?? error}`);
        return false;
    }
}

/**
 * 记一条「待答结算」（**原子写**：先写临时文件再 rename）。
 *
 * ★ 同一个 callId 再记一次 = **覆盖**（后写的赢）。
 * ★ 只碰**当前会话那一个文件** ⇒ 两个会话同时结算**互不覆盖**。
 * ★ `answer` **原样全存，不截断**（用户拍板）。
 *
 * @param {string} stateDir 插件状态目录。
 * @param {string} sessionId 会话 id。
 * @param {string} callId 那次提问的调用 id。
 * @param {{status?: string, answer?: string|null, at?: number}} [record] 结算内容。
 * @param {{logger?: any}} [options] 日志出口。
 * @returns {boolean} 记进去了没有。
 */
export function writePendingSettle(stateDir, sessionId, callId, record = {}, { logger = console } = {}) {
    const file = pendingSettleSessionPath(stateDir, sessionId);
    if (file === '') return false;
    const id = typeof callId === 'string' ? callId.trim() : '';
    if (id === '') return false;
    const status = String(record?.status ?? '') === PENDING_STATUS_VOIDED
        ? PENDING_STATUS_VOIDED
        : PENDING_STATUS_ANSWERED;
    const answer = typeof record?.answer === 'string' ? record.answer : null;
    const at = Number.isFinite(record?.at) ? record.at : Date.now();
    try {
        // ★ 清理**先**做（低频触发）：这样刚写成功的那一份不会被同一轮清掉。
        maybeCleanupPendingSettle(stateDir, { logger });
        const bucket = readPendingSettle(stateDir, sessionId, { logger });
        bucket[id] = { status, answer, at };
        return writePendingSettleBucket(stateDir, sessionId, bucket, { logger });
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
        logger?.warn?.(`[${name}] 待答结算写不进去（按没结算处理）: ${file} — ${error?.message ?? error}`);
        return false;
    }
}

/**
 * 列出**当前还在的会话 id**（集合）。
 *
 * ★ 结构：`<DSH_HOME>/sessions/<工作区编码目录>/<会话id>/`（目录名就是会话 id；
 *   实测这台机器上 5838 个会话目录、分布在 4 个工作区目录下）。
 * ★ 集合里同时放「原始目录名」与「清洗后的名字」⇒ 会话 id 需要清洗时也对得上。
 * ★ **读不到 ⇒ 返回 `null`（= 拿不准）** ⇒ 调用方一个文件都不许删。
 *
 * @param {{logger?: any}} [options] 日志出口。
 * @returns {Set<string>|null} 活着的会话 id 集合；`null` = 拿不准。
 */
function liveSessionIdSet({ logger = console } = {}) {
    const root = path.join(dshHomeDir(), 'sessions');
    const set = new Set();
    let workspaces = [];
    try {
        workspaces = fs.readdirSync(root, { withFileTypes: true });
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
        logger?.debug?.(`[${name}] 会话根目录读不到（这轮不清理）: ${root} — ${error?.message ?? error}`);
        return null;
    }
    for (const ws of workspaces) {
        if (!ws.isDirectory()) continue;
        const wsDir = path.join(root, ws.name);
        let sessions = [];
        try {
            sessions = fs.readdirSync(wsDir, { withFileTypes: true });
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
            logger?.warn?.(`[${name}] 工作区会话目录读不到（这轮不清理）: ${wsDir} — ${error?.message ?? error}`);
            // ★ 拿不准 ⇒ **整个清理跳过**（宁可多留，不可误删）。
            return null;
        }
        for (const one of sessions) {
            if (!one.isDirectory()) continue;
            set.add(one.name);
            const safe = pendingSettleFileName(one.name);
            if (safe !== '') set.add(safe);
        }
    }
    return set;
}

/**
 * 清理**会话已经不在了**的结算文件（**低频触发**；失败只 warn，**绝不抛**）。
 *
 * ★ 判据是**可算出来的事实**：`<DSH_HOME>/sessions/<工作区编码目录>/<会话id>/` 不存在 ⇒
 *   这个会话的结算文件没有主人了 ⇒ 删掉。**不靠时间猜**（不按「多久没写」猜）。
 * ★ **拿不准的一律留着**（宁可多留，不可误删）：会话根目录读不到 / 某个工作区
 *   目录读不到 ⇒ **整个清理跳过**（一个文件都不动）。
 *
 * @param {string} stateDir 插件状态目录。
 * @param {{logger?: any}} [options] 日志出口。
 * @returns {{scanned: number, removed: number, skipped: boolean}} 清理结果。
 */
export function cleanupPendingSettleFiles(stateDir, { logger = console } = {}) {
    const dir = pendingSettleDir(stateDir);
    if (dir === '') return { scanned: 0, removed: 0, skipped: true };
    let names = [];
    try {
        names = fs.readdirSync(dir);
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        if (error?.code !== 'ENOENT') {
            logger?.warn?.(`[${name}] 结算目录读不出来（这轮不清理）: ${dir} — ${error?.message ?? error}`);
        }
        return { scanned: 0, removed: 0, skipped: true };
    }
    const live = liveSessionIdSet({ logger });
    if (live === null) return { scanned: names.length, removed: 0, skipped: true };
    let removed = 0;
    for (const name of names) {
        if (!name.endsWith('.json')) continue;   // ★ `.tmp` 之类的临时文件不管。
        const base = name.slice(0, -'.json'.length);
        if (live.has(base)) continue;            // ★ 会话还在 ⇒ 留着。
        try {
            fs.rmSync(path.join(dir, name), { force: true });
            removed += 1;
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            logger?.warn?.(`[${name}] 过期结算文件删不掉（留着）: ${name} — ${error?.message ?? error}`);
        }
    }
    return { scanned: names.length, removed, skipped: false };
}

/** 写结算的次数（清理的**触发计数器**，模块级）。 */
let pendingSettleWriteCount = 0;

/**
 * 清理的**触发器**（低频）：写满 N 次、或结算目录里文件数超阈值 ⇒ 扫一遍。
 *
 * ★ 扫会话目录是**千级 IO** ⇒ 不能每次写都做（阈值见 PENDING_SETTLE_CLEAN_EVERY_WRITES
 *   / PENDING_SETTLE_CLEAN_MAX_FILES 两个常量的注释）。
 * ★ 清理失败**只 warn，绝不抛**、**绝不影响本次写入**。
 *
 * @param {string} stateDir 插件状态目录。
 * @param {{logger?: any}} [options] 日志出口。
 * @returns {void}
 */
function maybeCleanupPendingSettle(stateDir, { logger = console } = {}) {
    pendingSettleWriteCount += 1;
    let files = 0;
    const dir = pendingSettleDir(stateDir);
    if (dir !== '') {
        try {
            files = fs.readdirSync(dir).length;
        } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            files = 0;
        }
    }
    const byCount = pendingSettleWriteCount % PENDING_SETTLE_CLEAN_EVERY_WRITES === 0;
    const bySize = files > PENDING_SETTLE_CLEAN_MAX_FILES;
    if (!byCount && !bySize) return;
    try {
        cleanupPendingSettleFiles(stateDir, { logger });
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        logger?.warn?.(`[${name}] 清理过期结算文件失败（不影响本次写入）: ${error?.message ?? error}`);
    }
}

/**
 * 把「待答结算」合并进待答清单（**判定口径不在这里另写一套**）。
 *
 * ★ 用 projection.js 的 `settlePendingQuestion` 与 `PENDING_STATUS_*` ——
 *   同一份口径（面板 / 投影 / 陪伴逻辑共用），index.js 里不另判一遍。
 *
 * @param {any[]} list 待答清单（投影状态里的 `pending`）。
 * @param {string} sessionId 会话 id。
 * @param {string} stateDir 插件状态目录。
 * @param {{logger?: any}} [options] 日志出口。
 * @returns {any[]} 合并后的清单（没有结算记录就原样返回）。
 */
export function mergePendingSettles(list, sessionId, stateDir, { logger = console } = {}) {
    const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
    const current = Array.isArray(list) ? list : [];
    if (sid === '' || current.length === 0) return current;
    let bucket = null;
    try {
        bucket = readPendingSettle(stateDir, sid, { logger });
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        logger?.debug?.(`[${name}] 读待答结算失败（按没有结算处理）: ${error?.message ?? error}`);
        return current;
    }
    if (!bucket || typeof bucket !== 'object') return current;
    let next = current;
    for (const [callId, rec] of Object.entries(bucket)) {
        if (!rec || typeof rec !== 'object') continue;
        next = settlePendingQuestion(next, callId, {
            status: rec.status === PENDING_STATUS_VOIDED ? PENDING_STATUS_VOIDED : PENDING_STATUS_ANSWERED,
            answer: typeof rec.answer === 'string' ? rec.answer : null,
        });
        // ★★★ 0.5.3 第三轮（· R2-F1）：**把「答复时刻」也带给读侧** ——
        //   结算记录里本来就有 `at`（writePendingSettle 写的那一刻 = 用户点卡的回答时刻）。
        //   `settlePendingQuestion` 只认 status/answer（那是投影层的公开形状），
        //   所以这里在合并之后附上 `answeredAt`（读侧用得到；不改投影状态）。
        const answeredAt = Number(rec.at);
        if (Number.isFinite(answeredAt) && answeredAt > 0) {
            next = next.map((item) => (item && item.callId === callId ? { ...item, answeredAt } : item));
        }
    }
    return next;
}

/**
 * 记一条「待答问题结算」（**写插件状态目录里的分文件**，不写会话事件）。
 *
 * ★★ 2026-12-06（用户拍板）：**不再往会话日志写自定义事件** —— `goal-contract/pending-settle`
 *   宿主不认识、也写不出 `ignorable` 标记 ⇒ 写一条就让这个会话下次打不开（已实测 12 个会话）。
 *   结算改落到**插件状态目录**里的 `pending-settle/<会话id>.json`（**一个会话一份**，
 *   与「人话附注」「同步开关」同款旁挂文件）。
 *
 * ★ 写失败**绝不影响**这一轮（catch 掉，什么都不抛）。
 *
 * @param {any} ctx 宿主 ctx（**结算这一步用不到它**，留着是为了调用方签名不变）。
 * @param {string} sessionId 会话 id。
 * @param {string} callId 那次提问的调用 id。
 * @param {string} status `answered`（已答）或 `voided`（作废）。
 * @param {string|null} answer 答复原文。
 * @param {{stateDir?: string, logger?: any}} [options] 状态目录 / 日志出口。
 * @returns {boolean} 记进去了没有。
 */
export function appendPendingSettleEvent(ctx, sessionId, callId, status, answer, options = {}) {
    void ctx;
    try {
        const stateDir = typeof options?.stateDir === 'string' && options.stateDir.trim() !== ''
            ? options.stateDir.trim()
            : resolveStateDir('');
        const logger = options?.logger ?? console;
        return writePendingSettle(stateDir, sessionId, callId, { status, answer }, { logger });
    } catch {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
        return false;
    }
}

/**
 * 读一个会话的**待答问题清单**（投影状态里的 `pending`），并把「待答结算」合并进去。
 *
 * ★ 这就是插件内部那个 `readPendingEntries` 的**本体** —— 提到模块级是为了
 *   它**能单测**（宿主投影句柄、agents 服务、插件状态目录都从参数进）；
 *   插件里那个同名闭包函数只是它的**接线层**。
 *
 * ★ 投影句柄的 `stateOf` 收的是**会话对象**，不是会话 id ——
 *   所以这里顺手把会话对象也取出来（agents 服务里 `agent.session`）。
 * ★ 读不到（没有投影句柄 / 会话已经不在了 / 状态读失败）→ 给空数组
 *   （**降级，绝不抛**：这条链在回合收尾时跑，抛出去会连累整个回合）。
 *
 * @param {string} sessionId 会话 id。
 * @param {any} [session] 已知的会话对象（有就省一次查表）。
 * @param {{handle?: any, resolveAgents?: (() => any)|null, logger?: any, stateDir?: string}} [options]
 * @returns {Array<{callId: string, status: string, questions: any[]}>} 待答清单。
 */
export function readPendingEntriesFrom(sessionId, session = null, {
    handle = null,
    resolveAgents = null,
    logger = console,
    stateDir = '',
} = {}) {
    const id = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (id === '') return [];
    // ★★ t29 诊断探针：**同一个 sessionId 只打一次**（限频，防刷屏）。
    //   这一段只读、只打，不参与任何控制流；探针自己炸了也不影响功能。
    const probe = projProbeBeginRead(id);
    if (!handle || typeof handle.stateOf !== 'function') {
        if (probe) {
            probe.handleIsNull = handle === null || handle === undefined;
            probe.handleStateOfIsFunction = typeof handle?.stateOf === 'function';
            probe.outcome = 'no-handle';
        }
        projProbeEndRead(probe);
        return [];
    }
    // ★ 观察性读取（**不参与控制流**）：把 agents 这条链的真实形状打出来。
    //   只在「这个会话第一次被读」时做一次 —— 多一次查表，**不改任何返回值**。
    let observedAgentSession = null;
    if (probe) {
        probe.handleIsNull = false;
        probe.handleStateOfIsFunction = true;
        try {
            const agents = typeof resolveAgents === 'function' ? resolveAgents() : null;
            probe.agentsServiceFound = agents !== null && agents !== undefined;
            probe.agentsHasGet = typeof agents?.get === 'function';
            const agent = probe.agentsHasGet ? agents.get(id) : null;
            probe.agentFound = agent !== null && agent !== undefined;
            const agentSession = agent?.session ?? null;
            observedAgentSession = agentSession;
            probe.agentSessionType = typeof agentSession;
            probe.agentSessionCtor = agentSession && typeof agentSession === 'object'
                ? String(agentSession.constructor?.name ?? '')
                : '';
            probe.agentSessionHasId = Boolean(
                agentSession && typeof agentSession === 'object' && 'id' in agentSession,
            );
            probe.agentSessionId = agentSession && typeof agentSession === 'object' && 'id' in agentSession
                ? agentSession.id
                : null;
        } catch (probeError) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            probe.agentsProbeError = String(probeError?.message ?? probeError);
        }
    }
    let target = session;
    try {
        if (!target) {
            const agents = typeof resolveAgents === 'function' ? resolveAgents() : null;
            const agent = agents && typeof agents.get === 'function' ? agents.get(id) : null;
            target = agent?.session ?? null;
        }
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空数组（降级）
        logger?.debug?.('[' + name + '] 取会话 ' + id + ' 失败（待答清单按空处理）: ' + (error?.message ?? error));
        if (probe) {
            probe.outcome = 'agents-lookup-threw';
            probe.targetLookupError = String(error?.message ?? error);
        }
        projProbeEndRead(probe);
        return [];
    }
    if (probe) {
        probe.targetIsNull = target === null || target === undefined;
        probe.targetType = typeof target;
        probe.targetCtor = target && typeof target === 'object'
            ? String(target.constructor?.name ?? '')
            : '';
        probe.targetHasId = Boolean(target && typeof target === 'object' && 'id' in target);
        probe.targetId = target && typeof target === 'object' && 'id' in target ? target.id : null;
        probe.targetIsAgentSession = observedAgentSession !== null && target === observedAgentSession;
        probe.targetCameFromArgument = session !== null && session !== undefined;
    }
    if (!target) {
        if (probe) probe.outcome = 'no-target';
        projProbeEndRead(probe);
        return [];
    }
    try {
        const state = handle.stateOf(target);
        if (probe) {
            // ★ `stateOf` 的**实际返回值**：是不是 undefined、顶层键有哪些、
            //   pending 是不是数组、多长。（探针自己读，不额外调第二次 stateOf。）
            try {
                probe.stateIsUndefined = state === undefined;
                probe.stateIsNull = state === null;
                probe.stateType = typeof state;
                probe.stateKeys = state && typeof state === 'object' ? Object.keys(state) : [];
                probe.pendingIsArray = Array.isArray(state?.pending);
                probe.pendingLength = Array.isArray(state?.pending) ? state.pending.length : null;
                probe.payloadPresent = Boolean(
                    state && typeof state === 'object' && state.payload !== undefined && state.payload !== null,
                );
                probe.payloadType = state && typeof state === 'object'
                    ? typeof state.payload
                    : typeof state;
            } catch (probeError) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                probe.stateInspectError = String(probeError?.message ?? probeError);
            }
            probe.outcome = 'state-read-ok';
        }
        const list = Array.isArray(state?.pending) ? state.pending : [];
        projProbeEndRead(probe);
        // ★★ 2026-12-06：把「待答结算」合并进来 —— 结算不再走会话事件
        //   （那条路会把会话写坏），改成读插件状态目录里的 pending-settle.json。
        return mergePendingSettles(list, id, stateDir, { logger });
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空数组（降级）
        logger?.debug?.('[' + name + '] 读待答问题清单失败（按空处理）: ' + (error?.message ?? error));
        if (probe) {
            probe.outcome = 'state-read-threw';
            probe.stateOfThrew = true;
            probe.stateOfError = String(error?.message ?? error);
            probe.stateOfErrorName = String(error?.name ?? '');
        }
        projProbeEndRead(probe);
        return [];
    }
}
/**
 * ★★★ t133：造「上一张卡已作废」的提示（**纯函数**：不碰宿主）。
 *
 * ★ 病根（真机实测 2026-12-11）：用户说了别的事 ⇒ 那条挂起的问题被作废 ⇒
 *   面板上写着「已全部回答」、抽屉里已经没有那张卡了，可注入给模型的这段话
 *   还在说「你之前挂起的问题**还没了结**…保持原样继续等」⇒
 *   模型在正文里说「卡还挂着，等你回来决定」—— **用户找不到那张卡**（它已经没了）。
 *
 * ★ 口径（这一单选了①：**作废就是作废，明说**）：
 *   状态已经是「已作废」时，这段话必须写「已作废」，不许写「还没了结 / 继续等」。
 *   ★ 为什么不选②（「不因无关的话作废，留到 TTL 过期」）：
 *     那会把用户早就绕过去的旧问题一直挂着（面板上永远有一张没人答的卡），
 *     同样是另一种自相矛盾 —— 既然用户已经说了别的事，那条就该收掉。
 *
 * @param {{entries?: any[], userText?: string}} input
 *   `entries`：刚被作废的那些待答条目（列出来让模型知道自己作废了什么）。
 *   `userText`：用户这一轮说的原话。
 * @returns {string}
 */
export function buildPendingVoidedNotice({ entries = [], userText = '' } = {}) {
    const list = Array.isArray(entries) ? entries : [];
    const lines = [];
    lines.push('【上一张卡已作废（用户说了别的事，请重新挂卡）】');
    lines.push('你之前挂起的问题，用户这一轮**没有回答**（他说了别的事）⇒ 那几条已经**作废**了：');
    lines.push('· 待答清单里不再挂着它们，面板/抽屉里也**看不到**它们了。');
    lines.push('· **别再把它当成还挂着的卡**（它已经作废了，用户那边也找不到了）。');
    lines.push('· 要继续问 ⇒ **重新挂一张**（goal_ask action:"ask"），把这次要问的问清楚。');
    lines.push('');
    lines.push('用户刚才说的话：');
    const text = String(userText ?? '').trim();
    lines.push(text === '' ? '（这句话没有文字内容）' : text);
    if (list.length > 0) {
        lines.push('');
        lines.push('（刚被作废的是这几条：）');
        let index = 0;
        for (const entry of list) {
            index += 1;
            const callId = String(entry?.callId ?? '');
            lines.push(`${index}. 原问题（调用 id：${callId}）：`);
            const questions = pendingEntryQuestionLines(entry);
            if (questions.length === 0) {
                lines.push('   （这次提问没有可显示的题目正文）');
            }
            for (const one of questions) {
                lines.push(`   ${one.index}. ${one.question}`);
            }
        }
    }
    return lines.join('\n');
}

/**
 * ★★★ T43 陪伴逻辑的**主判定**（一次模型调用 + 若干条注入）。
 *
 * @param {object} input
 *   `sessionId`：会话 id。
 *   `decision`：pre-step 的 decision（要往里追加注入）。
 *   `humanTurn`：这一轮是不是**人类回合**（判据复用 isHumanTurnMessages）。
 *   `turnId`：这一轮的身份（同一轮里不变，用来数「轮」）。
 *   `readPending`：读这个会话的待答清单（投影状态）。
 *   `getLlm`：取 llm 服务（**惰性** —— 没有待答问题时一次都不调）。
 *   `routeConfig`：抽取模型那一路的配置（provider / model）。
 *   `appendSettle`：写「待答问题结算」事件。
 *   ★★ t41（t19 审查 F2）：`inject` —— **注入出口**（可选）。
 *     签名：`(decision, text, reason) => 新的 decision`。
 *     给了 ⇒ 陪伴提醒走**统一注入出口**（按类开关 + 审计一行）；
 *     不给（单元测试直接调本函数）⇒ 退回裸注入（不写审计）。
 * @returns {Promise<{decision: any, reason: string}>}
 */
export async function handlePendingCompanion({
    sessionId = '',
    decision = null,
    humanTurn = false,
    turnId = '',
    readPending = () => [],
    getLlm = () => null,
    routeConfig = {},
    appendSettle = () => false,
    inject = null,
} = {}) {
    // ★★ t41：陪伴提醒的注入出口（统一出口 or 裸注入）。
    const companionSay = (decisionNow, text, reason) => {
        if (typeof inject === 'function') return inject(decisionNow, text, reason);
        return appendCompanionMessage(decisionNow, text);
    };
    const record = pendingCompanionRecord(sessionId);
    if (!record) return { decision, reason: 'no-session' };
    let pending = [];
    try {
        pending = readPending();
    } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        pending = [];
    }
    const open = (Array.isArray(pending) ? pending : []).filter(
        (one) => one && String(one?.status ?? 'pending') === 'pending',
    );
    const sig = open.map((one) => String(one?.callId ?? '')).join(',');
    if (sig !== record.sig) {
        // 挂起问题的集合变了 ⇒ 整份状态重置（新一轮的提问）。
        record.sig = sig;
        record.askTurnId = '';
        record.autoRounds = 0;
        record.reminded = false;
        record.judgedKey = '';
    }
    if (open.length === 0) {
        // 没有挂起的问题 ⇒ 状态清掉（下一轮重新开始数）。
        pendingCompanionState.delete(String(sessionId).trim());
        return { decision, reason: 'no-open-question' };
    }
    const turn = String(turnId ?? '');
    // ── ① 提问后 1 轮没回（**只算自动续跑轮**）⇒ 判用户离开了 ────────────────
    //
    // ★ 口径：「超过 1 轮」**只算自动续跑轮**；用户说话的轮**不算**
    //   （而且用户一说话就归零 —— 用户明明在场，绝不能说他离开了）。
    // ★★★ task-161：计数规则**只有一条**（pendingAbsenceRoundsAfter）——
    //   「挂起的问题已经连续几轮没有等到用户回答」（含本轮；真人回合归零）。
    //   ★ 口径与原来**逐条等价**（人类回合归零 / 首次 sighting 不加 / 换轮 +1 / 同轮不变），
    //     只是把规则抽成了纯函数，好让「每回合短唤起」那一处也读**同一条**规则。
    record.autoRounds = pendingAbsenceRoundsAfter(record, { humanTurn, turnId: turn });
    if (humanTurn === true || record.askTurnId !== turn) {
        record.askTurnId = turn;
    }
    // ── ① 不是人类回合（**自动续跑轮**）⇒ 走「用户可能离开了」那条路 ──────────
    if (humanTurn !== true) {
        if (record.autoRounds >= 1 && record.reminded !== true) {
            record.reminded = true;
            return {
                decision: companionSay(
                    decision,
                    buildPendingAbsenceNotice({ entries: open, rounds: record.autoRounds }),
                    '待答问题：用户可能已经离开（事件触发）',
                ),
                reason: 'absence-notice',
            };
        }
        return { decision, reason: 'not-human-turn' };
    }
    // ── ②③④ 用户在场（正文里回话了）⇒ 那条挂起的问题**立刻了结** ────────────
    const userText = lastHumanUserTextOf(decision?.messages);
    if (userText === '') return { decision, reason: 'no-user-text' };
    const key = pendingJudgeKeyOf(userText);
    if (record.judgedKey === key) {
        // 同一句话只判一次（pre-step 每个模型步都会跑一次）。
        return { decision, reason: 'already-judged' };
    }
    record.judgedKey = key;
    const allowedCallIds = open.map((one) => String(one?.callId ?? '')).filter((one) => one !== '');
    let verdict = { ok: false, verdicts: [], reason: '没有可用的抽取模型' };
    try {
        const llm = typeof getLlm === 'function' ? getLlm() : null;
        if (llm && typeof llm.stream === 'function') {
            const prompt = buildPendingJudgePrompt({ pending: open, userText });
            const reply = await streamPendingJudgeText({
                llm,
                provider: String(routeConfig?.provider ?? ''),
                model: String(routeConfig?.model ?? ''),
                system: PENDING_JUDGE_SYSTEM_PROMPT,
                userText: prompt,
                budgetMs: PENDING_JUDGE_TIMEOUT_MS,
                maxTokens: PENDING_JUDGE_MAX_TOKENS,
                sessionId,
            });
            verdict = reply.ok
                ? parsePendingJudgeVerdict(reply.text, allowedCallIds)
                : { ok: false, verdicts: [], reason: reply.why };
        }
    } catch (error) {
        verdict = { ok: false, verdicts: [], reason: '判定出错：' + String(error?.message ?? error).slice(0, 80) };
    }
    if (verdict.ok !== true) {
        // ★ fail-open：判不出来 ⇒ **一条都不撤**，只注入 B 提示（让模型自己撤）。
        return {
            decision: companionSay(
                decision,
                buildPendingVoidPromptNotice({ entries: open, userText, reason: verdict.reason }),
                '待答问题：判不出用户有没有答（事件触发）',
            ),
            reason: 'unclear-notice',
        };
    }
    // 判出来了 ⇒ 被判成 answered 的**直接标已答**（不需要模型主动调工具）；
    // 用户在场但没答的那几条 ⇒ **作废**（用户已经回过话了，那条挂起的问题不该再挂着）。
    const answeredIds = new Set(
        verdict.verdicts.filter((one) => one.verdict === 'answered').map((one) => one.callId),
    );
    const answeredEntries = [];
    for (const one of open) {
        const callId = String(one?.callId ?? '');
        if (callId === '') continue;
        const isAnswered = answeredIds.has(callId);
        appendSettle(
            callId,
            isAnswered ? PENDING_STATUS_ANSWERED : PENDING_STATUS_VOIDED,
            isAnswered ? userText : null,
        );
        if (isAnswered) answeredEntries.push(one);
    }
    if (answeredEntries.length > 0) {
        return {
            decision: companionSay(
                decision,
                buildPendingAnsweredNotice({ settled: answeredEntries, userText }),
                '待答问题：已代模型标记为已答（事件触发）',
            ),
            reason: 'answered-notice',
        };
    }
    // 一条都没答上 ⇒ 用户在场但没答那些 ⇒ 那些已经作废（不再挂着），并告诉模型可以重问。
    // ★★★ t133：这段话必须说「**已作废**」—— 以前这里复用的是「还没了结 / 继续等」那段
    //   （那是 B 路「判不出来、一条都不撤」时该说的话）⇒ 作废之后模型还在正文里说
    //   「卡还挂着，等你回来决定」，可用户那边那张卡已经没了（面板写着「已全部回答」）。
    return {
        decision: companionSay(
            decision,
            buildPendingVoidedNotice({ entries: open, userText }),
            '待答问题：这几条算没答上（事件触发）',
        ),
        reason: 'voided-notice',
    };
}

// ── ★★ task-3：捕获提醒（写台账 → 注入会话 → 未裁决自动流转）────────────────
//
// ★ 病根（用户口径 2026-11-23）：「各个会话还是不会主动去更新目标和里程碑」。
//   根因不是模型不配合，而是**兜底从来没进过会话**：捕获到「这句话模型没处理」，
//   以前只往台账写一笔（kind='route'），模型永远看不见 → 提醒等于没提醒。
//   现在改成：**写台账 + 往会话里注入一条提醒**，要求模型按四条判据裁决；
//   这一轮结束仍未裁决 → 自动流转到未完结事项（用户的原话一个字节都不丢）。
//
// ★ 三条口径（缺一不可）：
//   ① **纯引导，不是闸**：任何路径都不拒绝模型的工具调用 —— 只往上下文里加一句话。
//   ② **同一句原话只提醒一次**：按原话指纹去重（同一句反复刷屏 = 模型直接当噪音）。
//   ③ **台账 kind 只用现有白名单值**（LEDGER_KINDS）：
//      declare / amend / ack / milestone / card / queue / route ——
//      新增一个会让插件工具 schema（additionalProperties:false）在运行时直接报废。

/**
 * ★★ 捕获提醒的注入文案（**逐字写定，措辞不许改**）。
 *
 * ★ 为什么是「注入」而不是「工具 description」：这属于
 *   「触发判据必须每回合在场」那一类 —— 只有当**真的捕获到**时才发生，
 *   但一旦发生就必须让模型看见，所以走会话注入通道。
 */
/**
 * ★ 2026-11-24 盲测结论（4 场景 × 2 次 + 对照组，实测报告见
 *   `docs/eval-capture-classification-20261124.md`）：
 *
 *   四条判据里，**只有 ① 和 ③ 括号里那句「优先于 ①」是防错判据**——
 *   - 删掉 ①：模型会把「用户要一个新功能」降级成「记条待办」（对照组就在这题翻车，
 *     答成了「记进目标，挂成待办条目」）；
 *   - 删掉「优先于 ①」：像「不做导出了，改成只读预览」这种**同时命中 ① 和 ③** 的句子，
 *     模型会倾向选 ①（因为 ① 排在前面，而「只读预览」听起来像个新东西）。
 *
 *   ② 和 ④ 是**确认**判据：对照组不给判据也判对了 S2/S3/S4。保留它们是因为
 *   ④ 里那句「改代码里的某个值」正是 S3 类句子（调间距、调颜色）的护栏。
 *
 *   ⇒ 要压缩这段文案时，唯一不能动的是 ① 和 ③ 括号里的优先级说明。
 */
/**
 * ★ 2026-11-26 在 ④ 上加了一条前置条件（用户原话：「有BUG要修这种关键词也要触发记录到
 *   里程碑才行，不然真的很容易忘」）。
 *
 *   ★ 为什么加：④ 那条兜底**没有边界** —— 凡是没想清楚的都掉进「记入未完结事项」，
 *   然后就等于消失（真实事故：模型判断「amend 会冲掉已勾里程碑」，于是只落了一条
 *   **没有 id、面板根本不显示**的队列条目；一小时后用户问「我提的需求你怎么没记」）。
 *
 *   ⇒ 出现「bug / 坏了 / 不对 / 要修 / 有问题」时，**先判**它是「新交付物」（→ ① 加里程碑）
 *     还是「已有条目没做完」（→ ② 标完成 / ③ 修正验收），都不沾才轮到 ④。
 *
 *   ★ 纯引导（**不加闸**）：只把「队列里的条目面板看不到、用户也不会再说一遍」这个
 *     后果写出来 —— 理由说清楚，模型自己就知道该往哪落，不拦它的任何工具调用。
 */
export const CAPTURE_NOTICE_TEMPLATE = [
    '【捕获】你这一轮没处理用户的话：「{{quote}}」',
    '用户说过的话不该凭空丢掉。先判它属于哪种情况，然后落到工具上：',
    '- 用户要的是**一件新东西** → goal_milestone(action:"add") 加一条里程碑（新增里程碑**不用等批准**，直接加进清单）',
    '- **某条验收其实已经做完了**（以前坏的，这一轮跑通了）→ goal_milestone(action:"accept") 标完成',
    '- 用户**改了口径或推翻了原计划** → goal_lifecycle(action:"amend") 修正验收；这种优先于「要新东西」——先改口径再加东西',
    '- **以上都不是**（纠正事实细节、改代码里的某个值）→ goal_note(action:"add") 记入未完结事项；只有改变了「什么算做完」才属于「改口径」',
    '★ 用户说「bug / 坏了 / 不对 / 要修 / 有问题」时，别直接当成「记进未完结事项」——先看是「要一件新东西」还是「已有条目没做完」；都不是才记队列。',
    '  理由：队列里的条目面板看不到，用户也不会再说一遍 —— 只记队列等于没记。',
    // ★★ 2026-11-29（用户原话：「不是已经把这个选哪个选项的编号的部分去掉了吗？……AI 会直接',
    //   告诉我他选了某个编号，那别的用户用我们这个插件根本就不知道这个编号是什么意思啊！',
    //   正确的应该是引导主代理表达他对用户上一句话怎么处理」）：',
    //   **编号已全部拿掉**（原来那四条是 ①②③④），改成用「哪种情况」的自然语言描述。',
    //   ★ 为什么光加反例没用（实测我被自己的反例拦下来过）：反例只说了「别写数字」，',
    //     模型照样写「我判成 ①」——因为判据本身就长成编号的样子，它顺手就引用了。',
    //     去掉编号之后没有东西可引用，模型只能复述「这是什么情况」。',
    //   ★ 要求的产出也换了：不再是「写清判成了哪一种」，而是「用一句大白话说清这句话你',
    //     按什么处理了」——用户读得懂，不需要看见这张提示也能明白。',
    '**判完之后，用一句大白话告诉用户：这句话你按什么处理了。**',
    '不要说「第几条」「第 N 项」这种带编号的话 —— 用户看不到这张提示，不知道数字指什么。',
    '写清「用户说了什么 → 你做了什么」，例如：',
    '「你让我把间距改深一点 —— 这是个数值改动，我改完代码就跑测试，不占验收条。」',
    '「你说面板卡住了 —— 这是新问题，我加了一条验收来跟它，而不是记进待办就算。」',
    '这一轮还没处理 → 自动记成未完结事项。',
].join('\n');

/**
 * 拼一条捕获提醒（**用户原话逐字带进去，一个字都不截断**）。
 *
 * @param {string} userQuote 用户原话。
 * @returns {string} 可直接注入会话的正文。
 */
export function captureNoticeText(userQuote) {
    const quote = String(userQuote ?? '');
    // ★ 用**函数**替换：用户原话里出现 `$&` / `$'` 这类替换模式时不会被当成替换语法。
    return CAPTURE_NOTICE_TEMPLATE.replace('{{quote}}', () => quote);
}

/**
 * 捕获提醒**合并**后最多列出几句原话（超出的只给一个计数，让模型去面板看）。
 *
 * ★ 为什么要这个上限：注入文本是**直接进 decision.messages** 的，那一轮要送的
 *   还包含整个会话历史 —— 历史上真机撞过 `maximum context length`（一次请求
 *   5,448,793 token）。合并后若把 N 句原话全列出来，注入会随 N 线性变长。
 *   所以：**只列前 5 句 + 「另有 N 条，见面板」**（一句都不丢 —— 用户原话
 *   仍然完整躺在台账与面板里）。
 */
export const CAPTURE_MERGE_MAX_QUOTES = 5;

/** 合并文案里给「待判原话」编号用的圈号（最多 CAPTURE_MERGE_MAX_QUOTES 个）。 */
const CAPTURE_MERGE_NUMBERS = ['①', '②', '③', '④', '⑤'];

/**
 * 拼「同一轮捕获到 N 句」的**合并**提醒（**只产出一条**注入文本）。
 *
 * ★ 为什么要合并（2026-11-26 用户口径）：同一轮捕获到几句就注入几条
 *   system message = 一句一句连着刷屏 → 模型直接当噪音，一条都不判。
 *   合并是为了**少刷屏**，不是为了**少管事**：判定口径（C1 模板那四条判据）
 *   一个字都不少 —— 它是从 `CAPTURE_NOTICE_TEMPLATE` 里**逐字**切出来的，
 *   单一真相源，改模板时合并文案跟着改，不会漂。
 *
 * ★ 口径：
 *   - 0 句 → 返回空串（**不许**注入一条空的【捕获】）；
 *   - 1 句 → **原文案一个字都不改**（单条捕获的行为完全不变）；
 *   - N 句 → 一条合并文案：头部写清「这一轮有几句」+ 逐句列原话（最多 5 句）
 *     + 「另有 N 条，见面板」+ C1 模板那四条判据。
 *
 * @param {string[]} quotes 這一轮要判的用户原话（逐字带进去，不截断）。
 * @returns {string} 可直接注入会话的正文；空串 = 这一轮不该注入。
 */
export function captureMergedNoticeText(quotes) {
    const list = (Array.isArray(quotes) ? quotes : [])
        .map((one) => String(one ?? '').trim())
        .filter((one) => one !== '');
    // ★ 0 句 → 什么都不注入（空文案进会话就是噪音）。
    if (list.length === 0) return '';
    // ★ 1 句 → 走原文案（单条捕获的文案与行为一个字都不变）。
    if (list.length === 1) return captureNoticeText(list[0]);
    // ★ N 句 → 合并成一条：头部 + 原话清单（超上限的只给计数）+ C1 模板那四条判据。
    const shown = list.slice(0, CAPTURE_MERGE_MAX_QUOTES);
    const rest = list.length - shown.length;
    const quoteLines = shown.map((quote, index) => `${CAPTURE_MERGE_NUMBERS[index]} 「${quote}」`);
    if (rest > 0) quoteLines.push(`（另有 ${rest} 条，见面板）`);
    // ★ 判定口径**逐字**取自 CAPTURE_NOTICE_TEMPLATE：
    //   第 1 行是「你这一轮没处理用户的话：「{{quote}}」」（单条时用的那句），
    //   合并时不要（会把 N 句挤成「一句」）；其余行是判据本体，一句都不许少。
    const criteriaLines = CAPTURE_NOTICE_TEMPLATE.split('\n').slice(1);
    return [
        `【捕获】这一轮有 ${list.length} 句话需要你先判一下（每句各选一条判据，一句都不许漏）：`,
        ...quoteLines,
        '（判定口径见 C1 模板：amend / accept / route / queue）',
        ...criteriaLines,
    ].join('\n');
}

/**
 * 捕获提醒的**去重指纹**（同一句原话 → 同一个指纹）。
 *
 * @param {string} userQuote 用户原话。
 * @returns {string}
 */
export function captureQuoteFingerprint(userQuote) {
    const text = String(userQuote ?? '').trim();
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i += 1) {
        hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
    }
    return `c-${hash.toString(36)}-${text.length}`;
}

/**
 * 台账里哪些 kind 算「模型动过目标契约」（= 这句话被裁决了）。
 *
 * ★ 为什么把 queue 也算进来（★★★ t173/K8：旧「goal_route 的 queue 动作」已随之删除，改成事实）：
 *   提醒里第 ④ 条 = 「记进未完结事项」；这句话若没人处理，**轮末兜底按队列落账**，
 *   落的是 kind='queue'（不是 'route'）。不认它 → 模型明明按 ④ 处理了，
 *   我们还当它没处理 → 白白自动流转一次。
 */
const CAPTURE_ADJUDICATION_KINDS = new Set(['amend', 'accept', 'route', 'queue']);

/**
 * **我们自己**写的那几条记录（兜底 / 自动流转）—— 它们不算「模型裁决过」。
 *
 * ★ 不排除它们的后果：兜底自己写的 kind='route' 会被当成「模型已经处理了」，
 *   于是提醒永远发不出去、自动流转也永远不发生（等于这个功能是死的）。
 */
const CAPTURE_OWN_REASON_PREFIXES = ['目标路由兜底', '捕获未裁决自动流转'];

/**
 * 判「这句原话有没有被裁决」—— 账本里有没有对应的 amend / accept / route 记录。
 *
 * @param {any[]} entries 账本历史（正序）。
 * @param {number} since 从哪个时刻算起（注入/捕获时刻；早于它的记录不算）。
 * @returns {boolean}
 */
export function captureAdjudicatedIn(entries, since = 0) {
    const from = Number(since ?? 0);
    return (Array.isArray(entries) ? entries : []).some((entry) => {
        const kind = String(entry?.kind ?? '');
        if (!CAPTURE_ADJUDICATION_KINDS.has(kind)) return false;
        if (Number(entry?.at ?? 0) < from) return false;
        const reason = String(entry?.reason ?? '');
        if (CAPTURE_OWN_REASON_PREFIXES.some((prefix) => reason.startsWith(prefix))) return false;
        // ★ kind='queue' 只有**模型自己路由进去的**才算裁决；
        //   目标卡那一步系统自动进队列的（新想法进队列…）不算 —— 那是系统动作。
        if (kind === 'queue' && !reason.startsWith('目标路由 ')) return false;
        return true;
    });
}

/**
 * 造一个「捕获提醒」的小仓库（**每个插件实例一份**）。
 *
 * ★ 为什么不是一个模块级 Map：模块级状态在**同一个进程**里跨会话/跨实例存活 ——
 *   DSH 重启后残留的旧捕获会在新会话的第一轮里冒出来、凭空写一笔台账。
 *   放进工厂里，插件一挂载就是干净的一份（跟 turnEndTips / pendingRoutes 同款）。
 *
 * ★★ 可选注入（去重状态**落盘**）：`loadSeen` / `saveSeen` 都可以不给 ——
 *   不给 = **纯内存行为**（与本单之前一模一样，一行都不差）。
 *   给了 = 去重状态多一份磁盘副本：插件重载 / DSH 重启后同一句不再重复提醒
 *   （30 分钟窗口内；窗口外照旧提醒 —— 永久静音等于把用户的提示通道焊死）。
 *
 * ★★ **磁盘坏了不许瘫痪捕获功能**（本单铁律）：
 *   - `loadSeen` / `saveSeen` **缺失** → 退化成纯内存去重；
 *   - `loadSeen` / `saveSeen` **抛错** → 只 warn，保留已知的内存副本，照旧提醒；
 *   - `saveSeen` 写失败 → 只 warn，**这一条捕获照样登记、照样提醒**。
 *   任何一条都不能让「捕获提醒」整个不工作。
 *
 * @param {{loadSeen?: () => Map<string, number>, saveSeen?: (seen: Map<string, number>) => unknown, logger?: any}} [options] 可选注入。
 * @returns {{register: (sessionId: string, userQuote: string) => object|null,
 *            step: (sessionId: string, entries?: any[], options?: {turnEndPending?: boolean}) => {remind: object[], flow: object[]}}}
 */
export function createCaptureReminderStore({ loadSeen, saveSeen, logger = console } = {}) {
    /** 待提醒的捕获（会话 → 捕获列表）。 */
    const reminders = new Map();
    /** 已经提醒过的原话指纹（会话 → Set）—— 同一句原话只提醒一次。 */
    const reminded = new Map();
    /**
     * ★ 落盘的去重状态（指纹 → 上次提醒时刻）。
     *   没有 loadSeen 时它永远是空 Map（= 纯内存行为）；读失败时**保留上一份已知副本**，
     *   不因为一次读失败就把「已经提醒过」的事实忘掉。
     */
    let diskSeen = new Map();

    /**
     * 读磁盘上的去重状态（**容错**：读不出来 / 抛错 → 保留已知副本，绝不崩）。
     *
     * @returns {Map<string, number>} 指纹 → 上次提醒时刻。
     */
    const loadDiskSeen = () => {
        if (typeof loadSeen !== 'function') return diskSeen;
        try {
            const loaded = loadSeen();
            if (loaded instanceof Map) {
                diskSeen = loaded;
                return diskSeen;
            }
            // 返回的不是 Map（注入方写错了）→ 当作「没读出来」，保留已知副本。
            return diskSeen;
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            logger?.warn?.(`[${name}] 捕获去重状态读不出来（按内存态处理）: ${error?.message ?? error}`);
            return diskSeen;
        }
    };

    /**
     * 写磁盘上的去重状态（**容错**：写失败只 warn，**不影响这一条登记**）。
     *
     * @param {Map<string, number>} next 新的去重状态。
     * @returns {boolean} 写成功没有。
     */
    const saveDiskSeen = (next) => {
        if (typeof saveSeen !== 'function') return false;
        try {
            const ok = saveSeen(next);
            // 返回 false = 写失败了（写函数自己已经 warn 过）→ 不更新内存副本。
            if (ok === false) return false;
            diskSeen = next;
            return true;
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
            logger?.warn?.(`[${name}] 捕获去重状态写不进去（按内存态处理）: ${error?.message ?? error}`);
            return false;
        }
    };

    /**
     * 登记一条「捕获到但模型没处理」的提醒（**同一句原话只登记一次**）。
     *
     * ★ 去重口径：**按原话指纹**（不是按次数）—— 用户把同一句话又说一遍时，
     *   第二次不再重复提醒（那正是「刷屏」的来源）。
     *
     * ★★ 判定顺序（**磁盘态是主判据**）：
     *   ① 磁盘态（loadSeen 读回来的指纹 → 上次提醒时刻）命中 → 不提醒；
     *   ② 内存态（同一个会话里同一句）命中 → 不提醒；
     *   ③ 都没命中 → 登记 + 落盘（落盘失败只 warn，登记照旧）。
     *
     * @param {string} sessionId 会话。
     * @param {string} userQuote 用户原话。
     * @returns {object|null} 登记成功返回那条捕获；重复原话返回 null。
     */
    const register = (sessionId, userQuote) => {
        const id = String(sessionId ?? '');
        const quote = String(userQuote ?? '').trim();
        if (id === '' || quote === '') return null;
        const fingerprint = captureQuoteFingerprint(quote);
        // ① 磁盘态（重启后照样算数）—— 命中就当这句话刚提醒过。
        const disk = loadDiskSeen();
        if (isRecentlySeen(disk, fingerprint)) return null;
        // ② 内存态（同一个会话里同一句只提醒一次）。
        const seen = reminded.get(id) ?? new Set();
        if (seen.has(fingerprint)) return null;
        seen.add(fingerprint);
        reminded.set(id, seen);
        // ③ 落盘（**失败只 warn，不影响这一条登记**）。
        saveDiskSeen(markSeen(disk, fingerprint));
        const item = {
            quote,
            text: captureNoticeText(quote),
            fingerprint,
            // captured → ready → reminded → resolved / flowed
            state: 'captured',
            capturedAt: Date.now(),
            injectedAt: 0,
        };
        const list = reminders.get(id) ?? [];
        list.push(item);
        reminders.set(id, list);
        return item;
    };

    /**
     * 推进这个会话的捕获提醒（**每个 pre-step 跑一次**）。
     *
     * ★ 状态机（每一步只走一格，不跳格）：
     *   captured —— 刚捕获到，还没提醒过；
     *   ready    —— 回合末提醒这一轮已经给出去了（同一件事说了两遍是噪音）→ 推迟一轮；
     *   reminded —— 四条判据已经注入过会话；
     *   resolved —— 模型裁决过了（账本里出现 amend/accept/route）；
     *   flowed   —— 提醒过了仍没裁决 → 自动流转到未完结事项。
     *
     * @param {string} sessionId 会话。
     * @param {any[]} entries 账本历史（判「有没有被裁决」用）。
     * @param {{turnEndPending?: boolean}} [options] turnEndPending = 这一轮还有回合末提醒要注入。
     * @returns {{remind: object[], flow: object[]}} remind = 这一轮该注入的提醒；flow = 该自动流转的。
     */
    const step = (sessionId, entries = [], { turnEndPending = false } = {}) => {
        const id = String(sessionId ?? '');
        const list = reminders.get(id) ?? [];
        if (list.length === 0) return { remind: [], flow: [] };
        const remind = [];
        const flow = [];
        const kept = [];
        for (const item of list) {
            if (item.state === 'resolved' || item.state === 'flowed') continue;
            // ★ 判「有没有被裁决」：提醒发出之后账本里出现过 amend/accept/route → 已裁决，一句都不说。
            const since = item.injectedAt > 0 ? item.injectedAt : item.capturedAt;
            if (captureAdjudicatedIn(entries, since)) {
                item.state = 'resolved';
                continue;
            }
            if (item.state === 'reminded') {
                // ★ 提醒过了，这一轮仍没判 → 自动流转到未完结事项（用户的原话一个字节不丢）。
                item.state = 'flowed';
                flow.push(item);
                continue;
            }
            if (item.state === 'captured' && turnEndPending) {
                // ★ 回合末提醒这一轮要注入（同一件事）→ 捕获提醒**推迟一轮**。
                item.state = 'ready';
                kept.push(item);
                continue;
            }
            // ready（回合末提醒已经给过了）或 captured（没有回合末提醒）→ 这一轮把四条判据给出去。
            item.state = 'reminded';
            item.injectedAt = Date.now();
            remind.push(item);
            kept.push(item);
        }
        if (kept.length === 0) reminders.delete(id);
        else reminders.set(id, kept);
        return { remind, flow };
    };

    return { register, step };
}

// ── 轮次控制 · 软提示的**接线层**（2026-11-26）───────────────────────────────
//
// ★ 这一层补的是什么：`src/shortfall.js` 里的判定内核（自我验收标记 / 用户驳回分级 /
//   次数计数 / 三段文案）**写了、测了 19 条，但插件里一个调用点都没有** ——
//   「连着几次没干好 → 提醒一句」这件事在真机上从来没发生过。
//   这一层把它接到 `agent/pre-step`：模型动手之前判一次，判完把提醒塞回上下文。
//
// ★ 三条铁律（缺一不可）：
//   ① **只注入、不拦**：这一层永远不碰 `tools/pre-execute`、不 cancel turn。
//      软提示的全部意义就是**不改变流程** —— 一旦开始拦，它就变成另一条路。
//   ② **同一轮最多一条**：A（模型自认）/ C（达阈值）都命中时只发一条，
//      优先级 **阈值提醒 > 自我提醒**。
//   ③ **整块 try/catch**：判错、配置读炸、去重状态写不进去 —— 任何一条都不许把这一轮搞崩。
//      漏记一次只是少提醒一句；把模型这一轮打断，代价大得多。
//
// ★★ 词表与模型的分工（**别把词表当判据** —— 2026-11-26 主代理纠正后的口径）：
//   交接文档 §2.2 逐字写的是：
//     「每次对方发话（用户说 / 主代理自己说完）→ 交给**抽取模型**判断：
//       这条算不算『交付没达到预期』」
//   而 `judgeUserReject` 是**关键词匹配**，不是语义判断 —— 用户换个说法抱怨
//   （「白做了」「跟你说的不一样」「不是我要的那个」）词表完全看不见。
//   所以分工是：
//     · **词表 = 快速路径**：命中 explicit（高置信）→ 直接记一次，省掉一次模型调用；
//       命中 vague / none → **一律入待判队列**，交给下一单接抽取模型判。
//     · **模型 = 真正的判据**：下一单把队列喂给抽取模型，判「没达到预期」才记一次。
//   ⇒ `judgeUserReject` 的结果决定「**走不走快速路径**」，**不决定「要不要判」**。

/** 软提示的默认阈值（连着几次「没干好」算到阈值）。 */
export const DEFAULT_SHORTFALL_THRESHOLD = 3;

/** 软提示去重状态的文件名（写在插件状态目录下）。 */
export const SHORTFALL_SEEN_FILE_NAME = 'shortfall-seen.json';

/**
 * 软提示去重清单的**默认保留上限**（t100）。
 *
 * ★ 为什么要有上限：这份清单以前是**整份读进来、整份写回去**，只增不减
 *   （实测本机已经到 4.6MB，每条就是一条用户原话）⇒ 长期只会一直变大。
 * ★ 超出时丢**最老的**（数组是插入顺序 ⇒ 从头部丢），**刚加入的那条永远保留**
 *   （绝不做「静默丢新条目」那种上限）。
 *
 * @type {number}
 */
export const DEFAULT_SHORTFALL_SEEN_LIMIT = 2000;

/**
 * 取这一轮**最后一条 assistant 消息**（没有就返回 null）。
 *
 * ★ 为什么只取最后一条（不扫全历史）：会话历史里**讨论这个协议本身**就会提到标记词
 *   （「你只要输出『自我验收未通过』我就记一次」），扫全量会把那些讨论当成真的自认，
 *   白记一次 —— 记一次就多一次「没干好」，提醒立刻退化成噪音。
 * ★ 为什么倒着找：模型这一轮说的话永远排在最后，倒着找第一条命中就是「最近的那次自认」。
 *
 * @param {any[]} messages pre-step 的 decision.messages。
 * @returns {any|null} 那条 assistant 消息（没有就 null）。
 */
export function lastAssistantMessageOf(messages) {
    const list = Array.isArray(messages) ? messages : [];
    for (let i = list.length - 1; i >= 0; i -= 1) {
        const message = list[i];
        if (!message || typeof message !== 'object') continue;
        const role = String(message.role ?? message.author ?? '').toLowerCase();
        // ★ 'model' 是 OpenAI 风格那套 role（部分宿主用），一并认。
        if (role === 'assistant' || role === 'model') return message;
    }
    return null;
}

/**
 * 自我验收这一侧的提醒文案（**接线层自己拼**，内核那三段文案一个字都不动）。
 *
 * ★ 为什么不在内核里加这一段：内核的文案是**协议的一部分**（标记词逐字照抄），
 *   已经测过 19 条；这一段只是「记一次了」的提醒壳，与协议无关，放在接线层最稳。
 * ★ 为什么写「提醒」而不写「拦截」：这一层是**只提醒、不拦**。文案里出现「拦截」
 *   两个字，模型会以为要停下来交作业（长篇解释、反复确认）—— 那就变成了另一种拦。
 *
 * @param {string} [detail] 模型自己给的「哪里没达预期」（判定内核抽出来的）。
 * @returns {string}
 */
export function selfAcceptReminderText(detail) {
    const reason = String(detail ?? '').trim();
    return [
        '【轮次控制 · 软提示 · 提醒】',
        `你上一轮自己输出了「${SELF_ACCEPT_FAIL_MARKER}」—— 这一条记一次了。`,
        reason === '' ? '' : `你自己给的理由：${reason}`,
        '这是提醒：这一轮照常做事，不会被停下。',
        '请回看刚才那一条具体哪里没达预期，把它改对，而不是换个说法把同样的活再干一遍。',
    ].filter((line) => line !== '').join('\n');
}

/**
 * 取软提示的阈值（**从配置读 + 默认回落**，字段不存在 / 类型不对也不许崩）。
 *
 * ★ 为什么必须回落：宿主按 schema 校验配置，字段不存在 / 类型不对 / 值非法都可能发生。
 *   照用一个非法值（比如 0）等于「一上来就达阈值」—— 软提示会变成拦人的东西，
 *   与它的定位正好相反；抛错则会让插件整个挂掉。回落 3 = 回到内核的默认口径。
 *
 * @param {any} config 插件配置（已 plainConfig 拆过）。
 * @returns {number} 生效的阈值（正整数）。
 */
export function resolveShortfallThreshold(config) {
    const raw = Number(config?.shortfall?.threshold);
    if (Number.isInteger(raw) && raw > 0) return raw;
    return DEFAULT_SHORTFALL_THRESHOLD;
}

/**
 * 读软提示的去重状态（**坏内容一律当空**，绝不抛错）。
 *
 * ★ 为什么坏内容当空而不是报错：落盘文件是**外部输入**（可能被截断、被手工改坏）。
 *   坏文件只该退化成「没去重」（多判一句），不该把插件搞崩。
 *
 * @param {string} dir 插件状态目录。
 * @returns {Set<string>} 已经判过的用户原话。
 */
export function readShortfallSeen(dir) {
    const empty = new Set();
    let raw;
    try {
        raw = fs.readFileSync(path.join(String(dir ?? ''), SHORTFALL_SEEN_FILE_NAME), 'utf8');
    } catch {
     // degrade: ★ 没写过这个文件 = 还没去重过（不是错误，别 warn）。
        // ★ 没写过这个文件 = 还没去重过（不是错误，别 warn）。
        return empty;
    }
    try {
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return empty;
        const out = new Set();
        for (const item of parsed) {
            if (typeof item === 'string' && item.trim() !== '') out.add(item.trim());
        }
        return out;
    } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        return empty;
    }
}

/**
 * 写软提示的去重状态（**写失败只返回 false**，绝不抛错）。
 *
 * ★★★ t100：**保留上限**（默认 2000 条）—— 超出时丢**最老的**（从头部丢），
 *   **刚加入的那条永远保留**（绝不做「静默丢新条目」那种上限）。
 *   ★ 为什么可以丢最老的：被丢掉的原话下次再出现时会**重新判一次**
 *     —— 代价是「可能多判一次」，不会崩、也不会永久重复刷屏。
 * ★ 写盘仍是**整份重写**（这个文件本来就小，允许）；写失败仍只返回 false、不抛。
 *
 * @param {string} dir 插件状态目录。
 * @param {Set<string>|string[]} seen 已经判过的用户原话。
 * @param {{limit?: number}} [options] limit —— 保留上限（测试可以传小值）。
 * @returns {boolean} 写成功没有。
 */
export function writeShortfallSeen(dir, seen, { limit = DEFAULT_SHORTFALL_SEEN_LIMIT } = {}) {
    try {
        const raw = seen instanceof Set ? [...seen] : (Array.isArray(seen) ? seen : []);
        const max = Number.isFinite(Number(limit)) && Number(limit) > 0
            ? Math.floor(Number(limit))
            : DEFAULT_SHORTFALL_SEEN_LIMIT;
        // ★ 超出上限 ⇒ 只留**最后 max 条**（数组是插入顺序 ⇒ 头部是最老的）。
        //   这样「刚加入的那条」（永远在末尾）一定保留。
        const items = raw.length > max ? raw.slice(raw.length - max) : raw;
        const file = path.join(String(dir ?? ''), SHORTFALL_SEEN_FILE_NAME);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(items, null, 2), 'utf8');
        return true;
    } catch {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
        return false;
    }
}

/**
 * 一条 assistant 消息的稳定标识（**同一条消息在多个模型步里算同一条**）。
 *
 * ★ 为什么必须有：pre-step **每个模型步**都跑一次，而模型上一轮说的话会一直待在
 *   上下文里 —— 不认「同一条」，一次自认会被数成好几次，第一轮就撞到阈值。
 * ★ 为什么优先用 id：宿主给的消息有稳定 id；没有 id 就退回正文哈希（同样稳定）。
 *
 * @param {any} message 那条消息。
 * @param {string} text 它的正文。
 * @returns {string}
 */
function assistantMarkOf(message, text) {
    const id = message?.id ?? message?.messageId;
    if (id !== undefined && id !== null && String(id) !== '') return `id:${String(id)}`;
    return `text:${createHash('sha256').update(text).digest('hex').slice(0, 32)}`;
}

/**
 * 软提示的**接线层**（每个插件实例一份）。
 *
 * ★ 为什么做成工厂而不是模块级状态：模块级状态在同一个进程里跨会话存活 ——
 *   DSH 重启后残留的旧计数会在新会话第一轮冒出来，凭空多记一次。
 *   （与内核 createShortfallCounter 同款口径。）
 *
 * ★ 去重（**同一句用户原话只判一次**）照 `createCaptureReminderStore` 的
 *   `loadSeen` / `saveSeen` 风格：两个都可以不给 ——
 *   不给 = 纯内存去重；给了 = 多一份磁盘副本（插件重载 / DSH 重启后同一句不再重复判）。
 *   读失败 / 写失败一律只 warn，**绝不因此让软提示整个不工作**：
 *   去重坏了最多多判一句，绝不能把这一轮搞崩。
 *
 * @param {{threshold?: number, loadSeen?: () => Set<string>|string[], saveSeen?: (seen: Set<string>) => unknown, logger?: any}} [options]
 * @returns {object} 接线句柄（形状见下面的注释）。
 */
export function createShortfallWiring({ threshold = DEFAULT_SHORTFALL_THRESHOLD, loadSeen, saveSeen, logger = console } = {}) {
    /** 每个会话一份状态（会话 → 状态）。 */
    const sessions = new Map();
    /** 生效的阈值（**可变**：面板改设置时要立刻生效，不用重启）。 */
    let currentThreshold = counterThreshold(threshold);
    /** 落盘的去重状态（已判过的用户原话）—— 没有 loadSeen 时它永远是空 Set。 */
    let diskSeen = new Set();
    /** 待模型判断的队列（下一单接抽取模型后取走）。 */
    const pending = [];
    /**
     * 待判队列的**硬上限**（条）。
     *
     * ★ 为什么必须封顶：待判队列是**纯内存**的 —— 长会话里
     *   「用户随口一句」与「模型上一轮输出」会一直堆着，不封顶就是无限增长；
     *   而且越老的条目越没有判定价值（那几轮的上下文早滚过去了）。
     */
    const pendingCap = SHORTFALL_PENDING_CAP;

    /**
     * 取（并初始化）一个会话的状态。
     *
     * @param {string} sessionId 会话 id。
     * @returns {object|null} 状态（没有会话 id 就 null）。
     */
    const stateOf = (sessionId) => {
        const id = String(sessionId ?? '').trim();
        if (id === '') return null;
        let state = sessions.get(id);
        if (!state) {
            state = {
                // ★ 用**当前**阈值建计数器（面板改设置后新建的会话立刻用新值）。
                counter: createShortfallCounter({ threshold: currentThreshold }),
                /** 已经判过的用户原话（键 = 原话 trim 串）—— 同一句只判一次。 */
                seenQuotes: new Set(diskSeen),
                /** 这一轮已经记过的用户原话（键 = 轮次标识 + 原话）—— 防同一模型步重复记。 */
                countedUserTurns: new Set(),
                /** 已经记过的 assistant 消息（键 = 消息标识）—— 同一条自认只记一次。 */
                countedAssistant: new Set(),
            };
            sessions.set(id, state);
        }
        return state;
    };

    /**
     * 读磁盘上的去重状态（**容错**：读不出来 / 抛错 → 保留已知副本，绝不崩）。
     *
     * @returns {void}
     */
    const loadDiskSeen = () => {
        if (typeof loadSeen !== 'function') return;
        try {
            const loaded = loadSeen();
            const items = loaded instanceof Set
                ? [...loaded]
                : (Array.isArray(loaded) ? loaded : []);
            const next = new Set();
            for (const item of items) {
                if (typeof item === 'string' && item.trim() !== '') next.add(item.trim());
            }
            // 读出来是空的 / 形状不对 → 保留已知副本（不因为一次读失败把「已经判过」忘掉）。
            if (next.size > 0) diskSeen = next;
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            logger?.warn?.(`[${name}] 软提示去重状态读不出来（按内存态处理）: ${error?.message ?? error}`);
        }
    };

    /**
     * 写磁盘上的去重状态（**容错**：写失败只 warn，不影响这一条登记）。
     *
     * @returns {void}
     */
    const saveDiskSeen = () => {
        if (typeof saveSeen !== 'function') return;
        const all = new Set(diskSeen);
        for (const state of sessions.values()) {
            for (const quote of state.seenQuotes) all.add(quote);
        }
        // ★★ t100：内存副本也按**同一个上限**裁（文件封顶了、内存却一直涨是假封顶）。
        //   裁法一致：只留最后 N 条（插入顺序 ⇒ 头部是最老的，刚加入的永远在末尾）。
        const ordered = [...all];
        const kept = ordered.length > DEFAULT_SHORTFALL_SEEN_LIMIT
            ? ordered.slice(ordered.length - DEFAULT_SHORTFALL_SEEN_LIMIT)
            : ordered;
        const toSave = new Set(kept);
        try {
            const ok = saveSeen(toSave);
            // 返回 false = 写失败了（写函数自己已经 warn 过）→ 不更新内存副本。
            if (ok === false) return;
            diskSeen = toSave;
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            logger?.warn?.(`[${name}] 软提示去重状态写不进去（按内存态处理）: ${error?.message ?? error}`);
        }
    };

    /**
     * 达阈值时拼出那句提醒（**内核文案**，一个字都不改）。
     *
     * @param {object} state 会话状态。
     * @returns {string} 提醒文案（没到阈值就是空串）。
     */
    const noticeOf = (state) => {
        if (!state.counter.reached()) return '';
        const text = shortfallNoticeText(state.counter.count(), state.counter.threshold);
        state.counter.reset();
        return text;
    };

    /**
     * 喂一轮（**每个 pre-step 调一次**）。
     *
     * @param {string} sessionId 会话 id。
     * @param {{messages?: any[], userQuote?: string}} input 这一轮的上下文与用户原话。
     * @returns {{inject: string, counted: number, count: number, selfHit: boolean,
     *            prescreen: string, queued: number, reason: string}}
     *   inject = 这一轮该注入的文案（没有就是空串）；counted = 这一轮记了几次；
     *   count = 当前累计；selfHit = 模型自认有没有命中；
     *   prescreen = 词表预筛的结果（'explicit'|'vague'|'none'，**不是判据**）；
     *   queued = 这一轮入待判队列的条数。
     */
    const step = (sessionId, input = {}) => {
        // ★ 入参一律按「脏输入」处理：不是对象 → 当空；messages 不是数组 → 当空数组。
        //   这一层是 fail-open 的：判错最多少提醒一句，绝不许把模型这一轮搞崩。
        const source = (input === null || typeof input !== 'object') ? {} : input;
        const messages = Array.isArray(source.messages) ? source.messages : [];
        const rawQuote = source.userQuote;
        const userQuote = rawQuote === null || rawQuote === undefined ? '' : String(rawQuote);
        const state = stateOf(sessionId);
        if (!state) {
            return { inject: '', counted: 0, count: 0, selfHit: false, prescreen: 'none', queued: 0, reason: '没有会话 id' };
        }
        const quote = userQuote.trim();
        const turnMark = userTurnMark(messages);
        let counted = 0;
        let queued = 0;
        let selfHit = false;
        let reason = '';

        // ── A. 主代理自己承认没干好 ─────────────────────────────────────────
        // ★ 为什么在这个时机判：pre-step 是「模型动手之前」那一刻，
        //   decision.messages 里已经带着模型上一轮说的话 —— 判完把提醒塞回上下文，
        //   模型**这一轮**就能看见（不用等下一圈）。
        // ★ 为什么只看**最后一条** assistant：历史里讨论这个协议本身就会提到标记词，
        //   扫全量会把讨论当成真自认，白记一次。
        const lastAssistant = lastAssistantMessageOf(messages);
        const assistantText = lastAssistant ? messageTextOf(lastAssistant) : '';
        const selfJudge = judgeSelfAcceptFail(assistantText);
        if (selfJudge.hit) {
            const mark = assistantMarkOf(lastAssistant, assistantText);
            // ★ 同一条 assistant 消息只记一次（pre-step 每个模型步都跑一次，
            //   同一句话会一直待在上下文里 —— 不认「同一条」就会把一次自认数成好几次）。
            if (!state.countedAssistant.has(mark)) {
                state.countedAssistant.add(mark);
                state.counter.hit();
                counted += 1;
                selfHit = true;
                reason = '模型自认没干好';
            }
        }

        // ── B. 用户这一轮的话（**词表只是快速路径，不是判据**）────────────────
        const userJudge = judgeUserReject(quote);
        const prescreen = userJudge.level;
        if (prescreen === 'explicit') {
            // ★ 高置信快速路径：明确否认几乎不可能是客套 → 直接记一次，
            //   省掉一次抽取模型调用。
            // ★ 同一轮同一句只记一次（pre-step 每个模型步都跑一次，用户那句话一直待在上下文里）。
            const countedKey = `${turnMark}|${quote}`;
            if (!state.countedUserTurns.has(countedKey)) {
                state.countedUserTurns.add(countedKey);
                state.counter.hit();
                counted += 1;
                reason = `用户明确驳回（${userJudge.reason}）`;
            }
        } else if (quote !== '') {
            // ★ vague / none → **一律入待判队列**，交给下一单接抽取模型判。
            //   （词表看不见「白做了」「跟你说的不一样」这类说法 —— 不能因为词表没命中就跳过。）
            // ★ 同一句用户原话只入队一次（键 = 原话 trim 串）。
            if (!state.seenQuotes.has(quote)) {
                state.seenQuotes.add(quote);
                pending.push({
                    sessionId: String(sessionId ?? ''),
                    speaker: 'user',
                    text: quote,
                    prescreen,
                    mark: turnMark,
                    at: Date.now(),
                });
                // ★ 队列封顶（超了丢最旧的）—— 不封顶就是无限增长。
                trimPending();
                queued += 1;
                saveDiskSeen();
                reason = reason === '' ? `用户话已入待判队列（词表：${prescreen}）` : reason;
            }
        }

        // ── 模型的自我验收这一侧也要入队（交接文档：「用户说 / 主代理自己说完」）──
        // ★ 但**已经自认过的那条不重复入队**：模型自己都输出标记词了，
        //   再让模型判一遍「这算不算没达到预期」是同一件事判两遍（还会重复计数）。
        if (assistantText !== '' && !selfHit) {
            const mark = assistantMarkOf(lastAssistant, assistantText);
            if (!state.countedAssistant.has(`queued:${mark}`)) {
                state.countedAssistant.add(`queued:${mark}`);
                pending.push({
                    sessionId: String(sessionId ?? ''),
                    speaker: 'assistant',
                    text: assistantText,
                    prescreen: 'none',
                    mark: turnMark,
                    at: Date.now(),
                });
                // ★ 队列封顶（超了丢最旧的）—— 不封顶就是无限增长。
                trimPending();
                queued += 1;
                reason = reason === '' ? '模型上一轮输出已入待判队列' : reason;
            }
        }

        // ── C. 达阈值 ─────────────────────────────────────────────────────
        const notice = noticeOf(state);

        // ── 同一轮最多注入一条 ─────────────────────────────────────────────
        // ★ 优先级：阈值提醒 > 自我提醒。
        //   阈值提醒排第一：它是「累计到头了」的那句总结，这一轮漏了它，前面积的那几次就白攒了。
        const inject = notice || (selfHit ? selfAcceptReminderText(selfJudge.detail) : '');
        if (inject !== '' && reason === '') reason = selfHit ? '模型自认没干好' : '达到阈值';

        return {
            inject,
            counted,
            count: state.counter.count(),
            selfHit,
            prescreen,
            queued,
            reason,
        };
    };

    /**
     * 记一次「没达到预期」（**下一单接抽取模型后调它**）。
     *
     * ★ 为什么单独暴露：真正的判据是模型；模型判「没达到预期」之后，
     *   要记一次、要判有没有到阈值 —— 这两件事都在这一层里做，
     *   下一单不许自己另数一遍（两套计数会对不上）。
     *
     * @param {string} sessionId 会话 id。
     * @param {string} [reason] 判据说明（写进日志，方便排查）。
     * @returns {{inject: string, count: number}} inject = 达阈值时该注入的提醒（没到就是空串）；
     *   count = 这一次记完之后的**累计**（达阈值提醒之后计数器已归零，但这里的 count 留着那一刻的数）。
     */
    const hit = (sessionId, reason = '') => {
        const state = stateOf(sessionId);
        if (!state) return { inject: '', count: 0 };
        const total = state.counter.hit();
        const inject = noticeOf(state);
        if (reason !== '') logger?.debug?.(`[${name}] 软提示记一次（${reason}），累计 ${total}`);
        return { inject, count: total };
    };

    /**
     * 取走待模型判断的队列（**取走 = 清空**：模型判过的就不该再判一遍）。
     *
     * ★ 这是**给下一单接抽取模型的接口**：把队列里的每一条喂给模型，
     *   判「这条算不算交付没达到预期」；判「算」的调 {@link hit} 记一次。
     *
     * @param {string} [sessionId] 只取这个会话的（不给 = 全部会话）。
     * @returns {Array<{sessionId: string, speaker: 'user'|'assistant', text: string,
     *                  prescreen: 'explicit'|'vague'|'none', mark: string, at: number}>}
     */
    const takePending = (sessionId) => {
        const id = sessionId === undefined || sessionId === null ? '' : String(sessionId).trim();
        if (id === '') return pending.splice(0, pending.length);
        const taken = pending.filter((item) => item.sessionId === id);
        for (const item of taken) {
            const index = pending.indexOf(item);
            if (index >= 0) pending.splice(index, 1);
        }
        return taken;
    };

    /**
     * 待判队列的**上限**：超了丢最旧的、留最近 N 条（记一条 debug）。
     *
     * ★ 为什么丢最旧的而不是丢最新的：越新的发言越可能还在讲这件事，
     *   越老的那条对应的上下文早就滚过去了 —— 判它也判不出名堂。
     *
     * @returns {number} 丢掉的条数（没丢就是 0）。
     */
    const trimPending = () => {
        if (pending.length <= pendingCap) return 0;
        const dropped = pending.length - pendingCap;
        pending.splice(0, dropped);
        logger?.debug?.(`[${name}] 软提示待判队列超上限（${pendingCap} 条），丢掉最旧的 ${dropped} 条`);
        return dropped;
    };

    /**
     * 取走**一批**待判项（最多 max 条）—— **剩下的留在队列里**。
     *
     * ★ 为什么要有它（而不是直接用 takePending）：
     *   takePending 是「取走即清空」；一轮只喂 10 条给模型时，
     *   用 takePending 会把多出来的**一起清掉**（那几条就永远没人判了）。
     *   takePendingBatch 只取走前 max 条，**其余留下一轮**。
     *
     * @param {string} [sessionId] 只取这个会话的（不给 = 全部会话）。
     * @param {number} [max] 这一批最多取几条（非法值回落 SHORTFALL_MODEL_BATCH）。
     * @returns {Array<object>} 取走的那一批（按入队顺序：旧的在前）。
     */
    const takePendingBatch = (sessionId, max = SHORTFALL_MODEL_BATCH) => {
        const limit = Number.isInteger(max) && max > 0 ? max : SHORTFALL_MODEL_BATCH;
        const id = sessionId === undefined || sessionId === null ? '' : String(sessionId).trim();
        const taken = [];
        for (let i = 0; i < pending.length; ) {
            if (taken.length >= limit) break;
            const item = pending[i];
            if (id === '' || item.sessionId === id) {
                taken.push(item);
                pending.splice(i, 1);
                // ★ 不 i++：splice 之后下一条已经挪到 i 上了。
                continue;
            }
            i += 1;
        }
        return taken;
    };

    /**
     * 只看队列、不取走（调试 / 面板用）。
     *
     * @param {string} [sessionId] 只看这个会话的（不给 = 全部）。
     * @returns {Array<object>}
     */
    const peekPending = (sessionId) => {
        const id = sessionId === undefined || sessionId === null ? '' : String(sessionId).trim();
        if (id === '') return [...pending];
        return pending.filter((item) => item.sessionId === id);
    };

    /**
     * 清空待判队列（模型判完之后用不上就清掉）。
     *
     * @param {string} [sessionId] 只清这个会话的（不给 = 全部）。
     * @returns {void}
     */
    const clearPending = (sessionId) => {
        const id = sessionId === undefined || sessionId === null ? '' : String(sessionId).trim();
        if (id === '') {
            pending.length = 0;
            return;
        }
        for (let i = pending.length - 1; i >= 0; i -= 1) {
            if (pending[i].sessionId === id) pending.splice(i, 1);
        }
    };

    /**
     * 这个会话当前累计了几次「没干好」。
     *
     * @param {string} sessionId 会话 id。
     * @returns {number}
     */
    const countOf = (sessionId) => sessions.get(String(sessionId ?? '').trim())?.counter.count() ?? 0;

    /**
     * 这个会话已经判过哪些用户原话（键 = 原话 trim 串）。
     *
     * @param {string} sessionId 会话 id。
     * @returns {Set<string>}
     */
    const seenQuotesOf = (sessionId) => new Set(sessions.get(String(sessionId ?? '').trim())?.seenQuotes ?? []);

    /**
     * 改生效的阈值（**面板改设置时调它** —— 不用重启就能生效）。
     *
     * ★ 已有会话的计数器也换成新阈值，但**累计次数不丢**（按原次数补回去）。
     *
     * @param {number} value 新阈值（非法值回落 3 —— 与内核同一口径）。
     * @returns {number} 生效的阈值。
     */
    const setThreshold = (value) => {
        const next = counterThreshold(value);
        if (next === currentThreshold) return currentThreshold;
        currentThreshold = next;
        for (const state of sessions.values()) {
            const previous = state.counter.count();
            const counter = createShortfallCounter({ threshold: next });
            for (let i = 0; i < previous; i += 1) counter.hit();
            state.counter = counter;
        }
        handle.threshold = next;
        logger?.info?.(`[${name}] 软提示阈值已更新（${next} 次没干好就提醒一句）`);
        return currentThreshold;
    };

    loadDiskSeen();

    const handle = {
        /** 生效的阈值（非法入参回落到 3 —— 与内核 createShortfallCounter 同款）。 */
        threshold: currentThreshold,
        step,
        hit,
        takePending,
        takePendingBatch,
        peekPending,
        clearPending,
        countOf,
        seenQuotesOf,
        /** 待判队列的硬上限（条）。 */
        pendingCap: pendingCap,
        /** 待判队列的长度（调试用）。 */
        pendingCount: () => pending.length,
        /** 改生效阈值（面板改设置时调它 —— 不用重启就生效）。 */
        setThreshold,
    };
    return handle;
}

/**
 * 接线层实际生效的阈值（非法入参回落到 3 —— 与内核 createShortfallCounter 同款）。
 *
 * @param {any} threshold 传入的阈值。
 * @returns {number}
 */
function counterThreshold(threshold = DEFAULT_SHORTFALL_THRESHOLD) {
    const raw = Number(threshold);
    return Number.isInteger(raw) && raw > 0 ? raw : DEFAULT_SHORTFALL_THRESHOLD;
}

/**
 * 当前挂载的软提示接线（**每个进程一个**）。
 *
 * ★ 为什么做成模块级：下一单要「把待判队列喂给抽取模型、判完再记一次」，
 *   那一步在别的函数里（不能是 apply() 内部的局部变量）。
 *   与本文件既有的模块级台账（USER_SPOKE_AT 等）同款口径。
 */
let currentShortfallWiring = null;

/**
 * 拿当前挂载的软提示接线（**下一单接抽取模型的入口**）。
 *
 * ★ 用法（下一单）：
 *   const wiring = shortfallWiringOf();
 *   if (!wiring) return;                                   // 插件没挂载
 *   const pending = wiring.takePending(sessionId);          // 取走待判队列
 *   ...喂给抽取模型...
 *   if (判定「没达到预期」) wiring.hit(sessionId, '模型判定');  // 记一次（达阈值时它会返回该注入的提醒）
 *
 * @returns {object|null} 接线句柄（没挂载就 null）。
 */
export function shortfallWiringOf() {
    return currentShortfallWiring;
}

/**
 * 记下当前挂载的软提示接线（apply() 里调；测试也能直接塞一个进去）。
 *
 * @param {object|null} wiring 接线句柄。
 * @returns {void}
 */
export function setShortfallWiring(wiring) {
    currentShortfallWiring = wiring ?? null;
}

/**
 * 把软提示提醒塞回 pre-step 的 decision（**独立成函数**，pre-step 里只留一行调用）。
 *
 * ★ 为什么不直接写在 pre-step 里：pre-step 那几段已经被若干条**源码级守卫**盯着
 *   （捕获提醒那一块只许有一处注入调用、只许有 turnEndTips 那一段……）。
 *   在那里再加一处注入调用会把那些守卫顶红 —— 守卫守的是「捕获提醒那一块」，
 *   软提示是**另一件事**，不该跟它挤在同一块源码里。功能代码放这里，pre-step 只调用。
 *
 * ★ 注入通道统一走 injectedSessionMessage（消息体带稳定 id；缺 id 会让整段会话被判 corrupt）。
 *
 * @param {any} decision pre-step 的 decision。
 * @param {string} sessionId 会话 id。
 * @param {object} wiring 软提示接线（createShortfallWiring 的返回值）。
 * @param {{info?: Function, debug?: Function}} [logger] 日志。
 * @param {{stateDir?: string, sessionId?: string, turn?: number, toggles?: any}} [injection] 注入上下文。
 * @returns {any} 新的 decision（没有要注入的东西就原样返回）。
 */
export function injectShortfallReminder(decision, sessionId, wiring, logger = console, injection = null) {
    if (!wiring || !decision || !Array.isArray(decision.messages)) return decision;
    const step = wiring.step(sessionId, {
        messages: decision.messages,
        // ★ 用户这一轮的原话：**与捕获提醒同一来源**（extractUserText ——
        //   宿主注入的消息不算真人原话）。
        userQuote: extractUserText(decision.messages),
    });
    if (step.inject === '') return decision;
    logger?.info?.(`[${name}] 软提示已注入：${step.reason}`);
    // ★★ t41（t19 审查 F1 / F2）：走**统一注入出口**（开关 + 审计一处收口）。
    if (injection && typeof injection === 'object') {
        return injectWithAudit(decision, {
            ...injection,
            className: 'round-control',
            text: step.inject,
            reason: '轮次控制 · 软提示（词表那一侧，事件触发）',
        }).decision;
    }
    return {
        ...decision,
        messages: [...decision.messages, injectedSessionMessage(step.inject)],
    };
}

// ── ★★ 软提示 · 抽取模型的**语义判断**（词表之上那一层） ────────────────────────
//
// ★ 为什么要这一层：词表（judgeUserReject）只是**快速预筛** —— 它能省掉一次
//   模型调用（「不对」「重做」这种明确否认几乎不可能是客套），但它**看不懂**
//   用户换种说法抱怨（「白做了」「跟你说的不一样」「这根本不是我说的那个」）。
//   交接文档 2.2 逐字要求「交给『抽取模型』判断」，用户原话是「通过语义判断」。
//   ⇒ 这一层就是那个「抽取模型」：把待判项**一次**发给模型，要一个严格 JSON 数组。
//
// ★ 三条硬口径（缺一不可）：
//   ① **只注入不拦截**：这一层只影响「记不记一次」，绝不影响这一轮能不能跑完。
//   ② **模型调不动就静默降级**：取不到 llm / 配置缺失 / 请求失败 / 返回非 JSON
//      —— 一律按「没判到」处理（false），只记一条 debug，**绝不抛到上层**。
//      一个会炸的判断器比没有判断器更危险（它让整轮直接作废）。
//   ③ **拿不准判 false**：误报一次的代价是多提醒一句（软提示只提醒、不拦）；
//      漏报一次的代价是少提醒一句。误报更便宜，所以偏向 false —— 而且 prompt
//      里也把这条写死给模型，让模型的默认口径与代码一致。
//
// ★ 为什么是**异步流水线**（这一轮发出去、下一轮开头再取回来）：
//   pre-step 是**每一轮**都跑的主路径；模型调用动辄几秒到几十秒，
//   在 pre-step 里 await = 每一轮都被拖住（用户体感是「模型每次动手前都卡一下」）。
//   ⇒ 这一轮只把队列**交给**模型（fire-and-forget），结果存内存；
//     **下一轮**开头取上一轮的结果来计数。模型调用**绝不许挡在 pre-step 的返回路径上**。

/** 待判队列的硬上限（条）：超了丢最旧的、留最近 N 条。 */
export const SHORTFALL_PENDING_CAP = 20;

/** 一次喂给抽取模型的批量上限（条）：同一轮只发一批，剩下留下一轮。 */
export const SHORTFALL_MODEL_BATCH = 10;

/**
 * 判定结果的 JSON 字段名（**常量**：prompt 里写什么、解析时就认什么 ——
 * 两处各打一遍的话，改了一处就静默失效：模型判了 true、解析读成 undefined，
 * 表现是「模型明明判了，计数就是不涨」，极难排查）。
 */
const SHORTFALL_VERDICT_KEY_INDEX = 'index';
const SHORTFALL_VERDICT_KEY_SHORTFALL = 'shortfall';
const SHORTFALL_VERDICT_KEY_WHY = 'why';

/** 判定调用的超时（毫秒）：超时按「没判到」处理。 */
const SHORTFALL_MODEL_TIMEOUT_MS = 30000;

/** 判定调用的输出上限（token）：一批 10 条的 JSON 结果，够用。 */
const SHORTFALL_MODEL_MAX_TOKENS = 1200;

/**
 * 判定用的 system prompt（**逐字写定**：判据与「拿不准判 false」都在里面）。
 *
 * ★ 为什么 prompt 里也写「拿不准时判 false」：
 *   代码侧的默认口径（解析不到 / 非 JSON → false）只兜得住「模型没给答案」，
 *   兜不住「模型给了答案但自己不确定」—— 那时要靠 prompt 把口径**对齐**，
 *   否则代码说 false、模型说 true，两边对不上，判据就没了。
 */
const SHORTFALL_JUDGE_SYSTEM_PROMPT = [
    '你是一个「交付有没有达到预期」的判定器。',
    '下面给你若干条发言（用户说的话，或主代理自己说的话），逐条判断：',
    '这条发言是否表明**上一轮交付没达到预期**（用户驳回 / 用户指出没做对 / 主代理自认没做好）。',
    '判据只有三条：① 用户明确驳回；② 用户指出哪里没做对；③ 主代理自己承认没做好。',
    '拿不准时判 false。',
    '只输出一个 JSON 数组，不要输出解释、不要用代码块。',
].join('\n');

/**
 * 拼出这一批的判定 prompt（**一次请求问完一批**，不许一条一次调用）。
 *
 * @param {Array<{speaker?: string, text?: string}>} items 待判项。
 * @returns {string}
 */
function buildShortfallJudgePrompt(items) {
    const lines = items.map((item, index) => {
        const speaker = item?.speaker === 'assistant' ? '主代理' : '用户';
        const text = String(item?.text ?? '').slice(0, 500);
        return `${index}. [${speaker}] ${text}`;
    });
    return [
        `下面 ${items.length} 条待判定的发言（每行前面的数字是它的序号）：`,
        ...lines,
        `请对每一条各输出一个 JSON 对象，字段名固定用 "${SHORTFALL_VERDICT_KEY_INDEX}"、`
            + `"${SHORTFALL_VERDICT_KEY_SHORTFALL}"、"${SHORTFALL_VERDICT_KEY_WHY}"。`,
        '输出格式（严格 JSON 数组，不要代码块、不要别的文字）：',
        `[{"${SHORTFALL_VERDICT_KEY_INDEX}":0,"${SHORTFALL_VERDICT_KEY_SHORTFALL}":true,`
            + `"${SHORTFALL_VERDICT_KEY_WHY}":"一句话说明"}]`,
        `一共 ${items.length} 条，每一条都要出现在结果里；`
            + `拿不准的那条把 "${SHORTFALL_VERDICT_KEY_SHORTFALL}" 写成 false。`,
    ].join('\n');
}

/**
 * 解析模型给的判定结果（**严格 JSON 数组**）。
 *
 * ★ 为什么要这么严：模型返回的东西只要不是「一个 JSON 数组」，就**全部当 false** ——
 *   宁可漏判（少提醒一句）也不误判（冤枉模型说它没干好）。
 *   部分解析（解析出几条用几条、其余当 false）也是可以的 —— 所以缺失的条目补成 false。
 *
 * @param {unknown} text 模型返回的原文。
 * @param {number} count 这一批有多少条。
 * @returns {Array<{index: number, shortfall: boolean, why: string}>|null} 解析失败返回 null。
 */
function parseShortfallVerdicts(text, count) {
    const raw = typeof text === 'string' ? text.trim() : '';
    if (raw === '') return null;
    const start = raw.indexOf('[');
    const end = raw.lastIndexOf(']');
    if (start < 0 || end <= start) return null;
    let parsed;
    try {
        parsed = JSON.parse(raw.slice(start, end + 1));
    } catch {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
        return null;
    }
    if (!Array.isArray(parsed)) return null;
    // ★ 先把每一条都按「没判到」铺好（缺失的条目 = 没判 = false）。
    const result = [];
    for (let index = 0; index < count; index += 1) {
        result.push({ index, shortfall: false, why: '' });
    }
    for (const entry of parsed) {
        if (!entry || typeof entry !== 'object') continue;
        const rawIndex = Number(entry[SHORTFALL_VERDICT_KEY_INDEX]);
        if (!Number.isInteger(rawIndex) || rawIndex < 0 || rawIndex >= count) continue;
        const flag = entry[SHORTFALL_VERDICT_KEY_SHORTFALL];
        // ★ 只有明确的 true 才算「没达到预期」；其余（含字符串 'false'、缺字段）一律 false。
        const shortfall = flag === true || flag === 'true';
        const why = typeof entry[SHORTFALL_VERDICT_KEY_WHY] === 'string'
            ? entry[SHORTFALL_VERDICT_KEY_WHY].trim()
            : '';
        result[rawIndex] = { index: rawIndex, shortfall, why };
    }
    return result;
}

/**
 * 批量判断「这一条发言算不算交付没达到预期」（**一次请求问完一批**）。
 *
 * ★ **绝不抛错**：取不到 llm / 配置缺失 / 请求失败 / 超时 / 返回非 JSON ——
 *   一律返回「全部 false」，只记一条 debug。
 *   这层挂在 pre-step 上，一个抛错就能把模型这一轮直接搞崩，代价远大于漏判。
 *
 * @param {{llm?: any, routeConfig?: {provider?: string, model?: string}, items?: Array<object>, logger?: any}} input
 *   routeConfig = 抽取模型那一栏（provider / model）。
 * @returns {Promise<Array<{index: number, shortfall: boolean, why: string}>>}
 */
export async function judgeShortfallBatch({ llm, routeConfig = {}, items = [], logger = console } = {}) {
    const list = Array.isArray(items) ? items : [];
    if (list.length === 0) return [];
    /** 「没判到」的默认结果（每一条都铺好，解析时按 index 覆盖）。 */
    const none = list.map((_item, index) => ({ index, shortfall: false, why: '' }));
    if (!llm || typeof llm.stream !== 'function') {
        logger?.debug?.(`[${name}] 取不到 llm 服务，软提示语义判断降级成词表模式（${list.length} 条按没判到处理）`);
        return none;
    }
    const provider = typeof routeConfig?.provider === 'string' ? routeConfig.provider.trim() : '';
    const model = typeof routeConfig?.model === 'string' ? routeConfig.model.trim() : '';
    if (provider === '' || model === '') {
        logger?.debug?.(`[${name}] 抽取模型配置缺失（provider/model 为空），软提示语义判断降级成词表模式（${list.length} 条按没判到处理）`);
        return none;
    }
    let text = '';
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), SHORTFALL_MODEL_TIMEOUT_MS) : null;
    try {
        const stream = llm.stream({
            provider,
            model,
            system: SHORTFALL_JUDGE_SYSTEM_PROMPT,
            messages: [{
                role: 'user',
                content: [{ type: 'text', text: buildShortfallJudgePrompt(list) }],
            }],
            temperature: 0,
            maxTokens: SHORTFALL_MODEL_MAX_TOKENS,
            signal: controller?.signal,
        });
        for await (const chunk of stream) {
            if (chunk && chunk.type === 'text-delta' && typeof chunk.text === 'string') {
                text += chunk.text;
                continue;
            }
            if (chunk && chunk.type === 'finish' && chunk.reason && chunk.reason.kind === 'error') {
                logger?.debug?.(`[${name}] 抽取模型返回错误，软提示语义判断按没判到处理（${list.length} 条）`);
                return none;
            }
        }
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        logger?.debug?.(`[${name}] 抽取模型调用失败，软提示语义判断按没判到处理（不影响这一轮）：${error?.message ?? error}`);
        return none;
    } finally {
        if (timer) clearTimeout(timer);
    }
    const parsed = parseShortfallVerdicts(text, list.length);
    if (parsed === null) {
        logger?.debug?.(`[${name}] 抽取模型返回的不是合法 JSON 数组，软提示语义判断按没判到处理（${list.length} 条）`);
        return none;
    }
    return parsed;
}

/**
 * 上一轮模型判定结果（会话 id → [{item, verdict}]）。
 *
 * ★ 为什么是**内存态**：这一层记的是「这一场对话里刚刚判完的事」，
 *   落盘会把上一场对话的尾巴带进下一场（用户看到「你才第一次干就说我三次没干好」）。
 */
const shortfallModelVerdicts = new Map();

/** 正在飞的判定（会话 id）：同一会话同时只允许一个在飞。 */
const shortfallModelInFlight = new Set();

/**
 * 把这一轮的待判队列**交给抽取模型**（fire-and-forget，**不 await**）。
 *
 * ★★ 为什么这里**不许 await**（这一条是硬约束，不是风格问题）：
 *   ① pre-step 是**每一轮**都跑的主路径 —— await 模型 = 每一轮都被拖住
 *      （用户体感是「模型每次动手前都卡一下」，工具链越慢越明显）；
 *   ② 挂载主链（apply 里 warmup → done 那整段）里出现 await 会让 fiber 变 inactive
 *      （test/rules.test.mjs 有文本级守卫盯着这一条），所以模型调用**只能**放运行时；
 *   ③ 所以做成**异步流水线**：这一轮把队列交出去，结果存内存，
 *      **下一轮**开头（consumeShortfallModelVerdicts）再取回来计数。
 *
 * @param {string} sessionId 会话 id。
 * @param {object} wiring 软提示接线（createShortfallWiring 的返回值）。
 * @param {{llm?: any, routeConfig?: {provider?: string, model?: string}}} [options]
 * @param {{debug?: Function, info?: Function}} [logger] 日志。
 * @returns {{started: boolean, items: number, done: Promise|null}}
 *   done = 判定完成的 promise（**只是给测试等结果用的**；真机上没人 await 它）。
 */
export function scheduleShortfallModelJudge(sessionId, wiring, { llm, routeConfig = {} } = {}, logger = console) {
    const id = String(sessionId ?? '').trim();
    if (id === '' || !wiring) return { started: false, items: 0, done: null };
    // ★ 同一个会话同时只允许一个在飞：否则会同时发好几批，白烧模型调用。
    if (shortfallModelInFlight.has(id)) return { started: false, items: 0, done: null };
    // ★★ 模型调不动（取不到 llm / 抽取模型那一栏没配）→ **连队列都不取**，
    //   静默降级成词表模式。
    //   ★ 为什么不取走：取走了就等于「这批没人判了」—— 模型调不动时把队列原样留着，
    //     等模型回来了还能补判（队列本身有 20 条上限封顶，不会无限增长）。
    //     这也是「词表没命中 ≠ 不判」这条口径的兑现：待判项不会因为一次故障消失。
    if (!llm || typeof llm.stream !== 'function') {
        logger?.debug?.(`[${name}] 取不到 llm 服务，软提示语义判断降级成词表模式（待判队列原样留着）`);
        return { started: false, items: 0, done: null };
    }
    const provider = typeof routeConfig?.provider === 'string' ? routeConfig.provider.trim() : '';
    const model = typeof routeConfig?.model === 'string' ? routeConfig.model.trim() : '';
    if (provider === '' || model === '') {
        logger?.debug?.(`[${name}] 抽取模型配置缺失（provider/model 为空），软提示语义判断降级成词表模式（待判队列原样留着）`);
        return { started: false, items: 0, done: null };
    }
    // ★ 一批最多 SHORTFALL_MODEL_BATCH 条；剩下的**留在队列里**给下一轮。
    const items = typeof wiring.takePendingBatch === 'function'
        ? wiring.takePendingBatch(id, SHORTFALL_MODEL_BATCH)
        : [];
    if (items.length === 0) return { started: false, items: 0, done: null };
    shortfallModelInFlight.add(id);
    const done = judgeShortfallBatch({ llm, routeConfig, items, logger })
        .then((verdicts) => {
            const list = Array.isArray(verdicts) ? verdicts : [];
            const merged = list.map((verdict, position) => ({
                item: items[verdict?.index ?? position] ?? items[position] ?? null,
                verdict,
            }));
            shortfallModelVerdicts.set(id, merged);
            logger?.debug?.(`[${name}] 抽取模型判完 ${merged.length} 条（会话 ${id}），结果留给下一轮消费`);
        })
        .catch((error) => {
            // ★ 绝不冒泡：判定失败只影响「这一轮没记上」，不许把模型这一轮搞崩。
            logger?.debug?.(`[${name}] 抽取模型判定异常（按没判到处理，不影响这一轮）：${error?.message ?? error}`);
        })
        .finally(() => {
            shortfallModelInFlight.delete(id);
        });
    return { started: true, items: items.length, done };
}

/**
 * 消费**上一轮**的判定结果（下一轮开头调一次）。
 *
 * ★ 为什么取走就清空：同一条发言只该判一次（判两遍 = 记两次）。
 *
 * @param {string} sessionId 会话 id。
 * @param {object} wiring 软提示接线（记一次走 wiring.hit）。
 * @param {{debug?: Function, info?: Function}} [logger] 日志。
 * @returns {{inject: string, count: number}} inject = 达阈值时该注入的提醒（没到就是空串）；
 *   count = 这一次记完之后的累计。
 */
export function consumeShortfallModelVerdicts(sessionId, wiring, logger = console) {
    const id = String(sessionId ?? '').trim();
    if (id === '') return { inject: '', count: 0 };
    const verdicts = shortfallModelVerdicts.get(id);
    shortfallModelVerdicts.delete(id);
    if (!Array.isArray(verdicts) || verdicts.length === 0) return { inject: '', count: 0 };
    let inject = '';
    let count = 0;
    for (const entry of verdicts) {
        const verdict = entry?.verdict;
        if (!verdict || verdict.shortfall !== true) continue;
        // ★ 计数与阈值判定都在 wiring.hit 里（不许另数一遍 —— 两套计数会对不上）。
        const hit = wiring?.hit?.(id, verdict.why || '模型判定没达到预期');
        if (!hit) continue;
        count = Number(hit.count ?? count);
        if (inject === '' && typeof hit.inject === 'string') inject = hit.inject;
    }
    if (inject !== '') {
        logger?.info?.(`[${name}] 软提示已注入（抽取模型判定没达到预期，累计 ${count}）`);
    }
    return { inject, count };
}

/**
 * 把「抽取模型判定没达到预期」导致的提醒塞回 pre-step 的 decision（**独立成函数**）。
 *
 * ★ 为什么要独立成函数（和 injectShortfallReminder 同款理由）：
 *   pre-step 里那一块已经被若干条**源码级守卫**盯着（捕获提醒只许有一处注入调用……），
 *   在那儿再加一处注入调用会把那些守卫顶红 —— 软提示是**另一件事**，
 *   不该跟它挤在同一块源码里。功能代码放这里，pre-step 只调用。
 *
 * ★ 注入通道统一走 injectedSessionMessage（消息体带稳定 id；缺 id 会让整段会话被判 corrupt）。
 *
 * ★★ t41（t19 审查 F1 / F2）：走**统一注入出口**（`injectWithAudit`）——
 *   ① 按类开关（class='round-control'）关掉 ⇒ **不注入**，但审计里记一行 injected=false；
 *   ② 不管注不注入，审计里都有一行（class / chars / reason / injected）。
 *   `injection` 不给（单元测试直接调本函数）⇒ 退回原来的裸注入（**不写审计**）。
 *
 * @param {any} decision pre-step 的 decision。
 * @param {string} sessionId 会话 id。
 * @param {object} wiring 软提示接线（createShortfallWiring 的返回值）。
 * @param {{info?: Function, debug?: Function}} [logger] 日志。
 * @param {{stateDir?: string, sessionId?: string, turn?: number, toggles?: any}} [injection] 注入上下文。
 * @returns {any} 新的 decision（没有要注入的东西就原样返回）。
 */
export function injectShortfallModelReminder(decision, sessionId, wiring, logger = console, injection = null) {
    if (!wiring || !decision || !Array.isArray(decision.messages)) return decision;
    const consumed = consumeShortfallModelVerdicts(sessionId, wiring, logger);
    if (consumed.inject === '') return decision;
    if (injection && typeof injection === 'object') {
        return injectWithAudit(decision, {
            ...injection,
            className: 'round-control',
            text: consumed.inject,
            reason: '轮次控制 · 软提示（抽取模型判定没达到预期，事件触发）',
        }).decision;
    }
    return {
        ...decision,
        messages: [...decision.messages, injectedSessionMessage(consumed.inject)],
    };
}

// ── 注入体量的硬预算（task-2）────────────────────────────────────────────────
//
// ★ 为什么必须有这一层（真机事故）：注入文本是**直接进 decision.messages** 的，
//   那一轮要送的还包含整个会话历史。真机上撞过
//   `maximum context length is 1048576 tokens`（那次请求 5,448,793 token）——
//   账本/简报把注入撑爆，模型请求直接被宿主拒掉，整轮作废。
//   所以注入文本**必须有一个硬上限**：不管下面拼出多少字符，
//   塞进 messages 的那一段永远 ≤ 预算。
//
// ★ 三条口径（缺一不可）：
//   ① 硬上限：结果长度**永远** ≤ budget（不是「尽量」，是保证）。
//   ② 超预算时**只保留最近 N 条**（更早的条目丢掉，不是全塞进去再截半截）。
//   ③ 超预算要**留痕**：注入文本里写明被截断 + 打一条 WARN 日志。

/** 注入文本的硬预算（字符数）。 */
export const INJECTION_BUDGET_CHARS = 6000;

/** 超预算时最多保留多少条（最近的那些）。 */
export const INJECTION_KEEP_RECENT = 12;

/**
 * 把若干条注入内容压进硬预算。
 *
 * @param {Array<string|{label?: string, text: string}>} entries 注入条目（按展示顺序）。
 * @param {{budget?: number, keepRecent?: number, logger?: {warn?: Function}, label?: string, prefix?: string}} [options]
 * @returns {{text: string, truncated: boolean, kept: number, dropped: number, originalLength: number, budget: number}}
 */
export function fitInjectionBudget(entries, {
    budget = INJECTION_BUDGET_CHARS,
    keepRecent = INJECTION_KEEP_RECENT,
    logger = null,
    label = '注入',
    prefix = '',
} = {}) {
    const limit = Number.isFinite(Number(budget)) && Number(budget) > 0
        ? Math.floor(Number(budget))
        : INJECTION_BUDGET_CHARS;
    const keep = Number.isFinite(Number(keepRecent)) && Number(keepRecent) > 0
        ? Math.floor(Number(keepRecent))
        : INJECTION_KEEP_RECENT;
    const list = (Array.isArray(entries) ? entries : [])
        .map((entry) => (typeof entry === 'string'
            ? { label: '', text: entry }
            : { label: String(entry?.label ?? ''), text: String(entry?.text ?? '') }))
        .filter((entry) => entry.text !== '');
    const originalLength = list.reduce((sum, entry) => sum + entry.text.length, 0)
        + Math.max(0, list.length - 1);
    if (list.length === 0) {
        return { text: '', truncated: false, kept: 0, dropped: 0, originalLength: 0, budget: limit };
    }
    const join = (items) => items.map((entry) => entry.text).join('\n');
    // ★ 没超预算：原文照发（一个字都不动），也不打 WARN。
    if (originalLength <= limit) {
        return {
            text: join(list),
            truncated: false,
            kept: list.length,
            dropped: 0,
            originalLength,
            budget: limit,
        };
    }
    // ★ 超预算：只保留**最近**的 N 条（从尾往前取），单条再按剩余预算硬切。
    const noticeFor = (keptCount) => `【${label}已截断】原始 ${originalLength} 字符，超过预算 ${limit} 字符；`
        + `只保留最近 ${keep} 条（实际保留 ${keptCount} 条），其余内容已省略。`;
    const bodyBudget = Math.max(0, limit - noticeFor(keep).length - 1);
    const kept = [];
    let used = 0;
    for (let i = list.length - 1; i >= 0 && kept.length < keep; i -= 1) {
        const entry = list[i];
        const sep = kept.length > 0 ? 1 : 0;
        const room = bodyBudget - used - sep;
        if (room <= 0) break;
        const text = entry.text.length > room
            ? `${entry.text.slice(0, Math.max(0, room - 1))}…`
            : entry.text;
        kept.unshift({ ...entry, text });
        used += sep + text.length;
    }
    const dropped = list.length - kept.length;
    let text = `${noticeFor(kept.length)}\n${join(kept)}`;
    if (text.length > limit) text = text.slice(0, limit);
    logger?.warn?.(`${prefix} ${label}超预算，已截断：原始 ${originalLength} 字符 > 预算 ${limit} 字符；`
        + `只保留最近 ${kept.length} 条（共 ${list.length} 条，丢掉 ${dropped} 条）`);
    return {
        text,
        truncated: true,
        kept: kept.length,
        dropped,
        originalLength,
        budget: limit,
    };
}

export const name = 'dsh-goal-contract';

/**
 * 对外提供的服务名。
 * 与插件名分开：插件名是「这一行是谁」，服务名是「别人能拿到什么」。
 */
export const SERVICE_NAME = 'goalContract';

/** 版本号。必须与 package.json 的 version 一致（测试会核对这两处不漂）。 */
export const PLUGIN_VERSION = '0.5.3';

// ── 配置声明（挂进 DSH 设置页） ─────────────────────────────────────────────
//
// ★ 机制抄的是官方插件的**同一套**：`export const Config = z.object({...})`
//   （schemastery 的对象 schema）。宿主从插件入口读这个导出，把**可写叶子**
//   （volatile）渲染进设置页；用户改完，Loader 就把新值写回插件配置。
//   出处（grep 证据，都在同一个工作区里）：
//     - 官方团队插件 src/index.ts:210
//         `export const Config = z.object({ stateDir: z.string().default('…'), … })`
//       （它的 `stateDir` 正是这样声明出来的）
//     - plugins/dsh-goal-local/lib/index.js:33
//         `export const Config = z.object({ maxIterations: z.number().default(25).volatile().description(…), … })`
//       （零依赖插件，声明方式与本文件一致）
//
// ★ 宿主怎么用它（Cordis 4 的 resolveConfig，lib/index.js:956）：
//     `runtime.Config["~standard"].validate(config)`
//   —— 也就是说 Config **必须**实现 standard-schema 的 `~standard.validate`，
//   否则宿主读配置时直接抛 TypeError，**整个插件挂不上**（工具与硬闸全没）。
//   所以内置兜底构造器也实现了 `~standard`（只是不做真正的校验）。
//
// ★ 为什么**动态加载** schemastery（而不是静态 import）：
//   本插件是零依赖的（不 import 任何 @deepseek-ai/* 包），profile 解析时
//   不会因为缺包而挂掉。静态 import 一旦解析不到，**整个插件挂不上** ——
//   目标工具与漂移守卫会全部消失（真机实测过这类症状）。
//   所以：动态 import → 取不到就找**profile 的 node_modules**（宿主把插件
//   装在那儿，schemastery 就在旁边）→ 再取不到就找正在运行的 dsh 安装目录
//   → 还取不到就用内置的等价构造器（形状一样，宿主照样能挂上）。
//
// ★ 声明的字段一共**五个**（默认值全部与现状一致，声明只是让它们**可见可改**）：
//   1. requireContract（布尔，默认 false —— t2 起无契约硬闸默认关闭）
//   2. critic.enabled（布尔，默认 false —— 默认只用代码核对，不调任何模型）
//   3. critic.provider（字符串，默认 deepseek-account）
//   4. critic.model（字符串，默认 deepseek-flash）
//   5. critic.timeoutMs（数字，默认 120000 —— 2026-12-04 用户拍板「120 秒」）
//   ★ `critic.rounds`（二审节流）**已下线**（2026-12-04「去掉冷静期」）：判定不看它，
//     留在设置页只会让人以为「改它有用」⇒ 从 schema 里删掉（老配置里的键被宿主悄悄丢掉，不报错）。

/**
 * 动态加载 schemastery（拿不到就退回到内置的等价构造器）。
 *
 * @returns {Promise<any>} 一个 schemastery 形状的构造器（`object` / `string` / …）。
 */
async function loadSchemastery() {
    try {
        const loaded = await import('@deepseek-ai/schemastery');
        const api = loaded?.default ?? loaded;
        if (api && typeof api.object === 'function') return api;
    } catch {
     // degrade: 解析不到（profile 里没装 / 不在本仓的解析路径上）→ 走下面的候选。
        // 解析不到（profile 里没装 / 不在本仓的解析路径上）→ 走下面的候选。
    }
    for (const candidate of schemasteryCandidates()) {
        try {
            const loaded = await import(candidate);
            const api = loaded?.default ?? loaded;
            if (api && typeof api.object === 'function') return api;
        } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            // 换下一个候选。
        }
    }
    return fallbackSchemastery();
}

/**
 * schemastery 的可能位置（绝对 file URL）。
 *
 * ① **profile 的 node_modules**（最靠谱：宿主把插件装在 profile 里，
 *    schemastery 就在它旁边 —— 本机实测 `~/.dsh/profiles/<profile>/node_modules/@deepseek-ai/schemastery`）；
 * ② 正在运行的 dsh 安装目录（asar / unpacked）。
 *
 * @returns {string[]}
 */
export function schemasteryCandidates() {
    const pkgRel = ['node_modules', '@deepseek-ai', 'schemastery', 'lib', 'index.mjs'];
    const asarRel = ['dsh', 'node_modules', '@deepseek-ai', 'schemastery', 'lib', 'index.mjs'];
    const out = [];
    const push = (root, parts) => {
        if (typeof root !== 'string' || root.trim() === '') return;
        const file = path.join(root, ...parts);
        try {
            out.push(new URL(`file:///${file.replace(/\\/g, '/')}`).href);
        } catch {
     // degrade: 拼不出合法 URL 就跳过这个候选。
            // 拼不出合法 URL 就跳过这个候选。
        }
    };
    // ① profile 的 node_modules。
    const env = process.env ?? {};
    push(env.DSH_PROFILE_DIR, pkgRel);
    const home = typeof env.DSH_HOME === 'string' ? env.DSH_HOME.trim() : '';
    const profile = typeof env.DSH_PROFILE === 'string' && env.DSH_PROFILE.trim() !== ''
        ? env.DSH_PROFILE.trim()
        : 'desktop';
    if (home !== '') push(path.join(home, 'profiles', profile), pkgRel);
    // ② 正在运行的 dsh 安装目录。
    try {
        if (process.resourcesPath) {
            push(path.join(process.resourcesPath, 'app.asar'), asarRel);
            push(path.join(process.resourcesPath, 'app.asar.unpacked'), asarRel);
        }
    } catch {
     // degrade: 取不到 resourcesPath 就算了（还有上一条路）。
        // 取不到 resourcesPath 就算了（还有上一条路）。
    }
    for (const arg of process.argv.slice(1)) {
        if (typeof arg !== 'string') continue;
        const index = arg.indexOf('app.asar');
        if (index < 0) continue;
        push(arg.slice(0, index + 'app.asar'.length), asarRel);
    }
    return [...new Set(out)];
}

/**
 * 内置的 schemastery 形状构造器（真包拿不到时的兜底）。
 *
 * ★ 它**不是** schemastery 本体：不校验类型，只按默认值补齐；
 *   但它实现了 standard-schema 的 `~standard.validate` ——
 *   宿主读配置时**不会抛**（抛了 = 整个插件挂不上）。
 *   代价：宿主设置页的表单渲染会退化成通用输入框（字段仍在）。
 *
 * @returns {any}
 */
export function fallbackSchemastery() {
    const node = (type) => {
        const schema = {
            type,
            defaultValue: undefined,
            // ★★ 2026-11-06 修（第三个形状 bug）：真 schemastery 把默认值 / 描述 /
            //   是否可写叶子放在 `schema.meta` 里，宿主设置页和测试都读 `meta`。
            //   兜底以前只写 `schema.defaultValue`，于是「功能能用」（apply 读 defaultValue）
            //   但 `leaf.meta?.default` 是 undefined → 设置页看不到默认值、测试全红。
            //   两个地方都写：`meta` 对齐真包，`defaultValue` 留给内部 apply 用。
            meta: {},
            min() { return schema; },
            max() { return schema; },
            step() { return schema; },
            default(value) {
                schema.defaultValue = value;
                schema.meta.default = value;
                return schema;
            },
            description(text) {
                if (typeof text === 'string') schema.meta.description = text;
                return schema;
            },
            optional() { schema.optional = true; return schema; },
            required() { schema.required = true; return schema; },
            volatile() {
                schema.volatile = true;
                schema.meta.volatile = true;
                return schema;
            },
        };
        return schema;
    };
    /**
     * 按 schema 补默认值（**类型不对就用默认值**，绝不抛 —— 旧配置不许炸）。
     *
     * @param {any} schema
     * @param {any} value
     * @returns {any}
     */
    const apply = (schema, value) => {
        if (!schema || typeof schema !== 'object') return value;
        if (schema.type === 'object') {
            const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
            const out = {};
            for (const [key, child] of Object.entries(schema.properties ?? {})) {
                const raw = source[key];
                out[key] = apply(child, raw === undefined ? child?.defaultValue : raw);
            }
            // 没声明的键**原样保留**（老配置里的其它字段不丢）。
            for (const [key, raw] of Object.entries(source)) {
                if (!(key in out)) out[key] = raw;
            }
            return out;
        }
        if (value === undefined) return schema.defaultValue;
        if (schema.type === 'boolean' && typeof value !== 'boolean') return schema.defaultValue;
        if (schema.type === 'number' && typeof value !== 'number') return schema.defaultValue;
        if (schema.type === 'string' && typeof value !== 'string') return schema.defaultValue;
        return value;
    };
    return {
        boolean: () => node('boolean'),
        string: () => node('string'),
        number: () => node('number'),
        array: () => node('array'),
        // ★★ 2026-11-06 修（第四个形状 bug，和 const / dict / meta 同类）：
        //   兜底以前是 `union: () => node('union')` —— **把传进来的候选项全丢了**。
        //   后果：设置页拿不到候选值，三选一的下拉框变成空框；而且校验也不会拒绝陌生值。
        //   （本插件用它渲染「卡住之后做什么」的 report-only / research / research-after。）
        //   现在把 variants 原样存下来，宿主/测试都能读到。
        union: (variants) => {
            const schema = node('union');
            schema.variants = Array.isArray(variants) ? variants.slice() : [];
            return schema;
        },
        // ★★ 2026-11-06 修（真机上炸过一次）：兜底构造器以前**没有 const**，
        //   而 Config 里用了 `schemastery.const('report-only')` 等 → 一旦真包加载不到、
        //   退回兜底，插件会在**加载那一刻**抛 `schemastery.const is not a function`，
        //   整行插件直接报废（验收器在 profiles/desktop 里跑时就是这么炸的）。
        //   兜底的意义是「拿不到真包也必须能装」，所以真包里用到的方法这里一个都不能少。
        const: (value) => {
            const schema = node('const');
            schema.value = value;
            schema.defaultValue = value;
            schema.meta.default = value;   // ★ 与真包一致：默认值也要进 meta
            return schema;
        },
        dict: () => node('dict'),
        record: () => node('record'),
        object: (properties) => {
            const schema = node('object');
            // ★★ 2026-11-06 修（真机上炸过一次）：兜底以前只写 `properties`，
            //   而**真 schemastery 用的字段名是 `dict`** —— 宿主读 `Config.dict` 渲染设置页，
            //   测试也断言 `Config.dict`。兜底模式下 `dict` 是 undefined →
            //   「配置项在设置页看不见」+ 相关测试全红。
            //   两个名字都写上：`dict` 对齐真包（宿主与测试读它），`properties` 留给内部 apply 用。
            schema.properties = properties ?? {};
            schema.dict = properties ?? {};
            // ★ standard-schema：宿主（resolveConfig）只认这一套。
            schema['~standard'] = {
                version: 1,
                vendor: 'dsh-goal-contract',
                validate: (input) => ({ value: apply(schema, input) }),
            };
            return schema;
        },
    };
}

/**
 * 把配置里的「易失盒子」（volatile box）拆成真值。
 *
 * ★ 为什么需要：可写叶子在宿主那边是**盒子**（`{ get() }`），不是值本身 ——
 *   直接读会拿到一个对象（永远不等于 false），「关闭某项开关」就**关不掉**。
 *   这个拆法抄的是 plugins/dsh-goal-local/lib/index.js:59 的 plainConfig。
 *
 * @param {any} value
 * @returns {any}
 */
export function plainConfig(value) {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map((item) => plainConfig(item));
    if (typeof value.get === 'function') return plainConfig(value.get());
    return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, plainConfig(item)]),
    );
}

const schemastery = await loadSchemastery();

// ── 二审配置覆盖（面板改过的模型名 / 轮数） ─────────────────────────────────
//
// ★ 为什么要有它（用户拍板的设计项①）：
//   二审设置卡片从页签最底部挪到了**顶部常驻卡片**，而且卡片里要**能改**
//   模型名与轮数。宿主配置（`Config.critic`）是组合层下发的，插件在运行期
//   改不了它 —— 所以面板改的值落在**插件自己的状态目录**里，
//   挂载时读回来盖在配置之上（不然重启就丢，用户调过的参数白调）。
//
// ★ 形状：`{ "model": "deepseek-flash", "rounds": 10 }`
//   （只存面板能改的两项；其余仍由宿主配置说了算。）

/** 二审配置覆盖文件的文件名（写在插件状态目录下）。 */
export const CRITIC_OVERRIDE_FILE_NAME = 'critic-config.json';

/**
 * 读宿主的**模型清单**（纯函数版：自己带 llm 服务，不碰宿主上下文）。
 *
 * ★ 读法照抄宿主自己的成员模型清单（自己家的代码，不发明）：
 *   listProviders() → listModels(providerId) → resolveModelInfo(providerId, modelId)
 *   —— 强度选项来自 `info.reasoning.efforts`，默认强度来自 `info.reasoning.defaultEffort`。
 * ★ `resolveModelInfo` 抛错 → **catch 成 undefined**：那个模型**仍然出现在清单里**
 *   （只是没有强度可选）—— 与宿主既有取舍一致。
 * ★ llm 服务不可用 → **抛错**（调用方负责降级成空清单 + 可读提示，**不许崩**）。
 *
 * @param {any} llm 宿主的 llm 服务面。
 * @returns {Promise<{providers: Array<{id: string, models: Array<object>}>}>}
 */
export async function readModelCatalogFrom(llm) {
    if (!llm || typeof llm.listProviders !== 'function') {
        throw new Error('宿主没有 llm 服务（读不到模型清单）');
    }
    const providers = [];
    for (const provider of llm.listProviders()) {
        const providerId = typeof provider?.id === 'string' ? provider.id : '';
        if (providerId === '') continue;
        const models = [];
        const listed = typeof llm.listModels === 'function' ? await llm.listModels(providerId) : [];
        for (const model of Array.isArray(listed) ? listed : []) {
            const modelId = typeof model?.id === 'string' ? model.id : '';
            if (modelId === '') continue;
            const info = typeof llm.resolveModelInfo === 'function'
                ? await llm.resolveModelInfo(providerId, modelId).catch(() => undefined)
                : undefined;
            const efforts = (info?.reasoning?.efforts ?? []).map((effort) => ({
                id: effort.id,
                name: effort.name ?? effort.id,
            }));
            const defaultEffort = info?.reasoning?.defaultEffort;
            models.push({
                id: modelId,
                name: model.name ?? modelId,
                efforts,
                ...(defaultEffort === undefined ? {} : { defaultEffort }),
            });
        }
        providers.push({ id: providerId, models });
    }
    return { providers };
}

/**
 * 二审配置覆盖文件的完整路径（`<stateDir>/critic-config.json`）。
 *
 * @param {string} [stateDir] 状态目录（不给或给空串 → 空串 = 没有地方放）。
 * @returns {string}
 */
export function criticOverridePath(stateDir) {
    const dir = typeof stateDir === 'string' ? stateDir.trim() : '';
    if (dir === '') return '';
    return path.join(dir, CRITIC_OVERRIDE_FILE_NAME);
}

/**
 * 「该不该弹首次引导」这条判据（**纯函数**：两个条件都满足才是 true）。
 *
 * ★ 条件①：引导还没给用户看过（`onboarding.json` 不存在 / `seen` 不为 true）。
 * ★ 条件②：抽取模型那一路**从没被用户单独配过**（`critic-config.json` 里没有 `routeExtract`）。
 *   —— 已经单独配了抽取模型 ⇒ 用户自己知道怎么用了 ⇒ 不用再弹引导。
 *
 * ★★ task-175：**读失败 / 写失败一律按「不弹」处理**。
 *   以前 `readOnboardingState` 读失败时返回的 `{seen:false}` 与「文件不存在」
 *   **分不开** ⇒ 读异常时反而**一直弹**（而且永远标不掉 —— 读都读不到）。
 *   ⇒ 现在读失败明确标 `readFailed`、写失败标 `writeFailed`，**任一为真 ⇒ 不弹**。
 *
 * @param {{seen?: boolean, routeExtractConfigured?: boolean, readFailed?: boolean, writeFailed?: boolean}} input
 * @returns {boolean}
 */
export function shouldShowOnboarding({
    seen = false,
    routeExtractConfigured = false,
    readFailed = false,
    writeFailed = false,
} = {}) {
    // ★ 异常时不要骚扰用户（读不到 / 写不进去 ⇒ 都不弹）。
    if (readFailed === true) return false;
    if (writeFailed === true) return false;
    return seen !== true && routeExtractConfigured !== true;
}

/**
 * 「抽取模型那一路**用户单独配过**没有」——读 `critic-config.json` 的**原始 JSON**，
 * 看**有没有 `routeExtract` 这个键**。
 *
 * ★ 为什么不用 `readCriticOverride` 的结果：
 *   那份是**归一化后**的（`routeExtract` 会被 `resolveRouteExtractConfig` 补上回落值），
 *   归一化之后**分不出**「用户配过」与「回落来的」。
 *   任务口径是**文件里有没有那个字段** ⇒ 这里直接读原始 JSON。
 *
 * ★ **安静地读**：读不到 / JSON 坏了 / 不是对象 ⇒ 一律当作「没配过」（false）。
 *   配置文件坏了这件事 `readCriticOverride` 在挂载时已经 warn 过了，不必再吵一遍。
 *
 * @param {string} [stateDir] 插件状态目录。
 * @returns {boolean} 文件里有 `routeExtract` 字段 ⇒ true。
 */
export function criticRouteExtractConfigured(stateDir) {
    const file = criticOverridePath(stateDir);
    if (file === '') return false;
    let text = '';
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
        return false;
    }
    let parsed = null;
    try {
        parsed = JSON.parse(text);
    } catch {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
        return false;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    return Object.prototype.hasOwnProperty.call(parsed, 'routeExtract');
}

/**
 * 二审「最近一次为什么没评审」的**全部取值**（前端读这个白名单，别自己编别的）。
 *
 * ★ `disabled`     = 二审总开关关着（config.critic.enabled=false）—— 压根没调模型。
 * ★ `unavailable`  = 宿主没有 llm 服务 / 调模型失败（主路线与兜底路线都试过）。
 * ★ `timeout`      = 单次超时到了（AbortController 掐断）。
 * ★ `invalid-output` = 模型回的不是合法 JSON。
 * ★ `null`         = 正常评审过了（不是「没评审」）。
 *
 * @type {string[]}
 */
export const CRITIC_UNREVIEWED_REASONS = ['disabled', 'unavailable', 'timeout', 'invalid-output'];

/**
 * 把二审的一次结果翻译成「为什么没评审」（**纯函数**：不改判定、不加模型调用）。
 *
 * ★ 它只**读已有的**信息（`degraded` 与 critic.js 已经写好的 `reason` 文本），
 *   **不碰** verdict 的取值、**不碰**失败降级行为、**不发**任何一次模型调用。
 *
 * @param {{enabled?: boolean, degraded?: boolean, reason?: string}} input
 *   `enabled`：二审总开关（关着 ⇒ `disabled`）。
 *   `degraded`：critic.js 的降级标记（`true` = 这次没当成一次有效评审）。
 *   `reason`：critic.js 已经写好的降级原因（中文）。
 * @returns {string|null} 四个取值之一；正常评审过就是 `null`。
 */
export function classifyCriticUnreviewedReason({ enabled = true, degraded = false, reason = '' } = {}) {
    if (enabled === false) return 'disabled';
    if (degraded !== true) return null;
    const text = String(reason ?? '');
    // ★ 模型回的不是合法 JSON（critic.js 的两句原文都带这四个字）。
    if (text.includes('不是合法 JSON')) return 'invalid-output';
    // ★ 超时：AbortController 掐断 ⇒ 错误原文里带 abort / timeout；
    //   有些 provider 直接写「超时」两个字。两种都算超时。
    const lower = text.toLowerCase();
    if (lower.includes('abort') || lower.includes('timeout') || lower.includes('timed out') || text.includes('超时')) {
        return 'timeout';
    }
    // ★ 其余（没有 llm 服务 / 模型调用失败 / 限流 …）⇒ 不可用。
    return 'unavailable';
}

/**
 * 读二审配置覆盖（**容错**：读不到 / 坏了 → 没有覆盖，按宿主配置处理）。
 *
 * ★ 兼容两种形状：
 *   - 旧的 `{model, rounds}` → 照样读得到（服务商/强度按默认）；
 *   - 新的 `{provider, model, reasoningEffort, fallback:{…}, rounds}` → 全量读。
 *   - ★★ t23：还有**第三种** —— `{routeExtract:{provider, model}}`（路由抽取那一路，
 *     **独立于**二审那组）；旧文件没有这个字段 → 读出来就没有 → 回落默认。
 *
 * @param {string} [stateDir] 状态目录。
 * @param {{logger?: any}} [options]
 * @returns {object|null} 覆盖值（没有 → null）。
 */
export function readCriticOverride(stateDir, { logger = console } = {}) {
    const file = criticOverridePath(stateDir);
    if (file === '') return null;
    let text = '';
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
        if (error?.code !== 'ENOENT') {
            logger?.warn?.(`[${name}] 二审配置覆盖读不出来（按没有覆盖处理）: ${file} — ${error?.message ?? error}`);
        }
        return null;
    }
    let parsed;
    try {
        parsed = JSON.parse(text);
    } catch {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
        logger?.warn?.(`[${name}] 二审配置覆盖 JSON 坏了（按没有覆盖处理）: ${file}`);
        return null;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const out = {};
    const text1 = (value) => (typeof value === 'string' ? value.trim() : '');
    const provider = text1(parsed.provider);
    if (provider !== '') out.provider = provider;
    const model = text1(parsed.model);
    if (model !== '') out.model = model;
    const reasoningEffort = text1(parsed.reasoningEffort);
    if (reasoningEffort !== '') out.reasoningEffort = reasoningEffort;
    // 兜底路线：三件套（缺项就是空串 = 没单独配兜底）。
    if (parsed.fallback && typeof parsed.fallback === 'object' && !Array.isArray(parsed.fallback)) {
        out.fallback = {
            provider: text1(parsed.fallback.provider),
            model: text1(parsed.fallback.model),
            reasoningEffort: text1(parsed.fallback.reasoningEffort),
        };
    }
    const rounds = Number(parsed.rounds);
    if (Number.isFinite(rounds) && Math.floor(rounds) === rounds && rounds > 0) out.rounds = rounds;
    // ★ 二审的**单次超时**（毫秒）—— 面板上那个「超时」输入框存的值（2026-12-04 加）。
    //   合法范围：正数（≤ 600000 = 10 分钟；再大没有意义 —— 单次调用挂住那么久只会把会话卡死）。
    const timeoutMs = Number(parsed.timeoutMs);
    if (Number.isFinite(timeoutMs) && timeoutMs > 0 && timeoutMs <= CRITIC_TIMEOUT_MAX_MS) {
        out.timeoutMs = timeoutMs;
    }
    // ★★★ 2026-12-08 修（用户报障「二审选了大模型复核，过一段又回退成只用代码核对」）：
    //   `enabled` 一直是**只写不读**——writeCriticOverride（:3399）会落盘，
    //   但这里从来不解出来 ⇒ 合并 criticState（:7725）时只剩宿主配置那份（默认 false）
    //   ⇒ **每次重挂载 / 宿主重启**都回落到「只用代码核对」，而盘上仍是 true。
    //   照抄同文件里做对了的 stuck 那套（见 writeStuckOverride 对应的读取，
    //   `if (typeof parsed.enabled === 'boolean') out.enabled = parsed.enabled;`）。
    //   ★ 只收 boolean：老文件 / 脏值当作「没配过」，交给 resolveCriticConfig 的默认值。
    if (typeof parsed.enabled === 'boolean') out.enabled = parsed.enabled;
    // ★★ t23：路由抽取（目标卡抽取）是**独立**的一路 —— 存在 `routeExtract` 字段里，
    //   **不覆盖**二审那组（provider / model / fallback / rounds 各是各的）。
    //   旧配置文件没有这个字段 → 读出来就是没有 → **回落二审主模型**（再回落 profile 的 card 配置、
    //   最后才回落默认常量 siliconflow / Qwen3-8B）—— 回落顺序见 resolveRouteExtractConfig。
    if (parsed.routeExtract && typeof parsed.routeExtract === 'object' && !Array.isArray(parsed.routeExtract)) {
        out.routeExtract = {
            provider: text1(parsed.routeExtract.provider),
            model: text1(parsed.routeExtract.model),
        };
        // ★★ 2026-11-26：抽取模型那一路**也要思考强度**。
        //   ★ 空串不写进这个键 —— 老配置文件读出来的形状一个字不变（老断言的 deepEqual 照样过）。
        const routeEffort = text1(parsed.routeExtract.reasoningEffort);
        if (routeEffort !== '') out.routeExtract.reasoningEffort = routeEffort;
    }
    return Object.keys(out).length > 0 ? out : null;
}

/**
 * 写二审配置覆盖（**原子写**：先写临时文件再改名 —— 免得写到一半掉电留下半个 JSON）。
 *
 * @param {string} [stateDir] 状态目录。
 * @param {{provider?: string, model?: string, reasoningEffort?: string, fallback?: {provider?: string, model?: string, reasoningEffort?: string}, rounds?: number}} patch 要覆盖的项。
 * @param {{logger?: any}} [options]
 * @returns {boolean} 是否写成功。
 */
export function writeCriticOverride(stateDir, patch, { logger = console } = {}) {
    const file = criticOverridePath(stateDir);
    if (file === '') return false;
    const payload = {};
    const text1 = (value) => (typeof value === 'string' ? value.trim() : '');
    // ★★★ 2026-12-08 修（同一次报障的第二条路）：本函数是**整份覆盖**，不是合并。
    //   旧实现只把 patch 里给的键写回 ⇒ 任何一次「不带 enabled 的保存」
    //   （比如只改模型 / 超时）都会把盘上已有的开关**整条抹掉**
    //   ⇒ 下次读盘读不到 ⇒ 回落默认 false（用户体感：改个别的参数，审法自己关了）。
    //   修法：patch 没给 boolean 时，**沿用盘上现值**（读-改-写），抹不掉。
    const existing = readCriticOverride(stateDir, { logger });
    // ★ 2026-11-07：二审总开关也要落盘，否则重启后开关状态就丢了。
    if (typeof patch?.enabled === 'boolean') payload.enabled = patch.enabled;
    else if (existing && typeof existing.enabled === 'boolean') payload.enabled = existing.enabled;
    const provider = text1(patch?.provider);
    if (provider !== '') payload.provider = provider;
    const model = text1(patch?.model);
    if (model !== '') payload.model = model;
    const reasoningEffort = text1(patch?.reasoningEffort);
    if (reasoningEffort !== '') payload.reasoningEffort = reasoningEffort;
    if (patch?.fallback && typeof patch.fallback === 'object' && !Array.isArray(patch.fallback)) {
        payload.fallback = {
            provider: text1(patch.fallback.provider),
            model: text1(patch.fallback.model),
            reasoningEffort: text1(patch.fallback.reasoningEffort),
        };
    }
    const rounds = Number(patch?.rounds);
    if (Number.isFinite(rounds) && Math.floor(rounds) === rounds && rounds > 0) payload.rounds = rounds;
    // ★ 二审的**单次超时**（毫秒）—— 面板上那个「超时」输入框（2026-12-04 加）。
    //   合法范围：正数且 ≤ CRITIC_TIMEOUT_MAX_MS（10 分钟）；不合法 ⇒ **不写这个键**（沿用现值）。
    const timeoutMs = Number(patch?.timeoutMs);
    if (Number.isFinite(timeoutMs) && timeoutMs > 0 && timeoutMs <= CRITIC_TIMEOUT_MAX_MS) {
        payload.timeoutMs = timeoutMs;
    }
    // ★★ t23：路由抽取是**独立**的一路 → 落在**自己的字段** `routeExtract` 里，
    //   二审那组（provider / model / fallback / rounds）一个字都不动。
    //   两项都空 → 不写这个字段（保持旧文件的样子，也便于回落默认）。
    if (patch?.routeExtract && typeof patch.routeExtract === 'object' && !Array.isArray(patch.routeExtract)) {
        const routeProvider = text1(patch.routeExtract.provider);
        const routeModel = text1(patch.routeExtract.model);
        if (routeProvider !== '' || routeModel !== '') {
            payload.routeExtract = { provider: routeProvider, model: routeModel };
            // ★★ 2026-11-26：思考强度（**空串 = 回到模型默认** → 这个键不写，
            //   落盘文件保持老样子，老断言的 deepEqual 照样过）。
            const routeEffort = text1(patch.routeExtract.reasoningEffort);
            if (routeEffort !== '') payload.routeExtract.reasoningEffort = routeEffort;
        }
    }
    try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const tmp = `${file}.tmp`;
        fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
        fs.renameSync(tmp, file);
        return true;
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
        logger?.warn?.(`[${name}] 二审配置覆盖写不进去（按没改处理）: ${file} — ${error?.message ?? error}`);
        return false;
    }
}

// ── 捕获提醒的去重状态（落盘） ───────────────────────────────────────────────
//
// ★ 为什么要有这一段（用户 2026-11-26 报障「【捕获】同一句话连续多轮反复出现」）：
//   `createCaptureReminderStore` 的去重状态活在一只**内存 Map**里 ——
//   插件一重载 / DSH 一重启就清空，于是同一句被当成新话再提醒一次。
//   这里把「已提醒的指纹 → 上次提醒时刻」落盘（`<stateDir>/capture-seen.json`），
//   重启后读回来：**30 分钟窗口内**同一句不再提醒；窗口外照旧提醒
//   （永久静音等于把用户的提示通道焊死）。
//
// ★ 口径**照抄二审配置覆盖那一组**（criticOverridePath / readCriticOverride /
//   writeCriticOverride）：ENOENT 静默返回空；JSON 坏了 / 非对象 / 数组 → warn 后返回空；
//   **绝不抛错**；写文件先写临时文件再改名（原子写），失败只 warn、返回 false。
//
// ★ 状态目录**走现成的 resolveStateDir**（不自己拼路径）—— 与 apply-error.log /
//   route-gate.jsonl / guard-decisions.jsonl 同一套定位。

/** 捕获提醒去重状态的落盘文件名（写在插件状态目录）。 */
export const CAPTURE_SEEN_FILE_NAME = 'capture-seen.json';

/**
 * 捕获提醒去重状态的完整路径（`<stateDir>/capture-seen.json`）。
 *
 * @param {string} [stateDir] 状态目录（不给或给空串 → 默认的插件状态目录）。
 * @returns {string}
 */
export function captureSeenPath(stateDir) {
    return path.join(resolveStateDir(stateDir), CAPTURE_SEEN_FILE_NAME);
}

/**
 * 读回捕获提醒的去重状态（**容错**：读不到 / 坏了 → 空 Map = 没去重）。
 *
 * ★ 容错口径**照抄** readCriticOverride：
 *   - 文件不存在（ENOENT）→ **静默**返回空 Map（第一次用就没有文件，不是故障）；
 *   - JSON 坏了 / 不是对象 / 是数组 → `logger.warn` 后返回空 Map；
 *   - **任何情况都不抛错** —— 落盘文件是外部输入，坏了只该退化成「多提醒一句」。
 *
 * @param {string} [stateDir] 状态目录。
 * @param {{logger?: any}} [options] 日志出口。
 * @returns {Map<string, number>} 指纹 → 上次提醒时刻（读不出来 → 空 Map）。
 */
export function readCaptureSeen(stateDir, { logger = console } = {}) {
    const file = captureSeenPath(stateDir);
    if (file === '') return new Map();
    let text = '';
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        if (error?.code !== 'ENOENT') {
            logger?.warn?.(`[${name}] 捕获去重状态读不出来（按没去重处理）: ${file} — ${error?.message ?? error}`);
        }
        return new Map();
    }
    let parsed;
    try {
        parsed = JSON.parse(text);
    } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        logger?.warn?.(`[${name}] 捕获去重状态 JSON 坏了（按没去重处理）: ${file}`);
        return new Map();
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        logger?.warn?.(`[${name}] 捕获去重状态 JSON 坏了（按没去重处理）: ${file}`);
        return new Map();
    }
    return deserializeSeen(text);
}

/**
 * 写捕获提醒的去重状态（**原子写**：先写临时文件再改名 —— 免得写到一半掉电留下半个 JSON）。
 *
 * ★ 失败只 warn、返回 false —— **绝不抛错**：落盘失败**不影响**「这一次要不要提醒」。
 *
 * @param {string} [stateDir] 状态目录。
 * @param {Map<string, number>} seen 指纹 → 上次提醒时刻。
 * @param {{logger?: any}} [options] 日志出口。
 * @returns {boolean} 是否写成功。
 */
export function writeCaptureSeen(stateDir, seen, { logger = console } = {}) {
    const file = captureSeenPath(stateDir);
    if (file === '') return false;
    let payload;
    try {
        payload = serializeSeen(seen);
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
        logger?.warn?.(`[${name}] 捕获去重状态写不进去（按没改处理）: ${file} — ${error?.message ?? error}`);
        return false;
    }
    try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const tmp = `${file}.tmp`;
        fs.writeFileSync(tmp, `${payload}\n`, 'utf8');
        fs.renameSync(tmp, file);
        return true;
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
        logger?.warn?.(`[${name}] 捕获去重状态写不进去（按没改处理）: ${file} — ${error?.message ?? error}`);
        return false;
    }
}

// ── 轮次控制（stuck）的覆盖配置 ─────────────────────────────────────────────
//
// ★ 2026-11-07 用户报障：「10的配置页没有做好啊，我在目标最终里面没有看到啊」。
//   根因：`stuck` 只在 Config schema 里声明过（宿主设置页可渲染），
//   **本插件自己的面板里一行 UI 都没有** —— grep `stuck` 在 client.js 里零结果。
//   于是「连续几轮算卡住 / 卡住后做什么」这两个参数，用户在插件里根本改不到。
//
//   这里补上和二审同一套的「面板改 → 落盘 → 立刻生效」链路。
//   刻意**不复用** critic-config.json：那个文件的写函数只认白名单字段，
//   把 stuck 塞进去会被静默丢掉（写进去了、读不回来，最难查的一类 bug）。

/** 轮次控制面板配置的落盘文件名（写在插件状态目录）。 */
export const STUCK_OVERRIDE_FILE_NAME = 'stuck-config.json';

/**
 * 轮次控制配置的文件路径。
 * @param {string} stateDir 插件状态目录。
 * @returns {string} 绝对路径（空串 = 目录没给）。
 */
function stuckOverridePath(stateDir) {
    const dir = typeof stateDir === 'string' ? stateDir.trim() : '';
    if (dir === '') return '';
    return path.join(dir, STUCK_OVERRIDE_FILE_NAME);
}

/**
 * 读回面板改过的轮次控制配置（挂载时盖在宿主配置之上）。
 * @param {string} stateDir 插件状态目录。
 * @param {{logger?: any}} [options] 日志出口。
 * @returns {{threshold?: number, action?: string}|null} 读不到 / 形状不对 → null。
 */
export function readStuckOverride(stateDir, { logger = console } = {}) {
    const file = stuckOverridePath(stateDir);
    if (file === '') return null;
    let raw;
    try {
        raw = fs.readFileSync(file, 'utf8');
    } catch {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
        return null;
    }
    let parsed;
    try {
        parsed = JSON.parse(raw);
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
        logger?.warn?.(`[${name}] 轮次控制配置读不出来（按默认值处理）: ${file} — ${error?.message ?? error}`);
        return null;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const out = {};
    if (typeof parsed.enabled === 'boolean') out.enabled = parsed.enabled;
    const threshold = Number(parsed.threshold);
    if (Number.isInteger(threshold)) out.threshold = threshold;
    if (typeof parsed.action === 'string' && parsed.action.trim() !== '') out.action = parsed.action.trim();
    // ★ 2026-11-07：同回合内判据的两个字段也要读回来，否则重启后配置丢失。
    const sameTurnMax = Number(parsed.sameTurnMax);
    if (Number.isInteger(sameTurnMax)) out.sameTurnMax = sameTurnMax;
    if (typeof parsed.sameTurnAction === 'string' && parsed.sameTurnAction.trim() !== '') {
        out.sameTurnAction = parsed.sameTurnAction.trim();
    }
    // ★★ 2026-11-26：轮次控制 · 软提示的阈值（**只提醒，不拦**）。
    //   形状与配置 schema 一致：`{shortfall:{threshold:N}}` —— 落盘也是这个形状。
    const shortfallThreshold = Number(parsed?.shortfall?.threshold);
    if (Number.isInteger(shortfallThreshold)) out.shortfall = { threshold: shortfallThreshold };
    // ★★ 2026-11-26：强制打断的三个检测器（各自独立、各自可调）—— **也要读回来**。
    //   不读 = 面板改的值在重启 / 刷新后全丢（存进去了、读不回来，最难查的一类 bug）。
    //   形状：`{interrupt:{toolFail:{enabled,max}, loop:{...}, textRepeat:{...}}}`。
    const rawInterrupt = parsed?.interrupt;
    if (rawInterrupt && typeof rawInterrupt === 'object' && !Array.isArray(rawInterrupt)) {
        const kinds = {};
        for (const kind of INTERRUPT_KINDS) {
            const one = rawInterrupt[kind];
            if (!one || typeof one !== 'object' || Array.isArray(one)) continue;
            const entry = {};
            if (typeof one.enabled === 'boolean') entry.enabled = one.enabled;
            const max = Number(one.max);
            if (Number.isInteger(max)) entry.max = max;
            if (Object.keys(entry).length > 0) kinds[kind] = entry;
        }
        if (Object.keys(kinds).length > 0) out.interrupt = kinds;
    }
    return out;
}

/**
 * 写面板改过的轮次控制配置（**先落盘、再改内存**，与二审同一口径）。
 * @param {string} stateDir 插件状态目录。
 * @param {{threshold?: number, action?: string}} patch 要写的项。
 * @param {{logger?: any}} [options] 日志出口。
 * @returns {boolean} 写成功没有。
 */
export function writeStuckOverride(stateDir, patch, { logger = console } = {}) {
    const file = stuckOverridePath(stateDir);
    if (file === '') return false;
    const payload = {};
    if (typeof patch?.enabled === 'boolean') payload.enabled = patch.enabled;
    const threshold = Number(patch?.threshold);
    if (Number.isInteger(threshold)) payload.threshold = threshold;
    const action = typeof patch?.action === 'string' ? patch.action.trim() : '';
    if (action !== '') payload.action = action;
    // ★ 2026-11-07：同回合内判据的两个字段也要落盘，否则重启后配置丢失。
    const sameTurnMax = Number(patch?.sameTurnMax);
    if (Number.isInteger(sameTurnMax)) payload.sameTurnMax = sameTurnMax;
    const sameTurnAction = typeof patch?.sameTurnAction === 'string' ? patch.sameTurnAction.trim() : '';
    if (sameTurnAction !== '') payload.sameTurnAction = sameTurnAction;
    // ★★ 2026-11-26：软提示的阈值（只提醒，不拦）→ 落盘成 `{shortfall:{threshold:N}}`。
    const shortfallThreshold = Number(patch?.shortfallThreshold);
    if (Number.isInteger(shortfallThreshold)) payload.shortfall = { threshold: shortfallThreshold };
    // ★★ 2026-11-26：强制打断的三个检测器 → 落盘成 `{interrupt:{kind:{enabled,max}}}`。
    //   不落盘就等于「保存成功、刷新后回到默认值」（本单的真病灶）。
    const rawInterrupt = patch?.interrupt;
    if (rawInterrupt && typeof rawInterrupt === 'object' && !Array.isArray(rawInterrupt)) {
        const kinds = {};
        for (const kind of INTERRUPT_KINDS) {
            const one = rawInterrupt[kind];
            if (!one || typeof one !== 'object' || Array.isArray(one)) continue;
            const entry = {};
            if (typeof one.enabled === 'boolean') entry.enabled = one.enabled;
            const max = Number(one.max);
            if (Number.isInteger(max)) entry.max = max;
            if (Object.keys(entry).length > 0) kinds[kind] = entry;
        }
        if (Object.keys(kinds).length > 0) payload.interrupt = kinds;
    }
    try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const tmp = `${file}.tmp`;
        fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
        fs.renameSync(tmp, file);
        return true;
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
        logger?.warn?.(`[${name}] 轮次控制配置写不进去（按没改处理）: ${file} — ${error?.message ?? error}`);
        return false;
    }
}

/**
 * 本插件的配置声明（宿主设置页据此渲染表单）。
 *
 * ★ 六个字段（默认值全部与现状一致 —— 声明只是让它们**可见可改**，
 *   **不改任何判定逻辑**）：
 *   - `requireContract`：无目标契约时是否硬拦改东西的动作（**默认 false = 不拦**；显式传 true 才恢复旧行为）。
 *   - `critic.enabled / provider / model / timeoutMs / rounds`：LLM 二审的开关与参数。
 *
 * @type {any}
 */
export const Config = schemastery.object({
    requireContract: schemastery.boolean()
        .default(false)
        .volatile()
        .description('目标模式：无目标契约时是否硬拦改东西的动作（默认 false = 不拦；显式传 true 恢复旧行为）'),
    nativeGoal: schemastery.boolean()
        .default(NATIVE_GOAL_DEFAULT_ENABLED)
        .volatile()
        .description('把本会话的目标同步到 DSH 原生目标：改目标时自动改原生目标，原生改了也提示不一致'),
    maxGoalRounds: schemastery.number()
        .default(DEFAULT_MAX_GOAL_ROUNDS)
        .volatile()
        .description('同步到原生目标时的最大自动续轮次数（默认 256）；填 0 表示不限制轮数；非法值（负数 / 非整数）会回落到 256 并在日志里说明'),
    critic: schemastery.object({
        enabled: schemastery.boolean()
            .default(false)
            .volatile()
            .description('审法：false=只用代码核对（默认，不调任何模型）；true=加上大模型复核（语义断言只能靠它）'),
        provider: schemastery.string()
            .default('deepseek-account')
            .volatile()
            .description('二审复核使用的 provider'),
        model: schemastery.string()
            .default('deepseek-flash')
            .volatile()
            .description('二审复核使用的模型'),
        timeoutMs: schemastery.number()
            .default(120000)
            .volatile()
            .description('二审复核的超时（毫秒）；超时按「不评审」处理。默认 120 秒（个别模型特别啰嗦，70 秒不够它思考）'),
        // ★ `rounds`（二审节流）**已从 schema 里删掉**（2026-12-04，用户拍板「去掉冷静期」）：
        //   节流去掉后这个数**不参与任何判定**，留在设置页只会让人以为「改它有用」。
        //   老配置里还有这个键 ⇒ 宿主按 schema 校验时**悄悄丢掉**它（unknown keys are stripped），
        //   不报错、不影响别的字段。面板上那个「轮数」输入框也一并删了（src/client.js）。
    }),
    // ── 自动目标卡（t84）─────────────────────────────────────────────────
    //
    // ★ 为什么必须写进 schema：宿主会拿配置**按这个 schema 校验**，
    //   schema 里没有的键会被**悄悄丢掉**（unknown keys are stripped）——
    //   不写这一段，`card.timeoutMs` 之类的设置在真机上**根本到不了插件**。
    card: schemastery.object({
        // ★★★ t202：归属判定的**档位** —— `rule`（默认，不调模型）/ `model`（对照组）。
        //   ★ 为什么必须进 schema：不进 schema 的配置项会被宿主在挂载时**丢掉**，
        //     于是「可切换」只存在于测试里，生产上永远只能跑默认值 ——
        //     那正是这个仓反复在修的「机制挂在走不到的路径上」。
        mode: schemastery.string()
            .default(CARD_ROUTE_MODE_DEFAULT)
            .description('归属判定档位：rule=规则（默认，不调模型）/ model=模型（对照组，每轮调一次）'),
        provider: schemastery.string()
            .default(CARD_DEFAULT_PROVIDER)
            .volatile()
            .description('自动目标卡（路由抽取）使用的 provider；没单独配时跟随二审主模型，建议配成小模型省成本'),
        model: schemastery.string()
            .default(CARD_DEFAULT_MODEL)
            .volatile()
            .description('自动目标卡（路由抽取）使用的模型；没单独配时跟随二审主模型，建议配成小模型省成本'),
        timeoutMs: schemastery.number()
            .default(15000)
            .volatile()
            .description('自动目标卡的超时（毫秒）；超时按「保留上一版卡片」处理（不写任何条目）'),
        maxOutputTokens: schemastery.number()
            .default(300)
            .volatile()
            .description('自动目标卡调模型的最大输出 token（模型只回 quote/hint/near/conf 四个字段）'),
    }).description('自动目标卡：模型只抽取四个字段，路由全在代码；objective 永不自动改写'),
    // ── 空转哨兵（t57）──────────────────────────────────────────────────
    //
    // ★ stop 模式**默认开启**（用户要的是「能拦住」）—— 不是照抄 unwedge 的默认关闭。
    //   关掉 = 哨兵只提示、不停止目标（检测还在，拦截没了）；只有用户本人能关。
    idle: schemastery.object({
        stop: schemastery.boolean()
            .default(true)
            .volatile()
            .description('空转哨兵的停止模式：默认开启（先提示 2 次，仍在空转才停）；关掉 = 只提示不停止'),
    }).description('空转哨兵（idle guard）：先提示后停的策略参数'),
    // ── 轮次控制（契约第⑩条）─────────────────────────────────────────────
    //
    // ★ 为什么要有：AGENTS.md 第 9 条写了「同一个问题试两轮没结果就查资料」，
    //   但那条只靠模型自觉。2026-11-06 我在第⑥条上连续试了 18 轮才去调研，
    //   期间一直在「换个参数再试一次」——正是这条要防的行为。
    //
    // ★ 设置页会按这个 schema 自动渲染控件：
    //   · threshold 的 .min(1).max(10) → 带范围的数字输入（用户拍板：最小 1、最大 10）
    //   · action 的 union([const(...)]) → **三选一下拉框**
    stuck: schemastery.object({
        threshold: schemastery.number()
            .min(1)
            .max(10)
            .default(2)
            .volatile()
            .description('同一个问题连续几轮没进展就算「卡住」（最小 1、最大 10，默认 2）'),
        action: schemastery.union([
            schemastery.const('report-only'),
            schemastery.const('research'),
            schemastery.const('research-after'),
        ])
            .default('research-after')
            .volatile()
            .description('卡住之后强制做什么：report-only=停下汇报 / research=去调研 / research-after=调研后汇报（默认）'),
    }),
    // ── 轮次控制 · 软提示（语义软提示，**只提醒不拦**）────────────────────────
    //
    // ★ 为什么要有：交接文档 §2.2 ——「连着几次没干好 → 提醒一句」是**只提醒**的一层
    //   （真拦截是另一条路：强制打断）。
    // ★ 阈值为什么放这里：用户能在设置页自己调（默认 3 次）；字段不存在时
    //   接线层回落 3（见 resolveShortfallThreshold）。
    shortfall: schemastery.object({
        threshold: schemastery.number()
            .min(1)
            .max(10)
            .default(3)
            .volatile()
            .description('连着几次「没干好」算到阈值（最小 1、最大 10，默认 3）'),
    }).description('轮次控制 · 软提示：连着几次没干好就提醒一句（只提醒，不拦）'),
});

// ── 挂载自诊断 ──────────────────────────────────────────────────────────────
//
// 为什么要自己写文件：宿主把本插件的 fiber 判成 failed 时，**不会**把原因写进
// 任何我们能读到的日志（渲染进程日志只有 web-boot，~/.dsh/logs 里没有当天的）。
// 于是「工具没注册」这件事就变成了没有根因的黑洞 —— 只能靠插件自己留证据。
//
// 规矩三条：
//   1. **只追加**：诊断文件是 append-only 的历史，不覆盖旧记录；
//   2. **写文件绝不抛**：诊断写不进去也不能把挂载搞得更糟（诊断失败只返回 false）；
//   3. **诊断不掩盖失败**：写完诊断仍然把原异常抛出去 —— 这次要的是根因，不是息事宁人。

/** 诊断日志的文件名（写在状态目录下）。 */
export const APPLY_ERROR_LOG_NAME = 'apply-error.log';

/**
 * 插件状态目录：**判定记录与诊断日志共用同一套定位**。
 *
 * 定位顺序（先到先用）：
 *   1. 调用方显式给的 `stateDir`（组合层配置）；
 *   2. 环境变量 `DSH_HOME` → `<DSH_HOME>/storages/dsh-goal-contract`；
 *   3. 已知默认 `~/.dsh/storages/dsh-goal-contract`（取不到就退回这里）。
 *
 * ★ 为什么诊断日志与判定记录必须走**同一个**目录：
 *   「插件出事了，去哪儿看证据」只能有一个答案。分成两个目录，
 *   下一次排查时又变成「查无实据」——那正是本单要修的老毛病。
 *
 * @param {string} [stateDir] 组合层给的状态目录（不给或给空串就往下找）。
 * @returns {string}
 */
export function resolveStateDir(stateDir) {
    const explicit = typeof stateDir === 'string' ? stateDir.trim() : '';
    if (explicit !== '') return explicit;
    return stateDirPath();
}

/** 状态目录名（现名：插件改名之后统一用它）。 */
export const STATE_DIR_NAME = 'dsh-goal-contract';

/**
 * 旧状态目录名（改名之前的老目录）：**只读**。
 *
 * ★ 为什么必须留着它：用户的 36 组历史账本就在
 *   `~/.dsh/storages/dsh-goal-board/ledger.json`（还有 guard-decisions.jsonl、
 *   critic-config.json、native-sync.json、plain-notes.json）。
 *   改名只是换个名字 —— 旧目录里的文件**一个都不许删、不许移、不许写**。
 *   所以这里专门留一个常量，只用来「读老数据」。
 */
export const LEGACY_STATE_DIR_NAME = 'dsh-goal-board';

/**
 * DSH home（`DSH_HOME` 或 `~/.dsh`）。
 * @returns {string}
 */
function dshHomeDir() {
    const home = typeof process.env?.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : '';
    if (home !== '') return home;
    return path.join(os.homedir(), '.dsh');
}

/**
 * 现用的状态目录：`~/.dsh/storages/dsh-goal-contract`。
 * @returns {string}
 */
export function stateDirPath() {
    return path.join(dshHomeDir(), 'storages', STATE_DIR_NAME);
}

/**
 * 旧的状态目录：`~/.dsh/storages/dsh-goal-board`（**只读**）。
 * @returns {string}
 */
export function legacyStateDirPath() {
    return path.join(dshHomeDir(), 'storages', LEGACY_STATE_DIR_NAME);
}

/**
 * 这个路径是不是一个**已存在**的目录（读得到才算）。
 * @param {string} dir
 * @returns {boolean}
 */
function isExistingDir(dir) {
    try {
        return fs.statSync(dir).isDirectory();
    } catch {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
        return false;
    }
}

/**
 * 状态目录（**读**）：显式 > 新目录 > 旧目录（只读兼容）> 新目录。
 *
 * ★ 三条分支（改名后的兼容口径）：
 *   ① 新目录存在 → 用新目录；
 *   ② 只有旧目录 → **读旧目录**（历史账本在那儿），并记一行
 *      「正在使用旧状态目录」；
 *   ③ 都不存在 → 用新目录（新建）。
 *
 * ★ 旧目录是**只读**的：新产生的记录一律落新目录，旧目录里的文件
 *   一个都不删、一个都不移（见 {@link migrateLegacyStateDir}）。
 *
 * @param {string} [stateDir] 组合层给的状态目录（不给或给空串就往下找）。
 * @param {{logger?: any}} [options]
 * @returns {string}
 */
export function resolveReadStateDir(stateDir, { logger = console } = {}) {
    const explicit = typeof stateDir === 'string' ? stateDir.trim() : '';
    if (explicit !== '') return explicit;
    const next = stateDirPath();
    if (isExistingDir(next)) return next;
    const legacy = legacyStateDirPath();
    if (isExistingDir(legacy)) {
        logger?.info?.(
            `[${name}] 正在使用旧状态目录（只读兼容）：${legacy} → 新目录：${next}`,
        );
        return legacy;
    }
    return next;
}

/**
 * 旧状态目录 → 新状态目录的**一次性复制**（只读旧、只写新）。
 *
 * ★ 为什么是「复制」而不是「接着往旧目录写」：
 *   旧目录是**只读**的 —— 用户的 36 组历史账本就在里面，一个字节都不许动；
 *   但账本又是 append-only 的，接着往旧文件写就等于「写旧目录」。
 *   复制一份到新目录之后：旧目录原样冻结（还能回溯），
 *   新记录只落新目录，36 组历史账本一条不丢（副本里全都在）。
 *
 * ★ 为什么用「临时目录 + rename」而不是直接往新目录拷：
 *   中途掉电 / 拷贝失败只会留下一个临时目录，**不会**留下半份新目录
 *   （半份目录会让下一次启动以为「已经迁过了」，那才是真的丢数据）。
 *
 * ★ 只在「新目录还不存在、旧目录还在」时做一次；之后每次启动都跳过。
 *
 * @param {{logger?: any}} [options]
 * @returns {{copied: boolean, reason: string, from: string, to: string}}
 */
export function migrateLegacyStateDir({ logger = console } = {}) {
    const legacy = legacyStateDirPath();
    const next = stateDirPath();
    const done = (copied, reason) => ({ copied, reason, from: legacy, to: next });
    if (isExistingDir(next)) return done(false, 'new-exists');
    if (!isExistingDir(legacy)) return done(false, 'no-legacy');
    const tmp = `${next}.migrating-${process.pid}`;
    try {
        fs.rmSync(tmp, { recursive: true, force: true });
        fs.cpSync(legacy, tmp, { recursive: true });
        fs.renameSync(tmp, next);
        logger?.info?.(
            `[${name}] 正在使用旧状态目录（只读兼容）：${legacy}`
            + ` → 已复制到新目录：${next}（旧目录原样保留，未写入、未删除）`,
        );
        return done(true, 'copied');
    } catch (error) {
     // degrade: 复制失败**绝不能**当成「迁完了」：清掉临时目录，老目录原样不动。
        // 复制失败**绝不能**当成「迁完了」：清掉临时目录，老目录原样不动。
        try {
            fs.rmSync(tmp, { recursive: true, force: true });
        } catch {
     // degrade: 临时目录清不掉就算了（下次启动会按 pid 换名重试）。
            // 临时目录清不掉就算了（下次启动会按 pid 换名重试）。
        }
        logger?.warn?.(
            `[${name}] 旧状态目录复制失败（继续用旧目录读，不丢数据）: ${legacy} — ${error?.message ?? error}`,
        );
        return done(false, 'copy-failed');
    }
}

/**
 * 诊断日志的默认状态目录：`~/.dsh/storages/dsh-goal-contract`。
 * @returns {string}
 */
export function defaultDiagnosticDir() {
    return resolveStateDir('');
}

/**
 * 诊断日志的完整路径。
 * @param {string} [stateDir] 状态目录（不给或给空串就用默认的）。
 * @returns {string}
 */
export function applyErrorLogPath(stateDir) {
    return path.join(resolveStateDir(stateDir), APPLY_ERROR_LOG_NAME);
}

/**
 * 路由闸诊断日志的**文件名**（状态目录里一个**一眼能认出来**的文件）。
 *
 * ★★ 2026-11-12 真机事故（用户原话：「诊断文件从未生成」）：
 *   以前 route 闸的诊断写进的是 `apply-error.log` —— 那是个**挂载失败**日志，
 *   文件名里根本没有 "route"，内容还是一段伪装成报错的堆栈 →
 *   用户在状态目录里翻不到任何 route 相关文件，只以为「从没写过」。
 *   现在 route 闸的每一次动作（arm / settle / superseded）都往**这个**文件里写一行 JSON：
 *   时间、会话、动作、理由，一行一件事，事后直接读文件就有铁证。
 *
 * @type {string}
 */
export const ROUTE_GATE_LOG_NAME = 'route-gate.jsonl';

/**
 * ★★ v5（0.5.0）/ P3-3：**注入审计日志**的文件名（<stateDir>/injections.jsonl）。
 *
 * ★ 每次判定「要不要注入」都落一行 ⇒「每回合 0 注入」是**可审计证明**的事实，
 *   不是口头保证（关掉某一类时也记一行 'injected:false'）。
 *
 * @type {string}
 */
// ★★ t41：这两个文件名**住在 state-route.js**（读与写都在那一侧 ⇒ 只有一份真相）；
//   这里只是**转出**（对外的导出名不变，别处 import 它的照旧能用）。
export {
    INJECTION_AUDIT_LOG_NAME,
    INJECTION_TOGGLE_FILE_NAME,
} from './state-route.js';

/**
 * ★★ v5（P3-3）：**会话开始状态行**的去重文件（<stateDir>/session-status-seen.json）。
 *
 * ★ 落盘去重 ⇒ **重启不重复**（同一会话只出现一次）。
 *
 * @type {string}
 */
export const SESSION_STATUS_SEEN_FILE_NAME = 'session-status-seen.json';

/**
 * 注入审计日志的完整路径。
 * @param {string} [stateDir] 状态目录（默认 ~/.dsh/storages/dsh-goal-contract'）。
 * @returns {string}
 */
export function injectionAuditLogPath(stateDir) {
    return path.join(resolveStateDir(stateDir), INJECTION_AUDIT_LOG_NAME);
}

/**
 * 往注入审计日志里追加**一行**（JSON Lines：一次判定一行）。
 *
 * ★ 写失败只返回 false（绝不抛 —— 审计写不进去不许连累这一轮）。
 *
 * @param {string} [stateDir] 状态目录。
 * @param {any} record 这一行的内容（形状由 rules.js 的 normalizeInjectionAudit 定）。
 * @returns {boolean} 这一行是否**被接受**（true = 已排队，落盘是异步的）。
 *   ★ 真写失败（磁盘满 / 权限）是**异步静默**的 —— 只会少一行审计，绝不抛。
 */
export function appendInjectionAudit(stateDir, record) {
    try {
        const file = injectionAuditLogPath(stateDir);
        const line = JSON.stringify(normalizeInjectionAudit(record));
        // ★★★ t62：改走**唯一写入口** `appendBoundedLine`（异步追加 + 单文件 10MB × 保留 3 份轮转）。
        //   以前是「同步追加」且**没有上限** —— 每轮一行，跑几天就能把磁盘写满；
        //   而且同步写盘会卡事件循环。返回 true 只表示「这一行被接受了」，落盘是异步的。
        return appendBoundedLine(file, line);
    } catch {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
        return false;
    }
}

/**
 * 写**按类开关**（写失败只 warn，不抛）。
 *
 * ★★★ t41（t19 审查 F5）：**真正的写入口在 state-route.js**（`writeInjectionTogglesFile`）
 *   —— 那是**读它的那一侧**（读与写同一个文件 ⇒ 不可能对不上）。
 *   本函数保留对外的名字，但**只做转投**（不另写一份实现 ⇒ 不留两份真相）。
 *
 * @param {string} [stateDir] 状态目录。
 * @param {Record<string, boolean>} toggles 开关表。
 * @returns {boolean} 写成功没有。
 */
export function writeInjectionToggles(stateDir, toggles) {
    return writeInjectionTogglesFile(resolveStateDir(stateDir), toggles);
}

/**
 * ★★ t41（t19 审查 F1/F2）：**注入的唯一出口** —— 每个注入点都走这里。
 *
 * 三件事在**同一处**完成，散在各处接线必然漏（t19 就是因此判「开关只接了两类、审计只接了四类」）：
 *   ① 查按类开关（`injectionToggleEnabled`）；关掉 ⇒ **不注入**。
 *   ② 不管注不注入，都在 `injections.jsonl` 落**一行**（class / chars / reason / injected）。
 *      关掉的那一行 `injected:false`、`chars:0` ⇒ 「关掉了也要看得见」（§5.5）。
 *   ③ 只有「开关开着 + 文本非空」才真把消息塞进 `decision.messages`。
 *
 * ★ 为什么收成一个函数而不是在每个注入点抄三行：
 *   「注入条数 ↔ 审计行数一一对应」要靠**结构**保证，不能靠记性。
 *   抄三行的地方，下一次改动一定会漏掉其中一行（这正是 t19 抓到的病）。
 *
 * ★ 纯副作用可控：审计写失败只影响返回的 `audited`，绝不连累这一轮。
 *
 * @param {any} decision pre-step 的 decision（形状不认识 ⇒ 原样返回）。
 * @param {{
 *   stateDir?: string,
 *   sessionId: string,
 *   turn?: number,
 *   toggles?: Record<string, boolean>|null,
 *   className: string,
 *   text: string,
 *   reason?: string,
 * }} input 这一次要注入什么、算哪一类。
 * @returns {{decision: any, injected: boolean, audited: boolean}} 新的 decision + 这次到底注入了没有。
 */
export function injectWithAudit(decision, input = {}) {
    const {
        stateDir = '',
        sessionId = '',
        turn = 0,
        toggles = null,
        className = '',
        text = '',
        reason = '',
    } = input;
    const body = String(text ?? '');
    const enabled = injectionToggleEnabled(toggles, className);
    // ★ 「开关开着 + 文本非空」才算真的注入（空串不算，否则审计会记一堆假注入）。
    const injected = enabled && body.trim() !== '';
    const audited = appendInjectionAudit(stateDir, {
        at: Date.now(),
        sessionId,
        turn,
        class: className,
        text: body,
        reason: enabled
            ? String(reason ?? '')
            : `${String(reason ?? '') === '' ? '' : `${reason}；`}该类注入被设置页开关关掉`,
        injected,
    });
    if (!injected) return { decision, injected: false, audited };
    if (!decision || typeof decision !== 'object' || !Array.isArray(decision.messages)) {
        return { decision, injected: false, audited };
    }
    // ★ 注入的消息体**统一**走 injectedSessionMessage（带稳定 id；缺 id 会让整段会话被判 corrupt）。
    //   ★ 这是全仓**唯一**一处把注入消息塞进 decision.messages 的地方（v5 之后）——
    //     别的注入点都调本函数（要开关、要审计，就必须从这里走）。
    return {
        decision: {
            ...decision,
            messages: [...decision.messages, injectedSessionMessage(body)],
        },
        injected: true,
        audited,
    };
}

/**
 * 这个会话的**状态行**注入过了没有（落盘去重 ⇒ 重启也不重复）。
 *
 * @param {string} [stateDir] 状态目录。
 * @param {string} sessionId 会话 id。
 * @returns {boolean}
 */
export function sessionStatusSeen(stateDir, sessionId) {
    const sid = String(sessionId ?? '').trim();
    if (sid === '') return false;
    try {
        const file = path.join(resolveStateDir(stateDir), SESSION_STATUS_SEEN_FILE_NAME);
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
        return parsed[sid] === true;
    } catch {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
        return false;
    }
}

/**
 * 标记「这个会话的状态行注入过了」（落盘 ⇒ 重启不重复）。
 *
 * @param {string} [stateDir] 状态目录。
 * @param {string} sessionId 会话 id。
 * @returns {boolean} 写成功没有。
 */
export function markSessionStatusSeen(stateDir, sessionId) {
    const sid = String(sessionId ?? '').trim();
    if (sid === '') return false;
    try {
        const file = path.join(resolveStateDir(stateDir), SESSION_STATUS_SEEN_FILE_NAME);
        let parsed = {};
        try {
            const loaded = JSON.parse(fs.readFileSync(file, 'utf8'));
            if (loaded && typeof loaded === 'object' && !Array.isArray(loaded)) parsed = loaded;
        } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            parsed = {};
        }
        parsed[sid] = true;
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
        return true;
    } catch {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
        return false;
    }
}

/**
 * 路由闸诊断日志的完整路径。
 * @param {string} [stateDir] 状态目录（不给或给空串就用默认的）。
 * @returns {string}
 */
export function routeGateLogPath(stateDir) {
    return path.join(resolveStateDir(stateDir), ROUTE_GATE_LOG_NAME);
}

/**
 * 把「计划 / 进度」**建议**写进人话附注文件（`<stateDir>/plain-notes.json`）。
 *
 * ★★★ 硬红线：只写附注文件 —— **不碰账本、不碰契约、不碰任何里程碑的 done 状态**。
 *   自动勾选 = 模型自证，与契约第 6 条冲突。
 * ★ 建议只是**给人看的参考**，不是审计证据 → 所以复用已有的附注存储
 *   （不新增账本 kind、不改工具 schema —— 那会把关联面从 13 处扩到 26 处）。
 * ★ 写不进去只降级（返回 false + 一行 warn），绝不抛错。
 *
 * @param {string} stateDir 插件状态目录。
 * @param {string} goalId 目标（会话）id。
 * @param {{plan?: string, progress?: string}} hint 抽取结果。
 * @param {{logger?: any}} [options]
 * @returns {boolean} 写成功与否。
 */
export function writePlanHintNote(stateDir, goalId, hint, { logger = console } = {}) {
    const dir = typeof stateDir === 'string' ? stateDir.trim() : '';
    const id = typeof goalId === 'string' ? goalId.trim() : '';
    if (dir === '' || id === '') return false;
    const file = plainNotesPath(dir);
    if (file === '') return false;
    const plan = String(hint?.plan ?? '').trim();
    const progress = String(hint?.progress ?? '').trim();
    if (plan === '' && progress === '') return false;
    const body = [
        plan === '' ? '' : `计划：${plan}`,
        progress === '' ? '' : `进度：${progress}`,
    ].filter((one) => one !== '').join(' ｜ ');
    try {
        const notes = { ...readPlainNotes(file, { logger }) };
        notes[`${PLAN_HINT_NOTE_PREFIX}${id}`] = `（模型自述，未经确认）${body}`;
        fs.writeFileSync(file, `${JSON.stringify(notes, null, 2)}\n`, 'utf8');
        return true;
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
        logger?.warn?.(
            `[dsh-goal-contract] 计划建议写不进附注文件（按没有建议处理）: ${file} — ${error?.message ?? error}`,
        );
        return false;
    }
}

/**
 * 把一次**方案漂移提示**写进人话附注文件（`<stateDir>/plain-notes.json`）。
 *
 * ★★★ 硬红线（施工总纲 §2.5）：漂移**只是提示** ——
 *   **不阻断**（这一轮照常结束）、**不记欠账**、**不算验收失败**、**不碰任何里程碑状态**。
 *   ★ 也不进账本（不新增 kind）—— 与「计划 / 进度」建议同一条路：只进附注文件。
 *
 * ★ 去重口径：**同一会话同一工作项只提一次** ——
 *   键 `plan-drift:<goalId>:<workItemId|标题>` 已经存在 ⇒ 这一次直接跳过（不重写、不刷屏）。
 *   ★ 去重状态**落盘**（附注文件里）⇒ 重启之后也不会再提同一件事。
 *
 * ★ 写不进去只降级（返回 false + 一行 warn），绝不抛错。
 *
 * @param {string} stateDir 插件状态目录。
 * @param {string} goalId 目标（会话）id。
 * @param {string} drift 漂移的工作项标题（**必须**已经是方案里的那一条）。
 * @param {{workItemId?: string, logger?: any}} [options]
 * @returns {boolean} 这次是不是**新写**了一条提示（false = 已提过 / 没漂移 / 写不进）。
 */
export function writePlanDriftNote(stateDir, goalId, drift, { workItemId = '', logger = console } = {}) {
    const dir = typeof stateDir === 'string' ? stateDir.trim() : '';
    const id = typeof goalId === 'string' ? goalId.trim() : '';
    if (dir === '' || id === '') return false;
    const title = String(drift ?? '').trim();
    if (title === '') return false;
    const file = plainNotesPath(dir);
    if (file === '') return false;
    const itemKey = String(workItemId ?? '').trim() || title;
    const key = `${PLAN_HINT_DRIFT_NOTE_PREFIX}${id}:${itemKey}`;
    try {
        const notes = { ...readPlainNotes(file, { logger }) };
        // ★ 同一会话同一工作项**只提一次** —— 已经有这条了 ⇒ 这一次什么都不做。
        if (typeof notes[key] === 'string' && notes[key].trim() !== '') return false;
        const body = `这一轮做的事对不上方案里的「${title}」（可能做偏了，也可能该改方案）`;
        const text = body.length > PLAN_HINT_DRIFT_MAX
            ? `${body.slice(0, PLAN_HINT_DRIFT_MAX - 1)}…`
            : body;
        notes[key] = `（方案漂移提示 · 不阻断）${text}`;
        fs.writeFileSync(file, `${JSON.stringify(notes, null, 2)}\n`, 'utf8');
        return true;
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
        logger?.warn?.(
            `[dsh-goal-contract] 方案漂移提示写不进附注文件（按没有提示处理）: ${file} — ${error?.message ?? error}`,
        );
        return false;
    }
}

// ═══════════════════════════════════════════════════════════════════════════
// ★★ t79：诊断 / 审计落盘的**唯一入口**（异步 + 有上限 + 写失败静默）
//
// ★ 为什么改（真机读数）：这一类落盘以前全是「同步追加」——
//   **没有上限**（apply-error.log 14MB、idle-audit.jsonl 13MB、ackgate-samples.jsonl…）
//   而且**同步写盘**（卡事件循环）。现在统一走 state-route.js 的 `appendBoundedLine`：
//   异步追加 + 单文件 10MB + 保留 3 份轮转 + 写失败静默。
//   ★ 一处口径只有一种写法：**全仓追加型日志的写入口只有那一个** ——
//     `src/state-route.js` 的 `appendBoundedLine`（异步追加 + 单文件 10MB × 保留 3 份轮转 + 写失败静默）。
//     ★★ 但**调用方式**分两种，别顺手改成静态 import：
//       ① 本文件（src/index.js）是**静态** import —— 它不成环；
//       ② `src/idle-guard.js` / `src/detect-runtime.js` / `src/message-state.js` 走的是
//          **动态** import（`await import('./state-route.js')`）——
//          `state-route.js → detect-runtime.js → message-state.js` **会成环**，
//          静态 import 会让模块加载当场 TDZ 崩（插件起不来）。
//          ⇒ 那三个文件里的动态 import **不许改成静态**。
//     ★★ 「被接受」≠「已落盘」：`appendBoundedLine` 只承诺「这一行被接受」。
//        目录建不出来这类**同步**失败要调用方自己预检（mkdir 失败 ⇒ 自己降级 + warn）。
//
// ★ 「还没落盘的那几行」记在内存里（pendingDiagnosticLines）：
//   落盘是异步的 ⇒「写完马上读」会读到 0 条。读的人（readGuardDecisions）
//   把这几行补上 ⇒ 读到的仍是**刚刚写的那一条**，不是 0 条。
// ═══════════════════════════════════════════════════════════════════════════

/**
 * 追加一行到诊断 / 审计文件（**异步、有上限、写失败静默**）。
 *
 * ★ 返回 `true` 只表示「这一行**被接受**了」，不表示已经落盘（落盘是异步的）。
 *   要确认落盘用 `flushBoundedAppends()`（测试、进程收尾用）。
 * ★★★ t198：「还没落盘的那几行」由**唯一写入口**自己记（src/state-route.js 的
 *   appendBoundedLine）—— 读侧统一走 `readDiagnosticFileSync`（同一份真相，
 *   这里不再记第二遍；两处各记一份就会出现「读侧以为在、其实不在」）。
 *
 * @param {string} file 目标文件。
 * @param {string} line 要追加的一行（**不含**换行；函数自己补）。
 * @returns {boolean} 是否被接受。
 */
function appendDiagnosticLine(file, line) {
    const target = typeof file === 'string' ? file.trim() : '';
    if (target === '') return false;
    const text = typeof line === 'string' ? line : String(line ?? '');
    if (text === '') return false;
    return appendBoundedLine(target, text);
}

/**
 * 写一条 route 闸的**判定留痕**（JSONL，一行一条）。
 *
 * ★★★ t79/t88：返回 `true` 只表示「这一行**被接受**」（已排队，落盘是异步的）；
 *   真写失败（磁盘满 / 权限）是**异步静默**的 —— 只会少一条留痕，绝不抛、绝不影响闸。
 *   唯一会返回 `false` 的是「状态目录建不出来」（那时连排队都做不到）。
 *
 * @param {string} stateDir 状态目录。
 * @param {object} record 这一条留痕（JSONL 一行）。
 * @returns {boolean} 这一行是否被接受。
 */
export function writeRouteGateLog(stateDir, record = {}) {
    try {
        const file = routeGateLogPath(stateDir);
        // ★ 目录建不出来 ⇒ 老口径就是「写不进去」（返回 false + 下面那行 warn）。
        fs.mkdirSync(path.dirname(file), { recursive: true });
        // ★★ t79：改走唯一写入口（异步 + 10MB 封顶 + 轮转），不再同步无限追加。
        return appendDiagnosticLine(file, JSON.stringify(record));
    } catch {
     // degrade: 取证失败绝不影响闸的判定。
        // 取证失败绝不影响闸的判定。
        return false;
    }
}

/**
 * 把一次挂载失败写进诊断日志（**追加**写）。
 *
 * 每条形如：
 *
 *     [2026-11-04T09:40:00.000Z] stage=register-tools
 *     Error: 某某错误
 *         at ...（完整堆栈）
 *
 * @param {string} [stateDir] 状态目录（默认 `~/.dsh/storages/dsh-goal-contract`）。
 * @param {{stage?: string, error?: any}} [info] 失败发生在哪一步 + 真实异常。
 * @returns {boolean} 这一行是否**被接受**（true = 已排队，落盘是异步的）。
 *   ★ 真写失败（磁盘满 / 权限）是**异步静默**的 —— 只会少一条诊断，绝不抛；
 *   唯一返回 `false` 的是「状态目录建不出来」（连排队都做不到）。
 */
export function writeApplyDiagnostic(stateDir, { stage = 'unknown', error = null, note = '' } = {}) {
    try {
        const file = applyErrorLogPath(stateDir);
        // ★ 2026-12-12：**面包屑不是错误**。诊断类记录传 note ⇒ 写 `Note:` 行，
        //   不再伪造 `Error:`（以前 27 条日志里 4 条是这种假错误，会把真错误淹掉）。
        if (String(note ?? '') !== '') {
            const noteText = String(note).replace(/[\r\n]+/g, ' ').trim();
            return appendDiagnosticLine(file, `[${new Date().toISOString()}] stage=${String(stage ?? 'unknown')}\nNote: ${noteText}\n`);
        }
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const stageText = String(stage ?? 'unknown').replace(/[\r\n]+/g, ' ').trim() || 'unknown';
        const message = String(error?.message ?? error ?? '未知错误');
        const rawStack = typeof error?.stack === 'string' && error.stack.trim() !== ''
            ? error.stack
            : '';
        // 正常 Error 的 stack 第一行就是「Error: <message>」；对不上就自己补一行，
        // 保证日志里**一定**能读到这句话（stack 格式不保证时就只剩 message）。
        const head = rawStack !== '' && rawStack.split('\n')[0].includes(message)
            ? rawStack
            : `Error: ${message}${rawStack === '' ? '' : `\n${rawStack}`}`;
        // ★★ t79：改走唯一写入口（异步 + 10MB 封顶 + 轮转）。
        //   末尾那个空行（原来写的是 `…\n\n`）照旧：行尾自带一个换行，这里再补一个空行。
        return appendDiagnosticLine(file, `[${new Date().toISOString()}] stage=${stageText}\n${head}\n`);
    } catch {
     // degrade: 诊断失败绝不能再抛 —— 写不进去也不能把挂载搞崩。
        // 诊断失败绝不能再抛 —— 写不进去也不能把挂载搞崩。
        return false;
    }
}

// ── 判定记录（guard-decisions.jsonl） ──────────────────────────────────────
//
// ★ 为什么要有它（真机证据，2026-11-04）：
//   守卫有三条「**本该拦却放过**」的路径 ——
//     ① 降级放行：调用方拿不到 goal_lifecycle（工具白名单剥掉了本插件的工具）→ 闸降级；
//     ② 协调 / 通信 / 提问类工具放行：求助永远开着（闸不得让人解不开）；
//     ③ 根不可信时靠**路径后缀**兜底命中的 allow 放行：命中了，但把握不大。
//   这三条以前只在 logger 里 warn 一行 —— **任何日志文件里都搜不到**
//   （真机：t2 探针的降级放行查无实据）。这违反本插件「失败要可见」的原则：
//   放行也是一次判定，判定就该留痕。
//
// 规矩（与 apply-error.log 同一套容错与目录定位）：
//   1. **只追加**：旧记录永远不被覆盖；
//   2. **写失败只降级**：写不进去就 warn 一行 + 返回 false，**绝不抛穿守卫回调**
//      （守卫抛错会把宿主那一整个 fiber 拖垮 —— 真机实测就是这个症状）；
//   3. **一行一条**：每条独占一行 JSON（JSONL），坏行（并发写截断）不影响别的行。

/** 判定记录的文件名（写在状态目录下，与 apply-error.log 同目录）。 */
export const GUARD_DECISIONS_LOG_NAME = 'guard-decisions.jsonl';

/** 判定：降级放行（调用方拿不到 goal，硬闸降级）。 */
export const DECISION_DEGRADED_ALLOWED = 'degraded-allowed';
/** 判定：协调 / 通信 / 提问类工具放行（求助永远开着）。 */
export const DECISION_COORDINATION_ALLOWED = 'coordination-allowed';
/** 判定：根不可信时靠**路径后缀**兜底命中的 allow 放行（把握不大）。 */
export const DECISION_SUFFIX_MATCH_ALLOWED = 'suffix-match-allowed';
/** 规则名：allow 靠路径后缀兜底命中（对应 {@link DECISION_SUFFIX_MATCH_ALLOWED}）。 */
export const RULE_ALLOW_SUFFIX_MATCH = 'allow-suffix-match';

// ── 问句卡（用户同意的系统证据） ────────────────────────────────────────────
//
// ★ 为什么要有它（真机问题）：
//   「用户同意过」以前只是**模型的一句转述**（reason 里写「用户已同意」）——
//   系统自己**证明不了**这件事。于是台账里「谁同意的」只能靠模型自觉。
//
// ★ 系统能证明什么、不能证明什么（边界必须如实）：
//   能：问句卡**弹过**（工具调用发生过）+ **问题原文** + **时刻**。
//   不能：**用户选了哪个选项** —— 那份数据宿主没给守卫，
//         所以「选了哪一项」仍然只能由模型转述进 reason。
//   于是标记的准确含义是「**系统证明卡弹过**」，不是「系统证明用户选了 A」。
//
// ★ 只标记、**不拦截**：口头同意也是同意，没有问句卡不等于没同意。

/** 判定：问句卡弹过（系统能证明的那一半事实）。 */
export const DECISION_QUESTION_CARD_SHOWN = 'question-card-shown';

/** 判定：目标改了，但窗口内没有问句卡（只标记，不拦截）。 */
export const DECISION_AMEND_WITHOUT_CARD = 'objective-amend-without-question-card';

/**
 * 判定：**钩子自己出错 ⇒ 兜底放行**（t88）。
 *
 * ★ 这也是一次判定：闸没拦下来，而且**原因不是规则，是闸自己坏了** ——
 *   事后必须查得到（「为什么这次放过了」），所以它进判定台账，不只是错误日志。
 *
 * @type {string}
 */
export const DECISION_HOOK_ERROR_FAIL_OPEN = 'hook-error-fail-open';

/** 问句卡的工具名（宿主提供的提问工具）。 */
export const QUESTION_CARD_TOOL_NAME = 'ask_user_question';

/**
 * ★★★ t133：插件自己的提问工具名（`goal_ask`）。
 *
 * ★ 为什么要有这个常量：批准凭据里要写清「问的是什么」，那就得知道
 *   这次问句是**官方卡**弹的还是**插件自己的 goal_ask** 挂的 ——
 *   两者的题面都进同一份问句记录，但判定记录里要分得清是谁问的。
 */
export const GOAL_ASK_TOOL_NAME = 'goal_ask';

/** 「经用户同意」的关联窗口：问句卡弹过后 30 分钟内的目标修订算关联。 */
export const USER_APPROVAL_WINDOW_MS = 30 * 60 * 1000;

/** 问句卡的问题原文最多留多少字（只**存**数据，不解释、不执行）。 */
export const QUESTION_CARD_TEXT_MAX = 60;

/**
 * 从一次工具调用里取出问句卡的**问题原文**（首句，纯文本，最多 60 字）。
 *
 * ★ 守则：守卫看到的参数是**模型构造**的，不可信 ——
 *   所以这里只做「取文本 + 截断 + 压平」三件事，
 *   **绝不解释、不执行**参数里的任何内容。
 *
 * ★ 检测不到参数形状就返回 null —— 降级方向保守：
 *   「没弹卡」比「假装弹过卡」安全（宁可少标，不伪造证据）。
 *
 * @param {any} execution 宿主给的执行上下文（name / args）。
 * @returns {string|null} 问题原文（截断后），取不到就是 null。
 */
export function questionCardTextOf(execution = {}) {
    const args = execution?.args ?? execution?.arguments ?? execution?.input ?? null;
    if (!args || typeof args !== 'object') return null;
    const questions = Array.isArray(args.questions) ? args.questions : null;
    if (!questions || questions.length === 0) return null;
    const first = questions[0];
    if (!first || typeof first !== 'object') return null;
    const raw = typeof first.question === 'string' ? first.question : '';
    if (raw.trim() === '') return null;
    // 首句 = 第一行（问题通常一行写完）；再压平空白（面板要显示纯文本）。
    const firstLine = raw.split('\n')[0].replace(/\s+/g, ' ').trim();
    if (firstLine === '') return null;
    return firstLine.length > QUESTION_CARD_TEXT_MAX
        ? firstLine.slice(0, QUESTION_CARD_TEXT_MAX)
        : firstLine;
}

/** 问句卡**完整原文**最多留多少字（闸核对「卡里写清了要作废什么」用）。 */
export const QUESTION_CARD_EVIDENCE_MAX = 4000;

/**
 * 从一次工具调用里取出问句卡的**完整原文**（所有问题的文本 + 选项文本）。
 *
 * ★ 为什么要有它（task-9）：{@link questionCardTextOf} 只取**第一张卡的第一行**、截到 60 字
 *   —— 那是给判定记录与面板显示用的短摘要。而「这次到底要作废哪几条」可能涉及十几条里程碑 id，
 *   60 字根本装不下 ⇒ 只看摘要会把**合规的卡**也判成「没写清」（死锁）。
 *   ⇒ 这里额外存一份完整原文，专供闸核对用。
 *
 * ★ 守则同 questionCardTextOf：只取文本 + 截断，**绝不解释、不执行**参数里的任何内容。
 *
 * @param {any} execution 宿主给的执行上下文（name / args）。
 * @returns {string|null} 完整原文（取不到就是 null）。
 */
export function questionCardEvidenceTextOf(execution = {}) {
    const args = execution?.args ?? execution?.arguments ?? execution?.input ?? null;
    if (!args || typeof args !== 'object') return null;
    const questions = Array.isArray(args.questions) ? args.questions : null;
    if (!questions || questions.length === 0) return null;
    const parts = [];
    for (const one of questions) {
        if (!one || typeof one !== 'object') continue;
        const text = typeof one.question === 'string' ? one.question : '';
        if (text.trim() !== '') parts.push(text.trim());
        const options = Array.isArray(one.options) ? one.options : [];
        for (const option of options) {
            if (!option || typeof option !== 'object') continue;
            const label = typeof option.label === 'string' ? option.label : '';
            const description = typeof option.description === 'string' ? option.description : '';
            const line = [label, description]
                .map((piece) => piece.trim())
                .filter((piece) => piece !== '')
                .join('：');
            if (line !== '') parts.push(line);
        }
    }
    if (parts.length === 0) return null;
    const joined = parts.join('\n');
    return joined.length > QUESTION_CARD_EVIDENCE_MAX
        ? joined.slice(0, QUESTION_CARD_EVIDENCE_MAX)
        : joined;
}

/**
 * 判定记录的完整路径（与诊断日志同目录）。
 * @param {string} [stateDir] 状态目录（不给或给空串就用默认的）。
 * @returns {string}
 */
export function guardDecisionsLogPath(stateDir) {
    return path.join(resolveStateDir(stateDir), GUARD_DECISIONS_LOG_NAME);
}

/**
 * 已经 warn 过「判定记录写不进去」的目标 × 日志器（**同一目标对同一日志器只 warn 第一次**）。
 *
 * ★★ t88（F2）：照仓里 `src/idle-guard.js` 的既有做法 —— 不能一声不吭，
 *   也不能每回合刷屏（实测坏目录连写 5 次 = 5 条 ENOTDIR）。
 *   写成功一次就把它清掉 ⇒ **恢复后再失败还能再 warn 一次**。
 *   ★ 为什么按「目标 × 日志器」记：不同的日志器是不同的**听众** ——
 *   同一个坏目录，直调的那一路与守卫那一路各自都要听到一次；
 *   但**同一个**听众不该被同一件事刷屏。
 *
 * @type {Map<string, Set<object>>}
 */
const guardDecisionWriteWarned = new Map();

/**
 * 追加一条判定记录（**JSONL**：一行一条，可 grep）。
 *
 * 每条至少含：时间戳（at）、会话（goalId）、工具名（tool）、判定（decision）、原因（reason）。
 * 后缀匹配那一档额外带 `matchMode` / `root` / `rootTrusted` / `pattern`。
 *
 * @param {string} [stateDir] 状态目录（默认 `~/.dsh/storages/dsh-goal-contract`）。
 * @param {Record<string, any>} record 这一条判定（时间戳由记录器盖章）。
 * @param {{logger?: any}} [options]
 * @returns {boolean} 这一行是否**被接受**（true = 已排队，落盘是异步的）。
 *   ★ 真写失败（磁盘满 / 权限）是**异步静默**的 —— 只会少一条留痕，绝不抛、绝不影响判定；
 *   唯一返回 `false` 的是「状态目录建不出来」（连排队都做不到）。
 */
export function writeGuardDecision(stateDir, record, { logger = console } = {}) {
    const file = guardDecisionsLogPath(stateDir);
    try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const payload = { ...(record ?? {}) };
        // 时间戳由记录器盖章：调用方不许自己填（免得两条记录的时间对不上）。
        delete payload.at;
        const line = JSON.stringify({ at: new Date().toISOString(), ...payload });
        // ★★ t79：改走唯一写入口（异步 + 10MB 封顶 + 轮转），不再同步无限追加。
        const accepted = appendDiagnosticLine(file, line);
        // ★★ t88：写成功了 ⇒ 恢复 ⇒ 把「warn 过」的标记清掉（下次再失败还能再 warn 一次）。
        if (accepted) guardDecisionWriteWarned.delete(file);        return accepted;
    } catch (error) {
     // degrade: ★★ t88（F2）：写不进去**只降级**：守卫判定绝不能因为记录失败而受影响；
        // ★★ t88（F2）：写不进去**只降级**：守卫判定绝不能因为记录失败而受影响；
        //   但**同一目标对同一日志器只 warn 第一次** —— 不能一声不吭，也不能每回合刷屏
        //   （实测坏目录连写 5 次 = 5 条 ENOTDIR）。
        const warnedFor = guardDecisionWriteWarned.get(file);
        if (warnedFor === undefined || !warnedFor.has(logger)) {
            if (warnedFor === undefined) guardDecisionWriteWarned.set(file, new Set([logger]));
            else warnedFor.add(logger);
            logger?.warn?.(`[${name}] 判定记录写不进去（不影响守卫判定）: ${error?.message ?? error}`);
        }
        return false;
    }
}

/**
 * 读回判定记录（**容错**：坏行跳过，不抛）。
 *
 * ★ 为什么要有读回来这一条：判定记录可能被并发写截断成半行 JSON ——
 *   读的人必须能跳过坏行，而不是整份读不出来（更不能因此报错）。
 *
 * @param {string} [stateDir] 状态目录（不给或给空串就用默认的）。
 * @returns {Array<Record<string, any>>} 读到的记录（按写入顺序）。
 */
export function readGuardDecisions(stateDir) {
    const out = [];
    const file = guardDecisionsLogPath(stateDir);
    // ★★★ t198：读判定记录**必须走统一入口**（有界 + 补上还没落盘的那几行）——
    //   直接 readFileSync 会「刚写完就读不到」（追加是异步的）⇒ 诊断信息当场失真。
    const text = readDiagnosticFileSync(file);
    const seen = new Set();
    for (const line of text.split('\n')) {
        const trimmed = line.trim();
        if (trimmed === '') continue;
        try {
            const parsed = JSON.parse(trimmed);
            if (parsed && typeof parsed === 'object') {
                out.push(parsed);
                seen.add(trimmed);
            }
        } catch {
     // degrade: 坏行（并发写截断）跳过：读记录的人不该被一条坏行卡住。
            // 坏行（并发写截断）跳过：读记录的人不该被一条坏行卡住。
        }
    }
    return out;
}

// ════════════════════════════════════════════════════════════════════════════
// ★★ 审批卡片三层设计的**接线**（第 3 层：二审只判「要不要弹卡问用户」）
// ════════════════════════════════════════════════════════════════════════════
//
// 三层（用户拍板）：
//   ① 确定性规则判越界 —— rules.js 的 classifyToolCallDetail（**本单只调用，不重写**）；
//   ② 危险类 → **直接拒**，**永不允许弹卡**；
//      ★ 2026-11-21 撞车修复后，这里**只剩本插件独有**的两类：
//        覆盖写本插件账本、原生目标工具绕过契约改目标（flow）。
//        与受理门（dsh-intake-gate）重叠的四类（密钥 / 删除 / 对外发布 / 对外发送）
//        已降级为「放行 + 提示」（rule 记 `advisory-*`），执行权交给受理门；
//   ③ 二审只回答「这次越界要不要弹卡问用户」—— critic.js 的 reviewAskDecision。
//
// ★ ★ ★ **二审在结构上不具备放行权**（本单最重要的不变量）：
//   它的返回值里没有「通过 / 放行 / 允许」字段，只有「建议询问 / 建议不问」两种；
//   「建议不问」**不等于**动作被放行 —— 越界的动作仍然由确定性规则按自己的口径处置。
//   ⇒ 放行权永远只有两处：确定性规则 与 用户本人。

/**
 * 审批卡片闸的**处置**（**纯函数**）：分类器结论 + 二审结论 → 本闸怎么处置。
 *
 * ★ 三种结果：
 *   - `{kind:'deny'}`：危险类 → **直接拒**（永不允许弹卡问用户）；
 *   - `{kind:'deny'}`：越界 + 二审建议询问 → 记一条「待拍板」并把选择权交给用户；
 *   - `null`：本闸不管（放行档，或二审建议不问 → **交回既有的闸**按自己的口径处置）。
 *
 * ★ 为什么「越界 + 建议询问」也是 deny、而不是宿主的审批 ask：
 *   本机会话审批策略是 never，宿主会把宿主的 ask **确定性判成 rejected**，
 *   用户根本看不到卡（见本文件目标变更闸那段注释，以及
 *   test/goal-change-gate.test.mjs / test/downgrade-gate.test.mjs 的源码守卫）。
 *   所以这里走**本插件自己的「待拍板」通道**：记一条待拍板 + 拒绝这次调用（fail-closed）
 *   + 说清「选择权在用户」→ 面板那张卡（下一单渲染）就是用户拍板的地方。
 *
 * @param {{classification?: any, review?: any}} input
 * @returns {{kind: string, reason: string}|null} 处置；`null` = 本闸不管（**不等于放行**）。
 */
export function decideApprovalCardAction({ classification = null, review = null } = {}) {
    const cls = String(classification?.class ?? '');
    if (cls === CLASSIFY_DANGER) {
        return {
            kind: 'deny',
            reason: '【危险类 · 直接拒】'
                + `${classification?.reason ?? '这次动作属于危险类（动密钥目录 / 删改数据 / 对外发布）。'}`
                + '危险类**不会**弹卡问用户（弹卡问用户 = 给危险动作开一道后门）。'
                + '请换一条安全的做法；确实要做，先把这件事原样告诉用户，等他明确点头再由他来做。',
        };
    }
    if (cls !== CLASSIFY_ASKABLE) return null;
    if (String(review?.decision ?? '') !== ASK_REVIEW_ASK) {
        // ★ 二审「建议不问」：**不等于放行** —— 交回既有的闸（越界照样被确定性规则挡住）。
        return null;
    }
    return {
        kind: 'deny',
        reason: '【越界 · 等用户拍板】'
            + `${classification?.reason ?? '这次动作超出了目标契约允许的范围。'}`
            + `${review?.reason ? `（二审意见：${review.reason}）` : ''}`
            + '这次**选择权在用户**：把你要做的事原样说给他，等他明确拍板；'
            + '他同意后用 goal_lifecycle（action:"amend"）把这条加进契约再重试（审批卡上也是这两个选项：加到契约 / 不许）。',
    };
}

/**
 * 审批卡片闸（**接线**）：确定性分类 → 二审「要不要问」→ 本闸的处置。
 *
 * ★ 判定顺序（**危险类先判、优先级最高**）：
 *   ① 分类器说 danger → **直接拒**，**二审根本不调用**（这一步在调用二审之前就 return 了）；
 *   ② 分类器说 allow → 本闸不管；
 *   ③ 分类器说 askable → 调二审：建议询问 → 交给用户（记一条待拍板）；建议不问 → 交回既有的闸。
 *
 * @param {{tool?: string, args?: any, contract?: object|null, sessionId?: string}} input
 * @param {{review?: (classification: any) => Promise<any>, logger?: any, onPending?: (item: any) => void}} deps
 *   `review`：注入的二审（默认不给 = 不问）；`onPending`：记「待拍板」的回调。
 * @returns {Promise<{kind: string, reason: string}|null>}
 */
export async function approvalCardDecision(input = {}, deps = {}) {
    const tool = String(input?.tool ?? '').trim();
    const args = input?.args ?? null;
    const contract = input?.contract ?? null;
    const sessionId = String(input?.sessionId ?? '').trim();
    const logger = deps?.logger ?? console;
    const classification = classifyToolCallDetail({ tool, args, contract });
    // ★ ① 危险类：**二审根本不调用**（这一步在下面调用二审之前就 return 了）。
    if (classification.class === CLASSIFY_DANGER) {
        return decideApprovalCardAction({ classification });
    }
    // ★ ② 放行档：本闸不管（别的闸照旧处置）。
    if (classification.class !== CLASSIFY_ASKABLE) return null;
    // ★ ③ 越界可询问 → 二审只回答「要不要弹卡问用户」。
    if (typeof deps?.review !== 'function') return null;
    let review = null;
    try {
        review = await deps.review(classification);
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
        logger?.warn?.(`[${name}] 越界二审失败（按「建议不问」处理）: ${error?.message ?? error}`);
        return null;
    }
    const wantsAsk = String(review?.decision ?? '') === ASK_REVIEW_ASK;
    const action = decideApprovalCardAction({ classification, review });
    if (wantsAsk && action && sessionId !== '' && typeof deps?.onPending === 'function') {
        // ★★ 2026-11-14：把「用户这一轮说了什么」一起记进待拍板条目。
        //   面板那张卡片有一句「你这轮说了什么」，客户端一直读 `pending.userQuote`，
        //   而这里从来没写过 → 那句话永远显示兜底文案（用户看不到自己的原话，
        //   就没法判断「它拦的这一步，是不是我那句要的东西」）。
        //   ★ 这里**只是读**；写那张表的唯一入口在 pre-step 的人类回合判定里（模型伪造不了）。
        //   ★ 取不到（比如会话刚起、用户还没说话）就填空串，客户端会自己走兜底文案。
        const userQuote = typeof deps?.userQuoteOf === 'function'
            ? String(deps.userQuoteOf(sessionId) ?? '').trim()
            : '';
        try {
            deps.onPending({
                sessionId,
                tool,
                rule: classification.rule,
                reason: classification.reason,
                question: action.reason,
                userQuote,
                at: Date.now(),
            });
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            logger?.warn?.(`[${name}] 记「待拍板」失败（不影响这次拒绝）: ${error?.message ?? error}`);
        }
    }
    return action;
}

/**
 * 插件服务：账本 + 已注册的能力清单。
 *
 * 为什么**升级**成真服务（而不是保留占位服务）：
 *   下一单的「目标」选项卡要读当前契约与历史记录，漂移规则也要读账本 ——
 *   它们需要一个**能取到账本**的入口。占位服务只有一个空壳，拿不到账本，
 *   下一单就得再开一条旁路；升级成真服务后，UI/漂移规则都从 `ctx.goalContract.ledger` 拿，
 *   入口只有一个。
 *
 * `implemented` 清单必须与代码同步：任何后续单据落地能力时，
 * 都必须同时往这里写一条，否则「已实现清单」和代码会漂。
 *
 * @param {Record<string, unknown>} config 组合层下发的配置（原样带回）
 * @param {any} ledger 目标账本
 * @returns {Record<string, unknown>} 插件服务
 */
export function createGoalContractService(config = {}, ledger = null) {
  // 守卫用的契约快照（goalId → 契约）。宿主守卫是**同步**的，而账本读是异步的
  // → 守卫查这里，异步刷新它。访问器 currentContractOf 也读它。
  const contracts = new Map();
  // 目标**状态**快照（goalId → { state, at, reason, by }）。
  // 与契约快照分开：契约四段一个字没改，但状态可能变了（完成 / 重新开工）。
  const statuses = new Map();
  return {
    name: SERVICE_NAME,
    version: PLUGIN_VERSION,
    /** 当前实现度阶段。 */
    stage: 'llm-critic',
    /** 已落地能力清单。 */
    implemented: ['contract-ledger', 'goal-tools', 'drift-rules', 'goal-tab', 'llm-critic', 'debt-ledger'],
    /** 计划中的能力清单（尚未实现）。 */
    planned: ['approval-cards'],
    /** 目标账本（append-only）。下一单的 UI 与漂移规则从这里读。 */
    ledger,
    /**
     * 欠账服务（挂载时填上；面板与模型侧共用同一份判定）。
     * @type {any}
     */
    debts: null,
    /**
     * 宿主见过的会话（sessionId → 最近一次出现的时间）。
     *
     * ★ 为什么是「每个会话各记各的」，而不是一个全局的「当前会话」：
     *   以前只有 `currentSessionId`（谁最后跑工具谁就是它）—— 别的会话一跑工具
     *   它就被覆盖 → 状态路由会把**别的会话**的契约当成「当前会话的」送出去
     *   （真机实测：面板用本会话 id 查，却读到另一个会话的目标契约）。
     *   现在每个会话各记各的：身份由请求里的 sessionId 自带，宿主只回答
     *   「这个会话我认识吗」，不再靠一个全局字段去猜。
     */
    sessions: new Map(),
    /**
     * 最近一次跑过工具的会话（**仅供参考**，不作为访问门）。
     */
    currentSessionId: '',
    /**
     * ★ 降级标记：四个目标工具**注册上去**了吗（挂载失败不许静默）。
     *
     * 真机实测缺陷 A：以前热重载时「异步预热 → 再注册」跨过了 apply 的同步段，
     * `ctx.inject` 抛「cannot create effect on inactive context」→ 四个目标工具与
     * 硬闸**全都不在**，用户体感就是「拦截时灵时不灵」。
     * 现在注册一定发生在同步段；万一还是失败，这个标记 + apply-error.log + 一行
     * warn 就是**看得见的证据**，不再静默。
     */
    toolsRegistered: false,
    /**
     * ★ 降级标记：漂移守卫**挂上**了吗。
     */
    guardInstalled: false,
    /**
     * ★ 预热口径（'sync' = 同步读；'async' = 走了异步那条）。
     * 挂载期不许有异步预热（见上面的说明），这个标记让「有没有走同步」可断言。
     */
    warmupMode: 'none',
    /** 本插件注册给模型的工具名。 */
    // ★★★ task-A-1：这里报的是**真机对外可见**的那一份（`goal` 合并了
    //   `ask` + `goal`）—— 老名字仍在定义里，但不对外暴露。
    tools: [...GOAL_TOOL_NAMES_VISIBLE],
    /**
     * 漂移守卫用的契约快照（goalId → 契约）。
     * 宿主守卫是**同步**的，而账本读是异步的 → 守卫查这里，异步刷新它。
     */
    contracts,
    /**
     * 目标**状态**快照（goalId → { state, at, reason, by }）。
     * 与契约快照分开：契约四段没变，但状态可能变了（完成 / 重新开工）。
     */
    statuses,
    /**
     * ★ 通用只读访问器：按会话 id 读**当前目标契约**。
     *
     * 为什么要有它：别的插件想展示「当前会话的目标是什么」时，
     *   原先只有两条路 —— 要么去摸账本文件（那是内部实现，不是接口），
     *   要么去问模型（模型可能还没声明）。这里给一个**通用**入口：
     *   `service.currentContractOf(sessionId)`。
     *
     * 契约形状（**只有这五项**）：
     *   - `objective`：这次要交付什么；
     *   - `revision`：当前修订号；
     *   - `at`：当前修订的时刻（epoch 毫秒，与账本一致）；
     *   - `allow` / `deny`：允许 / 禁止的范围。
     *
     * ★ 为什么**不带任何团队相关的字段**：
     *   这是**通用** API，不是给某个插件开的专口。调用方要什么自己拼，
     *   本插件不替别人定义字段 —— 耦合成本留在调用方那一侧（开源侧零耦合）。
     *
     * 口径：查不到 / 契约是空的 / 入参不是字符串 → 一律返回 `null`（不抛）。
     *   契约只能由 goal / goal 改，本访问器**只读**。
     *
     * @param {string} sessionId 会话 id。
     * @returns {{objective: string, revision: number, at: number|null, allow: string[], deny: string[]}|null}
     */
    currentContractOf(sessionId) {
      const key = typeof sessionId === 'string' ? sessionId.trim() : '';
      if (key === '') return null;
      const contract = contracts.get(key) ?? null;
      if (!contract || contractIsEmpty(contract)) return null;
      const revision = Number(contract.revision);
      const at = Number(contract.at);
      return {
        objective: String(contract.objective ?? ''),
        revision: Number.isFinite(revision) ? revision : 0,
        at: Number.isFinite(at) ? at : null,
        allow: Array.isArray(contract.allow) ? [...contract.allow] : [],
        deny: Array.isArray(contract.deny) ? [...contract.deny] : [],
      };
    },
    /**
     * 当前会话的目标**状态**（active / complete / paused）。
     *
     * ★ 为什么要有它：契约只说「做什么」，状态说「做到哪儿了」。
     *   别的插件（或面板）要判断「这个目标是不是已经结束了」时，
     *   有一个**同步**入口，不用去摸账本文件（那是内部实现，不是接口）。
     *
     * 形状：`{ state, at, reason, by }`
     *   - `state`：`active`（进行中）/ `complete`（已完成）/ `paused`（已暂停）；
     *   - `at`：状态事件时刻（epoch 毫秒；没有就是 null）；
     *   - `reason`：状态事件的理由（完成原因）；
     *   - `by`：谁标的（`root` / `member` / `unknown`）。
     *
     * 口径：查不到 / 入参不是字符串 → 返回 `null`（不抛）。
     *   状态只能由 goal / goal / goal_complete 改，本访问器**只读**。
     *
     * @param {string} sessionId 会话 id。
     * @returns {{state: string, at: number|null, reason: string, by: string}|null}
     */
    currentStatusOf(sessionId) {
      const key = typeof sessionId === 'string' ? sessionId.trim() : '';
      if (key === '') return null;
      const status = statuses.get(key) ?? null;
      if (!status || typeof status !== 'object') return null;
      return {
        state: String(status.state ?? 'active'),
        at: Number.isFinite(Number(status.at)) ? Number(status.at) : null,
        reason: typeof status.reason === 'string' ? status.reason : '',
        by: typeof status.by === 'string' && status.by !== '' ? status.by : 'unknown',
      };
    },
    /**
     * 问句卡记录（会话 id → [{ at, question }]）。     *
     * ★ 它是「用户同意过」的**系统证据**：守卫每次看到 ask_user_question
     *   就记一条（卡弹过 + 问题原文 + 时刻）。目标修订时按 30 分钟窗口关联。
     * ★ 只在**内存**里（会话级）：宿主重启后这张表就空了 ——
     *   那时新的修订自然会被标成「未经问句卡」（保守方向）。
     */
    questionCards: new Map(),
    /**
     * 二审的**已解析**配置状态（enabled / provider / model / timeoutMs / rounds）。
     * 面板底部的只读状态行从它取值（经状态路由送给前端）。
     * ★ `rounds` 已下线（2026-12-04「去掉冷静期」）：只是**带着**，判定不看它。
     */
    criticConfig: null,
    /**
     * 软信号清单（no-progress 这类不拦、只提示的判定）。
     * 下一单的 LLM 二审从这里读 —— 批次一不接 LLM，这里只留接口。
     */
    softSignals: [],
    /**
     * 二审结论清单（每条 = 一个软信号 + 模型给的建议）。
     * ★ 2026-12-03 起二审结论**会**影响结案（三档）：pass 放行 / insufficient 记 reject 并退回 /
     *   needs-human 记「等你拍板」并停住。漂移软信号那一路仍然只记录（见 runCritic 调用处）。
     */
    criticReviews: [],
    /** 组合层配置原样带回。 */
    config: { ...config },
  };
}

/**
 * 旧名别名：占位服务工厂 → 真服务工厂。
 *
 * 保留这个导出名是为了不打断外部引用（外部可能还按旧名 import）；
 * 它现在返回的是**真服务**（带账本与工具清单），不是占位壳。
 *
 * @param {Record<string, unknown>} config 组合层下发的配置
 * @param {any} ledger 目标账本
 * @returns {Record<string, unknown>} 插件服务
 * @deprecated 用 {@link createGoalContractService}。
 */
export function createPlaceholderService(config = {}, ledger = null) {
  return createGoalContractService(config, ledger);
}

/**
 * Cordis 插件入口。
 *
 * 挂载时做四件事（顺序固定）：
 *   1. 建目标账本（优先宿主 storage-domain，拿不到就退化成 stateDir 下的 JSON 文件并 warn）；
 *   2. 注册插件服务（`ctx.provide`）—— 服务先可见，宿主随时能取到；
 *   3. **启动预热**：把账本里已经存在的（非空）契约读进内存快照；
 *   4. 注册四个目标工具（goal / goal / ask / goal_history），
 *      再接上**漂移守卫**：越界的写操作/命令在工具层被确定性拦下。
 *
 * ★ 为什么要有第 3 步（启动预热）：
 *   守卫是**同步**的，它查的是内存里的契约快照；而账本读是**异步**的。
 *   宿主重启后内存快照是空的 → 第一个写操作会先吃一次「没有契约」的误拦
 *   （真机实测：重启后第一个写文件被 no-contract 挡掉，用户以为自己刚声明的契约丢了）。
 *   所以**先 await 预热、再挂守卫**：守卫挂上那一刻，快照里就已经有契约了。
 *   预热失败（端口读盘异常）只 warn —— 挂载继续，守卫退回「没有契约」的保守口径。
 *
 * ★ 这里多一层**自诊断**：挂载失败时先把「走到哪一步 + 真实异常堆栈」写进
 *   `<stateDir>/apply-error.log`（默认 `~/.dsh/storages/dsh-goal-contract/apply-error.log`），
 *   再把原异常**原样抛出** —— 诊断不掩盖失败，宿主看到的行为与以前完全一致。
 *   （诊断文件本身写失败也绝不抛：写不进去也不能把挂载搞得更糟。）
 *
 * ★★ 为什么 `apply` **不是** `async function`（这条千万别「顺手改回去」）：
 *   Cordis 4 的 `Fiber._execute` 收下的是「effect」，thenable 走
 *   `effect.then(safeCollect)` 分支，而 `safeCollect` 只接受
 *   **函数 / null / undefined** —— 收到别的值就抛 `TypeError: Invalid effect`，
 *   插件的 fiber 被判成 failed，四个 goal_* 工具全都不进工具表。
 *   而 Cordis 判断「这是不是构造函数」看的是 `fn.prototype`：
 *   `async function` **没有** prototype（被当构造函数就会直接炸），
 *   普通 `function` **有** prototype → Cordis 走 `new apply(ctx, config)` 这条路，
 *   只取 `instance[symbols.init]?.()`（本插件没有 init 钩子 → undefined），
 *   **返回值原样被忽略** —— 于是返回 Promise<service> 也不会炸。
 *   （本条已用真 Cordis 4.0.5 实测：async function 版挂载直接抛 "Invalid effect"，
 *     普通 function 返回 Promise 的版本挂载正常。）
 *   所以这里用**普通 function 返回一个 Promise**：调用方 `await apply(...)` 拿到 service，
 *   宿主 `ctx.plugin(plugin)` 也照样挂得上。
 *
 * @param {any} ctx 宿主上下文
 * @param {Record<string, unknown>} config 组合层配置
 * @returns {Record<string, unknown>} 插件服务（**同步**返回；`await apply(...)` 照样拿到它）。
 */
/**
 * 「这个会话的工作区根」——证据命令的 cwd 由它给出（A5 接线，2026-11-09）。
 *
 * ★ 为什么必须有它（真机缺陷 A5 的**真正根因**）：
 *   `resolveEvidenceCwd` 早就写好了「注入解析器优先」，但 `registerGoalTools` 那边
 *   **一个解析器都没传**，于是它只能翻 exec 上的字段；翻不到就退回 `process.cwd()`，
 *   真机上是 `.dsh/profiles/desktop`（宿主进程目录）→ 相对路径证据必然 MODULE_NOT_FOUND。
 *
 * ★ 取值来源（先官方接口，再本仓判定；都不是猜的字段顺序）：
 *   ① **Host 官方 Service `workingDirectory`** 的 `get(session): string`
 *      （cordis_inspect_query platform=host provider=Service service=workingDirectory 核过签名：
 *       `get(session: Session): string`、「Read the committed directory without filesystem I/O」；
 *       另有 `ensure(agent)` / `set(agent, path)` / `defaultDirectory`）。
 *      ★ 服务是 `ctx.get('workingDirectory')` 这种**可选访问**（官方声明 requiresUndefinedCheck），
 *        而且可能晚于本插件就绪 → **每次现取，绝不缓存服务引用**。
 *   ② **宿主给的会话目录** `exec.agent.session.cwd` / `exec.session.cwd` —— 这条会话**记录下来的**
 *      工作目录，比 `env.PWD` / `process.cwd()`（进程环境）权威得多；本仓 `resolveEvidenceCwd`
 *      的候选列表本来也认这两个字段（口径统一，A5-F2：两边同源、同序）。
 *   ③ **Host 官方 `Session.header.cwd`**（`SessionHeader` 的公开字段，同一份类型声明里就有）——
 *      服务没注册时它仍然在会话本体上。
 *   ④ `actionFromExecution(exec)`（src/rules.js:788）—— **允许范围闸用的就是这套判定**，
 *      返回 `{ cwd, rootTrusted }`；只有 `rootTrusted === true` 才说明宿主真的告诉了会话根
 *      （退化根 / 取不到时它是 false，绝不能拿去当工作目录）。
 *   ⑤ 本会话的「可信根台账」`sessionRoots`（src/index.js:3288，只在 `rootTrusted === true`
 *      时写入 `action.cwd`）—— 覆盖「这次 exec 没带根，但本会话之前有过可信调用」。
 *      ★ 台账里存的是**根**（`action.cwd`）；「写过文件的子目录」在 `sessionWrites` 里，
 *        两者不能混用 —— 拿子目录当根会让证据在错的目录里跑。
 *   ⑥ 两边都拿不到 → 返回 `''`，交给 `resolveEvidenceCwd` 按 exec 字段 / fallback 兜底。
 *
 * ★ 为什么不做成工具参数：`goal_milestone` 的参数是模型填的，让模型指定 cwd
 *   等于给它「在任意目录跑任意命令」的逃逸口。这里只读宿主给的执行上下文。
 *
 * @param {any} exec 宿主的执行上下文。
 * @param {{hostDirectoryOf?: Function, headerCwdOf?: Function, actionOf?: Function, rememberedOf?: Function}} [deps]
 *   可注入（测试用）：①② 官方接口取目录，③④ 本仓判定兜底。
 * @returns {string} 可信会话根；取不到返回 ''（绝不返回 ''.'' 之类猜出来的值）。
 */
/** 只认「绝对路径 + 真的是个目录」的会话目录，其它一律当没拿到。 */
function usableSessionDir(value) {
    const text = typeof value === 'string' ? value.trim() : '';
    if (text === '' || !path.isAbsolute(text)) return '';
    try {
        return fs.statSync(text).isDirectory() ? text : '';
    } catch {
     // degrade: 读不到 ⇒ 这一格退成空串（降级）
        return '';
    }
}

export function sessionWorkspaceOf(exec = {}, {
    hostDirectoryOf = null,
    headerCwdOf = null,
    actionOf = actionFromExecution,
    rememberedOf = null,
} = {}) {
    // ① Host 官方服务 `workingDirectory.get(session)`
    //    （cordis_inspect_query host/Service/workingDirectory 的签名：
    //     `get(session: Session): string` —— 「Read the committed directory without filesystem I/O」）。
    //    ★ 每次现取、**不缓存服务引用**：本服务可能晚于本插件就绪（懒解析）。
    try {
        const hosted = usableSessionDir(typeof hostDirectoryOf === 'function' ? hostDirectoryOf(exec) : '');
        if (hosted !== '') return hosted;
    } catch {
     // degrade: 服务抛错 / 注销 → 继续往下降级，绝不让证据跑不了。
        // 服务抛错 / 注销 → 继续往下降级，绝不让证据跑不了。
    }
    // ★② 宿主给的会话目录 `exec.agent.session.cwd` / `exec.session.cwd`
    //    （= 这条会话**记录下来的**工作目录，比 `env.PWD` / `process.cwd()` 这种「进程环境」权威得多 ——
    //      后者在桌面版上就是 `.dsh/profiles/desktop`）。
    //    ★ 口径统一（A5-F2）：`resolveEvidenceCwd`（src/tools.js）的候选列表本来就认这两个字段，
    //      注入方此前却不认 → 只说「注入优先」会在 `{agent:{session:{cwd}}}` 形状下漏掉最权威的答案；
    //      更糟的是下面 ④ 的 `actionFromExecution` 会把 `env.PWD` / `DSH_WORKSPACE` 当可信根，
    //      **压过** session.cwd。所以这两个字段必须排在「闸判定 / 环境变量」**之前**。
    try {
        const sessionCwd = usableSessionDir(exec?.agent?.session?.cwd ?? exec?.session?.cwd);
        if (sessionCwd !== '') return sessionCwd;
    } catch {
     // degrade: 形状不对 / getter 抛错 → 继续往下降级。
        // 形状不对 / getter 抛错 → 继续往下降级。
    }
    // ③ Host 官方 `Session.header.cwd`（SessionHeader 的公开字段，见同一份类型声明）。
    try {
        const headerCwd = usableSessionDir(typeof headerCwdOf === 'function' ? headerCwdOf(exec) : '');
        if (headerCwd !== '') return headerCwd;
    } catch {
     // degrade: 同上：读不到就继续降级。
        // 同上：读不到就继续降级。
    }
    // ④ 允许范围闸的可信根（actionFromExecution：rootTrusted === true 才算；含 env.PWD 兜底）。
    try {
        const action = typeof actionOf === 'function' ? actionOf(exec) : null;
        const root = typeof action?.cwd === 'string' ? action.cwd.trim() : '';
        if (action?.rootTrusted === true && root !== '') return root;
    } catch {
     // degrade: 判定本身出错 → 当作「没拿到」，不许因此让证据彻底跑不了。
        // 判定本身出错 → 当作「没拿到」，不许因此让证据彻底跑不了。
    }
    // ⑤ 本会话「可信根台账」（只在 rootTrusted 为真时写入）。
    try {
        const remembered = typeof rememberedOf === 'function' ? rememberedOf(exec) : '';
        return typeof remembered === 'string' ? remembered.trim() : '';
    } catch {
     // degrade: 读不到 ⇒ 这一格退成空串（降级）
        return '';
    }
}

/**
 * ★★ 首句引导：没有目标契约时，**第一句话**就把「干活前先定目标和里程碑」摆出来。
 *
 * ★ 为什么要有（用户报障 + 真机数据）：934 个会话里只有 112 个有契约（12%）。
 *   根因不是模型不愿意建 —— 是**从来没人告诉它该建**：
 *   它只有在想改目标时才会被拦，而它一开始不动目标，插件就没有任何理由提示它。
 *   于是会话跑完一天，账本上还是一条目标都没有（做到哪一步没人知道）。
 *
 * ★ 文案**本身就是验收项**（用户原话：「你的引导要写得好一点，别 AI 看了都不愿意做」），
 *   口径四条：
 *   ① 只讲**真会发生的事**（建了用户看得见实时进度；不建用户只能干等着）——
 *      **不许是系统惩罚**（「不建就拒绝你」「不建就卡住」那种一句都不许写）；
 *   ② **不许**出现威胁句式（「必须」「否则拒绝」「不建就……」）——
 *      那种写法只会让模型敷衍地建一个空目标应付，比不建更糟；
 *   ③ ≤ 3 行：长了没人读；
 *   ④ ★★ 2026-11-24 改（用户报障：「这个会话完全不会主动创建目标和里程碑」）：
 *      **把「不建也不拦你，照常干活」这条通用退出许可，换成「给动作 + 给边界」。**
 *      · 旧口径的**意图**是对的（别逼模型建一堆空目标），但它写成了**通用退出许可** ——
 *        模型 100% 选退出，于是 934 个会话里只有 112 个有契约（12%）。
 *        「给判据 = 0，给退出 = ∞」—— 退出没有闸门，判据没有门槛。
 *      · 新口径：**默认要建**（动手前先定目标和里程碑），
 *        **例外限定到极简任务**（问一句话就答完 / 改一处就完事）——
 *        两边都具体，模型不用猜自己在哪一档。
 *      · ★ 用户 2026-11-24 的定稿（三要素一个都不许少）：
 *        ① 标题从「【建目标有好处】」改成「【干活前先定目标】」—— 从「讲好处」变成「给动作」；
 *        ② 「不建的话用户看不到你的实时进度，只能干等着你」——
 *           讲的是**对用户的影响**，不是系统惩罚；
 *        ③ 「极简的任务（问一句话就答完 / 改一处就完事）」——
 *           括号里的解释是**边界钉子**，钉死「极简」不让模型自己扩大解释。
 *      · ★ **为什么「讲『用户看不到实时进度』不算威胁句式**（口径 ② 禁的是**系统惩罚威胁**）：
 *        「不建就拒绝你 / 不建就卡住」是插件拿拒绝权威胁模型；
 *        「不建的话用户看不到你的实时进度」描述的是**真实发生的体验事实**——
 *        不建目标时插件确实不卡模型，只是面板上没有进度可看。
 *        **陈述真实后果 ≠ 威胁。** 这是 2026-11-24 用户定稿时明确的口径。
 *
 * ★★ 2026-11-26 用户拍板：删掉「汇报格式」那条注入 —— 第 3 行末尾那半句
 *   （表格 / 每行一条里程碑 / ✅完成 / ⬜未完成）**整句删掉**，首句引导不再规定汇报形状。
 *   ★ 删的只是那半句：第 3 行本身（极简的任务不用建）**还在**，口径 ③「≤ 3 行」不变。
 *   ★ 口径同 ②：只讲做法，**不许**威胁句式（这条对剩下的文案仍然有效）。
 *   ★ 2026-11-15 曾追加「目标一句话说清，100 字以内。」，**2026-11-24 用户定稿时撤掉了**：
 *     定稿的三行里没有这一句（用户定稿 = 逐字落盘，不许增删内容）；
 *     100 字这条口径**由 objectiveOverLimitText 继续管** —— 只有目标真超过 100 字时才补那一句，
 *     没超长一个字都不提（见下面那个函数的注释）。
 *
 * ★ 与 t33 的「你还没有目标」提醒是**两件事**，不重复：
 *   t33 = 已经动手了还是没目标（事后提醒，六行，带工具调用示例）；
 *   本条 = 第一句话就把「动手前先定目标和里程碑」说清楚（事前引导，三行，不给示例）。
 *
 * @param {any} [contract] 当前契约（读账本的结果）。
 * @returns {string} 要注入的引导文本；**已有契约时返回空串**（一个字都不注入）。
 */
export function firstGoalGuideText(contract) {
    // ★ 已经有契约 → 一个字都不注入：每轮念一遍会变成背景噪音，
    //   模型对重复的流程提示会形成免疫力，效果反而更差。
    // ★ 判「有没有契约」复用账本那把尺子（contractIsEmpty），**不另造一套口径**。
    if (!contractIsEmpty(contract)) return '';
    return [
        '【干活前先定目标】',
        '这个会话还没有目标。动手前先用 goal_lifecycle（action:"declare"）定下「要交付什么、做完怎么算好了」——不建的话用户看不到你的实时进度，只能干等着你。',
        '极简的任务（问一句话就答完 / 改一处就完事）不用建，直接干。',
    ].join('\n');
}

// ★ 目标长度上限：与 src/rules.js:3542 的提示文案（「最多 100 字」）同一口径。
export const OBJECTIVE_MAX_CHARS = 100;

/**
 * ★★ 2026-11-25：**更新目标 / 里程碑**的工具 —— 它们成功调用后，下一轮注入一次提醒
 * （用户口径：只在真的有进度时才念，不再每个用户回合都念）。
 *
 * ★★ 2026-11-26：「用表格汇报进度」那条**内容删掉了**（用户拍板）——
 *   这条通道现在只注入「目标超过 100 字，把目标压短」那一句（objectiveOverLimitText）。
 *   **触发机制没拆**：工具成功 → 置位 → 下一轮 pre-step 消费一次。
 *
 * ★ 只收「会改变进度状态」的那些（★★★ t168/N11：旧工具名已删，按 0.5.0 的四工具口径写）：
 *   `goal_lifecycle`（declare / amend 改契约、complete 收尾）、`goal_milestone`（add 加条、accept 勾条）。
 *   **不收** `goal_note` —— 那是未完结事项台账，不影响「进度」，
 *   收进来会让每条欠账动作都白念一遍提醒。
 */
export const GOAL_UPDATE_TOOLS = Object.freeze([
    // ★★★ v5（0.5.0）/ P3-1：**4 个对外工具**里「会改变进度状态」的那两个：
    //   goal（declare / amend / complete）与 milestone（add / accept / waive）。
    //   ★ note（add / settle）**不进**这份名单 —— 它改的是「未完结事项」台账，不影响进度，
    //     收进来会让每条备忘动作都白念一遍提醒（与 0.4.0 不收 note / note 同一口径）。
    'goal_lifecycle',
    'goal_milestone',
]);

// ── ★★ t34：连续「无进展」轮数（洞二 / 洞三的接线层）────────────────────────────
//
// ★ 为什么计数放在**这一层**（src/index.js），而不是 src/idle-guard.js：
//   idle-guard 只看得见「里程碑 + 待答问题 + 最后一句正文」，
//   **看不见工具的写入结果** —— 计数放那儿会把「干了活但没打勾里程碑」的会话误停。
//   这一层看得见工具调用（tools/result）、账本（里程碑）、投影（待答问题）。
//
// ★ 状态存哪：**模块级 Map，按 sessionId 分桶**（不同会话各自计数，互不干扰）。
//   进程内跨轮保留（同一进程里一轮接一轮地长）；
//   DSH 重启后从 0 重新开始（宁可少判一轮，也不误停）。
//
// ★ 三条口径（**同时不成立**才算「本轮无进展」）：
//   ① 没有新打勾的里程碑   —— 「已打勾里程碑签名」与上一轮不同才算有进展；
//   ② 没有新的 ask 挂起 —— 待答问题数增加 **或** 本轮真的调过 ask；
//   ③ 没有新的工具写入结果 —— 写入型工具成功次数增加 **或** 工作区 git 指纹变了。
//
// ★ fail-open：统计拿不到数据 ⇒ 传 0（= 不启用新判据），绝不因为统计失败就误判空转。

/** 每个会话的「无进展」状态（**按 sessionId 隔离**，不同会话互不干扰）。 */
const idleNoProgressState = new Map();
/** 只留最近这些会话的状态（别让长跑的宿主把内存撑起来）。 */
const IDLE_NO_PROGRESS_STATE_MAX = 200;
/** 「这次工具调用算不算写入」的工具名（**宁可多算，不可少算**）。 */
const IDLE_WRITE_TOOL_NAMES = new Set([
    'write', 'write_file', 'writefile', 'create_file', 'createfile', 'append_file',
    'edit', 'edit_file', 'str_replace', 'apply_patch', 'patch', 'move', 'move_file',
    'rename', 'mkdir', 'rm', 'rmdir', 'delete', 'delete_file', 'remove', 'remove_file',
    'save', 'save_file', 'touch', 'chmod',
    // shell / 终端类：认得出是只读就不算写入，认不出就算写入（见 idleShellLooksReadOnly）。
    'bash', 'ops_bash', 'sh', 'shell', 'pwsh', 'powershell', 'terminal', 'terminal_open',
    'exec', 'exec_command', 'run_command',
    // 版本控制类（add / commit / checkout 都会改工作区）。
    'git', 'git_commit', 'commit', 'checkout', 'merge', 'rebase',
    // 代理调用：它能调任何工具（可能包含写入）⇒ 当写入算。
    'dynamic_tools_invoke',
]);

/**
 * 取（必要时新建）这个会话的「无进展」状态。
 *
 * @param {string} sessionId 会话 id。
 * @returns {object|null} 状态记录；会话 id 取不到 ⇒ null。
 */
function idleNoProgressRecord(sessionId) {
    const id = String(sessionId ?? '').trim();
    if (id === '') return null;
    const existing = idleNoProgressState.get(id);
    if (existing) {
        // 刷新插入顺序（Map 按插入序遍历）⇒ 淘汰时先淘汰最久没动的那个。
        idleNoProgressState.delete(id);
        idleNoProgressState.set(id, existing);
        return existing;
    }
    const fresh = {
        rounds: 0,          // 连续无进展轮数（上一轮的值）
        doneSig: '',        // 上一轮「已打勾里程碑」的签名
        pendingCount: 0,    // 上一轮待答问题数
        askHits: 0,         // 累计 ask 成功调用次数
        askHitsSeen: 0,     // 上一轮测量时的 askHits
        writeHits: 0,       // 累计写入型工具成功次数
        writeHitsSeen: 0,   // 上一轮测量时的 writeHits
        gitSig: '',         // 上一轮工作区 git 指纹
    };
    idleNoProgressState.set(id, fresh);
    while (idleNoProgressState.size > IDLE_NO_PROGRESS_STATE_MAX) {
        const oldest = idleNoProgressState.keys().next();
        if (oldest.done === true) break;
        idleNoProgressState.delete(oldest.value);
    }
    return fresh;
}

/**
 * 「已打勾里程碑」的签名 —— 用来判「这一轮有没有新打勾的里程碑」。
 *
 * @param {Array<object>} milestones 里程碑数组。
 * @returns {string} 签名（空串 = 一个都没打勾）。
 */
export function idleMilestoneDoneSignature(milestones) {
    const list = Array.isArray(milestones) ? milestones : [];
    const keys = [];
    for (const one of list) {
        if (!one || typeof one !== 'object') continue;
        if (one.done !== true) continue;
        const id = String(one.id ?? '').trim();
        const title = String(one.title ?? '').trim();
        keys.push(id !== '' ? id : title);
    }
    keys.sort();
    return keys.join('|');
}

/**
 * 这条 shell 命令看起来是不是**只读**。
 *
 * ★ 口径：**认得出是只读 ⇒ 不算写入；认不出 ⇒ 当写入算**。
 *   方向很重要：多算写入 = 计数归零 = 不停（宁漏不误停）；
 *   少算写入 = 计数照涨 = 可能误停一个正在干活的会话。
 *
 * @param {string} command 命令原文。
 * @returns {boolean} true = 只读。
 */
export function idleShellLooksReadOnly(command) {
    const text = String(command ?? '').trim();
    if (text === '') return false;
    // ★ 有重定向 / 管道到文件 / 明确的改写动作 ⇒ 一律当写入。
    if (/(>>|>|\|\s*tee\b|\btee\b|\brm\b|\bmv\b|\bcp\b|\bmkdir\b|\btouch\b|\bsed\s+-i\b|\bpatch\b|\bchmod\b|\bchown\b|\bgit\s+(add|commit|checkout|merge|rebase|apply|reset|stash|rm|mv|clean)\b|\bSet-Content\b|\bOut-File\b|\bAdd-Content\b|\bNew-Item\b|\bRemove-Item\b|\bCopy-Item\b|\bMove-Item\b)/i.test(text)) {
        return false;
    }
    return /^\s*(git\s+(status|diff|log|show|branch|remote|rev-parse|ls-files|describe|blame)\b|ls\b|dir\b|cat\b|type\b|head\b|tail\b|grep\b|rg\b|find\b|fd\b|wc\b|pwd\b|cd\b|which\b|where\b|echo\b|node\s+--version\b|npm\s+(ls|view|outdated)\b)/i.test(text);
}

/**
 * 这次工具调用算不算「有写入结果」。
 *
 * @param {string} tool 工具名。
 * @param {any} execution 宿主给的执行信息（用来取命令原文）。
 * @returns {boolean}
 */
export function idleToolCountsAsWrite(tool, execution) {
    const name = String(tool ?? '').trim().toLowerCase();
    if (name === '') return false;
    // ★ 插件自己的工具（goal / milestone / note）**不算写入**：它们只动账本。
    //   插件自己的工具（goal / milestone / note）都只动账本 ——
    //   把它算成进展，计数永远归零，新判据在真机上就永远不触发。
    if (name.startsWith('goal_')) return false;
    if (!IDLE_WRITE_TOOL_NAMES.has(name)) return false;
    if (/^(bash|ops_bash|sh|shell|pwsh|powershell|terminal|terminal_open|exec|exec_command|run_command)$/.test(name)) {
        const args = toolCallArgs(execution);
        const command = String(args?.command ?? args?.cmd ?? args?.script ?? '');
        return !idleShellLooksReadOnly(command);
    }
    return true;
}

/**
 * 记一次工具活动（写入型工具成功调用 / ask 成功调用）—— 按会话累加。
 *
 * ★ 只在**成功**分支记（失败的工具调用什么都没改成，不算进展）。
 *
 * @param {string} sessionId 会话 id。
 * @param {string} tool 工具名。
 * @param {any} execution 宿主给的执行信息。
 */
export function noteIdleToolActivity(sessionId, tool, execution) {
    const rec = idleNoProgressRecord(sessionId);
    if (!rec) return;
    const name = String(tool ?? '').trim().toLowerCase();
    if (name === GOAL_ASK_TOOL_NAME) {
        rec.askHits += 1;
        return;
    }
    if (idleToolCountsAsWrite(name, execution)) {
        rec.writeHits += 1;
    }
}

/**
 * 工作区的「有没有被改动」指纹（git 口径：未提交改动 + 最新提交）。
 *
 * ★ 只读命令，绝不碰用户的仓库（与 src/debts.js 的 gitStatusPorcelain 同一套口径）。
 * ★ 取不到（不是 git 仓库 / 没装 git / 超时）⇒ 返回空串 ⇒ 这条信号**不参与判定**
 *   （fail-open：宁可少一条信号，也绝不因为读不到就误判空转）。
 *
 * @param {string} workspaceRoot 工作区根目录。
 * @returns {string} 指纹（空串 = 取不到）。
 */
export function idleWorkspaceGitSignature(workspaceRoot) {
    const root = String(workspaceRoot ?? '').trim();
    if (root === '') return '';
    try {
        const status = execFileSync('git', ['status', '--porcelain'], {
            cwd: root,
            encoding: 'utf8',
            timeout: 3000,
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
        });
        const head = execFileSync('git', ['log', '-1', '--format=%H'], {
            cwd: root,
            encoding: 'utf8',
            timeout: 3000,
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
        });
        return String(status ?? '').trim() + '\n#head=' + String(head ?? '').trim();
    } catch {
     // degrade: 读不到 ⇒ 这一格退成空串（降级）
        return '';
    }
}

/**
 * 量一次「本轮有没有进展」，并把**连续无进展轮数**算出来。
 *
 * ★ 三条口径（**同时不成立**才算「本轮无进展」）：
 *   ① 没有新打勾的里程碑：doneSig 与上一轮不同 ⇒ 有进展；
 *   ② 没有新的 ask 挂起：待答问题数增加 **或** 本轮真的调过 ask ⇒ 有进展；
 *   ③ 没有新的工具写入结果：写入型工具成功次数增加 **或** 工作区 git 指纹变了 ⇒ 有进展。
 *   三条都不成立 ⇒ 连续无进展轮数 +1；任何一条成立 ⇒ 归零。
 *
 * ★ fail-open：任何异常 ⇒ rounds = 0（= 不启用新判据），绝不误判空转。
 *
 * @param {string} sessionId 会话 id。
 * @param {{milestones?: Array<object>, pendingCount?: number, workspaceRoot?: string}} input
 * @returns {{rounds: number, progressed: boolean, milestone: boolean, ask: boolean, write: boolean, note: string}}
 */
export function measureIdleNoProgress(sessionId, { milestones = [], pendingCount = 0, workspaceRoot = '' } = {}) {
    try {
        const rec = idleNoProgressRecord(sessionId);
        if (!rec) return { rounds: 0, progressed: false, milestone: false, ask: false, write: false, note: 'no-session' };
        const doneSig = idleMilestoneDoneSignature(milestones);
        const pending = Number.isFinite(Number(pendingCount)) ? Number(pendingCount) : 0;
        const gitSig = idleWorkspaceGitSignature(workspaceRoot);
        const milestoneProgress = doneSig !== rec.doneSig;
        const askProgress = pending > rec.pendingCount || rec.askHits > rec.askHitsSeen;
        const writeProgress = rec.writeHits > rec.writeHitsSeen || (gitSig !== '' && gitSig !== rec.gitSig);
        const progressed = milestoneProgress || askProgress || writeProgress;
        const rounds = progressed ? 0 : rec.rounds + 1;
        // 存下这一轮的基线（下一轮拿它比）。
        rec.rounds = rounds;
        rec.doneSig = doneSig;
        rec.pendingCount = pending;
        rec.askHitsSeen = rec.askHits;
        rec.writeHitsSeen = rec.writeHits;
        if (gitSig !== '') rec.gitSig = gitSig;
        return { rounds, progressed, milestone: milestoneProgress, ask: askProgress, write: writeProgress, note: '' };
    } catch (error) {
        // ★ fail-open：量不出来 ⇒ 传 0（= 不启用新判据），绝不误判空转。
        return { rounds: 0, progressed: false, milestone: false, ask: false, write: false, note: 'error:' + String(error?.message ?? error).slice(0, 80) };
    }
}

/**
 * ★★★ v5（0.5.0）/ P3-2（M1）：**每轮有没有进展 —— 从动作账本归约**。
 *
 * ★ 为什么要有它（t18 的 M1 归约）：
 *   老口径靠**模型上报轮次**（那个动作已随旧工具下线），
 *   于是「连续几轮没进展」只能退回到内存计数器（重启即清零、跨轮不可比）。
 *   现在改成**从 kind='action' 的账本条目自己算**：
 *   ① 每轮的动作条目按 turn 分组；
 *   ② 每组用 {@link roundEvidenceFromActions} 折算证据（写文件 / 改动命令 / 新文件 / 测试读数变化…）；
 *   ③ 没有模型申报 ⇒ 声明值由**证据自己决定**（有进展证据 = progressed，没有 = no-progress），
 *      再交给 {@link judgeRoundVerdict} 统一口径（将来模型也申报了，走同一条判定）；
 *   ④ 最后用 {@link roundStreak} 数出「末尾连续未进展」的轮数。
 *
 * ★ 只读账本条目、不写任何东西（纯函数）；拿不到条目就返回空数组（fail-open）。
 *
 * @param {Array<object>} entries 账本条目（时间正序）。
 * @returns {Array<object>} 每轮一条：{turn, outcome, effectiveOutcome, evidence, verdict}
 */
export function roundsFromActionLedger(entries = []) {
    const actions = (Array.isArray(entries) ? entries : [])
        .filter((one) => one && typeof one === 'object' && one.kind === 'action');
    const byTurn = new Map();
    for (const one of actions) {
        const turn = Number(one?.turn ?? 0);
        if (!Number.isFinite(turn)) continue;
        const list = byTurn.get(turn) ?? [];
        list.push(one);
        byTurn.set(turn, list);
    }
    return [...byTurn.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([turn, list]) => {
            const evidence = roundEvidenceFromActions(list);
            const positive = Number(evidence.writes || 0) + Number(evidence.edits || 0)
                + Number(evidence.commandsChanged || 0) + Number(evidence.goalWrites || 0)
                + Number(evidence.newFiles || 0) + Number(evidence.testReadings || 0);
            const declared = positive > 0 ? 'progressed' : 'no-progress';
            const verdict = judgeRoundVerdict({ declaredOutcome: declared, evidence });
            return {
                turn,
                intent: '',
                outcome: declared,
                effectiveOutcome: verdict.effectiveOutcome,
                evidence: verdict.evidence,
                verdict: verdict.verdict,
            };
        });
}

/**
 * ★★★ v5 / P3-2（M1）：「连续未进展轮数」——**从动作账本**归约（活消费者的读数）。
 *
 * ★ 活消费者：index.js 的空转哨兵接线（pre-step 里量 noProgressRounds 那处）读它，
 *   把「模型不再上报 round」这件事补上 —— 计数从**账本里的动作**来，重启也读得回来。
 *
 * @param {Array<object>} entries 账本条目（时间正序）。
 * @returns {{streak:number, intent:string}}
 */
export function noProgressStreakFromActions(entries = []) {
    return roundStreak(roundsFromActionLedger(entries));
}

/**
 * ★★ 2026-12-15（t10，用户拍板）：这个会话名下**还有几个子代理正在跑**？
 *
 * ★★ 2026-12-16（t28，用户纠正）：**这是等待态的唯一来源**。不再有「最近 N 分钟内有团队派活类调用
 *   ⇒ 等待」的时间窗（也不再有等待预算），也不看团队任务状态 —— 只看这个接口读到的实时运行状态。
 *   读不到 / 抛错 / 非树根会话 ⇒ `running: null` ⇒ 调用方按「不算等待」处理（fail-open）。
 *
 * ★ 口径 = **宿主提供的子代理运行状态**（一套覆盖所有团队协作形态，**不认任何生态名**）：
 *   ① `ctx.subagents.rootOf(agent)` → 这个 agent 所在**子代理树**的根；
 *   ② `ctx.subagents.listDescendants(root.id, signal)` → 整棵树的条目（**异步**）；
 *   ③ 逐条看**实时** agent 状态：`ctx.agents.get(entry.id)?.status === 'running'`
 *      （running = 正在干活 / 有回合在执行；inactive = 没有回合在执行）。
 *      ★ **diagnostic 行**（读不到的分支）跳过。
 *   ★ 树根**不算**（它就是本会话的主 agent）⇒ 主会话自己在跑不会把每一轮都算成等待。
 * ★ 为什么不用「任务状态」：任务可能永远完不成（卡死的 pending 会永远等）⇒ 不能当等待的依据。
 * ★ 读不到 / 抛错 ⇒ 返回 `running: null`（**不冒充等待**），并把原因带出去（`reason`）。
 *
 * ★★ t16（真机发现 H）：**只有树根会话（主会话 / 根 agent）才采用这个来源**。
 *   · 病根：`rootOf(agent)` 对**成员会话**也返回**整个团队的树根**（主会话），
 *     而 `listDescendants(root.id)` 会把**该成员的兄弟以及它自己**都列出来；
 *     成员执行回合时**它自己**的 status 也是 'running' ⇒ 成员会话每次收尾都看到
 *     「还有 N 个子代理正在跑」⇒ **永远 waiting** ⇒ 它自己的空转判定被完全压制
 *     （真机读数：新成员会话 turn 1 判 waiting，第 1 次提示没给出去）。
 *   ⇒ 加一道门：**当前 agent 就是这棵树的树根**（`rootOf(agent).id === agent.id`）
 *     才采用；**非根会话（成员 / 子代理 / 派生会话）一律返回 null**（不采用该来源）
 *     ⇒ 它们照原样走其它层判定（层3 证据式重复等），自己的空转提示不会被压制。
 *
 * @param {{ctx?: any, agent?: any, sessionId?: string, signal?: any}} input 宿主上下文 + 本回合的活 agent
 *   （`sessionId` = 本回合的会话 id —— 宿主里 agent 的 id 就是它的 session id，
 *   所以拿它当「当前会话是谁」的**可靠来源**；agent 对象没暴露 id 时用它兜底）。
 * @returns {Promise<{running: number|null, entries: number, reason: string}>}
 */
export async function readRunningSubagents({ ctx, agent, sessionId = '', signal = null } = {}) {
    const none = { running: null, entries: 0, reason: '' };
    try {
        if (!agent || typeof agent !== 'object') {
            return { ...none, reason: '取不到活 agent ⇒ 不算等待' };
        }
        const subagents = serviceOf(ctx, 'subagents');
        if (!subagents
            || typeof subagents.rootOf !== 'function'
            || typeof subagents.listDescendants !== 'function') {
            return { ...none, reason: '宿主没有子代理服务 ⇒ 不算等待' };
        }
        const root = subagents.rootOf(agent);
        const rootId = String(root?.id ?? root?.sessionId ?? '');
        if (rootId === '') return { ...none, reason: '取不到子代理树根 ⇒ 不算等待' };
        // ★★ t16（真机发现 H）：**只有树根会话才采用这个来源** ——
        //   成员 / 子代理会话的树根是**主会话**，而后代列表里含**它自己和它的兄弟**；
        //   它自己执行回合时 status 也是 'running' ⇒ 它会永远 waiting ⇒
        //   自己的空转判定被完全压制（真机读数：新成员会话 turn 1 判 waiting、没给第 1 次提示）。
        //   ⇒ 非根会话**一律不采用**（返回 null ⇒ 照原样走其它层判定）。
        //   ★ agent 对象没暴露 id 时用**本回合的会话 id**兜底（宿主里 agent 的 id 就是 session id）。
        const agentId = String(agent?.id ?? agent?.sessionId ?? agent?.session?.id ?? sessionId ?? '').trim();
        if (agentId === '' || agentId !== rootId) {
            return {
                ...none,
                reason: '当前会话不是子代理树的根（成员 / 子代理会话）⇒ 不采用「子代理在跑 ⇒ 等待」这条',
            };
        }
        const listed = await subagents.listDescendants(rootId, signal);
        const entries = Array.isArray(listed) ? listed : [];
        const agentsService = serviceOf(ctx, 'agents');
        let running = 0;
        for (const entry of entries) {
            const id = String(entry?.id ?? '').trim();
            if (id === '') continue;                                   // ★ diagnostic 行（没有 id）跳过
            if (entry?.kind === 'diagnostic' || entry?.diagnostic === true) continue;   // ★ diagnostic 行跳过
            // ★★ t13（G-D）：**显式排除树根** —— 宿主文档说 listDescendants 列的是**后代**
            //   （不含根），但我们**不把这条假设当保证**：万一某版本把根也列出来，
            //   根就是本会话自己（它当然在跑）⇒ 会被算成「有子代理在跑」⇒ 主会话永远等待。
            if (id === rootId) continue;                              // ★ 树根不算（防御）
            const live = typeof agentsService?.get === 'function' ? agentsService.get(id) : null;
            if (String(live?.status ?? '') === 'running') running += 1;
        }
        return { running, entries: entries.length, reason: '' };
    } catch (error) {
        // degrade: 读子代理状态失败 ⇒ 返回 null（**不冒充等待**），调用方按「不算等待」处理并写日志
        return {
            running: null,
            entries: 0,
            reason: '子代理状态读取失败（' + String(error?.message ?? error) + '）⇒ 不算等待',
        };
    }
}

// ── ★★ 2026-11-26：调整记录（`data/<目标id>/changelog.md`）落盘 ──────────────
//
// ★ 这个功能**早就写好了**（`writeChangelogDoc` 在 src/changelog-store.js 第 212 行，
//   `buildChangelog` 在 src/changelog.js 第 284 行），但**全仓零调用点** ——
//   面板那个「调整记录」按钮打开的永远是**内存台账**，文件从来没被写过。
//   本段就是把它**接上**。

/**
 * 插件根目录（**插件自己的**目录 —— 调整记录就落在 `<插件目录>/data/<目标id>/`）。
 *
 * ★ 与 `src/tools.js`（第 296 行）、`src/state-route.js`（第 1678 行）里的
 *   `PLUGIN_ROOT` **同一套算法**（写文档与读文档必须是同一个目录）。
 *   那两处是模块内私有常量、不导出；本单只许改 `src/index.js`，
 *   所以这里按**同一套算法**再推一次 —— 三处必须永远指向同一个目录。
 */
const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * 会改**契约**的工具 —— 只有它们成功后，账本里才可能多出一条 `declare` / `amend`。
 *
 * ★ 为什么是这两个（而不是 `GOAL_UPDATE_TOOLS` 那一整串）：
 *   `goal_milestone` 的 accept（勾一条）、`goal_lifecycle` 的 complete（收尾）
 *   落进账本的 kind 分别是 `accept` / `complete` ——
 *   `buildChangelog` **默认不收**这两类（调整记录只记「契约变更」，进度不算变更），
 *   它们成功后文件内容根本不会变 → 触发同步也是白触发。
 *   ★★★ t168/N11：旧注释里写的「`goal_route` 要收，它的 append / replace 会写 amend」已经作废 ——
 *   那个工具在 0.5.0 里**不存在**；现在会写 `amend` 的只有 `goal_lifecycle` 的 declare / amend
 *   （具体哪一条路由 `shouldSyncChangelog` 按 action 判）。
 */
export const CHANGELOG_SYNC_TOOLS = Object.freeze([
    // ★★★ v5（0.5.0）/ P3-1：4 工具 13 动作之后，只有 `goal_lifecycle`（declare / amend）
    //   与 `goal_milestone`（add）会改契约。
    //   ★ 这里只登记「这个工具**可能**改契约」；具体哪条路要看 shouldSyncChangelog ——
    //     光按工具名判会让 complete / status 白落一次盘。
    'goal_lifecycle',
    'goal_milestone',
]);



/**
 * 这次调用**要不要**触发调整记录落盘（changelog.md）。
 *
 * ★ 为什么需要这个函数（task-A-4）：CHANGELOG_SYNC_TOOLS 判的是「**这个工具**会不会改契约」，
 *   但 goal_lifecycle 一个入口干两件事：declare 改契约（要落盘）、complete 只落完成记录
 *   （**不该**落盘）。光按工具名判 → complete 也会白落一次盘（写盘是纯 IO，
 *   还会让文件的 mtime 乱跳 —— 面板按 mtime 判「文档是不是过期」）。
 * ★ t154：`abandon` 这个动作**已经不存在**（0.5.0 的 goal_lifecycle 只有
 *   declare / amend / complete / status 四个动作），旧注释里提到它是历史残留。
 *
 * ★ 判据（**按 action**，不是按工具名）：
 *   - `goal_lifecycle` → 只有 action === 'declare' / 'amend' 才落盘（complete / status 不落）；
 *   - 名单里其它工具（`goal_milestone` / `goal_note` / `goal_ask`）→ 不落盘。
 *   ★★★ t173/K8：旧注释在这里写「goal / goal / goal_route → 照旧落盘」——那几个名字已删除，
 *   且现在的口径是**按 action 判**，不是按工具名整串落盘。
 *
 * @param {string} tool 工具名。
 * @param {Record<string, any>} [args] 这次调用的参数（要读 action）。
 * @returns {boolean}
 */
export function shouldSyncChangelog(tool, args = null) {
    const name = String(tool ?? '').trim();
    if (!CHANGELOG_SYNC_TOOLS.includes(name)) return false;
    // ★★★ v5（0.5.0）/ P3-1：goal 的 declare / amend 改契约 → 落盘；complete / status 不改契约。
    if (name === 'goal_lifecycle') {
        const action = String(args?.action ?? '').trim();
        return action === 'declare' || action === 'amend';
    }
    // ★★★ v5：milestone 的 add 新增一条验收承诺 ⇒ 改契约（accept / waive / list 不改）。
    if (name === 'goal_milestone') {
        return String(args?.action ?? '').trim() === 'add';
    }
    return true;
}

/**
 * 调整记录（`changelog.md`）的**文件正文** —— 内容比对的基准。
 *
 * ★ 与 `writeChangelogDoc` 内部的口径**逐字一致**（同一批 `formatChangelogLine`、
 *   同一个「空 → 空串，否则每行后面补一个 \n」的拼法）。
 *   比对的是**内容**不是行数：行数一样但其中一行改了，也必须重写。
 *
 * @param {any[]} entries `buildChangelog` 的输出。
 * @returns {string}
 */
export function changelogTextOf(entries) {
    const list = Array.isArray(entries) ? entries : [];
    const lines = list.map((entry) => formatChangelogLine(entry));
    return lines.length === 0 ? '' : `${lines.join('\n')}\n`;
}

/**
 * 某个目标的调整记录文件路径（`<插件目录>/data/<目标id>/changelog.md`）。
 *
 * ★ 用 `goalDirPath`（changelog-store.js 导出的那个）算 —— **不自己拼路径**，
 *   否则两边的目录口径迟早漂（写文档与读文档必须是同一个目录）。
 *
 * @param {string} pluginRoot
 * @param {string} goalId
 * @returns {string} 目录 / 目标 id 不合法时返回空串。
 */
export function changelogFilePathOf(pluginRoot, goalId) {
    const dir = goalDirPath(pluginRoot, goalId);
    return dir === '' ? '' : path.join(dir, CHANGELOG_FILE_NAME);
}

/**
 * 把某个目标的**调整记录**同步到 `data/<目标id>/changelog.md`。
 *
 * ★ 数据流：账本 events → `buildChangelog`（纯函数）→ `writeChangelogDoc`（原子写）。
 *   **和面板同一个数据源**（账本条目）—— 面板那条「调整记录」浮层读的就是台账。
 *
 * ★ 为什么要**内容比对**（而不是每次都写）：
 *   写盘是纯 IO（读盘 + 比对 + 临时文件 + 改名）。台账可能连续几十轮没改契约，
 *   每次都写一遍既慢，又会让文件的 mtime 乱跳（面板按 mtime 判「文档是不是过期」）。
 *   所以：**内容一样 → 一个字节都不写**。
 *
 * ★ 失败绝不影响主流程：整块 try/catch，只 `logger.warn`
 *   （写不出调整记录不该让 `goal_lifecycle` 报错）。
 *
 * @param {string} goalId 目标 id（= 会话 id，与 `goalIdOf` 同一口径）。
 * @param {{history?: (id: string) => Promise<any[]>}} ledger 账本（读历史用）。
 * @param {{pluginRoot?: string, logger?: any}} [options]
 * @returns {Promise<{file: string, written: boolean}|null>}
 *   null = 没什么可记的（一条契约变更都没有）；
 *   `written:true` = 这次真的写了盘；
 *   `written:false` + `file` 非空 = 内容没变（没写）；`file` 为空串 = 写失败了。
 */
export async function syncChangelogDoc(goalId, ledger, options = {}) {
    const logger = options?.logger ?? console;
    const pluginRoot = typeof options?.pluginRoot === 'string' && options.pluginRoot.trim() !== ''
        ? options.pluginRoot
        : PLUGIN_ROOT;
    const id = typeof goalId === 'string' ? goalId.trim() : '';
    if (id === '') return null;
    try {
        const history = await ledger?.history?.(id);
        const entries = Array.isArray(history) ? history : [];
        const changelog = buildChangelog(entries);
        // ★ 一条契约变更都没有 → 没什么可记的，**不写空文件**
        //   （面板上对应的是「还没有调整记录」，不是一个空文件）。
        if (changelog.length === 0) return null;
        const file = changelogFilePathOf(pluginRoot, id);
        if (file === '') return null;
        // ★ 内容比对：一样就不写（幂等 + 不做无谓的 IO）。
        let current = null;
        try {
            current = fs.readFileSync(file, 'utf8');
        } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            current = null; // 文件还不存在（或读不出来）→ 当成「没有」→ 写。
        }
        if (current === changelogTextOf(changelog)) return { file, written: false };
        const written = writeChangelogDoc(id, changelog, { pluginRoot, logger });
        return { file: written ?? '', written: written !== null };
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
        logger?.warn?.(`[dsh-goal-contract] 调整记录落盘失败（按没写处理）: ${error?.message ?? error}`);
        return null;
    }
}

/**
 * 目标超过 100 字时才补的那一句（用户 2026-11-15 定稿口径）。
 *
 * ★ 口径：**没超长就一个字都不提** —— 每轮念「目标要压短」会变成背景噪音，
 *   模型对重复的流程提示会形成免疫力（这正是 firstGoalGuideText 注释里写过的教训）。
 * ★ 为什么放**模块级**（不在 apply() 里）：测试要能直接 import 它验三条边界；
 *   注入点（apply 内）调的是**同一个**函数 —— 只有一份真相。
 * @param {any} contract 会话契约（可能是 null / {}）。
 * @returns {string} 超长时的提示文本；没超长返回空串。
 */
export const objectiveOverLimitText = (contract) => {
    const objective = String(contract?.objective ?? '').trim();
    const length = Array.from(objective).length;
    if (length <= OBJECTIVE_MAX_CHARS) return '';
    return `当前目标 ${length} 字，超过 ${OBJECTIVE_MAX_CHARS} 字上限 —— 用 goal_lifecycle({ action: "amend", reason: "…" }) 压成一句话，细节挪进里程碑。`;
};


// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t150：隐式占用表整套**已删除**（2026-12-11 用户明确要求「这三个都删掉」）
// ═══════════════════════════════════════════════════════════════════════════
//
// ★ 原来这里是一整块「写文件时自动登记占用 + 冲突就给一条提示」的东西：
//   进程内的占用表、按路径归一化、占用者查询、提示队列、提示文案、
//   以及把「显式 claim 过的路径」也并进来算的那段 —— 十来个导出函数。
// ★ 为什么整块删掉（用户 2026-12-11 拍板，这是**一次明确授权的行为变更**）：
//   写文件时**不再**登记占用、**不再**提示「这个文件好像有人在弄」。
//   真机上一周 0 命中：旧 claim 工具下线之后，这张表只剩测试往里写。
// ★ 连名字一起删：本注释**不写那些旧名字**（全仓搜旧名字必须 0 命中）。
// ★ 不许留空壳 / 兼容别名 / 「新表优先、旧表兜底」：这条行为已经没有了，
//   留一个空函数只会让下一个会话以为它还在（§16：删掉机制，连名字一起删）。
// ★ 与写锁（跨会话单锁 / 任务终结释放 / 安全阀 / 派活时登记锁范围）**无关**：
//   那套账一行没动（判据是「持有者还在不在」，与占用提示不是一回事）。

/**
 * 「欠账提醒」的触发判据（2026-11-26 用户决策）。
 *
 * ★ 为什么要改这条：欠账提醒以前是「有未清欠账就每 3 轮贴一次」（方案 C），
 *   用户原话：「现在它每轮都冒出来很烦，应该只在『目标全部做完』那一刻汇总一次。」
 *   → 触发点改成**目标全部里程碑完成的那一刻**，汇总一次就收口。
 *
 * ★ 纯函数：输入是（契约 / 完成度 / 未清欠账 / 本会话是否已提醒过），
 *   输出是「要不要提醒 + 提醒文案」。**没有副作用** —— 判定口径不随调用次数漂移。
 *
 * ★ 判据四条（缺一不可）：
 *   ① 本会话已汇总过 → 不再重复（进程内会话态，见 apply 里的 debtSummaryReminded）。
 *   ② 没有契约 → 没有「目标」，也就没有「目标做完」那一刻 → 不提醒。
 *   ③ 目标还没全部做完 → **任务进行中不冒**（这一条是本次改动的核心）。
 *   ④ 一条欠账都没有 → 「还有 0 条没清」没人想看 → 不提醒。
 *
 * ★ 完成度口径：`completion.completed` 由 ledger.js 的 goalCompletion 给出
 *   （全仓唯一的判据：状态是 complete **或** 每一条验收都做完）。
 *
 * @param {{contract?: any, completion?: any, debts?: any[], now?: number, alreadyReminded?: boolean}} input
 * @returns {{remind: boolean, reason: string, count: number, text: string}}
 */
export function buildDebtCompletionReminder({
    contract = null,
    completion = null,
    debts = [],
    now = Date.now(),
    alreadyReminded = false,
} = {}) {
    const open = openDebts(Array.isArray(debts) ? debts : []);
    const skip = (reason) => ({ remind: false, reason, count: open.length, text: '' });
    if (alreadyReminded === true) return skip('already-reminded');
    if (!contract) return skip('no-contract');
    if (completion?.completed !== true) return skip('goal-in-progress');
    if (open.length === 0) return skip('no-open-debts');
    return {
        remind: true,
        reason: 'goal-completed',
        count: open.length,
        text: buildDebtBriefing(open, now),
    };
}

/**
 * 造「文本重复被拦下」那条**异常提醒**的载荷（纯函数，零依赖）。
 *
 * ★ 为什么单独拎出来（2026-11-28，用户原话「代码原本的设计是拦截了要暴露在前端」）：
 *   ① 记录**怎么写**与**怎么写进账本**分开 —— 写进账本那一段在 `apply()` 里（要账本服务），
 *      这一段是纯计算，可以被直接验（临时脚本 / 真机都能调）。
 *   ② 写进账本之后它会出现在面板的「异常提醒（纯提醒，不用处理）」那一组
 *      （client.js 的 DASHBOARD_ANOMALY_GROUP_TITLE）—— 这是**唯一**一条
 *      「拦了但聊天区看不见」的闸的可见出口。
 *
 * ★ detail 的字段**可能缺**（`count` / `unit` / `kind` 都可能没有）——
 *   一律容错，绝不因为字段缺失抛错（抛错会连累流内截断）。
 *
 * @param {{count?: number, unit?: string, kind?: string}} [detail] 命中详情。
 * @returns {{type: string, content: string, evidence: string, dueHint: string, check: string}}
 */
export function buildTextRepeatAnomalyRecord(detail) {
    const rawCount = Number(detail?.count);
    const countText = Number.isFinite(rawCount) && rawCount > 0
        ? String(Math.floor(rawCount))
        : '?';
    const rawUnit = typeof detail?.unit === 'string' ? detail.unit : '';
    const unitText = rawUnit.trim() === '' ? '' : rawUnit.slice(0, 40);
    const kindText = String(detail?.kind ?? '').trim();
    const content = `文本重复被拦截（已截断本轮）：同一段输出连续重复已达上限 ${countText} 次（到这个数就截断，不是总共只重复了这么多次）`
        + (unitText !== '' ? `，重复内容「${unitText}」` : '')
        + '。'
        + '这条是纯提醒：不用清账、不挡收尾；想处理可以自行处理。';
    const evidence = `llm/stream（文本重复检测）：连续重复已达上限 ${countText} 次（配置阈值）`
        + (unitText !== '' ? `，样本「${unitText}」` : '')
        + (kindText !== '' ? `，类型 ${kindText}` : '');
    return {
        type: ANOMALY_KIND,
        content,
        evidence,
        dueHint: '',
        check: TEXT_REPEAT_ANOMALY_CHECK_ID,
    };
}

/**
 * 造「文本重复**软提醒**」那条异常提醒的载荷（纯函数，零依赖）。
 *
 * ★ 用户 2026-12-08 口径：「先注入提醒，提醒无效再拦截」——
 *   连续重复到「阈值 - 5」时先提醒一次；这一条就是**用户看得见的那份痕迹**。
 * ★ 与 {@link buildTextRepeatAnomalyRecord}（已经截断那条）**分开**：
 *   那一条说的是「已截断本轮」；这一条说的是「还没截断，只是提前提醒」。
 *   混成一条会让面板说「已强制打断」而实际什么都没打断。
 *   ⇒ check id 也分开（`text-repeat-warning`）——
 *     红条只认 client.js 的 INTERRUPT_CHECK_IDS 那四个 id ⇒ 这条**不进红条**，
 *     只落在面板「异常提醒（纯提醒，不用处理）」那一组。
 *
 * ★ `content` **故意不含数字**（不含次数、不含阈值）：
 *   去重键是 content ⇒ 文案稳定 ⇒ 同一个会话里反复触发只记**一条**，不刷屏。
 *   具体次数放在 `evidence` 里（那里不进去重键，但留着能核对）。
 *
 * @param {{count?: number, unit?: string, kind?: string, soft?: number, limit?: number}} [detail]
 * @returns {{type: string, content: string, evidence: string, dueHint: string, check: string}}
 */
export function buildTextRepeatSoftWarningRecord(detail) {
    const rawCount = Number(detail?.count);
    const countText = Number.isFinite(rawCount) && rawCount > 0
        ? String(Math.floor(rawCount))
        : '?';
    const rawLimit = Number(detail?.limit);
    const limitText = Number.isFinite(rawLimit) && rawLimit > 0
        ? String(Math.floor(rawLimit))
        : '?';
    const rawUnit = typeof detail?.unit === 'string' ? detail.unit : '';
    const unitText = rawUnit.trim() === '' ? '' : rawUnit.slice(0, 40);
    const kindText = String(detail?.kind ?? '').trim();
    const content = '文本重复预警（**还没截断**）：同一段输出已经连续重复到接近上限了，'
        + '已提醒模型收住；如果继续重复到上限，这一轮会被直接截断。'
        + '这条是纯提醒：不用清账、不挡收尾；想处理可以自行处理。';
    const evidence = `llm/stream（文本重复检测·软提醒）：连续重复已达 ${countText} 次`
        + (limitText !== '?' ? `（上限 ${limitText} 次，还差 ${Math.max(0, Number(limitText) - Number(countText))} 次就截断）` : '')
        + (unitText !== '' ? `，样本「${unitText}」` : '')
        + (kindText !== '' ? `，类型 ${kindText}` : '');
    return {
        type: ANOMALY_KIND,
        content,
        evidence,
        dueHint: '',
        check: TEXT_REPEAT_WARNING_CHECK_ID,
    };
}

/**
 * 造**给模型看**的那条软提醒文案（纯函数，零依赖）。
 *
 * ★ 这段话会进模型的上下文（下一轮 pre-step 注入），所以按「原则 → 后果 → 可执行判据」写：
 *   ① 事实：已经连续重复多少次了、还差几次会被截断；
 *   ② 后果：继续重复 ⇒ 这一轮被截断；
 *   ③ 动作：现在就收住；必须保留的内容换个说法或只留一份。
 * ★ **不许**写「已打断本轮」「已强制打断」—— 软提醒时什么都没打断，
 *   说没发生的事会让模型以为自己已经被拦了（真机口径：提示必须与事实一致）。
 *
 * @param {{count?: number, unit?: string, kind?: string, soft?: number, limit?: number}} [detail]
 * @returns {string}
 */
export function buildTextRepeatSoftWarningNote(detail) {
    const rawCount = Number(detail?.count);
    const countText = Number.isFinite(rawCount) && rawCount > 0 ? String(Math.floor(rawCount)) : '?';
    const rawLimit = Number(detail?.limit);
    const limitText = Number.isFinite(rawLimit) && rawLimit > 0 ? String(Math.floor(rawLimit)) : '?';
    const rawUnit = typeof detail?.unit === 'string' ? detail.unit : '';
    const unitText = rawUnit.trim() === '' ? '' : rawUnit.slice(0, 40);
    const remaining = (Number.isFinite(rawLimit) && Number.isFinite(rawCount) && rawLimit > rawCount)
        ? String(Math.floor(rawLimit - rawCount))
        : '';
    return `【轮次控制·预警】刚才那段输出已经连续重复 ${countText} 次了`
        + (limitText !== '?' ? `（上限 ${limitText} 次` + (remaining !== '' ? `，再重复 ${remaining} 次这一轮就会被截断` : '') + '）' : '')
        + (unitText !== '' ? `，重复的内容是「${unitText}」` : '')
        + '。\n'
        + '★ 现在就收住：不要再重复同一段内容。\n'
        + '★ 如果那是必须保留的内容（贴表格 / 贴日志 / 改前改后对照），换个说法或只留一份，不要原样再贴一遍。\n'
        + '★ 继续重复到上限 ⇒ 这一轮的输出会被直接截断。';
}

/**
 * 造「工具连续失败被拦下」那条**异常提醒**的载荷（纯函数，零依赖）。
 *
 * ★ 为什么要补这条（2026-12-02，用户原话「强制打断是完全没有提示的」）：
 *   三种强制打断里，textRepeat 早就在写异常提醒，toolFail / loop 却只返回
 *   `{kind:'deny', reason}` —— 那个 reason 是**给模型看**的，用户在界面上
 *   看不到自己被拦了 ⇒ 对用户是静默的。写进账本（type=anomaly）之后，它落在
 *   面板「异常提醒（纯提醒，不用处理）」那一组，前端的常驻状态条读得到。
 *
 * ★ detail 的字段**可能缺**（`toolName` / `count` 都可能没有）——
 *   一律容错，绝不因为字段缺失抛错（抛错会连累流内截断）。
 *
 * @param {{toolName?: string, count?: number}} [detail] 命中详情。
 * @returns {{type: string, content: string, evidence: string, dueHint: string, check: string}}
 */
export function buildToolFailInterruptRecord(detail) {
    const rawCount = Number(detail?.count);
    const countText = Number.isFinite(rawCount) && rawCount > 0
        ? String(Math.floor(rawCount))
        : '?';
    const rawTool = typeof detail?.toolName === 'string' ? detail.toolName : '';
    const toolText = rawTool.trim() === '' ? '' : rawTool.trim().slice(0, 60);
    const content = `工具连续失败被拦截：同一个工具连续失败 ${countText} 次`
        + (toolText !== '' ? `（工具「${toolText}」）` : '')
        + '。'
        + '可能是参数传错了，也可能是环境没准备好——先别急着让它重试。'
        + '这条是纯提醒：不用清账、不挡收尾；想处理可以自行处理。';
    const evidence = `tools/pre-execute（工具连续失败检测）：同一个工具连续失败已达 ${countText} 次（配置阈值）`
        + (toolText !== '' ? `，工具「${toolText}」` : '');
    return {
        type: ANOMALY_KIND,
        content,
        evidence,
        dueHint: '',
        check: TOOL_FAIL_ANOMALY_CHECK_ID,
    };
}

/**
 * 造「循环检测（原地打转）被拦下」那条**异常提醒**的载荷（纯函数，零依赖）。
 *
 * ★ 与 {@link buildToolFailInterruptRecord} 同源：让第二种强制打断也对用户可见。
 * ★ detail 的字段**可能缺**（`count` 可能没有）—— 一律容错，绝不抛错。
 *
 * @param {{count?: number}} [detail] 命中详情。
 * @returns {{type: string, content: string, evidence: string, dueHint: string, check: string}}
 */
export function buildLoopInterruptRecord(detail) {
    const rawCount = Number(detail?.count);
    const countText = Number.isFinite(rawCount) && rawCount > 0
        ? String(Math.floor(rawCount))
        : '?';
    const content = `循环检测被拦截（原地打转）：最近 ${countText} 次调用的「参数 + 结果」完全一样（或者来回 A→B→A→B）。`
        + '需要你介入判断模型是不是思维链卡住了，避免空耗 token。'
        + '这条是纯提醒：不用清账、不挡收尾；想处理可以自行处理。';
    const evidence = `tools/pre-execute（循环检测）：最近 ${countText} 次「调用参数 + 结果」重复（配置阈值）`;
    return {
        type: ANOMALY_KIND,
        content,
        evidence,
        dueHint: '',
        check: LOOP_ANOMALY_CHECK_ID,
    };
}

/**
 * 「空转被拦截」那条**异常提醒**的 check id（task-175）。
 *
 * ★ 这个字符串与客户端那张单**约定一致**，一个字都不许改。
 * ★ 身份靠 `check` 认（见 src/debts.js 的 isAnomalyDebt / reduceDebts）。
 */
export const IDLE_INTERRUPT_CHECK_ID = 'idle-interrupted';

/**
 * 造「空转被拦截」那条**异常提醒**的载荷（纯函数，零依赖）。
 *
 * ★ 为什么要补这条（task-175）：空转拦截命中（提示阶段与拦截阶段）以前只
 *   `logger.info` + 内存 Map，**不写任何账本记录** ⇒ 前端那条「常驻红条」
 *   永远读不到它（用户根本不知道自己被拦了）。
 * ★ **只在「拦截（stop）」那一刻**写 —— 提示阶段（第 3/4 轮）**不写**
 *   （那是给模型的提醒，不是给用户看的拦截）。
 * ★ detail 的字段**可能缺**（why / reason / confirmation / evidence 都可能没有）——
 *   一律容错，绝不因为字段缺失抛错（抛错会连累拦截）。
 *
 * @param {{why?: string, reason?: string, confirmation?: string, evidence?: string[]}} [detail] 命中详情。
 * @returns {{type: string, content: string, evidence: string, dueHint: string, check: string}}
 */
export function buildIdleInterruptedRecord(detail) {
    const whyText = String(detail?.why ?? '').trim().slice(0, 120) || '(判据没写出来)';
    const reasonText = String(detail?.reason ?? '').trim().slice(0, 120);
    const confirmationText = String(detail?.confirmation ?? '').trim().slice(0, 20);
    const signals = (Array.isArray(detail?.evidence) ? detail.evidence : [])
        .map((one) => String(one ?? '').trim().slice(0, 60))
        .filter((one) => one !== '')
        .slice(0, 5);
    const content = `空转被拦截（这一轮已经停下来了）：判定理由「${whyText}」`
        + (reasonText !== '' ? `；${reasonText}` : '')
        + '。这一轮没有新产出，继续空转只是白烧 token，所以先停下来。'
        + '这条是纯提醒：不用清账、不挡收尾；想处理可以自行处理。';
    const evidence = `空转哨兵（idle-guard）：判定理由「${whyText}」`
        + (confirmationText !== '' ? `，判定确认=${confirmationText}` : '')
        + (signals.length > 0 ? `，代码层证据=${signals.join(' / ')}` : '');
    return {
        type: ANOMALY_KIND,
        content,
        evidence,
        dueHint: '',
        check: IDLE_INTERRUPT_CHECK_ID,
    };
}

/**
 * 把「空转被拦截」那条记录**写进账本**（task-175）。
 *
 * ★ 与另三种强制打断**同一套地方**：`debts.add`（type=anomaly）⇒ 账本里多一条
 *   `check='idle-interrupted'` 的记录 ⇒ 前端 `collectInterruptRecords` 能从
 *   账本条目里捞到 ⇒ 那条「常驻红条」读得到。
 * ★ 写失败**绝不能连累拦截**：整段 try/catch，失败只 warn。
 * ★ 去重**按账本条目**判（不按 `debts.list`）—— 那条记录的 check 还没在
 *   src/debts.js 的白名单里登记，归约后的清单里看不见它 ⇒ 按清单去重会漏。
 *
 * @param {{ledger?: any, debts?: any, logger?: any, sessionId?: string, detail?: any}} input
 * @returns {Promise<boolean>} 写上了 ⇒ true。
 */
/**
 * 这条自动检查项是不是**临时物**（总纲 §3.2 的 temp-artifact 那一路）。
 *
 * ★ 判据：**check** 是 temp-leftover / temp-doc（0.4.0 记临时文件 / 临时文档那两项）。
 *   其它自动检查项（git 脏 / 版本没抬 / 工具失败…）**不是**临时物 ⇒ 不记 note。
 *
 * @param {any} candidate 自动检查项。
 * @returns {boolean}
 */
export function isTempArtifactCandidate(candidate) {
    const check = String(candidate?.check ?? '').trim();
    return check === 'temp-leftover' || check === 'temp-doc';
}

/**
 * 从一句话里挑出**召回线索**（关键词）。
 *
 * ★ 总纲 §3.1：cue 至少一个线索；没有线索 = 永远召不回 = 白记 ⇒ 拒收。
 *   这里给的是**关键词**：对话里提到这些词时想起这条未完结事项。
 *
 * ★★ 挑法（t13-O4 修）：**话题 / 实体词**，不是位置上的碎片。
 *   以前是「去掉标点后按位置切二字窗口」⇒ 切出来的是「建失」「界情」「天我」
 *   这种**跨词碎片**：真正的话题词（「构建」「边界」「日志」）被挤掉，
 *   而「明天」「回头」这种**时间词**反倒当成了线索 ⇒
 *   实测命中率只有 **57.5%**、而且「明天」一个人就误伤 **33** 次。
 *   现在：
 *     ① **时间词 / 虚词一律不作线索**（rules.js 的 CUE_STOP_WORDS）；
 *     ② 优先**话题 / 实体词**（rules.js 的 CUE_TOPIC_WORDS：名词性话题）；
 *     ③ 再加**拉丁标识符**（文件名 / 工具名）；
 *     ④ 都挑不出 ⇒ 退回正文前 12 字（**不能是空** —— 空线索 = 白记）。
 *
 * @param {string} sentence 一句话。
 * @returns {string[]} 关键词（最多 3 个；挑不出就退回整句的前 12 字）。
 */
export function promiseCueKeywords(sentence) {
    const text = String(sentence ?? '').trim();
    if (text === '') return [];
    // ★ ① 时间词 / 虚词先抹掉（它们点了没用，还会误召回）。
    const stripped = stripCueStopWords(text);
    const picked = [];
    // ★ ② 话题 / 实体词（名词性优先）+ ③ 拉丁标识符。
    for (const one of [...topicWordsOf(stripped), ...latinWordsOf(text)]) {
        const word = String(one ?? '').trim();
        if (word === '') continue;
        if (picked.includes(word)) continue;
        picked.push(word);
        if (picked.length >= 3) break;
    }
    if (picked.length > 0) return picked;
    // ★ 挑不出来 ⇒ 退回正文前 12 字（**不能是空** —— 空线索 = 白记）。
    //   ★ 兜底也先抹掉时间词（不然「明天再说」这种整句会变成线索）。
    const fallback = Array.from(stripped.replace(/\s+/gu, '')).slice(0, 12).join('');
    if (fallback !== '') return [fallback];
    return [Array.from(text).slice(0, 12).join('')];
}

/**
 * ★★ t233：助手候选变成**整句单元**之后，task-162 的「举例句不记」要能看见被吞进候选的语境。
 *
 * ★ 为什么会冒出来（t233 把助手候选换成 `detectAssistantPromises`）：
 *   t230 的检测器按**句子单元**切候选（不再按旧句式正则抠片段），于是「比如」「「…」」「⇒」
 *   这些**举例标记会被一起吞进候选**——`promiseIsExampleSentence(候选, 原文)` 在原文里找到的
 *   那次出现，前面已经没有「比如说」了（它就在候选里）⇒ 判不出举例句，助手本会重新收进例句。
 *
 * ★ 补法（**不另写一套「什么算举例」**，仍然是 `promiseIsExampleSentence` 一个判据）：
 *   ① 原文里**被引号包住的片段**：只要它落在候选里、且它自己按判据是举例句 ⇒ 例句；
 *   ② 候选**句首**就带着举例引导词（「比如我们明天…」）⇒ 把引导词后面那一截按判据再看一次。
 *   ★ 只在候选本身带举例痕迹时才拆核 ⇒ 真承诺（没有引号片段、不以引导词开头）不受影响。
 *   ★ 判据函数要求「该片段在原文里每一次出现都落在举例语境」—— 真承诺只要有一处不是举例
 *     语境就不会被误杀（口径仍是「宁可多记一条，也不误伤真承诺」）。
 *
 * @param {string} sentence 候选句（已过 pickPromiseClause）。
 * @param {string} sourceText 候选句所在原文（助手这一轮的回复正文）。
 * @returns {boolean} true = 这是举例句，不该当成承诺。
 */
const promiseIsSwallowedExample = (sentence, sourceText) => {
    const target = String(sentence ?? '');
    const text = String(sourceText ?? '');
    if (target === '' || text === '') return false;
    // ① 原文里被引号包住的片段（中英文引号对）。
    //   ★ 英文引号写成 `\u0022`：源码里不放字面量双引号 —— 本仓的源码扫描器
    //     （test/_mechanism-scan 一类）按朴素引号配对抹字符串，一个奇数双引号
    //     就能把后面的代码当成「字符串里」漏扫（实测 t39 / t195 会因此变红）。
    for (const match of text.matchAll(/[「『“‘]([^」』”’]{2,200})[」』”’]|[\u0022]([^\u0022]{2,200})[\u0022]/gu)) {
        const core = String(match[1] ?? match[2] ?? '').trim();
        if (core === '' || !target.includes(core)) continue;
        if (promiseIsExampleSentence(core, text)) return true;
    }
    // ② 候选句首被吞进来的举例引导词。
    const lead = target.match(/^(?:比如说|比如|例如|举个例子|比方说|例子|例)\s*[：:]?\s*(.+)$/u);
    if (lead) {
        const core = String(lead[1] ?? '').trim();
        if (core !== '' && promiseIsExampleSentence(core, text)) return true;
    }
    return false;
};

/**
 * ★★★ t237：把**原句的句末标点**还给候选句（只给助手本进闸用）。
 *
 * ★ 病根：`detectAssistantPromises` 的产出**不带句末标点**（账本里的原话就是不带句号的），
 *   而 G1 的「半句」判据看的是「逗号分句 + 有没有句末标点」：
 *   「等测试跑通了，我再合并」没有句号 ⇒ 被判半句 ⇒ 真承诺丢掉
 *   （生产链路回归 3/5 之一；函数级用例带句号所以全绿，发现不了）。
 *
 * ★ 只做一件事：在原文里找到这句，把它**紧跟其后的那个句末标点**补回来；
 *   找不到 / 后面不是句末标点 ⇒ 原样返回（**不虚构标点**）。
 *   ★ 用户侧进闸的句子**不走这里**（用户侧口径冻结）。
 *
 * @param {string} sentence 候选句（无句末标点）。
 * @param {string} sourceText 候选句所在原文（助手这一轮回复正文）。
 * @returns {string} 进闸用的句子。
 */
const promiseSentenceWithTerminal = (sentence, sourceText) => {
    const target = String(sentence ?? '');
    const text = String(sourceText ?? '');
    if (target === '' || text === '') return target;
    let from = 0;
    while (from < text.length) {
        const at = text.indexOf(target, from);
        if (at < 0) break;
        const after = text.slice(at + target.length);
        const match = after.match(/^[ \t]*([。！？；!?;])/u);
        if (match) return target + match[1];
        from = at + 1;
    }
    return target;
};

/**
 * ★★★ v5（0.5.0）/ P2-1：**捕获一条未完结事项（note）** —— 四类来源，**全程静默**。
 *
 * ★ 四类来源（施工总纲 §3.2）：
 *   · 'user-request' —— 用户要求做的（"回头再做 X"）；
 *   · 'model-promise' —— 模型自己许下的承诺；
 *   · 'temp-artifact' —— 临时物（临时文件 / 临时文档）；
 *   · 'assumption'   —— 模型明说的假设。
 * ★ **捕获静默**：这个函数**只往账本里写一条 note** ——
 *   **不注入任何提醒**、不复述、不跨轮追问（返回值里只有 id 与是否重复，没有任何消息）。
 * ★ 去重：同文本指纹 + 24 小时（同指纹在窗口内**不新建**，返回已有那条的 id）。
 * ★ 去重**跨重启有效**：指纹落进账本 ⇒ 重启后仍认得出是同一条。
 *
 * @param {{notes: any, ledger?: any, sessionId: string, text: string, cue?: any, source?: string, anchor?: any, dedupScope?: string, logger?: any}} input
 *   `dedupScope='source'`：判重**按本册**（用户本 / 助手本**互不判重** ——
 *   task-126 的既有保证）；默认走 note 服务那层「按指纹 + 24h」的判重。
 * @returns {Promise<{ok: boolean, noteId?: string, duplicate?: boolean, error?: string}>}
 */
export async function captureNote({ notes, ledger = null, sessionId, text, cue, source = 'user-request', anchor = null, dedupScope = '', reason = '', logger = console } = {}) {
    const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (sid === '') {
        logger?.warn?.('[dsh-goal-contract] 拿不到会话 id，这条未完结事项没记上（不影响别的）');
        return { ok: false, error: 'invalid-session-id' };
    }
    if (!notes || typeof notes.add !== 'function') {
        logger?.warn?.('[dsh-goal-contract] 未完结事项服务不可用，这条没记上（不影响别的）');
        return { ok: false, error: 'notes-unavailable' };
    }
    // ★★★ v5（P3-3 / O2）：**按本册判重**时自己落账本。
    //   ★ 为什么不能直接走 note 服务：它那层判重是**按指纹**的（不看 source）⇒
    //     用户说的那句与助手说的**同一句**会被判成重复 ⇒ 助手那一本丢了
    //     （task-126 的既有保证：两本互不判重）。
    //   ★ 口径只有一份：规范化 / 指纹 / 判重都用 notes.js 的纯函数。
    if (dedupScope === 'source') {
        try {
            const normalized = normalizeNote({ text, cue, source, anchor });
            const at = Date.now();
            const fingerprint = noteFingerprint(normalized.text);
            const existing = await notes.list(sid);
            const scoped = existing.filter((one) => String(one?.source ?? '') === source);
            const duplicated = findDuplicateNote(scoped, fingerprint, at);
            if (duplicated) {
                logger?.debug?.('[dsh-goal-contract] 这条未完结事项已经记过了（' + duplicated.id + '，' + source + '）');
                return { ok: true, noteId: duplicated.id, duplicate: true };
            }
            if (!ledger || typeof ledger.append !== 'function') {
                logger?.warn?.('[dsh-goal-contract] 账本不可用，这条未完结事项没记上（不影响别的）');
                return { ok: false, error: 'ledger-unavailable' };
            }
            const id = `n${String(existing.length + 1).padStart(2, '0')}-${fingerprint.slice(0, 6)}`;
            await ledger.append({
                goalId: sid,
                revision: await ledger.currentRevision(sid),
                at,
                kind: 'note',
                reason: `记一条未完结事项：${normalized.text}`,
                by: 'model',
                note: {
                    id,
                    event: 'add',
                    // ★ 原话（溯源用）：账本的白名单里有 reason 这一格 ⇒ 原话跟着 note 一起落盘。
                    reason: String(reason ?? ''),
                    text: normalized.text,
                    cue: normalized.cue,
                    status: 'open',
                    source: normalized.source,
                    anchor: normalized.anchor,
                    fingerprint,
                    ttlMs: normalized.ttlMs,
                },
            });
            logger?.debug?.('[dsh-goal-contract] 已捕获一条未完结事项（' + id + '，' + source + '）');
            return { ok: true, noteId: id };
        } catch (error) {
            logger?.warn?.('[dsh-goal-contract] 捕获未完结事项失败（不影响别的）: ' + String(error?.message ?? error));
            return { ok: false, error: String(error?.message ?? error) };
        }
    }
    try {
        const result = await notes.add({ sessionId: sid, text, cue, source, anchor });
        if (result?.ok !== true) {
            logger?.warn?.('[dsh-goal-contract] 这条未完结事项没记上（不影响别的）: ' + String(result?.error ?? '未知原因'));
            return { ok: false, error: String(result?.error ?? 'unknown') };
        }
        // ★ **静默**：只记一行 debug 日志，不产出任何注入内容。
        logger?.debug?.('[dsh-goal-contract] 已捕获一条未完结事项（' + result.noteId + '，' + source + '）');
        return { ok: true, noteId: result.noteId, duplicate: result.duplicate === true };
    } catch (error) {
        logger?.warn?.('[dsh-goal-contract] 捕获未完结事项失败（不影响别的）: ' + String(error?.message ?? error));
        return { ok: false, error: String(error?.message ?? error) };
    }
}

export async function writeIdleInterruptAnomaly({ ledger, debts, logger = console, sessionId, detail } = {}) {
    try {
        const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
        if (sid === '') {
            logger?.warn?.('[dsh-goal-contract] 空转拦截已命中，但拿不到会话 id，没能记异常提醒（不影响拦截）');
            return false;
        }
        if (!debts || typeof debts.add !== 'function') {
            logger?.warn?.('[dsh-goal-contract] 欠账服务不可用，没能记异常提醒（不影响拦截）');
            return false;
        }
        const record = buildIdleInterruptedRecord(detail);
        // ★ 同一会话里**一模一样**的那条不重复记（免得刷屏）——
        //   读账本失败时**照写不误**（读失败只是没法去重，不许因此丢掉这条提醒）。
        try {
            const history = typeof ledger?.history === 'function' ? await ledger.history(sid, 200) : [];
            const duplicated = (Array.isArray(history) ? history : []).some((entry) => {
                if (!entry || typeof entry !== 'object') return false;
                if (String(entry?.kind ?? '') !== 'owe') return false;
                const debt = entry?.debt && typeof entry.debt === 'object' ? entry.debt : null;
                if (!debt) return false;
                return String(debt.check ?? '') === record.check
                    && String(debt.content ?? '') === record.content
                    && String(debt.status ?? 'open') !== 'done';
            });
            if (duplicated) {
                logger?.info?.(`[dsh-goal-contract] 同一条空转拦截提醒已经在账本里，不重复记（${record.check}）`);
                return false;
            }
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            logger?.debug?.(`[dsh-goal-contract] 读账本去重失败（照写不误）：${error?.message ?? error}`);
        }
        const result = await debts.add({
            sessionId: sid,
            type: record.type,
            content: record.content,
            evidence: record.evidence,
            dueHint: record.dueHint,
            check: record.check,
            source: 'auto',
            anchor: null,
        });
        if (result?.ok === true) {
            logger?.info?.(`[dsh-goal-contract] 已记一条异常提醒（${record.check}）：${record.content}`);
            return true;
        }
        logger?.warn?.(`[dsh-goal-contract] 异常提醒没记上（不影响拦截）：${result?.error ?? '未知原因'}`);
        return false;
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
        logger?.warn?.(`[dsh-goal-contract] 异常提醒写入失败（不影响拦截）：${error?.message ?? error}`);
        return false;
    }
}

/**
 * 四种强制打断的**中文原因**（通知主代理时用）。
 *
 * ★ 键就是各自的 check id —— 空转那条（`idle-interrupted`）是 task-175 新加的第四种。
 */
export const SUBAGENT_INTERRUPT_REASONS = Object.freeze({
    'tool-fail-interrupted': '工具连续失败',
    'loop-interrupted': '原地打转',
    'text-repeat-interrupted': '输出重复',
    'idle-interrupted': '空转',
});

/**
 * 这次打断的**中文原因**（纯函数；不认识的 check ⇒ 「被强制打断」）。
 *
 * @param {string} check 打断记录的 check id。
 * @returns {string}
 */
export function subagentInterruptReasonText(check) {
    const id = String(check ?? '').trim();
    return Object.prototype.hasOwnProperty.call(SUBAGENT_INTERRUPT_REASONS, id)
        ? SUBAGENT_INTERRUPT_REASONS[id]
        : '被强制打断';
}

/**
 * 「这次打断要不要通知主代理」这条判据（**纯函数**）。
 *
 * ★ 三条口径：
 *   ① 主代理自己被打断 ⇒ **不通知自己**（那条是给用户看红条的，不是给模型看的）；
 *   ② 拿不到角色（unknown）⇒ **不猜**，按「没法通知」处理（调用方只记一条 warn）；
 *   ③ 子代理但拿不到主代理会话 id ⇒ **不猜**，按「没法通知」处理。
 *
 * @param {{role?: string, parentId?: string}} info `describeSession` 的结果。
 * @returns {{notify: boolean, rootSessionId: string, why: string}}
 */
export function resolveRootNotifyTarget(info) {
    const role = String(info?.role ?? 'unknown').trim() || 'unknown';
    const parentId = String(info?.parentId ?? '').trim();
    if (role === 'root') {
        return { notify: false, rootSessionId: '', why: '主代理自己被打断 ⇒ 不给自己注入（那条是给用户看红条的）' };
    }
    if (role !== 'member') {
        return { notify: false, rootSessionId: '', why: '拿不到会话角色（unknown）⇒ 不猜，按「没法通知」处理' };
    }
    if (parentId === '') {
        return { notify: false, rootSessionId: '', why: '子代理拿不到主代理会话 id ⇒ 不猜，按「没法通知」处理' };
    }
    return { notify: true, rootSessionId: parentId, why: '' };
}

/**
 * 把「子代理被打断」的几条记录拼成**一句**给主代理看的提示（纯函数）。
 *
 * ★ 这句提示是**给模型看的**（主代理下一轮开工时念一句），
 *   **不是**给用户看的红条 ⇒ 不进账本、不进前端载荷。
 * ★ 内容必须写清三件事：**哪个子代理**（标签 + 会话 id）、
 *   **因为什么被打断**、**原文摘要**。
 *
 * @param {any[]} records 待通知的记录数组。
 * @returns {string} 没有记录 ⇒ 空串。
 */
export function buildSubagentInterruptNoticeText(records) {
    const list = (Array.isArray(records) ? records : []).filter((one) => one && typeof one === 'object');
    if (list.length === 0) return '';
    const lines = list.slice(0, 5).map((one) => {
        const label = String(one?.label ?? '').trim();
        const sid = String(one?.sessionId ?? '').trim();
        const reason = String(one?.reason ?? '').trim() || subagentInterruptReasonText(one?.check);
        const summary = String(one?.content ?? '').trim().slice(0, 160);
        return `- 子代理「${label === '' ? '(没名字)' : label}」（会话 ${sid === '' ? '(未知)' : sid}）因为${reason}被打断了。`
            + (summary !== '' ? `\n  原文摘要：${summary}` : '');
    });
    return '【子代理被打断】你派出去的子代理刚刚被强制打断了：\n'
        + lines.join('\n')
        + '\n这条只是告诉你一声：要不要继续派它、换条路、还是你自己接手，由你判断。';
}

/**
 * 记一条「待主代理处理」的子代理打断（**只进内存**）。
 *
 * ★ 键 = **主代理会话 id**；值 = 待通知的记录数组。
 * ★ **不写账本**：写进去会被前端的 `collectInterruptRecords` 捞走 ⇒
 *   面板上会冒出一条用户没要求的东西（这条只给模型看）。
 *
 * @param {Map<string, any[]>} pending 待办清单（可传别的 Map 形状）。
 * @param {{rootSessionId?: string, sessionId?: string, label?: string, check?: string, reason?: string, content?: string, at?: number}} record
 * @returns {boolean} 记上了 ⇒ true。
 */
export function recordSubagentInterrupt(pending, record) {
    if (!pending || typeof pending.get !== 'function' || typeof pending.set !== 'function') return false;
    const rootSessionId = String(record?.rootSessionId ?? '').trim();
    if (rootSessionId === '') return false;
    const list = pending.get(rootSessionId) ?? [];
    list.push({
        sessionId: String(record?.sessionId ?? '').trim(),
        label: String(record?.label ?? '').trim(),
        check: String(record?.check ?? '').trim(),
        reason: String(record?.reason ?? '').trim(),
        content: String(record?.content ?? '').trim(),
        at: Number(record?.at) || 0,
    });
    // ★ 只留最近 20 条（免得无限长）。
    pending.set(rootSessionId, list.slice(-20));
    return true;
}

/**
 * 取走这个主代理的「子代理被打断」提示（**取一次就删**，免得每轮念一遍）。
 *
 * @param {Map<string, any[]>} pending 待办清单。
 * @param {string} rootSessionId 主代理会话 id。
 * @returns {string} 没有 ⇒ 空串。
 */
export function takeSubagentInterruptNotice(pending, rootSessionId) {
    if (!pending || typeof pending.get !== 'function' || typeof pending.delete !== 'function') return '';
    const id = String(rootSessionId ?? '').trim();
    if (id === '') return '';
    const list = pending.get(id);
    if (!Array.isArray(list) || list.length === 0) {
        pending.delete(id);
        return '';
    }
    pending.delete(id);
    return buildSubagentInterruptNoticeText(list);
}

// ── ★★ t29 诊断探针（`[dsh-goal-contract][PROJ-PROBE]`）────────────────────────
//
// ★ **只诊断、不改功能**：这一段全是「读一下、打印一下」，**不参与任何控制流**；
//   探针自己炸了也不许影响功能（每个调用点都包了 try/catch）。
// ★ 为什么要有它：真机读数是「客户端 register 成功 / mount 成功 / 有 face，
//   但 snapshot 是空的、服务端 pendingCount 也是 0」—— 光看代码看不出
//   「注册到底成没成、句柄长什么样、stateOf 读回来是什么」，所以把**真读数**打出来。
// ★ 限频：
//   ① 注册那条链路 —— 一次 apply 只打一条（注册本身就是一次性的）；
//   ② 读待答清单 —— **同一个 sessionId 只打一次**（每次读都打会刷屏）。
/** 已经打过探针的 sessionId（限频用）。 */
const projProbeSeenSessionIds = new Set();
/** 第一次有人调 `readPendingEntries` 的时刻（{ at, sessionId }）。 */
let projProbeFirstRead = null;

/**
 * 开一条「读待答清单」的探针读数（同一 sessionId 只开一次 ⇒ 限频）。
 *
 * @param {string} sessionId 会话 id。
 * @returns {object|null} 读数累加器；null = 这个会话已经打过（不再打）。
 */
function projProbeBeginRead(sessionId) {
    try {
        if (projProbeSeenSessionIds.has(sessionId)) return null;
        projProbeSeenSessionIds.add(sessionId);
        const at = Date.now();
        if (projProbeFirstRead === null) projProbeFirstRead = { at, sessionId };
        return { sessionId, readAt: at };
    } catch {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
        return null;
    }
}

/**
 * 打完一条「读待答清单」的探针读数（**只打，不改行为**）。
 *
 * @param {object|null} probe 读数累加器（null = 限频跳过）。
 */
function projProbeEndRead(probe) {
    if (!probe) return;
    try {
        const register = getGoalContractProjectionProbe();
        projProbeEmit({
            event: 'readPendingEntries',
            ...probe,
            registerPhase: register.phase,
            registerOutcome: register.outcome || 'unsettled',
            registerStartedAt: register.startedAt || null,
            registeredAt: register.registeredAt || null,
            registerHandleIsNull: register.handleIsNull,
            registerHandleStateOfIsFunction: register.handleStateOfIsFunction,
            registerRejectError: register.rejectError || null,
            readMinusRegisterMs: register.registeredAt ? probe.readAt - register.registeredAt : null,
            readBeforeRegister: register.registeredAt ? probe.readAt < register.registeredAt : null,
            firstReadAt: projProbeFirstRead ? projProbeFirstRead.at : null,
            firstReadSessionId: projProbeFirstRead ? projProbeFirstRead.sessionId : null,
        });
    } catch {
     // degrade: 探针失败不影响功能。
        // 探针失败不影响功能。
    }
}

/**
 * 注册那条链路**落定**时打一条探针读数（成功也要打；**只打，不改行为**）。
 *
 * @param {{handle: any, error: any}} input 落定时的句柄与错误。
 */
function projProbeLogRegisterSettled({ handle, error }) {
    try {
        const register = getGoalContractProjectionProbe();
        const first = projProbeFirstRead;
        projProbeEmit({
            event: 'register-settled',
            settledAt: Date.now(),
            registerPhase: register.phase,
            registerOutcome: register.outcome || 'unknown',
            promiseResolved: register.outcome === 'resolved',
            promiseRejected: register.outcome === 'rejected' || register.outcome === 'register-threw-sync',
            registerStartedAt: register.startedAt || null,
            registeredAt: register.registeredAt || null,
            registerRejectError: register.rejectError || null,
            registerRejectErrorName: register.rejectErrorName || null,
            handleIsNull: handle === null || handle === undefined,
            handleType: typeof handle,
            handleStateOfIsFunction: typeof handle?.stateOf === 'function',
            handleReaderForIsFunction: typeof handle?.readerFor === 'function',
            handleDisposeIsFunction: typeof handle?.dispose === 'function',
            catchError: error === null || error === undefined ? null : String(error?.message ?? error),
            firstReadAt: first ? first.at : null,
            firstReadSessionId: first ? first.sessionId : null,
            readBeforeRegister: first ? true : false,
            readMinusRegisterMs: first && register.registeredAt ? first.at - register.registeredAt : null,
        });
    } catch {
     // degrade: 探针失败不影响功能。
        // 探针失败不影响功能。
    }
}

/**
 * ★★ task-99：先问宿主的**会话存储**（sessions 服务）要那个会话对象。
 *
 * ★ 为什么优先走它（而不是 agents）：
 *   宿主 `SessionStore.get(id)`（`dsh-session/lib/index.js:2071-2073`）返回
 *   `this.store.get(id)?.session` —— **就是宿主驱动、投影当 key 用的那一个会话对象**
 *   （`enter()` 把同一个 Session 实例放进 store：`:1958 this.store.set(id, entry)`；
 *     agent 侧 `dsh-agent-loop/lib/index.js:1588-1589 sessions.enter(session)/announce(session)`、
 *     `dsh-agent/lib/index.js:187 this.session = session` ⇒ 两边拿到的是**同一个对象**）。
 *   agents 那条是「活着的 agent 登记表」：agent 已经拆掉、但会话还在时**取不到**。
 *   ⇒ sessions 是**权威来源**，agents 降级成兜底。
 *
 * @param {any} ctx 宿主上下文。
 * @param {string} sessionId 会话 id。
 * @returns {any} 带 append 的会话对象；取不到就是 null（**绝不抛穿调用方**）。
 */
function goalContractSessionFromSessionsService(ctx, sessionId) {
    let sessionsService = null;
    // 入口一：reflect 层（本仓 serviceOf 的口径：取不到就 undefined，不抛）。
    try { sessionsService = serviceOf(ctx, 'sessions'); } catch {/* degrade: 读不到 ⇒ 这一格按兜底值继续（降级） */  sessionsService = null; }
    // 入口二：ctx.get('sessions')。
    if (!sessionsService) {
        try {
            sessionsService = typeof ctx?.get === 'function' ? (ctx.get('sessions') ?? null) : null;
        } catch {/* degrade: 读不到 ⇒ 这一格按兜底值继续（降级） */  sessionsService = null; }
    }
    if (!sessionsService || typeof sessionsService.get !== 'function') return null;
    const session = sessionsService.get(sessionId);
    return session && typeof session.append === 'function' ? session : null;
}

/**
 * 取一个会话的**宿主会话句柄**（带 `append(type, data)` 的那个对象）。
 *
 * ★★ task-95（真机事故，证据确凿）：
 *   发布器原来这样取会话：`const agentsService = ctx?.agents;`
 *   —— **直接读 `ctx.agents` 在 Cordis 4 里会抛**
 *   （「cannot get property "agents" without inject」，本仓 src/ledger.js:2206 的注释写着同款坑），
 *   而那一行的外层 `catch` 把异常**静默吞掉** ⇒ 返回 null
 *   ⇒ 发布器永远拿不到会话对象 ⇒ 状态事件一条都写不进会话日志
 *   ⇒ 真机日志里只剩 `{"appended":false,"reason":"no-session-handle"}`。
 *
 * ★ 正确姿势（与本仓 `resolveAgentsService` 同一口径）：**走 reflect 层**
 *   （`serviceOf(ctx, 'agents')` → `ctx.reflect.get(name, false)`），再退回 `ctx.get('agents')`。
 *
 * ★★ task-99：**先问 sessions 服务**（宿主的会话存储 = 宿主驱动、投影当 key 的那个对象），
 *   agents 那条降级成兜底（见 goalContractSessionFromSessionsService 的注释）。
 *
 * @param {any} ctx 宿主上下文。
 * @param {string} sessionId 会话 id。
 * @returns {any} 带 append 的会话句柄；取不到就是 null（**绝不抛穿调用方**）。
 */
export function resolveGoalContractSessionHandle(ctx, sessionId) {
    try {
        const id = typeof sessionId === 'string' ? sessionId.trim() : '';
        if (id === '') return null;
        // ★★ task-99：优先走 sessions（权威）；取不到再走 agents（兜底）。
        const fromSessions = goalContractSessionFromSessionsService(ctx, id);
        if (fromSessions) return fromSessions;
        // 两个入口都试（与 resolveAgentsService 同一口径）：reflect 层、ctx.get。
        let agentsService = null;
        try { agentsService = serviceOf(ctx, 'agents'); } catch {/* degrade: 读不到 ⇒ 这一格按兜底值继续（降级） */  agentsService = null; }
        if (!agentsService) {
            try {
                agentsService = typeof ctx?.get === 'function' ? (ctx.get('agents') ?? null) : null;
            } catch {/* degrade: 读不到 ⇒ 这一格按兜底值继续（降级） */  agentsService = null; }
        }
        if (!agentsService || typeof agentsService.get !== 'function') return null;
        const agent = agentsService.get(id);
        if (!agent) return null;
        const sessionHandle = agent.session ?? agent;
        return sessionHandle && typeof sessionHandle.append === 'function' ? sessionHandle : null;
    } catch {
     // degrade: 取不到就当没有（降级，绝不抛穿调用方）。
        // 取不到就当没有（降级，绝不抛穿调用方）。
        return null;
    }
}

/**
 * ★★ task-137：读一个会话**最后一轮**模型输出的**两份**文本。
 *
 *   · `full` —— 这一轮模型说的**全部**话（含思考过程；只作诊断读数用）。
 *   · `body` —— 只含**给用户看的回复正文**（跳过 reasoning / thinking 块）⇒ 承诺取证只吃它。
 *
 * ★ 为什么必须读**结构化**的会话事件（而不是拼好的纯文本）：
 *   只有拿到 content 里的**块类型**才分得清「思考过程」与「回复正文」。
 *   真机读数（docs/measurements/2026-12-06-pending-and-promise-batch-after.md）：
 *   助手本误收的 4 条**全部**来自 reasoning 块。
 *
 * ★ 读不到 / 出错 ⇒ 返回空串，**绝不抛穿调用方**（承诺捕获是「锦上添花」，不许拖垮回合结束）。
 *
 * @param {any} ctx 插件上下文（live / sessionQuery / persistence 三级都要它）。
 * @param {string} sessionId 会话 id。
 * @returns {Promise<{full: string, body: string, found: boolean}>}
 */
async function readAssistantTurnTexts(ctx, sessionId) {
    const empty = { full: '', body: '', found: false };
    const id = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (id === '') return empty;
    try {
        const result = await readSessionEvents(id, { ctx });
        if (!result?.ok || !Array.isArray(result.events)) return empty;
        let maxTurn = -1;
        const fullParts = [];
        const bodyParts = [];
        for (const event of result.events) {
            if (event?.type !== 'assistant/message') continue;
            const turn = Number(event?.data?.turn);
            if (!Number.isFinite(turn)) continue;
            // 只认**最后一轮**（与 src/sessionlog.js 的 lastTurnAssistantText 同一口径）。
            if (turn > maxTurn) {
                maxTurn = turn;
                fullParts.length = 0;
                bodyParts.length = 0;
            }
            if (turn !== maxTurn) continue;
            const full = textOfAssistantData(event.data);
            if (full !== '') fullParts.push(full);
            const body = assistantReplyBodyText(event.data);
            if (body !== '') bodyParts.push(body);
        }
        return {
            full: fullParts.join('\n'),
            body: bodyParts.join('\n'),
            found: fullParts.length > 0,
        };
    } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        return empty;
    }
}

// ★★ t99：账本分片保留策略的**节流闸**——启动时清一次，不每次面板刷新都扫目录。
//   （插件的 apply() 可能被反复调用；分片目录动辄几千个文件，每次都扫 = 白烧 IO。）
// ★ 按**状态目录**记（不是一个全局布尔）：同一个状态目录只清一次；
//   不同的状态目录各清各的（测试里一堆临时目录互不影响）。
const ledgerRetentionRan = new Set();

/**
 * 账本分片保留策略：**启动时跑一次**（只保留最近 30 天）。
 *
 * ★ 只动 `<stateDir>/ledger/` 这一层的 `.jsonl` 分片（不递归、不碰 `ledger.json`
 *   —— 那是迁移前的冻结快照、不碰任何其它状态文件）。
 * ★ 删不掉的逐个跳过、不中断；删了写一行诊断（走 `appendDiagnosticLine` ⇒ 封顶写入口）。
 *
 * @param {string} stateDir 账本所在的状态目录。
 * @param {{logger?: any, retentionDays?: number}} [options]
 * @returns {object|null} 清理摘要（没跑过就返回 null）。
 */
export function runLedgerRetentionOnce(stateDir, { logger = console, retentionDays } = {}) {
    const dir = String(stateDir ?? '').trim();
    if (dir === '') return null;
    // ★ 节流：同一个状态目录只清一次（apply() 再被调用也不重扫目录）。
    if (ledgerRetentionRan.has(dir)) return null;
    ledgerRetentionRan.add(dir);
    const shardDir = path.join(dir, 'ledger');
    try {
        return pruneLedgerShards(shardDir, {
            logger,
            // ★ 保留天数可配置（默认 30 = 用户拍板的值）；不传就用默认值。
            ...(Number.isFinite(Number(retentionDays)) && Number(retentionDays) > 0
                ? { retentionDays: Number(retentionDays) }
                : {}),
            // ★ 诊断走**现有封顶写入口**（appendDiagnosticLine → appendBoundedLine）——
            //   本仓追加型日志的唯一写入口，不新增裸写。
            writeDiagnostic: (line) => {
                appendDiagnosticLine(applyErrorLogPath(dir), `[${new Date().toISOString()}] ${line}`);
            },
        });
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
        logger?.warn?.(`[${name}] 账本分片清理失败（不影响本轮）: ${error?.message ?? error}`);
        return null;
    }
}

// ★★ t12：数据目录（`data/`）**过期清理**的节流闸 —— 启动时清一次。
//   （同 `ledgerRetentionRan` 的做法：apply() 可能被反复调用，扫目录不便宜。）
// ★ 按「**数据根 + 状态目录**」记：同一组只清一次。
//   ★ 为什么带状态目录（`ledgerRetentionRan` 那边也是按状态目录记的）：
//     同一个数据根可能被**不同状态目录**的插件实例各挂一次（多 profile / 测试里的临时目录），
//     按数据根记会让**后挂的那个实例白等一次**（清理根本没跑）——
//     而「这次挂载有没有清过」这件事，**本来就是按这次挂载的状态目录算的**。
const changelogCleanupRan = new Set();

/**
 * 数据目录的**两级过期清理**（用户 2026-11-26 拍板的口径）：**启动时跑一次**。
 *
 * ★ 以前 `src/changelog-store.js` 里那三件套（`listTrackedGoals` / `planCleanup` /
 *   `applyCleanup`）**全仓零调用点** ⇒ `data/` 只增不删（真机实测 882 个目录）。
 *   这条路径就是把它**接进启动流程**的那一段。
 *
 * ★ 口径一个字没改（还是 `changelog-store.js` 里那两档）：
 *   ① 文档 30 天没更新 → 一律删；
 *   ② 文档 14~30 天没更新 **且目标已结束** → 删；
 *   ③ 文档 14 天内更新过 → 留。
 *   ★ 基准是**文档最后一次写入**（changelog.md / exec-doc.md 较新的那个），不是创建时间。
 *
 * ★ 目标「结束了没」由调用方给（`isActive`）：给不出 ⇒ 按**进行中**算（宁留不误删）。
 *   生产接线用账本里的目标状态（`complete` 才算结束）；测试可给假函数。
 *
 * ★ 删不掉的逐个跳过、不中断（`applyCleanup` 自己处理）；失败只 warn，不影响挂载。
 *
 * @param {string} pluginRoot 插件根目录（`data/` 在它底下）。
 * @param {{logger?: any, now?: number, isActive?: (goalId: string) => boolean|Promise<boolean>, stateDir?: string}} [options]
 * @returns {Promise<object|null>} 清理摘要（没跑过 / 失败 ⇒ null）。
 */
export async function runChangelogCleanupOnce(pluginRoot, { logger = console, now, isActive, stateDir = '' } = {}) {
    const root = String(pluginRoot ?? '').trim();
    if (root === '') return null;
    // ★ 节流：同一组（数据根 + 状态目录）只清一次（apply() 再被调用也不重扫目录）。
    const throttleKey = root + '\u0000' + String(stateDir ?? '').trim();
    if (changelogCleanupRan.has(throttleKey)) return null;
    changelogCleanupRan.add(throttleKey);
    try {
        const goals = listTrackedGoals(root);
        const base = {
            pluginRoot: root,
            ...(Number.isFinite(Number(now)) ? { now: Number(now) } : {}),
        };
        // ① 第一遍：**不提供目标状态** ⇒ 判不出来的按「进行中」算 ⇒ 只挑得出「30 天一律删」那档。
        const first = planCleanup(goals, base);
        // ② 第二档（14~30 天）的候选：只有它们才需要去问「这个目标结束了没」——
        //   ★ 为什么要分两遍：`changelog-store.js` 的 `isActive` 是**同步**的，
        //     而「目标结束了没」要读账本（异步）⇒ 先把候选挑出来，再一次性问完，最后带着答案重判。
        //   ★ 候选口径用的就是 `changelog-store.js` 自己导出的 `INACTIVE_DAYS`（不是新阈值）。
        const inactiveMs = Number(INACTIVE_DAYS) * 24 * 60 * 60 * 1000;
        const candidates = first.toKeep.filter((one) => Number(one?.ageMs ?? 0) >= inactiveMs);
        const ended = new Set();
        for (const item of candidates) {
            const goalId = String(item?.goalId ?? '');
            if (goalId === '') continue;
            if (typeof isActive !== 'function') continue;   // 判不出来 ⇒ 按进行中算（宁留不误删）
            let active = true;
            try {
                active = (await isActive(goalId)) !== false;
            } catch (error) {
             // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                active = true;
                logger?.debug?.(`[${name}] 读目标状态失败（按进行中算，保留）: ${error?.message ?? error}`);
            }
            if (active === false) ended.add(goalId);
        }
        // ③ 终判：`isActive` 是**同步**的 ⇒ 用查好的集合回答（不是新阈值，是同一份判定结果）。
        const plan = planCleanup(goals, { ...base, isActive: (goalId) => !ended.has(String(goalId ?? '')) });
        const applied = applyCleanup(plan, { pluginRoot: root, logger });
        const summary = {
            scanned: goals.length,
            kept: plan.toKeep.length,
            deleted: applied.deleted.length,
            failed: applied.failed.length,
            endedGoals: ended.size,
            candidates: candidates.length,
        };
        // 诊断走**现有封顶写入口**（与账本分片清理同一套路）。
        if (String(stateDir ?? '').trim() !== '') {
            try {
                appendDiagnosticLine(
                    applyErrorLogPath(stateDir),
                    `[${new Date().toISOString()}] 数据目录过期清理：扫 ${summary.scanned} 个目标、`
                    + `删 ${summary.deleted} 个、留 ${summary.kept} 个、删不掉 ${summary.failed} 个`
                    + `（第二档候选 ${summary.candidates} 个，其中已结束 ${summary.endedGoals} 个）`,
                );
            } catch (error) {
             // degrade: 写不了诊断不影响清理结果（降级）
                logger?.debug?.(`[${name}] 数据目录清理诊断写入失败（不影响清理）: ${error?.message ?? error}`);
            }
        }
        logger?.info?.(
            `[${name}] 数据目录过期清理：扫 ${summary.scanned} 个目标、删 ${summary.deleted} 个、留 ${summary.kept} 个`,
        );
        return summary;
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
        logger?.warn?.(`[${name}] 数据目录清理失败（不影响本轮）: ${error?.message ?? error}`);
        return null;
    }
}

// ══════════════════════════════════════════════════════════════════════════
// ★★★ 可见水位闸（2026-12-12 性能清亮 · T2）
// ══════════════════════════════════════════════════════════════════════════
//
// ★ 要解决什么：
//   以前每轮 goal 工具跑完都会走一遍**完整状态构建**（`readGoalContractState`）——
//   一次要读 4 遍分片账本、拼 3~5MB 的回包（实测 ≈140ms），
//   **哪怕账本里一个可见字节都没变**（只有记账类留痕：action / route / capture-sample）。
//   ⇒ 面板拿到的还是同一份数据 —— 纯白花时间。
//
// ★ 口径（**只有这一份**，别处另写就会漂）：
//   「可见水位」= 该会话最近一条**可见**账本条目的 at（`ledger.lastVisibleAt`）。
//   可见 kind 由 `src/ledger.js` 的 `isVisibleLedgerKind` 判定。
//   水位没变 ⇒ 面板可见数据没变 ⇒ **一个字节都不构建**。
//
// ★ fail-open（硬约束）：这道闸只允许**省掉构建**，绝不允许**少发状态**。
//   账本没建好 / `lastVisibleAt` 不存在 / 它抛错 / 水位 Map 读写出错
//   ⇒ 一律退回老行为（照旧构建并发布）。

/**
 * 每个会话「上次已发布状态的可见水位」（sessionId → at）。
 *
 * ★ 为什么是**模块级**（不是 apply 的局部变量）：发布器是**懒创建**的，
 *   而 apply 可能被反复调用（配置变更）⇒ 水位必须跨调用存活；
 *   否则每轮都退化成「首次 ⇒ 照旧构建」，闸等于没装。
 * ★ apply() 开头会清一次（换了一份新账本 ⇒ 旧水位不再作数）。
 *
 * @type {Map<string, number>}
 */
const lastPublishedVisibleAt = new Map();

/**
 * 取一个会话的可见水位（**同步只读**）。
 *
 * ★ 返回 `null` 的意思是「**拿不到水位**」—— 不是「水位是 0」。
 *   调用方据此降级（照旧构建），绝不把「不知道」当成「没变化」。
 *
 * @param {any} ledger 账本（可以是 null —— 账本还没建好）。
 * @param {string} sessionId 会话 id。
 * @returns {number|null} 水位（毫秒时间戳）；`null` = 不可用。
 */
export function visibleWaterMarkOf(ledger, sessionId) {
    try {
        if (!ledger || typeof ledger.lastVisibleAt !== 'function') return null;
        const at = Number(ledger.lastVisibleAt(sessionId));
        if (!Number.isFinite(at)) return null;
        return Math.floor(at);
    } catch {
        // degrade: 取不到水位 ⇒ 交回 null（调用方照旧构建，不许因此少发状态）。
        return null;
    }
}

/**
 * 造一个「可见水位读取器」—— 投影注册链要用的那个（`lastVisibleAtOf`）。
 *
 * ★★★ T16（B3 残留修复）：**三态透传**，不许把「拿不到」塌成 0。
 *   · `visibleWaterMarkOf` 返回 `null`（账本没建好 / 没有 lastVisibleAt 方法 / 它抛错）
 *     ⇒ 这里也返回 **null**（= **未知**）。投影那一侧据此走 fail-open（多刷一次），
 *     `0` 才不会把「不知道」冒充成「没有可见变化」。
 *   · `0` ⇒ **原样返回 0**（= **已知**：这个会话还没有任何可见条目）—— 投影按它正常比较，
 *     不会每轮刷新。
 *   · `> 0` ⇒ 原样返回时间戳。
 *
 * ★ 为什么必须分开（t14 立的口径）：`0` 与「未知」混为一谈时，
 *   重启后（内存水位表为空）要么每轮都刷新，要么真正读不到时静默不刷 —— 两种都是错的。
 *   这条读法**只搬运**三态，判断在投影侧（`readVisibleAt`）与发布器闸（`visibleWaterMarkOf`）各做一次。
 *
 * @param {any|(() => any)} getLedger 取账本（可以是账本本身，也可以是取账本的函数）。
 * @returns {(sessionId: string) => number|null} 可见水位：时间戳 / 0（已知，没有条目）/ null（未知）。
 */
export function lastVisibleAtReaderOf(getLedger) {
    return (sessionId) => {
        const led = typeof getLedger === 'function' ? getLedger() : getLedger;
        // ★ 原样交回：null 就是「未知」，0 就是「已知且没有可见条目」—— 这一层不许改写语义。
        return visibleWaterMarkOf(led, sessionId);
    };
}

/**
 * 造一个「带可见水位闸」的发布器。
 *
 * ★ 闸的判据（**只有这一条**）：**构建前**比较
 *   `ledger.lastVisibleAt(sessionId)` 与「上次发布时记下的水位」：
 *   - 相等（含两边都是 0）⇒ 直接返回 `{ appended: false, reason: 'unchanged' }`，
 *     **一个字节都不构建**（省掉那 ≈140ms 的完整状态构建）。
 *   - 不等 / 首次（Map 里没记录）⇒ 走原流程（构建 + 发布）。
 *   - 构建完成后：append 成功 ⇒ 记水位；构建完被指纹判定 `unchanged` ⇒ **也记水位**
 *     （否则下一轮又会重复构建一遍同样的数据）。
 *
 * ★ fail-open：水位取不到 / `lastVisibleAt` 抛错 / Map 读写出错
 *   ⇒ 一律照旧构建并发布（**绝不让闸把该写的状态丢掉**）。
 *
 * @param {object} options
 * @param {any|(() => any)} [options.ledger] 账本（或取账本的函数 —— 账本常常晚于发布器建好）。
 * @param {(sessionId: string) => any} options.publish 原来的发布动作（构建 + 写会话事件）。
 * @param {Map<string, number>} [options.published] 记水位的 Map（默认用模块级那一份）。
 * @returns {(sessionId: string) => Promise<{appended: boolean, reason?: string}>}
 */
export function createGatedGoalContractPublisher({ ledger = null, publish, published = lastPublishedVisibleAt } = {}) {
    const resolveLedger = () => (typeof ledger === 'function' ? ledger() : ledger);
    return async function publishGated(sessionId) {
        const key = String(sessionId ?? '');
        let at = null;
        let skip = false;
        try {
            at = visibleWaterMarkOf(resolveLedger(), sessionId);
            skip = at !== null && published.has(key) && published.get(key) === at;
        } catch {
            // degrade: 闸自己出错 ⇒ 当作「没有水位」（照旧构建）。
            at = null;
            skip = false;
        }
        if (skip === true) {
            return { appended: false, reason: 'unchanged' };
        }
        const result = await publish(sessionId);
        // 记水位：append 成功 ⇒ 记；构建完被指纹判定 unchanged ⇒ **也记**（别每轮重复构建）。
        if (at !== null && (result?.appended === true || result?.reason === 'unchanged')) {
            try {
                published.set(key, at);
            } catch {
                // degrade: 记不住就记不住（下一轮多构建一次而已，不影响正确性）。
            }
        }
        return result;
    };
}

export function apply(ctx, config = {}) {
  const logger = ctx?.logger ?? console;
  // ★ 配置里的可写叶子在宿主那边是「易失盒子」（{ get() }），**不是值本身** ——
  //   直接读会拿到一个对象（永远不等于 false），开关就关不掉。
  //   所以读配置一律读拆过的这一份（plainConfig）。
  const plain = plainConfig(config ?? {});
  // 诊断目录：组合层给了 stateDir 就用它，否则用默认的 ~/.dsh/storages/dsh-goal-contract。
  //   ★ 这是**全文件里唯一一处**读配置里的 stateDir 的地方（读的是 plainConfig 拆过的 plain）。
  const explicitStateDir = typeof plain?.stateDir === 'string' && plain.stateDir.trim() !== ''
    ? plain.stateDir.trim()
    : '';
  const diagnosticDir = explicitStateDir !== '' ? explicitStateDir : defaultDiagnosticDir();
  // ★★★ t62：**探针的日志目录跟着 stateDir 走**（以前 projection.js 里写死
  //   `C:/Users/Administrator/.dsh/storages/dsh-goal-contract` —— 换个用户/换个
  //   stateDir 就写不进去，还把某个人的家目录焊进了代码）。
  //   ★ 这里是全文件里**唯一**知道「默认 stateDir 长什么样」的地方，所以只能在这儿配。
  //   ★ 顺带把 stderr 调试开关也定下来（默认关：探针只写文件，不挤宿主 stderr）。
  configureProjProbe({ stateDir: diagnosticDir });

  // ── ★★ 事件驱动（2026-12-02）：注册投影 + 造状态发布器 ────────────────────
  //
  // 为什么：以前客户端**每 2.5 秒轮询**两个 HTTP 路由来保持界面最新；服务端一坏，
  //   轮询不会停，把控制台刷满 5000+ 条 404、把 DSH 拖死。用户从插件设计起就要求
  //   **事件驱动**，这就是那条路：
  //     目标状态真变 → 往会话里写一条 goal-contract/state 事件
  //                 → 宿主按投影定义折叠成 goalContract
  //                 → 客户端订阅那个投影，变了才收到通知。**全程没有轮询。**
  //
  // ★ 三处都必须优雅降级：宿主没有 sessionProjections / 拿不到会话对象时，
  //   只记一条 debug 日志，**绝不**让插件加载失败或影响工具执行。
  let publishGoalContractState = () => Promise.resolve({ appended: false, reason: 'not-ready' });
  let goalContractPublisher = null;
  // ★★★ 可见水位闸用的那一个（包住发布器：水位没变 ⇒ 不构建）。
  let goalContractGatedPublisher = null;
  // ★★★ task-85：**账本必须放在外层作用域**。
  //   原来 `const ledger = createLedger(...)` 写在下面那个 `try { … }` **块里**（块作用域），
  //   而发布器闭包在**块外** ⇒ 闭包里引用 `ledger` 抛
  //   `ReferenceError: ledger is not defined` ⇒ 被外层 catch 吃掉 ⇒
  //   状态发布永远返回 `{appended:false, reason:'publisher-failed'}` ⇒
  //   **事件一条都写不进会话日志**（面板不跟着变就是从这儿来的）。
  //   ⇒ 这里声明一个外层变量，内层 try 建好账本后立刻回填。
  let goalContractLedger = null;
  // ★★ t5：**投影句柄**要留下来（读这个会话的待答问题清单要用它）。
  //   宿主给的句柄形状是 { stateOf(session), readerFor(session), dispose() } ——
  //   stateOf 收的是**会话对象**（不是会话 id），所以取会话对象也要一起做。
  let goalContractProjectionHandle = null;
  // ★★★ 可见水位闸：每次 apply 都从「没发布过」重新起算 ——
  //   换了一份新账本（goalContractLedger 会被重新建）⇒ 旧水位不再作数，
  //   第一轮照旧构建一次（fail-open：宁可多构建一次，也不漏发状态）。
  lastPublishedVisibleAt.clear();
  try {
    // ① 注册投影（异步；apply 不是 async，所以用 void + catch 接住失败）。
    // ① 注册投影（官方 Cordis 口径；apply 不是 async，所以用 void + 回调接住结果）。
    //    ★★ t31：改用 `attachGoalContractProjection` —— 它按官方口径把注册挂进
    //    `ctx.inject(['sessionProjections'], …)`：**声明了依赖的子 fiber** 里读得到注册表，
    //    且 `registry.register(...)` 落在那个子 fiber 的同步段（注册属于调用方 fiber）。
    //    本插件的 apply() 保持同步（硬约束），子 fiber 的加载/失败都不影响插件其余部分。
    void attachGoalContractProjection(ctx, {
      logger,
      // ★★★ 可见水位（2026-12-12 性能清亮 · T2）：投影注册链一路传下去的那个比较值。
      //   口径：该会话最近一条**可见**账本条目的 at（记账类留痕不算可见）。
      //   账本还没建好 / `lastVisibleAt` 不存在 ⇒ 一律 0（不抛、不返回 null）。
      lastVisibleAtOf: lastVisibleAtReaderOf(() => goalContractLedger),
      onSettled: ({ handle, error }) => {
        if (error) {
          logger.warn?.('[' + name + '] goalContract 投影注册失败（客户端将降级显示「数据源不可用」）: ' + (error?.message ?? error));
          // ★★ t29 诊断探针：这条分支平时**走不到**（projection.js 内部已经接住失败并返回 null），
          //   真走到了就说明是别的地方炸了 —— 错误原文必须打出来。
          projProbeLogRegisterSettled({ handle: null, error });
          return;
        }
        goalContractProjectionHandle = handle ?? null;
        // ★★ t29 诊断探针：**成功也要报读数**（以前只报失败，主代理拿不到可靠证据）。
        projProbeLogRegisterSettled({ handle: goalContractProjectionHandle, error: null });
      },
    });

    // ② 造发布器。依赖用**闭包延迟**取：ledger 在这个位置之后才建好，
    //    而 publish 只在工具执行完之后才被调用（那时 ledger 一定在）。
    publishGoalContractState = (sessionId) => {
      try {
        if (goalContractPublisher === null) {
          goalContractPublisher = createGoalContractStatePublisher({
            // ★ 账本**延迟到调用时**再取（不能在建 reader 时按值捕获 ——
            //   那一刻 ledger 可能还没建好；按值捕获会把 null 焊死）。
            readPayload: async (targetSessionId) => {
              const readGoalContractState = createGoalContractStatePayloadReader({
                ledger: goalContractLedger,
                stateDir: diagnosticDir,
                logger,
              });
              return readGoalContractState(targetSessionId);
            },
            // 拿会话对象：宿主把活着的 agent 挂在 agents 服务上；拿不到就返回 null，
            // publisher 会以 no-session-handle 跳过（不写别人的会话、不报错）。
            //
            // ★★ task-95：**必须走 serviceOf**（见 resolveGoalContractSessionHandle 的注释）——
            //   直接读 `ctx.agents` 在 Cordis 4 里会抛，外层 catch 把它静默吞掉
            //   ⇒ 发布器永远拿不到会话对象 ⇒ 状态事件一条都写不进会话日志。
            resolveSession: (targetSessionId) => resolveGoalContractSessionHandle(ctx, targetSessionId),
            // ★ 读状态失败要**自己落盘**（`logger.warn` 在托管 web 实例里一行都不落盘 —— 已证实）。
            diagnosticDir,
            logger,
          });
          // ★★★ 可见水位闸（2026-12-12 性能清亮 · T2）：
          //   账本里**没有可见变化** ⇒ 这一轮**一个字节都不构建**
          //   （省掉 readGoalContractState 那 ≈140ms 的完整状态构建）。
          //   ★ 账本是**延迟取**的（建发布器时账本可能还没建好 ⇒ 用函数取，不按值捕获）。
          //   ★ 闸只省构建、不省发布：水位取不到 / 抛错 ⇒ 照旧构建并发布（fail-open）。
          goalContractGatedPublisher = createGatedGoalContractPublisher({
            ledger: () => goalContractLedger,
            publish: (targetSessionId) => goalContractPublisher.publish(targetSessionId),
          });
        }
        return goalContractGatedPublisher(sessionId);
      } catch (error) {
     // degrade: ★★ task-99：**失败原因必须落盘**。
        // ★★ task-99：**失败原因必须落盘**。
        //   `logger.debug` 在托管 web 实例里**一行都不落盘** —— 真机读到过
        //   `{"appended":false,"reason":"publisher-failed"}`，而 apply-error.log 里
        //   **一条对应的异常原文都没有**（stage 计数只有 route-gate / goal-gate / publish-read）。
        //   ⇒ 这一步失败要**自己写文件**，并带上异常名 + message + 完整堆栈 + sessionId。
        const detail = `[dsh-goal-contract] 状态发布器初始化失败（不推送，界面将停在旧数据） sessionId=${sessionId}`;
        logger.warn?.(`${detail}：${error?.message ?? error}`);
        writePublishDiagnostic(diagnosticDir, {
            stage: 'publisher-init',
            error,
            detail,
        });
        return Promise.resolve({ appended: false, reason: 'publisher-failed' });
      }
    };
  } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
    logger.warn?.('[' + name + '] 事件驱动接线失败（客户端将降级显示「数据源不可用」）: ' + (error?.message ?? error));
    // ★★ t29 诊断探针：整条接线炸了（连注册都没跑起来）—— 错误原文必须打出来。
    try {
      projProbeEmit({
        event: 'register-settled',
        outcome: 'apply-threw',
        settledAt: Date.now(),
        catchError: String(error?.message ?? error),
        catchErrorName: String(error?.name ?? ''),
        handleIsNull: true,
      });
    } catch {
     // degrade: 探针失败不影响功能。
      // 探针失败不影响功能。
    }
  }
  // ★★ 二分法（2026-11-27）：mode=off 时整个 apply 立刻返回 —— 插件被加载、但一个钩子/工具都不注册。
  //   用途：判定「会话静默停止」到底是不是本插件这些钩子造成的。判据是二元的：
  //     off 下仍会停 → 与本插件无关；off 下恢复正常 → 再二分是哪一组钩子。
  // ★★ mode.txt 的目录**必须是规范状态目录**（diagnosticDir），不能读 `config?.stateDir`：
  //   ① stateDir 不在本插件的 Config schema 里 → 宿主剥掉未声明的键 → `config?.stateDir` 恒为 undefined；
  //   ② 宿主给的可写叶子是「易失盒子」（{ get() }），但 plainConfig 已经把它拆开 → plain.stateDir 要么是真路径、要么是 undefined，永远拿不到盒子。
  //   ① 与 ② 互斥（② 的前提是该键存在并被盒子包着），实际成立的只有 ①：
  //   path.join('', 'mode.txt') 得到**相对路径** → mode.txt 落到宿主进程 CWD，
  //   规范目录里那份 mode.txt 永远读不到（二分法开关形同虚设：在 CWD 丢一个写
  //   `no-pre` 的 mode.txt 就能让整个 pre-execute 静默消失）。
  //   所以三处 gcOff 调用统一用 diagnosticDir —— 与诊断日志、判定记录同一个来源。
  if (gcOff('all', diagnosticDir)) {
    (ctx?.logger ?? console).warn?.('[dsh-goal-contract] mode=off：本次加载不注册任何钩子与工具（二分法开关）');
    return;
  }
  // ★ 旧状态目录 → 新状态目录的**一次性复制**（只读旧、只写新）。
  //   用户的 36 组历史账本在旧目录里：复制一份到新目录 → 新记录只落新目录，
  //   旧目录原样冻结（一个文件都不删、不移、不写）。
  const migration = explicitStateDir === ''
    ? migrateLegacyStateDir({ logger })
    : { copied: false, reason: 'explicit', from: '', to: '' };
  // 读目录：新目录不存在、旧目录存在 → 读旧目录（历史账本在那儿）。
  const readStateDir = resolveReadStateDir(explicitStateDir, { logger });
  // 账本放哪：迁成了 → 新目录；没迁成（复制失败）→ 旧目录
  //   （宁可继续写旧目录，也绝不拿历史账本去换「目录整洁」）。
  const ledgerStateDir = migration.copied ? diagnosticDir : readStateDir;
  // 当前走到哪一步：出异常时靠它定位（写进 apply-error.log 的 stage= 字段）。
  let stage = 'init';
  try {
    stage = 'ledger';
    const port = domainLedgerPort(ctx, { stateDir: ledgerStateDir, logger });
    const ledger = createLedger(port, { logger });
    // ★★★ task-95：**账本建好后立刻回填到外层变量**。
    //   `goalContractLedger`（上面声明的那个外层 `let`）在发布器的闭包里被读 ——
    //   以前**只有声明、没有回填** ⇒ 它永远是 null ⇒ 发布器把 `ledger: null`
    //   传进 createGoalContractStatePayloadReader ⇒ projection.js 里
    //   `await ledger.read(sessionId)` 抛
    //   `TypeError: Cannot read properties of null (reading 'read')`
    //   ⇒ 被 publisher 的 catch 吃掉 ⇒ 状态永远发不出去（read-failed）。
    //   task-85 那次只搬走了声明（块作用域的坑），**回填那一行没写**。
    goalContractLedger = ledger;

    // ★★ t99：账本分片**保留策略**（用户拍板：只保留最近 30 天）——
    //   启动时清一次（节流：apply() 再被调用也不重扫），只动 `<stateDir>/ledger/` 这一层的 `.jsonl`。
    runLedgerRetentionOnce(ledgerStateDir, { logger });

    // ══════════════════════════════════════════════════════════════════════════
    // ── ★★★ t31：新检测器（sentinel）的**接线**（施工总纲 §5.2 / §6.3 / §7 / §8）
    // ══════════════════════════════════════════════════════════════════════════
    //
    // ★ 这一块只做三件事，判定一个字节都不在这里：
    //   ① 造一个运行层（`src/detect-runtime.js`），把五类宿主事件喂进去；
    //   ② 按**模式**决定谁注入（active = 新检测注入；legacy = 老检测照旧、新检测只写审计）；
    //   ③ 把它的提醒**塞回上下文**（注入动作在本文件，检测器只产文本）。
    //
    // ★★ 三条边界（与总纲 §5.2 逐条对应）：
    //   · **注入权唯一**：同一模型步最多注入一条提醒。本文件用 `sentinelStepInjection`
    //     记「这一步谁已经注入过」—— 新检测与老检测**谁先谁占**，后来的一律让路。
    //     （`detect-runtime.js` 自己还有一个按回合的注入门，这里再按**模型步**锁一道：
    //      真机上「回合」与「模型步」不是一回事，只锁回合挡不住同一个回合里的两次 pre-step。）
    //   · **状态权唯一**：检测器的状态只写 `<stateDir>/sentinel/`，老账本一个字节都不碰。
    //   · **展示权划分**：本块**不注册面板、不改前端**（面板是 t10 的事）。
    //
    // ★★ 默认 active 是**用户 2026-12-08 拍板**的（施工总纲 §9）。
    //   「只有用户本人能关」⇒ 这里**没有任何自动切换**：`sentinelMode` 只在
    //   ① apply 时从磁盘读一次、② HTTP 路由 POST 时改一次。
    //   代码里搜不到任何「命中多少次就切 legacy」之类的逻辑 —— 那是红线。

    /**
     * 账本读的**上限**（毫秒）—— 新检测器在回合收尾时读老账本用。
     *
     * ★★ t84（F4）：真机上老账本读起来可能很慢（几百毫秒到几十秒），
     *   而**审计必须在这一轮里落盘** —— 不许出现「账本已写、审计长期缺失」。
     *   ⇒ 账本读最多等这么久；等不到就用上一轮的缓存判定，**审计照写**。
     *   ★ 取 5000 的理由：正常读（本插件自己的分片账本 = 读一个文件）是毫秒级；
     *     5000 足够覆盖「慢但没坏」的情况，又不会让每一轮都被拖住。
     */
    const SENTINEL_LEDGER_READ_TIMEOUT_MS = 5000;
/**
 * ★★ t10：读「子代理还在跑吗」的**超时**（毫秒）。
 *   ★ 回合收尾不能被它拖住 ⇒ 超时按「读不到」处理（不冒充等待）。
 */
const SENTINEL_SUBAGENT_READ_TIMEOUT_MS = 3000;

    // ★★ t12：数据目录（`<插件根>/data/`）的**过期清理**（用户 2026-11-26 拍板的两档口径）——
    //   启动时清一次（节流：apply() 再被调用也不重扫）。
    //   ★ 以前 `changelog-store.js` 里那三件套（`listTrackedGoals` / `planCleanup` / `applyCleanup`）
    //     **全仓零调用点** ⇒ `data/` 只增不删（真机实测 882 个目录）——
    //     这条就是把它接进启动流程的那一段。
    //   ★ 根目录 = `PLUGIN_ROOT`：与写入端（`syncChangelogDoc`）**同一个来源**
    //     （一个决定只留一条路 —— 清理与写入不许各看各的目录）。
    //   ★ 「目标结束了没」问账本（`complete` 才算结束）；问不出来 ⇒ 按进行中算（宁留不误删）。
    //   ★ **放在这个常量后面**：下面的回调要用账本读的超时上限（写在前面会撞 TDZ）。
    //   ★ 不 await：apply() 的同步段里不许有 await（挂载链会 inactive）⇒ 放飞。
    void runChangelogCleanupOnce(PLUGIN_ROOT, {
        logger,
        stateDir: diagnosticDir,
        isActive: async (goalId) => {
            const goalState = await withSentinelTimeout(
                ledger.state(goalId),
                SENTINEL_LEDGER_READ_TIMEOUT_MS,
                undefined,
            );
            // ★ 读不到 ⇒ undefined ⇒ 按进行中算（保留）。
            return String(goalState?.state ?? 'active') !== 'complete';
        },
    });

    /**
     * 当前检测模式（`active` / `legacy`）。
     *
     * ★ 初值从**磁盘**读（`<stateDir>/sentinel/config.json`；读不到 = active）。
     * ★ 之后只在 HTTP 路由 POST 时被改（{@link applySentinelMode}）。
     */
    let sentinelMode = readSentinelMode(diagnosticDir, { logger });

    /** 运行层实例（按模式懒建；换模式就重建 —— 检测器的 mode 是只读的）。 */
    let sentinelRuntime = null;
    /** 实例是按哪个模式建的（与 `sentinelMode` 不一致就重建）。 */
    let sentinelRuntimeMode = '';

    /** 这一轮**要注入**的提醒（turn-stopping 判定 → 下一个 pre-step 注入；取走即删）。 */
    const sentinelNoticePending = new Map();
    /** 本模型步**已经注入过**的来源（会话 → 来源）。pre-step 开头清空。 */
    const sentinelStepInjection = new Map();
    /**
     * 账本增量读数的游标（会话 → `{ mark: 已见过的最大序号, established: 基线是否已建立 }`）。
     *
     * ★ 为什么用**序号**（追加位置，1 起）而不是 `revision`：
     *   `revision` 是**契约的修订号** —— 只有 declare / amend 会把它顶上去；
     *   其余条目（milestone / accept / owe / settle / route / queue…）记的
     *   **都是当时的契约修订号**，同一份契约下它们全都一样。
     *   ⇒ 拿 `revision` 当游标，非契约类写入**永远**跨不过那道线
     *     （`revision > mark` 恒为假）⇒ 施工总纲 §7.2 的证据 ③④⑤
     *     （里程碑变化 / 记了进展 / 记了欠账）**永远判不出来**
     *     ⇒ 模型明明记了进展，却被判「没处理」⇒ 真机上每轮一条误报提醒。
     *   序号（追加位置）是**单调递增**的，拿它当游标才对。
     */
    const sentinelLedgerMarks = new Map();
    /**
     * 会话 → 上一轮读到的账本快照（`{delta, entries, contract}`）。
     *
     * ★ 用途（t84 F4）：账本读**超时/失败**时用这一份兜底 ——
     *   审计必须在这一轮里落盘（不许「账本已写、审计长期缺失」），
     *   判定用旧一点的数据也比没有审计强。
     * @type {Map<string, {delta: any[]|null, entries: any[], contract: any}>}
     */
    const sentinelLedgerSnapshots = new Map();
    /**
     * 上一轮账本读**卡住了**的会话（这一轮不等，直接用缓存 + 后台补读）。
     *
     * ★ 为什么要有：真机上老账本读起来可能很慢 ⇒ 每轮都等满超时会把每一轮都拖住。
     *   卡住一次之后，下一轮**不等**（用缓存判定）⇒ 最多只拖慢一轮。
     * @type {Set<string>}
     */
    const sentinelLedgerStalled = new Set();
    /**
     * 本轮账本增量（**同步**读得到的那一份）。
     *
     * ★ 为什么要一个「中转变量」：`detect-runtime.js` 的 `ledgerRead` 是**同步**调的，
     *   而读账本是 `await ledger.history(...)`（异步）。所以由 turn-stopping
     *   **先算好放进这个变量**，运行层再同步取走 —— 两边的时序就对上了。
     */
    let sentinelLedgerDelta = null;
    /** 本轮里程碑（同上：turn-stopping 算好，运行层同步取）。 */
    let sentinelMilestones = null;

    /**
     * 造（或换）运行层实例。
     *
     * ★ 为什么换模式要**重建**而不是改字段：`detect-runtime.js` 的 mode 是
     *   **只读**的（它故意不提供 setMode —— 检测器不许自己改自己的检测口径）。
     *   重建的代价是「窗口计数从头数」（换模式那一轮的空转窗口重新开始），
     *   这个代价**如实写在这里**：换模式是人手动做的低频动作，远小于「检测器自己偷偷切模式」的风险。
     *
     * @returns {object} 运行层实例。
     */
    const getSentinelRuntime = () => {
      try {
        if (sentinelRuntime !== null && sentinelRuntimeMode === sentinelMode) return sentinelRuntime;
        sentinelRuntimeMode = sentinelMode;
        sentinelRuntime = createDetectRuntime({
          // ★ 状态目录 = 插件现有状态目录下的 `sentinel/` 子目录（检测器自己再拼一层）。
          stateDir: diagnosticDir,
          mode: sentinelMode,
          logger,
          // ★ 只读：本轮的账本增量（同步取上面那个中转变量；没有就走空）。
          ledgerRead: () => sentinelLedgerDelta,
          // ★ 只读：本轮的里程碑（层2「终态」要用；没有就不判终态 —— 少判，不误判）。
          milestones: () => sentinelMilestones,
          // ★★ t12：**stop 开关**（配置项 `idle.stop`）—— 与老路径**同一个旋钮**。
          //   老路径把 `plain.idle.stop` 传给 `decideIdleAction`；新检测器也照传，
          //   否则「关掉拦截」在默认模式（active）下就失灵了（一个决定只留一条路）。
          stopEnabled: plain?.idle?.stop !== false,
        });
        logger.info?.(
          `[${name}] 新检测器已就绪（mode=${sentinelMode}，状态目录 ${path.join(diagnosticDir, 'sentinel')}）`,
        );
        return sentinelRuntime;
      } catch (error) {
     // degrade: ★ fail-open：造不出来就当「没有新检测器」—— 老检测器照旧，绝不把回合弄崩。
        // ★ fail-open：造不出来就当「没有新检测器」—— 老检测器照旧，绝不把回合弄崩。
        logger.warn?.(`[${name}] 新检测器创建失败（老检测器照旧）: ${error?.message ?? error}`);
        return null;
      }
    };

    /**
     * 切检测模式（**只由 HTTP 路由调**；返回形状给路由回包用）。
     *
     * ★ 不做任何「自动切换」：这是全文件**唯一**改 `sentinelMode` 的地方。
     *
     * @param {string} next 目标模式（路由已校验过只能是 active / legacy）。
     * @returns {{ok: boolean, mode: string, previous?: string}} 结果。
     */
    const applySentinelMode = (next) => {
      const wanted = String(next ?? '').trim().toLowerCase();
      if (wanted !== DETECT_MODE_ACTIVE && wanted !== DETECT_MODE_LEGACY) {
        return { ok: false, mode: sentinelMode, error: 'mode-rejected' };
      }
      const previous = sentinelMode;
      sentinelMode = wanted;
      // ★ 换代：下次取用时按新模式重建（丢窗口计数是已知代价，见 getSentinelRuntime）。
      sentinelRuntime = null;
      sentinelRuntimeMode = '';
      logger.info?.(`[${name}] 检测模式已切换：${previous} → ${wanted}（新检测器按新模式重建）`);
      return { ok: true, mode: wanted, previous };
    };

    /**
     * 本模型步的注入权：问一句「这一步还能不能注入」。
     *
     * @param {string} sessionId 会话 id。
     * @param {string} source 想注入的来源（`sentinel` / `legacy`）。
     * @returns {boolean} true = 允许注入。
     */
    const canInjectThisStep = (sessionId, source) => {
      const owner = String(sentinelStepInjection.get(String(sessionId ?? '')) ?? '');
      if (owner === '') return true;
      return owner === source;
    };

    /**
     * 记下「这一步由谁注入了」。
     *
     * @param {string} sessionId 会话 id。
     * @param {string} source 来源。
     * @returns {void}
     */
    const noteStepInjection = (sessionId, source) => {
      sentinelStepInjection.set(String(sessionId ?? ''), String(source ?? ''));
    };

    /**
     * 老检测器要注入之前，**必须先问这一句**（施工总纲 §5.2「注入权唯一」）。
     *
     * ★ 两道锁都要过（缺一道就会双注入，真机上已经见过）：
     *   ① **步级锁**（{@link canInjectThisStep}）：同一个 pre-step 里新检测已经注入过了 ⇒ 让路；
     *   ② **回合级门**（运行层的 `noteInjection(sessionId,'legacy')`）：
     *      本回合已经由 `sentinel` 认领过注入权 ⇒ 返回 false ⇒ **不许注入**。
     *   ★ 顺序硬性：**先 onTurnEnd、再问这一句**（本文件就是按这个顺序写的：
     *     turn-stopping 里先跑 `runSentinelTurnEnd`，pre-step 里才问老检测要不要注入）。
     *     写反了就会出现「两条提醒同时插进会话」—— 那正是这套门要挡的东西。
     * ★ fail-open 的方向：问不到（运行层没就绪 / 抛错）⇒ **按「不许注入」处理**
     *   （宁可少一条老提醒，也绝不让会话里出现两份互相矛盾的提示）。
     *
     * @param {string} sessionId 会话 id。
     * @returns {boolean} true = 允许老检测器注入。
     */
    const canLegacyInject = (sessionId) => {
      if (!canInjectThisStep(sessionId, 'legacy')) return false;
      try {
        const runtime = getSentinelRuntime();
        if (runtime === null) return true;
        return runtime.noteInjection(sessionId, INJECT_SOURCE_LEGACY) !== false;
      } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
        logger.debug?.(`[${name}] 注入门问失败（按「不许注入」处理）: ${error?.message ?? error}`);
        return false;
      }
    };

    /**
     * 读本轮账本（**带序号的全量条目**；增量由 {@link takeSentinelLedgerDelta} 算）。
     *
     * ★ 口径：按**序号**游标算 —— 只有比「上次结算时见过的最大序号」更新的条目才算本轮新增。
     *   ★ 为什么不用 `revision`：它是**契约修订号**（见 {@link sentinelLedgerMarks} 的说明），
     *     非契约类写入全都带着同一个修订号 ⇒ 当游标会让 §7.2 的证据 ③④⑤ 永远判不出来。
     *   ★ 为什么不用条目数：账本是**分片追加**的，`history(limit)` 可能被截断，
     *     数长度会在截断时凭空多出「增量」（假证据比没证据更糟）。
     *     序号按**全量**顺序算（`numberedHistory`），**不受 limit 影响**。
     *   ★ 第一次跑**不算增量**：那一轮看到的是**历史**，不是本轮新增。
     *     ★ 这里用 `established` 标志记这件事，**不拿「游标为 0」当代理** ——
     *       没有契约的会话游标永远是 0，拿它当代理会让增量**永远**判不出来。
     *
     * @param {string} sessionId 会话 id。
     * @returns {Promise<Array<{ordinal: number, entry: any}>|null>} 带序号的条目（读不到给 null）。
     */
    const readSentinelLedgerDelta = async (sessionId) => {
      try {
        const key = String(sessionId ?? '');
        // ★ 读**带序号**的那份（序号 = 追加位置，1 起；按全量顺序算，不受 limit 截断）。
        const numbered = typeof ledger.numberedHistory === 'function'
          ? await ledger.numberedHistory(key)
          : null;
        if (!Array.isArray(numbered)) return null;
        return numbered;
      } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
        logger.debug?.(`[${name}] 新检测器读账本增量失败（按没有增量处理）: ${error?.message ?? error}`);
        return null;
      }
    };

    /**
     * 按**序号**算本轮新增的账本条目（游标），顺带给出**全量条目**（算验收完成度用）。
     *
     * ★ 游标口径（t52 修）：按**序号**（追加位置，1 起），不用 `revision`
     *   （那是**契约修订号** —— 非契约类写入全都带着同一个修订号 ⇒ 当游标会让
     *   §7.2 的证据 ③④⑤ **永远判不出来**）。
     * ★ 第一次跑**不算增量**：那一轮看到的是**历史**，不是本轮新增。
     * ★ 不用条目数当增量：账本是**分片追加**的，`history(limit)` 可能被截断，
     *   数长度会在截断时凭空多出「增量」（假证据比没证据更糟）。
     * ★★ t84（F4）：游标**只在这一读真的用上了的时候**才推进 ——
     *   读超时那次若也推进了游标，那一批条目就被跳过 ⇒ 证据 ③④⑤ 丢了。
     *
     * @param {string} key 会话 id。
     * @param {Array<{ordinal: number, entry: any}>} numbered 带序号的条目。
     * @returns {{delta: any[]|null, entries: any[]}} 本轮增量 + 全量条目。
     */
    const takeSentinelLedgerDelta = (key, numbered) => {
      const state = sentinelLedgerMarks.get(key) ?? { mark: 0, established: false };
      const mark = Number(state.mark ?? 0);
      let maxOrdinal = mark;
      const fresh = [];
      const entries = [];
      for (const one of Array.isArray(numbered) ? numbered : []) {
        const ordinal = Number(one?.ordinal);
        if (!Number.isFinite(ordinal)) continue;
        if (ordinal > maxOrdinal) maxOrdinal = ordinal;
        if (state.established === true && ordinal > mark) fresh.push(one?.entry);
        entries.push(one?.entry);
      }
      sentinelLedgerMarks.set(key, { mark: maxOrdinal, established: true });
      return { delta: fresh.length > 0 ? fresh : null, entries };
    };

    /**
     * 读账本（**带上限**）：等不到就返回 undefined（调用方用缓存兜底）。
     *
     * ★ t84（F4）：这一读卡住时**不许**把这一轮也拖住 ——
     *   超时 ⇒ 返回 undefined（调用方用上一轮的缓存），并标记「卡住了」；
     *   下一轮**不等**（直接用缓存 + 后台补读）⇒ 最多只拖慢一轮。
     *
     * @param {string} sessionId 会话 id。
     * @returns {Promise<Array<{ordinal: number, entry: any}>|undefined>} 带序号的条目（超时/失败给 undefined）。
     */
    const readSentinelLedgerWithLimit = async (sessionId) => {
      const key = String(sessionId ?? '');
      if (sentinelLedgerStalled.has(key)) {
        // ★ 上一轮卡住了 ⇒ 这一轮**不等**（用缓存判定），后台补一次读。
        sentinelLedgerStalled.delete(key);
        void refreshSentinelLedgerEntries(key);
        return undefined;
      }
      const numbered = await withSentinelTimeout(
        readSentinelLedgerDelta(key),
        SENTINEL_LEDGER_READ_TIMEOUT_MS,
        undefined,
      );
      if (!Array.isArray(numbered)) {
        sentinelLedgerStalled.add(key);
        logger.warn?.(
          `[${name}] 新检测器读账本超时（${SENTINEL_LEDGER_READ_TIMEOUT_MS}ms）—— 这一轮用上一轮的缓存判定，审计照写`,
        );
        return undefined;
      }
      return numbered;
    };

    /**
     * 后台补一次账本读（**只刷新条目与契约，不推进游标**）。
     *
     * ★ 为什么不动游标：游标推进 = 「这一批条目已经算过增量了」。
     *   后台补读的那一批**这一轮还没用上** ⇒ 推进了就等于跳过它们 ⇒ 证据 ③④⑤ 丢了。
     *
     * @param {string} sessionId 会话 id。
     * @returns {Promise<void>}
     */
    const refreshSentinelLedgerEntries = async (sessionId) => {
      try {
        const key = String(sessionId ?? '');
        const numbered = await readSentinelLedgerDelta(key);
        if (!Array.isArray(numbered)) return;
        const cached = sentinelLedgerSnapshots.get(key) ?? { delta: null, entries: [], contract: null };
        sentinelLedgerSnapshots.set(key, {
          delta: cached.delta,
          entries: numbered.map((one) => one?.entry),
          contract: cached.contract,
        });
      } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        logger.debug?.(`[${name}] 新检测器后台补读账本失败（忽略）: ${error?.message ?? error}`);
      }
    };

    /**
     * 把契约里的验收条目摊平成**里程碑数组**（层2「终态」的输入）。
     *
     * ★ 形状与老哨兵那段**同一口径**（`{id, title, done}`）——
     *   两处各算一份会漂，所以这里只抄**口径**（摊平规则），不改老那段。
     *
     * ★★ t84（F1）：完成度**按账本的 accept 记录算**（与面板同一把尺）。
     *   病根（t63 真机实测）：验收完成只记在**账本的 accept 记录**上
     *   （`accept.checked = true`），**契约的 acceptance 条目上没有 `done` 标志**
     *   ⇒ 以前只读 `one?.done === true` ⇒ 喂给判定内核的 milestones 永远 `done=false`
     *   ⇒ 层2「终态」在真机上**永远不触发**（实测：验收真的通过了，idle 行仍是 not-idle）。
     *   ⇒ 现在按账本记录算：`reduceAcceptanceState`（**服务端那一份**，与面板逐条同口径）。
     *   ★ 契约里声明的 `done` 仍作**兜底**：只有「账本里从没有 accept 记录碰过这一条」
     *     时才用它（账本有记录时**以记录为准**，包括 `checked:false` 的撤销）。
     *   ★ 已结案（`acceptance-closed`）的条目**不再作数** ⇒ 不进这一层（与面板同口径）。
     *
     * @param {any} contract 账本里的契约。
     * @param {any[]} [entries] 账本条目（时间正序）。
     * @returns {object[]} 里程碑数组。
     */
    const flattenSentinelMilestones = (contract, entries = null) => {
      const out = [];
      const list = Array.isArray(contract?.acceptance) ? contract.acceptance : [];
      // ★ 摊平口径与账本读侧一致（`acceptanceItems` 幂等：已摊平的再摊一次逐字相同）。
      const items = acceptanceItems(list);
      // ★ 按账本 accept 记录算完成度（与面板同口径）。
      let state = null;
      if (Array.isArray(entries) && entries.length > 0) {
        try {
          state = reduceAcceptanceState(entries, list);
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
          logger.debug?.(`[${name}] 新检测器算验收完成度失败（按契约声明的 done 兜底）: ${error?.message ?? error}`);
          state = null;
        }
      }
      const touched = sentinelAcceptTitles(entries);
      for (let index = 0; index < items.length; index += 1) {
        const one = items[index] ?? {};
        const stateItem = state?.items?.[index] ?? null;
        if (stateItem?.closed === true) continue;
        const subs = Array.isArray(one?.milestones) ? one.milestones : [];
        if (subs.length === 0) {
          const title = String(one?.title ?? '');
          const checked = stateItem?.checked === true;
          const declared = one?.done === true;
          out.push({ title, done: checked || (declared && !touched.has(title)) });
          continue;
        }
        for (const sub of subs) {
          const hit = (stateItem?.milestones ?? []).find((one2) => String(one2?.id ?? '') === String(sub?.id ?? ''));
          // ★ 里程碑级：账本有记录以记录为准（含 checked:false 的撤销）；
          //   没有记录才回落契约里声明的 `done`。
          out.push({
            id: String(sub?.id ?? ''),
            title: String(sub?.title ?? ''),
            done: hit ? (hit.checked === true) : (sub?.done === true),
          });
        }
      }
      return out;
    };

    /**
     * 账本里**被 accept 记录碰过**的验收条目标题（**文本即身份**，与面板同一把尺）。
     *
     * ★ 只用来判「这一条有没有被账本记录管过」——
     *   管过就以账本为准（哪怕是撤销）；没管过才用契约里声明的 `done`。
     *
     * @param {any[]} entries 账本条目（时间正序）。
     * @returns {Set<string>} 标题集合。
     */
    const sentinelAcceptTitles = (entries) => {
      const out = new Set();
      for (const entry of Array.isArray(entries) ? entries : []) {
        if (entry?.kind !== 'accept') continue;
        const text = typeof entry?.accept?.text === 'string' ? entry.accept.text : '';
        if (text !== '') out.add(text);
      }
      return out;
    };

    /**
     * 回合收尾：跑一次新检测器（消息生命周期 + 四层空转），并把要注入的提醒记下来。
     *
     * ★ **每轮都跑**（不管有没有契约）—— 审计与消息状态不能因为「这个会话没声明目标」就断掉。
     * ★ fail-open：任何异常只 debug，绝不影响这一轮（更不抛给宿主）。
     * ★★ t84（F4）：**账本读有上限**（{@link SENTINEL_LEDGER_READ_TIMEOUT_MS}）——
     *   真机上老账本读起来可能很慢，而**审计必须在这一轮里落盘**
     *   （不许出现「账本已写、审计长期缺失」）⇒ 等不到就用上一轮的缓存，审计照写。
     *   ★ 写审计的**时序**（离线对齐用）：审计行在 `agent/turn-stopping` 里追加，
     *   行的 `at` = **回合结束时刻** ⇒ 按 `at` 对齐回合（不按文件末尾）。
     *   ★ t79：审计改成异步写 ⇒ 回合收尾处显式 `await runtime.flushAudit?.()`，
     *   保证「回合收尾时审计已在盘上」（否则离线回放按 `at` 对齐会读不到这一行）。
     *
     * @param {any} payload 宿主事件负载。
     * @param {string} sessionId 会话 id。
     * @returns {Promise<void>}
     */
    /**
     * ★★ t12：默认模式（active）下的**空转 stop** —— 动作与老路径**同一套**。
     *
     * ★ 为什么要有这一段：
     *   老路径在 active 模式下**只记审计、不拦**（施工总纲 §5.2：动作交给新检测器），
     *   而新检测器当时**只有 hint / escalate、没有 stop 分支** ⇒ 默认模式下
     *   「空转就停」这条路径**整个不可达**（插件简介里写的「stop the agent」不成立）。
     *   现在新检测器把「老节奏判成 stop 了」报过来（`decision.idle.stop`），
     *   本段负责**动作** —— 与老路径逐条对齐：
     *   disarm 原生目标 → 排下一轮的暂停提示 → 记异常提醒 → 通知主代理。
     *
     * ★ 判据**一个字都没新造**：还是老 `decideIdleAction` 的四个条件
     *   （stopMode ∧ hintsUsed≥上限 ∧ confirmed ∧ evidence），运行层只负责判、这里只负责做。
     *
     * @param {any} payload 宿主事件负载。
     * @param {string} sessionId 会话 id。
     * @param {object} decision 运行层的判定结果。
     * @returns {Promise<void>}
     */
    const handleSentinelIdleStop = async (payload, sessionId, decision) => {
      const verdict = decision?.idle?.verdict ?? null;
      const why = String(verdict?.reason ?? '').trim();
      const reason = String(decision?.idle?.reason ?? '').trim();
      const paused = await disarmNativeGoal({ goals: resolveGoals(), agent: payload?.agent, logger });
      // ★ 下一轮开头念这句（与老路径同一句、同一时序：判定发生在收尾，正文已经发出去了）。
      sentinelNoticePending.set(sessionId, {
        text: String(decision?.idle?.stopText ?? IDLE_STOP_MESSAGE),
        kind: DETECT_KIND_IDLE,
      });
      // ★★ 与老路径同款：拦截这一刻记一条异常提醒（check id 固定 `idle-interrupted`）。
      try {
        void writeIdleInterruptAnomaly({
          ledger,
          debts,
          logger,
          sessionId,
          detail: {
            why,
            reason,
            confirmation: String(verdict?.confirmation ?? ''),
            evidence: Array.isArray(verdict?.codeEvidence?.signals) ? verdict.codeEvidence.signals : [],
          },
        });
      } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        logger?.warn?.(`[${name}] 空转拦截记录写入失败（不影响拦截）: ${error?.message ?? error}`);
      }
      // ★ 子代理被空转拦截 ⇒ 给主代理留一条待通知（与老路径同款）。
      try {
        noteInterruptToRoot(sessionId, {
          check: IDLE_INTERRUPT_CHECK_ID,
          content: `空转被拦截：${why || '(无理由)'}`,
        });
      } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        logger?.debug?.(`[${name}] 空转拦截通知主代理失败（不影响拦截）: ${error?.message ?? error}`);
      }
      logger?.info?.(`[${name}] 空转命中（默认模式 stop）：` + (why || '(无理由)')
        + '｜' + reason
        + '｜暂停原生目标=' + (paused.disarmed ? '成功' : paused.reason));
    };

    const runSentinelTurnEnd = async (payload, sessionId) => {
      try {
        const runtime = getSentinelRuntime();
        if (runtime === null) return;
        // ① 先把运行层要同步读的两样东西备好（账本增量 / 里程碑）。
        //    ★ 两样都**有上限**：账本读慢 ⇒ 这一轮用上一轮的缓存判定，审计照写。
        const key = String(sessionId ?? '');
        const [numbered, contractRead] = await Promise.all([
          readSentinelLedgerWithLimit(key),
          withSentinelTimeout(ledger.read(key), SENTINEL_LEDGER_READ_TIMEOUT_MS, undefined),
        ]);
        const cached = sentinelLedgerSnapshots.get(key) ?? null;
        const snapshot = Array.isArray(numbered)
          ? { ...takeSentinelLedgerDelta(key, numbered), contract: contractRead === undefined ? (cached?.contract ?? null) : contractRead }
          : cached;
        if (snapshot !== null) sentinelLedgerSnapshots.set(key, snapshot);
        const contract = snapshot?.contract ?? null;
        sentinelLedgerDelta = snapshot?.delta ?? null;
        sentinelMilestones = flattenSentinelMilestones(contract, snapshot?.entries ?? null);
        // ② 待答清单（**不注入也没关系**：运行层会按「反问即挂起」降级处理）。
        let pendingQuestions = null;
        try {
          pendingQuestions = pendingQuestionsForJudge(sessionId);
        } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
          pendingQuestions = null;
        }
        // ★★ t10（用户拍板）：这个会话名下**还有几个子代理正在跑**？
        //   · 口径 = 宿主子代理树 + 每个成员的**实时 running 状态**（不认任何生态名）。
        //   · **异步**（子代理树异步列出来）⇒ 这里 await；带**超时兜底**（不拖住回合收尾）。
        //   · 读不到 / 超时 / 抛错 ⇒ null ⇒ **不冒充等待**（按其它层判），并写一条日志说明原因。
        let runningSubagents = null;
        try {
          const info = await withSentinelTimeout(
            readRunningSubagents({ ctx, agent: payload?.agent ?? null, sessionId }),
            SENTINEL_SUBAGENT_READ_TIMEOUT_MS,
            null,
          );
          runningSubagents = info?.running ?? null;
          if (info?.reason) logger.debug?.('[空转哨兵] 子代理状态：' + info.reason);
        } catch (error) {
          // degrade: 子代理状态读不出来 ⇒ 按「不算等待」处理（不冒充等待），并写一条 debug 日志
          runningSubagents = null;
          logger.debug?.('[空转哨兵] 子代理状态读不出来（按不算等待处理）：' + String(error?.message ?? error));
        }
        // ③ 判定（运行层自己写审计；这里只关心「要不要注入」）。
        const decision = runtime.onTurnEnd(payload, {
          pendingQuestions,
          // ★ 在跑的团队任务：本插件**不知道**（也不拿它当等待态判据 —— 看「有没有子代理在跑」只看宿主接口）。
          pendingTasks: null,
          // ★★ t10 + t28：**层1 等待态唯一来源** = 宿主子代理运行状态（readRunningSubagents 读到的
          //   正在 running 的子代理数）。> 0 ⇒ 等待（不判空转、不提示、不拦截，无时间窗 / 无预算）；
          //   没有 / 读不到（null 归成 0）⇒ 不等待，当轮立即可判空转。
          runningSubagents,
        });
        if (!decision || typeof decision !== 'object') return;
        const text = String(decision.text ?? '').trim();
        if (decision.injected === true && text !== '') {
          // ④ 记下来，下一个 pre-step 注入（与老哨兵「上一轮判完、下一轮开头念」同一时序）。
          // ★★ t41（t19 审查 F2 / F6）：**连 kind 一起记** ——
          //   「这一轮没处理用户说的话」（kind=message）与「你空转了」（kind=idle）
          //   语义完全不同 ⇒ 审计里必须分两类（unhandled-message / detector-notice），
          //   开关也才关得掉其中一类。以前只记文本 ⇒ 审计里只能借用别人的类名。
          sentinelNoticePending.set(sessionId, { text, kind: String(decision.kind ?? '') });
          logger.info?.(`[${name}] 新检测器要注入一条提醒（kind=${String(decision.kind ?? '')}，下一个模型步注入）`);
        } else {
          sentinelNoticePending.delete(sessionId);
        }
        // ★★ t12：**stop 分支**（默认模式 active 下「空转就停」必须真的停）。
        //   判据在运行层（老 decideIdleAction 的四个条件），这里只做**动作**：
        //   disarm 原生目标 + 下一轮念暂停提示 + 记异常提醒 + 通知主代理（与老路径同一套）。
        //   ★ 只在 active 下做：legacy 模式的老路径**自己**会拦（那边是同一条老口径）。
        if (sentinelMode === DETECT_MODE_ACTIVE && decision?.idle?.stop === true) {
          await handleSentinelIdleStop(payload, sessionId, decision);
        }
      } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        logger.debug?.(`[${name}] 新检测器回合收尾失败（fail-open，不影响这一轮）: ${error?.message ?? error}`);
      }
    };

    // ── 把控制器注册给路由层（GET 读状态 / POST 切模式）──────────────────────
    //   ★ 路由在 state-route.js，检测器在本文件 ⇒ 用一次注册递过去（与 setLocksReader 同款）。
    try {
      setSentinelController({
        getMode: () => sentinelMode,
        setMode: (next) => applySentinelMode(next),
        readState: () => {
          // ★ 只读快照：排障要能一眼看到「当前模式 + 状态目录 + 最近一轮的审计文件在不在」。
          let auditExists = false;
          try {
            auditExists = fs.existsSync(path.join(diagnosticDir, 'sentinel', 'audit.jsonl'));
          } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            auditExists = false;
          }
          return {
            mode: sentinelMode,
            stateDir: diagnosticDir,
            sentinelDir: path.join(diagnosticDir, 'sentinel'),
            auditExists,
          };
        },
      });
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
      logger.debug?.(`[${name}] 新检测器控制器注册失败（路由将报「未就绪」）: ${error?.message ?? error}`);
    }

    const service = createGoalContractService(config, ledger);

    // ── ★★★ t84：自动目标卡 + 新想法队列（模型只抽取，代码做路由）────────────────
    //
    // ★ 三条底线（这一段就是整个功能的合同）：
    //   ① **objective 永不自动改写**：卡里的 objective 只从契约取
    //      （goal-card.js 的 buildGoalCard 里那一行 `contract?.objective`）——
    //      模型输出**没有任何一条路径**能写进 contract.objective。
    //   ② **失败保留旧值**：没有 llm / 超时 / 非法 JSON / 字段缺失 → 一律**不写账本**，
    //      面板继续显示上一版卡片（绝不写半截卡片：脏数据比没卡片更坏）。
    //   ③ **路由在代码里**：模型说 near 不算数，代码按固定规则判它挂 note 还是进队列。
    const cardConfig = { ...(plain?.card ?? {}) };

    // ── ★★ 目标路由闸：会话态（待处理路由）────────────────────────────────
    //
    // ★ 历史病根（用户口径，当时）：代码把用户的话**静默塞进队列**，模型被蒙在鼓里。
    //   当时的修法是「拦住模型、逼它三选一（并入目标 / 排队 / 跳过），选完才放行」。
    //
    // ★★★ t154（F13）：**那个「拦」已经不在了** —— 现在这一段只做两件事：
    //   ① 记下「这一轮有句话没归位」（会话态，供兜底结算用）；
    //   ② 轮末/换轮时按 queue 兜底结算（用户原话一个字不丢，写进账本）。
    //   `routeGateDecision` 里明确写着「不再拦」——**不要再按「闸会拦」理解这段代码**。
    //   模型要靠捕获提醒/召回自己判断怎么归位，不再有工具调用被这里拒绝。
    //
    // ★ 放哪（任务书说「放哪由你定」）：**与目标卡状态同源** ——
    //   待处理路由就是**这一轮目标卡抽取的结论**（「这句话挂不上任何验收条」）。
    //   结论本身已经写进账本（kind='card' / 'queue'），这里只留**这一轮还没处理**的那份会话态。
    //   ★ 不另开一套存储（不新建文件、不另起一个账本域）：多一份真相就多一处漂移。
    //   ★ 为什么是内存态（不落盘）：它是**当轮的未决事项**，不是历史。
    //   落盘反而麻烦：重启后一条「待处理路由」会变成隔天的旧账，把会话锁死。
    //   兜底见 {@link settlePendingRoute}（有效期到了 / 这一轮过去了 → 自动按 queue 处理）。
    const pendingRoutes = new Map();
    // ★★ t33：无契约会话**动过手**的标记（sessionId → true）。
    //   由 tools/pre-execute 置位（只读命令不置位），由 pre-step 消费（注入一次提醒）。
    const noGoalWork = new Map();
    // ★★ t41（t19 审查 F4）：`firstGuideSessions` 原来只被一段**条件恒假**的注入写过
    //   （`firstGoalTip` 永远是空串），那段已在 P3-3 里按 §5.1 #14 整体删除 ⇒ 这个 Map 删掉。
    //   ★ 保留 `noGoalWork`：它仍是「动手那一刻」的判据（noGoalTip 删除后它由回收站式清理使用）。
    // ★★ t41（t19 审查 F4 / AC4）：下面这几个 Map（已完成目标去重 / 汇报格式去重 / 检测器提示去重 /
    //   ask 短唤起去重 / 承诺申报去重）在 P3-3 删掉那几条**每回合固定注入**之后
    //   （施工总纲 §5.1 #5 / #6 / #7 / #14）**再没人写、也没人读** ⇒ 死常量，整段删掉。
    //   ★ 保留 `noGoalWork` / `turnEndTips` / `routeHandledKeys` / `settledRoutes`：它们仍是活路径。
    // ★★ t41（t19 审查 F4 / AC4）：上面这段 JSDoc 原本挂在「汇报格式提醒」那个函数上，
    //   那个函数在 P3-3 删掉「汇报格式」注入（§5.1 #4）时就一并没了 ⇒ 这段 JSDoc 成了孤儿，删掉。
    // ★★ R3：**已经处理过**的那些话（会话 → 它们的 key 集合）。
    //   为什么要有：轮末触发会对**同一句**再 arm 一次 → 下一轮结算时留下一条
    //   「模型没有处理这句话」的兜底记录 —— 而模型**明明处理过了**。
    //   **审计会说假话，比不拦更糟。** 所以处理过的话不再 arm。
    const routeHandledKeys = new Map();
    // ★★ t22：**被兜底结算掉**的那些话（会话 → 最近一条结算留痕）。
    //   为什么要有：模型处理这条路由时（以前是旧 `goal_route`，它已按 t148/§16 删除），
    //   要能分清「这句话从来没 arm 过」与「这句话被系统按 queue 结算了」——
    //   后者该告诉它「去队列里看」，否则那句话无处可去（模型卡死）。
    const settledRoutes = new Map();
    // ★★ 回合末提醒：**上一轮真的结算了一条新想法**的会话（sessionId → 结算时刻）。
    //   语义与上面那批**进程内会话态 Map** 同款（不落盘）：
    //   轮末把待处理路由结算掉之后**置位**，下一轮 pre-step **消费一次**就清掉
    //   → 「一次一条、同轮不重复」；
    //   没有路由被结算 → **不置位**（不能变成每轮必响的噪音）。
    const turnEndTips = new Map();
    // ★★ 失败计数器（纯内存，**每个插件实例一份**）。
    //   · 计数由 tools/result 钩子喂（成功清零 / 失败 +1）——见下面「本会话失败的工具调用」那段；
    //   · 拦截由漂移守卫（ctx.tools.guard）读——见下面 guard 注册里的 failInterruptDenial。
    //   ★ 为什么只建这一份：计数由钩子写、拦截由守卫读，两边必须共用**同一份**计数，
    //     建两份就会各数各的，守卫看到的数跟钩子记的数对不上。
    const failCounter = createFailCounter();
    /**
     * ★★ task-3：捕获提醒的小仓库（**每个插件实例一份** —— 见 createCaptureReminderStore）。
     *   兜底时登记「模型没处理用户这句话」，下一轮注入四条判据的提醒；
     *   提醒过了仍没裁决 → 自动流转到未完结事项。
     */
    const captureStore = createCaptureReminderStore({
        // ★★ 去重状态**落盘**（插件重载 / DSH 重启后同一句不再重复提醒）。
        //   状态目录的取法**照二审 / 轮次控制那一组**（同一个作用域的 diagnosticDir）——
        //   不自己拼路径，也不另起一个目录口径。
        loadSeen: () => readCaptureSeen(diagnosticDir, { logger }),
        saveSeen: (seen) => writeCaptureSeen(diagnosticDir, seen, { logger }),
    });
    /**
     * ★★ 轮次控制 · 软提示的接线（每个插件实例一份）。
     *   判定内核在 src/shortfall.js（纯函数）；这里只做「喂一轮 → 要不要注入」的接线，
     *   外加**给下一单接抽取模型留的待判队列**（takePending / hit）。
     * ★ 阈值从配置读（默认 3，字段不存在也回落，见 resolveShortfallThreshold）。
     */
    const shortfallWiring = createShortfallWiring({
        threshold: resolveShortfallThreshold(plain),
        // ★ 去重状态**落盘**（口径照 createCaptureReminderStore）：插件重载 / DSH 重启后
        //   同一句用户原话不再重复判。状态目录**同一个 diagnosticDir**，不另起口径。
        loadSeen: () => readShortfallSeen(diagnosticDir),
        saveSeen: (seen) => writeShortfallSeen(diagnosticDir, seen),
        logger,
    });
    // ★ 记下当前挂载的接线（下一单接抽取模型时从 shortfallWiringOf() 拿）。
    setShortfallWiring(shortfallWiring);
    /**
     * ★★ 2026-11-25 用户口径：汇报格式**不再每个用户回合都念**。
     *
     * 用户原话：「汇报格式每个用户发话回合注入也不合适，有时候只是调整方向或者确认事情，
     *   不一定有进度，你做成调用了更新历程别或者目标的工具的时候注入。」
     *
     * 所以：模型**真的更新了目标 / 里程碑**（下面这份工具表里任一个成功调用）之后，
     * 下一轮 pre-step 注入**一次**提醒。
     * ★★ 2026-11-26：「用表格汇报 + 做完就勾上」那条内容**已删**（用户拍板）——
     *   这条通道现在只剩「目标超过 100 字，把目标压短」那一句（objectiveOverLimitText）；
     *   **通道没拆**，只是内容换了（守卫见 test/report-format-tip.test.mjs）。
     * 没有进度可汇报的回合（只是在调方向 / 确认事情）一个字都不注入。
     */
    const goalUpdateTips = new Set();
    // ★★ t41（t19 审查 F4 / AC4）：`turnEndTip`（回合末提醒的那句话）在 P3-3 删掉
    //   「回合末提醒」这条注入之后**再没人用** ⇒ 死常量，删掉（施工总纲 §5.1 #12）。

    /**
     * 这一轮的**身份**（同一轮里是同一个 → 下一模型步不算换轮）。
     *
     * ★★★ 2026-11-12 真机事故（**「有闸无出口」的真凶**）：
     *   以前这个身份是**只**从「最后一条宿主注入消息」算出来的（取它的 id，没有 id 就取注入条数）。
     *   而真机上宿主**每个模型步都会重新注入一条 `<goal_round>`**（新 id）——
     *   于是**同一轮里**身份每个模型步都变 → `settlePendingRoute` 的 newTurn 判成真 →
     *   待处理路由被「兜底结算」掉了 → 模型再去处理时只得到「**没有待处理的路由**」。
     *   （★ t154：那段「闸拦下工具、模型正要调 goal_route 三选一」的描述是**当时**的行为；
     *    现在闸恒不拦，这段历史只解释「为什么身份必须按回合算」。）
     *   ★ 铁证（2026-11-12 读真机账本 `~/.dsh/storages/dsh-goal-contract/ledger.json`）：
     *     26 条 route 记录**全部**是 `by='auto'`（兜底结算），**一条** `by='model'` 都没有 ——
     *     模型一次都没能三选一成功过。
     *   ★ 另一份铁证（同一天读同一份账本）：`kind=action` 记录里的轮次号 102→103→104…
     *     **每个用户回合才 +1**（而 pre-step 每个模型步都跑一次）→ 宿主给的
     *     `payload.turn` 就是**回合号**（同一回合内不变、换回合就变）—— 这是权威信号。
     *
     * ★ 现在的口径（**三段拼在一起**，比较时按可靠度取用）：
     *   `turn:<宿主回合号>` —— 权威：有它就以它为准（同一回合内不变）。
     *   `human:<真人那句话的标识>` —— 用户又发话了就变（与 mark 的判据一致）。
     *   `inj:<注入消息的身份>` —— 旧口径：宿主没给回合号时的兜底（自动续轮那一轮没有真人发话）。
     *
     * ★★★ 真机证据（2026-11-12，两条独立读数）：
     *   ① **宿主契约里 `payload.turn` 是存在的**（cordis_inspect_query 取 Host 的
     *      `agent/pre-step` 事件契约）：
     *      `'agent/pre-step'(this, payload: { agent: Agent; messages: UserMessage[];
     *        turn: number; step: number; signal: AbortSignal; modelSelection: … }, next)`
     *      → `turn`（回合号）与 `step`（回合内步数）是**两个独立字段**，
     *      宿主按契约就该给 `turn`。
     *   ② **真机上它每回合才 +1**（读 `~/.dsh/storages/dsh-goal-contract/ledger.json`）：
     *      `kind=action` 记录里的轮次号是 102 → 103 → 104 → …（2026-11-12 00:30 → 00:34 →
     *      00:41 → 00:43 → 00:44 → 00:53 → 01:02 → 01:07 → 01:35 → 01:46），
     *      **一个用户回合 +1**；而同一段时间里 pre-step 的 brief 记录（每个模型步一条）
     *      有十几条 —— 回合号明显**不是**模型步计数。
     *   ③ **反面读数（为什么不能拿注入 id 当轮身份）**：`~/.dsh/storages/dsh-goal-contract/
     *      apply-error.log` 里成对的 route 闸面包屑（arm / settle）**相隔约 11 秒**
     *      （≈ 一个模型步），而两条记录里的 `turn=inj:id:…` **完全相同** ——
     *      说明结算发生时「当前注入身份」已经与 arm 时不同：**注入 id 在同一回合内就会变**
     *      （宿主每个模型步重新注入一条 `<goal_round>`）→ 拿它判「换轮」= 每步误结算一次
     *      = **有闸无出口**。
     *   ④ **兜底**：`payload.turn` 在某些宿主路径下可能缺失 → 此时**按同一轮处理**
     *      （宁可多留一轮，也不误结算）—— 比较顺序见 {@link routeTurnChanged}。
     *
     * @param {any[]} messages pre-step 的 decision.messages。
     * @param {any} [turn] 宿主给的回合号（`payload.turn`）。
     * @returns {string} 身份串；三个信号都认不出时返回空串（调用方据此**不结算**，宁可多留一轮也不误杀）。
     */
    const routeTurnIdentityOf = (messages, turn = null) => {
        const list = Array.isArray(messages) ? messages : [];
        // ① 宿主自己的回合号（同一回合内不变、换回合就变）。
        const turnNumber = Number(turn);
        const turnPart = Number.isFinite(turnNumber) && turnNumber > 0 ? `turn:${turnNumber}` : '';
        // ② 真人那句话的标识（用户又发话了就变）。
        const mark = userTurnMark(list);
        const humanPart = mark === '' ? '' : `human:${mark}`;
        // ③ 宿主注入消息的身份（自动续轮那一轮没有真人发话时用得上）。
        const injected = list.filter((message) => isHarnessInjectedMessage(message) === true);
        let injPart = '';
        if (injected.length > 0) {
            let found = '';
            for (const key of ['id', 'messageId', 'createdAt', 'at', 'time']) {
                const value = injected[injected.length - 1]?.[key];
                if (value !== undefined && value !== null && String(value) !== '') {
                    found = `${key}:${String(value)}`;
                    break;
                }
            }
            // ★ 绝不拿内容当身份（内容在同一回合里也会变）。
            injPart = found === '' ? `inj:count:${injected.length}` : `inj:${found}`;
        }
        if (turnPart === '' && humanPart === '' && injPart === '') return '';
        return `${turnPart}|${humanPart}|${injPart}`;
    };

    /**
     * 两个身份**是不是换了回合**（比较时按可靠度取用）。
     *
     * ★★ t3 修正（复核意见：比较顺序错了 —— 老顺序把「注入消息身份」排在「真人那句话」前面）。
     *   现在的顺序（**从可靠到不可靠**）：
     *     ① 两边都有**宿主回合号**（`payload.turn`）→ **只比它**：
     *        同一回合内它不变 → 这一轮**不会**被误结算（这正是真机事故的根因）。
     *     ② 没有回合号 → 比**真人那句话的标识**（`userTurnMark`）：
     *        同一用户回合内稳定、**用户再发话才变** → 判「换了回合」可靠。
     *     ③ human 也拿不到（自动续轮那一轮没有真人发话）→ 才退到**注入消息的身份**（老口径）。
     *     ④ 全都拿不准 → **视作同一轮**（宁可多留一轮，也不误结算 —— 误结算就是「有闸无出口」）。
     *
     * ★★ 「**inj 变了但 human 没变**」现在判成**不是**换轮（② 先于 ③）：
     *   这正是真机事故的形态 —— 宿主每个模型步都重新注入一条 `<goal_round>`（新 id），
     *   而真人那句话没变；老口径拿 inj 判「换轮」→ 路由在模型还没来得及处理时就被结算掉
     *   → **有闸无出口**。
     *
     * @param {string} stored 上一次记下的身份。
     * @param {string} current 这一次的身份。
     * @returns {boolean}
     */
    const routeTurnChanged = (stored, current) => {
        const text1 = String(stored ?? '');
        const text2 = String(current ?? '');
        if (text1 === '' || text2 === '') return false;
        const parse = (text) => {
            const parts = String(text).split('|');
            return {
                turn: String(parts[0] ?? '').startsWith('turn:') ? String(parts[0]).slice(5) : '',
                human: String(parts[1] ?? '').startsWith('human:') ? String(parts[1]).slice(6) : '',
                inj: String(parts[2] ?? '').startsWith('inj:') ? String(parts[2]).slice(4) : '',
            };
        };
        const a = parse(text1);
        const b = parse(text2);
        // ① 宿主回合号：两边都有就以它为准（同一回合内它不变）。
        if (a.turn !== '' && b.turn !== '') return a.turn !== b.turn;
        // ② 真人那句话：同一用户回合内稳定、用户再发话才变。
        if (a.human !== '' && b.human !== '') return a.human !== b.human;
        // ③ human 拿不到 → 才退到注入消息的身份（自动续轮那一轮才走到这里）。
        if (a.inj !== '' && b.inj !== '') return a.inj !== b.inj;
        // ④ 拿不准 → 视作同一轮（宁可多留一轮，也不误结算）。
        return false;
    };

    /**
     * 一句话的**去重键**（同一个 key = 同一句话、同一轮）。
     *
     * @param {string} mark 回合标识（userTurnMark）。
     * @param {string} statement 用户这一轮的原话。
     * @returns {string}
     */
    const routeKeyOf = (mark, statement) => {
        const text = String(mark ?? '').trim();
        if (text !== '') return `mark:${text}`;
        return `text:${String(statement ?? '').trim()}`;
    };

    /**
     * 记一条「待处理路由」（用户这句话挂不上任何验收条）。
     *
     * @param {{sessionId: string, userText?: string, quote?: string, hint?: string, near?: string, conf?: number, titles?: string[], completed?: boolean, doneItems?: any[], mark?: string, key?: string}} input
     * @returns {any} 待处理路由。
     */
    const armPendingRoute = ({
        sessionId,
        userText = '',
        quote = '',
        hint = '',
        near = '',
        conf = 0,
        titles = [],
        completed = false,
        doneItems = [],
        mark = '',
        key = '',
        turnIdentity = '',
    }) => {
        const at = Date.now();
        const route = {
            id: `route-${sessionId}-${at}`,
            sessionId: String(sessionId ?? ''),
            // ★ 用户原话**逐字**留着（拦截提示要把它摆到模型面前）。
            userText: String(userText ?? ''),
            quote: String(quote ?? ''),
            hint: String(hint ?? ''),
            near: String(near ?? ''),
            conf: Number(conf ?? 0),
            titles: [...(Array.isArray(titles) ? titles : [])].map((one) => String(one ?? '')),
            // ★★ t30：**目标是不是已经做完了**（拦截提示要据此给「重开 / 新增」两个出口）。
            completed: completed === true,
            // ★ 已经做完的那几条里程碑（重开要从这里选）。
            doneItems: (Array.isArray(doneItems) ? doneItems : []).map((one) => ({
                index: Number(one?.index ?? 0),
                title: String(one?.title ?? ''),
                milestones: (Array.isArray(one?.milestones) ? one.milestones : []).map((m) => ({
                    id: String(m?.id ?? ''),
                    title: String(m?.title ?? ''),
                    checked: m?.checked === true,
                })),
            })),
            // ★ 回合标识：用来判「用户又发新话了」（同一条 mark = 同一轮）。
            mark: String(mark ?? ''),
            // ★★ t22：**这一轮的身份**（宿主注入消息的身份）——
            //   用来判「是不是进了新一轮」。同一轮里它不变（模型可能正在处理这条路由）→
            //   绝不结算；换了 = 真的新一轮 → 上一轮确实没处理 → 兜底结算。
            turnIdentity: String(turnIdentity ?? ''),
            // ★ 去重键（R3）：同一句话只 arm 一次。
            key: String(key ?? ''),
            at,
            expiresAt: at + ROUTE_PENDING_TTL_MS,
        };
        pendingRoutes.set(route.sessionId, route);
        return route;
    };

    /**
     * 写一条 route 闸的**诊断面包屑**（写文件，不是 logger —— logger 不落盘）。
     *
     * ★★ t22：route 闸以前**一条诊断都不写** → 真机复现只能靠口述。
     *   arm / 结算 / 被新话顶掉 三个动作各写一行，事后读文件就有铁证。
     *
     * ★★ 2026-11-12（诊断文件「从未生成」那一条）：**写两个地方**：
     *   ① `route-gate.jsonl`（状态目录里**一眼能认出来**的那个文件）：一行一件 JSON，
     *      带时间 / 会话 / 动作 / 理由 —— 用户翻状态目录能直接找到它；
     *   ② `apply-error.log`（老面包屑，保留）：`stage=route-gate` 那一行不许消失
     *      （既有用例钉着它，也是别的排障路径的入口）。
     *
     * @param {string} action 发生了什么（arm / settle / superseded）。
     * @param {string} sessionId 会话 id。
     * @param {any} route 那条路由。
     * @param {string} extra 额外说明（**理由**）。
     * @returns {void}
     */
    const writeRouteGateDiagnostic = (action, sessionId, route, extra = '') => {
        const at = Date.now();
        writeRouteGateLog(diagnosticDir, {
            at: new Date(at).toISOString(),
            atMs: at,
            action: String(action ?? ''),
            sessionId: String(sessionId ?? ''),
            key: String(route?.key ?? ''),
            mark: String(route?.mark ?? ''),
            turnIdentity: String(route?.turnIdentity ?? ''),
            quote: String(route?.quote ?? route?.userText ?? '').slice(0, 200),
            reason: String(extra ?? ''),
        });
        // ★ 2026-12-12：面包屑仍写进 apply-error.log（测试与排查都靠它），
        //   但改走 `note` 通道 ⇒ 落的是 `Note:` 行，**不再伪造 `Error:`**。
        try {
            writeApplyDiagnostic(diagnosticDir, {
                stage: 'route-gate',
                note: `action=${action} session=${sessionId} key=${String(route?.key ?? '')} `
                    + `mark=${String(route?.mark ?? '')} turn=${String(route?.turnIdentity ?? '')} `
                    + `at=${Number(route?.at ?? 0)} ${extra}`,
            });
        } catch {
            // degrade: 取证失败绝不影响闸的判定。
        }
    };

    /**
     * 留一条「自动兜底」的路由记录（模型没处理这句话 → 按 queue 处理）。
     *
     * ★ 为什么只记路由记录、不再写一条队列条目：这句话在目标卡那一步
     *   **已经**进过队列了（挂不上 → routeExtraction 判 queue → 写了 kind='queue'），
     *   再写一条只是重复（同 id，读侧按 id 归约）。
     *   ★ 这一条记的是「**为什么**它进了队列」—— 模型没处理，兜底处理的。
     *
     * @param {string} sessionId 会话 id。
     * @param {any} route 待处理路由。
     * @param {string} why 兜底的原因。
     * @returns {Promise<void>}
     */
    const recordAutoRoute = async (sessionId, route, why) => {
        try {
            const quote = String(route.quote ?? '').trim() || String(route.userText ?? '').trim();
            await ledger.append({
                goalId: sessionId,
                revision: await ledger.currentRevision(sessionId),
                at: Date.now(),
                kind: 'route',
                action: 'queue',
                quote,
                hint: route.hint,
                near: route.near,
                conf: route.conf,
                reason: `目标路由兜底（${why}）：模型没有处理这句话，按 queue 处理`
                    + '（用户的原话在队列里，一个字不丢）',
                by: 'auto',
            });
            // ★★ task-3：光写台账**模型看不见** → 登记一条捕获提醒（后面由 pre-step 注入会话）。
            //   ★ 同一句原话只登记一次（captureStore.register 内部按原话指纹去重）。
            captureStore.register(sessionId, quote);
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            logger.debug?.(`[${name}] 目标路由兜底留痕失败: ${error?.message ?? error}`);
        }
    };

    /**
     * ★★ task-3：捕获提醒**没被裁决** → 自动流转到未完结事项。
     *
     * ★ 只写**一条**账本记录（kind='route'，现有白名单值，绝不新增 ——
     *   插件工具 schema 是 additionalProperties:false，新增一个 kind 会让整个工具在运行时直接报废）：
     *   action='queue' = 这条没归位（提醒里第 ④ 条 / 轮末兜底），quote = 用户原话。
     *   ★★★ t173/K8：旧注释写「= goal_route 的 queue 动作」—— 那个工具已删除，改成事实。
     *
     * ★ 为什么**不写 kind='queue'**：队列条目由目标卡那一步写（挂不上 → 进队列）。
     *   抽取失败 / 挂上了备注这两种情况下，那句话**本来就不该进队列**
     *   （既有断言钉着：抽取失败不写队列、挂上了就不进队列）——
     *   这里再补一条队列条目等于把用户的原话塞进不该待的地方。
     *   用户的原话一个字节都不丢：它在这条 route 记录的 quote 字段里（面板查得到）。
     *
     * @param {string} sessionId 会话。
     * @param {any} item 那条捕获提醒。
     * @returns {Promise<void>}
     */
    const recordCaptureAutoFlow = async (sessionId, item) => {
        const quote = String(item?.quote ?? '').trim();
        if (quote === '') return;
        const at = Date.now();
        await ledger.append({
            goalId: sessionId,
            revision: await ledger.currentRevision(sessionId),
            at,
            kind: 'route',
            action: 'queue',
            quote,
            hint: '',
            near: '',
            conf: 0,
            reason: '捕获未裁决自动流转：这一轮结束仍没有 amend/accept/route 记录，'
                + '按 queue 处理（用户的原话在队列里，一个字不丢）',
            // ★ by 用 'capture'（不是 'auto'）——好跟「路由兜底」那几条区分开：
            //   既有断言认的是 kind='route' + by='auto'（= 路由被结算了）。
            by: 'capture',
        });
        logger.info?.(`[${name}] 捕获未裁决 → 自动流转到未完结事项：${quote.slice(0, 60)}`);
    };

    /**
     * 结算「这一轮还没处理」的待处理路由（**不许卡死**的兜底）。
     *
     * ★★ t22（F-D 真凶）：结算条件**不再看「是不是人类回合」**。
     *   以前是 `humanTurn !== true || …` —— 而 goal 会话**每轮末尾**都有宿主注入的
     *   `<goal_round>`，`isHumanTurnMessages` 在这种上下文里**恒为 false**
     *   → 下一模型步的 pre-step 把路由结算掉 → 模型再去处理时只得到
     *   「没有待处理的路由」→ 那句话无处可去（当时确实还附带「闸拦下工具」的死锁）。
     *
     * ★ 现在的结算条件（三个都兜得住）：
     *   - **有效期到了**（ROUTE_PENDING_TTL_MS = 5 分钟）—— 模型一直不理它；
     *   - **用户又发新话**（mark 变了）→ 上一句已经是旧账；
     *   - **真的进了新一轮**（宿主注入消息的身份变了）→ 上一轮确实结束了。
     *   同一轮里（注入消息没换、mark 没变）**绝不结算** —— 那一轮还没结束。
     *   ★ t154：闸现在**恒不拦**（只记账 + 兜底结算），所以这里不是「谁被闸挡着」的配套，
     *     而是「这句话会不会丢」的兜底：拖到轮末也要按 queue 落进账本。
     *
     * @param {string} sessionId 会话 id。
     * @param {{humanTurn?: boolean, mark?: string, turnIdentity?: string, why?: string}} input 这一轮的判据。
     * @returns {Promise<any|null>} 还在的待处理路由（结算掉了就是 null）。
     */
    const settlePendingRoute = async (sessionId, { humanTurn = false, mark = '', turnIdentity = '', why = '', force = false } = {}) => {
        const route = pendingRoutes.get(sessionId);
        if (!route) return null;
        const expired = Date.now() > route.expiresAt;
        const spokeAgain = mark !== '' && mark !== route.mark;
        // ★★ 2026-11-12：换轮判据换成 routeTurnChanged（**按可靠度取信号**）：
        //   宿主给了回合号就以它为准（同一回合内它不变 → 这一轮不会被误结算），
        //   没有才退回旧的「注入消息换了」口径（自动续轮那一轮没有真人发话时用得上）。
        const newTurn = routeTurnChanged(route.turnIdentity, turnIdentity);
        const turnEnded = spokeAgain || newTurn;
        if (!force && !expired && !turnEnded) return route;
        pendingRoutes.delete(sessionId);
        // ★ R3：这句话**已经结清**了（兜底也算处理过）→ 记进「已处理」表，
        //   免得轮末再 arm 一次、下一轮又结算一次（那会留下一条假的「未处理」记录）。
        markRouteHandled(sessionId, route.key);
        const reason = why !== ''
            ? why
            : (expired ? '超过有效期还没处理' : (spokeAgain ? '用户又发新话了，上一句还没处理' : '新一轮开始，上一轮还没处理'));
        await recordAutoRoute(sessionId, route, reason);
        // ★★ t22：留一条「这句话被结算了」的会话态 —— 读侧要能区分
        //   「从没 arm 过」与「被兜底结算了」（后者该提示去队列里看）。
        settledRoutes.set(sessionId, {
            at: Date.now(),
            why: reason,
            quote: String(route.quote ?? route.userText ?? ''),
            key: String(route.key ?? ''),
        });
        // ★★ t22：结算也写诊断面包屑（写文件，不是 logger —— logger 不落盘）。
        writeRouteGateDiagnostic('settle', sessionId, route, `why=${reason}`);
        logger.info?.(`[${name}] 目标路由兜底结算（${reason}）：已按 queue 处理，待处理路由已清除`);
        return null;
    };

    /**
     * 把一句话记进「**已经处理过**」（R3 的台账）。
     *
     * @param {string} sessionId 会话 id。
     * @param {string} key 去重键。
     * @returns {void}
     */
    const markRouteHandled = (sessionId, key) => {
        const id = String(sessionId ?? '');
        const text = String(key ?? '').trim();
        if (id === '' || text === '') return;
        const set = routeHandledKeys.get(id) ?? new Set();
        set.add(text);
        // ★ 只留最近 64 条（会话长了也不会无限涨）。
        while (set.size > 64) {
            const oldest = set.values().next().value;
            set.delete(oldest);
        }
        routeHandledKeys.set(id, set);
    };

    /**
     * 目标路由闸：**存在待处理路由**时，判定这次调用要不要被提醒/拦下。
     *
     * ★★★ t148（§16）：**「三选一」的出口工具已经删了**（旧 `goal_route` 与
     *   `goal_contract` 的六个路由动作）。现在的口径是 **不再拦** ——
     *   本函数末尾一律 `return null`（2026-11-14 起「拦模型」改成「事后提醒」），
     *   轮末按 queue 结算 + 下一轮提醒一次。所以「拦下来却没有出口」那种死锁
     *   **不可能再发生**，下面那句历史注释也一并说明白。
     *
     * ★ 历史（保留作教训）：闸曾用 `isRouteBlockingTool` 判「会改东西」的调用
     *   （写文件 / 跑命令 / 派活 / 改账本），只读工具与出口工具本身不拦 ——
     *   出口工具不在以后，那把尺子仍被别处复用（判「有没有副作用」）。
     *
     * @param {any} execution 宿主给的一次工具调用。
     * @returns {Promise<{kind: string, reason: string}|null>} 拦下时的拒绝对象；放行 null。
     */
    const routeGateDecision = async (execution) => {
        const tool = String(execution?.name ?? execution?.tool ?? '').trim();
        // ★ 出口本身永不拦（拦了就是死锁：模型没有别的路可走）。
        // ★★★ task-A-6：合并后的对外入口 `goal` 的**六个路由动作**也是出口 ——
        //   闸说有路由、出口却调不动 ⇒ 「有闸无出口」的死锁。
        //   ★ amend **不在**出口里 → 它照常被拦（改账本的动作，与老 goal 同一口径）。
        const sessionId = sessionIdOf(execution);
        // ★★ R4 **安全阀**：取不到会话 id → **降级放行**（照 RULE_NO_CONTRACT_DEGRADED 的思路：
        //   拿不准时放行，绝不把模型锁死）。
        if (sessionId === '') return null;
        // ── ★★ t1（常驻判定）：原生目标工具改目标 —— **不依赖路由闸是否 arm** ──
        //
        // ★ 为什么要常驻（真机事故，不是猜）：用户拍板「目标插件替换掉 DSH 原生目标工具，
        //   原生只保留展示与推动」；但这条判定以前只挂在「路由闸已 arm」那条路上
        //   —— 下面 `if (!route) return null` 之前没有它 → **平时一路放行**。
        //   真机证据：有个会话把 DSH 原生目标改到第 5 版，而插件账本里那个会话的
        //   契约类条目 = 0（真假两个账本都查过）—— 原生目标被改了，契约账本里一条都没有。
        // ★ 口径：**只改 status 放行**（原生目标工具要负责「展示与推动」），
        //   **带 objective 一律拒绝**（那是在绕过目标契约偷改目标）。
        //   判据复用 nativeGoalRewritesObjective（**不另写一套**）。
        // ★★ 2026-11-14：**工具身份**改用 isNativeGoalTool（create_goal / get_goal / update_goal
        //   精确名），不再写死 `tool === 'update_goal'`。以前那条写法与分类器
        //   （rules.js 的 classifyToolCallDetail，用的是 isNativeGoalTool）宽严不一：
        //   `create_goal({objective})` 在分类器那边被拦、却能从这条常驻闸溜过去。
        //   ★ 不用 `tool.startsWith(...)` 猜前缀 —— 精确名单对得上才算（换第三方工具不会误伤）。
        if (isNativeGoalTool(tool) && nativeGoalRewritesObjective(argsOfExecution(execution))) {
            // ★ 有没有契约 → 决定文案指向 goal（有契约）还是 goal（无契约）。
            let hasContract = false;
            try {
                hasContract = Boolean(await ledger.read(sessionId));
            } catch (error) {
     // degrade: ★ 读契约失败**不等于**放行：这条判定是常驻的（拦住改目标这件事本身），
                // ★ 读契约失败**不等于**放行：这条判定是常驻的（拦住改目标这件事本身），
                //   只是「指向哪个工具」退回到「还没有契约」这一档。
                logger.debug?.(`[${name}] 读目标契约失败（按「无契约」处理，仍拒绝改目标）: ${error?.message ?? error}`);
            }
            return { kind: 'deny', reason: nativeGoalObjectiveDenyText(hasContract) };
        }
        // ── ★★ task-37（常驻判定）：原生目标工具**宣布完成** —— 完成与否由用户判断 ──
        //   ★ 与上面那条**分开写、不合并**：上面治「偷偷改目标（改内容）」，
        //   这条治「自己宣布收尾（改状态）」——理由不同，出口不同。
        //   ★ 只改 paused / active 照旧放行（用户要能暂停）。
        if (isNativeGoalTool(tool) && nativeGoalSetsComplete(argsOfExecution(execution))) {
            let hasContract = false;
            try {
                hasContract = Boolean(await ledger.read(sessionId));
            } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                logger.debug?.(`[${name}] 读目标契约失败（按「无契约」处理，仍拒绝宣布完成）: ${error?.message ?? error}`);
            }
            return { kind: 'deny', reason: nativeGoalCompleteDenyText(hasContract) };
        }
        const route = pendingRoutes.get(sessionId);
        if (!route) return null;
        // ★ 有效期到了 → 自动按 queue 处理并放行（绝不把会话锁死）。
        if (Date.now() > route.expiresAt) {
            await settlePendingRoute(sessionId, { humanTurn: false, mark: '' });
            return null;
        }
        // ★★ R2 / O2：判定要看得见**参数**（桌面控制族 / 原生 update_goal 是否真改目标）。
        const args = argsOfExecution(execution);
        if (!isRouteBlockingTool(tool, actionFromExecution(execution), args)) return null;
        // ★★ 2026-11-14（用户 m03693 质询后的「去闸」第一刀）：**不再拦**。
        //   「拦模型」改成「事后提醒」：这里只记一笔，下一张单在回合末提醒一次。
        //   轮末结算（:6428）仍按 queue 处理，用户原话一个字不丢。
        logger.info?.(`[${name}] 路由闸放行（不再拦）：${tool}；这一轮有新想法待归档，轮末按 queue 处理`);
        return null;
    };

    /**
     * 从一次工具调用里取出参数对象（**字符串形态也认** —— 宿主两种都出现过）。
     *
     * ★ 与模块级的 toolCallArgs 是**同一套口径**（不许写第二套：两套迟早读出不同的 action）。
     *
     * @param {any} execution 宿主给的一次工具调用。
     * @returns {Record<string, any>}
     */
    const argsOfExecution = (execution) => toolCallArgs(execution);

    /**
     * 生成目标卡（**返回的是结果对象**，不是「卡片或 null」）。
     *
     * ★★ R1（设计级缺陷的修法）：以前这个函数只返回「卡片」，闸则在**卡片写成功之后**
     *   才 arm —— 而抽取有四条早退（无契约 / **验收条为空** / 无 llm / 原话没接地）。
     *   其中「验收条为空」恰恰是「一句话都挂不上任何验收条」的**必然**场景：
     *   **最该拦的时候闸正好不亮**（与「让模型抄一份它看不见的清单」同一类错误 ——
     *   机制挂在一条走不到的路径上）。
     *   现在：每条早退路径都把「验收条清单 + 抽取结果」带出去，
     *   由 {@link considerRouteGate} 独立判断**要不要拦** ——
     *   **闸的触发条件与「卡片是否生成成功」彻底解耦**。
     *
     * @param {{sessionId: string, trigger: string, userMessage?: string, assistantText?: string, mark?: string}} input
     * @returns {Promise<{card: any, extraction: any, acceptanceItems: any[], acceptanceTitles: string[], early: string}>}
     */
    const refreshGoalCard = async ({ sessionId, trigger, userMessage = '', assistantText = '', mark = '' }) => {
        const outcome = {
            card: null,
            extraction: null,
            acceptanceItems: [],
            acceptanceTitles: [],
            // ★★ t30：目标完成态（判据只有一处：ledger.goalCompletion）。
            completion: null,
            completed: false,
            early: '',
        };
        if (sessionId === '') return outcome;
        try {
            // ★ 没契约就没有目标，也就没有卡（不生成空卡）。
            const contract = await ledger.read(sessionId);
            if (!contract) {
                // ★★ R1：**没有契约 = 一条验收条都没有** → 这句话挂不上任何验收条（必然）
                //   → 闸照样该亮。把清单（空）带出去，让闸自己判。
                outcome.early = 'no-contract';
                logger.debug?.(`[${name}] 没有契约：这一轮不生成目标卡（闸按「没有验收条可挂」判定）`);
                return outcome;
            }
            const history = await ledger.history(sessionId);
            const acceptanceState = reduceAcceptanceState(history, contract.acceptance);
            outcome.acceptanceItems = acceptanceState.items;
            outcome.acceptanceTitles = acceptanceTitles(acceptanceState.items);
            // ★★ t30：**目标是不是已经做完了**（判据只有一处：ledger.goalCompletion）。
            //   目标做完了又来新工作 → 闸要给「重开某条 / 新增一条」两个出口，
            //   而且这句话就算挂得上某条**已经做完**的验收，也不能再静静挂上去（没人看得见）。
            outcome.completion = goalCompletion(history, contract.acceptance);
            outcome.completed = outcome.completion.completed === true;
            // ★ 最近用过的工具名（从账本里的 action 条目读 —— 不另开一份状态）。
            const toolNames = [...new Set(history
                .filter((entry) => entry?.kind === 'action')
                .map((entry) => String(entry?.tool ?? ''))
                .filter((tool) => tool !== ''))].slice(-8);
            // ★ t84 review：把**上一版卡片**一起喂给模型（它才知道上一轮说了什么，
            //   才谈得上「仍然准确就原样返回」）。上一版同时用来锚定 note。
            const previous = reduceGoalCard(history);
            // ★ 2026-11-11（t84 接地修复）：把**验收条目清单**一起喂给模型 ——
            //   提示词要模型「照抄那条验收的标题」，可清单以前**压根没进输入**，
            //   模型看不到可抄的东西 → 只能留空 → 真机 8 张卡的 notes 全空
            //   （「挂备注」这条路从来没走通）。这是根因，不是模型不听话。
            const input = buildCardInput({
                userMessage,
                assistantText,
                toolNames,
                previous,
                acceptanceItems: acceptanceState.items,
            });
            if (input === '') {
                // ★★ R1：**验收条为空** → 同样**没有东西可挂** → 这句话挂不上任何验收条
                //   （必然）→ 闸照样该亮。把空清单带出去，让闸自己判。
                outcome.early = 'no-acceptance';
                logger.debug?.(`[${name}] 验收清单为空，没有可挂的验收条 → 这一轮不生成目标卡（闸按「挂不上」判定）`);
                return outcome;
            }
            // ★★★ t202：归属判定**默认走规则**（不再每轮调模型）。
            //   模型版保留做**对照组**（同一入口切 `card.mode = 'model'`）——
            //   两边产物格式一致（{quote, hint, near, conf}）⇒ 下游同一条路，
            //   同一批样本可以直接比准确率（用户口径：挂得不准这个功能就不该留）。
            const routeMode = resolveRouteMode(cardConfig);
            // 「本轮刚 accept 的条目」这条线索的数据来源：账本里**最后一条** accept 记录。
            //   ★ 只读最后一条 —— 一轮里勾了三条时，最近那条才是「这句话在说它」。
            //   ★★ 落点必须与账本真实形状对齐：accept 载荷在 `entry.accept`（不是 entry.info）。
            //     读错字段这条线索在真机上**永远不会亮**（测试里手传参数才亮 = 死路）。
            //   ★★★ t223（t203 独立读数查出的接线 bug）：**读取顺序必须「标题优先」**。
            //     0.5.0 的目标形状是「里程碑为父、验收条目为子」，accept 载荷里：
            //       · `accept.text`           = **父条目（里程碑）的标题** = 候选条目的标题
            //       · `accept.acceptanceText` = **子条目（验收条目）的 claim**
            //     线索② 要拿 recentAccept 跟**候选条目标题**做「逐字相等」比较 ⇒
            //     必须先用 `text`。以前 `acceptanceText` 排最前 ⇒ 拿到的是子条目 claim
            //     ⇒ 与候选标题**永不相等** ⇒ 线索② 在 0.5.0 形状下是**死路**
            //     （实测：25 句样本里 4 句漏挂全部出自这里，A2 78.9%；改完 19/19）。
            //   ★ 兜底顺序：`text`（标题）→ `milestoneText`（也是标题语义）→ `acceptanceText`
            //     （子条目 claim，只在老形状 / 缺标题时兜底用）。
            const lastAccept = [...history].reverse().find((entry) => entry?.kind === 'accept') ?? null;
            const recentAccept = String(
                lastAccept?.accept?.text
                ?? lastAccept?.accept?.milestoneText
                ?? lastAccept?.accept?.acceptanceText
                ?? '',
            ).trim();
            const generated = routeMode === 'rule'
                ? extractByRules({
                    userMessage,
                    items: acceptanceState.items,
                    checkTexts: contractCheckTexts(contract),
                    recentAccept,
                })
                : await generateGoalCard({
                    llm: serviceOf(ctx, 'llm'),
                    // ★★ t23：路由抽取用**独立**的一路配置（面板「路由抽取模型」）；
                    //   没配 → **回落二审主模型**（criticState.provider/model）→ 再回落 profile 的 card 配置
                    //   → 最后才回落默认常量（siliconflow / Qwen3-8B）；回落顺序见 resolveRouteExtractConfig。
                    //   ★ 二审那组本身**不受影响**（抽取这一路的取值不会回写它）。
                    config: { ...cardConfig, ...resolveRouteExtractConfig(service.criticConfig ?? {}, cardConfig) },
                    input,
                    logger,
                });
            if (generated.ok !== true) {
                // ★★★ t202 硬门（新）：**抽取失败也必须落点**。
                //   以前这里直接 `return outcome` ⇒ 这句话**既不写卡也不写队列** ——
                //   真机 6 次里 5 次「抽取不可用」，用户的这句话等于**没有落点**（丢了）。
                //   现在四种失败（无模型 / 超时 / 非法 JSON / 字段缺失）统一写成一条
                //   `kind='queue'`（source='extract_unavailable'）：
                //   原话就是**我们自己手里这条用户消息**（不依赖模型，永远接地）。
                //   ★ 面板照旧显示上一版卡（失败不写半截卡片的底线不变）。
                const fallbackText = String(userMessage ?? '').trim();
                if (fallbackText !== '') {
                    const fallbackEntry = normalizeQueueEntry({
                        id: makeQueueId(fallbackText),
                        text: fallbackText,
                        quote: fallbackText,
                        hint: '',
                        near: '',
                        conf: 0,
                        status: 'open',
                        source: 'extract_unavailable',
                        at: Date.now(),
                    });
                    if (fallbackEntry !== null) {
                        await ledger.append({
                            goalId: sessionId,
                            revision: await ledger.currentRevision(sessionId),
                            at: fallbackEntry.at,
                            kind: 'queue',
                            reason: `新想法进队列（extract_unavailable · ${trigger}）：${fallbackEntry.text}`,
                            by: 'auto',
                            queue: fallbackEntry,
                        });
                    }
                }
                outcome.early = 'no-extraction';
                logger.debug?.(`[${name}] 目标卡没生成（保留上一版，原话已进队列）：${generated.reason ?? ''}`);
                return outcome;
            }
            // ★ 抽取结果**先**记下来：即便后面「原话没接地」不采纳它，near/conf 仍可用于判定。
            outcome.extraction = generated.extraction;
            // ★ 2026-11-11（t84 接地修复 · repair round 2）：**唯一硬门** = 原话接地
            //   （模型给的「原话」必须能在本轮用户消息里找到；占位词「没看到」就是这么被挡住的）。
            //   不过 → **不写 kind:'card'、不写 kind:'queue'**，旧卡原样保留、绝不抛错
            //   （与「没有 llm / 非法 JSON」同一条降级路径）。
            //   ★ near 留空 / near 不命中 / 置信度低**不算硬门**：它们只决定**不挂 note**，
            //   由 routeExtraction 路由进队列（unclear / unmatched / low_conf）——
            //   这三类里 quote 都是用户真说过的话，丢掉就等于用户的原话消失了。
            const verdict = validateExtraction({
                extraction: generated.extraction,
                userMessage,
            });
            if (verdict.ok !== true) {
                // ★★ R1：**原话没接地** → 卡片与队列照旧不写（老行为不变），
                //   但抽取结果照样带出去：接地门守的是「别把模型编的 quote 写进账本」，
                //   而闸摆到模型面前的是**用户原话**（我们自己手里就有）→ 闸照样能亮。
                outcome.early = 'ungrounded';
                logger.debug?.(`[${name}] 目标卡原话没接地（保留上一版，不写账本）：${verdict.reason ?? ''}`);
                return outcome;
            }
            const route = routeExtraction({ extraction: generated.extraction, items: acceptanceState.items });
            // ★ 卡片**锚定上一版**：note 挂在上一版已有的 note 后面（不丢）。
            const notes = [...(previous?.notes ?? [])];
            if (route.route === 'note' && route.matched !== null) {
                notes.push({
                    near: route.near,
                    title: route.matched.title,
                    text: generated.extraction.hint,
                    at: Date.now(),
                });
            }
            const card = buildGoalCard({
                contract,
                acceptanceState,
                extraction: generated.extraction,
                notes,
                at: Date.now(),
            });
            await ledger.append({
                goalId: sessionId,
                revision: await ledger.currentRevision(sessionId),
                at: card.at,
                kind: 'card',
                reason: `自动目标卡（${trigger}）：${card.quote || card.hint || '（这一轮没抽到东西）'}`,
                by: 'auto',
                card,
            });
            if (route.route === 'queue') {
                // ★ 判断不出来的新想法**进队列**（默认收纳 —— 丢掉等于用户的原话消失了）。
                const entry = normalizeQueueEntry({
                    // ★ t84 review：id **只由想法文本决定**（去掉时刻）——
                    //   同一想法跨两个触发点（用户发话 + 轮末）得到同一个 id，
                    //   队列里就**只进一条**（读侧按 id 归约）。
                    id: makeQueueId(card.quote || card.hint),
                    // ★ 队列里留住**用户原话**（text 优先取 quote）。
                    text: card.quote || card.hint,
                    quote: card.quote,
                    hint: card.hint,
                    near: card.near,
                    conf: card.conf,
                    status: 'open',
                    source: route.kind,
                    at: card.at,
                });
                if (entry !== null) {
                    await ledger.append({
                        goalId: sessionId,
                        revision: await ledger.currentRevision(sessionId),
                        at: card.at,
                        kind: 'queue',
                        reason: `新想法进队列（${route.kind} · ${trigger}）：${entry.text}`,
                        by: 'auto',
                        queue: entry,
                    });
                }
            }
            logger.info?.(`[${name}] 目标卡已生成（${trigger}）：路由=${route.route}/${route.kind}`);
            outcome.card = card;
            outcome.early = '';
            return outcome;
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            logger.debug?.(`[${name}] 目标卡生成失败（保留上一版，不影响主流程）：${error?.message ?? error}`);
            return outcome;
        }
    };

    /**
     * ★★ 目标路由闸：**闸的触发与「卡片是否生成成功」解耦**（R1）。
     *
     * ★ 为什么单独一个函数（而不是写在卡片生成里）：
     *   卡片有四条早退（无契约 / **验收条为空** / 无 llm / 原话没接地），
     *   闸写在「卡片写成功之后」的话，**最该拦的时候闸正好不亮**。
     *   这里改成：判定只看「这句话挂不挂得上任何验收条」——
     *   **有没有东西可挂**（清单空不空）本身就是挂不挂得上的答案。
     *
     * ★ R3（同一句话不重复 arm）：处理过的话不再 arm ——
     *   否则轮末触发会给**同一句**再 arm 一次，下一轮结算时留下一条
     *   「模型没有处理这句话」的兜底记录，而模型**明明处理过了**：
     *   **审计会说假话，比不拦更糟。**
     *
     * @param {{sessionId: string, statement?: string, mark?: string, outcome?: any}} input
     * @returns {any|null} 挂上了就返回那条待处理路由；没挂返回 null。
     */
    const considerRouteGate = async ({ sessionId, statement = '', mark = '', outcome = null, turnIdentity = '' }) => {
        try {
            if (sessionId === '') return null;
            const verdict = decideRouteTrigger({
                statement,
                acceptanceItems: outcome?.acceptanceItems ?? [],
                extraction: outcome?.extraction ?? null,
                // ★ 没有契约 = 没有目标 → 闸不亮（详见 decideRouteTrigger 的判据表）。
                hasContract: outcome?.early !== 'no-contract',
                // ★★ t30：**目标是不是已经做完了**（判据只有一处：ledger.goalCompletion）。
                //   做完了又来新工作 → 要拦，并给「重开某条 / 新增一条」两个出口。
                goalCompleted: outcome?.completed === true,
            });
            if (verdict.needed !== true) return null;
            const key = routeKeyOf(mark, statement);
            // ★ R3：已经处理过 → 不再 arm。
            if (routeHandledKeys.get(sessionId)?.has(key) === true) {
                logger.debug?.(`[${name}] 这句话已经处理过（${key}）→ 不再 arm（免得造一条假的「未处理」记录）`);
                return null;
            }
            // ★ R3：同一句已经 arm 过（轮末触发会再跑一次）→ 不重复 arm。
            const existing = pendingRoutes.get(sessionId);
            if (existing && existing.key === key) return existing;
            // ★★ t22：arm 新路由前，**先把旧路由结算留痕**（不许静默覆盖 ——
            //   以前 pendingRoutes.set 直接盖掉旧的那条：不结算、不留痕、没兜底记录 →
            //   用户那句话同样凭空消失）。结算后记进「已处理」表 + 写一条兜底记录。
            if (existing) {
                writeRouteGateDiagnostic('superseded', sessionId, existing, '被新话顶掉');
                await settlePendingRoute(sessionId, {
                    mark: '',
                    turnIdentity,
                    why: '被新话顶掉了（上一句还没处理）',
                    force: true,
                });
            }
            const grounded = outcome?.early !== 'ungrounded';
            const extraction = outcome?.extraction ?? null;
            const route = armPendingRoute({
                sessionId,
                userText: statement,
                // ★ 原话没接地时**不许**把模型编的 quote 当成用户的话 ——
                //   摆到模型面前的一律是**用户自己说的那句**。
                quote: (grounded && extraction) ? String(extraction.quote ?? '') : String(statement ?? ''),
                hint: String(extraction?.hint ?? ''),
                near: String(extraction?.near ?? ''),
                conf: Number(extraction?.conf ?? 0),
                titles: outcome?.acceptanceTitles ?? [],
                // ★★ t30：目标完成态 + 已经做完的那几条（拦截提示据此给两个出口）。
                completed: outcome?.completed === true,
                doneItems: outcome?.completion?.doneItems ?? [],
                mark,
                key,
                turnIdentity,
            });
            // ★★ t22：arm 也写诊断面包屑（写文件，不是 logger —— logger 不落盘）。
            writeRouteGateDiagnostic('arm', sessionId, route, `reason=${verdict.reason}`);
            logger.info?.(`[${name}] 目标路由闸已挂上：${verdict.reason}`);
            return route;
        } catch (error) {
     // degrade: ★ 闸自己出错**按不拦处理**（绝不锁死模型 —— 闸不得存在解不开的状态）。
            // ★ 闸自己出错**按不拦处理**（绝不锁死模型 —— 闸不得存在解不开的状态）。
            logger.warn?.(`[${name}] 目标路由闸判定失败（按不拦处理）: ${error?.message ?? error}`);
            return null;
        }
    };

    // 守卫用的契约快照（goalId → 契约）：宿主守卫是**同步**的，而账本读是异步的，
    // 所以这里维护一份内存快照，由异步刷新更新它（冷启动时第一次调用会触发一次刷新）。
    const contracts = service.contracts;
    // 目标状态快照（goalId → { state, at, reason, by }）—— 与契约快照分开。
    const statuses = service.statuses;
    // ★ 快照里存的不只是契约四段，还带 **revision / at**（当前修订号与时刻）——
    //   通用访问器 currentContractOf 要报得出这两个值，不能只报四段。
    const refreshContract = async (goalId) => {
      try {
        // 用 history 一次读出全部条目：契约 = 最后一条 declare/amend 的 to，
        // revision / at 也从同一条记录上取（口径与 ledger.read 完全一致）。
        const entries = await ledger.history(goalId);
        let current = null;
        let revision = 0;
        let at = 0;
        for (let index = entries.length - 1; index >= 0; index -= 1) {
          const entry = entries[index];
          if (entry?.kind === 'declare' || entry?.kind === 'amend') {
            current = entry.to ?? null;
            revision = Number(entry.revision) || 0;
            at = Number(entry.at) || 0;
            break;
          }
        }
        if (current) contracts.set(goalId, { ...current, revision, at });
        else contracts.delete(goalId);
        // ★ 状态快照：同一次读里一起归约（active / complete / paused）。
        const status = reduceGoalState(entries);
        // ★★ t26（M11）：**phase 的每一次变化都带原因的账**（kind=phase）；
        //   面板状态快照里一起带上，事后能回答「什么时候从 active 变成 complete、为什么」。
        const phaseTrail = reducePhaseTrail(entries);
        statuses.set(goalId, {
          state: status.state,
          at: status.at,
          reason: status.reason,
          by: status.by,
          phaseTrail,
          // ★★ t30（M14）：采集器四维覆盖（contract / debt-lifecycle / phase / capture-sample）。
          collectors: collectorCoverage(entries),
        });
      } catch (err) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        logger.warn?.(`[${name}] 读取目标契约失败（守卫按「没有契约」放行）: ${err?.message ?? err}`);
      }
    };
    // ★ 契约写进账本后**同步**更新守卫用的内存快照。
    //   以前只有异步的 refreshContract 会更新它 → goal 返回时快照还是旧的
    //   → **紧接着的下一个动作仍被判「没有契约」被拦下**（真机实测：声明成功
    //   revision 1 之后，下一个写操作仍被 no-contract 拦）。
    //   第三个参数是整条账本记录：修订号与时刻从它上面取（currentContractOf 要报）。
    const onContractChanged = (goalId, contract, entry) => {
      if (goalId === '' || !contract) return;
      contracts.set(goalId, {
        ...contract,
        revision: Number(entry?.revision ?? contract.revision ?? 0) || 0,
        at: Number(entry?.at ?? contract.at ?? 0) || 0,
      });
      // ★ 声明 / 修订 = **重新开工** → 状态回到「进行中」。
      //   （目标完成之后再声明一次，状态就从「已完成」变回「进行中」——
      //     账本里那条 declare/amend 记录就是「谁重新开的工」的证据。）
      statuses.set(goalId, {
        state: 'active',
        at: Number(entry?.at ?? 0) || null,
        reason: String(entry?.reason ?? ''),
        by: 'model',
      });
      // 声明过契约的会话，宿主当然认识它。
      service.sessions.set(goalId, Date.now());
    };
    // ★ 惰性解析宿主的 agents 服务（**每次现取**，不缓存 —— 真机缺陷 D）。
    //   两个入口都试：reflect 层（本插件的老口径，真机验证过）与 ctx.get（宿主新接口）。
    const resolveAgentsService = () => {
        const viaReflect = serviceOf(ctx, 'agents');
        if (viaReflect) return viaReflect;
        try {
            if (typeof ctx?.get === 'function') return ctx.get('agents') ?? null;
        } catch {
     // degrade: 取不到就当宿主没有这个服务（降级，绝不抛穿调用方）。
            // 取不到就当宿主没有这个服务（降级，绝不抛穿调用方）。
        }
        return null;
    };
    // ★ 惰性解析宿主的 llm 服务（**每次现取**，不缓存 —— 同 agents 服务的老坑：
    //   服务可能晚于本插件才注册，apply 时取一次就永远是 null）。
    //   两个入口都试：reflect 层（本插件的老口径）与 ctx.get（宿主新接口）。
    const resolveLlmService = () => {
        const viaReflect = serviceOf(ctx, 'llm');
        if (viaReflect) return viaReflect;
        try {
            if (typeof ctx?.get === 'function') return ctx.get('llm') ?? null;
        } catch {
     // degrade: 取不到就当宿主没有 llm 服务（降级，绝不抛穿调用方）。
            // 取不到就当宿主没有 llm 服务（降级，绝不抛穿调用方）。
        }
        return null;
    };
    /**
     * 读宿主的**模型清单**（服务商 / 模型 / 每个模型的思考强度）。
     *
     * ★ 读法照抄宿主自己的成员模型清单（自己家的代码，不发明）：
     *   listProviders() → listModels(providerId) → resolveModelInfo(providerId, modelId)
     *   —— 强度选项来自 `info.reasoning.efforts`，默认强度来自 `info.reasoning.defaultEffort`。
     * ★ `resolveModelInfo` 抛错 → **catch 成 undefined**：那个模型**仍然出现在清单里**
     *   （只是没有强度可选）—— 与宿主既有取舍一致。
     *
     * @returns {Promise<{providers: Array<object>}>}
     */
    const readModelCatalog = async () => readModelCatalogFrom(resolveLlmService());
    // 宿主真实会话表里有没有这个会话（**每次现取**：服务可能晚于本插件才注册）。
    const hostKnowsSession = (sessionId) => {
        try {
            const agents = resolveAgentsService();
            if (!agents || typeof agents.get !== 'function') return false;
            return Boolean(agents.get(sessionId));
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
            logger?.debug?.(`[${name}] 查宿主会话表失败（跳过这一条判定）: ${error?.message ?? error}`);
            return false;
        }
    };
    // 只回「宿主认识的会话」的数据；请求里的 sessionId 自带身份，
    // 路由自己还会核对返回的每一条都属于这个会话（同源校验）。
    //
    // ★ ★ 会话判定必须问**宿主**，不能问本插件自己的临时记忆（2026-11-05 真机修复）：
    //   以前这里是 `service.sessions.has(sessionId)` —— 一张**本进程内存里的 Map**，
    //   唯一写入点是上面的 onContractChanged（声明契约时）。于是**每次 DSH 重启后
    //   这张表是空的**，直到本进程里再调用一次 goal → 状态路由一律
    //   403 session-not-current → 「目标」页签空白 + 按钮「⚠ 无法同步」，**每次重启必坏**。
    //   现在三条里**任一条成立**就算认识：
    //     ① 宿主真实会话表（懒解析：agents 服务可能晚于本插件注册 —— 真机缺陷 D）；
    //     ② 账本里这个会话有条目（**异步**读；账本里有就证明它用过本插件）；
    //     ③ 本进程声明过契约的内存表（**最后**兜底：宿主服务与账本都拿不到时）。
    //   编造的 sessionId 三条都不成立 → 仍然 403（不许为了「让页签能用」而放开）。
    //   ⚠ 因为要读账本，这个判定是**异步**的（返回 Promise）：
    //     路由侧 `await` 它 —— await 一个布尔值原样透传，老的同步实现不受影响。
    const isKnownSession = async (sessionId) => {
        const id = typeof sessionId === 'string' ? sessionId.trim() : '';
        if (id === '') return false;
        if (hostKnowsSession(id)) return true;
        try {
            const entries = await ledger.history(id);
            if (Array.isArray(entries) && entries.length > 0) return true;
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            logger?.debug?.(`[${name}] 账本里查会话 ${id} 失败（跳过这一条兜底）: ${error?.message ?? error}`);
        }
        return service.sessions.has(id);
    };

    // ── ★★ t5：待答问题的答案 → 送回模型（**只用 steer 这一种方式**）──────────
    //
    // ★ 为什么不用「引导文案」那条注入通道：那条只在**模型自己已经在跑**的时候生效；
    //   模型停着等用户时点「提交」根本不会有反应 ⇒ 用户拍板：只走 steer。
    // ★ steer 的形状照抄本仓既有的写法（src/answer-steer.js 的 deliverAnswer 那处）：
    //   消息必须带**非空 id**（缺 id 会让整条会话被判 corrupt）。

    /**
     * 读这个会话的**待答问题清单**（**接线层**：把投影句柄 / agents 服务 / 状态目录接上）。
     *
     * ★ 本体在模块级（`readPendingEntriesFrom`）—— 提到外面是为了**能单测**
     *   （宿主句柄、agents 服务、插件状态目录都从参数进）。
     * ★ 结算的合并也在本体里做（读插件状态目录里的 `pending-settle.json`）——
     *   结算不再走会话事件（那条路会把会话写坏）。
     *
     * @param {string} sessionId 会话 id。
     * @param {any} [session] 已知的会话对象（有就省一次查表）。
     * @returns {Array<{callId: string, status: string, questions: any[]}>} 待答清单。
     */
    const readPendingEntries = (sessionId, session = null) => readPendingEntriesFrom(sessionId, session, {
        handle: goalContractProjectionHandle,
        resolveAgents: resolveAgentsService,
        logger,
        stateDir: diagnosticDir,
    });
    /**
     * 待答问题清单 → 空转哨兵要的那种形状（`{ id, status, question }`）。
     *
     * ★ 哨兵只认 `status === 'pending'`（见 idle-guard.js 的 structuralIdleVerdict）；
     *   投影里那条的 id 是 callId —— 就用它当 id。
     *
     * @param {string} sessionId 会话 id。
     * @param {any} [session] 已知的会话对象。
     * @returns {Array<{id: string, status: string, question: string}>}
     */
    const pendingQuestionsForJudge = (sessionId, session = null) => {
        const list = readPendingEntries(sessionId, session);
        const out = [];
        for (const one of list) {
            if (!one || typeof one !== 'object') continue;
            if (String(one?.status ?? 'pending') !== 'pending') continue;
            const questions = Array.isArray(one?.questions) ? one.questions : [];
            let title = '';
            for (const q of questions) {
                if (typeof q?.question === 'string' && q.question.trim() !== '') {
                    title = q.question.trim();
                    break;
                }
                if (typeof q?.header === 'string' && q.header.trim() !== '') {
                    title = q.header.trim();
                    break;
                }
            }
            out.push({
                id: String(one?.callId ?? ''),
                status: 'pending',
                question: title,
            });
        }
        return out;
    };

    /**
     * 把用户的答案**用 agent.steer 当一条用户消息送回模型**。
     *
     * ★ 三条硬规矩：
     *   ① 取不到 agent / agent 没有 steer ⇒ 会话不在运行 ⇒ 回中文错误（不抛）。
     *   ② 待答清单里**没有**这条 callId（已答 / 过期）⇒ 回中文错误（404）。
     *   ③ steer 抛错 ⇒ 回中文错误（**绝不把异常抛穿路由**）。
     * ★ 成功 ⇒ { ok: true }。
     *
     * @param {string} sessionId 会话 id。
     * @param {string} callId 那条提问的调用 id。
     * @param {Array<{id: string, selected?: string[], custom?: string}>} answers 用户的答案。
     * @returns {Promise<{ok: boolean, error?: string, status?: number}>}
     */
    const answerGoalQuestion = async (sessionId, callId, answers) => {
        const id = typeof sessionId === 'string' ? sessionId.trim() : '';
        const targetCallId = typeof callId === 'string' ? callId.trim() : '';
        if (id === '') return { ok: false, error: ANSWER_ERROR_NO_SESSION, status: 400 };
        // ① 取 agent（**每次现取**，不缓存 —— 服务可能晚于本插件注册）。
        let agent = null;
        try {
            const agents = resolveAgentsService();
            agent = agents && typeof agents.get === 'function' ? agents.get(id) : null;
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            logger?.debug?.('[' + name + '] 取会话 ' + id + ' 的 agent 失败（按「不在运行」处理）: ' + (error?.message ?? error));
            agent = null;
        }
        if (!agent || typeof agent.steer !== 'function') {
            return { ok: false, error: ANSWER_ERROR_NO_SESSION, status: 400 };
        }
        // ② 那条提问还在不在待答清单里（**判定在 deliverAnswer 里**，这里只把清单读出来）。
        const entries = readPendingEntries(id, agent?.session ?? null);
        // ③ 造消息 → steer（**只走这一条路**，不再走引导文案注入）。
        //   ★ 真正的发送逻辑在 answer-steer.js 的 deliverAnswer 里（可单测、绝不抛）。
        const delivered = await deliverAnswer({
            agent,
            pending: entries,
            callId: targetCallId,
            answers,
        });
        // ★★★ v5（0.5.0）/ P3-2（t28 提醒）：**用户在插件自己的 ask 卡上回答了 = 用户动作**。
        //   ★ 这条接线是「改范围/验收」批准流程能走通的关键：
        //     amend 被拒 → goal_ask(action:"ask") 把要改什么挂给用户 → 用户**点卡**回答（不必打字）
        //     → 这里把这次回答记成「用户说过话」→ 重试 amend 才认这次批准。
        //   ★ 官方 ask_user_question 的卡**不算**：它不经过这条路径（那张卡是模型自己写的文案）。
        //   ★ 答不上来（失败/过期）不记 —— 没发生的动作不能算「用户说了话」。
        if (delivered && delivered.ok === true) {
            const answeredAt = Date.now();
            try { USER_SPOKE_AT.set(id, answeredAt); } catch (error) {/* degrade: 读不到 ⇒ 这一格按兜底值继续（降级） */  logger?.debug?.('[' + name + '] 记用户发言失败（不影响这次回答）: ' + (error?.message ?? error)); }
            // ★★★ 0.5.3 第三轮（· R2-F1）：**把「用户点卡这一刻」记进待答结算**（at = 答复时刻）。
            //   ★ 为什么：完成确认通道要靠它判「这次答复必须晚于这次申请」——
            //     以前卡路径的答复时刻只能读 Date.now()（= 调用那一刻）⇒ 那道闸对卡路径永远成立
            //     ⇒ 陈旧卡（上一轮点的头）会把重启后的新目标直接关掉。
            //   ★ 写的是「用户点了哪一项」的原文（selected 的 label + custom），
            //     与投影那份「已答」的 answer 同义（选项字要在里面，宿主靠它认「点了哪个」）。
            //   ★ 写失败绝不影响这次回答（appendPendingSettleEvent 自己 catch）。
            try {
                const answerText = (Array.isArray(answers) ? answers : [])
                    .map((one) => {
                        const parts = [];
                        const selected = Array.isArray(one?.selected) ? one.selected : [];
                        const labels = selected
                            .map((s) => (typeof s === 'string' ? s : String(s?.label ?? '')))
                            .map((s) => s.trim())
                            .filter((s) => s !== '');
                        if (labels.length > 0) parts.push(labels.join('、'));
                        const custom = typeof one?.custom === 'string' ? one.custom.trim() : '';
                        if (custom !== '') parts.push(custom);
                        return parts.join('；');
                    })
                    .filter((s) => s !== '')
                    .join('\n');
                appendPendingSettleEvent(ctx, id, targetCallId, PENDING_STATUS_ANSWERED, answerText, {
                    stateDir: diagnosticDir,
                    logger,
                });
            } catch (error) {
                // degrade: 结算记录写不进 ⇒ 不影响这次回答（只是answeredAt 读不到 ⇒ 工具层 fail-closed）
                logger?.debug?.('[' + name + '] 记待答结算失败（不影响这次回答）: ' + (error?.message ?? error));
            }
        }
        return delivered;
    };

    // ── 会话来源信息（主代理 / 子代理 / 归属） ─────────────────────────────────
    //
    // ★ 面板要把**主代理与子代理分层**显示：子代理的记录缩进显示在主代理下面，
    //   那一行还要标明「属于：<主代理名>」。这需要三样东西：
    //   role（主代理 / 子代理 / 拿不到）、label（显示名）、parentLabel（归属）。
    //
    // ★ 归属信息拿不到（宿主 agents 服务不可用、会话已归档、子代理已结束）
    //   → 一律 `unknown` / 空串，**不许瞎猜**（面板显示「来源未知」）。
    //
    // ★ agents 服务**每次现取，不缓存**（真机缺陷 D：本插件踩过的最贵的坑 ——
    //   挂载那一刻算一次就定死，会让后来的会话统统查不到）。
    /** 父链最多追几层（防环）。 */
    const SESSION_LINEAGE_MAX_DEPTH = 4;

    /**
     * 会话 id 的短写法（拿不到显示名时兜底显示）。
     *
     * @param {string} sessionId
     * @returns {string}
     */
    const shortSessionId = (sessionId) => {
        const id = typeof sessionId === 'string' ? sessionId.trim() : '';
        if (id === '') return '';
        const bare = id.startsWith('session-') ? id.slice('session-'.length) : id;
        return bare.length > 8 ? `${bare.slice(0, 8)}…` : bare;
    };

    /**
     * 取一个会话的**显示名**（尽力而为：宿主给什么字段就用什么）。
     *
     * @param {any} agent 宿主会话表里的那条。
     * @param {string} sessionId 会话 id（兜底显示用）。
     * @returns {string}
     */
    const labelOfAgent = (agent, sessionId) => {
        const candidates = [
            agent?.label,
            agent?.name,
            agent?.session?.label,
            agent?.session?.header?.title,
            agent?.session?.header?.name,
        ];
        for (const candidate of candidates) {
            if (typeof candidate !== 'string') continue;
            const text = candidate.trim();
            if (text !== '') return text;
        }
        return shortSessionId(sessionId);
    };

    /**
     * 描述一个会话（**纯读**；agents 服务每次现取）。
     *
     * ★ 判据（有父会话 / 有委派深度 / 来源是 subagent → 子代理）：
     *   用的是宿主会话头自己的字段（`header.origin` + `header.delegationDepth`
     *   + `header.parentSession`）—— 不另发明一套，也不依赖别的插件。
     *
     * @param {string} sessionId 会话 id。
     * @param {number} depth 递归深度（内部用，防环）。
     * @returns {{role: 'root'|'member'|'unknown', label: string, parentLabel: string, parentId: string}}
     */
    const describeSessionDeep = (sessionId, depth) => {
        const unknown = { role: 'unknown', label: '', parentLabel: '', parentId: '' };
        const id = typeof sessionId === 'string' ? sessionId.trim() : '';
        if (id === '') return unknown;
        if (depth > SESSION_LINEAGE_MAX_DEPTH) return unknown;
        let agents = null;
        try {
            agents = resolveAgentsService();
        } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            agents = null;
        }
        if (!agents || typeof agents.get !== 'function') return unknown;
        let agent;
        try {
            agent = agents.get(id);
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            logger?.debug?.(`[${name}] 查会话 ${id} 失败（按「来源未知」处理）: ${error?.message ?? error}`);
            return unknown;
        }
        // ★ 会话不在宿主表里（已归档 / 已结束）→ 拿不到归属，**不许瞎猜**。
        if (!agent || typeof agent !== 'object') return unknown;
        const header = agent?.session?.header ?? null;
        const parentId = typeof header?.parentSession === 'string' ? header.parentSession.trim() : '';
        const depthValue = Number(header?.delegationDepth);
        const origin = typeof header?.origin === 'string' ? header.origin : '';
        const isMember = parentId !== ''
            || (Number.isFinite(depthValue) && depthValue > 0)
            || origin === 'subagent';
        let parentLabel = '';
        if (isMember && parentId !== '') {
            const parent = describeSessionDeep(parentId, depth + 1);
            parentLabel = parent.role === 'unknown' ? '' : parent.label;
        }
        return {
            role: isMember ? 'member' : 'root',
            label: labelOfAgent(agent, id),
            parentLabel,
            parentId,
        };
    };

    /**
     * 描述一个会话（对外口径：主代理 / 子代理 / 拿不到）。
     *
     * @param {string} sessionId 会话 id。
     * @returns {{role: 'root'|'member'|'unknown', label: string, parentLabel: string, parentId: string}}
     */
    const describeSession = (sessionId) => describeSessionDeep(sessionId, 0);

    /**
     * 「子代理被打断 ⇒ 通知主代理」的**待办清单**（**只在本插件内存里**）。
     *
     * ★ 为什么**不写账本**：这条提示是**给模型看的**（主代理下一轮开工时念一句），
     *   **不是**给用户看的红条 ⇒ 写进账本会被前端的 `collectInterruptRecords` 捞走、
     *   在面板上冒出一条用户没要求的东西。
     * ★ 键 = **主代理会话 id**；值 = 待通知的记录数组。
     * ★ 为什么要放这一层（不在更内层的块里）：三个打断检测器
     *   （工具连续失败 / 循环检测 / 文本重复）都在这一层，
     *   空转拦截那一处在更里面 —— 放这里三处都能看见。
     */
    const rootInterruptNotices = new Map();

    /**
     * 子代理被强制打断 ⇒ 留一条「待主代理处理」的记录（task-175）。
     *
     * ★ 三条口径（判据在 {@link resolveRootNotifyTarget}，那里是纯函数）：
     *   ① 主代理自己被打断 ⇒ **不通知自己**（那条是给用户看红条的）；
     *   ② 拿不到父子关系（role=unknown）⇒ **不猜**，只记一条 warn；
     *   ③ 子代理 ⇒ 记进它主代理的待办清单，主代理下一轮 pre-step 念一句。
     * ★ 这条提示**不进前端红条、不进账本**（只在本插件内存里）。
     *
     * @param {string} sessionId 被打断的那个会话 id。
     * @param {{check?: string, reason?: string, content?: string}} detail 打断详情。
     * @returns {boolean} 留上了 ⇒ true。
     */
    const noteInterruptToRoot = (sessionId, detail) => {
        try {
            const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
            if (sid === '') return false;
            const info = describeSession(sid);
            const target = resolveRootNotifyTarget(info);
            if (target.notify !== true) {
                // ★ 主代理自己被打断 ⇒ 一句都不记（不是 warn —— 那是正常路径）。
                if (info.role === 'root') return false;
                logger?.warn?.(`[${name}] 子代理被打断但没法通知主代理：${target.why}`);
                return false;
            }
            const recorded = recordSubagentInterrupt(rootInterruptNotices, {
                rootSessionId: target.rootSessionId,
                sessionId: sid,
                label: String(info.label ?? ''),
                check: String(detail?.check ?? ''),
                reason: String(detail?.reason ?? '') || subagentInterruptReasonText(detail?.check),
                content: String(detail?.content ?? ''),
                at: Date.now(),
            });
            if (recorded) {
                logger?.info?.(`[${name}] 子代理 ${sid} 被打断：已给主代理 ${target.rootSessionId} 留了一条待通知`);
            }
            return recorded;
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
            logger?.warn?.(`[${name}] 通知主代理失败（不影响打断）：${error?.message ?? error}`);
            return false;
        }
    };

    /**
     * 本插件**知道**的会话 id（内存表 + 账本里的目标 id）。
     *
     * @returns {string[]}
     */
    const knownSessionIds = () => {
        const out = new Set();
        for (const key of service.sessions.keys()) {
            const id = String(key ?? '').trim();
            if (id !== '') out.add(id);
        }
        try {
            // ★ t31（F1）：同步快照用 **null** 表示「这个账本不可枚举」（domain-table 形态）
            //   ⇒ null 时一个键都列不出来（该形态本来就列不出）⇒ 跳过，不当成「一个目标都没有」。
            const snapshot = ledger.contractsSnapshotSync();
            if (snapshot) {
                for (const key of snapshot.keys()) {
                    const id = String(key ?? '').trim();
                    if (id !== '') out.add(id);
                }
            }
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            logger?.debug?.(`[${name}] 枚举账本里的目标失败（只用内存表）: ${error?.message ?? error}`);
        }
        return [...out];
    };

    /**
     * 取这个会话的**相关会话**（父会话 / 子会话）—— 面板要把它们分层显示。
     *
     * ★ ① 我是子代理 → 把我的**主代理**也带上（「仅主代理」筛选才有东西可看）；
     *   ② 我是主代理 → 把我知道的**子代理**带上（子代理的记录缩进显示在我下面）。
     *
     * @param {string} sessionId 会话 id。
     * @returns {string[]} 相关会话 id。
     */
    const listRelatedSessions = (sessionId) => {
        const id = typeof sessionId === 'string' ? sessionId.trim() : '';
        if (id === '') return [];
        const out = [];
        const self = describeSession(id);
        if (self.parentId !== '' && !out.includes(self.parentId)) out.push(self.parentId);
        for (const candidate of knownSessionIds()) {
            if (candidate === id || out.includes(candidate)) continue;
            const info = describeSession(candidate);
            if (info.parentId === id) out.push(candidate);
        }
        return out;
    };

    // ── LLM 二审（软信号） ────────────────────────────────────────────────────
    //
    // ★ 2026-12-03 起二审**会**影响结案（三档）：pass 放行 / insufficient 记 reject 并退回 /
    //   needs-human 记「等你拍板」并停住 —— 不再是「只记录、不拦截」。
    //   但**漂移软信号那一路**（runCritic 调用处）仍然只记录、不拦截。
    // 没有 llm 服务 / 超时 / 非法 JSON → 一律降级为「不评审」，绝不判罪。
    //
    // ★ 配置现在**声明**在 Config 里（宿主设置页可见可改），但默认值一个都没变：
    //   缺字段 / 类型错 / 值非法 → 全部回退到 resolveCriticConfig 里的默认值。
    const criticConfig = resolveCriticConfig(plain?.critic);
    // ★ 面板改过的二审设置（模型名 / 轮数）落在插件状态目录里 ——
    //   挂载时读回来盖在宿主配置之上（不然重启就丢，用户调过的参数白调）。
    const criticOverride = readCriticOverride(diagnosticDir, { logger });
    // ★ 用 `let`：面板改设置时要**立刻生效**（下面 updateCriticConfig 会重设它）。
    let criticState = { ...criticConfig, ...(criticOverride ?? {}) };
    // ★★ task-174：「最近一次二审为什么没评审」——**给前端看的**。
    //   以前这层只在服务端留一条 warn 日志，前端什么都看不到 ⇒ 用户以为审过了。
    //   ★ 这里只**记已有的原因**（`classifyCriticUnreviewedReason` 翻译 critic.js 的降级原因），
    //     **不改判定逻辑、不改 verdict 取值、不改失败降级行为、不多调一次模型**。
    //   ★ 形状：`{ reason: null | 'disabled' | 'unavailable' | 'timeout' | 'invalid-output', at: <毫秒> }`。
    //     `reason === null` = 正常评审过了（不是「没评审」）。
    let criticUnreviewedState = { reason: null, at: 0 };
    // ★★ t23：路由抽取（目标卡抽取）是**独立**的一路 —— 这里解析成**具体值**
    //   （面板要显示「当前用哪个模型」、抽取调用要直接用）。
    //   旧配置文件没有 `routeExtract` → **回落二审主模型**（criticState.provider/model）
    //   → 再回落宿主配置（card）→ 最后才回落默认常量
    //   （siliconflow / Qwen/Qwen3-8B，DSH 已配置的硅基流动免费模型）。
    //   ★ 这一路**不碰**二审那组（provider / model / fallback / rounds 各是各的）。
    criticState.routeExtract = resolveRouteExtractConfig(criticState, plain?.card ?? {});
    service.criticConfig = criticState;
    let criticGate = createCriticGate();
    // ★★ t2（审批卡片）：**越界二审自己的闸**（与软信号二审分开建闸 ——
    //   两个用途各记各的，免得软信号把「要不要问用户」那一问的记录吃掉）。
    //   ★ 2026-12-04：节流已下线 ⇒ 两把闸都**不再按轮数拦人**（只记不拦）。
    let approvalGate = createCriticGate();
    /**
     * 面板写二审配置（服务商 / 模型 / 思考强度 / 兜底 / 轮数）：**先落盘、再改内存**。
     *
     * ★ 为什么先落盘：内存改了、磁盘没写成功 → 重启后又是老值（用户以为改了）。
     *   写不进去就**什么都不改**（返回 null，路由回 500）。
     * ★ 落盘形状：`{provider, model, reasoningEffort, fallback:{provider, model, reasoningEffort}, rounds}`
     *   —— 旧的 `{model, rounds}` 文件照样能读（读的时候补齐缺项）。
     *
     * @param {{provider?: string, model?: string, reasoningEffort?: string, fallback?: {provider?: string, model?: string, reasoningEffort?: string}, rounds?: number}} patch 要改的项。
     * @returns {object|null} 改完后的二审状态（写失败 → null）。
     */
    // ★ 轮次控制（stuck）：面板「设置」页改的两个参数（阈值 / 卡住后做什么）。
    //   与二审同一口径：**先落盘、再改内存**；落盘失败就什么都不改。
    //   面板改过的值读回来盖在宿主配置之上（不然重启就丢，用户调过的参数白调）。
    const stuckOverride = readStuckOverride(diagnosticDir, { logger });
    let stuckState = normalizeStuckConfig({
        ...(plain?.stuck && typeof plain.stuck === 'object' ? plain.stuck : {}),
        ...(stuckOverride ?? {}),
    });
    // ★★ 2026-11-26：轮次控制 · 软提示的阈值（**只提醒，不拦**）。
    //   生效顺序：面板存下来的（stuck-config.json）→ 宿主配置 `shortfall.threshold` → 回落 3。
    //   ★ 仍然交给 resolveShortfallThreshold 读（它负责校验：非法值一律回落 3）。
    const shortfallThreshold = resolveShortfallThreshold({
        shortfall: {
            threshold: stuckOverride?.shortfall?.threshold ?? plain?.shortfall?.threshold,
        },
    });
    // ★ 面板看得见的生效值（面板从状态路由拿 `stuck.shortfallThreshold` 填下拉框）。
    stuckState.shortfallThreshold = shortfallThreshold;
    // ★ 立刻生效（不用重启）：软提示接线换成这个阈值。
    shortfallWiring.setThreshold(shortfallThreshold);
    service.stuckConfig = stuckState;
    // ── ★★ 强制打断 · 追踪器（**每个会话一份**）────────────────────────────────
    //
    // ★ 为什么**按会话**而不是按轮次（2026-11-26 用户拍板改过的口径）：
    //   turn 边界清空 → loop 的「最近 N 次」窗口被切碎 → **跨轮次的原地打转抓不到**，
    //   而「每轮都跑同一条命令」正是最典型的卡死。
    //   ⇒ **不在 agent/turn-stopping 里 reset**。
    //     · toolFail 靠「成功一次即清零」自己收敛（与现有 failCounter 同一口径）；
    //     · loop 靠定长窗口自动老化。
    //   reset() 留作会话销毁 / 插件卸载时的兜底清理；**找不到合适钩子就不接**
    //   （方法留着不用也比接错好）。
    //
    // ★ 为什么是**两个** tracker：
    //   src/interrupt.js 的 record() 一次喂两个检测器，而口径要求
    //   「只读工具**排除** toolFail、但 loop **不排除**」——
    //   判定内核里没有只读白名单（本单不许改它），所以在**接线侧**用两个实例分开：
    //     · fail —— 只用它的 kind==='toolFail' 判定；
    //     · loop —— 只用它的 kind==='loop' 判定。
    //   两个实例**记同一份数据**，判定时各取各的 kind —— 一套数据、一把尺子两遍量。
    const interruptTrackers = new Map();
    /**
     * 读**当前生效**的「强制打断」配置（实时读 stuckState.interrupt —— 改设置不用重启）。
     *
     * ★ 只有**显式 false** 才算关（与 normalizeStuckConfig 同一口径）。
     * @returns {{ toolFailEnabled: boolean, toolFailMax: number, loopEnabled: boolean, loopMax: number }}
     */
    const interruptConfigOf = () => {
        // ★★★ 2026-11-27：三种「强制打断」各自独立开关，**默认全部关闭**
        //   （默认值在 src/stuck.js 的 DEFAULT_STUCK_INTERRUPT 里，全为 enabled:false）。
        //
        //   为什么要三个独立开关而不是一个总开关：命中后这一轮会被**真的停掉**，
        //   而三种判据误报率不一样 —— 在界面上逐个打开，才能定位到底哪一种在误杀。
        //
        //   ★ 口径：只有**显式 true** 才算开。下面两行把「undefined / 缺值 / 老配置」
        //     一律当**关**（与默认值一致）；不再沿用「只有显式 false 才算关」那套。
        const raw = (stuckState && typeof stuckState.interrupt === 'object' && stuckState.interrupt) ? stuckState.interrupt : {};
        const toolFail = (raw.toolFail && typeof raw.toolFail === 'object') ? raw.toolFail : {};
        const loop = (raw.loop && typeof raw.loop === 'object') ? raw.loop : {};
        const maxOf = (value, fallback) => {
            const n = Number(value);
            return Number.isFinite(n) && n >= 1 ? Math.floor(n) : fallback;
        };
        return {
            // ★ 2026-11-28：口径改成与 normalizeStuckConfig 的「总开关」一致 ——
            //   **只有显式 false 才算关**，undefined / 缺字段 / 老配置一律当**开**
            //   （与 DEFAULT_STUCK_CONFIG.interrupt 里三处 enabled:true 对齐）。
            //   之前是「只认显式 true」，会和默认值 true 打架：缺值时明明默认为开，
            //   这里却判成关 —— 用户 2026-11-28 拍板「三检测器全开」，口径必须两边一致。
            toolFailEnabled: toolFail.enabled !== false,
            toolFailMax: maxOf(toolFail.max, DEFAULT_TOOL_FAIL_MAX),
            loopEnabled: loop.enabled !== false,
            loopMax: maxOf(loop.max, DEFAULT_LOOP_MAX),
        };
    };
    /**
     * 取（必要时重建）这个会话的追踪器。
     *
     * ★ 配置变了就**重建**：阈值 / 开关改了 → 旧计数作废
     *   （不拿旧口径数出来的数去判新口径 —— 那等于「刚改完设置就被旧账拦下」）。
     * @param {string} sessionId 会话 id。
     * @returns {{ signature: string, fail: object, loop: object }|null}
     */
    const interruptTrackerOf = (sessionId) => {
        if (sessionId === '') return null;
        const cfg = interruptConfigOf();
        const signature = `${cfg.toolFailEnabled ? 1 : 0}|${cfg.toolFailMax}|${cfg.loopEnabled ? 1 : 0}|${cfg.loopMax}`;
        const existing = interruptTrackers.get(sessionId);
        if (existing && existing.signature === signature) return existing;
        const trackerConfig = { toolFail: { max: cfg.toolFailMax }, loop: { max: cfg.loopMax } };
        const fresh = {
            signature,
            fail: createInterruptTracker(trackerConfig),
            loop: createInterruptTracker(trackerConfig),
        };
        interruptTrackers.set(sessionId, fresh);
        return fresh;
    };
    /**
     * 面板写轮次控制配置（连续几轮没进展算卡住 / 卡住后做什么）：先落盘、再改内存。
     *
     * ★ 合法性判别用 normalizeStuckConfig 的 `note`：它会静默把非法值回落到默认值，
     *   如果直接用它就不报错 —— 用户填了 99 却「保存成功」，实际存的是 10。
     *   note 非空 = 原值被回落过 = 不合法 → 按没改处理（返回 null，路由回 400）。
     *
     * @param {{threshold?: number, action?: string}} patch 要改的项。
     * @returns {object|null} 改完后的状态（写失败 / 值非法 → null）。
     */
    const updateStuckConfig = (patch) => {
        // ★ 支持**只改开关**：没传 threshold / action 时沿用当前值，
        //   否则用户在面板上只点一下「启用」也会因为缺字段被判参数不合法。
        const enabled = patch?.enabled === undefined ? stuckState.enabled : patch.enabled !== false;
        const threshold = patch?.threshold === undefined ? stuckState.threshold : Number(patch.threshold);
        const action = patch?.action === undefined ? stuckState.action : String(patch.action).trim();
        // ★ 2026-11-07：同回合内判据的两个字段，同样支持「没传就沿用当前值」。
        const sameTurnMax = patch?.sameTurnMax === undefined
            ? stuckState.sameTurnMax
            : Number(patch.sameTurnMax);
        const sameTurnAction = patch?.sameTurnAction === undefined
            ? stuckState.sameTurnAction
            : String(patch.sameTurnAction).trim();
        // ★ 2026-11-26：强制打断的三个检测器（交接文档 2.3）。没传就沿用当前值，
        //   与其它字段同一口径；每一项的归一化交给 normalizeStuckConfig。
        // ★ 传了 = 面板送来的那几项：**逐项合并**（parseInterruptPatch），
        //   不能整包替换 —— 只改「循环检测」时，另外两个检测器会被悄悄清成默认值。
        //   parseInterruptPatch 与路由层用的是同一个函数：直调与走路由结果一致。
        const interrupt = patch?.interrupt === undefined
            ? stuckState.interrupt
            : parseInterruptPatch(patch.interrupt, stuckState.interrupt);
        const probe = normalizeStuckConfig({ enabled, threshold, action, sameTurnMax, sameTurnAction, interrupt });
        if (probe.note !== '') {
            logger?.warn?.(`[${name}] 轮次控制参数不合法（按没改处理）: ${probe.note}`);
            return null;
        }
        // ★★ 2026-11-26：软提示阈值（**只提醒，不拦**）—— 1~10 的整数；
        //   没传就沿用当前值（与其它字段同一口径）。
        const shortfallThreshold = patch?.shortfallThreshold === undefined
            ? stuckState.shortfallThreshold
            : Number(patch.shortfallThreshold);
        if (!Number.isInteger(shortfallThreshold) || shortfallThreshold < 1 || shortfallThreshold > 10) {
            logger?.warn?.(`[${name}] 软提示阈值不合法（按没改处理）: ${shortfallThreshold}`);
            return null;
        }
        if (!writeStuckOverride(diagnosticDir, { enabled, threshold, action, sameTurnMax, sameTurnAction, shortfallThreshold, interrupt }, { logger })) return null;
        // ★ probe 里已经带 interrupt（normalizeStuckConfig 的返回值）—— 不必再显式补。
        stuckState = { ...probe, shortfallThreshold };
        service.stuckConfig = stuckState;
        // ★ 立刻生效（不用重启）：软提示接线换阈值，已有的累计次数不丢。
        shortfallWiringOf()?.setThreshold?.(shortfallThreshold);
        // ★ 2026-11-26：强制打断开了几项（只读，不改判定逻辑）。
        const interruptOn = INTERRUPT_KINDS.filter((kind) => probe.interrupt?.[kind]?.enabled !== false).length;
        logger.info?.(
            `[${name}] 轮次控制已更新（连续 ${probe.threshold} 轮没进展算卡住 → ${probe.action}；软提示 ${shortfallThreshold} 次提醒一句；强制打断 ${interruptOn} 项开启）`,
        );
        return { ...stuckState };
    };

    const updateCriticConfig = (patch) => {
        // ★ 2026-11-07 用户要「二审也要有一个总开关」。
        //   支持**只改开关**：没传 model / rounds 时沿用当前值，
        //   否则面板上点一下复选框也会因为缺字段被判「参数不合法」。
        const enabled = patch?.enabled === undefined ? criticState.enabled : patch.enabled !== false;
        const model = typeof patch?.model === 'string' && patch.model.trim() !== ''
            ? patch.model.trim()
            : criticState.model;
        const rounds = patch?.rounds === undefined ? criticState.rounds : Number(patch.rounds);
        // ★ 二审的**单次超时**（毫秒）—— 面板上那个「超时」输入框（2026-12-04 加）。
        //   没传 ⇒ 沿用当前值；传了但不是正数 / 超过上限 ⇒ 当没改（沿用当前值）。
        const timeoutRaw = patch?.timeoutMs === undefined ? Number(criticState.timeoutMs) : Number(patch.timeoutMs);
        const timeoutMs = Number.isFinite(timeoutRaw) && timeoutRaw > 0 && timeoutRaw <= CRITIC_TIMEOUT_MAX_MS
            ? timeoutRaw
            : Number(criticState.timeoutMs);
        if (model === '' || !Number.isFinite(rounds) || Math.floor(rounds) !== rounds || rounds <= 0) {
            logger?.warn?.(`[${name}] 二审配置参数不合法（按没改处理）: model=${model} rounds=${rounds}`);
            // ★★ t28：失败原因**带出去**（路由层要回具体错误码，别笼统的「服务端拒绝了」）。
            return 'invalid-params';
        }
        const provider = typeof patch?.provider === 'string' ? patch.provider.trim() : '';
        // ★ 2026-11-07：**只在真的传了非空值时才覆盖**。
        //   原来没传就写空串 —— 结果是「只点一下总开关」会把强度 / 兜底模型一起清空。
        const reasoningEffort = typeof patch?.reasoningEffort === 'string' && patch.reasoningEffort.trim() !== ''
            ? patch.reasoningEffort.trim()
            : criticState.reasoningEffort;
        // ★ 同一类问题：没传 fallback → 沿用当前值（不是写成空对象）。
        const fallback = patch?.fallback && typeof patch.fallback === 'object' && !Array.isArray(patch.fallback)
            ? {
                provider: typeof patch.fallback.provider === 'string' ? patch.fallback.provider.trim() : '',
                model: typeof patch.fallback.model === 'string' ? patch.fallback.model.trim() : '',
                reasoningEffort: typeof patch.fallback.reasoningEffort === 'string' ? patch.fallback.reasoningEffort.trim() : '',
            }
            : (criticState.fallback && typeof criticState.fallback === 'object'
                ? { ...criticState.fallback }
                : { provider: '', model: '', reasoningEffort: '' });
        // ★★ t23：路由抽取是**独立**的一路（面板「路由抽取模型」）—— 存在 `routeExtract` 字段里，
        //   **不覆盖**二审那组（provider / model / fallback / rounds 原样保留）。
        //   缺项沿用**当前值**（跟二审那组一个口径：不传就不改）。
        const routeExtract = resolveRouteExtractConfig(
            { routeExtract: patch?.routeExtract },
            {
                provider: criticState.routeExtract?.provider ?? '',
                model: criticState.routeExtract?.model ?? '',
                // ★ 2026-11-26：思考强度的**回落来源** = 当前值
                //   （这次请求没提这一项 → 沿用；提了空串 → 用户选「默认」→ 清掉）。
                reasoningEffort: criticState.routeExtract?.reasoningEffort ?? '',
            },
        );
        const next = { ...criticState, enabled, provider: provider || criticState.provider, model, reasoningEffort, fallback, rounds, timeoutMs, routeExtract };
        if (!writeCriticOverride(diagnosticDir, next, { logger })) {
            // ★★ t28：写盘失败也有**明确的码**（面板能显示「服务端写盘失败」，不是笼统拒绝）。
            return 'write-failed';
        }
        criticState = next;
        // ★ 2026-12-04：节流**已下线**（用户拍板「去掉冷静期」）⇒ 这把闸不再按轮数拦人，
        //   改配置后重建只是把「上一把闸」丢掉，没有「换轮数上限」这层意思了。
        criticGate = createCriticGate();
        // ★★ t2：越界二审那一把闸同理。
        approvalGate = createCriticGate();
        service.criticConfig = criticState;
        logger.info?.(
            `[${name}] 二审设置已更新（模型：${provider || criticState.provider}/${model}`
            + `${reasoningEffort ? ` · 思考强度 ${reasoningEffort}` : ''} · 单次超时 ${Math.round(timeoutMs / 1000)} 秒）`,
        );
        return criticState;
    };
    const sessionRounds = new Map();
    // ★★ t35：sessionId **可选**（默认空串 = 不带这个键）—— opencode-go 这类
    //   provider 缺了它会报 MissingSessionID，别的 provider 不在意。
    const runCritic = async (signal, contract, sessionId = '') => {
      // 开关关掉 → 一次模型调用都不发（省 token，也省得评审器自己吓自己）。
      if (!criticState.enabled) {
        logger.debug?.(`[${name}] 二审已关闭（config.critic.enabled=false），本次不评审`);
        // ★★ task-174：记下「为什么没评审」（前端要看得见）—— 关着就是 `disabled`。
        criticUnreviewedState = { reason: 'disabled', at: Date.now() };
        return;
      }
      const goalId = signal.goalId ?? 'default';
      const round = sessionRounds.get(goalId) ?? 0;
      const gate = criticGate.allow({ goalId, fingerprint: signalFingerprint(signal), round });
      if (!gate.allowed) {
        logger.debug?.(`[${name}] 软信号二审跳过（${gate.reason}）`);
        // ★ 这一步是**节流跳过**（压根没打算审），不是「没评审」⇒ **不动**上一次的原因。
        return;
      }
      const review = await reviewSoftSignal({
        signal,
        contract,
        llm: serviceOf(ctx, 'llm'),
        // 解析后的值盖在上面，但保留别的键（例如 actions）—— 旧配置不丢东西。
        config: { ...(plain?.critic ?? {}), ...criticState },
        logger,
        // ★★ t35：把会话 id 传下去（严格校验的 provider 需要它）。
        sessionId,
      });
      signal.critic = review;
      service.criticReviews.push({ ...signal, critic: review });
      // ★★ task-174：把「这次为什么没评审」记下来给前端（**只读已有的信息，不多调一次模型**）。
      //   正常评审过 ⇒ reason = null；降级 ⇒ 四个取值之一。
      criticUnreviewedState = {
        reason: classifyCriticUnreviewedReason({
          enabled: true,
          degraded: review?.degraded === true,
          reason: review?.reason ?? '',
        }),
        at: Date.now(),
      };
      logger.info?.(
        `[${name}] 软信号二审结论：verdict=${review.verdict}`
        + `${review.degraded ? '（降级：没当成一次有效评审）' : ''}`
        + `${review.reason ? ` · ${review.reason}` : ''}`,
      );
    };

    // ── 问句卡（用户同意的系统证据） ──────────────────────────────────────────
    //
    // 守卫每次看到 ask_user_question 就记一条：卡弹过 + 问题原文 + 时刻。
    // 目标修订时按 30 分钟窗口关联 —— 有卡 → 条目带 userApproved，
    // 没卡 → 条目带 missingCard。**两种都只标记，不拦截。**
    const questionCards = service.questionCards;
    /**
     * 记一条「问句弹过」（**系统能证明的那一半事实**：弹过 + 题面 + 时刻）。
     *
     * ★ t133：`tool` 变成参数 —— 官方问句卡（`ask_user_question`）与插件自己的
     *   `goal_ask` 走**同一份**问句记录：批准凭据里的「问的是什么」要能查到
     *   用户当时真被问的那句话（以前只有官方卡留记录 ⇒ 走 goal_ask 放行时
     *   凭据里只剩占位字「未记录问题（原因：…）」）。
     *
     * @param {string} goalId 会话 id。
     * @param {string} question 问题原文（短摘要，给判定记录与面板显示）。
     * @param {string} [evidence] 完整原文（闸核对「卡里写清了要改什么」用）。
     * @param {string} [tool] 记录用的工具名（默认官方问句卡）。
     */
    const recordQuestionCard = (goalId, question, evidence = '', tool = QUESTION_CARD_TOOL_NAME) => {
      const at = Date.now();
      const list = questionCards.get(goalId) ?? [];
      // ★ task-9：多存一份**完整原文**（evidence）—— 闸要核对「那张卡里写清了要作废什么」，
      //   短摘要（60 字）装不下十几条里程碑 id。question 仍是给判定记录/面板显示的那份短摘要。
      list.push({ at, question, evidence: String(evidence ?? '') });
      // 只留最近的一批（防无限增长）。
      questionCards.set(goalId, list.slice(-20));
      writeGuardDecision(diagnosticDir, {
        goalId,
        tool: String(tool ?? QUESTION_CARD_TOOL_NAME),
        decision: DECISION_QUESTION_CARD_SHOWN,
        question,
        reason: '模型弹了问句卡（系统只证明「卡弹过 + 问题原文 + 时刻」；'
          + '用户选了哪个选项由模型转述进 reason）',
      }, { logger });
      return { at, question, evidence: String(evidence ?? '') };
    };
    /**
     * 找最近的一张**在窗口内**的问句卡（没有就是 null）。
     *
     * @param {string} goalId 会话 id。
     * @param {number} at 这次修订的时刻（epoch 毫秒）。
     * @returns {{at: number, question: string}|null}
     */
    const approvalLookup = (goalId, at) => {
      const list = questionCards.get(goalId) ?? [];
      let best = null;
      for (const card of list) {
        const cardAt = Number(card?.at);
        if (!Number.isFinite(cardAt)) continue;
        // 未来的卡不算（时钟漂移也安全）；窗口外的卡不算。
        if (cardAt > at) continue;
        if (at - cardAt > USER_APPROVAL_WINDOW_MS) continue;
        if (!best || cardAt > Number(best.at)) {
          // ★ task-9：把**完整原文**一起带出去（闸要按它核对「卡里写清了要作废什么」）。
          best = {
              at: cardAt,
              question: String(card?.question ?? ''),
              evidence: String(card?.evidence ?? card?.question ?? ''),
          };
        }
      }
      return best;
    };
    /** 「目标改了却没问句卡」也要**留痕**（判定就该留痕）。 */
    const onApprovalMissing = ({ goalId, at, entry }) => {
      writeGuardDecision(diagnosticDir, {
        goalId,
        tool: 'goal_lifecycle',
        decision: DECISION_AMEND_WITHOUT_CARD,
        revision: Number(entry?.revision ?? 0),
        reason: '目标（objective）被改了，但 30 分钟窗口内没有问句卡记录 —— '
          + '只标记，不拦截（口头同意也合法）',
      }, { logger });
    };

    // ── 原生目标（goals 服务）联动 ────────────────────────────────────────────
    //
    // ★ 开关是**会话级**的：全局 `nativeGoal` 配置退化成「新会话默认值」，
    //   每个会话点一下输入框左侧的「同步目标」按钮才开。
    //   判定口径：**会话开关优先，回退全局默认**（用户口径：替换 + 联动一起，不拆开）。
    const nativeGoalSwitch = resolveNativeGoalEnabled(plain?.nativeGoal, { logger });
    const nativeEnabled = nativeGoalSwitch.enabled;
    // ★ 自动续轮上限（**配置项**：`config.maxGoalRounds`，默认 256）。
    //   · 不填 → 256；填 0 / null → 不限制（同步时不传这个字段）；
    //   · 非法值（负数 / 非整数 / 不是数字）→ 回落 256，且**日志里写明回落原因**。
    const maxGoalRoundsSetting = resolveMaxGoalRounds(plain?.maxGoalRounds, { logger });
    const maxGoalRounds = maxGoalRoundsSetting.rounds;
    // 服务是**可选**的：取不到就当没有（插件照常工作）。
    //
    // ★ ★ 必须**惰性**解析（真机实测缺陷 D —— 本插件踩过的最贵的一个坑）：
    //   插件 `apply` 挂载**那一刻**，宿主服务往往**还没注册** ——
    //   `ctx.reflect.get(name, false)` 那一刻返回 undefined。以前这里把结果
    //   **定格**成一个布尔 `available` 存进 native-sync store，于是
    //   `available` 永久为 false → 面板按钮永远显示「无法同步」→
    //   整个原生目标同步功能等于不可用（而宿主服务目录里 goals 契约好好的）。
    //   现在只记「**怎么取**」，每次真要用的时候再取一次（服务对象老用法照旧兼容）。
    const resolveGoals = () => serviceOf(ctx, 'goals');
    // agents 服务走上面那个**惰性**解析器（reflect 层 + ctx.get 两个入口都试）。
    const resolveAgents = resolveAgentsService;
    /** 判定记录（不一致 / 降级）—— 统一走 guard-decisions 那条落盘管道。 */
    const writeNativeDecision = (record) => {
        writeGuardDecision(diagnosticDir, {
            goalId: record?.goalId ?? '',
            tool: record?.tool ?? 'goal_lifecycle',
            decision: record?.decision ?? DECISION_NATIVE_GOAL_DEGRADED,
            reason: String(record?.reason ?? ''),
        }, { logger });
    };
    // ★ 会话级开关的存储：`<stateDir>/native-sync.json`（按会话 id 分键）。
    //   没有 goals 服务 → available=false → 按钮显示「无法同步」。
    const nativeSyncStore = createNativeSyncStore({
        stateDir: diagnosticDir,
        logger,
        defaultEnabled: nativeEnabled,
        // ★ 动态判定：**每次请求时**重新查一次 goals 服务（它可能晚于本插件才注册）。
        available: () => isNativeGoalServiceAvailable(resolveGoals()),
    });
    const nativeSync = createNativeGoalSync({
        // ★ 传的是**惰性解析器**（不是服务对象快照）—— 每次真要用时再取。
        goals: resolveGoals,
        agents: resolveAgents,
        logger,
        enabled: nativeEnabled,
        // ★ 自动续轮上限来自**配置**（config.maxGoalRounds，默认 256；null = 不限制）。
        maxGoalRounds,
        // 会话开关优先：只有「这个会话显式设过」才用它，否则回退全局默认。
        sessionEnabled: (sessionId) => {
            const state = nativeSyncStore.get(sessionId);
            return state.source === 'session' ? state.enabled : null;
        },
        onDecision: writeNativeDecision,
    });

    // Cordis 4 用 ctx.provide(name, value) 注册服务。
    // 注册失败只记一行警告、绝不把挂载拖垮 —— 但**必须留下证据**：
    // 宿主把本插件判成 failed 时不会说原因，诊断文件是我们唯一的线索。
    stage = 'provide';
    try {
      ctx?.provide?.(SERVICE_NAME, service);
    } catch (err) {
      writeApplyDiagnostic(diagnosticDir, { stage: 'provide', error: err });
      logger.warn?.(`[${name}] 服务注册失败（不影响挂载）: ${err?.message ?? err}`);
    }

    // 无契约硬闸的开关（2026-11-11 t2：**默认关闭** —— 显式传 `requireContract: true` 才恢复旧行为）。
    // ★ 读**拆过盒子**的那份配置：可写叶子在宿主那边是盒子（对象），
    //   直接读会永远「不等于 true」→ 开关就打不开。
    const requireContract = plain?.requireContract === true;

    // ── 挂载主链：预热 → 工具 → 守卫 → 状态路由 ──────────────────────────────
    //
    // ★★★ 这一整段**必须全在 apply 的同步执行期内**（真机实测缺陷 A）：
    //   Cordis 4 里 apply 一返回，fiber 就 inactive —— 之后再 `ctx.inject` 会抛
    //   「cannot create effect on inactive context」。以前这里是
    //   「异步预热 → 再注册」，于是每次源码改动（热重载）后，
    //   **四个目标工具与硬闸全部没注册**，用户体感就是「拦截时灵时不灵」
    //   （诊断日志里每次都成对出现 stage=tools / stage=guard 的同一条错误）。
    //   现在：预热用**同步读**、注册用**同步 inject**，中间没有任何 await。
    //
    //   顺带：apply 本身**不是** async function（原因见上面的「为什么 apply 不是
    //   async function」），返回值改成 service 本身 —— 调用方 `await apply(...)`
    //   照样拿到 service（await 一个非 Promise 会原样透传）。
    //
    // ① ★ 启动预热：把账本里已有的（非空）契约灌进内存快照（**同步读**）。
    //    必须**在挂守卫之前**做完 —— 守卫挂上那一刻看到的就是热的快照。
    // ── 欠账清单（四个信号里的三个都挂在这里） ──────────────────────────────
    //
    // ★ 收工的三个**客观**信号（不靠识别自然语言）：
    //   ① `goal_complete`（工具层硬拦）→ 在 tools.js 里；
    //   ② `workspace/session-activity`（原生归档硬拦）→ 下面；
    //   ③ `agent/turn-stopping`（turn 结束：**只记不拦**）→ 下面。
    //
    // ★ 归属铁律：临时文件**只认本会话**工具调用里出现过的写入路径。
    //   我们**不扫描目录**、不列别的会话或用户自己的文件。
    const debts = createDebtService({ ledger, logger });
    // ★ 服务面上暴露欠账服务（别的插件 / 面板可以问「这个会话还欠着什么」）。
    service.debts = debts;
    // ★★★ v5（0.5.0）/ P2-1：**未完结事项服务（note）** —— 一条 note，不分类型。
    //   ★ 服务面上也暴露（面板 / 别的插件可以问「这个会话还有哪些没完结的小事」）。
    //   ★ 捕获走 {@link captureNote}：**静默**（只写账本，不注入任何提醒）。
    const notes = createNoteService({ ledger, debts, logger });
    service.notes = notes;
    // ★★★ v5（0.5.0）/ P3-2：把**插件自己的回答路径**挂到服务面上。
    //   ★ 为什么挂出来：用户在 ask 卡上回答后，这条路径必须能被调用方（面板 / 用例）
    //     走通 —— 它同时负责「把这次回答记成用户动作」（见 answerGoalQuestion 里的
    //     USER_SPOKE_AT 写入），批准流程（amend 被拒 → ask → 重试）靠它闭环。
    service.answerGoalQuestion = answerGoalQuestion;
    // ── ★★ v5（0.5.0）/ P2-2：按线索召回（**触发点全在这一段**）─────────────
    //
    // ★ 口径在 rules.js（纯函数），这里只做三件事：
    //   ① 触发：五个事件（里程碑状态变化 / 改到匹配文件 / 用户提关键词 / 到点 / 收尾）；
    //   ② 去重：surfaced **只从账本读**（note 事件，append-only）⇒ 跨重启也认得出「提过了」；
    //   ③ 注入：**事件发生时登记**，下一个 pre-step 插一次（不是每轮提醒）。
    //
    // ★ **没有线索命中 = 零注入**（一条都不插）。
    /** 会话 → 待注入的召回文案（事件发生时登记；下一个 pre-step 注入一次）。 */
    const pendingRecallLines = new Map();
    /** 会话 → 「该给收尾清单了」标记（工具 complete 成功后置位；下一个 pre-step 注入一次）。 */
    const closingListPending = new Map();
    /** 会话 → 上一次见到的「当前里程碑 id」（里程碑状态变化 ⇒ 召回）。 */
    const lastRecallMilestone = new Map();
    /**
     * ~~本进程**已经召回过**的记录（会话 → `<goalId>:<noteId>` → 记录数组）~~
     *
     * ★★ v5（0.5.0）/ P2-1（t30 交接）：**这份内存缓存已删** ——
     *   surfaced 的**唯一真相 = 账本里的 note 事件**（append-only）。
     *   账本载荷白名单放行 surfaced 之后，召回那一路已经能**写进账本并读回来**
     *   （见 {@link runNoteRecall}）⇒ 不再需要第二份内存副本
     *   （两份真相 = 一会儿说「提过 3 次」、一会儿说「提过 1 次」，没法查）。
     */
    /**
     * 读召回设置（容错：读不出来 ⇒ 默认；**默认关**到点召回）。
     *
     * @returns {{due: {enabled: boolean, intervalMs: number}}}
     */
    const readRecallSettings = () => {
        try {
            return readNoteRecallState(noteRecallPath(diagnosticDir), { logger });
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            logger?.warn?.(`[dsh-goal-contract] 召回设置读不出来（按默认处理）: ${error?.message ?? error}`);
            return { due: { enabled: false, intervalMs: 60000 } };
        }
    };
    /**
     * 召回一次（**按线索**）：算出该提的 note，把「召回过」**写进账本**（append-only），
     * 并**登记**待注入文案。
     *
     * ★ fail-open：任何一步出错都按「没有召回」处理（绝不连累这一轮）。
     *
     * @param {{sessionId: string, event?: any, turn?: number, closing?: boolean}} input
     * @returns {Promise<Array<{noteId: string, text: string, cue: string}>>} 这次提的 note。
     */
    const runNoteRecall = async ({ sessionId, event = {}, turn = 0, closing = false } = {}) => {
        const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
        if (sid === '') return [];
        try {
            const list = typeof notes.list === 'function' ? await notes.list(sid) : [];
            const history = typeof ledger.history === 'function' ? await ledger.history(sid) : [];
            // ★ surfaced 的**唯一真相** = 账本里的 note 事件（append-only）。
            //   ★ **不再有第二份内存副本**（t30：账本能读回来了 ⇒ 内存缓存已删）。
            //
            // ★★★ t114：**surfaced 只算一次**（t109 实锤：同一件事只召 2 次，规格是 3 次）。
            //   根因：`notes.list()` 读的是 `notesFromEntries` —— 它**已经**把 surfaced
            //   随账本的 note 事件流归约出来了；而 `recallSurfacedOf(history)` 读的是
            //   **同一批事件**。两个都贴 ⇒ 计数翻倍（2 次召回被数成 4 次）
            //   ⇒ 提前撞上 notes.js「最多 3 次」那道墙 ⇒ 第 3 次召回被挡掉。
            //   ⇒ 只给**端口没带 surfaced** 的 note（老端口 / 测试桩）补那份，
            //     带了的一个字段都不动（否则就是「两份真相」，口径漂移）。
            let surfaced = recallSurfacedOf(history, sid);
            const fillOnly = {};
            for (const note of list) {
                const own = Array.isArray(note?.surfaced) ? note.surfaced : [];
                if (own.length > 0) continue;
                const key = `${sid}:${String(note?.id ?? '')}`;
                const persisted = surfaced[key];
                if (Array.isArray(persisted) && persisted.length > 0) fillOnly[key] = persisted;
            }
            const withSurfaced = Object.keys(fillOnly).length > 0
                ? attachRecallSurfaced(list, fillOnly, sid)
                : list;
            const hits = closing
                ? recallClosingSummary({ notes: withSurfaced, turn }).hits
                : recallNotesForEvent({ notes: withSurfaced, event, turn, at: Date.now() });
            // ★ **没有线索命中 = 零注入**（不写任何东西）。
            if (hits.length === 0) return [];
            const at = Date.now();
            // ★ 把「召回过」**写进账本**（note 的 surface 事件）——
            //   面板的「召回记录」也是从这批事件归约出来的（真相只有一份）。
            for (const hit of hits) {
                const note = withSurfaced.find((one) => String(one?.id ?? '') === hit.noteId);
                const payload = buildRecallSurfaceEvent(note, { cue: hit.cue, turn, at });
                if (!payload) continue;
                try {
                    await ledger.append({
                        goalId: sid,
                        revision: await ledger.currentRevision(sid),
                        at,
                        kind: 'note',
                        reason: `召回：${hit.noteId}（线索 ${hit.cue}）`,
                        by: 'model',
                        note: payload,
                    });
                } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    logger?.warn?.(`[dsh-goal-contract] 召回留痕写不进账本（不影响召回）: ${error?.message ?? error}`);
                }
            }
            // ★ 登记待注入文案（下一个 pre-step 插一次 ⇒ **不是每轮提醒**）。
            //
            // ★★★ t114：**含编号前缀**也要 ≤`NOTE_RECALL_ITEM_MAX`（80）字。
            //   以前正文单独截到 80（`clipRecallText`），`formatRecallLines` 再拼上
            //   「①「…」」3 个字 ⇒ 一条 83 字，超了「每条 ≤80」的规格（t109 实测）。
            //   ⇒ 这里按 `formatRecallLines` **同一套前缀**算预算，只把正文收到
            //     「80 - 前缀长度」，整体就落在 80 以内。
            //   ★ 前缀口径必须与 rules.js 的 `formatRecallLines` 一致：
            //     ①…⑩ 是 1 个字；第 11 条起是 `N.`（位数会变）⇒ 按实际长度算，不写死。
            const recallMarks = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩'];
            const fittedHits = hits.map((hit, index) => {
                const mark = recallMarks[index] ?? `${index + 1}.`;
                // 2 = 前缀外面那对「」；剩下才是正文的预算。
                const budget = NOTE_RECALL_ITEM_MAX - Array.from(String(mark)).length - 2;
                const points = Array.from(String(hit?.text ?? ''));
                if (points.length <= budget) return hit;
                // 截断口径与 `clipRecallText` 一致：切到 budget-1 再补一个「…」（总数仍是 budget）。
                return { ...hit, text: `${points.slice(0, Math.max(0, budget - 1)).join('')}…` };
            });
            const text = formatRecallLines(fittedHits);
            if (text !== '') {
                pendingRecallLines.set(sid, [...(pendingRecallLines.get(sid) ?? []), text]);
            }
            logger?.info?.(`[dsh-goal-contract] 召回 ${hits.length} 条未完结事项（线索命中）`);
            return hits;
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空数组（降级）
            logger?.warn?.(`[dsh-goal-contract] 召回失败（不影响这一轮）: ${error?.message ?? error}`);
            return [];
        }
    };
    /**
     * 这个会话**当前在做**哪条里程碑（第一个没做完的；全做完了就是空串）。
     *
     * ★ 里程碑状态变化 ⇒ 召回（施工总纲 §3.3 的第 1 个事件）。
     *
     * @param {string} sessionId 会话 id。
     * @returns {Promise<string>} 里程碑 id（没有就是空串）。
     */
    const currentMilestoneIdOf = async (sessionId) => {
        try {
            const contract = await ledger.read(sessionId);
            if (!contract) return '';
            const milestones = contractMilestones(contract);
            if (milestones.length === 0) return '';
            const history = typeof ledger.history === 'function' ? await ledger.history(sessionId) : [];
            const state = reduceAcceptanceState(history, contract.acceptance);
            const items = Array.isArray(state?.items) ? state.items : [];
            for (let i = 0; i < milestones.length; i += 1) {
                const item = items[i];
                const leaves = Array.isArray(item?.milestones) ? item.milestones : [];
                const done = item?.checked === true
                    || (leaves.length > 0 && leaves.every((one) => one?.checked === true));
                if (!done) return String(milestones[i]?.id ?? '');
            }
            return '';
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空串（降级）
            logger?.debug?.(`[dsh-goal-contract] 读当前里程碑失败（不影响召回）: ${error?.message ?? error}`);
            return '';
        }
    };
    /** 本会话写过的路径（会话 id → 路径集合）。 */
    const sessionWrites = new Map();
/**
 * 会话 → **这一轮**已经调用过的 `(工具名, 参数指纹)` 集合。
 *
 * ★ 2026-11-07 新增（用户拍板方案 A「先采数据」）。
 *
 *   为什么不能复用 `sessionWrites`：那个是「本会话累计写过的路径」（给清账核对用的），
 *   **只增不减**，算不出「这一轮改了什么」。
 *
 *   为什么要落盘：内存版重启就丢，而「连续 N 轮」的判据跨重启必须还成立。
 *
 *   数据结构：`'pwsh:3f2a8b1c'` 这种串（工具名 + 参数指纹），一轮结束就写进账本
 *   的 `kind: 'action'` 记录，然后清空重新收集。
 */
const sessionActions = new Map();
/** 会话 → 上一次把动作落盘时的轮次（同一轮只落一次，防止多步重复写）。 */
const actionLandedAt = new Map();
    /** 本会话最近失败的工具调用（会话 id → 记录数组）。 */
    const sessionFailures = new Map();
    /**
     * 本会话的**工具调用事件索引**（定位用的检索语料）。
     *
     * ★ 插件自己看得见每一次工具调用与结果 → 自己记一份，
     *   「定位」才有语料可搜（宿主没有「按会话检索历史事件」的公开接口）。
     */
    const sessionEvents = new Map();
    // ★ 同一会话里**成功**的工具调用（判「失败之后又成功了」用 —— 那样就不算欠账）。
    const sessionSuccesses = new Map();
    /** 本会话可信的工作区根（会话 id → 根目录；只记**可信**的）。 */
    const sessionRoots = new Map();
    // ── ★ 目标变更硬闸的台账（2026-11-06）───────────────────────────────────
    /** 会话 → 最近一次**用户发来消息**的时刻。回合结束时清掉 = 「这一轮用户发过话」。 */
        // ★ 2026-11-10 修 P0-5（验收员第二轮点名「未证清空内存后端到端」）：
        //   这张表原来是 apply() 里的 `const Map` —— 闭包里藏得连测试都碰不到，
        //   于是「清空内存（模拟重启）之后还能不能改目标」这条最关键的结论**没法验证**。
        //   现在提到模块级并 export：测试可以直接 `.clear()` 精确模拟一次 DSH 重启。
        //   key 是 sessionId，多个 apply() 实例共用一张表，语义不变。
    const userSpokeAt = USER_SPOKE_AT;
        // ★★ 2026-11-14：与 userSpokeAt **同构**的第二张表 —— 「用户这一轮说了什么」。
        //   用途：面板「待你拍板」卡片上那句「你这轮说了什么」。以前客户端一直读
        //   `pending.userQuote`，而写入侧从来没写过这个字段 → 那句话永远是兜底文案。
        //   ★ 写入点也只有一处（pre-step 的人类回合分支），与 userSpokeAt 完全同一处。
        const lastUserText = LAST_USER_TEXT;
        // ★★ task-126：用户**这一轮原话的全文**（规则层抓承诺要的是全文，不是 200 字摘要）。
        //   与 lastUserText 同一个写入点（pre-step 的人类回合分支）、同一个读出口
        //   （回合结束的承诺捕获，读完即删）。
        const lastUserFullText = LAST_USER_FULL_TEXT;
        /**
         * 每个会话**本轮**助手输出的累积文本（承诺取证的真正数据源）。
         *
         * ★ 为什么必须单独攒（2026-11-06 用 cordis_inspect 查官方契约确认）：
         *   - `agent/pre-step` 的 payload.messages 类型是 `UserMessage[]` —— **只有用户消息**；
         *   - `agent/turn-stopping` 的 payload 是 `{agent, turn, signal}` —— 没有消息；
         *   - 唯一带着模型输出的是 `agent/assistant-stream` 的 `frame`（流式帧）。
         *   所以正确做法是：边流边攒 → 回合结束时一次性扫。
         */
        const assistantBuffers = new Map();
        // ★★ task-137：**助手那一本只记「回复正文」** —— 单开一个 buffer，只装给用户看的正文。
        //   assistantBuffers 装的是「模型这一轮说的全部话」，里面**混着思考过程**
        //   （assistant/message 的 content 里 type='reasoning' 的块）——
        //   那是模型自己的内部推理，不是回复正文，不该被当成承诺记进账本。
        //   ★ 中英文都记（不许按语言过滤）—— 用户 2026-12-06 拍板：
        //     「不必区分中文或者英文，因为我们这个插件也有可能有英文用户啊！」
        const assistantReplyBuffers = new Map();
        /** ★ 空转哨兵：命中后要在**下一轮开头**显示的提示（会话 id → 提示语）。 */
        const idleNoticePending = new Map();
        /** ★★★ t57：空转哨兵的「先提示后停」状态（会话 id → 已提示几次 / 上次提示在第几次判定）。 */
        const idlePolicyStates = new Map();
        /**
         * ★★ 2026-12-15：「第 2 轮固定 ask 卡提示**本段给过了**」的标记（会话 id → true）。
         *
         * ★ 为什么不放策略状态里：策略状态在「不是空转」那一轮会被清零
         *   （既有语义：提示计数归零）⇒ 放不住「本段给过了」这个标记。
         * ★ 「本段」= 一串**连续无进展**的轮次；中间一有进展 ⇒ 标记清掉 ⇒ 下一段重新给一次。
         * @type {Map<string, boolean>}
         */
        const idleAskCardGiven = new Map();
        /** ★★★ t57：stop 模式（**默认开启**；只有用户本人能关）。 */
        const idleStopEnabled = plain?.idle?.stop !== false;
        /** 每个会话最多攒多少字（够扫承诺，又不会随对话无限增长）。 */
        const ASSISTANT_BUFFER_MAX = 8000;
        // ★★★ 2026-11-27：「文本重复」专用缓冲（**按「轮次:步骤」分桶**）。
        //
        //   为什么单开一个、不复用上面的 assistantBuffers：
        //     assistantBuffers 是**整会话累积**、且被 turn-stopping 的承诺取证共用；
        //     而文本重复要判的是「**同一步之内**的连续重复」——
        //     跨步骤累积会把正常的多步输出拼成一段，看起来就像重复。
        //
        //   key 形如 `185:3`（turn 185 的第 3 步）。step 一变就换桶，
        //   所以「上一步说过的话」不会被算进这一步的重复计数。
        /** @type {Map<string, { key: string, text: string }>} */
        const textRepeatBuffers = new Map();
    // ★★ 「代理驱动的会话」台账（2026-11-06，来自成员会话的真机报障）。
    //
    //   有一类会话（被派活的成员、子代理）其输入**只有任务消息**，没有人可以「说一句话」。
    //   对它们要求「用户发话」是永远满足不了的条件 → 会把成员锁死成一个文件都改不了。
    //   判据用**通用事实**：这个会话收到过「非人类来源」的消息 ⇒ 代理驱动。
    //   ★ 刻意不写具体生态的名字（本仓有条测试：src/ 不许耦合某个插件名）。
    //
    //   ★★ 必须声明在**这里**（与 userSpokeAt 同层），不能放进下面的注册块里 ——
    //   它要被上一个闭包（目标变更闸）读到。2026-11-06 曾误把它写在
    //   `ctx.on('agent/inbox/claimed', …)` 那个内层 try 里，结果闸一走到豁免分支就
    //   抛 `ReferenceError: agentDrivenSessions is not defined`，
    //   反而把成员会话和主会话的 goal 一起锁死（bug 优先于 feature）。
    //   教训：跨 handler 共享的台账一律提到函数体顶层；放内层块 = 只有那个块看得见。
    const agentDrivenSessions = new Set();
    // ★★★ t163（K14，§16）：这里原来还有一张「用户已点头的目标变更授权」表
    //   （写侧在 t159 已随面板按钮一起删除）—— 写侧删了、读侧分支却还留着，
    //   于是那些分支**永远不可达**，下一个看代码的人会以为那条通道还活着、然后去「修」它。
    //   本单把表本体 + 所有读分支一起删（连名字也不留）。批准只走两条活路：
    //   ① 用户回答那张问题卡；② 用户在对话里点名这次要改什么。
    /** 会话 → 待用户点头的变更请求（面板据此显示卡片）。 */
    const pendingGoalChanges = new Map();
    // ★ 降级检查自己「问过」的时刻（与面板那张待点头卡分开，免得覆盖卡上的目标陈述）。
    const downgradeAskedAt = new Map();
    // ★★ F-R1（2026-11-11 t3）：那条「点头许可」被**用掉**的时刻。
    //   ★ 为什么单独一张表：闸把授权用掉之后，工具层的降级闸（tools.js 的
    //     resolveDowngradeApproval）也要认这份许可 —— 否则用户点了面板还是过不了
    //     降级闸 = 白点。**一次一用**：闸的下一次调用会清掉它。
    const goalChangeApprovedAt = new Map();

    // ── ★★ M1 契约对账硬闸的会话态（2026-11-09）─────────────────────────────
    //   ★ 抗重启的关键：内存只缓存「已从账本重建过」的会话，**真相永远在账本**
    //     （kind = ack-gate-armed / ack-gate-acked / ack-gate-blocked，见 ledger.js）。
    const ackGateState = new Map();
    // ★ 每个会话「上一次 arm 时的弧次标识」——同一个标识不重复 arm（M1 死锁修复的核心）。
    const userTurnMarks = new Map();
    // ★★ t84：这一轮用户说的话（目标卡要用「用户原话」当模型输入的一半）。
    //   pre-step 记下来，turn-stopping 再用它 —— 两个触发点拿到的是**同一句**原话。
    const lastUserMessages = new Map();
    // ★★ R3：这一轮的**回合标识**（同样一句话的标记）。
    //   turn-stopping 触发要用**同一个**标识 —— 否则它认不出「这是同一句话」，
    //   会把**模型已经处理过**的那句再 arm 一次 → 下一轮结算时留下一条
    //   「模型没有处理这句话」的假记录（审计会说假话，比不拦更糟）。
    const lastUserMarks = new Map();
    // ★★ t22：这一轮的**身份**（宿主注入消息的身份）——
    //   轮末触发要用**同一个**身份，否则它认不出「还是这一轮」→ 会把
    //   **模型还没来得及处理**的那条路由当成上一轮的旧账结算掉（有闸无出口的死锁）。
    const lastTurnIdentities = new Map();
    // ★ M1 安全降级（2026-11-09 15:1x）：把 pre-step 收到的**真实消息结构**采样落盘，
    //   供以后正确实现「人 vs 宿主注入」——这东西一直没拿到，前两轮修都只能靠猜。
    const ackGateSampleMarks = new Map();
    const writeAckGateSample = async (sessionId, messages) => {
        if (sessionId === '' || diagnosticDir === '') return;
        try {
            const list = Array.isArray(messages) ? messages : [];
            const userCount = list.filter((message) => String(message?.role ?? message?.author ?? '') === 'user').length;
            // ★ 每轮最多一条：同一会话「消息条数 + user 条数」没变就不再写。
            const mark = `${list.length}:${userCount}`;
            if (ackGateSampleMarks.get(sessionId) === mark) return;
            ackGateSampleMarks.set(sessionId, mark);
            const record = {
                at: new Date().toISOString(),
                sessionId,
                count: list.length,
                userCount,
                messages: list.map((message) => ({
                    // ★ 只记**字段名清单**（不记值，避免把用户内容整段抄进诊断文件）。
                    fields: message && typeof message === 'object' ? Object.keys(message).slice(0, 30) : [],
                    role: String(message?.role ?? message?.author ?? ''),
                    // ★★ M1-FIX3：把 `source` 的**实际值**也记下来（以后继续取证用）。
                    //   真机证据（2026-11-09 15:15 采样）：触发误判的那条 role=user 其实是
                    //   「子代理完成通知」，区分它的唯一字段就是 source（官方 MessageSourceMap.kind）。
                    sourceKind: (() => {
                        const source = message && typeof message === 'object' ? message.source : null;
                        return source && typeof source === 'object' && typeof source.kind === 'string' ? source.kind : '';
                    })(),
                    sourceKeys: (() => {
                        const source = message && typeof message === 'object' ? message.source : null;
                        return source && typeof source === 'object' ? Object.keys(source).slice(0, 20) : [];
                    })(),
                    text: messageTextOf(message).slice(0, 60),
                })),
            };
            // ★★ t79：改走唯一写入口（异步 + 10MB 封顶 + 轮转），不再同步无限追加。
            appendDiagnosticLine(path.join(diagnosticDir, 'ackgate-samples.jsonl'), JSON.stringify(record));
            // ★★ t35：**采样也进账本**（只记摘要，不落原文）——
            //   以前 capture-sample 只挂在 kind 白名单里，全仓没有一处真的 append，
            //   于是这一维**永远不会有真实数据**（空壳维度）。
            //   ★ 按轮限一条：同一会话同一轮重复采样只留一条，绝不把账本刷爆。
            try {
                const turn = currentTurns.get(sessionId) ?? 0;
                const entries = await ledger.history(sessionId);
                if (shouldCaptureSample(entries, { turn })) {
                    const sample = buildCaptureSample({
                        messageCount: list.length,
                        userCount,
                        turn,
                        mark,
                        kinds: captureKindsOf(list),
                    });
                    await ledger.append({
                        goalId: sessionId,
                        revision: await ledger.currentRevision(sessionId),
                        at: Date.now(),
                        kind: 'capture-sample',
                        from: '',
                        to: sample.mark,
                        reason: sample.reason,
                        capture: {
                            turn: sample.turn,
                            messageCount: sample.messageCount,
                            userCount: sample.userCount,
                            kinds: sample.kinds,
                            mark: sample.mark,
                        },
                        by: 'auto',
                    });
                }
            } catch {
     // degrade: ★ 采样写账本失败**静默**：诊断绝不影响真实流程（与 jsonl 同一个口径）。
                // ★ 采样写账本失败**静默**：诊断绝不影响真实流程（与 jsonl 同一个口径）。
            }
        } catch {
     // degrade: ★ 采样失败**静默**：诊断信息绝不影响任何真实流程。
            // ★ 采样失败**静默**：诊断信息绝不影响任何真实流程。
        }
    };
    const ackGateArm = async (sessionId, at) => {
        if (sessionId === '') return;
        // ★ 先同步写内存态（用户发话是这一轮唯一真相），再异步落账 ——
        //   否则「工具调用抢在 append 之前」会让闸看不到这一轮的 armed。
        const cached = ackGateState.get(sessionId);
        const armedAt = Math.max(Number(cached?.armedAt ?? 0), Number(at));
        ackGateState.set(sessionId, { ...(cached ?? {}), armedAt, loaded: true });
        try {
            await ledger.append({ kind: 'ack-gate-armed', at, goalId: sessionId, by: 'gate', reason: '用户发话，本轮待对账' });
        } catch {
     // degrade: 留痕失败不影响闸（内存态仍然拦得住这一次）。
            // 留痕失败不影响闸（内存态仍然拦得住这一次）。
        }
    };
    /**
     * 判定这次调用该不该被拦；被拦时**同时写账本留痕**。
     *
     * ★ 返回 null = 放行；返回 {kind:'deny', reason} = 拦下。
     * ★ 判定本身出错时由调用方按放行处理（闸坏了不该把模型锁死）。
     */
    // ★★★ t159（F14）：原来这里还有一个「许可寿命」常量（只被已删的那条撤销通道用）——
    //   通道删掉后它成了死常量，按 §16 一起删（下面「待点头卡的寿命」仍在，是本文件现役口径）。
    /**
     * 「待点头」这张卡的**寿命**（毫秒）。
     *
     * ★★ t5（F-T4）：以前这张卡回合末**故意不清**（面板上还要留着等你点），
     *   于是 `askedAt` 变成**永久有效** —— 用户几小时后的任何一句新话都算一次许可
     *   （窗口从「10 分钟」变成「无限」）。现在过期就作废：要重新问。
     */
    const GOAL_CHANGE_ASK_TTL_MS = 10 * 60 * 1000;
    /** 已经注入过开工简报的会话（同一会话只注入一次）。 */
    // ★ 会话 → **上次注入的欠账指纹**（Map，不是 Set）：
//   指纹变了才重新注入；「这一步没有欠账」**不消耗额度**。
const briefedSessions = new Map();
/**
 * ★★ 2026-11-26：欠账汇总提醒的**会话态**（同会话只提醒一次）。
 *   进程内内存（跟 briefedSessions 同一个生命周期）。
 *   ★ 只在**真的注入过**之后才记 —— 判据失败 / 没注入成功都不算「已提醒」。
 */
const debtSummaryReminded = new Map();
/**
 * ★★ t48：**待确认区**（会话 → 命中但没过六道闸的疑似承诺）。
 *
 * 为什么要有它：用户原话「记录得非常没意义」—— 以前是「抓到就记账」，噪音直接进账本。
 * 现在改成**先提醒、后落账**：命中但没全过闸的候选只进这个内存队列，下一轮
 * pre-step 注入一句「疑似承诺（未入账）……如属实请用 note 记录，不实请忽略」。
 *
 * ★ 三条硬约束（用户批准的方案）：
 *   1. **不写账本**：待确认区只在内存里，不新增任何 kind（避免 schema 漂移）；
 *   2. **最多 3 条**：`PROMISE_PENDING_LIMIT`，多了只留最近的；
 *   3. **会过期**：`agePromisePending` 每轮 +1，超过 3 轮没被确认就丢掉，不会无限累积。
 * ★ 零额外模型调用：pre-step 本来就每轮在跑，这里只是多拼一段文字。
 */
const promisePending = new Map();

/**
 * ★★ t52：跨会话写锁的锁仓（**进程内**）。
 *
 * 为什么不落盘：锁表示「此刻谁在写」，进程一没锁就该没了（天然释放）；
 * 落盘反而会留下「最后一把锁永远不放」的假历史，也与「不新增账本 kind」冲突。
 */
const writeLocks = createLockStore();

/**
 * ★★ t52：给工具层用的一次写入裁决（申请 / 放行 / 拒绝 + 排队）。
 *
 * @param {{repoRoot: string, sessionId: string, taskId: string, member?: string, toolName: string, args?: object, scope?: string[]}} request 一次写入。
 * @returns {{allowed: boolean, notice?: string, hold?: object}} 裁决。
 */
function decideWriteLock(request = {}) {
    // ★★ t53：pre-execute 那边已经有算好的 `file_path`（`writePathOf(execution)`），
    //   直接收 `filePath` 就够；只有从「工具名 + 参数」这一侧调用时才回退去解析。
    const filePath = typeof request.filePath === 'string' && request.filePath !== ''
        ? request.filePath
        : writeToolPathOf(request.toolName, request.args ?? {});
    // ★ 只有 write / edit 这类带 file_path 的工具能被拦；bash / pwsh 绕得过（README 与面板都写清了）。
    if (filePath === '') return { ok: true };
    // ★★ t53：没给 inScope 时，这把锁**只覆盖它自己这次要写的那个文件**（归一化成仓库相对路径）。
    //   为什么要兜这一层：范围为空等于「不覆盖任何东西」，锁会形同虚设；而拿不到任务 inScope 时，
    //   退化成「逐文件锁」是安全的（同会话不互锁，所以不会自己卡自己）。
    const scope = Array.isArray(request.scope) && request.scope.length > 0
        ? request.scope
        : [normalizeWriteRepoPath(request.repoRoot, filePath).rel];
    const result = acquireWriteLock(writeLocks, { ...request, filePath, scope });
    if (result.ok) return { ok: true, hold: result.hold };
    // ★ 拒绝时把 `notice` 同时挂成 `reason`：pre-execute 要的就是 `{ kind:'deny', reason }`。
    return { ok: false, reason: result.notice, notice: result.notice, holder: result.holder };
}

/**
 * ★★ t52：任务终结 → 立刻释放它那把锁，并把「已释放，可以继续」的通知交给宿主注入。
 *
 * @param {string} taskId 任务。
 * @param {string} reason 原因（completed / failed / cancelled）。
 * @returns {object[]} 要给排队方注入的通知。
 */
function releaseTaskWriteLock(taskId, reason = '任务已终结') {
    const notices = releaseByTask(writeLocks, taskId, reason);
    injectLockNotices(notices); // ★★ t54：通知真的进会话（不再只 return）
    return notices;
}

/**
 * ★★ t52：会话结束 → 放掉它所有锁；顺便做一次**孤儿清扫**（心跳判活，不限制持有时间）。
 *
 * @param {Iterable<string>|null} aliveSessions 当前还活着的会话（null = 不按会话判）。
 * @returns {object[]} 要注入的通知。
 */
// ★★★ t150/t154：原来这里还有一个「观察到的跨会话写冲突次数」计数器 ——
//   它只增不减、也没有任何读者（面板与用例都不读），属死变量，随看板残留一起删。
//   写锁 release/sweep 那套仍在（管的是「持有者还在不在」，与占用无关）。

// ★★★ t150/t154：原来这里还有两个「看板闸」计数（活跃会话表 + 拦过几次），
//   以及一个「派活时自动登记占用」的函数 —— 看板整套删掉之后它们**没有任何消费者**
//   （tools.js 里的看板读侧也随 t148 删了），本单把最后的死代码一起删。
//   ★ 写文件/派活现在**不做占用登记、也不提示「别人在改」**：只按既有权限判定放行
//     （写锁 release/sweep 那套仍在，管的是「持有者还在不在」，与占用无关）。

function sweepWriteLocks(aliveSessions = null) {
    const bySession = aliveSessions === null ? [] : [...aliveSessions].flatMap((id) => releaseBySession(writeLocks, id, ''));
    const swept = sweepOrphanHolds(writeLocks, { aliveSessions });
    const notices = [...bySession, ...swept.notices];
    // ★★ t54：安全阀**真的每轮跑**（`sweepCount` 让用例能证明它不是死代码），
    //   释放出来的通知立刻注入既有简报通道 —— 排队方下一轮就能看到「可以继续」。
    lockSweepCount += 1;
    lockSweepReleased += notices.length;
    injectLockNotices(notices);
    return notices;
}

/** ★★ t54：安全阀跑过几次 / 放掉过几条（面板与用例都看得到 —— 防止它再变回死代码）。 */
let lockSweepCount = 0;
let lockSweepReleased = 0;

// ★★ t54：模块加载时就把读取器交给路由层（`/api/dsh-goal-contract/locks` 才拿得到真数据）。
setLocksReader(() => readWriteLockStatus());

/**
 * ★★ t54：把「锁已释放」的通知塞进**既有**的简报通道（`pendingBriefs`）。
 *
 * ★ 为什么用 pendingBriefs：本仓一直用它把**上一轮的过程性简报**注入进下一轮上下文
 *   （那一路失败摘要已于 2026-11-26 按用户要求删除；通道本身留着给别的简报用），
 *   我只需要往同一个 Map 里追加一行 —— **绝不新起第二个 ctx.on**。
 *
 * @param {object[]} notices 释放通知。
 * @returns {number} 真正注入了几条。
 */
function injectLockNotices(notices) {
    if (!Array.isArray(notices) || notices.length === 0) return 0;
    let injected = 0;
    for (const notice of notices) {
        const target = String(notice?.toSessionId ?? '');
        const text = String(notice?.text ?? '');
        if (target === '' || text === '') continue;
        const previous = pendingBriefs.get(target) ?? '';
        pendingBriefs.set(target, previous === '' ? text : `${previous}\n${text}`);
        injected += 1;
    }
    return injected;
}

/** ★★ t52：锁状态快照（面板 / 路由用）。 */
function readWriteLockStatus() {
    return {
        ...readLockStatusOf(writeLocks),
        // ★★ t54：安全阀的运行证据（面板能看、用例能断言它不是死代码）。
        sweepCount: lockSweepCount,
        sweepReleased: lockSweepReleased,
    };
}
/**
 * 同一批未清欠账**每几轮**重复提醒一次（2026-11-07 用户拍板方案 C）。
 *
 * ★ 为什么是 3：刚记下的欠账当轮就提醒过了；连着 3 轮还没清，说明真在拖或者忘了，
 *   再提醒一次是合理的。1 轮 = 每轮都吵（费 token），太大 = 契约要求的「持续提醒」做不到。
 */
const REMIND_EVERY_N_TURNS = 3;
    /**
     * 上一次写 brief 时的「欠账数」。
     *
     * ★ 2026-11-07：brief 原来是**每轮追一条**，真机 279 轮 = 279 条，
     *   3.5 MB 账本里占 55%。而它只写不读（client.js 的 LEDGER_HIDDEN_KINDS 把它排除在面板外）。
     *   改成「欠账数变了才写」——留痕价值（这一轮发生过注入）保留，噪音砍掉。
     *   重启后这个 Map 是空的，所以每个会话重启后第一条一定会写，可接受。
     */
    const lastBriefKeys = new Map();
/**
 * 下一轮要注入的**过程性简报**（一个会话一段，注入一次就清）。
 *
 * ★ 2026-11-26：这里原来还装「上一轮失败摘要」（工具失败**不进账本**、只在简报里点名那一路）
 *   —— 已按用户要求整段删除。**通道本身留着**：写锁释放通知（t54）还走它。
 * ★ turn-stopping 时写进来，下一次 pre-step 注入进上下文（模型能看见上一轮出了什么事）。
 * ★ 注入过一次就清掉（同一段简报不重复注入）。
 */
const pendingBriefs = new Map();
/**
 * 下一轮要注入的**文本重复纠偏文案**（一个会话一条，注入一次就清）。
 *
 * ★ 2026-12-08（用户拍板「要真打断」）：命中后**不再**用 `agent.steer` 纠偏 ——
 *   宿主 steer = `send(input,'next-step',true)` + `wakeDriver`
 *   ⇒ **主动把驱动叫醒、再开一步** ⇒ 这一轮就又继续了
 *     （边喊「已强制打断」、边亲手叫醒它继续干）。
 *   现在改成：**这一轮就此结束**，把「为什么被停」记进这张表，
 *   下一轮 `agent/pre-step` 再注入给模型（它下一轮就知道自己被拦过、别再重复）。
 * ★ 用户可见的那一份走账本异常提醒（noteTextRepeatAnomaly），与这张表互不影响。
 */
const pendingTextRepeatNotes = new Map();
/**
 * 下一轮要注入的**文本重复软提醒**（一个会话一条，注入一次就清）。
 *
 * ★ 2026-12-08（用户口径「提前 5 次提醒」）：连续重复到「阈值 - 5」时**先提醒一次** ——
 *   提醒无效才轮到硬截断。软提醒**不截断、不停轮**。
 * ★ 为什么也走这张「待注入表」而不是 `agent.steer`：
 *   宿主 steer = `send(input,'next-step',true)` + `wakeDriver`
 *   ⇒ **主动把驱动叫醒、再开一步** ⇒ 软提醒会变成「提醒即叫醒」（用户明确不许）。
 *   走 pre-step 待注入表 ⇒ 只是把一句话放进**下一个模型步**的上下文，
 *   驱动本来就在跑，不会有任何额外唤醒。
 * ★ 与 {@link pendingTextRepeatNotes}（硬截断后的纠偏文案）**分表**：
 *   两张表各管各的，软提醒不许把硬截断的文案顶掉（反过来也一样）。
 */
const pendingTextRepeatWarnings = new Map();
/**
 * 已经软提醒过的**会话**（一个会话只提醒一次）。
 *
 * ★ 为什么还要这一层（stream-breaker 里已经有「同一 block 只提醒一次」）：
 *   同一会话里可能有好几段流（好几个模型步），每段流各有自己的 block
 *   ⇒ 只按 block 去重的话，这个会话能收到好几条预警（刷屏）。
 *   ★ 任务单口径：「软提醒必须**按块 + 按会话**去重」。
 *   ★ 达到阈值（硬截断）后也就不再软提醒了 —— 那一轮已经停了，预警没有意义。
 */
const softWarnedSessions = new Set();
// ★ 轮次控制（契约第⑩条）的三张表：
//   stuckRecords —— 每次工具失败的 {fingerprint, turn}，用来判「同一问题连续几轮没进展」
//   currentTurns  —— 这个会话当前在第几轮（工具失败事件本身不带 turn，只能靠 pre-step 记）
//   stuckFiredIn  —— 已经因为哪个指纹触发过（同一个指纹只触发一次，不刷屏）
const stuckRecords = new Map();
const currentTurns = new Map();
// ★ 2026-11-06：pre-step 的调用次数（拿不到 payload.turn 时用它当轮次）。
//   为什么需要：真机上轮次显示成 -1，说明 payload.turn 在某些路径下不存在。
//   pre-step 每轮必然调用一次，这个计数在语义上就是轮次，且一定拿得到。
const turnCounters = new Map();
const stuckFiredIn = new Map();

    /**
     * 从各种宿主载荷里取会话 id（**尽力而为**：取不到就是空串）。
     *
     * @param {any} payload 载荷（execution / agent / 事件 payload）。
     * @returns {string}
     */
    const sessionIdOf = (payload) => {
        // ★★ R4：**唯一**取法（rules.js 的 sessionIdFrom）——
        //   闸与「以前那个出口工具」必须认到**同一个**会话 id，否则宿主形状一变就成了
        //   「有闸无出口」。
        //   ★★★ t148：那个出口（旧 `goal_route` / `goal_contract` 的路由动作）**已按 §16 删干净**；
        //     现在闸只做「记账 + 轮末按 queue 结算 + 提醒」，**不再拦**（2026-11-14 起的口径）。
        //   取不到就是**空串**（调用方据此降级放行，不猜、不写进别人的账本）。
        return sessionIdFrom(payload);
    };

    // ── ★★ 强制打断 · 记录与判定（接线层）────────────────────────────────────
    //
    // ★ 判定内核在 src/interrupt.js（纯逻辑、零依赖）；这里只做**接线**：
    //   记录（post-execute）→ 判定（pre-execute）→ 拒绝文案。
    // ★ 判「这次工具调用是不是失败了」的**纯函数**搬到**模块级**导出了
    //   （`interruptResultIsError`，见文件末尾「强制打断」那一段）——
    //   这样它能被**单独被测**（不必起整个插件），接线层这里只管调用。

    /**
     * 把工具结果压成一段文本（当「结果指纹」的原料，tracker 内部只存哈希）。
     *
     * ★ 为什么**不**直接把整个 result 丢进去：宿主的结果里可能有几 MB 的输出，
     *   序列化成本高；而模型真正看见的是 content。
     * ★ 为什么**还要带上 value**：有的工具成功时 content 为空、只有 value ——
     *   只看 content 会把「两次不同的结果」看成同一个（那就会误报 loop）。
     *
     * @param {any} result 宿主给的工具结果。
     * @returns {string}
     */
    const interruptResultText = (result) => {
        if (result === null || result === undefined) return '';
        if (typeof result === 'string') return result;
        if (typeof result !== 'object') return String(result);
        const visible = toolFailureText(result);
        let valueText = '';
        if (result.value !== undefined && result.value !== null) {
            try {
                valueText = typeof result.value === 'string' ? result.value : JSON.stringify(result.value);
            } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                valueText = '';
            }
        }
        return `${visible} ${valueText}`;
    };

    /**
     * 记一次工具调用（tools/post-execute 里调一次）。
     *
     * ★ 两个 tracker **都记同一份数据**：只读工具的 toolFail 判定是在**判的时候**
     *   排除的（计数照记、只是不据此拦截 —— 与现有 failCounter.shouldInterrupt 同一口径）。
     *
     * @param {any} execution 这次调用的执行对象。
     * @param {any} result 这次调用的结果。
     * @returns {void}
     */
    const recordInterruptCall = (execution, result) => {
        const sessionId = sessionIdOf(execution);
        if (sessionId === '') return;
        const toolName = String(execution?.name ?? execution?.tool ?? '').trim();
        if (toolName === '') return;
        const trackers = interruptTrackerOf(sessionId);
        if (!trackers) return;
        const entry = {
            toolName,
            args: argsOfExecution(execution),
            isError: interruptResultIsError(result),
            resultText: interruptResultText(result),
        };
        trackers.fail.record(entry);
        trackers.loop.record(entry);
    };

    /**
     * 判这一次调用**该不该被拦**（tools/pre-execute 里调）。
     *
     * ★ ① 工具连续失败（toolFail）：**只读工具排除**（白名单 READONLY_TOOL_NAMES）——
     *   与现有 shouldInterrupt 同一把尺子：读文件失败只说明「这次没找到」，
     *   没有把任何状态改坏，不该拦。
     * ★ ② 循环检测（loop）：**不受白名单限制** ——
     *   read 同一个不存在的文件 3 次、结果都一样，那就是真在原地打转，该拦。
     *
     * @param {any} execution 这次调用的执行对象。
     * @returns {{kind: 'toolFail'|'loop', reason: string, count: number}|null} 不该拦 → null。
     */
    const judgeInterruptCall = (execution) => {
        const sessionId = sessionIdOf(execution);
        if (sessionId === '') return null;
        const toolName = String(execution?.name ?? execution?.tool ?? '').trim();
        if (toolName === '') return null;
        const cfg = interruptConfigOf();
        const trackers = interruptTrackerOf(sessionId);
        if (!trackers) return null;
        const call = { toolName, args: argsOfExecution(execution) };
        if (cfg.toolFailEnabled && !READONLY_TOOL_NAME_SET.has(toolName)) {
            const verdict = trackers.fail.judge(call);
            if (verdict && verdict.kind === 'toolFail') return verdict;
        }
        if (cfg.loopEnabled) {
            const verdict = trackers.loop.judge(call);
            if (verdict && verdict.kind === 'loop') return verdict;
        }
        return null;
    };

    /**
     * 强制打断（toolFail / loop）被拦下 → 写一条**异常提醒**（用户看得见；纯提醒，不用清账）。
     *
     * ★ 为什么要补这个（2026-12-02，用户原话「强制打断是完全没有提示的，这是两个功能，不要搞混」）：
     *   三种强制打断里，textRepeat 早就在写异常提醒（见 noteTextRepeatAnomaly），
     *   但 toolFail / loop 只返回 `{kind:'deny', reason}` —— 那个 reason 是**给模型看**的，
     *   用户在界面上看不到自己被拦了 ⇒ 强制打断对用户是**静默**的。
     *   写进账本（type=anomaly）之后，它落在面板「异常提醒（纯提醒，不用处理）」那一组，
     *   前端的常驻状态条读得到（前端那张单负责渲染）。
     *
     * ★ ★★ **sessionId 在这一层拿得到**：`sessionIdOf(execution)` ——
     *   与「拦下之后清零计数」用的是**同一个**取法（rules.js 的 sessionIdFrom）。
     *   所以**不需要** onBreak 那条「拿 agent 再反查 sessionId」的路径
     *   （那一层只有 agent，没有 execution —— 两者不是一回事，别混）。
     *
     * ★ 写失败**绝不能连累拦截**：整段 try/catch，失败只 warn。
     *
     * @param {any} execution 这次被拦下的调用（用来取会话 id 与工具名）。
     * @param {{kind?: string, count?: number}} verdict 判定结果（字段可能缺）。
     * @returns {Promise<void>}
     */
    const noteInterruptAnomaly = async (execution, verdict) => {
        try {
            const kind = String(verdict?.kind ?? '');
            if (kind !== 'toolFail' && kind !== 'loop') return;
            const sid = sessionIdOf(execution);
            if (sid === '') {
                logger.warn?.(`[${name}] 强制打断已命中，但拿不到会话 id，没能记异常提醒（不影响拦截）`);
                return;
            }
            if (!debts || typeof debts.add !== 'function') {
                logger.warn?.(`[${name}] 欠账服务不可用，没能记异常提醒（不影响拦截）`);
                return;
            }
            const toolName = String(execution?.name ?? execution?.tool ?? '').trim();
            // ★ 载荷怎么写见 {@link buildToolFailInterruptRecord} / {@link buildLoopInterruptRecord}
            //   （纯函数；字段缺失也容错，不许抛错）。
            const record = kind === 'toolFail'
                ? buildToolFailInterruptRecord({ toolName, count: verdict?.count })
                : buildLoopInterruptRecord({ count: verdict?.count });
            const content = record.content;
            // ★ 同一会话里**一模一样**的那条不重复记（免得刷屏）——
            //   读清单失败时**照写不误**（读失败只是没法去重，不许因此丢掉这条提醒）。
            try {
                const existing = await debts.list(sid);
                const duplicated = (Array.isArray(existing) ? existing : []).some((one) => one
                    && String(one.check ?? '') === record.check
                    && String(one.content ?? '') === content
                    && String(one.status ?? 'open') !== 'done');
                if (duplicated) {
                    logger.info?.(`[${name}] 同一条强制打断提醒已经在账本里，不重复记（${record.check}）`);
                    return;
                }
            } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                logger.debug?.(`[${name}] 读账本去重失败（照写不误）：${error?.message ?? error}`);
            }
            const result = await debts.add({
                sessionId: sid,
                type: record.type,
                content: record.content,
                evidence: record.evidence,
                dueHint: record.dueHint,
                check: record.check,
                source: 'auto',
                anchor: null,
            });
            if (result?.ok === true) {
                logger.info?.(`[${name}] 已记一条异常提醒（${record.check}）：${content}`);
            } else {
                logger.warn?.(`[${name}] 异常提醒没记上（不影响拦截）：${result?.error ?? '未知原因'}`);
            }
            // ★★ task-175：**子代理**被打断 ⇒ 给主代理留一条待通知（下一轮 pre-step 念一句）。
            //   ★ 主代理自己被打断 ⇒ 这句一句都不记（那条是给用户看红条的，不是给模型看的）。
            //   ★ 写进账本与否**不影响**通知（打断这件事本身发生了）。
            noteInterruptToRoot(sid, { check: record.check, content });
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            logger.warn?.(`[${name}] 异常提醒写入失败（不影响拦截）：${error?.message ?? error}`);
        }
    };

    /**
     * 「强制打断」（toolFail / loop）命中 → **真停掉这一轮**（不只是拒一次调用）。
     *
     * ★ 为什么必须真停（2026-12-08 用户拍板「对外宣传是强制打断，就得真打断」）：
     *   以前命中后只 `return {kind:'deny', reason}` ⇒ 模型收到拒绝后**换个参数再试**
     *   ⇒ 「强制打断」实际是「每隔几次拒一次」，永远停不下来（而且拦完还清零计数
     *   ⇒ 变成「拦一次、重新起算」，连拦的节奏都没有了）。
     *
     * ★ 宿主契约（app.asar 里 `@deepseek-ai/dsh-agent/src/runtime-types.ts`）：
     *   `cancel(cause: AgentCancelCause, options?: CancelOptions): void`
     *   · AgentCancelCause = {kind:'user'} | {kind:'parent'} | {kind:'hook', reason} | {kind:'disposed'}
     *   · CancelOptions     = { keepInbox?: boolean }    ← **keepInbox 在第二个参数里**
     *   ★ 历史写法 `cancel({kind:'user', keepInbox:true})` 把 keepInbox 塞进了 **cause**
     *     ⇒ 宿主读不到（它只看 `options.keepInbox`）⇒ 收件箱照样被清空
     *     ⇒ 用户排队的话会被丢掉。这里用**两段式**。
     *   ★ 用 'hook' 而不是 'user'：'user' 的语义是「用户按了停止键」，
     *     我们是插件自己判的停 ⇒ 'hook' + reason 才说得清
     *     （宿主自己的 `dsh-deepseek-account` 就是这么用的：
     *      `agent.cancel({kind:'hook', reason:'deepseek-account/signed-out'}, {keepInbox:true})`）。
     *   ★ 客户端显示（`dsh-client-ui-chat/.../conversation-nodes/turn-error.ts`）：
     *     `case 'aborted'` 只有那一个特判（签出）才显示一行提示，
     *     其余（含 'hook'）**只显示「这一轮已停止」的摘要、不弹错误行** ⇒ 界面干净。
     *
     * ★ 为什么在 `tools/pre-execute` 里停（**不是** `agent/turn-stopping`）：
     *   `agent/turn-stopping` 是「这一轮**正要结束**」时才发的
     *   （宿主 `dsh-agent-loop/src/agent.ts`：
     *    `if (turnEnds && this.inbox.nextStep.length === 0) await this.dispatch.serial('agent/turn-stopping', {turn, signal})`）
     *   —— 那一刻**已经没有下一步**了；在那里 cancel 只能把「正常结束」改成「中止」，
     *   **拦不住正在原地打转的那一轮**（原地打转发生在 step 里，还没走到 turn 边界）。
     *   真要停的是「这一步」⇒ 就在这一步的闸里停。
     *   ★ 宿主对闸的要求（`tools/pre-execute` 事件说明）：
     *     「Async gates must observe `exec.signal`; the registry rechecks cancellation after they settle
     *     but never abandons their promise」⇒ 闸里 abort 掉这一轮后，宿主会在闸落定后
     *     复查取消状态 ⇒ **这一次工具调用的工具体不会被派发**（不会真的写文件 / 跑命令）。
     *
     * @param {any} execution 这次被拦下的调用（用来取 agent 与会话 id）。
     * @param {{kind?: string, count?: number}} verdict 判定结果（字段可能缺）。
     * @returns {boolean} 有没有真的停掉这一轮（false = 只拒了这一次调用）。
     */
    const stopTurnOnInterrupt = (execution, verdict) => {
        try {
            const sid = sessionIdOf(execution);
            // ★ 拿 agent 的两条路（先近后远）：
            //   ① `execution.agent` —— 宿主契约：`ToolExecutionInput.agent` 就是**驱动这一轮**的 agent；
            //   ② agents 服务按会话 id 取（`execution.agent` 拿不到时的兜底）。
            const agents = resolveAgentsService();
            const candidates = [
                execution?.agent,
                (agents && typeof agents.get === 'function') ? agents.get(sid) : null,
            ];
            const agent = candidates.find((one) => one && typeof one.cancel === 'function');
            if (!agent) {
                logger.warn?.(
                    `[${name}] 强制打断已命中，但拿不到可取消的 agent（execution.agent 与 agents 服务都没有），`
                    + '这一轮只被拒了这一次调用，没能停掉',
                );
                return false;
            }
            const kind = String(verdict?.kind ?? '') === 'loop' ? 'loop' : 'toolFail';
            // ★ 两段式：cause 与 options 分开（见上面的宿主契约注释）。
            agent.cancel(
                { kind: 'hook', reason: `goal-contract/forced-interrupt-${kind}` },
                { keepInbox: true },
            );
            logger.info?.(`[${name}] 强制打断（${kind}）已停掉这一轮（agent.cancel · hook · keepInbox=true）`);
            return true;
        } catch (error) {
     // degrade: ★ 停轮失败**绝不能连累拦截**：deny 照旧返回（闸不得有解不开的状态）。
            // ★ 停轮失败**绝不能连累拦截**：deny 照旧返回（闸不得有解不开的状态）。
            logger.warn?.(`[${name}] 强制打断停轮失败（不影响拦截）：${error?.message ?? error}`);
            return false;
        }
    };

    /**
     * 记一次「本会话写过的路径」（**只记路径，不留参数全文**）。
     *
     * @param {string} sessionId 会话 id。
     * @param {string} target 路径。
     */
    const rememberWrite = (sessionId, target) => {
        if (sessionId === '' || target === '') return;
        const list = sessionWrites.get(sessionId) ?? new Set();
        list.add(target);
        sessionWrites.set(sessionId, list);
    };

    /**
     * 把「这次工具调用」折成 `工具名:参数指纹` 记进**本轮**的集合。
     *
     * ★ 只记指纹不记原文：write/edit 取路径、pwsh 取命令前 300 字、其它取参数 JSON 前 300 字，
     *   再算 sha256 前 8 位。账本要给用户看，命令里可能带路径/密钥，指纹足够判「是不是同一次调用」。
     * ★ 2026-11-07 用户拍板「先采数据」：这一版**只采集不判断**。
     */
    /**
 * ★★★ t77：本轮动作的附加信息（会话 id → { lastTool, changed }）。
 *
 * 为什么需要：轮次判定（roundEvidenceFromActions）要读 `tool` 与 `changed`，
 * 但 rememberAction 以前只把「工具名:指纹」塞进 Set，这两个字段一个都没落账 ——
 * 「消费者要读、生产者不写」，证据于是永远为空（今天第三次遇到同类断线）。
 *
 * changed 的口径（**判不准就不写**，不许编）：
 *   · 本轮出现过 write / edit → true
 *   · 只出现过纯读工具        → false
 *   · 出现过未登记的工具      → 不写（保持 null）
 *
 * ★ 此处**故意不写**、也确实取不到的字段：
 *   ok / newFile / testReadingChanged —— 它们要**执行之后**才知道（成败、是否新建文件、
 *   测试读数是否变化），而 rememberAction 挂在 pre-execute 上（execution 只有 name/arguments）。
 *   要拿到需改成 post-execute 钩子，或让宿主把执行结果透传给 pre-execute。
 */
const sessionActionMeta = new Map();
/** 有副作用的工具：出现即判「本轮有改动」。 */
const MUTATING_TOOLS = new Set(['write', 'edit', 'notebook_edit']);
/** 纯读工具：只出现它们 → 本轮判「没有改动」。 */
const READ_ONLY_TOOLS = new Set(['read', 'glob', 'grep', 'list', 'web_search', 'web_fetch', 'read_image']);
const rememberAction = (sessionId, execution) => {
        if (sessionId === '') return;
        const tool = String(execution?.name ?? execution?.tool ?? '').trim();
        if (tool === '') return;
        const args = execution?.arguments ?? execution?.args ?? {};
        let seed = '';
        if (tool === 'write' || tool === 'edit') {
            seed = String(args?.file_path ?? args?.path ?? args?.target ?? '');
        } else if (tool === 'pwsh' || tool === 'shell' || tool === 'bash') {
            seed = String(args?.command ?? args?.script ?? '').slice(0, 300);
        } else {
            try { seed = JSON.stringify(args ?? {}).slice(0, 300); } catch {/* degrade: 读不到 ⇒ 这一格按兜底值继续（降级） */  seed = ''; }
        }
        const digest = createHash('sha256').update(tool + ':' + seed).digest('hex').slice(0, 8);
        const set = sessionActions.get(sessionId) ?? new Set();
        set.add(tool + ':' + digest);
        sessionActions.set(sessionId, set);
        // ★ t77：记下「最近一次工具名」与「本轮是否改动过」（口径见 sessionActionMeta 注释）。
        const meta = sessionActionMeta.get(sessionId) ?? { lastTool: '', changed: null };
        meta.lastTool = tool;
        if (MUTATING_TOOLS.has(tool)) {
            meta.changed = true;
        } else if (READ_ONLY_TOOLS.has(tool)) {
            if (meta.changed !== true) meta.changed = false;
        } else if (meta.changed !== true) {
            meta.changed = null;
        }
        sessionActionMeta.set(sessionId, meta);
    };

    /**
     * 把**本轮**的动作指纹写进账本（kind=action），然后清空重新收集。
     *
     * 为什么不放在 pre-execute 里写：那里是同步回调（挂载主链不许 await），
     * 而且一次调用一条会写爆账本。攒到「这一轮结束」写一条，量小且语义清晰。
     * 为什么按 turn 去重：一轮里 pre-step 可能被调多次，不能重复落。
     * 落盘失败绝不影响本轮（只 warn）—— 这是观察数据，不是工作流的一部分。
     */
    const landActions = async (sessionId, turn) => {
        const set = sessionActions.get(sessionId);
        if (!set || set.size === 0) return;
        if (actionLandedAt.get(sessionId) === turn) return;
        actionLandedAt.set(sessionId, turn);
        const tools = [...set].sort();
        sessionActions.delete(sessionId);
        const metaForLand = sessionActionMeta.get(sessionId) ?? null;
        sessionActionMeta.delete(sessionId);
        try {
            await ledger.append({
                goalId: sessionId,
                revision: await ledger.currentRevision(sessionId),
                at: Date.now(),
                kind: 'action',
                reason: `第 ${turn} 轮动了 ${tools.length} 种工具调用`,
                by: 'model',
                turn,
                tools,
                // ★ t77：轮次判定直接读这两个（以前一个都没写 → 证据永远为空）。
                ...(metaForLand?.lastTool ? { tool: metaForLand.lastTool } : {}),
                ...(typeof metaForLand?.changed === 'boolean' ? { changed: metaForLand.changed } : {}),
            });
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            logger.warn?.(`[${name}] 动作轨迹落盘失败（不影响本轮）：${error?.message ?? error}`);
        }
    };

    /**
     * 记一次「本会话失败的工具调用」（**只记工具名与时刻**，不留参数原文）。
     *
     * @param {string} sessionId 会话 id。
     * @param {string} tool 工具名。
     * @param {string} message 错误摘要（截断）。
     */
    const rememberFailure = (sessionId, tool, message) => {
        if (sessionId === '' || tool === '') return;
        const list = sessionFailures.get(sessionId) ?? [];
        list.push({ tool, at: Date.now(), message: String(message ?? '').slice(0, 200) });
        // 只留最近 20 条（防无限增长）。
        sessionFailures.set(sessionId, list.slice(-20));
    };

    /**
     * 记一次「本会话**成功**的工具调用」。
     *
     * ★ 用来判「失败之后又成功了」：同一个工具失败过、后来又成功调用过 →
     *   那次失败**不算欠账**（已经处理过了），别让它一直挂在「未处理」上。
     *
     * @param {string} sessionId 会话 id。
     * @param {string} tool 工具名。
     */
    const rememberSuccess = (sessionId, tool) => {
        if (sessionId === '' || tool === '') return;
        const list = sessionSuccesses.get(sessionId) ?? [];
        list.push({ tool, at: Date.now() });
        sessionSuccesses.set(sessionId, list.slice(-40));
    };

    /**
     * 记一条「工具调用事件」（**定位用的检索语料**：这个会话里发生过的调用与结果）。
     *
     * ★ 为什么自己记一份：宿主**没有**「按会话检索历史事件」的公开接口，
     *   而插件**本来就看得见**每一次工具调用与结果 —— 自己记一份，「定位」才有语料可搜。
     *   ★ **不存参数全文**：只存工具名、事件类型与一段摘要。
     *
     * @param {string} sessionId 会话 id。
     * @param {{type?: string, tool?: string, summary?: string, errorClass?: string, targets?: string[]}} event
     */
    const rememberEvent = (sessionId, event) => {
        if (sessionId === '' || !event || typeof event !== 'object') return;
        const list = sessionEvents.get(sessionId) ?? [];
        list.push({
            seq: list.length + 1,
            sessionId,
            at: Date.now(),
            type: String(event.type ?? ''),
            tool: String(event.tool ?? ''),
            summary: String(event.summary ?? '').slice(0, 200),
            errorClass: String(event.errorClass ?? ''),
            targets: (Array.isArray(event.targets) ? event.targets : [])
                .map((item) => String(item ?? '').trim())
                .filter((item) => item !== ''),
        });
        // 只留最近 200 条（防无限增长）。
        sessionEvents.set(sessionId, list.slice(-200));
    };

    /**
     * 这个会话里成功调用过的工具（给「失败后有成功就不再算欠账」用）。
     *
     * @param {string} sessionId 会话 id。
     * @returns {Array<{tool: string, at: number}>}
     */
    const successesOf = (sessionId) => sessionSuccesses.get(sessionId) ?? [];

    /**
     * 面板的欠账写回（**只写欠账，不动目标契约**）。
     *
     * @param {{sessionId: string, op: string}} action 动作（字段已由路由严查过）。
     * @returns {Promise<{ok: boolean, error?: string, debts?: any[], debtId?: string}>}
     */
    const applyDebtAction = async (action) => {
        const sessionId = String(action?.sessionId ?? '').trim();
        if (sessionId === '') return { ok: false, error: 'invalid-session-id' };
        if (action.op === 'add') {
            const result = await debts.add({
                sessionId,
                type: action.type,
                content: action.content,
                evidence: action.evidence,
                dueHint: action.dueHint ?? '',
                source: 'panel',
            });
            if (!result.ok) return { ok: false, error: result.error };
            return {
                ok: true,
                debtId: result.debtId,
                debts: await debts.list(sessionId),
            };
        }
        if (action.op === 'settle') {
            const result = await debts.settle({
                sessionId,
                id: action.id,
                action: action.how,
                // ★ 豁免（waive）要带上「为什么」（留痕用）。
                why: typeof action.why === 'string' ? action.why : '',
                source: 'panel',
            });
            if (!result.ok) return { ok: false, error: result.error };
            return {
                ok: true,
                debtId: action.id,
                debts: await debts.list(sessionId),
            };
        }
        return { ok: false, error: 'invalid-op' };
    };

    /**
     * 读**所有会话**的欠账（左侧栏那页用）。
     *
     * ★ 端口不支持枚举时（domain-table 形态）→ 用**本进程见过的会话**补一遍
     *   （降级，不抛错、不假装有全局视图）。
     *
     * @returns {Promise<Array<object>>} 每条带 sessionId。
     */
    const listAllDebts = async () => {
        const out = [];
        const seen = new Set();
        const push = (sessionId, debt) => {
            const key = `${sessionId}|${debt?.id ?? ''}`;
            if (seen.has(key)) return;
            seen.add(key);
            out.push({ sessionId, ...debt });
        };
        if (typeof ledger.allDebts === 'function') {
            for (const debt of await ledger.allDebts()) {
                push(String(debt?.sessionId ?? ''), debt);
            }
        }
        for (const sessionId of service.sessions.keys()) {
            for (const debt of await debts.list(String(sessionId))) {
                push(String(sessionId), debt);
            }
        }
        return out;
    };

    /**
     * 「定位」：按欠账的**分维度锚点**检索这个会话的事件（两阶段、确定性）。
     *
     * ★ ① 硬过滤（会话 + 时间窗 + 事件类型）→ ② 加权排序（工具名 > 目标特征 > 错误类别 > 文本）。
     * ★ **零模型调用**：同输入同输出（第一条带 `suggested` = 建议这条 + 确定性理由）。
     *
     * @param {{sessionId: string, debtId: string}} input
     * @returns {Promise<{ok: boolean, error?: string, candidates: Array<object>}>}
     */
    const locateDebt = async ({ sessionId, debtId }) => {
        const id = String(sessionId ?? '').trim();
        const target = String(debtId ?? '').trim();
        if (id === '' || target === '') return { ok: false, error: 'bad-request', candidates: [] };
        let list = [];
        try {
            list = await debts.list(id);
        } catch (error) {
            logger?.debug?.(`[${name}] 定位读取欠账失败: ${error?.message ?? error}`);
            return { ok: false, error: 'debts-unavailable', candidates: [] };
        }
        const debt = list.find((item) => String(item?.id ?? '') === target);
        if (!debt) return { ok: false, error: 'debt-not-found', candidates: [] };
        const anchor = normalizeAnchor(debt.anchor);
        const events = sessionEvents.get(id) ?? [];
        const ranked = rankAnchorMatches(anchor, events);
        return {
            ok: true,
            candidates: ranked.map((item) => ({
                seq: Number(item.event?.seq) || 0,
                at: Number(item.event?.at) || 0,
                // ★ 把会话 id 也带上（面板「跳转原文」要靠它打开那场会话）。
                sessionId: String(item.event?.sessionId ?? id),
                type: String(item.event?.type ?? ''),
                tool: String(item.event?.tool ?? ''),
                summary: String(item.event?.summary ?? ''),
                hits: item.hits,
                reason: item.reason,
                suggested: item.suggested === true,
            })),
        };
    };

    stage = 'warmup';
    try {
      // ★ t31（F1）：**null = 这个账本不可枚举**（domain-table 形态：域里的表只有 get/put，
      //   列不出所有键）⇒ 同步预热拿不到任何契约 ⇒ 跳过预热 + 一行 warn。
      //   ★ 守卫据此**保守**处理：判不出「有没有契约」⇒ 走闸，不当成「首次创建」放行。
      const snapshot = ledger.contractsSnapshotSync();
      if (snapshot === null) {
        logger.warn?.(
          `[${name}] 启动预热：账本不支持枚举（端口：${port.kind}）⇒ 同步预热跳过`
          + '（守卫按「判不出来」保守处理，不当成「没有契约」）',
        );
      } else {
        for (const [goalId, contract] of snapshot) contracts.set(goalId, contract);
        // ★ 预热只能拿到契约四段（账本的同步快照不吐修订号与时刻）。
        //   补一次**异步**刷新把 revision / at 填上（currentContractOf 要报这两个值）。
        //   这里**不许 await**（挂载主链里一 await，fiber 就 inactive）——
        //   刷新是「锦上添花」，晚一拍不影响守卫（守卫只看四段）。
        for (const goalId of snapshot.keys()) void refreshContract(goalId);
        service.warmupMode = 'sync';
        logger.info?.(
          `[${name}] 启动预热：已从账本载入 ${snapshot.size} 份目标契约（端口：${port.kind}，同步读）`,
        );
      }
    } catch (err) {
      // 预热失败**只 warn**：挂载继续，守卫退回「没有契约」的保守口径。
      writeApplyDiagnostic(diagnosticDir, { stage: 'warmup', error: err });
      logger.warn?.(
        `[${name}] 启动预热失败（守卫按「没有契约」处理，不影响挂载）: ${err?.message ?? err}`,
      );
    }

    // ② 工具注册走宿主的 tools 服务（可能晚于本插件就绪，所以用 ctx.inject 等它）。
    //    ★ 这一句 `ctx.inject` **必须留在同步段**（见上面的说明）。
    stage = 'tools';
    try {
      registerGoalTools(ctx, {
        ledger,
        logger,
        onContractChanged,
        // ★ 目标状态变了（完成 / 重新开工）→ 同步更新状态快照
        //   （服务暴露的 currentStatusOf 读它，面板也从状态路由拿它）。
        onStatusChanged: (goalId, status) => {
          if (goalId === '' || !status) return;
          statuses.set(goalId, {
            state: String(status.state ?? 'active'),
            at: Number.isFinite(Number(status.at)) ? Number(status.at) : null,
            reason: String(status.reason ?? ''),
            by: String(status.by ?? 'unknown'),
          });
        },
        // 「用户同意过」的系统证据：问句卡记录（守卫那边记，这里查）。
        approvalLookup,
        onApprovalMissing,
        // ★★★ t65：**真的把降级许可查询注入进来**。以前它有形参、却从来没被传 —— 于是
        //   `approved` 恒真，这道「降级必须人类许可」的闸一次都没拦过（用户 2026-11-09 的明令形同虚设）。
        //   语义与 `goal_milestone` 的 byUser 同一套口径：**本会话 10 分钟内用户本人真的发过话**。
        //   时间源复用 `userSpokeAt`（t64 起只有真实用户输入会写它，模型伪造不了）。
        downgradeApproved: async ({ goalId: targetGoalId, sessionId: targetSessionId, objective: reqObjective, targets: reqTargets } = {}) => {
          // ★ 两张表都是按**会话 id** 记的（谁问过 / 谁说过话）；工具层传下来的是 goalId。
          //   以前这里只拿 goalId 去查，永远查不到 → 「用户点头后放行」这条路一次都没通过。
          const target = String(targetSessionId ?? '').trim() || String(targetGoalId ?? '').trim();
          if (target === '') return false;
          // ★★★ t163（K14）：这里原来还有一段「点头许可刚被用过 → 直接放行」的前置分支。
          //   那张许可表现在**没有任何写入点**（写侧 t159 已删）⇒ 这段永远不成立，
          //   按 §16 删掉（留着就是让旧通道看起来还活着）。下面两条判据才是活路。
          // ★★ F-R1（2026-11-11 t3）：许可必须**由本次请求引起**，不是「用户 10 分钟内说过话」。
          //   ① ★★★ t163（K14）：原来的「点了面板许可 → 许可」那条**已随那条通道删除**
          //      （写侧 t159 删、读侧本单删）；现在只剩下面这一条活路。
          //   ② 用户是在**闸问过之后**才说话 → 他在回应闸 → 许可。
          //      只是**之前**说过话 → **不算**许可（那正是 F-R1 那个「许可恒真」的洞：
          //      模型恰恰只能在用户说话那一轮声明契约，于是这个许可几乎恒真）。
          // ★★ t5（F-T4）：这张「待点头」的卡有**寿命** —— 过期就不算许可了
          //   （以前它回合末也不清 → 用户几小时后的任何一句新话都算一次许可 =
          //    窗口从「10 分钟」变成「无限」）。过期后要重新问。
          // ★★★ t122：**只认「闸真的问过」那张卡** —— `pendingGoalChanges` 才是「卡已经弹给
          //   用户看」的记录；`downgradeAskedAt` 只是「闸被调用过」的时间戳（旧代码拿它兜底，
          //   于是**检查一下就等于问过** → 用户随口一句就被当成批准，t107 现场就是这么来的）。
          //   ⇒ 去掉那个兜底：没弹过卡（pending 为空）就是没问过。
          const pending = pendingGoalChanges.get(target) ?? null;
          const askedAt = Number(pending?.askedAt ?? 0);
          const askedAlive = askedAt > 0 && (Date.now() - askedAt) <= GOAL_CHANGE_ASK_TTL_MS;
          const approvedAt = Number(goalChangeApprovedAt.get(target) ?? 0);
          // ★★★ t122：**用户这条消息本身是否在要求这次改动**（逐字对上新旧值）。
          //   「用户 10 分钟内说过话」不再构成批准 —— 那正是 t107 的洞。
          const spoken = String(lastUserMessages.get(target) ?? '');
          const messageApproves = approvalRequestedByMessage({
            spoken,
            targets: Array.isArray(reqTargets) ? reqTargets : [],
          });
          const granted = isHumanApprovalGranted({
            spokeAt: Number(userSpokeAt.get(target) ?? 0),
            askedAt: askedAlive ? askedAt : 0,
            approvedAt,
            messageApproves,
          });
          // ★★ 没有许可时**把「问过」这一刻记下来**：降级检查本身就是在问用户
          //   （「这份契约里有里程碑自带 done:true，需要人类许可」）。
          //   以前只有目标变更闸的拒绝分支会记这张卡，走「目标没变」放行分支的调用
          //   从来没被记过 → 用户之后说「可以」也永远拿不到许可（这条路一次都没通过）。
          if (!granted && !askedAlive) {
            // ★ 面板要看得见这张「待点头」卡（否则用户没地方点头），
            //   卡上要带真实目标陈述 —— 目标由工具层随请求传下来。
            // ★★ t122：这张卡就是「弹卡问用户」本身 —— 用户没批准时，闸必须把卡推出去
            //   （而不是回一句「你去问用户」再让模型重试）。
            const prev = pendingGoalChanges.get(target) ?? null;
            const askedNow = Date.now();
            pendingGoalChanges.set(target, {
              tool: 'goal_lifecycle',
              objective: String(prev?.objective ?? reqObjective ?? ''),
              at: askedNow,
              spokeThisTurn: Number(userSpokeAt.get(target) ?? 0) > 0,
              askedAt: askedNow,
              targets: Array.isArray(reqTargets) ? reqTargets : [],
            });
            downgradeAskedAt.set(target, askedNow);
            if (typeof onApprovalMissing === 'function') {
              try {
                onApprovalMissing({
                  goalId: target,
                  at: askedNow,
                  reason: '改范围 / 验收 / WBS 需要用户批准（没有卡片答复，用户这句话也不是在要求这次改动）',
                  targets: Array.isArray(reqTargets) ? reqTargets : [],
                });
              } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                logger?.warn?.(`[dsh-goal-contract] 弹卡失败（不影响拒绝结果）: ${error?.message ?? error}`);
              }
            }
          }
          if (granted && approvedAt > 0) {
            // 批准**一次一用**：用掉即失效（否则它能飘到后面的调用上）。
            goalChangeApprovedAt.delete(target);
          }
          if (granted) {
            // ★★★ t125：**pending 一次性消费** —— 批准用掉就清掉，
            //   否则「这张卡被答复过」会一直挂在那里，给后面**另一次**改动当批准。
            pendingGoalChanges.delete(target);
            downgradeAskedAt.delete(target);
          }
          return granted;
        },
        // 原生目标联动（开关关着时**一个字节都不碰**）。
        nativeSync,
        // ★★★ 0.5.3（第二块）：**「完成确认」通道** —— 问宿主「用户点头了吗」。
        //   ★ 本体抽成模块级函数 {@link createConfirmCompletionChannel}（可单测；这里只接线）。
        confirmCompletion: createConfirmCompletionChannel({
            readPendingEntries: (id) => readPendingEntries(id),
            userSpokeAt,
            lastUserMessages,
            logger,
        }),
        // ★★ 用户最近一次发话的时刻（毫秒）。「用户当面确认」那条通道靠它把关：
        //   只有用户这一轮真的发过话，才允许 byUser 标记里程碑完成。
        // ★★ A5 接线（2026-11-09）：把「会话工作区」解析器**真的**交给 milestone。
        //   不传的话 resolveEvidenceCwd 只能靠 exec 上的字段，真机上会退回
        //   `.dsh/profiles/desktop` —— 证据里的相对路径必然「找不到模块」。
        //   ★ 它只是**优先项**：返回 '' 或不可用目录时，tools 那边自动忽略并继续兜底。
        sessionWorkspace: (exec) => sessionWorkspaceOf(exec, {
          // ★① Host 官方服务（每次现取；服务可能晚于本插件就绪，早期缓存会永远查不到）。
          hostDirectoryOf: (inner) => {
            const service = (typeof ctx?.get === 'function' ? ctx.get('workingDirectory') : null) ?? null;
            if (service === null || typeof service.get !== 'function') return '';
            const session = inner?.session ?? inner?.agent?.session ?? null;
            if (session === null || typeof session !== 'object') return '';
            return service.get(session);
          },
          // ★② Host 官方 SessionHeader.cwd（服务没注册时它还在会话本体上）。
          headerCwdOf: (inner) => {
            const session = inner?.session ?? inner?.agent?.session ?? null;
            const cwd = session?.header?.cwd;
            return typeof cwd === 'string' ? cwd : '';
          },
          rememberedOf: (inner) => {
            const sessionId = sessionIdOf(inner ?? {});
            return sessionId === '' ? '' : String(sessionRoots.get(sessionId) ?? '');
          },
        }),
        userSpokeAtLookup: (goalId) => Number(userSpokeAt.get(goalId) ?? 0),
        // ★★★ T125：**待答结算记录的写入器**（作废时落账用 —— 必须真的注入）。
        //   ★ 把一条待答问题移出待答清单只有一条路：**写一条结算记录**
        //     （`mergePendingSettles` 靠它才把那条标成「已作废」）。
        //   ★ 以前「作废」这一路**一条记录都不写** ⇒ 作废过的问题永远留在清单里
        //     （用户报障原话：「回答过/作废过的问题还留在提问卡里」）。
        //   ★ 写失败**绝不影响这一轮**（appendPendingSettleEvent 自己 catch 掉）。
        //   ★ 与 t69 同一个坑：中间层不转手 ⇒ 真机永远拿不到 ⇒ 这里必须真的注入。
        appendPendingSettle: (sessionId, callId, status, answer) => appendPendingSettleEvent(
            ctx,
            String(sessionId ?? ''),
            String(callId ?? ''),
            String(status ?? ''),
            answer === undefined ? null : answer,
            // ★ 结算落**插件状态目录**里的旁挂文件（与陪伴逻辑那条同一套）。
            { stateDir: diagnosticDir, logger },
        ),
        // ★★★ t133：**问句记录器**（必须真的注入）：goal_ask 挂出去的问题要留下**题面** ——
        //   批准凭据里的「问的是什么」要写用户真被问的那句话
        //   （以前只有官方 ask_user_question 留记录 ⇒ 走插件自己的 goal_ask 放行时，
        //   凭据里只剩占位字「未记录问题（原因：…）」，事后查不出他当时被问的是哪句）。
        //   ★ 取题面**复用官方卡那套口径**（questionCardTextOf / questionCardEvidenceTextOf）——
        //     goal_ask 的问题形状与官方卡一样（{id, question, detail?, options?}）⇒ 一份口径。
        //   ★ 与 t69 同一个坑：中间层不转手 ⇒ 真机永远拿不到 ⇒ 这里必须真的注入。
        recordGoalAskQuestion: (goalId, input) => {
            const question = questionCardTextOf({ args: input });
            if (question === null) return;
            const evidence = questionCardEvidenceTextOf({ args: input }) ?? question;
            recordQuestionCard(goalId, question, evidence, GOAL_ASK_TOOL_NAME);
        },
        // ★★★ t148：**这里原来注入一份「目标路由闸的会话态」给旧 `goal_route`** ——
        //   旧工具按 §16 下线后，工具层已经没有调用方（`pendingRoute` / `settled` 两个方法
        //   一个字都不再被读），注入本身成了死接线 ⇒ 删掉（连名字一起删）。
        //   ★ 路由闸自己的 `pendingRoutes` / `settledRoutes` **仍在 index.js 内部使用**
        //     （arm / settle / 审计），这一步只摘掉「给工具层的那份转手」。
        // ★★ 验收员（里程碑二审，2026-11-06）。
        //
        //   为什么必须有：`goal_milestone` 的硬证据只证明「命令跑通了」，
        //   证明不了「跑通的命令证明了这条结论」。实测过这个洞：
        //   拿「查某个字段存在」的命令去标「行为正确」的里程碑，退出码确实是 0。
        //
        //   ★ 它跟软漂移二审**共用同一套模型配置**（provider/model/timeoutMs），
        //     但**人格与口径不同**：验收员是「拿不准就说不够」，有牙齿（说不够就退回补证）。
        //   ★ 配置关掉二审（critic.enabled=false）时，验收员也不跑 —— 那就退化成「只验退出码」，
        //     返回里会如实写「未评审」，不假装验过。
        reviewEvidence: async ({ milestone, evidence, exitCode, output, contract, sessionId = '', submittedEvidence = '', reviewHistory = [] } = {}) => {
          if (criticState?.enabled === false) {
            // ★ 2026-11-23 甲方案（用户拍板）：**关掉二审 = 只用代码核对**，不是「未评审」。
            //   返回 verdict='disabled' 让 tools.js 分开处理：
            //   纯机器可核的证据（命令 / 文件 / 记录）直接过；带语义断言的退回换证据。
            //   ★ 不再返回 degraded —— degraded 会触发「记未评审欠账 + 里程碑不算完成」，
            //     那正是用户抱怨「关掉也没省事」的那一半。
            return {
              verdict: 'disabled',
              reason: '审法设为「只用代码核对」：这次没有调用任何模型',
            };
          }
          // ★ 取 llm 必须走 serviceOf：Cordis 的注入式服务**不能直接 `ctx.llm` 访问**，
          //   那样会抛 `cannot get property "llm" without inject`。
          //   2026-11-06 真机踩过（同文件里 runCritic 早就是正确写法，我没照着抄）。
          const llm = serviceOf(ctx, 'llm');
          // ★★ 2026-11-07：**这里不许再出现 await** —— 挂载主链守卫（rules.test.mjs）
          //   用文本扫描把整段「warmup → done」都算作挂载链，任何 await 都会被判
          //   「fiber 会 inactive」。所以「验收员失效要留痕」这件事挪到
          //   `tools.js` 的 acceptMilestone 里做（那里不在挂载链上）。
          return reviewMilestoneEvidence({
            milestone,
            evidence,
            exitCode,
            output,
            contract,
            llm,
            config: criticState,
            logger,
            // ★★ t35：会话 id 透传给验收员（opencode-go 缺它就报 MissingSessionID）。
            sessionId,
            // ★★★ t36：冻结判据评审要看的「提交的证据原文」与「前几轮评审记录」也透传下去（默认空，老调用方不受影响）。
            submittedEvidence,
            reviewHistory,
          });
        },
        onToolsRegistered: (count) => {
          service.toolsRegistered = count > 0;
          if (count <= 0) {
            logger.warn?.(`[${name}] 目标工具一个都没注册上（宿主没有 ctx.tools.register）`);
          }
        },
      });
    } catch (err) {
      writeApplyDiagnostic(diagnosticDir, { stage: 'tools', error: err });
      service.toolsRegistered = false;
      logger.warn?.(`[${name}] 目标工具注册失败: ${err?.message ?? err}`);
    }

    // ── 漂移守卫 ────────────────────────────────────────────────────────────
    //
    // 用 **`ctx.tools.guard`** 而不是 `tools/pre-execute`：
    //   - guard 是**单调**的：任何一条守卫拒绝就不会被别的监听器翻回来 —— 宪法要的就是这个；
    //   - `tools/pre-execute` 是可扩展的 waterfall（任何监听器都能放行），不适合当硬边界；
    //   - 守卫回调是**同步**的：返回字符串 = 拒绝这次调用，返回 undefined = 放行。
    // ★ 两道闸：
    //   ① **无契约硬闸**（`no-contract`）：当前会话没有目标契约时，「改东西」的动作
    //      （写文件 / 跑命令 / 派活 / 装卸插件 / 改宿主状态）一律 hard 拒绝 ——
    //      先声明目标（goal）再动手。**只读动作永远放行**。
    //      开关：组合层给 `requireContract: false` 就关掉这道闸（默认开启）。
    //   ② **漂移规则**（allow / deny）：有契约时按契约判越界。
    // ★★ 目标变更闸的**可变持有者**：guard 回调注册在上面、闸函数定义在下面，
    //   两者之间隔着几百行。直接引用 const 会踩 TDZ（guard 若在 apply 完成前被调用），
    //   而 TDZ 一旦被 catch 兜住，就会把**所有工具**都拒掉。
    //   所以：先放一个 null，闸定义好之后再挂上去；没挂上 = 不改变既有行为。
    let goalChangeGateRef = null;
    // ★★★ t139：这次进来的是**哪个入口**（`guard` / `pre-execute`）—— 闸靠它跟另一个入口
    //   「一次调用只评估一次」的交接。★ 必须声明在**这一层**：闸本体定义在更内层的块里，
    //   guard 那侧的调用点看不见内层变量（真机报错：goalGateEntryRole is not defined）。
    let goalGateEntryRole = GOAL_GATE_ROLE_GUARD;
    // ★★ t5：那条「点头许可」通道的**读侧**回调（可变引用）。
    //   为什么不用直接写函数名：它跟闸定义在**更内层的块**里，
    //   外层根本看不见那个名字（直接写会 ReferenceError —— 面板那条通道整个是死的）。
    //   ★★★ t159（F14，§16）：写侧（面板那个批准按钮 → 记一条许可）已连通道一起删除，
    //   本注释也不再写它的名字；放行只走「用户在对话里发话」。
    let readPendingGoalChangeRef = null;
    let goalGateDebugRef = null;
    stage = 'guard';
    try {
      ctx?.inject?.(['tools'], (tctx) => {
        // 整个注入回调体都包 try/catch：注入回调一旦抛穿，会把宿主那一整个 fiber
        // 拖垮（真机实测就是这个症状：fiberPhase=failed，工具没进工具表）。
        // 这里失败只写诊断 + 一行 warn，绝不把异常抛穿注入回调。
        try {
          if (typeof tctx?.tools?.guard !== 'function') {
            service.guardInstalled = false;
            writeApplyDiagnostic(diagnosticDir, { stage: 'guard', error: new Error('宿主没有提供 ctx.tools.guard') });
            logger.warn?.(`[${name}] 宿主没有提供 ctx.tools.guard，漂移守卫未挂上（工具照常可用）`);
            return;
          }
          let unregister;
          try {
            // ★★ 2026-11-27：guard 本体拆成 `guardImpl`，外面再包一层 try/catch（见注册处）。
            //   为什么必须包：`ctx.tools.guard` 是**全局、同步**的，每个工具调用都要先过它。
            //   回调里任何一处抛异常（actionFromExecution / goalIdOf / recordQuestionCard /
            //   service.sessions.set ……这些都**没有**包 try/catch）都会直接冒到宿主，
            //   宿主的表现是 **Error: tool call aborted before dispatch** —— 而且是**所有工具**
            //   一起中止，等于整个会话动不了；又因为抛在写决策记录之前，
            //   guard-decisions.jsonl 里一条都不留，事后几乎无从追。
            //   这与 pre-execute 那边已经写下的口径必须一致：**闸自己出错按放行，绝不锁死模型**。
            if (!gcOff('guard', diagnosticDir)) unregister = tctx.tools.guard((execution) => {
              try {
                return guardImpl(execution);
              } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
                logger.warn?.(`[${name}] 守卫自身抛错（按放行处理，绝不让它锁死会话）: ${error?.message ?? error}`);
                try {
                  writeApplyDiagnostic(diagnosticDir, { stage: 'guard-run', error });
                } catch {/* degrade: 诊断写失败不影响放行 */ }
                return null;
              }
            });
            // ★ 原守卫本体：用 **function 声明**而不是 const 箭头函数 —— 函数声明会提升，
            //   所以上面的注册可以先引用它；这样 `unregister = tctx.tools.guard(...)`
            //   这一行仍然留在原位置（源码级守卫按它定位后续判定逻辑）。
            function guardImpl(execution) {
              const toolName = String(execution?.name ?? execution?.tool ?? '');
              // ★★ 连续失败拦截（失败计数器接线）：同一个工具连续失败到阈值 → 先拦一下。
              //   ★ 位置铁律：只在**现有危险拦截之后、放行之前**判（下面两个放行点各调一次）——
              //     越界 / 无契约 / 目标变更那几道闸的拒绝文案更具体，不许被这条抢走或顶掉。
              //   ★ 只读工具由 shouldInterrupt 恒 false（白名单）→ 排查动作永不被拦。
              //   ★ 拒绝之后**清零**：只靠「成功」清零的话，被拦的工具永远等不到那次成功
              //     （拦下来就没执行 → 不可能成功）→ 那等于把这个工具永久废掉。
              //     清零后它是「每 6 次失败提醒一次」的节流，不是死锁。
              const failInterruptDenial = () => {
                  try {
                      const key = toolName.trim();
                      // ★★★ t32：**按会话隔离** —— 用现成的 sessionIdOf(execution)（与其它闸同一取法）；
                      //   不会退化成全班共用一份计数（t25 跨会话误拦）。
                      // ★★★ t35（口径与实现对齐，纯注释）：**接线层取不到会话 id 的调用不计数、直接放行（fail-open，不误伤）** ——
                      //   tools/result 钩子计数前就有 `if (sessionId === '' || tool === '') return;` 早退
                      //   （sessionIdOf 对「没有 agent / session.id 空 / 只有空白 / id 为 null」都返回 ''）
                      //   ⇒ 这里的 failSessionId 为 '' 时计数器里根本没有该会话桶 ⇒ shouldInterrupt=false ⇒ 放行。
                      //   兜底桶 {@link FAIL_COUNTER_FALLBACK_SESSION} 只在**零件层直接调用 createFailCounter** 时有用
                      //   （lane-fail-counter 的用例覆盖那一层），在接线层不可达。
                      const failSessionId = sessionIdOf(execution);
                      if (key === '' || !failCounter.shouldInterrupt(failSessionId, key)) return null;
                      const denial = formatFailInterruptDenial(key, failCounter.current(failSessionId, key));
                      failCounter.reset(failSessionId, key);
                      return denial;
                  } catch (error) {
     // degrade: 计数器自己坏了不许把工具全拒掉（fail-open：闸坏 ≠ 动作危险）。
                      // 计数器自己坏了不许把工具全拒掉（fail-open：闸坏 ≠ 动作危险）。
                      logger.debug?.(`[${name}] 失败计数器判定出错（放行）: ${error?.message ?? error}`);
                      return null;
                  }
              };
              // ★★ 目标变更硬闸挂**这里**，不挂 `tools/pre-execute`。
              //   依据就是本文件第 1996 行自己写的注释：guard 是**单调**的（谁拒了就是拒了），
              //   而 `tools/pre-execute` 是可被别的监听器翻回来的 waterfall，**不适合当硬边界**。
              //   2026-11-06 真机实测：放 pre-execute 的版本**一次都没拦到**，而且闸跑没跑过
              //   完全看不出来（连 pending 都没记）—— 这就是把硬边界放错位置的下场。
              try {
                // ★ 用**可变引用**而不是直接调用 `goalChangeGate`：后者在本函数体里
                //   **后面**才用 const 定义。guard 回调可能在 apply 还没跑完时就被调用，
                //   直接访问会踩 TDZ；一旦踩到，下面的 catch 会把**所有工具**都拒掉
                //   （2026-11-06 就这么把 13 个测试打红了）。没就绪 = 不改变既有行为。
                const gateFn = goalChangeGateRef;
                if (typeof gateFn === 'function') {
                  // ★★★ t139：先置位「这次是 guard 入口」，再调闸（闸靠它跟另一个入口交接）。
                  goalGateEntryRole = GOAL_GATE_ROLE_GUARD;
                  const goalDecision = gateFn(execution);
                  if (goalDecision && goalDecision.kind === 'deny') {
                    return String(goalDecision.reason ?? '目标变更被拦下');
                  }
                }
              } catch (error) {
     // degrade: 闸**已就绪**却抛错 → fail-closed（宁可拒绝，也不放行一次目标变更）。
                // 闸**已就绪**却抛错 → fail-closed（宁可拒绝，也不放行一次目标变更）。
                // 闸没就绪时不进这里（上面已跳过）。
                if (goalChangeGateRef) {
                  return `目标变更闸自身出错，按拒绝处理：${error?.message ?? error}`;
                }
              }
              const goalId = goalIdOf(execution);
              // 记住这个会话（**每个会话各记各的**）：状态路由靠它回答
              // 「这个会话我认识吗」——不再靠一个全局的「当前会话」去猜
              // （那个字段会被别的会话覆盖，导致跨会话串数据）。
              if (goalId !== '') {
                service.currentSessionId = goalId;
                service.sessions.set(goalId, Date.now());
              }
              // 轮次计数：**只记**（二审闸的快照里要看「这个会话跑到第几轮」）。
              // ★ 2026-12-04：节流下线后它**不再决定送不送审**（闸只记不拦）。
              sessionRounds.set(goalId, (sessionRounds.get(goalId) ?? 0) + 1);
              // ★ 问句卡检测：模型弹了提问卡 → 记一条「卡弹过 + 问题原文 + 时刻」。
              //   **只记录，不改判定**（问句卡本来就是放行的协调类工具），
              //   也**不拦**任何东西 —— 它只是给「用户同意过」提供系统证据。
              if (toolName === QUESTION_CARD_TOOL_NAME) {
                const question = questionCardTextOf(execution);
                if (question !== null) {
                    // ★ task-9：同时存**完整原文**（闸核对「卡里写清了要作废什么」要用）。
                    recordQuestionCard(goalId, question, questionCardEvidenceTextOf(execution) ?? question);
                }
              }
              if (GOAL_TOOL_NAMES.includes(toolName)) {
                // 自己的工具不拦（goal 就是在写契约）；顺手把契约快照刷新一下
                void refreshContract(goalId);
                return undefined;
              }
              const action = actionFromExecution(execution);
              const contract = contracts.get(goalId) ?? null;
              if (!contract || contractIsEmpty(contract)) {
                // 快照冷 → 顺手异步补一次：下一次调用就能守了。
                void refreshContract(goalId);
                // ① 无契约硬闸：会改东西的动作 → 先声明目标再动手；只读动作照常放行。
                if (requireContract) {
                  // ★ 这个调用方**能不能拿到** goal？拿不到就不能要求他先声明
                  //   （真机实测缺陷 B：成员的工具白名单剥掉了 goal_* → 死锁）。
                  const canDeclare = canDeclareGoalTools(tctx?.tools, execution);
                  const gate = evaluateNoContract({ action, canDeclare });
                  if (gate.verdict === 'hard') {
                    logger.warn?.(`[${name}] 无契约硬闸拦下 ${action.tool || '工具调用'}：${gate.rule}`);
                    return formatNoContractDenial(action);
                  }
                  if (gate.rule === RULE_NO_CONTRACT_DEGRADED || gate.rule === RULE_COORDINATION_ALLOWED) {
                    // 降级放行**必须留痕**：否则「闸时灵时不灵」又是查无实据。
                    logger.warn?.(
                      `[${name}] 硬闸降级放行 ${action.tool || '工具调用'}：${gate.rule} — ${gate.detail}`,
                    );
                    // ★ 落成可读判定记录（JSONL）：真机证据表明「只在 logger 里 warn 一行」
                    //   等于查无实据 —— 放行也是一次判定，判定就该留痕。
                    writeGuardDecision(diagnosticDir, {
                      goalId,
                      tool: action.tool || toolName,
                      decision: gate.rule === RULE_NO_CONTRACT_DEGRADED
                        ? DECISION_DEGRADED_ALLOWED
                        : DECISION_COORDINATION_ALLOWED,
                      rule: gate.rule,
                      kind: action.kind,
                      path: action.path,
                      reason: gate.detail,
                    }, { logger });
                  }
                }
                // ★★ 连续失败拦截（放行点①：无契约这条路径）——
                //   ★ 必须在上面那道「无契约硬闸」判完之后才判：硬闸的拒绝更具体，不许被它顶掉。
                const failDenyNoContract = failInterruptDenial();
                if (failDenyNoContract) return failDenyNoContract;
                return undefined;
              }
              // ② 有契约 → 按 allow / deny 判越界。
              const verdict = evaluateAction({ contract, action });
              if (verdict.verdict === 'hard') {
                // ★ 日志里带上「本次用的根」与它的可信度 ——
                //   真机被拦时一眼能看出这是「根取错了」还是「真越界」：
                //   根不可信 = 宿主给的 cwd 是 DSH profile 目录，不是会话工作区
                //   （此时相对条目只能按路径后缀兜底匹配）。
                logger.warn?.(`[${name}] 漂移守卫拦下 ${action.tool || '工具调用'}：${verdict.rule}`
                    + `（本次用的根：${action.cwd || '（空）'}`
                    + `${action.rootTrusted === true ? '，可信' : '，不可信 / 退化根 —— 那不是会话工作区'}）`);
                return formatDenial(verdict, action, contract);
              }
              // ★ 留痕：这次放行是**靠「路径后缀」兜底**命中的 ——
              //   根不可信时相对 allow 条目只说明「目标路径的尾部碰巧像这条条目」，
              //   把握不大。这种放行以前一声不吭，现在每次都记一条。
              const allowHit = allowMatchMode({ contract, action });
              if (allowHit.matched && allowHit.mode === MATCH_MODE_SUFFIX) {
                writeGuardDecision(diagnosticDir, {
                  goalId,
                  tool: action.tool || toolName,
                  decision: DECISION_SUFFIX_MATCH_ALLOWED,
                  rule: RULE_ALLOW_SUFFIX_MATCH,
                  kind: action.kind,
                  path: action.path,
                  matchMode: MATCH_MODE_SUFFIX,
                  pattern: allowHit.pattern,
                  root: action.cwd,
                  rootTrusted: action.rootTrusted === true,
                  reason: '本次用的根不可信，目标路径靠「路径后缀」兜底命中允许范围'
                    + `（条目：${allowHit.pattern}；本次用的根：${action.cwd || '（取不到）'}）`
                    + '—— 把握不大，建议在契约里写绝对路径。',
                }, { logger });
              }
              if (verdict.verdict === 'soft') {
                const signal = {
                  rule: verdict.rule,
                  detail: verdict.detail,
                  goalId,
                  tool: action.tool,
                  at: Date.now(),
                };
                service.softSignals.push(signal);
                logger.warn?.(`[${name}] 漂移软信号（不拦截，留给 LLM 二审）：${verdict.detail}`);
                // 交给模型做一次独立二审（只记录、不拦截；失败一律降级为 none）
                // ★★ t35：带上当前会话 id（严格校验的 provider 需要它）。
                void runCritic(signal, contract, sessionIdOf(execution));
              }
              // ★★ 连续失败拦截（放行点②：有契约这条路径）——
              //   ★ 必须在上面那道「漂移规则硬闸」判完之后才判：越界的拒绝更具体，不许被它顶掉。
              const failDenyContract = failInterruptDenial();
              if (failDenyContract) return failDenyContract;
              return undefined;
            }
            service.guardInstalled = true;
          } catch (err) {
            service.guardInstalled = false;
            writeApplyDiagnostic(diagnosticDir, { stage: 'guard', error: err });
            logger.warn?.(`[${name}] 漂移守卫注册失败: ${err?.message ?? err}`);
            return;
          }
          if (typeof unregister === 'function' && typeof tctx?.effect === 'function') {
            tctx.effect(() => () => {
              try { unregister(); } catch {/* degrade: 注销失败不影响卸载 */ }
            }, 'dsh-goal-contract: drift guard');
          }
        } catch (err) {
          service.guardInstalled = false;
          writeApplyDiagnostic(diagnosticDir, { stage: 'guard', error: err });
          logger.warn?.(`[${name}] 漂移守卫挂载失败（工具照常可用）: ${err?.message ?? err}`);
        }
      });
    } catch (err) {
      // ctx.inject 本身抛（最典型：apply 已经过了同步段 → fiber inactive）
      service.guardInstalled = false;
      writeApplyDiagnostic(diagnosticDir, { stage: 'guard', error: err });
      logger.warn?.(`[${name}] 漂移守卫挂载失败（工具照常可用）: ${err?.message ?? err}`);
    }

    // ── 只读状态路由（给「目标」选项卡用） ──────────────────────────────────
    //
    // 面板要看当前会话的契约与台账，就有一条从浏览器回到宿主的只读通道。
    // 路由只回**宿主认识的那个会话**的数据（判定见上面的 isKnownSession：
    // 宿主真实会话表 + 账本 + 本进程内存表三选一），
    // 拿别的 id 来查一律 403 —— 不存在越权读别的会话目标这回事。
    //
    // ★ 注册**等 webServer 就绪**（registerStateRoute 内部走 ctx.inject(['webServer'], …)）：
    //   插件挂载那一刻 webServer 常常还没起来 —— 早期版本在这里同步取 webServer，
    //   取不到就放弃 → 路由从未注册 → 面板取状态拿到 404。
    //   现在返回 true 的含义是「已排上注册」，真正挂上与否由 webServer 的就绪时机决定。
    stage = 'state-route';
    const routeScheduled = registerStateRoute(ctx, {
      ledger,
      isKnownSession,
      logger,
      // 人话附注（老记录的人话）在插件状态目录里，与账本同目录。
      stateDir: diagnosticDir,
      // ★★ t5：待答问题的答案写回（面板点「提交」→ 用 steer 送回模型）。
      //   ★ registerStateRoute 会把它转发给 createStateRouteHandler（不转发 = 点了没反应）。
      answerGoalQuestion,
      // 二审的**已解析**状态：面板顶部那张卡片从它取值。
      // ★ 给**函数**（不是快照）：面板改了模型名/轮数后要立刻生效。
      critic: () => ({ ...criticState }),
      // ★★ task-174：首次引导「该不该弹」（载荷里的 `onboarding` 键）。
      //   判据（**两个条件都满足**才是 true）：
      //   ① `onboarding.json` 不存在 / `seen` 不为 true（还没给用户看过）；
      //   ② 抽取模型那一路**从没被用户单独配过**（critic-config.json 里没有 routeExtract 字段）。
      //   ★ 读不到 / 写不进去 ⇒ 一律按「不弹」处理（不抛错），并记一条 warn 日志。
      // ★★ task-175：**读失败**与「文件不存在」现在分得开了（`readFailed` 标志）⇒
      //   读失败时 `shouldShow` 必须是 false（以前读失败与「没看过」分不开 ⇒ 异常时反而一直弹）。
      onboardingState: () => {
        const state = readOnboardingStateDetailed(diagnosticDir, { logger });
        const routeExtractConfigured = criticRouteExtractConfigured(diagnosticDir);
        return {
            seen: state.seen === true,
            seenAt: state.seenAt,
            shouldShow: shouldShowOnboarding({
                seen: state.seen === true,
                routeExtractConfigured,
                readFailed: state.readFailed === true,
            }),
        };
      },
      // ★★ task-174：二审「最近一次为什么没评审」（载荷里的 `criticUnreviewed` 键）。
      //   ★ 只读已有的原因（不重跑二审、不多调一次模型）。
      criticUnreviewed: () => ({ ...criticUnreviewedState }),
      // ★ 面板写二审配置（模型名 / 轮数）：先落盘、再改内存。
      updateCriticConfig,
      // ★ 轮次控制（「设置」子页签里的那张卡片）：读当前值 + 写回。
      //   与二审同一套口径（先落盘、再改内存、落盘失败按没改处理）。
      stuck: () => ({ ...stuckState }),
      updateStuckConfig,
      // ★ 模型清单（面板的二审模型下拉的数据源）：惰性解析 ctx.llm。
      //   读不到 → 路由回 200 + 空清单 + error=llm-unavailable（面板据此禁用输入）。
      modelCatalog: readModelCatalog,
      // ★ 会话来源信息（主代理 / 子代理 / 归属）：面板据此分层显示台账。
      describeSession,
      listRelatedSessions,
      // 原生目标的当前状态（只读；顺带做反向不一致检测）。
      nativeGoalState: (sessionId, objective) => nativeSync.readState({ agentId: sessionId, objective }),
      // ★ 目标变更闸的读侧（2026-11-06 用户口径「是闸来问你，而不是你来问我」）：
      //   goalChangePending = 面板读「有没有在等我点头的变更」。
      //   ★★★ t159（F14）：点头写侧那条通道已按 §16 删除（没有发送方），这里只剩读侧。
      //   ★ 用箭头函数包一层是必须的：这个函数在本函数体里**后面**才定义，
      //     直接写值会踩 TDZ；写成闭包只在真正调用时取值，安全。
      // ★★ t5：这里必须走**可变引用**（readPendingGoalChangeRef）——
      //   闸与这个函数定义在**更内层的块**里，外层根本看不见那个名字
      //   （面板那条通道整个是死的：面板永远看不到待点头的卡）。
      goalChangePending: (sessionId) => (
        typeof readPendingGoalChangeRef === 'function' ? readPendingGoalChangeRef(sessionId) : null
      ),
      // ★ 闸的诊断读数（真机上判断「自动续轮算不算用户发话」靠它）。
      //   ★ 同样走**可变引用**（它也定义在更内层的块里）。
      goalGateDebug: (sessionId) => (
        typeof goalGateDebugRef === 'function' ? goalGateDebugRef(sessionId) : null
      ),
      // ★★ 待答问题清单（**只读**）：状态路由载荷里的 `pendingCount` / `pending` 两个键。
      //   数据源 = 投影句柄里的 `state.pending`（readPendingEntries 读不到就是空数组）。
      //   ★ 包一层是必须的：这一环是**只读旁路**，抛出来不许把整条状态路由打穿。
      listPendingQuestions: (sessionId) => {
        try {
          return readPendingEntries(sessionId);
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空数组（降级）
          logger?.debug?.('[' + name + '] 读待答问题清单失败（按空处理）: ' + (error?.message ?? error));
          return [];
        }
      },
      // ★ 会话级开关的存储（写入路由 + payload 的 nativeSync 都用它）。
      syncStore: nativeSyncStore,
      // ★★★ 把「真正建 / 改原生目标」的函数接进写路由：
      //   开关**打开**时，写路由会拿**这个会话账本里的 objective** 去调它 ——
      //   原生目标横幅当场出现（用户真机反馈：「我点了同步目标，它就直接显示已同步，
      //   它不会挂一个 DSH 原生的目标横幅出来」—— 以前这里只写了开关，没人建目标）。
      //   开关**关闭**时写路由**不碰**它（关同步不删除、不暂停已有原生目标）。
      syncNativeGoal: (arg) => nativeSync.sync(arg),
      // ★ 欠账写回（面板勾掉一条 / 新增一条）：**只写欠账**，不碰目标契约。
      applyDebtAction,
      // ★ 读所有会话的欠账（左侧栏那页用）。
      listAllDebts,
      locateDebt,
      // 反向不一致要**留痕**（不许静默）。
      onNativeMismatch: (info) => {
        writeNativeDecision({
          goalId: info?.goalId ?? '',
          tool: 'native-sync',
          decision: DECISION_NATIVE_GOAL_MISMATCH,
          reason: `原生目标与看板契约的 objective 不一致（原生：${info?.native ?? ''} / 看板：${info?.board ?? ''}）`,
        });
      },
      // ★★★ t31：检测模式热切换之后 → **走既有投影事件**通知面板（不再轮询）。
      //   ★ 只发布、不判定：模式已经由 applySentinelMode 改好了，这里只是把「状态真变了」说出去。
      //   ★ 发布失败只 debug（模式切换本身已经成功，不该因为通知不到而回滚）。
      //   ★★ **这里不许写 `await`**：本回调位于 apply 的**挂载主链**上，
      //     主链里一出现 await，fiber 就会 inactive，后面的 `ctx.inject` / `ctx.effect` 全部作废
      //     （真机事故：热重载后四个目标工具与硬闸全都不在）。源码级守卫盯着这一条。
      //     所以用 `void` + `.catch` 发出去 —— fire-and-forget，不阻塞挂载。
      onSentinelModeChanged: (sessionId, mode) => {
        logger.info?.(`[${name}] 检测模式已被用户切到 ${mode}（会话 ${sessionId}）`);
        void Promise.resolve()
          .then(() => publishGoalContractState(sessionId))
          .catch((error) => {
            logger.debug?.(`[${name}] 检测模式变更事件发布失败（不影响切换）: ${error?.message ?? error}`);
          });
      },
    });

    stage = 'done';

    // 宿主没有 `on()`（最小 stub）→ 三个信号里有两个挂不上：**如实说**，不谎报。
    const canListen = typeof ctx?.on === 'function';
    if (!canListen) {
        logger.warn?.(
            '[dsh-goal-contract] 宿主没有提供 ctx.on，归档硬拦与开工注入挂不上'
            + '（欠账仍可记、仍会拦住 goal_lifecycle（action:"complete"））',
        );
    } else {
        // ── ★★ t79：异步钩子入口的**异常隔离** ─────────────────────────────
        //
        // ★ 为什么要有：钩子抛错 ⇒ 宿主拿到 **rejected promise** ⇒ 宿主日志里出现
        //   本插件的未捕获异常堆栈（把宿主的日志搅乱），严重的还会中止这一轮。
        //   钩子体里虽然每段都写了 try/catch，但「每段都写」不等于「不可能漏」——
        //   `await next()`（宿主那一段）就**不在**任何 try 里。
        // ★ 口径：**异常只落盘**（走 apply-error.log 那条通道）+ 一行 warn，
        //   然后按「fail-open」返回兜底值（放行 / 原值），**绝不外抛到宿主**。
        // ★★ t88（F1）：**兜底放行也要留痕** —— 「闸因为自己出错而放行」是一次判定，
        //   事后必须查得到（老规矩：放行也是一次判定，判定就该留痕）。
        //   ⇒ 除了 apply-error.log，还要往 guard-decisions.jsonl 追加一条
        //     （decision='hook-error-fail-open' + stage + 原因）。
        // ★ 明确不做：绝不新增进程级的「未捕获异常 / 未处理 Promise 拒绝」这类
        //   **全局**兜底监听器 —— 那是「别人的异常也由我们吞掉」的写法，会把宿主自己的问题藏起来。
        const isolateAsyncHook = (stage, handler, fallbackOf) => async (...args) => {
            try {
                return await handler(...args);
            } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
                logger.warn?.(
                    `[${name}] ${stage} 钩子异常（已落盘，按放行处理，绝不外抛到宿主）: ${error?.message ?? error}`,
                );
                try {
                    writeApplyDiagnostic(diagnosticDir, { stage, error });
                } catch {
     // degrade: 诊断写失败也不影响放行。
                    // 诊断写失败也不影响放行。
                }
                // ★★ t88（F1）：这次「因自己出错而放行」要进**判定台账**（查得到）。
                try {
                    writeGuardDecision(diagnosticDir, {
                        goalId: '',
                        tool: '',
                        decision: DECISION_HOOK_ERROR_FAIL_OPEN,
                        rule: DECISION_HOOK_ERROR_FAIL_OPEN,
                        kind: 'hook-error',
                        stage,
                        reason: `钩子自己出错 ⇒ 按放行处理（不影响宿主，也不外抛）: ${error?.message ?? error}`,
                    }, { logger });
                } catch {
     // degrade: 台账写不进去也不影响放行（已经 warn 过了）。
                    // 台账写不进去也不影响放行（已经 warn 过了）。
                }
                try {
                    return fallbackOf(...args);
                } catch {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
                    return undefined;
                }
            }
        };

        // ── 信号②：原生归档硬拦（workspace/session-activity） ─────────────────
        //
        // ★ 宿主说明：「归档前问一遍：这个会话还有什么在跑；返回非空则拒绝归档且不写入」。
        //   所以这里返回**非空数组** = 直接拒绝归档。
        // ★ 只在**确实有未清欠账**时返回非空；没有欠账 → 放行（不添乱）。
        // ★ 返回前**先往账本写一条 archive-blocked 记录**（含时间、条数、会话），
        //   让用户在面板上能看到「刚才归档被拦了」。
        try {
            ctx.on('workspace/session-activity', isolateAsyncHook('workspace/session-activity', async (request, next) => {
                const rest = typeof next === 'function' ? await next() : [];
                const sessionId = String(request?.sessionId ?? '').trim();
                if (sessionId === '') return rest;
                try {
                    const pending = openDebts(await debts.list(sessionId));
                    if (pending.length === 0) return rest;
                    const at = Date.now();
                    await ledger.append({
                        goalId: sessionId,
                        revision: await ledger.currentRevision(sessionId),
                        at,
                        kind: 'archive-blocked',
                        reason: `归档被拦：这个会话还有 ${pending.length} 条欠账没清（已阻止写入归档）`,
                        by: 'model',
                        debt: {
                            id: `archive-${at.toString(36)}`,
                            type: '',
                            content: `归档被拦（${pending.length} 条欠账没清）`,
                            evidence: `会话 ${sessionId}`,
                            status: 'open',
                            source: 'archive-blocked',
                            count: pending.length,
                            // ★ 那几条欠账的 id + 中文说明（面板上要列出来，
                            //   让用户知道该清哪几条，而不是只看到一句「被拦了」）。
                            items: pending.map((debt) => ({
                                id: String(debt.id ?? ''),
                                label: describeDebt(debt),
                            })),
                        },
                    });
                    logger.warn?.(
                        `[${name}] 归档被拦：会话 ${sessionId} 还有 ${pending.length} 条未清欠账`,
                    );
                    return [{
                        kind: 'goal-guard-debts',
                        items: pending.map((debt) => ({
                            id: String(debt.id ?? ''),
                            label: describeDebt(debt),
                        })),
                    }];
                } catch (error) {
     // degrade: 判定失败**不许**把归档也拖垮（降级：放行 + 一行 warn）。
                    // 判定失败**不许**把归档也拖垮（降级：放行 + 一行 warn）。
                    logger.warn?.(
                        `[${name}] 欠账判定失败（归档按放行处理）: ${error?.message ?? error}`,
                    );
                    return rest;
                }
            }, () => []));
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            logger.warn?.(`[${name}] 归档硬拦挂不上: ${error?.message ?? error}`);
        }

        // ── 开工前注入（agent/pre-step） ─────────────────────────────────────
        //
        // ★ 机制照抄 dsh-intake-gate 的断言闸（同一个工作区里跑着的同类实现）：
        //   `agent/pre-step` 的 decision 带 `messages`；把简报**追加**进去，
        //   模型这一轮就能看见「还欠着什么」。
        // ★ **fail-open**：形状不认识 / 抛错 → 原样返回 decision（绝不拦这一步）。
        // ★ ★ 去重按「**未清欠账集合的指纹**」：指纹变了才重新注入
        //   （会话中途新记的欠账，下一次 pre-step 就能进上下文）。
        //   ★ 「这一步没有欠账」**不消耗额度** —— 否则会话开头没欠账的话，
        //   后面记的欠账永远进不了上下文（一次性额度被白白吃掉）。
        try {
            ctx.on('agent/pre-step', isolateAsyncHook('agent/pre-step', async (payload, next) => {
                // ★ next() 只调用一次（调用两次 = 宿主这一步跑两遍）。
                // ★ 用 let：首句引导要往 decision.messages 里追加一条（下面会重新赋值）。
                let decision = typeof next === 'function' ? await next() : undefined;
                // ★★★ t31：新检测器 —— ① 用户消息进来（开回合 / 记用户话）；② 本模型步的注入权清零。
                //   ★ 放在 `next()` **之后**、会话 id 判断**之前**：
                //     喂给检测器的是**宿主原始事件**（它自己会取会话 id），
                //     与老逻辑的 `sessionId === ''` 早退无关 —— 那一条是老爷子的降级口径，
                //     不该连带把新检测器饿死。
                //   ★ fail-open：检测器出错只 debug，绝不影响这一轮（更不影响老逻辑）。
                try {
                    const runtimeForStep = getSentinelRuntime();
                    if (runtimeForStep !== null) {
                        // ★★ 把 `next()` 的 decision **并进 payload** 再喂给检测器。
                        //   为什么必须这么做：宿主的 `agent/pre-step` **payload 本身不带 messages**
                        //   —— 这一轮的用户消息在 `await next()` 返回的 `decision.messages` 里。
                        //   检测器读的是 `payload.decision.messages`（见 src/activity.js 的 userMessagesOf），
                        //   不并进来它永远看不到用户说的话 ⇒ 一条提醒都判不出来（实测就是这个症状）。
                        //   ★ 不直接改 `payload`（那是宿主的对象）：造一份**浅拷贝**传出去。
                        const payloadForSentinel = {
                            ...(payload && typeof payload === 'object' ? payload : {}),
                            decision,
                            messages: (decision && Array.isArray(decision.messages))
                                ? decision.messages
                                : (payload?.messages ?? []),
                        };
                        // ★★ t84（F3）：这一句**可能补记上一轮**（用户把模型打断了，
                        //   宿主没发 turn-stopping ⇒ 那一轮没进审计/消息状态）。
                        //   补记判出来的提醒**在这一轮就注入**（别等下一轮 ——
                        //   用户打断模型的那一刻，最该被提醒的就是模型一声不吭的那一轮）。
                        const backfilled = runtimeForStep.onUserMessage(payloadForSentinel);
                        const backfillText = String(backfilled?.text ?? '').trim();
                        if (backfilled?.injected === true && backfillText !== '') {
                            // ★★ t41：kind 一起记（审计要分「未处理消息」与「空转」两类）。
                            sentinelNoticePending.set(String(backfilled.sessionId ?? ''), {
                                text: backfillText,
                                kind: String(backfilled?.kind ?? ''),
                            });
                            logger.info?.(`[${name}] 新检测器补记了被用户打断的那一轮（提醒这一轮就注入）`);
                        }
                    }
                    const sidForStep = sessionIdOf(payload);
                    if (sidForStep !== '') sentinelStepInjection.delete(sidForStep);
                } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    logger.debug?.(`[${name}] 新检测器采集用户消息失败（不影响这一轮）: ${error?.message ?? error}`);
                }
                try {
                    const sessionId = sessionIdOf(payload);
                    if (sessionId === '') return decision;
                    // ★ 轮次控制（契约第⑩条）要知道「现在是第几轮」——而 `tools/result` 事件
                    //   本身不带 turn，所以只能在这里（pre-step）记一份。
                    //   工具失败回调读这个值来给失败打轮次戳。
                    //
                    //   ★★ 2026-11-06 修（P1 的一半：真机上轮次显示成 -1）：
                    //   以前只认 `payload.turn`。真机观察到的证据是面板上写着「轮次 -1」——
                    //   说明这个字段在某些路径下根本不存在（undefined），于是 currentTurns
                    //   从来没被写过，工具失败时只能兜底成 -1。
                    //   -1 会让「同一指纹连续几轮没进展」的判定退化（-1 == -1 恒等成同一轮），
                    //   要么永不触发、要么同一轮里重复触发。
                    //
                    //   现在改成**自增计数器兜底**：优先用宿主给的 turn；拿不到就按
                    //   「这是本会话第几次 pre-step」计数 —— pre-step 每轮调用一次，
                    //   这个计数在语义上就是轮次，且**一定拿得到**。
                    try {
                        const rawTurn = Number(payload?.turn);
                        const counted = (turnCounters.get(sessionId) ?? 0) + 1;
                        turnCounters.set(sessionId, counted);
                        currentTurns.set(sessionId, Number.isFinite(rawTurn) ? rawTurn : counted);
            // ★ 用 currentTurns 里刚算好的那个值，不要用 rawTurn ——
            //   诊断证明 rawTurn 在这个位置还是 undefined（账本里 turn 字段一直空着）。
            await landActions(sessionId, currentTurns.get(sessionId) ?? 0);
                    } catch {
     // degrade: 记不到就按 -1 处理，不影响主流程
                        // 记不到就按 -1 处理，不影响主流程
                    }
                    if (!decision || typeof decision !== 'object' || !Array.isArray(decision.messages)) {
                        return decision;
                    }
                    // ★★ t41（t19 审查 F1）：**按类开关本轮只读一次**，后面每个注入点都用它。
                    //   ★ 以前是「谁想起谁读一遍」（closing-list 读一次、状态行又读一次），
                    //     其余注入点干脆没读 ⇒ 开关关不掉它们（t19 抓到的正是这个）。
                    //   ★ 读失败 / 文件不在 ⇒ 按 v5 处置表的默认值（全是 true），不会误关。
                    const injectionToggles = readInjectionToggles(diagnosticDir);
                    // ★★ t41：**注入上下文**（给那些模块级注入函数用）。
                    //   为什么要单独造一个：模块级函数（injectShortfallReminder / handlePendingCompanion…）
                    //   拿不到 pre-step 的局部变量 ⇒ 把「这一轮注入要用的四样东西」打包递进去。
                    //   ★ 里面只有四样：状态目录 / 会话 id / 轮次 / 开关表 —— 没有别的。
                    const injectionContext = {
                        stateDir: diagnosticDir,
                        sessionId,
                        turn: currentTurns.get(sessionId) ?? 0,
                        toggles: injectionToggles,
                    };
                    // ── ★★ v5（0.5.0）/ P2-2：按线索召回（**事件触发**，不是每轮提醒）────
                    //
                    // ★ 这里触发三个事件（施工总纲 §3.3）：
                    //   ① 里程碑状态变化（当前里程碑换了）；
                    //   ③ 用户消息里提到关键词（**这一轮就注入** —— 正是模型听得见的时刻）；
                    //   ④ 到点（cue.at 到期；**默认关**）。
                    // ★ ② 改到匹配文件 与 ⑤ 收尾在 tools/pre-execute 里触发（那里才知道路径）。
                    // ★ **没有线索命中 = 零注入**（一条都不插）。
                    // ★ fail-open：召回出错只 warn，绝不连累这一轮。
                    try {
                        const recallTurn = currentTurns.get(sessionId) ?? 0;
                        // ① 里程碑状态变化。
                        const milestoneId = await currentMilestoneIdOf(sessionId);
                        if (milestoneId !== '' && lastRecallMilestone.get(sessionId) !== milestoneId) {
                            lastRecallMilestone.set(sessionId, milestoneId);
                            await runNoteRecall({
                                sessionId,
                                event: { milestone: milestoneId },
                                turn: recallTurn,
                            });
                        } else if (milestoneId === '') {
                            lastRecallMilestone.set(sessionId, '');
                        }
                        // ③ 用户提到关键词。
                        const recallUserText = decision.messages
                            .map((message) => messageTextOf(message))
                            .filter((text) => String(text ?? '').trim() !== '')
                        if (recallUserText !== '') {
                            await runNoteRecall({
                                sessionId,
                                event: { text: recallUserText },
                                turn: recallTurn,
                            });
                        }
                        // ④ 到点（**默认关**：开关在召回设置文件里，不开就不查）。
                        if (readRecallSettings().due.enabled) {
                            await runNoteRecall({
                                sessionId,
                                event: { kind: 'at' },
                                turn: recallTurn,
                            });
                        }
                        // ★ 注入：把登记好的召回文案插进这一轮（**读完即清** ⇒ 不变成每轮提醒）。
                        const pendingRecalls = pendingRecallLines.get(sessionId) ?? [];
                        if (pendingRecalls.length > 0) {
                            pendingRecallLines.delete(sessionId);
                            // ★★ t41：走**统一注入出口**（开关 + 审计一处收口）。
                            //   多条召回文案合成**一条**注入（多条消息会被算成多次注入）。
                            const recallInjected = injectWithAudit(decision, {
                                stateDir: diagnosticDir,
                                sessionId,
                                turn: currentTurns.get(sessionId) ?? 0,
                                toggles: injectionToggles,
                                className: 'recall',
                                text: pendingRecalls.join('\n'),
                                reason: `线索命中 ${pendingRecalls.length} 段召回`,
                            });
                            decision = recallInjected.decision;
                            if (recallInjected.injected) {
                                logger?.info?.(`[dsh-goal-contract] 已注入 ${pendingRecalls.length} 段召回文案`);
                            }
                        }
                    } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                        logger?.warn?.(`[dsh-goal-contract] 召回触发失败（不影响这一轮）: ${error?.message ?? error}`);
                    }
                    // ── ★★ 文本重复纠偏文案（2026-12-08 用户拍板「要真打断」）──────
                    //
                    // ★ 上一轮被文本重复命中 ⇒ 那一轮**真的停了**（不再用 steer 叫醒驱动）
                    //   ⇒ 这一轮开头把「为什么被停」告诉模型：它不知道就会照旧重复，等于没修。
                    // ★ **读完即清**：同一条文案只注入一次（pre-step 每个模型步都跑一次，
                    //   不清就会每步都塞一遍 → 刷屏）。
                    // ★ 拿不到 / 抛错都不许连累本轮（外层 try/catch 兜着，按不注入处理）。
                    const repeatNote = pendingTextRepeatNotes.get(sessionId) ?? '';
                    if (repeatNote !== '') {
                        pendingTextRepeatNotes.delete(sessionId);
                        // ★★ t41：走统一注入出口（开关 + 审计一处收口）。
                        const repeatInjected = injectWithAudit(decision, {
                            stateDir: diagnosticDir,
                            sessionId,
                            turn: currentTurns.get(sessionId) ?? 0,
                            toggles: injectionToggles,
                            className: 'repeat-correction',
                            text: repeatNote,
                            reason: '上一轮文本重复被截断（事件触发）',
                        });
                        decision = repeatInjected.decision;
                        if (repeatInjected.injected) {
                            logger.info?.(`[${name}] 文本重复纠偏文案已注入（上一轮被截断，这一轮知道原因）`);
                        }
                    }
                    // ── ★★ 文本重复**软提醒**（2026-12-08 用户口径「提前 5 次提醒」）────
                    //
                    // ★ 软提醒**不截断、不停轮**：它只是让模型知道「再重复下去就要被截断」。
                    // ★ 为什么也走 pre-step 而不是 steer：
                    //   宿主 steer = send(input,'next-step',true) + wakeDriver
                    //   ⇒ **主动把驱动叫醒、再开一步** ⇒ 软提醒会变成「提醒即叫醒」（用户明确不许）。
                    //   pre-step 注入只是把一句话放进**下一个模型步**的上下文 —— 驱动本来就在跑，
                    //   零唤醒、零额外一步。
                    // ★ **读完即清**：同一条提醒只注入一次（pre-step 每个模型步都跑一次，
                    //   不清就会每步都塞一遍 → 刷屏）。
                    const softWarningNote = pendingTextRepeatWarnings.get(sessionId) ?? '';
                    if (softWarningNote !== '') {
                        pendingTextRepeatWarnings.delete(sessionId);
                        // ★★ t41：走统一注入出口。**这一条才是真正的 `repeat-soft`**
                        //   （以前 sentinel 也借用这个类名 ⇒ 审计里分不清是谁在说话）。
                        const softInjected = injectWithAudit(decision, {
                            stateDir: diagnosticDir,
                            sessionId,
                            turn: currentTurns.get(sessionId) ?? 0,
                            toggles: injectionToggles,
                            className: 'repeat-soft',
                            text: softWarningNote,
                            reason: '重复但未达纠偏阈值（事件触发）',
                        });
                        decision = softInjected.decision;
                        if (softInjected.injected) {
                            logger.info?.(`[${name}] 文本重复软提醒已注入（模型知道「再重复就要被截断」）`);
                        }
                    }
                    // ★★ 承诺自动取证（契约第⑥条，2026-11-06）：**宿主**扫模型自己说过的话，
                    //    命中承诺句式就替它记账 —— 不靠模型主动调 note。
                    //
                    //    放在这里（算 pending **之前**）而不是下一轮：这一轮生成的 brief
                    //    就能带上刚抓到的承诺，同一轮可见，不用等一圈。
                    //
                    //    ★ 失败只 warn：抓不到承诺是缺陷，但**不许因此让整个 pre-step 崩掉**
                    //      （那会把模型这一轮直接打断，代价比漏抓大得多）。
                    // ★★ t24：这三个判据在 try **之外**也要读得到
                    //   （兜底结算挪到了 try 之后 —— 见下面那段 settlePendingRoute 调用）。
                    let humanTurn = false;
                    let routeMark = '';
                    let routeTurnId = '';
                    try {
                        // ★ 承诺取证**已挪到 turn-stopping**（见那里的 assistantBuffers）：
                        //   pre-step 的 messages 类型是 UserMessage[]，天生只有用户消息，
                        //   在这里扫模型输出是扫一个永远空的数组（2026-11-06 cordis_inspect 查证）。
                        //   这里只保留一件仍然成立的事：重建「用户发过话」。
                        // ★★ t41（t19 审查 F4 / AC4）：原来的 `lastMessage`（最后一条消息）在这段里
                        //   **再没人用**（判定早已改成 isHumanUserMessages / sourceKind）⇒ 死常量，删掉。
                        // ★ 2026-11-10 修 P0-5（真机取证：session-554eb0b7 的 goal-gate 两次都是 spokeAt=0）：
                        //   原来只看最后一条是不是 user。但重启/续接后的那一轮，messages 可能是空数组、
                        //   或最后一条是系统注入的续接通知 —— 于是「用户明明发了话」被判 false，
                        //   userSpokeAt 永远是 0，改目标永远被拦。改成：本轮上下文里出现过任何 user 就算。
                        //   ★ 判定沿用 rules.js 已落地的 isHumanUserMessage，**不在这里另造一套猜测**。
                        // ★★ t23（M8）：**先排掉宿主自己注入的消息**（续跑 `<goal_round>` / 恢复 / 系统提示），
                        //   再看这一轮到底有没有 user 消息。注入消息的 role 也是 user，不排掉就会：
                        //   ① 把自动轮当成「用户发话」→ 每轮 arm 对账闸（模型在自动轮里没机会对账）；
                        //   ② 结算出一条「用户发过话但没对账」的尾巴欠账，越滚越多。
                        //   ★ 判定复用 rules.js 已落地的 isHarnessInjectedMessage（三层并列，源码里写清了依据），
                        //     **不在这里另造第二套猜测**。真人打字不会以尖括号标签开头，也不会带 source.kind=system。
                        // ★★ 目标路由闸：这一轮是**人类回合**吗？
                        //   判据复用 rules.js 已落地的 isHumanUserMessage / isHarnessInjectedMessage
                        //   （**不另造一套**）：真人发话且最后一条不是宿主注入 → 人类回合；
                        //   自动续轮（宿主在上下文末尾注入 <goal_round>）→ 不是人类回合。
                        //   ★ 这一段**必须紧挨着下面那段来源判断**（源码守卫会检查：
                        //     「userSpokeAt 的写入点前必须有来源判断」——插在中间会把
                        //     sourceKind 挤出窗口，那条守卫就是被这次改动顶坏的）。
                        humanTurn = isHumanTurnMessages(decision.messages);
                        routeMark = userTurnMark(decision.messages);
                        // ★★ t22：**这一轮的身份**（宿主注入消息的身份）——
                        //   同一轮里它不变（模型可能正在处理这条路由）→ 绝不结算这条路由；
                        //   换了 = 真的进了新一轮 → 上一轮确实没处理 → 才兜底结算。
                        // ★★★ 2026-11-12：身份改用**宿主的轮次号**（`payload.turn`）。
                        //   以前是从「最后一条宿主注入消息」算的 → 真机上每个模型步都重新注入一条
                        //   （新 id）→ 同一轮里身份每个模型步都变 → 待处理路由在模型还没来得及
                        //   处理时就被结算掉 → **那句话无处可去**（当时还叠加「闸拦着、出口又失效」的死锁）。
                        //   ★ t168/N11：旧注释在此点了已删除的出口工具名，已去掉（§16）。
                        routeTurnId = routeTurnIdentityOf(decision.messages, payload?.turn);
                        lastTurnIdentities.set(sessionId, routeTurnId);
                        // ★★ t24：兜底结算**挪到本轮判定之后**（见下面的 settlePendingRoute 调用）。
                        //   为什么挪：以前结算在「arm 新路由」**之前** → 用户连说两句不同的话时，
                        //   旧路由先被这里结算掉 → considerRouteGate 的「arm 覆盖」分支永远走不到
                        //   （等于改了个没人验证的东西）。挪到之后，由覆盖分支负责「旧路由先结算留痕，
                        //   再 arm 新的」，理由也更准（被新话顶掉，而不是笼统的「用户又发新话了」）。
                        // ★ 先给这一轮的消息分个来源类别：**全是宿主注入** → 自动轮；否则只要有 user 消息就是真人轮。
                        const sourceKind = decision.messages.length > 0
                            && decision.messages.every((message) => isHarnessInjectedMessage(message) === true)
                            ? 'injected'
                            : 'user';
                        const isUserTurn = sourceKind === 'user' && hasUserMessage(decision.messages);
                        if (isUserTurn) {
                            // ★★ F-R1（2026-11-11 t3）：**只在本轮还没记过时才写** ——
                            //   记的必须是「用户消息**到达**的那一刻」，不是「现在」。
                            //   以前每个模型步都把它刷成 now → 降级闸那套「10 分钟内说过话」
                            //   **几乎恒真**（模型恰恰只能在用户说话那一轮声明契约）→
                            //   无证据的 done:true 也能落地。
                            //   ★ 真正的到达时刻由 agent/inbox/claimed 那个监听写（更准）；
                            //     这里只是兜底（那个事件没来时）。
                            if (!userSpokeAt.has(sessionId)) userSpokeAt.set(sessionId, Date.now());
                            // ★★ 2026-11-14：同一次判定里顺手记住「用户这一轮说了什么」——
                            //   面板「待你拍板」卡片要用它回显用户原话（见 LAST_USER_TEXT 的注释）。
                            //   ★ 写在这里而不是别处，是因为**这里是全仓唯一「确认过是人类回合」的地方**：
                            //     `isUserTurn` 已经要求 sourceKind 为 user（模型伪造不了），
                            //     再叠 `isHumanUserMessage` 排掉宿主注入的合成消息（↻继续、goal 提示之类）——
                            //     否则卡片上会显示「（系统）继续」这种不是用户说的话。
                            //   ★ 取**最后一条**人类消息：一轮里用户可能连发几句，卡片要显示最后那句（最接近他当下的意思）。
                            //   ★ 失败只 warn，绝不影响 pre-step 主流程（这里是旁路记账，不是判定）。
                            try {
                                const spoken = [...decision.messages]
                                    .reverse()
                                    .find((one) => isHumanUserMessage(one) === true);
                                const said = spoken ? messageTextOf(spoken).trim() : '';
                                if (said !== '') lastUserText.set(sessionId, said.slice(0, LAST_USER_TEXT_MAX));
                                // ★★ task-126：同一处再存**全文** —— 规则层抓承诺要的是用户原话，
                                //   200 字摘要会把它截掉（用户那句承诺常在消息后半段）。
                                //   同一个判定块、同一处写入点 ⇒ 模型伪造不了「用户说过的话」。
                                if (said !== '') lastUserFullText.set(sessionId, said.slice(0, LAST_USER_FULL_TEXT_MAX));
                            } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                                logger?.warn?.(`[${name}] 记「用户本轮原话」失败（不影响判定）: ${error?.message ?? error}`);
                            }
                            // ★★ M1 安全降级：先把这一轮的消息结构采样落盘（每轮最多一条，失败静默），
                            //   以后要做「人 vs 宿主注入」的正确判定，直接看 ackgate-samples.jsonl。
                            await writeAckGateSample(sessionId, decision.messages);
                            // ★★ 2026-11-09 修 M1 真机死锁（14:29 亲测：ask 成功、下一步 pwsh 仍被拦）：
                            //   原来这里是「上下文里有 user 消息就 ackGateArm(Date.now())」，而 **每个模型步都跑
                            //   一次 pre-step**、上下文里的 user 消息又一直还在 → armedAt 每步往前推，
                            //   判定 acked >= armedAt 永远不成立，对账完也放行不了写操作。
                            //   现在：只有**用户真的发新话**才 arm —— 用消息自身的稳定标识去重。
                            //   ★ 真机可用字段（`decision.messages` 元素即 UserMessage）：`role`（"user"）、
                            //     少量版本用 `author`；时间/身份类字段命名不一，所以 userTurnMark 按
                            //     `id` → `messageId` → `createdAt` → `at` → `time` 逐个试，
                            //     **都没有就退回「user 消息条数」**（同一回合稳定，用户再发话才变）。
                            const mark = userTurnMark(decision.messages);
                            if (mark !== '' && userTurnMarks.get(sessionId) !== mark) {
                                userTurnMarks.set(sessionId, mark);
                                // ★ arm 写账本（抗重启）；同一标识不再重复 arm。
                                //   ★★ 第二道兜底（与字段无关）：**上一轮还没对账就不推进 armedAt** ——
                                //   即使「人 / 宿主」判定又出偏差，armedAt 也只停在第一次，
                                //   不会每轮往后推（真机死锁的直接成因就是它一直往前推）。
                                const gateState = ackGateState.get(sessionId) ?? null;
                                const pendingArm = gateState !== null
                                    && Number(gateState.armedAt ?? 0) > 0
                                    && Number(gateState.ackedAt ?? 0) < Number(gateState.armedAt ?? 0)
                                    && ackGateBlockedThisTurn(gateState) !== true;
                                if (pendingArm !== true) void ackGateArm(sessionId, Date.now());
                                // ★★ t84：**用户真的发新话** → 生成一张目标卡（fire-and-forget）。
                                //   ★ 失败只 warn：卡片失败不许打断这一轮（它只是给人看的辅助信息）。
                                const spoken = extractUserText(decision.messages);
                                lastUserMessages.set(sessionId, spoken);
                                // ★★ R3：把这一轮的**回合标识**也记下来（轮末触发要用同一个标识，
                                //   否则它认不出「这是同一句话」→ 会再 arm 一次）。
                                lastUserMarks.set(sessionId, routeMark);
                                // ★★ 目标路由闸：**这里必须 await**（以前是 void / fire-and-forget）。
                                //   原因：路由闸要赶在模型**动手之前**知道「这句话挂不挂得上现有验收条」。
                                //   fire-and-forget 的话，模型往往已经调完工具了闸才生成 —— 那等于没有闸。
                                //   ★ 抽取有硬超时（card.timeoutMs），最坏情况就是这一轮慢一点，不会挂死。
                                const outcome = await refreshGoalCard({
                                    sessionId,
                                    trigger: 'pre-step',
                                    userMessage: spoken,
                                    mark: routeMark,
                                });
                                // ★★ R1：闸的触发**不看卡片有没有生成成功** ——
                                //   判定只看「这句话挂不挂得上任何验收条」。
                                //   「验收条为空 / 无契约 / 无 llm / 原话没接地」四条早退路径下，
                                //   闸照样该亮（最该拦的时候闸不能不亮）。
                                await considerRouteGate({
                                    sessionId,
                                    statement: spoken,
                                    mark: routeMark,
                                    outcome,
                                    turnIdentity: routeTurnId,
                                });
                            }
                        }
                    } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                        logger.warn?.(`[${name}] 承诺自动取证失败（本轮继续）：${error?.message ?? error}`);
                    }
                    // ── ★★ 首句引导：没有契约时，**第一句话**就说清「建目标对你有好处」────
                    //
                    // ★ 病根（真机数据）：934 个会话里只有 112 个有契约（12%）。
                    //   不是模型不愿意建 —— 是**从来没人告诉它该建**：它只有在想改目标时
                    //   才会被拦，而它一开始不动目标，插件就没有任何理由提示它。
                    //   于是会话跑完一天，账本上还是一条目标都没有。
                    //
                    // ★ 触发条件（三个都要满足，缺一不注入）：
                    //   ① 这一轮是**人类回合**（真人发了话）—— 判据**复用** isHumanTurnMessages，
                    //      **不另造一套**；自动续轮不是「第一句话」，不注入。
                    //   ② 这个会话**还没有契约**（读账本；「空契约」用 contractIsEmpty 判）。
                    //   ③ 这个会话**还没提醒过**（firstGuideSessions）—— 每个会话只说一次。
                    //
                    // ★ 注入方式：**复用既有的 pre-step 注入通道**（decision.messages 末尾追加
                    //   一条 source.kind='system' 的消息），**不另造一套机制**。
                    //   ★ 为什么不并进既有简报文本：那条通道有「指纹去重 + 空返回」契约，
                    //     并进去会被它的指纹挡住（首句引导会随机丢失）；单独一条更稳，
                    //     也让模型一眼认出「这是给你的建议，不是用户说的话」。
                    // ★★ t41（t19 审查 F4）：这里原来还有一段 `firstGoalTip` 的死注入
                    //   （`let firstGoalTip = ''` + `if (firstGoalTip !== '') { … }` —— 条件恒假）。
                    //   2026-11-25 用户口径已经把它挪走了（只在「动手那一刻」由 noGoalTip 承载），
                    //   而 noGoalTip 又在 v5 / P3-3 里按 §5.1 #14 整条删除 ⇒ 这段永远跑不到。
                    //   死代码留着会让「注入点清单」多出一条假记录，也让审计永远对不上 ⇒ 删掉。
                    //   ★ 配套的 `firstGuideSessions` 也只有它一处写过 ⇒ 一并删掉。
                    // ── ★★ 汇报格式提醒：有契约 + 人类回合 → 一行短提示 ─────────────
                    //
                    // ── ★★ T36：ask 的**每回合短唤起**（人类回合 + 自动续跑轮都念）────
                    //
                    // ★ 为什么接在这一块（洞一：提醒在，模型看不见）：
                    //   goal_ask 的工具 description 里原则 / 后果 / 三条判据 / 正反例都齐了，
                    //   但那只在**模型已经想起这个工具时**才读得到 ——
                    //   「压根没想起 goal_ask 时不会去读它的 description」
                    //   （docs/model-guidance-first.md 第 3.1 节）。
                    //   真机读数：那个空转 91 轮的会话从头到尾只调过 **1 次** ask，
                    //   其余「需要用户点头」的场合它都在**正文里干问**「选 A 还是 B」。
                    //   ⇒ 「什么时候该用它」这条判据必须**每回合在场**。
                    //
                    // ★ 触发条件（**比检测器那条宽**：自动续跑轮也念）：
                    //   ① 人类回合（humanTurn === true，判据复用 isHumanTurnMessages）；
                    //   ② 自动续跑轮（最后一条是宿主注入的 <goal_round>）——
                    //      用户不在场时正文里的问题永远等不到答复，下一轮只会原样再问一遍。
                    //   ★ 两种形状都不是（既不是真人消息、也不是宿主注入）→ 不念：
                    //     认不出这一轮是谁就别硬塞（宁可少念一句，不许念成噪音）。
                    //   ★ 与「检测器权限提醒」**并存**（v5：检测器那条短唤起已按 §5.1 #5 删除，
                    //     常量与死导入一并删掉）：检测器那条是「权限提醒」，
                    //     这条是「提问方式引导」——两件事，不互相替代、也不互相削弱。
                    //
                    // ★ 去重键 = **会话 + 轮次标识**（每轮最多念一次，防刷屏）：
                    //   - 人类回合 → 桶「turn」：真人那句话的标识（routeMark = userTurnMark），
                    //     同一回合内不变、用户再发话才变（会话态去重，同款口径）；
                    //   - 自动续跑轮 → 桶「goal」：宿主注入块里的**轮号**（`Round: N/M`，
                    //     宿主 goal-round 驱动器的原文形状）——同一轮内不变、换轮就变；
                    //   - 认不出轮号（老宿主 / 别的形状）→ 归到「turn」桶（当前用户回合的标识）
                    //     ⇒ 至少做到「一个用户回合只念一次」，绝不每个模型步念一遍。
                    //   ★ **两个桶各记一个「上一轮」**（不是共用一个）：
                    //     共用一个的话，「人类回合 → 自动轮 → 人类回合（同一条话再跑一次）」
                    //     会因为中间那个自动轮把键顶掉 → 同一轮又念一遍（刷屏）。
                    // ── ★★ 第二层：让**模型自己申报**用户承诺（每用户回合一次）──────────
                    //
                    // ★ 为什么要有它：承诺取证（**规则层**，src/debts.js 的 detectPromises）
                    //   只认句式 —— 委婉、比喻、跨句、英文口语它抓不到；
                    //   那些只能靠**模型自己看出来**（这一层）。
                    // ★ 为什么**必须每用户回合在场**（docs/model-guidance-first.md 第 3.1 节）：
                    //   「要不要用 note」这条**触发判据**不在场，就等于默认「不用」——
                    //   工具 description 只有模型已经想起这个工具时才会读得到。
                    // ★ 触发条件（与检测器短唤起同款，两个都要满足，缺一不注入）：
                    //   ① 这一轮是**人类回合**（humanTurn；判据复用 isHumanTurnMessages，
                    //      **不另造一套**）—— 承诺只能来自用户的话，自动续轮里没有新的话；
                    //   ② 这个回合**还没念过**（去重键 routeMark = userTurnMark：
                    //      同一回合内不变、用户再发话才变）—— pre-step 每个模型步都跑一次，
                    //      不去重就是每个模型步念一遍（刷屏）。
                    // ★ **只注入、不拦**：这是引导层，不是闸；模型自己决定要不要记。
                    // ★ 位置：紧跟 ask 短唤起那一段。**不能**放进「捕获提醒」那一块 ——
                    //   那一块有源码级守卫守着「只许有一处注入调用」。
                    // ★ 空转哨兵：上一轮判成空转时记下的那句提示，在本轮正文里显示一次（取一次就删）。
                    //   ★ 位置有讲究：这一段**不能**放进「捕获提醒」区（那里有断言守着「N 条只合并成 1 条注入」），
                    //     也不能放进「回合末提醒」区之后（那里有断言守着「旧的单独提醒已删除」）。
                    if (Array.isArray(decision?.messages)) {
                        // ★ 测试入口（真机验证注入链用）：状态目录放一个
                        //   `idle-notice-inject.request`（内容 {"sessionId":"..."}），
                        //   命中本会话就**真的把暂停提示注入本轮正文**，然后删掉请求文件。
                        //   为什么需要它：判定能离线验，但「提示到底进没进正文」只有在宿主里
                        //   真注入一次才看得到——这条命令就是让那次注入可复现。
                        try {
                            const seamPath = path.join(diagnosticDir, 'idle-notice-inject.request');
                            if (fs.existsSync(seamPath)) {
                                const raw = JSON.parse(fs.readFileSync(seamPath, 'utf8') || '{}');
                                const want = String(raw?.sessionId ?? '').trim();
                                if (want === '' || want === sessionId) {
                                    // ★★ t41：测试入口的注入也走统一出口（否则审计里会凭空多一条注入）。
                                    const seamInjected = injectWithAudit(decision, {
                                        stateDir: diagnosticDir,
                                        sessionId,
                                        turn: currentTurns.get(sessionId) ?? 0,
                                        toggles: injectionToggles,
                                        className: 'idle-guard',
                                        text: IDLE_STOP_MESSAGE,
                                        reason: '空转哨兵测试入口（idle-notice-inject.request）',
                                    });
                                    decision = seamInjected.decision;
                                    fs.unlinkSync(seamPath);
                                    logger?.info?.('[空转哨兵] 测试入口：已注入暂停提示（本回合正文可见）');
                                }
                            }
                        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                            logger?.debug?.('[空转哨兵] 测试入口失败: ' + (error?.message ?? error));
                        }
                        const idleNote = takeIdleNotice(idleNoticePending, sessionId);
                        if (idleNote !== '') {
                            // ★★★ t31：**mode=active 时老空转提示不注入**（新检测器接管提示通道）。
                            //   ★ 注意 `takeIdleNotice` 是「取一次就删」—— 所以这里**先取后判**：
                            //     即便不注入，这一条也已经被消费掉（不会在切回 legacy 后突然冒出一条旧提示）。
                            //   ★★ **例外：「等你拍板」那条不受 mode 门控**。
                            //     它属于「等人类拍板」那条独立的早退分支（任务书要求「保留不变」），
                            //     不是空转提示 —— 被吞掉的话，原生目标被 disarm 了却没人告诉模型为什么，
                            //     等于把一个既有功能悄悄弄坏。判据就用文案本身（不改那条分支一个字节）。
                            const keepLegacyNotice = idleNote === WAITING_HUMAN_STOP_MESSAGE;
                            if (sentinelMode === DETECT_MODE_ACTIVE && !keepLegacyNotice) {
                                logger.debug?.('[空转哨兵] 老提示不注入（新检测器 mode=active 接管提示通道）');
                            } else if (canLegacyInject(sessionId)) {
                                // ★★ t41（t19 审查 F1）：走统一出口 ⇒ 开关能关掉它，审计必定有一行。
                                const idleInjected = injectWithAudit(decision, {
                                    stateDir: diagnosticDir,
                                    sessionId,
                                    turn: currentTurns.get(sessionId) ?? 0,
                                    toggles: injectionToggles,
                                    className: 'idle-guard',
                                    text: idleNote,
                                    reason: '空转哨兵判定为空转（安全模块 · 事件触发）',
                                });
                                decision = idleInjected.decision;
                                noteStepInjection(sessionId, 'legacy');
                                if (idleInjected.injected) {
                                    logger?.info?.('[空转哨兵] 已把暂停提示注入本轮正文');
                                }
                            }
                        }
                    }
                    // ── ★★ v5（P3-3）：**收尾清单**（一次，≤300 字）──────────────────
                    //
                    // ★ §5.2 第 4 条：目标完成 + 欠账汇总 + 未结 note **并成一份**，收尾时给一次。
                    // ★ 触发：工具（goal action=complete）成功 ⇒ 下一个 pre-step 注入（读完即清）。
                    // ★ 开关：closing-list 关掉 ⇒ 不注入（审计里记一行 injected=false）。
                    try {
                        if (closingListPending.get(sessionId) === true) {
                            closingListPending.delete(sessionId);
                            const closeContract = await ledger.read(sessionId);
                            const closeDebts = await debts.list(sessionId);
                            const closeNotes = await notes.list(sessionId);
                            const closeHistory = await ledger.history(sessionId);
                            const closeCompletion = closeContract
                                ? goalCompletion(closeHistory, closeContract.acceptance ?? null)
                                : null;
                            const closingList = buildClosingList({
                                goalDone: closeCompletion?.completed === true,
                                debts: Array.isArray(closeDebts) ? closeDebts : [],
                                notes: Array.isArray(closeNotes)
                                    ? closeNotes.filter((one) => String(one?.status ?? 'open') === 'open')
                                    : [],
                            });
                            if (closingList !== '') {
                                // ★★ t41：走统一出口（开关 + 审计一处收口）。
                                const closingInjected = injectWithAudit(decision, {
                                    stateDir: diagnosticDir,
                                    sessionId,
                                    turn: currentTurns.get(sessionId) ?? 0,
                                    toggles: injectionToggles,
                                    className: 'closing-list',
                                    text: closingList,
                                    reason: '目标收尾（完成 + 欠账 + 未结 note）',
                                });
                                decision = closingInjected.decision;
                            }
                        }
                    } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                        logger.debug?.(`[${name}] 收尾清单注入失败（不影响这一轮）: ${error?.message ?? error}`);
                    }

                    // ── ★★ v5（P3-3）：**会话开始状态行**（一次，≤80 字）────────────
                    //
                    // ★ 触发：**会话第一轮**且**已有契约**（没契约就不注入 —— 别拿「还没建目标」当开场白）。
                    // ★★ t41（t19 审查 F3）：这里的「第一轮」判据以前**只有落盘去重**
                    //   （`sessionStatusSeen`）—— 那只保证「一个会话只出现一次」，保证不了
                    //   「出现在第一轮」：契约在第 5 轮才声明的话，状态行会在第 5 轮冒出来，
                    //   而§5.3 要的是「会话第一轮」。
                    //   ⇒ 现在补一道**第一轮判据**：本会话**首个模型步**（`turnCounters === 1`），
                    //     或者宿主给的 `turn <= 1`。
                    //   ★ 取舍（写在这里，也写进任务 output）：会话开头没有契约 ⇒ **这条状态行就不出现了**
                    //     （不是「等到有契约那一轮再补」）。理由：状态行是**开场白**，
                    //     在第 5 轮突然冒一句「目标：…｜进度 0/3」反而像系统抽风；
                    //     而「目标是什么」在那一轮模型自己刚读过契约，不需要再念一遍。
                    //   ★ 落盘去重（`sessionStatusSeen`）**保留**：插件重载后 `turnCounters` 会重置成 1，
                    //     只有它才能保证重启不重复。
                    // ★ 开关：session-status-line 关掉 ⇒ 不注入（但审计里记一行 injected=false）。
                    try {
                        const statusContract = await ledger.read(sessionId);
                        const lastCountedStep = turnCounters.get(sessionId) ?? 0;
                        const isSessionFirstStep = lastCountedStep === 1
                            || Number(payload?.turn) <= 1;
                        if (!contractIsEmpty(statusContract)
                            && isSessionFirstStep
                            && !sessionStatusSeen(diagnosticDir, sessionId)) {
                            const statusHistory = await ledger.history(sessionId);
                            const statusState = reduceAcceptanceState(statusHistory, statusContract.acceptance ?? null);
                            const statusLine = buildSessionStatusLine({
                                objective: String(statusContract.objective ?? '').trim(),
                                done: statusState?.done ?? 0,
                                total: statusState?.total ?? 0,
                                planVersion: statusContract?.plan?.version,
                                notesOpen: (await notes.list(sessionId)).filter((one) => String(one?.status ?? 'open') === 'open' && one?.legacy !== true).length,
                            });
                            if (statusLine !== '') {
                                // ★★ t41：走统一出口。**先注入再标记**（注不进去就不算「已经给过」）——
                                //   开关关掉时不该消费掉这一次机会（用户下次打开还能看到）。
                                const statusInjected = injectWithAudit(decision, {
                                    stateDir: diagnosticDir,
                                    sessionId,
                                    turn: currentTurns.get(sessionId) ?? 0,
                                    toggles: injectionToggles,
                                    className: 'session-status-line',
                                    text: statusLine,
                                    reason: '会话第一轮且已有契约',
                                });
                                decision = statusInjected.decision;
                                if (statusInjected.injected) {
                                    markSessionStatusSeen(diagnosticDir, sessionId);
                                }
                            }
                        }
                    } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                        logger.debug?.('[dsh-goal-contract] 会话开始状态行判定失败（不影响这一轮）: ' + String(error?.message ?? error));
                    }

                    // ── ★★★ t31：新检测器（sentinel）的提醒 ─────────────────────────
                    //   ★ 时序：上一轮 turn-stopping 判出来 → 记进 `sentinelNoticePending`
                    //     → **这一轮 pre-step** 注入（与老哨兵「上一轮判完、下一轮开头念」同一节奏）。
                    //   ★ 位置：在「空转哨兵暂停提示」之后、「捕获提醒」之前 ——
                    //     既不挤进捕获提醒那块（那里有源码级守卫守着「只许有一处注入调用」），
                    //     也不排在其他短唤起之后。
                    //   ★ **mode=legacy 时这里一个字都不注入**（新检测只写审计）；
                    //     active 时老检测器那几条（捕获提醒 / 空转提示）在这里让路（见 `canInjectThisStep`）。
                    try {
                        if (sentinelMode !== DETECT_MODE_LEGACY) {
                            // ★★ t41：pending 里存的是 `{text, kind}`（kind 决定审计类名）。
                            //   （认不出 kind ⇒ 归 detector-notice —— 新检测器说的话都归它。）
                            const sentinelPending = sentinelNoticePending.get(sessionId);
                            const sentinelText = String(
                                typeof sentinelPending === 'string' ? sentinelPending : (sentinelPending?.text ?? ''),
                            ).trim();
                            const sentinelKind = String(
                                typeof sentinelPending === 'string' ? '' : (sentinelPending?.kind ?? ''),
                            );
                            if (sentinelText !== '') {
                                // ★ 注入唯一性：同一个模型步只许有一个来源注入（谁先谁占）。
                                if (canInjectThisStep(sessionId, 'sentinel')) {
                                    sentinelNoticePending.delete(sessionId);
                                    // ★★ t41（t19 审查 F2 / F6）：走**统一注入出口** ——
                                    //   ① 类名按 kind 分（message ⇒ unhandled-message；idle ⇒ detector-notice），
                                    //      不再借用 `repeat-soft`（那是「文本重复软提醒」的类）；
                                    //   ② 开关能关掉它（关掉 ⇒ 不注入 + 审计记一行 injected=false）。
                                    const sentinelClass = injectionClassOfDetectKind(sentinelKind);
                                    const sentinelInjected = injectWithAudit(decision, {
                                        stateDir: diagnosticDir,
                                        sessionId,
                                        turn: currentTurns.get(sessionId) ?? 0,
                                        toggles: injectionToggles,
                                        className: sentinelClass,
                                        text: sentinelText,
                                        reason: `新检测器命中（kind=${sentinelKind === '' ? '（未标）' : sentinelKind}，事件触发）`,
                                    });
                                    decision = sentinelInjected.decision;
                                    noteStepInjection(sessionId, 'sentinel');
                                    // ★ 同时向运行层的**回合级注入门**登记：
                                    //   老检测器若在本回合的后半段还想注入，`noteInjection` 会拒它。
                                    try {
                                        getSentinelRuntime()?.noteInjection?.(sessionId, 'sentinel');
                                    } catch {
     // degrade: 登记失败不影响这次注入（步级锁已经占住了）
                                        // 登记失败不影响这次注入（步级锁已经占住了）
                                    }
                                    if (sentinelInjected.injected) {
                                        logger.info?.(`[${name}] 新检测器提醒已注入（mode=${sentinelMode}，class=${sentinelClass}）`);
                                    }
                                } else {
                                    logger.debug?.(
                                        `[${name}] 新检测器提醒让路（本步已由「${String(sentinelStepInjection.get(sessionId) ?? '')}」注入过）`,
                                    );
                                }
                            }
                        }
                    } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                        logger.debug?.(`[${name}] 新检测器提醒注入失败（不影响这一轮）: ${error?.message ?? error}`);
                    }
                    // ★★ task-175：子代理被打断 ⇒ 主代理下一轮开工时念一句。
                    //   ★ 待办按**主代理会话 id**存 ⇒ 子代理自己的 pre-step 取不到（那是给模型的，不是给它的）。
                    //   ★ 主代理自己被打断 ⇒ 那边**根本不生成**这条（那条是给用户看红条的）。
                    //   ★ 位置：在「空转哨兵暂停提示」之后、「捕获提醒」之前 ——
                    //     既不挤进捕获提醒那块（那里有源码级守卫守着「只许有一处注入调用」），
                    //     也不排在回合末提醒之后。
                    const subagentNotice = takeSubagentInterruptNotice(rootInterruptNotices, sessionId);
                    if (subagentNotice !== '') {
                        const budgeted = fitInjectionBudget([{ label: '子代理被打断', text: subagentNotice }], {
                            budget: INJECTION_BUDGET_CHARS,
                            keepRecent: INJECTION_KEEP_RECENT,
                            logger,
                            label: '子代理被打断',
                        });
                        if (budgeted.text !== '') {
                            // ★★ t41（t19 审查 F1）：走**统一注入出口** ⇒ 开关能关掉它，
                            //   审计必定有一行（以前这里是裸注入 + 事后补审计 ⇒ 开关关不掉）。
                            const subagentInjected = injectWithAudit(decision, {
                                stateDir: diagnosticDir,
                                sessionId,
                                turn: currentTurns.get(sessionId) ?? 0,
                                toggles: injectionToggles,
                                className: 'subagent-interrupt',
                                text: budgeted.text,
                                reason: '子代理被打断（事件触发）',
                            });
                            decision = subagentInjected.decision;
                            if (subagentInjected.injected) {
                                logger?.info?.(`[${name}] 子代理被打断：已通知主代理（${budgeted.kept} 条）`);
                            }
                        }
                    }
                    // ── ★★ task-3：捕获提醒（写台账 → 注入会话 → 未裁决自动流转）────
                    //
                    // ★ 病根：兜底（模型没处理用户那句话）以前**只写台账**，模型永远看不见。
                    //   现在兜底会**往会话里注入一条提醒**，要求模型按四条判据裁决；
                    //   这一轮结束仍未裁决 → 自动流转到未完结事项（用户的原话一个字节都不丢）。
                    //
                    // ★ 位置：**必须排在回合末提醒之前** —— 回合末提醒说的是「已记入未完结事项」，
                    //   捕获提醒说的是「请按四条判据裁决」；同一回合里塞两条是噪音，不是提醒。
                    //   所以：回合末提醒先出（模型已经知道这句话被收进未完结事项了），
                    //   模型**下一轮还没动目标** → 这时才把四条判据给出去。
                    //
                    // ★ 顺序：先判「上一轮有没有被裁决」（裁决过 → 一句都不说），
                    //   再判「要不要提醒」，最后才是「提醒过了仍没裁决 → 自动流转」。
                    try {
                        const captureEntries = await ledger.history(sessionId, 200);
                        const captureStep = captureStore.step(sessionId, captureEntries, {
                            // ★ 回合末提醒**这一轮**还要注入 → 捕获提醒推迟一轮（见上面的位置理由）。
                            // ★ 为什么写成 `[...turnEndTips.keys()].includes(...)` 而不是 `turnEndTips.has(...)`：
                            //   既有那条源码级用例（test/turn-end-tip.test.mjs）认的是**文件里第一个**
                            //   「turnEndTips.has( + 会话 id」那个写法 —— 那是回合末提醒那一段的锚，
                            //   本块排在它前面；用同一个写法会把锚抢走（那条用例会误判成没清位）。
                            //   语义完全等价（Map.has），只是写法不同。
                            turnEndPending: [...turnEndTips.keys()].includes(sessionId),
                        });
                        // ① 提醒过了仍没裁决 → 自动流转到未完结事项（台账 kind 只用现有白名单值）。
                        for (const item of captureStep.flow) {
                            await recordCaptureAutoFlow(sessionId, item);
                        }
                        // ② 捕获提醒 → 注入会话（走既有通道，消息体带稳定 id）。
                        //
                        // ★★ 2026-11-26：**同一轮捕获到几句都合并成一条**注入。
                        //   以前这里是 `for (const item of captureStep.remind)` —— 每条各造一条
                        //   system message：三句捕获就是三条【捕获】连着刷屏 → 模型直接当噪音，
                        //   一条都不判。合并是为了**少刷屏**，不是为了**少管事**：
                        //   合并后的文案里 C1 模板那四条判据一个字都不少（逐字取自同一个模板）。
                        // ★ 单句捕获时文案与以前**逐字一致**（判定能力一点没少）。
                        const captureQuotes = captureStep.remind
                            .map((item) => String(item?.quote ?? '').trim())
                            .filter((quote) => quote !== '');
                        // ★ 兜底：万一某条捕获没有原话（不该发生）→ 用它自己那条已拼好的文案，
                        //   **不许把提醒弄丢**（提醒丢了 = 用户那句话永远没人判）。
                        const captureText = captureQuotes.length > 0
                            ? captureMergedNoticeText(captureQuotes)
                            : String(captureStep.remind[0]?.text ?? '');
                        // ★★ v5（P3-3）：**捕获提醒不再注入**（§5.1 #11 ⇒ 改静默 note）。
                        //   ★ 台账侧的两件事**一个字都不动**：`captureStore.step` 的去重、
                        //     以及「未裁决自动流转」（用户原话一个字节都不丢）。
                        //   ★ 这里只是**不再往会话里塞那段话** —— 捕获到的东西已经落成 note，
                        //     模型要想起它时走**按线索召回**（t11 的 recall），不是每轮被念一遍。
                        if (captureText !== '') {
                            logger.debug?.(
                                `[${name}] 捕获提醒不注入（v5：改静默 note + 按线索召回；这一轮 ${captureQuotes.length} 句已落台账）`,
                            );
                        }
                    } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                        logger.debug?.(`[${name}] 捕获提醒处理失败（不影响这一轮）: ${error?.message ?? error}`);
                    }
                    // ── ★★ 轮次控制 · 软提示（语义层：模型自认 / 用户驳回 / 达阈值）────────
                    //
                    // ★ 为什么放在 pre-step（而不是工具失败回调里）：
                    //   ① 这是「模型动手之前」那一刻 —— 判完把提醒塞回上下文，
                    //      模型**这一轮**就能看见（不用等下一圈）；
                    //   ② pre-step 的 decision.messages 里已经带着模型上一轮说的话，
                    //      「模型自己承认没干好」这一侧在这里才判得出来。
                    //
                    // ★ 只注入、不拦：这一段永远不拦任何工具调用，也不取消这一轮。
                    //   软提示 = 只提醒；真拦截是另一条路（强制打断）。
                    //
                    // ★ 整块 try/catch：判错不许把这一轮搞崩（漏记一次只是少提醒一句）。
                    // ★ 注入的**实现**在 injectShortfallReminder（模块级）：
                    //   这一块已经有多条源码级守卫盯着（捕获提醒只许有一处注入调用……），
                    //   在这儿再加一处注入调用会把那些守卫顶红 —— 软提示是另一件事。
                    try {
                        // ── ① 上一轮抽取模型的判定结果 → **这一轮开头**消费 ──
                        //   （模型判「没达到预期」的逐条记一次；达阈值才注入提醒 —— 只注入不拦截）
                        // ★★ t41：第 5 个参数是**注入上下文**（开关 + 审计）——
                        //   走统一注入出口 ⇒ 关掉 round-control 这一类就不注入（审计仍留一行）。
                        decision = injectShortfallModelReminder(decision, sessionId, shortfallWiring, logger, injectionContext);
                        // ── ② 把**上一轮攒下的**待判项交给抽取模型（fire-and-forget）──
                        //   ★ 这一轮**不 await**：模型调用绝不许挡在 pre-step 的返回路径上
                        //     （每一轮都 await = 每一轮都被拖住）；结果留给下一轮开头消费。
                        //   ★ 顺序要紧：这一步在 ③ 之前 —— 队列此刻装的是**上一轮**攒下的，
                        //     本轮刚说的话要等下一轮才交给模型（判据要「隔一轮」看才准）。
                        //   ★ 取 llm 必须走 serviceOf：直接 `ctx.llm` 会抛
                        //     `cannot get property "llm" without inject`（2026-11-06 真机踩过）。
                        //   ★ 复用「抽取模型」那一栏的配置（resolveRouteExtractConfig）。
                        scheduleShortfallModelJudge(sessionId, shortfallWiring, {
                            llm: serviceOf(ctx, 'llm'),
                            routeConfig: resolveRouteExtractConfig(criticState, plain?.card ?? {}),
                            fallbackRoute: criticState?.fallback ?? plain?.card ?? null,
                        }, logger);
                        // ── ③ 词表那一侧（模型自认 / 用户明确驳回 / 达阈值）──
                        decision = injectShortfallReminder(decision, sessionId, shortfallWiring, logger, injectionContext);
                    } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                        logger.debug?.(`[${name}] 轮次控制 · 软提示处理失败（不影响这一轮）: ${error?.message ?? error}`);
                    }
                    // ── ★★★ T43 陪伴逻辑 ────────────────────────────────────────
                    //
                    // ★ ① 提问后 1 轮没回（**只算自动续跑轮**）⇒ 判用户离开了 ⇒ 注入提醒；
                    //   ②③④ 用户在场（下一轮就在正文回话了）⇒ 用抽取模型认「这句话是不是
                    //        回答了某条待答问题」⇒ 认出来就**直接标已答**（不需要模型调工具）；
                    //        认不出来 ⇒ **一条都不撤**，只注入提示让模型自己撤（B 兜底）。
                    //
                    // ★ fail-open：抽取模型判不出来 / 超时 ⇒ 不撤任何一条（绝不误撤）。
                    // ★ 整块 try/catch：判错不许把这一轮搞崩（漏撤一次只是少撤一条）。
                    try {
                        const companion = await handlePendingCompanion({
                            sessionId,
                            decision,
                            humanTurn,
                            turnId: routeTurnId,
                            readPending: () => readPendingEntries(sessionId),
                            // ★ llm **惰性**取：没有待答问题时一次都不调（取 llm 本身会抛）。
                            getLlm: () => serviceOf(ctx, 'llm'),
                            // ★ 复用「抽取模型」那一栏的配置（routeExtract 那一路）。
                            routeConfig: resolveRouteExtractConfig(criticState, plain?.card ?? {}),
                            appendSettle: (callId, status, answer) => appendPendingSettleEvent(
                                ctx,
                                sessionId,
                                callId,
                                status,
                                answer,
                                // ★ 结算落**插件状态目录**里的旁挂文件（不再写会话事件）。
                                { stateDir: diagnosticDir, logger },
                            ),
                            // ★★ t41（t19 审查 F2）：陪伴提醒也走**统一注入出口** ——
                            //   按类开关（class='pending-question'）+ 审计一行（注入与否都留痕）。
                            inject: (decisionNow, text, reason) => injectWithAudit(decisionNow, {
                                ...injectionContext,
                                className: 'pending-question',
                                text,
                                reason: String(reason ?? '待答问题陪伴提醒（事件触发）'),
                            }).decision,
                        });
                        if (companion && companion.decision !== decision) decision = companion.decision;
                    } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                        logger.debug?.(`[${name}] 陪伴逻辑处理失败（不影响这一轮）: ${error?.message ?? error}`);
                    }
                    // ── ★★ 回合末提醒：上一轮**真的结算了一条新想法** → 这一轮说「已记入未完结事项」 ──────
                    //
                    // ★ 触发条件：**上一轮结算掉了待处理路由**（轮末置位 turnEndTips）。
                    //   没有路由被结算 → 一个字都不注入（不能变成每轮必响的噪音）。
                    // ★ 只注入一次：注入的同时把置位清掉 —— pre-step 每个模型步都跑一次，
                    //   不清掉就是刷屏（会话态去重，同款口径）。
                    // ★ 注入方式：**复用既有的 pre-step 注入通道**（decision.messages 末尾追加
                    //   一条 source.kind='system' 的消息），**不另造一套机制**；
                    //   消息体用 injectedSessionMessage（带稳定 id），不手写 role/content。
                    // ★★ 2026-11-25 用户口径：**回合末提醒合并进「捕获提醒」，不再单独注入**。
                    //   原话：「捕获提醒、回合末提醒、待确认承诺应该是一个东西，合并了它，
                    //   因为捕获的就是新想法或者其他的未完结内容吗？保留捕获提醒那个文案就可以了。」
                    //   → 三者的语义确实是同一件事（用户说过的新想法 / 未完结内容），
                    //     保留捕获提醒那一份文案（四条判据），另外两份不再各说一遍。
                    //   ★ 置位仍要清掉：不清会一直挂在这个会话的 Map 里。
                    if (turnEndTips.has(sessionId)) turnEndTips.delete(sessionId);
                    // ★★ t24：兜底结算挪到了这里（本轮判定**之后**）。
                    //   ★ 结算条件不变（有效期到了 / 用户又发新话 / 真的进了新一轮），
                    //     同一轮里**绝不结算** —— 那一轮还没结束，模型可能还要按提示归位这句话。
                    //     （★★ t159/F13：这几行原来写「那正是模型要三选一的时候」——**过时描述**：
                    //       路由闸现在**恒不拦**，没有任何工具调用会被它拒绝，也没有「三选一」出口；
                    //       闸只剩「记下这句话没归位 + 轮末兜底按 queue 落账」。
                    //       t22 那条「不再看是不是人类回合」的历史理由见 settlePendingRoute 的注释。）
                    //   ★ 为什么要挪到 arm 之后：用户连说两句不同的话时，
                    //     旧路由由 considerRouteGate 的「arm 覆盖」分支结算留痕（理由也更准：
                    //     「被新话顶掉」），而不是在这里笼统地结算掉 —— 那样覆盖分支永远走不到。
                    if (pendingRoutes.has(sessionId)) {
                        await settlePendingRoute(sessionId, { humanTurn, mark: routeMark, turnIdentity: routeTurnId });
                    }
                    // ★★ 2026-11-26：pendingOpen = 真实未清欠账（**始终**是全量）；
                    //   pending = 这一轮**允许**贴进上下文的清单（门控后，见下面那一段）。
                    const pendingOpen = openDebts(await debts.list(sessionId));
                    // ★ 轮次控制（契约第⑩条）：同一指纹连续 N 轮没进展 → 按配置强制一个动作。
                    //
                    //   判定放在这里（pre-step）而不是工具失败回调里，原因有两个：
                    //     ① 只有这里知道配置（threshold / action）；
                    //     ② 这里才有 turn（工具失败事件不带），而「轮」是判定的核心单位。
                    //
                    //   ★ 同一个指纹**只触发一次**（stuckFiredIn）：
                    //     否则模型每轮都看到同一句提醒，会当成噪音直接忽略。
                    //     指纹变了（换了问题）或欠账被清掉后，重新允许触发。
                    let stuckTip = '';
                    try {
                        const stuckConfig = stuckState;
                        // ★ 总开关：关掉就**整套不动作** —— 不算指纹、不注入提示、不记欠账。
                        //   用户要的是「要不要用这个轮次控制功能」，不是「阈值调大当关闭」。
                        const verdict = stuckConfig.enabled === false
                            ? { hit: false }
                            : detectStuck(stuckRecords.get(sessionId) ?? [], {
                                threshold: stuckConfig.threshold,
                                // ★ 同回合内判据（一次修复里原地重试几次算卡住）。
                                maxPerTurn: stuckConfig.sameTurnMax,
                            });
                        if (verdict.hit) {
                            const fired = stuckFiredIn.get(sessionId) ?? '';
                            if (fired !== verdict.fingerprint) {
                                stuckFiredIn.set(sessionId, verdict.fingerprint);
                                // ★ 2026-11-07 用户拍板：两种卡住**各有各的动作配置** ——
                                //   跨轮用 `action`（三选一：只汇报 / 调研后执行 / 调研后汇报），
                                //   同回合内用 `sameTurnAction`（二选一：只汇报 / 查 DSH 文档）。
                                const effectiveAction = verdict.reason === 'same-turn'
                                    ? stuckConfig.sameTurnAction
                                    : stuckConfig.action;
                                stuckTip = stuckInstruction(effectiveAction, {
                                    count: verdict.streak,
                                    toolName: verdict.fingerprint.split('::')[0],
                                    // ★ 2026-11-07：区分「跨轮」与「同一轮内原地重试」，
                                    //   后者正是用户说的「子代理自己一直重试了几十次」。
                                    reason: verdict.reason,
                                });
                                // ★ 记一条**可见欠账**：光注入一句提醒还不够 ——
                                //   下一轮上下文一变，模型可能就忘掉了。欠账会让它一直挂在面板上，
                                //   直到被清掉（note）或被豁免。
                                if (stuckTip !== '') {
                                    await debts.add({
                                        sessionId,
                                        type: 'loose-end',
                                        // ★ 2026-11-07：两种卡住分开写 —— 「同一回合内重试 N 次」
                                        //   和「连续 N 轮没进展」不是一回事，混着写会误导人。
                                        content: verdict.reason === 'same-turn'
                                            ? `轮次控制触发：同一回合里同一个错误连续失败 ${verdict.streak} 次（${effectiveAction}）`
                                            : `轮次控制触发：同一问题已连续 ${verdict.streak} 轮没进展（${effectiveAction}）`,
                                        evidence: `指纹 ${verdict.fingerprint}；轮次 ${verdict.turns.join(',')}`,
                                        source: 'auto',
                                    });
                                }
                            }
                        }

                    // ★★ 2026-11-07 新增（用户批准）：第二种判据 —— **同一动作反复重试**。
                    //
                    //   为什么需要它：原判据只看「工具报错」，而真机上大量卡住是
                    //   「工具都成功、但同一个动作反复做」。用户实测那个会话
                    //   （b498a98a，13:00-13:21）里**同一个工具、同一份参数**调了 3 次，
                    //   第 4 次才换签名 —— 工具一次都没报错，原判据完全看不见。
                    //
                    //   数据源是**账本**（不是内存），所以跨重启也成立。
                    //
                    // ★★★ t79：旧判据（工具签名重复）**停用**——不再驱动拦截。
                    //   函数本体仍保留在 stuck.js（有测试/留档），这里只把开关关掉。
                    const LEGACY_SIGNATURE_JUDGE = false;
                    if (LEGACY_SIGNATURE_JUDGE && stuckTip === '' && stuckConfig.enabled !== false) {
                        const recentActions = (await ledger.history(sessionId, 400))
                            .filter((entry) => String(entry?.kind ?? '') === 'action')
                            .map((entry) => ({ turn: entry?.turn, tools: entry?.tools }))
                            .slice(-10);
                        // ★★ t36：**这一层必须自己 catch**。以前它被最外层一并吞成「未触发」，
                        //   连错误原文都没有 —— 正是「吞异常而不区分」让这条缝活了下来。
                        let rep = { hit: false };
                        try {
                            rep = detectRepetition(recentActions, { threshold: 3, window: 10 });
                        } catch (error) {
     // degrade: 行为不变（仍按未触发处理），但**日志必须说明这是缺陷、并带错误原文**。
                            // 行为不变（仍按未触发处理），但**日志必须说明这是缺陷、并带错误原文**。
                            logger.warn?.(`[${name}] 重复动作判据**抛错**（本轮按未触发处理，但这是缺陷，不是正常未触发）：${error?.message ?? error}`);
                        }
                        if (rep.hit === true) {
                            // 同一个签名只触发一次（跟跨轮判据同一个防刷屏机制）
                            const firedKey = `rep:${rep.signature}`;
                            if ((stuckFiredIn.get(sessionId) ?? '') !== firedKey) {
                                stuckFiredIn.set(sessionId, firedKey);
                                stuckTip = stuckInstruction(stuckConfig.action, {
                                    count: rep.count,
                                    toolName: String(rep.signature).split(':')[0],
                                    reason: 'repeat',
                                });
                                if (stuckTip !== '') {
                                    await debts.add({
                                        sessionId,
                                        type: 'loose-end',
                                        content: `轮次控制触发：同一个动作「${rep.signature}」重复了 ${rep.count} 轮`
                                            + `（第 ${rep.thinTurns.join('、')} 轮只干了它）— ${stuckConfig.action}`,
                                        evidence: '账本 action 记录（窗口 10 轮）',
                                        source: 'auto',
                                    });
                                }
                            }
                        }
                    }

                    } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                        logger.warn?.(`[${name}] 轮次控制判定**抛错**（本轮按未触发处理；正常「未触发」不会走到这条日志）：${error?.message ?? error}`);
                    }
                    // ★ 2026-11-26：原来这行指的是「上一轮失败摘要」的注入（工具失败不进账本、只点名那一路），
                    //   已按用户要求删除；下面的 pendingBriefs 通道留着给写锁释放通知用。
                    // ★★ t54 安全阀（每轮一次）：会话结束 / 进程消失的锁当场放掉，
                //   释放通知走既有简报通道（`pendingBriefs`）注入给排队方 —— **没有新起 ctx.on**。
                //   ★ 判据只有「活不活」（心跳 + 会话存在性），**永不因为「等太久」抢锁**。
                try {
                    sweepWriteLocks(null);
                } catch (sweepError) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    logger.debug?.(`[${name}] 写锁安全阀清扫失败（不影响本轮）: ${sweepError?.message ?? sweepError}`);
                }
                // ★★★ t64：这里原本还有一段 pre-step 看板闸 —— 它引用了**这个作用域里不存在的
                //   `execution`**（pre-step 拿的是 payload，没有 execution），所以永远 ReferenceError，
                //   再被 catch 吞成「按放行」：**一条死闸**（真机账本里 reason='board-gate' 0 条即为铁证）。
                //   活的看板闸在 pre-execute 里（带父子会话判定），这一段删掉，不留第二道。
                //   ★ 别把它"修好"复活：两道闸并存会凭空多拦一次。
                // ★★★ t150：看板**整套**已删（用户 2026-12-11 拍板）—— pre-execute 那一道也一起删了，
                //   所以这里不再有任何「活跃会话登记」/「拦一次计数」的写入（那些名字已随机制删除）。
                const toolBrief = pendingBriefs.get(sessionId) ?? '';
                    // ★★ t48：待确认区 —— 上一轮命中**但没过六道闸**的疑似承诺。
                    //   这里只做三件事：每轮 +1 岁、过期的丢掉、剩下的拼成一段注入文字。
                    //   ★ 不落账、不调模型、不新增 kind；主模型自己决定要不要 note。
                    const promiseQueue = agePromisePending(promisePending.get(sessionId) ?? []);
                    if (promiseQueue.length > 0) promisePending.set(sessionId, promiseQueue);
                    else promisePending.delete(sessionId);
                    // ★★ 2026-11-25 用户口径：待确认承诺与「捕获提醒」合并，**不再单独注入**。
                    //   原话：「捕获提醒、回合末提醒、待确认承诺应该是一个东西，合并了它……
                    //   保留捕获提醒那个文案就可以了。」
                    //   ★ 采集与老化**保留**（promiseQueue 照旧维护，面板与排障要看），
                    //     只是不再往上下文里单独塞一段 —— 那句话如果真的没被处理，
                    //     兜底会走「捕获提醒」把用户原话逐字带给模型。
                    const promiseTip = '';
                    // ★★ t31（C1）：**拿不到 note 的成员不该被告知欠账清单** ——
                    //   它清不掉，只会一直看着一条永远挂着的尾巴（这也是「互相喂」的来源）。
                    //   ★ 口径同上：查不到 / 抛错 → 照旧注入。
                    //   ★ 拆成两行是**故意的**：上面那行原文一个字不动（既有源码级断言认它）。
                    // ★★ 2026-11-26（用户决策）：欠账提醒**不再每轮冒** ——
                    //   原话：「现在它每轮都冒出来很烦，应该只在『目标全部做完』那一刻汇总一次。」
                    //   判据（纯函数，模块级）：buildDebtCompletionReminder。
                    //   ★ pending 是「这一轮**允许**贴进上下文的欠账清单」：门控不通过就置空
                    //     （一条都不贴）；pendingOpen 始终是真实未清欠账（账本留痕用它 ——
                    //     留痕说的是事实，与贴不贴无关）。
                    //   ★ 完成度口径：goalCompletion（ledger.js 里「全仓唯一的判据」）——
                    //     状态是 complete **或** 每一条验收（含其里程碑）都做完。
                    let debtReminder = { remind: false, reason: 'not-evaluated', count: 0, text: '' };
                    if (pendingOpen.length > 0 && debtSummaryReminded.get(sessionId) !== true) {
                        try {
                            const debtContract = await ledger.read(sessionId);
                            const debtCompletion = debtContract
                                ? goalCompletion(await ledger.history(sessionId), debtContract.acceptance ?? null)
                                : null;
                            debtReminder = buildDebtCompletionReminder({
                                contract: debtContract,
                                completion: debtCompletion,
                                debts: pendingOpen,
                                alreadyReminded: debtSummaryReminded.get(sessionId) === true,
                            });
                        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                            logger.debug?.(`[${name}] 欠账汇总提醒判定失败（按不提醒处理）: ${error?.message ?? error}`);
                        }
                    }
                    const pending = debtReminder.remind ? pendingOpen : [];
                    // ★★ t41（t19 审查 F4 / AC4）：`canSettleNow` / `settleToolExec` 在 P3-3
                    //   删掉「欠账汇总」那条每回合注入（§5.1 #15）之后**再没人用** ⇒ 死常量，删掉。
                    // ★★ v5（P3-3）：**欠账汇总不再每轮注入**（§5.1 #15 ⇒ 并入收尾清单，一次）。
                    //   判据（账本、面板都能查）一个字没动 —— 只是不再往上下文里贴。
                    const debtText = '';
                    // ★ 四样都没有 → **什么都不做**（不消耗额度，也不动指纹）。
                    //   ★ t15/t16 复核结论：这条注入通道**不能**用来传「正文写了计划就要落里程碑」——
                    //   它有空返回 + 指纹去重 → 普通回合（没欠账 / 没卡住 / 没承诺）模型看不到。
                    //   ★ 那条硬要求现在挂在 **goal_milestone 的工具描述**上（src/tools.js）
                    //   —— 工具表是模型**每一轮**都看得见的通道。
                    if (toolBrief === '' && debtText === '' && stuckTip === ''
                        && promiseTip === '') return decision;
                    // ★ 轮次分桶（方案 C）：先算出来再拼 —— 别直接写进数组字面量，
                //   那会跨行把常量名切开，源码级断言就匹配不到了（今天踩过一次）。
                const turnBucketIndex = Math.floor(
                    Math.max(0, (currentTurns.get(sessionId) ?? 1) - 1) / REMIND_EVERY_N_TURNS,
                );
                const fingerprint = [
                        ...pending.map((debt) => `${debt.id}:${debt.status}`).sort(),
                        `tool:${toolBrief}`,
                        // ★ 轮次控制的提醒同理：它必须每轮都出现，直到模型真的改变做法。
                        `stuck:${stuckTip}`,
                        // ★★ t48：待确认区也要进指纹 —— 它是「每轮都要提醒一次」的东西，
                        //   指纹不变就会被当成「已经提醒过」而静默丢掉（过期机制那边还在数轮次）。
                        `promise:${promiseTip}`,
                        // ★★ t33：「你还没有目标」的提醒也进指纹（它只该出现一次）。
                        // ★ v5（P3-3）：「该建目标」提醒已删除（§5.1 #14）⇒ 不再进指纹。
                        // ★★ 未清的欠账必须**持续提醒**，不能贴一次就永远沉默。
                        //   （2026-11-06 验收员指出：只验证了「贴一次」，没验证「不清就一直提醒」。）
                        //   办法：指纹里加一个「小时」粗粒度 —— 同一小时内不重复（省 token），
                        //   跨小时就重新贴一次，直到欠账被清掉或者用户把它 waive 掉。
                        // ★★ 2026-11-07 用户拍板**方案 C**：同一欠账**连续 3 轮没清**就再提醒一次。
                    //   原来往指纹里塞 `hour:<小时数>`（跨小时才重贴）——机器跑得快，
                    //   一小时几百轮，等于只提醒一次；而且「小时」跟契约说的「轮」不是一回事。
                    //   现在按**轮次分桶**：轮数除以 3 取整，满 3 轮指纹变一次。
                    //   ★ 注意：用 `(turn - 1) / 3` 而不是 `turn / 3` —— 否则第 3 轮
                    //     `floor(3/3)=1` 就换桶了，变成「每 2 轮提醒一次」（差一位）。
                    `turnBucket:${turnBucketIndex}`,
                    ].join('|');
                    if (briefedSessions.get(sessionId) === fingerprint) return decision;
                                        // ★★ 注入体量的硬预算（task-2）：注入文本直接进 decision.messages，
                    //   撑爆会把整轮请求顶掉（真机：maximum context length is 1048576 tokens）。
                    //   所以这里过一道硬闸：超预算只保留最近 N 条 + 文本写明被截断 + WARN 留痕。
                    // ★★ 2026-11-25 用户口径：「每步注入的两条长提醒合并成一条」。
                    //   原来「失败摘要」和「欠账清单」是**两段各自开头**的正文
                    //   （一段以「本轮工具失败…」起、一段以「【欠账提醒】…」起），
                    //   模型每轮都读两遍「这里有一堆事」的架势。现在合成一段
                    //   （label 统一叫「开工前提醒」）。
                    //   ★ 2026-11-26：失败摘要那一路已按用户要求删除，这里只剩欠账清单这一路。
                    //   ★ 顺序仍有意义：fitInjectionBudget 超预算时**从尾往前**保留，
                    //     所以这段放最后 = 欠账/失败这类「会丢东西」的内容优先保住。
                    // ★★ v5（P3-3）：「开工前简报」已删除（§5.1 #16）⇒ 这里只留**事件型**通知（写锁释放）。
                    const preworkText = toolBrief;
                    // ★★ t41（t19 审查 F1 / F2）：**按类拆开**再注入。
                    //   以前是把「卡住提醒 + 任务通知」合成**一条**文本注入 ——
                    //   合成一条就分不出类名 ⇒ ① 开关关不掉其中任何一类；
                    //   ② 审计里只能记一个含糊的类名（「到底是谁在说话」看不出来）。
                    //   现在两条各自成类：卡住提醒 = round-control（轮次控制，安全模块）、
                    //   任务通知 = task-notice（写锁释放等）。
                    //   ★ 「待确认承诺」那一项恒为空（promiseTip = ''，§5.1 #7 已删）⇒ 不进清单。
                    const preworkParts = [
                        {
                            label: '卡住提醒',
                            text: stuckTip,
                            className: 'round-control',
                            reason: '轮次控制触发（事件触发 · 安全模块）',
                        },
                        {
                            label: '任务通知',
                            text: preworkText,
                            className: 'task-notice',
                            reason: '任务通知（写锁释放等，事件触发）',
                        },
                    ];
                    // ★ 硬预算：拆成两条以后，**两条加起来**仍然不许超 INJECTION_BUDGET_CHARS
                    //   （原来是一条合并文本共用一个预算；拆开不拆开，预算口径不许松）。
                    let preworkBudget = INJECTION_BUDGET_CHARS;
                    const preworkTexts = [];
                    for (const part of preworkParts) {
                        if (String(part.text ?? '') === '') continue;
                        const one = fitInjectionBudget([{ label: part.label, text: part.text }], {
                            budget: preworkBudget,
                            keepRecent: INJECTION_KEEP_RECENT,
                            logger,
                            label: '开工前注入',
                            prefix: `[${name}]`,
                        });
                        if (one.text === '') continue;
                        preworkBudget -= Array.from(one.text).length;
                        preworkTexts.push({ ...part, text: one.text });
                    }
                    if (preworkTexts.length === 0) return decision;
                    // ★ 2026-11-07 改：**欠账数没变就不写**。
                    //   原来每轮都追一条 brief，真机实测 279 轮 = 279 条、3.5 MB 账本里占 55%。
                    //   而 brief 只写不读（client.js 的 LEDGER_HIDDEN_KINDS 明确把它排除在面板外），
                    //   唯一价值是「这一轮发生过注入」的留痕 —— 欠账数一样时，那条留痕没有新信息。
                    const briefKey = String(pendingOpen.length);
                    // ★ 2026-11-07（欠账 d49）：**重启后也不重复写**。
                    //   lastBriefKeys 是进程内 Map，DSH 每重启一次就清空 → 重启后第一轮必定再写一条。
                    //   真机验证过：18:38:42 写了「8 条」，18:39:26 重启，18:40:06 又写「8 条」。
                    //   所以第一次用到时**从账本读**最后一条 brief 的欠账数，把它当成初始值。
                    if (!lastBriefKeys.has(sessionId)) {
                        let seed = '';
                        try {
                            const hist = await ledger.history(sessionId, 200);
                            const prev = [...hist].reverse().find((entry) => String(entry?.kind ?? '') === 'brief'
                                && String(entry?.reason ?? '').includes('开工前提醒'));
                            const matched = prev ? String(prev.reason ?? '').match(/(\d+) 条/) : null;
                            if (matched) seed = matched[1];
                        } catch {
     // degrade: 读账本失败就当作没有历史（退化成「这一轮写一条」），不抛错。
                            // 读账本失败就当作没有历史（退化成「这一轮写一条」），不抛错。
                        }
                        lastBriefKeys.set(sessionId, seed);
                    }
                    if (lastBriefKeys.get(sessionId) !== briefKey) {
                        lastBriefKeys.set(sessionId, briefKey);
                    await ledger.append({
                        goalId: sessionId,
                        revision: await ledger.currentRevision(sessionId),
                        at: Date.now(),
                        kind: 'brief',
                        reason: `开工前提醒：这个会话还有 ${pendingOpen.length} 条欠账`,
                        by: 'model',
                        debt: {
                            id: `brief-${Date.now().toString(36)}`,
                            type: '',
                            content: `开工前提醒（${pendingOpen.length} 条欠账）`,
                            evidence: pendingOpen.map((debt) => debt.id).join(','),
                            status: 'open',
                            source: 'brief',
                        },
                    });
                    logger.info?.(
                        `[${name}] 开工前注入：这个会话还有 ${pendingOpen.length} 条未清欠账`,
                    );
                        }
                    // ★ 指纹**注入之后**才记（注入失败不算「已提醒」）。
                    briefedSessions.set(sessionId, fingerprint);
                    // ★★ 2026-11-26：欠账汇总**同会话只提醒一次** —— 真的注入过了才记。
                    //   （判据没通过 / 没注入成功 → 不记，下一轮还能再提醒。）
                    if (debtReminder.remind) debtSummaryReminded.set(sessionId, true);
                    // ★ 简报注入过一次就清掉（同一段不重复注入）。
                    pendingBriefs.delete(sessionId);
                    // ★★ t41：逐条注入（每条走**统一注入出口** ⇒ 开关 + 审计一处收口）。
                    for (const part of preworkTexts) {
                        const text = part.text;
                        const preworkInjected = injectWithAudit(decision, {
                            stateDir: diagnosticDir,
                            sessionId,
                            turn: currentTurns.get(sessionId) ?? 0,
                            toggles: injectionToggles,
                            className: part.className,
                            text,
                            reason: part.reason,
                        });
                        decision = preworkInjected.decision;
                        if (preworkInjected.injected) {
                            logger.info?.(`[${name}] 开工前注入（${part.className}）：已通知模型`);
                        }
                    }
                    return decision;
                } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    logger.warn?.(`[${name}] 开工前注入失败（按不注入处理）: ${error?.message ?? error}`);
                    return decision;
                }
            }, () => undefined));
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            logger.warn?.(`[${name}] 开工前注入挂不上: ${error?.message ?? error}`);
        }

        // ── ★ 目标变更硬闸（判定本体）───────────────────────────────────────
        //
        // 用户口径（2026-11-06 原话）：「每次我发消息都要用闸来拦你，但是**是闸来问你，
        //   而不是你来问我**；如有变更你就去弹窗。」
        //
        // 所以改目标的工具（goal_lifecycle）在执行前**由本插件返回一张审批卡**
        //   （宿主那套 `{kind:'ask'}`）—— 宿主拿到它会弹审批卡，问的人**是闸，不是我**；
        //   宿主文档写明没有审批通道时这张卡直接变成拒绝（fail-closed）。
        // ★ 用 pre-execute 而不是 ctx.tools.guard：guard 只能返回拒绝串，问不了人。
        // ★★★ v5（0.5.0）/ P3-1：4 工具 13 动作之后，改契约的只有 `goal_lifecycle` 的 declare / amend 两条路。
        const GOAL_CHANGE_TOOLS = Object.freeze(['goal_lifecycle']);
        /**
         * ★★★ t139：**承诺面**字段 —— 改了这些才需要用户就这次改动点头。
         *
         * ★ 为什么 `execDoc` **不在**里面：执行文档是「给人看的正文」，不是契约的承诺面
         *   （范围 / 验收 / 目标 / 方案）。真机 t138：契约里已有 plan 时 amend 只传 execDoc，
         *   被这道闸用「用户说的不是这件事」挡了 4/4 —— 而它一个承诺面字段都没动。
         *   ★ 也不再含 `reason` / `approvedBy` / `confirmReplace`：它们是说明与凭据，不是改动。
         */
        const GOAL_CHANGE_SURFACE_KEYS = Object.freeze([
            'objective',
            'allow',
            'deny',
            'acceptance',
            'milestones',
            'appendMilestones',
            'plan',
            'planPatch',
        ]);
        /**
         * 判定一次目标变更。返回 null = 放行；返回 PreToolDecision = 按它处置。
         *
         * ★ 为什么**不用 `{kind:'ask'}`**（2026-11-06 真机查证）：
         *   本机会话的审批策略是 `never`，此时宿主会把 `ask` **确定性地判成 rejected**，
         *   用户根本看不到卡片，模型只会收到「用户拒绝了工具」——
         *   看起来像「闸在问你」，其实是宿主替用户拒了。所以这里改成
         *   **拒绝 + 教模型挂一张问题卡**（goal_ask action:"ask"），由插件自己的面板卡片拿用户点头。
         *   （0.5.0 面板上**没有**批准按钮 ⇒ 放行只走「用户回答那张问题卡」或「他在对话里点名要改什么」。）
         *   （`dsh-intake-gate` 的源码注释写明了同一条坑，它默认也走「自己的卡」。）
         */
        /**
         * ★★★ t139：这次进来的是**哪个入口**（`guard` / `pre-execute`）。
         *
         * ★ 为什么用「外层先置位、闸里再读」而不是给闸加第二个参数：
         *   源码守卫 `test/downgrade-gate.test.mjs:780` 钉住了闸的形状
         *   （`const goalChangeGate = (execution) => {`，同步函数）—— 那是「这道闸真的会拦」的守卫，
         *   不该为了这次修 bug 去动它。两个入口都在**同一次同步调用**里进闸，
         *   置位与读取之间没有 await ⇒ 不会串到别的调用上。
         *   ★ 变量声明在**外层**（见 goalChangeGateRef 旁边）—— 两个入口都要能写它。
         */
        const goalChangeGate = (execution) => {
            const gateRole = goalGateEntryRole;
            const tool = String(execution?.name ?? execution?.tool ?? '').trim();
            // ★★★ v5（0.5.0）/ P3-1：`goal_lifecycle` 的 declare / amend 改契约 ⇒ 受这道闸拦；
            //   complete / status 不改契约（complete 只是收尾）⇒ 放行（拦了目标就永远关不掉）。
            //   ★ t154：`abandon` 动作已不存在（只有 declare / amend / complete / status）。
            if (!GOAL_CHANGE_TOOLS.includes(tool)) return null;
            const goalChangeAction = String(toolCallArgs(execution)?.action ?? '').trim();
            if (goalChangeAction !== 'declare' && goalChangeAction !== 'amend') return null;
            const sessionId = sessionIdOf(execution);
            // ★★★ t31（F2）：**契约在内存表与账本里的键 = `goalIdOf(execution)`** ——
            //   契约写入键（工具层 onContractChanged 收到的 goalId）就是 `goalIdOf(exec)`
            //   （取不到会话 id 时兜底 `DEFAULT_GOAL_ID`='default'）。
            //   ★ 这里以前用 `sessionIdOf(execution)`：**退化形状**（取不到会话 id ⇒ sessionId=''）
            //     下查的是 ''，而契约写在 'default' ⇒ 判成「没有契约」⇒ **首次 declare 免闸误放行**
            //     （本该被拒的重复 declare 被放行了一次；工具层第二道闸兜住了，所以没出事）。
            //     两个键只在「取不到会话 id」时不同 —— 而那正是必须保守的那种形状。
            const contractKey = goalIdOf(execution);
            // ★★★ t139：**参数与指纹先算** —— 两个入口的交接键要用它（见下面那段说明）。
            // ★★ t7：**参数键两个都要认** —— 宿主在 pre-execute 里给的是 `args`
            //   （本文件别处也这么读），工具执行时给的是 `arguments`。
            let args = execution?.args ?? execution?.arguments;
            if (typeof args === 'string') {
                try {
                    args = JSON.parse(args);
                } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    args = {};
                }
            }
            if (!args || typeof args !== 'object' || Array.isArray(args)) args = {};
            // ★ 承诺面指纹（**纯函数**，闸口算一次）：下面两道交接键都用它 ——
            //   ①「首次 declare 免闸」那条路的交接键；②「真正要走闸」那条路的交接键。
            //   （t31：免闸那条路也要交接 —— 否则两个入口各写一行诊断。）
            const changeSignature = goalChangeSignatureOf({
                allow: args?.allow,
                deny: args?.deny,
                acceptance: args?.acceptance,
                milestones: args?.milestones,
                // ★★★ t129：`appendMilestones`（只追加验收）也要进指纹 ——
                //   不进 ⇒ 不同的两次追加指纹相同 ⇒ 上一轮的卡会给这一轮盖章。
                appendMilestones: args?.appendMilestones,
                objective: args?.objective,
            });
            // ★★★ 2026-12-15（t20）：**首次创建目标免闸** —— 本会话还没有任何目标契约时，
            //   goal_lifecycle(action:"declare") 直接落账，不需要用户批准（用户原话：「创建目标和里程碑
            //   不需要闸！只要创建完在正文跟你现在一样说明清楚就好了，把闸去掉」）。
            //   · 只放行 **declare**，且只放行「当前没有契约」这一种情形；
            //     已有契约后的重复 declare 改范围 / 验收、amend 一律照旧走下面那道闸（一个字不动）。
            //   · 「有没有契约」先看守卫用的权威快照 contracts（onContractChanged 同步刷新、挂载期预热也填它）；
            //     快照里没有时再用账本的同步快照兜一次底（防止刚重启、缓存还冷）。
            //     判不出来 / 抛错 ⇒ 不放行（保守：宁可走闸，也不让改范围绕过批准）。
            //   · 两个入口（guard / pre-execute）都走这里；判定是纯读、无副作用 ⇒ 两边结论一致。
            //   · 只免这道「用户就这次改动点头」的闸：declare 里里程碑自带 done:true 的降级闸在工具层
            //     handleDeclare 里照旧生效（current === null 分支）；waive 也要批准 —— 都没动。
            if (goalChangeAction === 'declare') {
                let hasContract = null; // null = 判不出来（保守：走闸）
                try {
                    // ★ t31（F2）：查契约用 **contractKey**（= goalIdOf）——不是 sessionId。
                    //   契约写在 goalIdOf(exec) 那个键下（退化形状 = 'default'）。
                    const cached = contracts.get(contractKey) ?? null;
                    if (cached && !contractIsEmpty(cached)) {
                        hasContract = true;
                    } else {
                        let snapshotHas = false;
                        let snapshotEnumerable = true;
                        if (typeof ledger?.contractsSnapshotSync === 'function') {
                            const snapshot = ledger.contractsSnapshotSync();
                            // ★ t31（F1）：**null = 这个账本不可枚举**（domain-table 形态：
                            //   域里的表只有 get/put，列不出所有键）⇒ 与「账本里确实没有契约」
                            //   不可区分 ⇒ **判不出来** ⇒ 保守走闸（不放行）。
                            if (snapshot === null) {
                                snapshotEnumerable = false;
                            } else {
                                snapshotHas = Boolean(
                                    snapshot && typeof snapshot.get === 'function' && snapshot.get(contractKey),
                                );
                            }
                        }
                        hasContract = snapshotEnumerable ? (snapshotHas === true) : null;
                    }
                } catch {
     // degrade: 读不到 ⇒ 按「判不出来」保守处理（走闸）
                    hasContract = null;
                }
                if (hasContract === false) {
                    // ★★★ t31（F3）：**放行也要留取证面包屑** ——
                    //   以前这里直接 `return null`（**在 writeApplyDiagnostic 之前**）⇒
                    //   被放行的首次 declare 在诊断文件里**一行 'goal-gate' 都没有**
                    //   ⇒ 事后查「闸跑没跑、这次为什么被放行」少一份证据。
                    //   ★ **一次调用只写一行**：两个入口（guard / pre-execute）跑的是同一个函数，
                    //   用**交接表**把结论留给另一个入口 ⇒ 它复用结论、不再写第二行。
                    const freePassKey = goalGateHandoffKey({
                        sessionId,
                        tool,
                        action: goalChangeAction,
                        signature: changeSignature,
                    });
                    const handedFree = takeGoalGateHandoff(freePassKey, gateRole);
                    if (handedFree.hit) return handedFree.decision ?? null;
                    try {
                        writeApplyDiagnostic(diagnosticDir, {
                            stage: 'goal-gate',
                            error: new Error(
                                `decision=declare-first-free-pass tool=${tool} session=${sessionId} `
                                + `contractKey=${contractKey} spokeAt=${Number(userSpokeAt.get(sessionId) ?? 0)} `
                                + `role=${gateRole}`,
                            ),
                        });
                    } catch {
     // degrade: 取证失败绝不影响判定
                        // 取证失败绝不影响判定
                    }
                    putGoalGateHandoff(freePassKey, gateRole, null);
                    return null;
                }
            }
            const objective = typeof args?.objective === 'string' ? args.objective.trim() : '';
            // ★★★ t139（blocker）：**执行文档不属于承诺面** —— 只改执行文档时闸不该拦
            //   （真机 t138：契约里已有 plan 时 amend 传 execDoc，4/4 被这道闸用
            //   「用户说的不是这件事」挡掉，t136 那句互斥拒绝命中 0 次）。
            //   ① `plan` / `planPatch` 与 `execDoc` 同传 ⇒ **放行给工具层**：那里有一条
            //      「plan 与 execDoc 只能给一个」的明确拒绝（planExecDocConflictMessage），
            //      比这道闸的「说的不是这件事」说得清；且工具层拒了 ⇒ 账本/文档都不写。
            //   ② 只传 `execDoc`（一个承诺面字段都没动）⇒ **不需要批准**（它不是改契约）。
            const execDocGiven = args?.execDoc !== undefined && args?.execDoc !== null;
            const planGiven = args?.plan !== undefined && args?.plan !== null;
            const planPatchGiven = args?.planPatch !== undefined && args?.planPatch !== null;
            const planInCall = planGiven || planPatchGiven;
            // ★ 契约里**本来就有**方案时，重复 declare / amend 带 execDoc 同样会被工具层拒
            //   （见 tools.js 的第二道互斥检查）⇒ 这里也放行给工具层，别抢在它前面。
            const baselinePlan = (() => {
                try {
                    // ★ t31（F2）：同一个键口径（契约写在 goalIdOf 那个键下）。
                    const cached = contracts.get(contractKey) ?? null;
                    return Boolean(cached && cached.plan);
                } catch {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
                    return false;
                }
            })();
            if (execDocGiven && (planInCall || baselinePlan)) return null;
            // 承诺面 = 那些「改了就要用户点头」的字段（**不含 execDoc / reason / approvedBy**）。
            const surfaceGiven = GOAL_CHANGE_SURFACE_KEYS
                .some((key) => args?.[key] !== undefined && args?.[key] !== null);
            if (!surfaceGiven) return null;
            // ★★★ t125（blocker）：**先算这次改动的指纹与字面目标** —— 批准必须绑定到**这一次**改动，
            //   不能拿「上一轮那张卡」当这次的批准（t124 真机复现 2 次的那条路）。
            //   ★ t31：指纹（`changeSignature`）**在闸口已经算过一次**（两道交接键都要用它）
            //   ⇒ 这里不再重算（免得两份口径漂开）。
            const changeTargets = goalChangeTargetsOf({
                allow: args?.allow,
                deny: args?.deny,
                acceptance: args?.acceptance,
                milestones: args?.milestones,
                // ★★★ t129：同上 —— 不进 ⇒ targets 恒空 ⇒ 用户点名也批不下来。
                appendMilestones: args?.appendMilestones,
                objective: args?.objective,
            });
            // ★★★ t139（blocker）：**一次 gated 调用只评估一次** ——
            //   guard 与 pre-execute 是两个入口、跑的是同一个函数，而这个函数会**消费批准**
            //   ⇒ 第二个入口看到「批准已经用掉了」，于是用户明明批准了也照样被拒。
            //   这里先看另一个入口有没有留下结论：有就**直接复用**（不再写诊断、不再消费）。
            const handoffKey = goalGateHandoffKey({
                sessionId,
                tool,
                action: goalChangeAction,
                signature: changeSignature,
            });
            const handed = takeGoalGateHandoff(handoffKey, gateRole);
            if (handed.hit) return handed.decision ?? null;
            // ★ 放行出口统一走它：留一份结论给另一个入口（**只交接放行**，拒绝是终态）。
            const passGate = () => {
                putGoalGateHandoff(handoffKey, gateRole, null);
                return null;
            };
            // ★★ 取证面包屑（2026-11-06）：闸到底跑没跑、看到「用户发话」是真是假，
            //   只靠接口字段读不出来（那条路有两层白名单会静默吞字段）。
            //   所以每次进入闸就往诊断文件写一行 —— 事后读文件就有铁证。
            //   ★★★ t139：这一行现在**一次调用只有一行**（以前两个入口各写一行，
            //     看起来像「闸被评估了两次」，实际就是被评估了两次）。
            try {
                writeApplyDiagnostic(diagnosticDir, {
                    stage: 'goal-gate',
                    error: new Error(
                        `tool=${tool} session=${sessionId} `
                        + `spokeAt=${Number(userSpokeAt.get(sessionId) ?? 0)} role=${gateRole}`,
                    ),
                });
            } catch {
     // degrade: 取证失败绝不影响判定
                // 取证失败绝不影响判定
            }
            const now = Date.now();
            // ★★ F-R1（2026-11-11 t3）：上一次调用留下的「批准已用掉」标记
            //   **只对那一次调用有效** —— 这一轮先清掉（别让它飘到后面的调用上）。
            goalChangeApprovedAt.delete(sessionId);
            // ★★★ t163（K14）：这里原来还有一条「① 用户已经点过『允许』→ 放行」前置分支
            //   （消费那张已无写入点的许可表）—— 永远不可达，按 §16 连表一起删除。
            //   ★ 下面紧接着的降级闸那段注释里提到的「①」也一并改准（见该段）。
            // ★★ t19：**降级 / 缩减**单独一道闸（比上面那道更硬，且有自己的兜底）。
            // ② 没有授权：记下「待点头」，并拒绝这次变更。
            // ★★★ t139：参数解析已挪到闸口（两个入口的交接键要用指纹），这里不再重解析。
            const spokeAt = Number(userSpokeAt.get(sessionId) ?? 0);
            const spokeThisTurn = spokeAt > 0;
            // ★★★ t139：`changeSignature` / `changeTargets` / `objective` 已经在闸口算过一遍
            //   （两个入口的交接键要用指纹）⇒ 这里不再重算，免得两份口径漂开。
            // ★★★ t125：**这里不再无条件写 pending** —— 以前这一行就在「闸只是被调用过」时
            //   写下了 askedAt，于是「问过」≈ 恒真（t107 / t124 的根因）。
            //   现在只有走到**真的把卡推出去**那个分支（deny）才写。
            const previousPending = pendingGoalChanges.get(sessionId) ?? null;
            const previousAskedAt = Number(previousPending?.askedAt ?? 0);
            const previousSameChange = previousPending !== null
                && String(previousPending?.signature ?? '') === changeSignature;
            const askedAlive = previousAskedAt > 0 && (now - previousAskedAt) <= GOAL_CHANGE_ASK_TTL_MS;
            const brief = objective === ''
                ? '（只改允许范围或里程碑 / 阶段，目标那句话本身没变）'
                : (objective.length > 100 ? `${objective.slice(0, 100)}…` : objective);
            // ★★ 代理驱动会话豁免（2026-11-06，成员会话真机报障）：
            //   这类会话的授权来源是**它接到的任务**，不是"人说一句话"。
            //   对它们要求"用户发话"是永远无法满足的条件，会把成员锁死成一个文件都改不了：
            //   改目标被拒 → 没有契约 → 无契约守卫又不许写文件 → 死锁。
            //   所以按"已授权"处理，但**必须留痕**（diagnostic 里有 member-authorized）。
            if (!spokeThisTurn) {
                if (agentDrivenSessions.has(sessionId)) {
                    try {
                        writeApplyDiagnostic(diagnosticDir, {
                            stage: 'goal-gate',
                            error: new Error(
                                `decision=member-authorized tool=${tool} session=${sessionId}`,
                            ),
                        });
                    } catch {
     // degrade: 留痕失败不影响放行
                        // 留痕失败不影响放行
                    }
                    return passGate();
                }
            }
            if (!spokeThisTurn) {
                // ★★ 2026-11-10 修 P0-5 收尾（用户截图里连续两条一模一样的拦截）：
                //   同一轮里被拦过一次之后，第二次不能再喷同一句话 ——
                //   模型会把「同一句」当成新线索，于是换个工具再试、再被同一句拦，看起来像死循环。
                //   现在：窗口内记为 alreadyDenied，回一句**内容不同**的话（明确说已经拦过，并给出另一条出路）。
                const deniedAt = Number(GOAL_CHANGE_DENIED_AT.get(sessionId) ?? 0);
                const alreadyDenied = deniedAt > 0 && (now - deniedAt) < GOAL_CHANGE_DENY_WINDOW_MS;
                GOAL_CHANGE_DENIED_AT.set(sessionId, now);
                const verdict = decideGoalChange({
                    // ★★ task-A-4：goal 要**按 action** 判是不是「改契约」。
                    action: String(toolCallArgs(execution)?.action ?? '').trim(),
                    tool,
                    spokeThisTurn: false,
                    agentDriven: agentDrivenSessions.has(sessionId),
                    alreadyDenied,
                });
                if (verdict) {
                    // ★ t22 验收第 5 条：**拒绝也要留痕**（写台账，带被拒原因 + 轮次来源）。
                    //   以前这里只写了 apply-error.log —— 那个文件不进面板、也不随账本走，
                    //   事后想查「哪个会话在哪一轮想改目标、被哪条规则拒了」基本查不到。
                    //   ★ 不 await：闸必须**同步**返回 deny（pre-execute 拿它当返回值），
                    //     写账本在后台完成；写失败只记 debug，绝不影响这次拒绝本身。
                    void Promise.resolve()
                        .then(async () => {
                            await ledger.append({
                                goalId: sessionId,
                                revision: await ledger.currentRevision(sessionId),
                                at: now,
                                kind: 'deny',
                                reason: `${verdict.reason}（要改的是：${brief}；轮次来源：`
                                    + `${alreadyDenied ? '同一轮重复调用' : '本轮没有用户消息'}）`,
                            });
                        })
                        .catch((error) => {
                            logger.debug?.(`[${name}] 目标变更拒绝留痕失败: ${error?.message ?? error}`);
                        });
                    // ★★★ t125（blocker）：**只有走到这里才算「卡真的推给用户看了」** ——
                    //   pending / askedAt 只在这个分支写（以前它写在闸一进来就执行的位置，
                    //   于是「闸被调用过」被当成「卡弹给用户看过」，用户随口一句话就放行）。
                    //   ★ 卡上必须记下**这次改动是什么**（signature + targets）：批准只能绑到这一次，
                    //     上一轮那张卡不许给这一轮的改动当批准（t124 真机复现两条序列的根因）。
                    pendingGoalChanges.set(sessionId, {
                        tool,
                        objective,
                        at: now,
                        spokeThisTurn,
                        // ★ 问的时刻：同一个改动反复重试**不刷新**（否则用户那句答复永远排在问之前 = 死锁）；
                        //   换了改动（signature 不同）就重新起算。
                        askedAt: previousSameChange && askedAlive ? previousAskedAt : now,
                        signature: changeSignature,
                        targets: changeTargets,
                    });
                    return {
                        kind: 'deny',
                        reason: `${verdict.reason}这次要改的是：${brief}`,
                    };
                }
                return passGate();
            }
            // ★★★ t125（blocker）：**「用户这一轮发过话」本身不再等于放行** ——
            //   真机（t107 / t124）实测：上一轮闸被调用过就写了 askedAt，下一轮用户随便说句
            //   **无关**的话，`spokeAt > askedAt` 就成立 ⇒ 改验收静默通过（`approvedBy=null`）。
            //   ★ 现在只认两种「有据可查」的批准：
            //     ① 用户对**这张卡**（同一 signature、没过期）在问过之后给过答复；
            //     ② 用户**这句话本身就在要求这次改动**（逐字对上新旧值，见 approvalRequestedByMessage）。
            //   两者都不成立 ⇒ 拒绝，并把卡推出去（下面 deny 分支里写 pending）。
            // ★★★ t125：**自动续轮 / 成员会话**的授权来源是「它接到的任务」，不是「用户发话」——
            //   对它们要求「用户就这次改动点头」是永远满足不了的条件（会把成员锁死成一个文件都改不了）。
            //   所以这条豁免在**最终放行处**也要生效（以前只在 `!spokeThisTurn` 那一支生效，
            //   于是「用户上一轮说过话 + 这一轮自动续轮」就会被新闸误拦）。
            if (agentDrivenSessions.has(sessionId)) {
                try {
                    writeApplyDiagnostic(diagnosticDir, {
                        stage: 'goal-gate',
                        error: new Error(`decision=member-authorized tool=${tool} session=${sessionId} branch=pass-through`),
                    });
                } catch {
     // degrade: 留痕失败不影响放行
                    // 留痕失败不影响放行
                }
                return passGate();
            }
            const spokenText = String(lastUserMessages.get(sessionId) ?? '');
            // ★★★ t125：**非人类回合**（自动续轮 / 宿主注入的消息）本来就没有「用户原话」可对 ——
            //   它的授权来源是任务本身，按老口径放行（这是既有铁律，不许被新闸误伤）。
            if (spokenText.trim() === '') return passGate();
            const answeredCard = previousPending !== null
                && previousSameChange
                && askedAlive
                && spokeAt > previousAskedAt;
            const messageApproves = approvalRequestedByMessage({ spoken: spokenText, targets: changeTargets });
            if (answeredCard || messageApproves) {
                // ★ 一次性消费：批准用掉就清掉，不许留到下一次改动上。
                pendingGoalChanges.delete(sessionId);
                goalChangeApprovedAt.set(sessionId, now);
                return passGate();
            }
            const deniedAt2 = Number(GOAL_CHANGE_DENIED_AT.get(sessionId) ?? 0);
            const alreadyDenied2 = deniedAt2 > 0 && (now - deniedAt2) < GOAL_CHANGE_DENY_WINDOW_MS;
            GOAL_CHANGE_DENIED_AT.set(sessionId, now);
            GOAL_CHANGE_DENIED_AT.set(`${sessionId}:${changeSignature}`, now);
            pendingGoalChanges.set(sessionId, {
                tool,
                objective,
                at: now,
                spokeThisTurn: true,
                askedAt: previousSameChange && askedAlive ? previousAskedAt : now,
                signature: changeSignature,
                targets: changeTargets,
            });
            void Promise.resolve()
                .then(async () => {
                    await ledger.append({
                        goalId: sessionId,
                        revision: await ledger.currentRevision(sessionId),
                        at: now,
                        kind: 'deny',
                        reason: `改范围 / 验收需要用户本人就这次改动点头（本轮用户发过话，但说的不是这件事；`
                            + `${alreadyDenied2 ? '同一轮重复调用' : '第一次问'}）—— 要改的是：${brief}`,
                    });
                })
                .catch((error) => {
                    logger.debug?.(`[${name}] 目标变更拒绝留痕失败: ${error?.message ?? error}`);
                });
            return {
                kind: 'deny',
                reason: '这次改的是**范围 / 验收 / 工作分解**，必须有用户本人就**这次改动**的批准：'
                    + `用户这一轮虽然发过话，但说的不是这件事（我比对了这次要动的：${changeTargets.slice(0, 3).join(' / ') || brief}）。`
                    // ★★★ t129（真机复验挖出的中缺陷）：0.5.0 面板上**没有**那个批准按钮
                    //   （t128 实测：面板 28 个按钮里批准类 0 个）—— 文案不许再把用户领到一条死路上。
                    //   改成事实：模型挂一张**问题卡**（goal_ask），用户回答那张卡、或在对话里点名这次要改什么 ⇒ 放行。
                    + '★ 下一步挂一张**问题卡**给用户：调 goal_ask(action:"ask")，把「这次要改什么、为什么改」写进问题里；'
                    + '放行有两条路：**用户回答那张问题卡**（他的原话就是批准），或者**他在对话里点名这次要改什么**；'
                    + '拿到之后再重试这次调用（同样的参数、一次就会被放行）。'
                    + '★ 模型自己填的 approvedBy 不算批准；**官方 ask_user_question 弹的那张卡也不算**'
                    + '（它不经过本插件的回答路径）—— 闸只认宿主记录的那一份。',
            };
        };
        // ★ 闸定义好了 → 挂到 guard 能看到的那个持有者上（从这里开始硬闸才真正生效）。
        goalChangeGateRef = goalChangeGate;
        // ★★★ t159（F14，§16）：这里原来还有一个「面板/接口点头 → 记一条许可」的回调
        //   （名字已随通道删除，本注释不再写它）—— 面板按钮 2026-11-24 撤掉后再没有任何
        //   发送方，按「删掉机制，连名字一起删」处理。放行只走用户在对话里发话。
        /** 面板读「有没有待点头的变更」（过期的卡不显示 —— 它已经作废了）。 */
        const readPendingGoalChange = (sessionId) => {
            const pending = pendingGoalChanges.get(sessionId) ?? null;
            if (pending === null) return null;
            const askedAt = Number(pending.askedAt ?? 0);
            if (askedAt > 0 && (Date.now() - askedAt) > GOAL_CHANGE_ASK_TTL_MS) return null;
            return pending;
        };
        // ★★★ t159（F14，§16）：那条「点头许可」通道的写侧已删，这里只挂**读侧**。
        //   挂上 = 状态路由拿得到「有没有在等我点头的变更」（面板展示用）。
        readPendingGoalChangeRef = readPendingGoalChange;
        /**
         * 目标变更闸的**诊断读数**（只读，给面板/排查用）。
         *
         * ★ 为什么要这个：闸靠 `agent/inbox/claimed` 判「这一轮用户发过话」，
         *   但**自动续轮**（goal round）本身也是一条投进收件箱的消息 —— 如果它也触发
         *   这个事件，闸就等于在自动轮次里放行，形同虚设。
         *   这个读数让「到底是人发的还是续轮」可以**在真机上直接看出来**，不用猜。
         */
        const goalGateDebug = (sessionId) => {
            const spokeAt = Number(userSpokeAt.get(sessionId) ?? 0);
            return {
                spokeThisTurn: spokeAt > 0,
                spokeAt,
                // ★★★ t163（K14）：这里原来还有一个「有没有许可」的读数（恒 false）——
                //   那张许可表已无写入点，读数没有任何意义，随表一起删（§16）。
                hasPending: pendingGoalChanges.has(sessionId),
            };
        };
        // ★★ t5：诊断读数也挂到外层引用上（同理：它定义在更内层的块里）。
        goalGateDebugRef = goalGateDebug;

        // ── ★★ 审批卡片：待拍板（**选择权在用户手里**）────────────────────────
        //
        // ★ 这就是本插件自己的「ask 通道」，与「目标变更闸」同一条路子：
        //   记一条待拍板 + 拒绝这次调用（fail-closed）+ 说清「选择权在用户」。
        // ★ 为什么不用宿主的审批 ask：本机会话审批策略是 never，宿主会把它
        //   **确定性判成 rejected**，用户根本看不到卡（见上面目标变更闸那段注释，
        //   以及 test/goal-change-gate.test.mjs / test/downgrade-gate.test.mjs 的源码守卫）。
        const approvalPending = new Map();
        /** 面板读「有没有待拍板的越界」（下一单的审批卡用它）。 */
        const readPendingApproval = (sessionId) => {
            const id = String(sessionId ?? '').trim();
            if (id === '') return null;
            return approvalPending.get(id) ?? null;
        };
        /**
         * 用户在审批卡上拍板（下一单的卡片按钮调它）：
         * `'add-to-contract'`（加到契约）| `'not-allowed'`（不许）。
         *
         * ★ 拍板结果**写进账本**（复用账本**已有**的 `userApproved` 字段，账本结构一个字没改）：
         *   事后能查「这次越界问过没有、用户选了哪个」。
         */
        const allowApprovalDecision = (sessionId, choice) => {
            const id = String(sessionId ?? '').trim();
            if (id === '') return { ok: false, error: 'no-session' };
            const pending = approvalPending.get(id);
            if (!pending) return { ok: false, error: 'no-pending' };
            const picked = String(choice ?? '').trim();
            if (picked !== 'add-to-contract' && picked !== 'not-allowed') {
                return { ok: false, error: 'bad-choice' };
            }
            const decided = { ...pending, choice: picked, decidedAt: Date.now() };
            approvalPending.delete(id);
            // 留痕：用户拍板这件事进账本（不 await：闸必须同步返回 deny）。
            void Promise.resolve()
                .then(async () => {
                    await ledger.append({
                        goalId: id,
                        revision: await ledger.currentRevision(id),
                        at: decided.decidedAt,
                        kind: 'deny',
                        reason: `用户在审批卡上拍板：${picked === 'add-to-contract' ? '加到契约' : '不许'}`
                            + `（要问的动作：${pending.tool}；${pending.rule}）`,
                        userApproved: { at: decided.decidedAt, question: String(pending.question ?? '') },
                    });
                })
                .catch((error) => {
                    logger.debug?.(`[${name}] 审批卡拍板留痕失败: ${error?.message ?? error}`);
                });
            return { ok: true, choice: picked, pending: decided };
        };
        // 面板（下一单的审批卡）从服务上取这两条通道。
        service.approvalPending = approvalPending;
        service.readPendingApproval = readPendingApproval;
        service.allowApprovalDecision = allowApprovalDecision;

        // ── 本会话写过的路径（tools/pre-execute） ─────────────────────────────
        //
        // ★ 只从**写文件类**工具里取路径（write / edit / …）；命令类一律不算
        //   （命令里的路径可能是读，也可能是写 —— 猜不得，宁可漏）。
        // ★ 只记路径，**不留参数全文**。
        try {
            if (!gcOff('pre', diagnosticDir)) ctx.on('tools/pre-execute', isolateAsyncHook('tools/pre-execute', async (execution, next) => {
                // ★★★ 2026-11-27（第二处「闸把自己搞死」）：**整个 handler 包一层兜底**。
                //   为什么必须有：这是个 `async` 函数 —— 只要有任何一处漏网（`await` 拒绝、
                //   段与段之间的代码抛错、某个 helper 内部炸了），整条链就会变成
                //   **rejected promise**；宿主拿到 rejected promise 会**中止这次调用**，
                //   表现就是 `Error: tool call aborted before dispatch`，而且因为它是
                //   全局 waterfall，**所有工具会一起中止**。
                //   下面 460 多行虽然每段都写了 try/catch，但「每段都写」不等于「不可能漏」——
                //   真机上漏了一次，整个会话就瘫了。
                //   ★ 口径与 guard 那边、与文件里其它闸完全一致：**闸自己出错按放行**。
                try {
                    return await runPreExecute(execution, next);
                } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    logger.warn?.(`[${name}] pre-execute 自身抛错（按放行处理，绝不让它锁死会话）: ${error?.message ?? error}`);
                    try {
                        writeApplyDiagnostic(diagnosticDir, { stage: 'pre-execute', error });
                    } catch {/* degrade: 诊断写失败不影响放行 */ }
                    return typeof next === 'function' ? next() : undefined;
                }
            }, (execution, next) => (typeof next === 'function' ? next() : execution)));
            /**
             * `tools/pre-execute` 的守卫本体。
             * ★ 用 `async function` 声明（会提升），上面的注册可以先引用它；
             *   同时它留在 `apply` 作用域里，闭包变量照常可用。
             */
            async function runPreExecute(execution, next) {
                // ★★★ t31：新检测器 —— 记「工具调用开始」（工具名 / 参数指纹 / 是否写类 / 是否派活）。
                //   ★ 为什么放在**闸判断之前**：
                //     ① 新检测要的是「这一轮到底动过什么手」，被闸拒掉的调用**也是一次尝试**
                //        （记下来才能判「反复撞同一堵墙」）；
                //     ② 它只读事件、不改任何判定，放最前面不影响下面任何一道闸。
                //   ★ fail-open：检测器出错只 debug，绝不影响闸。
                try {
                    getSentinelRuntime()?.onToolCall(execution);
                } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    logger.debug?.(`[${name}] 新检测器记工具调用失败（不影响闸）: ${error?.message ?? error}`);
                }
                // ★★ 2026-11-10 修 P0-5（用户报 session-554eb0b7：ack 完改目标还是被拦）：
                //   `ask` 的语义就是「我确认过这一轮用户的发言」，它本身就证明用户发过话。
                //   但原来它只清「待对账」标记、**没设 userSpokeAt** ——
                //   于是模型照做了 ack（还回「视为成功」），闸读的标记纹丝不动，照拦不误，死循环。
                // ── ★★ 目标路由闸（2026-11-11 goal-route-gate）────────────────────
                //
                // ★ 为什么放在**最前面**：有「待处理路由」时，这件事比别的都优先 ——
                //   用户这一轮说了句影响目标的话，模型还没处理就去干别的了。
                //
                // ★★★ t148：**出口工具已经不在了**（旧 `goal_route` / `goal_contract` 的
                //   路由动作按 §16 删除）。这道闸现在的真实行为是：
                //   **只记账、不拦**（2026-11-14 起的口径：`routeGateDecision` 末尾返回 null），
                //   轮末按 queue 结算并在下一轮提醒一次 —— 所以「有闸无出口」不会把模型锁死。
                //   下面 `isRouteBlockingTool` 那把尺子**仍被复用**（别处判「有没有副作用」）。
                try {
                    const routeDecision = await routeGateDecision(execution);
                    if (routeDecision) return routeDecision;
                } catch (error) {
     // degrade: ★ 闸自己出错**按放行**（绝不锁死模型 —— 闸不得存在解不开的状态）。
                    // ★ 闸自己出错**按放行**（绝不锁死模型 —— 闸不得存在解不开的状态）。
                    logger.warn?.(`[${name}] 目标路由闸判定失败（按放行处理）: ${error?.message ?? error}`);
                }
                // ★★★ v5（0.5.0）/ P3-1：**路由的出口改成新工具**（施工总纲 §4.6）。
                //   老出口是 goal 的六个路由动作（append / queue / skip / reopen / add / replace），
                //   它们**已随旧工具下线**；现在模型用 4 个新工具表达同一个选择：
                //   · goal_lifecycle(action:"amend")      —— 并入目标 / 整段替换 / 重开（改措辞）；
                //   · goal_note(action:"add")        —— 排队 / 跳过（理由写进 text）；
                //   · goal_milestone(action:"add")   —— 新增一条里程碑。
                //   ★ 模型调了其中任何一个 ⇒ **那句话已经被处理了** ⇒ 待处理路由就地清除
                //     （否则它会一直挂着，轮末被兜底结算成 queue ⇒ 模型的选择被丢掉）。
                try {
                    const routeExitTool = String(execution?.name ?? execution?.tool ?? '').trim();
                    const routeExitAction = String(argsOfExecution(execution)?.action ?? '').trim();
                    const isRouteExit = (routeExitTool === 'goal_lifecycle' && routeExitAction === 'amend')
                        || (routeExitTool === 'goal_note' && routeExitAction === 'add')
                        || (routeExitTool === 'goal_milestone' && routeExitAction === 'add');
                    if (isRouteExit && pendingRoutes.has(sessionIdOf(execution))) {
                        // ★ 这里要的是「**模型处理掉了**」⇒ **drop**（不是兜底结算）：
                        //   兜底结算会写一条 kind='route' / by='auto' 的「模型没有处理这句话」记录
                        //   ⇒ 审计会说假话（模型明明处理过了）。drop 只清会话态，不写那条记录。
                        const sid = sessionIdOf(execution);
                        const route = pendingRoutes.get(sid);
                        pendingRoutes.delete(sid);
                        markRouteHandled(sid, String(route?.key ?? ''));
                        settledRoutes.delete(sid);
                        logger.info?.(
                            `[${name}] 目标路由已处理（${routeExitTool} · ${routeExitAction}）：待处理路由已清除，后续调用恢复正常`,
                        );
                    }
                } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    logger.debug?.(`[dsh-goal-contract] 路由出口结算失败（不影响这次调用）: ${error?.message ?? error}`);
                }
                // ── ★★ 强制打断（2026-11-26 交接文档 2.3）：命中就**拒这一条调用 + 停掉这一轮** ──
                //
                // ★ 位置：在**契约闸（下面的审批卡片闸）判断之前** ——
                //   契约闸那段现有逻辑（file_changed / 路径匹配等）**一行没动**，
                //   这里是**插入**的一段，不改任何既有判定。
                // ★ 形态：返回 `{kind:'deny', reason}` —— 先挡住这次危险调用（工具体不执行）；
                //   ★★ 2026-12-08 起**另外真停这一轮**（`stopTurnOnInterrupt` → 宿主 `agent.cancel`）：
                //   以前只拒一次调用，模型换个参数再试 ⇒ 「强制打断」名不副实（用户已拍板要真打断）。
                // ★ 判定口径：工具连续失败（只读工具排除）/ 循环检测（只读工具**不**排除）。
                try {
                    const interruptVerdict = judgeInterruptCall(execution);
                    if (interruptVerdict) {
                        logger.info?.(
                            `[${name}] 强制打断拦下 ${String(execution?.name ?? execution?.tool ?? '')}`
                            + `（${interruptVerdict.kind} · ${interruptVerdict.count} 次）`,
                        );
                        // ★★ 解封（2026-11-27 修）：**拦下这一条之后立刻清零本会话计数**。
                        //   为什么必须清零：被拦的调用会以 `isError=true` 回到 tools/result，
                        //   而拒绝文案是**恒定**的 —— 于是「参数相同 + 结果相同」既把 loop 判据
                        //   （默认 3 次）喂满、又让失败计数继续叠加，**第 4 次起永久拦死**
                        //   （实测复现：第 4 次 loop(count=3)、第 7 次 toolFail(count=6→7)，
                        //     此后再也不放行 —— 这就是「所有会话动不了」的真因）。
                        //   清零后语义变成「拦一次、重新起算」，绝不是「永久禁止这个工具」：
                        //   真死循环仍然每攒够阈值就被拦一次，只是不再锁死。
                        // ★★ 修 D（2026-12-08，用户原话「这三个强制打断或互相降级到对方那里去，
                        //   而不是分别判断的吗？」）：清零**只清命中的那一个** ——
                        //   以前这里无条件清两个 tracker ⇒ 工具失败命中把循环的窗口也抹了、
                        //   循环命中把工具失败的连续次数也抹了 ⇒ 另一个**永远攒不到阈值**。
                        //   现在按 kind 只清自己的（口径见 resetHitInterruptCounters）。
                        try {
                            const sid = sessionIdOf(execution);
                            const trackers = sid ? interruptTrackerOf(sid) : null;
                            // ★ 只清命中的那一个：toolFail ⇒ 只清 fail；loop ⇒ 只清 loop。
                            resetHitInterruptCounters(trackers, interruptVerdict?.kind);
                        } catch {/* degrade: 清零失败不影响本次拒绝 */ }
                        // ★★ 用户可见的痕迹（2026-12-02，用户原话「强制打断是完全没有提示的」）：
                        //   toolFail / loop 被拦时也写一条**异常提醒**（type=anomaly）——
                        //   和 textRepeat 那条一样，落在面板「异常提醒（纯提醒，不用处理）」那一组，
                        //   前端的常驻状态条读得到（前端那张单负责渲染）。
                        //   ★ 这一层**拿得到 sessionId**：sessionIdOf(execution)（与上面清零用的是同一个取法），
                        //     不需要 onBreak 那条「拿 agent 再反查 sessionId」的路径。
                        //   ★ 写失败**绝不影响拦截本身**：整段 try/catch，失败只 warn。
                        try {
                            await noteInterruptAnomaly(execution, interruptVerdict);
                        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                            logger.warn?.(`[${name}] 强制打断的异常提醒写入失败（不影响拦截）：${error?.message ?? error}`);
                        }
                        // ★★★ 2026-12-08（修 A2，用户拍板「要真打断」）：命中之后**真停这一轮**。
                        //   顺序：**先写账本（用户看得见的原因）→ 再停轮**（反过来用户就只看到「它自己停了」）。
                        //   ★ 为什么不能只拒一次调用：模型收到 deny 会**换个参数再试**
                        //     ⇒ 「强制打断」永远停不下来（加上清零计数，就成了「每隔几次拒一次」）。
                        //   ★ 停轮用的是宿主 `Agent.cancel`（形状与依据见 {@link stopTurnOnInterrupt}）：
                        //     `agent.cancel({kind:'hook', reason}, {keepInbox:true})`。
                        //   ★ 停轮失败**不许连累拦截**：这一段自己 try/catch，失败只 warn，
                        //     deny 照旧返回（闸不得有解不开的状态）。
                        stopTurnOnInterrupt(execution, interruptVerdict);
                        return { kind: 'deny', reason: interruptDenyText(interruptVerdict) };
                    }
                } catch (error) {
     // degrade: ★ 闸自己出错**按放行**（闸不得存在解不开的状态 —— 绝不锁死模型）。
                    // ★ 闸自己出错**按放行**（闸不得存在解不开的状态 —— 绝不锁死模型）。
                    logger.warn?.(`[${name}] 强制打断判定失败（按放行处理）: ${error?.message ?? error}`);
                }
                // ── ★★ 审批卡片闸（三层设计）────────────────────────────────────
                //
                // ① 确定性规则判越界（rules.js 的 classifyToolCallDetail —— 本单只调用）；
                // ② 危险类（动密钥目录 / 删改数据 / 对外发布）→ **直接拒**，
                //    **二审根本不调用**（调用点在下面那段 review 里 —— 危险类在那之前就 return 了）；
                // ③ 二审只回答「要不要弹卡问用户」（critic.js 的 reviewAskDecision）——
                //    它**没有放行权**：说「建议不问」= 交回既有的闸，不是放行。
                //
                // ★ 放在**路由闸之后**（有「待处理路由」时，用户那句话更优先）。
                try {
                    const approvalSession = sessionIdOf(execution);
                    const approvalTool = String(execution?.name ?? execution?.tool ?? '').trim();
                    // ★ 读契约失败**按没有契约处理**（危险类的判定不依赖契约，照样拦得住）。
                    let approvalContract = null;
                    try {
                        approvalContract = approvalSession === '' ? null : await ledger.read(approvalSession);
                    } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                        logger.debug?.(`[${name}] 读目标契约失败（按没有契约处理）: ${error?.message ?? error}`);
                    }
                    const approvalDecision = await approvalCardDecision(
                        {
                            tool: approvalTool,
                            args: argsOfExecution(execution),
                            contract: approvalContract,
                            sessionId: approvalSession,
                        },
                        {
                            logger,
                            review: async (classification) => {
                                // ★ 二审自己也有节流：同一会话、同一越界**不重复问模型**
                                //   （问一百遍也不会有新答案 —— 与软信号二审同一把尺子，
                                //   但**分开建闸**：两个用途各占各的窗口）。
                                const round = sessionRounds.get(approvalSession) ?? 0;
                                const gate = approvalGate.allow({
                                    goalId: approvalSession === '' ? 'default' : approvalSession,
                                    fingerprint: signalFingerprint({
                                        rule: classification.rule,
                                        detail: classification.reason,
                                    }),
                                    round,
                                });
                                if (!gate.allowed) {
                                    logger.debug?.(`[${name}] 越界二审跳过（${gate.reason}）`);
                                    return {
                                        decision: ASK_REVIEW_NO_ASK,
                                        reason: `跳过二审（${gate.reason}）`,
                                        degraded: true,
                                    };
                                }
                                return reviewAskDecision({
                                    classification,
                                    contract: approvalContract,
                                    tool: approvalTool,
                                    llm: serviceOf(ctx, 'llm'),
                                    // 解析后的值盖在上面，但保留别的键（旧配置不丢东西）。
                                    config: { ...(plain?.critic ?? {}), ...criticState },
                                    logger,
                                    sessionId: approvalSession,
                                });
                            },
                            onPending: (item) => {
                                approvalPending.set(item.sessionId, item);
                            },
                            // ★★ 2026-11-14：面板「你这轮说了什么」的数据来源。
                            //   只读那张由 pre-step 人类回合写入的表（模型没有任何写入口）。
                            //   取不到就返回空串，客户端会自己走兜底文案。
                            userQuoteOf: (sid) => lastUserText.get(sid) ?? '',
                        },
                    );
                    if (approvalDecision) return approvalDecision;
                } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    logger.warn?.(`[${name}] 审批卡片闸判定失败（按放行处理）: ${error?.message ?? error}`);
                }
                // ── ★★ t33：无契约会话的「你还没有目标」提醒（**提醒，不是闸**）────────
                //
                // ★ **绝不拦**：这里只**记一个标记**（工具照常执行 ✓）。
                //   标记由下一个模型步的 pre-step 消费 → 往上下文里注入**一次**提醒。
                // ★ 「有副作用」的判定**复用路由闸那把尺子**（isRouteBlockingTool）：
                //   它已经会看只读 shell 命令（Get-ChildItem / git status…）→ 只读不触发 ✓。
                try {
                    const noGoalSession = sessionIdOf(execution);
                    const noGoalTool = String(execution?.name ?? execution?.tool ?? '').trim();
                    if (noGoalSession !== '' && noGoalTool !== ''
                        && noGoalWork.get(noGoalSession) !== true) {
                        const sideEffecting = isRouteBlockingTool(
                            noGoalTool,
                            actionFromExecution(execution),
                            argsOfExecution(execution),
                        );
                        if (sideEffecting) {
                            const contract = await ledger.read(noGoalSession);
                            // ★ 没有契约 = 这个会话干的活没有里程碑、也没有验收 → 记一笔，等着提醒它。
                            if (!contract) noGoalWork.set(noGoalSession, true);
                        }
                    }
                } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    logger.debug?.(`[${name}] 「你还没有目标」标记失败（按不提醒处理）: ${error?.message ?? error}`);
                }
                // ── ★ 目标变更硬闸（2026-11-06 用户口径）─────────────────────────
                //
                // 用户原话：「每次我发消息都要用闸来拦你，但是**是闸来问你，而不是你来问我**；
                //   如有变更你就去弹窗。」
                //
                // ★ 当前事实（2026-11-11 按代码改注释，别照着旧注释去找一张不存在的卡）：
                //   改目标的工具（goal / goal）在真正执行前，闸**一律拒绝**，
                //   返回 `{ kind: 'deny', reason }`（中文原因 +「这次要改的是什么」），
                //   并把这次拒绝**写进账本**（kind='deny'，见下面那个 append）。
                //   **本机不弹审批卡**：审批策略是 `never` 时宿主会把 `{kind:'ask'}` 确定性判成
                //   rejected（见上面 pre-execute 注释），弹了也是「让你去点一个不存在的按钮」。
                //   只保留「待点头」的**读侧**（面板展示）；写侧那条通道已按 t159 删除 ——
                //   它是给「以后真要接审批卡」留的接口，不是现在的路径。
                // ★ 拦截放在 pre-execute 而不是 `ctx.tools.guard`：guard 只能返回拒绝串、拿不到
                //   工具参数（要判断「改的是什么」就得读参数）。
                try {
                    // ★★★ t139：入口名要带上 —— 闸靠它跟另一个入口做「一次调用只评估一次」的交接
                    //   （guard 与 pre-execute 是两道闸、跑同一个函数，而这个函数会消费批准；
                    //   以前两处都评估 ⇒ 第一处把批准用掉、第二处再拒一次 ⇒ 用户批准了也过不去）。
                    goalGateEntryRole = GOAL_GATE_ROLE_PRE_EXECUTE;
                    const decision = goalChangeGate(execution);
                    if (decision) return decision;
                } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    logger.warn?.(`[${name}] 目标变更闸判定失败（按不放行处理）: ${error?.message ?? error}`);
                    return {
                        kind: 'deny',
                        reason: `目标变更闸自身出错了（${error?.message ?? error}）——本次没有改目标。`
                            + '请把这句话原样告诉用户。',
                    };
                }
                // ── ★★ 对账闸（2026-11-11 t2）：**已移除** —— 用户发话后不再拦人、
                //   不再提醒、不再注入【契约对账】、也不再记「没对账」那条欠账。
                //   下面的 try 现在只罩着**降级闸**（那道闸与本次改动无关，仍然生效）。
                try {
                    // ── ★★ t21 降级闸（2026-11-09 用户口径）──────────────────────────────────
                    //   ★ 为什么**不新开监听器**：`ctx.on` 在本机/测试宿主可能是按事件名覆盖式注册，
                    //     再注册一个 `tools/pre-execute` 会把上面那个 handler 顶掉 —— 下游（动作轨迹、
                    //     欠账自动检查、对账闸）全部不跑，表现为「期望 N 条 / 实际 0 条」。
                    //     所以这里只做**一次函数调用**，链的控制权仍归原来那个 handler。
                    //   ★ 返回 deny 而不是 `{kind:'ask'}`：本机会话审批策略是 never 时宿主会把 ask
                    //     确定性判成 rejected（用户看不到卡片），deny + 完整原因 + 账本留痕同样 fail-closed。
                    try {
                        const downgradeDecision = await downgradeGateDecision(execution);
                        if (downgradeDecision) return downgradeDecision;
                    } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                        logger.warn?.(`[${name}] 降级闸判定失败（按不放行处理）: ${error?.message ?? error}`);
                        return {
                            kind: 'deny',
                            reason: '降级闸自身出错了（' + (error?.message ?? error) + '）—— 本次没有改目标。请把这句话原样告诉用户。',
                        };
                    }
                } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    logger.warn?.(`[${name}] 闸判定失败（按放行处理，绝不锁死）: ${error?.message ?? error}`);
                }
                // ── ★★ t52/t53 跨会话写锁闸（任务级单锁；**这里只做一次函数调用**）──────────────
                //   为什么放 pre-execute 而不是 `ctx.tools.guard`：guard 拿不到工具参数，
                //   而锁判定必须读 `file_path`（见本文件 L3766 记的结论）。
                //   ★ 顺序：目标变更闸 → 降级闸 → 对账闸 → **锁闸** → 记写入路径。
                //     锁闸放最后：它最便宜，也最不该抢在契约类闸前面。
                //   ★ 判定自身出错**按放行**（照抄对账闸的写法）：闸坏了绝不把模型锁死。
                //   ★ 非写工具一律放行（没有 file_path 的调用根本不进锁判定）。
                try {
                    const lockSession = sessionIdOf(execution);
                    // ★★ t54 安全阀：**每次写之前**轻量清扫一次（心跳判进程存活）。
                    //   ★ 绝不按「等多久」抢锁：持有者活着就一直等，这条只放「进程没了 / 会话没了」的锁。
                    //   ★ 清扫自身出错按放行（不因为清扫失败就锁死别人）。
                    try {
                        sweepWriteLocks(null);
                    } catch (sweepError) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                        logger.debug?.(`[${name}] 写锁安全阀清扫失败（按放行）: ${sweepError?.message ?? sweepError}`);
                    }
                    const lockPath = writeToolPathOf(
                        String(execution?.name ?? execution?.tool ?? ''),
                        execution?.args ?? {},
                    );
                    if (lockSession !== '' && lockPath !== '') {
                        const action = actionFromExecution(execution);
                        const lockRoot = action.rootTrusted === true && action.cwd !== ''
                            ? action.cwd
                            : (sessionRoots.get(lockSession) ?? '');
                        // ★★★ t150：这里原来是「写文件时自动登记隐式占用」那一段（t62）——
                        //   随占用看板整套一起删除（用户 2026-12-11 授权这次行为变更：
                        //   写文件不再登记占用，也不再提示「别人在改」）。
                        if (lockRoot !== '') {
                            // ★ 任务 id 取得到就用它；取不到就**如实降级为按会话判**（同会话不互锁，所以
                            //   退化成会话级锁仍然安全：不会自己卡自己）。
                            const lockTaskId = String(execution?.taskId ?? execution?.task_id ?? '').trim() || lockSession;
                            const lockDecision = decideWriteLock({
                                sessionId: lockSession,
                                taskId: lockTaskId,
                                member: String(execution?.member ?? execution?.agentName ?? '').trim(),
                                repoRoot: lockRoot,
                                filePath: lockPath,
                            });
                            // ★★★ t150：这里原来是「看板闸」（t56 合并闸 + t62 隐式占用提示）
                            //   整段 —— 读登记表、沿父链判「是不是别人」、把隐式占用与显式 claim 并起来，
                            //   再往简报通道塞一句「这个文件好像有人在弄」。
                            //   用户 2026-12-11 拍板**整套删除**（明确授权的行为变更）：
                            //   写文件不再登记占用、也不再提示「别人在改」。
                            //   ★ 连名字一起删：本注释不写那些旧名字。
                            //   ★ 写锁（下面 `lockDecision` 那段）**没动** —— 它判的是「持有者还在不在」，
                            //     与占用提示不是一回事。
                            if (lockDecision.ok === false) {
                                // ★★ t55：**不再拒绝**（跨会话写同一文件只记账观察，调用照常放行）。
                                //   ★★★ t154：注释里原来的「改用占用看板 / 看板照旧复用」是
                                //   **看板删除前**的口径 —— 现在看板已整套删除，这里只写一条
                                //   观察记录（面板/账本能看见冲突发生过），**不做任何占用登记**。
                                try {
                                    await ledger.append(sessionIdOf(execution), {
                                        kind: 'note',
                                        at: Date.now(),
                                        reason: 'write-lock-observed',
                                        text: `观察：${lockDecision.reason}（t55 起只记账、不拦截）`,
                                    });
                                } catch (ledgerError) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                                    logger.debug?.(`[${name}] 写锁观察留痕失败: ${ledgerError?.message ?? ledgerError}`);
                                }
                            }
                        }
                    }
                } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    logger.warn?.(`[${name}] 写锁闸判定失败（按放行处理，绝不锁死）: ${error?.message ?? error}`);
                }
                // ★★★ t154：这里原来还有「派活那一刻自动登记占用（写进看板）」一整段 ——
                //   看板整套删除后它写的登记**没有任何读者**（读侧随 t148 一起删了），
                //   本单把这最后一段死代码删掉。现在派活**不登记占用**，写文件只按既有权限判定。
                // ★★ t53：任务终结即释放 —— agents-team 把任务标成终态的那次调用，先把它的锁放掉，
                //   把「已释放，可以继续」的通知挂到锁仓里（面板与下一次注入都能看到）。
                try {
                    const terminalStatus = String(execution?.args?.status ?? execution?.args?.state ?? '').trim();
                    const terminalTask = String(execution?.args?.task_id ?? execution?.args?.taskId ?? '').trim();
                    if (terminalTask !== ''
                        && ['completed', 'failed', 'cancelled', 'done'].includes(terminalStatus)) {
                        const released = releaseTaskWriteLock(terminalTask, `任务已终结（${terminalStatus}）`);
                        if (released.length > 0) {
                            logger.info?.(`[${name}] 任务 ${terminalTask} 终结，释放写锁并通知 ${released.length} 个排队方`);
                        }
                    }
                } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    logger.debug?.(`[${name}] 任务终结释放写锁失败（不影响工具调用）: ${error?.message ?? error}`);
                }
                try {
                    const sessionId = sessionIdOf(execution);
                    if (sessionId !== '') {
                        rememberWrite(sessionId, writePathOf(execution));
                        // ★★ v5（P2-2）：② 改到匹配文件 ⇒ 按路径召回。
                        //   ★ 登记在下一个 pre-step 注入（pre-execute 这条链**不能插消息**）。
                        //   ★ 没有匹配路径的 note ⇒ 一条都不插（零注入）。
                        const recallWritePath = writePathOf(execution);
                        if (recallWritePath !== '') {
                            await runNoteRecall({
                                sessionId,
                                event: { path: recallWritePath },
                                turn: currentTurns.get(sessionId) ?? 0,
                            });
                        }
                        // ★★ v5（P2-2）：⑤ 收尾 ⇒ 收尾前把未结 note 汇总（≤300 字，并入收尾清单）。
                        //   ★ 收尾这一路只有 `goal_lifecycle`（4 工具收口之后的现行名）会触发。
                        const recallTool = String(execution?.name ?? execution?.tool ?? '').trim();
                        const recallAction = String(execution?.args?.action ?? '').trim();
                        if (recallAction === 'complete'
                            && recallTool === 'goal_lifecycle') {
                            await runNoteRecall({
                                sessionId,
                                closing: true,
                                turn: currentTurns.get(sessionId) ?? 0,
                            });
                        }
                    rememberAction(sessionId, execution);
                        // ★ 记一条「调用事件」（定位的语料：调用发生过）。
                        rememberEvent(sessionId, {
                            type: 'tool-call',
                            tool: String(execution?.name ?? execution?.tool ?? '').trim(),
                            summary: String(execution?.name ?? execution?.tool ?? '').trim(),
                        });
                        // 工作区根（**只信可信的**：退化根不是会话工作区）。
                        const action = actionFromExecution(execution);
                        if (action.rootTrusted === true && action.cwd !== '') {
                            sessionRoots.set(sessionId, action.cwd);
                        }
                    }
                } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    logger.debug?.(`[${name}] 记录写入路径失败（不影响工具调用）: ${error?.message ?? error}`);
                }
                return typeof next === 'function' ? next() : undefined;
            }
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            logger.warn?.(`[${name}] 写入路径归属挂不上: ${error?.message ?? error}`);
        }

        // ── ★★ t20 降级问人通道（2026-11-09 用户口径）──────────────────────────
        //   「降级需要人类许可；人类连着 N 轮没回应，就把别的目标先做完、最后统一汇报」。
        //
        // ★ 职责划分（本仓注释已给结论：`tools/pre-execute` 是**可扩展 waterfall**，
        //   任何监听器都能放行，所以它**不是**硬边界）：
        //     · **问人** → 只能放 pre-execute（`ctx.tools.guard` 只能返回拒绝串，问不了人）
        //     · **硬拦截** → 在工具层 `tools.js` 的 handleAmend（未许可的降级一律拒）
        //   也就是说：即使本 handler 被别的监听器翻掉，工具层仍会拒 —— 这里只负责「问」。
        // ★★ t41（t19 审查 F4 / AC4）：`GOAL_DOWNGRADE_PENDING_ROUNDS`（降级问人的轮次上限）
        //   在**降级闸被用户拍板删掉**（2026-11-27「降级的闸不要了」）之后**再没人用** ⇒ 死常量，删掉。
            const downgradeGateDecision = async (execution) => {
                const tool = String(execution?.name ?? execution?.tool ?? '').trim();
                if (tool !== 'goal_lifecycle') return null;
                const sessionId = sessionIdOf(execution);
                if (sessionId === '') return null;
                let args = execution?.arguments;
                if (typeof args === 'string') {
                    try { args = JSON.parse(args); } catch {/* degrade: 读不到 ⇒ 这一格按兜底值继续（降级） */  args = {}; }
                }
                const patch = {};
                for (const field of ['objective', 'allow', 'deny', 'acceptance', 'milestones']) {
                    if (args && args[field] !== undefined) patch[field] = args[field];
                }
                if (Object.keys(patch).length === 0) return null;
                let before = null;
                try { before = await ledger.read(sessionId); } catch {/* degrade: 读不到 ⇒ 这一格按兜底值继续（降级） */  before = null; }
                if (!before) return null;
                const reasons = contractDowngradeReasons(before, { ...before, ...patch });
                if (reasons.length === 0) return null;
                // ★★ 2026-11-14 用户拍板：降级**不再拦截**（原话「再把降级判断去掉，
                //   降级的闸不要了，误判率太高了」；口径同 tools.js 的 handleDeclare / handleAmend）。
                //   这道 pre-execute 闸以前会把 goal 挡在门外，要等用户去面板点
                //   去面板点头、或者在闸问过之后再说一句话才放行 —— 而误判来源是判定
                //   口径本身（改一句措辞、调一个里程碑 id、两条验收合一条都会被判降级），
                //   于是每次正常改目标都要多走一轮人机往返。
                //   ⇒ 这里**直接放行**：算出来的原因不再用于拦人。
                //   ★ 2026-11-27 用户要求「去掉这个死代码」：原来下面还留着
                //     许可查询 / 轮次兜底 / 返回 deny 的**整段死代码**（return 之后永不执行），
                //     已整段删除，只留下面这一句放行。
                //     要恢复降级闸：把这段判断写成真正的拦截逻辑（不能只是补回旧代码 ——
                //     旧代码的判定口径被用户判为误判率太高，恢复前先重新设计判据）。
                //   ★ 记账与浮窗提示由账本与面板另一条路负责，不依赖这个函数。
                return null;
            };

        // ── 本会话失败的工具调用（tools/result） ─────────────────────────────
        //
        // ★ 签名 `(exec, result)`：result = {content, isError, meta?, value}。
        //   这里**只记工具名与时刻**（不留参数原文、不留结果全文）。
        // ★ ★ 失败原因要**取人话**（toolFailureText）：工具返回的 content 常常是对象，
        //   直接 String 会变成 "[object Object]" —— 那样一条都判不出「被拒绝」。
        // ★ 成功的调用也要记：同一个工具失败之后又成功了 → 那次失败**不算欠账**。
        try {
            ctx.on('tools/result', (execution, result) => {
                // ★★★ t31：新检测器 —— 记「工具调用结果」（成功与否 / 结果指纹 / 报错签名）。
                //   ★ 放在最前面、且**先用 sessionId 早退之前**：检测器自己会取会话 id，
                //     而老逻辑的 `sessionId === ''` 早退是老爷子的降级口径，不该连带饿死新检测器。
                //   ★ fail-open：出错只 debug。
                try {
                    getSentinelRuntime()?.onToolCall(execution, result);
                } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    logger.debug?.(`[${name}] 新检测器记工具结果失败（不影响这一轮）: ${error?.message ?? error}`);
                }
                try {
                    const sessionId = sessionIdOf(execution);
                    const tool = String(execution?.name ?? execution?.tool ?? '').trim();
                    // ★★★ t35（口径与实现对齐，纯注释）：接线层「取不到会话 id 的调用不计数、直接放行（fail-open，不误伤）」——
                    //   就是这一行早退：'' 的失败不喂给 failCounter（也不 reset），guard 那边查不到桶 ⇒ 放行。
                    //   ⇒ 零件层的兜底桶 {@link FAIL_COUNTER_FALLBACK_SESSION} 在接线层走不到（只在直接调用 createFailCounter 时用）。
                    if (sessionId === '' || tool === '') return;
                    if (result?.isError !== true) {
                        rememberSuccess(sessionId, tool);
                        // ★★ t34：记「这一轮有没有新的写入 / 新的 ask 挂起」
                        //   （空转哨兵的「连续无进展轮数」要用；口径见 measureIdleNoProgress）。
                        try {
                            noteIdleToolActivity(sessionId, tool, execution);
                        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                            logger.debug?.('[' + name + '] 记工具进展失败（不影响判定）: ' + (error?.message ?? error));
                        }
                        // ★★ 失败计数器接线（**成功**分支）：成功一次就清零。
                        //   ★ 这是「不许拦死正常干活」的底线那条：失败 5 次 + 成功 1 次 + 失败 1 次 = 不拦。
                        // ★★★ t32：按会话隔离 —— 成功清零只清「这个会话的这个工具」（不再清到别的会话头上）。
                        failCounter.reset(sessionId, tool);
                        // ★★ 2026-11-25：模型**真的动了目标或里程碑** → 下一轮提醒一次「用表格汇报」。
                        //   放在成功分支里：失败调用不算进度，不该触发这条提醒。
                        if (GOAL_UPDATE_TOOLS.includes(tool)) goalUpdateTips.add(sessionId);
                        // ★★ 2026-11-26：**调整记录落盘**（把 `writeChangelogDoc` 接上线）。
                        //   ★ 为什么在这里写：
                        //     这里是**台账真的变了之后**的第一个公共点 —— 工具已经成功返回，
                        //     账本里的 `declare` / `amend` 已经写进去了（`ledger.append` 在工具内部 await 过）。
                        //     写在工具实现里要改 src/tools.js，写在状态路由里要改 src/state-route.js，
                        //     而本单只许改 src/index.js —— 这里正好是**不改别处就能接上**的点。
                        //     而且它**一次覆盖全部写入口**（goal_lifecycle / goal_milestone），
                        //     将来再加新的契约类工具，只要加进 CHANGELOG_SYNC_TOOLS 就行。
                        //   ★ 为什么不每次请求都写：
                        //     写盘是纯 IO（读盘 + 比对 + 临时文件 + 改名），每个请求都写一遍纯浪费，
                        //     还会让文件 mtime 乱跳（面板按 mtime 判「文档是不是过期」）。
                        //     所以**只在契约类工具成功后**触发，而且 `syncChangelogDoc` 内部
                        //     还会**再做一次内容比对**：内容一样 → 一个字节都不写（幂等）。
                        //   ★ 失败绝不影响主流程：fire-and-forget，`syncChangelogDoc` 整块 try/catch，
                        //     只 `logger.warn` —— 写不出调整记录不该让 `goal_lifecycle` 报错。
                        // ★★ task-A-4：按 **action** 判（goal_lifecycle 里只有 declare / amend 改契约）
                        //   —— 光按工具名判会让 complete 白落一次盘。
                        //   ★ t154：`abandon` 动作已不存在，别按它判。
                        // ★★ v5（P3-3）：**收尾清单**（一次，≤300 字）—— 目标完成 + 欠账 + 未结 note。
                        //   ★ §5.2 第 4 条：这是**唯一**允许的「目标完成 / 欠账汇总」出口（并成一份）。
                        //   ★ 判定：工具成功 + action=complete ⇒ 下一轮 pre-step 注入一次（落盘去重）。
                        try {
                            const closeArgs = toolCallArgs(execution);
                            if (tool === 'goal_lifecycle' && String(closeArgs?.action ?? '').trim() === 'complete') {
                                closingListPending.set(sessionId, true);
                            }
                        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                            logger.debug?.(`[${name}] 收尾清单判定失败（不影响这一轮）: ${error?.message ?? error}`);
                        }

                        if (shouldSyncChangelog(tool, toolCallArgs(execution))) {
                            void syncChangelogDoc(sessionId, ledger, { pluginRoot: PLUGIN_ROOT, logger });
                        }
                        return;
                    }
                    const failureText = toolFailureText(result).slice(0, 200);
                    rememberFailure(sessionId, tool, failureText);
                    // ★★ 失败计数器接线（**失败**分支）：与上面用的是**同一个**判定（result.isError），
                    //   不另造一套 result 钩子 —— 两套判定迟早数错（数出来的次数跟模型看到的对不上）。
                    // ★★★ t32：按会话隔离 —— 失败计数记到「这个会话的这个工具」上（sessionId 已在上面取过）。
                    failCounter.countUp(sessionId, tool);
                    // ★ 轮次控制（契约第⑩条）：记一条「这个指纹在第几轮失败过」。
                    //   判定不在这里做（这里不知道配置，也不该在工具结果回调里插话），
                    //   只在 pre-step 里算 —— 见下面的 detectStuck 调用。
                    // ★★ 2026-11-06 修（P1 的另一半）：「用户主动要求继续规划」**不算模型卡住**。
                    //
                    //   exit_plan_mode 被回 "The user chose to keep planning" 时，isError 为真，
                    //   但那不是工具坏了、也不是模型绕不出来 —— 是**用户在看计划、想改**，
                    //   宿主把「继续规划」当成一次未通过。这属于正常的人机往返。
                    //
                    //   以前这种情况会被记成「同一指纹连续失败」，两轮之后触发【轮次控制】
                    //   写一条「同一个问题已经连续 2 轮没有进展（工具：exit_plan_mode）」的欠账 ——
                    //   用户看到的是「我明明在改计划，插件却说模型卡住了」，纯属误报。
                    //   真机实录（session-5b8eac86）：连试三次 keep planning 就被判卡住。
                    //
                    //   判据：工具是 exit_plan_mode 且失败文本里明确写着 keep planning。
                    const userDriven = /keep planning|user chose to keep/i.test(failureText);
                    try {
                        const fingerprint = userDriven ? '' : stuckFingerprint(tool, failureText);
                        if (fingerprint !== '') {
                            const records = stuckRecords.get(sessionId) ?? [];
                            records.push({ fingerprint, turn: currentTurns.get(sessionId) ?? -1 });
                            // 只留最近 40 条，别让长会话把内存撑起来
                            stuckRecords.set(sessionId, records.slice(-40));
                        }
                    } catch {
     // degrade: 记录失败不影响主流程
                        // 记录失败不影响主流程
                    }
                    // ★ 记一条**检索事件**（定位的语料）：失败的结果带错误类别与目标特征。
                    rememberEvent(sessionId, {
                        type: 'tool-result',
                        tool,
                        summary: failureText,
                        errorClass: classifyErrorClass(failureText),
                        targets: extractTargetHints(failureText),
                    });
                } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    logger.debug?.(`[${name}] 记录失败工具调用失败（不影响宿主）: ${error?.message ?? error}`);
                }
            });
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            logger.warn?.(`[${name}] 失败工具调用记录挂不上: ${error?.message ?? error}`);
        }

        // ── ★★ 强制打断 · 记录一次工具调用（tools/post-execute）───────────────
        //
        // ★ 为什么用 post-execute 而不是 tools/result：post-execute 拿到的是**这次调用的
        //   权威结果**（{content, isError, error?, meta?, value?}），跟模型看到的完全一致。
        //   两个钩子都会触发，但**只有这里**能拿到「这次调用刚跑完」这个时点。
        // ★ ★ 必须 `return next()`：不接住 next 就会把工具执行链断掉
        //   （后面的监听器跑不到，工具结果也发不出去）。
        try {
            ctx.on('tools/post-execute', isolateAsyncHook('tools/post-execute', async (exec, result, next) => {
                try {
                    recordInterruptCall(exec, result);
                } catch (error) {
     // degrade: 记录失败**绝不影响**工具执行（只读日志）。
                    // 记录失败**绝不影响**工具执行（只读日志）。
                    logger.debug?.('[' + name + '] 强制打断记录失败（不影响工具执行）: ' + (error?.message ?? error));
                }
                // ── ★★ 事件驱动：目标状态真变了 → 往会话里写一条状态事件 ──────────
                //   ★ 为什么在这里：post-execute 是「这次工具刚跑完」的唯一时点；
                //     状态没变时 publisher 自己按指纹跳过（不会每个调用都写一条）。
                //   ★ 失败绝不影响工具执行（内部全部 catch）。
                try {
                    const changedTool = String(exec?.name ?? exec?.tool ?? '');
                    const okResult = !result || result.isError !== true;
                    if (GOAL_DEBUG_ENABLED && GOAL_UPDATE_TOOLS.includes(changedTool)) {
                        console.log(
                            `[task85-probe] post-execute tool=${changedTool} okResult=${okResult}`
                            + ` execKeys=${Object.keys(exec ?? {}).join(',')}`
                            + ` agentId=${String(exec?.agent?.id ?? '')}`
                            + ` agentKeys=${Object.keys(exec?.agent ?? {}).join(',')}`,
                        );
                    }
                    if (okResult && GOAL_UPDATE_TOOLS.includes(changedTool)) {
                        // ★★ 会话 id **不在 `exec.sessionId` 上** —— 宿主的 `ToolExecution` 定义
                        //   （`@deepseek-ai/dsh-tool-cordis` 的 api-catalog）里
                        //   `ToolExecutionInput` 只有 `callId / name / arguments / agent / …`，
                        //   **没有 sessionId**；会话 id 在 `exec.agent` 上
                        //   （宿主 `Agent` 的定义就是 `{ readonly id: SessionId }`）。
                        //   ⇒ 原来写 `exec?.sessionId` 永远是空串 ⇒ **发布器压根没被调用**
                        //   ⇒ 状态事件从来没写进会话日志（面板不跟着变就是从这儿来的）。
                        //   口径与本仓 tools.js 的 `agentIdCandidates` 一致（agent 优先）。
                        const evtSid = String(
                            exec?.agent?.id
                            ?? exec?.agent?.session?.id
                            ?? exec?.sessionId
                            ?? '',
                        ).trim();
                        if (evtSid !== '') {
                            void publishGoalContractState(evtSid)
                                .then((published) => {
                                    // ★★★ t147：默认不打（见 GOAL_DEBUG_ENABLED）。
                                    if (GOAL_DEBUG_ENABLED) {
                                        console.log(`[task85-probe] publish tool=${changedTool} sid=${evtSid} result=${JSON.stringify(published)}`);
                                    }
                                    // ★ 只在**该写却没写**时喊（'unchanged' 是正常的：状态没变）。
                                    if (published?.appended === true) return;
                                    if (published?.reason === 'unchanged') return;
                                    logger.warn?.(
                                        `[${name}] 状态事件**没写进会话**（面板会停在旧数据）：`
                                        + `tool=${changedTool} sessionId=${evtSid} reason=${published?.reason ?? 'unknown'}`,
                                    );
                                })
                                .catch((e) => {
                                    // ★★ task-99：发布 promise 被拒 ⇒ 异常原文**必须落盘**
                                    //   （logger.debug 在托管 web 实例一行都不落盘）。
                                    logger.warn?.('[' + name + '] 状态事件发布失败: ' + (e?.message ?? e));
                                    writePublishDiagnostic(diagnosticDir, {
                                        stage: 'publish-rejected',
                                        error: e,
                                        detail: `[dsh-goal-contract] 状态事件发布失败 sessionId=${evtSid} tool=${changedTool}`,
                                    });
                                });
                        } else {
                            logger.warn?.(
                                `[${name}] 状态事件**没写进会话**（拿不到会话 id）：tool=${changedTool}`
                                + '（宿主给的是 exec.agent.id，不是 exec.sessionId）',
                            );
                        }
                    }
                } catch (error) {
     // degrade: ★★ task-99：异常原文**必须落盘**（logger.debug 在托管 web 实例一行都不落盘）。
                    // ★★ task-99：异常原文**必须落盘**（logger.debug 在托管 web 实例一行都不落盘）。
                    logger.warn?.('[' + name + '] 状态事件发布失败（不影响工具执行）: ' + (error?.message ?? error));
                    writePublishDiagnostic(diagnosticDir, {
                        stage: 'publish-hook-threw',
                        error,
                        detail: `[dsh-goal-contract] 状态事件发布钩子抛异常（不影响工具执行）`,
                    });
                }
                return typeof next === 'function' ? next() : undefined;
            }, (_exec, result) => result));
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            logger.warn?.(`[${name}] 强制打断记录钩子挂不上: ${error?.message ?? error}`);
        }

        // ── 信号③：turn 结束（**只记不拦**） ─────────────────────────────────
        //
        // ★ turn 结束时跑一遍**五个客观自动检查项**，把新发现的候选欠账记进账本。
        //   **只记不拦**：这一轮照常结束（硬拦只有 goal_complete 与归档两处）。
        try {
            // ── ★ 用户发来消息 → 记「这一轮用户发过话」（目标变更闸靠它判）──────
            //
            // ★ 为什么用 `agent/inbox/claimed`：宿主定义它就是「一条消息离开收件箱、
            //   进入本回合」的那一刻 —— 正好等于「用户发了话」。回合结束（turn-stopping）
            //   时清掉，所以这个标记**只代表当前这一轮**，下一轮要重新挣。
            try {
                // ★ 台账已提到函数体顶层（与 userSpokeAt 同层）——
                //   它必须被目标变更闸读到，放这里的内层块只有本块可见（曾因此抛 ReferenceError）。
                ctx.on('agent/inbox/claimed', (payload) => {
                    try {
                        const sessionId = sessionIdOf(payload);
                        // ★ 2026-11-07 删掉临时取证代码：它的结论已经写进下面 2990-2993 的注释
                        //   （只有 source.kind === 'user' 才算人）。留着它每轮都往 apply-error.log 里刷一条，
                        //   真机实测把日志刷到了 1.4 MB —— 诊断价值已经榨干，删。
                        // ★ 真机实测到的三种来源（2026-11-06，直接从诊断文件读出来的）：
                        //     {"kind":"user", rpcId, clientTimeZone}                 ← 真人发话
                        //     {"kind":"goal", goalId, revision, round}               ← 自动续轮
                        //     {"kind":"continuum", form:"notice", summary}           ← 重启后自动续接
                        //   结论：**只有 kind === 'user' 才算人**。
                        //   自动续轮与重启通知都会被当成"用户发话"，这正是闸拦不住的根本原因。
                        const sourceKind = String(payload?.message?.source?.kind ?? '');
                        if (sessionId !== '') {
                            if (sourceKind === 'user') {
                                userSpokeAt.set(sessionId, Date.now());
                            } else if (sourceKind !== 'goal' && sourceKind !== 'continuum') {
                                // 既不是人、也不是「续轮/重启通知」⇒ 任务派发类 ⇒ 代理驱动会话。
                                // ★ 必须把 goal / continuum 排除掉：否则**每个会话**在重启后都会收到
                                //   continuum 通知而被误判成成员会话，硬闸就形同虚设（本机实测过）。
                                agentDrivenSessions.add(sessionId);
                            }
                        }
                    } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                        logger.debug?.(`[${name}] 记录「用户发话」失败: ${error?.message ?? error}`);
                    }
                });
            } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                logger.warn?.(`[${name}] 「用户发话」监听挂不上: ${error?.message ?? error}`);
            }

            // ★★ 承诺取证的数据源（2026-11-06，契约第⑥条真正落地的地方）。
            //
            //   官方契约（cordis_inspect 查证）：
            //     agent/pre-step      → payload.messages: UserMessage[]   （只有用户消息）
            //     agent/turn-stopping → payload: { agent, turn, signal }  （没有消息）
            //     agent/assistant-stream → payload: { agent, frame }      ← **模型输出在这里**
            //
            //   所以：边流边攒，回合结束时一次性扫。
            //
            //   ★ frame 的内部字段名没有公开契约细节，这里按「所有可能带文本的字段」
            //     防御式提取，而不是猜一种形状（猜错就会静默抓不到）。
            ctx.on('agent/assistant-stream', (payload) => {
                // ★★ 承诺取证的数据源（契约第⑥条）。
                //
                //   ★ 2026-11-06 真机实测的结论（三轮日志一致，不要再猜）：
                //     `agent/assistant-stream` 每轮只发 3 个帧 ——
                //       start  [type, attemptId, revision, turn, step]
                //       chunk  {type:'block-start', index, blockType}  ← 只有块边界
                //       end    [type, attemptId, revision, index, outcome]
                //     **流里没有文本内容**。同时 `pre-step` 的 messages 类型是 `UserMessage[]`
                //     （只有用户消息）、`turn-stopping` 的 payload 只有 {agent,turn,signal}、
                //     Service 目录里没有会话服务、`agent.session` 只有 id。
                //
                //   ★★ 2026-11-26 **复核**：上面这段结论**一半对一半错**，此处更正（别再照抄旧结论）：
                //     · 对的一半：`agent/assistant-stream` 确实**只发结构帧、没有文本** ——
                //       想靠「边流边攒文本」这条路取模型输出，走不通。
                //     · **错的一半**：「当前版本的 DSH 没有向插件暴露模型输出了什么」——
                //       **这句是错的**。同一个文件下面约 30 行的 `session/event` 监听器
                //       （见本文件 `ctx.on('session/event', (session, event) => …)`）**拿得到全文**：
                //       事件类型 `assistant/message`，文本在 `event.data.message.content`
                //       的 text 块里（官方插件 dsh-plugin-feishu-im/lib/notify.js 的
                //       `assistantText()` 就是这么取的；本插件用
                //       `textOfAssistantData()`（src/sessionlog.js）取同一份东西）。
                //     ⇒ **本插件的「文本重复」检测器（第三个检测器）用的就是 `session/event`
                //       的 `assistant/message`，不是 `assistant-stream`。**
                //   ★ 这段 `assistant-stream` 监听器**保留**：一旦宿主未来的版本开始往 frame
                //     里带文本，它会自动开始工作（递归提取对任意形状都成立）。
                try {
                    const sessionId = sessionIdOf(payload);
                    if (sessionId === '') return;
                    const frame = payload?.frame;
                    if (!frame || typeof frame !== 'object') return;
                    // 递归收集所有层级的非空字符串（跳过纯元信息键）。
                    // 当前版本收集到的永远是空串 —— 这正是「流里没有文本」的体现。
                    const FRAME_SKIP_KEYS = new Set([
                        'type', 'attemptId', 'revision', 'index', 'time',
                        'turn', 'step', 'role', 'outcome', 'blockType',
                    ]);
                    const collectText = (value, depth = 0) => {
                        if (depth > 5) return [];
                        if (typeof value === 'string') return value === '' ? [] : [value];
                        if (Array.isArray(value)) {
                            return value.flatMap((item) => collectText(item, depth + 1));
                        }
                        if (value && typeof value === 'object') {
                            const out = [];
                            for (const [key, inner] of Object.entries(value)) {
                                if (FRAME_SKIP_KEYS.has(key)) continue;
                                out.push(...collectText(inner, depth + 1));
                            }
                            return out;
                        }
                        return [];
                    };
                    const text = collectText(frame).join('');
                    if (text === '') return;
                    const prev = assistantBuffers.get(sessionId) ?? '';
                    assistantBuffers.set(sessionId, (prev + text).slice(-ASSISTANT_BUFFER_MAX));
                } catch {
     // degrade: 累积失败不影响主流程（下一帧继续）
                    // 累积失败不影响主流程（下一帧继续）
                }
            });

            // ★★ 模型输出的**实时**来源（2026-11-06 调研发现，比读文件好得多）：
            //
            //   官方事件目录里 `session/event` 的定义是
            //     「Post-commit, fire-and-forget append feed」
            //     signature: (session: Session, event: SessionEvent)
            //   —— 也就是说**每条会话事件提交后都会推一次**，包括 `assistant/message`。
            //
            //   对比之前「回合结束时去读 38MB 的 session.v4.jsonl.zstd」：
            //     · 那个方案依赖 turn-stopping 真的按我以为的时机触发；
            //     · 还要解压 100MB、花 175ms；
            //     · 而且文件是追加写的，末行可能不完整。
            //   用 session/event 则：实时、零解压、依赖官方契约。
            //
            //   ★ 保留读文件那条路作为 fallback（见 turn-stopping）：万一这个事件在某些
            //     部署形态下不可用，仍然能从磁盘补回来。
            // ── ★★ 强制打断 · 第三个检测器：文本重复（2026-11-26 交接文档 2.3 第 3、4 条）──
            //
            // ★ 这一段回答一个具体的问题：**agent 从哪拿？**
            //   `session/event` 的签名是 `(session: Session, event: SessionEvent)` ——
            //   第一个参数是**会话对象**（有 `id` / `header` / `snapshotEvents()`），
            //   **它本身不挂 agent**（挂 agent 的是持有 session 的那一侧，反过来指会成环）。
            //   宿主给 agent 的正规入口是 **`agents` 服务**（按会话 id 取）：
            //     · dsh-plugin-feishu-im/lib/inbound.js:435 → `ctx.get('agents')?.get?.(sessionId)`
            //     · @michengai/dsh-archive-manager/lib/session-move.js:100 → `ctx.agents?.get?.(sessionId)`
            //     · 本插件自己的会话谱系解析（src/index.js 里 `agents.get(cursor)`）也是同一套
            //   ⇒ **主路 = `agents.get(session.id)`**；
            //     兜底 = `session.agent`（万一宿主哪天直接给了就用它 —— 先验 `cancel` 是不是函数）。
            //
            // ★ 拿不到 agent 时**只 warn、不抛错**：宁可漏拦，也不能让插件崩。
            const resolveAgentOfSession = (session, sid) => {
                try {
                    const direct = session?.agent;
                    if (direct && typeof direct.cancel === 'function') return direct;
                    const agents = resolveAgentsService();
                    if (agents && typeof agents.get === 'function') {
                        const found = agents.get(sid);
                        if (found && typeof found.cancel === 'function') return found;
                    }
                    return null;
                } catch {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
                    return null; // 绝不抛错
                }
            };

            /**
             * 文本重复命中 → **真打断**这一轮。
             *
             * @param {any} session `session/event` 的第一个参数（会话对象）。
             * @param {string} sid 会话 id。
             * @param {string} text 本次 assistant 消息的全文。
             * @returns {void}
             */
            const interruptOnTextRepeat = (session, sid, text) => {
                try {
                    // ★ 配置**实时读** stuckState.interrupt.textRepeat（改设置不用重启）。
                    const raw = (stuckState && typeof stuckState.interrupt === 'object' && stuckState.interrupt)
                        ? stuckState.interrupt : {};
                    const textRepeat = (raw.textRepeat && typeof raw.textRepeat === 'object') ? raw.textRepeat : {};
                    // ★ 只有**显式 true** 才算开（2026-11-27 改口径：默认关，
                    //   与 src/stuck.js 的默认值一致；老配置 / 缺值一律当关）。
                    if (textRepeat.enabled !== true) return;
                    const rawMax = Number(textRepeat.max);
                    const max = (Number.isFinite(rawMax) && rawMax >= 1)
                        ? Math.floor(rawMax)
                        : DEFAULT_TEXT_REPEAT_MAX;
                    const verdict = detectAssistantTextRepeat(text, { enabled: true, max });
                    if (!verdict || verdict.repeated !== true) return;
                    const agent = resolveAgentOfSession(session, sid);
                    if (!agent) {
                        logger.warn?.(`[${name}] 文本重复已命中，但拿不到 agent，没能打断（宁可漏拦也不崩）：${verdict.reason ?? ''}`);
                        return;
                    }
                    // ★★★ 2026-11-27（用户定稿要求）：**不许静默停**。
                    //   必须先把「因为什么被停」写进会话、让用户在界面上看得到，再执行取消。
                    //   ★ 顺序不能反：cancel 之后这一轮就结束了，再写什么都没人看见。
                    //   ★ 写失败也不许影响「停」本身（用 try/catch 包住，只 warn）。
                    const noticeText = '【轮次控制 · 已停止本轮】\n'
                        + `原因：文本重复 —— ${verdict.reason ?? '同一段内容连续重复'}\n`
                        + '这是「轮次控制」里的强制打断触发的（设置页「轮次控制」卡 · 文本重复那一项）。\n'
                        + '\n'
                        + '★ 请你先核实：刚才那段输出确实是没意义的死循环，而不是我在正常复述或贴表格。\n'
                        + '\n'
                        + '★ 如果确认没问题、想继续：\n'
                        + '  · 回一句「继续」即可 —— 这一轮已经停下，你这条消息会开新的一轮接着做；\n'
                        + '\n'
                        + '★ 关闭检测器**不是模型能自行决定的事**：\n'
                        + '  · 只有用户本人能在设置页把它关掉；\n'
                        + '  · 如果你认为这是误拦，只能向用户说明情况、请他决定，\n'
                        + '    不得自行用任何方式（改设置 / 改配置文件 / 绕过工具）关掉或削弱它。';
                    try {
                        const noticeId = randomUUID();
                        // ★ 宿主的形状是 `session.append(type, data, ...opts)` —— 第一个参数
                        //   **必须是字符串**。（原来这里传对象 `{id, type, data}`：宿主把它当成
                        //   「批量追加的入参数组」⇒ 一条都没写、也不报错 ⇒ 这条说明从来没落过盘。）
                        // ★ `user/message` 的 data **就是消息本身**（不是 `{message: {...}}`）——
                        //   宿主自己的写法（dsh-agent-loop/src/agent.ts）：
                        //   `this.session.append('user/message', message, { surfaceOp: 'append' })`
                        //   宿主取值也是 `case "user/message": return event.data;`。
                        // ★ 消息 id 放**消息自己的 id 字段**（`data.id`）—— 宿主事件**没有 id 字段**，
                        //   事件的唯一标识是宿主分配的 seq。
                        const appended = session.append('user/message', {
                            id: noticeId,
                            role: 'user',
                            source: { kind: 'system' },
                            content: [{ type: 'text', text: noticeText }],
                        });
                        if (appended && typeof appended.catch === 'function') {
                            appended.catch((e) => {
                                logger.warn?.(`[${name}] 停止原因写入会话失败（不影响停止）：${e?.message ?? e}`);
                            });
                        }
                    } catch (e) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                        logger.warn?.(`[${name}] 停止原因写入会话失败（不影响停止）：${e?.message ?? e}`);
                    }

                    // ★★ 2026-11-27 改口径：**这里不再 cancel**。
                    //   实测「先写说明再 cancel」＝用户只看到会话突然停了：
                    //     · DSH 0.1.7 起聊天区不渲染 context 类消息，说明写了也看不见；
                    //     · cancel 让回合以「中止」收尾，不是正常结束，没有结束痕迹。
                    //   真正的「停」已挪进 llm/stream 里截断流（src/stream-breaker.js），
                    //   回合会以 completed 正常收尾、会话保持可用、可直接继续。
                    //   这里保留判定与写说明，只为在**流内截断没能生效**时仍留下可查的痕迹；
                    //   绝不在此处 cancel —— 那正是「静默停止」的来源。
                    logger.info?.(`[${name}] 文本重复已命中（停机由流内截断负责，此处只记录）：${verdict.reason ?? ''}`);
                } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    logger.warn?.(`[${name}] 文本重复检测失败：${error?.message ?? error}`);
                }
            };

            // ══════════════════════════════════════════════════════════════════
            // ★ 2026-11-27（用户定稿）：③ 文本重复的「停」改走 llm/stream 截断
            //   —— 回合以 completed 正常收尾、会话存活可直接继续；不再用 agent.cancel。
            //   为什么必须换：DSH 0.1.7 起聊天区不渲染 context 类消息，cancel 之前
            //   写的那条说明用户根本看不见，于是体感就是「它自己停了」（静默停止）。
            //   判据复用同一套 detectAssistantTextRepeat，不另写一份。
            //   配置**实时读**（改设置不用重启）；关着的时候 judge 一律返回 null，
            //   等于监听器全程放行、零副作用。
            // ══════════════════════════════════════════════════════════════════
            try {
                const readTextRepeatConfig = () => {
                    const raw = (stuckState && typeof stuckState.interrupt === 'object' && stuckState.interrupt)
                        ? stuckState.interrupt : {};
                    return (raw.textRepeat && typeof raw.textRepeat === 'object') ? raw.textRepeat : {};
                };
                // ★★★ 2026-11-28（用户原话：「代码原本的设计是拦截了要暴露在前端」）：
                //   文本重复被拦下时，除了给模型发纠偏提示，还要给**用户**留一条看得见的痕迹。
                //   病根（本文件 :9060 那段注释自证）：steer 发的是 `source:{kind:'system'}` 的消息，
                //   而 DSH 0.1.7 起聊天区**不渲染 context 类消息** ⇒ 提示写了也看不见 ⇒ 拦了等于静默。
                //   另外两条闸（toolFail / loop）走 `{kind:'deny', reason:…}`，屏幕上能看到 ——
                //   **只有 textRepeat 这条是看不见的**。
                //   做法：走**已有的异常提醒通道**（type=anomaly，纯提醒、不用清账、不挡收尾），
                //   面板上会落在「异常提醒（纯提醒，不用处理）」那一组（client.js 的 DASHBOARD_ANOMALY_GROUP_TITLE）。
                //
                // ★ onBreak 只拿得到 agent（拿不到 sessionId）⇒ 用 agent 反查会话 id。
                //   WeakMap：不拦强引用，agent 被回收后这条映射自动消失。
                /** @type {WeakMap<object, string>} */
                const agentSessionIds = new WeakMap();
                /**
                 * 文本重复被拦下 → 写一条**异常提醒**（用户看得见；纯提醒，不用清账）。
                 *
                 * ★ 写失败**绝不能连累截断**：全程 try/catch，失败只 warn。
                 *
                 * @param {any} agent 被拦下那一轮的 agent（用来反查会话 id）。
                 * @param {{count?: number, unit?: string, kind?: string}} detail 命中详情（字段可能缺）。
                 * @returns {Promise<void>}
                 */
                const noteTextRepeatAnomaly = async (agent, detail) => {
                    try {
                        const sid = (agent && typeof agent === 'object')
                            ? (agentSessionIds.get(agent) ?? '')
                            : '';
                        if (sid === '') {
                            logger.warn?.(`[${name}] 文本重复已命中，但反查不到会话 id，没能记异常提醒（不影响截断）`);
                            return;
                        }
                        if (!debts || typeof debts.add !== 'function') {
                            logger.warn?.(`[${name}] 欠账服务不可用，没能记异常提醒（不影响截断）`);
                            return;
                        }
                        // ★ 载荷怎么写见 {@link buildTextRepeatAnomalyRecord}（纯函数；字段缺失也容错，不许抛错）。
                        const record = buildTextRepeatAnomalyRecord(detail);
                        const content = record.content;
                        // ★ 同一会话里**一模一样**的那条不重复记（免得刷屏）——
                        //   读清单失败时**照写不误**（读失败只是没法去重，不许因此丢掉这条提醒）。
                        try {
                            const existing = await debts.list(sid);
                            const duplicated = (Array.isArray(existing) ? existing : []).some((one) => one
                                && String(one.check ?? '') === TEXT_REPEAT_ANOMALY_CHECK_ID
                                && String(one.content ?? '') === content
                                && String(one.status ?? 'open') !== 'done');
                            if (duplicated) {
                                logger.info?.(`[${name}] 同一条文本重复提醒已经在账本里，不重复记（${TEXT_REPEAT_ANOMALY_CHECK_ID}）`);
                                return;
                            }
                        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                            logger.debug?.(`[${name}] 读账本去重失败（照写不误）：${error?.message ?? error}`);
                        }
                        const result = await debts.add({
                            sessionId: sid,
                            type: record.type,
                            content: record.content,
                            evidence: record.evidence,
                            dueHint: record.dueHint,
                            check: record.check,
                            source: 'auto',
                            anchor: null,
                        });
                        if (result?.ok === true) {
                            logger.info?.(`[${name}] 已记一条异常提醒（${TEXT_REPEAT_ANOMALY_CHECK_ID}）：${content}`);
                        } else {
                            logger.warn?.(`[${name}] 异常提醒没记上（不影响截断）：${result?.error ?? '未知原因'}`);
                        }
                        // ★★ task-175：**子代理**被文本重复打断 ⇒ 给主代理留一条待通知。
                        noteInterruptToRoot(sid, { check: TEXT_REPEAT_ANOMALY_CHECK_ID, content });
                    } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                        logger.warn?.(`[${name}] 异常提醒写入失败（不影响截断）：${error?.message ?? error}`);
                    }
                };
                /**
                 * 文本重复**软提醒**（提前 5 次）→ 写一条**异常提醒**（用户看得见；纯提醒）。
                 *
                 * ★ 与 {@link noteTextRepeatAnomaly}（已经截断那条）**分开**：
                 *   这一条说的是「还没截断，只是提前提醒了一次」——
                 *   混用同一个 check id 会让面板说「已强制打断」而实际什么都没打断。
                 * ★ 写失败**绝不能连累流**：全程 try/catch，失败只 warn。
                 *
                 * @param {any} agent 触发软提醒那一轮的 agent（用来反查会话 id）。
                 * @param {{count?: number, unit?: string, kind?: string, soft?: number, limit?: number}} detail
                 * @returns {Promise<void>}
                 */
                const noteTextRepeatSoftWarning = async (agent, detail) => {
                    try {
                        const sid = (agent && typeof agent === 'object')
                            ? (agentSessionIds.get(agent) ?? '')
                            : '';
                        if (sid === '') {
                            logger.warn?.(`[${name}] 文本重复软提醒触发，但反查不到会话 id，没能记异常提醒（不影响截断）`);
                            return;
                        }
                        if (!debts || typeof debts.add !== 'function') {
                            logger.warn?.(`[${name}] 欠账服务不可用，没能记软提醒（不影响截断）`);
                            return;
                        }
                        // ★ 载荷怎么写见 {@link buildTextRepeatSoftWarningRecord}（纯函数；字段缺失也容错）。
                        const record = buildTextRepeatSoftWarningRecord(detail);
                        const content = record.content;
                        // ★ 同一会话里**一模一样**的那条不重复记（content 是稳定的 ⇒ 一个会话一条）。
                        try {
                            const existing = await debts.list(sid);
                            const duplicated = (Array.isArray(existing) ? existing : []).some((one) => one
                                && String(one.check ?? '') === TEXT_REPEAT_WARNING_CHECK_ID
                                && String(one.content ?? '') === content
                                && String(one.status ?? 'open') !== 'done');
                            if (duplicated) {
                                logger.info?.(`[${name}] 同一条文本重复软提醒已经在账本里，不重复记（${TEXT_REPEAT_WARNING_CHECK_ID}）`);
                                return;
                            }
                        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                            logger.debug?.(`[${name}] 读账本去重失败（照写不误）：${error?.message ?? error}`);
                        }
                        const result = await debts.add({
                            sessionId: sid,
                            type: record.type,
                            content: record.content,
                            evidence: record.evidence,
                            dueHint: record.dueHint,
                            check: record.check,
                            source: 'auto',
                            anchor: null,
                        });
                        if (result?.ok === true) {
                            logger.info?.(`[${name}] 已记一条文本重复软提醒（${TEXT_REPEAT_WARNING_CHECK_ID}）`);
                        } else {
                            logger.warn?.(`[${name}] 软提醒没记上（不影响截断）：${result?.error ?? '未知原因'}`);
                        }
                    } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                        logger.warn?.(`[${name}] 软提醒写入失败（不影响截断）：${error?.message ?? error}`);
                    }
                };
                const streamBreaker = createStreamBreaker({
                    getAgent: (sid) => {
                        const resolved = resolveAgentOfSession(null, sid);
                        if (resolved && typeof resolved === 'object') {
                            agentSessionIds.set(resolved, String(sid ?? ''));
                        }
                        return resolved;
                    },
                    // ★ 判据照抄 dsh-loop-guard 的 `TextRepetitionDetector`：
                    //   **连续 N 个规范化后完全相同的 text-delta** 才算重复。
                    //   不用行级判据 —— 流式输出常常是碎片（「好。」「执行。」轮转），
                    //   一个 delta 里不含换行，按行切永远等不到「整行重复」。
                    //   max 传函数：每次流开始时求值，所以改配置不用重启。
                    //   关着（enabled !== true）时给 Infinity ⇒ 永不命中 ⇒ 零副作用。
                    max: () => {
                        const tr = readTextRepeatConfig();
                        if (tr.enabled !== true) return Number.POSITIVE_INFINITY;
                        const rawMax = Number(tr.max);
                        return (Number.isFinite(rawMax) && rawMax >= 1)
                            ? Math.floor(rawMax)
                            : DEFAULT_DELTA_REPEAT_MAX;
                    },
                    logger,
                    // ★ 截断之后必须让模型知道「为什么停 + 接下来做什么」。
                    //   没有这一步，截断就只是把话掐断：模型不知道自己被拦了，
                    //   下一轮很可能照旧重复，等于没修。
                    //   ★ 2026-12-08：这一条**不再走 steer**（steer 会把驱动叫醒、再开一步，
                    //     这一轮就又继续了）—— 改成记进 pendingTextRepeatNotes，
                    //     由下一轮 agent/pre-step 注入（形状照抄本仓既有的注入通道）。
                    onBreak: (agent, detail) => {
                        // ① 用户可见的那一份：**异常提醒**（写账本 ⇒ 面板「异常提醒」组里看得见）。
                        //    ★ 写失败绝不能连累截断 —— try/catch 包住，失败只 warn。
                        try {
                            void noteTextRepeatAnomaly(agent, detail);
                        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                            logger.warn?.(`[${name}] 异常提醒写入失败（不影响截断）：${error?.message ?? error}`);
                        }
                        // ② 给模型的纠偏提示：**不再 steer**（2026-12-08 用户拍板「要真打断」）。
                        //    宿主 steer = send(input,'next-step',true) + wakeDriver
                        //    ⇒ 主动把驱动叫醒、再开一步 ⇒ 这一轮就又继续了
                        //      （边喊「已强制打断」、边亲手叫醒它继续干）。
                        //    现在改成：**这一轮就此结束**，把「为什么被停」记进待注入表，
                        //    下一轮 pre-step 再告诉模型「刚才被拦过、别再重复」。
                        //    ★ 拿不到会话 id 就没地方记 ⇒ 只 warn；
                        //      **绝不退回 steer**（那正是把驱动叫醒、让这一轮继续的元凶）。
                        const repeatSid = (agent && typeof agent === 'object')
                            ? (agentSessionIds.get(agent) ?? '')
                            : '';
                        if (repeatSid === '') {
                            logger.warn?.(`[${name}] 文本重复已命中，但反查不到会话 id，纠偏文案没记下（不影响截断）`);
                            return;
                        }
                        pendingTextRepeatNotes.set(repeatSid,
                            '【轮次控制】刚才那段输出被判定为**连续重复**，已在输出流里截断。\n'
                            + `依据：同一段内容连续重复已达上限 ${detail?.count ?? '?'} 次（到这个数就截断，不是总次数）`
                            + (detail?.unit ? `（「${String(detail.unit).slice(0, 40)}」）` : '')
                            + '\n'
                            + '\n'
                            + '★ 不要重复刚才的内容，**回到原任务继续往下做**。\n'
                            + '★ 如果你认为这是正常复述（贴表格 / 贴日志 / 改前改后对照），'
                            + '换个说法继续，不要原样再贴一遍。');
                    },
                    // ★★ 软提醒（用户 2026-12-08：「先注入提醒，提醒无效再拦截」）：
                    //   连续重复到「阈值 - 5」时提醒一次（阈值由 stream-breaker 算好传进来）。
                    //   ★ **不截断、不停轮** —— 这一段只写提醒，不吐任何终止 chunk。
                    //   ★ **绝对不许 steer**：宿主 steer = send(input,'next-step',true) + wakeDriver
                    //     ⇒ 主动把驱动叫醒、再开一步 ⇒ 软提醒会变成「提醒即叫醒」。
                    //     这里走 pre-step 待注入表（pendingTextRepeatWarnings）——
                    //     只是把一句话放进**下一个模型步**的上下文，驱动本来就在跑，零唤醒。
                    onSoftWarn: (agent, detail) => {
                        // ① 先按**会话**去重：这个会话提醒过就不再提醒（不许刷屏）。
                        const warnSid = (agent && typeof agent === 'object')
                            ? (agentSessionIds.get(agent) ?? '')
                            : '';
                        if (warnSid === '') {
                            logger.warn?.(`[${name}] 文本重复软提醒触发，但反查不到会话 id，预警文案没记下（不影响截断）`);
                            return;
                        }
                        if (softWarnedSessions.has(warnSid)) {
                            logger.info?.(`[${name}] 该会话已提醒过文本重复，不再重复提醒（不刷屏）`);
                            return;
                        }
                        softWarnedSessions.add(warnSid);
                        // ② 用户可见的那一份：**异常提醒**（写账本 ⇒ 面板「异常提醒」组里看得见）。
                        //    ★ 这条的 check id 与「已截断」那条**分开** ⇒ 不会误报「已强制打断」。
                        try {
                            void noteTextRepeatSoftWarning(agent, detail);
                        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                            logger.warn?.(`[${name}] 软提醒写入失败（不影响截断）：${error?.message ?? error}`);
                        }
                        // ③ 给模型的那一份：记进待注入表，下一个模型步的 pre-step 注入。
                        //    ★ **绝不 steer**：steer 会 wakeDriver 再开一步 ⇒ 变成「提醒即叫醒」。
                        pendingTextRepeatWarnings.set(warnSid, buildTextRepeatSoftWarningNote(detail));
                        logger.info?.(
                            `[${name}] 文本重复软提醒：连续 ${detail?.count ?? '?'} 次（阈值 ${detail?.limit ?? '?'}，`
                            + `提前 ${SOFT_WARN_LEAD} 次），已记进待注入表（下一轮 pre-step 注入，不叫醒驱动）`,
                        );
                    },
                });
                ctx.on('llm/stream', streamBreaker);
                logger.info?.(`[${name}] 已接管 llm/stream：文本重复命中时截断流（回合正常结束、会话可继续）`);
            } catch (error) {
     // degrade: 注册失败绝不许让插件崩：③ 退化为「只记录、不打断」，仍好过静默停。
                // 注册失败绝不许让插件崩：③ 退化为「只记录、不打断」，仍好过静默停。
                logger.warn?.(`[${name}] llm/stream 注册失败（文本重复退化为只记录、不打断）：${error?.message ?? error}`);
            }

            ctx.on('session/event', (session, event) => {
                // ★★★ t31：新检测器 —— 记「模型正文」（只认 assistant/message；检测器自己会判）。
                //   ★ 放在最前面：下面那些累积逻辑对形状有自己的要求（拿不到 sid 就早退），
                //     新检测器不该被那些早退连带饿死。
                //   ★ fail-open：出错只 debug。
                try {
                    getSentinelRuntime()?.onAssistantText(session, event);
                } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    logger.debug?.(`[${name}] 新检测器记模型正文失败（不影响这一轮）: ${error?.message ?? error}`);
                }
                try {
                    if (event?.type !== 'assistant/message') return;
                    const sid = String(session?.id ?? '');
                    if (sid === '') return;
                    const text = textOfAssistantData(event.data);
                    // ★★★ 2026-11-27（修 t15）：**同时喂给 planSourceText 那个 buffer**。
                    // 病根：turn-stopping 里 planSourceText 只从 assistantBuffers 取，
                    //   而那个 buffer 只在 agent/assistant-stream 里被写 —— 那个事件按
                    //   本文件自己的注释是「只发结构帧、没有文本」，collectText 永远拿到空。
                    //   ⇒ buffer 实际是空的，真机靠兜底读磁盘日志还能跑，测试里没有日志就永远失败。
                    //   这里（session/event 的 assistant/message）本来就是唯一拿得到全文的地方，
                    //   顺手也写一份，真机那个「每轮读磁盘日志」的兜底就不再是必经路径。
                    if (sid !== '') {
                        const prevBuf = assistantBuffers.get(sid) ?? '';
                        assistantBuffers.set(sid, (prevBuf + text).slice(-ASSISTANT_BUFFER_MAX));
                        // ★★ task-137：**另外**攒一份「只含回复正文」的（跳过 reasoning 块）。
                        //   承诺取证只吃这一份 ⇒ 模型的思考过程不入账（中英文都记）。
                        // ★ 拼接**必须带换行**（与 src/sessionlog.js 的 textOfAssistantData 同一口径）：
                        //   不带分隔符时两句会粘成一句，切句只剩一句 —— 一轮里说的两件事就丢一件。
                        const bodyText = assistantReplyBodyText(event.data);
                        if (bodyText !== '') {
                            const prevBody = assistantReplyBuffers.get(sid) ?? '';
                            const mergedBody = prevBody === '' ? bodyText : `${prevBody}\n${bodyText}`;
                            assistantReplyBuffers.set(sid, mergedBody.slice(-ASSISTANT_BUFFER_MAX));
                        }
                    }
                    if (text === '') return;
                    // ★★★ 2026-11-27：**只在本步内累积**（要判的是「同一步之内的连续重复」）。
                    //   DSH 的 assistant/message 事件自带 turn/step，直接拿它们分桶：
                    //   step 一变就换桶 ⇒ **上一步说过的话不会被算进这一步的重复计数**。
                    //   病根（改前）：整会话累积，跨步骤拼成一大段，正常多步输出看着就像重复。
                    const turnNo = Number(event.data?.turn);
                    const stepNo = Number(event.data?.step);
                    const bucketKey = `${Number.isFinite(turnNo) ? turnNo : '?'}:${Number.isFinite(stepNo) ? stepNo : '?'}`;
                    const prevBucket = textRepeatBuffers.get(sid);
                    const withinStep = (prevBucket && prevBucket.key === bucketKey) ? prevBucket.text : '';
                    const merged = (withinStep + text).slice(-ASSISTANT_BUFFER_MAX);
                    textRepeatBuffers.set(sid, { key: bucketKey, text: merged });
                    // ★★ 第三个检测器：文本重复 → 中途打断（判据在 src/interrupt.js 的 detectTextRepeat）。
                    //   ★ 这里**不新建监听器** —— 复用这一个 session/event（见上面的说明）。
                    //   ★ 传**本步累积后的全文**：判据要找「紧挨着的连续重复」，
                    //     单条消息常常只是片段，拼起来才看得出「做 做 做 做…」。
                    interruptOnTextRepeat(session, sid, merged);
                } catch {
     // degrade: 单个事件累积失败不影响后续
                    // 单个事件累积失败不影响后续
                }
            });

            // ★★★ t2（修「假欠账」）：本会话的**工作区根**（欠账判定用的解析基准）。
            //   病根：欠账的相对路径按 **profile 目录** 解析（`process.cwd()` 兜底），
            //   于是账本里留下一条指向 `~/.dsh/profiles/desktop/docs/...` 的欠账 ——
            //   那条路径**从来不存在**（用户体感：「我没欠账，它却说我欠账」）。
            //   现在：根只认**会话工作区**（复用 `sessionWorkspaceOf` —— 与 milestone 同一套解析，
            //   不另写解析器），退化根（DSH profile 目录）一律不算；
            //   取不到就交出**空串** ⇒ 相对路径**一条欠账都不记**（宁可漏报，也不制造假账）。
            const sessionWorkspaceRootOf = (exec) => {
                let resolved = '';
                try {
                    resolved = sessionWorkspaceOf(exec, {
                        // ★① Host 官方服务（每次现取；服务可能晚于本插件就绪，早期缓存会永远查不到）。
                        hostDirectoryOf: (inner) => {
                            const service = (typeof ctx?.get === 'function' ? ctx.get('workingDirectory') : null) ?? null;
                            if (service === null || typeof service.get !== 'function') return '';
                            const session = inner?.session ?? inner?.agent?.session ?? null;
                            if (session === null || typeof session !== 'object') return '';
                            return service.get(session);
                        },
                        // ★② Host 官方 SessionHeader.cwd（服务没注册时它还在会话本体上）。
                        headerCwdOf: (inner) => {
                            const session = inner?.session ?? inner?.agent?.session ?? null;
                            const cwd = session?.header?.cwd;
                            return typeof cwd === 'string' ? cwd : '';
                        },
                        // ★③ 本会话的**可信根台账**（只在 rootTrusted 为真时写入）。
                        rememberedOf: (inner) => {
                            const innerSessionId = sessionIdOf(inner ?? {});
                            return innerSessionId === '' ? '' : String(sessionRoots.get(innerSessionId) ?? '');
                        },
                    });
                } catch {
     // degrade: 解析器坏了 → 当作「没拿到根」（相对路径不落账），不让回合崩掉。
                    // 解析器坏了 → 当作「没拿到根」（相对路径不落账），不让回合崩掉。
                    return '';
                }
                const text = typeof resolved === 'string' ? resolved.trim() : '';
                // ★★ 退化根（DSH profile 目录）**不是**会话工作区 —— 拿它当基准，
                //   `docs/x.md` 就会变成 `~/.dsh/profiles/desktop/docs/x.md`（假欠账的病根）。
                if (text === '' || isDegradedRoot(text)) return '';
                return text;
            };

            // ★★ 空转哨兵 · 自检（**用文件触发，不改用户配置**）。
            //   ★ 为什么是「轮询」而不是「开机看一眼」：真机上踩过 —— 请求文件是在启动之后
            //     两分钟才放进去的，而开机只检查一次，于是永远看不到（白等一轮）。
            //     改成启动后每 15 秒看一次、最多看 10 分钟；跑完就停表。
            void (async () => {
                try {
                    const fsMod = await import('node:fs');
                    const pathMod = await import('node:path');
                    const requestPath = pathMod.join(diagnosticDir, 'idle-guard-selftest.REQUEST');
                    const outPath = pathMod.join(diagnosticDir, 'idle-guard-selftest.json');
                    const started = Date.now();
                    const tick = async () => {
                        if (!fsMod.existsSync(requestPath)) {
                            if (Date.now() - started > 10 * 60 * 1000) { if (handle) clearInterval(handle); }
                            return;
                        }
                        let cfg = {};
                        try { cfg = JSON.parse(fsMod.readFileSync(requestPath, 'utf8') || '{}'); } catch {/* degrade: 读不到 ⇒ 这一格按兜底值继续（降级） */  cfg = {}; }
                        try { fsMod.unlinkSync(requestPath); } catch {/* degrade: 别人先删了也无妨 */ }
                        if (handle) clearInterval(handle);
                        try {
                            const result = await runIdleBlindSelfTest({
                                llm: serviceOf(ctx, 'llm'),
                                routeConfig: resolveRouteExtractConfig(criticState, plain?.card ?? {}),
                                repeat: Number(cfg.repeat) || 1,
                                logger,
                            });
                            fsMod.writeFileSync(outPath, JSON.stringify({ at: new Date().toISOString(), ok: result.ok, reason: result.reason, rows: result.rows }, null, 2), 'utf8');
                            logger?.info?.('[空转哨兵] 自检完成：' + (result.ok ? '全部判对' : '有判错') + '（' + outPath + '）');
                        } catch (error) {
                            try { fsMod.writeFileSync(outPath, JSON.stringify({ at: new Date().toISOString(), ok: false, reason: 'threw', error: String(error?.message ?? error), rows: [] }, null, 2), 'utf8'); } catch {/* degrade: 写不了结果就只能算了 */ }
                        }
                    };
                    let handle = setInterval(() => { void tick(); }, 15000);
                    if (typeof handle.unref === 'function') handle.unref();
                    void tick();
                } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    logger?.debug?.('[空转哨兵] 自检启动失败: ' + (error?.message ?? error));
                }
            })();
            ctx.on('agent/turn-stopping', isolateAsyncHook('agent/turn-stopping', async (payload) => {
                // ★★ 承诺取证（契约第⑥条）：读**本轮**模型说了什么。
                //   数据源是会话持久化日志（见 sessionlog.js 头部说明）；
                //   assistant-stream 曾经是备选，但真机证明它只发结构事件、不含文本。
                //
                //   ⚠ 2026-11-06 踩过的坑：清理诊断代码时把这个 `sessionId` 的定义
                //     一起删掉了，于是整个处理器第一行就抛 ReferenceError、
                //     被外层 catch 静默吞掉 —— 表现是「手工调用能读到、插件里一条都没有」。
                //     任何在这个处理器里加代码的人，先确认这一行还在。
                const sessionId = sessionIdOf(payload);
                // ★★ t15：**先取**（不删）本轮模型输出 —— 下面承诺捕获那段会把它 delete 掉。
                const planSourceText = assistantBuffers.get(sessionId) ?? '';
                // ★★★ t31（施工总纲 §5.2 / §7 / §8）：**新检测器先判**（每轮都跑，不管有没有契约）。
                //   ★ 为什么在**这里**（handler 顶层）而不是下面那个 fire-and-forget 的 IIFE 里：
                //     ① 顺序硬性（t28/detect-runtime 的接线契约）：**先 onTurnEnd，再决定老检测器要不要注入**。
                //        「注入」发生在**下一个** pre-step，所以判定必须在这一轮 handler 里**跑完**，
                //        不能挂在 void 的 IIFE 上 —— 否则下一个 pre-step 可能先跑，
                //        提醒就会晚一轮（真机上表现为「前几天都好好的，偶尔漏一次」）。
                //     ② 它自己整段 try/catch（fail-open），等它不会拖住回合、更不会抛。
                //   ★ 每轮都跑（不管有没有契约）：审计要「每轮一行」，消息生命周期判的
                //     「用户那句话处理了没有」也与有没有目标无关。
                try {
                    await runSentinelTurnEnd(payload, sessionId);
                    // ★★ t79（队长交办）：回合收尾时把**运行层的审计**落盘。
                    //   审计改成异步写（唯一写入口 appendBoundedLine）⇒「这一行被接受」
                    //   不等于「已经落盘」；不 flush 的话，离线回放按 `at` 对齐会读不到这一行。
                    //   ★ 失败静默（审计不许连累回合收尾）。
                    try {
                        await getSentinelRuntime()?.flushAudit?.();
                    } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                        logger.debug?.(`[${name}] 运行层审计落盘失败（不影响回合收尾）: ${error?.message ?? error}`);
                    }
                } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    logger.debug?.(`[${name}] 新检测器回合收尾失败（不影响老判定）: ${error?.message ?? error}`);
                }
                // ★★ 空转哨兵（用户 2026-12-03 的设计）：每轮收尾判一次。
                //   四条件同时成立才算：① 看里程碑进度；② 没有「不需人类拍板就能做」的未完成项；
                //   ③ 剩下的全要人类拍板；④ 这一轮最后还在向用户提问。
                //   命中 → 暂停原生目标（照抄同类插件已验证的 goals.disarm 用法），别继续烧 token。
                //   ★ 判定走抽取模型；取不到模型/配置缺失/出错 → 一律不停（宁漏不误停）。
                //   ★ fire-and-forget：这层在回合收尾，绝不拖住回合、更不抛错。
                void (async () => {
                    try {
                        const contract = await ledger.read(sessionId);
                        if (!contract) return;
                        let milestones = [];
                        for (const one of (Array.isArray(contract.acceptance) ? contract.acceptance : [])) {
                            const subs = Array.isArray(one?.milestones) ? one.milestones : [];
                            if (subs.length === 0) {
                                milestones.push({ title: String(one?.title ?? ''), done: one?.done === true });
                                continue;
                            }
                            for (const sub of subs) {
                                milestones.push({ id: String(sub?.id ?? ''), title: String(sub?.title ?? ''), done: sub?.done === true });
                            }
                        }
                        // ★★ 未完结事项（2026-12-03 用户拍板）：活干完了却没记一笔 → 判定以为"还有活" → 空转。
                        //   办法：先用**证据**核对一遍 —— 过 → 当完成（证据是宿主亲自跑出来的退出码，不是自称）；
                        //   判不了 → 当「待核对」，**不算"还有活可做"**。
                        //   ★ 这一步任何异常一律降级（不核对），绝不影响这一轮判定。
                        let autoCheck = { passed: [], pending: [] };
                        try {
                            const openOnes = collectOpenMilestones(contract);
                            if (openOnes.length > 0) {
                                let workspaceRoot = '';
                                try {
                                    workspaceRoot = String(sessionWorkspaceRootOf({ sessionId, session: { id: sessionId } }) ?? '');
                                } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                                    workspaceRoot = '';
                                }
                                autoCheck = await runAutoCheck({
                                    milestones: openOnes,
                                    runCommand: (command) => runEvidenceCommand(String(command ?? ''), workspaceRoot || process.cwd()),
                                    logger,
                                });
                                milestones = applyAutoCheckToMilestones(milestones, autoCheck);
                                if (autoCheck.passed.length > 0 || autoCheck.pending.length > 0) {
                                    logger?.info?.(
                                        `[空转哨兵] 自动核对：${autoCheck.passed.length} 条有证据已通过、`
                                        + `${autoCheck.pending.length} 条待核对`,
                                    );
                                }
                            }
                        } catch (error) {
                            // ★ 失败也要落进审计：否则「没跑」和「跑了但炸了」在流水里长得一样（上一轮就是这么糊过去的）。
                            autoCheck = { passed: [], pending: [], note: 'error:' + String(error?.message ?? error).slice(0, 100) };
                            logger?.warn?.(`[空转哨兵] 自动核对降级（不影响判定）: ${error?.message ?? error}`);
                        }
                        // ★★ 2026-12-03 用户拍板（选项 A）：二审说「这条得你来定」→ **目标停在这里**，
                        //   不再一轮轮空跑。判据来自账本里那条确定的标记，不靠模型判
                        //   —— 模型不可用时这条照样成立（这正是它存在的理由）。
                        //   ★ 命中就 return：不再跑下面那次（可能烧钱的）模型空转判定。
                        try {
                            const waiting = waitingHumanOf(await ledger.history(sessionId));
                            if (waiting.waiting) {
                                const paused = await disarmNativeGoal({ goals: resolveGoals(), agent: payload?.agent, logger });
                                idleNoticePending.set(sessionId, WAITING_HUMAN_STOP_MESSAGE);
                                try {
                                    // ★★ t79：改走唯一写入口（异步 + 10MB 封顶 + 轮转）。
                                    appendDiagnosticLine(
                                        path.join(diagnosticDir, 'idle-audit.jsonl'),
                                        JSON.stringify({
                                            at: new Date().toISOString(),
                                            sessionId,
                                            idle: true,
                                            why: 'waiting-human',
                                            waitingHumanReason: String(waiting.reason ?? '').slice(0, 200),
                                            disarmed: paused.disarmed === true,
                                            disarmReason: paused.disarmed ? '' : String(paused.reason ?? ''),
                                        }),
                                    );
                                } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                                    logger?.debug?.('[等你拍板] 审计写入失败: ' + (error?.message ?? error));
                                }
                                logger?.info?.('[等你拍板] 命中：' + (waiting.reason || '(无理由)')
                                    + '｜暂停原生目标=' + (paused.disarmed ? '成功' : paused.reason)
                                    + '｜' + WAITING_HUMAN_STOP_MESSAGE);
                                return;
                            }
                        } catch (error) {
     // degrade: 读账本失败不影响这一轮（下一轮还会再判一次）
                            // 读账本失败不影响这一轮（下一轮还会再判一次）
                            logger?.debug?.('[等你拍板] 判定失败（不影响回合）: ' + (error?.message ?? error));
                        }
                        // ★★ t34：量一次「本轮有没有进展」，把**连续无进展轮数**交给哨兵。
                        //   三条口径（里程碑 / goal_ask / 工具写入）见 measureIdleNoProgress 的注释。
                        //   ★ fail-open：量不出来就是 0（= 不启用新判据，行为与从前一致）。
                        let noProgressRounds = 0;
                        let noProgressDetail = null;
                        let pendingList = [];
                        try {
                            pendingList = pendingQuestionsForJudge(sessionId);
                            noProgressDetail = measureIdleNoProgress(sessionId, {
                                milestones,
                                pendingCount: pendingList.length,
                                workspaceRoot: sessionWorkspaceRootOf({ sessionId, session: { id: sessionId } }),
                            });
                            noProgressRounds = Number(noProgressDetail?.rounds) || 0;
                        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                            logger?.debug?.('[空转哨兵] 统计无进展轮数失败（按 0 处理，不影响判定）: ' + (error?.message ?? error));
                        }
                        // ★★★ v5（0.5.0）/ P3-2（M1）：**动作账本**也是「连续未进展」的来源。
                        //   ★ 轮次不再靠模型上报（那个动作随旧工具下线）——
                        //     改成从 kind='action' 的账本条目按轮归约（有进展证据 = 这轮有进展）。
                        //   ★ 取 max：内存计数（里程碑/提问/写入）与账本归约**各管各的**，
                        //     哪个更狠算哪个（fail-open：读不到就当 0，行为与从前一致）。
                        try {
                            // ★ 只算**本会话自己**的 action 条目（账本读回来可能混着别的会话的条目 ⇒ 不过滤会把别人的轮次算进来）。
                            const actionEntries = (await ledger.history(sessionId)).filter((one) => String(one?.goalId ?? sessionId) === sessionId);
                            const actionStreak = Number(noProgressStreakFromActions(actionEntries)?.streak) || 0;
                            if (actionStreak > noProgressRounds) noProgressRounds = actionStreak;
                        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                            logger?.debug?.('[空转哨兵] 从动作账本归约未进展轮数失败（按 0 处理，不影响判定）: ' + (error?.message ?? error));
                        }
                        // ★★ 2026-12-15：**第 2 轮固定注入的 ask 卡提示**（老判定这一侧）。
                        //   ★ 「轮」的口径 = **连续无进展的回合数**（就是上面那个数 ——
                        //     `detectFrom` 拿它比、档位文案「第N轮提示」说的也是它）⇒ **同一层**。
                        //   ★ **独立于档位**：不论用户选哪一档（含「不拦截」那一档）都给一次。
                        //   ★ 「空转拦截」那个勾选框关着 ⇒ **一律不给**（整个空转拦截不参与）。
                        const idleAskCardWasGiven = idleAskCardGiven.get(sessionId) === true;
                        const askCardText = getIdleEnabled()
                            ? idleAskCardText({ noProgressRounds, given: idleAskCardWasGiven })
                            : '';
                        if (Number(noProgressRounds) < IDLE_ASK_CARD_ROUND) {
                            // ★ 段断了（这一回合有进展 / 还没到第 2 回合）⇒ 「本段给过了」清零。
                            idleAskCardGiven.delete(sessionId);
                        }
                        // ★★ t5/t8：「本段给过了」**只在真的写进待注入队列时**才置位
                        //   （见下面两处 `idleNoticePending.set(sessionId, …)`）。
                        //   槽位被暂停提示占住时**不置位** ⇒ 同一段的后续轮次仍能补上那条。
                        // ★★★ t39（方案 A）：取「最近几个自动续跑轮」的正文与动作。
                        //   数据源 = 会话持久化日志（与承诺取证同一个源，见 sessionlog.js）。
                        //   取不到 / 当前轮不是自动续跑轮 ⇒ 空数组 ⇒ 新判据不触发（fail-open，不影响既有判定）。
                        let roundHistory = [];
                        let windowReadReason = "";
                        // ★★★ t57：这次用的是官方级联的哪一级 + 哪一级没用上（形状漂了会记下来，不许静悄悄退回解文件）。
                        let windowSource = "";
                        let windowDegraded = [];
                        try {
                            // ★★★ t57：把 ctx 传进去 ⇒ 数据源走**官方四级级联**（live → sessionQuery → persistence → 文件兜底）。
                            const win = await readIdleWindowRounds(sessionId, { ctx, currentText: planSourceText });
                            roundHistory = Array.isArray(win?.rounds) ? win.rounds : [];
                            windowSource = String(win?.source ?? "").slice(0, 20);
                            windowDegraded = Array.isArray(win?.degraded) ? win.degraded.map((one) => String(one).slice(0, 60)) : [];
                            // ★ t47：把窗口读取的 reason 留住（no-log / error:… / current-turn-not-goal / ok）——
                            //   没它就分不清「没找到日志」还是「找到了但解压不开」，排查只能瞎猜。
                            windowReadReason = String(win?.reason ?? "").slice(0, 120);
                        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                            logger?.debug?.('[空转哨兵] 取三轮窗口失败（按取不到处理，不影响判定）: ' + (error?.message ?? error));
                        }
                        const verdict = await judgeIdleTurn({
                            llm: serviceOf(ctx, 'llm'),
                            routeConfig: resolveRouteExtractConfig(criticState, plain?.card ?? {}),
                            objective: String(contract?.objective ?? contract?.title ?? ''),
                            milestones,
                            lastAssistantText: planSourceText,
                            // ★★ t34：连续 N 轮没有任何新进展 ⇒ 哨兵据此判空转（洞二 / 洞三）。
                            //   0 = 没量到 / 轮数不够 ⇒ 行为与从前逐字一致。
                            noProgressRounds,
                            // ★★★ t39：最近几个自动续跑轮（正文 + 动作）——方案 A 的输入。
                            roundHistory,
                            // ★★ t5：挂起的待答问题（status === 'pending'）也传进去 ——
                            //   提问改成不阻塞之后，模型问完会去干别的，最后一句可能只是汇报进度；
                            //   没有这一条，哨兵就看不出「它此刻唯一能做的就是等人回话」。
                            //   ★ 读不到投影句柄 → 空数组（**行为与改之前完全一致**）。
                            pendingQuestions: pendingList,
                            fallbackRoute: criticState?.fallback ?? plain?.card ?? null,
                                    sessionId,
                            logger,
                        });
                        // ★ 审计流水（写盘，谁来看都能核）：每次判定都记一条，不管判没判中。
                        //   为什么要有它：真实空转什么时候发生不受控制，没有流水就只能靠人在场；
                        //   有了它，事后翻 idle-audit.jsonl 就能回答「到底有没有真的停过一次」。
                        try {
                            const line = JSON.stringify({
                                at: new Date().toISOString(),
                                sessionId,
                                idle: verdict.idle === true,
                                noProgressRounds: Number(noProgressRounds) || 0,
                                // ★★★ t39：审计流水要能复核「这一轮为什么判了 / 没判空转」。
                                sameCore: verdict.sameCore === true ? true : (verdict.sameCore === false ? false : null),
                                advR2: verdict.advR2 === true ? true : (verdict.advR2 === false ? false : null),
                                advR3: verdict.advR3 === true ? true : (verdict.advR3 === false ? false : null),
                                windowTurns: Array.isArray(verdict.windowTurns) ? verdict.windowTurns.map((t) => Number(t)) : [],
                                pendingQuestions: Array.isArray(pendingList) ? pendingList.length : 0,
                                windowWhy: String(verdict.windowWhy ?? '').slice(0, 200),
                                // ★ t47：窗口读取自己的 reason（与 windowWhy 是两回事）。
                                //   没它就分不清「没找到日志」还是「找到了但解压不开」——排查只能瞎猜。
                                windowReadReason,
                                // ★★★ t57：数据源走了哪一级（live / sessionQuery / persistence / file）
                                //   + 哪一级没用上（形状漂了 / 报错了）——不许静悄悄退回解文件。
                                windowSource,
                                windowDegraded,
                                // ★★★ t57：判定被谁确认（model / structural / none）+ 代码层面的证据（unwedge 四个信号）。
                                idleConfirmation: String(verdict.confirmation ?? '').slice(0, 20),
                                idleEvidence: Array.isArray(verdict.codeEvidence?.signals) ? verdict.codeEvidence.signals.map((one) => String(one).slice(0, 60)) : [],
                                autoCheck: {
                                    passed: Array.isArray(autoCheck?.passed) ? autoCheck.passed.length : 0,
                                    pending: Array.isArray(autoCheck?.pending) ? autoCheck.pending.length : 0,
                                    note: String(autoCheck?.note ?? '').slice(0, 120),
                                },
                                why: String(verdict.why ?? '').slice(0, 200),
                                milestones: (Array.isArray(milestones) ? milestones : []).map((m) => ({
                                    title: String(m?.title ?? '').slice(0, 60),
                                    done: m?.done === true,
                                    needsHuman: m?.needsHuman === true,
                                })),
                                lastTextTail: String(planSourceText ?? '').slice(-80),
                            });
                            // ★★ t79：改走唯一写入口（异步 + 10MB 封顶 + 轮转）。
                            appendDiagnosticLine(path.join(diagnosticDir, 'idle-audit.jsonl'), line);
                        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                            logger?.debug?.('[空转哨兵] 审计写入失败: ' + (error?.message ?? error));
                        }
                        // ★★★ t57：不是空转 ⇒ 提示计数归零（这一轮循环断了，下次重新给两次机会）。
                        if (!verdict.idle) {
                            idlePolicyStates.delete(sessionId);
                            // ★★ 2026-12-15：第 2 轮固定那条提示（**加**出来的一条，不改别的）。
                            //   ★ 这一轮**不是空转**也给（它跟空转判定无关：它只认「连续无进展第 2 回合」）。
                            //   ★ active 模式下**不给**（注入权归新检测器，见下面那段模式判断）。
                            if (sentinelMode !== DETECT_MODE_ACTIVE && askCardText !== '') {
                                idleNoticePending.set(sessionId, askCardText);
                                // ★ 「本段给过了」**真的写进队列了**才记（t5 修）。
                                idleAskCardGiven.set(sessionId, true);
                                logger?.info?.('[空转哨兵] 第2轮固定提示：ask 卡提示（连续无进展第 2 回合）');
                            }
                            return;
                        }
                        // ★★★ t57：「先提示后停」（抄 unwedge）——最多提示 2 次；
                        //   提示用完后升级（最多每 8 轮重复一次）；
                        //   **停止要同时满足四个条件**：① stop 模式开着 ② 提示已用完
                        //   ③ 判定被确认 ④ 代码层面有证据。
                        const policy = decideIdleAction({
                            verdict,
                            state: idlePolicyStates.get(sessionId) ?? null,
                            stopEnabled: idleStopEnabled,
                            // ★★ 2026-12-15：第 2 轮固定那条提示要用的两样（判据与文案在 idle-guard.js）。
                            noProgressRounds,
                            askCardGiven: idleAskCardWasGiven,
                        });
                        idlePolicyStates.set(sessionId, policy.state);
                        // ★★★ t31：**mode=active 时老空转这一侧不再注入、也不再拦**。
                        //   施工总纲 §5.2「注入权唯一」+ 用户拍板「新检测直接切成默认」：
                        //   active 下提示通道归新检测器，老的这一侧**只留审计**
                        //   （上面的 idle-audit.jsonl 照写 —— 那是对比基线与排障要用的）。
                        //   ★ 注意判定本身**一个字没改**（`judgeIdleTurn` / `decideIdleAction` 都是原样调用的），
                        //     只把「动作」这一半关掉：不排队提示、不 disarm 原生目标、不写拦截异常。
                        //     这正是任务书说的「老 idle-guard 判定可不跑或只记录，但不得注入」。
                        if (sentinelMode === DETECT_MODE_ACTIVE) {
                            logger?.debug?.('[空转哨兵] 老口径只记审计、不注入不拦（新检测器 mode=active 接管）'
                                + '｜action=' + String(policy.action ?? '') + '｜' + String(policy.reason ?? ''));
                            return;
                        }
                        if (policy.action === 'hint' || policy.action === 'escalate') {
                            // ★★ t8：到期的那一回合**与现有提示共用同一个注入槽位** ——
                            //   现有提示的原文**一字不改**（放前面），ask 卡提示**接在后面** ⇒ 两句都送达模型。
                            //   ★ 以前是「现有提示优先、ask 卡提示让路」⇒ 它会被顺延。
                            const combined = askCardText !== ''
                                ? policy.hintText + '\n' + askCardText
                                : policy.hintText;
                            idleNoticePending.set(sessionId, combined);
                            // ★ 「本段给过了」只在**真的把那句送出去了**才记（ask 卡提示跟现有提示同一条送出去了）。
                            if (askCardText !== '') idleAskCardGiven.set(sessionId, true);
                            logger?.info?.('[空转哨兵] ' + policy.action + '：' + policy.reason + '｜' + policy.hintText);
                            return;
                        }
                        // ★★ 2026-12-15：策略层这一轮**没有别的文案**要说 ⇒ 给那条固定提示。
                        //   ★ 拦截那一轮不给（下面要写暂停提示，优先级更高）⇒
                        //     「给过了」的标记**不被吃掉** ⇒ 同一段的后续轮次仍能补上那句。
                        //   ★ 现有提示与它**同一条**送出去时（上面那个分支）⇒ 它不会因为被占就丢掉。
                        if (askCardText !== '' && policy.action !== 'stop') {
                            idleNoticePending.set(sessionId, askCardText);
                            // ★ 「本段给过了」**真的写进队列了**才记（t5 修）。
                            idleAskCardGiven.set(sessionId, true);
                            logger?.info?.('[空转哨兵] 第2轮固定提示：ask 卡提示（连续无进展第 2 回合）');
                        }
                        if (policy.action !== 'stop') return;
                        const paused = await disarmNativeGoal({ goals: resolveGoals(), agent: payload?.agent, logger });
                        idleNoticePending.set(sessionId, IDLE_STOP_MESSAGE);
                        // ★★ task-175：**拦截（stop）这一刻**写一条异常提醒记录 ——
                        //   check id 固定 `idle-interrupted`（与客户端那张单约定一致），
                        //   内容写清「为什么被判空转 + 已经停下来了」，证据写清判据来源。
                        //   ★ 判定、节奏、阈值、拦截行为**一个字都没改**（只多写一条记录）。
                        //   ★ 提示阶段（hint / escalate）**不写**（那是给模型的提醒，不是给用户看的拦截）。
                        try {
                            void writeIdleInterruptAnomaly({
                                ledger,
                                debts,
                                logger,
                                sessionId,
                                detail: {
                                    why: verdict.why,
                                    reason: policy.reason,
                                    confirmation: verdict.confirmation,
                                    evidence: Array.isArray(verdict.codeEvidence?.signals)
                                        ? verdict.codeEvidence.signals
                                        : [],
                                },
                            });
                        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                            logger?.warn?.(`[${name}] 空转拦截记录写入失败（不影响拦截）: ${error?.message ?? error}`);
                        }
                        // ★★ task-175：**子代理**被空转拦截 ⇒ 给主代理留一条待通知。
                        noteInterruptToRoot(sessionId, {
                            check: IDLE_INTERRUPT_CHECK_ID,
                            content: `空转被拦截：${verdict.why || '(无理由)'}`,
                        });
                        logger?.info?.('[空转哨兵] 命中：' + (verdict.why || '(无理由)')
                            + '｜' + policy.reason
                            + '｜暂停原生目标=' + (paused.disarmed ? '成功' : paused.reason)
                            + '｜' + IDLE_STOP_MESSAGE);
                    } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                        logger?.debug?.('[空转哨兵] 判定失败（不影响回合）: ' + (error?.message ?? error));
                    }
                })();
                // ★★ 入口诊断（2026-11-06，临时）：证明这个处理器在**真机回合**里到底跑不跑。
                //   如果连 `[enter]` 都不出现，说明事件根本没触发 —— 那么问题就不在承诺扫描逻辑里，
                //   而在「这个事件在当前 DSH 版本下什么时候才发」。
                //   ★★★ t160（K7 收尾）：这里原来写「这一行是无条件写的」——**已被代码推翻**：
                //   t147 起生产路径探针默认全关，这一行现在包在 `if (GOAL_DEBUG_ENABLED)` 里
                //   （只有显式设 `DSH_GOAL_DEBUG=1` 才写；默认**一个字节都不写**）。
                //   仍然成立的那半句是：「只要进了这段就判开关，不受下面 buffered / revision 任何分支影响」。
                try {
                    // ★★ t79：改走唯一写入口（异步 + 10MB 封顶 + 轮转）；os/path 本来就是模块级导入。
                    if (GOAL_DEBUG_ENABLED) appendDiagnosticLine(
                        path.join(os.tmpdir(), 'goal-capture-debug.log'),
                        `${new Date().toISOString()} [enter] sid=${sessionId} keys=${Object.keys(payload ?? {}).join(',')}`,
                    );
                } catch {
     // degrade: 诊断失败不影响主流程
                    // 诊断失败不影响主流程
                }
                try {
                    let buffered = assistantBuffers.get(sessionId) ?? '';
                    assistantBuffers.delete(sessionId);
                    // ★★ task-137：**助手那一本只吃「回复正文」**。
                    //   assistantBuffers 装的是「模型这一轮说的全部话」，里面**混着思考过程**
                    //   （assistant/message 的 content 里 type='reasoning' 的块）——
                    //   那是模型自己的内部推理，不是给用户看的正文 ⇒ 不该当成承诺入账。
                    //   这份 buffer 只装正文块（★ 中英文都记，不按语言过滤）。
                    let replyBody = assistantReplyBuffers.get(sessionId) ?? '';
                    assistantReplyBuffers.delete(sessionId);
                    // ★★ 真正的数据源（2026-11-06 打通）：会话持久化日志。
                    //   事件层拿不到模型输出（pre-step 只有用户消息、assistant-stream 只发结构事件），
                    //   但消息被写在 <DSH_HOME>/sessions/<ws>/<sessionId>/session.v4.jsonl.zstd 里。
                    //   只有开过目标契约的会话才去读 —— 没开目标的会话不付这个代价。
                    if (buffered === '') {
                        try {
                            const revision = await ledger.currentRevision(sessionId);
                            // ★ 诊断（2026-11-06）：承诺捕获在真机上一条都没进账本，
                            //   而手工调用 sessionlog 是能读到的 —— 差别只可能在这几步之一：
                            //   revision 是否为 0 / 日志有没有找到 / 读到多少字 / 扫出几条。
                            //   把四个读数一次打出来，下轮直接看，不再猜。
                            const diag = { revision, found: false, len: 0, captured: 0, error: '' };
                            if (Number(revision) > 0) {
                                // ★★ task-137：兜底改读**结构化**的会话事件（readSessionEvents，
                                //   四级级联：live → sessionQuery → persistence → 文件兜底）——
                                //   只有拿到 content 里的**块类型**才分得清「思考过程」与「回复正文」。
                                //   一次读盘同时拿到两份文本：full（含思考）/ body（只含正文）。
                                const fromEvents = await readAssistantTurnTexts(ctx, sessionId);
                                buffered = fromEvents.full;
                                replyBody = fromEvents.body;
                                diag.found = fromEvents.found;
                                diag.len = replyBody.length;
                                if (replyBody !== '') {
                                    // ★★★ t233：助手那一本已经改走**精度闸版**检测器
                                    //   （`detectAssistantPromises`，t230 落地）—— 诊断读数必须同口径，
                                    //   否则真机上「抓到几条」还会显示旧规则的数字（旧口径实测 13/31 误抓，
                                    //   新口径 1/31；两套数字同时存在会把人往错误方向带）。
                                    diag.captured = detectAssistantPromises(replyBody).length;
                                    // ★★ M6 的「候选 / 噪声」读数**从这一格里删掉**：
                                    //   那是 `detectPromises` 的**句式正则口径**（先按句模式匹配、再判噪声），
                                    //   助手这本自 t233 起不再走句式正则 ⇒ 留着它会与 captured 矛盾
                                    //   （比如新检测器抓到 1 条、旧口径报「候选 4 条、全是噪声」）。
                                    //   ★ 用户那一本的诊断口径不在这一格（它在另一条路径上，未改）。
                                }
                            }
                            try {
                                // ★★ t79：改走唯一写入口（异步 + 10MB 封顶 + 轮转）。
                                if (GOAL_DEBUG_ENABLED) appendDiagnosticLine(
                                    path.join(os.tmpdir(), 'goal-capture-debug.log'),
                                    `${new Date().toISOString()} sid=${sessionId} ${JSON.stringify(diag)}`,
                                );
                            } catch {
     // degrade: 诊断失败不影响主流程
                                // 诊断失败不影响主流程
                            }
                        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                            try {
                                // ★★ t79：改走唯一写入口（异步 + 10MB 封顶 + 轮转）。
                                if (GOAL_DEBUG_ENABLED) appendDiagnosticLine(
                                    path.join(os.tmpdir(), 'goal-capture-debug.log'),
                                    `${new Date().toISOString()} sid=${sessionId} {"error":${JSON.stringify(String(error?.message ?? error))}}`,
                                );
                            } catch {
     // degrade: 连诊断都写不出去就放弃（不影响回合结束）
                                // 连诊断都写不出去就放弃（不影响回合结束）
                            }
                        }
                    }
                    if (buffered !== '') {
                        // ★★ t50 归属闸：**先把注入区域剥掉再判定**。
                        //   注入的都是「喂给模型的东西」（欠账提醒 / 契约对账 / 疑似承诺 / 记忆文件…），
                        //   里面的句子不是真人说的，不算承诺。剥完为空 → 整条消息跳过。
                        const owned = stripInjectedRegions(buffered);
                        buffered = owned.text;
                    }
                    // ★★ task-137：助手那份**同样**先剥注入区域（口径与用户那份一致）。
                    if (replyBody !== '') {
                        const ownedBody = stripInjectedRegions(replyBody);
                        replyBody = ownedBody.text;
                    }
                    // ★★ task-126：这一轮有**两份**文本 —— **用户说的** 与 **助手说的**。
                    //   · 用户那份：pre-step 的人类回合分支存下来的原话（LAST_USER_FULL_TEXT）——
                    //     读完即删（跟 assistantBuffers 一个生命周期：回合结束就不再留着）。
                    //   · 助手那份：这一轮模型自己的输出（buffered，上面已剥掉注入区域）。
                    //   ★ 两份**分开记、互不判重**（用户拍板 B）：
                    //     助手自己说的话（`I'll look at that edge case later`）不许再冒充用户的承诺。
                    // ★★ task-137：助手那份**只取「回复正文」**（replyBody，思考过程不算）；
                    //   buffered（全量，含思考）只留作诊断读数，不喂给承诺检测器。
                    const userTurnText = String(lastUserFullText.get(sessionId) ?? '');
                    lastUserFullText.delete(sessionId);
                    if (replyBody !== '' || userTurnText !== '') {
                        // 候选句：**按本子分开抓**（用户那份与助手那份各抓各的）。
                        // ★★★ t233：助手那一本走**精度闸版**检测器（t230 落地、t233 接进生产）。
                        //   ★ 用户那一行**一个字不动**（老口径 = 用户侧的唯一口径）。
                        //   ★ 为什么不能再用 detectPromises(replyBody)：它按句式正则切候选，
                        //     助手汇报进度的话（「我把文件路径发你」）会被当成承诺；
                        //     而真承诺（「接下来我会补三条用例」）老句式一条也切不出来。
                        const capturedByBook = {
                            [PROMISE_BOOK_USER]: userTurnText === '' ? [] : detectPromises(userTurnText),
                            [PROMISE_BOOK_ASSISTANT]: replyBody === '' ? [] : detectAssistantPromises(replyBody),
                        };

                        // ★★ 2026-11-07 用户原话：
                        //   「我抓到的是『明天我把这份清单给你』，老实说，我第二天来看这句话
                        //     就完全看不懂，能不能写成后续也能看懂的？实在不行就让模型介入修改表述」。
                        //
                        //   病根：原来 content 存的是**正则切出来的片段**、evidence 是**一句固定模板**
                        //   （「模型在本会话里说过的原话」）—— 每个字都对，但对想看懂的人毫无用处。
                        //
                        //   现在存三层：
                        //     ① content  = 模型改写的人话（脱离上下文也看得懂）
                        //     ② evidence = 原文 + 前后文 + 改写状态（溯源用，能对回原话）
                        //   改写失败 → content 退回原句、evidence 写明「未改写」，绝不静默丢弃。

                        /** 取某句话在整段输出里的前后文（各 160 字）。 */
                        const promiseContextOf = (text, sentence) => {
                            const idx = typeof text === 'string' ? text.indexOf(sentence) : -1;
                            if (idx < 0) return { before: '', after: '' };
                            const before = text.slice(Math.max(0, idx - 160), idx).replace(/\s+/gu, ' ').trim();
                            const after = text.slice(idx + sentence.length, idx + sentence.length + 160)
                                .replace(/\s+/gu, ' ').trim();
                            return { before, after };
                        };

                        /** 让模型把「原句 + 前后文」改写成脱离上下文也看得懂的一句话；失败返回空串。 */
                        const rewritePromiseSentence = async ({ sentence, before, after }) => {
                            const llm = serviceOf(ctx, 'llm');
                            if (!llm || typeof llm.stream !== 'function') return '';
                            const provider = criticState.provider;
                            const model = criticState.model;
                            if (typeof model !== 'string' || model === '') return '';
                            try {
                                const stream = llm.stream({
                                    provider,
                                    model,
                                    system: '你是文档编辑。把给你的「承诺原句」改写成一句**脱离上下文也能看懂**的话。'
                                        + '要求：① 保留「什么时候做」和「做什么」；② 补出原句省略的对象（从前文判断）；'
                                        + '③ 不超过 40 字；④ 只输出改写结果，不要解释、不要加引号。',
                                    messages: [{
                                        role: 'user',
                                        content: [{
                                            type: 'text',
                                            text: `原句：${sentence}\n上一句：${before || '（无）'}\n下一句：${after || '（无）'}`,
                                        }],
                                    }],
                                    temperature: 0,
                                    maxTokens: 200,
                                });
                                let out = '';
                                for await (const chunk of stream) {
                                    if (chunk && chunk.type === 'text-delta' && typeof chunk.text === 'string') out += chunk.text;
                                    if (chunk && chunk.type === 'finish' && chunk.reason && chunk.reason.kind === 'error') return '';
                                }
                                const text = out.replace(/\s+/gu, ' ').trim().replace(/^["「『]|["」』]$/gu, '');
                                return text.length > 0 && text.length <= 120 ? text : '';
                            } catch {
     // degrade: 读不到 ⇒ 这一格退成空串（降级）
                                return '';
                            }
                        };

                        /**
                         * 拼「线索」字段。
                         *
                         * ★ 2026-11-07 用户第二次否掉：「展示原文依旧是没有用的，全部报没线索，
                         *   现在表达也够清楚了，不要这个展示原文也行」。
                         *   → 不再写「上一句 / 下一句 / 改写状态」这些大段噪音（上一版就是这么写的，
                         *     用户看完说没线索）。只留**一句原话**做溯源：够用来对回原文，又不占版面。
                         */
                        const buildPromiseEvidence = ({ sentence }) => `原话：「${sentence}」`;

                        /**
                         * ★★ task-120 / task-126：显示用的标记（共享 / 无期限）——
                         *   · `promiseFlagMarkers(flags)`：把标记算成文字（**只加在用户说的那一条上**）；
                         *   · `stripPromiseFlagMarkers(text)`：把尾巴上的标记摘掉（判重种子用）。
                         *   ★ 两个函数现在住在 src/debts.js（**唯一真相**）——
                         *     评测语料要能断言「助手那条没有标记」，就不能只留在捕获块里。
                         *   ★ 判重那边先摘标记，G6 的判定口径与加标记之前**一模一样**（不削弱任何拦截）。
                         */

                        if (capturedByBook[PROMISE_BOOK_USER].length > 0
                            || capturedByBook[PROMISE_BOOK_ASSISTANT].length > 0) {
                            const existing = await debts.list(sessionId);                            // ★ 去重按「原文」而不是 content：content 现在是模型改写的，
                            //   同一句话两次改写的措辞可能不同 —— 拿 content 去重会重复记账。
                            // ★★ t49 C：**跨轮种子** —— known 不再只装当轮句子，而是先把**已有欠账**
                            //   （evidence 里的原话 + content）并进来。这样同一句话隔一轮又说一遍，G6 能判重。
                            //   ★ 只换种子来源，六道闸的判定语义一个字没动。
                            // ★★ task-120：种子里**先摘掉显示用的标记**（内容里带「（共享）/（无期限）」的尾巴）。
                            //   标记是给人看的，不是承诺的一部分 —— 让它进 G6 判重会稀释判重口径。
                            // ★★ task-126：跨轮种子**按「谁说的」分组** —— 用户组与助手组**互不判重**
                            //   （用户那句不许被助手那条挡掉，反之亦然）；同组内照旧判重。
                            const seedGroups = promiseKnownSeedGroups(existing);
                            const knownByBook = {
                                [PROMISE_BOOK_USER]: new Set(seedGroups[PROMISE_BOOK_USER].map(stripPromiseFlagMarkers)),
                                [PROMISE_BOOK_ASSISTANT]: new Set(seedGroups[PROMISE_BOOK_ASSISTANT].map(stripPromiseFlagMarkers)),
                            };
                            // ★★ v5（P3-3 / O2）：**承诺现在落在 note 里** ⇒ G6 的跨轮种子也要看 note
                            //   （否则「同一件事隔一轮又说一遍」会记两遍 —— 面板同一句两遍）。
                            //   ★ 仍然**按本册分组**（用户本 / 助手本互不判重 —— task-126 的既有保证）。
                            //   ★ 旧欠账的种子照旧看（上面那段）—— 旧 debts 只读兼容。
                            try {
                                for (const note of await notes.list(sessionId)) {
                                    if (!note || typeof note !== 'object') continue;
                                    if (String(note.legacy ?? '') === 'true') continue;
                                    const book = String(note.source ?? '') === 'model-promise'
                                        ? PROMISE_BOOK_ASSISTANT
                                        : PROMISE_BOOK_USER;
                                    const noteText = stripPromiseFlagMarkers(String(note.text ?? '')).replace(/\s+/gu, '').trim();
                                    if (noteText !== '') knownByBook[book].add(noteText);
                                }
                            } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                                logger?.debug?.('[dsh-goal-contract] 读未完结事项失败（不影响捕获）: ' + String(error?.message ?? error));
                            }
                            const added = [];
                            const heldBack = [];
                            // ★★ task-137：账本里已有欠账的**原话与内容**
                            //   （助手在正文里**引用**它们来说明情况时，那句不是它的新承诺）。
                            const existingWordings = [];
                            for (const debt of Array.isArray(existing) ? existing : []) {
                                if (!debt || typeof debt !== 'object') continue;
                                const rawWord = String(debt.evidence ?? '').match(/原话：「(.+?)」/u);
                                if (rawWord) existingWordings.push(rawWord[1]);
                                const wordContent = stripPromiseFlagMarkers(String(debt.content ?? ''));
                                if (wordContent !== '') existingWordings.push(wordContent);
                            }
                            // ★★ v5（P3-3 / O2）：**承诺现在落在 note 里** ⇒ 引用判定也要看 note
                            //   （助手在正文里引用「用户那条承诺」时，那句不是它的新承诺）。
                            //   ★ 旧欠账仍然看得到（上面那段）—— 旧 debts 只读兼容。
                            try {
                                for (const note of await notes.list(sessionId)) {
                                    if (!note || typeof note !== 'object') continue;
                                    if (String(note.legacy ?? '') === 'true') continue;
                                    const noteText = stripPromiseFlagMarkers(String(note.text ?? ''));
                                    if (noteText !== '') existingWordings.push(noteText);
                                }
                            } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                                logger?.debug?.('[dsh-goal-contract] 读未完结事项失败（不影响捕获）: ' + String(error?.message ?? error));
                            }
                            // ★★ task-137：用户那句**已被模型先记过**（source='model'）时，
                            //   把（共享）/（无期限）标记补到**已有那一条**上，并把来源改成
                            //   'auto'（面板标签变成「机器从你的话里抓到的承诺」）—— **不新增第二条**。
                            //   ★ 只有「模型记的那一条」才改：用户自己在面板上加的（panel）不动，
                            //     规则层自己记过的（auto）也已经在上一轮补过标记了。
                            const markExistingPromiseEntry = async ({ key, sentence }) => {
                                const target = promiseFindSeedEntry(existing, key, PROMISE_BOOK_USER);
                                if (!target) return false;
                                if (String(target.source ?? '') !== 'model') return false;
                                const flags = judgePromiseCapture(sentence, {
                                    context: '',
                                    known: [],
                                    book: PROMISE_BOOK_USER,
                                }).flags;
                                const nextContent = promiseContentWithFlags(target.content, flags);
                                // ★ 即使内容没变（这句本来就没有标记）也**要**改来源 ——
                                //   来源从「我记的」变成「机器从你的话里抓到的承诺」才是这次的重点。
                                await ledger.append({
                                    goalId: sessionId,
                                    revision: await ledger.currentRevision(sessionId),
                                    at: Date.now(),
                                    kind: 'owe',
                                    reason: nextContent,
                                    by: 'auto',
                                    debt: {
                                        id: String(target.id ?? ''),
                                        type: String(target.type ?? '') === '' ? 'promise' : String(target.type),
                                        content: nextContent,
                                        // ★ evidence（原话）**原样保留** —— 只改显示与来源。
                                        evidence: String(target.evidence ?? ''),
                                        dueHint: String(target.dueHint ?? ''),
                                        // ★ 状态不动：这一条清没清过，与这次捕获无关。
                                        //   ★ task-145：'doing'（用户已经在做了）**也要保住** ——
                                        //     这次补记是「改来源 / 补标记」，不是「重新开一条」；
                                        //     把 'doing' 打回 'open' 会丢掉「用户已经动手」这件事。
                                        status: String(target.status ?? '') === 'done'
                                            ? 'done'
                                            : (String(target.status ?? '') === 'doing' ? 'doing' : 'open'),
                                        source: DEBT_PROMISE_SOURCE_USER,
                                        check: String(target.check ?? ''),
                                        milestone: String(target.milestone ?? ''),
                                        anchor: target.anchor ?? null,
                                    },
                                });
                                return true;
                            };
                            // ★★ task-126：两本**分别**过闸、分别落账 ——
                            //   同一句话用户说一次、助手说一次 ⇒ **两条都在**（互不判重）。
                            for (const book of [PROMISE_BOOK_USER, PROMISE_BOOK_ASSISTANT]) {
                                // 这一本的原文（取前后文、判语境都要用它）。
                                // ★★ task-137：助手那份是**回复正文**（replyBody），不是含思考的全量。
                                const sourceText = book === PROMISE_BOOK_USER ? userTurnText : replyBody;
                                const known = knownByBook[book];
                                for (const rawSentence of capturedByBook[book]) {
                                    // ★★ t50 逗号分句：**用户那一本**照旧 —— 候选句把两件事粘在一起时，
                                    //   只取第一句（「这个先放着，我现在有事」→ 只要「这个先放着」，不粘借口）。
                                    // ★★★ t237：**助手那一本不再用用户侧这套重切**。
                                    //   detectAssistantPromises 出来的已经是**句子单元**，再按逗号裁会把
                                    //   「之后你只要点一下，我明天把清单发你」裁成「之后你只要点一下」⇒
                                    //   真承诺被 A1/G1 拒（真机回归：旧检测器还能抓到「我明天把清单发你」，
                                    //   换新接线后 0 条）。用户那一行一个字不动（口径冻结）。
                                    const sentence = book === PROMISE_BOOK_ASSISTANT
                                        ? rawSentence
                                        : pickPromiseClause(rawSentence);
                                    const key = sentence.replace(/\s+/gu, '');
                                    if (known.has(key)) {
                                        // ★★ task-137：这一句**已经在这本账本里了**。
                                        //   · 用户本册且是**模型先记的** ⇒ 不静默跳过：
                                        //     在已有那一条上补标记、改来源（不新增第二条）。
                                        //   · 其余（助手本册 / 规则层自己记的）⇒ 照旧跳过。
                                        if (book === PROMISE_BOOK_USER) {
                                            await markExistingPromiseEntry({ key, sentence });
                                        }
                                        continue;
                                    }
                                    // ★★ task-137：助手在正文里**引用账本里已有欠账**来说明情况
                                    //   （例：`"我们明天把那个跑一下" already d3`）⇒ 那句不是它的新承诺。
                                    //   ★ 判据在 src/debts.js 的 promiseQuotesExistingDebt()：
                                    //     去掉空白与标点后，候选句**严格更长**且包含某条已有欠账的原话/内容。
                                    //   ★ 只作用于**助手本册** —— 用户本册的判重仍由 G6 与同组种子管。
                                    if (book === PROMISE_BOOK_ASSISTANT
                                        && promiseQuotesExistingDebt(sentence, existingWordings)) {
                                        continue;
                                    }
                                    // ★★ task-162：助手在正文里**举的例子句** —— 那不是它真许的承诺。
                                    //   真机症状（用户 2026-12-06 截图）：面板「未完结事项」里出现一条
                                    //   「我们明天把那个跑一下→ 那一条带（共享）」，来源标签
                                    //   「机器从助手的话里抓到的承诺」——
                                    //   那其实是助手在**给用户的验收清单里举的例子句**
                                    //   （「比如说『我们明天把那个跑一下』⇒ 那一条带（共享）」）。
                                    //   ★ 判据在 src/debts.js 的 promiseIsExampleSentence()：
                                    //     **纯字符串规则**（不调模型、不发网络、不起异步）——
                                    //     ① 候选句前面紧邻举例引导词（比如说/比如/例如/例：/…）；
                                    //     ② 整句被引号包住且落在列表项/示例语境里（前面有列表记号，
                                    //        或同一行还有 ⇒/→/例如 这类示例连接符）。
                                    //   ★ 只作用于**助手本册** —— 用户本册一个字没动
                                    //     （用户真说这句话 = 用户真在许诺，照常入用户本）。
                                    //   ★ 位置在**进闸之前**：只是多一条「这不是承诺」的排除，
                                    //     已有六道闸的判定条件一个字没改，也没有绕开任何一道闸。
                                    //   ★★ t233：候选换成**整句单元**后，「比如」「「…」」会被一起吞进
                                    //     候选 ⇒ 再用 promiseIsSwallowedExample 把被吞进来的举例语境
                                    //     交回**同一个判据**（理由与边界见该函数的注释）。
                                    if (book === PROMISE_BOOK_ASSISTANT
                                        && (promiseIsExampleSentence(sentence, sourceText)
                                            || promiseIsSwallowedExample(sentence, sourceText))) {
                                        continue;
                                    }
                                    // ★★ t48：**过六道闸才落账**。
                                    //   没过闸的候选不进账本（用户原话：「记录得非常没意义」），
                                    //   只丢进内存待确认区 —— 下一轮 pre-step 会注入一句
                                    //   「疑似承诺（未入账）……如属实请用 note 记录，不实请忽略」。
                                    //   ★ 这里刻意不调模型、不写账本、不新增 kind：判定全是纯字符串规则。
                                    // ★★ task-126：闸的判定条件一个字没动，只是**多带一个「谁说的」**，
                                    //   并按本子取**本子的**判重种子（两组互不判重）。
                                    // ★★★ t237：进闸前把**原句的句末标点**还给助手候选。
                                    //   病根：detectAssistantPromises 的产出不带句末标点（账本原话就是不带），
                                    //   而 G1 的「半句」判据看的是「逗号分句后有没有句末标点」——
                                    //   「等测试跑通了，我再合并」在闸眼里是半句 ⇒ 真承诺丢掉。
                                    //   只补原文紧跟其后的那个标点；用户侧进闸的句子一个字没动。
                                    const gateSentence = book === PROMISE_BOOK_ASSISTANT
                                        ? promiseSentenceWithTerminal(sentence, sourceText)
                                        : sentence;
                                    const nearForGate = promiseContextOf(sourceText, sentence);
                                    const verdict = judgePromiseCapture(gateSentence, {
                                        context: `${nearForGate.before} ${nearForGate.after}`,
                                        known: [...known],
                                        book,
                                    });
                                    if (!verdict.passed) {
                                        heldBack.push({ sentence, gate: verdict.gate, reason: verdict.reason });
                                        continue;
                                    }
                                    known.add(key);
                                    const near = nearForGate;
                                    const rewritten = await rewritePromiseSentence({
                                        sentence,
                                        before: near.before,
                                        after: near.after,
                                    });
                                    const readable = rewritten !== '' ? rewritten : sentence;
                                    // ★★ task-120：两个标记**落到看得见的地方**。
                                    //   shared（集体承诺）/ noDeadline（没说什么时候做）以前只停在
                                    //   passesPromiseGates(...).flags 上，面板上用户看不见，等于白算。
                                    //   ★ 口径：**文字标记**（中文，固定在 content 末尾）——
                                    //     账本结构一个字不动（不新增字段），面板直接显示 content。
                                    // ★★ task-126：标记**只加在用户说的那一条上**（助手那条不加）。
                                    const marked = readable + verdict.flagMarkers;
                                    // ★★★ v5（0.5.0）/ P3-3（O2）：**捕获只写 note，不再同时落欠账**。
                                    //   ★ 病根：同一句话既落「欠账」又落「note」⇒ **面板同一句显示两遍**
                                    //     （用户看到的是「同一条欠账出现两次」）。
                                    //   ★ 新口径：**未完结事项（note）就是承诺的唯一落点**；
                                    //     旧账本里已经落下的欠账**只读兼容**（goal_note(action:"list") 里看得见、
                                    //     goal_note(action:"settle") 会委派给欠账服务真销掉 ⇒ t10 的兼容口径）。
                                    //   ★ 收尾闸也跟着换：未结 note 挡收尾（t10 已接），
                                    //     欠账闸不再重复挡同一条。
                                    // ★★★ v5（0.5.0）/ P2-1（F2）：**捕获也要有生产调用点** ——
                                    //   用户说的 ⇒ 'user-request'；助手说的 ⇒ 'model-promise'。
                                    //   ★ **全程静默**：只往账本写一条 note（不注入、不复述、不追问）。
                                    const captured = await captureNote({
                                        notes,
                                        ledger,
                                        sessionId,
                                        text: marked,
                                        // ★★ 按**本册**判重（用户本 / 助手本互不判重 —— task-126 的既有保证）。
                                        dedupScope: 'source',
                                        // ★ 原话（溯源）：跟 note 一起落盘（账本白名单有 reason 这一格）。
                                        reason: buildPromiseEvidence({ sentence }),
                                        // ★ 线索：这句话里的**话题词**（对话里提到这些词时想起它）。
                                        //   ★ t13-O4：时间词（「明天」「回头」）不作线索 —— 它们点了没用，
                                        //     还会把真正的话题词挤掉（实测命中率 57.5% → 80.5%）。
                                        cue: { keywords: promiseCueKeywords(sentence) },
                                        source: book === PROMISE_BOOK_USER ? 'user-request' : 'model-promise',
                                        anchor: { turn: Number(payload?.turn) || 0, messageId: '' },
                                        logger,
                                    });
                                    added.push(marked);
                                }
                            }
                            // ★★ t48：没过闸的候选 —— **不写账本**，只进内存待确认区。
                            //   下一轮 pre-step 注入「疑似承诺（未入账）…」，由主模型自己决定
                            //   要不要用 note 记账（零额外模型调用：pre-step 本来就每轮在跑）。
                            if (heldBack.length > 0) {
                                let queue = promisePending.get(sessionId) ?? [];
                                for (const item of heldBack) {
                                    queue = pushPromisePending(queue, item.sentence);
                                }
                                promisePending.set(sessionId, queue);
                                try {
                                    // ★★ t79：改走唯一写入口（异步 + 10MB 封顶 + 轮转）。
                                    if (GOAL_DEBUG_ENABLED) appendDiagnosticLine(
                                        path.join(os.tmpdir(), 'goal-promise-capture.log'),
                                        `${new Date().toISOString()} 未过闸（未入账）${heldBack.length} 条：`
                                        + `${heldBack.map((item) => `${item.gate}:${item.sentence}`).join(' | ')}`,
                                    );
                                } catch {
     // degrade: 留痕失败不影响主流程
                                    // 留痕失败不影响主流程
                                }
                            }
                            // 留痕：捕获这件事本身要能被查到。
                            // 写文件而不是 logger —— logger 不落盘是实测过的（apply-error.log 里 0 条）。
                            if (added.length > 0) {
                                try {
                                    // ★★ t79：改走唯一写入口（异步 + 10MB 封顶 + 轮转）。
                                    if (GOAL_DEBUG_ENABLED) appendDiagnosticLine(
                                        path.join(os.tmpdir(), 'goal-promise-capture.log'),
                                        `${new Date().toISOString()} 捕获 ${added.length} 条：${added.join(' | ')}`,
                                    );
                                } catch {
     // degrade: 留痕失败不影响记账
                                    // 留痕失败不影响记账
                                }
                            }
                        }
                    }
                } catch (error) {
     // degrade: 抓不到承诺是缺陷，但不许因此让整个 turn-stopping 崩掉。
                    // 抓不到承诺是缺陷，但不许因此让整个 turn-stopping 崩掉。
                    logger.warn?.(`[${name}] 承诺捕获失败（本轮继续）：${error?.message ?? error}`);
                }
                // ★★ t15：回合结束时抽一次「计划 / 进度」，落成**一条建议**（给人看）。
                //   ★★★ 硬红线：抽取结果**只进人话附注文件**（plain-notes.json）——
                //     **绝不碰契约 / 验收条 / 任何里程碑的 done 状态**
                //     （自动勾选 = 模型自证，与契约第 6 条冲突）。
                //   ★ 失败（没有 llm / 超时 / 非法输出 / 没有计划内容）→ **静默跳过**：
                //     不抛错、不写脏数据、不打断回合结束。
                try {
                    // ★ 数据源：内存里的本轮输出（session/event 累积）；拿不到再读持久化日志
                    //   （readLastTurnAssistantText 返回 {text, file}）。
                    let lastText = typeof planSourceText === 'string' ? planSourceText : '';
                    if (lastText.trim() === '') {
                        try {
                            const fromLog = await readLastTurnAssistantText(sessionId);
                            lastText = typeof fromLog?.text === 'string' ? fromLog.text : '';
                        } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                            lastText = '';
                        }
                    }
                    if (lastText.trim() !== '') {
                        const llm = serviceOf(ctx, 'llm');
                        const provider = criticState.provider;
                        const model = criticState.model;
                        if (llm && typeof llm.stream === 'function'
                            && typeof model === 'string' && model !== '') {
                            const contract = await ledger.read(sessionId);
                            const milestones = acceptanceItems(contract?.acceptance ?? [])
                                .flatMap((item) => (Array.isArray(item?.milestones) ? item.milestones : [])
                                    .map((one) => String(one?.title ?? '').trim()))
                                .filter((one) => one !== '');
                            // ★★ v5（P1-2）：方案的工作项清单 —— **喂进同一次抽取**（零新增模型调用）。
                            //   没有方案（plan 为空 / 没有工作项）⇒ 提示词与从前逐字节相同。
                            const workItems = planWorkItemsOf(contract?.plan)
                                .map((one) => ({
                                    id: String(one?.id ?? '').trim(),
                                    title: String(one?.title ?? '').trim(),
                                }))
                                .filter((one) => one.title !== '');
                            const workItemTitles = workItems.map((one) => one.title);
                            // ★ 超时兜底（critic 范式）：抽取跑在回合结束里，不能把回合结束拖住。
                            const controller = typeof AbortController === 'function'
                                ? new AbortController()
                                : null;
                            const timer = controller
                                ? setTimeout(() => controller.abort(), PLAN_HINT_TIMEOUT_MS)
                                : null;
                            let out = '';
                            try {
                                const stream = llm.stream({
                                    provider,
                                    model,
                                    system: PLAN_HINT_EXTRACT_SYSTEM,
                                    messages: [{
                                        role: 'user',
                                        content: [{
                                            type: 'text',
                                            text: buildPlanHintPrompt({ text: lastText, milestones, workItems: workItemTitles }),
                                        }],
                                    }],
                                    temperature: 0,
                                    maxTokens: 300,
                                    signal: controller?.signal,
                                });
                                for await (const chunk of stream) {
                                    if (chunk && chunk.type === 'text-delta' && typeof chunk.text === 'string') {
                                        out += chunk.text;
                                    }
                                }
                            } finally {
                                if (timer) clearTimeout(timer);
                            }
                            // ★ 严格解析（critic 范式）：不是合法 JSON / 三个字段都空 → null → 不写。
                            const hint = parsePlanHint(out, { workItems: workItemTitles });
                            if (hint) writePlanHintNote(diagnosticDir, sessionId, hint, { logger });
                            // ★★ v5（P1-2）：方案漂移 —— **只提示一次**（同一会话同一 workItem 去重）。
                            //   ★ 不阻断、不记欠账、不算验收失败、不碰任何里程碑状态（只进附注文件）。
                            const drift = String(hint?.drift ?? '').trim();
                            if (drift !== '') {
                                const item = workItems.find((one) => one.title === drift);
                                writePlanDriftNote(diagnosticDir, sessionId, drift, {
                                    workItemId: item?.id ?? '',
                                    logger,
                                });
                            }
                        }
                    }
                } catch (error) {
     // degrade: 抽不出来是常态（没有 llm / 超时 / 非法输出）—— 只留一行 warn，不许打断回合结束。
                    // 抽不出来是常态（没有 llm / 超时 / 非法输出）—— 只留一行 warn，不许打断回合结束。
                    logger.warn?.(`[${name}] 计划建议抽取失败（本轮继续）：${error?.message ?? error}`);
                }
                try {
                    const sessionId = sessionIdOf(payload);
                    if (sessionId === '') return undefined;
                    // 回合结束：「这一轮用户发过话」作废（下一轮重新判定）。
                    // ★ `pendingGoalChanges` 故意**不清**：卡片要在回合结束后还留在面板上等你点。
                    userSpokeAt.delete(sessionId);
                    const root = sessionRoots.get(sessionId) ?? '';
                    const writePaths = [...(sessionWrites.get(sessionId) ?? [])];
                    const failures = sessionFailures.get(sessionId) ?? [];
                    const successes = successesOf(sessionId);
                    const candidates = runDebtAutoChecks({
                        // ★ git 三项：照旧用**可信根台账**（行为一个字没动）。
                        cwd: root,
                        // ★★ t2（修「假欠账」）：欠账判定用的根 = **会话工作区**，
                        //   与 git 三项的 cwd **拆开**（取不到就交空串 ⇒ 相对路径不落账）。
                        debtRoot: sessionWorkspaceRootOf(payload),
                        writePaths,
                        failures,
                        successes,
                        sessionId,
                    });
                    // ★★ t27（M12）：**干活不该让欠账变多**。
                    //   可测量的病根：干活写的临时脚本 / 临时文档删掉之后，没有任何自动清账路径 ——
                    //   于是「未清欠账」只增不减，用户体感就是「越干活欠账越多」。
                    //   修法：文件已经不在的 temp-file 欠账**自动清掉**（settle 成 done 留痕，不删历史）。
                    //   ★ 只针对 temp-file；真承诺 / 真欠交付的清理门槛一点没动。
                    for (const gone of tempFileDebtsToClear(await debts.list(sessionId))) {
                        if (!gone.id) continue;
                        try {
                            const cleared = await debts.settle({
                                sessionId,
                                id: gone.id,
                                action: 'done',
                                why: gone.reason,
                                source: 'auto',
                            });
                            if (cleared.ok) {
                                logger.info?.(`[${name}] 自动清掉一条临时文件欠账（文件已删）：${gone.evidence}`);
                            }
                        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                            logger.debug?.(`[${name}] 自动清临时文件欠账失败（不影响本轮）: ${error?.message ?? error}`);
                        }
                    }
                    // ★★★ v5（0.5.0）/ P3-3（O2）：**临时物现在是 note** ⇒ 自动清账改看 note。
                    //   ★ 口径与老逻辑同一把尺（文件已经不在 ⇒ 这条自动结掉，留痕）。
                    for (const gone of tempFileNotesToClear(await notes.list(sessionId))) {
                        if (!gone.id) continue;
                        try {
                            const cleared = await notes.settle({
                                sessionId,
                                id: gone.id,
                                status: 'done',
                                reason: gone.reason,
                            });
                            if (cleared?.ok === true) {
                                logger.info?.(`[${name}] 自动清掉一条临时物未完结事项（文件已删）：${gone.evidence}`);
                            }
                        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                            logger.debug?.(`[dsh-goal-contract] 自动清临时物未完结事项失败（不影响本轮）: ${error?.message ?? error}`);
                        }
                    }
                    const existing = await debts.list(sessionId);
                    // ★ ★ 一次性清掉**老口径**记下的 tool-failed 欠账（append-only，留痕）：
                    //   新口径是「工具失败**不进账本**，只在轮次简报里点名」。
                    for (const stale of toolFailureDebtsToClear(existing)) {
                        if (!stale.id) continue;
                        const cleared = await debts.settle({
                            sessionId,
                            id: stale.id,
                            action: 'done',
                            why: stale.reason,
                            source: 'auto',
                        });
                        if (cleared.ok) {
                            logger.info?.(
                                `[${name}] 按新口径清了一条 tool-failed 旧欠账（${stale.tool}）：${stale.reason}`,
                            );
                        }
                    }
                    // ★ 2026-11-26：这里原来还有一段「上一轮失败摘要」——
                    //   把这一轮的工具失败拼成一行、存进 pendingBriefs、留痕到面板账本，
                    //   下一轮 pre-step 再注入进上下文。**已按用户要求整段删除**（不再注入）。
                    //   ★ 下面的 pendingBriefs 通道本身**留着**：写锁释放通知（t54）还走它。
                    const fresh = newAutoDebts(candidates, existing);
                    for (const candidate of fresh) {
                        // ★★★ v5（0.5.0）/ P3-3（O2）：**临时物只写 note，不再同时落欠账**
                        //   （同一句落两遍 ⇒ 面板同一句两遍）。
                        //   ★ 临时物的「文件删了自动清掉」改看 note（cue.paths 里的路径没了就结掉），
                        //   口径与老逻辑同一把尺（debts.js 的 tempFileNotesToClear）。
                        if (isTempArtifactCandidate(candidate)) {
                            const captured = await captureNote({
                                notes,
                                sessionId,
                                text: String(candidate.content ?? '').slice(0, 200),
                                cue: {
                                    paths: [String(candidate.evidence ?? '')].filter((one) => one !== ''),
                                    at: '收尾时',
                                },
                                source: 'temp-artifact',
                                anchor: { turn: Number(payload?.turn) || 0, messageId: '' },
                                logger,
                            });
                            if (captured?.ok === true) {
                                logger.info?.(
                                    `[${name}] 临时物记成一条未完结事项（${candidate.check}）：${candidate.content}`,
                                );
                            }
                            continue;
                        }
                        const result = await debts.add({
                            sessionId,
                            type: candidate.type,
                            content: candidate.content,
                            evidence: candidate.evidence,
                            dueHint: candidate.dueHint ?? '',
                            // ★ `check` 必须一起落盘：它是去重键的一半
                            //   （不落盘 → 下一轮判成新欠账 → 每轮都记一遍 → 刷屏）。
                            check: candidate.check ?? '',
                            source: 'auto',
                            // ★ 检索锚点（拿它能搜回当时的原文）。
                            anchor: candidate.anchor ?? null,
                        });
                        if (result.ok) {
                            logger.info?.(
                                `[${name}] 自动检查记了一条欠账（${candidate.check}）：${candidate.content}`,
                            );
                        }
                    }
                } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    logger.warn?.(`[${name}] turn 结束自动检查失败（不影响这一轮）: ${error?.message ?? error}`);
                }
                // ★★★ 2026-11-12：**轮末结算**还没处理的待处理路由（这一轮真的结束了）。
                //   ★ 为什么必须在这里结算（而不是只靠 pre-step 判「轮身份变了」）：
                //     真机上宿主**每个模型步都会重新注入**一条 `<goal_round>`（新 id），
                //     以前那个「轮身份」每个模型步都变 → 路由在模型还没来得及处理时
                //     就被结算掉 → 闸说有路由、出口工具却说没有（**有闸无出口**）。
                //     ★ t168/N11：旧注释要点名那个已删除的出口工具，已去掉（§16）。
                //     轮身份改用宿主自己的轮次号以后，pre-step 只在「轮次号真的变了」时结算；
                //     **轮末由这个事件结算** —— 它才是权威的「这一轮结束了」信号。
                //   ★ 结算 = 按 queue 处理（用户的原话进队列，一个字不丢），
                //     模型不理闸时**绝不把会话锁死**（这一条是本闸的底线，不能破）。
                if (pendingRoutes.has(sessionId)) {
                    await settlePendingRoute(sessionId, {
                        humanTurn: false,
                        mark: '',
                        turnIdentity: lastTurnIdentities.get(sessionId) ?? '',
                        why: '这一轮结束还没处理',
                        force: true,
                    });
                    // ★★ 回合末提醒（上一轮有新想法被结算 → 下一轮说「已记入未完结事项」）：
                    //   **只有这一轮真的结算掉了待处理路由**才置位 —— 没有路由就不置位，
                    //   下一轮 pre-step 一个字都不注入（不能变成每轮必响的噪音）。
                    //   ★ 判据用「结算前有、结算后没有」：settlePendingRoute 的返回值
                    //     在「本来就没有路由」与「结算掉了」两种情况下都是 null，分不开。
                    if (!pendingRoutes.has(sessionId)) turnEndTips.set(sessionId, Date.now());
                }
                // ★★ t84：轮末也触发一次目标卡（与「用户发话」那次**各触发一次**）。
                //   ★ 用户原话沿用 pre-step 记下来的那一句（两个触发点看到同一件事）。
                //   ★ 助手结论从会话日志读（与本轮承诺取证同一个数据源；读不到就空着）。
                void (async () => {
                    let assistantText = '';
                    try {
                        const fromLog = await readLastTurnAssistantText(sessionId);
                        assistantText = typeof fromLog?.text === 'string' ? fromLog.text : '';
                    } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                        assistantText = '';
                    }
                    logger.debug?.(`[${name}] 轮末触发目标卡（助手结论 ${assistantText.length} 字）`);
                    const statement = lastUserMessages.get(sessionId) ?? '';
                    // ★★ R3：用**同一个回合标识**（pre-step 记的那一个）。
                    const mark = lastUserMarks.get(sessionId) ?? '';
                    const outcome = await refreshGoalCard({
                        sessionId,
                        trigger: 'turn-stopping',
                        userMessage: statement,
                        assistantText,
                        mark,
                    });
                    // ★★ R1 + R3：轮末也走同一套判定（与卡片是否生成成功无关），
                    //   但**已经处理过的话不会再 arm**（否则会造一条假的「未处理」记录）。
                    await considerRouteGate({
                        sessionId,
                        statement,
                        mark,
                        outcome,
                        // ★★ t22：轮末要用**这一轮的身份**（pre-step 记下的那个）——
                        //   否则它认不出「还是这一轮」，会把模型还没处理的那条路由当成旧账结算掉。
                        turnIdentity: lastTurnIdentities.get(sessionId) ?? '',
                    });
                })();
                return undefined;
            }, () => undefined));
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            logger.warn?.(`[${name}] turn 结束自动检查挂不上: ${error?.message ?? error}`);
        }
    }
    // ★ 启动日志里**把路由的实际路径打出来**：
    //   2026-11-05 这次的 403 就是路径前缀不对（宿主只放行 /api/ 下的路径），
    //   而当时日志一个字都没提路径 —— 要翻构建产物才知道面板请求打到了哪儿。
    //   路径写在这一行，下次再出这类问题**一眼就能看出来**，不用再考古。
    logger.info?.(
      `[${name}] 已挂载（v${PLUGIN_VERSION}）：目标账本（端口：${port.kind}）、${GOAL_TOOL_NAMES_VISIBLE.length} 个目标工具 `
      + `${GOAL_TOOL_NAMES_VISIBLE.join(' / ')}、漂移守卫`
      + `${requireContract ? ' 与无契约硬闸' : ''}`
      + `、二审复核（${criticConfig.enabled ? '开启' : '关闭'} · ${criticConfig.model}）`
      + `、欠账清单（四类欠账 · ${AUTO_CHECK_IDS.length} 个自动检查项 · 归档硬拦${canListen ? '已挂上' : '未挂上（宿主没有 ctx.on）'}）`
      + `${routeScheduled ? ` 与目标状态路由（${STATE_ROUTE_PREFIX} · 读 ${STATE_ROUTE_PATH} · 等 webServer 就绪后挂上）` : ''}就绪；审批卡片仍未实现。`,
    );

    return service;
  } catch (err) {
    // ① 先留证据 → ② 再上报告警 → ③ 最后原样抛出（不静默吞掉：这次要的是根因）。
    writeApplyDiagnostic(diagnosticDir, { stage, error: err });
    const message = `[${name}] 挂载失败（stage=${stage}）：${err?.message ?? err}`;
    if (typeof logger?.error === 'function') logger.error(message);
    else logger.warn?.(message);
    throw err;
  }
}

/**
 * 本轮上下文里有没有「用户发来的消息」。
 *
 * ★ 2026-11-10 修 P0-5 时抽出来的：原来写在 pre-step 里用 `messages[messages.length-1]`，
 *   **只看最后一条**。真机取证（session-554eb0b7 的 goal-gate 日志两次都是 spokeAt=0）：
 *   重启/续接后的那一轮，messages 可能是空数组、或最后一条是系统注入的续接通知，
 *   于是「用户明明发了话」被判成 false → `userSpokeAt` 永远是 0 → 改目标永远被拦。
 *   现在只要**出现过任何一条 user 消息**就算。
 *
 * @param {any[]} messages pre-step 的 decision.messages（类型是 UserMessage[]）。
 * @returns {boolean}
 */
export function hasUserMessage(messages) {
    if (!Array.isArray(messages)) return false;
    return messages.some((message) => String(message?.role ?? '') === 'user');
}

/**
 * 「这一弧次的稳定标识」——判断用户是不是**又发了新话**（M1 真机死锁修复用）。
 *
 * ★ 为什么不能用 hasUserMessage：那只说明**上下文里出现过** user 消息，而 pre-step 每个模型步都跑，
 *   上下文里的 user 消息一直还在 → 每步都算「用户发话」，armedAt 一直往前推，
 *   于是 acked >= armedAt 永远不成立（2026-11-09 14:29 真机：ask 成功、下一步 pwsh 仍被拦）。
 *
 * ★ 字段口径（`decision.messages` 元素是 UserMessage；真机上确定能用的只有 role/author，
 *   时间与 id 类字段各版本命名不一，所以**按顺序试**，全都没有就退回「user 消息条数」）：
 *   `id` → `messageId` → `createdAt` → `at` → `time` → `count:<user 消息条数>`。
 *   同一回合内这些值都不变；用户再发一句话，标识一定变。
 *
 * @param {any[]} messages pre-step 的 decision.messages。
 * @returns {string} 标识；没有任何 user 消息时返回空串（调用方据此不 arm）。
 */
export function userTurnMark(messages) {
    if (!Array.isArray(messages)) return '';
    // ★★ 2026-11-09 15:0x 真机（session-4054790d）：goal 会话每轮都由宿主注入 `<goal_round>` 续跑消息，
    //   `role` 也是 `user` —— 只按 role 过滤就会**每轮 arm 一次**，导致每个模型步都要重新对账。
    //   所以这里只认**真人发话**（isHumanUserMessage 排掉宿主注入），注入消息一条都不算。
    const users = messages.filter((message) => isHumanUserMessage(message));
    if (users.length === 0) return '';
    const last = users[users.length - 1];
    for (const key of ['id', 'messageId', 'createdAt', 'at', 'time']) {
        const value = last?.[key];
        if (value !== undefined && value !== null && String(value) !== '') return `${key}:${String(value)}`;
    }
    return `count:${users.length}`;
}

/**
 * 目标变更闸的**纯判定**（抽出来是为了能单测「重启后还能不能改目标」）。
 *
 * ★ 2026-11-10 修 P0-5 时抽出：原来的判定写在 pre-execute 的事件回调闭包里，
 *   直接读 `userSpokeAt` 这个内存 Map —— 重启即清空，于是「重启后能不能改目标」
 *   这条最关键的结论**根本没法用测试钉住**（验收员第一轮拒的就是这点）。
 *
 * 返回 `null` = 放行；返回 `{kind:"deny", reason}` = 拦下。
 *
 * @param {{tool?: string, spokeThisTurn?: boolean, agentDriven?: boolean}} input
 * @returns {null | {kind: string, reason: string}}
 */
/**
 * 从一次工具调用里取出参数对象（**字符串形态也认** —— 宿主两种都出现过）。
 *
 * ★ 模块级的一份（task-A-4）：调整记录落盘闸与「改契约闸」都要读 **action**，
 *   两处必须读出**同一个** action —— 各写一套迟早读出不同的值。
 *
 * @param {any} execution 宿主给的一次工具调用。
 * @returns {Record<string, any>}
 */
export function toolCallArgs(execution) {
    let args = execution?.args ?? execution?.arguments ?? {};
    if (typeof args === 'string') {
        try {
            args = JSON.parse(args);
        } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            args = {};
        }
    }
    return args && typeof args === 'object' && !Array.isArray(args) ? args : {};
}

export function decideGoalChange({ tool, action, spokeThisTurn, agentDriven, alreadyDenied } = {}) {
    const name = String(tool ?? '').trim();
    // ★★★ v5（0.5.0）/ P3-1：**改契约的只有 `goal_lifecycle` 的 declare / amend 两条路**。
    //   （complete / status 只是收尾 / 查询 —— 拦了目标就永远关不掉。）
    //   ★ 所以这里必须**按 action 判**，不能只看工具名。
    if (name === 'goal_lifecycle') {
        const act = String(action ?? '').trim();
        if (act !== 'declare' && act !== 'amend') return null;
    } else return null;
    if (spokeThisTurn === true) return null;
    // 成员会话的授权来源是它接到的任务，不是「人说一句话」——不豁免会把它锁死。
    if (agentDriven === true) return null;
    // ★ 同一轮里已经拦过一次 → 换一句话回，别再喷同一句（避免看起来像死循环）。
    if (alreadyDenied === true) {
        return {
            kind: 'deny',
            reason: `目标变更还是被拦：**这一轮已经拦过一次了**，别再重复调同一个工具。`
                + `要么说一句话（比如「目标改成…」），要么用 goal_ask(action:"ask") 把这次要改什么挂给用户、拿到他的回答后再来。`,
        };
    }
    return {
        kind: 'deny',
        reason: `目标变更被拦下：**这一轮你没有发消息**，不许改目标。`
            + `想改的话，你说一句（比如「目标改成…」），我下一轮再动。`
            + `或者用 goal_ask(action:"ask") 把这次要改什么挂给用户，拿到他的回答后再来。`,
    };
}

/**
 * ★★★ 0.5.3 第二轮修复 ③：**用户对「完成这个目标」的答复**怎么判（approve / reject / 不知道）。
 *
 * ★ 用户原话（2026-12-15）：「所有目标的完成和变更都需要用户来确认」
 *   ⇒ 真正完成要**用户点头**；而「点头」在真机上是**一句人话**。
 *
 * ★ ★ **肯定判定不许只看裸子串**（0.5.3 第二轮修的那一条）：
 *   只看「句子里含有『完成了』」⇒ 「上一个任务完成了，这个先放着」也会被当成
 *   对**这个**目标的点头（失败当成功）。现在收紧成五条：
 *   ① **疑问句不算点头**（「完成了？」是问，不是同意）；
 *   ② ★★ **中文疑问句尾也不算点头**（0.5.3 第三轮 · F-A blocker）：
 *      「做完了吗」「完成了吗」**不带问号**也是问 —— 以前只认 '?'/'？' 两个标点
 *      ⇒ 端到端实测：用户只是问「做完了吗」，目标就被关了（还留了假凭据）。
 *      现在：**句尾**是「吗 / 么 / 呢 / 吧 / 啦」这些疑问/语气词时，**不算点头**
 *      （「完成了吧」也是问号的意思；「可以了」不受影响 ⇒ 单独排除「吧」）。
 *   ③ **否定词优先**（否定 ⇒ 拒绝；词表在 rules.js —— 那是仓里已有的那份，纯函数，不改它）；
 *   ④ **肯定词必须出现在开头**（埋在句中的不算）；
 *   ⑤ **肯定词必须是明确指向「收尾」的措辞**（见 {@link COMPLETION_STRICT_APPROVE_MARKERS}）
 *      且**后面不许跟「指向别的事」的词**（「另一个」「别的」「上一个」「先放着」…）——
 *      ⇒ 原话必须**指向这个目标的收尾**，不是「别的事做完了」。
 *
 * ★ 与 rules.js 的 `completionConfirmationVerdict` 的关系：那份是**词面底稿**
 *   （本函数只采信它的**否定**分支 —— 否定词表仍以它为唯一真相）；
 *   **肯定**分支在这里另收紧（闸在哪儿，口径就在哪儿 —— §14「一处口径只有一种说法」）。
 *
 * @param {string} spoken 用户这一轮的原话。
 * @returns {'approve'|'reject'|''}
 */
export function completionReplyVerdict(spoken) {
    const raw = String(spoken ?? '').trim().toLowerCase();
    if (raw === '') return '';
    // ① 疑问句不算点头（「完成了？」是问，不是同意）—— 问号**出现在任何位置**都算问。
    if (/[?？]/u.test(raw)) return '';
    // ② ★★ R3-F1：**先剥掉句尾标点**（。，！；、…）再判句尾 ——
    //   「完成了吗。」末尾是「。」，不剥的话 endsWith 全漏（t8 探针实测仍判 approve）。
    const text = raw.replace(/[\s。，、；：,.;:!！~～]+$/u, '');
    if (text === '') return '';
    // ③ ★★ 中文疑问/反问句尾也不算点头（吗 / 么 / 呢 / 没 / 是否）：
    //   「做完了吗」「做完了没」「完成了吗。」—— **不带问号也是问**。
    //   ★ 只看**句尾**（末尾那几个字），不看句中 ⇒「完成后我问你做完了吗」这种长句也拦得住。
    if (COMPLETION_QUESTION_TAIL_MARKERS.some((one) => text.endsWith(one))) return '';
    // ④ 否定词优先（rules.js 那份词面底稿的否定分支）。
    if (completionConfirmationVerdict(text) === 'reject') return 'reject';
    // ⑤ 肯定：明确指向收尾的措辞出现在开头。
    for (const marker of COMPLETION_STRICT_APPROVE_MARKERS) {
        if (!text.startsWith(marker)) continue;
        const rest = text.slice(marker.length);
        // ★★ R3-F1：「吧/没」紧跟在一个**陈述式**肯定词后面 ⇒ 把那句话变成了反问
        //   （「做完了吧」「完成了没」）⇒ 不算点头。
        //   ★ 「可以收尾了吧」这类中间夹个「了」的也算（先剥掉紧跟的语气「了/啦/咯」再看）。
        //   ★ 命令式（收尾吧 / 收工吧 / 结束吧 / 就这样吧）末尾的「吧」是它自己的一部分 ⇒ 不受这条约束。
        if (!COMPLETION_COMMAND_APPROVE_MARKERS.includes(marker) && /^(?:吧|没)/u.test(rest.replace(/^[了啦咯]/u, ''))) return '';
        // ★★★ 0.5.3 第六轮（· R5-B）：**肯定词必须就是整句** —— 后面只许语气 / 指代尾巴
        //   （「完成了」「完成了。」「可以收尾了」「完成了它」「完成了，没问题了」）。
        //   ★ 以前只看「后面有没有几个特定的 redirect 词（另一个 / 别的 / 上一个 / 先放着）」
        //     ⇒「完成了 README」「做完了这个文件」「可以收尾这个导出」句首是肯定词、后面跟着**实义宾语**
        //     仍算点头 ⇒ 用户只是汇报别的事，目标就被关了（t14 复审探针 R5.T）。
        //   ⇒ 现在：肯定词后面凡还有实义内容（宾语 / 另一个任务 / 别的什么）⇒ 不算点头（fail-closed）。
        //   ★ redirect 词表被这条整句规则取代（不再靠一张追不全的词表）。
        if (!isCompletionApproveTail(rest)) return '';
        return 'approve';
    }
    return '';
}

/** 肯定词后面只许跟的「语气尾巴」字（「可以收尾了」「完成了啦」「完成了的」）。 */
const COMPLETION_APPROVE_TAIL_PARTICLES = '了啦咯喔哦噢啊呀哈嘛呐的';

/**
 * ★★★ 0.5.3 第六轮（· R5-B）：**肯定词后面剩下的这截，是不是只算「同一句话的尾巴」**。
 *
 * ★ 允许的只有三类（其余一律不算点头 —— 宁可多问一句，不许误关）：
 *   ① 什么都没有：「完成了」「收尾吧」；
 *   ② 纯语气尾巴（{@link COMPLETION_APPROVE_TAIL_PARTICLES}）或指代词「它」：
 *      「可以收尾了」「完成了啦」「完成了它」；
 *   ③ 分隔标点之后再补一句**同样是明确收尾肯定词**的确认短语（那半句也必须是整句）：
 *      「完成了，没问题了」「完成了，可以收尾了」「完成了，就这样吧」。
 * ★ 不允许：后面还跟**实义内容** ——「完成了 README」「做完了这个文件」「可以收尾这个导出」
 *   「完成了另一个任务」「确认完成了 README」 ⇒ 都不算点头。
 *
 * @param {string} rest 肯定词之后剩下的那截（已剥句尾标点）。
 * @returns {boolean}
 */
function isCompletionApproveTail(rest) {
    // 去掉紧跟肯定词的分隔标点（逗号 / 顿号 / 句号 / 感叹号 / 空白…）再看后面还有什么。
    const r = String(rest ?? '').replace(/^[\s，,、；;：:。.!！~～]+/u, '').trim();
    if (r === '') return true;
    // 语气尾巴：「可以收尾了」「完成了啦」「完成了的」。
    if (new RegExp(`^[${COMPLETION_APPROVE_TAIL_PARTICLES}]+$`, 'u').test(r)) return true;
    // 指代尾巴：「完成了它」「完成了它了」。
    if (/^它[了啦咯啊呀哦]?$/u.test(r)) return true;
    // 分隔标点之后再补一句「确认没有别的事」—— 那半句自己也必须是明确的收尾肯定词（+ 只许语气尾巴）。
    for (const extra of COMPLETION_STRICT_APPROVE_MARKERS) {
        if (!r.startsWith(extra)) continue;
        const tail = r.slice(extra.length);
        if (tail === '') return true;
        if (new RegExp(`^[${COMPLETION_APPROVE_TAIL_PARTICLES}]+$`, 'u').test(tail)) return true;
    }
    return false;
}

/**
 * ★★★ 0.5.3 第六轮（· R5-A）／第七轮（· R6-A）：**点卡答复的文字归一化** —— 整行选项也认得出，
 *   但**只截插件自己写入的那两句选项说明原文**，用户自己写的「—— …」保留下来参与判定。
 *
 * ★ 为什么要归一化：回执叫模型「卡面与两个选项逐字照抄」，而卡面上那两行是整行——
 *   「· 确认收尾 —— 我把目标标成「已完成」，自动续跑随之停下。」。
 *   模型若把**整行**当 option.label，用户点中的答复原文就是那一整行：
 *   以前「· 还没完 —— …」能认（否定词 includes）、「· 确认收尾 —— …」却认不出
 *   （严格表要 startsWith，行首是「· 」）⇒ 用户点了「确认收尾」目标关不掉（两侧不对称）。
 * ★ 归一化只做两件事（判定仍是同一把尺 completionReplyVerdict）：
 *   ① 逐行去掉行首的「·」「•」「-」「*」等符号与空白；
 *   ② **只有当**这一行以某个选项字（确认收尾 / 还没完）开头、紧跟分隔符（「——」/「—」/「--」）、
 *      且分隔符之后**逐字就是插件卡面里那句说明原文**（见 COMPLETION_CONFIRM_OPTION_SPECS）时，
 *      才把那段**已知说明**截掉、只留选项字（说明后若紧跟「；」则连「；」及之后的用户备注一起保留）。
 *   ★ 其余「—— …」**一律不截**（那是用户自己打的字，要参与判定）：
 *     「确认收尾 —— 但还有活没干完」⇒ 原样保留 ⇒ completionReplyVerdict 判 **reject**（「还有」是否定词）。
 *     t17 复审 R6-A：第六轮的「见 —— 就截到行尾」会把这句话截成「确认收尾」⇒ approve ⇒ 目标被误关。
 *   例：「· 确认收尾 —— 我把目标标成…自动续跑随之停下。」⇒「确认收尾」；
 *       「· 确认收尾 —— 说明原文；做完了没」⇒「确认收尾；做完了没」（备注里写反问句仍不算点头）；
 *       「确认收尾 —— 但还有活没干完」⇒ 原样（不点头，按否定词判 reject）。
 *
 * @param {string} answer 用户对确认卡的答复原文（整行选项 / 短选项字 / 备注）。
 * @returns {string} 归一化后的文字（空串 = 没答）。
 */
export function normalizeCompletionCardAnswer(answer) {
    const raw = String(answer ?? '');
    if (raw.trim() === '') return '';
    return raw.split(/\r?\n/u).map((line) => {
        const trimmed = line.trim();
        const noBullet = trimmed.replace(/^[·•\-–—*●○▪]+\s*/u, '');
        return stripKnownOptionDescription(noBullet).trim();
    }).join('\n').trim();
}

/**
 * ★★★ 0.5.3 第七轮（· R6-A）：把**插件已知的那段选项说明原文**从一行里截掉（只截已知的；其余原样返回）。
 *
 * 认法（三道都要满足 —— 缺一不截）：
 *   ① 这一行**以某个选项字开头**（「确认收尾」/「还没完」）；
 *   ② 紧跟分隔符（「——」/「—」/「--」）与可空白；
 *   ③ 分隔符之后**逐字就是**该选项在卡面里的说明原文（`COMPLETION_CONFIRM_OPTION_SPECS[].description`）。
 * 截掉说明之后：
 *   · 什么都没了 ⇒ 返回选项字（「确认收尾」）；
 *   · 紧跟「；」/「;」⇒ 返回「选项字 + 备注原文」（用户自己写的备注要留着，照常送判定）；
 *   · 还跟着别的字（用户自己续写的内容）⇒ **不截** —— 说明后面还有话，那整句交给判定（多半不算点头）。
 * 不满足三道的（「确认收尾 —— 但还有活没干完」这种用户自定义的「—— …」）⇒ **原样返回**。
 *
 * @param {string} body 已去行首符号与空白的单行答复文字。
 * @returns {string}
 */
function stripKnownOptionDescription(body) {
    for (const spec of COMPLETION_CONFIRM_OPTION_SPECS) {
        const label = String(spec?.label ?? '');
        const description = String(spec?.description ?? '');
        if (label === '' || description === '') continue;
        if (!body.startsWith(label)) continue;
        const afterLabel = body.slice(label.length);
        const dash = /^\s*(?:——|—|--)\s*/u.exec(afterLabel);
        if (dash === null) continue; // 不是「选项字 + 分隔符」开头的整行 ⇒ 不截
        const afterDash = afterLabel.slice(dash[0].length);
        if (!afterDash.startsWith(description)) continue; // 分隔符后面不是插件那句说明原文 ⇒ 用户自己写的 ⇒ 不截
        const rest = afterDash.slice(description.length);
        if (rest === '') return label;
        if (/^[；;]/u.test(rest)) return `${label}${rest}`; // 「；」之后是用户备注：留着
        // 说明原文后面还跟着别的字 ⇒ 不截（原样参与判定）。
    }
    return body;
}

/**
 * ★★★ 0.5.3 第五轮（· R4-F2）：**这条问题是不是「本次收尾的确认卡」** —— 只认**照抄的卡面**。
 *
 * ★ 为什么把 t10 的「宽容关键词」收回来（R3-F7 那一版放宽过头，t11 复审实测）：
 *   只要问题含「收尾 / 收工 / 结案 / 确认完成…」或匹配「收…尾」就算确认卡
 *   ⇒ 一张**无关的改范围批准卡**（「确认完成这次修改吗？允许范围要从 src/** 放宽到 docs/**」）
 *   被当成收尾确认卡，用户回一句「确认」就把目标关掉（还留下 quote 写着收尾卡面的假凭据）。
 *
 * ★ 现在的识别（**绑本次申请**的两道，缺一不算）：
 *   ① **卡面**：问题正文必须**逐字含**卡面那句问话 {@link COMPLETION_CONFIRM_QUESTION_MARK}
 *      （「要不要现在收尾」）—— 回执明确叫模型**照抄卡面**（卡面与两个选项逐字照抄）；
 *      模型自己写的任何别的文案（哪怕字面上提到「确认完成」）都不算。
 *   ② **时刻**（在工具层）：答复时刻必须晚于**最近一次申请 / 拒绝**（`resolveCompletionConfirmation`）
 *      —— 上一轮那张旧卡的答复不许给这一轮盖章。
 *   ★ 答复本身（同意 / 拒绝 / 都不算）走全仓唯一那把尺 {@link completionReplyVerdict}（与对话路径共用）。
 *   ★ 认不出来的情况**不再静默**：通道给出 `diagnostic`（logger.warn + 回执带「⚠ 诊断：…」一行）。
 *
 * @param {string} question 问题的正文。
 * @returns {boolean}
 */
export function isCompletionConfirmQuestion(question) {
    const text = String(question ?? '');
    if (text === '') return false;
    // ★ 只认照抄的卡面标记（唯一锚点）—— 不靠关键词猜。
    return text.includes(COMPLETION_CONFIRM_QUESTION_MARK);
}

/**
 * ★★★ 0.5.3 第三轮（· R2-F1）：**「完成确认」通道的本体** —— 问宿主「用户点头了吗」。
 *
 * ★ 为什么抽成模块级（不是内联在 apply() 里）：**能单测**（0.5.3 第三轮那条
 *   「陈旧卡答复不许关掉新目标」的判别力用例直接调它 + 工具层的 resolveCompletionConfirmation）。
 *   ★ 接线层（apply 里）只把 `readPendingEntries` / `userSpokeAt` / `lastUserMessages` 传进来。
 *
 * ★ 这一层**只报「用户说了什么」**（回答的是哪句话、什么时刻、肯定还是否定）；
 *   「这次答复算不算数」（有没有 pending 申请、答复是不是在申请之后）
 *   由**工具层**判（tools.js 的 resolveCompletionConfirmation）—— 一个决定只留一条路。
 *
 * ★★ 回答时刻（`at`）**必须是答复本身的时刻**（0.5.3 第三轮 · R2-F1）：
 *   · 卡路径 ⇒ 结算记录里的 `at`（用户点卡那一刻；mergePendingSettles 透传到 `answeredAt`）；
 *   · 对话路径 ⇒ `userSpokeAt`（用户这一轮发话那一刻）；
 *   ★ **绝不用 Date.now()**（那会让「答复必须晚于这次申请」那道闸对卡路径永远成立 ⇒
 *     陈旧卡（上一轮点的头）会把重启后的新目标直接关掉）。
 *   ★ 拿不到答复时刻 ⇒ 0 ⇒ 工具层那道闸判不过（fail-closed：宁可多问一句）。
 *
 * ★★★ 0.5.3 第四轮（· R3-F3）：**卡答复与对话答复按时刻取较新者** ——
 *   以前卡分支先跑、找到一张已答卡就 return ⇒ 卡上点过「还没完」后对话说「完成了」永不认
 *   （反过来点过「确认收尾」也压住后来对话里的「还没完」）。
 *   ★ 现在两个来源都取出来比 `answeredAt` / `userSpokeAt`，**新的那个说了算**；同刻卡优先（点卡是明确动作）。
 *
 * ★★★ 0.5.3 第五轮（· R4-F1 / R4-F2）：**一把尺 + 只认照抄的卡面** ——
 *   · R4-F1：卡答复与对话答复**都调同一个** {@link completionReplyVerdict}（中文反问 / 剥句尾标点 /
 *     陈述式后不跟吧·没 / 否定优先 —— 全部一致）。以前卡走宽容版 `completionCardAnswerVerdict`
 *     ⇒ 同一句「做完了没」对话判「不算」、卡判「同意」。
 *   · R4-F2：卡面按 {@link isCompletionConfirmQuestion} 认 —— **只认逐字含「要不要现在收尾」的照抄卡面**；
 *     关键词猜（收尾 / 收工 / 结案 / 确认完成…）与裸「确认」都删了 ⇒ 别的卡（改范围批准卡）答「确认」
 *     不会被当成收尾点头。
 *   · **认不出来时不静默**：`logger.warn` + 返回 `diagnostic`（回执里带一行诊断）。
 *
 * @param {{readPendingEntries: (id: string) => any[], userSpokeAt: Map<string, number>, lastUserMessages: Map<string, string>, logger?: any}} deps
 * @returns {(input: {goalId?: string, sessionId?: string}) => Promise<{confirmed: boolean, rejected: boolean, at: number, quote: string, question: string, diagnostic: string}>}
 */
export function createConfirmCompletionChannel({
    readPendingEntries = () => [],
    userSpokeAt = new Map(),
    lastUserMessages = new Map(),
    logger = console,
} = {}) {
    return async ({ goalId: targetGoalId, sessionId: targetSessionId } = {}) => {
        const target = String(targetSessionId ?? '').trim() || String(targetGoalId ?? '').trim();
        const nothing = { confirmed: false, rejected: false, at: 0, quote: '', question: '', diagnostic: '' };
        if (target === '') return nothing;
        // ★★ ① 用户**答了那张确认卡** ⇒ 也是答复。
        //   ★ 认法（R4-F2：只认照抄的卡面）：那条问题的正文含「要不要现在收尾」（{@link isCompletionConfirmQuestion}），
        //     且**已经有答复**。
        //   ★ 答复的归档 = **同一个** {@link completionReplyVerdict}（R4-F1：卡与对话共用一把尺）。
        let card = null;
        // ★ 兜底诊断用：有一张已答的卡，答复里**正好出现我们的选项字**（确认收尾 / 还没完），
        //   但那张卡的问题正文不是照抄的确认卡面 ⇒ 多半是模型改写了卡面。**不认它，但要留诊断**。
        let unbound = null;
        try {
            const pending = readPendingEntries(target);
            const list = Array.isArray(pending) ? pending : [];
            // ★ 从**最新**那条往前找：多张确认卡时，用**最近那张已答的卡**的答复时刻
            //   （否则会停在旧的已答卡上 ⇒ 用户答了新卡也不认）。
            for (let i = list.length - 1; i >= 0; i -= 1) {
                const one = list[i];
                const answer = typeof one?.answer === 'string' ? one.answer : '';
                if (answer.trim() === '') continue;
                const questions = Array.isArray(one?.questions) ? one.questions : [];
                if (questions.some((q) => isCompletionConfirmQuestion(q?.question))) {
                    // ★ R5-A：先把点卡答复归一化（去行首「· 」/ 截「—— 说明」），再送**同一把尺** ——
                    //   整行卡面选项（「· 确认收尾 —— …」）与短选项字（「确认收尾」）两侧一样认得出。
                    const verdict = completionReplyVerdict(normalizeCompletionCardAnswer(answer));
                    card = {
                        approved: verdict === 'approve',
                        rejected: verdict === 'reject',
                        recognized: verdict !== '',
                        answer,
                        at: Number(one?.answeredAt ?? 0),
                        callId: String(one?.callId ?? ''),
                    };
                    break;
                }
                if (unbound === null && (
                    (COMPLETION_CONFIRM_OPTION_APPROVE !== '' && answer.includes(COMPLETION_CONFIRM_OPTION_APPROVE))
                    || (COMPLETION_CONFIRM_OPTION_REJECT !== '' && answer.includes(COMPLETION_CONFIRM_OPTION_REJECT))
                )) {
                    unbound = {
                        callId: String(one?.callId ?? ''),
                        answer,
                        at: Number(one?.answeredAt ?? 0),
                    };
                }
            }
        } catch (error) {
            // degrade: 读不到待答清单 ⇒ 当「没答过卡」（不猜）
            logger?.debug?.(`[dsh-goal-contract] 读待答清单失败（按没答过卡处理）: ${error?.message ?? error}`);
            card = null;
        }
        // ★★ ② 用户这一轮在**对话里**说了话 ⇒ 看那句话（同一把尺：completionReplyVerdict）。
        const spokeAt = Number(userSpokeAt.get(target) ?? 0);
        let spoken = null;
        if (spokeAt > 0) {
            const said = String(lastUserMessages.get(target) ?? '');
            spoken = { verdict: completionReplyVerdict(said), quote: said.slice(0, 200), at: spokeAt };
        }
        // ★★ ③ 两个来源按时刻取较新者（同刻 ⇒ 卡优先）。
        //   ★ 「卡存在但答复认不出来」也算一张卡占住它的时刻：只有**比它更新**的对话答复才作数
        //     （否则卡片点击会把 userSpokeAt 刷到点击时刻、配上上一轮对话的旧话 ⇒ 等于拿旧话盖章）。
        const cardAt = card !== null ? Number(card.at ?? 0) : 0;
        const cardUsable = card !== null && card.recognized === true;
        if (spoken !== null && (card === null || spoken.at > cardAt)) {
            if (spoken.verdict === 'approve') {
                return {
                    confirmed: true,
                    rejected: false,
                    at: spokeAt,
                    quote: spoken.quote,
                    question: COMPLETION_CONFIRM_CARD_TEXT,
                    diagnostic: '',
                };
            }
            if (spoken.verdict === 'reject') {
                return {
                    confirmed: false,
                    rejected: true,
                    at: spokeAt,
                    quote: spoken.quote,
                    question: COMPLETION_CONFIRM_CARD_TEXT,
                    diagnostic: '',
                };
            }
            // 最新那句话不是点头也不是拒绝（例如一句问话）⇒ 不猜。
            return { confirmed: false, rejected: false, at: spokeAt, quote: spoken.quote, question: '', diagnostic: '' };
        }
        if (cardUsable) {
            return {
                confirmed: card.approved === true,
                rejected: card.rejected === true,
                at: cardAt,
                quote: String(card.answer ?? '').slice(0, 200),
                question: COMPLETION_CONFIRM_CARD_TEXT,
                diagnostic: '',
            };
        }
        // ★★ ④ 照抄的确认卡答了，但答复既不算点头也不算拒绝（例如备注里写「做完了没」）
        //   ⇒ **不静默**：日志 + 回执里带一行诊断。
        if (card !== null && card.recognized !== true) {
            const diagnostic = '有一张确认卡已经答复了，但答复既不算点头也不算拒绝（按「还没答复」处理）：'
                + `callId=${card.callId}，答复=「${String(card.answer ?? '').slice(0, 80)}」。`
                + `答复请落在卡面的两个选项上（「${COMPLETION_CONFIRM_OPTION_APPROVE}」/「${COMPLETION_CONFIRM_OPTION_REJECT}」）；`
                + '问句 / 反问（「做完了没」）不算点头。';
            logger?.warn?.(`[dsh-goal-contract] ${diagnostic}`);
            return { ...nothing, at: cardAt, quote: String(card.answer ?? '').slice(0, 200), diagnostic };
        }
        // ★★ ⑤ 有一张已答的卡，答复像我们的选项字，但问题正文不是照抄的确认卡面
        //   ⇒ **不算收尾点头**（别的卡的回答不能拿来关目标）+ 留诊断（多半是模型改写了卡面）。
        if (unbound !== null) {
            const diagnostic = '有一张已答的卡，答复里出现收尾确认的选项字，但那张卡的问题正文不是照抄的确认卡面'
                + `（缺「${COMPLETION_CONFIRM_QUESTION_MARK}」）⇒ 不算收尾点头（别的卡的回答不能拿来关目标）：`
                + `callId=${unbound.callId}，答复=「${String(unbound.answer ?? '').slice(0, 80)}」。`
                + '请调 goal_ask(action:"ask") 把收尾确认卡**照抄**挂给用户（卡面与两个选项逐字照抄），用户答完再调一次 complete。';
            logger?.warn?.(`[dsh-goal-contract] ${diagnostic}`);
            return { ...nothing, at: Number(unbound.at ?? 0), quote: String(unbound.answer ?? '').slice(0, 200), diagnostic };
        }
        return nothing;
    };
}


/**
 * 「这一轮用户发过话」的台账（**模块级**，测试可以 clear() 模拟 DSH 重启）。
 *
 * ★ 2026-11-10 修 P0-5：原来它是 apply() 里的 const Map，藏在闭包里——
 *   真机取证只能靠 apply-error.log 里的 spokeAt 读数，测试**完全碰不到它**，
 *   于是验收员两次都说「未证清空内存后端到端」。提到模块级后，
 *   `USER_SPOKE_AT.clear()` 就等价于「重启了一次」，可以直接断言。
 */
export const USER_SPOKE_AT = new Map();

/**
 * 「用户这一轮**说了什么**」的台账（会话 id → 原话文本，模块级，测试可 clear）。
 *
 * ★★ 2026-11-14（用户拍板要修的面板缺口）：
 *   面板上那张「待你拍板」卡片有一句「你这轮说了什么」。`client.js` 一直在读
 *   `pending.userQuote`，但**写入侧从来没写过这个字段**（`onPending` 只写 6 个键），
 *   于那句话永远显示兜底文案 —— 用户看不到自己说过的话，就没法判断「我这句是不是那个意思」。
 *
 * ★ 写入口**只有一个**：`agent/pre-step` 里判定为**人类回合**（`isHumanUserMessage`）
 *   且**第一次**记这一轮时才写（与 {@link USER_SPOKE_AT} 同一个判定块、同一处写入点）。
 *   ★★ 铁律：**模型没有任何工具能写这张表** —— 与 `USER_SPOKE_AT` 完全一致。
 *      否则模型可以自己编一句「用户说过的话」塞进卡片，那就是伪造证据。
 *
 * ★ 只存**截断后**的短文本（见 {@link LAST_USER_TEXT_MAX}）：卡片上只显示一句摘要，
 *   存整段长文没有价值，反而会让内存随对话无限增长。
 */
export const LAST_USER_TEXT = new Map();

/** 「用户这一轮说了什么」最多存多少字（卡片上是一行摘要，不是聊天记录）。 */
export const LAST_USER_TEXT_MAX = 200;

/**
 * ★★ task-126：用户**这一轮原话的全文**（会话 id → 原文）。
 *
 * ★ 为什么要有这张表（与 {@link LAST_USER_TEXT} 不是一回事）：
 *   `LAST_USER_TEXT` 只留 200 字摘要（面板卡片上显示一行），**规则层抓承诺要的是全文** ——
 *   用户那句承诺常常在消息的**后半段**，截断了就抓不到。
 *
 * ★ 写入口**只有一个**：`agent/pre-step` 里判定为**人类回合**的那一处
 *   （与 {@link LAST_USER_TEXT} 同一个判定块、同一处写入点）——
 *   **模型没有任何工具能写这张表**，模型伪造不了「用户说过的话」。
 *
 * ★ 读出口**只有一个**：回合结束（`agent/turn-stopping`）的承诺捕获 —— 读完即删，
 *   跟 `assistantBuffers` 一个生命周期（回合结束就不再留着）。
 */
export const LAST_USER_FULL_TEXT = new Map();

/** 用户原话全文最多存多少字（够抓承诺就行；超长消息截断，截断点之后不算承诺）。 */
export const LAST_USER_FULL_TEXT_MAX = 4000;

/**
 * 「人类许可」判定（F-R1，2026-11-11 t3 · 复核单 t2 判出的 medium）。
 *
 * ★ 为什么要有它（病根，逐行推演）：
 *   以前的信号是「**本会话 10 分钟内用户发过话**」。而模型**恰恰只能在用户说话那一轮**
 *   声明契约（否则 pre-execute 的目标变更闸直接 deny）——
 *   于是这个许可**几乎恒真**：模型只要在用户刚说完话的那一轮声明一份带
 *   `done: true` 的里程碑，就能**无证据**落地（降级闸形同虚设）。
 *
 * ★ 现在的语义：许可必须**由本次请求引起**（两条，缺一不可）：
 *   ① **那条点头许可刚被用掉**（approvedAt > 0）→ 许可（一次一用）；
 *   ② **用户是在闸问过之后才说话**（spokeAt > askedAt）→ 他在回应闸 → 许可；
 *   ③ 只是**之前**说过话（spokeAt <= askedAt）→ **不算**许可。
 *
 * ★ 纯函数（不读任何台账）→ 可以被用例直接钉住，index.js 那边只做「取数 + 调用」。
 *
 * @param {{spokeAt?: number, askedAt?: number, approvedAt?: number}} input
 *   - `spokeAt`：用户**这一轮**发话的时刻（0 = 没发话）。
 *   - `askedAt`：闸**问过用户**的时刻（0 = 还没问过）。
 *   - `approvedAt`：闸**问过之后**用户批准的时刻（0 = 还没批准过）。
 * @returns {boolean} 算不算「人类许可」。
 */
export function isHumanApprovalGranted({ spokeAt = 0, askedAt = 0, approvedAt = 0, messageApproves = false } = {}) {
    // ① 那条点头许可被用过 → 许可（用户亲手点的，最硬）。
    if (Number(approvedAt ?? 0) > 0) return true;
    // ★★★ t122（用户 2026-12-10 拍板 + t107 真机实测）：
    //   **「用户 10 分钟内发过话」本身不再构成批准**。
    //   旧口径是 `spokeAt > askedAt`（用户在闸问过之后说过话就算许可）——
    //   真机上的漏洞是：闸**只是被调用过**就记下了「问过」的时间戳，卡根本没弹给用户看，
    //   于是用户随口说句别的 ⇔ 许可 ⇒ 改范围/验收静默通过（t107 现场，revision 1→2，
    //   账本 `approvedBy=None`、`userApproved={question:''}` —— 一个问题都没问过）。
    //   ★ 现在要**两个条件同时成立**：
    //     ① 闸**真的**问过（askedAt > 0，且那张卡确实弹给了用户 —— 由调用方保证）；
    //     ② 用户这一次说的话**本身就是在要求这次改动**（messageApproves：逐字对上新旧值）。
    //   ★ 只是「用户在问过之后说过话」不够 —— 那正是会被一句话蒙过去的口径。
    const asked = Number(askedAt ?? 0);
    // ① 用户**对那张真卡**给过答复（卡确实弹给他看过：askedAt 只来自 pendingGoalChanges）→ 许可。
    if (asked > 0 && Number(spokeAt ?? 0) > asked) return true;
    // ② 用户**这句话本身就在要求这次改动**（逐字对上新旧值）→ 许可（没有卡也算）。
    return messageApproves === true;
}

/**
 * ★★★ t125（blocker）：**这套改动是什么**的确定性指纹。
 *
 * ★ 为什么要它：t124 真机复现的绕过是「**上一轮**的卡被当成了**这一次**改动的批准」——
 *   闸在 declare 那一轮写了 pending(askedAt)，下一轮用户说了句**无关**的话，
 *   `spokeAt > askedAt` 成立 ⇒ amend 静默通过。
 *   ⇒ 批准必须**绑定到这一次改动本身**：pending 里记下指纹，重试时指纹不一致就等于「没问过这次」。
 *
 * @param {any} args 这次调用要改的字段（allow / deny / acceptance / milestones / appendMilestones / objective）。
 * @returns {string} 指纹（同一次改动两次调用必得同一个串）。
 */
export function goalChangeSignatureOf(args = {}) {
    const flat = (value) => (Array.isArray(value)
        ? value.map((one) => (typeof one === 'string' ? one : String(one?.title ?? one?.claim ?? one?.id ?? ''))).join('|')
        : '');
    return [
        flat(args?.allow),
        flat(args?.deny),
        flat(args?.acceptance),
        flat(args?.milestones),
        // ★★★ t129（真机复验挖出的高缺陷）：`appendMilestones`（只追加验收）**也是改验收**，
        //   必须进指纹 —— 以前这一格恒空 ⇒ 两次**不同**的追加拿到同一个指纹 ⇒
        //   「上一轮那张卡」会给这一轮的改动盖章（t125 建立的「批准必须绑到这一次改动」被绕开）。
        flat(args?.appendMilestones),
        String(args?.objective ?? ''),
    ].join('::');
}

/**
 * ★★★ t125：这次改动**动了哪些字面上的东西**（用来判「用户这句话是不是就在说它」）。
 *
 * @param {any} args 这次调用要改的字段。
 * @returns {string[]} 标题 / claim / 范围项（长的在前，凑够可判）。
 */
export function goalChangeTargetsOf(args = {}) {
    const out = [];
    const push = (value) => {
        if (!Array.isArray(value)) return;
        for (const one of value) {
            if (typeof one === 'string') { if (one.trim() !== '') out.push(one.trim()); continue; }
            const text = String(one?.claim ?? one?.title ?? one?.id ?? '').trim();
            if (text !== '') out.push(text);
            // 里程碑带验收条目时，子项也要能被「用户原话」对上。
            if (Array.isArray(one?.acceptance)) push(one.acceptance);
        }
    };
    push(args?.acceptance);
    push(args?.milestones);
    // ★★★ t129（真机复验挖出的高缺陷）：`appendMilestones`（只追加验收）**也要算「这次动了哪几项」**。
    //   以前不算 ⇒ targets 恒空 ⇒ `approvalRequestedByMessage` 永远对不上 ⇒
    //   **用户在对话里点名要加的那条也批不下来**（模型被迫改用 milestones 全量形状才过得去）。
    push(args?.appendMilestones);
    push(args?.allow);
    push(args?.deny);
    const objective = String(args?.objective ?? '').trim();
    if (objective !== '') out.push(objective);
    return out;
}

/**
 * ★★★ t122：**用户这条消息本身是不是就在要求这次改动**（逐字对上新旧值语义）。
 *
 * 判据（确定性、不调模型）：用户这句话里**原样出现了**这次要动的那几项之一
 * （验收条目的标题 / 范围项 / 里程碑标题），且不是一句与改动无关的闲话。
 *
 * ★ 为什么只认「原样出现」：这是**闸**，宁可多弹一次卡，也不许把「用户随口说了句别的」
 *   当成对某个具体改动的批准。
 *
 * @param {{spoken?: string, targets?: string[]}} input 用户原话 + 这次动到的条目。
 * @returns {boolean}
 */
export function approvalRequestedByMessage({ spoken = '', targets = [] } = {}) {
    const text = String(spoken ?? '').trim();
    if (text === '') return false;
    const list = Array.isArray(targets) ? targets : [];
    // ★ t125：整串没命中时，再按**词元**比一次 —— 用户的答复通常是「把 README 也更新一下」这种
    //   自然语言，而目标是「原始目标\n并把 README 也更新一下」这种长串：整串永远对不上，
    //   但**都提到的那几个词**（README）能对上。门槛 5 个字，避免「a1」「src」这种在闲话里撞上。
    const tokensOf = (value) => String(value ?? '')
        .split(/[\s，,。;；、:：()（）\[\]【】/\\|"'`]+/u)
        .map((one) => one.trim())
        .filter((one) => one.length >= 5);
    const spokenTokens = new Set(tokensOf(text));
    for (const one of list) {
        const needle = String(one ?? '').trim();
        // 太短的片段（「a1」「src」这种）不算 —— 容易在闲话里撞上，等于没闸。
        if (needle.length < 4) continue;
        if (text.includes(needle)) return true;
        for (const token of tokensOf(needle)) {
            if (spokenTokens.has(token)) return true;
        }
    }
    return false;
}

/**
 * 同一轮里**已经拦过一次**的会话 → 上次拦截的时间戳。
 *
 * ★ 为什么要它（真机截图里连续两条一模一样的「这一轮你没有发消息」）：
 *   模型被拦之后往往以为是新错误，于是换个工具再试、再被同一句话拦一次，
 *   看上去像死循环。第二轮起改成回一句「已经拦过了，说明为什么不用改」——
 *   信息量不同，模型不会把同一句话当新线索。
 */
export const GOAL_CHANGE_DENIED_AT = new Map();
/** 同一轮判定的时间窗（毫秒）。取 5 分钟：足够覆盖一轮里连续重试，又不会跨到下一轮。 */
export const GOAL_CHANGE_DENY_WINDOW_MS = 5 * 60 * 1000;

/* ═══════════════════════════════════════════════════════════════════════════
 * ★★★ t139（blocker）：**一次 gated 调用只评估一次**
 *
 * ★ 病根（t138 第六轮真机复验）：闸在两个入口各跑一次 ——
 *   ① `ctx.tools.guard`（单调硬边界，拿不到 `{kind:'deny'}` 但能拒）；
 *   ② `tools/pre-execute`（能返回 `{kind:'deny', reason}`）。
 *   两个入口跑的是**同一个函数**，而那个函数会**消费批准**
 *   （待点头卡 `pendingGoalChanges.delete` 与「问过」时间戳）⇒
 *   第一次评估把批准用掉、第二次评估看到「什么都没有了」⇒ **再拒一次**。
 *   真机表现：用户明明批准了、同一个调用改成什么样都过不去，apply-error 里留**两行**
 *   goal-gate 诊断（一行一个入口）。
 *
 * ★ 修法（不删任何一道闸，也不放松判定）：两个入口之间做**一次性交接** ——
 *   谁先评估，就把「这次调用的结论」放这儿；另一个入口**直接复用**，不再评估、
 *   不再写第二行诊断、更不再消费一次批准。
 *
 * ★ 三条安全口径（缺一条就会把闸变松）：
 *   ① **只交接「放行」**（`decision === null`）：拒绝是终态，宿主拿到拒绝就不会再进第二道，
 *      留着一条旧的「拒绝」反而会误伤后面那次**真的被批准了**的重试。
 *   ② **交接只给「另一个入口」**（`role` 必须不同）：同一个入口重复进入必须**重新评估**，
 *      否则「模型隔了几毫秒又发一次一模一样的调用」会白拿上一次的放行。
 *   ③ **只管道 1 秒内的**（{@link GOAL_GATE_HANDOFF_TTL_MS}）：两道闸是**同一次调用**里
 *      前后脚跑的（毫秒级），1 秒足够；过了就不认，宁可重算。
 * ═══════════════════════════════════════════════════════════════════════════ */

/** 两个入口之间交接的保鲜期（毫秒）：同一次调用的两道闸是前后脚跑的，1 秒绰绰有余。 */
export const GOAL_GATE_HANDOFF_TTL_MS = 1000;

/** 交接表：key = 会话 + 工具 + 这次改动的指纹。 */
export const GOAL_GATE_HANDOFF = new Map();

/** 闸的入口名（交接靠它判「是不是另一个入口」）。 */
export const GOAL_GATE_ROLE_GUARD = 'guard';
export const GOAL_GATE_ROLE_PRE_EXECUTE = 'pre-execute';

/**
 * 一次 gated 调用的交接键（**纯函数**）。
 *
 * ★ 用「会话 + 工具 + 动作 + 承诺面指纹」：指纹已经包含这次要改的全部承诺面字段
 *   （allow / deny / acceptance / milestones / appendMilestones / objective）⇒
 *   **内容不同**的两次调用永远不会撞键；动作也要进键（declare 与 amend 的指纹可能一样，
 *   但它们是两件事，不许互相顶替）。
 *
 * @param {{sessionId?: string, tool?: string, action?: string, signature?: string}} input
 * @returns {string}
 */
export function goalGateHandoffKey({ sessionId = '', tool = '', action = '', signature = '' } = {}) {
    return [
        String(sessionId ?? ''),
        String(tool ?? ''),
        String(action ?? ''),
        String(signature ?? ''),
    ].join('\u0000');
}

/**
 * 取另一个入口留下的结论（**一次性**：取到就删）。
 *
 * @param {string} key 交接键。
 * @param {string} role 这次是哪个入口在取（`guard` / `pre-execute`）。
 * @param {number} [nowMs] 当前时刻（可注入，便于测试）。
 * @returns {{hit: boolean, decision?: any}} `hit=false` = 没有可复用的结论，调用方要自己评估。
 */
export function takeGoalGateHandoff(key, role, nowMs = Date.now()) {
    const entry = GOAL_GATE_HANDOFF.get(key);
    if (!entry) return { hit: false };
    // ③ 过期的不认（宁可重算，也不拿一条旧结论冒充这一次的）。
    if (nowMs - Number(entry.at ?? 0) > GOAL_GATE_HANDOFF_TTL_MS) {
        GOAL_GATE_HANDOFF.delete(key);
        return { hit: false };
    }
    // ② 同一个入口重复进入 ⇒ 必须重新评估（否则一模一样的重试会白拿上次的放行）。
    if (String(entry.role ?? '') === String(role ?? '')) return { hit: false };
    GOAL_GATE_HANDOFF.delete(key);
    return { hit: true, decision: entry.decision };
}

/**
 * 把这次评估的结论留给另一个入口（**只放行**，见文件上方口径①）。
 *
 * @param {string} key 交接键。
 * @param {string} role 这次是谁评估的。
 * @param {any} decision 结论（`null` = 放行）。
 * @param {number} [nowMs] 当前时刻（可注入，便于测试）。
 * @returns {void}
 */
export function putGoalGateHandoff(key, role, decision, nowMs = Date.now()) {
    if (decision !== null && decision !== undefined) return;
    // 顺手清掉过期的（表很小，成本可以忽略；不清会随会话数慢慢涨）。
    for (const [k, v] of GOAL_GATE_HANDOFF) {
        if (nowMs - Number(v?.at ?? 0) > GOAL_GATE_HANDOFF_TTL_MS) GOAL_GATE_HANDOFF.delete(k);
    }
    GOAL_GATE_HANDOFF.set(key, { role: String(role ?? ''), decision: null, at: nowMs });
}

/* ═══════════════════════════════════════════════════════════════════════════
 * 失败计数器（纯内存）
 *
 * ★ 这一块是**独立零件**：计数、阈值判定、清零三个能力与「谁在用」是分开的 ——
 *   零件本身是纯函数（不落盘、不发事件、不知道宿主是谁）。
 *   **接线**在别处，三处（各自位置有注释）：
 *     ① 建实例：apply() 里 `const failCounter = createFailCounter();`
 *     ② 喂计数：tools/result 钩子里（失败 countUp / 成功 reset）—— 复用现成钩子，不另造一个
 *     ③ 拦下来：漂移守卫 ctx.tools.guard 里（放行之前判一次，见 failInterruptDenial）
 *
 * ★ 为什么要有它：
 *   模型在同一个工具上连续失败很多次，通常意味着它陷进了死循环
 *   （参数写错 / 路径不存在 / 反复调同一个命令）。到某个次数就该拦一下，
 *   而不是让它把整轮预算耗光。
 *
 * ★ 三条设计口径：
 *   ① **按「会话 + 工具名」分别计数**（t32 起会话维度是必须的）——
 *      A 工具失败不影响 B 工具的计数；A 会话失败不影响 B 会话的计数
 *      （以前只有工具名维度、插件级一份计数 ⇒ 主会话失败 3 次 + 子代理失败 3 次就把子代理误拦，t25 真机）。
 *      混在一起算的话，读文件失败 5 次会把写文件的失败次数也带上去。
 *   ② **只读工具永不计数** —— 见 {@link READONLY_TOOL_NAMES} 的理由。
 *   ③ **纯内存（Map），不落盘** —— 计数是**当前这一轮**的现象，
 *      不是要跨会话留存的证据；落盘会变成第二份真相，还得多一道清理。
 * ═══════════════════════════════════════════════════════════════════════════ */

/** 连续失败多少次算「卡死」——达到就由下一张单接上拦截。 */
export const FAIL_INTERRUPT_THRESHOLD = 6;

/**
 * 只读工具：它们失败再多次也没有破坏性，永不计数。
 *
 * ★ 为什么只读不计数（一句话）：
 *   读文件失败只说明「这次没找到 / 没权限」，**没有把任何状态改坏**，
 *   而写工具失败往往意味着「已经改了一半」——后者才需要拦。
 *   把只读工具算进去会误伤最正常的排查动作（换个路径再读一次）。
 *
 * ★ 这个名单是**白名单**：名单里的恒不计数；名单外的默认都要计数。
 */
export const READONLY_TOOL_NAMES = Object.freeze([
  'read',
  'grep',
  'glob',
  'ops_grep',
  'ops_inspect_local_file',
  'ops_glob',
  'list_agents',
  'list_windows',
  'list_apps',
  // ★★★ t154（F13）：这里原来写着 `goal_status` / `note` / `goal_history` 三个只读工具
  //   「已合并成 goal，仍然全只读」—— 那是 0.4.0 的口径，**现在不成立**：
  //   0.5.0 的四个工具每个都同时有读动作和写动作（`goal_lifecycle` 的 status 只读但
  //   declare / amend / complete 写账本；`goal_note` 的 list 只读但 add / settle 写；
  //   `goal_milestone` 的 list 只读但 add / accept / waive 写；`goal_ask` 的 ask / void 写）,
  //   而这份白名单是**按工具名**判的（拿不到 action），所以这四个**都进不来**。
  //   ⇒ 不列它们不是漏了，是故意的（列进来会让「改账本的失败」被当成只读失败、不再计数）。
  //   ★ 什么条件下才该删这份名单本身：等判定从「按工具名」改成「按工具 + action」之后 ——
  //     那时只读的 status / list 才可能被单独放进来。
]);

/** 白名单查表用（内部，不导出）。 */
const READONLY_TOOL_NAME_SET = new Set(READONLY_TOOL_NAMES);

/**
 * ★★★ t32：失败计数器按会话隔离后的清理口径 —— **等价 TTL 清理**（纯内存，惰性清）。
 *
 * ★ 为什么不用「会话结束」钩子：本仓现有 `ctx.on` 里与会话有关的事件只有 `session/event` 与
 *   `workspace/session-activity`（后者是归档前问还有没有在跑的活，不是「会话释放」信号），
 *   没有可复用的 per-session 释放/结束回调。⇒ 用 TTL：**每个会话桶记最后一次失败的时刻**，
 *   每次记失败时顺手 prune 掉超过 TTL 没再失败的会话桶；查/清时过期桶也视为不存在。
 *   TTL = 30 分钟：正在连续重试的会话每次失败都会刷新 at，绝不会被清；
 *   只有「早就不再失败、也再没动过」的会话桶才会被回收，防 Map 无限涨。
 * ★ 另外导出 `clearSession(sessionId)`：将来若接上会话结束/释放信号，直接按会话清即可。
 */
export const FAIL_COUNTER_SESSION_TTL_MS = 30 * 60 * 1000;

/**
 * **零件层**的固定兜底桶：直接调用 {@link createFailCounter} 时，空 / 空白会话 id 落在这里
 * （用控制字符前缀，不会与真实会话 id 撞车；也不等于「所有人都算在一起」）。
 * ★★★ t35：**只在零件层被直接调用时使用** —— 接线层（apply 的 tools/result 钩子）在计数前就早退
 *   `if (sessionId === '' || tool === '') return;` ⇒ 取不到会话 id 的调用**不计数、guard 直接放行（fail-open，不误伤）**，
 *   兜底桶在接线层不可达（lane-fail-counter 覆盖的是零件层；lane-fail-wire 覆盖接线层的行为）。
 */
export const FAIL_COUNTER_FALLBACK_SESSION = '\u0000no-session';

/**
 * 建一个失败计数器（**按会话 + 工具名隔离**，纯内存）。
 *
 * ★ 纯内存：计数存在闭包里的 Map 里，**不落盘**、不写台账、不发任何事件。
 * ★ 每次调用 {@link createFailCounter} 得到一份**互不影响**的独立计数。
 * ★★★ t32：会话维度 —— 四个方法都收 `(sessionId, toolName)`：
 *   - 内部结构 = `Map<会话 key, { counts: Map<工具名, 次数>, at: 最后一次失败时刻 }>`；
 *   - `sessionId` 为空（'' / 空白 / null）⇒ 落固定兜底桶 {@link FAIL_COUNTER_FALLBACK_SESSION}，
 *     **不许退化成全班共用**（兜底桶与任何正常会话互不污染）；
 *   - 阈值 {@link FAIL_INTERRUPT_THRESHOLD}=6 与只读白名单 {@link READONLY_TOOL_NAMES} 均未动。
 * ★★★ t35（口径与实现对齐，纯注释）：兜底桶是**零件层**语义 —— 直接调用本函数时空 / 空白会话 id 落固定桶。
 *   **接线层**（apply 的 tools/result 钩子）取不到会话 id 的调用**不计数、直接放行（fail-open，不误伤）**：
 *   钩子在计数前就 `if (sessionId === '' || tool === '') return;` 早退，guard 查不到桶就不拦 —— 兜底桶在接线层不可达。
 *
 * @param {{ ttlMs?: number, now?: () => number }} [options] 仅供测试注入时钟/TTL；不传走默认 30 分钟。
 * @returns {{
 *   countUp: (sessionId: string, toolName: string) => number,
 *   reset: (sessionId: string, toolName: string) => void,
 *   current: (sessionId: string, toolName: string) => number,
 *   shouldInterrupt: (sessionId: string, toolName: string) => boolean,
 *   clearSession: (sessionId: string) => void,
 * }}
 */
export function createFailCounter(options = {}) {
  const ttlMs = Number(options?.ttlMs) > 0 ? Number(options.ttlMs) : FAIL_COUNTER_SESSION_TTL_MS;
  const now = typeof options?.now === 'function' ? options.now : () => Date.now();
  /** 会话 key → { counts: Map<工具名, 连续失败次数>, at: 最后一次失败时刻 }。 */
  const sessions = new Map();

  /** 会话 id 归一（零件层）：取不到（空 / 空白）⇒ 固定兜底桶（不是 ''，也不与正常会话共用；接线层不会走到这里）。 */
  const sessionKeyOf = (sessionId) => {
    const raw = String(sessionId ?? '').trim();
    return raw === '' ? FAIL_COUNTER_FALLBACK_SESSION : raw;
  };
  /** 工具名统一成字符串（undefined / null 归一成 ''，不会互相撞车）。 */
  const toolKeyOf = (toolName) => String(toolName ?? '');
  /** 惰性清理：所有超过 TTL 没再失败的会话桶直接删掉（防 Map 无限涨）。 */
  const pruneExpired = () => {
    const currentMs = Number(now());
    for (const [sessionKey, bucket] of sessions) {
      if (currentMs - Number(bucket.at ?? 0) > ttlMs) sessions.delete(sessionKey);
    }
  };
  /** 取某会话的活桶（过期的当不存在并顺手删）。 */
  const liveBucketOf = (sessionId) => {
    const sessionKey = sessionKeyOf(sessionId);
    const bucket = sessions.get(sessionKey);
    if (!bucket) return null;
    if (Number(now()) - Number(bucket.at ?? 0) > ttlMs) {
      sessions.delete(sessionKey);
      return null;
    }
    return bucket;
  };

  /**
   * 记一次失败，返回该会话里该工具**当前**连续失败数。
   * @param {string} sessionId
   * @param {string} toolName
   * @returns {number} 记完之后的连续失败数（1 起）
   */
  const countUp = (sessionId, toolName) => {
    pruneExpired();
    const sessionKey = sessionKeyOf(sessionId);
    let bucket = sessions.get(sessionKey);
    if (!bucket) {
      bucket = { counts: new Map(), at: 0 };
      sessions.set(sessionKey, bucket);
    }
    const toolKey = toolKeyOf(toolName);
    const next = (bucket.counts.get(toolKey) ?? 0) + 1;
    bucket.counts.set(toolKey, next);
    bucket.at = Number(now());
    return next;
  };

  /**
   * 某会话里某工具成功 → 清零（只清这条会话的这个工具，不影响别的工具/会话）。
   * @param {string} sessionId
   * @param {string} toolName
   * @returns {void}
   */
  const reset = (sessionId, toolName) => {
    const sessionKey = sessionKeyOf(sessionId);
    const bucket = liveBucketOf(sessionId);
    if (!bucket) return;
    bucket.counts.delete(toolKeyOf(toolName));
    if (bucket.counts.size === 0) sessions.delete(sessionKey);
  };

  /**
   * 查该会话里该工具当前的连续失败数（没有记录 / 会话桶过期 → 0）。
   * @param {string} sessionId
   * @param {string} toolName
   * @returns {number}
   */
  const current = (sessionId, toolName) => {
    const bucket = liveBucketOf(sessionId);
    if (!bucket) return 0;
    return bucket.counts.get(toolKeyOf(toolName)) ?? 0;
  };

  /**
   * 该会话里该工具是否已经「连续失败到阈值」（≥ {@link FAIL_INTERRUPT_THRESHOLD}）。
   * ★ 只读工具**恒 false**（白名单，见 {@link READONLY_TOOL_NAMES}；按工具名判，与原来一致）。
   * @param {string} sessionId
   * @param {string} toolName
   * @returns {boolean}
   */
  const shouldInterrupt = (sessionId, toolName) => {
    const toolKey = toolKeyOf(toolName);
    if (READONLY_TOOL_NAME_SET.has(toolKey)) return false;
    return current(sessionId, toolName) >= FAIL_INTERRUPT_THRESHOLD;
  };

  /**
   * 显式清掉某个会话的全部计数（只动这一个会话桶；**零件层**直接调时，空会话 id 清的是兜底桶
   * {@link FAIL_COUNTER_FALLBACK_SESSION}；接线层取不到会话 id 的调用本来就不计数，见上）。
   * @param {string} sessionId
   * @returns {void}
   */
  const clearSession = (sessionId) => {
    sessions.delete(sessionKeyOf(sessionId));
  };

  return { countUp, reset, current, shouldInterrupt, clearSession };
}

/* ══════════════════════════════════════════════════════════════════════════
 * 「强制打断」· 失败判据（纯函数，模块级导出 ⇒ 能被单独被测）
 * ══════════════════════════════════════════════════════════════════════════ */

/**
 * 判「这次工具调用是不是失败了」。
 *
 * ── 宿主把命令退出码放在哪（**读 dsh-ops 源码 + 真机会话日志核实，不是猜的**）──
 *   ① `result.meta.opsShell.exitCode`
 *      —— dsh-ops 自己的 shell 事实命名空间（`lib/shells/presentation.js` 的
 *      `bashPresentationMeta`：`{ opsShell: { exitCode } }`）；
 *      宿主 pipeline 把 `output.presentationMeta` 的产物放进 `result.meta`。
 *   ② `result.value.exitCode`
 *      —— 工具**规范返回值**的顶层字段（`lib/shells/tool.js` 的 `BASH_OUTPUT_SCHEMA`
 *      与 `lib/shells/host-contract.js` 的 `HOST_BASH_OUTPUT_SCHEMA` 都声明了它）。
 *   ③ 渲染文本里的 `[ exit code: N]` 标记 —— **兜底**（宿主只把退出码拼进输出文本
 *      时的形状；`lib/shells/tool.js` 的 `renderBashResult` 与 `host-contract.js`
 *      的 `renderHostBash` 都拼它，而且都排在输出**最后**）。
 *
 * ── 为什么必须补这一路（这就是本条要修的病）──
 *   宿主对命令类工具的契约是「**退出码非 0 照样算调用成功**，只把退出码报告出来」
 *   （dsh-ops `lib/shells/tool.js` 注释原文：
 *   `A non-zero exit is reported rather than raised; only an infrastructure failure
 *    (a spawn failure) rejects the call.`）
 *   ⇒ 只看 `isError` 的话，**ops_bash 的失败在插件眼里永远是成功**：
 *     failStreak 每次都被清零 ⇒「工具连续失败」检测器对命令类工具**永远不触发**。
 *
 * ── 口径（只**扩大**失败判定；别的检测器一个字都不动）──
 *   · `isError === true` ⇒ 失败（老口径，原样）。
 *   · `isError === false` 且**没有**退出码非 0 的迹象 ⇒ 成功（老口径，原样）。
 *   · 退出码非 0 ⇒ 失败（**新增**这一路）。
 *   · 拿不到退出码 ⇒ 回老口径（`isError` 缺失时看 `error` 字段）。
 *   · **只认「确实是命令结果」的退出码**：本仓 goal_* 工具的**拒绝**载荷里也带一个
 *     顶层 exitCode（那是**证据命令**的退出码，不是这次调用失败 —— 见 tools.js 的
 *     `failure()` / `evidenceOutputOf`），认错了会把「模型按提示换一条证据命令重试」
 *     这种正常流程误判成「工具连续失败」⇒ 那才是真误伤。
 *
 * @param {any} result 宿主给的工具结果。
 * @returns {boolean} 这次调用是不是失败了。
 */
export function interruptResultIsError(result) {
    if (!result || typeof result !== 'object') return false;
    if (result.isError === true) return true;
    if (typeof result.isError === 'boolean') {
        // isError === false：宿主层说这次调用成功 —— 但命令的「退出码非 0」
        // 在宿主层**不算失败**，这一路在这里补上。
        return interruptResultExitCodeFailed(result);
    }
    // isError 缺失：老口径（带 error 字段就算失败）+ 退出码这一路。
    if (result.error !== undefined && result.error !== null) return true;
    return interruptResultExitCodeFailed(result);
}

/**
 * 这个结果里有没有「命令退出码非 0」的迹象。
 *
 * @param {any} result 宿主给的工具结果。
 * @returns {boolean} 有就 true。
 */
function interruptResultExitCodeFailed(result) {
    const code = interruptResultExitCodeOf(result);
    return code !== null && code !== 0;
}

/**
 * 从宿主结果里取命令退出码（取不到就是 null）。
 *
 * ★ 顺序 = 「结构化字段优先，文本标记兜底」：
 *   结构化字段（meta.opsShell.exitCode / value.exitCode）是宿主**写出来的数字**，
 *   最准；文本标记只是渲染出来的字符串（可能被截断/改写），只在没有结构化字段时用。
 *
 * @param {any} result 宿主给的工具结果。
 * @returns {number|null} 退出码；取不到就是 null。
 */
function interruptResultExitCodeOf(result) {
    if (!result || typeof result !== 'object') return null;

    // ① dsh-ops 的 shell 事实命名空间（最明确的一处）。
    const meta = result.meta;
    if (meta !== null && typeof meta === 'object' && !Array.isArray(meta)) {
        const shell = meta.opsShell;
        if (shell !== null && typeof shell === 'object' && !Array.isArray(shell)) {
            if (typeof shell.exitCode === 'number' && Number.isFinite(shell.exitCode)) return shell.exitCode;
        }
    }

    // ② 工具规范返回值顶层 —— **只认确实是命令结果的那一份**（见上面的口径）。
    const value = result.value;
    if (value !== null && typeof value === 'object' && !Array.isArray(value) && interruptResultValueIsCommand(value)) {
        if (typeof value.exitCode === 'number' && Number.isFinite(value.exitCode)) return value.exitCode;
    }

    // ③ 兜底：渲染文本里的 `[ exit code: N]` 标记（宿主拼在输出最后）。
    return interruptResultTextExitCode(result);
}

/**
 * 这个返回值是不是**命令结果**（宿主跑过一条命令的那种）。
 *
 * ★ 判据：stdout / stderr 是**流对象** `{text, truncated, ...}`。
 *   两条命令类工具的输出契约都是这个形状（`BASH_OUTPUT_SCHEMA` /
 *   `HOST_BASH_OUTPUT_SCHEMA` 都要求 stdout/stderr 是带 text 的对象）；
 *   而本仓 goal_* 工具拒绝载荷里的 stdout/stderr 是**字符串** —— 靠这个分开，
 *   免得把「证据命令的退出码」当成「这次调用失败」。
 *
 * @param {any} value 工具的规范返回值。
 * @returns {boolean} 是命令结果就是 true。
 */
function interruptResultValueIsCommand(value) {
    const isStream = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && typeof v.text === 'string';
    return isStream(value.stdout) || isStream(value.stderr);
}

/**
 * 从渲染文本里找**最后一个** `[ exit code: N]` 标记（宿主拼在输出最后）。
 *
 * ★ 为什么取**最后一个**而不是「有没有」：
 *   命令自己的输出里可能也出现同样的字样（比如 cat 了一份日志），
 *   而宿主自己的标记一定排在最后 ⇒ 最后一个才是这次调用的真实退出码。
 *   真机 577 次 shell 调用实测：最后一个标记与 `meta.opsShell.exitCode`
 *   **100% 一致**（0 的 552 次、非 0 的 29 次）。
 *
 * @param {any} result 宿主给的工具结果。
 * @returns {number|null} 退出码；没有标记就是 null。
 */
function interruptResultTextExitCode(result) {
    const text = toolFailureText(result);
    if (typeof text !== 'string' || text === '') return null;
    // 先用一次廉价的子串判断挡掉绝大多数（结果可能有几 MB）。
    if (!text.includes('exit code:')) return null;
    const matches = [...text.matchAll(/^\s*\[\s*exit code:\s*(-?\d+)\]/gm)];
    if (matches.length === 0) return null;
    return Number(matches[matches.length - 1][1]);
}

/**
 * 连续失败被拦下时，给模型看的**拒绝文案**。
 *
 * ★ 本仓铁律：拒绝文案不许只说「不许」——**必须教它怎么改**。
 *   所以这一段固定带三样：
 *   ① 哪个工具、连续失败了几次（数字是真的，来自计数器 current()，不写死）；
 *   ② 为什么拦（避免无限重试把这一轮的时间烧光）；
 *   ③ 怎么解开 —— 三条**具体**出路：
 *      换参数/换工具再试一次 / 说明「这个工具确实用不了」 / 把卡点写清楚交给人决定。
 *
 * ★ 为什么要单独导出一个函数（而不是在 guard 里拼字符串）：
 *   文案要能**单独被测**（用例直接断言它含工具名、次数、三条出路），
 *   而且守卫那段只留「判 + 取文案」两行，逻辑不散在两处。
 *
 * @param {string} toolName 被拦的工具名
 * @param {number} failCount 该工具当前的连续失败次数（真实读数）
 * @returns {string} 拒绝文案
 */
export function formatFailInterruptDenial(toolName, failCount) {
    const tool = String(toolName ?? '').trim() || '（未知工具）';
    const times = Number(failCount) > 0 ? Number(failCount) : 0;
    return `【连续失败拦截】${tool} 已连续失败 ${times} 次 —— 同一个工具再失败下去，这一轮的时间预算会被它吃光，所以先停一下。\n`
        + '怎么解开（三条出路，挑一条继续）：\n'
        + '1) 换参数或换工具再试一次：先说清这次调用哪里不对（路径 / 参数 / 权限），改一处再调一次；换另一个工具做同一件事也行。\n'
        + `2) 说明「这个工具确实用不了」：在回复里写清 ${tool} 为什么用不了、已经试过什么（错误原文），后面的步骤就别再重复调它。\n`
        + '3) 把卡点写清楚交给人决定：把失败原文 + 你已经排除过的可能一起报出来，由人决定是换方案、换环境还是跳过这一步。\n'
        + '不用你做什么：不必把整轮重做一遍，也不必再重复同一条调用 —— 上面三条里挑一条继续就行。';
}

/**
 * 「强制打断」被拦下时给模型看的**拒绝文案**（交接文档 2.3 原样；2026-12-08 起改了「停不停」那一句）。
 *
 * ★ 2026-12-08（用户拍板「要真打断」）：命中后**这一轮会真的停**
 *   （见 {@link stopTurnOnInterrupt} → 宿主 `agent.cancel`），
 *   所以文案里原来那句「**被拦的只是这一次工具调用，会话没有停**，你可以继续往下做」
 *   **已经变成假话** ⇒ 必须改成「这一轮已经停了」。
 *   ★ 这条文案会落在会话的 tool/result 里 ⇒ **下一轮的模型看得见**
 *     （模型下一轮读历史时就知道上一轮为什么停），所以它必须说真话。
 *
 * ★ 为什么单独导出（而不是在钩子里拼字符串）：
 *   文案要能**单独被测**（用例逐字断言），而且拦截那段只留「判 + 取文案」两行，
 *   逻辑不散在两处 —— 与 {@link formatFailInterruptDenial} 同一个套路。
 *
 * ★ 「原因」那一行**按检测器分两种**（交接文档 2.3 原文只有一种泛化说法，
 *   接线时按检测器拆开，让模型一眼看出是「工具老失败」还是「原地打转」）：
 *   · toolFail → 同一工具连续失败 N 次
 *   · loop     → 同一动作连续 N 次没有新输出
 *
 * ★ 后三行（三条出路）**一个字都不改** —— 拒绝文案不许只说「不许」，
 *   必须教它接下来怎么做。
 *
 * @param {{ kind?: string, count?: number }} verdict 检测器的判定结果。
 * @returns {string} 拒绝文案。
 */
export function interruptDenyText(verdict) {
    const kind = String(verdict?.kind ?? '');
    const raw = Number(verdict?.count);
    const times = Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
    const reason = kind === 'loop'
        ? `同一动作连续 ${times} 次没有新输出`
        : `同一工具连续失败 ${times} 次`;
    return `【轮次控制 · 已拦截这一步】\n`
        + `原因：${reason}\n`
        + '\n'
        + '★ 请注意：**这一轮已经停了**（不只是这一次调用被拒）——工具体没有执行。\n'
        + '  这条拦截是「轮次控制」的强制打断出的（这一项在设置页的「轮次控制」卡里，由用户本人管理）。\n'
        + '\n'
        + '不允许「换参数再试一次」——同一个思路做 N 次没成，第 N+1 次也不会成。\n'
        + '下一轮请只做这三件事之一：\n'
        + '  ① 向用户汇报：试过哪几种、各自结果、你现在怀疑什么\n'
        + '  ② 查资料（官方文档 / 同类插件 / 代码图谱）后交叉对比\n'
        + '  ③ 用 goal_note（action:"add"）记一条拖到下一轮的尾巴（写明为什么这轮做不了）\n'
        + '\n'
        + '★ 如果你想按原来的方式继续（用户已确认这不是死循环）：\n'
        + '  · 用户回一句「继续」即可 —— 那是**新的一轮**，计数已清零，同样的调用会放行；\n'
        + '\n'
        + '★ 关闭检测器**不是模型能自行决定的事**：\n'
        + '  · 只有用户本人能在设置页把它关掉；\n'
        + '  · 如果你认为这是误拦，只能向用户说明情况、请他决定，\n'
        + '    不得自行用任何方式（改设置 / 改配置文件 / 绕过工具）关掉或削弱它。';
}

/**
 * 命中之后**只清命中的那一个**计数（2026-12-08 修 D）。
 *
 * ★ 背景（用户 2026-12-08 原话）：「这三个强制打断或互相降级到对方那里去，而不是分别判断的吗？」
 *   三个检测器**计数本身是分开的**（文本重复在 stream-breaker 的按块计数；
 *   工具失败 / 循环各有自己的 tracker —— `interruptTrackerOf` 里 fail / loop 是**两个独立实例**，
 *   判定时各取各的 kind），但**命中之后的清零是跨检测器的**：
 *   命中工具失败 → 循环的窗口也被抹掉；命中循环 → 工具失败的连续次数也被抹掉
 *   ⇒ 另一个**永远攒不到阈值**（例：工具失败已 5/6，循环命中一次 → 工具失败归零）。
 * ★ 口径（三个检测器各自独立判断，不许互相降级）：
 *   · kind === 'toolFail' ⇒ 只清 fail（**它的** failStreak 才是 toolFail 的尺子）；
 *   · kind === 'loop'    ⇒ 只清 loop（**它的** history 才是 loop 的尺子）；
 *   · 其它 / 空          ⇒ **一个都不清**（不知道是谁命中的就别乱动别人的累计）。
 * ★ 「清自己」的意义保留：拦一次、重新起算（不许变成永久锁死）——
 *   只去掉跨清零，不去掉自清零。
 *
 * ★ 为什么单独导出（而不是在钩子里内联）：
 *   「谁命中只清谁」这条口径必须**能单独被测** —— 端到端只能观察到「另一个检测器还能不能命中」，
 *   而两个独立 tracker 直接构造场景能把「另一个的累计还在不在」看得一清二楚
 *   （与 {@link interruptDenyText} 同一个套路：逻辑不散在两处）。
 *
 * @param {{ fail?: { reset?: () => void }, loop?: { reset?: () => void } } | null } trackers 这个会话的两个追踪器。
 * @param {string} [kind] 命中的检测器（'toolFail' | 'loop'）。
 * @returns {string} 实际清掉的那一个（'toolFail' | 'loop' | ''）—— 便于测试与排查。
 */
export function resetHitInterruptCounters(trackers, kind) {
    try {
        if (!trackers) return '';
        if (kind === 'toolFail') {
            trackers?.fail?.reset?.();
            return 'toolFail';
        }
        if (kind === 'loop') {
            trackers?.loop?.reset?.();
            return 'loop';
        }
        // ★ 不知道是谁命中的 ⇒ 一个都不清（保守：别去动别的检测器的累计）。
        return '';
    } catch {
     // degrade: 读不到 ⇒ 这一格退成空串（降级）
        return ''; // 绝不抛错（清零失败不影响拦截本身）
    }
}

/**
 * ★★ 二分法开关（2026-11-27）：由 <stateDir>/mode.txt 控制，默认 full（行为与从前完全一致）。
 *   取值：full / no-guard / no-pre / none
 *   ★ 必须是**模块级函数声明**：早先写成 const 放在 guard 的 try 块里，
 *     而 pre-execute 的注册在 try 之外 —— 那里访问会 ReferenceError，
 *     被外层 catch 吞掉后 pre-execute 就静默不注册（真机表现：handler 全都丢了）。
 */
export function gcOff(which, stateDir) {
    let mode = 'full';
    try {
        const f = path.join(String(stateDir ?? ''), 'mode.txt');
        if (fs.existsSync(f)) mode = fs.readFileSync(f, 'utf8').trim() || 'full';
    } catch {/* degrade: 读不到 ⇒ 这一格按兜底值继续（降级） */  mode = 'full'; }
    if (mode === 'off' || mode === 'none') return true;
    if (which === 'guard') return mode === 'no-guard';
    if (which === 'pre') return mode === 'no-pre';
    return false;
}
