/**
 * ★ task-18：`settleQueueStatus` 的三个新行为 + 一个老行为（正常销账）。
 *
 * ★ `settleQueueStatus` 在 `src/tools.js` 的工厂函数内部（不是导出），
 *   唯一的调用点是 `goal_route` 的执行体（tools.js:5403）：
 *     settleQueueStatus(goalId, action, [quote, userText], at, revision,
 *                       action === 'replace' ? 'append' : action)
 *   ⇒ 所以本文件**走真工具入口**（goal_route），不伪造内部调用：
 *     - `texts` 就是 `[quote, userText]`，由 routeState.pending 提供 → 本文件控制它；
 *     - `replace` 查状态用的动作被映射成 `append` → 队列状态是 `noted`。
 *   这条路比「照抄一遍内部逻辑」更真：它同时验证了**路由动作与队列状态的联动**。
 *
 * ★ 账本用 `createLedger(memoryLedgerPort())`：**不连真账本、不起 DSH、不碰磁盘**。
 *
 * ★ 本文件**不写命名辅助函数**（与 test/goal-route-replace.test.mjs 同口径：
 *   图谱闸把测试里的辅助函数也算成「新增函数」，一律用内联表达式与常量）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { makeQueueId, reduceQueueEntries } from '../src/queue.js';

test('★★ ① 正常销账：按 id 匹配得上 → replace 走 append 语义 → 条目变 noted，且不再出现在当前队列里', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    ledger,
    routeState: {
      // ★ texts = [quote, userText] —— 与队列里那条「甲」逐字相同 → id 匹配得上。
      pending: () => ({ quote: '甲', hint: '甲', near: '', conf: 0.9, userText: '甲' }),
      settled: () => null,
      resolve: () => {},
    },
  });
  const tool = defs.find((one) => one.name === 'goal_contract');
  assert.ok(tool, '★ 必须有 goal_route');
  const exec = { agent: { session: { id: 's-qf-1' } } };

  // replace 要有目标才能换：先声明一份契约。
  await ledger.append({
    goalId: 's-qf-1',
    revision: 1,
    at: Date.now(),
    kind: 'declare',
    to: { objective: '旧目标全文', allow: [], deny: [], acceptance: ['甲'] },
  });
  // ★ task-20：replace 现在要求「旧验收已结案」才放行 —— 这份契约的旧验收已勾完（下面这条 accept）。
  await ledger.append({
    goalId: 's-qf-1',
    revision: 1,
    at: Date.now(),
    kind: 'accept',
    by: 'model',
    accept: { index: 0, checked: true, text: '甲', evidence: 'node --test', exitCode: 0 },
  });
  // 队列里放一条 open 的「甲」。
  await ledger.append({
    goalId: 's-qf-1',
    revision: 1,
    at: Date.now(),
    kind: 'queue',
    queue: { id: makeQueueId('甲'), text: '甲', status: 'open', at: Date.now() },
    reason: '测试用的队列条目',
    by: 'model',
  });

  const replaced = await tool.execute(
    { action: 'replace', replaceText: '新目标全文', reason: '用户要换目标' },
    exec,
  );
  assert.equal(replaced?.ok, true, '★ replace 必须成功');

  const history = await ledger.history('s-qf-1', 500);
  const entries = history.filter(
    (one) => one?.kind === 'queue' && String(one?.queue?.id ?? '') === makeQueueId('甲'),
  );
  assert.equal(entries.length, 2, '★ 这条该有两条队列记录（open 一条 + 改状态一条）');
  assert.equal(
    entries.at(-1)?.queue?.status,
    'noted',
    '★★ replace 查状态用的动作是 append → 队列状态必须是 noted（已并入目标）',
  );
  assert.match(
    String(entries.at(-1)?.reason ?? ''),
    /noted/u,
    '★★ 账本 reason 要说清状态改成了 noted',
  );
  assert.ok(
    !String(entries.at(-1)?.reason ?? '').includes('兜底结算'),
    '★ 按 id 匹配上了就不该走兜底（reason 里不许出现「兜底结算」）',
  );
  assert.equal(
    reduceQueueEntries(history).filter(
      (one) => String(one?.id ?? '') === makeQueueId('甲'),
    ).length,
    0,
    '★★ noted 的条目不该再出现在当前队列里（它已经并进目标了）',
  );
});

test('★★ ② texts 全空 → 不动作：没引文的路由不许销掉队列里别人的待办（上一轮修掉的真缺陷）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    ledger,
    routeState: {
      // ★ quote 与 userText 都空 → texts 归一后为空 → 早退（不许去动队列）。
      pending: () => ({ quote: '', hint: '', near: '', conf: 0, userText: '' }),
      settled: () => null,
      resolve: () => {},
    },
  });
  const tool = defs.find((one) => one.name === 'goal_contract');
  assert.ok(tool, '★ 必须有 goal_route');
  const exec = { agent: { session: { id: 's-qf-2' } } };

  await ledger.append({
    goalId: 's-qf-2',
    revision: 1,
    at: Date.now(),
    kind: 'queue',
    queue: { id: makeQueueId('甲'), text: '甲', status: 'open', at: Date.now() },
    reason: '测试用的队列条目',
    by: 'model',
  });
  const before = await ledger.history('s-qf-2', 500);
  const beforeQueue = before.filter((one) => one?.kind === 'queue');
  assert.equal(beforeQueue.length, 1, '★ 造历史时队列里就该有一条 open 条目');

  const skipped = await tool.execute({ action: 'skip', reason: '这次不需要' }, exec);
  assert.equal(skipped?.ok, true, '★ skip 必须成功（带理由）');

  const after = await ledger.history('s-qf-2', 500);
  const afterQueue = after.filter((one) => one?.kind === 'queue');
  // ★ 口径：**账本里队列条目的个数不变**（一条都不许多）。
  //   （账本总条目数会 +1：多出来的是这条路由自己的留痕 kind:'route'，
  //     那是「为什么跳过」的可审计记录，与队列条目无关。）
  assert.equal(
    afterQueue.length,
    beforeQueue.length,
    '★★ texts 全空 → 不许新增任何 kind:queue 条目（不许销别人的待办）',
  );
  assert.equal(after.length, before.length + 1, '★ 账本总条目只多了一条（路由留痕）');
  assert.equal(after.at(-1)?.kind, 'route', '★ 多出来的那一条是路由留痕，不是队列条目');
  assert.equal(
    afterQueue.at(-1)?.queue?.status,
    'open',
    '★★ 那条待办必须还是 open（没引文的路由不许销账）',
  );
  assert.equal(
    reduceQueueEntries(after).filter(
      (one) => String(one?.id ?? '') === makeQueueId('甲'),
    ).length,
    1,
    '★★ 它还在当前队列里（还是一个待办）',
  );
});

test('★★ ③ 按 id 匹配不上、但队列里还有 open → 按相似度兜底结算（dropped）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    ledger,
    routeState: {
      // ★ 引用与队列里那条**只差一个字** → 按 id 找不到 → 走兜底（相似度 0.923，够阈值）。
      //   （task-4：兜底也必须过阈值 —— 这里够阈值，所以照样结算。）
      pending: () => ({
        quote: '把结算流程的提示文案改短一些',
        hint: '把结算流程的提示文案改短一些',
        near: '',
        conf: 0.9,
        userText: '把结算流程的提示文案改短一些',
      }),
      settled: () => null,
      resolve: () => {},
    },
  });
  const tool = defs.find((one) => one.name === 'goal_contract');
  assert.ok(tool, '★ 必须有 goal_route');
  const exec = { agent: { session: { id: 's-qf-3' } } };

  await ledger.append({
    goalId: 's-qf-3',
    revision: 1,
    at: Date.now(),
    kind: 'queue',
    queue: {
      id: makeQueueId('把结算流程的提示文案改短一点'),
      text: '把结算流程的提示文案改短一点',
      status: 'open',
      at: Date.now(),
    },
    reason: '测试用的队列条目',
    by: 'model',
  });

  const skipped = await tool.execute({ action: 'skip', reason: '这次不需要' }, exec);
  assert.equal(skipped?.ok, true, '★ skip 必须成功（带理由）');

  const history = await ledger.history('s-qf-3', 500);
  const entries = history.filter(
    (one) => one?.kind === 'queue'
      && String(one?.queue?.id ?? '') === makeQueueId('把结算流程的提示文案改短一点'),
  );
  assert.equal(entries.length, 2, '★ 兜底也要写一条新状态（append-only：同 id 再写一条）');
  assert.equal(
    entries.at(-1)?.queue?.status,
    'dropped',
    '★★ 兜底命中那一条 → 状态必须变成 dropped（skip 的语义）',
  );
  assert.match(
    String(entries.at(-1)?.reason ?? ''),
    /兜底结算/u,
    '★★ 新那条记录的 reason 必须含「兜底结算」（账本要看得见它是兜底命中的）',
  );
  assert.equal(
    reduceQueueEntries(history).filter(
      (one) => String(one?.id ?? '') === makeQueueId('把结算流程的提示文案改短一点'),
    ).length,
    0,
    '★★ dropped 的条目不再出现在当前队列里',
  );
});

test('★★ ④ 一条 open 都没有 → 失败留痕：账本里必须留下一条 kind:queue 的失败记录', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    ledger,
    routeState: {
      pending: () => ({ quote: '某句话', hint: '某句话', near: '', conf: 0.9, userText: '某句话' }),
      settled: () => null,
      resolve: () => {},
    },
  });
  const tool = defs.find((one) => one.name === 'goal_contract');
  assert.ok(tool, '★ 必须有 goal_route');
  const exec = { agent: { session: { id: 's-qf-4' } } };

  // 历史里只有一条**非 open** 的队列条目（早就是 dropped 了）→ 一条 open 都没有。
  await ledger.append({
    goalId: 's-qf-4',
    revision: 1,
    at: Date.now(),
    kind: 'queue',
    queue: { id: makeQueueId('乙'), text: '乙', status: 'dropped', at: Date.now() },
    reason: '测试用的队列条目（早就 dropped 了）',
    by: 'model',
  });

  const skipped = await tool.execute({ action: 'skip', reason: '这次不需要' }, exec);
  assert.equal(skipped?.ok, true, '★ 结算失败不许让整个路由失败（skip 仍然要成功）');

  const history = await ledger.history('s-qf-4', 500);
  const queueEntries = history.filter((one) => one?.kind === 'queue');
  const failed = queueEntries.filter(
    (one) => String(one?.reason ?? '').includes('兜底也失败'),
  );
  assert.equal(
    failed.length,
    1,
    '★★ 一条 open 都没有时，账本必须新增一条 kind:queue 的失败记录（不许静默）',
  );
  assert.match(
    String(failed[0]?.reason ?? ''),
    /兜底也失败/u,
    '★★ 那条失败记录的 reason 必须含「兜底也失败」',
  );
  assert.equal(
    queueEntries.filter((one) => String(one?.queue?.status ?? '') === 'dropped').length,
    2,
    '★ 失败留痕是在最近那条（已 dropped 的「乙」）旁边再写一条，状态不被改动',
  );
});
