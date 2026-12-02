/**
 * M14（里程碑 14）：欠账挂靠「已完成验收」→ goal_debts 把这类条目挪出主清单。
 *
 * 覆盖三条验收：
 *   ① goal_owe 能接收并落盘 milestone（不带时默认空串，行为与今天一致）；
 *   ② goal_debts 分层生效：挂在**已完成**验收上的条目 → 标 covered + coveredBy，
 *      并从主清单挪到 coveredByMilestone；没挂 / 挂到还没做完的验收 → 留在主清单；
 *   ③ 契约里没有那条验收（或压根没有契约）→ 挂的账**仍留在主清单**（宁可多显示，不可误吞）。
 *
 * ⚠ 本文件**不写命名辅助函数**（图谱闸按「新增函数」授权，测试里的辅助函数也会被算成未授权的 fn_added）——一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

const EXEC = { agent: { session: { id: 's1' } } };

test('M14-① goal_owe 能接收并落盘 milestone（不带时默认空串）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const definitions = buildGoalToolDefinitions({ ledger });
    const owe = definitions.find((d) => d.name === 'goal_todo');

    const withMilestone = await owe.execute({ action: 'owe', type: 'promise', content: '写 README', evidence: 'a.md', milestone: '3' },
        EXEC,
    );
    assert.equal(withMilestone.ok, true, '★ 带 milestone 的欠账必须能记');

    const debts = await ledger.debts('s1');
    assert.equal(debts.length, 1);
    assert.equal(debts[0].milestone, '3', '★ milestone 必须能从账本读回来');

    // 不带 milestone → 空串，行为与今天一致（不挂靠 → 永远留在 goal_debts 主清单）
    const withoutMilestone = await owe.execute({ action: 'owe', type: 'promise', content: '写别的', evidence: 'b.md' },
        EXEC,
    );
    assert.equal(withoutMilestone.ok, true);
    const all = await ledger.debts('s1');
    assert.equal(all.length, 2);
    assert.equal(all.find((one) => one.content === '写别的').milestone, '', '★ 不带时默认空串');
});

test('M14-② goal_debts 分层：挂在已完成验收上的挪进 coveredByMilestone，其余留在主清单', async () => {
    const port = memoryLedgerPort();
    const ledger = createLedger(port);
    // 契约：3 条验收；第 3 条已完成（整条勾上）
    port.append('s1', {
        goalId: 's1',
        revision: 1,
        at: Date.now(),
        kind: 'declare',
        from: null,
        to: {
            objective: '里程碑挂靠测试',
            allow: [],
            deny: [],
            acceptance: [
                { title: '第一条验收', milestones: [] },
                { title: '第二条验收', milestones: [] },
                { title: '第三条验收', milestones: [] },
            ],
        },
        by: 'human',
        reason: 'test fixture',
    });
    port.append('s1', {
        goalId: 's1',
        revision: 2,
        at: Date.now(),
        kind: 'accept',
        by: 'human',
        reason: 'test fixture',
        accept: { index: 2, checked: true, text: '第三条验收', evidence: 'x', exitCode: 0 },
    });

    const definitions = buildGoalToolDefinitions({ ledger });
    const owe = definitions.find((d) => d.name === 'goal_todo');
    const query = definitions.find((d) => d.name === 'goal_query');

    await owe.execute({ action: 'owe', type: 'promise', content: '挂第三条的账', evidence: 'a.md', milestone: '3' }, EXEC);
    await owe.execute({ action: 'owe', type: 'promise', content: '不挂的账', evidence: 'b.md' }, EXEC);
    await owe.execute({ action: 'owe', type: 'promise', content: '挂第一条的账', evidence: 'c.md', milestone: '1' }, EXEC);

    const result = await query.execute({ what: 'debts', }, EXEC);
    assert.equal(result.ok, true);

    // 主清单：只剩「没挂的」+「挂着但那条验收还没做完的」
    assert.equal(result.debts.length, 2, '★ 主清单必须只剩没被覆盖的 2 条');
    assert.deepEqual(
        result.debts.map((one) => one.content).sort(),
        ['不挂的账', '挂第一条的账'],
        '★ 被覆盖的那条不能留在主清单里',
    );
    assert.equal(result.debts.every((one) => one.covered === false), true, '★ 主清单里的条目 covered 必须是 false');

    // 被覆盖的那条：covered=true + coveredBy 指到那条验收
    assert.equal(result.coveredByMilestone.length, 1, '★ 被覆盖的条目必须单独列出来');
    assert.equal(result.coveredByMilestone[0].content, '挂第三条的账');
    assert.equal(result.coveredByMilestone[0].covered, true);
    assert.equal(result.coveredByMilestone[0].coveredBy, '第三条验收', '★ coveredBy 必须指到命中的验收');
    assert.equal(result.coveredByMilestone[0].milestone, '3');

    // ★ 严格 schema（顶层 additionalProperties:false）：新返回键必须在 output.schema 里声明
    assert.ok(query.output.schema.properties.coveredByMilestone, '★ coveredByMilestone 必须在 output.schema 里声明');
    assert.ok(query.output.schema.properties.debts.items.properties.milestone, '★ milestone 必须在 debts.items 里声明');
    assert.ok(query.output.schema.properties.debts.items.properties.covered, '★ covered 必须在 debts.items 里声明');
});

test('M14-③ 契约里没有那条验收 / 没有契约 → 挂的账仍留在主清单（宁可多显示，不可误吞）', async () => {
    // 情形一：契约里只有 1 条验收 → 没有「第 3 条」
    const port = memoryLedgerPort();
    const ledger = createLedger(port);
    port.append('s1', {
        goalId: 's1',
        revision: 1,
        at: Date.now(),
        kind: 'declare',
        from: null,
        to: {
            objective: '只有一条验收',
            allow: [],
            deny: [],
            acceptance: [{ title: '只有一条', milestones: [] }],
        },
        by: 'human',
        reason: 'test fixture',
    });
    const definitions = buildGoalToolDefinitions({ ledger });
    const owe = definitions.find((d) => d.name === 'goal_todo');
    const query = definitions.find((d) => d.name === 'goal_query');
    await owe.execute({ action: 'owe', type: 'promise', content: '挂第三条的账（契约里没有第三条）', evidence: 'a.md', milestone: '3' },
        EXEC,
    );
    const result = await query.execute({ what: 'debts', }, EXEC);
    assert.equal(result.ok, true);
    assert.equal(result.debts.length, 1, '★ 匹配不上必须留在主清单');
    assert.equal(result.debts[0].milestone, '3');
    assert.equal(result.coveredByMilestone.length, 0, '★ 匹配不上不许被吞');

    // 情形二：压根没有契约 → 一条都不许被覆盖
    const bareLedger = createLedger(memoryLedgerPort());
    const bareDefinitions = buildGoalToolDefinitions({ ledger: bareLedger });
    await bareDefinitions.find((d) => d.name === 'goal_todo').execute({ action: 'owe', type: 'promise', content: '没契约也挂着', evidence: 'a.md', milestone: '3' },
        EXEC,
    );
    const bareResult = await bareDefinitions.find((d) => d.name === 'goal_query').execute({ what: 'debts',  what: 'debts' }, EXEC);
    assert.equal(bareResult.ok, true);
    assert.equal(bareResult.debts.length, 1, '★ 没有契约必须留在主清单');
    assert.equal(bareResult.coveredByMilestone.length, 0, '★ 没有契约不许被吞');
});
