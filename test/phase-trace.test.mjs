/**
 * t26 / M11（P2-8）：**phase 变化可追溯**。
 *
 * 三条必须同时成立：
 *  ① 每次 phase 变化都留一条 `kind: 'phase'` 的账，`from` / `to` / `reason` 三样齐全；
 *  ② `complete-blocked` 与 `amend` 不得**静默**改 phase：要么不改，要么改了必须留痕；
 *  ③ 反证：phase 没变化的操作**不产生** phase 记录（不许每步都记一条）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  PHASE_VALUES,
  phaseChangeRecord,
  phaseOfEntries,
  reducePhaseTrail,
} from '../src/rules.js';
import {
  LEDGER_ALL_KINDS,
  createLedger,
  memoryLedgerPort,
  reduceGoalState,
} from '../src/ledger.js';
import { buildGoalToolDefinitions } from '../src/tools.js';

const GOAL = 's-phase';
const EXEC = { agent: { session: { id: GOAL } } };
const REASON = '把目标收尾，顺便验证 phase 留痕';

const makeTools = (ledger) => buildGoalToolDefinitions({
  ledger,
  syncNativeGoal: async () => '原生目标已同步',
  approvalLookup: () => null,
  onApprovalMissing: () => {},
  notifyContractChanged: () => {},
});

const phasesOf = async (ledger) => (await ledger.history(GOAL)).filter((entry) => entry.kind === 'phase');

// ── ① 纯函数：归约口径与「真的变了才记」──────────────────────────────────
test('★★ 纯函数：phase 归约与变化判定（没变就不许产生记录）', () => {
  assert.deepEqual([...PHASE_VALUES], ['active', 'complete', 'paused']);

  assert.equal(phaseOfEntries([{ kind: 'declare', state: 'active' }]), 'active');
  assert.equal(phaseOfEntries([{ kind: 'declare' }, { kind: 'complete', state: 'complete' }]), 'complete');
  assert.equal(phaseOfEntries([{ kind: 'complete', state: 'complete' }, { kind: 'amend', state: 'active' }]), 'active');
  assert.equal(phaseOfEntries([{ kind: 'ack' }, { kind: 'phase', from: 'active', to: 'complete' }]), 'active',
    '★ kind=phase 的记录不参与归约（否则会把状态算错）');
  assert.equal(phaseOfEntries([{ kind: 'declare' }, { kind: 'complete', state: '瞎写的状态' }]), 'active',
    '★ 白名单外的 state 一律丢弃');

  const same = phaseChangeRecord('active', 'active', 'goal_complete');
  assert.equal(same.changed, false, '★★ 没变不许记');
  assert.equal(same.reason, '', '★ 没变就不该有原因文案');

  const moved = phaseChangeRecord('active', 'complete', 'goal_complete');
  assert.equal(moved.changed, true);
  assert.equal(moved.from, 'active');
  assert.equal(moved.to, 'complete');
  assert.ok(moved.reason.length > 0, '★★ 变了就必须带原因');
  assert.match(moved.reason, /goal_complete/u, '★ 原因里要能看到是谁触发的');
});

test('★ 归约与 ledger.reduceGoalState 口径一致（两处算法不许漂）', () => {
  const entries = [
    { kind: 'declare', state: 'active' },
    { kind: 'phase', from: 'active', to: 'complete', reason: 'x' },
    { kind: 'complete', state: 'complete' },
    { kind: 'amend', state: 'active' },
  ];
  assert.equal(phaseOfEntries(entries), reduceGoalState(entries).state);
  assert.equal(phaseOfEntries(entries), 'active');
});

// ── ② 端到端：完成 → 留一条带原因的 phase 账 ──────────────────────────────
test('★★ goal_complete：phase 从 active 变 complete → 账本留一条带原因的 phase 记录', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = makeTools(ledger);
  const declare = defs.find((def) => def.name === 'goal_declare');
  const complete = defs.find((def) => def.name === 'goal_complete');

  await declare.execute({ objective: '把 phase 留痕做对', acceptance: ['每次变化都有记录'] }, EXEC);
  assert.deepEqual(await phasesOf(ledger), [],
    '★★ 反证：首次声明（active → active）不许产生 phase 记录');

  const done = await complete.execute({ reason: REASON }, EXEC);
  assert.equal(done.ok, true, `标完成必须成功（实际：${done.message}）`);

  const phases = await phasesOf(ledger);
  assert.equal(phases.length, 1, '★★ 一次真实变化只记一条');
  assert.equal(phases[0].from, 'active');
  assert.equal(phases[0].to, 'complete');
  assert.ok(String(phases[0].reason ?? '').length > 0, '★★ 必须带原因（from/to/reason 三样齐全）');
  assert.match(String(phases[0].reason), /goal_complete/u, '★ 原因里写清是谁触发的');
  assert.equal(reducePhaseTrail(await ledger.history(GOAL)).length, 1, '★ 轨迹归约能读回来');
  assert.equal(LEDGER_ALL_KINDS.includes('phase'), true, '★ 新 kind 必须进 LEDGER_ALL_KINDS');
});

// ── ③ amend 不得静默把 complete 改回 active ────────────────────────────────
test('★★ amend 把 complete 改回 active 时必须留痕（不许静默改 phase）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = makeTools(ledger);
  const declare = defs.find((def) => def.name === 'goal_declare');
  const complete = defs.find((def) => def.name === 'goal_complete');
  const amend = defs.find((def) => def.name === 'goal_amend');

  await declare.execute({ objective: '把 phase 留痕做对', acceptance: ['每次变化都有记录'] }, EXEC);
  await complete.execute({ reason: REASON }, EXEC);
  assert.equal((await phasesOf(ledger)).length, 1, '完成时记一条');

  const back = await amend.execute({
    reason: '重新开工：目标要再改一版',
    acceptance: ['每次变化都有记录', '重开也要留痕'],
  }, EXEC);
  assert.equal(back.ok, true, `重新开工必须成功（实际：${back.message}）`);

  const phases = await phasesOf(ledger);
  assert.equal(phases.length, 2, '★★ amend 把状态从 complete 改回 active 必须再记一条');
  assert.equal(phases[1].from, 'complete');
  assert.equal(phases[1].to, 'active');
  assert.match(String(phases[1].reason), /goal_amend/u, '★ 原因写清是 amend 触发的');
  assert.equal(reduceGoalState(await ledger.history(GOAL)).state, 'active', '★ 归约结果确实是 active');
});

test('★★ 反证：complete 之后又 complete（状态没变）不许再记一条', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = makeTools(ledger);
  const declare = defs.find((def) => def.name === 'goal_declare');
  const complete = defs.find((def) => def.name === 'goal_complete');

  await declare.execute({ objective: '把 phase 留痕做对', acceptance: ['每次变化都有记录'] }, EXEC);
  await complete.execute({ reason: REASON }, EXEC);
  await complete.execute({ reason: '再确认一次已完成' }, EXEC);
  assert.equal((await phasesOf(ledger)).length, 1, '★★ phase 没变就不许加记录');
});

// ── ④ complete-blocked：不改 phase，也不留 phase 记录 ─────────────────────
test('★★ complete-blocked：被欠账拦下时 phase 一个字都不动（没有静默改）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = makeTools(ledger);
  const declare = defs.find((def) => def.name === 'goal_declare');
  const owe = defs.find((def) => def.name === 'goal_owe');
  const complete = defs.find((def) => def.name === 'goal_complete');

  await declare.execute({ objective: '把 phase 留痕做对', acceptance: ['每次变化都有记录'] }, EXEC);
  const owed = await owe.execute({
    type: 'owed',
    content: '还有一处没验证',
    evidence: 'docs/phase.md',
  }, EXEC);
  assert.equal(owed.ok, true, `记欠账必须成功（实际：${owed.message}）`);

  const blocked = await complete.execute({ reason: REASON }, EXEC);
  assert.equal(blocked.ok, false, '★ 有未清欠账时标完成必须被拒');

  const entries = await ledger.history(GOAL);
  assert.equal(entries.filter((entry) => entry.kind === 'phase').length, 0,
    '★★ 被拒的完成不许产生 phase 记录（它压根没改 phase）');
  assert.equal(reduceGoalState(entries).state, 'active', '★★ phase 必须仍然是 active');
  assert.ok(entries.some((entry) => entry.kind === 'complete-blocked'), '★ 被拒本身仍然留痕（既有行为不变）');

  // 顺带钉住工具输出 schema：新 kind 必须在 kind 枚举里（漏了宿主会运行时炸）。
  const kindEnum = complete.output.schema.properties.kind.enum;
  assert.ok(kindEnum.includes('phase'), '★★ 工具输出 schema 的 kind 枚举必须包含 phase');
});
