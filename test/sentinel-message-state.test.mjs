/**
 * 检测内核 A · 消息生命周期（`src/message-state.js`）的单测。
 *
 * 覆盖施工总纲 §7 的全部口径：
 *   · §7.2 八种处理证据：每种至少一条，**任一条成立即 handled、都不成立才提醒**；
 *   · §7.3 纯应答豁免（去标点后 < 2 字，或「好 / 嗯 / 行 / 继续」这类）；
 *   · §7.4 同一句原话 30 分钟内不重复（**seen.json 跨进程读回仍生效**）；
 *   · §7.4 同一轮多条只产**一条**合并提醒（最多列 5 条，超出给计数）；
 *   · §7.4 提醒后 3 轮仍未处理 → 记 `queued` 且**不再重复提醒**；
 *   · §6.3 状态读写失败一律 fail-open；**不写老账本目录**。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createActivityCollector } from '../src/activity.js';
import {
    ESCALATE_TURNS,
    HANDLED_EVIDENCE_CHECKS,
    HANDLED_EVIDENCE_KINDS,
    MAX_QUOTE_CHARS,
    MESSAGE_STATES,
    UNHANDLED_REASON,
    REMINDER_MAX_ITEMS,
    REMINDER_MAX_TIMES_PER_SESSION,
    REMINDER_WINDOW_MS,
    MAX_CACHED_RECORDS_PER_SESSION,
    buildReminderText,
    checkHandlingEvidence,
    classifyMessageState,
    createMessageStateStore,
    evaluateHandlingEvidence,
    isPureAck,
    messageFingerprint,
    normalizeLedgerDelta,
    safeSessionFileName,
    sentinelStatePaths,
} from '../src/message-state.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根：本文件的临时状态目录全部落进它的 os-temp，退出时统一整根回收。
// 有些用例 rmSync 之后挂起的追加写会把目录重新建出来；整根回收在事件循环排空后执行，照样收干净。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/sentinel-message-state.test.mjs' });

const quiet = { debug() {}, info() {}, warn() {}, error() {} };

/** 一份「什么都没有」的活动对象（八条证据都不成立）。 */
const EMPTY_ACTIVITY = { tools: [], bodyFingerprint: '', bodyInjected: false, bodyNoAction: false };

/** 一份「模型说了话」的活动对象。 */
const BODY_ACTIVITY = { tools: [], bodyFingerprint: 'b-1-5', bodyInjected: false, bodyNoAction: false };

/** 造一块临时状态目录（每个用例一块，用完删）。 */
function makeStateDir() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-state-'));
}

/** 递归列出目录下的所有文件（相对路径）。 */
function walk(root, prefix = '') {
    const out = [];
    let entries = [];
    try {
        entries = fs.readdirSync(path.join(root, prefix), { withFileTypes: true });
    } catch {
        return out;
    }
    for (const entry of entries) {
        const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
        if (entry.isDirectory()) {
            out.push(...walk(root, relative));
        } else {
            out.push(relative);
        }
    }
    return out;
}

// ── §7.2 八种处理证据 ──────────────────────────────────────────────────────

test('★★ 八种处理证据每种至少一条，且互不串味', () => {
    assert.equal(HANDLED_EVIDENCE_KINDS.length, 8, '施工总纲 §7.2 就是八条');
    assert.deepEqual([...HANDLED_EVIDENCE_KINDS], [
        'body', 'tool', 'milestone', 'progress', 'debt', 'dispatch', 'question', 'no_action_needed',
    ]);
    for (const kind of HANDLED_EVIDENCE_KINDS) {
        assert.equal(typeof HANDLED_EVIDENCE_CHECKS[kind], 'function', `${kind} 要有判据`);
    }

    // ① 正文回答
    assert.equal(checkHandlingEvidence('body', { activity: BODY_ACTIVITY }), true);
    assert.equal(checkHandlingEvidence('body', { activity: EMPTY_ACTIVITY }), false);
    // ② 任何成功工具（失败的不算）
    assert.equal(checkHandlingEvidence('tool', { activity: { tools: [{ tool: 'ops_bash', ok: true }] } }), true);
    assert.equal(checkHandlingEvidence('tool', { activity: { tools: [{ tool: 'ops_bash', ok: false }] } }), false);
    // ③ 里程碑变化
    assert.equal(checkHandlingEvidence('milestone', { ledgerDelta: { kinds: ['accept'] } }), true);
    assert.equal(checkHandlingEvidence('milestone', { ledgerDelta: { kinds: ['amend'] } }), true);
    assert.equal(checkHandlingEvidence('milestone', { ledgerDelta: { kinds: ['milestone'] } }), false);
    // ④ 记了进展
    // ★★★ v5（0.5.0）/ P3-1：v5 把「记一次进展」归位到 **goal_note(action:"add")**（账本 kind='note'），
    //   老 `kind='milestone'` 不再产生 ⇒ 只认 milestone 等于这条证据路**永远不亮**。
    //   现在两条都认：新账本看 `note`，老账本看 `milestone`（读侧兼容）。
    assert.equal(checkHandlingEvidence('progress', { ledgerDelta: { kinds: ['note'] } }), true, '★ v5 的进展是 kind=note');
    assert.equal(checkHandlingEvidence('progress', { ledgerDelta: { kinds: ['milestone'] } }), true, '★ 老账本仍要算数');
    assert.equal(checkHandlingEvidence('progress', { ledgerDelta: { kinds: ['accept'] } }), false);
    // ⑤ 记了欠账
    assert.equal(checkHandlingEvidence('debt', { ledgerDelta: { kinds: ['owe'] } }), true);
    assert.equal(checkHandlingEvidence('debt', { ledgerDelta: { kinds: ['settle'] } }), true);
    assert.equal(checkHandlingEvidence('debt', { ledgerDelta: { kinds: ['accept'] } }), false);
    // ⑥ 派活
    assert.equal(checkHandlingEvidence('dispatch', { activity: { tools: [{ tool: 'team_create_task', dispatched: true }] } }), true);
    assert.equal(checkHandlingEvidence('dispatch', { activity: { tools: [{ tool: 'ops_bash', dispatched: false }] } }), false);
    // ⑦ 反问并挂起（提问工具 + 待答清单非空，两个都要）
    assert.equal(
        checkHandlingEvidence('question', { activity: { tools: [{ tool: 'goal_ask', ok: true }] }, pendingQuestions: ['q1'] }),
        true,
    );
    assert.equal(
        checkHandlingEvidence('question', { activity: { tools: [{ tool: 'goal_ask', ok: true }] }, pendingQuestions: [] }),
        false,
        '没挂起就不算「反问并挂起」',
    );
    // ⑧ 明确无需处理
    assert.equal(checkHandlingEvidence('no_action_needed', { activity: { ...EMPTY_ACTIVITY, bodyNoAction: true } }), true);
    assert.equal(checkHandlingEvidence('no_action_needed', { activity: EMPTY_ACTIVITY }), false);
});

test('★★ 任一条成立即 handled；都不成立才判「没处理」', () => {
    const none = evaluateHandlingEvidence({ activity: EMPTY_ACTIVITY, ledgerDelta: null, pendingQuestions: [] });
    assert.equal(none.handled, false);
    assert.equal(none.evidence, '');
    assert.deepEqual(none.evidences, []);

    const one = evaluateHandlingEvidence({ activity: BODY_ACTIVITY });
    assert.equal(one.handled, true);
    assert.equal(one.evidence, 'body');

    // 一条消息可能同时满足好几条（如「派了活」也「调了工具」）——都要如实报出来。
    const both = evaluateHandlingEvidence({ activity: { tools: [{ tool: 'team_create_task', ok: true, dispatched: true }] } });
    assert.equal(both.handled, true);
    assert.ok(both.evidences.includes('tool'));
    assert.ok(both.evidences.includes('dispatch'));
});

test('★★ 账本增量三种写法归一（条目数组 / kinds / 数字字段）', () => {
    // ★★★ v5（0.5.0）/ P3-1：计数表多了 **note** 这一格（v5 的「记一次进展」落 kind='note'），
    //   否则归一时会被丢掉、progress 证据路永远数不到。
    assert.deepEqual(normalizeLedgerDelta([{ kind: 'accept' }, { kind: 'owe' }]).counts, {
        accept: 1, amend: 0, milestone: 0, note: 0, owe: 1, settle: 0,
    });
    assert.deepEqual(normalizeLedgerDelta({ kinds: ['amend', 'settle'] }).counts, {
        accept: 0, amend: 1, milestone: 0, note: 0, owe: 0, settle: 1,
    });
    assert.deepEqual(normalizeLedgerDelta({ accepts: 2, milestones: 1 }).counts, {
        accept: 2, amend: 0, milestone: 1, note: 0, owe: 0, settle: 0,
    });
    // ★ note 也要能被三种写法数到（kinds / 数字字段）。
    assert.equal(normalizeLedgerDelta({ kinds: ['note'] }).counts.note, 1);
    assert.equal(normalizeLedgerDelta({ notes: 3 }).counts.note, 3);
    assert.equal(normalizeLedgerDelta([{ kind: 'note' }, { kind: 'note' }]).counts.note, 2);
    assert.deepEqual(normalizeLedgerDelta(null).counts, {
        accept: 0, amend: 0, milestone: 0, note: 0, owe: 0, settle: 0,
    });
});

test('★★ 状态机：纯应答 → no_action；派活且有在跑的任务 → deferred', () => {
    assert.deepEqual([...MESSAGE_STATES], ['received', 'handled', 'no_action', 'queued', 'deferred', 'closed']);
    assert.equal(classifyMessageState({ evidence: { handled: true, evidence: 'body' }, pureAck: true }), 'no_action');
    assert.equal(classifyMessageState({ evidence: { handled: true, evidence: 'body' } }), 'handled');
    assert.equal(classifyMessageState({ evidence: { handled: false } }), 'received');
    assert.equal(
        classifyMessageState({ evidence: { handled: true, evidence: 'dispatch' }, pendingTasks: [{ id: 't1' }] }),
        'deferred',
    );
});

// ── §7.3 纯应答豁免 ────────────────────────────────────────────────────────

test('★★ 纯应答豁免（去标点后 < 2 字或「好/嗯/行/继续」这类）不提醒', () => {
    for (const ack of ['好', '嗯', '行', '继续', '好的', '好的。', '嗯嗯', '行吧', '收到', 'OK', '👌', '。。。', '  ']) {
        assert.equal(isPureAck(ack), true, `「${ack}」应当算纯应答`);
    }
    for (const real of ['帮我把周报发给张三', '继续做刚才那件事', '好的收到那我先走了', '把进度同步一下']) {
        assert.equal(isPureAck(real), false, `「${real}」不该算纯应答`);
    }

    const dir = makeStateDir();
    const store = createMessageStateStore({ stateDir: dir, logger: quiet, now: () => 1000 });
    const result = store.settleTurn({
        sessionId: 's1',
        turnNo: 1,
        at: 1000,
        quotes: ['好', '嗯嗯', '继续'],
        activity: EMPTY_ACTIVITY,
    });
    assert.equal(result.reminder, null, '纯应答不许提醒');
    assert.equal(result.noAction.length, 3, '三条都记成 no_action');
    fs.rmSync(dir, { recursive: true, force: true });
});

test('★★ 纯应答豁免：英文常见应答（整句匹配；带后续要求的句子不算）', () => {
    for (const ack of [
        'got it', 'Got it!', 'I got it.', 'sure', 'Sure.', 'alright', 'all right',
        'sounds good', 'Sounds good!', 'looks good', 'continue', 'Continue.',
        'go ahead', 'go on', 'keep going', 'understood', 'I see', 'I see.',
        'noted', 'cool', 'fair enough', 'makes sense', 'thank you!',
        'Thank you very much.', 'thx', 'yep', 'no problem',
    ]) {
        assert.equal(isPureAck(ack), true, `「${ack}」应当算英文纯应答`);
    }
    for (const real of [
        'got it, now fix the export report',
        'sure, please also update the docs',
        'go ahead and deploy the export report',
        'I see the problem, fix it',
        'noted, add a test for that',
        'continue with the next milestone',
        'looks good but change the header',
        'understood the issue, please fix it',
        '好的收到那我先走了',
        '帮我把周报发给张三',
    ]) {
        assert.equal(isPureAck(real), false, `「${real}」不该算纯应答`);
    }
    // 原口径保留：去标点后 < 2 字仍直接豁免。
    assert.equal(isPureAck('k'), true);
    assert.equal(isPureAck('？'), true);
});

// ── §7.4 去重 / 合并 / 升级 ────────────────────────────────────────────────

test('★★ 同一句原话 30 分钟内不重复提醒', () => {
    const dir = makeStateDir();
    let clock = 1000;
    const store = createMessageStateStore({ stateDir: dir, logger: quiet, now: () => clock });

    const first = store.settleTurn({
        sessionId: 's1', turnNo: 1, at: clock, quotes: ['帮我把周报发给张三'], activity: EMPTY_ACTIVITY,
    });
    assert.ok(first.reminder, '第一次必须提醒');
    assert.equal(first.reminder.items.length, 1);

    // 同一句，隔 10 分钟又说一遍 → 不重复提醒（30 分钟窗口内）。
    clock = 1000 + 10 * 60 * 1000;
    const second = store.settleTurn({
        sessionId: 's1', turnNo: 2, at: clock, quotes: ['帮我把周报发给张三'], activity: EMPTY_ACTIVITY,
    });
    assert.equal(second.reminder, null, '30 分钟内同一句不许再提醒');

    // 隔 31 分钟再说一遍 → 算新的一次交代，可以再提醒。
    clock = 1000 + 31 * 60 * 1000;
    const third = store.settleTurn({
        sessionId: 's1', turnNo: 3, at: clock, quotes: ['帮我把周报发给张三'], activity: EMPTY_ACTIVITY,
    });
    assert.ok(third.reminder, '窗口外必须还能再提醒（永久静音等于把提示通道焊死）');

    fs.rmSync(dir, { recursive: true, force: true });
});

test('★★ seen.json 跨进程读回仍然生效（新实例照样不重复提醒）', () => {
    const dir = makeStateDir();
    const clock = 1000;

    const before = createMessageStateStore({ stateDir: dir, logger: quiet, now: () => clock });
    const first = before.settleTurn({
        sessionId: 's1', turnNo: 1, at: clock, quotes: ['帮我把周报发给张三'], activity: EMPTY_ACTIVITY,
    });
    assert.ok(first.reminder);
    assert.ok(fs.existsSync(path.join(dir, 'sentinel', 'seen.json')), '去重表必须落盘');

    // —— 模拟进程重启：全新的仓库实例，只共享磁盘 ——
    const after = createMessageStateStore({ stateDir: dir, logger: quiet, now: () => clock });
    const again = after.settleTurn({
        sessionId: 's1', turnNo: 1, at: clock, quotes: ['帮我把周报发给张三'], activity: EMPTY_ACTIVITY,
    });
    assert.equal(again.reminder, null, '重启后同一句原话不许再提醒一次');

    fs.rmSync(dir, { recursive: true, force: true });
});

test('★★ 同一轮多条只产一条合并提醒，最多列 5 条，超出给计数', () => {
    const dir = makeStateDir();
    const store = createMessageStateStore({ stateDir: dir, logger: quiet, now: () => 1000 });
    const quotes = ['第一句', '第二句', '第三句', '第四句', '第五句', '第六句', '第七句'];
    const result = store.settleTurn({
        sessionId: 's1', turnNo: 1, at: 1000, quotes, activity: EMPTY_ACTIVITY,
    });
    assert.ok(result.reminder, '七条未处理必须提醒');
    assert.equal(result.reminder.items.length, REMINDER_MAX_ITEMS, '最多列 5 条');
    assert.equal(result.reminder.extra, 2, '超出的两条只给计数');
    const lines = result.reminder.text.split('\n').filter((line) => /^\d+\. 「/.test(line));
    assert.equal(lines.length, REMINDER_MAX_ITEMS, '文案里也只能列 5 条');
    assert.ok(result.reminder.text.includes('另有 2 句'), '文案要给出超出条数');
    fs.rmSync(dir, { recursive: true, force: true });
});

test('★★ 提醒后 3 轮仍未处理 → 记 queued，且不再重复提醒', () => {
    const dir = makeStateDir();
    let clock = 1000;
    const store = createMessageStateStore({ stateDir: dir, logger: quiet, now: () => clock });

    const first = store.settleTurn({
        sessionId: 's1', turnNo: 1, at: clock, quotes: ['帮我把周报发给张三'], activity: EMPTY_ACTIVITY,
    });
    assert.ok(first.reminder, '第一轮要提醒');

    for (let turn = 2; turn <= 1 + ESCALATE_TURNS - 1; turn += 1) {
        clock = 1000 + turn * 1000;
        const middle = store.settleTurn({ sessionId: 's1', turnNo: turn, at: clock, activity: EMPTY_ACTIVITY });
        assert.equal(middle.reminder, null, `第 ${turn} 轮不许重复提醒`);
        assert.equal(middle.escalated.length, 0, `第 ${turn} 轮还不该升级`);
    }

    clock = 1000 + (1 + ESCALATE_TURNS) * 1000;
    const last = store.settleTurn({ sessionId: 's1', turnNo: 1 + ESCALATE_TURNS, at: clock, activity: EMPTY_ACTIVITY });
    assert.equal(last.escalated.length, 1, '提醒后 3 轮仍未处理要升级');
    assert.equal(last.escalated[0].state, 'queued', '升级后的状态是 queued');
    assert.equal(last.reminder, null, '升级之后不再重复吵');

    // 再往后也不许再提醒（记录已经是 queued）。
    clock += 1000;
    const after = store.settleTurn({ sessionId: 's1', turnNo: 9, at: clock, activity: EMPTY_ACTIVITY });
    assert.equal(after.reminder, null, 'queued 之后永远不再提醒');

    fs.rmSync(dir, { recursive: true, force: true });
});

test('★★ 续作证据：提醒后模型在同一件事上继续动手 ⇒ 记 handled，不误升级 queued', () => {
    const dir = makeStateDir();
    let clock = 1000;
    const store = createMessageStateStore({ stateDir: dir, logger: quiet, now: () => clock });

    const first = store.settleTurn({
        sessionId: 's1', turnNo: 1, at: clock, quotes: ['帮我把周报发给张三'], activity: EMPTY_ACTIVITY,
    });
    assert.ok(first.reminder, '第一轮要提醒');

    // 第二轮：**没有新用户消息**，但模型动手了（正文回答）⇒ 上一条算处理过。
    clock = 2000;
    const second = store.settleTurn({
        sessionId: 's1', turnNo: 2, at: clock, quotes: [], activity: BODY_ACTIVITY,
    });
    assert.equal(second.continued.length, 1, '续作证据要把上一条销账');
    assert.equal(second.continued[0].state, 'handled');
    assert.equal(second.escalated.length, 0, '销了账就不该再升级');

    // 第三、四轮：早就销账了 ⇒ 永远不升级、也不再提醒。
    clock = 5000;
    const later = store.settleTurn({ sessionId: 's1', turnNo: 4, at: clock, quotes: [], activity: EMPTY_ACTIVITY });
    assert.equal(later.escalated.length, 0, '销账之后不该再升级成 queued');
    assert.equal(later.reminder, null);

    fs.rmSync(dir, { recursive: true, force: true });
});

test('★★ 同一句再说一遍并被处理 ⇒ 旧的那条也跟着销账', () => {
    const dir = makeStateDir();
    let clock = 1000;
    const store = createMessageStateStore({ stateDir: dir, logger: quiet, now: () => clock });

    store.settleTurn({
        sessionId: 's1', turnNo: 1, at: clock, quotes: ['帮我把周报发给张三'], activity: EMPTY_ACTIVITY,
    });
    // 第二轮：**同一句**又说了一遍（用户催了一次），模型这回动手了。
    clock = 2000;
    const second = store.settleTurn({
        sessionId: 's1', turnNo: 2, at: clock, quotes: ['帮我把周报发给张三'], activity: BODY_ACTIVITY,
    });
    assert.equal(second.continued.length, 1, '同一句的事，这一轮动手了 ⇒ 旧账销掉');
    assert.equal(second.escalated.length, 0, '销了账就不该升级');

    clock = 1000 + (1 + ESCALATE_TURNS) * 1000;
    const later = store.settleTurn({ sessionId: 's1', turnNo: 1 + ESCALATE_TURNS, at: clock, quotes: [], activity: EMPTY_ACTIVITY });
    assert.equal(later.escalated.length, 0, '销账之后不再升级成 queued');

    fs.rmSync(dir, { recursive: true, force: true });
});

test('★★ 反证：有新用户消息的回合，处理动作不算到旧消息头上', () => {    const dir = makeStateDir();
    let clock = 1000;
    const store = createMessageStateStore({ stateDir: dir, logger: quiet, now: () => clock });

    store.settleTurn({
        sessionId: 's1', turnNo: 1, at: clock, quotes: ['帮我把周报发给张三'], activity: EMPTY_ACTIVITY,
    });
    // 第二轮来了**新消息** ⇒ 这一轮的处理动作是冲着新消息去的，旧消息不算被处理。
    clock = 2000;
    const second = store.settleTurn({
        sessionId: 's1', turnNo: 2, at: clock, quotes: ['再帮我看看日志'], activity: BODY_ACTIVITY,
    });
    assert.equal(second.continued.length, 0, '有新消息的回合不能销旧账');
    assert.equal(second.handled.length, 1, '新消息自己算处理过');

    // 于是旧消息仍然欠着 → 到点照常升级成 queued（这才是真未完结）。
    clock = 1000 + (1 + ESCALATE_TURNS) * 1000;
    const last = store.settleTurn({ sessionId: 's1', turnNo: 1 + ESCALATE_TURNS, at: clock, quotes: [], activity: EMPTY_ACTIVITY });
    assert.equal(last.escalated.length, 1, '真没被处理的消息该升级成 queued');
    assert.equal(last.escalated[0].state, 'queued');

    fs.rmSync(dir, { recursive: true, force: true });
});

test('★★ 反问证据：待答清单没注入 ⇒ 降级按「反问即挂起」处理（不制造误报）', () => {
    const asked = { tools: [{ tool: 'goal_ask', ok: true }] };
    assert.equal(checkHandlingEvidence('question', { activity: asked }), true, '没注入清单也要认「反问」');
    assert.equal(checkHandlingEvidence('question', { activity: asked, pendingQuestions: [] }), false, '注入了空清单 = 真知道没挂起');
    assert.equal(checkHandlingEvidence('question', { activity: asked, pendingQuestions: ['q1'] }), true);
    assert.equal(checkHandlingEvidence('question', { activity: { tools: [{ tool: 'goal_ask', ok: false }] }, pendingQuestions: ['q1'] }), false, '提问工具失败不算挂起');
});

test('★★ 消息状态文件跨实例读回仍然生效（重启后账还在）', async () => {
    const dir = makeStateDir();
    const before = createMessageStateStore({ stateDir: dir, logger: quiet, now: () => 1000 });
    before.settleTurn({
        sessionId: 's1', turnNo: 1, at: 1000, quotes: ['帮我把周报发给张三'], activity: EMPTY_ACTIVITY,
    });
    // ★★ t87：消息状态改成**异步**写（唯一封顶写入口）——「被接受」≠「已落盘」，
    //   跨实例读之前必须先等它落盘（否则新实例读到的是空文件）。
    await before.flushMessages();

    const after = createMessageStateStore({ stateDir: dir, logger: quiet, now: () => 2000 });
    const records = after.listRecords('s1');
    assert.ok(records.length >= 1, '重启后消息状态要从磁盘读回来');
    assert.equal(records[0].fingerprint, messageFingerprint('帮我把周报发给张三'));
    assert.equal(records[0].state, 'received');
    assert.ok(records[0].remindedAtTurn > 0, '提醒过这件事也要记得住（重启后不再重复吵）');

    fs.rmSync(dir, { recursive: true, force: true });
});

test('★★ 状态记录落盘到 sentinel/messages/<会话id>.jsonl（一条消息一行）', async () => {
    const dir = makeStateDir();
    const store = createMessageStateStore({ stateDir: dir, logger: quiet, now: () => 1000 });
    store.settleTurn({
        sessionId: 's1', turnNo: 1, at: 1000, quotes: ['帮我把周报发给张三'], activity: EMPTY_ACTIVITY,
    });
    // ★★ t87：写是**异步**的 ⇒ 读文件之前先 flush（断言一条没松）。
    await store.flushMessages();
    const file = path.join(dir, 'sentinel', 'messages', 's1.jsonl');
    assert.ok(fs.existsSync(file), '状态文件必须在 sentinel/messages/ 下面');
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '');
    assert.ok(lines.length >= 1, '至少要写一行');
    const parsed = JSON.parse(lines[0]);
    assert.equal(parsed.sessionId, 's1');
    assert.equal(parsed.state, 'received');
    assert.ok(parsed.fingerprint, '要留指纹');
    assert.equal(typeof parsed.quote, 'string', '要留一点原话（提醒要列给用户看）');
    assert.ok(parsed.quote.length <= MAX_QUOTE_CHARS, '原话要截断');
    fs.rmSync(dir, { recursive: true, force: true });
});

test('★★ t87：消息状态文件走**唯一封顶写入口**（不再有同步无上限追加）', async () => {
    const source = fs.readFileSync(new URL('../src/message-state.js', import.meta.url), 'utf8');
    // ★ 只查**调用**（注释里可以提到旧名字：t93 要求把「改动前是无上限同步追加」写准）。
    assert.doesNotMatch(source, /\bfs\.appendFileSync\s*\(/, '★★ 消息状态文件不许再无上限同步追加（会长到把磁盘写满）');
    assert.doesNotMatch(source, /import\s*\{[^}]*appendFileSync[^}]*\}/, '★★ 也不许再 import 它');
    assert.match(source, /appendBoundedLine/, '★★ 必须走 state-route.js 的唯一封顶写入口');
    const { LOG_MAX_BYTES, LOG_KEEP_FILES } = await import('../src/' + 'state-' + 'route.js');
    assert.equal(LOG_MAX_BYTES, 10 * 1024 * 1024, '★★ 封顶口径 = 全仓口径 10MB');
    assert.equal(LOG_KEEP_FILES, 3, '★★ 轮转保留 3 份');
});

test('★★ t87：封顶轮转 ⇒ 只丢最老的记录，**刚写的那条一定在**（去重语义不被打乱）', async () => {
    const dir = makeStateDir();
    // ★ 用一条超大原话把文件顶过 10MB 的封顶线（封顶口径 = 全仓的 10MB）。
    const store = createMessageStateStore({
        stateDir: dir,
        logger: quiet,
        now: () => 1000,
        maxQuoteChars: 11 * 1024 * 1024,
    });
    store.settleTurn({
        sessionId: 's1', turnNo: 1, at: 1000, quotes: ['x'.repeat(11 * 1024 * 1024)], activity: EMPTY_ACTIVITY,
    });
    await store.flushMessages();
    store.settleTurn({
        sessionId: 's1', turnNo: 2, at: 2000, quotes: ['第二条'], activity: EMPTY_ACTIVITY,
    });
    await store.flushMessages();

    const file = path.join(dir, 'sentinel', 'messages', 's1.jsonl');
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '');
    assert.ok(lines.length >= 1, '★ 轮转后主文件里还有内容');
    const newest = JSON.parse(lines[lines.length - 1]);
    assert.equal(newest.turnNo, 2, '★★ 刚写的那条一定在（轮转只丢最老的）');
    assert.equal(newest.quote, '第二条', '★★ 主文件最后一行就是最新那条');
    // ★★ t98：当前文件本身就是**超大**（> 封顶）⇒ 轮转时**直接丢弃**，不保留成 .1 占位。
    assert.ok(!fs.existsSync(file + '.1'), '★★ 历史超大文件在轮转时被直接丢弃（t98 的新口径：不留成 .1）');
    assert.ok(
        fs.statSync(file).size <= 12 * 1024 * 1024,
        '★ 主文件没有一路涨到几十 MB（封顶真的生效了）',
    );
    // ★★ 去重/状态语义不受影响：内存里两条记录都还在（轮转只动文件，不动判定状态）。
    assert.ok(store.listRecords('s1').length >= 2, '★★ 轮转不许把状态记录弄丢（去重语义不被打乱）');
    fs.rmSync(dir, { recursive: true, force: true });
});

test('★★ t87 查证读数：一条消息状态记录多大、一轮写几行（把读数打出来供人核对）', async () => {
    const dir = makeStateDir();
    const store = createMessageStateStore({ stateDir: dir, logger: quiet, now: () => 1000 });
    // ★ 一条 300 字（原话上限）的用户消息 = 一次 settleTurn。
    store.settleTurn({
        sessionId: 's1', turnNo: 1, at: 1000, quotes: ['x'.repeat(300)], activity: EMPTY_ACTIVITY,
    });
    await store.flushMessages();
    const file = path.join(dir, 'sentinel', 'messages', 's1.jsonl');
    const text = fs.readFileSync(file, 'utf8');
    const lines = text.split('\n').filter((line) => line.trim() !== '');
    const bytes = Buffer.byteLength(text, 'utf8');
    // ★ 写频率出处：登记 1 行 + 每次状态变化 1 行（handled/no_action/continued/escalated）+ 提醒 1 行。
    console.log(
        '[t87 查证读数] 一条 300 字原话 ⇒ 一轮写 ' + lines.length + ' 行，共 ' + bytes
        + ' 字节（每行约 ' + Math.round(bytes / Math.max(1, lines.length)) + ' 字节）；'
        + '按最坏 6 行/消息 ≈ ' + Math.round((bytes / Math.max(1, lines.length)) * 6 / 1024) + 'KB/用户消息',
    );
    assert.ok(lines.length >= 1, '至少要写一行');
    assert.ok(bytes > 300, '一条记录至少装得下 300 字原话 + 其余字段');
    fs.rmSync(dir, { recursive: true, force: true });
});

test('★★ t93：写入口模块加载失败 ⇒ warn 一句、第二次调用会重试、恢复后能正常落盘', async () => {
    const warns = [];
    const logger = { debug() {}, info() {}, warn(...args) { warns.push(args.join(' ')); }, error() {} };
    let broken = true;
    let loads = 0;
    const loader = () => {
        loads += 1;
        if (broken) return Promise.reject(new Error('写入口模块加载失败'));
        return import('../src/' + 'state-' + 'route.js');
    };
    const dir = makeStateDir();
    try {
        const store = createMessageStateStore({
            stateDir: dir, logger, now: () => 1000, logModuleLoader: loader,
        });
        // ① 加载失败 ⇒ 有 warn（零痕迹是不行的）、判定照常。
        const record = store.receive({ sessionId: 's1', quote: '帮我把周报发给张三', turnNo: 1, at: 1000 });
        await store.flushMessages();
        assert.ok(record !== null, '★★ 加载失败不许影响判定（记录照样登记）');
        assert.ok(warns.length >= 1, '★★ 写入口加载失败必须 warn 一句（不能零痕迹）：' + warns.join(' | '));
        assert.ok(
            warns.some((text) => text.includes('跳过') && text.includes('重试')),
            '★★ warn 要说清「这行跳过、下一次会重试」：' + warns.join(' | '),
        );
        // ② 第二次调用 ⇒ 会重试（缓存被置回 null）。
        store.receive({ sessionId: 's1', quote: '第二句', turnNo: 2, at: 2000 });
        await store.flushMessages();
        assert.ok(loads >= 2, '★★ 失败后第二次调用必须重新加载（缓存要置回 null）：loads=' + loads);
        // ③ 加载恢复 ⇒ 能正常落盘。
        broken = false;
        store.receive({ sessionId: 's1', quote: '第三句', turnNo: 3, at: 3000 });
        await store.flushMessages();
        const file = path.join(dir, 'sentinel', 'messages', 's1.jsonl');
        assert.ok(fs.existsSync(file), '★★ 加载恢复后能正常落盘');
        const lines = fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '');
        assert.ok(lines.length >= 1, '★ 落盘的行读得到');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ t93：内存里的记录有上限（长会话不会把内存吃满），且本回合刚写的那条不被淘汰', async () => {
    const dir = makeStateDir();
    try {
        const store = createMessageStateStore({ stateDir: dir, logger: quiet, now: () => 1000 });
        // ★ 塞超过上限的记录（上限 = MAX_CACHED_RECORDS_PER_SESSION）。
        const total = MAX_CACHED_RECORDS_PER_SESSION + 5;
        for (let i = 0; i < total; i += 1) {
            store.receive({ sessionId: 's1', quote: '第' + i + '句', turnNo: i + 1, at: 1000 + i });
        }
        const records = store.listRecords('s1');
        assert.ok(records.length <= MAX_CACHED_RECORDS_PER_SESSION, '★★ 内存里的记录不许超过上限：' + records.length);
        assert.ok(records.length >= MAX_CACHED_RECORDS_PER_SESSION - 1, '★ 淘汰的是最老的，不是乱淘汰：' + records.length);
        // ★ 本回合刚写进去的那条**不许**被淘汰。
        const newest = records[records.length - 1];
        assert.equal(String(newest.quote ?? ''), '第' + (total - 1) + '句', '★★ 本回合刚写的那条必须还在（淘汰只从最老的开始）');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ 指纹稳定、会话文件名不许穿越目录', () => {
    assert.equal(messageFingerprint('帮我把周报发给张三'), messageFingerprint('  帮我把周报发给张三  '));
    assert.notEqual(messageFingerprint('a'), messageFingerprint('b'));
    assert.equal(safeSessionFileName('../../etc/passwd').includes('/'), false, '文件名里不许有路径分隔符');
    assert.equal(safeSessionFileName(''), 'unknown');
    const paths = sentinelStatePaths('/tmp/xyz');
    assert.ok(paths.root.endsWith('sentinel'));
    assert.ok(paths.seenFile.endsWith('seen.json'));
    assert.ok(paths.messagesFile('s1').endsWith(path.join('messages', 's1.jsonl')));
});

// ── fail-open 与「不写老账本」 ─────────────────────────────────────────────

test('★★ 状态读写失败一律 fail-open（不抛、不弄崩回合）', () => {
    const dir = makeStateDir();
    // 造一个「当不了目录」的位置：mkdir 必然失败。
    const blocker = path.join(dir, 'blocker');
    fs.writeFileSync(blocker, 'x');
    const store = createMessageStateStore({
        stateDir: path.join(blocker, 'sentinel'),
        logger: quiet,
        now: () => 1000,
    });
    let result = null;
    assert.doesNotThrow(() => {
        result = store.settleTurn({
            sessionId: 's1', turnNo: 1, at: 1000, quotes: ['帮我把周报发给张三'], activity: EMPTY_ACTIVITY,
        });
    });
    assert.ok(result.reminder, '写盘失败也不能连带把判定废掉');
    assert.doesNotThrow(() => store.listRecords('s1'));

    // 坏文件：整份当没去重处理，不抛。
    fs.mkdirSync(path.join(dir, 'sentinel', 'messages'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'sentinel', 'messages', 's2.jsonl'), '{这行坏了\n{"id":"x"\n');
    const broken = createMessageStateStore({ stateDir: dir, logger: quiet, now: () => 1000 });
    assert.doesNotThrow(() => broken.listRecords('s2'));
    assert.deepEqual(broken.listRecords('s2'), [], '坏行跳过，不能抛');

    // logger 自己坏了也不能让回合崩。
    const angry = createMessageStateStore({
        stateDir: dir,
        logger: { warn() { throw new Error('logger 坏了'); } },
        now: () => 1000,
    });
    assert.doesNotThrow(() => angry.settleTurn({
        sessionId: 's3', turnNo: 1, at: 1000, quotes: ['在吗'], activity: EMPTY_ACTIVITY,
    }));

    fs.rmSync(dir, { recursive: true, force: true });
});

test('★★ 代码不许写老账本目录（只写 sentinel/ 子目录）', async () => {
    const source = await import('node:fs').then((fs) => fs.readFileSync(new URL('../src/message-state.js', import.meta.url), 'utf8'));
    assert.ok(!/from\s+['"]\.\/ledger\.js['"]/.test(source), '不许 import 老账本模块');
    assert.ok(!/require\(['"]\.\/ledger\.js['"]\)/.test(source), '不许 require 老账本模块');
    assert.ok(!/from\s+['"][^'"]*ledger[^'"]*['"]/.test(source), '不许 import 任何账本相关模块');

    // 行为上再钉一遍：跑完之后，状态目录底下只该多出 sentinel/ 子树。
    const dir = makeStateDir();
    const store = createMessageStateStore({ stateDir: dir, logger: quiet, now: () => 1000 });
    store.settleTurn({
        sessionId: 's1', turnNo: 1, at: 1000, quotes: ['帮我把周报发给张三'], activity: EMPTY_ACTIVITY,
    });
    const files = walk(dir);
    assert.ok(files.length > 0, '状态文件要真的落盘');
    for (const file of files) {
        assert.ok(file.startsWith('sentinel/'), `只许写 sentinel/ 子目录：${file}`);
        assert.ok(!file.split('/').includes('ledger'), `不许写老账本目录：${file}`);
    }
    fs.rmSync(dir, { recursive: true, force: true });
});

test('★★ 端到端：按「接线契约」走一遍（处理了就不提醒，没处理才提醒）', () => {
    const dir = makeStateDir();
    const collector = createActivityCollector({ now: () => 1000 });
    const store = createMessageStateStore({ stateDir: dir, logger: quiet, now: () => 1000 });

    // —— 回合一：模型只说了一句「在处理」，没有工具调用 ——
    collector.onPreStep({ sessionId: 's1', turn: 1, decision: { messages: [{ role: 'user', content: '帮我看看日志' }] } });
    collector.onSessionEvent({ id: 's1' }, { type: 'assistant/message', data: { message: { content: [{ text: '我看一下' }] } } });
    const ended1 = collector.onTurnStopping({ sessionId: 's1', turn: { id: '1' } });
    const said = store.settleTurn({
        sessionId: ended1.sessionId,
        turnNo: ended1.turn.turnNo,
        quotes: collector.takeTurnQuotes(ended1.sessionId),
        activity: ended1.turn,
        ledgerDelta: null,
        pendingQuestions: [],
    });
    assert.equal(said.reminder, null, '正文回答就算处理过，不许提醒');
    assert.equal(said.handled.length, 1);
    assert.equal(said.handled[0].state, 'handled');
    assert.equal(said.handled[0].evidence, 'body');

    // —— 回合二：模型只派了活，同样算处理过 ——
    collector.onPreStep({ sessionId: 's1', turn: 2, decision: { messages: [{ role: 'user', content: '再看看日志' }] } });
    collector.onToolResult(
        { sessionId: 's1', name: 'team_create_task', args: { title: '查日志' } },
        { content: '已派活', isError: false },
    );
    const ended2 = collector.onTurnStopping({ sessionId: 's1', turn: { id: '2' } });
    const dispatched = store.settleTurn({
        sessionId: ended2.sessionId,
        turnNo: ended2.turn.turnNo,
        quotes: collector.takeTurnQuotes(ended2.sessionId),
        activity: ended2.turn,
        ledgerDelta: null,
        pendingQuestions: [],
    });
    assert.equal(dispatched.reminder, null, '派活也算处理过');
    assert.equal(dispatched.handled.length, 1);
    assert.ok(dispatched.handled[0].evidence === 'dispatch' || dispatched.handled[0].evidence === 'tool');

    // —— 回合三：什么都没干 → 提醒 ——
    collector.onPreStep({ sessionId: 's1', turn: 3, decision: { messages: [{ role: 'user', content: '第三件事' }] } });
    const ended3 = collector.onTurnStopping({ sessionId: 's1', turn: { id: '3' } });
    const idle = store.settleTurn({
        sessionId: ended3.sessionId,
        turnNo: ended3.turn.turnNo,
        quotes: collector.takeTurnQuotes(ended3.sessionId),
        activity: ended3.turn,
        ledgerDelta: null,
        pendingQuestions: [],
    });
    assert.ok(idle.reminder, '什么都没干才提醒');
    assert.equal(idle.reminder.items.length, 1);
    assert.ok(idle.reminder.text.includes('第三件事'), '提醒里要列出是哪句话');

    fs.rmSync(dir, { recursive: true, force: true });
});

test('★★ 提醒文案要说明「按什么口径判的」（大白话）', () => {
    const text = buildReminderText([{ quote: '帮我把周报发给张三', reason: '这一轮既没有正文回答，也没有成功的工具调用，账本也没有新增。' }], 3);
    assert.ok(text.includes('帮我把周报发给张三'));
    assert.ok(text.includes('另有 3 句'));
    assert.ok(text.includes('没有正文回答'), '要说清为什么判它没处理');
});

// ══════════════════════════════════════════════════════════════════════════
// t115（2026-12-10）：未处理消息提醒的两处修正
//   ① 文案说假话：旧常量断言「也没有成功的工具调用」，可这条提醒**能在
//      「这一轮已经调过工具」的回合里发出**（t109 实测：有成功的读类调用，提醒照样出）
//      —— 因为待提醒的是**更早那一轮**登记的消息，本轮的证据不参与它的判定。
//   ② 噪音：同一句话只提一次是对的，但用户每轮**换说法**催时会每轮提一条（t110 实测 4/4）
//      ⇒ 船长裁定「同会话最多提 3 次」。
// ══════════════════════════════════════════════════════════════════════════

/** 一份「调了成功工具」的活动对象（读类工具也算 —— 判据就是「任一成功工具」）。 */
const READ_TOOL_ACTIVITY = {
    tools: [{ tool: 'ops_grep', ok: true, dispatched: false }],
    bodyFingerprint: '',
    bodyInjected: false,
    bodyNoAction: false,
};

test('★★ t115①：文案不再断言「没有成功的工具调用」（有读类工具成功时它照样会出）', () => {
    // 这条断言的是**常量本身**：只要这句里有「没有成功的工具调用」，就一定会有回合在说假话。
    assert.ok(
        !UNHANDLED_REASON.includes('没有成功的工具调用'),
        `★ 文案不许断言「没有成功的工具调用」（实际：${UNHANDLED_REASON}）`,
    );
    // 也不许把话说成「这一轮」——提醒可能在「已经调过工具的回合」里发出，那是另一轮的事。
    assert.ok(
        !UNHANDLED_REASON.includes('这一轮'),
        `★ 文案不许用「这一轮」把话说死（实际：${UNHANDLED_REASON}）`,
    );
    // 但必须把**判据**说清楚（大白话），否则模型不知道拿什么算处理过。
    for (const word of ['正文回答', '成功工具', '派活', '反问']) {
        assert.ok(UNHANDLED_REASON.includes(word), `★ 判据要写明：${word}`);
    }
});

test('★★ t115①：读类工具成功 + 没有正文回答 ⇒ 算处理过，**不提醒**（判据没被动过）', () => {
    // ★ 这一条钉的是「判定行为与改动前逐字一致」：`tool` 证据是「任一成功工具」，
    //   读类（ops_grep / read / glob…）也算 —— 不许为了改文案而收窄判据。
    const handled = evaluateHandlingEvidence({ activity: READ_TOOL_ACTIVITY, ledgerDelta: null, pendingQuestions: [] });
    assert.equal(handled.handled, true, '★ 有成功的读类工具 ⇒ 算处理过');
    assert.equal(handled.evidence, 'tool', '★ 命中的证据就是 tool');
    assert.ok(handled.reason.includes('ops_grep'), '★ 理由里点名那个工具');

    const dir = makeStateDir();
    const collector = createActivityCollector({ now: () => 5000 });
    const store = createMessageStateStore({ stateDir: dir, logger: quiet, now: () => 5000 });
    try {
        collector.onPreStep({ sessionId: 's-read', turn: 1, decision: { messages: [{ role: 'user', content: '帮我看下仓库里有没有 xxx' }] } });
        collector.onToolResult({ sessionId: 's-read', name: 'ops_grep', args: { pattern: 'xxx' } }, { content: '命中 0 条', isError: false });
        const ended = collector.onTurnStopping({ sessionId: 's-read', turn: { id: '1' } });
        const settled = store.settleTurn({
            sessionId: ended.sessionId,
            turnNo: ended.turn.turnNo,
            quotes: collector.takeTurnQuotes(ended.sessionId),
            activity: ended.turn,
            ledgerDelta: null,
            pendingQuestions: [],
        });
        assert.equal(settled.reminder, null, '★ 读类工具成功 ⇒ 不许提醒');
        assert.equal(settled.handled.length, 1);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ t115①：提醒真的发出时，正文里不含「没有成功的工具调用」（端到端读整段文案）', () => {
    // ★ 场景复刻 t109：**插件没看见那个读类调用**（比如工具在子代理/别的会话里跑的），
    //   于是这条消息被判「没处理」并提醒 —— 但文案**不许**声称「这一轮没有工具调用」。
    const dir = makeStateDir();
    const collector = createActivityCollector({ now: () => 6000 });
    const store = createMessageStateStore({ stateDir: dir, logger: quiet, now: () => 6000 });
    try {
        collector.onPreStep({ sessionId: 's-blind', turn: 1, decision: { messages: [{ role: 'user', content: '把周报发给张三' }] } });
        const ended = collector.onTurnStopping({ sessionId: 's-blind', turn: { id: '1' } });
        const settled = store.settleTurn({
            sessionId: ended.sessionId,
            turnNo: ended.turn.turnNo,
            quotes: collector.takeTurnQuotes(ended.sessionId),
            activity: ended.turn,
            ledgerDelta: null,
            pendingQuestions: [],
        });
        assert.ok(settled.reminder, '这一次确实该提醒');
        const text = settled.reminder.text;
        assert.ok(text.includes('把周报发给张三'), '要列出是哪句话');
        assert.ok(
            !text.includes('没有成功的工具调用'),
            `★ 提醒正文不许断言「没有成功的工具调用」（实际文案：${text}）`,
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ t115②：同会话最多提 3 次 —— 第 4 次起不再提（换说法催也不提）', () => {
    const dir = makeStateDir();
    const collector = createActivityCollector({ now: () => 7000 });
    const store = createMessageStateStore({ stateDir: dir, logger: quiet, now: () => 7000 });
    try {
        const texts = [];
        // ★ 每轮**换一种说法**（不同指纹，避开 30 分钟去重），且都不干活 ⇒ 每轮都想提醒。
        const quotes = ['先把周报发出去', '周报还没发呢', '我说的是周报啊', '你到底发不发周报'];
        for (let turn = 1; turn <= quotes.length; turn += 1) {
            collector.onPreStep({ sessionId: 's-cap', turn, decision: { messages: [{ role: 'user', content: quotes[turn - 1] }] } });
            const ended = collector.onTurnStopping({ sessionId: 's-cap', turn: { id: String(turn) } });
            const settled = store.settleTurn({
                sessionId: ended.sessionId,
                turnNo: ended.turn.turnNo,
                quotes: collector.takeTurnQuotes(ended.sessionId),
                activity: ended.turn,
                ledgerDelta: null,
                pendingQuestions: [],
            });
            texts.push(settled.reminder === null ? null : settled.reminder.text);
        }
        assert.equal(REMINDER_MAX_TIMES_PER_SESSION, 3, '船长裁定：3 次');
        assert.ok(texts[0] !== null && texts[1] !== null && texts[2] !== null, '前 3 轮都该提醒');
        assert.equal(texts[3], null, `★ 第 4 轮起不许再提醒（实际：${texts[3]}）`);
        // 计数口径 = 提醒注入次数 ⇒ 账本里「提醒过的轮次」恰好 3 个。
        const remindedTurns = new Set(
            store.listRecords('s-cap')
                .filter((record) => Number(record.remindedAtTurn) > 0)
                .map((record) => Number(record.remindedAtTurn)),
        );
        assert.deepEqual([...remindedTurns].sort((a, b) => a - b), [1, 2, 3], '★ 恰好提醒了 3 个轮次');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ t115②：同一句话只提一次（到上限之前也不许同一句反复提）', () => {
    const dir = makeStateDir();
    const collector = createActivityCollector({ now: () => 8000 });
    const store = createMessageStateStore({ stateDir: dir, logger: quiet, now: () => 8000 });
    try {
        const results = [];
        for (let turn = 1; turn <= 3; turn += 1) {
            collector.onPreStep({ sessionId: 's-same', turn, decision: { messages: [{ role: 'user', content: '帮我把周报发给张三' }] } });
            const ended = collector.onTurnStopping({ sessionId: 's-same', turn: { id: String(turn) } });
            results.push(store.settleTurn({
                sessionId: ended.sessionId,
                turnNo: ended.turn.turnNo,
                quotes: collector.takeTurnQuotes(ended.sessionId),
                activity: ended.turn,
                ledgerDelta: null,
                pendingQuestions: [],
            }));
        }
        assert.ok(results[0].reminder, '第 1 次该提');
        assert.equal(results[1].reminder, null, '★ 同一句话第 2 次不许再提');
        assert.equal(results[2].reminder, null, '★ 同一句话第 3 次也不许再提');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ t115：次数闸只关「提不提醒」—— 判定与升级一个字不动（到上限后仍记 queued）', () => {
    const dir = makeStateDir();
    const collector = createActivityCollector({ now: () => 9000 });
    const store = createMessageStateStore({ stateDir: dir, logger: quiet, now: () => 9000 });
    try {
        const quotes = ['第一件事', '第二件事', '第三件事', '第四件事'];
        let fourth = null;
        for (let turn = 1; turn <= quotes.length; turn += 1) {
            collector.onPreStep({ sessionId: 's-judge', turn, decision: { messages: [{ role: 'user', content: quotes[turn - 1] }] } });
            const ended = collector.onTurnStopping({ sessionId: 's-judge', turn: { id: String(turn) } });
            const settled = store.settleTurn({
                sessionId: ended.sessionId,
                turnNo: ended.turn.turnNo,
                quotes: collector.takeTurnQuotes(ended.sessionId),
                activity: ended.turn,
                ledgerDelta: null,
                pendingQuestions: [],
            });
            if (turn === 4) fourth = settled;
        }
        // ④ 第 4 轮：不提醒，但那条消息**照样登记并判成 received**（判定没被影响）。
        assert.equal(fourth.reminder, null, '到上限后不提醒');
        assert.deepEqual(fourth.handled, [], '没人干活 ⇒ 没有 handled（判定照旧）');
        assert.deepEqual(fourth.noAction, [], '不是纯应答 ⇒ 没有 no_action（判定照旧）');
        const fourthRecord = store.listRecords('s-judge').find((record) => record.quote === '第四件事');
        assert.ok(fourthRecord, '第 4 条消息照样被登记（没有被次数闸吞掉）');
        assert.equal(fourthRecord.state, 'received', '它的状态仍然是「还欠着」');
        // ⑤ 再走一轮（第 5 轮）：第 1 条消息（提醒于第 1 轮）已满 3 轮 ⇒ 照旧升级成 queued。
        collector.onPreStep({ sessionId: 's-judge', turn: 5, decision: { messages: [{ role: 'user', content: '第五件事' }] } });
        const ended5 = collector.onTurnStopping({ sessionId: 's-judge', turn: { id: '5' } });
        const fifth = store.settleTurn({
            sessionId: ended5.sessionId,
            turnNo: ended5.turn.turnNo,
            quotes: collector.takeTurnQuotes(ended5.sessionId),
            activity: ended5.turn,
            ledgerDelta: null,
            pendingQuestions: [],
        });
        assert.equal(fifth.reminder, null, '到上限后仍然不提醒');
        assert.ok(
            fifth.escalated.some((record) => record.state === 'queued'),
            '★ 超时升级照旧（次数闸不许把升级也关掉）',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ t115②：次数按**会话**记，重启后不重置（新实例读同一 stateDir 仍然不再提）', async () => {
    const dir = makeStateDir();
    const empty = { tools: [], bodyFingerprint: '', bodyInjected: false, bodyNoAction: false };
    const quotes = ['第一件事请做A', '第二件事请做B', '第三件事请做C', '第四件事请做D'];
    try {
        const first = createMessageStateStore({ stateDir: dir, logger: quiet, now: () => 1700000000000 });
        const said = [];
        for (let i = 0; i < quotes.length; i += 1) {
            const settled = first.settleTurn({
                sessionId: 's-restart',
                turnNo: i + 1,
                at: 1700000000000 + (i + 1) * 1000,
                quotes: [{ quote: quotes[i] }],
                activity: empty,
                ledgerDelta: null,
                pendingQuestions: [],
            });
            said.push(settled.reminder !== null);
        }
        assert.deepEqual(said, [true, true, true, false], '★ 前 3 次提、第 4 次不提');
        // ★ 消息状态是异步落盘的：换实例之前必须先 flush，否则读到的是空文件（t87 的口径）。
        await first.flushMessages();

        const second = createMessageStateStore({ stateDir: dir, logger: quiet, now: () => 1700000000000 + 60000 });
        const afterRestart = second.settleTurn({
            sessionId: 's-restart',
            turnNo: 11,
            at: 1700000000000 + 61000,
            quotes: [{ quote: '重启之后又说的一件事' }],
            activity: empty,
            ledgerDelta: null,
            pendingQuestions: [],
        });
        assert.equal(afterRestart.reminder, null, '★ 重启不许把 3 次额度重置掉');
        await second.flushMessages();
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
