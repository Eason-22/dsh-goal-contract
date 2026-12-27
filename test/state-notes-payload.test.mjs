/**
 * impl-A：state.notes 归约 / 去重 / 裁剪后仍保留 / 旧欠账投影 / 临时目录排除 / 无 execDoc。
 *
 * 对应契约 T-C1 / T-C2 / T-C3（服务端部分）与 T-A7 的 state payload 断言。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import os from 'node:os';
import path from 'node:path';

import { buildStatePayload, PANEL_ENTRY_LIMIT } from '../src/state-route.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/state-notes-payload.test.mjs' });

const NOTE_KEYS = ['createdAt', 'cue', 'id', 'legacy', 'source', 'status', 'surfacedCount', 'text'];
const CUE_KEYS = ['at', 'keywords', 'milestone', 'paths'];

function noteAdd({ id, text, cue, source = 'user-request', at = 1000, status = 'open' }) {
    return {
        kind: 'note',
        at,
        note: {
            id,
            event: 'add',
            text,
            cue,
            status,
            source,
            fingerprint: `fp-${id}`,
            anchor: { turn: 0, messageId: '' },
            ttlMs: 0,
            surfaced: [],
        },
    };
}

function noteSurfaced(id, count, at = 2000) {
    return {
        kind: 'note',
        at,
        note: {
            id,
            event: 'surfaced',
            surfaced: Array.from({ length: count }, (_, index) => ({ at: at + index, cue: 'cue', turn: index + 1 })),
        },
    };
}

function noteSettle(id, status = 'done', at = 3000) {
    return { kind: 'note', at, note: { id, event: 'settle', status, reason: '已处理完毕' } };
}

const payloadOf = (entries, extra = {}) => buildStatePayload({ sessionId: 's-notes', contract: null, entries, debts: [], ...extra });

test('T-C1：同一 note id 的 add + 31 条 surfaced → state.notes 只 1 条，surfacedCount 31，8 个顶层键固定', () => {
    const cue = { milestone: 'm1', paths: ['src/a.js', 'test/a.test.mjs'], keywords: ['面板', '两列'], at: '2026-12-17T10:00' };
    const entries = [noteAdd({ id: 'n-1', text: '把接口文档补上', cue, source: 'model-promise', at: 1234 }), ...Array.from({ length: 31 }, () => noteSurfaced('n-1', 1))];
    const payload = payloadOf(entries);
    assert.ok(Array.isArray(payload.notes), 'state.notes 必须是数组');
    assert.equal(payload.notes.length, 1, '31 条 surfaced 事件不能变成 31 行');
    const note = payload.notes[0];
    assert.deepEqual(Object.keys(note).sort(), NOTE_KEYS, '每项顶层键固定 8 个');
    assert.equal(note.id, 'n-1');
    assert.equal(note.text, '把接口文档补上');
    assert.equal(note.status, 'open');
    assert.equal(note.source, 'model-promise');
    assert.deepEqual(Object.keys(note.cue).sort(), CUE_KEYS, 'cue 固定 4 键');
    assert.deepEqual(note.cue, cue);
    assert.equal(note.surfacedCount, 31);
    assert.equal(note.createdAt, 1234);
    assert.equal(note.legacy, false);
});

test('T-C1：cue 缺省为空值；空 entries / 缺省 notes 恒数组', () => {
    const empty = buildStatePayload({ sessionId: 's-notes', entries: [] });
    assert.ok(Array.isArray(empty.notes));
    assert.equal(empty.notes.length, 0);
    const payload = payloadOf([noteAdd({ id: 'n-cue', text: '无完整线索', cue: { keywords: ['x'] } })]);
    const note = payload.notes[0];
    assert.deepEqual(Object.keys(note.cue).sort(), CUE_KEYS);
    assert.equal(note.cue.milestone, '');
    assert.deepEqual(note.cue.paths, []);
    assert.deepEqual(note.cue.keywords, ['x']);
    assert.equal(note.cue.at, '');
});

test('T-C2：add → settle done / dropped 后不在 state.notes；只剩可处理的 open 项', () => {
    const entries = [
        noteAdd({ id: 'n-open', text: '还开着的一条', cue: { keywords: ['开'] }, at: 1000 }),
        noteAdd({ id: 'n-done', text: '已结清的一条', cue: { keywords: ['结'] }, at: 1001 }),
        noteSettle('n-done', 'done', 1010),
        noteAdd({ id: 'n-dropped', text: '已作废的一条', cue: { keywords: ['弃'] }, at: 1002 }),
        noteSettle('n-dropped', 'dropped', 1011),
    ];
    const payload = payloadOf(entries);
    assert.deepEqual(payload.notes.map((one) => one.id), ['n-open']);
});

test('T-C2：超过 200 条被裁剪时，开头的老 open note 仍出现在 state.notes（按全量 allEntries 归约）', () => {
    const entries = [
        noteAdd({ id: 'n-oldest', text: '最早记下的未完结事项', cue: { keywords: ['老'] }, at: 100 }),
        ...Array.from({ length: PANEL_ENTRY_LIMIT + 15 }, (_, index) => ({ kind: 'accept', at: 200 + index })),
    ];
    const payload = buildStatePayload({ sessionId: 's-notes', contract: null, entries, debts: [], entryLimit: PANEL_ENTRY_LIMIT });
    assert.ok(payload.entries.length <= PANEL_ENTRY_LIMIT, `entries 被裁剪到 ≤200（实际 ${payload.entries.length}）`);
    assert.equal(payload.entriesTruncated, true, 'entriesTruncated 如实为 true');
    assert.equal(payload.entries.some((one) => one.kind === 'note'), false, '被裁剪后的 entries 里已经没有那条老 note');
    assert.deepEqual(payload.notes.map((one) => one.id), ['n-oldest'], 'state.notes 按全量账本算，老 note 仍在');
    assert.equal(payload.notes[0].text, '最早记下的未完结事项');
});

test('T-C3：旧欠账投影可作 legacy note 出现；与真实 note 同 id 时不重复投影', () => {
    const debts = [
        { id: 'd-old', status: 'open', type: 'owed', content: '历史欠账投影', at: 500 },
        { id: 'n-same', status: 'open', type: 'promise', content: '旧欠账内容', at: 600 },
    ];
    const payload = payloadOf([
        noteAdd({ id: 'n-same', text: '真实 note 内容', cue: { keywords: ['真'] }, source: 'user-request', at: 700 }),
    ], { debts });
    const old = payload.notes.find((one) => one.id === 'd-old');
    assert.ok(old, '旧欠账以 legacy note 出现');
    assert.equal(old.legacy, true);
    assert.equal(old.text, '历史欠账投影');
    const same = payload.notes.filter((one) => one.id === 'n-same');
    assert.equal(same.length, 1, '同 id 只保留一条（真实 note 优先，不重复投影）');
    assert.equal(same[0].legacy, false);
    assert.equal(same[0].text, '真实 note 内容');
});

test('T-C3：系统临时目录 temp-artifact 未结项不出现在 state.notes；工作区路径 / 非 temp-artifact 对照仍出现', () => {
    const tmpFile = path.join(os.tmpdir(), 'dsh-goal-contract-verify-abc.mjs');
    const workspaceFile = path.join(process.cwd(), 'docs', 'tmp-preview.md');
    const entries = [
        noteAdd({ id: 'n-tmp', text: '临时目录里的验证脚本', cue: { paths: [tmpFile] }, source: 'temp-artifact', at: 1001 }),
        noteAdd({ id: 'n-ws', text: '工作区里的临时物', cue: { paths: [workspaceFile] }, source: 'temp-artifact', at: 1002 }),
        noteAdd({ id: 'n-user', text: '用户明确要求记的临时路径', cue: { paths: [tmpFile] }, source: 'user-request', at: 1003 }),
        noteAdd({ id: 'n-mixed', text: '临时目录+工作区混合路径', cue: { paths: [tmpFile, workspaceFile] }, source: 'temp-artifact', at: 1004 }),
    ];
    const payload = payloadOf(entries);
    assert.deepEqual(
        payload.notes.map((one) => one.id).sort(),
        ['n-mixed', 'n-user', 'n-ws'],
        '只排除「source=temp-artifact 且所有非空路径都在 os.tmpdir() 下」的未结项',
    );
});

test('T-A7：buildStatePayload 返回对象不含 execDoc 键', () => {
    const payload = payloadOf([]);
    assert.equal(Object.prototype.hasOwnProperty.call(payload, 'execDoc'), false);
    assert.equal('execDoc' in payload, false);
});
