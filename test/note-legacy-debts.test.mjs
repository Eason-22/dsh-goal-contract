/**
 * v5（0.5.0）/ P2-1：**旧欠账的读侧兼容** + 命名口径 —— 行为级用例。
 *
 * ★ 守的是三件事：
 *   ① **旧账在 note.list 里看得见**（0.4.0 的 promise / owed / loose-end / temp-file）；
 *   ② **旧账能销**（用 note 的 settle 把它结掉 —— 不迁移、不改写老账本）；
 *   ③ **命名口径不许同名两义**（t8-F9）：
 *      `notesOpen` = 未结 note 数（未完结事项）；
 *      `debtsOpen` = 未清欠账数；
 *      老字段 `openNotes` 已消失（它原本装的是欠账数，名字却像 note 数 ⇒ 歧义）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

const SILENT = { warn() {}, error() {}, info() {}, log() {} };
const SESSION = 's-note-legacy';
const EXEC = { agent: { session: { id: SESSION } } };

function toolOf(defs, name) {
    const found = defs.find((one) => one.name === name);
    assert.ok(found, `必须真的注册上 ${name}`);
    return found;
}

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

/** 往账本里塞一条 **0.4.0 的旧欠账**（kind='owe'）。 */
async function seedLegacyDebt(ledger, { id = 'd1-legacy', type = 'promise', content = '回头把导出补上' } = {}) {
    await ledger.append({
        goalId: SESSION,
        revision: 0,
        at: 1_700_000_000_000,
        kind: 'owe',
        reason: '记一笔欠账',
        by: 'model',
        debt: {
            id,
            type,
            content,
            evidence: '原话：「回头把导出补上」',
            status: 'open',
            source: 'auto',
        },
    });
    return id;
}

test('★ v5：旧欠账在 note.list 里看得见（标成 legacy，类型只作内部 source 标签）', async () => {
    const { ledger, defs } = setup();
    await seedLegacyDebt(ledger);
    const listed = await toolOf(defs, 'goal_note').execute({ action: 'list', status: 'all' }, EXEC);
    assert.equal(listed?.ok, true);
    assert.equal(listed?.notes?.length, 1, '★ 旧账在 note.list 里看得见');
    assert.equal(listed?.notes?.[0]?.legacy, true, '★ 标成 legacy（能认出它是旧账）');
    assert.equal(listed?.notes?.[0]?.text, '回头把导出补上', '★ 正文是旧账的 content');
});

test('★ v5：旧欠账能被 note 的 settle 销掉（不迁移、不改写老账本）', async () => {
    const { ledger, defs } = setup();
    const id = await seedLegacyDebt(ledger);
    const note = toolOf(defs, 'goal_note');

    const settled = await note.execute({ action: 'settle', id, status: 'done' }, EXEC);
    assert.equal(settled?.ok, true, `旧账必须能销：${String(settled?.message ?? '')}`);
    assert.equal(settled?.openCount, 0, '★ 销完未结 0 条');

    const after = await note.execute({ action: 'list', status: 'all' }, EXEC);
    assert.equal(after?.notes?.[0]?.status, 'done', '★ 状态变成 done');
});

test('★ v5：销一条不存在的 note ⇒ 明确失败并说清没有这条', async () => {
    const { defs } = setup();
    const result = await toolOf(defs, 'goal_note').execute({
        action: 'settle', id: 'n9-不存在', status: 'done',
    }, { agent: { session: { id: SESSION } } });
    assert.equal(result?.ok, false);
    assert.ok(
        String(result?.message ?? '').includes('n9-不存在'),
        `★ 要说清没有这一条：${String(result?.message ?? '')}`,
    );
});

test('★ v5：命名口径 —— notesOpen 是未结 note 数、debtsOpen 是未清欠账数，老字段 openNotes 不许再出现', async () => {
    const { ledger, defs } = setup();
    await seedLegacyDebt(ledger);
    const note = toolOf(defs, 'goal_note');
    await note.execute({
        action: 'add', text: '一条真的未完结事项', cue: { keywords: ['导出'] },
    }, EXEC);
    // ★ 先声明一份契约（status 的主路径要读契约；没有契约会走早退分支）。
    await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare',
        objective: '把插件升到 0.5.0',
        acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '全绿' }] }],
    }, EXEC);

    const status = await toolOf(defs, 'goal_lifecycle').execute({ action: 'status' }, EXEC);
    assert.equal(status?.ok, true);
    assert.equal(status?.notesOpen, 1, '★ notesOpen = 未结 note 数（1 条真 note）');
    assert.equal(status?.debtsOpen, 1, '★ debtsOpen = 未清欠账数（1 条旧账）');
    assert.equal(
        Object.prototype.hasOwnProperty.call(status, 'openNotes'),
        false,
        '★ 老字段 openNotes 不许再出现（名字与含义对不上）',
    );
});

test('★ v5：老账本（只有 kind=\'owe\'，没有一条 note）在 status 里 notesOpen = 0', async () => {
    const { ledger, defs } = setup();
    await seedLegacyDebt(ledger);
    await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare',
        objective: '把插件升到 0.5.0',
        acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '全绿' }] }],
    }, EXEC);
    const status = await toolOf(defs, 'goal_lifecycle').execute({ action: 'status' }, EXEC);
    assert.equal(status?.notesOpen, 0, '★ 旧账不算 note（note 数是 0）');
    assert.equal(status?.debtsOpen, 1, '★ 旧账算欠账');
});
