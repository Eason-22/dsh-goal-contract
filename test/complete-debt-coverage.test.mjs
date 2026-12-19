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
import { seedLegacyDebt } from './_legacy-debt.mjs';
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
    const owe = defs.find((d) => d.name === 'goal_note');
    const complete = defs.find((d) => d.name === 'goal_lifecycle');
    const query = defs.find((d) => d.name === 'goal_note');

    await seedLegacyDebt(ledger, exec.agent.session.id, { type: 'promise', content: '挂第一条的账', evidence: 'a.md', milestone: '1' });

    // 对外口径：验收没做完 → 留在主清单里（在追）。
    const listed = await query.execute({ action: 'list', }, exec);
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
            // ★ 2026-12-19（§4.5）：收尾闸也看独立里程碑 —— 这里只留本条用例要用的「第一条验收」，
            //   并把它勾上（下面 accept 记录）⇒ 不再因为一条无关的未完成验收被拒。
            acceptance: [
                { title: '第一条验收', milestones: [] },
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
    // ★★★ t32（高-1）：complete 要用户确认（没通道只会先挂着）⇒ 给一条「先申请、点头后才完成」的通道。
    let __confirmN = 0;
    const defs = buildGoalToolDefinitions({ ledger, confirmCompletion: async () => {
        __confirmN += 1;
        return __confirmN === 1
            ? { confirmed: false, rejected: false, at: 0, quote: '', question: '' }
            : { confirmed: true, rejected: false, at: Date.now() + 60_000, quote: '确认收尾', question: '要不要现在收尾？' };
    } });
    const exec = { agent: { session: { id: 's168b' } } };
    const owe = defs.find((d) => d.name === 'goal_note');
    const complete = defs.find((d) => d.name === 'goal_lifecycle');
    const query = defs.find((d) => d.name === 'goal_note');

    await seedLegacyDebt(ledger, exec.agent.session.id, { type: 'promise', content: '挂第一条的账', evidence: 'a.md', milestone: '1' });

    // 对外口径：验收已做完 → 不在主清单，挪进 coveredByMilestone。
    const listed = await query.execute({ action: 'list', }, exec);
    assert.equal(listed.debts.length, 0, '★ 已完成的验收 → 欠账必须不在 goal_debts 主清单里');
    assert.equal(listed.coveredByMilestone.length, 1, '★ 它必须出现在 coveredByMilestone 里');
    assert.equal(listed.coveredByMilestone[0].covered, true);
    assert.equal(listed.coveredByMilestone[0].coveredBy, '第一条验收');

    // ★★ 闸：同一条欠账**不许再挡路**（口径与上面那行一致）。
    await complete.execute({ action: 'complete', reason: '这个理由写得够长，能过长度门槛' }, exec);   // 申请完成
    const done = await complete.execute({ action: 'complete', reason: '这个理由写得够长，能过长度门槛' }, exec);   // 用户确认后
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
    const owe = defs.find((d) => d.name === 'goal_note');
    const complete = defs.find((d) => d.name === 'goal_lifecycle');
    const query = defs.find((d) => d.name === 'goal_note');

    await seedLegacyDebt(ledger, exec.agent.session.id, { type: 'promise', content: '不挂的账', evidence: 'b.md' });

    const listed = await query.execute({ action: 'list', }, exec);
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
    const owe = defs.find((d) => d.name === 'goal_note');
    const complete = defs.find((d) => d.name === 'goal_lifecycle');
    const query = defs.find((d) => d.name === 'goal_note');

    // 挂了「第 9 条」，但契约里只有 1 条 → 匹配不上 → 必须留在主清单、照旧挡路。
    await seedLegacyDebt(ledger, exec.agent.session.id, { type: 'promise', content: '挂不存在那条的账', evidence: 'c.md', milestone: '9' });

    const listed = await query.execute({ action: 'list', }, exec);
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
    const owe = defs.find((d) => d.name === 'goal_note');
    const complete = defs.find((d) => d.name === 'goal_lifecycle');
    const query = defs.find((d) => d.name === 'goal_note');

    await seedLegacyDebt(ledger, exec.agent.session.id, { type: 'promise', content: '挂第一条的账', evidence: 'a.md', milestone: '1' });
    await seedLegacyDebt(ledger, exec.agent.session.id, { type: 'promise', content: '挂第二条的账', evidence: 'b.md', milestone: '2' });

    const listed = await query.execute({ action: 'list', }, exec);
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

// ═══════════════════════════════════════════════════════════════════════
// ★★★ v5（0.5.0）/ P2-1：**未完结事项（note）的收尾闸** —— 三条出路。
// ═══════════════════════════════════════════════════════════════════════

test('★ v5/P2-1：还有未结 note ⇒ complete 被拒，文案给三条出路（出路① note settle status=done / 出路② note settle status=dropped 带理由 / 出路③ complete 带 force:true）', async () => {
    const port = memoryLedgerPort();
    const ledger = createLedger(port);
    port.append('s-note-gate', {
        goalId: 's-note-gate',
        revision: 1,
        at: Date.now(),
        kind: 'declare',
        from: null,
        to: {
            objective: 'note 收尾闸',
            allow: [],
            deny: [],
            acceptance: [{ title: '第一条验收', milestones: [] }],
        },
        by: 'human',
        reason: 'test fixture',
    });
    const defs = buildGoalToolDefinitions({ ledger });
    const exec = { agent: { session: { id: 's-note-gate' } } };
    const note = defs.find((d) => d.name === 'goal_note');
    const complete = defs.find((d) => d.name === 'goal_lifecycle');

    const added = await note.execute({
        action: 'add', text: '回头把导出补上', cue: { keywords: ['导出'] },
    }, exec);
    assert.equal(added.ok, true, `★ 记一条必须成功：${String(added.message ?? '')}`);

    const done = await complete.execute({ action: 'complete', reason: '这个理由写得够长，能过长度门槛' }, exec);
    assert.equal(done.ok, false, '★★ 有未结 note ⇒ complete 必须被拒');
    assert.match(String(done.message), /还有 1 条未完结事项没处理/, '★ 文案要说清还差几条');
    assert.match(String(done.message), /回头把导出补上/, '★ 文案要逐条列出是哪一条');
    // ★★★ 三条出路（逐条给，用户照着就能走）。
    assert.match(String(done.message), /status="done"/, '★ 出路①：真做完了 → settle done');
    assert.match(String(done.message), /status="dropped"/, '★ 出路②：不追了 → settle dropped（带理由）');
    assert.match(String(done.message), /force:true/, '★ 出路③：紧急出口 → force:true');
});

test('★ v5/P2-1：note 销掉之后 ⇒ complete 不再被它挡路', async () => {
    const port = memoryLedgerPort();
    const ledger = createLedger(port);
    port.append('s-note-gate2', {
        goalId: 's-note-gate2',
        revision: 1,
        at: Date.now(),
        kind: 'declare',
        from: null,
        to: {
            objective: 'note 收尾闸',
            allow: [],
            deny: [],
            // ★ 2026-12-19（§4.5）：本条只测 note 闸；不声明未勾的独立里程碑，免得被验收闸先挡。
            acceptance: [],
        },
        by: 'human',
        reason: 'test fixture',
    });
    const defs = buildGoalToolDefinitions({ ledger });
    const exec = { agent: { session: { id: 's-note-gate2' } } };
    const note = defs.find((d) => d.name === 'goal_note');
    const complete = defs.find((d) => d.name === 'goal_lifecycle');

    const added = await note.execute({
        action: 'add', text: '回头把导出补上', cue: { keywords: ['导出'] },
    }, exec);
    const settled = await note.execute({
        action: 'settle', id: added.noteId, status: 'done',
    }, exec);
    assert.equal(settled.ok, true, `★ 销一条必须成功：${String(settled.message ?? '')}`);

    const done = await complete.execute({ action: 'complete', reason: '这个理由写得够长，能过长度门槛' }, exec);
    assert.equal(done.ok, true, `★ note 销掉后不该再被挡：${String(done.message ?? '')}`);
    assert.doesNotMatch(String(done.message ?? ''), /未完结事项/, '★ 文案里不该再有未完结事项');
});

test('★ v5/P2-1：**旧欠账不归 note 闸管**（各有各的闸，口径不混）', async () => {
    const port = memoryLedgerPort();
    const ledger = createLedger(port);
    port.append('s-note-gate3', {
        goalId: 's-note-gate3',
        revision: 1,
        at: Date.now(),
        kind: 'declare',
        from: null,
        to: {
            objective: 'note 收尾闸',
            allow: [],
            deny: [],
            acceptance: [{ title: '第一条验收', milestones: [] }],
        },
        by: 'human',
        reason: 'test fixture',
    });
    port.append('s-note-gate3', {
        goalId: 's-note-gate3',
        revision: 1,
        at: Date.now(),
        kind: 'owe',
        by: 'model',
        reason: '记一笔旧欠账',
        debt: {
            id: 'd1-old', type: 'promise', content: '旧的一条欠账',
            evidence: '原话：「回头做」', status: 'open', source: 'auto',
        },
    });
    const defs = buildGoalToolDefinitions({ ledger });
    const exec = { agent: { session: { id: 's-note-gate3' } } };
    const complete = defs.find((d) => d.name === 'goal_lifecycle');

    const done = await complete.execute({ action: 'complete', reason: '这个理由写得够长，能过长度门槛' }, exec);
    assert.equal(done.ok, false, '★ 旧欠账照样挡路');
    assert.match(String(done.message), /欠账没清/, '★ 说的是欠账（不是未完结事项）');
    assert.doesNotMatch(String(done.message), /未完结事项没处理/, '★ 不许拿 note 的闸去挡旧账');
});
