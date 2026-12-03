/**
 * ★★ task-20：`goal_route` 的 `replace` **前置检查** —— 旧验收没结案就别换目标。
 *
 * 要修的真 bug（用户 2026-11-24 拍板方案 A）：
 *   `replace` 只换目标陈述（objective），**不碰验收条目（acceptance）** ——
 *   换完目标后，旧目标的验收原样留着标「进行中」，账本里**没有任何一条记录说明它们怎么了**：
 *   目标和验收对不上，但没人知道。
 *   用户拍板的修法：**能自动判断的自动做，判断不了的才拦** ——
 *   旧验收**全勾完** → 自动写一条结案记录（kind='acceptance-closed'）再照常 replace；
 *   旧验收**没勾完** → **拒绝**这次 replace，并把三条出路说清楚。
 *
 * ★ 四条硬规矩（本文件就是它们的行为级证据）：
 *  ① 检查必须在**读出 current 之后、任何 ledger.append 之前** —— 不满足条件时账本一笔都不写
 *     （不许出现「目标没换掉、账本里却留了一条半截记录」这种半截状态）；
 *  ② 拒绝时账本**逐条相等**（不是 +1、不是 +0.5 —— 整本账本一个字节都不许变）；
 *  ③ `append` **不受**这道闸影响（它不改验收，不该被拦）；
 *  ④ 旧验收为空 → 没东西可结 → **不写**结案记录（没东西可结还留一条空记录，比没有记录更坏）。
 *
 * ⚠ 本文件**不写命名辅助函数**（图谱闸按「新增函数」授权，测试里的辅助函数
 *   也会被算成未授权的 fn_added）—— 一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort, reduceAcceptanceState } from '../src/ledger.js';

// ── ① 旧验收没做完 → 当场拒，账本逐条一个字节都不许变 ─────────────────────────
test('★★ task-20 replace：旧验收没做完 → 当场拒，账本逐条相等（一条都不许写）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({
        ledger,
        routeState: {
            pending: () => ({
                quote: '跑通测试',
                hint: '那条又坏了',
                near: '跑通测试',
                conf: 0.9,
                userText: '跑通测试',
            }),
            settled: () => null,
            resolve: () => {},
        },
    });
    const tool = defs.find((one) => one.name === 'goal_contract');
    assert.ok(tool, '★ 必须有 goal_route');
    const exec = { agent: { session: { id: 's-r20-1' } } };
    await ledger.append({
        goalId: 's-r20-1',
        revision: 1,
        at: Date.now(),
        kind: 'declare',
        to: { objective: '旧目标全文', allow: [], deny: [], acceptance: ['条 A', '条 B'] },
    });
    // 只勾了「条 A」——「条 B」还没做（就是这次要拦的情况）。
    await ledger.append({
        goalId: 's-r20-1',
        revision: 1,
        at: Date.now(),
        kind: 'accept',
        by: 'model',
        accept: { index: 0, checked: true, text: '条 A', evidence: 'node --test', exitCode: 0 },
    });
    const before = await ledger.history('s-r20-1');

    const rejected = await tool.execute(
        { action: 'replace', replaceText: '新目标全文', reason: '用户要换目标' },
        exec,
    );

    // ── 被拒 ──
    assert.notEqual(rejected?.ok, true, '★★ 旧验收没做完 → 必须拒（不许悄悄把目标换掉）');
    assert.equal(rejected?.status, 'error', '★ 被拒时要回 error 状态');
    const message = String(rejected?.message ?? '');
    assert.match(message, /条 B/u, '★★ 要点名是哪一条没做完');
    assert.equal(message.includes('条 A'), false, '★ 已经做完的那条不该被列进「没做完」');
    assert.match(message, /1 条/u, '★ 要说清还有几条没做完');
    // ── 三条出路（逐条写清怎么做）──
    assert.match(message, /goal_item/u, '★ 出路①要说清用 goal_accept 标完成');
    assert.match(message, /goal_contract/u, '★ 出路②要说清怎么明确废弃');
    assert.match(message, /append/u, '★ 出路③要说清「只是追加内容」就用 append');

    // ★★★ 账本一笔都不写：**逐条相等**（不只是条目数相同）。
    const after = await ledger.history('s-r20-1');
    assert.equal(after.length, before.length, '★★ 被拒的调用不许写账本（条目数必须完全相同）');
    assert.deepEqual(after, before, '★★ 被拒的调用不许写账本（账本必须逐条相等，一个字节都不许变）');
    assert.equal(
        after.filter((one) => one?.kind === 'acceptance-closed').length,
        0,
        '★ 不许写结案记录（结案是「全做完」时的事）',
    );
    assert.equal(
        after.filter((one) => one?.kind === 'route').length,
        0,
        '★ 不许写路由留痕（不许出现「目标没换掉、账本里却留了一条半截记录」）',
    );
    assert.equal(
        after.filter((one) => one?.kind === 'amend').length,
        0,
        '★ 不许写 amend（目标确实没换）',
    );
    // 目标还是原来那段。
    const contract = await ledger.read('s-r20-1');
    assert.equal(contract?.objective, '旧目标全文', '★★ 目标必须还是原来那段（没被换掉）');
});

// ── ② 旧验收全做完 → 自动结案，再照常 replace ────────────────────────────────
test('★★ task-20 replace：旧验收全做完 → 自动写结案记录，旧验收不再标「进行中」', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({
        ledger,
        routeState: {
            pending: () => ({
                quote: '跑通测试',
                hint: '那条又坏了',
                near: '跑通测试',
                conf: 0.9,
                userText: '跑通测试',
            }),
            settled: () => null,
            resolve: () => {},
        },
    });
    const tool = defs.find((one) => one.name === 'goal_contract');
    assert.ok(tool, '★ 必须有 goal_route');
    const exec = { agent: { session: { id: 's-r20-2' } } };
    await ledger.append({
        goalId: 's-r20-2',
        revision: 1,
        at: Date.now(),
        kind: 'declare',
        to: { objective: '旧目标全文', allow: [], deny: [], acceptance: ['条 A', '条 B'] },
    });
    await ledger.append({
        goalId: 's-r20-2',
        revision: 1,
        at: Date.now(),
        kind: 'accept',
        by: 'model',
        accept: { index: 0, checked: true, text: '条 A', evidence: 'node --test', exitCode: 0 },
    });
    await ledger.append({
        goalId: 's-r20-2',
        revision: 1,
        at: Date.now(),
        kind: 'accept',
        by: 'model',
        accept: { index: 1, checked: true, text: '条 B', evidence: 'node --test', exitCode: 0 },
    });
    const before = await ledger.history('s-r20-2');

    const replaced = await tool.execute(
        { action: 'replace', replaceText: '新目标全文', reason: '用户要换目标' },
        exec,
    );

    assert.equal(replaced?.ok, true, '★★ 旧验收全做完 → 放行');
    const after = await ledger.history('s-r20-2');
    // 账本多四条：route 留痕 + queue 结算 + **acceptance-closed 结案** + amend 换目标。
    // （route / queue / amend 这三条是 replace 本来就有的 —— 结案是本次新增的那一条。）
    assert.equal(after.length, before.length + 4, '★★ 账本多四条（route + queue + 结案 + amend）');
    assert.equal(
        after.filter((one) => one?.kind === 'route').length,
        1,
        '★ 路由留痕一条',
    );
    assert.equal(
        after.filter((one) => one?.kind === 'queue').length,
        1,
        '★ 队列结算一条',
    );
    assert.equal(
        after.filter((one) => one?.kind === 'amend').length,
        1,
        '★ 换目标的 amend 一条',
    );
    // ★ 结案记录：说的是「旧验收全做完，随旧目标结案归档」。
    const closedEntries = after.filter((one) => one?.kind === 'acceptance-closed');
    assert.equal(closedEntries.length, 1, '★★ 恰好一条结案记录');
    assert.deepEqual(
        [...closedEntries[0].closed.closedAcceptanceTitles],
        ['条 A', '条 B'],
        '★★ 结案的是旧验收的全部标题（标题原文，不是序号）',
    );
    assert.equal(closedEntries[0].closed.reason, 'goal-replaced', '★ 结案原因是「目标被换掉」');

    // 目标真的换了。
    const contract = await ledger.read('s-r20-2');
    assert.equal(contract?.objective, '新目标全文', '★★ 目标换掉了');

    // ★★★ 这就是被修的那个现象：旧验收不再原样挂着标「进行中」。
    const state = reduceAcceptanceState(after, contract.acceptance);
    assert.equal(state.closedCount, 2, '★★ 两条旧验收都结案了');
    assert.equal(state.total, 0, '★★ 已结案的条目不再计入「进行中」的分母');
    assert.equal(state.total - state.done, 0, '★★ 没有一条旧验收还挂着「进行中」');
});

// ── ③ 旧验收为空 → 放行，但不写结案记录（没东西可结） ────────────────────────
test('★★ task-20 replace：旧验收为空 → 放行，且不写结案记录（没东西可结）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({
        ledger,
        routeState: {
            pending: () => ({
                quote: '跑通测试',
                hint: '那条又坏了',
                near: '跑通测试',
                conf: 0.9,
                userText: '跑通测试',
            }),
            settled: () => null,
            resolve: () => {},
        },
    });
    const tool = defs.find((one) => one.name === 'goal_contract');
    assert.ok(tool, '★ 必须有 goal_route');
    const exec = { agent: { session: { id: 's-r20-3' } } };
    await ledger.append({
        goalId: 's-r20-3',
        revision: 1,
        at: Date.now(),
        kind: 'declare',
        to: { objective: '旧目标全文', allow: [], deny: [], acceptance: [] },
    });
    const before = await ledger.history('s-r20-3');

    const replaced = await tool.execute(
        { action: 'replace', replaceText: '新目标全文', reason: '用户要换目标' },
        exec,
    );

    assert.equal(replaced?.ok, true, '★ 旧验收为空 → 放行（没东西要交代）');
    const after = await ledger.history('s-r20-3');
    assert.equal(
        after.filter((one) => one?.kind === 'acceptance-closed').length,
        0,
        '★★ 没东西可结 → 不许写结案记录（空记录比没有记录更坏）',
    );
    assert.equal(after.length, before.length + 3, '★ 账本只多 route + queue + amend 三条（没有结案那条）');
    const contract = await ledger.read('s-r20-3');
    assert.equal(contract?.objective, '新目标全文', '★ 目标换掉了');
});

// ── ④ append 不受这道闸影响（它不改验收，不该被拦） ──────────────────────────
test('★★ task-20 append 不受这道闸影响：验收没做完也照样追加成功（只拦 replace）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({
        ledger,
        routeState: {
            pending: () => ({
                quote: '跑通测试',
                hint: '那条又坏了',
                near: '跑通测试',
                conf: 0.9,
                userText: '跑通测试',
            }),
            settled: () => null,
            resolve: () => {},
        },
    });
    const tool = defs.find((one) => one.name === 'goal_contract');
    assert.ok(tool, '★ 必须有 goal_route');
    const exec = { agent: { session: { id: 's-r20-4' } } };
    await ledger.append({
        goalId: 's-r20-4',
        revision: 1,
        at: Date.now(),
        kind: 'declare',
        to: { objective: '旧目标全文', allow: [], deny: [], acceptance: ['条 A'] },
    });

    // 「条 A」一条都没勾（正是 replace 会被拦的状态）—— append 照样放行。
    const appended = await tool.execute(
        { action: 'append', appendText: '再加一句', reason: '用户要补一段' },
        exec,
    );

    assert.equal(appended?.ok, true, '★★ append 不改验收，不该被这道闸拦');
    const contract = await ledger.read('s-r20-4');
    assert.ok(
        String(contract?.objective ?? '').includes('再加一句'),
        '★ 那段文字原样进了目标',
    );
    assert.ok(
        String(contract?.objective ?? '').includes('旧目标全文'),
        '★ append 只追加：原有目标一个字都没改',
    );
    const after = await ledger.history('s-r20-4');
    assert.equal(
        after.filter((one) => one?.kind === 'acceptance-closed').length,
        0,
        '★ append 不写结案记录（它没换目标）',
    );
});
