/**
 * ★★★ 0.5.3（第二块）：**完成要用户确认 / 恢复免确认**的判别力用例。
 *
 * ★ 用户原话（2026-12-15）：
 *   「所有目标的完成和变更都需要用户来确认，但目标的恢复不需要用户确认」
 *   「完成是不是需要有用户的确认才可以呢？否则的话就先暂停？」
 *   「这个闸问题很大呀」（恢复被当「改范围」拦住了 ⇒ 用户自己都动不了）
 *
 * ★ 这份文件钉住**五条可观察的行为**（每条都**改回去就红**）：
 *   ① 恢复（goal_lifecycle action="restart"）**不需要任何用户确认**：
 *      没有批准卡、没有问句卡也能把已完成的目标改回「进行中」；
 *      **已打勾的里程碑/验收条目一条不丢**；账本里留一条 restart 痕迹（谁、何时）；原生目标同步恢复。
 *   ② 模型调 complete **只是「申请完成」**：用户未确认前目标状态**不是 complete**、
 *      账本里**没有完成记录**、原生目标**没被结掉**；而且「等你确认完成」期间
 *      **自动续跑暂停**（读侧 waitingHumanOf 说 waiting:true —— 空转哨兵据此停原生目标）。
 *   ③ 用户确认之后**再调一次** complete ⇒ 才真的完成（状态 complete + 完成记录 + 原生目标收尾）。
 *   ④ 用户说「还没完」⇒ 目标**继续进行中**（没有完成记录），而且**自动续跑恢复**（waiting:false）。
 *   ⑤ **改范围仍然要用户确认**（0.5.3 不放宽那道闸）；**新增里程碑仍然免批准**。
 *
 * ★ 为什么要有这份文件：0.5.2 的 complete 是「模型一调就完成」。
 *   0.5.3 把它改成两段式 ⇒ 这五条行为**必须**有人钉住，
 *   否则下一个改回去（把 complete 改回直接完成 / 把 restart 改回走批准闸）没人拦。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    buildGoalToolDefinitions,
    COMPLETION_CONFIRM_CARD_TEXT,
    COMPLETION_CONFIRM_OPTION_APPROVE,
    COMPLETION_CONFIRM_OPTION_REJECT,
    COMPLETION_APPROVE_EXAMPLES,
    COMPLETION_STRICT_APPROVE_MARKERS,
} from '../src/tools.js';
import { createLedger, memoryLedgerPort, waitingHumanOf, completionRequestOf } from '../src/ledger.js';
import {
    completionReplyVerdict,
    createConfirmCompletionChannel,
    isCompletionConfirmQuestion,
    normalizeCompletionCardAnswer,
} from '../src/index.js';
import { completionPendingHintOf, COMPLETION_PENDING_HINT } from '../src/client.js';
import { completionConfirmationVerdict } from '../src/rules.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/goal-confirm-gate.test.mjs' });

const SILENT = { info() {}, warn() {}, debug() {}, error() {} };

// ── 完成确认词表的双语补齐（rules.js 纯函数；不依赖上面的宿主环境）────────────

test('★ 双语完成确认：英文 approve / reject，否定优先（not done 不被 done 抢先），词边界不误伤', () => {
    for (const yes of [
        'done', 'Done!', 'completed', 'finished', 'finish it', 'ship it', 'go ahead',
        'approved', 'Approved.', 'looks good', 'Looks good to me', 'all good', 'sounds good',
        'lgtm', 'confirmed', "it's done", 'we are done', 'good to go', 'all done',
    ]) {
        assert.equal(completionConfirmationVerdict(yes), 'approve', `★ 英文肯定应判 approve：${yes}`);
    }
    for (const no of [
        'not yet', 'not done', 'not done yet', 'wait', 'Wait a moment', 'hold on', 'hold up',
        'keep going', 'keep working', 'continue', 'still broken', 'still not fixed',
        'no', 'nope', 'never', 'not finished', 'unfinished', 'pending', 'redo',
        "it isn't done", "don't finish it", "hasn't passed", 'no, not done', 'pending review',
        'needs work', 'more to do', 'it is still failing',
    ]) {
        assert.equal(completionConfirmationVerdict(no), 'reject', `★ 英文否定应判 reject：${no}`);
    }
    assert.equal(completionConfirmationVerdict('not done'), 'reject', '★★ 否定优先：not done 不能被 done 抢先判成 approve');
    assert.equal(completionConfirmationVerdict('NOT DONE'), 'reject', '★ 大小写不敏感');
    // 词边界：undone / uncompleted / preapproved 不许被 done / completed / approved 命中。
    assert.equal(completionConfirmationVerdict('undone'), '', '★ undone 不命中 done');
    assert.equal(completionConfirmationVerdict('uncompleted'), '', '★ uncompleted 不命中 completed');
    assert.equal(completionConfirmationVerdict('preapproved'), '', '★ preapproved 不命中 approved');
    // 中文既有词与顺序保持不变。
    assert.equal(completionConfirmationVerdict('完成了'), 'approve');
    assert.equal(completionConfirmationVerdict('可以收尾'), 'approve');
    assert.equal(completionConfirmationVerdict('还没完'), 'reject');
    assert.equal(completionConfirmationVerdict('还有活没干完'), 'reject');
    assert.equal(completionConfirmationVerdict('不是，完成了'), 'reject', '★ 否定优先同样适用于中文');
    assert.equal(completionConfirmationVerdict(''), '');
    assert.equal(completionConfirmationVerdict(null), '');
});

test('★ 英文良性 / 无否定含义短语不误判 reject；真实否定仍优先 reject', () => {
    for (const benign of [
        'no problem', 'No problem!', 'not bad', 'Not bad at all', 'still fine', 'Still fine.',
        'nothing wrong', 'Nothing wrong with it', 'no worries', 'not a problem', "isn't bad", 'no issues',
    ]) {
        assert.notEqual(completionConfirmationVerdict(benign), 'reject', `★ 良性句不得判 reject：${benign}`);
    }
    assert.equal(completionConfirmationVerdict('no problem, go ahead'), 'approve', '★ 中和 no problem 后 go ahead 仍生效');
    assert.equal(completionConfirmationVerdict('No problem at all — go ahead.'), 'approve');
    assert.equal(completionConfirmationVerdict('nothing wrong, looks good'), 'approve');
    assert.equal(completionConfirmationVerdict('not bad, ship it'), 'approve');
    assert.equal(completionConfirmationVerdict('still fine, done'), 'approve');

    for (const no of [
        'not done', 'still not done', 'still broken', 'no', 'there is a problem', 'not finished',
        'no problem, not done', 'not bad, not done', 'no issues, still broken', "it isn't done",
    ]) {
        assert.equal(completionConfirmationVerdict(no), 'reject', `★★ 真实否定仍须 reject：${no}`);
    }
    // 中文旧断言保持。
    assert.equal(completionConfirmationVerdict('完成了'), 'approve');
    assert.equal(completionConfirmationVerdict('还没完'), 'reject');
    assert.equal(completionConfirmationVerdict('不是，完成了'), 'reject');
});

/**
 * 造一套「真工具 + 真账本 + 假原生目标服务」。
 *
 * @param {{confirm?: 'none'|'pending'|'confirmed'|'declined'|Function}} opts
 *   `confirm` —— 宿主那条「完成确认」通道的回话：
 *   · 'none'     —— **不接**这条通道（老接线 ⇒ 走 0.5.2 的兜底口径）；
 *   · 'pending'  —— 还没有人答复；
 *   · 'confirmed'—— 用户点头了；
 *   · 'declined' —— 用户说「还没完」；
 *   · 函数        —— **每次调用都能换回话**（用来演「先 pending 后 declined / 后 confirmed」那种序列）。
 * @returns {{defs: any[], ledger: any, native: any, confirmCalls: any[]}}
 */
function makeEnv(opts = {}) {
    const { confirm = 'none', now: nowFn = null } = opts;
    const ledger = createLedger(memoryLedgerPort());
    const confirmCalls = [];
    // ★ 假原生目标服务：只记「真的做了什么」（create / complete …）。
    const nativeCalls = [];
    let nativePhase = '';
    const nativeSync = {
        enabled: true,
        resolveEnabled: () => ({ enabled: true, source: 'default' }),
        describeSource: () => 'root',
        sync: async ({ objective }) => {
            nativeCalls.push({ op: 'sync', objective: String(objective ?? '') });
            nativePhase = 'active';
            return { status: 'created', phase: 'active' };
        },
        readState: async () => (nativePhase === '' ? null : { phase: nativePhase, objective: '', id: 'g1', revision: 1 }),
        complete: async () => {
            nativeCalls.push({ op: 'complete' });
            nativePhase = 'complete';
            return { status: 'completed', phase: 'complete' };
        },
    };
    const presetVerdict = {
        // ★ at = 「用户在申请之后说的」⇒ 用**晚于申请**的时刻（+1 分钟）——
        //   工具层那道「答复必须发生在申请之后」的闸才判得过（同毫秒会误判成「之前」）。
        confirmed: () => ({ confirmed: true, rejected: false, at: Date.now() + 60_000, quote: '完成了', question: '要收尾吗？' }),
        declined: () => ({ confirmed: false, rejected: true, at: Date.now() + 60_000, quote: '还没完', question: '要收尾吗？' }),
        pending: () => ({ confirmed: false, rejected: false, at: 0, quote: '', question: '' }),
    };
    const defs = buildGoalToolDefinitions({
        ledger,
        logger: SILENT,
        ...(typeof nowFn === 'function' ? { now: nowFn } : {}),
        nativeSync,
        // ★ 宿主记录的「降级许可」通道：**它跟完成确认是两条路**（本文件要证明改范围仍要它）。
        downgradeApproved: async () => false,
        userSpokeAtLookup: () => 0,
        // ★★★ 0.5.3：**「完成确认」通道**（index.js 在真机上接的就是这一条）。
        ...(confirm === 'none' ? {} : {
            confirmCompletion: async (request) => {
                confirmCalls.push(request);
                if (typeof confirm === 'function') return confirm(request, confirmCalls.length);
                return presetVerdict[confirm]();
            },
        }),
    });
    return {
        defs,
        ledger,
        native: nativeCalls,
        confirmCalls,
        lifecycle: defs.find((one) => one.name === 'goal_lifecycle'),
        milestone: defs.find((one) => one.name === 'goal_milestone'),
    };
}

/** 造一个会话执行上下文。 */
const execOf = (id) => ({ agent: { session: { id } }, callId: `call-${id}` });

/**
 * 走完「声明 + 勾完一条验收」——收尾/恢复两条路的前置。
 *
 * @param {any} env makeEnv 的产出。
 * @param {string} sessionId 会话 id。
 */
async function declareAndAccept(env, sessionId) {
    const exec = execOf(sessionId);
    await env.lifecycle.execute({
        action: 'declare',
        objective: '把导出功能做完',
        milestones: [{ id: 'm1', title: '里程碑一', acceptance: [{ id: 'a1', claim: '第一条验收条目' }] }],
    }, exec);
    await env.milestone.execute({
        action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', evidence: 'node --version',
    }, exec);
    return exec;
}

// ★★★ t32（高-1）：确认通道没接上时 complete 只申请完成（先挂着等你）——要造「已真正完成」的前置，
//   必须给一条会点头的通道，并走「先申请 → 用户确认后再调一次」两步。
const CONFIRM_YES = (request, n) => (n === 1
    ? { confirmed: false, rejected: false, at: 0, quote: '', question: '' }
    : { confirmed: true, rejected: false, at: Date.now() + 60_000, quote: '确认收尾', question: '要不要现在收尾？' });
const CONFIRM_NEVER = () => ({ confirmed: false, rejected: false, at: 0, quote: '', question: '' });

/** 账本里某一种 kind 的条数。 */
async function countKind(ledger, sessionId, kind) {
    const entries = await ledger.history(sessionId);
    return entries.filter((one) => String(one?.kind ?? '') === kind).length;
}

// ═══════════════════════════════════════════════════════════════════════════
// ① 恢复：**不需要任何用户确认**，且**已打勾的一条都不丢**
// ═══════════════════════════════════════════════════════════════════════════

test('★ 0.5.3 ①：恢复一个已完成的目标 —— 不需要批准卡、不需要问句卡，状态回到「进行中」', async () => {
    const env = makeEnv({ confirm: CONFIRM_YES });
    const sessionId = 's-restart-basic';
    const exec = await declareAndAccept(env, sessionId);
    // 先收尾：申请完成 → 用户确认后再调一次（t32 起没有确认就不再直接结案）。
    await env.lifecycle.execute({ action: 'complete', reason: '收尾：验收条目都判完了' }, exec);
    const closed = await env.lifecycle.execute({ action: 'complete', reason: '收尾：验收条目都判完了' }, exec);
    assert.equal(closed.ok, true, '前置：先收尾');
    assert.equal((await env.ledger.state(sessionId)).state, 'complete', '前置：目标是「已完成」');

    // ★★ 恢复：**不接任何批准通道**（downgradeApproved 返回 false，也没有问句卡）。
    const restarted = await env.lifecycle.execute({ action: 'restart', reason: '还有活没干完，重新开工' }, exec);
    assert.equal(restarted.ok, true, `★ 恢复不许要用户确认（实际：${restarted.message}）`);
    assert.equal(restarted.status, 'ok', '★ 恢复是成功路');
    assert.equal(restarted.restarted, true, '★ 回执要报出「这次是恢复」');
    assert.equal(restarted.state, 'active', '★ 恢复后状态是「进行中」');
    assert.equal((await env.ledger.state(sessionId)).state, 'active', '★★ 账本归约出来的状态也是「进行中」');
});

test('★ 0.5.3 ①：恢复**一条已打勾的都不丢**（账本是只追加的，恢复不改任何勾选）', async () => {
    const env = makeEnv({ confirm: CONFIRM_YES });
    const sessionId = 's-restart-keeps';
    const exec = await declareAndAccept(env, sessionId);
    const before = await env.lifecycle.execute({ action: 'status' }, exec);
    assert.equal(before.doneCount, 1, '前置：那条验收已经打勾了');

    await env.lifecycle.execute({ action: 'complete', reason: '收尾：验收条目都判完了' }, exec);
    await env.lifecycle.execute({ action: 'complete', reason: '收尾：验收条目都判完了' }, exec);
    await env.lifecycle.execute({ action: 'restart', reason: '还有活没干完，重新开工' }, exec);

    const after = await env.lifecycle.execute({ action: 'status' }, exec);
    assert.equal(after.doneCount, 1, '★★ 恢复之后那条勾选还在（一条都不许丢）');
    assert.equal(after.totalCount, before.totalCount, '★ 清单条数没变');
    // ★ 勾选记录本身**一条都没动**（账本只追加）。
    assert.equal(
        await countKind(env.ledger, sessionId, 'accept'),
        1,
        '★★ 恢复不许写新的 accept（也不许删旧的）—— 勾选原样留着',
    );
});

test('★ 0.5.3 ①：恢复**留痕**（谁在何时恢复）＋ **原生目标同步恢复**', async () => {
    const env = makeEnv({ confirm: CONFIRM_YES });
    const sessionId = 's-restart-trace';
    const exec = await declareAndAccept(env, sessionId);
    await env.lifecycle.execute({ action: 'complete', reason: '收尾：验收条目都判完了' }, exec);
    await env.lifecycle.execute({ action: 'complete', reason: '收尾：验收条目都判完了' }, exec);
    env.native.length = 0;

    await env.lifecycle.execute({ action: 'restart', reason: '还有活没干完，重新开工' }, exec);

    const entries = await env.ledger.history(sessionId);
    const trace = entries.filter((one) => String(one?.kind ?? '') === 'restart');
    assert.equal(trace.length, 1, '★★ 账本里要有一条 restart 留痕');
    assert.equal(trace[0].by, 'root', '★ 留痕要记「谁」恢复的');
    assert.ok(Number(trace[0].at) > 0, '★ 留痕要记「何时」恢复的');
    assert.match(String(trace[0].reason ?? ''), /还有活没干完/u, '★ 留痕要写清为什么恢复');
    // ★ 原生目标同步：恢复 ⇒ 原生目标也要重新激活（否则自动续跑不会回来）。
    assert.ok(
        env.native.some((one) => one.op === 'sync'),
        '★★ 恢复必须同步原生目标（自动续跑要回来）',
    );
    assert.ok(
        !env.native.some((one) => one.op === 'complete'),
        '★ 恢复**不是**收尾（不许把原生目标结掉）',
    );
});

// ═══════════════════════════════════════════════════════════════════════════
// ② 模型调 complete ⇒ 只是「申请完成」（未确认前不是 complete、自动续跑暂停）
// ═══════════════════════════════════════════════════════════════════════════

test('★ 0.5.3 ②：用户还没确认 ⇒ complete 只是「申请完成」：状态不是 complete、账本没有完成记录', async () => {
    const env = makeEnv({ confirm: 'pending' });
    const sessionId = 's-complete-pending';
    const exec = await declareAndAccept(env, sessionId);
    env.native.length = 0;

    const result = await env.lifecycle.execute({ action: 'complete', reason: '收尾：验收条目都判完了' }, exec);

    assert.equal(result.ok, true, `★ 申请完成这一步本身不算失败（实际：${result.message}）`);
    assert.equal(result.status, 'pending_confirmation', '★★ 只算「申请完成」，不是完成');
    assert.equal(result.awaitingConfirmation, true, '★ 回执要标出「在等你确认」');
    assert.equal(result.state, 'active', '★★ 目标状态仍是「进行中」');
    assert.equal((await env.ledger.state(sessionId)).state, 'active', '★★ 账本归约出来的状态也是「进行中」');
    assert.equal(
        await countKind(env.ledger, sessionId, 'complete'),
        0,
        '★★ 用户还没确认 ⇒ 账本里**不许有完成记录**',
    );
    assert.equal(
        await countKind(env.ledger, sessionId, 'complete-requested'),
        1,
        '★ 要有一条「申请完成」的留痕',
    );
    // ★ 原生目标**不许**被结掉（否则「没确认就完成」＝失败当成功）。
    assert.ok(
        !env.native.some((one) => one.op === 'complete'),
        '★★ 用户还没确认 ⇒ 原生目标不许被结掉',
    );
});

test('★ 0.5.3 ②：等确认期间**自动续跑暂停**（账本标记说 waiting:true —— 空转哨兵据此停原生目标）', async () => {
    const env = makeEnv({ confirm: 'pending' });
    const sessionId = 's-complete-pause';
    const exec = await declareAndAccept(env, sessionId);
    await env.lifecycle.execute({ action: 'complete', reason: '收尾：验收条目都判完了' }, exec);

    const waiting = waitingHumanOf(await env.ledger.history(sessionId));
    assert.equal(waiting.waiting, true, '★★ 「等你确认完成」期间必须判成「还在等你」⇒ 自动续跑暂停');
    assert.ok(String(waiting.reason ?? '').length > 0, '★ 要说得清在等什么');
});

// ═══════════════════════════════════════════════════════════════════════════
// ③ 用户确认之后 ⇒ 才真的完成
// ═══════════════════════════════════════════════════════════════════════════

test('★ 0.5.3 ③：用户确认之后**再调一次** complete ⇒ 才真的完成（状态 + 完成记录 + 原生目标收尾）', async () => {
    // ★★★ 0.5.3 第二轮修复 ①：**approve 必须与「这一次申请」绑定** ——
    //   所以「确认」这件事**只能发生在第二次调用**（第一次调用先挂出申请）。
    const env = makeEnv({
        // ★ 第一遍还没人答复；第二遍用户点头了。
        confirm: (request, n) => (n === 1
            ? { confirmed: false, rejected: false, at: 0, quote: '', question: '' }
            : { confirmed: true, rejected: false, at: Date.now() + 60_000, quote: '完成了', question: '要收尾吗？' }),
    });
    const sessionId = 's-complete-confirmed';
    const exec = await declareAndAccept(env, sessionId);
    env.native.length = 0;

    // 第一次：只是**申请完成**（还没有申请 ⇒ 不许直接完成）。
    const first = await env.lifecycle.execute({ action: 'complete', reason: '收尾：验收条目都判完了' }, exec);
    assert.equal(first.status, 'pending_confirmation', '★★ 第一次只是「申请完成」');
    // 第二次：用户点头了 ⇒ 才真的完成。
    const result = await env.lifecycle.execute({ action: 'complete', reason: '收尾：验收条目都判完了' }, exec);

    assert.equal(result.ok, true, `★ 确认之后这次 complete 必须成功（实际：${result.message}）`);
    assert.equal(result.status, 'ok', '★★ 确认之后才是完成（不是 pending_confirmation）');
    assert.equal(result.state, 'complete', '★★ 状态是「已完成」');
    assert.equal(result.confirmed, true, '★ 回执要标出「这次有人点头了」');
    assert.equal((await env.ledger.state(sessionId)).state, 'complete', '★★ 账本归约出来的状态也是「已完成」');
    assert.equal(
        await countKind(env.ledger, sessionId, 'complete'),
        1,
        '★★ 确认之后要有完成记录',
    );
    assert.ok(
        env.native.some((one) => one.op === 'complete'),
        '★★ 确认之后原生目标要一并结掉',
    );
    // ★ 批准凭据：谁点的头、什么时候点的 —— 事后查得到。
    const entries = await env.ledger.history(sessionId);
    const done = entries.find((one) => String(one?.kind ?? '') === 'complete');
    assert.equal(done.approvedBy, 'user-approved', '★★ 完成记录里要有「用户点头」的凭据');
    assert.ok(Number(done?.userApproved?.at) > 0, '★ 凭据里要有点头的时刻');
});

test('★ 0.5.3 第二轮 ①：第一次调用没有待确认申请 ⇒ 即使用户原话含肯定词也只能 pending', async () => {
    // ★ 这条钉的是「approve 必须与**这一次申请**绑定」：第一次调用时账本里**还没有**申请 ⇒
    //   哪怕宿主报「用户说了『完成了』」，这次也**只能**是「申请完成」。
    const env = makeEnv({
        confirm: () => ({ confirmed: true, rejected: false, at: Date.now() + 60_000, quote: '完成了', question: '要收尾吗？' }),
    });
    const sessionId = 's-complete-first-call';
    const exec = await declareAndAccept(env, sessionId);

    const result = await env.lifecycle.execute({ action: 'complete', reason: '收尾：验收条目都判完了' }, exec);

    assert.equal(result.status, 'pending_confirmation', '★★ 第一次调用没有申请 ⇒ 不许直接完成（仍是 pending_confirmation）');
    assert.equal(result.awaitingConfirmation, true, '★ 回执要标出「在等你确认」');
    assert.equal((await env.ledger.state(sessionId)).state, 'active', '★★ 目标仍是「进行中」');
    assert.equal(
        await countKind(env.ledger, sessionId, 'complete'),
        0,
        '★★ 账本里不许有完成记录',
    );
    // ★ 这一次**确实**留下了申请 ⇒ 模型接下来该去挂那张问句卡。
    assert.equal(
        await countKind(env.ledger, sessionId, 'complete-requested'),
        1,
        '★ 要有一条「申请完成」的留痕（模型据此去挂问句卡）',
    );
});

test('★ 0.5.3 第二轮 ②：答复必须发生在**这次申请之后**（申请之前说的话不算数）', async () => {
    // ★ 这条钉的是「绑定」的第二半：哪怕账本里**有**一条 pending 申请，
    //   用户那句话若发生在**申请之前**（= 上一轮的话），也不算数。
    const env = makeEnv({
        // ★ 答复时刻 = 1（很早）⇒ 早于申请写入的时刻。
        confirm: (request, n) => (n === 1
            ? { confirmed: false, rejected: false, at: 0, quote: '', question: '' }
            : { confirmed: true, rejected: false, at: 1, quote: '完成了', question: '要收尾吗？' }),
    });
    const sessionId = 's-complete-before-request';
    const exec = await declareAndAccept(env, sessionId);

    const first = await env.lifecycle.execute({ action: 'complete', reason: '收尾：验收条目都判完了' }, exec);
    assert.equal(first.status, 'pending_confirmation', '★★ 第一次是「申请完成」');

    // 第二次：宿主报「用户说了『完成了』」，但**这句话发生在申请之前** ⇒ 不算数。
    const second = await env.lifecycle.execute({ action: 'complete', reason: '收尾：验收条目都判完了' }, exec);
    assert.equal(second.status, 'pending_confirmation', '★★ 答复在申请之前 ⇒ 不许直接完成');
    assert.equal((await env.ledger.state(sessionId)).state, 'active', '★★ 目标仍是「进行中」');
    assert.equal(
        await countKind(env.ledger, sessionId, 'complete'),
        0,
        '★★ 账本里不许有完成记录',
    );
});

test('★ 0.5.3 第二轮 ③：肯定判定不许只看裸子串（疑问句 / 埋在句中的肯定词都不算点头）', () => {
    // ★ 疑问句：「完成了？」是**问**，不是同意。
    assert.equal(completionReplyVerdict('完成了？'), '', '★ 疑问句不算点头');
    assert.equal(completionReplyVerdict('可以收尾了吗?'), '', '★ 疑问句不算点头');
    // ★ 埋在句中的肯定词：「上一个任务完成了，这个先放着」不是对**这个**目标的点头。
    assert.equal(completionReplyVerdict('上一个任务完成了，这个先放着'), '', '★ 肯定词埋在句中不算点头');
    assert.equal(completionReplyVerdict('我看到你说完成了，但我先看看测试'), '', '★ 肯定词埋在句中不算点头');
    // ★ 否定词优先：「还没完」永远压过肯定词。
    assert.equal(completionReplyVerdict('还没完'), 'reject', '★ 否定词优先');
    assert.equal(completionReplyVerdict('完成了，但还有活没干完'), 'reject', '★ 否定词优先');
    // ★ 明确措辞开头 ⇒ 算点头。
    assert.equal(completionReplyVerdict('完成了'), 'approve', '★ 明确措辞开头算点头');
    assert.equal(completionReplyVerdict('确认收尾'), 'approve', '★ 明确措辞开头算点头');
    assert.equal(completionReplyVerdict('可以收尾了'), 'approve', '★ 明确措辞开头算点头');
});

// ═══════════════════════════════════════════════════════════════════════════
// ④ 用户说「还没完」⇒ 继续进行中（自动续跑恢复）
// ═══════════════════════════════════════════════════════════════════════════

test('★ 0.5.3 ④：用户说还没完 ⇒ 目标继续进行中（没有完成记录），且自动续跑恢复', async () => {
    // ★ 第五轮（R4-F3）起：reject 也绑定「这一次申请」—— 先有申请（pending），用户**之后**说「还没完」才算 declined。
    //   受控时钟：now() 每次 +1000；用户的答复时刻夹在两次调用之间（真机的顺序就是这样）。
    let clock = 30_000;
    let answerAt = 0;
    const env = makeEnv({
        now: () => (clock += 1000),
        confirm: (request, n) => (n === 1
            ? { confirmed: false, rejected: false, at: 0, quote: '', question: '' }
            : { confirmed: false, rejected: true, at: answerAt, quote: '还没完', question: '要收尾吗？' }),
    });
    const sessionId = 's-complete-declined';
    const exec = await declareAndAccept(env, sessionId);

    const first = await env.lifecycle.execute({ action: 'complete', reason: '收尾：验收条目都判完了' }, exec);
    assert.equal(first.status, 'pending_confirmation', '★ 第一步：申请完成（还没有人答复）');

    // 用户在申请之后说「还没完」。
    answerAt = clock + 500;
    const result = await env.lifecycle.execute({ action: 'complete', reason: '收尾：验收条目都判完了' }, exec);

    assert.equal(result.ok, true, `★ 用户说还没完不是「调用失败」（实际：${result.message}）`);
    assert.equal(result.status, 'completion_declined', '★★ 这一格是「用户说还没完」');
    assert.equal(result.state, 'active', '★★ 目标继续「进行中」');
    assert.equal((await env.ledger.state(sessionId)).state, 'active', '★★ 账本归约出来的状态也是「进行中」');
    assert.equal(
        await countKind(env.ledger, sessionId, 'complete'),
        0,
        '★★ 用户说还没完 ⇒ 账本里**不许有完成记录**',
    );
    // ★ 自动续跑恢复：不再判成「还在等你」⇒ 空转哨兵不会停原生目标。
    const waiting = waitingHumanOf(await env.ledger.history(sessionId));
    assert.equal(waiting.waiting, false, '★★ 用户说还没完 ⇒ 自动续跑要恢复（不许再判成「还在等」）');
    // ★ 用户还没改口：再调一次（同一个旧答复）⇒ 陈旧的「还没完」不是对这次申请的回应（R4-F3）
    //   ⇒ 回到「申请完成」（pending_confirmation），等用户对新卡作答。
    const again = await env.lifecycle.execute({ action: 'complete', reason: '再试一次收尾：验收条目都判完了' }, exec);
    assert.equal(again.status, 'pending_confirmation', '★★ 用户还没改口 ⇒ 旧的「还没完」不再重读（必须回到 pending_confirmation）');
});

test('★ 0.5.3 第二轮 ①：先 pending 后 declined ⇒ 自动续跑**真的**恢复（不许翻到更早那条 pending）', async () => {
    // ★★★ 这一条钉的是 `waitingHumanOf` 的**扫描口径**：
    //   遇到**第一条** complete-requested 就按它的 request.status 决定，**并立刻停止扫描**。
    // ★ 旧口径（非 pending 一律 continue）会翻到**更早那条 pending** ⇒
    //   「用户说还没完」之后仍然判成「还在等你」⇒ **自动续跑不恢复**（目标卡死）。
    const env = makeEnv({
        // ★ 第一遍：还没人答复（申请挂出）��第二遍：用户说「还没完」。
        confirm: (request, n) => (n === 1
            ? { confirmed: false, rejected: false, at: 0, quote: '', question: '' }
            : { confirmed: false, rejected: true, at: Date.now() + 60_000, quote: '还没完', question: '要收尾吗？' }),
    });
    const sessionId = 's-complete-pending-then-declined';
    const exec = await declareAndAccept(env, sessionId);

    // 第一次：申请完成（还在等）。
    const first = await env.lifecycle.execute({ action: 'complete', reason: '收尾：验收条目都判完了' }, exec);
    assert.equal(first.status, 'pending_confirmation', '★★ 第一次是「申请完成」');
    assert.equal(
        waitingHumanOf(await env.ledger.history(sessionId)).waiting,
        true,
        '★★ 申请挂出期间判成「还在等」（自动续跑暂停）',
    );

    // 第二次：用户说「还没完」。
    const second = await env.lifecycle.execute({ action: 'complete', reason: '收尾：验收条目都判完了' }, exec);
    assert.equal(second.status, 'completion_declined', '★★ 第二次是「用户说还没完」');

    const entries = await env.ledger.history(sessionId);
    // ★★★ 核心判据：最新那条申请是 declined ⇒ **不许**翻到更早那条 pending。
    assert.equal(
        waitingHumanOf(entries).waiting,
        false,
        '★★ 用户说还没完 ⇒ 自动续跑必须恢复（不许再判成「还在等你」）',
    );
    assert.equal(
        completionRequestOf(entries).status,
        'declined',
        '★★ 当前那条完成申请的状态是 declined',
    );
    assert.equal(completionRequestOf(entries).pending, false, '★★ 当前没有待确认的申请');
    assert.equal(
        await countKind(env.ledger, sessionId, 'complete'),
        0,
        '★★ 账本里不许有完成记录',
    );
});

test('★ 0.5.3 第二轮 ④：面板上那句「等你确认完成」—— pending 才显示，declined 不显示', async () => {
    // ★ 面板是**读者**：权威在账本条目上（与 ledger.js 的 completionRequestOf 同一把尺）。
    const pending = { kind: 'complete-requested', request: { status: 'pending' }, at: 10 };
    const declined = { kind: 'complete-requested', request: { status: 'declined' }, at: 20 };
    assert.equal(
        completionPendingHintOf([pending]),
        COMPLETION_PENDING_HINT,
        '★★ 有 pending 的申请 ⇒ 面板显示「等你确认完成」',
    );
    assert.equal(
        completionPendingHintOf([pending, declined]),
        '',
        '★★ 最新那条是 declined ⇒ 不显示（不许停在「等你确认完成」）',
    );
    assert.equal(completionPendingHintOf([declined, pending]), COMPLETION_PENDING_HINT, '★ pending 在后 ⇒ 显示');
    assert.equal(completionPendingHintOf([]), '', '★ 没有申请 ⇒ 不显示');
    assert.equal(completionPendingHintOf(null), '', '★ 脏数据不许炸（返回空串）');
    // ★ 那句话要**是人话**（面板是给非程序员看的）。
    assert.match(COMPLETION_PENDING_HINT, /等你/u, '★ 提示语要是中文人话');
});

test('★★ 修复②（续）：面板「等你确认完成」遇 amend / declare 立刻不显示（与 ledger.completionRequestOf 对齐）', () => {
    const pending = { kind: 'complete-requested', request: { status: 'pending' }, at: 10 };
    const laterPending = { kind: 'complete-requested', request: { status: 'pending' }, at: 30 };
    const amend = { kind: 'amend', at: 20, reason: '修订目标：换新目标' };
    const declare = { kind: 'declare', at: 20, reason: '重新声明目标' };
    // 无 amend / declare：pending 仍显示。
    assert.equal(completionPendingHintOf([pending]), COMPLETION_PENDING_HINT, '★ 无修订仍显示');
    assert.equal(completionPendingHintOf([pending, { kind: 'ack', at: 15 }]), COMPLETION_PENDING_HINT, '★ 无关条目不影响');
    // amend / declare 之后旧 pending 作废。
    assert.equal(completionPendingHintOf([pending, amend]), '', '★★ amend 后旧 pending 作废 ⇒ 不显示');
    assert.equal(completionPendingHintOf([pending, declare]), '', '★★ declare 后旧 pending 作废 ⇒ 不显示');
    assert.equal(completionPendingHintOf([pending, amend, { kind: 'ack', at: 25 }]), '', '★ amend 后夹着无关条目仍不显示');
    // amend 之后又出现新的 pending ⇒ 以最新那条为准，仍显示。
    assert.equal(
        completionPendingHintOf([pending, amend, laterPending]),
        COMPLETION_PENDING_HINT,
        '★ amend 之后新的 pending 仍显示',
    );
    // complete / restart 旧行为不变。
    assert.equal(completionPendingHintOf([pending, { kind: 'complete', at: 20 }]), '', '★ complete 旧行为不变');
    assert.equal(completionPendingHintOf([pending, { kind: 'restart', at: 20 }]), '', '★ restart 旧行为不变');
    assert.equal(completionPendingHintOf([pending, amend, { kind: 'restart', at: 25 }]), '', '★ restart 之后仍不显示');
    // 与权威读侧同一口径：面板显示提示 ⇔ completionRequestOf 判 pending。
    const sequences = [
        [pending],
        [pending, amend],
        [pending, declare],
        [pending, amend, laterPending],
        [pending, { kind: 'complete', at: 20 }],
        [pending, { kind: 'restart', at: 20 }],
    ];
    for (const seq of sequences) {
        assert.equal(
            completionPendingHintOf(seq) === COMPLETION_PENDING_HINT,
            completionRequestOf(seq).pending === true,
            `★ 面板与 completionRequestOf 必须同口径：${seq.map((one) => one.kind).join(' → ')}`,
        );
    }
});

test('★ 0.5.3 ①：恢复**只**针对已结案的目标（「等你拍板」的暂停不许被顺手清掉）', async () => {
    const env = makeEnv();
    const sessionId = 's-restart-paused';
    const exec = execOf(sessionId);
    await env.lifecycle.execute({ action: 'declare', objective: '把导出功能做完' }, exec);
    // ★ 造一次「等你拍板」的暂停（二审弃权交人那条路写的就是 pause + 标记）。
    await env.ledger.append({
        goalId: sessionId,
        revision: 1,
        at: Date.now(),
        kind: 'pause',
        state: 'paused',
        reason: '等你拍板：这条只能你定',
        by: 'reviewer',
    });

    const restarted = await env.lifecycle.execute({ action: 'restart', reason: '想重新开工' }, exec);
    assert.equal(restarted.ok, false, '★★ 目标不是「已完成」⇒ 恢复不适用（不许把「等你拍板」清掉）');
    assert.match(String(restarted.message ?? ''), /恢复不适用/u, '★ 拒绝文案要说清「恢复只针对已结案的目标」');
    assert.equal((await env.ledger.state(sessionId)).state, 'paused', '★★ 状态没动（还在等拍板）');
});

// ═══════════════════════════════════════════════════════════════════════════
// ⑤ 改范围仍然要用户确认（0.5.3 不放宽那道闸）；新增里程碑仍然免批准
// ═══════════════════════════════════════════════════════════════════════════

test('★ 0.5.3 ⑤：改范围/验收**仍然**要用户确认（现有闸不放宽）', async () => {
    const env = makeEnv({ confirm: 'none' });
    const sessionId = 's-scope-gate';
    const exec = execOf(sessionId);
    await env.lifecycle.execute({
        action: 'declare', objective: '把导出功能做完', allow: ['src/**'],
    }, exec);

    // ★ 没有宿主批准记录 ⇒ 改范围必须被拒（这一道闸 0.5.3 **一个字都没放宽**）。
    const amended = await env.lifecycle.execute({
        action: 'amend', reason: '把允许范围改宽一点', allow: ['src/**', 'docs/**'],
    }, exec);
    assert.equal(amended.ok, false, '★★ 改范围没有用户批准 ⇒ 必须被拒');
    assert.match(String(amended.message ?? ''), /用户本人的批准/u, '★ 拒绝文案要点名「要用户本人的批准」');
});

test('★ 0.5.3 ⑤：新增里程碑**仍然免批准**（0.5.2 已定，0.5.3 不动）', async () => {
    const env = makeEnv({ confirm: 'none' });
    const sessionId = 's-milestone-add';
    const exec = execOf(sessionId);
    await env.lifecycle.execute({ action: 'declare', objective: '把导出功能做完' }, exec);

    const added = await env.milestone.execute({
        action: 'add', title: '里程碑二', acceptance: [{ id: 'a2', claim: '第二条验收条目' }],
    }, exec);
    assert.equal(added.ok, true, `★ 新增里程碑不需要批准（实际：${added.message}）`);
    assert.equal(added.status, 'milestone_added', '★ add 的 status 逐字是 milestone_added');
});

// ═══════════════════════════════════════════════════════════════════════════
// 反证：把 0.5.3 的行为改回去 ⇒ 上面每一条都必须红
// ═══════════════════════════════════════════════════════════════════════════

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t32（高-1，用户 2026-12-16 拍板）：**确认通道没接上 / 问不到人 ⇒ fail-closed：先挂着等你**
// ═══════════════════════════════════════════════════════════════════════════

test('★★ t32 高-1：确认通道没接上 ⇒ complete 只「申请完成」先挂着等你（fail-closed）——不写完成记录、原生不结掉、自动续跑暂停；通道可用且你确认后才完成', async () => {
    const env = makeEnv({ confirm: 'none' });
    const sessionId = 's-t32-no-channel';
    const exec = await declareAndAccept(env, sessionId);
    env.native.length = 0;

    const asked = await env.lifecycle.execute({ action: 'complete', reason: '收尾：验收条目都判完了' }, exec);
    assert.equal(asked.ok, true, '★ 不是报错：回执要如实说明现在停在「申请完成」');
    assert.equal(asked.status, 'pending_confirmation', '★★ 没通道 ⇒ 不许 ok/complete；只能是 pending_confirmation（先挂着等你）');
    assert.equal(asked.awaitingConfirmation, true, '★ 回执标出「等你确认」');
    assert.equal(asked.channelUnavailable, true, '★ 如实说：确认通道没接上（没法直接问你）');
    assert.equal(asked.confirmed, false, '★ 不许假装用户点头了');
    assert.equal((await env.ledger.state(sessionId)).state, 'active', '★★ 目标仍是「进行中」（不是已完成）');
    assert.equal(await countKind(env.ledger, sessionId, 'complete'), 0, '★★ 不写完成记录');
    assert.equal(env.native.some((one) => one.op === 'complete'), false, '★★ 原生目标不结掉');
    assert.equal(await countKind(env.ledger, sessionId, 'complete-requested'), 1, '★ 留一条「申请完成」的记录');
    const history = await env.ledger.history(sessionId);
    assert.equal(waitingHumanOf(history).waiting, true, '★★ 自动续跑暂停（读侧 waiting=true）');
    assert.equal(completionRequestOf(history).pending, true, '★ 最新完成申请是 pending');
    const completeEntry = history.filter((one) => one?.kind === 'complete');
    assert.equal(completeEntry.length, 0);

    // ★ 对照：确认通道接上、用户点头后，再调一次 complete 才真的完成。
    const env2 = makeEnv({ confirm: CONFIRM_YES });
    const sid2 = 's-t32-with-channel';
    const exec2 = await declareAndAccept(env2, sid2);
    const first = await env2.lifecycle.execute({ action: 'complete', reason: '收尾：验收条目都判完了' }, exec2);
    assert.equal(first.status, 'pending_confirmation', '★ 有通道、还没人答复 ⇒ 先申请');
    const second = await env2.lifecycle.execute({ action: 'complete', reason: '收尾：验收条目都判完了' }, exec2);
    assert.equal(second.status, 'ok', '★★ 用户确认后才真的完成');
    assert.equal((await env2.ledger.state(sid2)).state, 'complete');
});

test('★★ t32 高-1：确认通道问不到人（抛错）⇒ 同样 fail-closed 先挂着等你（绝不当作批准）', async () => {
    const env = makeEnv({ confirm: () => { throw new Error('通道挂了'); } });
    const sessionId = 's-t32-channel-throws';
    const exec = await declareAndAccept(env, sessionId);
    const asked = await env.lifecycle.execute({ action: 'complete', reason: '收尾：验收条目都判完了' }, exec);
    assert.equal(asked.status, 'pending_confirmation', '★★ 问不到人 ⇒ 只能申请完成（先挂着）');
    assert.equal(asked.channelUnavailable, true);
    assert.equal((await env.ledger.state(sessionId)).state, 'active');
    assert.equal(await countKind(env.ledger, sessionId, 'complete'), 0);
    assert.equal(waitingHumanOf(await env.ledger.history(sessionId)).waiting, true);
});

test('★★ R10-F1：complete 的**每个产出键**都在 output.schema 里声明（产出键 ↔ schema 必须对齐）', async () => {
    const env = makeEnv({ confirm: 'none' });
    const sessionId = 's-r10-f1-schema';
    const exec = await declareAndAccept(env, sessionId);

    // ① 没通道 ⇒ pending_confirmation 那一路（带 channelUnavailable）。
    const asked = await env.lifecycle.execute({ action: 'complete', reason: '收尾：验收条目都判完了' }, exec);
    assert.equal(asked.status, 'pending_confirmation');
    assert.equal(asked.channelUnavailable, true, '★ 这次是「通道没接上」⇒ 如实说 true');

    // ② 声明表里必须有 channelUnavailable（以前它**产出但不声明** ⇒ 宿主会判 invalid output）。
    const declared = Object.keys(env.lifecycle.output?.schema?.properties ?? {});
    assert.ok(declared.includes('channelUnavailable'), '★★ output.schema 里必须声明 channelUnavailable');

    // ③ **每个产出键**都要在声明表里（产出键 ↔ schema 对齐）。
    for (const key of Object.keys(asked)) {
        assert.ok(declared.includes(key), `★★ 产出键「${key}」没有在 output.schema 里声明（宿主会判 invalid output）`);
    }

    // ④ 有通道（不需要标 channelUnavailable）⇒ 那一路**也带**这个键，且是 false（口径稳定）。
    const env2 = makeEnv({ confirm: CONFIRM_YES });
    const sid2 = 's-r10-f1-schema-2';
    const exec2 = await declareAndAccept(env2, sid2);
    const asked2 = await env2.lifecycle.execute({ action: 'complete', reason: '收尾：验收条目都判完了' }, exec2);
    assert.equal(asked2.status, 'pending_confirmation');
    assert.equal(asked2.channelUnavailable, false, '★ 通道在 ⇒ channelUnavailable=false（这个键总是带）');
    for (const key of Object.keys(asked2)) {
        assert.ok(declared.includes(key), `★★ 产出键「${key}」没有在 output.schema 里声明`);
    }
});

test('★ 0.5.3 反证：把「完成要确认」改回去（complete 直接完成）⇒ ② ③ 两条必须红', async () => {
    // ★ 反证做法：把源码里「申请完成」那一格**换掉**（模拟有人把闸拆了），
    //   在**临时副本**里真跑一遍 —— 判据必须当场报出来（不是靠嘴说）。
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { execFileSync } = await import('node:child_process');
    const { fileURLToPath } = await import('node:url');
    const HERE = path.dirname(fileURLToPath(import.meta.url));
    const ROOT = path.resolve(HERE, '..');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-053-'));
    try {
        // ★ 整份 src 复制过去（tools.js import 了同目录的其它模块）。
        fs.cpSync(path.join(ROOT, 'src'), path.join(dir, 'src'), { recursive: true });
        const toolsPath = path.join(dir, 'src', 'tools.js');
        const source = fs.readFileSync(toolsPath, 'utf8');
        const block = /        const confirmationOutcome = await resolveCompletionConfirmation\(\{[\s\S]*?\n        \}\);/u;
        assert.ok(block.test(source), '★ 变异锚点必须存在（complete 里「申请完成」那一格）');
        // ★ 变异（t32 高-1 起）：把确认那一格**换成「直接当作已确认」**（= 0.5.2 老行为 / 闸被拆掉：
        //   模型一调就完成，不经用户点头）。注意：不能再拿 `{kind:'unavailable'}` 当变异 ——
        //   现在 unavailable 也是 fail-closed（先挂着等你），不再直接结案。
        const mutated = source.replace(block, "        const confirmationOutcome = { kind: 'confirmed', confirmation: { at: 1, quote: '（反证：闸被拆掉）', question: '要不要现在收尾' } };");
        assert.notEqual(mutated, source, '★ 变异必须真的改动源码（否则反证是假的）');
        fs.writeFileSync(toolsPath, mutated, 'utf8');
        // ★ 跑一遍「还没人答复就调 complete」—— 变异后**必须**变成「已完成」。
        const driver = [
            "import { buildGoalToolDefinitions } from './src/tools.js';",
            "import { createLedger, memoryLedgerPort } from './src/ledger.js';",
            'const ledger = createLedger(memoryLedgerPort());',
            'const defs = buildGoalToolDefinitions({ ledger, logger: { info(){}, warn(){}, debug(){}, error(){} },',
            '    downgradeApproved: async () => false, userSpokeAtLookup: () => 0,',
            "    confirmCompletion: async () => ({ confirmed: false, rejected: false, at: 0, quote: '', question: '' }), });",
            "const lifecycle = defs.find((one) => one.name === 'goal_lifecycle');",
            "const milestone = defs.find((one) => one.name === 'goal_milestone');",
            "const exec = { agent: { session: { id: 's-mut' } }, callId: 'c' };",
            "await lifecycle.execute({ action: 'declare', objective: 'o', milestones: [{ id: 'm1', title: 'M', acceptance: [{ id: 'a1', claim: 'A' }] }] }, exec);",
            "await milestone.execute({ action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', evidence: 'node --version' }, exec);",
            "const result = await lifecycle.execute({ action: 'complete', reason: '收尾：验收条目都判完了' }, exec);",
            "const entries = await ledger.history('s-mut');",
            "process.stdout.write('\\n__READING__' + JSON.stringify({ status: result.status, state: (await ledger.state('s-mut')).state,",
            "    completes: entries.filter((one) => String(one?.kind ?? '') === 'complete').length }));",
        ].join('\n');
        fs.writeFileSync(path.join(dir, 'driver.mjs'), driver, 'utf8');
        const out = execFileSync(process.execPath, [path.join(dir, 'driver.mjs')], {
            cwd: dir,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
            timeout: 120_000,
        });
        // ★ 只取标记之后那一段（账本自己会往 stdout 打日志行）。
        const at = String(out).indexOf('__READING__');
        assert.ok(at >= 0, `★ 副本必须跑出读数（实际输出：${String(out).slice(0, 400)}）`);
        const reading = JSON.parse(String(out).slice(at + '__READING__'.length).trim());
        assert.equal(reading.state, 'complete',
            '★★ 变异后（确认闸被拆掉）目标直接变成「已完成」⇒ 说明本文件那几条判据真的在守这道闸');
        assert.equal(reading.completes, 1, '★ 变异后账本里有了完成记录（没确认就完成 = 失败当成功）');
        assert.notEqual(reading.status, 'pending_confirmation', '★ 变异后不再是「申请完成」那一格');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ═══════════════════════════════════════════════════════════════════════════
// 0.5.3 第三轮（t5 评审提的三条 + 队长复验新查出的 F-A / F-B）
// ═══════════════════════════════════════════════════════════════════════════

test('★ 0.5.3 第三轮 · R2-F1：陈旧卡答复不许关掉新目标（点卡确认→restart→再 complete 无新答复 ⇒ 仍 pending）', async () => {
    // ★ 走**真接线**：宿主通道 createConfirmCompletionChannel（卡路径的答复时刻 = 结算记录的 at）
    //   ＋ 工具层的 resolveCompletionConfirmation（「答复必须晚于这次申请」那道闸）。
    const pendingEntries = [];
    const userSpokeAt = new Map();
    const lastUserMessages = new Map();
    const channel = createConfirmCompletionChannel({
        readPendingEntries: () => pendingEntries,
        userSpokeAt,
        lastUserMessages,
        logger: SILENT,
    });
    let clock = 10_000;
    const env = makeEnv({ confirm: (request) => channel(request), now: () => (clock += 1000) });
    const sessionId = 's-stale-card';
    const exec = await declareAndAccept(env, sessionId);

    // ① 第一次 complete：还没有答复 ⇒ 只发起申请（pending）。
    const first = await env.lifecycle.execute({ action: 'complete', reason: '收尾：验收条目都判完了' }, exec);
    assert.equal(first.status, 'pending_confirmation', '★ 第一次是「申请完成」');
    const afterFirst = await env.ledger.history(sessionId);
    const req1 = afterFirst.filter((one) => String(one?.kind ?? '') === 'complete-requested').slice(-1)[0];
    assert.ok(req1 && req1.at > 0, '★ 要有一条申请（带 at）');

    // ② 用户**点了那张确认卡**：答复时刻 = clickAt（晚于申请时刻）。
    const clickAt = req1.at + 500;
    pendingEntries.push({
        callId: 'call-confirm-card-1',
        status: 'answered',
        answer: '确认收尾',
        answeredAt: clickAt,
        questions: [{ id: 'q1', question: COMPLETION_CONFIRM_CARD_TEXT }],
    });

    // ③ 再调一次 complete ⇒ 用户点头了 ⇒ 真的完成。
    const second = await env.lifecycle.execute({ action: 'complete', reason: '收尾：验收条目都判完了' }, exec);
    assert.equal(second.status, 'ok', `★ 用户点了确认卡 ⇒ 真的收尾（实际：${second.status}）`);
    assert.equal(second.state, 'complete', '★ 状态是「已完成」');
    const done = (await env.ledger.history(sessionId)).filter((one) => String(one?.kind ?? '') === 'complete').slice(-1)[0];
    assert.equal(done.userApproved.at, clickAt, '★★ 账本里的 userApproved.at 必须是**答复时刻**（不是调用时刻）');
    assert.equal(await countKind(env.ledger, sessionId, 'complete'), 1, '★ 有且只有一条完成记录');

    // ④ 恢复 ⇒ 重新开工。
    const restarted = await env.lifecycle.execute({ action: 'restart', reason: '还有活没干完，重新开工' }, exec);
    assert.equal(restarted.ok, true, '★ 恢复成功');
    assert.equal(restarted.state, 'active', '★ 恢复后「进行中」');

    // ⑤ 再 complete ⇒ 没有新答复 ⇒ 只发起**新**申请。
    const third = await env.lifecycle.execute({ action: 'complete', reason: '收尾：验收条目都判完了' }, exec);
    assert.equal(third.status, 'pending_confirmation', '★★ 新申请：只算「申请完成」');

    // ⑥ 再 complete（用户**没有新答复**；待答清单里还是那张旧卡的答复）⇒ 必须仍是 pending_confirmation。
    const fourth = await env.lifecycle.execute({ action: 'complete', reason: '收尾：验收条目都判完了' }, exec);
    assert.equal(fourth.status, 'pending_confirmation', '★★ 旧卡的答复不许关掉新目标（必须仍是申请完成）');
    assert.equal((await env.ledger.state(sessionId)).state, 'active', '★★ 目标仍是「进行中」');
    assert.equal(await countKind(env.ledger, sessionId, 'complete'), 1, '★★ 没有新的完成记录（只有 restart 前那条）');
});

test('★ 0.5.3 第三轮 · R2-F1：宿主通道的卡路径返回**答复时刻**（不是 Date.now()）', async () => {
    const pendingEntries = [{
        callId: 'call-confirm-card-2',
        status: 'answered',
        answer: '确认收尾',
        answeredAt: 4321,
        questions: [{ id: 'q1', question: COMPLETION_CONFIRM_CARD_TEXT }],
    }];
    const channel = createConfirmCompletionChannel({
        readPendingEntries: () => pendingEntries,
        userSpokeAt: new Map(),
        lastUserMessages: new Map(),
        logger: SILENT,
    });
    const verdict = await channel({ goalId: 's-card-at' });
    assert.equal(verdict.confirmed, true, '★ 用户点了「确认收尾」⇒ confirmed');
    assert.equal(verdict.at, 4321, '★★ 返回的 at 必须是答复时刻（answeredAt），不是 Date.now()');
});

test('★ 0.5.3 第三轮 · R2-F2：回执里承诺的每个措辞都必须被判成 approve（回执与词表不许跑偏）', async () => {
    // ① 回执用的例子必须来自明确措辞表，且每个都被判成 approve。
    for (const example of COMPLETION_APPROVE_EXAMPLES) {
        assert.ok(
            COMPLETION_STRICT_APPROVE_MARKERS.includes(example),
            `★ 回执例子「${example}」必须在明确措辞表里`,
        );
        assert.equal(
            completionReplyVerdict(example),
            'approve',
            `★★ 回执承诺的措辞「${example}」必须被判成 approve（回执与代码不许跑偏）`,
        );
    }
    // ② 回执正文真的把这些措辞承诺给用户。
    const env = makeEnv({ confirm: 'pending' });
    const sessionId = 's-receipt-wording';
    const exec = await declareAndAccept(env, sessionId);
    const result = await env.lifecycle.execute({ action: 'complete', reason: '收尾：验收条目都判完了' }, exec);
    assert.equal(result.status, 'pending_confirmation', '★ 先拿到「申请完成」的回执');
    const msg = String(result.message ?? '');
    for (const example of COMPLETION_APPROVE_EXAMPLES) {
        assert.ok(msg.includes(example), `★ 回执正文要包含承诺的措辞「${example}」`);
    }
    // ③ 回执里**不再**出现旧那句「可以了」（它不在明确措辞表里 ⇒ 代码不认）。
    assert.equal(msg.includes('可以了'), false, '★★ 回执不许再写「可以了」（代码不认它）');
});

test('★ 0.5.3 第三轮 · F-A：中文疑问句尾不算点头（「做完了吗」「完成了吗」不带问号也不许 approve）', async () => {
    for (const question of ['做完了吗', '完成了吗', '可以收尾吗', '算是完成了吗', '做完了么', '完成了？', '完成了吗?']) {
        assert.notEqual(
            completionReplyVerdict(question),
            'approve',
            `★★ 「${question}」是问句 ⇒ 不许判成 approve`,
        );
    }
    assert.equal(completionReplyVerdict('完成了'), 'approve', '★ 陈述句「完成了」仍然算点头');
    assert.equal(completionReplyVerdict('确认收尾'), 'approve', '★ 「确认收尾」算点头');
    assert.equal(completionReplyVerdict('收尾吧'), 'approve', '★ 「收尾吧」算点头');

    // 端到端：**真接线** —— 用户只是问「做完了吗」⇒ 再调 complete 之后目标仍进行中、账本无完成记录。
    const userSpokeAt = new Map();
    const lastUserMessages = new Map();
    const channel = createConfirmCompletionChannel({
        readPendingEntries: () => [],
        userSpokeAt,
        lastUserMessages,
        logger: SILENT,
    });
    const env = makeEnv({ confirm: (request) => channel(request) });
    const sessionId = 's-fa-question';
    const exec = await declareAndAccept(env, sessionId);

    const first = await env.lifecycle.execute({ action: 'complete', reason: '收尾：验收条目都判完了' }, exec);
    assert.equal(first.status, 'pending_confirmation', '★ 回合 1：申请完成');

    // 回合 2：用户这一轮只是**问**「做完了吗」（不带问号）。
    userSpokeAt.set(sessionId, Date.now() + 5000);
    lastUserMessages.set(sessionId, '做完了吗');
    const second = await env.lifecycle.execute({ action: 'complete', reason: '收尾：验收条目都判完了' }, exec);
    assert.equal(second.status, 'pending_confirmation', '★★ 用户只是问「做完了吗」⇒ 目标不许被关掉');
    assert.equal((await env.ledger.state(sessionId)).state, 'active', '★★ 目标仍是「进行中」');
    assert.equal(await countKind(env.ledger, sessionId, 'complete'), 0, '★★ 账本里不许有完成记录');
});

test('★ 0.5.3 第三轮 · F-B：已完成 / 已恢复的目标上，面板不许再显示「等你确认完成」', () => {
    const pending = { kind: 'complete-requested', request: { status: 'pending' }, at: 10 };
    const complete = { kind: 'complete', at: 20, state: 'complete' };
    const restart = { kind: 'restart', at: 30, state: 'active' };
    assert.equal(completionPendingHintOf([pending, complete]), '', '★★ 已完成 ⇒ 不许显示「等你确认完成」');
    assert.equal(completionPendingHintOf([pending, complete, restart]), '', '★★ 已恢复 ⇒ 不许显示「等你确认完成」');
    assert.equal(completionPendingHintOf([pending]), COMPLETION_PENDING_HINT, '★ 只有 pending ⇒ 显示');
    assert.equal(completionPendingHintOf([pending, restart]), '', '★ 已恢复（即便没走 complete）⇒ 不显示');
});

// ═══════════════════════════════════════════════════════════════════════════
// 0.5.3 第四轮（t8 复审七条 findings R3-F1..F7）
// ═══════════════════════════════════════════════════════════════════════════

/**
 * **真接线**的测试台：宿主通道 createConfirmCompletionChannel（index.js 真用的那一个）
 * ＋ 工具层 buildGoalToolDefinitions（resolveCompletionConfirmation 那道闸）。
 * ★ 受控时钟：now() 每次调用 +1000（账本条目的 at 可预测）。
 *
 * @param {{clock?: number, pendingEntries?: any[], userSpokeAt?: Map<string, number>, lastUserMessages?: Map<string, string>}} [opts]
 */
function realWiring(opts = {}) {
    const pendingEntries = opts.pendingEntries ?? [];
    const userSpokeAt = opts.userSpokeAt ?? new Map();
    const lastUserMessages = opts.lastUserMessages ?? new Map();
    const warnings = [];
    const logger = {
        info() {}, debug() {},
        warn(msg) { warnings.push(String(msg)); },
        error() {},
    };
    const channel = createConfirmCompletionChannel({
        readPendingEntries: () => pendingEntries,
        userSpokeAt,
        lastUserMessages,
        logger,
    });
    let clock = Number.isFinite(opts.clock) ? opts.clock : 10_000;
    const env = makeEnv({ confirm: (request) => channel(request), now: () => (clock += 1000) });
    return {
        env, channel, pendingEntries, userSpokeAt, lastUserMessages, warnings,
        nowClock: () => clock,
    };
}

/** 往待答清单里放一张「已答的确认卡」（题目正文默认照抄卡面）。 */
function pushAnsweredCard(wiring, { callId, answer, answeredAt, question = COMPLETION_CONFIRM_CARD_TEXT }) {
    wiring.pendingEntries.push({
        callId,
        status: 'answered',
        answer,
        answeredAt,
        questions: [{ id: `q-${callId}`, question }],
    });
    // 真机：answerGoalQuestion 送达答复时会把「用户这一轮发过话」刷成点卡时刻（USER_SPOKE_AT）。
    wiring.userSpokeAt.set(wiring.sessionId, answeredAt);
}

const COMPLETE_REASON = '收尾：验收条目都判完了';

// ── R3-F1：中文反问/疑问句尾一律不算点头 ──────────────────────────────────

test('★ 0.5.3 第四轮 · R3-F1：剥句尾标点 + 疑问尾补「没」+ 陈述式后不跟吧/没 ⇒ 反问不算点头；命令式与真肯定仍算', () => {
    // ① t8 复审实测漏过的五种形态（都曾判 approve）：现在必须**不是 approve**。
    for (const asked of [
        '做完了没', '完成了没', '做完了吧', '完成了吧', '完成了吗。',
        '做完了吗', '可以收尾吗', '做完了么', '完成了没有', '做完了没啊',
        '做完了没。', '完成了没！', '做完了吧。', '完成了吧！', '可以收尾了吧',
    ]) {
        assert.notEqual(
            completionReplyVerdict(asked),
            'approve',
            `★★ 「${asked}」是反问/疑问 ⇒ 不许判成 approve`,
        );
    }
    // ② 命令式（末尾那个「吧」是它自己的一部分）与真正肯定（含句号）仍算点头。
    for (const said of [
        '完成了', '确认收尾', '确认完成', '可以收尾', '可以完成', '收尾吧', '收工吧', '结束吧', '就这样吧',
        '完成了。', '收尾吧！', '可以收尾了', '完成了，没问题了',
    ]) {
        assert.equal(
            completionReplyVerdict(said),
            'approve',
            `★ 「${said}」是真正的肯定 ⇒ 仍须 approve`,
        );
    }
    // ③ 否定优先不变。
    assert.equal(completionReplyVerdict('还没完'), 'reject', '★ 否定优先');
    assert.equal(completionReplyVerdict('完成了，但还有活没干完'), 'reject', '★ 否定优先');
});

test('★ 0.5.3 第四轮 · R3-F1 端到端：用户只问「做完了没 / 完成了没 / 做完了吧 / 完成了吧 / 完成了吗。」⇒ 仍 pending_confirmation、state=active、账本无完成记录', async () => {
    const w = realWiring({ clock: 60_000 });
    const sessionId = 's-r3f1-question';
    w.sessionId = sessionId;
    const exec = await declareAndAccept(w.env, sessionId);

    const first = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.equal(first.status, 'pending_confirmation', '★ 回合 1：申请完成');

    let spoke = w.nowClock() + 500;
    for (const asked of ['做完了没', '完成了没', '做完了吧', '完成了吧', '完成了吗。']) {
        spoke += 1000;
        w.userSpokeAt.set(sessionId, spoke);
        w.lastUserMessages.set(sessionId, asked);
        // ★ 不受控的「现在」：这些问句都比申请晚（这就是真机上「用户只是问一句」）。
        const again = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
        assert.equal(
            again.status,
            'pending_confirmation',
            `★★ 用户只是问「${asked}」⇒ 目标不许被关掉（实际：${again.status}）`,
        );
        assert.equal(again.confirmed, false, `★★ 「${asked}」不许写 confirmed=true`);
        assert.equal((await w.env.ledger.state(sessionId)).state, 'active', `★★ 「${asked}」后目标仍是「进行中」`);
        assert.equal(await countKind(w.env.ledger, sessionId, 'complete'), 0, `★★ 「${asked}」后账本里不许有完成记录`);
        const entries = await w.env.ledger.history(sessionId);
        assert.equal(
            entries.some((one) => one?.userApproved !== undefined),
            false,
            `★★ 「${asked}」后账本里不许出现 userApproved 假凭据`,
        );
    }

    // 对照：同一目标，用户**真的**说「完成了」⇒ 才收尾（说明上面不是「怎么都不行了」）。
    const approveAt = spoke + 1000;
    w.userSpokeAt.set(sessionId, approveAt);
    w.lastUserMessages.set(sessionId, '完成了');
    const done = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.equal(done.status, 'ok', `★ 真肯定「完成了」⇒ 真的收尾（实际：${done.status}）`);
    assert.equal((await w.env.ledger.state(sessionId)).state, 'complete', '★ 状态「已完成」');
    const doneEntry = (await w.env.ledger.history(sessionId))
        .filter((one) => String(one?.kind ?? '') === 'complete').slice(-1)[0];
    assert.equal(doneEntry?.userApproved?.at, approveAt, '★ 凭据时刻 = 用户说「完成了」那一刻');
});

// ── R3-F2：拒绝之后，第一次同意就认 ────────────────────────────────────────

test('★ 0.5.3 第四轮 · R3-F2 对话路径：拒绝一次后，用户说「完成了」的**第一次**就真的收尾（不再被吞两次）', async () => {
    const w = realWiring({ clock: 20_000 });
    const sessionId = 's-r3f2-dialog';
    w.sessionId = sessionId;
    const exec = await declareAndAccept(w.env, sessionId);

    const first = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.equal(first.status, 'pending_confirmation', '★ 第一次：申请完成');

    // 回合 2：用户说「还没完」⇒ declined（销掉这次申请，但记住这个结论的时刻）。
    const u1 = w.nowClock() + 500;
    w.userSpokeAt.set(sessionId, u1);
    w.lastUserMessages.set(sessionId, '还没完');
    const second = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.equal(second.status, 'completion_declined', `★ 用户说还没完 ⇒ declined（实际：${second.status}）`);
    const declinedEntries = (await w.env.ledger.history(sessionId))
        .filter((one) => String(one?.kind ?? '') === 'complete-requested'
            && String(one?.request?.status ?? '') === 'declined');
    assert.equal(declinedEntries.length, 1, '★ 账本里有一条 declined 申请');
    const declinedAt = Number(declinedEntries[0].at);
    assert.ok(declinedAt > 0, '★ declined 申请带时刻');

    // 回合 3：用户说「完成了」—— 这是拒绝之后的**第一次**同意。
    const a1 = w.nowClock() + 500;
    assert.ok(a1 > declinedAt, `前提：这一句晚于 declined（${a1} > ${declinedAt}）`);
    w.userSpokeAt.set(sessionId, a1);
    w.lastUserMessages.set(sessionId, '完成了');
    const third = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.equal(third.status, 'ok', `★★ 拒绝之后的第一次同意就认（实际：${third.status} —— 旧行为要吞两次）`);
    assert.equal(third.confirmed, true, '★ 回执 confirmed=true');
    assert.equal((await w.env.ledger.state(sessionId)).state, 'complete', '★ 状态「已完成」');
    assert.equal(await countKind(w.env.ledger, sessionId, 'complete'), 1, '★ 有且只有一条完成记录');
    const done = (await w.env.ledger.history(sessionId))
        .filter((one) => String(one?.kind ?? '') === 'complete').slice(-1)[0];
    assert.equal(done.userApproved.at, a1, '★ 凭据时刻 = 那一句「完成了」的时刻');
});

test('★ 0.5.3 第四轮 · R3-F2 卡路径：点卡「还没完」之后点新卡「确认收尾」⇒ **下一次** complete 就真的收尾', async () => {
    const w = realWiring({ clock: 30_000 });
    const sessionId = 's-r3f2-card';
    w.sessionId = sessionId;
    const exec = await declareAndAccept(w.env, sessionId);

    const first = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.equal(first.status, 'pending_confirmation', '★ 第一次：申请完成');

    // 用户点卡「还没完」。
    const c1 = w.nowClock() + 500;
    pushAnsweredCard(w, { callId: 'card-decline-1', answer: '还没完', answeredAt: c1 });
    const second = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.equal(second.status, 'completion_declined', `★ 卡点「还没完」⇒ declined（实际：${second.status}）`);

    // 用户点**新卡**「确认收尾」。
    const c2 = w.nowClock() + 500;
    pushAnsweredCard(w, { callId: 'card-approve-2', answer: '确认收尾', answeredAt: c2 });
    const third = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.equal(third.status, 'ok', `★★ 拒绝后点新卡「确认收尾」⇒ 下一次 complete 就收尾（实际：${third.status}）`);
    assert.equal((await w.env.ledger.state(sessionId)).state, 'complete', '★ 状态「已完成」');
    assert.equal(await countKind(w.env.ledger, sessionId, 'complete'), 1, '★ 一条完成记录');
    const done = (await w.env.ledger.history(sessionId))
        .filter((one) => String(one?.kind ?? '') === 'complete').slice(-1)[0];
    assert.equal(done.userApproved.at, c2, '★★ userApproved.at = 用户点那张新卡的时刻（c2），不是调用时刻');
});

// ── R3-F3：卡答复与对话答复按时刻取较新者 ─────────────────────────────────

test('★ 0.5.3 第四轮 · R3-F3：卡答复与对话答复按时刻取较新者（直接读通道）', async () => {
    const mk = ({ cardAnswer, cardAt, spokeAt, said }) => {
        const pendingEntries = cardAnswer === null ? [] : [{
            callId: 'c-x',
            status: 'answered',
            answer: cardAnswer,
            answeredAt: cardAt,
            questions: [{ id: 'q1', question: COMPLETION_CONFIRM_CARD_TEXT }],
        }];
        const userSpokeAt = new Map(spokeAt > 0 ? [['s', spokeAt]] : []);
        const lastUserMessages = new Map(spokeAt > 0 ? [['s', said]] : []);
        return createConfirmCompletionChannel({
            readPendingEntries: () => pendingEntries,
            userSpokeAt,
            lastUserMessages,
            logger: SILENT,
        })({ goalId: 's' });
    };
    // ① 卡「还没完」早，对话「完成了」晚 ⇒ 对话赢（approve）。
    const newerDialogApprove = await mk({ cardAnswer: '还没完', cardAt: 1000, spokeAt: 2000, said: '完成了' });
    assert.equal(newerDialogApprove.confirmed, true, '★★ 卡说还没完（早）→ 对话说完成了（晚）⇒ 以对话为准');
    assert.equal(newerDialogApprove.rejected, false, '★ 旧卡的拒绝不许压住后来的同意');
    assert.equal(newerDialogApprove.at, 2000, '★ 时刻取较新的那个（对话的 2000）');
    // ② 卡「确认收尾」早，对话「还没完」晚 ⇒ 对话赢（reject）。
    const newerDialogReject = await mk({ cardAnswer: '确认收尾', cardAt: 1000, spokeAt: 2000, said: '还没完' });
    assert.equal(newerDialogReject.rejected, true, '★★ 卡说确认收尾（早）→ 对话说还没完（晚）⇒ 以对话为准');
    assert.equal(newerDialogReject.confirmed, false, '★ 旧卡的同意不许压住后来的拒绝');
    assert.equal(newerDialogReject.at, 2000, '★ 时刻取较新的那个');
    // ③ 对话早、卡晚 ⇒ 卡赢。
    const newerCard = await mk({ cardAnswer: '确认收尾', cardAt: 2000, spokeAt: 1000, said: '还没完' });
    assert.equal(newerCard.confirmed, true, '★ 卡（晚）压过对话（早）');
    // ④ 同刻 ⇒ 卡优先（点卡是明确动作）。
    const tie = await mk({ cardAnswer: '确认收尾', cardAt: 2000, spokeAt: 2000, said: '还没完' });
    assert.equal(tie.confirmed, true, '★ 同刻以卡为准（点卡是明确动作）');
});

test('★ 0.5.3 第四轮 · R3-F3 方向一：卡上点过「还没完」之后，对话里说「完成了」⇒ 目标**可以**完成（旧代码永认不了）', async () => {
    const w = realWiring({ clock: 40_000 });
    const sessionId = 's-r3f3-card-then-dialog';
    w.sessionId = sessionId;
    const exec = await declareAndAccept(w.env, sessionId);

    const first = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.equal(first.status, 'pending_confirmation', '★ 回合 1：申请完成');

    const c1 = w.nowClock() + 500;
    pushAnsweredCard(w, { callId: 'card-1', answer: '还没完', answeredAt: c1 });
    const second = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.equal(second.status, 'completion_declined', '★ 回合 2：卡点「还没完」⇒ declined');

    // 回合 3：用户在**对话**里说「完成了」（晚于点卡时刻）。
    const a1 = w.nowClock() + 500;
    w.userSpokeAt.set(sessionId, a1);
    w.lastUserMessages.set(sessionId, '完成了');
    const third = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.equal(third.status, 'ok', `★★ 卡点「还没完」后对话说「完成了」⇒ 要能完成（旧代码：completion_declined；实际：${third.status}）`);
    assert.equal((await w.env.ledger.state(sessionId)).state, 'complete', '★ 状态「已完成」');
    assert.equal(await countKind(w.env.ledger, sessionId, 'complete'), 1, '★ 一条完成记录');
    const done = (await w.env.ledger.history(sessionId))
        .filter((one) => String(one?.kind ?? '') === 'complete').slice(-1)[0];
    assert.equal(done.userApproved.at, a1, '★ 凭据时刻 = 对话里那句「完成了」的时刻');
});

test('★ 0.5.3 第四轮 · R3-F3 方向二：卡上点过「确认收尾」之后，对话里说「还没完」⇒ 不许收尾（旧代码会直接关掉）', async () => {
    const w = realWiring({ clock: 50_000 });
    const sessionId = 's-r3f3-card-then-decline';
    w.sessionId = sessionId;
    const exec = await declareAndAccept(w.env, sessionId);

    const first = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.equal(first.status, 'pending_confirmation', '★ 回合 1：申请完成');

    // 用户点过卡「确认收尾」（时刻 c1）。
    const c1 = w.nowClock() + 500;
    pushAnsweredCard(w, { callId: 'card-2', answer: '确认收尾', answeredAt: c1 });

    // 但在模型调 complete 之前，用户在**对话**里说「还没完」（时刻 a1 > c1）。
    const a1 = w.nowClock() + 1500;
    w.userSpokeAt.set(sessionId, a1);
    w.lastUserMessages.set(sessionId, '还没完');
    const second = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.equal(second.status, 'completion_declined', `★★ 卡点「确认收尾」后对话说「还没完」（更新）⇒ 不许收尾（旧代码会 ok；实际：${second.status}）`);
    assert.equal((await w.env.ledger.state(sessionId)).state, 'active', '★★ 目标仍是「进行中」');
    assert.equal(await countKind(w.env.ledger, sessionId, 'complete'), 0, '★★ 账本里不许有完成记录');
});

// ── R3-F7 → 第五轮 R4-F2：只认照抄的卡面 + 认不出来时留诊断（不静默失效） ──

test('★ 0.5.3 第五轮 · R4-F2 / R3-F7：确认卡识别**只认照抄的卡面**（改写的不再算数，但有诊断）', async () => {
    // ① 问题正文：**只有照抄卡面那句问话**才算确认卡；改写过的 / 长得像的 / 无关的都不算。
    assert.equal(isCompletionConfirmQuestion(COMPLETION_CONFIRM_CARD_TEXT), true, '★ 照抄卡面 ⇒ 认');
    assert.equal(isCompletionConfirmQuestion('要不要现在收尾？'), true, '★ 卡面那句问话（字面）⇒ 认');
    assert.equal(isCompletionConfirmQuestion('这个目标差不多了，要不要收一下尾？'), false, '★★ 模型改写卡面（收一下尾）⇒ 不算确认卡（R4-F2 收回宽容关键词）');
    assert.equal(isCompletionConfirmQuestion('要不要收工了？'), false, '★★ 光含「收工」不算（不许靠关键词猜）');
    assert.equal(isCompletionConfirmQuestion('这个目标已经做完，要不要结案'), false, '★★ 光含「结案」不算');
    assert.equal(isCompletionConfirmQuestion('今天午饭吃什么？'), false, '★ 无关问题不算');
    // ② 答复归档 = 与对话路径**同一个** completionReplyVerdict（卡面自己的选项字正好是它的肯定/否定措辞）。
    assert.equal(completionReplyVerdict('确认收尾'), 'approve', '★ 卡面「确认收尾」⇒ approve');
    assert.equal(completionReplyVerdict('还没完'), 'reject', '★ 卡面「还没完」⇒ reject');
    for (const remark of ['做完了没', '可以收尾了吧', '等我确认一下']) {
        assert.notEqual(completionReplyVerdict(remark), 'approve', `★★ 卡备注写「${remark}」⇒ 不算点头（与对话同一把尺）`);
    }

    // ③ 改写过的卡面 + 答复「确认收尾」⇒ **不算数**（不是照抄的确认卡面），但**不静默**：warn + diagnostic。
    const rwWarnings = [];
    const rewrittenCards = [{
        callId: 'c-rewritten',
        status: 'answered',
        answer: '确认收尾',
        answeredAt: 1234,
        questions: [{ id: 'q', question: '这个目标差不多了，要不要收一下尾？' }],
    }];
    const rewrittenChannel = createConfirmCompletionChannel({
        readPendingEntries: () => rewrittenCards,
        userSpokeAt: new Map(),
        lastUserMessages: new Map(),
        logger: { info() {}, debug() {}, warn(msg) { rwWarnings.push(String(msg)); }, error() {} },
    });
    const rewritten = await rewrittenChannel({ goalId: 's-rewritten' });
    assert.equal(rewritten.confirmed, false, '★★ 改写的卡面不是本次收尾的确认卡 ⇒ 用户点「确认收尾」也不算点头');
    assert.equal(rewritten.rejected, false, '★ 也不是拒绝');
    assert.ok(String(rewritten.diagnostic).includes('c-rewritten'), '★★ 诊断里要点名那张卡（callId）—— 不静默失效');
    assert.ok(String(rewritten.diagnostic).includes('照抄'), '★ 诊断要告诉模型：照抄卡面重新挂');
    assert.ok(rwWarnings.length >= 1, '★★ 要留一条 warn 日志');

    // ④ 照抄的卡 + 认不出来的答复 ⇒ 不静默：warn + diagnostic；端到端回执里带一行诊断、目标仍进行中。
    const warnings = [];
    const warnLogger = { info() {}, debug() {}, warn(msg) { warnings.push(String(msg)); }, error() {} };
    const unknownCards = [];
    const unknownChannel = createConfirmCompletionChannel({
        readPendingEntries: () => unknownCards,
        userSpokeAt: new Map(),
        lastUserMessages: new Map(),
        logger: warnLogger,
    });
    const env = makeEnv({ confirm: (request) => unknownChannel(request) });
    const sessionId = 's-r3f7';
    const exec = await declareAndAccept(env, sessionId);
    const first = await env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.equal(first.status, 'pending_confirmation', '★ 第一次：申请完成（回执里没有诊断）');
    assert.equal(String(first.message ?? '').includes('诊断'), false, '★ 正常 pending 的回执不带诊断行');
    // 用户对确认卡给了一个认不出来的答复（备注里写别的话）。
    unknownCards.push({
        callId: 'c-unknown',
        status: 'answered',
        answer: '让我看看',
        answeredAt: 4321,
        questions: [{ id: 'q', question: COMPLETION_CONFIRM_CARD_TEXT }],
    });
    const unknown = await unknownChannel({ goalId: sessionId });
    assert.equal(unknown.confirmed, false, '★ 认不出来的答复不许当同意');
    assert.equal(unknown.rejected, false, '★ 也不是拒绝（按还没答复处理）');
    assert.ok(String(unknown.diagnostic).includes('c-unknown'), '★★ 诊断里要有 callId（可查）');
    assert.ok(String(unknown.diagnostic).includes('让我看看'), '★ 诊断里要有答复原文（可查）');
    assert.ok(warnings.length >= 1, '★★ 要留一条 warn 日志（不许静默失效）');
    const second = await env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.equal(second.status, 'pending_confirmation', '★ 认不出来的答复 ⇒ 不算点头（仍是申请完成）');
    assert.ok(String(second.message ?? '').includes('诊断'), '★★ 回执里要带一行诊断（不再静默失效）');
    assert.ok(String(second.message ?? '').includes('c-unknown'), '★ 回执的诊断里点名那张卡（callId）');
    assert.equal((await env.ledger.state(sessionId)).state, 'active', '★ 目标仍是「进行中」');
    assert.equal(await countKind(env.ledger, sessionId, 'complete'), 0, '★ 账本里不许有完成记录');
});

// ── 反证：把第四 / 第五轮的修点逐个改回去 ⇒ 对应判据当场红（临时副本里真跑） ──────

test('★ 0.5.3 第四~七轮 反证：把 R3-F1/F2/F3、R4-F1/F2/F3、R5-A/B、R6-A 的修点逐个改回去 ⇒ 对应读数当场变红', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { execFileSync } = await import('node:child_process');
    const { fileURLToPath } = await import('node:url');
    const HERE = path.dirname(fileURLToPath(import.meta.url));
    const ROOT = path.resolve(HERE, '..');
    const runMutant = ({ patches, driver }) => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-053-r4-'));
        try {
            fs.cpSync(path.join(ROOT, 'src'), path.join(dir, 'src'), { recursive: true });
            for (const patch of patches) {
                const file = path.join(dir, 'src', patch.file);
                const before = fs.readFileSync(file, 'utf8');
                const after = typeof patch.find === 'string'
                    ? before.replace(patch.find, () => patch.replace)
                    : before.replace(patch.find, () => patch.replace);
                assert.notEqual(after, before, `★ 变异必须真的改动源码（${patch.file}）`);
                fs.writeFileSync(file, after, 'utf8');
            }
            fs.writeFileSync(path.join(dir, 'driver.mjs'), driver, 'utf8');
            const out = execFileSync(process.execPath, [path.join(dir, 'driver.mjs')], {
                cwd: dir,
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'pipe'],
                timeout: 120_000,
            });
            const at = String(out).indexOf('__READING__');
            assert.ok(at >= 0, `★ 变异副本必须跑出读数（实际输出：${String(out).slice(-500)}）`);
            return JSON.parse(String(out).slice(at + '__READING__'.length).trim());
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    };
    const nodeDriver = (lines) => lines.join('\n');

    // ── 变异 A（R3-F1）：把 completionReplyVerdict 换回 t7 那一版 + 疑问尾表去掉「没」。
    const oldVerdict = [
        'export function completionReplyVerdict(spoken) {',
        "    const text = String(spoken ?? '').trim().toLowerCase();",
        "    if (text === '') return '';",
        "    if (/[?？]/u.test(text)) return '';",
        "    if (COMPLETION_QUESTION_TAIL_MARKERS.some((one) => text.endsWith(one))) return '';",
        "    if (completionConfirmationVerdict(text) === 'reject') return 'reject';",
        '    for (const marker of COMPLETION_STRICT_APPROVE_MARKERS) {',
        '        if (!text.startsWith(marker)) continue;',
        '        const rest = text.slice(marker.length);',
        "        // （变异：旧判定只看肯定词是不是在句首 —— 后面跟了什么一概不看）",
        "        return 'approve';",
        '    }',
        "    return '';",
        '}',
    ].join('\n');
    const readA = runMutant({
        patches: [
            {
                file: 'index.js',
                find: /export function completionReplyVerdict\(spoken\) \{[\s\S]*?\n\}\n/u,
                replace: `${oldVerdict}\n`,
            },
            {
                file: 'tools.js',
                find: "export const COMPLETION_QUESTION_TAIL_MARKERS = Object.freeze([\n    '吗',\n    '么',\n    '呢',\n    '没',\n    '是否',\n]);",
                replace: "export const COMPLETION_QUESTION_TAIL_MARKERS = Object.freeze([\n    '吗',\n    '么',\n    '呢',\n    '是否',\n]);",
            },
        ],
        driver: nodeDriver([
            "import { completionReplyVerdict } from './src/index.js';",
            "const forms = ['做完了没', '完成了没', '做完了吧', '完成了吧', '完成了吗。'];",
            'const out = {};',
            'for (const s of forms) out[s] = completionReplyVerdict(s);',
            "process.stdout.write('\\n__READING__' + JSON.stringify(out));",
        ]),
    });
    for (const form of ['做完了没', '完成了没', '做完了吧', '完成了吧', '完成了吗。']) {
        assert.equal(readA[form], 'approve', `★★ 反证（R3-F1）：改回旧判定后「${form}」又会被判 approve ⇒ 新用例当场红`);
    }

    // ── 变异 B（R3-F2）：把「declined 之后的第一次同意也算数」改回去（只认 pending 申请）。
    const readB = runMutant({
        patches: [{
            file: 'tools.js',
            find: [
                "        const lastDeclined = request?.status === 'declined';",
                '        const approvable = hasPendingRequest || lastDeclined;',
                '        const spokeAt = Number(verdict?.at ?? 0);',
                '        const requestedAt = Number(request?.at ?? 0);',
                '        const afterRequest = approvable && (requestedAt <= 0 || spokeAt > requestedAt);',
                '        const approved = verdict?.confirmed === true && afterRequest;',
            ].join('\n'),
            replace: [
                '        const spokeAt = Number(verdict?.at ?? 0);',
                '        const requestedAt = Number(request?.at ?? 0);',
                '        const afterRequest = requestedAt <= 0 || spokeAt > requestedAt;',
                '        const approved = verdict?.confirmed === true && hasPendingRequest && afterRequest;',
            ].join('\n'),
        }],
        driver: nodeDriver([
            "import { buildGoalToolDefinitions } from './src/tools.js';",
            "import { createLedger, memoryLedgerPort } from './src/ledger.js';",
            "import { createConfirmCompletionChannel } from './src/index.js';",
            'const userSpokeAt = new Map(); const lastUserMessages = new Map();',
            "const channel = createConfirmCompletionChannel({ readPendingEntries: () => [], userSpokeAt, lastUserMessages, logger: { info(){}, debug(){}, warn(){}, error(){} } });",
            'let clock = 20000;',
            'const ledger = createLedger(memoryLedgerPort());',
            "const defs = buildGoalToolDefinitions({ ledger, logger: { info(){}, warn(){}, debug(){}, error(){} }, now: () => (clock += 1000), downgradeApproved: async () => false, userSpokeAtLookup: () => 0, confirmCompletion: async (r) => channel(r) });",
            "const lifecycle = defs.find((one) => one.name === 'goal_lifecycle'); const milestone = defs.find((one) => one.name === 'goal_milestone');",
            "const sid = 's-mut-f2'; const exec = { agent: { session: { id: sid } }, callId: 'c' };",
            "await lifecycle.execute({ action: 'declare', objective: 'o', milestones: [{ id: 'm1', title: 'M', acceptance: [{ id: 'a1', claim: 'A' }] }] }, exec);",
            "await milestone.execute({ action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', evidence: 'node --version' }, exec);",
            `const r1 = await lifecycle.execute({ action: 'complete', reason: '${COMPLETE_REASON}' }, exec);`,
            "userSpokeAt.set(sid, clock + 500); lastUserMessages.set(sid, '还没完');",
            `const r2 = await lifecycle.execute({ action: 'complete', reason: '${COMPLETE_REASON}' }, exec);`,
            "userSpokeAt.set(sid, clock + 500); lastUserMessages.set(sid, '完成了');",
            `const r3 = await lifecycle.execute({ action: 'complete', reason: '${COMPLETE_REASON}' }, exec);`,
            "process.stdout.write('\\n__READING__' + JSON.stringify({ s1: r1.status, s2: r2.status, s3: r3.status, state: (await ledger.state(sid)).state }));",
        ]),
    });
    assert.equal(readB.s2, 'completion_declined', '★ 反证（R3-F2）：变异副本里拒绝仍然是 declined');
    assert.equal(readB.s3, 'pending_confirmation', '★★ 反证（R3-F2）：改回旧逻辑后「拒绝→完成了」第一次又被吞掉（pending）⇒ 新用例当场红');
    assert.equal(readB.state, 'active', '★★ 反证（R3-F2）：改回旧逻辑后目标仍是进行中');

    // ── 变异 C（R3-F3）：把「按时刻取较新者」改回「有卡就只认卡」。
    const readC = runMutant({
        patches: [{
            file: 'index.js',
            find: '        if (spoken !== null && (card === null || spoken.at > cardAt)) {',
            replace: '        if (spoken !== null && card === null) {',
        }],
        driver: nodeDriver([
            "import { createConfirmCompletionChannel } from './src/index.js';",
            "const pendingEntries = [{ callId: 'c1', status: 'answered', answer: '还没完', answeredAt: 1000, questions: [{ id: 'q1', question: '要不要现在收尾？' }] }];",
            "const userSpokeAt = new Map([['s', 2000]]); const lastUserMessages = new Map([['s', '完成了']]);",
            "const channel = createConfirmCompletionChannel({ readPendingEntries: () => pendingEntries, userSpokeAt, lastUserMessages, logger: { info(){}, debug(){}, warn(){}, error(){} } });",
            "const v = await channel({ goalId: 's' });",
            "process.stdout.write('\\n__READING__' + JSON.stringify({ confirmed: v.confirmed, rejected: v.rejected, at: v.at }));",
        ]),
    });
    assert.equal(readC.confirmed, false, '★★ 反证（R3-F3）：改回「有卡就只认卡」后，卡说还没完 → 对话说完成了 仍认不了（confirmed=false）⇒ 新用例当场红');
    assert.equal(readC.rejected, true, '★★ 反证（R3-F3）：旧行为返回的是「还没完」的拒绝');

    // ── 变异 D（R4-F1）：把卡路径的判定改回「宽容词面」（含 做完了/收尾/确认…）——
    //    同一句「做完了没」在卡备注里又会被判成同意（t10 的老毛病）。
    const looseVerdict = "(() => { const t = String(answer ?? '').replace(/^[·•\\s]+/u, '').trim().toLowerCase(); if (['还没完','没完','先不','继续'].some((x) => t.includes(x))) return 'reject'; if (['确认收尾','确认完成','可以收尾','收尾','收工','结案','完成了','做完了','确认'].some((x) => t.includes(x))) return 'approve'; return ''; })()";
    const readD = runMutant({
        patches: [{
            file: 'index.js',
            find: '                    const verdict = completionReplyVerdict(normalizeCompletionCardAnswer(answer));',
            replace: `                    const verdict = ${looseVerdict};`,
        }],
        driver: nodeDriver([
            "import { createConfirmCompletionChannel } from './src/index.js';",
            "const pendingEntries = [{ callId: 'c1', status: 'answered', answer: '做完了没', answeredAt: 1234, questions: [{ id: 'q1', question: '要不要现在收尾？' }] }];",
            "const channel = createConfirmCompletionChannel({ readPendingEntries: () => pendingEntries, userSpokeAt: new Map(), lastUserMessages: new Map(), logger: { info(){}, debug(){}, warn(){}, error(){} } });",
            "const v = await channel({ goalId: 's' });",
            "process.stdout.write('\\n__READING__' + JSON.stringify({ confirmed: v.confirmed, rejected: v.rejected }));",
        ]),
    });
    assert.equal(readD.confirmed, true, '★★ 反证（R4-F1）：改回宽容词面判定后，卡备注写「做完了没」又会被判成同意（confirmed=true）⇒ 新用例当场红');

    // ── 变异 E（R4-F2）：把「只认照抄的卡面 + 同一把尺」改回 t10 的「关键词认卡 + 宽容答复（含裸确认）」。
    const tolerantQuestion = [
        'export function isCompletionConfirmQuestion(question) {',
        "    const text = String(question ?? '');",
        "    if (text === '') return false;",
        '    if (text.includes(COMPLETION_CONFIRM_QUESTION_MARK)) return true;',
        "    if (['收尾', '收工', '结案', '确认完成', '确认收尾', '完成确认'].some((one) => text.includes(one))) return true;",
        '    return /收\\s*[一一下个]{0,2}\\s*尾/u.test(text);',
        '}',
        '',
    ].join('\n');
    const readE = runMutant({
        patches: [
            {
                file: 'index.js',
                find: /export function isCompletionConfirmQuestion\(question\) \{[\s\S]*?\n\}\n/u,
                replace: tolerantQuestion,
            },
            {
                file: 'index.js',
                find: '                    const verdict = completionReplyVerdict(normalizeCompletionCardAnswer(answer));',
                replace: `                    const verdict = ${looseVerdict};`,
            },
        ],
        driver: nodeDriver([
            "import { createConfirmCompletionChannel } from './src/index.js';",
            "const pendingEntries = [{ callId: 'c-amend', status: 'answered', answer: '确认', answeredAt: 1234, questions: [{ id: 'q1', question: '验收都过了，确认完成这次修改吗？允许范围要从 src/** 放宽到 docs/**' }] }];",
            "const channel = createConfirmCompletionChannel({ readPendingEntries: () => pendingEntries, userSpokeAt: new Map(), lastUserMessages: new Map(), logger: { info(){}, debug(){}, warn(){}, error(){} } });",
            "const v = await channel({ goalId: 's' });",
            "process.stdout.write('\\n__READING__' + JSON.stringify({ confirmed: v.confirmed }));",
        ]),
    });
    assert.equal(readE.confirmed, true, '★★ 反证（R4-F2）：改回关键词认卡 + 宽容答复后，无关的改范围批准卡答「确认」又被当成收尾同意 ⇒ 新用例当场红');

    // ── 变异 F（R4-F3）：把「reject 也绑定本次申请」改回「reject 不看时刻」。
    const readF = runMutant({
        patches: [{
            file: 'tools.js',
            find: '        const declined = verdict?.rejected === true && afterRequest;',
            replace: '        const declined = verdict?.rejected === true;',
        }],
        driver: nodeDriver([
            "import { buildGoalToolDefinitions, COMPLETION_CONFIRM_CARD_TEXT } from './src/tools.js';",
            "import { createLedger, memoryLedgerPort } from './src/ledger.js';",
            "import { createConfirmCompletionChannel } from './src/index.js';",
            'const pendingEntries = []; const userSpokeAt = new Map(); const lastUserMessages = new Map();',
            "const channel = createConfirmCompletionChannel({ readPendingEntries: () => pendingEntries, userSpokeAt, lastUserMessages, logger: { info(){}, debug(){}, warn(){}, error(){} } });",
            'let clock = 30000;',
            'const ledger = createLedger(memoryLedgerPort());',
            "const defs = buildGoalToolDefinitions({ ledger, logger: { info(){}, warn(){}, debug(){}, error(){} }, now: () => (clock += 1000), downgradeApproved: async () => false, userSpokeAtLookup: () => 0, confirmCompletion: async (r) => channel(r) });",
            "const lifecycle = defs.find((one) => one.name === 'goal_lifecycle'); const milestone = defs.find((one) => one.name === 'goal_milestone');",
            "const sid = 's-mut-f3'; const exec = { agent: { session: { id: sid } }, callId: 'c' };",
            "await lifecycle.execute({ action: 'declare', objective: 'o', milestones: [{ id: 'm1', title: 'M', acceptance: [{ id: 'a1', claim: 'A' }] }] }, exec);",
            "await milestone.execute({ action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', evidence: 'node --version' }, exec);",
            `const r1 = await lifecycle.execute({ action: 'complete', reason: '${COMPLETE_REASON}' }, exec);`,
            "const c1 = clock + 500; userSpokeAt.set(sid, c1); pendingEntries.push({ callId: 'card-decline-1', status: 'answered', answer: '还没完', answeredAt: c1, questions: [{ id: 'q1', question: COMPLETION_CONFIRM_CARD_TEXT }] });",
            `const r2 = await lifecycle.execute({ action: 'complete', reason: '${COMPLETE_REASON}' }, exec);`,
            `const r3 = await lifecycle.execute({ action: 'complete', reason: '${COMPLETE_REASON}' }, exec);`,
            "const entries = await ledger.history(sid);",
            "const declinedCount = entries.filter((e) => String(e?.kind) === 'complete-requested' && String(e?.request?.status) === 'declined').length;",
            "const reqCount = entries.filter((e) => String(e?.kind) === 'complete-requested').length;",
            "process.stdout.write('\\n__READING__' + JSON.stringify({ s1: r1.status, s2: r2.status, s3: r3.status, declinedCount, reqCount, state: (await ledger.state(sid)).state }));",
        ]),
    });
    assert.equal(readF.s2, 'completion_declined', '★ 反证（R4-F3）：变异副本里用户拒绝仍然算 declined');
    assert.equal(readF.s3, 'completion_declined', '★★ 反证（R4-F3）：改回「reject 不绑定」后，拒绝后再调一次 complete 又返回 completion_declined（拿不到 pending_confirmation 指令）⇒ 新用例当场红');
    assert.ok(readF.declinedCount >= 2, '★★ 反证（R4-F3）：而且每调一次就多写一条 declined 申请（账本噪音）');

    // ── 变异 G（R5-B）：把「肯定词必须就是整句」那条闸去掉（回到「句首是肯定词就 approve」）。
    const readG = runMutant({
        patches: [{
            file: 'index.js',
            find: "        if (!isCompletionApproveTail(rest)) return '';",
            replace: '        // （变异：去掉整句规则 —— 句首是肯定词就 approve）',
        }],
        driver: nodeDriver([
            "import { completionReplyVerdict } from './src/index.js';",
            'const out = {};',
            "for (const s of ['完成了 README', '做完了这个文件', '完成了']) out[s] = completionReplyVerdict(s);",
            "process.stdout.write('\\n__READING__' + JSON.stringify(out));",
        ]),
    });
    assert.equal(readG['完成了 README'], 'approve', '★★ 反证（R5-B）：去掉整句规则后，「完成了 README」又会被判 approve ⇒ 新用例当场红');
    assert.equal(readG['做完了这个文件'], 'approve', '★★ 反证（R5-B）：「做完了这个文件」又会被判 approve');
    assert.equal(readG['完成了'], 'approve', '★ 真肯定仍是 approve');

    // ── 变异 H（R5-A）：把卡答复的归一化去掉（整行选项直接送判定）。
    const readH = runMutant({
        patches: [{
            file: 'index.js',
            find: '                    const verdict = completionReplyVerdict(normalizeCompletionCardAnswer(answer));',
            replace: '                    const verdict = completionReplyVerdict(answer);',
        }],
        driver: nodeDriver([
            "import { createConfirmCompletionChannel } from './src/index.js';",
            "const pendingEntries = [{ callId: 'c1', status: 'answered', answer: '· 确认收尾 —— 我把目标标成「已完成」，自动续跑随之停下。', answeredAt: 1234, questions: [{ id: 'q1', question: '要不要现在收尾？' }] }];",
            "const channel = createConfirmCompletionChannel({ readPendingEntries: () => pendingEntries, userSpokeAt: new Map(), lastUserMessages: new Map(), logger: { info(){}, debug(){}, warn(){}, error(){} } });",
            "const v = await channel({ goalId: 's' });",
            "process.stdout.write('\\n__READING__' + JSON.stringify({ confirmed: v.confirmed, rejected: v.rejected }));",
        ]),
    });
    assert.equal(readH.confirmed, false, '★★ 反证（R5-A）：去掉归一化后，整行「· 确认收尾 —— …」又认不出（confirmed=false）⇒ 新用例当场红');

    // ── 变异 I（R6-A）：把「只截插件已知说明原文」改回 t16 的「见 —— 就截到行尾」。
    const readI = runMutant({
        patches: [{
            file: 'index.js',
            find: '        return stripKnownOptionDescription(noBullet).trim();',
            replace: "        return noBullet.replace(/\\s*(?:——|—|--)\\s*[^；;\\n]*/u, '').trim();",
        }],
        driver: nodeDriver([
            "import { createConfirmCompletionChannel, normalizeCompletionCardAnswer } from './src/index.js';",
            "const pendingEntries = [{ callId: 'c1', status: 'answered', answer: '确认收尾 —— 但还有活没干完', answeredAt: 1234, questions: [{ id: 'q1', question: '要不要现在收尾？' }] }];",
            "const channel = createConfirmCompletionChannel({ readPendingEntries: () => pendingEntries, userSpokeAt: new Map(), lastUserMessages: new Map(), logger: { info(){}, debug(){}, warn(){}, error(){} } });",
            "const v = await channel({ goalId: 's' });",
            "process.stdout.write('\\n__READING__' + JSON.stringify({ norm: normalizeCompletionCardAnswer('确认收尾 —— 但还有活没干完'), confirmed: v.confirmed }));",
        ]),
    });
    assert.equal(readI.norm, '确认收尾', '★ 反证（R6-A）：改回「见 —— 就截到行尾」后，用户自定义的「—— 但还有活没干完」又被截掉');
    assert.equal(readI.confirmed, true, '★★ 反证（R6-A）：而且它会被判成 approve（confirmed=true）⇒ 新用例当场红');
});

// ═══════════════════════════════════════════════════════════════════════════
// 0.5.3 第五轮（t11 复审 R4-F1 / R4-F2 / R4-F3）
// ═══════════════════════════════════════════════════════════════════════════

test('★ 0.5.3 第五轮 · R4-F1：卡路径与对话路径共用同一把尺 —— 卡备注写反问句不算点头（端到端）', async () => {
    // ① 同一句话两条路径判定一致：卡答复走的就是 completionReplyVerdict（同一函数）。
    for (const remark of ['做完了没', '可以收尾了吧', '等我确认一下', '做完了吗', '完成了没', '做完了吧', '完成了吗。']) {
        assert.notEqual(completionReplyVerdict(remark), 'approve', `★ 对话路径：「${remark}」不是点头`);
        const channel = createConfirmCompletionChannel({
            readPendingEntries: () => [{
                callId: 'c-remark',
                status: 'answered',
                answer: remark,
                answeredAt: 1000,
                questions: [{ id: 'q', question: COMPLETION_CONFIRM_CARD_TEXT }],
            }],
            userSpokeAt: new Map(),
            lastUserMessages: new Map(),
            logger: SILENT,
        });
        const v = await channel({ goalId: 's-r4f1' });
        assert.equal(v.confirmed, false, `★★ 卡路径（同一把尺）：「${remark}」写在卡备注里也不算点头`);
        assert.equal(v.rejected, false, `★ 「${remark}」也不是拒绝（按还没答复处理）`);
    }
    // ★ 真肯定仍成、否定仍拒（同一把尺：卡面自己的选项字）。
    const one = (answer) => createConfirmCompletionChannel({
        readPendingEntries: () => [{
            callId: 'c-opt', status: 'answered', answer, answeredAt: 1000,
            questions: [{ id: 'q', question: COMPLETION_CONFIRM_CARD_TEXT }],
        }],
        userSpokeAt: new Map(),
        lastUserMessages: new Map(),
        logger: SILENT,
    })({ goalId: 's-r4f1-opt' });
    const yes = await one('确认收尾');
    assert.equal(yes.confirmed, true, '★ 点卡面「确认收尾」⇒ 点头');
    const no = await one('还没完');
    assert.equal(no.rejected, true, '★ 点卡面「还没完」⇒ 拒绝');
    assert.equal(no.confirmed, false, '★ 拒绝不是点头');

    // ② 端到端（受控时钟 + 真接线）：用户只在确认卡备注里写反问句
    //    ⇒ 仍 pending_confirmation、state=active、账本无 complete、无 userApproved 假凭据。
    let index = 0;
    for (const remark of ['做完了没', '可以收尾了吧', '等我确认一下']) {
        index += 1;
        const w = realWiring({ clock: 70_000 + index * 10_000 });
        const sessionId = `s-r4f1-remark-${index}`;
        w.sessionId = sessionId;
        const exec = await declareAndAccept(w.env, sessionId);

        const first = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
        assert.equal(first.status, 'pending_confirmation', `★ [${remark}] 回合 1：申请完成`);

        const clickAt = w.nowClock() + 500;
        pushAnsweredCard(w, { callId: `card-remark-${index}`, answer: remark, answeredAt: clickAt });
        const second = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
        assert.equal(second.status, 'pending_confirmation', `★★ [${remark}] 写在卡备注里 ⇒ 目标不许被关掉（实际：${second.status}）`);
        assert.equal(second.confirmed, false, `★★ [${remark}] 不许 confirmed=true`);
        assert.equal((await w.env.ledger.state(sessionId)).state, 'active', `★★ [${remark}] 目标仍是「进行中」`);
        assert.equal(await countKind(w.env.ledger, sessionId, 'complete'), 0, `★★ [${remark}] 账本里不许有完成记录`);
        const entries = await w.env.ledger.history(sessionId);
        assert.equal(
            entries.some((entry) => entry?.userApproved !== undefined),
            false,
            `★★ [${remark}] 账本里不许出现 userApproved 假凭据`,
        );
        assert.ok(String(second.message ?? '').includes('诊断'), `★ [${remark}] 认不出来的卡答复要留诊断（不静默）`);

        // 对照：同一目标，用户真的点了卡面「确认收尾」⇒ 才收尾。
        const okAt = w.nowClock() + 2000;
        pushAnsweredCard(w, { callId: `card-ok-${index}`, answer: '确认收尾', answeredAt: okAt });
        const third = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
        assert.equal(third.status, 'ok', `★ [${remark}] 对照：真点「确认收尾」⇒ ok（实际：${third.status}）`);
        assert.equal((await w.env.ledger.state(sessionId)).state, 'complete', '★ 状态「已完成」');
        const done = (await w.env.ledger.history(sessionId))
            .filter((entry) => String(entry?.kind ?? '') === 'complete').slice(-1)[0];
        assert.equal(done?.userApproved?.at, okAt, '★ 凭据时刻 = 真点卡那一刻（不是写反问句那次）');
    }
});

test('★ 0.5.3 第五轮 · R4-F2：无关的改范围批准卡答「确认」不许关目标；只认照抄的本次确认卡', async () => {
    // ① 直接读通道：那张无关卡（问题含「确认完成」但与收尾无关）+ 答复「确认」⇒ 不算点头。
    const unrelatedChannel = createConfirmCompletionChannel({
        readPendingEntries: () => [{
            callId: 'c-amend',
            status: 'answered',
            answer: '确认',
            answeredAt: 5000,
            questions: [{ id: 'q1', question: '验收都过了，确认完成这次修改吗？允许范围要从 src/** 放宽到 docs/**' }],
        }],
        userSpokeAt: new Map(),
        lastUserMessages: new Map(),
        logger: SILENT,
    });
    const unrelated = await unrelatedChannel({ goalId: 's-r4f2' });
    assert.equal(unrelated.confirmed, false, '★★ 无关卡 + 答「确认」⇒ 不算收尾点头');
    assert.equal(unrelated.rejected, false, '★ 也不是拒绝');

    // ② 端到端（受控时钟 + 真接线）：申请完成之后，模型挂了那张无关卡、用户答「确认」
    //    ⇒ 仍 pending_confirmation、state=active、账本无 complete、无 userApproved。
    const w = realWiring({ clock: 80_000 });
    const sessionId = 's-r4f2-unrelated';
    w.sessionId = sessionId;
    const exec = await declareAndAccept(w.env, sessionId);
    const first = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.equal(first.status, 'pending_confirmation', '★ 回合 1：申请完成');

    const a1 = w.nowClock() + 500;
    w.pendingEntries.push({
        callId: 'card-amend',
        status: 'answered',
        answer: '确认',
        answeredAt: a1,
        questions: [{ id: 'q1', question: '验收都过了，确认完成这次修改吗？允许范围要从 src/** 放宽到 docs/**' }],
    });
    w.userSpokeAt.set(sessionId, a1);
    const second = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.equal(second.status, 'pending_confirmation', `★★ 无关卡答「确认」⇒ 不许关目标（实际：${second.status}）`);
    assert.equal(second.confirmed, false, '★★ 不许 confirmed=true');
    assert.equal((await w.env.ledger.state(sessionId)).state, 'active', '★★ 目标仍是「进行中」');
    assert.equal(await countKind(w.env.ledger, sessionId, 'complete'), 0, '★★ 账本里不许有完成记录');
    const entriesAfterUnrelated = await w.env.ledger.history(sessionId);
    assert.equal(
        entriesAfterUnrelated.some((entry) => entry?.userApproved !== undefined),
        false,
        '★★ 账本里不许出现 userApproved 假凭据（quote 写着收尾卡面的那种）',
    );

    // ③ 同一目标：这次是**照抄的**确认卡 + 用户点卡面「确认收尾」⇒ 才真的收尾。
    const c2 = w.nowClock() + 1000;
    pushAnsweredCard(w, { callId: 'card-literal-ok', answer: '确认收尾', answeredAt: c2 });
    const third = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.equal(third.status, 'ok', `★★ 照抄的本次确认卡真确认 ⇒ ok（实际：${third.status}）`);
    assert.equal((await w.env.ledger.state(sessionId)).state, 'complete', '★ 状态「已完成」');
    assert.equal(await countKind(w.env.ledger, sessionId, 'complete'), 1, '★ 一条完成记录');
    const done = (await w.env.ledger.history(sessionId))
        .filter((entry) => String(entry?.kind ?? '') === 'complete').slice(-1)[0];
    assert.equal(done?.userApproved?.at, c2, '★ 凭据时刻 = 点确认卡那一刻');
    assert.ok(String(third.message ?? '').length > 0, '★ 有回执');
});

test('★ 0.5.3 第五轮 · R4-F3：拒绝也绑定本次申请 —— 拒绝后挂新卡未答时再 complete ⇒ pending_confirmation、不再写 declined、回执给下一步', async () => {
    const w = realWiring({ clock: 90_000 });
    const sessionId = 's-r4f3';
    w.sessionId = sessionId;
    const exec = await declareAndAccept(w.env, sessionId);

    const first = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.equal(first.status, 'pending_confirmation', '★ 回合 1：申请完成');

    // 用户点卡「还没完」⇒ 拒绝（这一次申请的结论）。
    const c1 = w.nowClock() + 500;
    pushAnsweredCard(w, { callId: 'card-decline-1', answer: '还没完', answeredAt: c1 });
    const second = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.equal(second.status, 'completion_declined', '★ 回合 2：用户点卡「还没完」⇒ completion_declined');
    // ★ 拒绝回执必须给明确下一步：重新挂一张确认卡（卡面照抄）+ 用户答完再调一次 complete。
    const declinedMsg = String(second.message ?? '');
    assert.ok(declinedMsg.includes('重新挂一张确认卡'), '★★ declined 回执要给出明确下一步：重新挂一张确认卡');
    assert.ok(declinedMsg.includes('goal_ask'), '★ 回执点名 goal_ask(action:"ask")');
    assert.ok(declinedMsg.includes(COMPLETION_CONFIRM_CARD_TEXT), '★ 回执里带可照抄的卡面');
    assert.ok(declinedMsg.includes('再调一次'), '★ 回执写清「用户答完再调一次 complete」');

    const countDeclined = (list) => list.filter((entry) => String(entry?.kind ?? '') === 'complete-requested'
        && String(entry?.request?.status ?? '') === 'declined').length;
    const countRequests = (list) => list.filter((entry) => String(entry?.kind ?? '') === 'complete-requested').length;
    const before = await w.env.ledger.history(sessionId);
    assert.equal(countDeclined(before), 1, '前提：账本里有 1 条 declined 申请');
    const requestsBefore = countRequests(before);

    // 模型重新挂了一张新确认卡（照抄的），用户**还没答** → 再调 complete：
    //   旧的「还没完」不是对这次申请的回应 ⇒ 必须 pending_confirmation（不是 completion_declined）。
    const third = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.equal(third.status, 'pending_confirmation', `★★ 拒绝后挂新卡未答时再 complete ⇒ pending_confirmation（旧行为 completion_declined；实际：${third.status}）`);
    assert.equal(third.declined, undefined, '★ 不再标 declined');
    let after = await w.env.ledger.history(sessionId);
    assert.equal(countDeclined(after), 1, '★★ 不新增 declined 申请条目');
    assert.equal(countRequests(after), requestsBefore + 1, '★ 只新增 1 条 pending 申请（重新进入「等你确认完成」）');
    const pendingEntry = after.filter((entry) => String(entry?.kind ?? '') === 'complete-requested').slice(-1)[0];
    assert.equal(String(pendingEntry?.request?.status ?? ''), 'pending', '★ 新写的那条是 pending（不是 declined）');
    assert.equal(waitingHumanOf(after).waiting, true, '★ 重新申请后进入等待（自动续跑暂停）');
    assert.ok(String(third.message ?? '').includes('照抄'), '★ pending 回执要求照抄卡面重新挂卡');

    // 再连调两次（用户仍未作答）⇒ 仍是 pending_confirmation，账本请求条目数**不再增长**（没有噪音）。
    const fourth = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    const fifth = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.equal(fourth.status, 'pending_confirmation', '★ 再调一次仍是 pending_confirmation');
    assert.equal(fifth.status, 'pending_confirmation', '★ 连调仍是 pending_confirmation');
    after = await w.env.ledger.history(sessionId);
    assert.equal(countRequests(after), requestsBefore + 1, '★★ 重复调用不再写任何申请条目（账本不增长）');
    assert.equal(countDeclined(after), 1, '★★ 也没有新的 declined 条目');

    // 用户在新卡上点「确认收尾」⇒ 这次真的收尾（第一次同意就认）。
    const c2 = w.nowClock() + 500;
    pushAnsweredCard(w, { callId: 'card-approve-2', answer: '确认收尾', answeredAt: c2 });
    const sixth = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.equal(sixth.status, 'ok', `★★ 新卡点「确认收尾」⇒ 真的收尾（实际：${sixth.status}）`);
    assert.equal((await w.env.ledger.state(sessionId)).state, 'complete', '★ 状态「已完成」');
    assert.equal(await countKind(w.env.ledger, sessionId, 'complete'), 1, '★ 一条完成记录');
    const done = (await w.env.ledger.history(sessionId))
        .filter((entry) => String(entry?.kind ?? '') === 'complete').slice(-1)[0];
    assert.equal(done?.userApproved?.at, c2, '★ 凭据时刻 = 用户点新卡那一刻');
});

test('★ 0.5.3 第五轮 · R4-F3：对话路径同样绑定 —— 说过「还没完」之后不重复吞、不重复写 declined', async () => {
    const w = realWiring({ clock: 110_000 });
    const sessionId = 's-r4f3-dialog';
    w.sessionId = sessionId;
    const exec = await declareAndAccept(w.env, sessionId);

    const first = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.equal(first.status, 'pending_confirmation', '★ 回合 1：申请完成');

    const u1 = w.nowClock() + 500;
    w.userSpokeAt.set(sessionId, u1);
    w.lastUserMessages.set(sessionId, '还没完');
    const second = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.equal(second.status, 'completion_declined', '★ 回合 2：对话里说「还没完」⇒ completion_declined');
    assert.ok(String(second.message ?? '').includes('重新挂一张确认卡'), '★ declined 回执给出下一步');

    const countDeclined = (list) => list.filter((entry) => String(entry?.kind ?? '') === 'complete-requested'
        && String(entry?.request?.status ?? '') === 'declined').length;
    const countRequests = (list) => list.filter((entry) => String(entry?.kind ?? '') === 'complete-requested').length;
    const requestsBefore = countRequests(await w.env.ledger.history(sessionId));

    // 模型按回执去挂新卡；用户还没再看（同一句旧话还在）→ 再调两次 complete：
    //   陈旧的「还没完」不再算数 ⇒ pending_confirmation，且账本不增长。
    const third = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    const fourth = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.equal(third.status, 'pending_confirmation', `★★ 旧「还没完」不再被重读 ⇒ pending_confirmation（实际：${third.status}）`);
    assert.equal(fourth.status, 'pending_confirmation', '★ 再调一次仍是 pending_confirmation');
    const after = await w.env.ledger.history(sessionId);
    assert.equal(countDeclined(after), 1, '★★ 不新增 declined 申请条目');
    assert.equal(countRequests(after), requestsBefore + 1, '★ 只新增 1 条 pending 申请；重复调用不再增长');

    // 用户这次真的说「完成了」（晚于最近一次申请）⇒ 第一次同意就认，真的收尾。
    const a1 = w.nowClock() + 500;
    w.userSpokeAt.set(sessionId, a1);
    w.lastUserMessages.set(sessionId, '完成了');
    const fifth = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.equal(fifth.status, 'ok', `★★ 重新申请后用户说「完成了」⇒ 第一次就 ok（实际：${fifth.status}）`);
    assert.equal((await w.env.ledger.state(sessionId)).state, 'complete', '★ 状态「已完成」');
});

// ═══════════════════════════════════════════════════════════════════════════
// 0.5.3 第六轮（t14 复审 follow-up：R5-B 整句规则 / R5-A 整行选项归一化 + 回执）
// ═══════════════════════════════════════════════════════════════════════════

test('★ 0.5.3 第六轮 · R5-B：肯定词必须就是整句 —— 「完成了 README」「做完了这个文件」不算点头；端到端不关目标', async () => {
    // ① 句首肯定词 + 实义宾语 ⇒ 不算点头（既不是 approve，也不是 reject）。
    for (const said of [
        '完成了 README', '做完了这个文件', '完成了另一个任务', '可以收尾这个导出', '确认完成了 README',
        '完成了任务', '做完了今天的工作', '完成了文档的更新', '收尾了那个分支',
    ]) {
        assert.equal(
            completionReplyVerdict(said),
            '',
            `★★ 「${said}」句首是肯定词但后面跟着别的事 ⇒ 不算点头（实际：${completionReplyVerdict(said)}）`,
        );
    }
    // ② 真肯定仍算点头（肯定词就是整句 / 只跟语气·指代尾巴 / 逗号后是同义确认短语）。
    for (const said of [
        '完成了', '完成了。', '完成了！', '确认收尾', '确认完成', '可以收尾', '可以收尾了', '可以完成了',
        '收尾吧', '收工吧', '结束吧', '就这样吧', '结束吧！', '收尾吧！', '完成了啦', '完成了它', '完成了，没问题了',
        '完成了，没有别的了', '确认收尾了',
    ]) {
        assert.equal(completionReplyVerdict(said), 'approve', `★ 「${said}」是真正的肯定 ⇒ 仍须 approve`);
    }
    // ③ 否定仍 reject。
    assert.equal(completionReplyVerdict('还没完'), 'reject', '★ 否定优先');
    assert.equal(completionReplyVerdict('完成了，但还有活没干完'), 'reject', '★ 否定优先');

    // ④ 端到端（受控时钟 + 真接线）：用户只是汇报别的事 ⇒ 目标不许被关。
    const w = realWiring({ clock: 130_000 });
    const sessionId = 's-r5b-object';
    w.sessionId = sessionId;
    const exec = await declareAndAccept(w.env, sessionId);
    const first = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.equal(first.status, 'pending_confirmation', '★ 回合 1：申请完成');

    let spoke = w.nowClock() + 500;
    for (const said of ['完成了 README', '做完了这个文件', '完成了另一个任务']) {
        spoke += 1000;
        w.userSpokeAt.set(sessionId, spoke);
        w.lastUserMessages.set(sessionId, said);
        const again = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
        assert.equal(again.status, 'pending_confirmation', `★★ 「${said}」⇒ 仍 pending_confirmation（实际：${again.status}）`);
        assert.equal(again.confirmed, false, `★★ 「${said}」不许 confirmed=true`);
        assert.equal((await w.env.ledger.state(sessionId)).state, 'active', `★★ 「${said}」后目标仍是「进行中」`);
        assert.equal(await countKind(w.env.ledger, sessionId, 'complete'), 0, `★★ 「${said}」后账本里不许有完成记录`);
        const entries = await w.env.ledger.history(sessionId);
        assert.equal(
            entries.some((one) => one?.userApproved !== undefined),
            false,
            `★★ 「${said}」后账本里不许出现 userApproved 假凭据`,
        );
    }

    // ⑤ 对照：同一目标，用户真的说「完成了」⇒ 才收尾（第一次同意就认，R3-F2 不回归）。
    const approveAt = spoke + 1000;
    w.userSpokeAt.set(sessionId, approveAt);
    w.lastUserMessages.set(sessionId, '完成了');
    const done = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.equal(done.status, 'ok', `★ 对照：真说「完成了」⇒ ok（实际：${done.status}）`);
    assert.equal((await w.env.ledger.state(sessionId)).state, 'complete', '★ 状态「已完成」');
    const doneEntry = (await w.env.ledger.history(sessionId))
        .filter((one) => String(one?.kind ?? '') === 'complete').slice(-1)[0];
    assert.equal(doneEntry?.userApproved?.at, approveAt, '★ 凭据时刻 = 那一句「完成了」的时刻');
    assert.ok(String(doneEntry?.userApproved?.question ?? '').includes('要不要现在收尾'), '★ 凭据里记着问的是什么（确认卡面）');
});

test('★ 0.5.3 第六轮 · R5-A：整行卡面选项两侧对称认得出 + 回执写清两个选项的字（来自常量）', async () => {
    const approveLine = '· 确认收尾 —— 我把目标标成「已完成」，自动续跑随之停下。';
    const rejectLine = '· 还没完 —— 目标保持「进行中」，我接着做，自动续跑会恢复。';
    // ① 归一化：去行首「· 」、截「—— 说明」；短选项字原样；备注（；之后）留着。
    assert.equal(normalizeCompletionCardAnswer(approveLine), '确认收尾', '★ 整行「确认收尾」⇒ 归一化成选项字');
    assert.equal(normalizeCompletionCardAnswer(rejectLine), '还没完', '★ 整行「还没完」⇒ 归一化成选项字');
    assert.equal(normalizeCompletionCardAnswer('确认收尾'), '确认收尾', '★ 短选项字原样');
    const approveDesc = approveLine.split(' —— ')[1];
    assert.equal(normalizeCompletionCardAnswer(`• 确认收尾 —— ${approveDesc}`), '确认收尾', '★「•」行首符号也去');
    assert.equal(normalizeCompletionCardAnswer(`- 确认收尾 —— ${approveDesc}`), '确认收尾', '★「-」行首符号也去');
    assert.equal(normalizeCompletionCardAnswer(`· 确认收尾 —— ${approveDesc}；做完了没`), '确认收尾；做完了没', '★「；」之后是用户备注，要留着');
    // ② 归一化之后还是同一把尺：整行同意 ⇒ approve；整行拒绝 ⇒ reject；整行同意 + 反问备注 ⇒ 不算点头。
    assert.equal(completionReplyVerdict(normalizeCompletionCardAnswer(approveLine)), 'approve', '★ 整行「确认收尾」⇒ approve');
    assert.equal(completionReplyVerdict(normalizeCompletionCardAnswer(rejectLine)), 'reject', '★ 整行「还没完」⇒ reject');
    assert.equal(completionReplyVerdict(normalizeCompletionCardAnswer(`· 确认收尾 —— ${approveDesc}；做完了没`)), '', '★★ 点了同意但备注写反问句 ⇒ 不算点头（R4-F1 不回归）');
    assert.equal(completionReplyVerdict(normalizeCompletionCardAnswer('· 确认完成了 README')), '', '★★ 归一化不会把「确认完成了 README」认成点头（R5-B 整句规则）');
    assert.equal(COMPLETION_CONFIRM_OPTION_APPROVE, '确认收尾', '★ 派生常量 COMPLETION_CONFIRM_OPTION_APPROVE = 卡面行首词');
    assert.equal(COMPLETION_CONFIRM_OPTION_REJECT, '还没完', '★ 派生常量 COMPLETION_CONFIRM_OPTION_REJECT = 卡面行首词');

    // ③ 回执写清两个选项的字（来自常量，不手写）。
    const env = makeEnv({ confirm: 'pending' });
    const sessionId = 's-r5a-receipt';
    const exec = await declareAndAccept(env, sessionId);
    const pendingResult = await env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.equal(pendingResult.status, 'pending_confirmation', '★ 先拿 pending 回执');
    const pendingMsg = String(pendingResult.message ?? '');
    assert.ok(pendingMsg.includes(`同意 = 「${COMPLETION_CONFIRM_OPTION_APPROVE}」`), '★★ pending 回执要写出同意选项的字（来自 COMPLETION_CONFIRM_OPTION_APPROVE）');
    assert.ok(pendingMsg.includes(`拒绝 = 「${COMPLETION_CONFIRM_OPTION_REJECT}」`), '★★ pending 回执要写出拒绝选项的字（来自 COMPLETION_CONFIRM_OPTION_REJECT）');
    assert.ok(pendingMsg.includes('label'), '★ pending 回执点明这是选项的 label');

    // ④ 端到端：整行 approve（模型把整行当 option.label）⇒ ok；整行 reject ⇒ declined。
    const w = realWiring({ clock: 150_000 });
    const cardSession = 's-r5a-whole-line-card';
    w.sessionId = cardSession;
    const cardExec = await declareAndAccept(w.env, cardSession);
    const first = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, cardExec);
    assert.equal(first.status, 'pending_confirmation', '★ 回合 1：申请完成');
    const c1 = w.nowClock() + 500;
    pushAnsweredCard(w, { callId: 'card-whole-line-no', answer: rejectLine, answeredAt: c1 });
    const second = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, cardExec);
    assert.equal(second.status, 'completion_declined', `★★ 整行「· 还没完 —— …」⇒ declined（实际：${second.status}）`);

    // 同一目标：新挂一张卡，用户点整行「· 确认收尾 —— …」⇒ ok（以前 pending + 诊断，目标关不掉）。
    const c2 = w.nowClock() + 500;
    pushAnsweredCard(w, { callId: 'card-whole-line-yes', answer: approveLine, answeredAt: c2 });
    const third = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, cardExec);
    assert.equal(third.status, 'ok', `★★ 整行「· 确认收尾 —— …」⇒ ok（实际：${third.status}）`);
    assert.equal((await w.env.ledger.state(cardSession)).state, 'complete', '★ 状态「已完成」');
    assert.equal(await countKind(w.env.ledger, cardSession, 'complete'), 1, '★ 一条完成记录');
    const done = (await w.env.ledger.history(cardSession))
        .filter((one) => String(one?.kind ?? '') === 'complete').slice(-1)[0];
    assert.equal(done?.userApproved?.at, c2, '★ 凭据时刻 = 点卡时刻');
    assert.ok(String(done?.userApproved?.question ?? '').includes('要不要现在收尾'), '★ 凭据里记着问的是什么（确认卡面）');

    // ⑤ declined 回执也写清两个选项的字（来自常量）。
    const w2 = realWiring({ clock: 170_000 });
    const session2 = 's-r5a-declined-receipt';
    w2.sessionId = session2;
    const e2 = await declareAndAccept(w2.env, session2);
    const p2 = await w2.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, e2);
    assert.equal(p2.status, 'pending_confirmation', '★ 先拿到 pending');
    const c3 = w2.nowClock() + 500;
    pushAnsweredCard(w2, { callId: 'card-whole-line-decline', answer: rejectLine, answeredAt: c3 });
    const declined = await w2.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, e2);
    assert.equal(declined.status, 'completion_declined', '★ 整行「还没完」⇒ declined');
    const declinedMsg = String(declined.message ?? '');
    assert.ok(declinedMsg.includes(`同意 = 「${COMPLETION_CONFIRM_OPTION_APPROVE}」`), '★★ declined 回执也写出同意选项的字（来自常量）');
    assert.ok(declinedMsg.includes(`拒绝 = 「${COMPLETION_CONFIRM_OPTION_REJECT}」`), '★★ declined 回执也写出拒绝选项的字（来自常量）');
});

// ═══════════════════════════════════════════════════════════════════════════
// 0.5.3 第七轮（t17 复审 follow-up R6-A）：归一化只截插件已知说明原文
// ═══════════════════════════════════════════════════════════════════════════

test('★ 0.5.3 第七轮 · R6-A：归一化只截插件已知说明原文 —— 用户自己写的「确认收尾 —— 但还有活没干完」不得算点头', async () => {
    const approveLine = '· 确认收尾 —— 我把目标标成「已完成」，自动续跑随之停下。';
    const rejectLine = '· 还没完 —— 目标保持「进行中」，我接着做，自动续跑会恢复。';
    const approveDesc = approveLine.split(' —— ')[1];
    const rejectDesc = rejectLine.split(' —— ')[1];

    // ① 插件自己写入的整行选项（说明原文逐字一致）⇒ 两侧仍对称识别（R5-A 不回归）。
    assert.equal(normalizeCompletionCardAnswer(approveLine), '确认收尾', '★ 整行「确认收尾」+ 插件说明原文 ⇒ 只留选项字');
    assert.equal(normalizeCompletionCardAnswer(rejectLine), '还没完', '★ 整行「还没完」+ 插件说明原文 ⇒ 只留选项字');
    assert.equal(normalizeCompletionCardAnswer(approveLine.replace(/^·\s*/u, '')), '确认收尾', '★ 无行首「· 」的整行也认');
    assert.equal(normalizeCompletionCardAnswer(`• 确认收尾 —— ${approveDesc}`), '确认收尾', '★「•」行首也认');
    assert.equal(completionReplyVerdict(normalizeCompletionCardAnswer(approveLine)), 'approve', '★ 整行插件选项「确认收尾」⇒ approve');
    assert.equal(completionReplyVerdict(normalizeCompletionCardAnswer(rejectLine)), 'reject', '★ 整行插件选项「还没完」⇒ reject');
    assert.equal(completionReplyVerdict(normalizeCompletionCardAnswer(`· 确认收尾 —— ${approveDesc}；做完了没`)), '', '★★ 整行插件选项 + 备注「；做完了没」⇒ 仍非点头');

    // ② 用户自己写的「—— …」**保留**、参与判定 —— 绝对不能被截成「确认收尾」。
    for (const own of [
        '确认收尾 —— 但还有活没干完',
        '· 确认收尾 —— 但还有活没干完',
        '确认收尾——但还有活没干完',
        `· 确认收尾 —— ${approveDesc}但还有活没干完`,
        '确认收尾 —— 等我确认一下',
    ]) {
        const norm = normalizeCompletionCardAnswer(own);
        assert.notEqual(norm, '确认收尾', `★★ 用户自己写的「—— …」不得被截掉：${own}（实际归一化：${norm}）`);
        assert.notEqual(completionReplyVerdict(norm), 'approve', `★★ 「${own}」不得判 approve（实际：${completionReplyVerdict(norm)}）`);
    }
    // ★ 未归一化时原判定是 reject（否定词「还有」优先）⇒ 修复后仍 reject（用户明明打了折扣）。
    assert.equal(normalizeCompletionCardAnswer('确认收尾 —— 但还有活没干完'), '确认收尾 —— 但还有活没干完', '★ 自定义「—— …」原样保留');
    assert.equal(completionReplyVerdict(normalizeCompletionCardAnswer('确认收尾 —— 但还有活没干完')), 'reject', '★★ 「确认收尾 —— 但还有活没干完」仍判 reject（否定优先）');
    // ★ 自定义「—— 等我确认一下」既不是点头也不是拒绝 ⇒ ''（不算点头）。
    assert.equal(completionReplyVerdict(normalizeCompletionCardAnswer('确认收尾 —— 等我确认一下')), '', '★★ 「确认收尾 —— 等我确认一下」不算点头');

    // ③ 端到端（受控时钟 + 真接线）：卡自定义输入「确认收尾 —— 但还有活没干完」⇒ 不得关目标。
    const w = realWiring({ clock: 190_000 });
    const sessionId = 's-r6a-custom-dash';
    w.sessionId = sessionId;
    const exec = await declareAndAccept(w.env, sessionId);
    const first = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.equal(first.status, 'pending_confirmation', '★ 回合 1：申请完成');

    const c1 = w.nowClock() + 500;
    pushAnsweredCard(w, { callId: 'card-custom-dash', answer: '确认收尾 —— 但还有活没干完', answeredAt: c1 });
    const second = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.notEqual(second.status, 'ok', '★★ 自定义「确认收尾 —— 但还有活没干完」⇒ 不得关目标');
    assert.equal(second.confirmed, false, '★★ 不许 confirmed=true');
    // 按设计拒绝：否定词优先 ⇒ reject ⇒ declined（目标继续进行中，没有收尾）。
    assert.equal(second.status, 'completion_declined', `★ 按设计拒绝（否定优先 ⇒ reject ⇒ completion_declined；实际：${second.status}）`);
    assert.equal(second.declined, true, '★ declined=true');
    assert.equal((await w.env.ledger.state(sessionId)).state, 'active', '★★ 目标仍「进行中」');
    assert.equal(await countKind(w.env.ledger, sessionId, 'complete'), 0, '★★ 账本里没有完成记录');
    const entries = await w.env.ledger.history(sessionId);
    assert.equal(entries.some((one) => one?.userApproved !== undefined), false, '★★ 没有 userApproved 假凭据');

    // 对照：同一目标，用户真的点了插件整行选项「· 确认收尾 —— <说明原文>」⇒ 才收尾。
    const c2 = w.nowClock() + 500;
    pushAnsweredCard(w, { callId: 'card-plugin-line', answer: approveLine, answeredAt: c2 });
    const third = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.equal(third.status, 'ok', `★ 对照：整行插件选项「· 确认收尾 —— <说明原文>」⇒ ok（实际：${third.status}）`);
    assert.equal((await w.env.ledger.state(sessionId)).state, 'complete', '★ 状态「已完成」');
    assert.equal(await countKind(w.env.ledger, sessionId, 'complete'), 1, '★ 一条完成记录');
    const done = (await w.env.ledger.history(sessionId))
        .filter((one) => String(one?.kind ?? '') === 'complete').slice(-1)[0];
    assert.equal(done?.userApproved?.at, c2, '★ 凭据时刻 = 点卡时刻');

    // ④ 整行插件拒绝选项 + 说明原文 ⇒ 仍 reject ⇒ declined（另一个目标的第二次申请）。
    const w2 = realWiring({ clock: 210_000 });
    const session2 = 's-r6a-plugin-reject-line';
    w2.sessionId = session2;
    const e2 = await declareAndAccept(w2.env, session2);
    const p1 = await w2.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, e2);
    assert.equal(p1.status, 'pending_confirmation', '★ 先申请完成');
    const c3 = w2.nowClock() + 500;
    pushAnsweredCard(w2, { callId: 'card-plugin-reject', answer: rejectLine, answeredAt: c3 });
    const no = await w2.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, e2);
    assert.equal(no.status, 'completion_declined', `★★ 整行插件选项「· 还没完 —— <说明原文>」⇒ declined（实际：${no.status}）`);
    assert.equal(await countKind(w2.env.ledger, session2, 'complete'), 0, '★ 没有完成记录');
    // 说明原文里确实带着卡面两句（防止测试里的 approveLine/rejectLine 与插件漂了）。
    assert.ok(approveDesc.includes('已完成'), '★ approveLine 的说明是卡面原文');
    assert.ok(rejectDesc.includes('进行中'), '★ rejectLine 的说明是卡面原文');
});

// ═══════════════════════════════════════════════════════════════════════════
// 0.5.3 真机修复（t23）：restart 的 native.status='resynced' 必须在输出 schema 的 enum 里
// ═══════════════════════════════════════════════════════════════════════════

test('★ 真机修复 t23：restart 重同步成功返回 native.status="resynced" —— 必须过得了宿主输出 schema 校验（改回必红）', async () => {
    // ★ 真机报错原文：tool "goal_lifecycle" returned invalid output: "value.native.status" must be one of ["completed","skipped","degraded"]
    //   根因：restart 在有 native-resync 记录时给的是 'resynced'，而输出 schema 的 enum 只抄了 complete 那一路的三个值。
    // ★ 这里按**宿主同一套规则**（assertMatchesSchema = 全仓唯一一份）真的校验返回值。
    const { assertMatchesSchema } = await import('./_schema-assert.mjs');

    // ① 声明与实现同源：schema 的 native.status enum 里有 'resynced'（也保留原来三个）。
    const probeTool = makeEnv({ confirm: 'none' }).lifecycle;
    const nativeStatusSchema = probeTool.output.schema.properties.native.properties.status;
    assert.ok(Array.isArray(nativeStatusSchema.enum), '★ native.status 必须是 enum 声明');
    for (const value of ['completed', 'skipped', 'degraded', 'resynced']) {
        assert.ok(nativeStatusSchema.enum.includes(value), `★★ native.status enum 必须包含「${value}」（实际：${JSON.stringify(nativeStatusSchema.enum)}）`);
    }

    // ② 端到端（真接线 + 原生同步有 record）：restart 的输出过 schema，且 native.status === 'resynced'。
    const w = realWiring({ clock: 220_000 });
    const sessionId = 's-t23-restart-resynced';
    w.sessionId = sessionId;
    const exec = await declareAndAccept(w.env, sessionId);
    const asked = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.equal(asked.status, 'pending_confirmation', '★ 先申请完成（等用户确认）');
    const clickAt = w.nowClock() + 500;
    pushAnsweredCard(w, { callId: 'card-t23-confirm', answer: '确认收尾', answeredAt: clickAt });
    const closed = await w.env.lifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, exec);
    assert.equal(closed.status, 'ok', `★ 用户点「确认收尾」后真的收尾（实际：${closed.status}）`);
    assert.equal(closed.native.status, 'completed', '★ complete 一路 native.status = completed');
    assertMatchesSchema(closed, w.env.lifecycle.output.schema, 'value');
    assert.equal((await w.env.ledger.state(sessionId)).state, 'complete', '★ 收尾后状态 complete');

    w.env.native.length = 0;
    const restarted = await w.env.lifecycle.execute({ action: 'restart', reason: '还有活没干完，重新开工' }, exec);
    assert.equal(restarted.status, 'ok', '★ restart 成功');
    assert.equal(restarted.state, 'active', '★ 恢复后「进行中」');
    assert.equal(restarted.restarted, true, '★ 回执标出这次是恢复');
    assert.equal(restarted.native.status, 'resynced', '★★ 原生同步成功（有 native-resync 记录）⇒ native.status = resynced');
    // ★★ 核心判据：返回值必须过得了**工具自己声明的**输出 schema（宿主就是这么判的；以前这里抛 invalid output）。
    assertMatchesSchema(restarted, w.env.lifecycle.output.schema, 'value');
    // 既有语义不变：账本 restart 留痕 + native-resync 记录、已打勾不丢、原生目标重新激活。
    const entries = await w.env.ledger.history(sessionId);
    const restarts = entries.filter((one) => String(one?.kind ?? '') === 'restart');
    assert.equal(restarts.length, 1, '★ 账本里有一条 restart 留痕');
    assert.equal(String(restarts[0]?.state ?? ''), 'active', '★ restart 条目的 state=active');
    assert.ok(entries.some((one) => String(one?.kind ?? '') === 'native-resync'), '★ 账本里有 native-resync 留痕');
    const accepts = entries.filter((one) => String(one?.kind ?? '') === 'accept');
    assert.ok(accepts.length >= 1, '★ 已打勾的验收条一条不丢');
    assert.ok(w.env.native.some((one) => one.op === 'sync'), '★ 原生目标被重新同步（重新激活）');
    assert.equal((await w.env.ledger.state(sessionId)).state, 'active', '★ 账本归约状态也是「进行中」');

    // ③ 不带 record 的两条路也仍过 schema：skipped（没接原生同步）/ degraded（complete 一路原生侧不可用）。
    const skippedDefs = buildGoalToolDefinitions({
        ledger: createLedger(memoryLedgerPort()),
        logger: SILENT,
        downgradeApproved: async () => false,
        userSpokeAtLookup: () => 0,
        // t32 高-1：没接确认通道只会申请完成（先挂着等你）⇒ 这里要造「已真正完成」的前置，给一条会点头的通道。
        confirmCompletion: CONFIRM_YES,
    });
    const skippedLifecycle = skippedDefs.find((one) => one.name === 'goal_lifecycle');
    const skippedMilestone = skippedDefs.find((one) => one.name === 'goal_milestone');
    const skipExec = { agent: { session: { id: 's-t23-skipped' } }, callId: 'c-skip' };
    await skippedLifecycle.execute({ action: 'declare', objective: '做完导出', milestones: [{ id: 'm1', title: 'M', acceptance: [{ id: 'a1', claim: 'A' }] }] }, skipExec);
    await skippedMilestone.execute({ action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', evidence: 'node --version' }, skipExec);
    await skippedLifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, skipExec);
    const skipClosed = await skippedLifecycle.execute({ action: 'complete', reason: COMPLETE_REASON }, skipExec);
    assert.equal(skipClosed.status, 'ok', '★ 无原生同步时 complete 仍 ok（用户确认后）');
    assert.equal(skipClosed.native.status, 'degraded', '★ 没接原生同步 ⇒ complete 的 native.status = degraded');
    assertMatchesSchema(skipClosed, skippedLifecycle.output.schema, 'value');
    const skipRestarted = await skippedLifecycle.execute({ action: 'restart', reason: '还有活没干完，重新开工' }, skipExec);
    assert.equal(skipRestarted.status, 'ok', '★ 无原生同步时 restart 仍 ok');
    assert.equal(skipRestarted.native.status, 'skipped', '★ 没有重同步记录 ⇒ restart 的 native.status = skipped');
    assertMatchesSchema(skipRestarted, skippedLifecycle.output.schema, 'value');
});

test('★ 真机修复 t23 · 反证：把 resynced 从 native.status enum 拿掉 ⇒ restart 的返回值过不了 schema（当场红）', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { execFileSync } = await import('node:child_process');
    const { fileURLToPath } = await import('node:url');
    const HERE = path.dirname(fileURLToPath(import.meta.url));
    const ROOT = path.resolve(HERE, '..');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-t23-'));
    try {
        fs.cpSync(path.join(ROOT, 'src'), path.join(dir, 'src'), { recursive: true });
        const toolsPath = path.join(dir, 'src', 'tools.js');
        const source = fs.readFileSync(toolsPath, 'utf8');
        // 变异：把 enum 改回真机出事时那一份（只有三个值，没有 resynced）。
        const before = "export const NATIVE_GOAL_OUTPUT_STATUSES = Object.freeze(['completed', 'skipped', 'degraded', 'resynced']);";
        const after = "export const NATIVE_GOAL_OUTPUT_STATUSES = Object.freeze(['completed', 'skipped', 'degraded']);";
        assert.ok(source.includes(before), '★ 变异锚点必须存在（NATIVE_GOAL_OUTPUT_STATUSES 的声明）');
        assert.notEqual(before, after, '★ 变异必须真的改动源码');
        fs.writeFileSync(toolsPath, source.replace(before, after), 'utf8');
        const driver = [
            "import { buildGoalToolDefinitions } from './src/tools.js';",
            "import { createLedger, memoryLedgerPort } from './src/ledger.js';",
            "import { assertMatchesSchema } from './test/_schema-assert.mjs';",
            'const ledger = createLedger(memoryLedgerPort());',
            'let phase = "";',
            'const nativeSync = {',
            '  enabled: true, resolveEnabled: () => ({ enabled: true, source: "default" }), describeSource: () => "root",',
            '  sync: async () => { phase = "active"; return { status: "created", phase: "active" }; },',
            '  readState: async () => (phase === "" ? null : { phase, id: "g1", revision: 1 }),',
            '  complete: async () => { phase = "complete"; return { status: "completed", phase: "complete" }; },',
            '};',
            'let confirmN = 0;',
            'const confirmCompletion = async () => { confirmN += 1; return (confirmN === 1',
            '  ? { confirmed: false, rejected: false, at: 0, quote: "", question: "" }',
            '  : { confirmed: true, rejected: false, at: Date.now() + 60000, quote: "确认收尾", question: "要不要现在收尾" }); };',
            'const defs = buildGoalToolDefinitions({ ledger, logger: { info(){}, warn(){}, debug(){}, error(){} }, nativeSync, downgradeApproved: async () => false, userSpokeAtLookup: () => 0, confirmCompletion });',
            "const lifecycle = defs.find((d) => d.name === 'goal_lifecycle'); const milestone = defs.find((d) => d.name === 'goal_milestone');",
            "const exec = { agent: { session: { id: 's-t23-mut' } }, callId: 'c' };",
            "await lifecycle.execute({ action: 'declare', objective: 'o', milestones: [{ id: 'm1', title: 'M', acceptance: [{ id: 'a1', claim: 'A' }] }] }, exec);",
            "await milestone.execute({ action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', evidence: 'node --version' }, exec);",
            "await lifecycle.execute({ action: 'complete', reason: '收尾：验收条目都判完了' }, exec);",
            "await lifecycle.execute({ action: 'complete', reason: '收尾：验收条目都判完了' }, exec);",
            "const restarted = await lifecycle.execute({ action: 'restart', reason: '还有活没干完，重新开工' }, exec);",
            'let schemaOk = true; let schemaError = "";',
            "try { assertMatchesSchema(restarted, lifecycle.output.schema, 'value'); } catch (e) { schemaOk = false; schemaError = String(e?.message ?? e); }",
            "process.stdout.write('\\n__READING__' + JSON.stringify({ status: restarted.status, nativeStatus: restarted.native?.status, schemaOk, schemaError }));",
        ].join('\n');
        fs.writeFileSync(path.join(dir, 'driver.mjs'), driver, 'utf8');
        // assertMatchesSchema 从临时目录的 test/ 里 import —— 复制一份过去。
        fs.mkdirSync(path.join(dir, 'test'), { recursive: true });
        fs.copyFileSync(path.join(ROOT, 'test', '_schema-assert.mjs'), path.join(dir, 'test', '_schema-assert.mjs'));
        const out = execFileSync(process.execPath, [path.join(dir, 'driver.mjs')], {
            cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000,
        });
        const at = String(out).indexOf('__READING__');
        assert.ok(at >= 0, `★ 变异副本必须跑出读数（实际输出：${String(out).slice(-400)}）`);
        const reading = JSON.parse(String(out).slice(at + '__READING__'.length).trim());
        assert.equal(reading.nativeStatus, 'resynced', '★ 变异后 restart 返回的 native.status 仍是 resynced');
        assert.equal(reading.schemaOk, false, '★★ 把 resynced 从 enum 拿掉后 ⇒ restart 的返回值过不了 schema（宿主会报 invalid output）⇒ 新用例当场红');
        assert.ok(String(reading.schemaError).includes('resynced'), '★ 报错点名 resynced 不在 enum 里');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
