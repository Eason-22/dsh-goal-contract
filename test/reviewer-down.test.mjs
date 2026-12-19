/**
 * 甲方案①（2026-11-23 用户拍板）：**未评审 ≠ 通过**。
 *
 * 验收员挂掉 / 超时 / 非 JSON / 限流（review.degraded）时：
 *   ① goal_accept **不落完成**（账本里没有 accept 条目）；
 *   ② 记一条 **owed 欠账**（同里程碑只记一条 —— 去重）；
 *   ③ 返回里明示「**请提示用户**」+ 欠账 id（不许静默）。
 *
 * 对照组：验收员正常通过 → 照旧落完成；未配置验收员 → 照旧放行（用户主动关掉不算挂掉）。
 *
 * ★★★ v5（0.5.0）/ P3-1：**欠账的读侧归位到 goal_note(action:"list")**（施工总纲 §4.6 归位表：
 *   老 goal_query(what:"debts") → note.list + goal.status 的 notes）。
 *   所以本文件里读欠账一律走 goal_note(action:"list") 的 `debts` 字段，不再走 goal_query。
 *
 * ⚠ 本文件**不写命名辅助函数**（图谱闸按「新增函数」授权，测试里的辅助函数
 *   也会被算成未授权的 fn_added）——一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

const EXEC = { agent: { session: { id: 's-rd' } } };

test('★ 未评审不放行：degraded（非 JSON）→ 不落完成 + owed 欠账 +「请提示用户」', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    reviewEvidence: async () => ({ verdict: 'pass', reason: '验收员返回的不是合法 JSON', degraded: true }),
  });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare', objective: '做 A', acceptance: ['A 真的能跑'] }, EXEC);

  const result = await named('goal_milestone').execute({ action: 'accept', index: 1, evidence: 'node --version' }, EXEC);
  assert.equal(result.ok, false, '★ 未评审的里程碑不许落完成');
  assert.equal(result.reviewerDown, true, '★ 结构化标记：验收员没审');
  assert.match(result.message, /请提示用户/u, '★ 必须明示提示用户，不许静默');
  assert.match(result.message, /不算完成/u, '★ 保留「不算完成」');
  assert.match(result.message, /已记一条欠账/u, '★ 保留「已记欠账」');
  assert.match(
    result.message,
    /未评审≠被拒，不占补证次数；验收员恢复或修好后，同一份证据可以原样再交/u,
    '★ 单条证据的未评审回执要说清：未评审≠被拒、不占补证次数、同一份证据可原样再交',
  );
  assert.ok(result.debtId, '★ 返回里必须带欠账 id');

  const history = await named('goal_lifecycle').execute({ action: 'status' }, EXEC);
  assert.equal(
    history.history.filter((entry) => entry.kind === 'accept').length,
    0,
    '★ 账本里不许有完成记录',
  );

  const owed = await named('goal_note').execute({ action: 'list' }, EXEC);
  assert.equal(owed.debts.length, 1, '★ 恰好记一条欠账');
  assert.equal(owed.debts[0].kind, 'owed');
  assert.match(owed.debts[0].content, /未评审/u, '★ 欠账内容点名「未评审」');
});

test('★ 限流 429（TPM limit）→ 不落完成 + 欠账去重（同里程碑只记一条、返回同一个欠账 id）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    reviewEvidence: async () => ({ verdict: 'pass', reason: '429 TPM limit（限流）', degraded: true }),
  });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare', objective: '做 A', acceptance: ['A 真的能跑'] }, EXEC);

  const first = await named('goal_milestone').execute({ action: 'accept', index: 1, evidence: 'node --version' }, EXEC);
  const second = await named('goal_milestone').execute({ action: 'accept', index: 1, evidence: 'node --help' }, EXEC);
  assert.equal(first.ok, false);
  assert.equal(second.ok, false);
  assert.equal(second.reviewerDown, true);
  assert.equal(second.debtId, first.debtId, '★ 同一里程碑只记一条欠账');

  const owed = await named('goal_note').execute({ action: 'list' }, EXEC);
  assert.equal(owed.debts.length, 1, '★ 去重后仍然只有一条');
});

test('★ 超时（验收员调用超时出错）→ 同样不落完成 + 欠账 + 提示', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    reviewEvidence: async () => {
      throw new Error('调用超时 timeout');
    },
  });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare', objective: '做 A', acceptance: ['A 真的能跑'] }, EXEC);

  const result = await named('goal_milestone').execute({ action: 'accept', index: 1, evidence: 'node --version' }, EXEC);
  assert.equal(result.ok, false);
  assert.equal(result.reviewerDown, true);
  assert.match(result.message, /请提示用户/u);
  assert.ok(result.debtId);

  const history = await named('goal_lifecycle').execute({ action: 'status' }, EXEC);
  assert.equal(history.history.filter((entry) => entry.kind === 'accept').length, 0);
});

test('★ 多条证据 + degraded → 同样不落完成 + 欠账（多证据路径不许漏）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    reviewEvidence: async () => ({ verdict: 'pass', reason: '验收员返回的不是合法 JSON', degraded: true }),
  });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare', objective: '做 A', acceptance: ['A 真的能跑'] }, EXEC);

  const result = await named('goal_milestone').execute({ action: 'accept',
    index: 1,
    evidence: [{ kind: 'command', command: 'node --version' }, { kind: 'command', command: 'node --help' }],
  }, EXEC);
  assert.equal(result.ok, false);
  assert.equal(result.reviewerDown, true);
  assert.match(result.message, /请提示用户/u);
  assert.match(result.message, /不算完成/u, '★ 保留「不算完成」');
  assert.match(result.message, /已记一条欠账/u, '★ 保留「已记欠账」');
  assert.match(
    result.message,
    /未评审≠被拒，不占补证次数；验收员恢复或修好后，同一份证据可以原样再交/u,
    '★ 多条证据的未评审回执也要说清：未评审≠被拒、不占补证次数、同一份证据可原样再交',
  );
  assert.ok(result.debtId);

  const history = await named('goal_lifecycle').execute({ action: 'status' }, EXEC);
  assert.equal(history.history.filter((entry) => entry.kind === 'accept').length, 0);
});

test('★ 对照：验收员正常通过 → 照旧落完成（没误伤正常路径）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    reviewEvidence: async () => ({ verdict: 'pass', reason: '证据齐了', degraded: false }),
  });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare', objective: '做 A', acceptance: ['A 真的能跑'] }, EXEC);

  const result = await named('goal_milestone').execute({ action: 'accept', index: 1, evidence: 'node --version' }, EXEC);
  assert.equal(result.ok, true, '★ 正常通过照旧完成');
  assert.notEqual(result.reviewerDown, true);

  const history = await named('goal_lifecycle').execute({ action: 'status' }, EXEC);
  assert.equal(history.history.filter((entry) => entry.kind === 'accept').length, 1, '★ 完成记录照旧落账');
  const owed = await named('goal_note').execute({ action: 'list' }, EXEC);
  assert.equal(owed.debts.length, 0, '★ 正常通过不记欠账');
});

test('★ 未评审后同一份证据原样再交：不占补证次数、不被原样重交闸挡，验收员恢复就通过', async () => {
  const ledger = createLedger(memoryLedgerPort());
  let mode = 'down';
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    runEvidence: async () => ({ exitCode: 0, output: 'ok' }),
    reviewEvidence: async () => (mode === 'down'
      ? { verdict: 'pass', reason: '验收员返回的不是合法 JSON（空回复：模型什么也没回）', degraded: true }
      : { verdict: 'pass', reason: '验收员恢复了，证据够', degraded: false }),
  });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare', objective: '做 A', acceptance: ['A 真的能跑'] }, EXEC);

  const first = await named('goal_milestone').execute({ action: 'accept', index: 1, evidence: 'node --version' }, EXEC);
  assert.equal(first.ok, false);
  assert.equal(first.reviewerDown, true);
  mode = 'up';
  // 同一份证据（一字不改）原样再交：未评审没写 reject ⇒ 不占补证次数、不被原样重交闸挡。
  const second = await named('goal_milestone').execute({ action: 'accept', index: 1, evidence: 'node --version' }, EXEC);
  assert.equal(second.ok, true, `★ 验收员恢复后同一份证据应能原样再交通过（实际：${second.message}）`);
  const history = await named('goal_lifecycle').execute({ action: 'status' }, EXEC);
  assert.equal(history.history.filter((entry) => entry.kind === 'reject').length, 0, '★ 未评审没有写 reject（不占补证次数）');
  assert.equal(history.history.filter((entry) => entry.kind === 'accept').length, 1, '★ 恢复后只落一条完成记录');
});

test('★ 对照：未配置验收员 → 照旧放行（用户主动关掉不算挂掉）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
  });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare', objective: '做 A', acceptance: ['A 真的能跑'] }, EXEC);

  const result = await named('goal_milestone').execute({ action: 'accept', index: 1, evidence: 'node --version' }, EXEC);
  assert.equal(result.ok, true);
  assert.match(result.reviewNote, /未配置验收员/u);
  const history = await named('goal_lifecycle').execute({ action: 'status' }, EXEC);
  assert.equal(history.history.filter((entry) => entry.kind === 'accept').length, 1);
});
