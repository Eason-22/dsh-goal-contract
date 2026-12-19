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
// ★★★ v5（0.5.0）/ P3-1：欠账的写入口已随老工具下线 ⇒ 老欠账用夹具直接写账本。
import { seedLegacyDebt } from './_legacy-debt.mjs';

const GOAL = 's-phase';
const EXEC = { agent: { session: { id: GOAL } } };
const REASON = '把目标收尾，顺便验证 phase 留痕';

const makeTools = (ledger) => {
  // ★★★ t32（高-1）：没接确认通道时 complete 只申请完成（fail-closed）⇒ 造一个「先申请、用户点头后才完成」的通道；
  //   需要「已完成」前置的用例调用 complete 两次（第一次申请，第二次已确认）。
  let __confirmN = 0;
  return buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    syncNativeGoal: async () => '原生目标已同步',
    approvalLookup: () => null,
    onApprovalMissing: () => {},
    notifyContractChanged: () => {},
    confirmCompletion: async () => {
      __confirmN += 1;
      return __confirmN === 1
        ? { confirmed: false, rejected: false, at: 0, quote: '', question: '' }
        : { confirmed: true, rejected: false, at: Date.now() + 60_000, quote: '确认收尾', question: '要不要现在收尾？' };
    },
  });
};

const phasesOf = async (ledger) => (await ledger.history(GOAL)).filter((entry) => entry.kind === 'phase');

// ── ① 纯函数：归约口径与「真的变了才记」──────────────────────────────────
test('★★ 纯函数：phase 归约与变化判定（没变就不许产生记录）', () => {
  assert.deepEqual([...PHASE_VALUES], ['active', 'complete', 'paused']);

  assert.equal(phaseOfEntries([{ kind: 'declare', state: 'active' }]), 'active');
  assert.equal(phaseOfEntries([{ kind: 'declare' }, { kind: 'complete', state: 'complete' }]), 'complete');
  assert.equal(phaseOfEntries([{ kind: 'complete', state: 'complete' }, { kind: 'amend', state: 'active' }]), 'active');
  // ★★ t43：空账本的 phase 是**空串**（还没有过任何状态），不是 active ——
  //   原来兜 active 让「目标诞生」永远不可见（before / after 都是 active → 判没变化）。
  assert.equal(phaseOfEntries([]), '', '★★ 没有任何记录时不许兜成 active');
  assert.equal(phaseOfEntries([{ kind: 'ack' }]), '', '★ 只有 ack（不含状态）时仍然是「没有过状态」');
  assert.equal(phaseOfEntries([{ kind: 'declare', state: 'active' }, { kind: 'phase', from: 'active', to: 'complete' }]), 'active',
    '★ kind=phase 的记录不参与归约（否则会把状态算错）');
  assert.equal(phaseOfEntries([{ kind: 'declare' }, { kind: 'complete', state: '瞎写的状态' }]), 'active',
    '★ 白名单外的 state 一律丢弃');

  const same = phaseChangeRecord('active', 'active', 'goal_lifecycle');
  assert.equal(same.changed, false, '★★ 没变不许记');
  assert.equal(same.reason, '', '★ 没变就不该有原因文案');

  const moved = phaseChangeRecord('active', 'complete', 'goal_lifecycle');
  assert.equal(moved.changed, true);
  assert.equal(moved.from, 'active');
  assert.equal(moved.to, 'complete');
  assert.ok(moved.reason.length > 0, '★★ 变了就必须带原因');
  assert.match(moved.reason, /goal/u, '★ 原因里要能看到是谁触发的（v5 起写 goal）');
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

test('★★ t17 restart：declare→complete→restart、declare→pause→restart 均回 active（无 state 字段也成立），与 reduceGoalState 同口径', () => {
  const completeThenRestart = [
    { kind: 'declare', state: 'active' },
    { kind: 'complete', state: 'complete' },
    { kind: 'restart', state: 'active' },
  ];
  assert.equal(phaseOfEntries(completeThenRestart), 'active', '★ complete 之后 restart → active');
  assert.equal(phaseOfEntries(completeThenRestart), reduceGoalState(completeThenRestart).state);

  const pausedThenRestart = [
    { kind: 'declare', state: 'active' },
    { kind: 'pause', state: 'paused' },
    { kind: 'restart' },
  ];
  assert.equal(phaseOfEntries(pausedThenRestart), 'active', '★ paused 之后重启 → active（restart 条目没有 state 字段仍成立）');
  assert.equal(phaseOfEntries(pausedThenRestart), reduceGoalState(pausedThenRestart).state);

  // 更早的条目不限：缺省 declare / 单独 restart / restart 之前的任意 paused/complete 都被 restart 覆盖成 active。
  const cases = [
    ['只有 restart（无 state）', [{ kind: 'restart' }], 'active'],
    ['缺省 declare → complete → restart', [{ kind: 'declare' }, { kind: 'complete', state: 'complete' }, { kind: 'restart' }], 'active'],
    ['pause → restart → phase 旁注', [{ kind: 'pause', state: 'paused' }, { kind: 'restart' }, { kind: 'phase', from: 'active', to: 'complete' }], 'active'],
    ['restart 之后再有 complete', [{ kind: 'declare' }, { kind: 'complete', state: 'complete' }, { kind: 'restart' }, { kind: 'complete', state: 'complete' }], 'complete'],
    ['restart 显式白名单 state 仍按现有逻辑取它', [{ kind: 'complete', state: 'complete' }, { kind: 'restart', state: 'paused' }], 'paused'],
    ['restart 的白名单外 state → 该条整条丢弃、沿用前值（与 reduceGoalState 同）', [{ kind: 'pause', state: 'paused' }, { kind: 'restart', state: '瞎写的状态' }], 'paused'],
  ];
  for (const [label, entries, expected] of cases) {
    assert.equal(phaseOfEntries(entries), expected, label);
    assert.equal(phaseOfEntries(entries), reduceGoalState(entries).state, `${label}：与 reduceGoalState 一致`);
  }
});

// ── ② 端到端：完成 → 留一条带原因的 phase 账 ──────────────────────────────
test('★★ goal_complete：phase 从 active 变 complete → 账本留一条带原因的 phase 记录', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = makeTools(ledger);
  const declare = defs.find((def) => def.name === 'goal_lifecycle');
  const complete = defs.find((def) => def.name === 'goal_lifecycle');

  // ★ 2026-12-19（§4.5）：未勾的独立里程碑会挡 complete —— 本条只测 phase 留痕，不声明验收。
  await declare.execute({ action: 'declare', objective: '把 phase 留痕做对', acceptance: [] }, EXEC);
  // ★★ t43：口径改了 —— 首次声明是「空 → active」，那是**变化**（目标诞生），必须留痕。
  const bornPhases = await phasesOf(ledger);
  assert.equal(bornPhases.length, 1, '★★ 目标诞生必须留 1 条 phase（322 会话 / 78 次 declare / 0 条 phase 的事故）');
  assert.equal(String(bornPhases[0].from ?? ''), '', '★ 诞生前没有状态');
  assert.equal(String(bornPhases[0].to ?? ''), 'active', '★ 诞生后是 active');
  assert.match(String(bornPhases[0].reason), /无 → active/u, '★ 理由写「无 → active」，不许留空白箭头');

  await complete.execute({ action: 'complete', reason: REASON }, EXEC);   // 第一次：申请完成（还没人答复）
  const done = await complete.execute({ action: 'complete', reason: REASON }, EXEC);   // 第二次：用户确认 ⇒ 真的完成
  assert.equal(done.ok, true, `标完成必须成功（实际：${done.message}）`);

  const phases = await phasesOf(ledger);
  assert.equal(phases.length, 2, '★★ 诞生一条 + 完成一条（每次真实变化各记一条）');
  assert.equal(phases[1].from, 'active');
  assert.equal(phases[1].to, 'complete');
  assert.ok(String(phases[0].reason ?? '').length > 0, '★★ 必须带原因（from/to/reason 三样齐全）');
  assert.match(String(phases[1].reason), /goal/u, '★ 原因里写清是谁触发的（v5 起写 goal）');
  assert.equal(reducePhaseTrail(await ledger.history(GOAL)).length, 2, '★ 轨迹归约能读回来');
  assert.equal(LEDGER_ALL_KINDS.includes('phase'), true, '★ 新 kind 必须进 LEDGER_ALL_KINDS');
});

// ── ③ amend 不得静默把 complete 改回 active ────────────────────────────────
test('★★ amend 把 complete 改回 active 时必须留痕（不许静默改 phase）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = makeTools(ledger);
  const declare = defs.find((def) => def.name === 'goal_lifecycle');
  const complete = defs.find((def) => def.name === 'goal_lifecycle');
  const amend = defs.find((def) => def.name === 'goal_lifecycle');

  // ★ 2026-12-19（§4.5）：本条只测 amend 重开留痕；不声明未勾的独立里程碑。
  await declare.execute({ action: 'declare', objective: '把 phase 留痕做对', acceptance: [] }, EXEC);
  await complete.execute({ action: 'complete', reason: REASON }, EXEC);
  await complete.execute({ action: 'complete', reason: REASON }, EXEC);
  assert.equal((await phasesOf(ledger)).length, 2, '诞生一条 + 完成时记一条');

  const back = await amend.execute({ action: 'amend',
    reason: '重新开工：目标要再改一版',
    acceptance: ['每次变化都有记录', '重开也要留痕'],
  }, EXEC);
  assert.equal(back.ok, true, `重新开工必须成功（实际：${back.message}）`);

  const phases = await phasesOf(ledger);
  assert.equal(phases.length, 3, '★★ amend 把状态从 complete 改回 active 必须再记一条');
  assert.equal(phases[2].from, 'complete');
  assert.equal(phases[2].to, 'active');
  assert.match(String(phases[2].reason), /goal/u, '★ 原因写清是 amend 触发的');
  assert.equal(reduceGoalState(await ledger.history(GOAL)).state, 'active', '★ 归约结果确实是 active');
});

test('★★ 反证：complete 之后又 complete（状态没变）不许再记一条', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = makeTools(ledger);
  const declare = defs.find((def) => def.name === 'goal_lifecycle');
  const complete = defs.find((def) => def.name === 'goal_lifecycle');

  // ★ 2026-12-19（§4.5）：本条只测 phase 不变不加记录；不声明未勾的独立里程碑。
  await declare.execute({ action: 'declare', objective: '把 phase 留痕做对', acceptance: [] }, EXEC);
  await complete.execute({ action: 'complete', reason: REASON }, EXEC);
  await complete.execute({ action: 'complete', reason: REASON }, EXEC);
  await complete.execute({ action: 'complete', reason: '再确认一次已完成' }, EXEC);
  assert.equal((await phasesOf(ledger)).length, 2, '★★ phase 没变就不许加记录（诞生 1 + 首次完成 1）');
});

// ── ④ complete-blocked：不改 phase，也不留 phase 记录 ─────────────────────
test('★★ complete-blocked：被欠账拦下时 phase 一个字都不动（没有静默改）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = makeTools(ledger);
  const declare = defs.find((def) => def.name === 'goal_lifecycle');
  const owe = defs.find((def) => def.name === 'goal_note');
  const complete = defs.find((def) => def.name === 'goal_lifecycle');

  await declare.execute({ action: 'declare', objective: '把 phase 留痕做对', acceptance: ['每次变化都有记录'] }, EXEC);
  // ★★★ v5（0.5.0）/ P3-1：欠账的**写入口已随老工具下线** ⇒ 老欠账用夹具直接写账本。
  await seedLegacyDebt(ledger, EXEC.agent.session.id, {
    type: 'owed',
    content: '还有一处没验证',
    evidence: 'docs/phase.md',
  });

  const blocked = await complete.execute({ action: 'complete', reason: REASON }, EXEC);
  assert.equal(blocked.ok, false, '★ 有未清欠账时标完成必须被拒');

  const entries = await ledger.history(GOAL);
  assert.equal(entries.filter((entry) => entry.kind === 'phase').length, 1,
    '★★ 被拒的完成不许产生 phase 记录（只剩诞生那一条，它压根没改 phase）');
  assert.equal(reduceGoalState(entries).state, 'active', '★★ phase 必须仍然是 active');
  assert.ok(entries.some((entry) => entry.kind === 'complete-blocked'), '★ 被拒本身仍然留痕（既有行为不变）');

  // 顺带钉住工具输出 schema：新 kind 必须在 kind 枚举里（漏了宿主会运行时炸）。
  const kindEnum = complete.output.schema.properties.kind.enum;
  assert.ok(kindEnum.includes('phase'), '★★ 工具输出 schema 的 kind 枚举必须包含 phase');
});

// ── t43：目标诞生必须留痕 + phase 是旁注不占流水号 ────────────────────────
test('★★ t43 目标诞生：declare 一个新目标 → 账本里必须有 1 条 kind=phase，且不占 goal_query 流水号', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = makeTools(ledger);
  const declare = defs.find((def) => def.name === 'goal_lifecycle');
  const history = defs.find((def) => def.name === 'goal_lifecycle');
  assert.ok(declare && history, '★ goal 必须存在');
  await declare.execute({ action: 'declare',
    objective: 't43：验证诞生留痕',
    acceptance: ['出现 1 条 phase'],
  }, EXEC);

  const phases = await phasesOf(ledger);
  assert.equal(phases.length, 1, '★★ 诞生必须留 1 条 phase');
  assert.equal(String(phases[0].from ?? ''), '', '★ 诞生前没有状态');
  assert.equal(String(phases[0].to ?? ''), 'active', '★ 诞生后是 active');
  assert.match(String(phases[0].reason), /无 → active/u, '★ 理由写「无 → active」');
  assert.ok(!String(phases[0].reason).includes('： →'), '★★ 不许出现「： →」这种空 from');

  // ★★ phase 是旁注：不进 goal_query 流水（否则后面的 #编号 会整体被顶偏）
  const listed = await history.execute({ action: 'status' }, EXEC);
  assert.equal(listed.ok, true);
  assert.ok(!listed.history.some((row) => row.kind === 'phase'), '★★ goal_query 流水里不许出现 phase');
  assert.equal(listed.history.length, 1, '★ 只有 declare 一条流水（phase 不占号）');
});

test('★★ t43 反证：active→active 与 →空 不记；空→active 与 active→complete 必须记', async () => {
  const { phaseChangeRecord } = await import('../src/rules.js');
  assert.equal(phaseChangeRecord('active', 'active', 'goal_contract').changed, false, '★★ active → active 不算变化');
  assert.equal(phaseChangeRecord('active', '', 'goal_contract').changed, false, '★★ → 空 不算变化（清空不是业务事件）');
  assert.equal(phaseChangeRecord('', '', 'goal_lifecycle').changed, false, '★ 空 → 空 不算变化');
  const born = phaseChangeRecord('', 'active', 'goal_lifecycle');
  assert.equal(born.changed, true, '★★ 空 → active 必须算变化（目标诞生）');
  assert.match(born.reason, /无 → active/u, '★ 理由用「无」表示没有先前状态');
  const done = phaseChangeRecord('active', 'complete', 'goal_lifecycle');
  assert.equal(done.changed, true, '★ active → complete 必须算变化');
  assert.match(done.reason, /active → complete/u);
});
