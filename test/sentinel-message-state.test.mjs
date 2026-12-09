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
    REMINDER_MAX_ITEMS,
    REMINDER_WINDOW_MS,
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
    assert.equal(checkHandlingEvidence('progress', { ledgerDelta: { kinds: ['milestone'] } }), true);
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
    assert.deepEqual(normalizeLedgerDelta([{ kind: 'accept' }, { kind: 'owe' }]).counts, {
        accept: 1, amend: 0, milestone: 0, owe: 1, settle: 0,
    });
    assert.deepEqual(normalizeLedgerDelta({ kinds: ['amend', 'settle'] }).counts, {
        accept: 0, amend: 1, milestone: 0, owe: 0, settle: 1,
    });
    assert.deepEqual(normalizeLedgerDelta({ accepts: 2, milestones: 1 }).counts, {
        accept: 2, amend: 0, milestone: 1, owe: 0, settle: 0,
    });
    assert.deepEqual(normalizeLedgerDelta(null).counts, {
        accept: 0, amend: 0, milestone: 0, owe: 0, settle: 0,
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

test('★★ 消息状态文件跨实例读回仍然生效（重启后账还在）', () => {
    const dir = makeStateDir();
    const before = createMessageStateStore({ stateDir: dir, logger: quiet, now: () => 1000 });
    before.settleTurn({
        sessionId: 's1', turnNo: 1, at: 1000, quotes: ['帮我把周报发给张三'], activity: EMPTY_ACTIVITY,
    });

    const after = createMessageStateStore({ stateDir: dir, logger: quiet, now: () => 2000 });
    const records = after.listRecords('s1');
    assert.ok(records.length >= 1, '重启后消息状态要从磁盘读回来');
    assert.equal(records[0].fingerprint, messageFingerprint('帮我把周报发给张三'));
    assert.equal(records[0].state, 'received');
    assert.ok(records[0].remindedAtTurn > 0, '提醒过这件事也要记得住（重启后不再重复吵）');

    fs.rmSync(dir, { recursive: true, force: true });
});

test('★★ 状态记录落盘到 sentinel/messages/<会话id>.jsonl（一条消息一行）', () => {
    const dir = makeStateDir();
    const store = createMessageStateStore({ stateDir: dir, logger: quiet, now: () => 1000 });
    store.settleTurn({
        sessionId: 's1', turnNo: 1, at: 1000, quotes: ['帮我把周报发给张三'], activity: EMPTY_ACTIVITY,
    });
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
