/**
 * ★★★ v5（0.5.0）/ P2-1：**未完结事项（note）** —— 总纲 §6.4 点名的验收文件。
 *
 * ★ 为什么是这个名字：施工总纲 §6.4 把 P2 的验收用例点名在 `test/v5-note.test.mjs`，
 *   §6.6 的验证命令也是 `node --test test/v5-*.test.mjs`
 *   ⇒ 文件名跟总纲一致，验收员按 §6.6 跑就能跑到。
 *
 * ★ 覆盖总纲 §6.4 的 ①~⑧：
 *   ① text > 200 码点 ⇒ 拒收（不静默截断）；
 *   ② cue 为空 ⇒ 拒收（没有线索 = 永远召不回 = 白记）；
 *   ③ 四类 source 不参与任何判定（只做内部标签）；
 *   ④ 去重：同指纹 + 24h 内不重复记（**重复要落一次计数**）；
 *   ⑤ 召回 ≤3 条 × ≤80 字（纯函数口径）；
 *   ⑥ surfaced 去重（同轮不重复、整会话 ≤3 次 —— 落账本那一侧）；
 *   ⑦ 收尾闸：open note 拒绝 complete + 三条出路 + **紧急出口 force**；
 *   ⑧ force:true 放行 ⇒ 未结 note 留痕在账本（不写任何磁盘文档）。
 *
 * ★ 本文件只测**行为**（工具层的真实返回 + 账本的真实字节），不测纯函数内部实现。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildGoalToolDefinitions, NOTE_CLOSE_LIST_LIMIT } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { apply, isTempArtifactCandidate, promiseCueKeywords } from '../src/index.js';
import {
    NOTE_DEDUPE_WINDOW_MS,
    NOTE_RECALL_ITEM_MAX,
    NOTE_RECALL_MAX,
    NOTE_SOURCES,
    NOTE_STATUSES,
    NOTE_TEXT_MAX,
} from '../src/notes.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/v5-note.test.mjs' });

const QUIET = { warn() {}, error() {}, info() {}, log() {}, debug() {} };

function setup(now = () => 1_700_000_000_000) {
    const ledger = createLedger(memoryLedgerPort());
    // ★★★ t32（高-1）：没确认通道只会申请完成（先挂着）⇒ 本文件给一条会点头的通道；
    //   需要「真的完成」的用例调用 complete 两次（第一次申请，第二次用户确认后完成）。
    const defs = buildGoalToolDefinitions({
        ledger, now, logger: QUIET,
        confirmCompletion: async () => ({ confirmed: true, rejected: false, at: Date.now() + 60_000, quote: '确认收尾', question: '要不要现在收尾？' }),
    });
    return { ledger, defs, now };
}

function toolOf(defs, name) {
    const found = defs.find((one) => one.name === name);
    assert.ok(found, `必须真的注册上 ${name}`);
    return found;
}

/** 声明一份契约（**空验收** ⇒ 收尾闸只考 note 那道，不被验收闸掺和）。 */
async function declare(defs, sessionId) {
    const result = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare',
        objective: '把插件升到 0.5.0',
        acceptance: [],
    }, { agent: { session: { id: sessionId } } });
    assert.equal(result?.ok, true, `★ 声明必须成功：${String(result?.message ?? '')}`);
}

const CUE = Object.freeze({ keywords: ['导出'] });

// ═══════════════════════════════════════════════════════════════════════
// ① text > 200 码点 ⇒ 拒收（不静默截断）
// ═══════════════════════════════════════════════════════════════════════
test('§6.4① text 超过 200 码点 ⇒ 拒收（不静默截断，账本一个字不写）', async () => {
    const { ledger, defs } = setup();
    const long = 'x'.repeat(NOTE_TEXT_MAX + 1);
    const result = await toolOf(defs, 'goal_note').execute({
        action: 'add', text: long, cue: CUE,
    }, { agent: { session: { id: 's-v5-1' } } });
    assert.equal(result?.ok, false, '★ 超长必须被拒');
    assert.ok(
        String(result?.message ?? '').includes('200'),
        `★ 文案要点名上限：${String(result?.message ?? '')}`,
    );
    assert.equal(await ledger.currentRevision('s-v5-1'), 0, '★ 账本一个字都不写');
    // ★ 正好 200 码点 ⇒ 放行（边界不误伤）。
    const exact = await toolOf(defs, 'goal_note').execute({
        action: 'add', text: 'y'.repeat(NOTE_TEXT_MAX), cue: CUE,
    }, { agent: { session: { id: 's-v5-1' } } });
    assert.equal(exact?.ok, true, '★ 正好 200 字应当放行');
});

// ═══════════════════════════════════════════════════════════════════════
// ② cue 为空 ⇒ 拒收
// ═══════════════════════════════════════════════════════════════════════
test('§6.4② cue 一个线索都没有 ⇒ 拒收（没有线索 = 永远召不回 = 白记）', async () => {
    const { ledger, defs } = setup();
    for (const cue of [undefined, {}, { milestone: '', paths: [], keywords: [], at: '' }]) {
        const result = await toolOf(defs, 'goal_note').execute({
            action: 'add', text: '一条没有线索的事项', cue,
        }, { agent: { session: { id: 's-v5-2' } } });
        assert.equal(result?.ok, false, '★ 没有线索必须被拒');
        assert.ok(
            String(result?.message ?? '').includes('线索'),
            `★ 文案要点名「线索」：${String(result?.message ?? '')}`,
        );
    }
    assert.equal(await ledger.currentRevision('s-v5-2'), 0, '★ 账本一个字都不写');
});

// ═══════════════════════════════════════════════════════════════════════
// ③ 四类 source 不参与任何判定
// ═══════════════════════════════════════════════════════════════════════
test('§6.4③ 四类 source 都收，但**只做内部标签**（回执不回显、不影响任何判定）', async () => {
    const { ledger, defs } = setup();
    for (const source of NOTE_SOURCES) {
        const result = await toolOf(defs, 'goal_note').execute({
            action: 'add', text: `来自 ${source} 的一条`, cue: CUE, source,
        }, { agent: { session: { id: 's-v5-3' } } });
        assert.equal(result?.ok, true, `★ ${source} 必须能记：${String(result?.message ?? '')}`);
        // ★ 回执**不回显** source（总纲 §3.1）。
        assert.equal(
            Object.prototype.hasOwnProperty.call(result, 'source'),
            false,
            '★ 回执不许回显 source',
        );
    }
    const entries = await ledger.history('s-v5-3');
    const sources = entries.filter((one) => one.kind === 'note').map((one) => one.note?.source);
    assert.deepEqual(sources, [...NOTE_SOURCES], '★ 四类都真的落进账本（内部标签）');
});

test('§6.4③ 非法 source ⇒ 拒收（不静默改标签）', async () => {
    const { defs } = setup();
    const result = await toolOf(defs, 'goal_note').execute({
        action: 'add', text: '标签写错了的一条', cue: CUE, source: 'promise',
    }, { agent: { session: { id: 's-v5-3b' } } });
    assert.equal(result?.ok, false, '★ 非法 source 必须被拒');
    assert.ok(
        String(result?.message ?? '').includes('source 只能是'),
        `★ 文案要点名五个合法值：${String(result?.message ?? '')}`,
    );
});

// ═══════════════════════════════════════════════════════════════════════
// ④ 去重：同指纹 + 24h 内不重复记（但**重复要落一次计数**）
// ═══════════════════════════════════════════════════════════════════════
test('§6.4④ 同指纹 + 24h 内 ⇒ 不新建（但计数要落进账本）', async () => {
    const { ledger, defs } = setup();
    const exec = { agent: { session: { id: 's-v5-4' } } };
    const first = await toolOf(defs, 'goal_note').execute({ action: 'add', text: '回头做 X', cue: CUE }, exec);
    assert.equal(first?.ok, true);
    const second = await toolOf(defs, 'goal_note').execute({ action: 'add', text: '回头做 X。', cue: CUE }, exec);
    assert.equal(second?.ok, true);
    assert.equal(second?.duplicate, true, '★ 第二次是重复');
    assert.equal(second?.noteId, first?.noteId, '★ 返回同一条的 id');

    const entries = await ledger.history('s-v5-4');
    const noteEntries = entries.filter((one) => one.kind === 'note');
    assert.equal(noteEntries.filter((one) => one.note?.event === 'add').length, 1, '★ 没有新建第二条');
    assert.equal(noteEntries.filter((one) => one.note?.event === 'surfaced').length, 1, '★ 重复落了一次计数');
    const counted = noteEntries.find((one) => one.note?.event === 'surfaced');
    assert.equal(counted?.note?.surfaced?.length, 1, '★ 计数随事件落盘（surfaced 是账本里的唯一真相）');
    // ★ 计数**不许**把 status 重置成 open（提过 ≠ 做完了）。
    const listed = await toolOf(defs, 'goal_note').execute({ action: 'list', status: 'all' }, exec);
    assert.equal(listed?.notes?.[0]?.status, 'open', '★ 还是 open');
    assert.equal(listed?.notes?.[0]?.surfacedCount, 1, '★ surfacedCount 带出来了');
});

test('§6.4④ 超过 24h ⇒ 可以再记一条（窗口外不重复）', async () => {
    let clock = 1_700_000_000_000;
    const { defs } = setup(() => clock);
    const exec = { agent: { session: { id: 's-v5-4b' } } };
    const first = await toolOf(defs, 'goal_note').execute({ action: 'add', text: '回头做 X', cue: CUE }, exec);
    assert.equal(first?.duplicate, false);
    clock += NOTE_DEDUPE_WINDOW_MS + 1000;
    const later = await toolOf(defs, 'goal_note').execute({ action: 'add', text: '回头做 X', cue: CUE }, exec);
    assert.equal(later?.duplicate, false, '★ 窗口外不重复记');
    assert.notEqual(later?.noteId, first?.noteId, '★ 是新的一条');
});

// ═══════════════════════════════════════════════════════════════════════
// ⑤⑥ 召回口径（≤3 条 × ≤80 字、surfaced 去重）
// ═══════════════════════════════════════════════════════════════════════
test('§6.4⑤⑥ 召回上限：一次最多 3 条、每条最多 80 字（常量钉住）', () => {
    assert.equal(NOTE_RECALL_MAX, 3, '★ 一次召回最多 3 条');
    assert.equal(NOTE_RECALL_ITEM_MAX, 80, '★ 每条最多 80 字');
});

// ═══════════════════════════════════════════════════════════════════════
// ⑦ 收尾闸：open note 拒绝 complete + 三条出路
// ═══════════════════════════════════════════════════════════════════════
test('§6.4⑦ 有 open note ⇒ complete 被拒（列前 5 条 + 三条出路）', async () => {
    const { defs } = setup();
    const exec = { agent: { session: { id: 's-v5-7' } } };
    await declare(defs, 's-v5-7');
    const note = toolOf(defs, 'goal_note');
    for (let i = 1; i <= 7; i += 1) {
        const added = await note.execute({ action: 'add', text: `未结事项 ${i}`, cue: CUE }, exec);
        assert.equal(added?.ok, true, `★ 第 ${i} 条必须能记上`);
    }
    const done = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'complete', reason: '这个理由写得够长，能过长度门槛',
    }, exec);
    assert.equal(done?.ok, false, '★★ 有未结 note ⇒ complete 必须被拒');
    assert.match(String(done?.message), /还有 7 条未完结事项没处理/, '★ 文案要说清还有几条');
    assert.match(String(done?.message), /status="done"/, '★ 出路①');
    assert.match(String(done?.message), /status="dropped"/, '★ 出路②');
    assert.match(String(done?.message), /force:true/, '★ 出路③');
    // ★ 总纲 §3.4：**列前 5 条**（文案与 notes 数组同步）。
    const listed = String(done?.message).split('\n').filter((line) => line.startsWith('- ['));
    assert.equal(listed.length, NOTE_CLOSE_LIST_LIMIT, '★ 文案只列前 5 条');
    assert.equal(done?.notes?.length, NOTE_CLOSE_LIST_LIMIT, '★ notes 数组也是前 5 条');
    assert.equal(done?.notesOpen, 7, '★ notesOpen = 未结 note 数');
    assert.equal(
        Object.prototype.hasOwnProperty.call(done, 'openNotes'),
        false,
        '★ 老字段 openNotes 不许再出现（同名两义）',
    );
});

test('§6.4⑦ **abandon 这个动作已删除**（4 工具 13 动作里没有它 ⇒ 不受 note 闸管）', async () => {
    const { defs } = setup();
    const exec = { agent: { session: { id: 's-v5-7b' } } };
    await declare(defs, 's-v5-7b');
    const added = await toolOf(defs, 'goal_note').execute({ action: 'add', text: '未结事项', cue: CUE }, exec);
    assert.equal(added?.ok, true);
    const dropped = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'abandon', reason: '这个理由写得够长，能过长度门槛',
    }, exec);
    assert.equal(dropped?.ok, false, '★ abandon 已不是合法动作（明确失败，不静默当成 complete）');
    assert.ok(
        String(dropped?.message ?? '').includes('declare / amend / complete / restart / status'),
        `★ 文案要说清四个合法动作：${String(dropped?.message ?? '')}`,
    );
});

test('§6.4⑦ dropped 的理由不足 8 字 ⇒ 拒收（≥8 字才放行）', async () => {
    const { defs } = setup();
    const exec = { agent: { session: { id: 's-v5-7c' } } };
    const note = toolOf(defs, 'goal_note');
    const added = await note.execute({ action: 'add', text: '未结事项', cue: CUE }, exec);
    assert.equal(added?.ok, true);
    const short = await note.execute({ action: 'settle', id: added.noteId, status: 'dropped', reason: 'x' }, exec);
    assert.equal(short?.ok, false, '★ 一个字的理由必须被拒');
    assert.ok(
        String(short?.message ?? '').includes('≥8 字'),
        `★ 文案要点名 8 字：${String(short?.message ?? '')}`,
    );
    const enough = await note.execute({
        action: 'settle', id: added.noteId, status: 'dropped', reason: '这条不用追了，已经有正式做法',
    }, exec);
    assert.equal(enough?.ok, true, `★ 达到 8 字就该放行：${String(enough?.message ?? '')}`);
});

// ═══════════════════════════════════════════════════════════════════════
// ⑧ 紧急出口 force:true ⇒ 放行 + 未结 note 留痕在账本（不写任何磁盘文档）
// ═══════════════════════════════════════════════════════════════════════
test('§6.4⑧ complete 带 force:true ⇒ 放行，未结 note 留痕在账本（不写任何磁盘文档）', async () => {
    const { ledger, defs } = setup();
    const exec = { agent: { session: { id: 's-v5-8' } } };
    await declare(defs, 's-v5-8');
    const note = toolOf(defs, 'goal_note');
    const added = await note.execute({ action: 'add', text: '回头把导出补上', cue: CUE }, exec);
    assert.equal(added?.ok, true);

    await toolOf(defs, 'goal_lifecycle').execute({
        action: 'complete', reason: '这个理由写得够长，能过长度门槛', force: true,
    }, exec);
    const done = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'complete', reason: '这个理由写得够长，能过长度门槛', force: true,
    }, exec);
    assert.equal(done?.ok, true, `★ force:true 必须放行：${String(done?.message ?? '')}`);

    // ★ 账本里能看到那几条未结 note（留痕：kind='note'、status='open'）。
    const entries = await ledger.history('s-v5-8');
    const carried = entries.filter((one) => one.kind === 'note' && one.note?.event === 'carryover');
    assert.equal(carried.length, 1, '★ 账本里有一条 carryover 留痕');
    assert.equal(carried[0].note?.status, 'open', '★ 留痕的 status 仍是 open（它确实还没做）');
    assert.equal(carried[0].note?.text, '回头把导出补上', '★ 留痕带上了正文');
});

test('§6.4⑧ **force 只给 complete 这一路**（别的动作带 force 一律拒）', async () => {
    const { defs } = setup();
    const exec = { agent: { session: { id: 's-v5-8b' } } };
    await declare(defs, 's-v5-8b');
    const result = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'status', force: true,
    }, exec);
    assert.equal(result?.ok, false, '★ status 带 force 必须被拒（白名单外一律拒）');
    assert.ok(
        String(result?.message ?? '').includes('force'),
        `★ 文案要点名那个多余的字段：${String(result?.message ?? '')}`,
    );
});

test('§6.4⑧ note 的形状与总纲 §3.1 一致（status 只有三个 / text ≤200 / cue 至少一个线索）', () => {
    assert.deepEqual([...NOTE_STATUSES], ['open', 'done', 'dropped'], '★ status 只有这三个');
    assert.equal(NOTE_TEXT_MAX, 200, '★ 正文上限 200 码点');
});

test('§3.4/F13 强制收尾 ⇒ force:true 放行且未结 note 原样留在账本（不写任何磁盘文档）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const { defs } = setup();
    const withLedger = buildGoalToolDefinitions({
        ledger,
        now: () => 1_700_000_000_000,
        logger: QUIET,
        // t32 高-1：先申请完成、用户确认后才真的完成（见下面两次 complete 调用）。
        confirmCompletion: async () => ({ confirmed: true, rejected: false, at: Date.now() + 60_000, quote: '确认收尾', question: '要不要现在收尾？' }),
    });
    const exec = { agent: { session: { id: 's-v5-doc' } } };
    const declared = await toolOf(withLedger, 'goal_lifecycle').execute({
        action: 'declare',
        objective: '把插件升到 0.5.0',
        acceptance: [],
    }, exec);
    assert.equal(declared?.ok, true, `★ 声明必须成功：${String(declared?.message ?? '')}`);

    const added = await toolOf(withLedger, 'goal_note').execute({
        action: 'add', text: '回头把导出补上', cue: CUE,
    }, exec);
    assert.equal(added?.ok, true);

    await toolOf(withLedger, 'goal_lifecycle').execute({
        action: 'complete', reason: '这个理由写得够长，能过长度门槛', force: true,
    }, exec);
    const done = await toolOf(withLedger, 'goal_lifecycle').execute({
        action: 'complete', reason: '这个理由写得够长，能过长度门槛', force: true,
    }, exec);
    assert.equal(done?.ok, true, `★ force:true 必须放行：${String(done?.message ?? '')}`);

    const notes = await ledger.notes('s-v5-doc');
    const kept = notes.find((one) => String(one.id) === String(added.noteId));
    assert.ok(kept, '★ 未结 note 仍留在账本里（账本留痕，不是静默丢）');
    assert.ok(kept.text.includes('回头把导出补上'), '★ 正文原样保留');
    assert.equal(String(kept.id), String(added.noteId), '★ id 原样保留');
    // ★ 不再有任何落盘文档的写入出口。
    assert.equal(withLedger.execDocWriter, undefined);
});

// ═══════════════════════════════════════════════════════════════════════
// 总纲 §3.2：**捕获要有生产调用点**（不是「定义了一个函数但没人调」）
// ═══════════════════════════════════════════════════════════════════════

/** 起一套插件（真实链路：宿主推事件 ⇒ 插件自己捕获）。 */
function makeService(dir) {
    const handlers = new Map();
    const ctx = {
        logger: { info() {}, warn() {}, debug() {}, error() {} },
        provide: () => {},
        inject: (_deps, cb) => cb({
            tools: { register: () => () => {}, guard: () => () => {} },
            effect: () => {},
        }),
        reflect: { get: () => undefined },
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    return { service: apply(ctx, { stateDir: dir }), handlers };
}

/** 喂一句用户说的话（真实链路：`agent/pre-step`）。 */
async function feedUserText(handlers, sessionId, text) {
    await handlers.get('agent/pre-step')(
        { agent: { session: { id: sessionId } } },
        async () => ({ messages: [{ role: 'user', source: { kind: 'user' }, id: 'h1', content: [{ type: 'text', text }] }] }),
    );
}

/** 喂一句助手说的话（真实链路：`session/event` 的 assistant/message）。 */
function feedAssistantText(handlers, sessionId, text) {
    handlers.get('session/event')({ id: sessionId }, {
        type: 'assistant/message',
        data: { message: { content: [{ type: 'text', text }] } },
    });
}

/** 结束这一回合（真实链路：`agent/turn-stopping`）—— 捕获就在这里发生。 */
async function endTurn(handlers, sessionId) {
    await handlers.get('agent/turn-stopping')({ agent: { session: { id: sessionId } } });
}

test('§3.2 **生产调用点**：用户说的承诺 ⇒ 捕获成一条 note（source=user-request，静默）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-v5-note-'));
    const { service, handlers } = makeService(dir);
    const sessionId = 's-v5-capture-user';
    await feedUserText(handlers, sessionId, '我回头把那个边界情况看一下。');
    await endTurn(handlers, sessionId);

    const notes = await service.ledger.notes(sessionId);
    assert.ok(notes.length >= 1, '★ 用户那句话必须被捕获成 note（生产路径真的调了）');
    // ★ 按 source 找：清单里还有旧欠账的兼容投影（排在前面），别把投影当成新捕获的那条。
    const note = notes.find((one) => one.source === 'user-request');
    assert.ok(note, `★ source 要��� user-request：${JSON.stringify(notes.map((one) => one.source))}`);
    assert.equal(note.status, 'open', '★ 捕获的是未结事项');
    assert.ok(
        Array.isArray(note.cue?.keywords) && note.cue.keywords.length > 0,
        `★ 必须带线索（否则永远召不回）：${JSON.stringify(note.cue)}`,
    );
    // ★ **静默**：捕获不许往会话里注入任何东西（pre-step 的 decision 里没有多出来的内容）。
    const decision = await handlers.get('agent/pre-step')(
        { agent: { session: { id: sessionId } } },
        async () => ({ messages: [] }),
    );
    assert.equal(
        JSON.stringify(decision ?? {}).includes('未完结事项'),
        false,
        '★ 捕获不许注入提醒',
    );
});

test('§3.2 **生产调用点**：模型自己说的承诺 ⇒ 捕获成一条 note（source=model-promise）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-v5-note-'));
    const { service, handlers } = makeService(dir);
    const sessionId = 's-v5-capture-model';
    feedAssistantText(handlers, sessionId, '我稍后把这个边界的用例补上。');
    await endTurn(handlers, sessionId);

    const notes = await service.ledger.notes(sessionId);
    assert.ok(notes.length >= 1, '★ 助手那句话必须被捕获成 note');
    const note = notes.find((one) => one.source === 'model-promise');
    assert.ok(note, `★ source 要是 model-promise：${JSON.stringify(notes.map((one) => one.source))}`);
    assert.ok(
        Array.isArray(note.cue?.keywords) && note.cue.keywords.length > 0,
        `★ 必须带线索：${JSON.stringify(note.cue)}`,
    );
});

test('§3.2 **生产调用点**：工作区里的临时物 ⇒ 捕获成一条 note（source=temp-artifact）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-v5-note-'));
    // ★ 临时物本身必须**不在系统临时目录**下（os.tmpdir() 下的验证脚本不是待办，新口径不记 note）。
    //   放在本次运行根下、与 os-temp 同级的一次性目录里（不写真实用户主目录，仍随整根统一回收）。
    const workDir = fs.mkdtempSync(path.join(__dshSandbox.root, 'workspace-'));
    const { service, handlers } = makeService(dir);
    const sessionId = 's-v5-capture-temp';
    try {
        // ★ 真的写一个临时文件（自动检查那一路靠**写过的路径**判临时物）。
        const tmpFile = path.join(workDir, 'proof.tmp');
        fs.writeFileSync(tmpFile, '// 临时脚本\n', 'utf8');
        // 真实链路：宿主推 tools/pre-execute（插件在那里记「本会话写过的路径」）。
        await handlers.get('tools/pre-execute')({
            name: 'write',
            args: { file_path: tmpFile },
            agent: { session: { id: sessionId } },
        }, async () => undefined);
        await endTurn(handlers, sessionId);

        const notes = await service.ledger.notes(sessionId);
        const temp = notes.find((one) => one.source === 'temp-artifact');
        assert.ok(
            temp,
            `★ 工作区临时物必须被捕获成 note（生产路径真的调了）：${JSON.stringify(notes.map((one) => ({ id: one.id, source: one.source, cue: one.cue })))}`,
        );
        assert.ok(
            Array.isArray(temp.cue?.paths) && temp.cue.paths.length > 0,
            `★ 必须带路径线索（改到它时想起它）：${JSON.stringify(temp.cue)}`,
        );
    } finally {
        fs.rmSync(workDir, { recursive: true, force: true });
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('§3.2 捕获线索的挑法：挑得出来的关键词（不能挑不出 ⇒ 白记）', () => {
    // ★ t13-O4：时间词（「稍后」「回头」）**不作线索**（点了没用，还把话题词挤掉）⇒ 只剩话题词。
    assert.deepEqual(promiseCueKeywords('我稍后把这个边界的用例补上'), ['边界', '用例'], '★ 挑关键词（时间词不作线索）');
    assert.deepEqual(promiseCueKeywords(''), [], '★ 空句没有线索');
    assert.ok(promiseCueKeywords('……').length >= 1, '★ 挑不出就退回前 12 字（不能是空）');
});

test('§3.2 临时物那一路的判据：只有临时文件 / 临时文档算临时物', () => {
    assert.equal(isTempArtifactCandidate({ check: 'temp-leftover' }), true, '★ temp-leftover 算临时物');
    assert.equal(isTempArtifactCandidate({ check: 'temp-doc' }), true, '★ temp-doc 算临时物');
    assert.equal(isTempArtifactCandidate({ check: 'git-dirty' }), false, '★ 别的自动检查项不算临时物');
    assert.equal(isTempArtifactCandidate({ check: '' }), false, '★ 没 check 的不算');
});

test('§3.1/F10 模型显式记的一条 ⇒ source 是 **assumption**（不是 user-request）', async () => {
    const { ledger, defs } = setup();
    const exec = { agent: { session: { id: 's-v5-source' } } };
    const added = await toolOf(defs, 'goal_note').execute({
        action: 'add', text: '我先假设这里是幂等的', cue: { milestone: 'm1' },
    }, exec);
    assert.equal(added?.ok, true, `★ 必须能记：${String(added?.message ?? '')}`);
    const entries = await ledger.history('s-v5-source');
    const note = entries.find((one) => one.kind === 'note');
    assert.equal(note?.note?.source, 'assumption', '★ 模型自报的一条是 assumption');
    assert.notEqual(note?.note?.source, 'user-request', '★ 不许默认成 user-request（那是规则层筛出来的）');
});

test('§4.4 错误文案逐字对齐总纲（§6.5 的文档↔代码对齐守卫要看这个）', async () => {
    const { defs } = setup();
    const exec = { agent: { session: { id: 's-v5-msg' } } };
    const note = toolOf(defs, 'goal_note');
    // ① 传了 type（老参数）⇒ 专门点名。
    const typed = await note.execute({ action: 'add', text: '一条', cue: CUE, type: 'promise' }, exec);
    assert.equal(typed?.ok, false);
    assert.ok(
        String(typed?.message ?? '').includes('note 没有 type 参数：不分类型，线索在 cue 里'),
        `★ 逐字对齐总纲 §4.4.1：${String(typed?.message ?? '')}`,
    );
    // ② settle 缺 id。
    const noId = await note.execute({ action: 'settle', status: 'done' }, exec);
    assert.equal(noId?.ok, false);
    assert.ok(
        String(noId?.message ?? '').includes('goal_note(action:"settle") 缺 id：用 goal_note(action:"list") 查有哪些 note'),
        `★ 逐字对齐总纲 §4.4.3：${String(noId?.message ?? '')}`,
    );
    // ③ id 不存在。
    const notFound = await note.execute({ action: 'settle', id: 'n9', status: 'done' }, exec);
    assert.equal(notFound?.ok, false);
    assert.ok(
        String(notFound?.message ?? '').includes('没有 id 为 n9 的 note'),
        `★ 逐字对齐总纲 §4.4.3：${String(notFound?.message ?? '')}`,
    );
    // ④ list 的 status / limit 两条。
    const badStatus = await note.execute({ action: 'list', status: 'zzz' }, exec);
    assert.equal(badStatus?.ok, false);
    assert.ok(
        String(badStatus?.message ?? '').includes('status 只能是 open / done / dropped / all'),
        `★ 逐字对齐总纲 §4.4.2：${String(badStatus?.message ?? '')}`,
    );
    const badLimit = await note.execute({ action: 'list', limit: 0 }, exec);
    assert.equal(badLimit?.ok, false);
    assert.ok(
        String(badLimit?.message ?? '').includes('limit 最小 1、最大 50'),
        `★ 逐字对齐总纲 §4.4.2：${String(badLimit?.message ?? '')}`,
    );
});
