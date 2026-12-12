/**
 * ★★★ t244：**三条回执 / 批准类缺陷**的回归（外部审计确认，全在 src/tools.js）。
 *
 * ── 这份文件在钉什么 ────────────────────────────────────────────────────────
 *   D1 **里程碑 id 回执说谎**：`m${owners.length + 1}` 在已有 m1、m3 时会生成 m3，
 *      归一化器静默改成 m3-2，回执却仍报 m3 ⇒ 模型照 m3 去 accept 会判到**旧条目**。
 *   D2 **改 claim 绕过批准闸**：`acceptanceSurface` 只比 id/checks/judge/rubric，
 *      漏了 claim；而 plan.js 的 acceptanceStructureText 把 claim 算进承诺面 ⇒ 两套判据。
 *      ★ 复现要点：条目**显式写了 rubric** 时 rubric 不再镜像 claim，单改 claim 就静默放行
 *        （没写 rubric 时 rubric 由 claim 派生，旧代码「碰巧」拦得住 —— 那不是判据对）。
 *   D3 **豁免回执修订号旧**：回执用 `waived.revision`（amend 之前那条 accept 的号），
 *      与 goal_lifecycle（action:"status"）报的 currentRevision 对不上。
 *
 * ★ 三条都带「改坏必红」：把对应修法撤掉，本文件对应用例必须红（实测见任务输出）。
 * ★ 只碰工具层的返回值与账本落盘值，不碰 UI / 不读盘（内存账本）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { contractMilestones } from '../src/rules.js';
// ★ 往账本里造一条**未清欠账**（欠账的写入口随老工具下线，夹具直接写账本）。
import { seedLegacyDebt } from './_legacy-debt.mjs';

/**
 * 造一套运行环境（内存账本 —— 不碰盘）。
 *
 * @param {{approval?: boolean}} [options] approval=false ⇒ 宿主没有记录用户的批准。
 * @returns {{ledger: any, byName: Map<string, any>}}
 */
function makeEnv({ approval = true } = {}) {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({
        ledger,
        // 宿主记录的批准通道（面板点了 / 闸问过之后用户本人发过话）。
        downgradeApproved: async () => approval,
        userSpokeAtLookup: () => (approval ? Date.now() : 0),
        appendPendingSettle: () => true,
    });
    return { ledger, byName: new Map(defs.map((one) => [one.name, one])) };
}

/** 调一个工具（同一会话）。 */
function execFor(goalId) {
    return { agent: { session: { id: goalId } }, callId: 'call-t244' };
}

// ══ D1 里程碑 id：回执 == 账本落盘 id ═══════════════════════════════════════

test('★★★ t244 D1：里程碑 id 撞号时，回执里的 id 与账本实际落盘的 id 一致', async () => {
    const goalId = 't244-d1-id-collision';
    const { ledger, byName } = makeEnv();
    const exec = execFor(goalId);
    // ★ 故意造出「条数与最大编号不同步」：已有 m1、m3（owners.length=2 ⇒ 旧写法会生成 m3）。
    const declared = await byName.get('goal_lifecycle').execute({
        action: 'declare',
        objective: '把里程碑 id 说对',
        milestones: [
            { id: 'm1', title: '一', acceptance: [{ id: 'a1', claim: '第一条验收' }] },
            { id: 'm3', title: '三', acceptance: [{ id: 'a2', claim: '第二条验收' }] },
        ],
    }, exec);
    assert.equal(declared.ok, true, '★ 前置：契约要先立起来');

    const added = await byName.get('goal_milestone').execute({
        action: 'add',
        title: '新加的一条',
        acceptance: [{ claim: '新加的验收' }],
    }, exec);
    assert.equal(added.ok, true, `★ 新增里程碑要成功（实际：${added.message ?? added.error}）`);

    const contract = await ledger.read(goalId);
    const storedIds = contractMilestones(contract).map((one) => String(one?.id ?? ''));
    // ① 账本里 id 不许重复（归一化器不许有活干）。
    assert.equal(new Set(storedIds).size, storedIds.length, `★★ 账本里里程碑 id 不许重复：${JSON.stringify(storedIds)}`);
    // ② 回执报的那个 id 必须**真的在账本里**（旧代码回 m3、账本里是 m3-2 ⇒ 这条红）。
    assert.ok(
        storedIds.includes(String(added.milestoneId)),
        `★★ 回执里的 milestoneId「${added.milestoneId}」必须在账本里（账本：${JSON.stringify(storedIds)}）`,
    );
    // ③ 而且必须是**新加的那一条**（最后一条），不是老条目。
    assert.equal(
        String(added.milestoneId),
        storedIds[storedIds.length - 1],
        `★★ 回执里的 milestoneId 必须是新落盘的那一条（账本最后一条：${storedIds[storedIds.length - 1]}）`,
    );
    // ④ 文案里写的 id 与字段必须同一个（回执正文也不许说谎）。
    assert.match(
        String(added.message),
        new RegExp(`里程碑 ${String(added.milestoneId)}「`, 'u'),
        `★★ 回执文案里的 id 也要是落盘 id：${added.message}`,
    );
});

// ══ D2 改 claim 必须走批准闸 ═══════════════════════════════════════════════

test('★★★ t244 D2：单改 claim 必须触发「改验收要批准」（显式 rubric 时旧代码会静默放行）', async () => {
    const goalId = 't244-d2-claim-approval';
    const { ledger, byName } = makeEnv({ approval: false });
    const exec = execFor(goalId);
    // ★ 关键：条目**显式带 rubric** ⇒ rubric 不再由 claim 派生。
    //   旧 acceptanceSurface 不含 claim ⇒ 这一改在闸眼里「承诺面没变」⇒ 静默放行（缺陷）。
    const declared = await byName.get('goal_lifecycle').execute({
        action: 'declare',
        objective: '把验收说法说清楚',
        milestones: [{
            id: 'm1',
            title: '一',
            acceptance: [{ id: 'a1', claim: '第一条验收', judge: 'model', rubric: ['自定义判据'] }],
        }],
    }, exec);
    assert.equal(declared.ok, true, '★ 前置：契约要先立起来');
    const before = await ledger.currentRevision(goalId);

    const amended = await byName.get('goal_lifecycle').execute({
        action: 'amend',
        reason: '把验收说法改清楚一点',
        milestones: [{
            id: 'm1',
            title: '一',
            // 只改 claim（id / judge / rubric 一字未动）。
            acceptance: [{ id: 'a1', claim: '改过的验收说法', judge: 'model', rubric: ['自定义判据'] }],
        }],
    }, exec);

    // ① 必须被拒，且拒因是「要批准」（不是别的什么原因碰巧拦下）。
    assert.equal(amended.ok, false, '★★ 没有用户批准时，改 claim 不许通过（旧代码会静默放行）');
    assert.match(
        String(amended.message ?? ''),
        /批准/u,
        `★★ 拒因必须说清「要有用户本人的批准」（实际：${amended.message ?? amended.error}）`,
    );
    // ② 账本一个字节都不许变、修订号也不许推进。
    assert.equal(await ledger.currentRevision(goalId), before, '★★ 被拒的修订不许写账本（修订号不许推进）');
    const contract = await ledger.read(goalId);
    assert.equal(
        String(contract.milestones[0].acceptance[0].claim),
        '第一条验收',
        '★★ 被拒之后账本里的 claim 必须还是旧的',
    );
});

test('★★ t244 D2 反证：批准闸只拦「承诺面变了」—— 只改里程碑标题（info 类）不需要批准', async () => {
    const goalId = 't244-d2-title-info';
    const { ledger, byName } = makeEnv({ approval: false });
    const exec = execFor(goalId);
    await byName.get('goal_lifecycle').execute({
        action: 'declare',
        objective: '只改措辞不该弹卡',
        milestones: [{
            id: 'm1',
            title: '一',
            acceptance: [{ id: 'a1', claim: '第一条验收', judge: 'model', rubric: ['自定义判据'] }],
        }],
    }, exec);
    const amended = await byName.get('goal_lifecycle').execute({
        action: 'amend',
        reason: '只改里程碑标题的措辞',
        milestones: [{
            id: 'm1',
            title: '改了个措辞',
            acceptance: [{ id: 'a1', claim: '第一条验收', judge: 'model', rubric: ['自定义判据'] }],
        }],
    }, exec);
    assert.equal(amended.ok, true, `★★ 只改标题属于 info 类，不该要批准（实际：${amended.message ?? amended.error}）`);
    assert.equal(Number(amended.revision) > 0, true, '★ 修订号照常推进');
});

test('★★ t244 D2 反证：拿到批准之后，同样的 claim 改动必须能落库', async () => {
    const goalId = 't244-d2-claim-approved';
    const { ledger, byName } = makeEnv({ approval: true });
    const exec = execFor(goalId);
    await byName.get('goal_lifecycle').execute({
        action: 'declare',
        objective: '批准后能改验收说法',
        milestones: [{
            id: 'm1',
            title: '一',
            acceptance: [{ id: 'a1', claim: '第一条验收', judge: 'model', rubric: ['自定义判据'] }],
        }],
    }, exec);
    const amended = await byName.get('goal_lifecycle').execute({
        action: 'amend',
        reason: '把验收说法改清楚一点',
        milestones: [{
            id: 'm1',
            title: '一',
            acceptance: [{ id: 'a1', claim: '改过的验收说法', judge: 'model', rubric: ['自定义判据'] }],
        }],
    }, exec);
    assert.equal(amended.ok, true, `★★ 有宿主批准时改 claim 必须成功（实际：${amended.message ?? amended.error}）`);
    const contract = await ledger.read(goalId);
    assert.equal(
        String(contract.milestones[0].acceptance[0].claim),
        '改过的验收说法',
        '★ 改过的 claim 必须真的落库',
    );
});

// ══ D3 豁免回执修订号 == status 修订号 ═════════════════════════════════════

test('★★★ t244 D3：豁免回执的修订号与 goal_lifecycle(status) 报的修订号一致', async () => {
    const goalId = 't244-d3-waive-revision';
    const { byName } = makeEnv();
    const exec = execFor(goalId);
    await byName.get('goal_lifecycle').execute({
        action: 'declare',
        objective: '豁免的修订号要说对',
        milestones: [{ id: 'm1', title: '一', acceptance: [{ id: 'a1', claim: '第一条验收' }] }],
    }, exec);
    const statusBefore = await byName.get('goal_lifecycle').execute({ action: 'status' }, exec);

    const waived = await byName.get('goal_milestone').execute({
        action: 'waive',
        milestoneId: 'm1',
        acceptanceId: 'a1',
        reason: '这条标准本身有问题，显式豁免掉',
    }, exec);
    assert.equal(waived.ok, true, `★ 豁免要成功（实际：${waived.message ?? waived.error}）`);

    const statusAfter = await byName.get('goal_lifecycle').execute({ action: 'status' }, exec);
    // ① 两处读数必须相等（旧代码回 waived.revision = amend 之前的号 ⇒ 这条红）。
    assert.equal(
        Number(waived.revision),
        Number(statusAfter.revision),
        `★★ 豁免回执的修订号（${waived.revision}）必须等于 status 报的修订号（${statusAfter.revision}）`,
    );
    // ② 豁免本身是一次 amend ⇒ 修订号必须比豁免前**大**（不是原地不动）。
    assert.ok(
        Number(waived.revision) > Number(statusBefore.revision),
        `★★ 豁免落了一次 amend ⇒ 回执修订号应比豁免前（${statusBefore.revision}）大`,
    );
    // ③ 文案里的号也得是同一个（回执正文不许说谎）。
    assert.match(
        String(waived.message),
        new RegExp(`修订号 ${Number(statusAfter.revision)}(?!\\d)`, 'u'),
        `★★ 豁免文案里的修订号也要是新的：${waived.message}`,
    );
});

// ══ D4 收尾被拒那条回执：欠账明细必须符合**严格输出契约** ═══════════════════

test('★★★ t244 D4：收尾被拒的欠账明细用**严格契约那一份形状**（不是另一套摘要）', async () => {
    const goalId = 't244-d4-complete-debts-shape';
    const { ledger, byName } = makeEnv();
    const exec = execFor(goalId);
    await byName.get('goal_lifecycle').execute({
        action: 'declare',
        objective: '收尾被拒时欠账明细也要合规',
        milestones: [{ id: 'm1', title: '一', acceptance: [{ id: 'a1', claim: '第一条验收' }] }],
    }, exec);
    await seedLegacyDebt(ledger, goalId, {
        type: 'promise',
        content: '把剩下的收尾做完',
        evidence: 'docs/finish.md',
    });

    const blocked = await byName.get('goal_lifecycle').execute({
        action: 'complete',
        reason: '想收尾但还欠着账没清',
    }, exec);
    assert.equal(blocked.ok, false, '★ 有未清欠账时收尾必须被拒');
    assert.equal(Array.isArray(blocked.debts), true, '★ 回执里必须带欠账明细');
    assert.equal(blocked.debts.length, 1, '★ 欠账明细要有一条');
    const item = blocked.debts[0];
    // ① 严格契约里 required 的字段一个都不许少（少一个 ⇒ 宿主判 invalid output，整只工具报废）。
    for (const key of ['id', 'kind', 'content', 'evidence', 'createdAt', 'status', 'source', 'sessionId', 'anchor', 'check', 'settleable', 'isTempDoc']) {
        assert.ok(key in item, `★★ 欠账明细缺字段「${key}」（严格契约 required）`);
    }
    // ② 契约里**没有**的键一个都不许多（多一个 ⇒ additionalProperties:false 判废）。
    for (const key of ['type', 'dueHint']) {
        assert.ok(!(key in item), `★★ 欠账明细不许带契约外的键「${key}」（那是另一套摘要的字段）`);
    }
    // ③ 类型只认四类欠账（严格 enum：不在白名单里 ⇒ 整次输出被判废）。
    assert.ok(
        ['promise', 'owed', 'loose-end', 'temp-file'].includes(String(item.kind)),
        `★★ 欠账的 kind 必须在四类欠账里（实际：${item.kind}）`,
    );
    // ④ 计数与明细口径一致。
    assert.equal(Number(blocked.openCount), 1, '★ openCount 要与欠账条数一致');
});

test('★★ t244 D4 反证：欠账清单与收尾回执用**同一个形状**（一处口径）', async () => {
    const goalId = 't244-d4-same-shape';
    const { ledger, byName } = makeEnv();
    const exec = execFor(goalId);
    await byName.get('goal_lifecycle').execute({
        action: 'declare',
        objective: '两条路同一形状',
        milestones: [{ id: 'm1', title: '一', acceptance: [{ id: 'a1', claim: '第一条验收' }] }],
    }, exec);
    await seedLegacyDebt(ledger, goalId, {
        type: 'promise',
        content: '把剩下的收尾做完',
        evidence: 'docs/finish.md',
    });
    const blocked = await byName.get('goal_lifecycle').execute({ action: 'complete', reason: '想收尾但还欠着账没清' }, exec);
    const listed = await byName.get('goal_note').execute({ action: 'list' }, exec);
    const listedDebt = (listed.debts ?? []).find((one) => String(one?.id ?? '') === String(blocked.debts[0].id));
    assert.ok(listedDebt, '★★ 欠账清单里也要能看到同一条（两条路读的是同一本账）');
    assert.deepEqual(
        Object.keys(blocked.debts[0]).sort(),
        Object.keys(listedDebt).sort(),
        '★★ 收尾回执与欠账清单的条目**键必须一致**（两套形状 = 产出侧违反自己的契约）',
    );
});
