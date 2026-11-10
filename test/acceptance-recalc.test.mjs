/**
 * t24 / M9（P2-6）：**验收条能重算 + 作废项可标 waived**。
 *
 * 三条硬规矩：
 *  ① 只有 objective **真的变了**才重算；只追加验收条 → 不重算（反证）；
 *  ② 作废条目标 waived：**不删除、也不算完成**，账本里查得回来；
 *  ③ 重算**不绕过降级闸** —— objective 改写本身仍要人类许可，重算只是许可之后的结果。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  acceptanceRecalcPlan,
  contractDowngradeReasons,
  reduceWaivedAcceptance,
} from '../src/rules.js';
import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort, reduceAcceptanceChecks } from '../src/ledger.js';

const GOAL = 's-recalc';
const EXEC = { agent: { session: { id: GOAL } } };
const REASON = '目标被改写：这条验收条件在新目标下不再适用';

const makeTools = (extra = {}) => buildGoalToolDefinitions({
    downgradeApproved: async () => true,
  ledger: extra.ledger,
  // ★ t67：默认给「已许可」，否则 t65 的 fail-closed 会拒掉这些「本应成功」的用例；
  //   需要测「不许降级」的用例显式传 `downgradeApproved: async () => false`。
  downgradeApproved: extra.downgradeApproved ?? (async () => true),
  // 原生目标 / 问句卡 / 契约快照都做成无副作用，测试只关心账本。
  syncNativeGoal: async () => '原生目标已同步',
  approvalLookup: () => null,
  onApprovalMissing: () => {},
  notifyContractChanged: () => {},
});

const declareContract = async (declare, acceptance) => {
  const result = await declare.execute({
    objective: '把里程碑 1 做到能被验收',
    acceptance,
  }, EXEC);
  assert.equal(result.ok, true, `声明契约必须成功（实际：${result.message}）`);
  return result;
};

// ── ① 纯函数：触发面要窄 ───────────────────────────────────────────────────
test('★★ 重算计划：objective 变了才重算，且只把「旧目标下才成立」的条目标成 waived', () => {
  const before = { objective: '把里程碑 1 做到能被验收', acceptance: ['条 A', '条 B'] };
  const after = { objective: '把里程碑 1 换成别的做法', acceptance: ['条 A', '条 C'] };
  const plan = acceptanceRecalcPlan(before, after);
  assert.equal(plan.recalc, true, '★ objective 真的变了 → 必须重算');
  assert.deepEqual(plan.waived, ['条 B'], '★ 不再适用的旧条必须被点名作废');
  assert.deepEqual(plan.kept, ['条 A'], '★ 仍然适用的旧条不能被当成作废');
});

test('★★ 反证：只追加验收条（objective 没动）→ 不重算，一个 waived 都不产生', () => {
  const before = { objective: '把里程碑 1 做到能被验收', acceptance: ['条 A'] };
  const after = { objective: '把里程碑 1 做到能被验收', acceptance: ['条 A', '条 B'] };
  const plan = acceptanceRecalcPlan(before, after);
  assert.equal(plan.recalc, false, '★★ 只追加不许触发重算');
  assert.deepEqual(plan.waived, [], '★★ 只管追加，不许作废任何既有条目');
  assert.equal(plan.trigger, 'objective-unchanged');
});

// ── ② 端到端：objective 改写 → waived 落账，勾选不丢 ────────────────────────
test('★★ goal_amend 改写目标：旧条目标 waived（不删除、不算完成），既有勾选按文本保住', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = makeTools({ ledger });
  const declare = defs.find((def) => def.name === 'goal_declare');
  const amend = defs.find((def) => def.name === 'goal_amend');
  const historyTool = defs.find((def) => def.name === 'goal_history');

  await declareContract(declare, ['条 A', '条 B']);
  // 先把「条 A」标完成（写一条 accept 记录，模拟面板勾选）。
  await ledger.append({
    goalId: GOAL,
    revision: await ledger.currentRevision(GOAL),
    at: Date.now(),
    kind: 'accept',
    accept: { index: 0, checked: true, text: '条 A', evidence: 'node -e 0', exitCode: 0 },
    reason: '条 A 的证据跑通了',
    by: 'model',
  });

  const amended = await amend.execute({
    objective: '把里程碑 1 换成另一条路线',
    acceptance: ['条 A'],
    reason: REASON,
  }, EXEC);
  assert.equal(amended.ok, true, `★★ 改写目标必须成功（实际：${amended.message}）`);
  assert.deepEqual([...(amended.waived ?? [])], ['条 B'], '★★ 不再适用的旧条要出现在返回值里');
  assert.match(amended.message, /waived/u, '★ message 里要说清这几条被作废了');

  const all = await ledger.history(GOAL);
  const amendEntry = all.filter((entry) => entry.kind === 'amend').at(-1);
  assert.deepEqual([...(amendEntry.waived ?? [])], ['条 B'], '★★ waived 必须落进账本（查得回来）');
  assert.equal(
    all.some((entry) => entry.kind === 'accept'
      && entry.accept?.text === '条 A' && entry.accept?.checked === true),
    true,
    '★★ 已完成的勾选记录不许被删掉',
  );

  const shown = await historyTool.execute({}, EXEC);
  assert.deepEqual([...(shown.waived ?? [])], ['条 B'], '★ goal_history 要能查出 waived');
  const keptItem = shown.acceptance.find((item) => item.text === '条 A');
  assert.equal(keptItem?.checked, true, '★★ 保留下来的条目勾选状态不能丢（按文本匹配）');
  assert.equal(shown.acceptance.some((item) => item.text === '条 B'), false,
    '★ 作废条目已不在当前契约里');

  // waived 与「完成」是两件事：勾选归约里看不见它。
  const checks = reduceAcceptanceChecks(all, ['条 A']);
  assert.equal(checks.get(0)?.checked, true);
  assert.equal(reduceWaivedAcceptance(all).join('|'), '条 B');
});

// ── ③ 降级闸不被绕过 ───────────────────────────────────────────────────────
test('★★ 重算不绕降级闸：未获人类许可时 amend 被拒，账本一个字都不写', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = makeTools({ ledger, downgradeApproved: async () => false });
  const declare = defs.find((def) => def.name === 'goal_declare');
  const amend = defs.find((def) => def.name === 'goal_amend');

  await declareContract(declare, ['条 A', '条 B']);
  const before = await ledger.currentRevision(GOAL);

  const denied = await amend.execute({
    objective: '把里程碑 1 换成另一条路线',
    acceptance: ['条 A'],
    reason: REASON,
  }, EXEC);
  assert.equal(denied.ok, false, '★★ 没有人类许可的降级必须被拒');
  assert.match(denied.message, /降级|人类许可/u, '★ 拒因要说清是降级闸拦的');
  assert.equal(await ledger.currentRevision(GOAL), before, '★★ 修订号不许变（没写账本）');

  const all = await ledger.history(GOAL);
  assert.equal(all.filter((entry) => entry.kind === 'amend').length, 0,
    '★★ 被拒的修订不许留下 amend 条目');
  assert.deepEqual(reduceWaivedAcceptance(all), [], '★★ 也不许产生任何 waived');

  // 目标改写本身仍然被判成降级（判定口径没被放宽）。
  const reasons = contractDowngradeReasons(
    { objective: '把里程碑 1 做到能被验收', acceptance: ['条 A', '条 B'] },
    { objective: '把里程碑 1 换成另一条路线', acceptance: ['条 A'] },
  );
  assert.match(reasons.join('；'), /目标陈述被改写/u, '★★ objective 改写仍然算降级');
});

// ── ④ 反证（端到端）：只追加验收条 → 不产生 waived ─────────────────────────
test('★★ 反证（端到端）：只追加验收条时 amend 不重算、不产生 waived、勾选不受打扰', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = makeTools({ ledger });
  const declare = defs.find((def) => def.name === 'goal_declare');
  const amend = defs.find((def) => def.name === 'goal_amend');

  await declareContract(declare, ['条 A']);
  await ledger.append({
    goalId: GOAL,
    revision: await ledger.currentRevision(GOAL),
    at: Date.now(),
    kind: 'accept',
    accept: { index: 0, checked: true, text: '条 A', evidence: 'node -e 0', exitCode: 0 },
    reason: '条 A 已经跑通',
    by: 'model',
  });

  const appended = await amend.execute({
    acceptance: ['条 A', '条 B'],
    reason: '用户又加了一条验收条件',
  }, EXEC);
  assert.equal(appended.ok, true, `追加验收条必须成功（实际：${appended.message}）`);
  assert.deepEqual([...(appended.waived ?? [])], [], '★★ 只追加 → 不许产生 waived');
  assert.equal(appended.recalc?.recalc, false, '★★ 只追加 → recalc 必须是 false');

  const all = await ledger.history(GOAL);
  assert.equal(
    all.some((entry) => Array.isArray(entry.waived) && entry.waived.length > 0),
    false,
    '★★ 账本里不许出现 waived',
  );
  const checks = reduceAcceptanceChecks(all, ['条 A', '条 B']);
  assert.equal(checks.get(0)?.checked, true, '★★ 既有勾选不许被追加动作打扰');
});
