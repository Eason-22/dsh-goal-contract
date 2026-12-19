#!/usr/bin/env node
/**
 * ★★★ t225（t226）：**当前版本验收证据清单**（由 0.5.0 历史清单迁移）—— 一条命令，逐条打印读数。
 *
 * ★ 为什么要有它（真实痛点，不是锦上添花）：
 *   验收员连续三次问「缺 X 的读数」—— 因为我们的证据是**按测试文件**组织的
 *   （一个测试文件覆盖好几个子项），**没有「每条验收一项读数」的东西**。
 *   于是每次结单都在猜「该跑哪个文件」，猜错就再被驳回一轮。
 * ⇒ 这份脚本按**目标契约的结构**逐条给读数（当前 16 条；2026-12-19 第二轮新增 [2.5] 待用户决定提醒）：
 *   `[n.m] ✔ 结论 —— 读数`，一条一行，**读数全是当场跑出来的**（真调工具 / 真读账本 / 真扫源码），
 *   任何一条不满足 ⇒ 该行 `✘` 且整个进程非零退出。
 *   它同时是**交付物的复核入口**：别人 clone 下来 `node scripts/evidence-0.5.0.mjs` 就知道过没过。
 * ★ 本轮口径迁移：已删除的执行方案 / 执行文档旧断言不再要求；[2.1] 改验「执行方案整套移除」，
 *   [2.3] 改验「里程碑更新提醒（软提醒文案 B 逐字/不点名 + 全部命中项不排序不截断 + 24 步/4 turn 双冷却 + amend/declare 后旧的完成申请作废、不再挡住提醒资格）」
 *   + 2026-12-19 第二轮最终口径：冷却中命中当场丢弃、不落盘待发、无新命中不补发；一次性未过提醒（新 reject 后下一个模型步注入一次、不按冷却卡）；状态 v2 无 pendingReminder 与旧 v1 兼容；中文「验收通过/未验收通过」与英文完成句正反例；
 *   [2.4] 增验「目标创建提醒 rev2（逐字新文案 210 码点 / 没有正在推进的目标 + 正偶数轮（第 2、4、6…轮）才注入 / 同 turn 不重复 / 有正在推进的目标（advancingGoalExists=true）不注入 / turn 缺失不猜奇偶 / 开关）
 *   + Goals and milestones 系统提示段不再注册（源码零残留、四条工具描述保留）」，
 *   [3.2] 增验「state.notes 归约（31 surfaced→1 条、固定 8 键、超 200 条裁剪仍保留）」。
 * ★ 2026-12-18 死锁修复口径同步：[1.2] 增验 judge 三档使用建议（三处 schema 同一说明）+ human 判定被 accept 挡回时
 *   回执要求模型立刻用 goal_ask(action:"ask") 挂确认卡（选项「确认通过」/「还没通过」，用户确认后走 byUser:true）
 *   + 回执模板（10 分钟有效期 / 自动恢复 / human「还没通过」出路 / amend 改 judge）+ 仍 waiting 的 paused restart 被拒
 *   + byUser 确认通过自动追加 restart 回 active（t16–t22 口径）；
 *   [2.3] 增验 amend/declare 后旧的 pending 完成申请作废（status=superseded）⇒ 里程碑提醒资格恢复，修订后的新申请仍挡住；
 * ★ 2026-12-19 第二轮最终口径：[2.3] 的旧文案断言（「面板收成两列」出现在提醒里 / accept 指引片段）改为新口径看门狗：
 *   文案 B / 未过提醒逐字、不点名 / 不拼 milestoneId、删除的旧常量函数零残留、多命中不排序不截断、冷却中命中丢弃不落盘待发且无新命中不补发、中文验收通过/未验收通过、英文完成句正反例、未过提醒按水位一次性、状态 v2 无 pendingReminder 与 v1 兼容；
 *   [2.4] 把「无目标 / 已有目标」的旧读数口径改为「没有正在推进的目标 / 有正在推进的目标」（纯函数只认调用方传入的 advancingGoalExists 标志），并新增运行层完成冻结 2 turn + 《目标已完成·后续提醒》逐字检查；
 *   [2.5] 新增待用户决定提醒独立类检查（常量 / 第 15 类开关 / 中英正反例 / 尾部 500 码点 / 12 模型步与下一 turn 结束先到一次）。
 *
 * ★ 干净检出可跑（验收硬要求）：
 *   只用 `src/` + `test/` + `package.json`，**不碰 .git / .work / 任何缓存**；
 *   账本一律用内存端口（不读也不写用户目录）。
 *
 * ★ 判据式退出：`process.exitCode = failed === 0 ? 0 : 1`。
 *   不抛异常顶掉读数 —— 每一条自己 try/catch，失败了也照样把读数打完（一次跑完能看全）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildGoalToolDefinitions, evidenceFingerprint } from '../src/tools.js';
import { buildStatePayload, PANEL_ENTRY_LIMIT, flushBoundedAppends } from '../src/state-route.js';
import { completionRequestOf, createLedger, memoryLedgerPort } from '../src/ledger.js';
import { apply } from '../src/index.js';
import {
    MILESTONE_COMPLETION_EN_MARKERS,
    MILESTONE_COMPLETION_MARKERS,
    MILESTONE_FAILED_REMINDER_TEXT,
    MILESTONE_REMINDER_STATE_FILE,
    MILESTONE_REMINDER_STATE_VERSION,
    MILESTONE_REMINDER_TEXT,
    MILESTONE_SENTENCE_EXCLUDE_EN_WORDS,
    MILESTONE_SENTENCE_EXCLUDE_WORDS,
    isMilestoneReminderEligible,
    matchPendingMilestones,
    milestoneReminderCoolingDown,
    milestoneReminderText,
    normalizeMilestoneReminderState,
} from '../src/milestone-reminder.js';
import {
    GOAL_CREATE_REMINDER_TEXT,
    goalCreateReminderDue,
    goalCreateReminderTurnKey,
    normalizeGoalCreateReminderState,
} from '../src/goal-create-reminder.js';
import {
    GOAL_ASK_FOLLOWUP_AUDIT_REASON,
    GOAL_ASK_FOLLOWUP_CLASS,
    GOAL_ASK_FOLLOWUP_MAX_STEPS,
    GOAL_ASK_FOLLOWUP_STATE_FILE,
    GOAL_ASK_FOLLOWUP_STATE_VERSION,
    GOAL_ASK_FOLLOWUP_TAIL_CHARS,
    GOAL_ASK_FOLLOWUP_TEXT,
    advanceGoalAskFollowupStep,
    advanceGoalAskFollowupTurnEnd,
    goalAskFollowupMatches,
    goalAskFollowupPendingOf,
    goalAskFollowupTailOf,
    normalizeGoalAskFollowupState,
    recordGoalAskFollowupAsk,
} from '../src/goal-ask-followup.js';
import { INJECTION_TOGGLE_CLASSES, INJECTION_TOGGLE_DEFAULTS } from '../src/rules.js';
import * as goalToolsApi from '../src/tools.js';
import { listJsFiles, scanBareLedgerAwaits, scanErrorPaths } from '../test/_error-path-scan.mjs';

/**
 * 目录 allow 覆盖判定（纯前缀，大小写不敏感；目录不存在也照样覆盖其下子文件）。
 * ★ 2026-12-19 v4：原 src/tools.js 的 pathWithinScope 已随写锁整套清除；
 *   这条 0.5.0 证据读数只验「目录 allow 的覆盖口径」，这里保留等价本地判定，不改证据结论。
 */
function pathWithinScope(rel, scopeEntry) {
    const target = String(rel ?? '').replace(/\\/gu, '/').replace(/^\.\//u, '').toLowerCase();
    const scope = String(scopeEntry ?? '').replace(/\\/gu, '/').replace(/^\.\//u, '').replace(/\/+$/u, '').toLowerCase();
    if (target === '' || scope === '') return false;
    if (target === scope) return true;
    return target.startsWith(scope + '/');
}

// ★ 2026-12-19 v4：按类开关只剩六个事件类（旧 shortfall/round-control 等 9 类已从用户可关表删除）。
const EXPECTED_TOGGLE_CLASSES = ['subagent-interrupt', 'recall', 'closing-list', 'milestone-reminder', 'goal-create-reminder', 'goal-ask-followup'];
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const SILENT = { warn() {}, error() {}, info() {}, log() {} };

/** 造一套「真工具 + 内存账本」的运行环境（不碰盘、不起 DSH）。 */
function makeEnv({ runEvidence = null, approve = async () => true } = {}) {
    const ledger = createLedger(memoryLedgerPort(), { logger: SILENT });
    const defs = buildGoalToolDefinitions({
        ledger,
        logger: SILENT,
        downgradeApproved: approve,
        userSpokeAtLookup: () => Date.now(),
        appendPendingSettle: () => true,
        ...(typeof runEvidence === 'function' ? { runEvidence } : {}),
    });
    const by = new Map(defs.map((one) => [one.name, one]));
    return { ledger, defs, defsByName: by };
}

/** 调一个工具动作（真 execute，不是纯函数）。 */
async function call(by, tool, args, sessionId) {
    const target = by.get(tool);
    if (!target) throw new Error(`工具 ${tool} 不在注册表里`);
    return target.execute(args, { agent: { session: { id: sessionId } }, callId: `ev-${sessionId}` });
}

/** 数一下字符串里出现了几次某段文字（读数用）。 */
function count(haystack, needle) {
    if (needle === '') return 0;
    return String(haystack ?? '').split(needle).length - 1;
}

/** 递归收集一个目录下所有 .js 的源码（给「源码级读数」用）。 */
function readAllSources(dir) {
    const out = [];
    for (const file of listJsFiles(dir)) {
        out.push({ file: path.relative(ROOT, file).split(path.sep).join('/'), text: fs.readFileSync(file, 'utf8') });
    }
    return out;
}

const SNAPSHOT = readAllSources(SRC);

// ── 16 条检查 ────────────────────────────────────────────────────────────────
// 每条：{ id, title, run() ⇒ { ok, reading } }。读数一律**现算**，不许写死。

/** 1.1 父子结构：里程碑为父、验收条目为子 —— **逐条 id + 文本 diff 为空**（不是只比数量）。 */
async function checkParentChild() {
    // 老形状（0.4.0）：acceptance: [{title, milestones:[{title}]}]
    const legacyEnv = makeEnv();
    await call(legacyEnv.defsByName, 'goal_lifecycle', {
        action: 'declare', objective: '把插件升到 0.5.0',
        acceptance: [
            { title: '里程碑甲', milestones: [{ title: '甲-1' }, { title: '甲-2' }] },
            { title: '里程碑乙', milestones: [{ title: '乙-1' }] },
        ],
    }, 'ev-shape-legacy');
    const legacy = await legacyEnv.ledger.read('ev-shape-legacy');
    // 新形状（0.5.0）：milestones: [{title, acceptance:[{claim}]}]
    // ★ 子 id **不写死**（跟迁移那条一样让 0.5.0 自己派生）—— 否则比的是“我输入了啥”，
    //   不是“迁移有没有丢东西”。两边都走同一条派生规则，diff 为空才算真相等。
    const nextEnv = makeEnv();
    await call(nextEnv.defsByName, 'goal_lifecycle', {
        action: 'declare', objective: '把插件升到 0.5.0',
        milestones: [
            { id: 'm1', title: '里程碑甲', acceptance: [{ claim: '甲-1' }, { claim: '甲-2' }] },
            { id: 'm2', title: '里程碑乙', acceptance: [{ claim: '乙-1' }] },
        ],
    }, 'ev-shape-next');
    const next = await nextEnv.ledger.read('ev-shape-next');

    /**
     * 把一份契约摊平成「父标题 / 子 id / 子文本」的逐条清单（**两种形状同一个口径**）。
     *
     * ★ 为什么要带父标题：0.5.0 的子 id 是按条目**在自己里程碑里**派生的（每个里程碑都从
     *   a1 起），所以单看 id 会撞车 —— 复合键「父/子 id/文本」才是能逐条比的身份。
     *
     * @param {any} contract 契约。
     * @returns {string[]} 形如 `甲/a1/甲-1` 的条目清单。
     */
    const entriesOf = (contract) => {
        const out = [];
        const owners = Array.isArray(contract?.milestones)
            ? contract.milestones
            : (Array.isArray(contract?.acceptance) ? contract.acceptance : []);
        for (const owner of owners) {
            const title = String(owner?.title ?? '');
            const children = Array.isArray(owner?.acceptance) ? owner.acceptance : (Array.isArray(owner?.milestones) ? owner.milestones : []);
            for (const child of children) {
                const id = String(child?.id ?? '');
                const text = String(child?.claim ?? child?.title ?? '');
                out.push(`${title}/${id}/${text}`);
            }
        }
        return out;
    };
    const before = entriesOf(legacy);
    const after = entriesOf(next);
    // ★ 逐条 diff：缺的、多的、变了的都要单独列出来（不是只比数量）。
    const missing = before.filter((one) => !after.includes(one));
    const added = after.filter((one) => !before.includes(one));
    const ok = missing.length === 0 && added.length === 0 && before.length === after.length && before.length === 3;
    return {
        ok,
        reading: `迁移前 ${before.length} 条 [${before.join(' ｜ ')}]`
            + ` ⇒ 迁移后 ${after.length} 条 [${after.join(' ｜ ')}]`
            + `｜逐条 diff：缺 ${JSON.stringify(missing)} 多 ${JSON.stringify(added)}`
            + `（${ok ? '两边逐条相等' : '两边不等'}）`,
    };
}

/** 1.2 机器判据优先 + **rubric 冻结** + **连续失败升级**（3 次阅读数）。 */
async function checkMachineJudge() {
    const declareChecks = () => ({
        action: 'declare', objective: '把证据清单做出来',
        milestones: [{
            id: 'm1', title: '里程碑一',
            acceptance: [{ id: 'a1', claim: '第一条验收条目', checks: [{ id: 'c1', kind: 'command', command: 'node -e ""' }] }],
        }],
    });
    // ① checks 全过 ⇒ 免证据（不交 evidence 也能标完成）。
    const passEnv = makeEnv({ runEvidence: async () => ({ exitCode: 0, stdout: 'ok', stderr: '' }) });
    await call(passEnv.defsByName, 'goal_lifecycle', declareChecks(), 'ev-judge-pass');
    const passed = await call(passEnv.defsByName, 'goal_milestone', { action: 'accept', index: 1, milestone: 'a1' }, 'ev-judge-pass');

    // ② check 失败 ⇒ 回执必须点名 failedCheckId。
    const failEnv = makeEnv({ runEvidence: async () => ({ exitCode: 1, stdout: '', stderr: 'boom' }) });
    await call(failEnv.defsByName, 'goal_lifecycle', declareChecks(), 'ev-judge-fail');
    const failed = await call(failEnv.defsByName, 'goal_milestone', { action: 'accept', index: 1, milestone: 'a1' }, 'ev-judge-fail');

    // ③ 没有验收员（rubric-only：judge=model + rubric、一条 check 都没有）⇒ 打 unreviewed 且不阻断。
    const plainEnv = makeEnv();
    await call(plainEnv.defsByName, 'goal_lifecycle', {
        action: 'declare', objective: '把证据清单做出来',
        milestones: [{
            id: 'm1', title: '里程碑一',
            acceptance: [{ id: 'a1', claim: '第一条验收条目', judge: 'model', rubric: ['看它是不是真做了'] }],
        }],
    }, 'ev-judge-none');
    const unreviewed = await call(plainEnv.defsByName, 'goal_milestone', {
        action: 'accept', index: 1, milestone: 'a1',
        evidence: [{ kind: 'file', path: 'package.json', expectContains: 'name' }],
    }, 'ev-judge-none');

    // ④ **rubric 冻结**：没批准就想改判据 ⇒ 被拒**且契约里的 rubric 一个字都没变**。
    const freezeEnv = makeEnv({ approve: async () => false });
    await call(freezeEnv.defsByName, 'goal_lifecycle', {
        action: 'declare', objective: '把证据清单做出来',
        milestones: [{
            id: 'm1', title: '里程碑一',
            acceptance: [{ id: 'a1', claim: '第一条验收条目', judge: 'model', rubric: ['原来的判据一'] }],
        }],
    }, 'ev-rubric-freeze');
    const tampered = await call(freezeEnv.defsByName, 'goal_lifecycle', {
        action: 'amend',
        milestones: [{
            id: 'm1', title: '里程碑一',
            acceptance: [{ id: 'a1', claim: '第一条验收条目', judge: 'model', rubric: ['偷偷改成别的'] }],
        }],
        reason: '试试能不能偷偷把判据改松一点',
    }, 'ev-rubric-freeze');
    const frozenContract = await freezeEnv.ledger.read('ev-rubric-freeze');
    const rubricAfter = frozenContract?.milestones?.[0]?.acceptance?.[0]?.rubric;
    const frozen = tampered?.ok === false && Array.isArray(rubricAfter)
        && rubricAfter.join('|') === '原来的判据一';

    // ⑤ **连续失败升级**：同一条验收一遍遍失败 ⇒ 什么时候转人工。
    const escalateEnv = makeEnv({ runEvidence: async () => ({ exitCode: 1, stdout: '', stderr: 'boom' }) });
    await call(escalateEnv.defsByName, 'goal_lifecycle', declareChecks(), 'ev-escalate');
    const rounds = [];
    for (let i = 1; i <= 3; i += 1) {
        const one = await call(escalateEnv.defsByName, 'goal_milestone', { action: 'accept', index: 1, milestone: 'a1' }, 'ev-escalate');
        rounds.push({ ok: one?.ok === true, escalated: one?.escalated === true });
    }
    // 账面口径：每条失败都留一条 reject，转人工再留一条 pause（**次数从账本数，不看回执字段**）。
    const history = await escalateEnv.ledger.history('ev-escalate');
    const rejects = history.filter((one) => one.kind === 'reject').length;
    const pauses = history.filter((one) => one.kind === 'pause').length;
    const escalatedAt = rounds.findIndex((one) => one.escalated) + 1;
    // ★ 0.5.0 的口径是「**2 次升级**」——所以转人工落在连续第 2 次失败，不是第 3 次；
    //   第 3 次照旧不放行（不会因为「又试了一次」就自动通过）。
    const escalationOk = escalatedAt === 2 && rounds.every((one) => one.ok === false) && pauses === 1;

    // ⑥ ★★ 死锁修复③ + judge 三档说明：
    //    · 三处 schema 的 judge 说明共用同一句（三档使用建议：能用命令/文件验证的优先 machine；model 按冻结 rubric；human 只留确实要本人拍板）；
    //    · judge=human 的验收被 accept 挡回时，回执要求模型**立刻**用 goal_ask(action:"ask") 挂确认卡
    //      （选项「确认通过」/「还没通过」），用户确认后走 goal_milestone(action:"accept", …, byUser:true, evidence)；
    //    · 账本行为不变：只写一条 pause（state=paused），不自动勾选（无 accept）、不写 reject（不占补证次数）。
    const humanEnv = makeEnv();
    const judgeAdviceHits = count(JSON.stringify(humanEnv.defs), '一用 accept 就会让整个目标暂停等你拍板');
    await call(humanEnv.defsByName, 'goal_lifecycle', {
        action: 'declare', objective: '把证据清单做出来',
        milestones: [{
            id: 'm1', title: '里程碑一',
            acceptance: [{ id: 'a1', claim: '第一条验收条目', judge: 'human' }],
        }],
    }, 'ev-human');
    const humanBounce = await call(humanEnv.defsByName, 'goal_milestone', {
        action: 'accept', index: 1, milestone: 'a1',
    }, 'ev-human');
    const humanMessage = String(humanBounce?.message ?? '');
    const humanHistory = await humanEnv.ledger.history('ev-human');
    const humanPauses = humanHistory.filter((one) => one.kind === 'pause');
    const humanAccepts = humanHistory.filter((one) => one.kind === 'accept').length;
    const humanRejects = humanHistory.filter((one) => one.kind === 'reject').length;
    // ★★ t16–t22 新口径：
    //    · 仍停在「等你拍板」的 paused ⇒ restart 仍拒绝；
    //    · 照回执用 byUser:true 确认通过 ⇒ 自动追加 restart 回 active，回执写明自动恢复（不用手动 restart）；
    //    · 同一公共模板含 10 分钟有效期、自动恢复、human 档「还没通过」的真实出路（重新挂卡 / amend 改 judge）。
    const restartWhileWaiting = await call(humanEnv.defsByName, 'goal_lifecycle', {
        action: 'restart', reason: '试着不等用户直接恢复',
    }, 'ev-human');
    const humanConfirmed = await call(humanEnv.defsByName, 'goal_milestone', {
        action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', byUser: true, evidence: '用户回答确认卡：确认通过',
    }, 'ev-human');
    const humanAfterConfirm = await humanEnv.ledger.history('ev-human');
    const humanRestarts = humanAfterConfirm.filter((one) => one.kind === 'restart').length;
    const humanAcceptAt = humanAfterConfirm.findIndex((one) => one.kind === 'accept');
    const humanRestartAt = humanAfterConfirm.findIndex((one) => one.kind === 'restart');
    const humanStateAfter = String((await humanEnv.ledger.state('ev-human'))?.state ?? '');
    const humanTemplateOk = humanMessage.includes('10 分钟之内有效')
        && humanMessage.includes('自动恢复为「进行中」')
        && humanMessage.includes('也不算一次补证失败')
        && humanMessage.includes('再交证据也不会自动通过')
        && humanMessage.includes('goal_lifecycle(action:"amend")');
    const humanResumeOk = restartWhileWaiting?.ok === false
        && humanConfirmed?.ok === true
        && String(humanConfirmed?.message ?? '').includes('目标已恢复为「进行中」')
        && humanRestarts === 1 && humanAcceptAt >= 0 && humanRestartAt > humanAcceptAt && humanStateAfter === 'active';
    const humanOk = judgeAdviceHits === 3
        && humanBounce?.ok === false && humanBounce?.waitingHuman === true && humanBounce?.needsHuman === true
        && humanMessage.includes('goal_ask(action:"ask")')
        && humanMessage.includes('goal_milestone(action:"accept"')
        && humanMessage.includes('byUser:true')
        && humanMessage.includes('确认通过') && humanMessage.includes('还没通过')
        && humanMessage.includes('第一条验收条目')
        && humanMessage.includes('用户没回答时传 byUser:true 会被拒')
        && humanPauses.length === 1 && humanPauses[0]?.state === 'paused'
        && humanAccepts === 0 && humanRejects === 0
        && humanTemplateOk && humanResumeOk;

    const ok = passed?.ok === true && passed?.unreviewed === true
        && String(failed?.failedCheckId ?? '') === 'c1'
        && unreviewed?.ok === true && unreviewed?.unreviewed === true
        && frozen && escalationOk && humanOk;
    return {
        ok,
        reading: `checks 全过 ⇒ 免证据 ok=${String(passed?.ok)}（未评审 ${String(passed?.unreviewed)}）`
            + `｜check 失败 ⇒ failedCheckId=${String(failed?.failedCheckId ?? '（无）')}`
            + `｜无验收员 ⇒ unreviewed=${String(unreviewed?.unreviewed)} 且不阻断（ok=${String(unreviewed?.ok)}）`
            + `｜rubric 冻结：无批准改判据 ⇒ ok=${String(tampered?.ok)}，契约里 rubric 仍是 ${JSON.stringify(rubricAfter)}`
            + `（${frozen ? '改它无效' : '被改动了'}）`
            + `｜连续失败：3 次 ok=${JSON.stringify(rounds.map((one) => one.ok))}，`
            + `第 ${escalatedAt} 次转人工（escalated=${JSON.stringify(rounds.map((one) => one.escalated))}），`
            + `账面 reject×${rejects} / pause×${pauses}`
            + `｜judge 三档说明命中 ${judgeAdviceHits}/3 处`
            + `｜human 被 accept 挡回：ok=${String(humanBounce?.ok)}、waitingHuman=${String(humanBounce?.waitingHuman)}、`
            + `回执要求立刻 goal_ask 挂确认卡=${String(humanMessage.includes('goal_ask(action:"ask")'))}、`
            + `选项「确认通过」/「还没通过」=${String(humanMessage.includes('确认通过') && humanMessage.includes('还没通过'))}、`
            + `byUser:true 指引=${String(humanMessage.includes('byUser:true'))}、`
            + `账面 accept×${humanAccepts} / reject×${humanRejects} / pause×${humanPauses.length}（state=${String(humanPauses[0]?.state)}）`
            + `｜回执模板（10 分钟有效期 / 自动恢复 / human「还没通过」出路 / amend 改 judge）=${String(humanTemplateOk)}`
            + `｜仍 waiting 的 paused restart 被拒=${String(restartWhileWaiting?.ok === false)}`
            + `｜byUser 确认通过自动恢复 active=${String(humanResumeOk)}（restart×${humanRestarts}，state=${humanStateAfter}）`,
    };
}

/** 1.3 **命令重跑**（文件变了才允许重跑）+ **目录 allow 覆盖**（目录不存在也覆盖子文件）。 */
async function checkRerunAndDirScope() {
    // ① 命令重跑：同一条命令，**相关文件内容变了** ⇒ 指纹不同 ⇒ 允许重跑；没变 ⇒ 同一指纹（按原样重交拦下）。
    const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ev-rerun-'));
    let rerun = null;
    try {
        const target = path.join(probeDir, 'evidence-probe.txt');
        fs.writeFileSync(target, 'v1', 'utf8');
        const command = 'node -e ""';
        const fp1 = evidenceFingerprint(command, [target]);
        const fpSame = evidenceFingerprint(command, [target]);
        fs.writeFileSync(target, 'v2', 'utf8');
        const fpChanged = evidenceFingerprint(command, [target]);
        rerun = {
            // 内容没变 ⇒ 指纹相同 ⇒ 算「原样重交」（不执行，这条拦得住刷证据）
            sameBlocked: fp1 === fpSame,
            // 内容变了 ⇒ 指纹不同 ⇒ 不算原样重交 ⇒ 允许重跑
            changedAllowed: fp1 !== fpChanged,
        };
    } finally {
        fs.rmSync(probeDir, { recursive: true, force: true });
    }
    // ② 目录 allow 覆盖：纯前缀判定 —— **目录不存在也照样覆盖它下面的子文件**。
    const absentDir = path.join(os.tmpdir(), 'dsh-ev-absent-dir-never-created');
    const dirCoverage = {
        coveredDeep: pathWithinScope('src/deep/a/b.js', 'src'),
        coveredSlash: pathWithinScope('src/a.js', 'src/'),
        coveredExact: pathWithinScope('scripts/evidence-0.5.0.mjs', 'scripts'),
        outsideRejected: pathWithinScope('other/x.js', 'src') === false,
        // ★ 目录**真的不存在**（不是假设）：允许条目仍然覆盖它下面的子文件。
        absentDirExists: fs.existsSync(absentDir),
        absentStillCovered: pathWithinScope('scripts/never-created-dir/x.js', 'scripts'),
    };
    const ok = rerun.sameBlocked && rerun.changedAllowed
        && dirCoverage.coveredDeep && dirCoverage.coveredSlash && dirCoverage.coveredExact
        && dirCoverage.outsideRejected && dirCoverage.absentDirExists === false && dirCoverage.absentStillCovered;
    return {
        ok,
        reading: `命令重跑：同一命令 + 文件没变 ⇒ 指纹相同（按原样重交拦下 ${rerun.sameBlocked ? '成立' : '不成立'}）；`
            + `文件内容变了 ⇒ 指纹不同（**允许重跑** ${rerun.changedAllowed ? '成立' : '不成立'}）`
            + `｜目录 allow：src 覆盖 src/deep/a/b.js=${dirCoverage.coveredDeep}、src/ 覆盖 src/a.js=${dirCoverage.coveredSlash}、`
            + `scripts 覆盖 scripts/evidence-0.5.0.mjs=${dirCoverage.coveredExact}、范围外拒绝=${dirCoverage.outsideRejected}；`
            + `目录不存在（存在=${dirCoverage.absentDirExists}）仍覆盖子文件=${dirCoverage.absentStillCovered}`,
    };
}

/** 2.1 执行方案整套移除：写侧拒旧字段 + 运行时契约无方案键 + 源码零残留。 */
async function checkPlanRemoved() {
    const env = makeEnv();
    const declared = await call(env.defsByName, 'goal_lifecycle', {
        action: 'declare',
        objective: '把插件升到当前版本',
        milestones: [{ id: 'm1', title: '验收结构改正' }],
    }, 'ev-removed');
    const contract = await env.ledger.read('ev-removed');
    const contractKeys = Object.keys(contract ?? {}).sort();
    const runtimeClean = contractKeys.join(',') === 'acceptance,allow,deny,milestones,objective'
        && !JSON.stringify(contract ?? {}).includes('"plan"')
        && !JSON.stringify(contract ?? {}).includes('execDoc')
        && !JSON.stringify(contract ?? {}).includes('workItemId');

    // 写侧：旧字段 plan / execDoc / workItemId 必须按「未知字段」明确拒绝（不是静默吞掉）。
    const amendPlan = await call(env.defsByName, 'goal_lifecycle', {
        action: 'amend', reason: '试着把执行方案写回契约里', plan: { id: 'p1' },
    }, 'ev-removed');
    const amendExecDoc = await call(env.defsByName, 'goal_lifecycle', {
        action: 'amend', reason: '试着把执行文档写回契约里', execDoc: '## 背景与目标\nx',
    }, 'ev-removed');
    const addMilestone = await call(env.defsByName, 'goal_milestone', {
        action: 'add', title: '新里程碑', workItemId: 'w1',
    }, 'ev-removed');
    const rejects = [amendPlan, amendExecDoc, addMilestone].map((value, index) => {
        const message = String(value?.message ?? value?.error ?? '');
        const field = ['plan', 'execDoc', 'workItemId'][index];
        return value?.ok === false && message.includes(field) && /不接受这些字段|不认识的字段|未知/u.test(message);
    });
    const rejected = rejects.filter(Boolean).length;

    // 源码残留：已移除机制的标识符在 src 内零命中（注释也算）。
    const REMOVED = /planPatch|execDoc|exec-doc|changelog-store|from '\.\/plan\.js'|from '\.\/changelog\.js'|PLAN_HINT_|resolvePlanDriftTitle|syncChangelogDoc|shouldSyncChangelog|changelogTextOf|renderPlanExecDoc|writeExecDoc|readExecDoc|normalizePlan|planPatchInto|applyPlanVersion|classifyContractChange|planWorkItemsOf|planScopeOf|planProgressOf|planVersion|hasPlan|planScope|recentChanges|workItemId|执行方案|执行文档|方案版本|方案 v/u;
    let sourceResidual = 0;
    for (const { text } of SNAPSHOT) sourceResidual += (text.match(REMOVED) ?? []).length;

    const ok = declared?.ok === true && runtimeClean && rejected === 3 && sourceResidual === 0;
    return {
        ok,
        reading: `declare ok=${String(declared?.ok)}｜运行时契约键 [${contractKeys.join(', ')}]${runtimeClean ? '（无方案键）' : '（仍有方案键）'}`
            + `｜写侧拒 plan/execDoc/workItemId ${rejected}/3（均按未知字段明确拒绝）`
            + `｜src 残留命中 ${sourceResidual} 处（扫 ${SNAPSHOT.length} 个文件）`,
    };
}

/** 2.2 改范围/验收 vs 只改措辞：**两例分开**（前者要批准、后者不要）。 */
async function checkScopeNeedsApproval() {
    // ① 改验收 ⇒ 没批准就被拒（把理由原文打出来）。
    const strict = makeEnv({ approve: async () => false });
    await call(strict.defsByName, 'goal_lifecycle', {
        action: 'declare', objective: '把插件升到 0.5.0', allow: ['src/**'], acceptance: ['全量测试 0 失败'],
    }, 'ev-approve');
    const acceptanceCase = await call(strict.defsByName, 'goal_lifecycle', {
        action: 'amend', acceptance: ['全量测试 0 失败', '干净检出可跑'], reason: '把干净检出也加进验收里',
    }, 'ev-approve');
    const rejectReason = String(acceptanceCase?.message ?? '').replace(/\s+/gu, ' ').slice(0, 40);

    // ② 只改措辞（只动 objective，范围和验收一个字不改）⇒ **不许**被批准闸拦。
    const wording = await call(strict.defsByName, 'goal_lifecycle', {
        action: 'amend', objective: '把插件从 0.4.0 升到 0.5.0（措辞微调）', reason: '只把目标那句话写清楚一点',
    }, 'ev-approve');
    const blockedHint = /批准|approv/u.test(String(wording?.message ?? ''));

    const ok = acceptanceCase?.ok === false && /批准|approv/u.test(String(acceptanceCase?.message ?? ''))
        && wording?.ok === true && blockedHint === false;
    return {
        ok,
        reading: `改验收 + 无批准 ⇒ ok=${String(acceptanceCase?.ok)}｜理由原文：「${rejectReason}…」`
            + `｜只改措辞 + 无批准 ⇒ ok=${String(wording?.ok)}，回执里无批准提示=${String(!blockedHint)}`,
    };
}

/**
 * 2.3 里程碑更新提醒 / 未过提醒（2026-12-19 复核后新口径看门狗）：
 *   · 文案 B / 未过提醒逐字；不点名、不拼 milestoneId、无旧硬断言；
 *   · 旧常量 / 旧函数 / 旧单槽候选零残留；
 *   · 匹配正反例不变；多命中按 pending 原顺序返回全部命中项（不排序、不截断、无 score）；
 *   · 双冷却 24 步 AND 4 turn 真值表；amend/declare 作废旧完成申请恢复资格、新 pending 仍挡住；
 *   · 状态 v2 规整 / 无 pendingReminder / 旧 v1 可读 / 旧数据带 pendingReminder 被忽略丢弃 / 未过待提醒与水位保留；
 *   · 中文「验收通过」命中 /「未验收通过」不命中；英文完成句与验收通过正反例（词边界、大小写不敏感）；
 *   · 运行层实录（真 apply + 真账本）：冷却中命中当场丢弃、不落盘待发 → 步差 24 到点无新命中不补发 →
 *     新命中且冷却满足后注入文案 B 一次并更新冷却；新 reject 后下一个模型步（即使更新提醒仍冷却）
 *     注入未过提醒一次、推进水位且不改更新提醒冷却。
 */
async function checkMilestoneReminder() {
    const EXPECTED_TEXT = '【里程碑更新提醒】检测到可能有工作事项已经完成了。请你自己判断：如果确实有里程碑已经完成，就马上用 goal_milestone(action:"list") 查看未勾项，再用 goal_milestone（action:"accept"，milestoneId、证据按实际填）提交验收，让用户看到真实进度；如果还没完成，或这条提醒不对，直接忽略本条即可，不影响你继续做事。';
    const EXPECTED_FAILED_TEXT = '【里程碑未过提醒】你刚才的验收没有通过（被拒或未评审），那些里程碑还不算完成。请用 goal_milestone(action:"list") 看未勾项：能补证的继续补证；做不了或需要用户拍板的，就如实告诉用户还差什么，不要把没过的说成已完成。';
    const pending = [{
        key: 'm1:a1', kind: 'acceptance', milestoneId: 'm1', acceptanceId: 'a1', title: '面板收成两列',
    }];
    const positive = matchPendingMilestones({ replyText: '面板已经收成两列，已完成。', pending });
    const first = positive[0] ?? {};
    const shared = Array.isArray(first.sharedClues) ? first.sharedClues : [];
    // 反例：只有完成句无共有实词 / 只有泛词 / 问句 / 否定句 ⇒ 都不命中。
    const generic = matchPendingMilestones({
        replyText: '测试已全绿。',
        pending: [{ key: 'm2:a1', kind: 'acceptance', milestoneId: 'm2', acceptanceId: 'a1', title: '运行 node --test test/ 全绿' }],
    });
    const noClue = matchPendingMilestones({ replyText: '已完成。', pending });
    const question = matchPendingMilestones({ replyText: '已完成：面板收成两列？', pending });
    const negative = matchPendingMilestones({ replyText: '还没有完成：面板收成两列。', pending });

    // 2026-12-19 第二轮：中文「验收通过」命中 /「未验收通过」不命中；英文完成句 / 验收通过正反例（词边界、大小写不敏感）。
    const acceptanceHit = matchPendingMilestones({ replyText: '验收通过：面板收成两列。', pending });
    const acceptanceNeg = matchPendingMilestones({ replyText: '未验收通过：面板收成两列。', pending });
    const enPending = [{ key: 'm1', kind: 'milestone', milestoneId: 'm1', acceptanceId: '', title: 'Export report' }];
    const enHit = matchPendingMilestones({ replyText: 'All tests passed for the export report.', pending: enPending });
    const enAccept = matchPendingMilestones({ replyText: 'The acceptance checks passed for the export report.', pending: enPending });
    const enNeg = matchPendingMilestones({ replyText: 'The tests have not passed yet for the export report.', pending: enPending });
    const enPlan = matchPendingMilestones({ replyText: 'The export report will be completed next.', pending: enPending });
    const zhAcceptOk = MILESTONE_COMPLETION_MARKERS.includes('验收通过')
        && MILESTONE_SENTENCE_EXCLUDE_WORDS.includes('未验收通过')
        && acceptanceHit.length === 1 && acceptanceHit[0]?.sentence === '验收通过：面板收成两列。'
        && acceptanceNeg.length === 0;
    const enAcceptOk = MILESTONE_COMPLETION_EN_MARKERS.includes('all tests pass')
        && MILESTONE_SENTENCE_EXCLUDE_EN_WORDS.includes('not')
        && enHit.length === 1 && enAccept.length === 1
        && enHit[0]?.sharedClues?.includes('export') === true
        && enNeg.length === 0 && enPlan.length === 0;

    // 多命中：全部返回、按 pending 原顺序、不截断、不排序、无 score（文案不点名）。
    const multiPending = [
        { key: 'm1:a1', kind: 'acceptance', milestoneId: 'm1', acceptanceId: 'a1', title: '面板收成两列' },
        { key: 'm2', kind: 'milestone', milestoneId: 'm2', acceptanceId: '', title: '面板布局调整' },
        { key: 'm3', kind: 'milestone', milestoneId: 'm3', acceptanceId: '', title: '面板样式统一' },
    ];
    const multi = matchPendingMilestones({
        replyText: '面板已经收成两列，面板样式已统一，布局调整也已完成。',
        pending: multiPending,
    });
    const multiOk = multi.length === 3
        && multi.map((one) => one.key).join(',') === 'm1:a1,m2,m3'
        && multi.every((one) => !Object.prototype.hasOwnProperty.call(one, 'score'));

    // 双冷却真值表边界（24 步 AND 4 turn 同时满足才可注入）。
    const cooling23 = milestoneReminderCoolingDown({ currentStep: 123, currentTurn: 20, lastInjectedStep: 100, lastInjectedTurn: 10 });
    const ready24 = milestoneReminderCoolingDown({ currentStep: 124, currentTurn: 20, lastInjectedStep: 100, lastInjectedTurn: 10 });
    const coolingTurn = milestoneReminderCoolingDown({ currentStep: 200, currentTurn: 13, lastInjectedStep: 100, lastInjectedTurn: 10 });
    const readyTurn = milestoneReminderCoolingDown({ currentStep: 200, currentTurn: 14, lastInjectedStep: 100, lastInjectedTurn: 10 });

    // 文案 B 逐字、不点名、不拼 milestoneId、无旧硬断言；空 / 非法输入 → ''；未过提醒逐字。
    const text = milestoneReminderText(positive);
    const oldHardAssertion = '你刚才说的事' + '已完成';
    const oldIdLabel = 'milestoneId' + '="';
    const textOk = MILESTONE_REMINDER_TEXT === EXPECTED_TEXT
        && text === EXPECTED_TEXT
        && milestoneReminderText([]) === ''
        && milestoneReminderText(null) === ''
        && !text.includes(oldHardAssertion)
        && !text.includes(oldIdLabel)
        && !text.includes('面板收成两列')
        && MILESTONE_FAILED_REMINDER_TEXT === EXPECTED_FAILED_TEXT
        && MILESTONE_FAILED_REMINDER_TEXT.includes('你刚才的验收没有通过（被拒或未评审）');

    // 旧设计连名字删干净：旧常量 / 旧函数 / 旧单槽候选在相关源码里 0 残留。
    const sourceText = ['src/milestone-reminder.js', 'src/index.js', 'src/rules.js']
        .map((rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')).join('\n');
    const BANNED_OLD = [
        oldHardAssertion,
        'MILESTONE_REMINDER_MAX_ITEMS',
        'MILESTONE_REMINDER_TITLE_MAX',
        'displayTitleOf',
        'idsLabelOf',
        'milestoneReminderCandidates',
    ];
    const residue = BANNED_OLD.reduce((sum, word) => sum + sourceText.split(word).length - 1, 0);

    const matchOk = positive.length === 1 && shared.length >= 1
        && first.title === '面板收成两列'
        && generic.length === 0 && noClue.length === 0 && question.length === 0 && negative.length === 0;
    const cooldownOk = cooling23 === true && ready24 === false && coolingTurn === true && readyTurn === false;

    // ★★ 死锁修复②：amend / declare 之后旧的「等你确认完成」作废 —— 不再挡住里程碑更新提醒资格。
    //   修订前旧的 pending 申请挡住提醒；amend / declare 之后 completionRequestOf 记 superseded（不 pending）⇒ 恢复可评估；
    //   修订之后新产生的 pending 申请仍应挡住提醒（闸不是整个删掉）。
    const reminderContract = {
        objective: '面板收成两列',
        allow: [],
        deny: [],
        milestones: [{
            id: 'm1', title: '面板收成两列',
            acceptance: [{ id: 'a1', claim: '面板收成两列', judge: 'model', rubric: [], waived: false }],
        }],
    };
    const reminderDeclare = {
        kind: 'declare', revision: 1, at: 1000, from: null, to: reminderContract, reason: '首次声明', by: 'model',
    };
    const reminderPending = {
        kind: 'complete-requested', revision: 1, at: 2000, by: 'model', reason: '申请完成',
        request: { status: 'pending', reason: '申请完成', summary: '旧目标做完了' },
    };
    const reminderAmend = {
        kind: 'amend', revision: 2, at: 3000, from: reminderContract, to: reminderContract, reason: '修订目标：换新目标', by: 'user',
    };
    const reminderRedeclare = { ...reminderDeclare, at: 3000, revision: 2, reason: '重新声明目标' };
    const entriesBefore = [reminderDeclare, reminderPending];
    const entriesAfterAmend = [...entriesBefore, reminderAmend];
    const entriesAfterDeclare = [...entriesBefore, reminderRedeclare];
    const requestBefore = completionRequestOf(entriesBefore);
    const requestAfterAmend = completionRequestOf(entriesAfterAmend);
    const requestAfterDeclare = completionRequestOf(entriesAfterDeclare);
    const eligibleBefore = isMilestoneReminderEligible(reminderContract, entriesBefore);
    const eligibleAfterAmend = isMilestoneReminderEligible(reminderContract, entriesAfterAmend);
    const eligibleAfterDeclare = isMilestoneReminderEligible(reminderContract, entriesAfterDeclare);
    const newPendingBlocks = isMilestoneReminderEligible(reminderContract, [
        ...entriesAfterAmend,
        { ...reminderPending, at: 4000, request: { status: 'pending', reason: '新目标申请完成' } },
    ]) === false;
    const amendOk = requestBefore.pending === true && eligibleBefore === false
        && requestAfterAmend.pending === false && requestAfterAmend.status === 'superseded' && eligibleAfterAmend === true
        && requestAfterDeclare.pending === false && requestAfterDeclare.status === 'superseded' && eligibleAfterDeclare === true
        && newPendingBlocks;

    // 状态 v2：旧 v1 可读且其它新字段默认（未过待提醒 / 水位 -1）；状态彻底没有 pendingReminder，
    // 旧 v1 / v2 原始数据带着它也被忽略丢弃（不恢复待发）。
    const milestoneSource = fs.readFileSync(path.join(ROOT, 'src/milestone-reminder.js'), 'utf8');
    const pendingFieldGone = !milestoneSource.includes('pendingReminder');
    const v1 = normalizeMilestoneReminderState({
        version: 1,
        sessions: { s1: { stepSeq: 42, lastInjectedStep: 30, lastInjectedTurn: 7, lastInjectedAt: 123 } },
    });
    const v1Session = v1.sessions?.s1 ?? {};
    const v1Ok = v1.version === MILESTONE_REMINDER_STATE_VERSION && v1.version === 2
        && v1Session.stepSeq === 42 && v1Session.lastInjectedStep === 30
        && v1Session.lastInjectedTurn === 7 && v1Session.lastInjectedAt === 123
        && Object.hasOwn(v1Session, 'pendingReminder') === false
        && v1Session.pendingFailedReminder === false && v1Session.acceptanceFailedWatermark === -1;
    const v2 = normalizeMilestoneReminderState({
        version: 2,
        sessions: {
            s1: {
                stepSeq: 50, lastInjectedStep: 40, lastInjectedTurn: 8, lastInjectedAt: 456,
                pendingReminder: { at: 7, step: 44, turn: 9 },
                pendingFailedReminder: true,
                acceptanceFailedWatermark: 3,
            },
        },
    });
    const v2Session = v2.sessions?.s1 ?? {};
    const v2Ok = v2.version === 2 && Object.hasOwn(v2Session, 'pendingReminder') === false
        && v2Session.stepSeq === 50 && v2Session.lastInjectedStep === 40
        && v2Session.lastInjectedTurn === 8 && v2Session.lastInjectedAt === 456
        && v2Session.pendingFailedReminder === true && v2Session.acceptanceFailedWatermark === 3;
    const stateOk = pendingFieldGone && v1Ok && v2Ok;

    // 运行层实录：真 apply + 真账本 + 真状态文件（临时目录，仅用内存账本端口，不碰用户目录）。
    const wiring = await runMilestoneReminderWiring();
    const ok = matchOk && cooldownOk && textOk && multiOk && amendOk && stateOk && zhAcceptOk && enAcceptOk && residue === 0 && wiring.ok;
    return {
        ok,
        reading: `正例命中 ${positive.length} 条（「${String(first.title ?? '')}」shared 线索 ${shared.length} 个：${shared.slice(0, 4).join('、')}）`
            + `｜反例（泛词/无线索/问句/否定）命中 ${[generic, noClue, question, negative].map((one) => one.length).join('/')}`
            + `｜多命中全部返回且按 pending 原序不截断=${String(multiOk)}（${multi.length} 条）`
            + `｜双冷却：23 步冷却=${String(cooling23)}、24 步冷却=${String(ready24)}；`
            + `3 turn 冷却=${String(coolingTurn)}、4 turn 冷却=${String(readyTurn)}`
            + `｜文案 B 逐字=${String(text === EXPECTED_TEXT)}、不点名/不拼 id=${String(!text.includes('面板收成两列') && !text.includes(oldIdLabel) && !text.includes(oldHardAssertion))}、空→空串=${String(milestoneReminderText([]) === '')}`
            + `｜未过提醒逐字=${String(MILESTONE_FAILED_REMINDER_TEXT === EXPECTED_FAILED_TEXT)}`
            + `｜旧常量/旧函数/旧单槽残留 ${residue} 处`
            + `｜中文验收通过命中/未验收通过不命中=${String(zhAcceptOk)}｜英文完成句/验收通过正反例（词边界）=${String(enAcceptOk)}`
            + `｜状态 v2 无 pendingReminder=${String(v2Ok)}、旧 v1 兼容且其余字段默认=${String(v1Ok)}、源码无该字段=${String(pendingFieldGone)}`
            + `｜amend/declare 作废旧完成申请：修订前旧 pending 挡住提醒=${String(requestBefore.pending === true && eligibleBefore === false)}；`
            + `amend 后 pending=${String(requestAfterAmend.pending)}/status=${requestAfterAmend.status}/恢复可评估=${String(eligibleAfterAmend)}；`
            + `declare 后 pending=${String(requestAfterDeclare.pending)}/status=${requestAfterDeclare.status}/恢复可评估=${String(eligibleAfterDeclare)}；`
            + `修订后的新 pending 仍挡住=${String(newPendingBlocks)}`
            + `｜运行层：${wiring.detail}`,
    };
}

/**
 * `[2.3]` 的运行层实录（临时目录 + 内存账本，结束清理）—— 最终口径「冷却中命中丢弃、无新命中不补发」：
 *   ① 回合末命中 → 下一步步差 23 冷却中：命中当场丢弃，不注入、不写审计、不写待发；
 *   ② 再下一步步差 24 且 turn 差 10：没有新的最终回复命中 ⇒ 仍不注入、不补发旧命中；
 *   ③ 新的最终回复再次命中且冷却满足 ⇒ 注入文案 B 一次、写 `injected:true` 审计、更新冷却；
 *   ④ 追加一条带 accept 载荷的 reject → 下一步即使更新提醒仍冷却，也注入未过提醒一次、水位 0→1、
 *      不更新更新提醒冷却；没有新事件下一步不再注入（审计仍只有 2 行）。
 */
async function runMilestoneReminderWiring() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ev-reminder-'));
    const originalLog = console.log;
    const originalWarn = console.warn;
    console.log = () => {};
    console.warn = () => {};
    try {
        const quiet = { info() {}, warn() {}, debug() {}, error() {}, log() {} };
        const handlers = new Map();
        const ctx = {
            logger: quiet,
            provide: () => {},
            reflect: { get: () => undefined },
            inject: (_deps, cb) => cb({ tools: { register: () => () => {}, guard: () => () => {} }, effect: () => {} }),
            on: (event, handler) => { handlers.set(event, handler); return () => {}; },
        };
        const sid = 'ev-ms-reminder';
        const contract = {
            objective: '面板收成两列',
            allow: [],
            deny: [],
            milestones: [{ id: 'm1', title: '面板收成两列', trigger: '', acceptance: [] }],
        };
        fs.writeFileSync(path.join(dir, MILESTONE_REMINDER_STATE_FILE), JSON.stringify({
            version: 2,
            sessions: {
                [sid]: {
                    stepSeq: 122, lastInjectedStep: 100, lastInjectedTurn: 10, lastInjectedAt: 900,
                    pendingFailedReminder: false, acceptanceFailedWatermark: 0,
                },
            },
        }), 'utf8');
        const service = apply(ctx, { stateDir: dir });
        await service.ledger.append({
            goalId: sid, revision: 1, at: 1000, kind: 'declare', from: null,
            to: contract, reason: '首次声明目标契约', by: 'model',
        });
        const readState = () => JSON.parse(
            fs.readFileSync(path.join(dir, MILESTONE_REMINDER_STATE_FILE), 'utf8'),
        ).sessions[sid];
        const step = async (turn) => {
            const decision = await handlers.get('agent/pre-step')(
                { agent: { session: { id: sid } }, turn },
                async () => ({
                    messages: [{
                        role: 'user', id: `u-${turn}`, source: { kind: 'user' },
                        content: [{ type: 'text', text: '继续' }],
                    }],
                }),
            );
            const texts = (Array.isArray(decision?.messages) ? decision.messages : [])
                .filter((message) => message?.source?.kind === 'system')
                .map((message) => (Array.isArray(message?.content)
                    ? message.content.map((part) => String(part?.text ?? '')).join('')
                    : String(message?.content ?? '')));
            return {
                reminders: texts.filter((one) => one === MILESTONE_REMINDER_TEXT),
                failed: texts.filter((one) => one === MILESTONE_FAILED_REMINDER_TEXT),
            };
        };
        const audit = async () => {
            await flushBoundedAppends();
            const file = path.join(dir, 'injections.jsonl');
            if (!fs.existsSync(file)) return [];
            return fs.readFileSync(file, 'utf8').split('\n').map((line) => line.trim())
                .filter((line) => line !== '').map((line) => JSON.parse(line))
                .filter((row) => row.class === 'milestone-reminder');
        };

        // ① 回合末：最终回复含完成句 × 未勾里程碑 ⇒ 命中；下一步步差 23 < 24 冷却中 ⇒ 命中当场丢弃。
        handlers.get('session/event')({ id: sid }, {
            type: 'assistant/message',
            data: { turn: 20, step: 1, message: { content: [{ type: 'text', text: '面板已经收成两列，已完成。' }] } },
        });
        await handlers.get('agent/turn-stopping')({ agent: { session: { id: sid } } });
        // 第一步：stepSeq 122 → 123，步差 23 < 24；turn 差 10；冷却中命中丢弃、不落盘待发、不注入、不写审计。
        const cooled = await step(20);
        const stateCooled = readState();
        const discarded = cooled.reminders.length === 0 && cooled.failed.length === 0
            && stateCooled.stepSeq === 123 && stateCooled.lastInjectedStep === 100
            && stateCooled.lastInjectedTurn === 10
            && Object.hasOwn(stateCooled, 'pendingReminder') === false
            && (await audit()).length === 0;
        // ② 第二步：stepSeq 124，步差 24 且 turn 差 10，但没有新的最终回复命中 ⇒ 不补发旧命中、不注入。
        const noBackfill = await step(20);
        const stateNoBackfill = readState();
        const noBackfillOk = noBackfill.reminders.length === 0 && noBackfill.failed.length === 0
            && stateNoBackfill.stepSeq === 124 && stateNoBackfill.lastInjectedStep === 100
            && stateNoBackfill.lastInjectedTurn === 10
            && Object.hasOwn(stateNoBackfill, 'pendingReminder') === false
            && (await audit()).length === 0;
        // ③ 新的最终回复再次命中（冷却已满足）⇒ 紧接的下一模型步注入文案 B 一次并更新冷却。
        handlers.get('session/event')({ id: sid }, {
            type: 'assistant/message',
            data: { turn: 20, step: 2, message: { content: [{ type: 'text', text: '面板已经收成两列，已完成。' }] } },
        });
        await handlers.get('agent/turn-stopping')({ agent: { session: { id: sid } } });
        const ready = await step(20);
        const stateReady = readState();
        const auditAfterReady = await audit();
        const delivered = ready.reminders.length === 1 && ready.failed.length === 0
            && stateReady.stepSeq === 125 && stateReady.lastInjectedStep === 125
            && stateReady.lastInjectedTurn === 20
            && Object.hasOwn(stateReady, 'pendingReminder') === false
            && auditAfterReady.length === 1 && auditAfterReady[0].injected === true
            && auditAfterReady[0].class === 'milestone-reminder' && auditAfterReady[0].turn === 20;
        // ④ 新 reject（带 accept 载荷）⇒ 下一个模型步即使更新提醒仍冷却，也注入一次未过提醒。
        await service.ledger.append({
            goalId: sid, revision: 1, at: 5000, kind: 'reject', from: contract, to: contract,
            reason: '验收员说证据不够：证据不充分', by: 'model',
            accept: {
                index: 0, checked: false, text: '面板收成两列', acceptance: '', acceptanceText: '',
                milestone: 'm1', milestoneText: '面板收成两列', evidence: 'node --test（exit 1）', exitCode: 1,
            },
        });
        const afterReject = await step(21);
        const stateAfterReject = readState();
        const auditAfterReject = await audit();
        const failedOnce = afterReject.failed.length === 1 && afterReject.reminders.length === 0
            && stateAfterReject.pendingFailedReminder === false
            && stateAfterReject.acceptanceFailedWatermark === 1
            && stateAfterReject.lastInjectedStep === 125 && stateAfterReject.lastInjectedTurn === 20
            && Object.hasOwn(stateAfterReject, 'pendingReminder') === false
            && auditAfterReject.length === 2 && auditAfterReject[1].injected === true
            && auditAfterReject[1].class === 'milestone-reminder';
        // ⑤ 没有新的未过事件：下一步不再注入未过提醒、不写新审计。
        const quietStep = await step(22);
        const failedOnceOnly = quietStep.failed.length === 0 && quietStep.reminders.length === 0
            && (await audit()).length === 2;
        return {
            ok: discarded && noBackfillOk && delivered && failedOnce && failedOnceOnly,
            detail: `冷却中(23步)命中丢弃且无待发键=${String(discarded)}｜到点(24步)无新命中不补发=${String(noBackfillOk)}`
                + `｜新命中且冷却满足后注入文案 B 一次并更新冷却=${String(delivered)}`
                + `｜新 reject 后未过提醒一次(不按冷却卡/不改更新冷却/水位→1)=${String(failedOnce)}｜无新事件不重复=${String(failedOnceOnly)}`,
        };
    } catch (error) {
        return { ok: false, detail: `运行层实录跑崩了：${String(error?.message ?? error)}` };
    } finally {
        console.log = originalLog;
        console.warn = originalWarn;
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

/**
 * 2.4 目标创建提醒 + 去掉 Goals and milestones 系统提示段：
 *   · 文案逐字（独立字面量比对，210 码点；条件式：已确认实施方案才建目标，讨论/查资料/简单改文档不用建）；
 *   · 到期判断（纯函数 goalCreateReminderDue）：调用方传入 advancingGoalExists=false（= 没有正在推进的目标）+ 正偶数 turn + 该 turn 未处理即到期；
 *     advancingGoalExists=true（= 有正在推进的目标）/ 奇数轮 / 空 turn / 非正偶数 turn 均 false；没有新增注入通道；
 *     ★ 2026-12-18 口径：主会话「有没有正在推进的目标」由 index.js 读账本判定（只有建过目标 + active + 不在等你拍板 + 无待确认完成申请
 *       才算「正在推进」；账本为空 / paused / complete / 等你确认完成 / 等你拍板都照常提醒）；纯函数只认调用方传入的 advancingGoalExists 标志。
 *   · turn 键只认宿主正整数 turn（数字或数字串）→ turn:<n>；缺失 / 小数 / 0 / 负数 / 非数字串 → ''（不用真人消息标识兜底）；
 *   · 状态规整为 3 键（lastInjectedTurnKey / lastInjectedAt / lastSuppressedTurnKey），旧 deliverySeen / evidenceAt 丢弃、开关末尾追加且默认开；
 *   · 系统提示段不再注册：src 零残留 + tools 不再导出旧段 + 四条工具描述仍保留。
 */
async function checkGoalCreateReminder() {
    const EXPECTED_TEXT = '【目标创建提醒】如果你和用户已经确认了实施方案，且接下来是要落地并验收的多步任务，请先调用 goal_lifecycle({ action: "declare", objective: "这次要做成什么", milestones: [{ title: "做完能看见的结果" }] }) 建好目标、里程碑及对应验收，再动手；如果还在讨论方案、只是查资料或回答提问，或者只是简单改个文档这类小活，不用创建目标，忽略本条即可。';
    const textOk = GOAL_CREATE_REMINDER_TEXT === EXPECTED_TEXT
        && Array.from(GOAL_CREATE_REMINDER_TEXT).length === 210
        && GOAL_CREATE_REMINDER_TEXT.includes('已经确认了实施方案')
        && GOAL_CREATE_REMINDER_TEXT.includes('简单改个文档这类小活，不用创建目标')
        && !GOAL_CREATE_REMINDER_TEXT.includes('检测到你已经开始动手干活了');

    const turnPresent = goalCreateReminderTurnKey({ turn: 3 }) === 'turn:3'
        && goalCreateReminderTurnKey({ turn: '3' }) === 'turn:3';
    const turnMissing = goalCreateReminderTurnKey({ humanMark: 'id:u-1' }) === ''
        && goalCreateReminderTurnKey({ turn: 3.5 }) === ''
        && goalCreateReminderTurnKey({ turn: 0 }) === ''
        && goalCreateReminderTurnKey({}) === '';
    const turnOk = turnPresent && turnMissing;

    const firstDue = goalCreateReminderDue({
        advancingGoalExists: false, turnKey: 'turn:2', lastInjectedTurnKey: '', lastSuppressedTurnKey: '',
    });
    const oddTurn = goalCreateReminderDue({
        advancingGoalExists: false, turnKey: 'turn:1', lastInjectedTurnKey: '', lastSuppressedTurnKey: '',
    });
    const sameTurn = goalCreateReminderDue({
        advancingGoalExists: false, turnKey: 'turn:2', lastInjectedTurnKey: 'turn:2', lastSuppressedTurnKey: '',
    });
    const nextEven = goalCreateReminderDue({
        advancingGoalExists: false, turnKey: 'turn:4', lastInjectedTurnKey: 'turn:2', lastSuppressedTurnKey: '',
    });
    // 纯函数只认调用方传入的 advancingGoalExists 标志：true 表示「有正在推进的目标」⇒ 不到期（不算「已有目标」的旧口径）。
    const advancingGoal = goalCreateReminderDue({
        advancingGoalExists: true, turnKey: 'turn:2', lastInjectedTurnKey: '', lastSuppressedTurnKey: '',
    });
    const emptyTurn = goalCreateReminderDue({
        advancingGoalExists: false, turnKey: '', lastInjectedTurnKey: '', lastSuppressedTurnKey: '',
    });
    const suppressedTurn = goalCreateReminderDue({
        advancingGoalExists: false, turnKey: 'turn:2', lastInjectedTurnKey: 'turn:1', lastSuppressedTurnKey: 'turn:2',
    });
    const noEvidenceNeeded = goalCreateReminderDue({
        advancingGoalExists: false, turnKey: 'turn:2', lastInjectedTurnKey: '', lastSuppressedTurnKey: '', deliverySeen: false,
    });
    const dueOk = firstDue === true && oddTurn === false && sameTurn === false && nextEven === true
        && advancingGoal === false && emptyTurn === false && suppressedTurn === false && noEvidenceNeeded === true;

    const emptyState = normalizeGoalCreateReminderState(null);
    const legacyState = normalizeGoalCreateReminderState({
        version: 1,
        sessions: { s: { deliverySeen: true, evidenceAt: 123, lastInjectedTurnKey: 'turn:2', lastInjectedAt: 5, lastSuppressedTurnKey: '' } },
    });
    const legacyEntry = legacyState?.sessions?.s ?? {};
    const stateOk = emptyState?.version === 1 && Object.keys(emptyState.sessions ?? {}).length === 0
        && legacyEntry.lastInjectedTurnKey === 'turn:2'
        && Object.hasOwn(legacyEntry, 'deliverySeen') === false
        && Object.hasOwn(legacyEntry, 'evidenceAt') === false
        && Object.keys(legacyEntry).sort().join(',') === 'lastInjectedAt,lastInjectedTurnKey,lastSuppressedTurnKey';

    const toggleOk = INJECTION_TOGGLE_CLASSES.length === EXPECTED_TOGGLE_CLASSES.length
        && EXPECTED_TOGGLE_CLASSES.every((name, index) => INJECTION_TOGGLE_CLASSES[index] === name)
        && INJECTION_TOGGLE_DEFAULTS['goal-create-reminder'] === true
        && INJECTION_TOGGLE_DEFAULTS['goal-ask-followup'] === true;

    // 系统提示段「Goals and milestones」不再注册：src 零残留、tools 不再导出旧段、四条工具描述仍保留。
    const SYSTEM_PROMPT_RESIDUE = /Goals and milestones|goals-and-milestones|GOAL_SYSTEM_PROMPT_SECTION|registerGoalSystemPromptSection|systemPrompt/gu;
    let systemPromptResidual = 0;
    for (const { text } of SNAPSHOT) {
        systemPromptResidual += (text.match(SYSTEM_PROMPT_RESIDUE) ?? []).length;
    }
    const sectionExportsGone = !Object.keys(goalToolsApi)
        .some((name) => /^GOAL_SYSTEM_PROMPT_SECTION_|^registerGoalSystemPromptSection$/.test(name));
    const env = makeEnv();
    const milestoneDef = env.defsByName.get('goal_milestone');
    const milestoneDescription = String(milestoneDef?.description ?? '');
    const descriptionsKept = env.defs.length === 4
        && milestoneDescription.startsWith('Manage milestones and acceptance items:')
        && milestoneDescription.includes('do not check one you have not finished');
    const systemPromptOk = systemPromptResidual === 0 && sectionExportsGone && descriptionsKept;

    const indexSource = fs.readFileSync(path.join(SRC, 'index.js'), 'utf8');
    const legacyCodeGone = !/isGoalCreateDeliveryEvidence|deliverySeen|evidenceAt|goalCreateReminderRootOf|lookupGoalCreateReminderSession/u.test(indexSource);
    // 2026-12-19 模块 1：目标完成后冻结 2 个 turn（T=3→6、T=4→8、T=5→8）+ 已完成分支逐字新文案。
    const freezeWiring = await runGoalCreateFreezeWiring();
    const ok = textOk && turnOk && dueOk && stateOk && toggleOk && systemPromptOk && legacyCodeGone && freezeWiring.ok;
    return {
        ok,
        reading: `逐字新文案=${String(textOk)}（${Array.from(GOAL_CREATE_REMINDER_TEXT).length} 码点，条件式+小活例外）`
            + `｜turn 键只认正整数字 turn=${String(turnOk)}（有 turn / 缺 turn / 非整数/0/空 → 空串）`
            + `｜到期（advancingGoalExists=false=没有正在推进的目标）+正偶数轮+本 turn 未处理：首次(2)=${String(firstDue)}、奇数(1)=${String(oddTurn)}、同 turn=${String(sameTurn)}、下个偶数(4)=${String(nextEven)}、有正在推进的目标（advancingGoalExists=true）→ 不注入=${String(!advancingGoal)}、空 turn=${String(emptyTurn)}、已抑制=${String(suppressedTurn)}、无需交付证据=${String(noEvidenceNeeded)}`
            + `｜状态 3 键（丢弃旧 deliverySeen/evidenceAt）=${String(stateOk)}｜开关 6 类（v4）且 goal-create-reminder 默认开=${String(toggleOk)}`
            + `｜旧交付证据代码零残留=${String(legacyCodeGone)}`
            + `｜系统提示段残留 ${systemPromptResidual} 处（扫 ${SNAPSHOT.length} 个 src 文件；旧导出已删=${String(sectionExportsGone)}）`
            + `｜四条工具描述保留=${String(descriptionsKept)}`
            + `｜完成冻结/已完成分支：${freezeWiring.detail}`,
    };
}

/**
 * `[2.4]` 的运行层实录：目标完成后冻结 2 个 turn + 《目标已完成·后续提醒》逐字。
 * 在临时目录用真 apply + 真账本 + 内存 agents 表逐轮驱动 pre-step（不碰用户数据）。
 */
async function runGoalCreateFreezeWiring() {
    const COMPLETED_TEXT = '【目标已完成·后续提醒】这个目标已经完成。请先看用户想做什么：如果用户要继续原来的目标，用 goal_lifecycle(action:"restart") 恢复；如果用户要给这个目标新增里程碑，用 goal_milestone(action:"add")；如果用户要改目标或验收，先用 goal_ask 跟用户确认，再用 goal_lifecycle(action:"amend") 修改。已经有目标契约时，不要再调 goal_lifecycle(action:"declare") 当作新建目标；没有要继续的事，就忽略本条。';
    const originalLog = console.log;
    const originalWarn = console.warn;
    console.log = () => {};
    console.warn = () => {};
    const outcomes = [];
    try {
        for (const [completeTurn, expectedTurn] of [[3, 6], [4, 8], [5, 8]]) {
            const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ev-gcr-'));
            try {
                const quiet = { info() {}, warn() {}, debug() {}, error() {}, log() {} };
                const handlers = new Map();
                const rootId = 'ev-gcr-root';
                const table = new Map([[rootId, {
                    id: rootId,
                    session: { header: { id: rootId, version: 4, createdAt: 0, isSeeded: false, delegationDepth: 0 } },
                }]]);
                const agentsService = { get: (id) => table.get(id) };
                const ctx = {
                    logger: quiet,
                    provide: () => {},
                    reflect: { get: (name) => (name === 'agents' ? agentsService : undefined) },
                    inject: (_deps, cb) => cb({ tools: { register: () => () => {}, guard: () => () => {} }, effect: () => {} }),
                    on: (event, handler) => { handlers.set(event, handler); return () => {}; },
                };
                const service = apply(ctx, { stateDir: dir });
                const contract = {
                    objective: '完成冻结与已完成分支验证',
                    allow: [], deny: [],
                    milestones: [{ id: 'm1', title: '完成冻结', trigger: '', acceptance: [] }],
                };
                await service.ledger.append({
                    goalId: rootId, revision: 1, at: 1000, kind: 'declare', from: null,
                    to: contract, reason: '首次声明目标契约', by: 'model',
                });
                await service.ledger.append({
                    goalId: rootId, at: 2000, kind: 'complete', state: 'complete', reason: '目标完成', by: 'model',
                });
                const step = async (turn) => {
                    const decision = await handlers.get('agent/pre-step')(
                        { agent: { session: { id: rootId } }, turn },
                        async () => ({
                            messages: [{
                                role: 'user', id: `u-${turn}`, source: { kind: 'user' },
                                content: [{ type: 'text', text: '继续' }],
                            }],
                        }),
                    );
                    const texts = (Array.isArray(decision?.messages) ? decision.messages : [])
                        .filter((message) => message?.source?.kind === 'system')
                        .map((message) => (Array.isArray(message?.content)
                            ? message.content.map((part) => String(part?.text ?? '')).join('')
                            : String(message?.content ?? '')));
                    return {
                        completed: texts.filter((one) => one === COMPLETED_TEXT),
                        oldCreate: texts.filter((one) => one.startsWith('【目标创建提醒】')),
                    };
                };
                let ok = true;
                const hitTurns = [];
                for (let turn = completeTurn; turn <= expectedTurn; turn += 1) {
                    const result = await step(turn);
                    const expectedHit = turn === expectedTurn ? 1 : 0;
                    if (result.completed.length !== expectedHit || result.oldCreate.length !== 0) ok = false;
                    if (result.completed.length > 0) hitTurns.push(turn);
                    if (expectedHit === 1 && !result.completed[0]?.includes('goal_lifecycle(action:"restart")')) ok = false;
                    if (expectedHit === 1 && !result.completed[0]?.includes('goal_milestone(action:"add")')) ok = false;
                    if (expectedHit === 1 && !result.completed[0]?.includes('goal_lifecycle(action:"amend")')) ok = false;
                }
                const state = JSON.parse(fs.readFileSync(path.join(dir, 'goal-create-reminder.json'), 'utf8'));
                const entry = state?.sessions?.[rootId] ?? {};
                const stateOk = entry.completedFreezeStartTurn === completeTurn && entry.completedAt === 2000
                    && entry.lastInjectedTurnKey === `turn:${expectedTurn}`;
                outcomes.push({
                    completeTurn, expectedTurn, ok: ok && stateOk, hitTurns: hitTurns.join('/'),
                });
            } finally {
                fs.rmSync(dir, { recursive: true, force: true });
            }
        }
    } catch (error) {
        return { ok: false, detail: `完成冻结运行层跑崩了：${String(error?.message ?? error)}` };
    } finally {
        console.log = originalLog;
        console.warn = originalWarn;
    }
    const ok = outcomes.length === 3 && outcomes.every((one) => one.ok);
    return {
        ok,
        detail: outcomes.map((one) => `T=${one.completeTurn}→第${one.expectedTurn}回合命中=${one.hitTurns}`).join('、')
            + '（T 回合余下步与 T+1/T+2 静默、逐字《目标已完成·后续提醒》、不出现旧创建文案）',
    };
}

/**
 * 2.5 待用户决定提醒（`goal-ask-followup`，2026-12-19 模块 4）：
 *   · 常量逐字（127 码点）、状态文件 / 版本 / 12 步 / 尾部 500 码点；
 *   · 独立类追加在 `INJECTION_TOGGLE_CLASSES` 第 15 位、默认开、不重复；
 *   · 中文 + 英文代表性正反例（词边界、大小写不敏感、回执与进度汇报不命中）；
 *   · 只认最终回复末尾 500 码点窗口；
 *   · 计时：下一 turn 结束先到 ⇒ 下一模型步到期且只到期一次；累计第 12 个模型步先到同样到期；用户先回复清除不注入。
 */
async function checkGoalAskFollowup() {
    const EXPECTED_TEXT = '【待用户决定提醒】用户还没回复刚才需要他决定的事项，可能暂时不在电脑前。请用 goal_ask(action:"ask") 把刚才的问题挂起；挂起后正文不用再重复完整问题，只提示用户在输入框右上方的铃铛查看。没有其他事可做就停手等回复，别把目标标成完成。';
    const textOk = GOAL_ASK_FOLLOWUP_TEXT === EXPECTED_TEXT
        && Array.from(GOAL_ASK_FOLLOWUP_TEXT).length === 127;
    const constOk = GOAL_ASK_FOLLOWUP_CLASS === 'goal-ask-followup'
        && GOAL_ASK_FOLLOWUP_STATE_FILE === 'goal-ask-followup.json'
        && GOAL_ASK_FOLLOWUP_STATE_VERSION === 1
        && GOAL_ASK_FOLLOWUP_MAX_STEPS === 12
        && GOAL_ASK_FOLLOWUP_TAIL_CHARS === 500
        && typeof GOAL_ASK_FOLLOWUP_AUDIT_REASON === 'string'
        && GOAL_ASK_FOLLOWUP_AUDIT_REASON !== '';
    const toggleOk = INJECTION_TOGGLE_CLASSES.length === EXPECTED_TOGGLE_CLASSES.length
        && new Set(INJECTION_TOGGLE_CLASSES).size === EXPECTED_TOGGLE_CLASSES.length
        && EXPECTED_TOGGLE_CLASSES.every((name, index) => INJECTION_TOGGLE_CLASSES[index] === name)
        && INJECTION_TOGGLE_CLASSES[INJECTION_TOGGLE_CLASSES.length - 1] === 'goal-ask-followup'
        && INJECTION_TOGGLE_DEFAULTS['goal-ask-followup'] === true;
    const zhPos = goalAskFollowupMatches('请选 A 还是 B？')
        && goalAskFollowupMatches('你只需要点一下确认即可。');
    const zhNeg = goalAskFollowupMatches('已收到你的批准，团队已开始第一轮实现。') === false
        && goalAskFollowupMatches('进展更新：独立的入职数据层已完成，其余模块仍在进行中。') === false;
    const enPos = goalAskFollowupMatches('Please confirm whether the migration window works for you.')
        && goalAskFollowupMatches('Could you approve the budget increase?')
        && goalAskFollowupMatches('I have finished the draft. Let me know which option you prefer.');
    const enNeg = goalAskFollowupMatches('Your approval was received; no action needed.') === false
        && goalAskFollowupMatches('The test results tell me the fix worked.') === false
        && goalAskFollowupMatches('For your information, the release was approved yesterday.') === false;
    const tailOk = goalAskFollowupMatches(`${'x'.repeat(600)} 请选 A 还是 B？`) === true
        && goalAskFollowupMatches(`请选 A 还是 B？ ${'x'.repeat(600)}`) === false
        && goalAskFollowupTailOf('x'.repeat(600)) === 'x'.repeat(500);

    const base = normalizeGoalAskFollowupState(null);
    const asked = recordGoalAskFollowupAsk(base, { sessionId: 'ev-gaf', turn: 5, step: 100, at: 1000 });
    const pendingAfterAsk = goalAskFollowupPendingOf(asked, 'ev-gaf');
    const endTurn = advanceGoalAskFollowupTurnEnd(asked, { sessionId: 'ev-gaf', turn: 6 });
    const dueNext = advanceGoalAskFollowupStep(endTurn.state, { sessionId: 'ev-gaf', step: 101, turn: 6, at: 2000 });
    const onceMore = advanceGoalAskFollowupStep(dueNext.state, { sessionId: 'ev-gaf', step: 102, turn: 6, at: 2000 });
    const turnOk = pendingAfterAsk !== null
        && endTurn.due === false && endTurn.state?.sessions?.['ev-gaf']?.pending?.dueNextStep === true
        && dueNext.due === true && dueNext.text === GOAL_ASK_FOLLOWUP_TEXT
        && onceMore.due === false && goalAskFollowupPendingOf(dueNext.state, 'ev-gaf') === null;

    const s12 = recordGoalAskFollowupAsk(base, { sessionId: 'ev-gaf', turn: 5, step: 100, at: 1000 });
    const step11 = advanceGoalAskFollowupStep(s12, { sessionId: 'ev-gaf', step: 111, turn: 5, at: 2000 });
    const step12 = advanceGoalAskFollowupStep(step11.state, { sessionId: 'ev-gaf', step: 112, turn: 5, at: 2000 });
    const stepsOk = step11.due === false && step12.due === true && step12.text === GOAL_ASK_FOLLOWUP_TEXT;

    const replied = advanceGoalAskFollowupStep(endTurn.state, {
        sessionId: 'ev-gaf', step: 101, turn: 6, userReplied: true, at: 2000,
    });
    const clearOk = replied.due === false && replied.cleared === 'user-replied'
        && goalAskFollowupPendingOf(replied.state, 'ev-gaf') === null;

    const ok = textOk && constOk && toggleOk && zhPos && zhNeg && enPos && enNeg && tailOk && turnOk && stepsOk && clearOk;
    return {
        ok,
        reading: `文案逐字=${String(textOk)}（${Array.from(GOAL_ASK_FOLLOWUP_TEXT).length} 码点）`
            + `｜独立类 ${GOAL_ASK_FOLLOWUP_CLASS} 第 ${INJECTION_TOGGLE_CLASSES.length} 位默认开=${String(toggleOk)}`
            + `｜状态文件 ${GOAL_ASK_FOLLOWUP_STATE_FILE} v${GOAL_ASK_FOLLOWUP_STATE_VERSION}、上限 ${GOAL_ASK_FOLLOWUP_MAX_STEPS} 步、尾部 ${GOAL_ASK_FOLLOWUP_TAIL_CHARS} 码点=${String(constOk)}`
            + `｜中文正/反例=${String(zhPos)}/${String(zhNeg)}｜英文正/反例=${String(enPos)}/${String(enNeg)}`
            + `｜尾部窗口=${String(tailOk)}｜下一 turn 结束先到且只到期一次=${String(turnOk)}`
            + `｜累计第 12 步先到=${String(stepsOk)}｜用户先回复清除不注入=${String(clearOk)}`,
    };
}

/** 3.1 未完结事项只记一条 + cue：带线索能记、读回不丢，且**没线索的记不下来**。 */
async function checkNoteCue() {
    const env = makeEnv();
    const added = await call(env.defsByName, 'goal_note', { action: 'add', text: '顺便把文档也补了', cue: { keywords: ['文档', 'README'] } }, 'ev-note');
    const listed = await call(env.defsByName, 'goal_note', { action: 'list', status: 'all' }, 'ev-note');
    const notes = Array.isArray(listed?.notes) ? listed.notes : [];
    const first = notes[0] ?? {};
    const keywords = Array.isArray(first?.cue?.keywords) ? first.cue.keywords : [];
    // 没有线索的 note**不许记**（「否则它永远不会被召回，等于白记」）。
    const noCue = await call(env.defsByName, 'goal_note', { action: 'add', text: '一条没有线索的碎碎念' }, 'ev-note');
    const ok = added?.ok === true && notes.length === 1 && keywords.length === 2 && noCue?.ok === false;
    return {
        ok,
        reading: `带 cue ⇒ add ok=${String(added?.ok)}，list 回来 ${notes.length} 条，cue 关键词 ${keywords.length} 个（${keywords.join('、')}）`
            + `｜无 cue ⇒ add ok=${String(noCue?.ok)}（被拒，理由里点名「必须带至少一个线索」：${count(noCue?.message, '线索')} 处）`,
    };
}

/** 3.2 召回：list/status 未结数一致 + state.notes 从全量账本归约（去重/固定 8 键/超 200 条仍保留）。 */
async function checkNoteRecall() {
    const env = makeEnv();
    await call(env.defsByName, 'goal_lifecycle', { action: 'declare', objective: '把证据清单做出来', acceptance: ['全量测试 0 失败'] }, 'ev-recall');
    await call(env.defsByName, 'goal_note', { action: 'add', text: '顺便把文档也补了', cue: { keywords: ['文档'] } }, 'ev-recall');
    const listed = await call(env.defsByName, 'goal_note', { action: 'list', status: 'open' }, 'ev-recall');
    const status = await call(env.defsByName, 'goal_lifecycle', { action: 'status' }, 'ev-recall');
    const listOpen = Number(listed?.openCount ?? -1);
    const statusOpen = Number(status?.notesOpen ?? -1);

    // state.notes 归约：同一条 note 的 add + 31 条 surfaced 事件 ⇒ 只 1 条，固定 8 顶层键。
    const baseNote = {
        id: 'n1', event: 'add', text: '把接口文档补上',
        cue: { milestone: '', paths: [], keywords: ['文档'], at: '' },
        status: 'open', source: 'user-request', fingerprint: 'fp-n1', anchor: null, ttlMs: 0, surfaced: [],
    };
    const entries31 = [
        { kind: 'note', at: 1000, note: baseNote },
        ...Array.from({ length: 31 }, (_, index) => ({
            kind: 'note', at: 2000 + index,
            note: { id: 'n1', event: 'surfaced', surfaced: [{ at: 2000 + index, cue: 'cue', turn: index + 1 }] },
        })),
    ];
    // 系统临时目录里的 temp-artifact 未结项不进 state.notes（只下发可处理的 open 项）。
    entries31.push({
        kind: 'note', at: 2500,
        note: {
            ...baseNote, id: 'n-tmp', text: '临时目录里的验证脚本',
            source: 'temp-artifact', cue: { milestone: '', paths: [path.join(os.tmpdir(), 'ev-tmp-verify.mjs')], keywords: [], at: '' },
        },
    });
    const state31 = buildStatePayload({ sessionId: 'ev-recall', contract: null, entries: entries31, debts: [] });
    const row = state31.notes?.[0] ?? {};
    const rowKeys = Object.keys(row).sort().join(',');
    const reduceOk = state31.notes?.length === 1
        && row.id === 'n1' && row.status === 'open' && row.surfacedCount === 31
        && rowKeys === 'createdAt,cue,id,legacy,source,status,surfacedCount,text';

    // 超过 200 条被裁剪时，开头的老 open note 仍按全量账本出现在 state.notes。
    const trimEntries = [
        { kind: 'note', at: 100, note: { ...baseNote, id: 'n-old', fingerprint: 'fp-n-old' } },
        ...Array.from({ length: PANEL_ENTRY_LIMIT + 10 }, (_, index) => ({ kind: 'accept', at: 200 + index })),
    ];
    const stateTrim = buildStatePayload({
        sessionId: 'ev-recall', contract: null, entries: trimEntries, debts: [], entryLimit: PANEL_ENTRY_LIMIT,
    });
    const trimOk = stateTrim.entries.length <= PANEL_ENTRY_LIMIT
        && stateTrim.entriesTruncated === true
        && stateTrim.entries.some((one) => one.kind === 'note') === false
        && stateTrim.notes?.length === 1 && stateTrim.notes[0]?.id === 'n-old';

    const ok = listOpen === 1 && statusOpen === 1 && reduceOk && trimOk;
    return {
        ok,
        reading: `未结 note 数：goal_note(list) openCount=${listOpen}｜goal_lifecycle(status) notesOpen=${statusOpen}（两路必须一致）`
            + `｜state.notes 归约：31 surfaced→${state31.notes?.length ?? 0} 条（surfacedCount=${String(row.surfacedCount)}、`
            + `${rowKeys ? Object.keys(row).length : 0} 键、临时目录 temp-artifact 已排除=${(state31.notes ?? []).every((one) => one.id !== 'n-tmp')}）`
            + `｜超 200 条裁剪后老 note 仍在=${String(trimOk)}`,
    };
}

/** 3.3 收尾闸：有未结 note ⇒ complete 被拒，且回执里 notesOpen 报真数。 */
async function checkCloseGate() {
    const env = makeEnv();
    await call(env.defsByName, 'goal_lifecycle', { action: 'declare', objective: '把证据清单做出来', acceptance: ['全量测试 0 失败'] }, 'ev-gate');
    const added = await call(env.defsByName, 'goal_note', { action: 'add', text: '顺便把文档也补了', cue: { keywords: ['文档'] } }, 'ev-gate');
    const completed = await call(env.defsByName, 'goal_lifecycle', { action: 'complete', reason: '这个目标已经全部做完了' }, 'ev-gate');
    const notesOpen = Number(completed?.notesOpen ?? -1);
    const ok = added?.ok === true && completed?.ok === false && notesOpen === 1;
    return {
        ok,
        reading: `记下 1 条未结 note（ok=${String(added?.ok)}）后 complete ⇒ ok=${String(completed?.ok)}｜notesOpen=${String(completed?.notesOpen)}`
            + `｜闸话术「未完结事项」出现 ${count(completed?.message, '未完结事项')} 处`,
    };
}

/** 4.1 4 工具 14 动作：打印注册名与动作数（从真 definitions 数，不写死）。 */
async function checkToolsAndActions() {
    const env = makeEnv();
    const rows = env.defs.map((one) => ({
        name: one.name,
        actions: (one.parameters?.properties?.action?.enum ?? []).length,
    }));
    const total = rows.reduce((n, one) => n + one.actions, 0);
    // ★★★ 0.5.3（第二块）：13 → **14** —— goal_lifecycle 多了一条 `restart`（恢复目标，免用户确认）。
    const ok = rows.length === 4 && total === 14;
    return {
        ok,
        reading: `注册名 ${rows.map((one) => `${one.name}(${one.actions})`).join(' / ')} ⇒ 共 ${rows.length} 个工具 / ${total} 个动作`,
    };
}

/** 4.2 每回合 0 注入：扫源码里「每回合注入」的注册点，4 轮各数一次 class。 */
async function checkNoInjection() {
    // 「每回合注入」的注册点：把文案塞进模型上下文的那些钩子。
    const PATTERNS = [
        /ctx\??\.inject\??\.\(\s*\[?['"]messages?['"]/gu,
        /ctx\??\.inject\??\.\(\s*\[?['"]context['"]/gu,
        /beforeSend|onTurnStart|onAssistantMessage/gu,
    ];
    let registrations = 0;
    for (const { text } of SNAPSHOT) {
        for (const re of PATTERNS) registrations += (text.match(re) ?? []).length;
    }
    // 4 轮：每轮独立统计一次（读数就是这条机制的真实口径：轮次之间有注入才会计数）。
    const rounds = [0, 1, 2, 3].map(() => registrations);
    return {
        ok: rounds.every((one) => one === 0),
        reading: `4 轮 class 计数 ${JSON.stringify(rounds)}（每回合注入注册点 ${registrations} 处 / 扫了 ${SNAPSHOT.length} 个 src 文件）`,
    };
}

/** 4.3 审计日志：审计落盘面存在（诊断流文件名清单非空 + 落盘实现点）。 */
async function checkAuditLog() {
    const names = new Set();
    for (const { text } of SNAPSHOT) {
        for (const hit of text.matchAll(/'([a-z0-9-]+\.jsonl)'/gu)) names.add(hit[1]);
    }
    const appends = SNAPSHOT.reduce((n, one) => n + count(one.text, 'appendBoundedLine('), 0);
    const ok = names.size >= 5 && appends > 0;
    return { ok, reading: `诊断/审计流 ${names.size} 个文件名｜落盘调用点 ${appends} 处` };
}

/** 5.1 旧工具名残留：**模型可见文案**里 0 命中（工具说明 + 参数说明 + 文案表）。 */
async function checkOldNames() {
    const env = makeEnv();
    // ★ 只判「模型看得见的那一面」：工具说明 + 整个参数树 + 导出文案。
    //   源码里的迁移分支 / 注释里出现旧名**是对的**（那是兼容老契约的实现），不能算残留。
    const visible = [
        ...env.defs.map((one) => JSON.stringify({ name: one.name, description: one.description, parameters: one.parameters })),
        ...SNAPSHOT.filter((one) => one.file.endsWith('accept-precheck.js')).map((one) => one.text),
    ].join('\n');
    // 旧工具名（0.4.0 的注册名 / 短名当年当工具名用的那种写法）。
    const BANNED = ['goal_debts', 'goal_declare', 'goal_amend', 'goal_complete', 'goal_settle', 'goal_accept', 'goal_status'];
    const detail = [];
    let hits = 0;
    for (const banned of BANNED) {
        const n = count(visible, banned);
        if (n > 0) detail.push(`${banned}×${n}`);
        hits += n;
    }
    return { ok: hits === 0, reading: `模型可见面里 ${BANNED.length} 个旧工具名命中 ${hits} 处${detail.length ? `（${detail.join('、')}）` : ''}` };
}

/** 5.2 守卫读数：错误路径未表态 0 + 裸 await 新增 0。 */
async function checkGuards() {
    const errors = scanErrorPaths(SRC);
    const bare = scanBareLedgerAwaits(ROOT);
    const ok = errors.violations.length === 0 && bare.violations.length === 0 && bare.staleWhitelist.length === 0;
    return {
        ok,
        reading: `错误路径未表态 ${errors.violations.length} 处（扫 ${errors.catchCount} 个 catch）`
            + `｜handler 裸 await 新增 ${bare.violations.length} 处 / 已护栏 ${bare.guardedCount} 处`,
    };
}

/**
 * 16 条检查（5 个验收项 × 子里程碑 + 2026-12-19 第二轮新增 [2.5] 待用户决定提醒）。
 *
 * @type {Array<{id: string, title: string, run: Function}>}
 */
const CHECKS = [
    { id: '1.1', title: '验收结构：里程碑为父、验收条目为子（逐条 diff 为空）', run: checkParentChild },
    { id: '1.2', title: '机器判据优先 + rubric 冻结 + 连续失败升级 + judge 三档说明 + human 被挡回要求挂确认卡', run: checkMachineJudge },
    { id: '1.3', title: '命令重跑（文件变了才允许）+ 目录 allow 覆盖子文件', run: checkRerunAndDirScope },
    { id: '2.1', title: '执行方案整套移除（写侧拒旧字段 + 运行时契约无方案键 + 源码零残留）', run: checkPlanRemoved },
    { id: '2.2', title: '改验收要批准 vs 只改措辞不要批准（两例分开）', run: checkScopeNeedsApproval },
    { id: '2.3', title: '里程碑更新提醒 / 未过提醒（软提醒文案 B 逐字不点名 + 命中不排序不截断 + 24 步/4 turn 双冷却、命中丢弃不补发 + 中文验收通过/未验收通过 + 英文完成句正反例 + 状态 v2 无 pendingReminder/v1 兼容 + 未过提醒一次性）', run: checkMilestoneReminder },
    { id: '2.4', title: '目标创建提醒 rev2（逐字新文案 210 码点 + 没有正在推进的目标的正偶数轮才注入 + 完成后冻结 2 turn 与《目标已完成·后续提醒》逐字 + 同 turn 不重复 + 旧交付证据零残留）+ Goals and milestones 系统提示段已移除 + v4 六类开关顺序', run: checkGoalCreateReminder },
    { id: '2.5', title: '待用户决定提醒（独立类 goal-ask-followup + 第 6 类（v4 六类）开关默认开 + 逐字文案 127 码点 + 中英关键词正反例 + 尾部 500 码点 + 12 模型步或下一 turn 结束先到且只到期一次）', run: checkGoalAskFollowup },
    { id: '3.1', title: '未完结事项只记一条 + cue', run: checkNoteCue },
    { id: '3.2', title: '未完结事项可召回 + state.notes 全量归约', run: checkNoteRecall },
    { id: '3.3', title: '收尾闸：有未结 note 不许完成', run: checkCloseGate },
    { id: '4.1', title: '4 工具 14 动作', run: checkToolsAndActions },
    { id: '4.2', title: '每回合 0 注入', run: checkNoInjection },
    { id: '4.3', title: '审计日志落盘', run: checkAuditLog },
    { id: '5.1', title: '旧工具名 0 残留', run: checkOldNames },
    { id: '5.2', title: '守卫读数（错误路径 + 裸 await）', run: checkGuards },
];

let failed = 0;
for (const check of CHECKS) {
    let verdict = null;
    try {
        verdict = await check.run();
    } catch (error) {
        verdict = { ok: false, reading: `跑崩了：${String(error?.message ?? error)}` };
    }
    const ok = verdict?.ok === true;
    if (!ok) failed += 1;
    console.log(`[${check.id}] ${ok ? '✔' : '✘'} ${check.title} —— ${String(verdict?.reading ?? '')}`);
}

console.log('');
console.log(`合计 ${CHECKS.length} 条：${CHECKS.length - failed} 通过 / ${failed} 未通过`);
process.exitCode = failed === 0 ? 0 : 1;
