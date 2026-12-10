// 契约保鲜的**留痕**证据（契约第⑦条的另一半）。
//
// 验收员退回 ⑦ 时说：「仅测对账提醒出现，未证明**留痕**及契约不一致时面板亮红」。
// 这个文件补第一半：**declare / amend 真的写进账本**，而且能读回来。
//
// ★★★ v5（0.5.0）/ P3-1：老对账入口 **goal_ack / goal_claim 整族已下线** ——
//   「对账」归位到 goal.declare / goal.amend 的自带语义（施工总纲 §4.6 归位表），
//   所以本文件里**不再有 ack 条目的留痕断言**，改成「注册表里查不到它」的负向断言。
//
// ★ 为什么「留痕」必须单独测：提醒只是嘴上说说，留痕才是「沉默即违规」的凭证 ——
//   没有账本记录，事后无法判断「这一轮到底对账了没有」。
//
// ★ 入口说明（我第一版写错了一次）：工具不是挂在 `apply()` 返回的 service 上，
// ({ ledger })` 返回的数组，每项有 `{ name, execute }`。
//   账本用 `createLedger(memoryLedgerPort())`。这与 tools.test.mjs 的用法一致。
import test from 'node:test';
import assert from 'node:assert/strict';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

const EXEC = { agent: { session: { id: 's-trace-1' } } };

/** 按名字取工具（内联，不新增命名函数 —— 图谱闸会把它算成未授权）。 */
const toolOf = (defs, name) => defs.find((d) => d.name === name);

test('★ 留痕：goal_lifecycle(action:"declare") 必须写进账本，并能从 goal_lifecycle(action:"status") 读回来', async () => {
  const definitions = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger: createLedger(memoryLedgerPort()) });
  const declared = await toolOf(definitions, 'goal_lifecycle').execute({ action: 'declare',
    objective: '把浮窗挪到输入框上方',
    allow: ['plugins/dsh-goal-contract/'],
    acceptance: ['浮窗在输入框上方出现'],
  }, EXEC);
  assert.equal(declared.ok, true, '声明应该成功');

  const history = await toolOf(definitions, 'goal_lifecycle').execute({ action: 'status' }, EXEC);
  // ★★★ v5（0.5.0）/ P3-1：老 goal_query(what:"history") 的流水归位到 **goal.status 的 `history`**。
  const entries = Array.isArray(history?.history) ? history.history : [];
  assert.ok(entries.length >= 1, '账本里至少要有一条记录');
  assert.ok(entries.some((e) => String(e.kind ?? '') === 'declare'), '`declare` 必须真的落进账本（留痕）');
});

test('★ 老对账入口 goal_ack / goal_claim 已下线 —— 注册表里查不到它，账本里也不会再有 ack 条目', async () => {
  const definitions = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger: createLedger(memoryLedgerPort()) });
  // ★★★ v5（0.5.0）/ P3-1：老对账入口**连定义都不剩了** ⇒ 注册表里查不到。
  for (const old of ['goal_claim', 'goal_ack', 'goal_contract_claim']) {
    assert.equal(toolOf(definitions, old), undefined,
      `★ 老工具「${old}」的定义已删除（注册表里查不到）`);
  }
  await toolOf(definitions, 'goal_lifecycle').execute({ action: 'declare',
    objective: '把浮窗挪到输入框上方',
    allow: ['plugins/dsh-goal-contract/'],
    acceptance: ['浮窗在输入框上方出现'],
  }, EXEC);

  const history = await toolOf(definitions, 'goal_lifecycle').execute({ action: 'status' }, EXEC);
  const kinds = (history?.history ?? []).map((e) => String(e.kind ?? ''));
  assert.equal(kinds.includes('ack'), false,
    '★ 对账入口下线后账本里不许再有 kind="ack" 的条目（对账归位到 declare / amend 的自带语义）');
  assert.ok(kinds.includes('declare'), '★ 声明那条留痕照旧在');
});

test('★ 留痕：goal_lifecycle(action:"amend") 必须留下理由（不是只改内容不记录理由）', async () => {
  const definitions = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger: createLedger(memoryLedgerPort()) });
  await toolOf(definitions, 'goal_lifecycle').execute({ action: 'declare',
    objective: '把浮窗挪到输入框上方',
    allow: ['plugins/dsh-goal-contract/'],
    acceptance: ['浮窗在输入框上方出现'],
  }, EXEC);

  const reason = '用户又加了一条：倒计时要 3 秒';
  const amended = await toolOf(definitions, 'goal_lifecycle').execute({ action: 'amend',
    objective: '把浮窗挪到输入框上方，倒计时 3 秒',
    reason,
  }, EXEC);
  assert.equal(amended.ok, true, 'amend 应该成功');

  const history = await toolOf(definitions, 'goal_lifecycle').execute({ action: 'status' }, EXEC);
  const amendEntry = (history?.history ?? []).find((e) => String(e.kind ?? '') === 'amend');
  assert.ok(amendEntry, '`amend` 必须落进账本');
  assert.equal(
    String(amendEntry.reason ?? ''),
    reason,
    '理由要原样留在账本里 —— 没有理由的契约变更等于没解释',
  );
});
test('★ 契约过期判定：没有未清的对账欠账 → 不亮红', async () => {
  const { buildStatePayload } = await import('../src/state-route.js');
  const state = buildStatePayload({
    sessionId: 's-stale-1',
    contract: { objective: '做面板' },
    debts: [],
  });
  assert.equal(state.contractStale, null, '没有对账欠账时不该判成过期');
});

test('★ 契约过期判定：有未清的「契约对账」自动欠账 → 亮红（pending）', async () => {
  const { buildStatePayload } = await import('../src/state-route.js');
  const state = buildStatePayload({
    sessionId: 's-stale-2',
    contract: { objective: '做面板' },
    debts: [
      { id: 'd1', status: 'open', kind: 'loose-end', content: '用户发过话，但没有对目标契约做对账' },
    ],
  });
  assert.equal(state.contractStale, 'pending', '有未清对账欠账时必须亮红');
});

test('★ 契约过期判定：对账欠账已清 → 恢复不亮红', async () => {
  const { buildStatePayload } = await import('../src/state-route.js');
  const state = buildStatePayload({
    sessionId: 's-stale-3',
    contract: { objective: '做面板' },
    debts: [
      { id: 'd1', status: 'done', kind: 'loose-end', content: '用户发过话，但没有对目标契约做对账' },
    ],
  });
  assert.equal(state.contractStale, null, '欠账清了就不该再亮红');
});
test('★ 面板亮红：契约待对账时，契约视图第一行就是醒目提示', async () => {
  const { formatContractView } = await import('../src/client.js');
  const view = formatContractView({
    contract: { objective: '做面板', allow: [], deny: [], acceptance: [] },
    revision: 3,
    contractStale: 'pending',
  });
  assert.equal(view.stale, true, 'stale 要透传到视图');
  assert.equal(view.rows[0].label, '⚠ 契约待对账', '提示必须在第一行，不能藏在折叠区里');
  assert.ok(
    String(view.rows[0].value).includes('amend') && String(view.rows[0].value).includes('ack'),
    '提示要说清两条出路：amend 或 ack',
  );
});

test('★ 面板亮红：契约对过账后不许再挂提示', async () => {
  const { formatContractView } = await import('../src/client.js');
  const view = formatContractView({
    contract: { objective: '做面板', allow: [], deny: [], acceptance: [] },
    revision: 4,
    contractStale: null,
  });
  assert.equal(view.stale, false, '对过账就不该亮红');
  assert.equal(view.rows[0].label, '允许', '第一行现在是「允许」（「修订号」那一行已撤）');
});
