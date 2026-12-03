/**
 * ★ task-18：goal_route 的 reopen / add —— **DSH 原生目标重同步**的账本留痕。
 *
 * 真机症状（这次改动要治的那一个）：以前 reopen / add 只回退了**看板**的 phase，
 * 原生目标还停在 phase=complete —— 看板显示「进行中（11/12）」，原生目标横幅却还是
 * 「✓ 已完成」，而且原生侧的自动续轮**已经停了**，目标从此再也不会自己往下走（两边彻底分叉）。
 * 现在 reopen / add 都会调一次原生重同步，并把「这次重同步到底发生了什么」写进账本
 * （kind='native-resync'）：**成功与降级都记一条**（失败必须写，不许装作成功）。
 *
 * 本文件钉三条（各一条用例）：
 *   ① reopen 与 add **各**留一条 native-resync（reason 能区分是哪一个动作）；
 *   ② 降级必须**如实写**：from === to === 'complete'、reason 里带 degraded，
 *      不许写成「complete → active」这种假成功（假的成功比明说的降级更糟）；
 *   ③ 留痕失败**不许**拖垮这次路由（goal_route 仍 ok:true，只 warn 一条）。
 *
 * ★ 脚手架照抄现有用例（test/goal-route-replace.test.mjs / test/native-sync-agentid.test.mjs）：
 *   buildGoalToolDefinitions({ ledger, routeState, nativeSync }) + memoryLedgerPort()，
 *   工具用 `tool.execute(args, exec)` 调用，exec = { agent: { session: { id } } }。
 *   nativeSync 两个口：
 *     · readState({ objective, exec }) → { phase }  —— 原生目标**当前**的 phase（同步前读一次）；
 *     · sync({ objective, exec, agentId }) → { status, reason, view } —— 同步结果；
 *       status ∈ created / edited / edited-resumed / degraded / skipped。
 *
 * ⚠ 本文件**不写命名辅助函数**（仓库约定：图谱闸按「新增函数」授权，
 *   测试里的命名辅助函数也会被算成未授权的 fn_added）——一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

test('★ task-18 用例①：goal_route 的 reopen 与 add **各**留一条 native-resync，reason 能分清是哪一个动作', async () => {
  // ── reopen 那一路 ───────────────────────────────────────────────────────────
  const ledgerReopen = createLedger(memoryLedgerPort());
  const defsReopen = buildGoalToolDefinitions({
    ledger: ledgerReopen,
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
      drop: () => {},
    },
    nativeSync: {
      // 原生目标此刻停在 complete —— 这正是「看板与原生分叉」的真机形态。
      readState: async () => ({ phase: 'complete' }),
      sync: async () => ({ status: 'created', view: { phase: 'active' } }),
    },
  });
  const toolReopen = defsReopen.find((one) => one.name === 'goal_contract');
  assert.ok(toolReopen, '★ 必须真的注册上 goal_route');
  const execReopen = { agent: { session: { id: 's-t18-reopen' } } };
  await ledgerReopen.append({
    goalId: 's-t18-reopen',
    revision: 1,
    at: Date.now(),
    kind: 'declare',
    to: { objective: '原始目标', allow: [], deny: [], acceptance: ['跑通测试'] },
  });
  // 「那条已经做完了」—— 不然 reopen 会被当场拒（没做完的不许重开）。
  await ledgerReopen.append({
    goalId: 's-t18-reopen',
    revision: 1,
    at: Date.now(),
    kind: 'accept',
    by: 'model',
    accept: { index: 0, checked: true, text: '跑通测试', evidence: 'node --test', exitCode: 0 },
  });

  const reopened = await toolReopen.execute(
    { action: 'reopen', reopenText: '第 1 条', reason: '旧功能又坏了' },
    execReopen,
  );
  assert.equal(reopened?.ok, true, `★ reopen 必须成功：${String(reopened?.message ?? '')}`);

  const resyncReopen = (await ledgerReopen.history('s-t18-reopen'))
    .filter((one) => one?.kind === 'native-resync');
  assert.equal(resyncReopen.length, 1, '★ reopen 这一次必须**恰好**留一条 native-resync');
  assert.match(
    String(resyncReopen[0]?.reason ?? ''),
    /goal_contract reopen/u,
    '★ reopen 那条的 reason 要说清是 reopen',
  );
  assert.ok(
    !/goal_contract add/u.test(String(resyncReopen[0]?.reason ?? '')),
    '★ reopen 那条不许混进 add 的口径（两条要能分清）',
  );

  // ── add 那一路 ─────────────────────────────────────────────────────────────
  const ledgerAdd = createLedger(memoryLedgerPort());
  const defsAdd = buildGoalToolDefinitions({
    ledger: ledgerAdd,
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
      drop: () => {},
    },
    nativeSync: {
      readState: async () => ({ phase: 'complete' }),
      sync: async () => ({ status: 'created', view: { phase: 'active' } }),
    },
  });
  const toolAdd = defsAdd.find((one) => one.name === 'goal_contract');
  assert.ok(toolAdd, '★ 必须真的注册上 goal_route');
  const execAdd = { agent: { session: { id: 's-t18-add' } } };
  await ledgerAdd.append({
    goalId: 's-t18-add',
    revision: 1,
    at: Date.now(),
    kind: 'declare',
    to: { objective: '原始目标', allow: [], deny: [], acceptance: ['跑通测试'] },
  });

  const added = await toolAdd.execute(
    { action: 'add', addText: '新增一条里程碑', reason: '要的是新东西' },
    execAdd,
  );
  assert.equal(added?.ok, true, `★ add 必须成功：${String(added?.message ?? '')}`);

  const resyncAdd = (await ledgerAdd.history('s-t18-add'))
    .filter((one) => one?.kind === 'native-resync');
  assert.equal(resyncAdd.length, 1, '★ add 这一次必须**恰好**留一条 native-resync');
  assert.match(
    String(resyncAdd[0]?.reason ?? ''),
    /goal_contract add/u,
    '★ add 那条的 reason 要说清是 add',
  );
  assert.ok(
    !/goal_contract reopen/u.test(String(resyncAdd[0]?.reason ?? '')),
    '★ add 那条不许混进 reopen 的口径（两条要能分清）',
  );
});

test('★ task-18 用例②：原生重同步降级 → 那条 native-resync 必须**如实**写（from === to === complete、reason 带 degraded、不许假成功）', async () => {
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
      drop: () => {},
    },
    nativeSync: {
      // 原生目标此刻停在 complete。
      readState: async () => ({ phase: 'complete' }),
      // goals 服务不可用 → 同步器如实返回 degraded（这就是真机降级那一路）。
      sync: async () => ({ status: 'degraded', reason: '宿主没有 goals 服务' }),
    },
  });
  const tool = defs.find((one) => one.name === 'goal_contract');
  assert.ok(tool, '★ 必须真的注册上 goal_route');
  const exec = { agent: { session: { id: 's-t18-degraded' } } };
  await ledger.append({
    goalId: 's-t18-degraded',
    revision: 1,
    at: Date.now(),
    kind: 'declare',
    to: { objective: '原始目标', allow: [], deny: [], acceptance: ['跑通测试'] },
  });
  await ledger.append({
    goalId: 's-t18-degraded',
    revision: 1,
    at: Date.now(),
    kind: 'accept',
    by: 'model',
    accept: { index: 0, checked: true, text: '跑通测试', evidence: 'node --test', exitCode: 0 },
  });

  const reopened = await tool.execute(
    { action: 'reopen', reopenText: '第 1 条', reason: '旧功能又坏了' },
    exec,
  );
  assert.equal(reopened?.ok, true, '★ 降级不许把这次路由搞挂（看板照旧写）');

  const resyncs = (await ledger.history('s-t18-degraded'))
    .filter((one) => one?.kind === 'native-resync');
  assert.equal(resyncs.length, 1, '★ 降级也必须留一条（失败必须写，不许装作没发生）');
  const entry = resyncs[0];
  assert.equal(entry.from, 'complete', '★ from = 原生目标降级前的 phase');
  assert.equal(
    entry.to,
    entry.from,
    '★★ 降级时 to 必须等于 from（原生目标压根没动，写成 active 就是假成功）',
  );
  assert.equal(entry.to, 'complete', '★★ 降级时原生目标仍然是 complete');
  assert.match(
    String(entry.reason ?? ''),
    /degraded/u,
    '★ reason 必须写明这是降级（假的成功比明说的降级更糟）',
  );
  assert.ok(
    !/complete\s*→\s*active/u.test(String(entry.reason ?? '')),
    '★★ 不许出现「complete → active」这种假成功',
  );
});

test('★ task-18 用例③：native-resync 留痕失败**不许**拖垮这次路由（goal_route 仍 ok:true，只 warn 一条）', async () => {
  const base = createLedger(memoryLedgerPort());
  const warns = [];
  const ledger = {
    ...base,
    append: async (entry) => {
      // 只有 native-resync 这一种留痕写不进去（模拟账本那一刻坏了）。
      if (String(entry?.kind ?? '') === 'native-resync') {
        throw new Error('账本写不进去了');
      }
      return base.append(entry);
    },
  };
  const defs = buildGoalToolDefinitions({
    ledger,
    logger: {
      info: () => {},
      warn: (message) => { warns.push(String(message)); },
      debug: () => {},
      error: () => {},
    },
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
      drop: () => {},
    },
    nativeSync: {
      readState: async () => ({ phase: 'complete' }),
      sync: async () => ({ status: 'created', view: { phase: 'active' } }),
    },
  });
  const tool = defs.find((one) => one.name === 'goal_contract');
  assert.ok(tool, '★ 必须真的注册上 goal_route');
  const exec = { agent: { session: { id: 's-t18-ledgerfail' } } };
  await ledger.append({
    goalId: 's-t18-ledgerfail',
    revision: 1,
    at: Date.now(),
    kind: 'declare',
    to: { objective: '原始目标', allow: [], deny: [], acceptance: ['跑通测试'] },
  });
  await ledger.append({
    goalId: 's-t18-ledgerfail',
    revision: 1,
    at: Date.now(),
    kind: 'accept',
    by: 'model',
    accept: { index: 0, checked: true, text: '跑通测试', evidence: 'node --test', exitCode: 0 },
  });

  const reopened = await tool.execute(
    { action: 'reopen', reopenText: '第 1 条', reason: '旧功能又坏了' },
    exec,
  );
  assert.equal(reopened?.ok, true, '★ 留痕失败不许把这次路由搞挂');
  assert.equal(reopened?.status, 'ok', '★ 状态照旧是 ok');
  assert.ok(
    warns.some((one) => /native-resync/u.test(one) && /留痕失败/u.test(one)),
    `★ 留痕失败必须 warn 一条（不能闷掉）：${JSON.stringify(warns)}`,
  );
  // 看板那边的改动照旧写进账本（只有 native-resync 那一条没写进去）。
  const history = await base.history('s-t18-ledgerfail');
  assert.ok(
    history.some((one) => one?.kind === 'amend'),
    '★ 看板照旧写进账本（留痕失败只影响留痕本身）',
  );
  assert.equal(
    history.filter((one) => one?.kind === 'native-resync').length,
    0,
    '★ native-resync 确实没写进去（这一条是模拟写失败）',
  );
});
