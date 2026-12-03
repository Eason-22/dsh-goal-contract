/**
 * ★ task-6：写侧看得见 **noted** 的队列条目（队列状态结算不再只认 open）。
 *
 * ★ 要钉住的行为：一条想法被 `append` 并进目标之后，状态变成 `noted`
 *   （已并入目标、不再是待办）。它**不该再出现在队列里**（task-5 的口径），
 *   但**写侧必须还能看见它** —— 不然「skip 之后把这条标成 dropped」这件事
 *   根本写不回账本（账本不说假话 vs 改动写不回去，二选一）。
 *   ⇒ 两个读口分工明确：
 *      读侧（面板 / accept）：`reduceQueueEntries` —— 只展示 open；
 *      写侧（settleQueueStatus）：`reduceAllQueueEntries` —— 全部状态都看得见。
 *
 * ★ 钉住的方式是**真跑工具入口**（goal_route），不是读源码断言字样：
 *   账本条目按真实形状造，归约后看最后一条说了算的状态。
 *
 * ★ 用例 3（noted → done）为什么走「写路径」而不是工具入口：
 *   今天生产代码里**没有任何地方会产生 done**（ROUTE_QUEUE_STATUS 只有
 *   append→noted / skip→dropped / queue→open；`updateQueueEntry` 全仓只有
 *   tools.js:4013 一处调用），所以工具入口**到不了** done 这一档。
 *   要钉住它，只能钉 settleQueueStatus 用的那**三个生产调用**本身：
 *   `reduceAllQueueEntries`（tools.js:4002）→ `updateQueueEntry`（:4013）
 *   → `ledger.append`（:4016-4025）。这不是重写一遍生产逻辑，
 *   就是把写路径原样搬过来跑。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
// ★ 用命名空间导入（不是具名导入）：改前 `reduceAllQueueEntries` 这个导出还不存在，
//   具名导入会让整个文件在加载时就报错（三个用例一起红，看不出谁红谁绿）；
//   命名空间导入下只有真正用到它的用例红 —— 红的粒度才看得清。
import * as queue from '../src/queue.js';

test('★★ open 的队列条目能被 skip 改成 dropped（回归护栏：改前也绿、改后也绿）', async () => {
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
  const exec = { agent: { session: { id: 's-q1' } } };

  const queued = await tool.execute({ action: 'queue', reason: '先记着' }, exec);
  assert.equal(queued?.ok, true, '★ queue 必须成功（这句话进队列）');

  const skipped = await tool.execute({ action: 'skip', reason: '这次不需要' }, exec);
  assert.equal(skipped?.ok, true, '★ skip 必须成功（带理由）');

  const id = queue.makeQueueId('跑通测试');
  const history = await ledger.history('s-q1', 500);
  const entries = history.filter(
    (one) => one?.kind === 'queue' && String(one?.queue?.id ?? '') === id,
  );
  assert.equal(entries.length, 2, '★ 这条该有两条队列记录（open 一条 + dropped 一条）');
  assert.equal(
    entries.at(-1)?.queue?.status,
    'dropped',
    '★★ 最后一条说了算：skip 之后这条必须是 dropped',
  );
});

test('★★ noted 的队列条目能被 skip 改成 dropped（本单的真钉子：改前必红、改后必绿）', async () => {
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
  const exec = { agent: { session: { id: 's-q2' } } };
  await ledger.append({
    goalId: 's-q2',
    revision: 1,
    at: Date.now(),
    kind: 'declare',
    to: { objective: '旧目标全文', allow: [], deny: [], acceptance: ['跑通测试'] },
  });

  await tool.execute({ action: 'queue', reason: '先记着' }, exec);
  const appended = await tool.execute(
    { action: 'append', appendText: '并入目标的一段', reason: '用户要并进去' },
    exec,
  );
  assert.equal(appended?.ok, true, '★ append 必须成功');

  const id = queue.makeQueueId('跑通测试');
  const afterAppend = (await ledger.history('s-q2', 500)).filter(
    (one) => one?.kind === 'queue' && String(one?.queue?.id ?? '') === id,
  );
  assert.equal(
    afterAppend.at(-1)?.queue?.status,
    'noted',
    '★ append 之后这条应该是 noted（已并入目标）',
  );

  const skipped = await tool.execute({ action: 'skip', reason: '这次不需要' }, exec);
  assert.equal(skipped?.ok, true, '★ skip 必须成功（带理由）');

  const afterSkip = (await ledger.history('s-q2', 500)).filter(
    (one) => one?.kind === 'queue' && String(one?.queue?.id ?? '') === id,
  );
  assert.equal(
    afterSkip.at(-1)?.queue?.status,
    'dropped',
    '★★ noted 的条目也必须能被 skip 改成 dropped：写侧要看得见 noted（改前它被过滤掉了，改动根本写不回账本）',
  );
});

test('★★ noted 的队列条目能被改成 done（写路径：settleQueueStatus 用的那三个生产调用）', async () => {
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
  const exec = { agent: { session: { id: 's-q3' } } };
  await ledger.append({
    goalId: 's-q3',
    revision: 1,
    at: Date.now(),
    kind: 'declare',
    to: { objective: '旧目标全文', allow: [], deny: [], acceptance: ['跑通测试'] },
  });

  await tool.execute({ action: 'queue', reason: '先记着' }, exec);
  const appended = await tool.execute(
    { action: 'append', appendText: '并入目标的一段', reason: '用户要并进去' },
    exec,
  );
  assert.equal(appended?.ok, true, '★ append 必须成功');

  const id = queue.makeQueueId('跑通测试');
  const history = await ledger.history('s-q3', 500);

  // ★ 写路径第 1 步（tools.js:4002）：归约出**全部**队列条目（不按状态过滤）。
  assert.equal(
    typeof queue.reduceAllQueueEntries,
    'function',
    '★ queue.js 必须导出 reduceAllQueueEntries：写侧要看得见 noted / done / dropped 的条目',
  );
  const entries = queue.reduceAllQueueEntries(history);
  const target = entries.find((one) => String(one?.id ?? '') === id);
  assert.ok(target, '★★ 写侧必须看得见这条 noted 的条目（改前它被 reduceQueueEntries 过滤掉了）');
  assert.equal(target.status, 'noted', '★ 它现在的状态是 noted');

  // ★ 写路径第 2 步（tools.js:4013）：改状态。
  const updated = queue.updateQueueEntry(entries, target.id, { status: 'done' });
  const payload = updated.find((one) => String(one?.id ?? '') === id);
  assert.equal(payload?.status, 'done', '★ 改成 done 之后条目状态必须是 done');

  // ★ 写路径第 3 步（tools.js:4016-4025）：落账。
  await ledger.append({
    goalId: 's-q3',
    revision: await ledger.currentRevision('s-q3'),
    at: Date.now(),
    kind: 'queue',
    queue: payload,
    reason: '目标路由 done：队列条目状态改为 done',
    by: 'model',
  });

  const last = (await ledger.history('s-q3', 500))
    .filter((one) => one?.kind === 'queue' && String(one?.queue?.id ?? '') === id)
    .at(-1);
  assert.equal(
    last?.queue?.status,
    'done',
    '★★ noted 的条目必须能被改成 done 并落进账本（最后一条说了算）',
  );
  assert.equal(
    queue.reduceQueueEntries(await ledger.history('s-q3', 500)).length,
    0,
    '★ 读侧仍然只展示 open 的条目（done 不该回到队列里）—— 两个读口的分工不能糊',
  );
});
