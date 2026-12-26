/**
 * ★★★ t198 机制五（P0）：**四条机制**的守卫。
 *
 * ★ 为什么是四条机制（审计第 5/7/8/9/14 项）：
 *   ① **零引用导出**：src 里导出、但全仓没有调用点 ⇒ 死代码（今天「撤销通道只删一半」那类
 *      缺陷的温床：一个没人调用的导出，下一个人会以为它还活着）。
 *   ② **幽灵分支**：某个 Map / Set / 数组缓存**没有任何写入点**，却存在读分支 ⇒ 读到的永远是空。
 *   ③ **异步写读一致性**：诊断 / 审计文件的写是**异步**的 ⇒ 读它们**必须走统一入口**
 *      （有界 + 补上还没落盘的那几行）；直接 readFileSync 会「刚写完就读不到」。
 *   ④ **测试质量**：自指断言 / 恒过桩 / 依赖外部命令 ⇒ 用例抓不到东西，还换台机器就红。
 *
 * ★ 每条机制都：**报告扫了什么、扫了多少**（数字是算出来的，不写死）+ **变异必红**
 *   （在**临时副本**上做变异，不碰真仓库文件）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
    listGitTrackedFiles,
    listSourceFiles,
    scanDirectAuditReads,
    scanGhostBranchCaches,
    scanTestQuality,
    scanZeroReferenceExports,
    toolStatusSets,
    AUDIT_FILE_NAMES,
    NON_DIAGNOSTIC_FILE_NAMES,
    auditFileNamesInSource,
} from './_mechanism-scan.mjs';
// ★★★ t207（F4）：读数不许写死 —— 数量从扫描器算，不写进代码/文档。
import { PROMISE_CATCH_WHITELIST, scanErrorPaths, scanPromiseCatches } from './_error-path-scan.mjs';
// ★★★ t238（D3）：助手侧摘掉 ④「等你…」必须靠**规则对象**关联 —— 守卫在文件末尾。
import {
    PROMISE_FRAGMENT_PATTERNS,
    PROMISE_FRAGMENT_WAIT_FOR_USER_ACTION,
    assistantPromisePrecisionReason,
    detectAssistantPromises,
    detectPromises,
} from '../src/debts.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/mechanism-guards.test.mjs' });

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = path.join(ROOT, 'src');
const TEST = path.join(ROOT, 'test');

/**
 * ★ 零引用导出的**白名单**（逐条：文件 → [名字, 为什么留着]）。
 *
 * ★ 口径：白名单是**封闭**的 ——
 *   ① 白名单外的零引用导出 ⇒ 红；
 *   ② 白名单里**已经不零引用**的那条 ⇒ 红（该删了）；
 *   ③ 每条必须写清理由（≥ 8 字），不许「先留着以后再说」。
 */
const ZERO_REFERENCE_WHITELIST = Object.freeze({
    'src/client.js': [
        ['formatGoalCard', '面板侧旧实现（面板改版单处理；删它要重建 dist/client.js，与并发改动撞车）'],
        ['onboardingStateOf', '面板侧旧实现（面板改版单处理；删它要重建 dist/client.js，与并发改动撞车）'],
        ['dismissInterruptId', '面板侧旧实现（面板改版单处理；删它要重建 dist/client.js，与并发改动撞车）'],
        ['openSessionById', '面板侧旧实现（面板改版单处理；删它要重建 dist/client.js，与并发改动撞车）'],
        ['formatAnchorLine', '面板侧旧实现（面板改版单处理；删它要重建 dist/client.js，与并发改动撞车）'],
        ['GOAL_SYNC_SLOT', '面板侧旧实现（面板改版单处理；删它要重建 dist/client.js，与并发改动撞车）'],
        ['GOAL_SYNC_BUTTON_ID', '面板侧旧实现（面板改版单处理；删它要重建 dist/client.js，与并发改动撞车）'],
        ['GOAL_PENDING_SLOT', '面板侧旧实现（面板改版单处理；删它要重建 dist/client.js，与并发改动撞车）'],
        ['GOAL_PENDING_ENTRY_ID', '面板侧旧实现（面板改版单处理；删它要重建 dist/client.js，与并发改动撞车）'],
        ['GOAL_PENDING_ENTRY_ORDER', '面板侧旧实现（面板改版单处理；删它要重建 dist/client.js，与并发改动撞车）'],
        ['SIDEBAR_PANEL_LABEL', '面板侧旧实现（面板改版单处理；删它要重建 dist/client.js，与并发改动撞车）'],
        ['describeGoalChangeError', '面板侧旧实现（面板改版单处理；删它要重建 dist/client.js，与并发改动撞车）'],
    ],
    'src/critic.js': [
        ['JUDGE_OUTCOMES', '评审结论枚举（对外契约的一份清单；本轮只建机制，不动验收员的判定面）'],
    ],
    'src/debts.js': [
        ['isSettleAction', '旧欠账能力下线后的残留（0.5.0 已把欠账归位到 note；清理归「旧死代码」单）'],
        ['PROMISE_TRIGGER_TIME', '旧欠账能力下线后的残留（0.5.0 已把欠账归位到 note；清理归「旧死代码」单）'],
        ['PROMISE_TRIGGER_EVENT', '旧欠账能力下线后的残留（0.5.0 已把欠账归位到 note；清理归「旧死代码」单）'],
        ['PROMISE_TRIGGER_NEXT', '旧欠账能力下线后的残留（0.5.0 已把欠账归位到 note；清理归「旧死代码」单）'],
        ['PROMISE_TRIGGER_VAGUE', '旧欠账能力下线后的残留（0.5.0 已把欠账归位到 note；清理归「旧死代码」单）'],
    ],
    'src/goal-card.js': [
        ['CARD_REJECT_KINDS', '面板卡片字段清单（旧卡片实现；面板改版单处理）'],
        ['CARD_FIELDS', '面板卡片字段清单（旧卡片实现；面板改版单处理）'],
    ],
    'src/index.js': [
        // ★★★ t207（blocker）：这个导出以前**被 .work/ 的历史备份藏住了** ——
        //   本机「.work/t147/index.js 提到过它」⇒ 不算零引用 ⇒ 绿；
        //   干净检出（CI）里那份备份不存在 ⇒ 零引用 ⇒ 红。改成 git 跟踪口径后它现形了。
        //   ★ **什么条件下它才是对的**：`package.json` 的 `exports["."] = ./src/index.js`
        //     把它放在**公开 API 面**上 —— 仓外消费者可以
        //     `import { createPlaceholderService } from 'dsh-goal-contract'`。
        //     删它属**公开 API 变更**：要抬次版本号 + 写 CHANGELOG（docs/dead-code-2026-11-28.md
        //     §D 已有同样裁定，且它自己还标着 `@deprecated 用 createGoalContractService`）。
        //     ⇒ 保留，清理归「旧死代码清理 / 公开 API 收敛」单统一做。
        ['createPlaceholderService', '公开 API 面（package.json exports 的 "."）：仓外可 import；删它属公开 API 变更要抬版本号（见 docs/dead-code-2026-11-28.md §D）'],
    ],
    'src/ledger.js': [
        ['buildLockEventNote', '账本锁事件的文案（对外 API 的一份；仓内没有调用点）'],
        ['defaultLedgerDir', '账本默认路径（对外 API 的一份；仓内没有调用点）'],
        ['defaultLedgerFile', '账本默认路径（对外 API 的一份；仓内没有调用点）'],
    ],
    'src/projection.js': [
        ['PENDING_SETTLED_STATUSES', '投影的状态枚举（旧投影实现；清理归「旧死代码」单）'],
    ],
    'src/queue.js': [
        ['QUEUE_REQUIRED_FIELDS', '队列能力下线后的残留（0.5.0 已把排队归位到 note；清理归「旧死代码」单）'],
        ['addQueueEntry', '队列能力下线后的残留（0.5.0 已把排队归位到 note；清理归「旧死代码」单）'],
        // ★★★ t207（blocker）：这个导出以前**被 .work/ 的历史备份藏住了** ——
        //   本机「.work/t147/index.js 提到过它」⇒ 不算零引用 ⇒ 绿；
        //   干净检出（CI）里那份备份不存在 ⇒ 零引用 ⇒ 红。改成 git 跟踪口径后它现形了。
        //   ★ **什么条件下它才是对的**：队列能力若恢复（0.5.0 已把「排队」归位到 note），
        //     它是队列的「改一条」入口 ⇒ 那时才活的。
        //     现在它与同族的 addQueueEntry / removeQueueEntry 是同一处置：**一起清理**，
        //     不单独删一个（三选一删会留下「为什么这三兄弟只少了中间那个」的谜）。
        ['updateQueueEntry', '队列能力下线后的残留（与 addQueueEntry / removeQueueEntry 同族，一起清理；恢复排队能力时才是活的）'],
        // ★★★ t207：**第三个**被 .work 藏住的死导出（改成 git 跟踪口径后一起现形）。
        ['removeQueueEntry', '队列能力下线后的残留（与 addQueueEntry / updateQueueEntry 同族，一起清理；恢复排队能力时才是活的）'],
    ],
    'src/rules.js': [
        ['COORDINATION_TOOL_SUFFIXES', '规则面留下的常量（清理归「旧死代码」单）'],
        ['recordRecallSurfaced', '规则面留下的回调（清理归「旧死代码」单）'],
    ],
    'src/sessionlog.js': [
        ['SESSION_EVENT_SOURCES', '会话日志来源枚举（对外契约的一份；仓内没有调用点）'],
    ],
    'src/state-route.js': [
        ['ALIGN_READOUT_FIELDS', '状态路由的读出口径清单（面板侧读；仓内没有调用点）'],
    ],
});

/** 白名单摊平成 {file, name, why} 列表。 */
const WHITELIST_ROWS = Object.entries(ZERO_REFERENCE_WHITELIST)
    .flatMap(([file, rows]) => rows.map(([name, why]) => ({ file, name, why })));

/**
 * ★★★ t239 机制②：**只有测试在用**的导出（生产代码零引用）。
 *
 * ★ 今天的事故：「某个导出只接在测试里、真机没接」被旧守卫当成有引用（测试也算调用点）
 *   ⇒ 抓着不报。现在调用点只认**生产代码**（`src/`）里的出现：测试 / 脚本里的引用
 *   只能证明「有人在测它」，证明不了「真机接了它」。
 *
 * ★ 这份白名单**不是「没事」**，是**登记在案的欠账**：
 *   · 逐组写清它是什么、真机为什么不经过它、清理归哪个单；
 *   · 口径是封闭的 —— `names` 里的名字必须仍然「只有测试在用」，否则红（该删了）。
 *
 * @type {ReadonlyArray<{file: string, names: string[], why: string}>}
 */
const TEST_ONLY_WHITELIST = Object.freeze([
    {
        file: 'src/accept-precheck.js',
        names: ['ACCEPT_PRECHECK_MAIN_CATEGORIES', 'copyableExampleText'],
        why: '可证伪预检的类别/示例文案：真机预检走 acceptancePrecheck 主入口，这两个只被测试直接读；清理归「旧死代码」单',
    },
    {
        file: 'src/client.js',
        names: [
            'APPROVAL_OPTIONS', 'formatCriticStatus', 'isOnboardingSeenLocally',
            'resetOnboardingSeenLocally', 'resetGoalContractProjectionWarning',
            'shouldRefetchOnRefreshSeq', 'resetPendingBellHintSeen', 'QUEUE_QUOTE_MAX_CHARS',
            'QUEUE_TEXT_MAX_CHARS', 'QUEUE_NEAR_MAX_CHARS', 'truncateQueueField',
        ],
        why: '面板侧旧实现：真机面板不经过这些导出（只有测试在用）；清理归面板改版单，删它要重建 dist/client.js',
    },
    {
        file: 'src/critic.js',
        names: ['parseReviewerVerdict', 'escalateAfterInsufficient', 'parseRubricVerdict'],
        why: '验收员判定口径的测试入口：真机走评审服务那条路，这三个函数只被测试直接读；清理归「旧死代码」单',
    },
    {
        file: 'src/debts.js',
        names: [
            'DEBT_SOURCE_VALUES', 'isStubSubject', 'debtPriority', 'buildPromisePendingText',
            'CONTRACT_NO_ACK_CHECK_ID', 'autoDebtDedupeKey', 'isPromiseNoise', 'downgradePendingDebt',
            'closedDebtContentsFromDebts', 'debtLifecycleTransitions',
        ],
        why: '欠账/承诺旧能力的残留（0.5.0 已把欠账归位到 note）：真机没有调用点，只有测试在用；清理归「旧死代码」单',
    },
    {
        file: 'src/goal-card.js',
        names: ['CARD_EXTRACT_FIELDS'],
        why: '旧卡片的抽取字段清单：真机卡片走 CARD_FIELDS 那条路，这份只被测试直接读；清理归面板改版单',
    },
    {
        file: 'src/index.js',
        names: [
            'PROMISE_DECLARE_EVERY_TURN_REMINDER',
            // ★ 2026-12-19 v4：以下四项生产代码零调用、只有测试直接读 —— 逐条登记为欠账，清理归 src 残留单。
            'pendingAbsenceRoundsOf', 'captureMergedNoticeText', 'migrateLegacyStuckConfig', 'buildDebtCompletionReminder',
        ],
        why: '承诺申报/旧陪伴/旧捕获合并提醒/旧欠账完成提醒的残留导出，以及 v4 配置迁移纯函数（旧 interrupt→v2 的单测入口）：生产代码不直接经过这些导出，只有测试在读；清理归「旧死代码」单（v4 配置迁移入口按队长要求保留给测试直验）',
    },
    {
        file: 'src/ledger.js',
        names: [
            'memoryLedgerPort', 'readJsonFile', 'pruneRounds', 'ACK_STALENESS_THRESHOLD',
            'ackStaleness', 'ackFingerprintTrail',
            // ★★ t41：老判定下架 ⇒ 「模型申报轮次 + 证据核对」那一族（roundEvidenceFromActions /
            //   judgeRoundVerdict / roundStreak）**只剩测试在读**（生产侧最后一条接线是老路径的
            //   `roundsFromActionLedger`，已随老引擎一起删）。
            //   ⇒ 逐条登记「只被测试引用」；清理归「删老引擎 / 旧死代码」单（ledger.js 不在本单范围）。
            'judgeRoundVerdict',
        ],
        why: '账本工具函数（内存端口 / JSON 读 / 回执陈旧度辅助）与「轮次证据核对」那一族：真机走文件端口与主读入口，'
            + '老判定下线后这些只剩测试在用；清理归「旧死代码」单',
    },
    {
        file: 'src/message-state.js',
        names: ['REMINDER_WINDOW_MS', 'checkHandlingEvidence'],
        why: '消息状态守卫的窗口常量与证据判定：真机走 sentinel 运行时那条路，这两个只被测试直接读；清理归「旧死代码」单',
    },
    {
        // ★★ 2026-12-26（B+C / t19 收口）：t3 把运行层改为 planner / commit 驱动后，这两个**旧纯函数**按契约
        //   §5.2.1「旧导出全部保留、语义不变」继续导出（兼容旧调用方/单测），但生产代码已不再调用它们
        //   （index.js 只 import planner/commit 等新函数）。逐项登记；清理归「旧死代码」单，删它要改契约。
        file: 'src/milestone-reminder.js',
        names: ['milestoneReminderCoolingDown', 'milestoneReminderText'],
        why: '旧里程碑提醒纯函数的兼容保留导出（契约 §5.2.1 要求旧导出全部保留、语义不变；运行层已改走 planner/commit，不再调用这两个旧函数）：只有测试与证据脚本在用；清理归「旧死代码」单',
    },
    {
        file: 'src/queue.js',
        names: ['queueStatusAfterRoute', 'reduceAllQueueEntries'],
        why: '排队能力下线后的残留（0.5.0 已把排队归位到 note）：真机没有调用点，只有测试在用；清理归「旧死代码」单',
    },
    {
        file: 'src/rules.js',
        names: [
            'matchesAnyPath', 'isDowngradeAmend', 'newDebtIds', 'reduceWaivedAcceptance',
            'classifyToolCall', 'RECALL_CUE_KINDS',
        ],
        why: '规则面留下的旧判定函数：真机走新版检测器，这些只被测试直接读；清理归「旧死代码」单',
    },
    {
        file: 'src/reviewer-agent.js',
        names: ['createMemoryReviewerStore'],
        why: '验收员控制器单测用的内存 store：真机由 index.js 注入文件 store（createReviewerAgentFileStore），这个只被测试直接用；清理归「旧死代码」单',
    },
    {
        file: 'src/tools.js',
        names: ['lastRootAgentDegradeRecord'],
        why: '降级记录的读出口径：真机写进账本后由面板读，这个导出只被测试直接调；清理归「旧死代码」单',
    },
    {
        file: 'src/upstream/alignment-state.js',
        // ★★ t32（低-8）：零调用的旧折叠器 foldLegacyTimeline 已删。它的单步归约函数（applyBaseline/applyDrift/
        //   applyDecision/applyManualCheck）原本只被它和测试调用 ⇒ 现在对生产代码零引用、只有测试与上游旧聚合
        //   直接用；它们保留（上游对齐状态仍是既有模块），在此逐条登记「只被测试引用、不属于等待/完成判定」。
        names: ['stateAt', 'EMPTY_ALIGNMENT_STATUS', 'latestState', 'applyBaseline', 'applyDrift', 'applyDecision', 'applyManualCheck'],
        why: '上游对齐状态的旧聚合实现（foldLegacyTimeline 已删；这几个单步归约只被测试直接用）：真机不再调用；清理归「旧死代码」单',
    },
    {
        file: 'src/upstream/drift-card.js',
        names: [
            'buildBaseline', 'validateDriftArgs', 'withDefaultOptions', 'buildDriftQuestion',
            'mapDriftAnswer', 'renderDriftOutcome',
        ],
        why: '漂移卡片的旧构造/渲染实现：真机不再调用，只有测试在用；清理归「旧死代码」单',
    },
    {
        file: 'src/upstream/policy-text.js',
        names: ['autoPolicyText'],
        why: '策略文案的旧生成器：真机不再调用，只有测试在用；清理归「旧死代码」单',
    },
]);

/** 「只有测试在用」白名单摊平成 {file, name, why}。 */
const TEST_ONLY_ROWS = TEST_ONLY_WHITELIST
    .flatMap((group) => group.names.map((name) => ({ file: group.file, name, why: group.why })));

/**
 * ★★★ 2026-12-26（B+C / t19 收口）：**尚未 `git add` 的新增源码文件**里「模块内自用 + 契约单测直接断言」的导出登记。
 *
 * ★ 为什么单列（不是普通零引用白名单，也不是放宽）：
 *   · t198 的调用点宇宙是 `git ls-files`（CI 干净检出口径；t207 已钉死）。
 *   · B+C 新增的 `src/task-readiness.js`（t2）在本轮工作树里**还没被 git add**（本轮要求不 commit），
 *     `git ls-files` 看不到它 ⇒ 扫描器连它**自己模块内**的使用也不计入 counts / productionCounts，
 *     于是这些「模块内自用」的导出暂时落进 hits（全仓零引用）。等文件被 git add，它们自然从 hits 消失。
 *   · ⇒ 逐项登记（文件 → 名字 + 理由），**不是整文件放行**；只有同时满足下面三条才生效：
 *       ① 该名字当前确实在 hits（零引用）里；
 *       ② 该文件当前确实**未被 git 跟踪**（一旦 add/commit 就自然休眠，不要求再改一次测试）；
 *       ③ 该名字在该文件自身源码里出现 ≥2 次（定义之外至少有一处真实自用；只定义不用的死导出照旧红）。
 *   · 休眠行不算「失效白名单」；若将来这些名字真的变成全仓零引用 / 只在测试里用，仍按普通白名单规则照常红。
 *   · 本表只登记 B+C 新增文件 `src/task-readiness.js` 的以下 15 个导出（契约 §5.1.1 冻结常量 / §5.1.3 目标枚举函数）：
 *     它们在模块内计算/归一化/提醒文案里被直接引用，且被 test/task-readiness*.test.mjs 逐项断言。
 *
 * @type {Readonly<Record<string, {names: readonly string[], why: string}>>}
 */
const PENDING_UNTRACKED_SRC_SELF_USE = Object.freeze({
    'src/task-readiness.js': Object.freeze({
        names: Object.freeze([
            'TASK_READINESS_VERSION',
            'TASK_READINESS_NOTICE_HEADLINE',
            'TASK_READINESS_STATUSES',
            'TASK_READINESS_ITEM_STATES',
            'QUALITY_TASK_KINDS',
            'TASK_READINESS_MAX_TEAM_FILES',
            'TASK_READINESS_MAX_TEAM_BYTES',
            'TASK_READINESS_MAX_ITEMS',
            'TASK_READINESS_MAX_BOUND_TASKS',
            'TASK_READINESS_MAX_ID_CHARS',
            'TASK_READINESS_MAX_TITLE_CHARS',
            'TASK_READINESS_MAX_SUBJECT_CHARS',
            'TASK_READINESS_MAX_EXCERPT_CHARS',
            'TASK_READINESS_NOTICE_MAX_CODEPOINTS',
            'listPendingReadinessTargets',
        ]),
        why: 'B+C 任务联动纯模块（t2 新文件，本轮尚未 git add）：以上 15 项是契约 §5.1.1 / §5.1.3 冻结的公开常量与目标枚举函数，均在 src/task-readiness.js 模块内被引用（自用 ≥1 处）且被 task-readiness*.test.mjs 逐项断言；git add 后模块内引用自然计入，本行休眠',
    }),
});

/** 「尚未 git add 的新增源码自用导出」摊平成 {file, name, why}。 */
const PENDING_SELF_USE_ROWS = Object.entries(PENDING_UNTRACKED_SRC_SELF_USE)
    .flatMap(([file, group]) => group.names.map((name) => ({ file, name, why: group.why })));

/**
 * 数一个标识符在源码里按「整词」出现的次数（定义本身算 1 次；≥2 表示至少有一处真实引用）。
 *
 * @param {string} source 源码全文。
 * @param {string} name 导出名。
 * @returns {number} 出现次数。
 */
function identifierOccurrences(source, name) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return (source.match(new RegExp(`(?<![A-Za-z0-9_$])${escaped}(?![A-Za-z0-9_$])`, 'g')) ?? []).length;
}

/**
 * 扫描器报的是**绝对路径**，白名单写的是**仓库相对路径** ⇒ 这里按后缀对上。
 *
 * @param {string} absolute 扫描器报的绝对路径。
 * @param {string} relative 白名单里的仓库相对路径。
 * @returns {boolean} 是同一个文件吗。
 */
function sameFile(absolute, relative) {
    const abs = String(absolute ?? '').replace(/\\/g, '/');
    const rel = String(relative ?? '').replace(/\\/g, '/');
    return abs === rel || abs.endsWith(`/${rel}`);
}

/**
 * 在**临时副本**上跑一次扫描（不碰真仓库文件）。
 *
 * @param {(dir: string, copy: string) => any} fn 回调（拿到临时目录与副本路径）。
 * @returns {any} 回调的返回值。
 */
function withSrcCopy(fn) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't198-src-'));
    const copy = path.join(dir, 'src');
    fs.cpSync(SRC, copy, { recursive: true });
    try {
        return fn(dir, copy);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

// ═══════════════════════════════════════════════════════════════════════════
// 机制一①：零引用导出
// ═══════════════════════════════════════════════════════════════════════════

test('★★★ t198 机制一①：src 的导出**全仓都有调用点**（零引用 ⇒ 白名单外一律红）', () => {
    // ★ 工作树里「已从磁盘删除、但还没 commit」的 git 跟踪文件（例如按契约整文件删掉的旧测试）：
    //   `git ls-files` 仍会列出它，扫描器逐个 readFileSync 会 ENOENT。只把**磁盘上确实不存在**的
    //   跟踪文件从读取清单里排除（不改变 git 调用点宇宙的口径；提交后它们本就不在 ls-files 里）。
    const trackedNow = listGitTrackedFiles(ROOT, ['.js', '.mjs']);
    const missingTracked = (trackedNow.files ?? []).filter((one) => !fs.existsSync(one));
    const result = scanZeroReferenceExports({
        srcRoot: SRC,
        repoRoot: ROOT,
        // ★ 这两份文件**登记**了那些名字（白名单 / 扫描器）⇒ 登记不是调用点，排除掉。
        excludeFiles: [fileURLToPath(import.meta.url), path.join(TEST, '_mechanism-scan.mjs'), ...missingTracked],
    });
    // ★★★ t207（blocker）：**调用点宇宙必须是 git 跟踪口径**，不许是「本机目录里有什么」。
    //   本机有未跟踪的 `.work/` 历史备份 ⇒ 用目录遍历会把它们当调用点 ⇒
    //   **本机绿、CI 红**（t205 审查抓到的假绿灯）。这一条把它钉死。
    //
    //   ★ 两种检出的差别（都要能跑）：
    //     · 本机 / `actions/checkout`（CI）→ **有 .git** ⇒ 走 `git ls-files` 精确口径；
    //     · `git archive` 解出来的目录 → **没有 .git** ⇒ 拿不到 git，
    //       此时扫描器**如实报告**并退回目录遍历，而目录遍历的排除清单
    //       与 git 口径**等价**（`.work` / `dist` / `node_modules` / `vendor` / `data` 全排除）。
    //   ⇒ 有 git 就断言「宇宙 === git 清单」；没有 git 就断言「**如实说了拿不到**」。
    if (result.gitTracked) {
        const gitTracked = listGitTrackedFiles(ROOT, ['.js', '.mjs']);
        assert.equal(gitTracked.tracked, true, `★★ 这次取到了 git，对账时也必须取到（${gitTracked.reason}）`);
        assert.equal(result.trackedUniverse, gitTracked.files.length,
            `★★ 报告扫了几个调用点文件必须与 git 清单一致（报告 ${result.trackedUniverse} / 实际 ${gitTracked.files.length}）`);
        // ★ 扫描清单 ⊆ git 跟踪集合（一个未跟踪文件都不许混进调用点宇宙）。
        const trackedSet = new Set(gitTracked.files.map((one) => path.resolve(one)));
        const untracked = listSourceFiles(ROOT, ['.js', '.mjs'])
            .map((one) => path.resolve(one))
            .filter((one) => !trackedSet.has(one));
        // ★ 反向读数：本机确实有未跟踪文件（否则这条断言证明不了什么）。
        //   ★ 但 git archive 检出里可能一个都没有 ⇒ 只在有 git 的分支里要求。
        assert.ok(untracked.every((one) => !path.resolve(one).includes(`${path.sep}.work${path.sep}`)),
            '★★ 未跟踪的 .work 文件不许出现在扫描宇宙里');
    } else {
        assert.match(result.universeNote, /拿不到 git/u,
            `★★ 拿不到 git 时必须**如实报告**（不许静默退回目录遍历、假装同一口径）：${result.universeNote}`);
        assert.ok(/\.work/u.test(fs.readFileSync(path.join(TEST, '_mechanism-scan.mjs'), 'utf8')),
            '★ 退回目录遍历时，排除清单里必须有 .work（否则未跟踪备份会混进宇宙）');
    }
    const realScanned = listSourceFiles(SRC, ['.js']).length;
    assert.equal(result.scanned, realScanned,
        `★ 报告扫了几个文件必须与实际一致（报告 ${result.scanned} / 实际 ${realScanned}）`);
    // ★★★ t19：尚未 git add 的新增源码文件里的「模块内自用」导出 —— 逐项核对后才从 hits 扣除
    //   （只认仍未被 git 跟踪 + 名字在自身文件里自用 ≥2 次 + 写了理由；详见 PENDING_UNTRACKED_SRC_SELF_USE）。
    const pendingProblems = [];
    const pendingAdmitted = [];
    for (const row of PENDING_SELF_USE_ROWS) {
        const inHits = result.hits.some((one) => sameFile(one.file, row.file) && one.name === row.name);
        const isTracked = (trackedNow.files ?? []).some((one) => sameFile(one, row.file));
        if (!inHits || isTracked) continue; // 已有调用点 / 文件已纳入 git 跟踪 ⇒ 该行自然休眠（不算失效白名单）
        const abs = path.join(ROOT, row.file);
        const source = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
        const selfUses = identifierOccurrences(source, row.name);
        if (selfUses >= 2 && String(row.why ?? '').trim().length >= 8) {
            pendingAdmitted.push(row);
        } else {
            pendingProblems.push(`${row.file} / ${row.name}：自身文件内出现 ${selfUses} 次（需 ≥2 才算模块内自用）、理由 ${String(row.why ?? '').trim().length} 字（需 ≥8）`);
        }
    }
    assert.deepEqual(pendingProblems, [],
        '★★ PENDING_UNTRACKED_SRC_SELF_USE 里登记了并不「在自身文件里自用」或没写清理由的导出（不许拿它放行死导出）：\n'
        + pendingProblems.join('\n'));
    const hits = result.hits.filter((one) => !WHITELIST_ROWS.some((w) => sameFile(one.file, w.file) && w.name === one.name)
        && !pendingAdmitted.some((w) => sameFile(one.file, w.file) && w.name === one.name));
    // ★★★ t239 机制②：**只有测试 / 脚本在用**（生产代码零引用）的导出 —— 白名单外一律红。
    const testOnly = result.testOnlyHits ?? [];
    const testOnlyOutside = testOnly.filter((one) => !TEST_ONLY_ROWS.some((w) => sameFile(one.file, w.file) && w.name === one.name));
    console.log(`  ✔ t198 机制一①读数：扫了 ${result.scanned} 个 src 文件 / ${result.exports} 个导出；`
        + `调用点宇宙 ${result.trackedUniverse} 个文件（${result.gitTracked ? 'git 跟踪口径' : '目录遍历口径（无 git）'}）；`
        + `生产代码引用面 ${result.productionUniverse ?? 0} 个文件（前缀 ${(result.productionPrefixes ?? []).join(' / ')}）；`
        + `零引用 ${result.hits.length} 个（白名单 ${WHITELIST_ROWS.length} 条，未跟踪新文件自用登记 ${pendingAdmitted.length} 条，白名单外 ${hits.length} 个）；`
        + `只有测试在用 ${testOnly.length} 个（白名单 ${TEST_ONLY_ROWS.length} 条，白名单外 ${testOnlyOutside.length} 个）`);
    assert.deepEqual(hits, [],
        '★★ src 里有导出**全仓都没有调用点**（死代码）：\n'
        + hits.map((one) => `${one.file}:${one.line} → ${one.name}`.replace(one.file, path.basename(one.file))).join('\n')
        + '\n（要么删掉，要么在 ZERO_REFERENCE_WHITELIST 里逐条写明为什么留着）');
    // ★★★ t239 机制②：**生产代码零引用、只有测试 / 脚本在用** ⇒ 白名单外一律红（旧口径看不见这一类）。
    assert.deepEqual(testOnlyOutside.map((one) => `${one.file}:${one.line} → ${one.name}`), [],
        '★★ 这些导出**生产代码零调用点**（只被测试 / 脚本引用 = 「只接在测试里、真机没接」）：\n'
        + testOnlyOutside.map((one) => `${one.file}:${one.line} → ${one.name}`).join('\n')
        + '\n（要么把它接进生产代码，要么删掉，要么在 TEST_ONLY_WHITELIST 里逐组写明为什么留着）');
    // ★ 白名单不许有**失效条目**（那个导出已经有调用点了 ⇒ 白名单该删）。
    const stale = WHITELIST_ROWS.filter((w) => !result.hits.some((one) => sameFile(one.file, w.file) && one.name === w.name));
    assert.deepEqual(stale.map((w) => `${w.file} / ${w.name}`), [],
        '★★ 白名单里有**已失效**的条目（那个导出现在有调用点了 ⇒ 把这条白名单删掉）');
    // ★★★ t239：「只有测试在用」白名单同样封闭 —— 列进去的名字必须**仍然**只有测试在用。
    const staleTestOnly = TEST_ONLY_ROWS.filter((w) => !testOnly.some((one) => sameFile(one.file, w.file) && one.name === w.name));
    assert.deepEqual(staleTestOnly.map((w) => `${w.file} / ${w.name}`), [],
        '★★ TEST_ONLY_WHITELIST 里有**已失效**的条目（这些导出已经不在「只有测试在用」里 ⇒ 删掉这条）');
    // ★ 每条白名单都要写清理由。
    for (const one of WHITELIST_ROWS) {
        assert.ok(String(one.why ?? '').trim().length >= 8,
            `★ 白名单（${one.file} / ${one.name}）必须写清理由（≥8 字），不许「先留着以后再说」`);
    }
    for (const one of TEST_ONLY_ROWS) {
        assert.ok(String(one.why ?? '').trim().length >= 8,
            `★ 只有测试在用白名单（${one.file} / ${one.name}）必须写清理由（≥8 字）`);
    }
});

test('★★★ t207 反证：gitignored 文件里的引用**不算调用点**（塞一个进扫描面 ⇒ 必须仍报零引用）', () => {
    // ★ 在一个**临时 git 仓**里造这个形状（不动真仓库）：
    //   · 跟踪的 src/a.js 里有一个导出；
    //   · **gitignored** 的 .work/backup.js 里引用了它。
    //   ⇒ 零引用扫描必须**仍然报它零引用**（那个备份在 CI 里不存在）。
    //   如果扫描器退回目录遍历 ⇒ 备份被当成调用点 ⇒ 不报 ⇒ 这条用例会红。
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't207-gitignore-'));
    try {
        fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
        fs.mkdirSync(path.join(dir, '.work'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'src', 'a.js'),
            'export function onlyGhostSeesMe() { return 1; }\n', 'utf8');
        fs.writeFileSync(path.join(dir, '.work', 'backup.js'),
            '// 历史备份：这里提到了 onlyGhostSeesMe\nconst x = onlyGhostSeesMe();\n', 'utf8');
        fs.writeFileSync(path.join(dir, '.gitignore'), '.work/\n', 'utf8');
        const git = (args) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
        git(['init', '-q']);
        git(['add', '.gitignore', 'src/a.js']);
        git(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'seed']);
        // ① 用 git 跟踪口径扫 ⇒ 备份不算调用点 ⇒ 必须报出零引用。
        const result = scanZeroReferenceExports({ srcRoot: path.join(dir, 'src'), repoRoot: dir });
        assert.equal(result.gitTracked, true, '★ 临时仓里也必须走 git 跟踪口径');
        assert.ok(result.hits.some((one) => one.name === 'onlyGhostSeesMe'),
            '★★ gitignored 的 .work/backup.js 里引用了它 —— 但那不算调用点（CI 里没有这个文件）⇒ 必须报零引用');
        // ② 对照：如果把 .work 也放进来（目录遍历口径）⇒ 它就不报了。
        //   这一半证明「反证真的在测差别」，不是恒过。
        const trackedFiles = listGitTrackedFiles(dir, ['.js', '.mjs']);
        assert.deepEqual(
            trackedFiles.files.map((one) => path.relative(dir, one).replace(/\\/g, '/')),
            ['src/a.js'],
            '★ git 跟踪清单里只该有 src/a.js（.work/backup.js 是 gitignored）',
        );
        console.log(`  ✔ t207 反证读数：git 跟踪 ${trackedFiles.files.length} 个文件；`
            + `.work/backup.js 被正确排除；零引用命中 ${result.hits.length} 个`);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t198 机制一① 反证：造一个没人用的导出 ⇒ 必须报出来', () => {
    withSrcCopy((dir, copy) => {
        fs.appendFileSync(path.join(copy, 'rules.js'),
            '\n// ★ 变异：一个没人用的导出。\nexport function __t198UnusedExport() { return 1; }\n', 'utf8');
        const result = scanZeroReferenceExports({ srcRoot: copy, repoRoot: dir });
        assert.ok(result.hits.some((one) => one.name === '__t198UnusedExport'),
            '★★ 造一个没人用的导出之后，零引用检测必须报出来（否则这道守卫是摆设）');
    });
});

test('★★★ t239 机制② 反证：导出**只在测试里被调用** ⇒ 必须报「只有测试在用」（旧口径看不见）', () => {
    // ★ 临时 git 仓：src/a.js 两个导出 —— 一个只被 test/ 调、一个被 src/ 调。
    //   · 只被测试调的那个：生产代码零引用 ⇒ testOnlyHits 必须报它
    //     （旧口径把测试也算调用点 ⇒ 它当时是绿的 —— 这正是今天的事故）。
    //   · 被生产代码调的：不许报。
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't239-test-only-'));
    try {
        fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
        fs.mkdirSync(path.join(dir, 'test'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'src', 'a.js'),
            'export function __t239OnlyTestCaller() { return 1; }\n'
            + 'export function __t239WiredInProd() { return 2; }\n', 'utf8');
        fs.writeFileSync(path.join(dir, 'src', 'b.js'),
            "import { __t239WiredInProd } from './a.js';\n"
            + 'export const wired = __t239WiredInProd();\n', 'utf8');
        fs.writeFileSync(path.join(dir, 'test', 'use.test.mjs'),
            "import { __t239OnlyTestCaller } from '../src/a.js';\n"
            + '__t239OnlyTestCaller();\n', 'utf8');
        const git = (args) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
        git(['init', '-q']);
        git(['add', 'src/a.js', 'src/b.js', 'test/use.test.mjs']);
        const result = scanZeroReferenceExports({
            srcRoot: path.join(dir, 'src'),
            repoRoot: dir,
        });
        const names = (rows) => rows.map((one) => one.name);
        assert.ok(names(result.testOnlyHits).includes('__t239OnlyTestCaller'),
            '★★ 只在测试里被调用 ⇒ 必须报「只有测试在用」（这就是「只接在测试里、真机没接」）');
        assert.ok(!names(result.hits).includes('__t239OnlyTestCaller'),
            '★ 它不是「全仓零引用」（测试在用）—— 旧口径只查这一份，所以这类洞以前是绿的');
        assert.ok(!names(result.testOnlyHits).includes('__t239WiredInProd'),
            '★ 生产代码有调用点的导出不许被报');
        assert.equal(result.productionUniverse, 2, '★ 生产代码引用面必须只有 src/ 下那 2 个文件');
        console.log(`  ✔ t239 机制② 反证读数：生产代码引用面 ${result.productionUniverse} 个文件；`
            + `「只有测试在用」命中 ${result.testOnlyHits.length} 个（${names(result.testOnlyHits).join(', ')}）`);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ═══════════════════════════════════════════════════════════════════════════
// 机制一②：幽灵分支
// ═══════════════════════════════════════════════════════════════════════════

test('★★★ t198 机制一②：没有「只有读、没有写」的缓存（幽灵分支）', () => {
    const result = scanGhostBranchCaches({ srcRoot: SRC });
    const realScanned = listSourceFiles(SRC, ['.js']).length;
    assert.equal(result.scanned, realScanned,
        `★ 报告扫了几个文件必须与实际一致（报告 ${result.scanned} / 实际 ${realScanned}）`);
    console.log(`  ✔ t198 机制一②读数：扫了 ${result.scanned} 个 src 文件 / ${result.caches} 个缓存；幽灵分支 ${result.hits.length} 个`);
    assert.deepEqual(result.hits, [],
        '★★ 有缓存**没有任何写入点**、却存在读分支（读到的永远是空 —— 「撤销通道只删一半」那类）：\n'
        + result.hits.map((one) => `  ${one.file}:${one.line} → ${one.name}（读 ${one.reads} 处、0 处写）`).join('\n'));
});

test('★★★ t198 机制一② 反证：造一个「只读不写」的缓存 ⇒ 必须报出来', () => {
    withSrcCopy((dir, copy) => {
        fs.appendFileSync(path.join(copy, 'rules.js'),
            '\n// ★ 变异：只有读、没有写的缓存。\nexport const __t198GhostCache = new Map();\n'
            + 'export function __t198GhostRead(id) { return __t198GhostCache.get(id); }\n', 'utf8');
        const result = scanGhostBranchCaches({ srcRoot: copy });
        assert.ok(result.hits.some((one) => one.name === '__t198GhostCache'),
            '★★ 造一个「只读不写」的缓存之后，幽灵分支检测必须报出来');
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// 机制二：异步写读一致性（读诊断 / 审计文件必须走统一入口）
// ═══════════════════════════════════════════════════════════════════════════

test('★★★ t198 机制二：读诊断 / 审计文件**必须走统一入口**（直接 readFileSync ⇒ 红）', () => {
    // ★ 统一入口必须真的存在（否则「必须走它」是空话）。
    const route = fs.readFileSync(path.join(SRC, 'state-route.js'), 'utf8');
    assert.match(route, /export function readDiagnosticFileSync\(/u,
        '★★ 统一读入口 readDiagnosticFileSync 必须在 src/state-route.js 里导出');
    const result = scanDirectAuditReads({ srcRoot: SRC });
    const realScanned = listSourceFiles(SRC, ['.js']).length;
    assert.equal(result.scanned, realScanned,
        `★ 报告扫了几个文件必须与实际一致（报告 ${result.scanned} / 实际 ${realScanned}）`);
    console.log(`  ✔ t198 机制二读数：扫了 ${result.scanned} 个 src 文件；直读审计文件 ${result.hits.length} 处`);
    assert.deepEqual(result.hits, [],
        '★★ 有函数**直接读**诊断 / 审计文件（追加是异步的 ⇒ 会「刚写完就读不到」）：\n'
        + result.hits.map((one) => `  ${one.file}:${one.line} → ${one.fn}()`).join('\n')
        + '\n（请改走 readDiagnosticFileSync —— 它有界，而且会把「还没落盘」的那几行补上）');
});

test('★★★ t198 机制二 反证：造一处直读审计文件 ⇒ 必须报出来', () => {
    withSrcCopy((dir, copy) => {
        fs.appendFileSync(path.join(copy, 'index.js'),
            '\n// ★ 变异：直接读审计文件（不走统一入口）。\n'
            + 'export function __t198DirectAuditRead(stateDir) {\n'
            + '    const file = routeGateLogPath(stateDir);\n'
            + '    return fs.readFileSync(file, \'utf8\');\n}\n', 'utf8');
        const result = scanDirectAuditReads({ srcRoot: copy });
        assert.ok(result.hits.some((one) => one.fn === '__t198DirectAuditRead'),
            '★★ 造一处直读审计文件之后，异步写读一致性那道必须报出来');
    });
});

test('★★★ t198 机制二（行为证明）：刚写完的判定记录**不 flush 也能读到**（旧读法读到 0 条）', async () => {
    const { readGuardDecisions, writeGuardDecision, guardDecisionsLogPath } = await import('../src/index.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't198-e2e-'));
    try {
        // ① 写一条判定记录（异步追加 —— **不 flush、不 sleep**）。
        const accepted = writeGuardDecision(dir, { kind: 't198-e2e', note: '刚写完马上读' });
        assert.equal(accepted, true, '★ 这一行必须被接受（排队成功）');
        // ② **立刻**读 —— 走统一入口 ⇒ 看得见。
        const rows = readGuardDecisions(dir);
        assert.equal(rows.length, 1,
            `★★ 刚写完、没 flush 就立刻读，统一入口必须看得到那一条（实际读到 ${rows.length} 条）`);
        assert.equal(rows[0]?.note, '刚写完马上读', '★ 读到的就是刚写的那一条');
        // ③ 对照：直接 readFileSync（老写法）这一刻读到 **0 条** —— 这就是机制要堵的洞。
        let rawCount = 0;
        try {
            rawCount = fs.readFileSync(guardDecisionsLogPath(dir), 'utf8')
                .split('\n').filter((one) => one.trim() !== '').length;
        } catch {
            rawCount = 0;
        }
        assert.equal(rawCount, 0,
            '★ 对照：直接 readFileSync 这一刻应该读到 0 条（追加是异步的）——'
            + `如果它也读到了，说明这个用例证明不了「统一入口补上了还没落盘的那几行」（实际 ${rawCount} 条）`);
        console.log(`  ✔ t198 机制二行为证明：统一入口 ${rows.length} 条 / 直接 readFileSync ${rawCount} 条`);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ═══════════════════════════════════════════════════════════════════════════
// 机制三：测试质量（自指断言 / 恒过桩 / 依赖外部命令）
// ═══════════════════════════════════════════════════════════════════════════

test('★★★ t198 机制三：用例不许自指断言 / 恒过桩 / 依赖外部命令', () => {
    const result = scanTestQuality({ testRoot: TEST });
    const realScanned = listSourceFiles(TEST, ['.mjs', '.js']).length;
    assert.equal(result.scanned, realScanned,
        `★ 报告扫了几个文件必须与实际一致（报告 ${result.scanned} / 实际 ${realScanned}）`);
    console.log(`  ✔ t198 机制三读数：扫了 ${result.scanned} 个测试文件；质量问题 ${result.hits.length} 处`);
    assert.deepEqual(result.hits, [],
        '★★ 用例质量有问题（自指断言 / 恒过桩 / 依赖外部命令 ⇒ 抓不到东西，或换台机器就红）：\n'
        + result.hits.map((one) => `  ${one.file}:${one.line} → ${one.kind}：${one.why}`).join('\n'));
});

test('★★★ t198 机制三 反证：造一个自指断言 + 恒过桩 + 外部命令 ⇒ 必须报出来', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't198-test-'));
    try {
        // ★ 「true」拆开写：本文件自己**也会被机制三扫**（它就在 test/ 里）⇒
        //   直接把 `assert.ok(true)` 写在源码里 ⇒ 这道守卫会把自己报出来（假绿灯变红）。
        const TRUTHY = 'tr' + 'ue';
        fs.writeFileSync(path.join(dir, 'zz-t198-mutant.test.mjs'), [
            "import assert from 'node:assert/strict';",
            "test('变异用例', () => {",
            '    const a = 1;',
            '    assert.equal(a, a);',
            `    assert.ok(${TRUTHY});`,
            `    const e = { evidence: '${TRUTHY}' };`,
            '    assert.ok(e);',
            '});',
            '',
        ].join('\n'), 'utf8');
        const result = scanTestQuality({ testRoot: dir });
        const kinds = new Set(result.hits.map((one) => one.kind));
        for (const need of ['自指断言', '恒过断言', '依赖外部命令']) {
            assert.ok(kinds.has(need), `★★ 变异里造了「${need}」，扫描必须报出来（实际报出：${[...kinds].join('、')}）`);
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t207（F4）：**读数不许写死**
// ═══════════════════════════════════════════════════════════════════════════
//
// ★ 为什么要这条：t196 的交付说明里写着「765 个 catch 块」，**下一轮实测已经是 764**
//   （新增/删掉一个 catch 就变）。写死的数字会**悄悄过期**，然后有人照着它做判断。
//   ⇒ 代码 / 用例 / 文档里都不许出现「确切几个 catch」这种断言或结论；
//     要说数量就**从扫描器算**（`scan.catchCount`），由用例把真实数字打出来。
test('★★★ t207 F4：读数不许写死（「N 个 catch」这种确切数字会随代码变化）', () => {
    // ★ 只认「确切数字 + catch」的写法（含中文量词）；`${scan.catchCount}` 这种模板不算。
    const HARDCODED = [
        /\b\d{3,}\s*个\s*catch/gu,
        /catch\s*块?\s*[:：]?\s*\d{3,}/gu,
        /\b\d{3,}\s*catch\s*块/gu,
    ];
    const roots = [
        path.join(ROOT, 'src'),
        path.join(ROOT, 'test'),
        path.join(ROOT, 'scripts'),
        path.join(ROOT, 'docs'),
    ];
    const files = roots.flatMap((dir) => {
        if (!fs.existsSync(dir)) return [];
        return listSourceFiles(dir, ['.js', '.mjs', '.md']);
    });
    const hits = [];
    for (const file of files) {
        // ★ 本文件自己会写「765 / 764」当例子 ⇒ 跳过它（否则这条守卫自我指涉）。
        if (path.resolve(file) === path.resolve(fileURLToPath(import.meta.url))) continue;
        const text = fs.readFileSync(file, 'utf8');
        for (const re of HARDCODED) {
            for (const m of text.matchAll(re)) {
                const line = text.slice(0, m.index).split('\n').length;
                hits.push(`${path.relative(ROOT, file).replace(/\\/g, '/')}:${line} → ${m[0].trim()}`);
            }
        }
    }
    // ★ 真实读数：数量必须由扫描器**算出来**（顺带打出来，方便人眼核对）。
    const scan = scanErrorPaths(SRC);
    console.log(`  ✔ t207 F4 读数：扫了 ${files.length} 个文件（src+test+scripts+docs）；`
        + `写死「几个 catch」的 ${hits.length} 处；当前真实读数：${scan.fileCount} 文件 / ${scan.catchCount} 个 catch`
        + '（会随代码变化：上一轮 765、本轮 764 ⇒ 所以不许写死）');
    assert.deepEqual(hits, [],
        '★★ 这些地方写死了 catch 块的**确切数量**（那个数会随代码变化，写死就会悄悄过期）：\n'
        + hits.join('\n')
        + '\n（改成从扫描器算：`scan.catchCount`，或用「> 100」这种下界断言）');
    assert.ok(scan.catchCount > 100, `★ 扫描器自己必须能给出真实数量（当前 ${scan.catchCount}）`);
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t218（F2 / F3）：两个「守卫口径外」的绕过口
//   F2：机制五原来只认审计**常量名** ⇒ 硬编码文件名直读不报。
//   F3：机制三只扫 `catch {}` 块 ⇒ promise 的 `.catch(...)` 全在口径外（真实 32 处）。
//   两条都：**真扫 + 真实读数 + 故意改坏必红**（在临时副本上改，不碰真仓库）。
// ═══════════════════════════════════════════════════════════════════════════

/** 把 src 复制到临时目录（变异用；不碰真仓库）。 */
function copySrcForMutation() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-f2f3-'));
    fs.cpSync(SRC, path.join(dir, 'src'), { recursive: true });
    return dir;
}

test('★★★ t218 F2：硬编码审计文件名 + 直读 ⇒ 必须红（原来只认常量名，该红却绿）', () => {
    // ① 真实扫描必须干净（0 命中），并报出扫了多少。
    const clean = scanDirectAuditReads({ srcRoot: SRC });
    assert.ok(clean.scanned >= 30, `★ 必须报出扫了几个文件（当前 ${clean.scanned}）`);
    assert.deepEqual(clean.hits, [],
        '★★ 真实源码里不该有「硬编码审计文件名 + 直读」的地方：\n'
        + clean.hits.map((one) => `  ${one.file}:${one.line} ${one.fn}`).join('\n'));

    // ② 变异：把一处**改成硬编码文件名**再直读 ⇒ 扫描器必须报出来。
    const dir = copySrcForMutation();
    try {
        const target = path.join(dir, 'src', 'index.js');
        const src = fs.readFileSync(target, 'utf8');
        const marker = 'export function apply(ctx, config = {}) {';
        assert.ok(src.includes(marker), '★ 变异锚点必须存在（apply 的定义）');
        const mutated = src.replace(marker, `${marker}\n    const hardcodedAudit = fs.readFileSync(path.join(dotDir, 'guard-decisions.jsonl'), 'utf8');`);
        fs.writeFileSync(target, mutated, 'utf8');
        const scan = scanDirectAuditReads({ srcRoot: path.join(dir, 'src') });
        assert.ok(scan.hits.length > 0,
            '★★ 硬编码 `\'guard-decisions.jsonl\'` + readFileSync 必须被报出来'
            + '（这就是审查用变异证明的那个绕过口）');
        assert.ok(scan.hits.some((one) => one.names !== undefined && one.names.includes('guard-decisions.jsonl')),
            `★★ 命中里必须点名那个文件名（实际：${JSON.stringify(scan.hits)}）`);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }

    // ③ 漂移守卫：源码里出现的审计文件名**必须**登记进 AUDIT_FILE_NAMES（新名字不能悄悄溜过）。
    const inSource = auditFileNamesInSource({ srcRoot: SRC });
    const unregistered = inSource.filter((one) => !AUDIT_FILE_NAMES.includes(one) && !NON_DIAGNOSTIC_FILE_NAMES.includes(one));
    assert.deepEqual(unregistered, [],
        '★★ 源码里出现了**没登记**的 .jsonl / .log 文件名 —— 要么登记进 AUDIT_FILE_NAMES（诊断流），'
        + '要么登记进 NON_DIAGNOSTIC_FILE_NAMES 并写清为什么它不是诊断流：\n  ' + unregistered.join('\n  '));
    console.log(`  ✔ t218 F2 读数：扫了 ${clean.scanned} 个文件；源码里 ${inSource.length} 个审计文件名；登记 ${AUDIT_FILE_NAMES.length} 个`);
});

test('★★★ t218 F3：promise 的 .catch(...) 也要表态（原来整类在口径外，真实 32 处）', () => {
    // ① 真实扫描：每一处 .catch 都必须有表态（fail-closed / degrade / 具名处理器 / 登记理由）。
    const scan = scanPromiseCatches(SRC);
    assert.ok(scan.promiseCatchCount >= 20, `★ 必须报出扫到几处 .catch（当前 ${scan.promiseCatchCount}）`);
    assert.ok(scan.fileCount >= 30, `★ 必须报出扫了几个文件（当前 ${scan.fileCount}）`);
    assert.deepEqual(scan.violations, [],
        '★★ 这些 .catch(...) 没有表态（既没把失败说出去、也没 degrade 标记、也没登记理由）：\n'
        + scan.violations.map((one) => `  ${one.file}:${one.line} ${one.handler}`).join('\n'));
    // ② 白名单必须是**活的**：每条都要能对上真实的一处（否则就是过期条目）。
    const keys = new Set(scan.entries.filter((one) => one.stance === 'whitelisted')
        .map((one) => `${one.file}::${one.handler}`));
    for (const one of PROMISE_CATCH_WHITELIST) {
        assert.ok(String(one.why ?? '').trim().length >= 8, `★ 白名单条目 ${one.file} 必须写清理由（≥8 字）`);
    }
    console.log(`  ✔ t218 F3 读数：${scan.fileCount} 个文件 / ${scan.promiseCatchCount} 处 .catch；`
        + `表态 ${scan.entries.length} 处（白名单 ${PROMISE_CATCH_WHITELIST.length} 条，命中 ${keys.size} 处）`);

    // ③ 变异：写一个**吞掉**的 .catch ⇒ 必须红。
    const dir = copySrcForMutation();
    try {
        const target = path.join(dir, 'src', 'index.js');
        const src = fs.readFileSync(target, 'utf8');
        const marker = 'export function apply(ctx, config = {}) {';
        const mutated = src.replace(marker, `${marker}\n    somePromise().catch(() => {});`);
        fs.writeFileSync(target, mutated, 'utf8');
        const bad = scanPromiseCatches(path.join(dir, 'src'));
        assert.ok(bad.violations.length > 0,
            '★★ 新增一个 `.catch(() => {})`（什么都不做）必须被报出来 —— 否则机制三还是只管 catch 块');
        assert.ok(bad.violations.some((one) => one.handler.includes('=> {}')),
            `★★ 命中里必须点名那个吞掉的处理器（实际：${JSON.stringify(bad.violations.map((one) => one.handler))}）`);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t218 F3 反证：加了 degrade 标记就放行（表态这一条真的在起作用）', () => {
    const dir = copySrcForMutation();
    try {
        const target = path.join(dir, 'src', 'index.js');
        const src = fs.readFileSync(target, 'utf8');
        const marker = 'export function apply(ctx, config = {}) {';
        const mutated = src.replace(marker, `${marker}\n    somePromise().catch(() => {}); // degrade: 这一处失败只影响诊断行，不影响主流程`);
        fs.writeFileSync(target, mutated, 'utf8');
        const ok = scanPromiseCatches(path.join(dir, 'src'));
        assert.deepEqual(ok.violations, [],
            '★★ 写了 degrade 标记（理由 ≥8 字）就该放行 —— 否则「表态」这条路等于不存在');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ═══ t238 D3：助手侧「去掉 ④ 等你…」必须按**规则对象**判，不许比 pattern.source 字面量 ═══

test('★★★ t238 D3：助手侧摘掉 ④「等你…」按规则对象关联（字面量一改就静默失效的那条路已封死）', () => {
    // ① ④ 这条规则**确实在清单里**（同一个对象）—— 有人把它换成新字面量，这条就红。
    assert.ok(
        PROMISE_FRAGMENT_PATTERNS.includes(PROMISE_FRAGMENT_WAIT_FOR_USER_ACTION),
        '★★ ④「等你…」必须还是 PROMISE_FRAGMENT_PATTERNS 里的**同一个规则对象** —— '
        + '否则助手侧按对象摘的动作会悄悄不生效（旧写法那是按 source 字面量摘的，规则一改就静默失效）',
    );
    assert.match(
        String(PROMISE_FRAGMENT_WAIT_FOR_USER_ACTION.source),
        /等/u,
        '★★ ④ 这条规则的内容必须还是「等你…」（改内容不影响对象关联，但这里防止它被换成不相干规则）',
    );
    // ② 行为证明：助手侧**不套** ④，真承诺「等你回来我把清单贴出来」照常抓到。
    const promise = '等你回来我把清单贴出来';
    assert.equal(
        assistantPromisePrecisionReason(promise),
        '',
        '★★ 助手侧不该再被 ④ 排掉（t230 的 10 条真承诺里就有这一条）',
    );
    assert.ok(
        detectAssistantPromises(promise).length > 0,
        '★★ 助手侧必须抓到「等你回来我把清单贴出来」',
    );
    // ③ 用户侧**照旧**套 ④（摘除只作用于助手那一本）。
    assert.equal(
        PROMISE_FRAGMENT_WAIT_FOR_USER_ACTION.test(promise),
        true,
        '★ ④ 这条规则本身仍然命中「等你回来…」',
    );
    assert.equal(
        detectPromises(promise).includes(promise),
        false,
        '★★ 用户侧口径不许被助手侧的摘除影响（用户说「等你回来…」整句仍不算承诺，只会切出后半句）',
    );
});
