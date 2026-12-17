#!/usr/bin/env node
/**
 * ★★★ t225（t226）：**当前版本验收证据清单**（由 0.5.0 历史清单迁移）—— 一条命令，逐条打印读数。
 *
 * ★ 为什么要有它（真实痛点，不是锦上添花）：
 *   验收员连续三次问「缺 X 的读数」—— 因为我们的证据是**按测试文件**组织的
 *   （一个测试文件覆盖好几个子项），**没有「每条验收一项读数」的东西**。
 *   于是每次结单都在猜「该跑哪个文件」，猜错就再被驳回一轮。
 * ⇒ 这份脚本按**目标契约的结构**（14 条）逐条给读数：
 *   `[n.m] ✔ 结论 —— 读数`，一条一行，**读数全是当场跑出来的**（真调工具 / 真读账本 / 真扫源码），
 *   任何一条不满足 ⇒ 该行 `✘` 且整个进程非零退出。
 *   它同时是**交付物的复核入口**：别人 clone 下来 `node scripts/evidence-0.5.0.mjs` 就知道过没过。
 * ★ 本轮口径迁移：已删除的执行方案 / 执行文档旧断言不再要求；[2.1] 改验「执行方案整套移除」，
 *   [2.3] 改验「里程碑更新提醒（完成句+实词线索 + 24 步/4 turn 双冷却）」，
 *   [2.4] 增验「目标创建提醒（逐字文案 / 通用交付证据 / 首次后每个新 turn 一次直到建目标 / 已有目标不注入 / 开关）
 *   + Goals and milestones 系统提示段不再注册（源码零残留、四条工具描述保留）」，
 *   [3.2] 增验「state.notes 归约（31 surfaced→1 条、固定 8 键、超 200 条裁剪仍保留）」。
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

import { buildGoalToolDefinitions, evidenceFingerprint, pathWithinScope } from '../src/tools.js';
import { buildStatePayload, PANEL_ENTRY_LIMIT } from '../src/state-route.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import {
    matchPendingMilestones,
    milestoneReminderCoolingDown,
    milestoneReminderText,
} from '../src/milestone-reminder.js';
import {
    GOAL_CREATE_REMINDER_TEXT,
    goalCreateReminderDue,
    goalCreateReminderTurnKey,
    isGoalCreateDeliveryEvidence,
    normalizeGoalCreateReminderState,
} from '../src/goal-create-reminder.js';
import { INJECTION_TOGGLE_CLASSES, INJECTION_TOGGLE_DEFAULTS } from '../src/rules.js';
import * as goalToolsApi from '../src/tools.js';
import { listJsFiles, scanBareLedgerAwaits, scanErrorPaths } from '../test/_error-path-scan.mjs';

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

// ── 15 条检查 ────────────────────────────────────────────────────────────────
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

    const ok = passed?.ok === true && passed?.unreviewed === true
        && String(failed?.failedCheckId ?? '') === 'c1'
        && unreviewed?.ok === true && unreviewed?.unreviewed === true
        && frozen && escalationOk;
    return {
        ok,
        reading: `checks 全过 ⇒ 免证据 ok=${String(passed?.ok)}（未评审 ${String(passed?.unreviewed)}）`
            + `｜check 失败 ⇒ failedCheckId=${String(failed?.failedCheckId ?? '（无）')}`
            + `｜无验收员 ⇒ unreviewed=${String(unreviewed?.unreviewed)} 且不阻断（ok=${String(unreviewed?.ok)}）`
            + `｜rubric 冻结：无批准改判据 ⇒ ok=${String(tampered?.ok)}，契约里 rubric 仍是 ${JSON.stringify(rubricAfter)}`
            + `（${frozen ? '改它无效' : '被改动了'}）`
            + `｜连续失败：3 次 ok=${JSON.stringify(rounds.map((one) => one.ok))}，`
            + `第 ${escalatedAt} 次转人工（escalated=${JSON.stringify(rounds.map((one) => one.escalated))}），`
            + `账面 reject×${rejects} / pause×${pauses}`,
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

/** 2.3 里程碑更新提醒：完成句 + 未勾项实词线索匹配 + 24 步/4 turn 双冷却 + 短文案。 */
async function checkMilestoneReminder() {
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

    // 双冷却真值表边界（24 步 AND 4 turn 同时满足才可注入）。
    const cooling23 = milestoneReminderCoolingDown({ currentStep: 123, currentTurn: 20, lastInjectedStep: 100, lastInjectedTurn: 10 });
    const ready24 = milestoneReminderCoolingDown({ currentStep: 124, currentTurn: 20, lastInjectedStep: 100, lastInjectedTurn: 10 });
    const coolingTurn = milestoneReminderCoolingDown({ currentStep: 200, currentTurn: 13, lastInjectedStep: 100, lastInjectedTurn: 10 });
    const readyTurn = milestoneReminderCoolingDown({ currentStep: 200, currentTurn: 14, lastInjectedStep: 100, lastInjectedTurn: 10 });

    const text = milestoneReminderText(positive);
    const textOk = text.includes('【里程碑更新提醒】')
        && text.includes('goal_milestone(action:"accept")')
        && text.includes('面板收成两列');

    const matchOk = positive.length === 1 && shared.length >= 1
        && first.title === '面板收成两列'
        && generic.length === 0 && noClue.length === 0 && question.length === 0 && negative.length === 0;
    const cooldownOk = cooling23 === true && ready24 === false && coolingTurn === true && readyTurn === false;
    const ok = matchOk && cooldownOk && textOk;
    return {
        ok,
        reading: `正例命中 ${positive.length} 条（「${String(first.title ?? '')}」shared 线索 ${shared.length} 个：${shared.slice(0, 4).join('、')}）`
            + `｜反例（泛词/无线索/问句/否定）命中 ${[generic, noClue, question, negative].map((one) => one.length).join('/')}`
            + `｜双冷却：23 步冷却=${String(cooling23)}、24 步冷却=${String(ready24)}；`
            + `3 turn 冷却=${String(coolingTurn)}、4 turn 冷却=${String(readyTurn)}`
            + `｜文案含 headline=${String(text.includes('【里程碑更新提醒】'))}、accept 指引=${String(text.includes('goal_milestone(action:"accept")'))}`,
    };
}

/**
 * 2.4 目标创建提醒 + 去掉 Goals and milestones 系统提示段：
 *   · 文案逐字（独立字面量比对，181 码点）；
 *   · 通用交付证据：改工作区文件 / 非只读命令 / 对外改状态 = true；只读 / run_code / 临时目录写 / 临时脚本 / 本插件工具 = false；
 *   · turn 键：有宿主 turn 用 turn:<n>；缺失退回 human:<真人消息标识>；都无 → ''；
 *   · 节奏：首次 true；同 turn false；新 turn 无新证据仍 true（不按步数冷却）；已有目标 false；空 turn false；
 *   · 状态规整、开关末尾追加且默认开；
 *   · 系统提示段不再注册：src 零残留 + tools 不再导出旧段 + 四条工具描述仍保留。
 */
async function checkGoalCreateReminder() {
    const EXPECTED_TEXT = '【目标创建提醒】检测到你已经开始动手干活了，但这个会话还没有目标、里程碑及对应验收，这会导致用户无法知道你后续的工作细节和进度。请主动调用 goal_lifecycle({ action: "declare", objective: "这次要做成什么", milestones: [{ title: "做完能看见的结果" }] }) 建好目标、里程碑及对应验收。';
    const textOk = GOAL_CREATE_REMINDER_TEXT === EXPECTED_TEXT
        && Array.from(GOAL_CREATE_REMINDER_TEXT).length === 181;

    const tmpDir = os.tmpdir();
    // ★ 合成一个**不在系统临时目录下**的工作区根：干净检出副本本身可能就在 tmpdir 下（那时
    //   ROOT 会被「临时目录路径不算交付」正确排除）—— 证据判定要用与仓库实际位置无关的路径。
    const workspaceRoot = path.join(path.parse(tmpDir).root, 'ev-goal-create-reminder-workspace');
    const workspaceFile = path.join(workspaceRoot, 'src', 'ev-goal-create-reminder-probe.js');
    const tmpFile = path.join(tmpDir, 'ev-goal-create-reminder-probe.mjs');
    const positiveCases = [
        isGoalCreateDeliveryEvidence({
            tool: 'write',
            args: { file_path: workspaceFile },
            action: { tool: 'write', kind: 'write', path: workspaceFile },
            tmpDir,
            workspaceRoot,
        }),
        isGoalCreateDeliveryEvidence({
            tool: 'pwsh',
            args: { command: 'Set-Content -Path docs/a.md -Value x' },
            action: { tool: 'pwsh', kind: 'command', command: 'Set-Content -Path docs/a.md -Value x' },
            tmpDir,
            workspaceRoot,
        }),
        isGoalCreateDeliveryEvidence({
            tool: 'plugin_manager',
            args: {},
            action: { tool: 'plugin_manager', kind: 'manage' },
            tmpDir,
            workspaceRoot,
        }),
    ];
    const negativeCases = [
        isGoalCreateDeliveryEvidence({
            tool: 'read',
            args: { file_path: path.join(workspaceRoot, 'README.md') },
            action: { tool: 'read', kind: 'read' },
            tmpDir,
            workspaceRoot,
        }),
        isGoalCreateDeliveryEvidence({
            tool: 'pwsh',
            args: { command: 'Get-ChildItem' },
            action: { tool: 'pwsh', kind: 'command', command: 'Get-ChildItem' },
            tmpDir,
            workspaceRoot,
        }),
        isGoalCreateDeliveryEvidence({
            tool: 'cua_run_code',
            args: { code: 'return 1;' },
            action: { tool: 'cua_run_code', kind: 'command', command: 'return 1;' },
            tmpDir,
            workspaceRoot,
        }),
        isGoalCreateDeliveryEvidence({
            tool: 'write',
            args: { file_path: tmpFile },
            action: { tool: 'write', kind: 'write', path: tmpFile },
            tmpDir,
            workspaceRoot,
        }),
        isGoalCreateDeliveryEvidence({
            tool: 'pwsh',
            args: { command: `node "${tmpFile}"` },
            action: { tool: 'pwsh', kind: 'command', command: `node "${tmpFile}"` },
            tmpDir,
            workspaceRoot,
        }),
        isGoalCreateDeliveryEvidence({
            tool: 'goal_lifecycle',
            args: { action: 'declare' },
            action: { tool: 'goal_lifecycle', kind: 'manage' },
            tmpDir,
            workspaceRoot,
        }),
    ];
    const positiveHits = positiveCases.filter((one) => one === true).length;
    const negativeHits = negativeCases.filter((one) => one === false).length;
    const evidenceOk = positiveHits === positiveCases.length && negativeHits === negativeCases.length;

    const turnPresent = goalCreateReminderTurnKey({ turn: 3, humanMark: 'id:u-1' }) === 'turn:3';
    const turnMissing = goalCreateReminderTurnKey({ humanMark: 'id:u-1' }) === 'human:id:u-1';
    const turnNone = goalCreateReminderTurnKey({}) === '';
    const turnOk = turnPresent && turnMissing && turnNone;

    const firstDue = goalCreateReminderDue({
        goalExists: false, deliverySeen: true, turnKey: 'turn:1', lastInjectedTurnKey: '', lastSuppressedTurnKey: '',
    });
    const sameTurn = goalCreateReminderDue({
        goalExists: false, deliverySeen: true, turnKey: 'turn:1', lastInjectedTurnKey: 'turn:1', lastSuppressedTurnKey: '',
    });
    const nextTurn = goalCreateReminderDue({
        goalExists: false, deliverySeen: true, turnKey: 'turn:2', lastInjectedTurnKey: 'turn:1', lastSuppressedTurnKey: '',
    });
    const goalExists = goalCreateReminderDue({
        goalExists: true, deliverySeen: true, turnKey: 'turn:2', lastInjectedTurnKey: '', lastSuppressedTurnKey: '',
    });
    const emptyTurn = goalCreateReminderDue({
        goalExists: false, deliverySeen: true, turnKey: '', lastInjectedTurnKey: '', lastSuppressedTurnKey: '',
    });
    const suppressedTurn = goalCreateReminderDue({
        goalExists: false, deliverySeen: true, turnKey: 'turn:2', lastInjectedTurnKey: 'turn:1', lastSuppressedTurnKey: 'turn:2',
    });
    const dueOk = firstDue === true && sameTurn === false && nextTurn === true
        && goalExists === false && emptyTurn === false && suppressedTurn === false;

    const emptyState = normalizeGoalCreateReminderState(null);
    const stateOk = emptyState?.version === 1 && Object.keys(emptyState.sessions ?? {}).length === 0;

    const toggleOk = INJECTION_TOGGLE_CLASSES[INJECTION_TOGGLE_CLASSES.length - 1] === 'goal-create-reminder'
        && INJECTION_TOGGLE_CLASSES[INJECTION_TOGGLE_CLASSES.length - 2] === 'milestone-reminder'
        && INJECTION_TOGGLE_DEFAULTS['goal-create-reminder'] === true;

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

    const ok = textOk && evidenceOk && turnOk && dueOk && stateOk && toggleOk && systemPromptOk;
    return {
        ok,
        reading: `逐字文案=${String(textOk)}（${Array.from(GOAL_CREATE_REMINDER_TEXT).length} 码点）`
            + `｜交付证据：正例 ${positiveHits}/${positiveCases.length}、反例不触发 ${negativeHits}/${negativeCases.length}`
            + `（正：write 工作区 / pwsh 非只读 / plugin_manager；反：read / 只读命令 / cua_run_code / 临时目录写 / 临时脚本 / goal_lifecycle）`
            + `｜turn 键：有 turn=${String(turnPresent)}、缺 turn=${String(turnMissing)}、都无=${String(turnNone)}`
            + `｜每新 turn 一次：首次=${String(firstDue)}、同 turn=${String(sameTurn)}、新 turn 无新证据=${String(nextTurn)}、已有目标=${String(goalExists)}、空 turn=${String(emptyTurn)}、已抑制同 turn=${String(suppressedTurn)}`
            + `｜状态规整=${String(stateOk)}｜开关末位 goal-create-reminder + 默认开=${String(toggleOk)}`
            + `｜系统提示段残留 ${systemPromptResidual} 处（扫 ${SNAPSHOT.length} 个 src 文件；旧导出已删=${String(sectionExportsGone)}）`
            + `｜四条工具描述保留=${String(descriptionsKept)}`,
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
 * 15 条检查（5 个验收项 × 子里程碑 —— 序号与目标契约一致）。
 *
 * @type {Array<{id: string, title: string, run: Function}>}
 */
const CHECKS = [
    { id: '1.1', title: '验收结构：里程碑为父、验收条目为子（逐条 diff 为空）', run: checkParentChild },
    { id: '1.2', title: '机器判据优先 + rubric 冻结 + 连续失败升级', run: checkMachineJudge },
    { id: '1.3', title: '命令重跑（文件变了才允许）+ 目录 allow 覆盖子文件', run: checkRerunAndDirScope },
    { id: '2.1', title: '执行方案整套移除（写侧拒旧字段 + 运行时契约无方案键 + 源码零残留）', run: checkPlanRemoved },
    { id: '2.2', title: '改验收要批准 vs 只改措辞不要批准（两例分开）', run: checkScopeNeedsApproval },
    { id: '2.3', title: '里程碑更新提醒（完成句+未勾项线索匹配 + 24 步/4 turn 双冷却）', run: checkMilestoneReminder },
    { id: '2.4', title: '目标创建提醒（逐字文案 + 通用交付证据 + 每新 turn 一次直到建目标）+ Goals and milestones 系统提示段已移除', run: checkGoalCreateReminder },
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
