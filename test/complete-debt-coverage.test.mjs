/**
 * ★★ task-168：goal_complete 的欠账闸与 goal_debts 的主清单**口径统一**（coveredByMilestone 判定对齐）。
 *
 * ★ 要钉住的真问题（**改动前就有的**行为，本单把它修掉）：
 *   一条欠账挂在某条验收上，而那条验收**已经做完** → goal_debts 把它挪进
 *   coveredByMilestone（**不在主清单里**，文案说「不用再追」）；
 *   但 goal_complete 的欠账闸只看 status → **拿它挡路** → 目标永远关不掉，
 *   而用户在 goal_debts 主清单里**根本找不到**它（像凭空多出来的拦路虎）。
 *
 * ★ 本单的口径（队长裁决 = 取 goal_debts 那一侧，因为它是对外口径）：
 *   挂在**已完成**验收上的欠账 → **不再挡路**；
 *   挂在**还没做完**的验收上 / 没挂验收 / 挂了但契约里没那条 → **照旧挡路**
 *   （原则：宁可多显示，不可误吞）。
 *
 * ★★ 结构性保障：两边现在走**同一个函数**（debtCoveredByAcceptance）→ 口径**不可能再漂**。
 *
 * ⚠ 本文件**不写命名辅助函数**（图谱闸按「新增函数」授权，测试里的辅助函数也会被算成未授权的 fn_added）——一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

test('★ 168-① 验收**还没做完**：挂那条验收的欠账 → 挡路 + 留在 goal_debts 主清单（两边口径一致）', async () => {
    const port = memoryLedgerPort();
    const ledger = createLedger(port);
    port.append('s168a', {
        goalId: 's168a',
        revision: 1,
        at: Date.now(),
        kind: 'declare',
        from: null,
        to: {
            objective: '口径统一测试',
            allow: [],
            deny: [],
            acceptance: [
                { title: '第一条验收', milestones: [] },
                { title: '第二条验收', milestones: [] },
            ],
        },
        by: 'human',
        reason: 'test fixture',
    });
    const defs = buildGoalToolDefinitions({ ledger });
    const exec = { agent: { session: { id: 's168a' } } };
    const owe = defs.find((d) => d.name === 'goal_todo');
    const complete = defs.find((d) => d.name === 'goal_lifecycle');
    const query = defs.find((d) => d.name === 'goal_query');

    await owe.execute({ action: 'owe', type: 'promise', content: '挂第一条的账', evidence: 'a.md', milestone: '1' }, exec);

    // 对外口径：验收没做完 → 留在主清单里（在追）。
    const listed = await query.execute({ what: 'debts', }, exec);
    assert.equal(listed.debts.length, 1, '★ 验收没做完 → 欠账必须在 goal_debts 主清单里');
    assert.equal(listed.debts[0].content, '挂第一条的账');
    assert.equal(listed.debts[0].covered, false);
    assert.equal(listed.coveredByMilestone.length, 0, '★ 不许被误吞进 coveredByMilestone');

    // 闸：主清单在追的 → 也必须挡路（口径一致）。
    const done = await complete.execute({ action: 'complete', reason: '这个理由写得够长，能过长度门槛' }, exec);
    assert.equal(done.ok, false, '★★ goal_complete 必须被这条欠账挡住');
    assert.match(String(done.message), /还有 1 条欠账没清/, '★ 拒绝文案要说清还欠几条');
    assert.match(String(done.message), /挂第一条的账/, '★ 拒绝文案要逐条列出欠的是什么');
});

test('★★ 168-② 验收**已经做完**：挂那条验收的欠账 → **不挡路** + 挪进 coveredByMilestone（两边口径一致）', async () => {
    const port = memoryLedgerPort();
    const ledger = createLedger(port);
    port.append('s168b', {
        goalId: 's168b',
        revision: 1,
        at: Date.now(),
        kind: 'declare',
        from: null,
        to: {
            objective: '口径统一测试',
            allow: [],
            deny: [],
            acceptance: [
                { title: '第一条验收', milestones: [] },
                { title: '第二条验收', milestones: [] },
            ],
        },
        by: 'human',
        reason: 'test fixture',
    });
    // 第一条验收**整条勾上**（= 它做到了）→ 它就是「已完成验收」。
    port.append('s168b', {
        goalId: 's168b',
        revision: 2,
        at: Date.now(),
        kind: 'accept',
        by: 'human',
        reason: 'test fixture',
        accept: { index: 0, checked: true, text: '第一条验收', evidence: 'x', exitCode: 0 },
    });
    const defs = buildGoalToolDefinitions({ ledger });
    const exec = { agent: { session: { id: 's168b' } } };
    const owe = defs.find((d) => d.name === 'goal_todo');
    const complete = defs.find((d) => d.name === 'goal_lifecycle');
    const query = defs.find((d) => d.name === 'goal_query');

    await owe.execute({ action: 'owe', type: 'promise', content: '挂第一条的账', evidence: 'a.md', milestone: '1' }, exec);

    // 对外口径：验收已做完 → 不在主清单，挪进 coveredByMilestone。
    const listed = await query.execute({ what: 'debts', }, exec);
    assert.equal(listed.debts.length, 0, '★ 已完成的验收 → 欠账必须不在 goal_debts 主清单里');
    assert.equal(listed.coveredByMilestone.length, 1, '★ 它必须出现在 coveredByMilestone 里');
    assert.equal(listed.coveredByMilestone[0].covered, true);
    assert.equal(listed.coveredByMilestone[0].coveredBy, '第一条验收');

    // ★★ 闸：同一条欠账**不许再挡路**（口径与上面那行一致）。
    const done = await complete.execute({ action: 'complete', reason: '这个理由写得够长，能过长度门槛' }, exec);
    assert.equal(done.ok, true, `★★ goal_complete 不许被这条欠账挡住（实际：${done.message}）`);
    assert.equal(done.state, 'complete');
    assert.match(String(done.message), /另有 1 条欠账挂在/, '★ 完成文案要说清「有几条不挡路」（别让数字对不上时用户以为记错了）');
});

test('★ 168-③ 对照：**没挂验收**的欠账 → 照旧挡路 + 留在主清单（本单不许把它也放过）', async () => {
    const port = memoryLedgerPort();
    const ledger = createLedger(port);
    port.append('s168c', {
        goalId: 's168c',
        revision: 1,
        at: Date.now(),
        kind: 'declare',
        from: null,
        to: {
            objective: '口径统一测试',
            allow: [],
            deny: [],
            acceptance: [{ title: '第一条验收', milestones: [] }],
        },
        by: 'human',
        reason: 'test fixture',
    });
    const defs = buildGoalToolDefinitions({ ledger });
    const exec = { agent: { session: { id: 's168c' } } };
    const owe = defs.find((d) => d.name === 'goal_todo');
    const complete = defs.find((d) => d.name === 'goal_lifecycle');
    const query = defs.find((d) => d.name === 'goal_query');

    await owe.execute({ action: 'owe', type: 'promise', content: '不挂的账', evidence: 'b.md' }, exec);

    const listed = await query.execute({ what: 'debts', }, exec);
    assert.equal(listed.debts.length, 1, '★ 没挂验收 → 欠账留在主清单');
    assert.equal(listed.coveredByMilestone.length, 0);

    const done = await complete.execute({ action: 'complete', reason: '这个理由写得够长，能过长度门槛' }, exec);
    assert.equal(done.ok, false, '★★ 没挂验收的欠账必须照旧挡路');
    assert.match(String(done.message), /还有 1 条欠账没清/);
});

test('★ 168-④ 对照：挂了**契约里没有**的验收 → 照旧挡路 + 留在主清单（宁可多显示，不可误吞）', async () => {
    const port = memoryLedgerPort();
    const ledger = createLedger(port);
    port.append('s168d', {
        goalId: 's168d',
        revision: 1,
        at: Date.now(),
        kind: 'declare',
        from: null,
        to: {
            objective: '口径统一测试',
            allow: [],
            deny: [],
            acceptance: [{ title: '第一条验收', milestones: [] }],
        },
        by: 'human',
        reason: 'test fixture',
    });
    const defs = buildGoalToolDefinitions({ ledger });
    const exec = { agent: { session: { id: 's168d' } } };
    const owe = defs.find((d) => d.name === 'goal_todo');
    const complete = defs.find((d) => d.name === 'goal_lifecycle');
    const query = defs.find((d) => d.name === 'goal_query');

    // 挂了「第 9 条」，但契约里只有 1 条 → 匹配不上 → 必须留在主清单、照旧挡路。
    await owe.execute({ action: 'owe', type: 'promise', content: '挂不存在那条的账', evidence: 'c.md', milestone: '9' }, exec);

    const listed = await query.execute({ what: 'debts', }, exec);
    assert.equal(listed.debts.length, 1, '★ 匹配不上验收 → 欠账必须留在主清单（不许误吞）');
    assert.equal(listed.coveredByMilestone.length, 0);

    const done = await complete.execute({ action: 'complete', reason: '这个理由写得够长，能过长度门槛' }, exec);
    assert.equal(done.ok, false, '★★ 匹配不上验收的欠账必须照旧挡路');
    assert.match(String(done.message), /还有 1 条欠账没清/);
});

test('★ 168-⑤ 两条混着：一已完成一没完成 → 只有没完成的那条挡路（闸逐条判，不是一刀切）', async () => {
    const port = memoryLedgerPort();
    const ledger = createLedger(port);
    port.append('s168e', {
        goalId: 's168e',
        revision: 1,
        at: Date.now(),
        kind: 'declare',
        from: null,
        to: {
            objective: '口径统一测试',
            allow: [],
            deny: [],
            acceptance: [
                { title: '第一条验收', milestones: [] },
                { title: '第二条验收', milestones: [] },
            ],
        },
        by: 'human',
        reason: 'test fixture',
    });
    // 只把**第二条**勾上（第一条还没做完）。
    port.append('s168e', {
        goalId: 's168e',
        revision: 2,
        at: Date.now(),
        kind: 'accept',
        by: 'human',
        reason: 'test fixture',
        accept: { index: 1, checked: true, text: '第二条验收', evidence: 'x', exitCode: 0 },
    });
    const defs = buildGoalToolDefinitions({ ledger });
    const exec = { agent: { session: { id: 's168e' } } };
    const owe = defs.find((d) => d.name === 'goal_todo');
    const complete = defs.find((d) => d.name === 'goal_lifecycle');
    const query = defs.find((d) => d.name === 'goal_query');

    await owe.execute({ action: 'owe', type: 'promise', content: '挂第一条的账', evidence: 'a.md', milestone: '1' }, exec);
    await owe.execute({ action: 'owe', type: 'promise', content: '挂第二条的账', evidence: 'b.md', milestone: '2' }, exec);

    const listed = await query.execute({ what: 'debts', }, exec);
    assert.equal(listed.debts.length, 1, '★ 主清单只剩没完成那条');
    assert.equal(listed.debts[0].content, '挂第一条的账');
    assert.equal(listed.coveredByMilestone.length, 1);
    assert.equal(listed.coveredByMilestone[0].content, '挂第二条的账');

    const done = await complete.execute({ action: 'complete', reason: '这个理由写得够长，能过长度门槛' }, exec);
    assert.equal(done.ok, false, '★★ 还没完成那条仍然挡路');
    assert.match(String(done.message), /还有 1 条欠账没清/, '★ 挡路的条数必须正好是 1');
    assert.match(String(done.message), /挂第一条的账/, '★ 挡路的必须是没完成那条');
    assert.doesNotMatch(String(done.message), /挂第二条的账/, '★ 已完成那条不许出现在挡路清单里');
    assert.match(String(done.message), /另有 1 条欠账挂在/, '★ 要说清另有一条不挡路');
});
