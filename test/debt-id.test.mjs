/**
 * P0-1 回归：**欠账列表必须带 id**。
 *
 * ★ 真机事故（2026-11-07 那个会话）：
 *   `goal_complete` 被拒 → 提示「先把这些欠账处理掉（做完了调 goal_settle 清账，**id 见上**）」
 *   → 但列表里**一条 id 都没有** → `goal_settle` 无从下手 → 目标永远关不掉。
 *   同一个坑 `goal_debts` 的输出也有（人读的 message 里没有 id，只有结构化 debts[] 里有）。
 *
 * ★ 这个文件钉两件事：
 *   ① 两处列表（complete 拒绝 + debts 输出）都带 `[id]`；
 *   ② **只在 id 非空时才加前缀** —— 老账本里的记录可能没 id，不能显示成 `[]` 或 `[undefined]`。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { formatDebtRows } from '../src/client.js';

const SESSION = 'session-debt-id-0001';
const EXEC = { agent: { session: { id: SESSION } } };

/**
 * 造一个内存账本：端口只实现工具要用到的那几个方法。
 *
 * @param {any[]} debts 账本里的欠账条目。
 * @returns {any} 账本。
 */
function ledgerWith(debts) {
    return {
        debts: async () => debts,
        // ★ goal_complete 会先读契约（read）和阶段（state），缺一个就抛 TypeError。
        read: async () => ({ entries: [], contract: null, acceptance: [], revision: 1 }),
        state: async () => ({ phase: 'active', activation: 'armed', revision: 1 }),
        append: async () => ({}),
        currentRevision: async () => 1,
        allDebts: async () => debts,
        list: async () => debts,
    };
}

/**
 * 造一条形状正确的欠账（与 freezeEntry 落盘后的形状一致）。
 *
 * @param {object} patch 覆盖字段。
 * @returns {any} 欠账。
 */
function debt(patch = {}) {
    return {
        id: 'd71-mw666d3s',
        type: 'promise',
        content: '下次我把那个 bug 修掉',
        evidence: '原话：「下次我把那个 bug 修掉」',
        status: 'open',
        at: Date.now() - 3600_000,
        sessionId: SESSION,
        source: 'model',
        anchor: null,
        ...patch,
    };
}

/**
 * 拿指定名字的工具。
 *
 * @param {any} ledger 账本。
 * @param {string} name 工具名。
 * @returns {any} 工具定义。
 */
function toolOf(ledger, name) {
    const tool = buildGoalToolDefinitions({ ledger }).find((item) => item.name === name);
    assert.ok(tool, `${name} 必须注册`);
    return tool;
}

test('★ P0-1：goal_debts 的人读 message 里每条都带 [id]', async () => {
    const tool = toolOf(ledgerWith([debt()]), 'goal_query');
    const result = await tool.execute({ action: 'amend', what: 'debts', }, EXEC);
    assert.equal(result.ok, true);
    assert.match(result.message, /\[d71-mw666d3s\]/, 'message 里必须出现 [id]（这是 goal_todo{settle} 要的参数）');
});

test('★ P0-1：goal_complete 被拒时，列出的每条欠账都带 [id]', async () => {
    // 有未清欠账 → complete 一定被拒，拒绝信息里会列出这些欠账。
    const tool = toolOf(ledgerWith([debt()]), 'goal_lifecycle');
    const result = await tool.execute({ action: 'complete', reason: '活都干完了，收工' }, EXEC);
    assert.notEqual(result.ok, true, '有未清欠账时 complete 必须被拒');
    const text = String(result.message ?? '');
    assert.match(text, /\[d71-mw666d3s\]/, '拒绝信息里必须给出 id，否则用户清不了账');
});

test('★ P0-1：老记录（无 id）不显示空括号', async () => {
    const tool = toolOf(ledgerWith([debt({ id: '' })]), 'goal_query');
    const result = await tool.execute({ action: 'amend', what: 'debts', }, EXEC);
    assert.equal(result.ok, true);
    assert.ok(!result.message.includes('[]'), '没有 id 时不许出现空括号');
    assert.ok(!result.message.includes('[undefined]'), '没有 id 时不许出现 [undefined]');
});

test('★ P0-1：多条欠账，每条各自带自己的 id（不许串号）', async () => {
    const tool = toolOf(
        ledgerWith([
            debt({ id: 'aaa-11111111', content: '第一条' }),
            debt({ id: 'bbb-22222222', content: '第二条' }),
        ]),
        'goal_query',
    );
    const result = await tool.execute({ action: 'amend', what: 'debts', }, EXEC);
    assert.match(result.message, /\[aaa-11111111\][^\n]*第一条/);
    assert.match(result.message, /\[bbb-22222222\][^\n]*第二条/);
});

test('★★ P0-1 面板：formatDebtRows 给面板的每一行都带 id（验收员第 2 次拒的那条）', () => {
    // ★ 面板不是读 tool 的 message，它读的是 formatDebtRows(debts) 产出的行。
    //   所以「面板欠账列表带 id」= 这些行里必须有 id 字段，且与账本一致。
    const rows = formatDebtRows([
        debt({ id: 'panel-aa111111', content: '第一条' }),
        debt({ id: 'panel-bb222222', content: '第二条' }),
    ]);
    assert.equal(rows.length, 2, '两条未清欠账都要出现在面板上');
    for (const row of rows) {
        assert.equal(typeof row.id, 'string');
        assert.ok(row.id.length > 0, '面板每一行都必须带 id（否则用户看着面板也没法清账）');
    }
    assert.deepEqual(rows.map((row) => row.id), ['panel-aa111111', 'panel-bb222222']);
});

test('★★ P0-1 端到端：从 goal_debts 拿到的 id，能直接喂给 goal_todo{settle} 真清掉', async () => {
    //   还要证明「这个 id 真能直接用」—— 那就真调一次 goal_settle。
    const appended = [];
    const rows = [debt({ id: 'e2e-9f8e7d6c', content: '这条要被清掉' })];
    const ledger = {
        debts: async () => rows,
        append: async (entry) => { appended.push(entry); return entry; },
        currentRevision: async () => 1,
        allDebts: async () => rows,
        list: async () => rows,
        read: async () => ({ entries: appended, contract: null, acceptance: [], revision: 1 }),
        state: async () => ({ phase: 'active', activation: 'armed', revision: 1 }),
    };

    // ① 先查：message 里必须能读到 id（用户/模型就是从这行拿的）
    const debtsTool = toolOf(ledger, 'goal_query');
    const listed = await debtsTool.execute({ what: 'debts', }, EXEC);
    const match = String(listed.message).match(/\[([a-z0-9]+-[a-z0-9]+)\]/i);
    assert.ok(match, 'message 里必须能读到 [id]');
    const pickedId = match[1];

    // ② 再用这个 id 真清账 —— 不许报「没有 id 为 X 的欠账」
    const settleTool = toolOf(ledger, 'goal_todo');
    const settled = await settleTool.execute({ action: 'settle', id: pickedId, how: 'done' }, EXEC);
    assert.equal(settled.ok, true, `用 goal_debts 给出的 id 必须能直接清账，实际返回：${settled.message ?? ''}`);
    assert.ok(
        appended.some((entry) => String(entry?.kind ?? '') === 'settle'),
        '清账必须真的往账本追加一条 settle 记录',
    );
});
