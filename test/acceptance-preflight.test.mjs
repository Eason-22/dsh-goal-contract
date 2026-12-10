/**
 * ★★★ t29：**可证伪预检**（施工总纲 §15.4「声明 / 修订时当场给改写建议」）。
 *
 * 它治的是这条死循环（真机读数里 473 次「命令跑通了仍被判不够」的一部分）：
 *   验收写成**复合（并且/以及/同时）/ 实现细节（flag、变量、行数）/ 不可证（体验更好、更稳）**
 *   → 证据永远证明不了它 → 补证两次锁死 → 只能改措辞，而改措辞又要人类发话。
 *
 * 三条不可动摇的口径：
 *   ① **只提示不拦**：`blocking` 恒为 false，声明 / 修订**照旧成功**（因为措辞就拒绝 = 新死锁）；
 *   ② 每条问题都带**改写建议**，且指向真实工具与参数（`goal_contract` / `amend`）；
 *   ③ 写得干净的验收**一条问题都不报**（不许变成噪音，否则用户很快学会无视它）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

const EXEC = { agent: { session: { id: 's1' } } };

const toolOf = (defs, name) => defs.find((def) => def.name === name);

/** 造一套工具定义（每个用例一份干净账本，互不污染）。 */
function defsOf(ledger) {
  return buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
}

test('★ 声明期：复合 / 实现细节 / 不可证三种措辞都检得出来，且**声明照旧成功**', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const declare = toolOf(defsOf(ledger), 'goal_lifecycle');
  const declared = await declare.execute({
    action: 'declare',
    objective: '做 A',
    acceptance: [
      { title: '装插件能成功并且会提示生效范围', milestones: [{ id: 'm1', title: 'ACK_GATE_ENABLED=false' }] },
      { title: '改完之后体验更稳', milestones: [] },
      { title: '用户发话后不再注入【契约对账】提示', milestones: [] },
    ],
  }, EXEC);

  assert.equal(declared.ok, true, `★★ 预检**只提示不拦**：声明必须成功（实际：${declared.message}）`);
  assert.ok(declared.acceptancePreflight, '★ 返回里要有 acceptancePreflight');
  assert.equal(declared.acceptancePreflight.blocking, false, '★ 恒不阻塞');
  assert.equal(declared.acceptancePreflight.clean, false, '★ 有问题的验收不算 clean');

  const kinds = declared.acceptancePreflight.issues.map((one) => one.kind);
  assert.ok(kinds.includes('compound'), `★ 要检出「并且」（实际：${kinds.join('、')}）`);
  assert.ok(kinds.includes('implementation-detail'), `★ 要检出实现细节（实际：${kinds.join('、')}）`);
  assert.ok(kinds.includes('unprovable'), `★ 要检出不可证措辞（实际：${kinds.join('、')}）`);

  for (const issue of declared.acceptancePreflight.issues) {
    assert.ok(issue.where && issue.where.trim() !== '', '★ 每条问题都要说清「哪一条」');
    assert.ok(issue.suggestion && issue.suggestion.trim() !== '', '★ 每条问题都要给改写建议');
    assert.equal(issue.rewrite?.tool, 'goal_lifecycle', '★ 建议要指向真实工具（v5：改契约走 goal_lifecycle(action:"amend")）');
    assert.match(String(issue.rewrite?.params ?? ''), /amend/u, '★ 参数提示要写清走哪个动作');
  }

  // message 里也要说（模型只读得到 message 的那条路径同样要看见），并说清「不拦」
  assert.match(String(declared.message), /可证伪预检/u);
  assert.match(String(declared.message), /这次声明已经生效/u);

  // 账本里确实落了 declare（不是被拦下来的）
  const history = await ledger.history('s1');
  assert.ok(history.some((entry) => entry.kind === 'declare'), '★ 账本里必须有 declare 记录');
});

test('★ 声明期：写得干净的验收一条问题都不报（不许变成噪音）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const declare = toolOf(defsOf(ledger), 'goal_lifecycle');
  const declared = await declare.execute({
    action: 'declare',
    objective: '做 A',
    acceptance: ['用户发话后不再注入【契约对账】提示'],
  }, EXEC);

  assert.equal(declared.ok, true);
  assert.equal(declared.acceptancePreflight.clean, true);
  assert.deepEqual(declared.acceptancePreflight.issues, []);
  assert.deepEqual(declared.acceptancePreflight.suggestions, []);
  assert.doesNotMatch(String(declared.message), /可证伪预检/u, '★ 没问题就不出现这一段');
});

test('★ 修订期：同一把尺子 —— 检出问题、给改写建议，**修订照旧成功**', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = defsOf(ledger);
  const declare = toolOf(defs, 'goal_lifecycle');
  const amend = toolOf(defs, 'goal_lifecycle');
  await declare.execute({
    action: 'declare',
    objective: '做 A',
    acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿' }] }],
  }, EXEC);

  const amended = await amend.execute({
    action: 'amend',
    reason: '把验收改成更贴近真实交付的样子（三条一起验）',
    acceptance: [{ title: '装插件成功并且提示生效范围', milestones: [{ id: 'm1', title: '每条都带行号' }] }],
  }, EXEC);

  assert.equal(amended.ok, true, `★★ 修订必须成功（实际：${amended.message}）`);
  assert.equal(amended.acceptancePreflight.blocking, false);
  const kinds = amended.acceptancePreflight.issues.map((one) => one.kind);
  assert.ok(kinds.includes('compound'), '★ 修订期也要检出复合');
  assert.ok(kinds.includes('implementation-detail'), '★ 修订期也要检出实现细节');
  assert.match(String(amended.message), /这次修订已经生效/u);

  const history = await ledger.history('s1');
  assert.ok(history.some((entry) => entry.kind === 'amend'), '★ 账本里必须有 amend 记录');
});

test('★ 输出 schema：acceptancePreflight 必须声明（漏声明 = 整个工具在运行时报废）', () => {
  const defs = defsOf(createLedger(memoryLedgerPort()));
  // ★★★ v5（0.5.0）/ P3-1：老 goal_contract 已下线 ⇒ 只查**现在真正对外**的那个工具。
  for (const name of ['goal_lifecycle']) {
    const tool = toolOf(defs, name);
    assert.equal(
      tool?.output?.schema?.properties?.acceptancePreflight?.type,
      'object',
      `★ ${name} 必须声明 acceptancePreflight`,
    );
  }
});

test('★ 预检不会替模型改契约：账本里的 acceptance 与传进来的一字不差', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const declare = toolOf(defsOf(ledger), 'goal_lifecycle');
  const acceptance = [{ title: '装插件能成功并且会提示生效范围', milestones: [] }];
  await declare.execute({ action: 'declare', objective: '做 A', acceptance }, EXEC);
  const history = await ledger.history('s1');
  const declared = history.find((entry) => entry.kind === 'declare');
  const titles = (declared?.to?.acceptance ?? []).map((one) => one.title);
  assert.deepEqual(titles, ['装插件能成功并且会提示生效范围'], '★ 原样落账（预检只提示，不改内容）');
});
