/**
 * v5（0.5.0）/ P2-1：**未完结事项（note）** —— 工具与形状的行为级用例。
 *
 * ★ 守的是**行为**（工具层的真实返回），不是纯函数：
 *   直接测纯函数会「实现改了、行为没变」也照样绿 —— 守行为才守得住。
 *
 * ★ 三条硬规则（施工总纲 §3.1）：
 *   ① text ≤ 200 码点（超了**拒收**，不静默截断）；
 *   ② cue **至少一个线索**（没有线索 = 永远不会被召回 = 白记 ⇒ 拒收）；
 *   ③ status 只能是 open / done / dropped。
 * ★ 落盘是 append-only（kind='note'），去重 = 同文本指纹 + 24 小时。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { buildGoalToolDefinitions, NOTE_ACTIONS, NOTE_ACTION_KEYS } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import {
    NOTE_DEDUPE_WINDOW_MS,
    NOTE_SOURCES,
    NOTE_STATUSES,
    NOTE_TEXT_MAX,
    noteFingerprint,
    normalizeNote,
} from '../src/notes.js';

const SILENT = { warn() {}, error() {}, info() {}, log() {} };
const SESSION = 's-note-1';
const EXEC = { agent: { session: { id: SESSION } } };

function toolOf(defs, name) {
    const found = defs.find((one) => one.name === name);
    assert.ok(found, `必须真的注册上 ${name}`);
    return found;
}

/** 造一套工具（内存账本 + 固定时刻）。 */
function setup(options = {}) {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({
        ledger,
        now: () => 1_700_000_000_000,
        logger: SILENT,
        ...options,
    });
    return { ledger, defs };
}

/** 一条合法的 cue（至少一个线索）。 */
const CUE = Object.freeze({ keywords: ['导出'] });

test('★ v5：note 工具注册了三个动作（add / list / settle），每个动作认各自的白名单', () => {
    const { defs } = setup();
    const tool = toolOf(defs, 'goal_note');
    assert.deepEqual([...NOTE_ACTIONS], ['add', 'list', 'settle'], '★ 三个动作');
    assert.deepEqual([...(NOTE_ACTION_KEYS?.add ?? [])], ['text', 'cue', 'source'], 'add 这一路');
    // ★ v5（0.5.0）/ P3-1：list 这一路**兼着欠账读侧**（老 goal_query(what:"debts") 归位过来）
    //   ⇒ 它还认 kind（欠账类型）/ sessionId（会话过滤）；**status 与 debtStatus 是两个键**
    //   （前者是 note 状态、后者是欠账状态 —— 不许同名两义）。
    assert.deepEqual(
        [...(NOTE_ACTION_KEYS?.list ?? [])],
        ['status', 'limit', 'kind', 'debtStatus', 'sessionId'],
        'list 这一路（含欠账读侧归位过来的三个键）',
    );
    assert.deepEqual([...(NOTE_ACTION_KEYS?.settle ?? [])], ['id', 'status', 'reason'], 'settle 这一路');
});

test('★ v5：add 记一条（返回 id），list 看得见，settle 能销', async () => {
    const { ledger, defs } = setup();
    const note = toolOf(defs, 'goal_note');

    const added = await note.execute({
        action: 'add',
        text: '导出功能这次也要改出 CSV（用户 12-09 说的）',
        cue: CUE,
    }, EXEC);
    assert.equal(added?.ok, true, `记一条必须成功：${String(added?.message ?? '')}`);
    assert.ok(String(added?.noteId ?? ''), '★ 必须返回这条的 id');
    assert.equal(added?.openCount, 1, '★ 未结 1 条');

    const listed = await note.execute({ action: 'list' }, EXEC);
    assert.equal(listed?.ok, true);
    assert.equal(listed?.notes?.length, 1, '★ list 看得见');
    assert.equal(listed?.notes?.[0]?.text, '导出功能这次也要改出 CSV（用户 12-09 说的）', '★ 正文一字不改');
    assert.deepEqual(listed?.notes?.[0]?.cue?.keywords, ['导出'], '★ 线索原样');

    const settled = await note.execute({
        action: 'settle', id: added.noteId, status: 'done',
    }, EXEC);
    assert.equal(settled?.ok, true, `销一条必须成功：${String(settled?.message ?? '')}`);
    assert.equal(settled?.openCount, 0, '★ 销掉后未结 0 条');

    const after = await note.execute({ action: 'list', status: 'all' }, EXEC);
    assert.equal(after?.notes?.[0]?.status, 'done', '★ 状态是 done');
    const entries = await ledger.history(SESSION);
    assert.equal(entries.filter((one) => one.kind === 'note').length, 2, '★ 落盘是 append-only（记一条 + 销一条）');
});

test('★ v5：非法输入一律中文拒绝（点名是哪个字段），且账本一个字都不写', async () => {
    const cases = [
        [{ action: 'add' }, 'goal_note(action:"add") 缺 text'],
        [{ action: 'add', text: 'x'.repeat(NOTE_TEXT_MAX + 1), cue: CUE }, '正文最长'],
        [{ action: 'add', text: '有正文' }, '必须带至少一个线索'],
        [{ action: 'add', text: '有正文', cue: {} }, '必须带至少一个线索'],
        [{ action: 'add', text: '有正文', cue: { keywords: [] } }, '必须带至少一个线索'],
        [{ action: 'settle', id: 'n1' }, '结算的 status 只能是 done / dropped'],
        [{ action: 'settle', id: 'n1', status: 'open' }, '结算的 status 只能是 done / dropped'],
        [{ action: 'settle', id: 'n1', status: 'dropped' }, 'reason 必填'],
        [{ action: 'list', status: 'zzz' }, 'status 只能是 open / done / dropped / all'],
        [{ action: 'list', limit: 0 }, 'limit 最小 1、最大 50'],
    ];
    for (const [args, needle] of cases) {
        const { ledger, defs } = setup();
        const result = await toolOf(defs, 'goal_note').execute(args, EXEC);
        assert.equal(result?.ok, false, `★ 非法输入必须被拒：${JSON.stringify(args)}`);
        assert.ok(
            String(result?.message ?? '').includes(needle),
            `★ 文案要点名「${needle}」，实际：${String(result?.message ?? '')}`,
        );
        assert.equal(await ledger.currentRevision(SESSION), 0, '★ 拒绝时账本一个字都不写');
    }
});

test('★ v5：settle 只能 done / dropped；dropped 必须写理由', async () => {
    const { defs } = setup();
    const note = toolOf(defs, 'goal_note');
    const added = await note.execute({ action: 'add', text: '临时脚本收尾删掉', cue: { paths: ['scripts/tmp.mjs'] } }, EXEC);
    assert.equal(added?.ok, true);

    const noReason = await note.execute({ action: 'settle', id: added.noteId, status: 'dropped' }, EXEC);
    assert.equal(noReason?.ok, false, '★ dropped 不写理由 ⇒ 拒');
    assert.ok(
        String(noReason?.message ?? '').includes('reason'),
        `★ 要说清要写理由：${String(noReason?.message ?? '')}`,
    );

    const dropped = await note.execute({
        action: 'settle', id: added.noteId, status: 'dropped', reason: '这个临时脚本不用了，已经有正式版本',
    }, EXEC);
    assert.equal(dropped?.ok, true, `写清理由就该放行：${String(dropped?.message ?? '')}`);
    assert.equal(dropped?.noteStatus, 'dropped');
});

test('★ v5：note 的形状 —— text / cue / status / source 与总纲一致', () => {
    assert.deepEqual([...NOTE_STATUSES], ['open', 'done', 'dropped'], '★ status 只有这三个');
    assert.deepEqual(
        [...NOTE_SOURCES],
        ['user-request', 'model-promise', 'temp-artifact', 'assumption'],
        '★ 四类来源（只做内部标签）',
    );
    const note = normalizeNote({
        text: '一条未完结事项',
        cue: { milestone: 'm1', paths: ['src/**'], keywords: ['导出'], at: '2026-12-10T10:00' },
        source: 'temp-artifact',
    });
    assert.equal(note.text, '一条未完结事项');
    assert.equal(note.cue.milestone, 'm1');
    assert.deepEqual(note.cue.paths, ['src/**']);
    assert.deepEqual(note.cue.keywords, ['导出']);
    assert.equal(note.cue.at, '2026-12-10T10:00');
    assert.equal(note.status, 'open', '★ 缺省是 open');
    assert.equal(note.source, 'temp-artifact');
});

test('★ v5：去重 —— 同文本指纹 + 24 小时（跨重启也认得出）', () => {
    const a = noteFingerprint('回头做 X。');
    const b = noteFingerprint('回头做 x');
    const c = noteFingerprint('回头做 Y');
    assert.equal(a, b, '★ 归一化后同样的话 ⇒ 同样指纹（去句末标点 + 英文小写）');
    assert.notEqual(a, c, '★ 不同的话 ⇒ 不同指纹');
    assert.ok(NOTE_DEDUPE_WINDOW_MS === 24 * 60 * 60 * 1000, '★ 去重窗口是 24 小时');
});

test('★ v5：同一句话 24 小时内不重复记（第二次返回同一条的 id）', async () => {
    const { defs } = setup();
    const note = toolOf(defs, 'goal_note');
    const first = await note.execute({ action: 'add', text: '回头做 X', cue: CUE }, EXEC);
    assert.equal(first?.ok, true);
    assert.equal(first?.duplicate, false, '★ 第一次不是重复');

    const second = await note.execute({ action: 'add', text: '回头做 X。', cue: CUE }, EXEC);
    assert.equal(second?.ok, true, '★ 重复不算失败');
    assert.equal(second?.duplicate, true, '★ 第二次算重复');
    assert.equal(second?.noteId, first?.noteId, '★ 返回同一条的 id（没有新建）');
    assert.equal(second?.openCount, 1, '★ 未结还是 1 条');
});

test('★ v5：超过 24 小时后同一句话可以再记一条', async () => {
    let clock = 1_700_000_000_000;
    const { defs } = setup({ now: () => clock });
    const note = toolOf(defs, 'goal_note');
    const first = await note.execute({ action: 'add', text: '回头做 X', cue: CUE }, EXEC);
    assert.equal(first?.duplicate, false);
    clock += NOTE_DEDUPE_WINDOW_MS + 1000;
    const later = await note.execute({ action: 'add', text: '回头做 X', cue: CUE }, EXEC);
    assert.equal(later?.duplicate, false, '★ 窗口外不重复记');
    assert.notEqual(later?.noteId, first?.noteId, '★ 是新的一条');
});

test('★ v5：跨路字段（list 传 text）⇒ 明确失败，不写账本', async () => {
    const { ledger, defs } = setup();
    const result = await toolOf(defs, 'goal_note').execute({ action: 'list', text: '不该认的字段' }, EXEC);
    assert.equal(result?.ok, false);
    assert.ok(
        String(result?.message ?? '').includes('不接受这些字段'),
        `★ 要说清哪些字段不认：${String(result?.message ?? '')}`,
    );
    assert.equal(await ledger.currentRevision(SESSION), 0, '★ 不写账本');
});
