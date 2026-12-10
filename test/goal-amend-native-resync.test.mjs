/**
 * ★ commit a4c15e0 的回归钉子：**goal_amend 在「目标已标完成」时把看板拉回进行中，
 *   原生目标那一侧也必须跟着回到进行中**（并留一条 native-resync 痕迹）。
 *
 * 真机症状（这次修复要治的那一个）：
 *   goal_amend 写的 amend 条目**无条件**带 state:'active'（src/tools.js 的 recordPhaseChange
 *   之前那行）—— 所以「加一条里程碑 / 改验收条 / 改 allow-deny」都会把看板 phase
 *   从 complete 拉回 active；而原生目标还停在 complete（原生侧的自动续轮**已经停了**）：
 *   看板显示「进行中」、原生横幅还写着「已完成」，两边彻底分叉。
 *   ★ 修复前：原生目标那一侧完全不动（判据只有「objective 文本变了没」，加里程碑不改文本）；
 *   ★ 修复后：判据改成「看板 phase 有没有被改回『有活要干』」（phaseResumed），
 *     走 resyncNativeGoal 把原生目标重建/恢复，并写一条 kind='native-resync' 的账本记录。
 *
 * 本文件钉三条（各一条用例）：
 *   T1（核心）：目标处于 complete 时，goal_amend 只改 allow/deny
 *        → 原生同步**被调用** + 账本里**恰好一条** native-resync（complete → active）+ 返回消息带提示；
 *   T2（防过度触发）：目标处于 active 时，同样只改 allow/deny
 *        → 原生同步**一次都没被调用** + 账本里**没有** native-resync；
 *   T3（成员会话不许碰 goals 服务）：子代理会话 readState 返回 null，且 goals.get 一次都没被调用。
 *
 * ★ 脚手架照抄 test/goal-route-native-resync.test.mjs（同类测试的最好模板）：
 *   buildGoalToolDefinitions({ ledger, nativeSync }) + memoryLedgerPort()，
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

import { buildGoalToolDefinitions, createNativeGoalSync, rootAgentVerdict } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

test('★ T1：目标已标完成时 goal_amend 只改 allow/deny → 原生目标被重同步，并留一条 native-resync（complete → active）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const syncCalls = [];
  const defs = buildGoalToolDefinitions({
    ledger,
    // ★ v5（t28 N5）：改 allow/deny 现在要**宿主记录的批准**（面板点击 / 闸问过之后用户本人发过话）——
    //   这里给的是「用户已批准」，这样本用例仍然只验「原生目标有没有被重同步」。
    downgradeApproved: async () => true,
    nativeSync: {
      // 原生目标此刻停在 complete —— 这正是「看板与原生分叉」的真机形态。
      readState: async () => ({ phase: 'complete' }),
      sync: async (arg) => {
        syncCalls.push(arg);
        // 原生目标被重建 → 回到进行中，自动续轮恢复。
        return { status: 'created', view: { phase: 'active' } };
      },
    },
  });
  const tool = defs.find((one) => one.name === 'goal_lifecycle');
  assert.ok(tool, '★ 必须真的注册上 goal_amend');
  const exec = { agent: { session: { id: 's-amend-complete' } } };
  // 账本：先声明（phase=active）→ 再标完成（phase=complete）。
  await ledger.append({
    goalId: 's-amend-complete',
    revision: 1,
    at: Date.now(),
    kind: 'declare',
    to: { objective: '原始目标', allow: [], deny: [], acceptance: ['跑通测试'] },
    by: 'model',
    reason: '首次声明目标契约',
  });
  await ledger.append({
    goalId: 's-amend-complete',
    revision: 1,
    at: Date.now(),
    kind: 'complete',
    state: 'complete',
    by: 'model',
    reason: '做完了，验收全部通过',
  });
  assert.equal(
    (await ledger.state('s-amend-complete')).state,
    'complete',
    '★ 前置条件：账本状态是「已完成」（这次修订要把它拉回进行中）',
  );

  // ★ 只改 allow/deny —— 不动 objective、不动 acceptance（老判据在这一路上不会触发）。
  const amended = await tool.execute({ action: 'amend', reason: '用户要求把允许范围收窄一点，验收标准不变', allow: ['src/**'], deny: ['dist/**'] },
    exec,
  );
  assert.equal(amended?.ok, true, `★ 修订必须成功：${String(amended?.message ?? '')}`);

  // ★★ 核心断言①：原生同步**被调用了**（修复前这一路一次都不会调）。
  assert.ok(
    syncCalls.length === 1,
    '★★ 原生目标必须被重同步（看板都回到进行中了，原生那边还停在 complete 就是分叉）',
  );
  assert.equal(
    syncCalls[0]?.objective,
    '原始目标',
    '★ 重同步用的是这次修订后的目标文本（objective 这次没改）',
  );

  // ★★ 核心断言②：账本里**恰好新增 1 条** native-resync，from=complete / to=active。
  const resyncs = (await ledger.history('s-amend-complete'))
    .filter((one) => one?.kind === 'native-resync');
  assert.equal(resyncs.length, 1, '★★ 这次修订必须**恰好**留一条 native-resync（成功与降级都记）');
  assert.equal(resyncs[0].from, 'complete', '★ from = 原生目标重同步前的 phase');
  assert.equal(resyncs[0].to, 'active', '★ to = 重同步后的 phase（原生目标回到进行中）');
  // ★ v5（0.5.0）/ P3-1：工具名收口成 goal ⇒ 留痕 reason 里的动作标签是 `goal`（不再是老名 goal_contract）。
  assert.match(
    String(resyncs[0].reason ?? ''),
    /\bgoal_lifecycle\b/u,
    '★ reason 要说清是 goal_lifecycle（action:"amend"）触发的这次重同步',
  );
  assert.ok(
    !String(resyncs[0].reason ?? '').includes('goal_contract'),
    '★ 留痕里不许再出现老工具名 goal_contract',
  );

  // ★★ 核心断言③：返回消息里带原生同步的提示（模型看得见「原生那边也动了」）。
  assert.match(
    String(amended?.message ?? ''),
    /原生目标/u,
    `★ 返回消息要带原生同步的提示：${String(amended?.message ?? '')}`,
  );
});

test('★ T2：目标还在进行中时 goal_amend 只改 allow/deny → 原生目标一次都不许被重同步（防过度触发）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const syncCalls = [];
  const defs = buildGoalToolDefinitions({
    ledger,
    // ★ v5（t28 N5）：改 allow/deny 现在要宿主记录的批准（这里给「用户已批准」）。
    downgradeApproved: async () => true,
    nativeSync: {
      readState: async () => ({ phase: 'active' }),
      sync: async (arg) => {
        syncCalls.push(arg);
        return { status: 'created', view: { phase: 'active' } };
      },
    },
  });
  const tool = defs.find((one) => one.name === 'goal_lifecycle');
  assert.ok(tool, '★ 必须真的注册上 goal_amend');
  const exec = { agent: { session: { id: 's-amend-active' } } };
  await ledger.append({
    goalId: 's-amend-active',
    revision: 1,
    at: Date.now(),
    kind: 'declare',
    to: { objective: '原始目标', allow: [], deny: [], acceptance: ['跑通测试'] },
    by: 'model',
    reason: '首次声明目标契约',
  });
  assert.equal(
    (await ledger.state('s-amend-active')).state,
    'active',
    '★ 前置条件：账本状态是「进行中」（这次修订没有把 phase 拉回去）',
  );

  const amended = await tool.execute({ action: 'amend', reason: '用户要求把禁止范围补一条，验收标准不变', allow: ['src/**'], deny: ['dist/**'] },
    exec,
  );
  assert.equal(amended?.ok, true, `★ 修订必须成功：${String(amended?.message ?? '')}`);

  // ★★ 核心断言①：原生同步**一次都没被调用**（phase 本来就是 active，没什么要恢复的）。
  assert.equal(
    syncCalls.length,
    0,
    '★★ 进行中的目标改 allow/deny 不许碰原生目标（不许每次修订都去重建原生目标）',
  );
  // ★★ 核心断言②：账本里**没有** native-resync。
  const resyncs = (await ledger.history('s-amend-active'))
    .filter((one) => one?.kind === 'native-resync');
  assert.equal(resyncs.length, 0, '★★ 没有重同步就不许留 native-resync 痕迹（没发生的事不许写成发生了）');
});

test('★ T3：子代理会话读原生目标 → readState 返回 null，且一次都不许调 goals 服务', () => {
  const goalsGets = [];
  const goals = {
    goal: {
      id: 'g1', phase: 'active', objective: '原始目标', revision: 1,
      roundsStarted: 0, activation: 'armed',
    },
    get(agent) {
      goalsGets.push(agent);
      return this.goal;
    },
  };
  const agents = {
    // ★ 子代理会话：origin='subagent' 且 delegationDepth=1（宿主权威口径：两者任一命中即成员）。
    get(id) {
      if (id !== 'member-1') return null;
      return {
        id: 'member-1',
        session: {
          header: {
            id: 'member-1', version: 4, createdAt: 0, isSeeded: false,
            origin: 'subagent', delegationDepth: 1,
          },
        },
      };
    },
    list() { return [{ id: 'member-1' }]; },
  };
  // ★ 前置断言：这个会话确实被判成「成员」（下面两句话才有意义）。
  assert.equal(
    rootAgentVerdict('member-1', agents).role,
    'member',
    '★ 前置条件：member-1 是子代理会话（origin=subagent / delegationDepth=1）',
  );
  const sync = createNativeGoalSync({
    goals,
    agents,
    logger: { warn() {}, debug() {}, info() {} },
    enabled: true,
  });

  const state = sync.readState({ agentId: 'member-1', objective: '原始目标' });

  // ★★ 核心断言①：成员会话读不到原生目标。
  assert.equal(state, null, '★★ 成员会话的 readState 必须返回 null（它本来就没有原生目标）');
  // ★★ 核心断言②：连读都不许去读 goals 服务（sync 的主会话守卫是同一把尺子）。
  assert.equal(
    goalsGets.length,
    0,
    '★★ 成员会话一次都不许调 goals.get（不许为了「读一次原生 phase」去碰原生目标）',
  );
});
