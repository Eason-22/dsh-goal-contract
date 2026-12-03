/**
 * ★ t31：goal_route 的第六个动作 `replace`（**整段替换**目标文字）。
 *
 * 与 append 的区别只有一个字，但差一个字就是差一整个语义：
 *   append = 目标末尾**追加**一段（原有目标一个字都不改）；
 *   replace = 用 replaceText **整段替换**目标（原有目标不再在目标里，
 *             但它原样留在账本这一条 amend 的 `from` 里，随时可用 goal_query 查回）。
 *
 * ⚠ 本文件**不写命名辅助函数**（图谱闸按「新增函数」授权，测试里的辅助函数
 *   也会被算成未授权的 fn_added）——一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

test('★★ t31 goal_route replace：有契约 + 有待处理路由 → 整段替换，目标就是 replaceText（不是拼接），修订号 +1', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    ledger,
    routeState: {
      pending: () => ({
        quote: '跑通测试',
        hint: '那条又坏了',
        near: '跑通测试',
        conf: 0.9,
        userText: '跑通测试',
      }),
      settled: () => null,
      resolve: () => {},
    },
  });
  const tool = defs.find((one) => one.name === 'goal_contract');
  assert.ok(tool, '★ 必须有 goal_route');
  const exec = { agent: { session: { id: 's-t31' } } };
  await ledger.append({
    goalId: 's-t31',
    revision: 1,
    at: Date.now(),
    kind: 'declare',
    to: { objective: '旧目标全文', allow: [], deny: [], acceptance: ['跑通测试'] },
  });
  // ★ task-20：replace 现在要求「旧验收已结案」才放行 —— 这份契约的旧验收已勾完（下面这条 accept）。
  await ledger.append({
    goalId: 's-t31',
    revision: 1,
    at: Date.now(),
    kind: 'accept',
    by: 'model',
    accept: { index: 0, checked: true, text: '跑通测试', evidence: 'node --test', exitCode: 0 },
  });

  const replaced = await tool.execute(
    { action: 'replace', replaceText: '新目标全文', reason: '用户要换目标' },
    exec,
  );

  assert.equal(replaced?.ok, true, '★ replace 必须成功');
  assert.equal(replaced?.action, 'replace', '★ 返回里要认得出是 replace');
  assert.equal(replaced?.revision, 2, '★ 修订号 +1（声明是 1，整段替换后是 2）');
  const contract = await ledger.read('s-t31');
  assert.equal(contract?.objective, '新目标全文', '★★ 整段替换：目标就是 replaceText');
  assert.ok(
    !String(contract?.objective ?? '').includes('旧目标全文'),
    '★★ 旧目标一个字都不该留在目标里（这是替换，不是追加）',
  );
  assert.match(String(replaced?.message ?? ''), /整段替换/u, '★ message 要说清是整段替换');
  assert.match(String(replaced?.message ?? ''), /goal_query/u, '★ message 要说旧目标没丢、可用 goal_query 查回');
});

test('★★ t31 goal_route replace：replaceText 为空 → 当场拒，账本一条 amend 都不许多', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    ledger,
    routeState: {
      pending: () => ({
        quote: '跑通测试',
        hint: '那条又坏了',
        near: '跑通测试',
        conf: 0.9,
        userText: '跑通测试',
      }),
      settled: () => null,
      resolve: () => {},
    },
  });
  const tool = defs.find((one) => one.name === 'goal_contract');
  const exec = { agent: { session: { id: 's-t32' } } };
  await ledger.append({
    goalId: 's-t32',
    revision: 1,
    at: Date.now(),
    kind: 'declare',
    to: { objective: '旧目标全文', allow: [], deny: [], acceptance: ['跑通测试'] },
  });
  const before = await ledger.history('s-t32');

  const missing = await tool.execute({ action: 'replace' }, exec);

  assert.notEqual(missing?.ok, true, '★ 缺 replaceText → 必须拒（不然就是清空目标）');
  assert.match(String(missing?.message ?? ''), /replaceText/u, '★ 要说清缺什么');
  const after = await ledger.history('s-t32');
  assert.equal(after.length, before.length, '★ 被拒的调用不许写账本');
  assert.equal(
    after.filter((one) => one?.kind === 'amend').length,
    0,
    '★ 被拒的调用不许写 amend',
  );
});

test('★★ t31 goal_route replace：这个会话还没有目标契约 → 当场拒，账本一个字都不写', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    ledger,
    routeState: {
      pending: () => ({
        quote: '跑通测试',
        hint: '那条又坏了',
        near: '跑通测试',
        conf: 0.9,
        userText: '跑通测试',
      }),
      settled: () => null,
      resolve: () => {},
    },
  });
  const tool = defs.find((one) => one.name === 'goal_contract');
  const exec = { agent: { session: { id: 's-t33' } } };

  const rejected = await tool.execute({ action: 'replace', replaceText: '新目标全文' }, exec);

  assert.notEqual(rejected?.ok, true, '★ 没有契约 → 必须拒');
  assert.match(String(rejected?.message ?? ''), /目标契约/u, '★ 要说清要先声明契约');
  assert.equal((await ledger.history('s-t33')).length, 0, '★ 被拒的调用不许写账本');
});

test('★★ t31 goal_route replace：旧目标没丢 —— 账本那条 amend 的 from 仍是旧目标全文', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    ledger,
    routeState: {
      pending: () => ({
        quote: '跑通测试',
        hint: '那条又坏了',
        near: '跑通测试',
        conf: 0.9,
        userText: '跑通测试',
      }),
      settled: () => null,
      resolve: () => {},
    },
  });
  const tool = defs.find((one) => one.name === 'goal_contract');
  const exec = { agent: { session: { id: 's-t34' } } };
  await ledger.append({
    goalId: 's-t34',
    revision: 1,
    at: Date.now(),
    kind: 'declare',
    to: { objective: '旧目标全文', allow: [], deny: [], acceptance: ['跑通测试'] },
  });
  // ★ task-20：replace 现在要求「旧验收已结案」才放行 —— 这份契约的旧验收已勾完（下面这条 accept）。
  await ledger.append({
    goalId: 's-t34',
    revision: 1,
    at: Date.now(),
    kind: 'accept',
    by: 'model',
    accept: { index: 0, checked: true, text: '跑通测试', evidence: 'node --test', exitCode: 0 },
  });

  await tool.execute({ action: 'replace', replaceText: '新目标全文' }, exec);

  const history = await ledger.history('s-t34');
  const amend = history.find((one) => one?.kind === 'amend');
  assert.ok(amend, '★ 账本里必须有那条 amend');
  assert.equal(amend?.from?.objective, '旧目标全文', '★★ from 里留着旧目标全文（可查回）');
  assert.equal(amend?.to?.objective, '新目标全文', '★ to 里是新目标');
});

test('★★ t31 goal_route replace：tool schema 里要有 replace / replaceText（模型才知道能这么调）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({ ledger });
  const tool = defs.find((one) => one.name === 'goal_contract');
  const actions = tool?.parameters?.properties?.action?.enum ?? [];
  assert.ok(actions.includes('replace'), '★ action 的 enum 必须含 replace');
  assert.ok(
    tool?.parameters?.properties?.replaceText,
    '★ 参数表里必须有 replaceText（不然模型没法传替换后的整段文字）',
  );
});
