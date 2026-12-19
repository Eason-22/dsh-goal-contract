// 过期 owed 欠账自动结清（2026-12-19 复核方案 §4.6）：
//   · 验收通过（单条 / 多条 / byUser 共用出口）后，按与记账相同的身份键
//     （验收条标题 + ' | ' + 里程碑 id 的 FNV-1a 哈希）把同身份的
//     reviewer-down: 与 milestone-lock: 两类 open owed 欠账 settle 为 done 留痕；
//   · 未通过时不结；其他身份 / 其他类型的欠账不动；
//   · 不靠 coveredByMilestone 隐藏（欠账本身 status 变 done）。
import test from 'node:test';
import assert from 'node:assert/strict';

import { buildGoalToolDefinitions, createDebtService } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

function toolsOf(ledger, reviewImpl, extra = {}) {
    return buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        runEvidence: async () => ({ exitCode: 0, output: 'ok' }),
        reviewEvidence: async () => reviewImpl(),
        ...extra,
    });
}

test('★ 单条证据：未评审 → 后来通过 ⇒ 同身份 reviewer-down 欠账自动 done 留痕；其他身份/类型不动；complete 不再被挡', async () => {
    const ledger = createLedger(memoryLedgerPort());
    let review = { verdict: 'pass', reason: '验收员返回的不是合法 JSON（输出被上限截断（思考 900 字、正文 0 字））｜关键读数：路线=主路线（p/m）；第2次；耗时=5ms；maxTokens=4096；finish=max-tokens；思考=900字；正文=0字；原文摘录上限=240字', degraded: true };
    const defs = toolsOf(ledger, () => review);
    const lifecycle = defs.find((one) => one.name === 'goal_lifecycle');
    const milestone = defs.find((one) => one.name === 'goal_milestone');
    const note = defs.find((one) => one.name === 'goal_note');
    const exec = { agent: { session: { id: 's-owe-1' } } };

    await lifecycle.execute({ action: 'declare', objective: '过期欠账结清', acceptance: ['跑通测试', '第二条验收'] }, exec);

    // 两次未评审：两条验收各记一条 owed 欠账（身份 = 验收条标题 + ' | ' + 里程碑 id）。
    const down1 = await milestone.execute({ action: 'accept', index: 1, evidence: 'node --test' }, exec);
    assert.equal(down1.ok, false);
    assert.equal(down1.reviewerDown, true);
    assert.ok(!String(down1.message).includes('关键读数'), '★ 关键读数不往会话正文（工具回执）塞');
    const down2 = await milestone.execute({ action: 'accept', index: 2, evidence: 'node --test' }, exec);
    assert.equal(down2.ok, false);
    assert.equal(down2.reviewerDown, true);
    const before = await note.execute({ action: 'list' }, exec);
    const debt1 = before.debts.find((one) => one.id === down1.debtId);
    const debt2 = before.debts.find((one) => one.id === down2.debtId);
    assert.ok(debt1 && debt2, '★ 两条欠账都在');
    assert.equal(debt1.status, 'open', '★ 未通过前欠账照旧 open');
    assert.match(String(debt1.check), /^reviewer-down:/u, '★ 身份键前缀 reviewer-down:');
    assert.ok(String(debt1.evidence).includes('关键读数：'), '★ 未评审欠账证据摘要带关键读数（goal_note list 能看到）');

    // 同 check 的另一类型欠账（promise）—— 自动结清只认 owed，不许动它。
    const service = createDebtService({ ledger });
    const promise = await service.add({
        sessionId: 's-owe-1', type: 'promise', content: '无关承诺', evidence: 'x.md',
        check: String(debt1.check), source: 'auto',
    });
    assert.equal(promise.ok, true, `种无关 promise 欠账：${promise.error ?? ''}`);

    // 验收员恢复：同一条验收换一条证据再交 ⇒ 通过。
    review = { verdict: 'pass', reason: '证据齐了', degraded: false };
    const passed = await milestone.execute({ action: 'accept', index: 1, evidence: 'node --version' }, exec);
    assert.equal(passed.ok, true, `★ 恢复后重交必须通过（实际：${passed.message}）`);

    const after = await note.execute({ action: 'list' }, exec);
    const settled1 = after.debts.find((one) => one.id === down1.debtId);
    const stillOpen2 = after.debts.find((one) => one.id === down2.debtId);
    const promiseAfter = after.debts.find((one) => one.id === promise.debtId);
    assert.equal(settled1?.status, 'done', '★ 同身份的 reviewer-down 欠账自动 settle 为 done');
    assert.equal(stillOpen2?.status, 'open', '★ 其他身份的 owed 欠账不动（照旧 open）');
    assert.equal(promiseAfter?.status, 'open', '★ 其他类型的欠账不动（即使 check 相同）');
    assert.equal(after.coveredByMilestone?.length ?? 0, 0, '★ 不是靠 coveredByMilestone 隐藏');

    // 留痕：账本里有一条 settle（done，by=auto），理由写清「后来验收通过，过期欠账自动结清」。
    const history = await ledger.history('s-owe-1');
    const settleEntry = history.find((one) => one.kind === 'settle' && one.debt?.id === down1.debtId);
    assert.ok(settleEntry, '★ 账本里必须有 settle 留痕（不删历史）');
    assert.equal(settleEntry.debt?.status, 'done');
    assert.equal(settleEntry.by, 'auto', '★ source=auto 留痕');
    assert.ok(String(settleEntry.reason).includes('该里程碑后来验收通过，过期欠账自动结清'), `★ why 留痕（实际：${settleEntry.reason}）`);
});

test('★ 多条证据：未评审 → 后来通过 ⇒ 同身份 reviewer-down 欠账自动 done', async () => {
    const ledger = createLedger(memoryLedgerPort());
    let review = { verdict: 'pass', reason: '验收员返回的不是合法 JSON（空回复：模型什么也没回）', degraded: true };
    const defs = toolsOf(ledger, () => review);
    const lifecycle = defs.find((one) => one.name === 'goal_lifecycle');
    const milestone = defs.find((one) => one.name === 'goal_milestone');
    const note = defs.find((one) => one.name === 'goal_note');
    const exec = { agent: { session: { id: 's-owe-multi' } } };

    await lifecycle.execute({ action: 'declare', objective: '多条证据过期欠账', acceptance: ['多条证据验收'] }, exec);
    const down = await milestone.execute({
        action: 'accept', index: 1,
        evidence: [{ kind: 'command', command: 'node --test' }],
    }, exec);
    assert.equal(down.ok, false);
    assert.equal(down.reviewerDown, true);
    const before = await note.execute({ action: 'list' }, exec);
    assert.equal(before.debts.find((one) => one.id === down.debtId)?.status, 'open', '★ 未通过不结');

    review = { verdict: 'pass', reason: '证据齐了', degraded: false };
    const passed = await milestone.execute({
        action: 'accept', index: 1,
        evidence: [{ kind: 'command', command: 'node --version' }],
    }, exec);
    assert.equal(passed.ok, true, `★ 多条证据恢复后通过（实际：${passed.message}）`);
    const after = await note.execute({ action: 'list' }, exec);
    assert.equal(after.debts.find((one) => one.id === down.debtId)?.status, 'done', '★ 多条证据路径也自动结清');
});

test('★ byUser 通过也算后来验收通过 ⇒ 自动结清同身份 reviewer-down 欠账', async () => {
    const ledger = createLedger(memoryLedgerPort());
    let review = { verdict: 'pass', reason: '验收员返回的不是合法 JSON（形状不对）', degraded: true };
    const defs = toolsOf(ledger, () => review, { userSpokeAtLookup: () => Date.now() });
    const lifecycle = defs.find((one) => one.name === 'goal_lifecycle');
    const milestone = defs.find((one) => one.name === 'goal_milestone');
    const note = defs.find((one) => one.name === 'goal_note');
    const exec = { agent: { session: { id: 's-owe-byuser' } } };

    await lifecycle.execute({ action: 'declare', objective: 'byUser 过期欠账', acceptance: ['用户确认验收'] }, exec);
    const down = await milestone.execute({ action: 'accept', index: 1, evidence: 'node --test' }, exec);
    assert.equal(down.ok, false);
    assert.equal(down.reviewerDown, true);

    const passed = await milestone.execute({ action: 'accept', index: 1, byUser: true }, exec);
    assert.equal(passed.ok, true, `★ 用户当面确认应成功（实际：${passed.message}）`);
    const after = await note.execute({ action: 'list' }, exec);
    assert.equal(after.debts.find((one) => one.id === down.debtId)?.status, 'done', '★ byUser 出口也自动结清');
});

test('★ 连续补证未过的 milestone-lock 欠账：仍未通过时照旧 open；后来通过 ⇒ 自动 done', async () => {
    const ledger = createLedger(memoryLedgerPort());
    let pass = false;
    const defs = toolsOf(ledger, () => (pass
        ? { verdict: 'pass', reason: '后来证据够了', degraded: false }
        : { verdict: 'insufficient', reason: '缺可观察读数：还看不到行为断言', degraded: false }));
    const lifecycle = defs.find((one) => one.name === 'goal_lifecycle');
    const milestone = defs.find((one) => one.name === 'goal_milestone');
    const note = defs.find((one) => one.name === 'goal_note');
    const exec = { agent: { session: { id: 's-owe-lock' } } };

    await lifecycle.execute({
        action: 'declare',
        objective: '锁死欠账自动结清',
        acceptance: [{ title: '第一条验收', milestones: [{ id: 'm1', title: '里程碑A' }] }],
    }, exec);

    // 连续补证未过到上限（MAX_ACCEPT_ATTEMPTS=2）→ 第 3 次调用触发 milestone-lock 欠账；这次仍没过。
    for (const command of ['node --test a', 'node --test b', 'node --test c']) {
        const failed = await milestone.execute({ action: 'accept', index: 1, milestone: 'm1', evidence: command }, exec);
        assert.equal(failed.ok, false, '★ 验收员说不够 ⇒ 不算完成');
    }
    const openList = await note.execute({ action: 'list' }, exec);
    const lockDebt = openList.debts.find((one) => String(one.check).startsWith('milestone-lock:'));
    assert.ok(lockDebt, '★ 到上限记了 milestone-lock 欠账');
    assert.equal(lockDebt.status, 'open', '★ 仍未通过 ⇒ 不提前结清');
    assert.equal(lockDebt.kind, 'owed');

    // 后来换证据、验收通过 ⇒ 同身份 milestone-lock 欠账自动 done。
    pass = true;
    const okDone = await milestone.execute({ action: 'accept', index: 1, milestone: 'm1', evidence: 'node --test d' }, exec);
    assert.equal(okDone.ok, true, `★ 后来通过必须成功（实际：${okDone.message}）`);
    const closedList = await note.execute({ action: 'list' }, exec);
    const settled = closedList.debts.find((one) => one.id === lockDebt.id);
    assert.equal(settled?.status, 'done', '★ milestone-lock 欠账自动 settle 为 done');
    const history = await ledger.history('s-owe-lock');
    const settleEntry = history.find((one) => one.kind === 'settle' && one.debt?.id === lockDebt.id);
    assert.ok(settleEntry, '★ 有 settle 留痕');
    assert.ok(String(settleEntry.reason).includes('该里程碑后来验收通过，过期欠账自动结清'));
    assert.equal(settleEntry.by, 'auto');
});
