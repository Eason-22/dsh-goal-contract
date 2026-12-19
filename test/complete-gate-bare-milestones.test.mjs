// 收尾闸与里程碑提醒/清单同一把尺（2026-12-19 复核方案 §4.5）：
//   · 顶层「没有子验收条目的独立里程碑」未勾时 complete 被拒（complete-blocked 留痕）；
//   · 全部勾完 / 子验收豁免 ⇒ 放行；
//   · 带子验收的 v5 路径行为不变；
//   · 输出 schema 合法。
import test from 'node:test';
import assert from 'node:assert/strict';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { assertMatchesSchema } from './_schema-assert.mjs';

const REASON = '收尾理由写得够长，能过长度门槛';

function makeTools(ledger, extra = {}) {
    let confirmCalls = 0;
    return buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        runEvidence: async () => ({ exitCode: 0, output: 'ok' }),
        // 收尾要用户确认（0.5.3）：先申请 → 用户点头后再调一次 complete。
        confirmCompletion: async () => {
            confirmCalls += 1;
            return confirmCalls === 1
                ? { confirmed: false, rejected: false, at: 0, quote: '', question: '' }
                : { confirmed: true, rejected: false, at: Date.now() + 60_000, quote: '确认收尾', question: '现在收尾？' };
        },
        ...extra,
    });
}

/** 走完「先申请 → 用户点头后再调一次」的收尾确认，返回真正完成的那次回执。 */
async function completeAfterConfirm(lifecycle, exec) {
    const asked = await lifecycle.execute({ action: 'complete', reason: REASON }, exec);
    assert.equal(asked.ok, true, `前置：申请完成应成功（实际：${asked.message}）`);
    assert.equal(asked.status, 'pending_confirmation');
    return lifecycle.execute({ action: 'complete', reason: REASON }, exec);
}

test('★ 顶层无子验收的独立里程碑：只勾一部分 ⇒ complete 被拒并逐条列出；全勾完才放行', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = makeTools(ledger);
    const lifecycle = defs.find((one) => one.name === 'goal_lifecycle');
    const milestone = defs.find((one) => one.name === 'goal_milestone');
    const exec = { agent: { session: { id: 's-bare-1' } } };

    const declared = await lifecycle.execute({
        action: 'declare',
        objective: '独立里程碑收尾闸',
        milestones: [
            { id: 'm1', title: '第一步做完', acceptance: [] },
            { id: 'm2', title: '第二步做完', acceptance: [] },
        ],
    }, exec);
    assert.equal(declared.ok, true, `声明必须成功（实际：${declared.message}）`);

    // 只勾 m1（不给子里程碑 = 勾这条独立里程碑本身）。
    const first = await milestone.execute({ action: 'accept', milestoneId: 'm1', evidence: 'node --test' }, exec);
    assert.equal(first.ok, true, `勾 m1 必须成功（实际：${first.message}）`);

    const blocked = await lifecycle.execute({ action: 'complete', reason: REASON }, exec);
    assert.equal(blocked.ok, false, '★★ 还有未勾的独立里程碑 ⇒ 不许宣布完成');
    assert.match(String(blocked.message), /验收还没做完/u, '★ 拒绝文案说清验收还没做完');
    assert.match(String(blocked.message), /m2/u, '★ 逐条列出还差哪一条（id）');
    assert.match(String(blocked.message), /第二步做完/u, '★ 逐条列出还差哪一条（标题）');
    assert.match(String(blocked.message), /goal_milestone（action:"accept"）/u, '★ 写明怎么 accept');
    assert.match(String(blocked.message), /waive/u, '★ 也写明可以 waive');
    assert.equal(blocked.openCount, 1);
    assert.equal(blocked.pendingMilestones?.length, 1, '★ 结构化差额给出未勾项');
    assert.equal(blocked.pendingMilestones[0].id, 'm2');
    assert.equal(blocked.pendingMilestones[0].item, 2, '★ 顶层第 2 条独立里程碑');
    assert.equal(blocked.pendingMilestones[0].itemTitle, '第二步做完');
    assert.equal(blocked.pendingMilestones[0].title, '第二步做完');
    assertMatchesSchema(blocked, lifecycle.output.schema, 'blocked');

    // complete-blocked 留痕。
    const history = await ledger.history('s-bare-1');
    assert.equal(history.some((one) => one.kind === 'complete'), false, '★ 拒绝不许写完成记录');
    const blockedEntry = history.find((one) => one.kind === 'complete-blocked');
    assert.ok(blockedEntry, '★ 拒绝要留痕（complete-blocked）');
    assert.equal(blockedEntry.debt?.source, 'complete-blocked');
    assert.equal(blockedEntry.debt?.count, 1);
    assert.equal(blockedEntry.debt?.items?.[0]?.id, 'm2', '★ 留痕里点名还差 m2');
    assert.match(String(blockedEntry.reason), /验收还差 1 个里程碑/u);

    // 勾完 m2 → 放行。
    const second = await milestone.execute({ action: 'accept', milestoneId: 'm2', evidence: 'node --test' }, exec);
    assert.equal(second.ok, true, `勾 m2 必须成功（实际：${second.message}）`);
    const done = await completeAfterConfirm(lifecycle, exec);
    assert.equal(done.ok, true, `★★ 全部勾完必须能收尾（实际：${done.message}）`);
    assert.equal(done.state, 'complete');
    assertMatchesSchema(done, lifecycle.output.schema, 'done');
});

test('★ 顶层独立里程碑一条都没勾 ⇒ 全部列出（不再出现「收尾闸看不到」）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = makeTools(ledger);
    const lifecycle = defs.find((one) => one.name === 'goal_lifecycle');
    const exec = { agent: { session: { id: 's-bare-2' } } };
    const declared = await lifecycle.execute({
        action: 'declare',
        objective: '六条独立里程碑',
        milestones: [
            { id: 'm1', title: '甲' },
            { id: 'm2', title: '乙' },
            { id: 'm3', title: '丙' },
        ],
    }, exec);
    assert.equal(declared.ok, true, `声明必须成功（实际：${declared.message}）`);

    const blocked = await lifecycle.execute({ action: 'complete', reason: REASON }, exec);
    assert.equal(blocked.ok, false);
    assert.equal(blocked.pendingMilestones?.length, 3, '★ 三条未勾的独立里程碑都要列出来');
    assert.deepEqual(blocked.pendingMilestones.map((one) => one.id), ['m1', 'm2', 'm3']);
    assert.match(String(blocked.message), /还差 3 个里程碑/u);
    assert.match(String(blocked.message), /甲/u);
    assert.match(String(blocked.message), /乙/u);
    assert.match(String(blocked.message), /丙/u);
});

test('★ 带子验收的 v5 路径不变：未勾时逐条列出；子验收豁免 + 其余勾完 ⇒ 放行', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = makeTools(ledger, {
        reviewEvidence: async () => ({ verdict: 'pass', reason: '证据够', degraded: false }),
    });
    const lifecycle = defs.find((one) => one.name === 'goal_lifecycle');
    const milestone = defs.find((one) => one.name === 'goal_milestone');
    const exec = { agent: { session: { id: 's-v5-gate' } } };

    const declared = await lifecycle.execute({
        action: 'declare',
        objective: 'v5 带子验收',
        milestones: [{
            id: 'm1',
            title: '里程碑一',
            acceptance: [
                { id: 'a1', claim: '第一条验收条目' },
                { id: 'a2', claim: '第二条验收条目' },
            ],
        }],
    }, exec);
    assert.equal(declared.ok, true, `声明必须成功（实际：${declared.message}）`);

    const blocked = await lifecycle.execute({ action: 'complete', reason: REASON }, exec);
    assert.equal(blocked.ok, false, '★ 带子验收没做完仍被挡');
    assert.equal(blocked.pendingMilestones?.length, 2);
    assert.deepEqual(blocked.pendingMilestones.map((one) => one.id), ['a1', 'a2'], '★ v5 子验收 id 不变');
    assert.equal(blocked.pendingMilestones[0].item, 1);
    assert.equal(blocked.pendingMilestones[0].itemTitle, '里程碑一');
    assertMatchesSchema(blocked, lifecycle.output.schema, 'v5-blocked');

    // 勾 a1（machine 不需要；这里走 model 评审员默认 pass）。
    const accepted = await milestone.execute({
        action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', evidence: 'node --test',
    }, exec);
    assert.equal(accepted.ok, true, `勾 a1 必须成功（实际：${accepted.message}）`);
    // 豁免 a2（需宿主批准；makeTools 的 downgradeApproved 恒 true）。
    const waived = await milestone.execute({
        action: 'waive', milestoneId: 'm1', acceptanceId: 'a2', reason: '用户同意这一条不再要求做完',
    }, exec);
    assert.equal(waived.ok, true, `豁免 a2 必须成功（实际：${waived.message}）`);

    const done = await completeAfterConfirm(lifecycle, exec);
    assert.equal(done.ok, true, `★ 子验收全部勾完/豁免 ⇒ 必须放行（实际：${done.message}）`);
    assert.equal(done.state, 'complete');
});
