/**
 * ★★★ t29：**正式偏差单**（施工总纲 §15.5「把补证锁死的三条出路升级成正式偏差单」）。
 *
 * 为什么要它（ISO 9001 第 8.7 条「不合格输出的控制」）：
 *   有些验收**标准本身就写错了**（不可证 / 实现细节 / 环境永远跑不通）——
 *   让模型一遍遍补证，是把标准的问题算到模型头上。质量管理体系里这有一条正式出口：
 *   提出偏差 → 评估影响 → 限定范围与期限 → **到期复审**。既不是偷偷放过，也不是死卡。
 *
 * 本文件钉住四件事：
 *   ① 补证锁死（连续到上限）时**自动登记**一张 `kind='deviation'` 的账本记录，
 *      载荷五字段齐：reason / compensation / dueAt / status / createdAt；
 *   ② **幂等**：同一条验收 / 里程碑只留一张 open 的（重复撞锁死不会写第二张）；
 *   ③ **不改老账本语义**：不写 accept、不算完成、不算补证失败、不占补证次数、不改契约；
 *   ④ **可读回复审**：`goal_query（what:"status"）` 的 deviations 一栏能读到（到期会标 overdue）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildGoalToolDefinitions, MILESTONE_LOCK_OPTION_IDS, DEVIATION_DEFAULT_DUE_MS } from '../src/tools.js';
import {
  createLedger,
  memoryLedgerPort,
  DEVIATION_STATUSES,
  LEDGER_ALL_KINDS,
  normalizeDeviationPayload,
  reduceDeviations,
} from '../src/ledger.js';

const EXEC = { agent: { session: { id: 's1' } } };
const ACCEPTANCE = ['跑通测试套件'];

const toolOf = (defs, name) => defs.find((def) => def.name === name);

/** 造一个「已声明契约」的账本。 */
async function declaredLedger() {
  const ledger = createLedger(memoryLedgerPort());
  const declare = toolOf(buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger }), 'goal_lifecycle');
  const declared = await declare.execute({ action: 'declare', objective: '看板目标', acceptance: ACCEPTANCE }, EXEC);
  assert.equal(declared.ok, true, `声明契约必须成功（实际：${declared.message}）`);
  return ledger;
}

const FAILING_RUN = async () => ({
  exitCode: 1,
  output: 'assertion failed: 3 !== 4',
  failureKind: 'failed',
  envFailed: false,
  timedOut: false,
  errorCode: '',
});

test('★ 账本层：deviation 在 kind 白名单里；载荷五字段齐；空 reason 整条丢掉', () => {
  assert.ok(LEDGER_ALL_KINDS.includes('deviation'), '★ kind=deviation 必须在账本白名单里');
  assert.deepEqual([...DEVIATION_STATUSES], ['open', 'reviewed', 'closed'], '★ 状态白名单固定三项');

  const payload = normalizeDeviationPayload({
    reason: '标准不可证',
    compensation: '文件里已有落档证据',
    dueAt: 1_700_000_000_000,
    status: 'open',
    createdAt: 1_699_000_000_000,
  });
  assert.deepEqual(
    Object.keys(payload).sort(),
    ['compensation', 'createdAt', 'dueAt', 'reason', 'status'],
    '★ 载荷字段就是这五个（任务单钉死的形状）',
  );
  assert.equal(normalizeDeviationPayload({ reason: '   ' }), null, '★ reason 为空 → 整条丢掉（不许造一条假偏差单）');
  assert.equal(normalizeDeviationPayload(null), null);
  assert.equal(normalizeDeviationPayload({ reason: 'x', status: '瞎写' }).status, 'open', '★ 白名单外归 open');
});

test('★ 账本层：reduceDeviations 读得回来，且按 now 判 overdue', () => {
  const entries = [
    { kind: 'deviation', at: 10, revision: 1, deviation: { reason: 'R1', compensation: 'C1', dueAt: 1000, status: 'open', createdAt: 10 } },
    { kind: 'deviation', at: 20, revision: 1, deviation: { reason: 'R2', compensation: 'C2', dueAt: 9000, status: 'open', createdAt: 20 } },
    { kind: 'reject', at: 30, reason: '无关记录' },
  ];
  const early = reduceDeviations(entries, { now: 2000 });
  assert.equal(early.length, 2, '★ 只认 kind=deviation（别的 kind 一律不读）');
  assert.equal(early[0].overdue, true, '★ 到期的要标出来');
  assert.equal(early[1].overdue, false);
  assert.equal(reduceDeviations(entries).some((one) => one.overdue === true), false, '★ 不给 now 就不瞎判到期');
});

test('★ 补证锁死 → 自动登记一张 kind=deviation 的正式偏差单（原因 + 补偿证据 + 期限）', async () => {
  const ledger = await declaredLedger();
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    runEvidence: FAILING_RUN,
  });
  const accept = toolOf(defs, 'goal_milestone');
  // 连拒两次都还不到上限；第 3 次才 escalate（与既有口径一致：rejectedBefore >= 2）
  const first = await accept.execute({ action: 'accept', index: 1, evidence: 'node --test test/a.test.mjs' }, EXEC);
  const second = await accept.execute({ action: 'accept', index: 1, evidence: 'node --test test/b.test.mjs' }, EXEC);
  assert.equal(first.ok, false);
  assert.equal(second.ok, false);
  assert.equal(second.escalated, undefined, '★ 还没到上限 → 不带 escalate 标记');

  const third = await accept.execute({ action: 'accept', index: 1, evidence: 'node --test test/c.test.mjs' }, EXEC);
  assert.equal(third.ok, false, '★★ 偏差单**不是完成**：这条验收仍然没被勾上');
  assert.equal(third.escalated, true, '★ 已经到上限（既有标记一个字不改）');

  const history = await ledger.history('s1');
  const deviations = history.filter((entry) => entry.kind === 'deviation');
  assert.equal(deviations.length, 1, `★★ 锁死时应当登记一张偏差单（实际 ${deviations.length} 张）`);
  const payload = deviations[0].deviation;
  assert.ok(payload, '★ 账本条目必须带 deviation 载荷（字段清单写死，漏登记就读不回来）');
  assert.match(payload.reason, /补证锁死/u, '★ 原因要写清是补证锁死');
  assert.match(payload.reason, /跑通测试套件|里程碑/u, '★ 原因里要能认出是哪一条');
  assert.ok(payload.compensation.includes('node --test test/'), '★ 补偿证据 = 已经交过的最强证据');
  assert.equal(payload.status, 'open');
  assert.equal(payload.dueAt, payload.createdAt + DEVIATION_DEFAULT_DUE_MS, '★ 到期复审 = 登记时刻 + 默认期限');
  assert.ok(payload.dueAt > Date.now(), '★ 到期时间在未来（不是一登记就过期）');
});

test('★ 幂等：重复撞锁死不会写第二张 open 的偏差单', async () => {
  const ledger = await declaredLedger();
  const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: FAILING_RUN });
  const accept = toolOf(defs, 'goal_milestone');
  for (let round = 1; round <= 5; round += 1) {
    await accept.execute({ action: 'accept', index: 1, evidence: `node --test test/r${round}.test.mjs` }, EXEC);
  }
  const history = await ledger.history('s1');
  const deviations = history.filter((entry) => entry.kind === 'deviation');
  assert.equal(deviations.length, 1, `★★ 同一条验收只留一张 open 的（实际 ${deviations.length} 张）`);
});

test('★ 不改老账本语义：不写 accept、reject 照旧、契约一个字没动', async () => {
  const ledger = await declaredLedger();
  const before = await ledger.read('s1');
  const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: FAILING_RUN });
  const accept = toolOf(defs, 'goal_milestone');
  for (let round = 1; round <= 3; round += 1) {
    await accept.execute({ action: 'accept', index: 1, evidence: `node --test test/s${round}.test.mjs` }, EXEC);
  }
  const history = await ledger.history('s1');
  assert.equal(history.filter((entry) => entry.kind === 'deviation').length, 1);
  assert.equal(history.filter((entry) => entry.kind === 'accept').length, 0, '★ 偏差单**不写 accept**（不算完成）');
  assert.equal(
    history.filter((entry) => entry.kind === 'reject').length,
    3,
    '★ 三次真失败照旧三条 reject（补证规矩一个字不改）',
  );
  const after = await ledger.read('s1');
  assert.deepEqual(after, before, '★ 契约一个字都没动（偏差单不改契约）');
  const state = history.filter((entry) => entry.kind === 'pause');
  assert.equal(state.length, 0, '★ 也不许把它记成「等你拍板」（那是另一档）');
});

test('★ 可读回复审：goal_query（what:"status"）能读到偏差单，并说清到期待复审几张', async () => {
  const ledger = await declaredLedger();
  const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: FAILING_RUN });
  const accept = toolOf(defs, 'goal_milestone');
  const query = toolOf(defs, 'goal_lifecycle');
  for (let round = 1; round <= 3; round += 1) {
    await accept.execute({ action: 'accept', index: 1, evidence: `node --test test/q${round}.test.mjs` }, EXEC);
  }
  const status = await query.execute({ action: 'status' }, EXEC);
  assert.equal(status.ok, true);
  assert.ok(Array.isArray(status.deviations), '★ status 那条路要把偏差单摆出来');
  assert.equal(status.deviations.length, 1);
  assert.equal(status.deviations[0].status, 'open');
  assert.equal(status.deviations[0].overdue, false, '★ 刚登记 → 还没到期');
  assert.equal(status.deviationsReadable, true, '★ 读到了就说读到（读不到不许说成「没有」）');
  assert.match(String(status.message), /正式偏差单/u, '★ message 里也要说（模型只读得到 message）');
});

test('★ 锁死出路多出第四项 deviation（A/B/C 的 id 与顺序一个都没动）', async () => {
  assert.deepEqual(
    [...MILESTONE_LOCK_OPTION_IDS],
    ['resupply', 'reword', 'drop', 'deviation'],
    '★ 前三项不变，偏差单加在末尾',
  );
  const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger: createLedger(memoryLedgerPort()), runEvidence: FAILING_RUN });
  const properties = toolOf(defs, 'goal_milestone')?.output?.schema?.properties?.milestoneLock;
  assert.deepEqual(
    properties.properties.options.items.properties.id.enum,
    ['resupply', 'reword', 'drop', 'deviation'],
    '★ schema 的 id enum 从常量派生（不许手写第二份）',
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// t70（修 t55 审查的 F1 / F2）
// ─────────────────────────────────────────────────────────────────────────────

test('★★ F1：真失败 → 偏差单里记的分类是 real-failure（不是 repeat-evidence）', async () => {
    const ledger = await declaredLedger();
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: FAILING_RUN });
    const accept = toolOf(defs, 'goal_milestone');
    // 三次**各不相同**的命令，都真跑失败（退出码 1）⇒ 这次拒绝是「真失败」，不是「原样重交」。
    await accept.execute({ action: 'accept', index: 1, evidence: 'node --test test/f1-a.test.mjs' }, EXEC);
    await accept.execute({ action: 'accept', index: 1, evidence: 'node --test test/f1-b.test.mjs' }, EXEC);
    const third = await accept.execute({ action: 'accept', index: 1, evidence: 'node --test test/f1-c.test.mjs' }, EXEC);
    assert.equal(third.ok, false);
    assert.equal(third.diagnosis.category, 'real-failure', '★ 同一次调用的诊断就是真失败');

    const history = await ledger.history('s1');
    const deviations = history.filter((entry) => entry.kind === 'deviation');
    assert.equal(deviations.length, 1, '★ 锁死时登记一张偏差单');
    const reason = String(deviations[0].deviation?.reason ?? '');
    assert.match(reason, /real-failure/u, `★★ 偏差单里记的分类必须是 real-failure（实际：${reason}）`);
    assert.ok(
        !reason.includes('repeat-evidence'),
        `★★ 偏差单里不许写成「原样重交」（那是拿自己跟自己比出来的假分类）：${reason}`,
    );
    assert.ok(
        !reason.includes('原样重交'),
        `★★ 偏差单的原因里不许出现「原样重交」四个字（真失败不是原样重交）：${reason}`,
    );
});

test('★★ F2：后来补证通过 → 对应的 open 偏差单结案（closed），不再算待复审', async () => {
    const ledger = await declaredLedger();
    let calls = 0;
    const runOnce = async () => {
        calls += 1;
        // 前三次真失败，第四次跑通（模拟「模型换了一条真能跑通的命令」）。
        if (calls <= 3) {
            return { exitCode: 1, output: 'assertion failed: 3 !== 4', failureKind: 'failed', envFailed: false, timedOut: false, errorCode: '' };
        }
        return { exitCode: 0, output: 'ok', failureKind: 'ok', envFailed: false, timedOut: false, errorCode: '' };
    };
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: runOnce });
    const accept = toolOf(defs, 'goal_milestone');
    const query = toolOf(defs, 'goal_lifecycle');

    await accept.execute({ action: 'accept', index: 1, evidence: 'node --test test/f2-a.test.mjs' }, EXEC);
    await accept.execute({ action: 'accept', index: 1, evidence: 'node --test test/f2-b.test.mjs' }, EXEC);
    const third = await accept.execute({ action: 'accept', index: 1, evidence: 'node --test test/f2-c.test.mjs' }, EXEC);
    assert.equal(third.ok, false, '★ 第三次还是失败');

    const beforeStatus = await query.execute({ action: 'status' }, EXEC);
    assert.equal(beforeStatus.deviations.length, 1, '★ 失败之后有一张 open 的偏差单');
    assert.equal(beforeStatus.deviations[0].status, 'open');
    assert.equal(beforeStatus.deviations[0].overdue, false);

    // ── 第四次：换一条真能跑通的证据 ⇒ 这条验收被勾上。
    const fourth = await accept.execute({ action: 'accept', index: 1, evidence: 'node --test test/f2-d.test.mjs' }, EXEC);
    assert.equal(fourth.ok, true, `★★ 第四次补证通过（实际：${fourth.message}）`);

    const history = await ledger.history('s1');
    assert.equal(history.filter((entry) => entry.kind === 'accept').length, 1, '★ 这次是真的勾上了');
    const deviationEntries = history.filter((entry) => entry.kind === 'deviation');
    assert.equal(deviationEntries.length, 2, '★ 账本是 append-only：结案 = 再写一条同源的偏差单记录');
    assert.equal(deviationEntries[1].deviation.status, 'closed', '★ 结案那条的状态是 closed');
    assert.equal(
        deviationEntries[1].deviation.reason,
        deviationEntries[0].deviation.reason,
        '★ 结案不篡改当初的原因（复审人看到的仍是为什么提的）',
    );

    // ── 读侧：同一张单的「提出 + 结案」合成一条，且不再是 open（更不是逾期）。
    const afterStatus = await query.execute({ action: 'status' }, EXEC);
    assert.equal(afterStatus.deviations.length, 1, `★★ 读侧要合成一张（实际 ${afterStatus.deviations.length} 张）`);
    assert.equal(afterStatus.deviations[0].status, 'closed', '★ 读到的状态是 closed');
    assert.equal(afterStatus.deviations[0].overdue, false, '★ closed 的单不算逾期（不许再冒出来一条假逾期）');
    assert.match(String(afterStatus.message), /正式偏差单 1 张/u, '★ message 里的张数 = 合成后的张数');
    assert.match(String(afterStatus.message), /到期待复审 0 张/u, '★ closed 的单不进「到期待复审」');
});

test('★★ F2：补证通过后没有留下任何 open 的偏差单（不该出现「与事实相反的记录」）', async () => {
    const ledger = await declaredLedger();
    let calls = 0;
    const runOnce = async () => {
        calls += 1;
        if (calls <= 2) {
            return { exitCode: 1, output: 'assertion failed', failureKind: 'failed', envFailed: false, timedOut: false, errorCode: '' };
        }
        return { exitCode: 0, output: 'ok', failureKind: 'ok', envFailed: false, timedOut: false, errorCode: '' };
    };
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: runOnce });
    const accept = toolOf(defs, 'goal_milestone');
    const query = toolOf(defs, 'goal_lifecycle');
    await accept.execute({ action: 'accept', index: 1, evidence: 'node --test test/f2x-a.test.mjs' }, EXEC);
    await accept.execute({ action: 'accept', index: 1, evidence: 'node --test test/f2x-b.test.mjs' }, EXEC);
    const third = await accept.execute({ action: 'accept', index: 1, evidence: 'node --test test/f2x-c.test.mjs' }, EXEC);
    assert.equal(third.ok, true, '★ 第三次就补证通过了');
    const history = await ledger.history('s1');
    assert.equal(
        history.filter((entry) => entry.kind === 'deviation').length,
        0,
        '★★ 这次尝试最后是**成功**的 ⇒ 不该登记偏差单（以前会先登记再跑证据 → 留下与事实相反的记录）',
    );
    const status = await query.execute({ action: 'status' }, EXEC);
    assert.equal(status.deviations.length, 0, '★ 读侧也没有偏差单');
    assert.ok(!String(status.message).includes('正式偏差单'), '★ message 里不许出现「正式偏差单」（没有就别说有）');
});

// ─────────────────────────────────────────────────────────────────────────────
// t72（F2′）：偏差单**结案**按「验收条原文」认单 —— 失败侧 / 成功侧的标签形态
// 不一致时（一边带 milestone、一边不带）也要关得掉，否则完成的条目仍留着 open 单，
// 7 天后变成一条**假逾期**。
// ─────────────────────────────────────────────────────────────────────────────

/** 造一个「验收条带里程碑」的账本（第 1 条两个里程碑，第 2 条是另一条验收）。 */
async function declaredMilestoneLedger() {
    const ledger = createLedger(memoryLedgerPort());
    const declare = toolOf(buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger }), 'goal_lifecycle');
    const declared = await declare.execute({
        action: 'declare',
        objective: '看板目标',
        acceptance: [
            { title: '装插件能成功', milestones: [{ id: 'm1', title: '装得上' }, { id: 'm2', title: '会提示生效范围' }] },
            { title: '另一条验收', milestones: [] },
        ],
    }, EXEC);
    assert.equal(declared.ok, true, `声明契约必须成功（实际：${declared.message}）`);
    return ledger;
}

/** 连续失败三次（把补证次数顶到上限 ⇒ 登记一张 open 偏差单）。 */
async function failThreeTimes(accept, args) {
    for (const evidence of ['node --test test/p1.test.mjs', 'node --test test/p2.test.mjs', 'node --test test/p3.test.mjs']) {
        const result = await accept.execute({ action: 'accept', evidence, ...args }, EXEC);
        assert.equal(result.ok, false, `★ 这次应该失败（实际 ok=${result.ok}）`);
    }
}

test('★★ F2′（正）：失败**不带** milestone、成功**带** milestone → 那张 open 偏差单要关掉', async () => {
    const ledger = await declaredMilestoneLedger();
    let calls = 0;
    const runOnce = async () => {
        calls += 1;
        if (calls <= 3) {
            return { exitCode: 1, output: 'assertion failed: 3 !== 4', failureKind: 'failed', envFailed: false, timedOut: false, errorCode: '' };
        }
        return { exitCode: 0, output: 'ok', failureKind: 'ok', envFailed: false, timedOut: false, errorCode: '' };
    };
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: runOnce });
    const accept = toolOf(defs, 'goal_milestone');
    const query = toolOf(defs, 'goal_lifecycle');

    // 失败侧：**不带 milestone**（勾的是整条验收）→ 偏差单的标签是「验收条《装插件能成功》」。
    await failThreeTimes(accept, { index: 1 });
    const before = await query.execute({ action: 'status' }, EXEC);
    assert.equal(before.deviations.length, 1, '★ 失败之后有一张 open 的偏差单');
    assert.equal(before.deviations[0].status, 'open');

    // 成功侧：**带 milestone**（m1）—— 标签形态与失败侧不同 ⇒ 以前按复合标签匹配会漏关。
    const done = await accept.execute({ action: 'accept', index: 1, milestone: 'm1', evidence: 'node --test test/p4.test.mjs' }, EXEC);
    assert.equal(done.ok, true, `★★ 第四次补证通过（实际：${done.message}）`);

    const after = await query.execute({ action: 'status' }, EXEC);
    assert.equal(after.deviations.length, 1, `★★ 读侧还是一张（实际 ${after.deviations.length} 张）`);
    assert.equal(after.deviations[0].status, 'closed', '★★ 必须关掉（以前这张单会永远挂着 → 假逾期）');
    assert.equal(after.deviations[0].overdue, false, '★ closed 的单不算逾期');
    assert.match(String(after.message), /到期待复审 0 张/u, '★ 不许报假逾期');
});

test('★★ F2′（反）：失败**带** milestone、成功**不带** milestone → 那张 open 偏差单也要关掉', async () => {
    const ledger = await declaredMilestoneLedger();
    let calls = 0;
    const runOnce = async () => {
        calls += 1;
        if (calls <= 3) {
            return { exitCode: 1, output: 'assertion failed: 3 !== 4', failureKind: 'failed', envFailed: false, timedOut: false, errorCode: '' };
        }
        return { exitCode: 0, output: 'ok', failureKind: 'ok', envFailed: false, timedOut: false, errorCode: '' };
    };
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: runOnce });
    const accept = toolOf(defs, 'goal_milestone');
    const query = toolOf(defs, 'goal_lifecycle');

    // 失败侧：**带 milestone**（m1）→ 偏差单的标签是「里程碑《装得上》」。
    await failThreeTimes(accept, { index: 1, milestone: 'm1' });
    const before = await query.execute({ action: 'status' }, EXEC);
    assert.equal(before.deviations.length, 1, '★ 失败之后有一张 open 的偏差单');
    assert.equal(before.deviations[0].status, 'open');

    // 成功侧：**不带 milestone**（勾整条验收）—— 标签形态与失败侧不同。
    const done = await accept.execute({ action: 'accept', index: 1, evidence: 'node --test test/q4.test.mjs' }, EXEC);
    assert.equal(done.ok, true, `★★ 第四次补证通过（实际：${done.message}）`);

    const after = await query.execute({ action: 'status' }, EXEC);
    assert.equal(after.deviations.length, 1, `★★ 读侧还是一张（实际 ${after.deviations.length} 张）`);
    assert.equal(after.deviations[0].status, 'closed', '★★ 必须关掉（两种标签形态都要认）');
    assert.equal(after.deviations[0].overdue, false, '★ closed 的单不算逾期');
});

test('★★ F2′：不许误关**别的验收**的偏差单', async () => {
    const ledger = await declaredMilestoneLedger();
    let calls = 0;
    const runOnce = async () => {
        calls += 1;
        if (calls <= 3) {
            return { exitCode: 1, output: 'assertion failed: 3 !== 4', failureKind: 'failed', envFailed: false, timedOut: false, errorCode: '' };
        }
        return { exitCode: 0, output: 'ok', failureKind: 'ok', envFailed: false, timedOut: false, errorCode: '' };
    };
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: runOnce });
    const accept = toolOf(defs, 'goal_milestone');
    const query = toolOf(defs, 'goal_lifecycle');

    // 第 1 条验收的 m1 失败到锁死 → 一张 open 偏差单。
    await failThreeTimes(accept, { index: 1, milestone: 'm1' });
    // 第 2 条验收（另一条）补证通过 —— 与第 1 条毫无关系。
    const other = await accept.execute({ action: 'accept', index: 2, evidence: 'node --test test/r4.test.mjs' }, EXEC);
    assert.equal(other.ok, true, `★ 另一条验收补证通过（实际：${other.message}）`);

    const status = await query.execute({ action: 'status' }, EXEC);
    assert.equal(status.deviations.length, 1, '★ 只剩第 1 条验收的那张单');
    assert.equal(status.deviations[0].status, 'open', '★★ 别的验收成功了也不许把它关掉（那张单说的是第 1 条）');
    assert.match(String(status.deviations[0].reason), /里程碑《装得上》/u, '★ 那张单说的是第 1 条验收的 m1（不是第 2 条）');
});

test('★★ F2′：同一条验收下的**另一个里程碑**成功 ⇒ 不许把 m1 的偏差单关掉', async () => {
    const ledger = await declaredMilestoneLedger();
    let calls = 0;
    const runOnce = async () => {
        calls += 1;
        if (calls <= 3) {
            return { exitCode: 1, output: 'assertion failed: 3 !== 4', failureKind: 'failed', envFailed: false, timedOut: false, errorCode: '' };
        }
        return { exitCode: 0, output: 'ok', failureKind: 'ok', envFailed: false, timedOut: false, errorCode: '' };
    };
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: runOnce });
    const accept = toolOf(defs, 'goal_milestone');
    const query = toolOf(defs, 'goal_lifecycle');

    await failThreeTimes(accept, { index: 1, milestone: 'm1' });
    // m2 成功（m1 还没做到）⇒ m1 的偏差单**必须还开着**。
    const done = await accept.execute({ action: 'accept', index: 1, milestone: 'm2', evidence: 'node --test test/s4.test.mjs' }, EXEC);
    assert.equal(done.ok, true, `★ m2 补证通过（实际：${done.message}）`);

    const status = await query.execute({ action: 'status' }, EXEC);
    assert.equal(status.deviations.length, 1);
    assert.equal(status.deviations[0].status, 'open', '★★ m1 还没做到 ⇒ m1 的偏差单不许被 m2 的成功关掉');
});

test('★★ F2′：环境类失败既不登记、也不结案（open 单原样留着）', async () => {
    const ledger = await declaredMilestoneLedger();
    let mode = 'failed';
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        runEvidence: async () => (mode === 'env'
            ? { exitCode: 1, output: 'spawn EACCES', failureKind: 'env', envFailed: true, timedOut: false, errorCode: 'EACCES' }
            : { exitCode: 1, output: 'assertion failed: 3 !== 4', failureKind: 'failed', envFailed: false, timedOut: false, errorCode: '' }),
    });
    const accept = toolOf(defs, 'goal_milestone');
    const query = toolOf(defs, 'goal_lifecycle');

    await failThreeTimes(accept, { index: 1, milestone: 'm1' });
    assert.equal((await query.execute({ action: 'status' }, EXEC)).deviations[0].status, 'open');

    // 换成环境类失败：既不新登记、也不把那张 open 单关掉。
    mode = 'env';
    const envResult = await accept.execute({ action: 'accept', index: 1, milestone: 'm1', evidence: 'node --version' }, EXEC);
    assert.equal(envResult.ok, false);
    assert.equal(envResult.envFailed, true, '★ 这是环境类失败');
    const history = await ledger.history('s1');
    assert.equal(
        history.filter((entry) => entry.kind === 'deviation').length,
        1,
        '★★ 环境类失败**不许登记**偏差单（也不许结案 —— 原来那张还开着）',
    );
    const status = await query.execute({ action: 'status' }, EXEC);
    assert.equal(status.deviations[0].status, 'open', '★★ 环境类失败不许把 open 的偏差单关掉');
});

// ─────────────────────────────────────────────────────────────────────────────
// t76′（F1）：同一份契约里出现**两条同名验收**时，认单要按 **accept.index** 对齐 ——
// 第 1 条失败登记的偏差单不许被第 2 条的成功误关。
// ─────────────────────────────────────────────────────────────────────────────

/** 造一个「两条同名验收」的账本（第 1 条与第 2 条标题一模一样）。 */
async function declaredSameTitleLedger() {
    const ledger = createLedger(memoryLedgerPort());
    const declare = toolOf(buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger }), 'goal_lifecycle');
    const declared = await declare.execute({
        action: 'declare',
        objective: '看板目标',
        acceptance: [
            { title: '跑通测试', milestones: [] },
            { title: '跑通测试', milestones: [] },
        ],
    }, EXEC);
    assert.equal(declared.ok, true, `声明契约必须成功（实际：${declared.message}）`);
    return ledger;
}

test('★★ F1：同名验收 —— 第 2 条成功**不关**第 1 条的偏差单；第 1 条成功才关', async () => {
    const ledger = await declaredSameTitleLedger();
    let calls = 0;
    const runOnce = async () => {
        calls += 1;
        if (calls <= 3) {
            return { exitCode: 1, output: 'assertion failed: 3 !== 4', failureKind: 'failed', envFailed: false, timedOut: false, errorCode: '' };
        }
        return { exitCode: 0, output: 'ok', failureKind: 'ok', envFailed: false, timedOut: false, errorCode: '' };
    };
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: runOnce });
    const accept = toolOf(defs, 'goal_milestone');
    const query = toolOf(defs, 'goal_lifecycle');

    // 第 1 条（序号 0）失败到锁死 ⇒ 登记一张 open 偏差单（锚点 index=0）。
    await failThreeTimes(accept, { index: 1 });
    const before = await query.execute({ action: 'status' }, EXEC);
    assert.equal(before.deviations.length, 1, '★ 第 1 条失败后有一张 open 的偏差单');
    assert.equal(before.deviations[0].status, 'open');

    // 第 2 条（序号 1）补证通过 —— **同名**但不是同一条 ⇒ 不许把第 1 条那张关掉。
    const second = await accept.execute({ action: 'accept', index: 2, evidence: 'node --test test/u4.test.mjs' }, EXEC);
    assert.equal(second.ok, true, `★★ 第 2 条补证通过（实际：${second.message}）`);
    const middle = await query.execute({ action: 'status' }, EXEC);
    assert.equal(middle.deviations.length, 1, '★ 还是一张');
    assert.equal(
        middle.deviations[0].status,
        'open',
        '★★ 同名验收：第 2 条成功**不许**把第 1 条的偏差单关掉（否则复审面板少一张真该复审的单）',
    );

    // 第 1 条（序号 0）也补证通过 ⇒ 这才是真正对应的那一条 ⇒ 该关。
    const first = await accept.execute({ action: 'accept', index: 1, evidence: 'node --test test/u5.test.mjs' }, EXEC);
    assert.equal(first.ok, true, `★★ 第 1 条补证通过（实际：${first.message}）`);
    const after = await query.execute({ action: 'status' }, EXEC);
    assert.equal(after.deviations.length, 1, '★ 合成后还是一张');
    assert.equal(after.deviations[0].status, 'closed', '★★ 第 1 条成功 ⇒ 那张偏差单才关掉');
    assert.equal(after.deviations[0].overdue, false, '★ closed 的单不算逾期');
});

test('★★ F1：没有序号的**老偏差单**仍能按原文匹配关掉（回落口径不许坏）', async () => {
    const ledger = await declaredLedger();
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        runEvidence: async () => ({ exitCode: 0, output: 'ok', failureKind: 'ok', envFailed: false, timedOut: false, errorCode: '' }),
    });
    const accept = toolOf(defs, 'goal_milestone');
    const query = toolOf(defs, 'goal_lifecycle');

    // 手工写一条**老偏差单**：有载荷，但**没有身份锚点**（没有 accept 载荷 ⇒ 没有序号）。
    const contract = await ledger.read('s1');
    const createdAt = Date.now();
    await ledger.append({
        goalId: 's1',
        revision: await ledger.currentRevision('s1'),
        at: createdAt,
        kind: 'deviation',
        from: contract,
        to: contract,
        reason: '正式偏差单：补证锁死：验收条《跑通测试套件》连续 3 次未通过',
        by: 'model',
        deviation: {
            reason: '补证锁死：验收条《跑通测试套件》连续 3 次未通过｜最近一次分类 real-failure（退出码 1）',
            compensation: '已提交过的最强证据：node --test test/old.test.mjs',
            dueAt: createdAt + 7 * 24 * 3600 * 1000,
            status: 'open',
            createdAt,
        },
    });
    const before = await query.execute({ action: 'status' }, EXEC);
    assert.equal(before.deviations.length, 1, '★ 老偏差单读得到');
    assert.equal(before.deviations[0].status, 'open');

    // 这条验收补证通过 ⇒ 老单要能按**原文**匹配关掉（回落口径不许坏）。
    const done = await accept.execute({ action: 'accept', index: 1, evidence: 'node --test test/old-ok.test.mjs' }, EXEC);
    assert.equal(done.ok, true, `★ 补证通过（实际：${done.message}）`);
    const after = await query.execute({ action: 'status' }, EXEC);
    assert.equal(after.deviations.length, 1);
    assert.equal(after.deviations[0].status, 'closed', '★★ 没有序号的老单要能回落原文匹配关掉');
});

// ─────────────────────────────────────────────────────────────────────────────
// t78′（F2）：契约 **amend 之后条目挪位** —— 别的条目挪到同一个序号时，
// 仍在失败的那条的偏差单**不许被误关**（宁可多留一张待复审，方向安全）。
// ─────────────────────────────────────────────────────────────────────────────

test('★★ F2：amend 挪位 —— X 通过**不关** A 的偏差单；A 自己通过才关', async () => {
    const ledger = createLedger(memoryLedgerPort());
    let calls = 0;
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        // 前三次失败（A 的补证失败到锁死），之后都跑通。
        runEvidence: async () => (calls += 1) <= 3
            ? { exitCode: 1, output: 'assertion failed: 3 !== 4', failureKind: 'failed', envFailed: false, timedOut: false, errorCode: '' }
            : { exitCode: 0, output: 'ok', failureKind: 'ok', envFailed: false, timedOut: false, errorCode: '' },
    });
    const declare = toolOf(defs, 'goal_lifecycle');
    const amend = toolOf(defs, 'goal_lifecycle');
    const accept = toolOf(defs, 'goal_milestone');
    const query = toolOf(defs, 'goal_lifecycle');

    const declared = await declare.execute({ action: 'declare', objective: '看板目标', acceptance: ['A', 'B'] }, EXEC);
    assert.equal(declared.ok, true, `★ 声明必须成功（实际：${declared.message}）`);

    // A（序号 0）失败到锁死 ⇒ 登记一张 open 偏差单（锚点 index=0、原文「A」）。
    await failThreeTimes(accept, { index: 1 });
    const before = await query.execute({ action: 'status' }, EXEC);
    assert.equal(before.deviations.length, 1, '★ A 失败后有一张 open 的偏差单');
    assert.equal(before.deviations[0].status, 'open');

    // 契约改成 ['X','A','B'] ⇒ A 挪到序号 1，X 占住序号 0。
    const amended = await amend.execute({
        action: 'amend',
        reason: '前面补一条验收，后面的挪一位',
        acceptance: ['X', 'A', 'B'],
    }, EXEC);
    assert.equal(amended.ok, true, `★ 修订必须成功（实际：${amended.message}）`);

    // X 通过（序号 0）—— 序号与 A 那张单一样，但**原文不是同一条** ⇒ 不许关。
    const x = await accept.execute({ action: 'accept', index: 1, evidence: 'node --test test/x-ok.test.mjs' }, EXEC);
    assert.equal(x.ok, true, `★ X 补证通过（实际：${x.message}）`);
    const middle = await query.execute({ action: 'status' }, EXEC);
    assert.equal(middle.deviations.length, 1, '★ 还是一张');
    assert.equal(
        middle.deviations[0].status,
        'open',
        '★★ amend 挪位后：X 通过（序号相同、原文不同）**不许**把 A 的偏差单关掉',
    );

    // A 自己通过（序号 1）—— 原文唯一 ⇒ 该关。
    const a = await accept.execute({ action: 'accept', index: 2, evidence: 'node --test test/a-ok.test.mjs' }, EXEC);
    assert.equal(a.ok, true, `★ A 补证通过（实际：${a.message}）`);
    const after = await query.execute({ action: 'status' }, EXEC);
    assert.equal(after.deviations.length, 1, '★ 合成后还是一张');
    assert.equal(after.deviations[0].status, 'closed', '★★ A 自己通过 ⇒ 那张偏差单才关掉（原文唯一，认得出来）');
    assert.equal(after.deviations[0].overdue, false, '★ closed 的单不算逾期');
});

// ─────────────────────────────────────────────────────────────────────────────
// t93（F1 / F2）：t89 web 实测打回的两条 ——
//   F1：evidenceSignature 被账本白名单丢掉 ⇒「同一条证据原样重交」真机上永远不生效；
//   F2：插件自己写的 route/action 记账记录把 reject 链打断 ⇒ 补证锁死真机够不到。
// ─────────────────────────────────────────────────────────────────────────────

test('★★ t93（F1）：evidenceSignature 能从账本**读回**（round-trip，不再被白名单丢掉）', async () => {
    const ledger = await declaredLedger();
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: FAILING_RUN });
    const accept = toolOf(defs, 'goal_milestone');
    const rejected = await accept.execute({ action: 'accept', index: 1, evidence: 'node --test test/sig.test.mjs' }, EXEC);
    assert.equal(rejected.ok, false);

    const history = await ledger.history('s1');
    const rejects = history.filter((entry) => entry.kind === 'reject');
    assert.equal(rejects.length, 1, '★ 写了一条 reject');
    const stored = rejects[0].accept?.evidenceSignature;
    assert.equal(typeof stored, 'string', '★★ evidenceSignature 必须能从账本读回（以前是 undefined）');
    assert.notEqual(stored.trim(), '', '★★ 指纹不许是空串');
});

test('★★ t93（F1）/ t95：同一条证据连交两次 ⇒ 第 2 次判 repeat-evidence、**不重跑命令**、不多写 reject、不新增偏差单', async () => {
    const ledger = await declaredLedger();
    let runs = 0;
    const runOnce = async () => {
        runs += 1;
        return { exitCode: 1, output: 'assertion failed: 3 !== 4', failureKind: 'failed', envFailed: false, timedOut: false, errorCode: '' };
    };
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: runOnce });
    const accept = toolOf(defs, 'goal_milestone');
    const query = toolOf(defs, 'goal_lifecycle');

    const evidence = 'node --test test/same-evidence.test.mjs';
    // 第 1 次：真失败（跑一次命令、写一条 reject）。
    const first = await accept.execute({ action: 'accept', index: 1, evidence }, EXEC);
    assert.equal(first.ok, false);
    const runsBefore = runs;
    const rejectsBefore = (await ledger.history('s1')).filter((entry) => entry.kind === 'reject').length;

    // 第 2 次：**同一条证据**（还没到补证上限）⇒ 直接判 repeat-evidence：
    //   不跑命令、不写新 reject、不新增偏差单（t95：闸移出了锁上下文，未到上限也拦）。
    const second = await accept.execute({ action: 'accept', index: 1, evidence }, EXEC);
    assert.equal(second.ok, false);
    assert.equal(second.repeatEvidence, true, '★★ 原样重交必须判成 repeat-evidence（未到上限也拦）');
    assert.match(
        String(second.message),
        /没有执行命令、也没有调二审/u,
        '★★ 报文必须说清「没有执行命令、也没有调二审」（失败报文早就承诺过这句）',
    );
    assert.equal(runs, runsBefore, '★★ 原样重交**不许再跑一次命令**（真机实测踩到过：又被跑了一遍）');
    const history = await ledger.history('s1');
    assert.equal(
        history.filter((entry) => entry.kind === 'reject').length,
        rejectsBefore,
        '★★ 原样重交**不许再多写一条 reject**',
    );
    const status = await query.execute({ action: 'status' }, EXEC);
    assert.equal(status.deviations.length, 0, '★★ 未到上限时原样重交**不新增偏差单**');
});

test('★★ t95：已到上限时的 escalate / 偏差单路径**不回归**（两次真失败 + 一条原样重交）', async () => {
    const ledger = await declaredLedger();
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: FAILING_RUN });
    const accept = toolOf(defs, 'goal_milestone');
    const query = toolOf(defs, 'goal_lifecycle');

    // 两次**不同**证据的真失败 ⇒ 补证次数到上限（MAX_ACCEPT_ATTEMPTS = 2）。
    const first = await accept.execute({ action: 'accept', index: 1, evidence: 'node --test test/esc-a.test.mjs' }, EXEC);
    assert.equal(first.ok, false);
    const second = await accept.execute({ action: 'accept', index: 1, evidence: 'node --test test/esc-b.test.mjs' }, EXEC);
    assert.equal(second.ok, false);

    // 第 3 次：**与第 1 次相同**的证据 ⇒ 到上限上的原样重交闸 ⇒ 退回 + 登记偏差单。
    const third = await accept.execute({ action: 'accept', index: 1, evidence: 'node --test test/esc-a.test.mjs' }, EXEC);
    assert.equal(third.ok, false);
    assert.equal(third.repeatEvidence, true, '★★ 原样重交仍判 repeat-evidence');
    assert.equal(third.escalated, true, '★★ 已到上限：escalate 标记照旧（不许回归）');
    const status = await query.execute({ action: 'status' }, EXEC);
    assert.equal(status.deviations.length, 1, '★★ 已到上限时原样重交仍要登记偏差单（它仍是偏差单的来源之一）');
    assert.equal(status.deviations[0].status, 'open');
});

test('★★ t93（F2）：中间插入 route/action 记账记录 ⇒ 连续拒绝仍能到上限 ⇒ escalate + 登记偏差单', async () => {
    const ledger = await declaredLedger();
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: FAILING_RUN });
    const accept = toolOf(defs, 'goal_milestone');
    const query = toolOf(defs, 'goal_lifecycle');

    // 第 1 次失败。
    const first = await accept.execute({ action: 'accept', index: 1, evidence: 'node --test test/f2-a.test.mjs' }, EXEC);
    assert.equal(first.ok, false);
    assert.equal(first.escalated, undefined, '★ 还没到上限');

    // ★ 插件自己写的**记账类**记录（真机每轮都在写）⇒ 以前会把 reject 链打断。
    const contract = await ledger.read('s1');
    for (const kind of ['route', 'action']) {
        await ledger.append({
            goalId: 's1',
            revision: await ledger.currentRevision('s1'),
            at: Date.now(),
            kind,
            from: contract,
            to: contract,
            reason: kind === 'route' ? '捕获未裁决自动流转：这一轮结束仍没有 amend/accept/route 记录' : '第 2 轮动了 1 种工具调用',
            by: 'model',
        });
    }

    // 第 2 次失败：计数**必须接着算**（以前这里被打断 ⇒ 又是「第 1 次」）。
    const second = await accept.execute({ action: 'accept', index: 1, evidence: 'node --test test/f2-b.test.mjs' }, EXEC);
    assert.equal(second.ok, false);
    assert.match(String(second.message), /第 2 次被拒/u, '★★ 记账记录不许把补证计数打断（真机实测：第 3 次仍是「第 1 次」）');

    // 第 3 次：到上限 ⇒ escalate + 登记偏差单。
    const third = await accept.execute({ action: 'accept', index: 1, evidence: 'node --test test/f2-c.test.mjs' }, EXEC);
    assert.equal(third.ok, false);
    assert.equal(third.escalated, true, '★★ 连续被拒到上限必须 escalate（否则偏差单永远登记不了）');
    const status = await query.execute({ action: 'status' }, EXEC);
    assert.equal(status.deviations.length, 1, '★★ 锁死时账本里要出现 kind=deviation');
    assert.equal(status.deviations[0].status, 'open');
});
