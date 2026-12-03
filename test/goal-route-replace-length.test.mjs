/**
 * ★ t32：goal_route 的 `replace` 动作有**字数上限**（100 字，按码点算）。
 *
 * 为什么要有这道闸：目标是**一句话**。写太长它就不是目标，是需求清单 ——
 * 细节该进里程碑（一条一个动作），不该塞进目标里 —— 所以 replace 在落盘前
 * 就把超限的文本当场拒掉，**账本一笔都不写**（不许出现「目标没换掉、账本里
 * 却留下一条路由留痕」的半截状态）。
 *
 * ★ 三条口径（这三条是本文件存在的全部理由）：
 *   ① 100 字（正好）→ **放行** —— 边界是「最多 100 字」，不是「少于 100 字」。
 *   ② 101 字 → **拒**，且账本里一条 amend 都不许多（校验必须在落盘之前）。
 *   ③ 字数按**码点**算，不是 UTF-16 码元 —— 一个 emoji 占 2 个码元但只算 1 个字；
 *      用 `.length` 会把 100 个 emoji 误判成 200 字。
 *   ④ append **不受限** —— 这道闸只管 replace，append 传 300 字照样成功。
 *
 * ⚠ 本文件**不写命名辅助函数**（图谱闸按「新增函数」授权，测试里的辅助函数
 *   也会被算成未授权的 fn_added）—— 一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

test('★★ t32 goal_route replace：正好 100 个汉字 → 放行，目标就等于它', async () => {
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
  const exec = { agent: { session: { id: 's-len-1' } } };
  await ledger.append({
    goalId: 's-len-1',
    revision: 1,
    at: Date.now(),
    kind: 'declare',
    to: { objective: '旧目标全文', allow: [], deny: [], acceptance: ['跑通测试'] },
  });
  // ★ task-20：replace 现在要求「旧验收已结案」才放行 —— 这份契约的旧验收已勾完（下面这条 accept）。
  await ledger.append({
    goalId: 's-len-1',
    revision: 1,
    at: Date.now(),
    kind: 'accept',
    by: 'model',
    accept: { index: 0, checked: true, text: '跑通测试', evidence: 'node --test', exitCode: 0 },
  });

  // 正好 100 个汉字（码点 = 100，UTF-16 码元也是 100）。
  const exactly100 = '字'.repeat(100);
  assert.equal(Array.from(exactly100).length, 100, '★ 前提：正好 100 个字');

  const replaced = await tool.execute(
    { action: 'replace', replaceText: exactly100, reason: '用户要换目标' },
    exec,
  );

  assert.equal(replaced?.ok, true, '★★ 正好 100 字必须放行（上限是「最多 100 字」）');
  const contract = await ledger.read('s-len-1');
  assert.equal(contract?.objective, exactly100, '★★ 目标就等于那 100 个字');
});

test('★★ t32 goal_route replace：101 个汉字 → 当场拒，账本一条 amend 都不许多', async () => {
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
  const exec = { agent: { session: { id: 's-len-2' } } };
  await ledger.append({
    goalId: 's-len-2',
    revision: 1,
    at: Date.now(),
    kind: 'declare',
    to: { objective: '旧目标全文', allow: [], deny: [], acceptance: ['跑通测试'] },
  });
  const before = await ledger.history('s-len-2');

  const tooLong = '字'.repeat(101);
  const rejected = await tool.execute(
    { action: 'replace', replaceText: tooLong, reason: '用户要换目标' },
    exec,
  );

  assert.notEqual(rejected?.ok, true, '★★ 101 字必须被拒');
  assert.match(String(rejected?.message ?? ''), /100/u, '★ message 要说清上限是多少');
  assert.match(String(rejected?.message ?? ''), /101/u, '★ message 要说清这次写了多少字');
  assert.match(String(rejected?.message ?? ''), /里程碑/u, '★ message 要告诉模型下一步怎么改');
  const after = await ledger.history('s-len-2');
  assert.equal(after.length, before.length, '★★ 被拒的调用不许写账本（校验在落盘之前）');
  assert.equal(
    after.filter((one) => one?.kind === 'amend').length,
    0,
    '★★ 被拒的调用不许写 amend',
  );
  const contract = await ledger.read('s-len-2');
  assert.equal(contract?.objective, '旧目标全文', '★★ 目标必须还是原来那段（没被换掉）');
});

test('★★ t32 goal_route replace：100 个 emoji（各占 2 个 UTF-16 码元）→ 放行（按码点算，不是按 .length）', async () => {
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
  const exec = { agent: { session: { id: 's-len-3' } } };
  await ledger.append({
    goalId: 's-len-3',
    revision: 1,
    at: Date.now(),
    kind: 'declare',
    to: { objective: '旧目标全文', allow: [], deny: [], acceptance: ['跑通测试'] },
  });
  // ★ task-20：replace 现在要求「旧验收已结案」才放行 —— 这份契约的旧验收已勾完（下面这条 accept）。
  await ledger.append({
    goalId: 's-len-3',
    revision: 1,
    at: Date.now(),
    kind: 'accept',
    by: 'model',
    accept: { index: 0, checked: true, text: '跑通测试', evidence: 'node --test', exitCode: 0 },
  });

  const emoji100 = '😀'.repeat(100);
  assert.equal(emoji100.length, 200, '★ 前提：100 个 emoji 的 .length 是 200（2 个码元/个）');
  assert.equal(Array.from(emoji100).length, 100, '★ 前提：100 个 emoji 的码点数是 100');

  const replaced = await tool.execute(
    { action: 'replace', replaceText: emoji100, reason: '用户要换目标' },
    exec,
  );

  assert.equal(replaced?.ok, true, '★★ 100 个 emoji 必须放行（一个 emoji 只算 1 个字）');
  const contract = await ledger.read('s-len-3');
  assert.equal(contract?.objective, emoji100, '★★ 目标就等于那 100 个 emoji');
});

test('★★ t32 goal_route append：传 300 字 → 仍然成功（这道闸只管 replace，不管 append）', async () => {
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
  const exec = { agent: { session: { id: 's-len-4' } } };
  await ledger.append({
    goalId: 's-len-4',
    revision: 1,
    at: Date.now(),
    kind: 'declare',
    to: { objective: '旧目标全文', allow: [], deny: [], acceptance: ['跑通测试'] },
  });

  const long300 = '追'.repeat(300);
  const appended = await tool.execute(
    { action: 'append', appendText: long300, reason: '用户要补一段' },
    exec,
  );

  assert.equal(appended?.ok, true, '★★ append 传 300 字必须照样成功（没被顺手限了）');
  const contract = await ledger.read('s-len-4');
  assert.ok(
    String(contract?.objective ?? '').includes(long300),
    '★★ 那 300 字必须原样进了目标',
  );
  assert.ok(
    String(contract?.objective ?? '').includes('旧目标全文'),
    '★★ append 只追加：原有目标一个字都没改',
  );
});
