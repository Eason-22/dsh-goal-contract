/**
 * ★ task-18（v5 迁移版）：**原生目标重同步的账本留痕**（kind='native-resync'）。
 *
 * 真机症状（这套留痕要治的那一个）：看板把目标从「已完成」拉回「进行中」时，
 * 原生目标还停在 phase=complete —— 看板显示「进行中（11/12）」，原生目标横幅却还是
 * 「✓ 已完成」，而且原生侧的自动续轮**已经停了**，目标从此再也不会自己往下走（两边彻底分叉）。
 *
 * ★★ v5（0.5.0）/ P3-1 的归位（施工总纲 §4.5 归位表）：
 *   · 老 `goal_route(action:"reopen")` → **`goal_lifecycle(action:"amend")` 改那条的措辞**
 *   · 老 `goal_route(action:"add")`    → **`goal_milestone(action:"add")`**
 *   ⇒ 原来钉「reopen 与 add 各留一条」的两个用例，改成钉**留痕契约本身**
 *     （成功 / 降级 / 留痕失败三条），走的是**现在唯一会触发重同步的那一路**：
 *     `goal_lifecycle(action:"amend")` 把 phase 从 complete 拉回 active。
 *
 * ★ 留痕契约（这三条是不许变的）：
 *   ① 真的同步过 ⇒ **恰好**留一条 native-resync（reason 能看出是哪一个动作触发的）；
 *   ② 降级必须**如实写**：from === to === 'complete'、reason 里带 degraded，
 *      不许写成「complete → active」这种假成功（假的成功比明说的降级更糟）；
 *   ③ 留痕失败**不许**拖垮这次操作（工具仍 ok:true，只 warn 一条）。
 *
 * ⚠ **一处已报队长的 src 缺口**（本单只动测试，不改 src）：
 *   `goal_milestone(action:"add")`（老 `goal_route(action:"add")` 的归位）**目前不做原生重同步**
 *   —— 新增里程碑会把看板 phase 拉回 active，但原生目标仍停在 complete。
 *   这两件事在 0.4.0 是等价的（reopen / add 都 resync）。已写进本单 output 报给队长。
 *
 * ⚠ 本文件**不写命名辅助函数**（仓库约定：图谱闸按「新增函数」授权，
 *   测试里的命名辅助函数也会被算成未授权的 fn_added）——一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

test('★ task-18 用例①：amend（老 reopen 的归位）把 phase 从 complete 拉回 active ⇒ 恰好一条 native-resync，reason 说清是谁触发的', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const syncCalls = [];
  const defs = buildGoalToolDefinitions({
    ledger,
    // ★ v5（t28 N5）：改范围 / 验收要宿主记录的批准（这里给「用户已批准」）。
    downgradeApproved: async () => true,
    nativeSync: {
      // 原生目标此刻停在 complete —— 这正是「看板与原生分叉」的真机形态。
      readState: async () => ({ phase: 'complete' }),
      sync: async (arg) => {
        syncCalls.push(arg);
        return { status: 'created', view: { phase: 'active' } };
      },
    },
  });
  const goal = defs.find((one) => one.name === 'goal_lifecycle');
  const milestone = defs.find((one) => one.name === 'goal_milestone');
  assert.ok(goal, '★ 必须真的注册上 goal');
  assert.ok(milestone, '★ 必须真的注册上 milestone');
  const exec = { agent: { session: { id: 's-t18-amend' } } };
  await ledger.append({
    goalId: 's-t18-amend',
    revision: 1,
    at: Date.now(),
    kind: 'declare',
    to: { objective: '原始目标', allow: [], deny: [], acceptance: ['跑通测试'] },
  });
  // 「这件事已经做完了」—— 看板 phase=complete 是这次重同步的前置条件。
  await ledger.append({
    goalId: 's-t18-amend',
    revision: 1,
    at: Date.now(),
    kind: 'complete',
    state: 'complete',
    by: 'model',
    reason: '做完了，验收全部通过',
  });
  assert.equal(
    (await ledger.state('s-t18-amend')).state,
    'complete',
    '★ 前置条件：看板 phase 是「已完成」（这次修订要把它拉回进行中）',
  );

  const amended = await goal.execute({
    action: 'amend',
    // ★ 老 reopen 的语义 = 「这条又坏了，重开」⇒ 在 v5 里就是改这条的措辞 / 范围。
    reason: '旧功能又坏了，把这条验收重开',
    allow: ['src/**'],
  }, exec);
  assert.equal(amended?.ok, true, `★ amend 必须成功：${String(amended?.message ?? '')}`);

  // ★ 核心断言①：原生同步**被调用了**（分叉的真凶：这一路一次都不调）。
  assert.equal(syncCalls.length, 1, '★★ 原生目标必须被重同步（恰好一次）');

  // ★ 核心断言②：账本里**恰好一条** native-resync，from=complete / to=active。
  const resyncs = (await ledger.history('s-t18-amend'))
    .filter((one) => one?.kind === 'native-resync');
  assert.equal(resyncs.length, 1, '★★ 必须**恰好**留一条 native-resync（成功与降级都记）');
  assert.equal(resyncs[0].from, 'complete', '★ from = 重同步前原生目标的 phase');
  assert.equal(resyncs[0].to, 'active', '★ to = 重同步后（原生目标回到进行中，自动续轮恢复）');
  // ★ v5：动作标签 = `goal`（老名字 goal_route / goal_contract 全下线）。
  assert.match(
    String(resyncs[0]?.reason ?? ''),
    /\bgoal_lifecycle\b/u,
    '★ reason 要说清是 goal_lifecycle（action:"amend"）触发的这次重同步',
  );
  assert.ok(
    !/goal_contract|goal_route/u.test(String(resyncs[0]?.reason ?? '')),
    '★ 留痕里不许再出现老工具名（goal_contract / goal_route）',
  );
});

test('★ task-18 用例②：原生重同步降级 → 那条 native-resync 必须**如实**写（from === to === complete、reason 带 degraded、不许假成功）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    ledger,
    downgradeApproved: async () => true,
    nativeSync: {
      // 原生目标此刻停在 complete。
      readState: async () => ({ phase: 'complete' }),
      // goals 服务不可用 → 同步器如实返回 degraded（这就是真机降级那一路）。
      sync: async () => ({ status: 'degraded', reason: '宿主没有 goals 服务' }),
    },
  });
  const goal = defs.find((one) => one.name === 'goal_lifecycle');
  assert.ok(goal, '★ 必须真的注册上 goal');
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
    kind: 'complete',
    state: 'complete',
    by: 'model',
    reason: '做完了，验收全部通过',
  });

  const amended = await goal.execute({
    action: 'amend',
    reason: '旧功能又坏了，把这条验收重开',
    allow: ['src/**'],
  }, exec);
  assert.equal(amended?.ok, true, '★ 降级不许把这次操作搞挂（看板照旧写）');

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

test('★ task-18 用例③：native-resync 留痕失败**不许**拖垮这次操作（工具仍 ok:true，只 warn 一条）', async () => {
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
    downgradeApproved: async () => true,
    logger: {
      info: () => {},
      warn: (message) => { warns.push(String(message)); },
      debug: () => {},
      error: () => {},
    },
    nativeSync: {
      readState: async () => ({ phase: 'complete' }),
      sync: async () => ({ status: 'created', view: { phase: 'active' } }),
    },
  });
  const goal = defs.find((one) => one.name === 'goal_lifecycle');
  assert.ok(goal, '★ 必须真的注册上 goal');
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
    kind: 'complete',
    state: 'complete',
    by: 'model',
    reason: '做完了，验收全部通过',
  });

  const amended = await goal.execute({
    action: 'amend',
    reason: '旧功能又坏了，把这条验收重开',
    allow: ['src/**'],
  }, exec);
  assert.equal(amended?.ok, true, '★ 留痕失败不许把这次操作搞挂');
  assert.equal(amended?.status, 'ok', '★ 状态照旧是 ok');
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
