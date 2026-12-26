/**
 * 原生目标同步：**agentId 透传**守卫（task-4）。
 *
 * 这两条线各钉一条，都是行为级断言（不是读源码找字样）：
 *
 *  ① 工具层包装函数（src/tools.js 的 syncNativeGoal）
 *     它把调用方的入参解构后交给 nativeSync.sync —— agentId 必须**作为参数键**
 *     一起传下去，否则包装层就成了「丢 agentId 的黑洞」。
 *     ★ 工具路径自己不给 agentId（它靠 exec 推导），所以断言的是「键在」，
 *       值可为空；行为零变化，但接线一旦被回退，这条立刻变红。
 *
 *  ② 面板路径（src/state-route.js 的写路由 → syncNativeGoalNow）
 *     面板「同步目标」开关打开时，调 syncNativeGoal 必须带上**当前会话的 agentId**
 *     （= sessionId）+ 账本里的 objective 原文。
 *
 * ⚠ 本文件**不写命名辅助函数**（仓库约定：图谱闸按「新增函数」授权，测试里的
 *   命名辅助函数也会被算成未授权的 fn_added）——一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import {
  NATIVE_SYNC_ROUTE_PATH,
  createNativeSyncStore,
  createStateRouteHandler,
} from '../src/state-route.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/native-sync-agentid.test.mjs' });

test('★ 工具层：包装函数把 agentId 作为参数透传给 nativeSync.sync（键必须在，值可为空）', async () => {
  const calls = [];
  const ledger = createLedger(memoryLedgerPort());
  const definitions = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    nativeSync: {
      sync: async (input) => { calls.push(input); return { status: 'created' }; },
    },
  });
  const declareTool = definitions.find((d) => d.name === 'goal_lifecycle');
  await declareTool.execute({ action: 'declare', objective: '做目标面板' }, { agent: { session: { id: 's1' } } });

  assert.equal(calls.length, 1, '声明后要同步一次');
  assert.ok(
    Object.hasOwn(calls[0], 'agentId'),
    '包装层必须把 agentId 透传给 nativeSync.sync（键必须存在，否则 agentId 在这一层被吞掉）',
  );
  assert.equal(calls[0].objective, '做目标面板', 'objective 照旧透传');
  assert.equal(calls[0].agentId, undefined, '工具路径不给 agentId（它靠 exec 推导），值仍为空 → 行为零变化');
});

test('★ 面板路径：写路由调 syncNativeGoal 时必须带上当前会话的 agentId（= sessionId）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-native-agentid-'));
  try {
    const ledger = createLedger(memoryLedgerPort());
    await ledger.append({
      goalId: 's1', revision: 1, at: 1000, kind: 'declare', from: null,
      to: { objective: '做目标面板', allow: ['src/**'], deny: ['dist/**'], acceptance: ['测试通过'] },
      reason: '首次声明目标契约', by: 'model',
    });
    const store = createNativeSyncStore({ stateDir: dir, defaultEnabled: false });
    const seen = [];
    const handler = createStateRouteHandler({
      ledger,
      isKnownSession: () => true,
      syncStore: store,
      syncNativeGoal: (arg) => { seen.push(arg); return { status: 'created' }; },
    });
    let text = '';
    const res = { statusCode: 0, setHeader() {}, end(payload) { text = payload; return this; } };
    await handler({
      method: 'POST',
      url: NATIVE_SYNC_ROUTE_PATH,
      headers: { host: '127.0.0.1:55794' },
      body: JSON.stringify({ sessionId: 's1', enabled: true }),
    }, res);
    const body = JSON.parse(text);

    assert.equal(res.statusCode, 200);
    assert.equal(seen.length, 1, '开关打开 → 真的调一次同步');
    assert.equal(seen[0].agentId, 's1', '面板路径必须把当前会话 id 作为 agentId 传下去');
    assert.equal(seen[0].objective, '做目标面板', 'objective = 账本里的原文');
    assert.equal(body.syncStatus, 'created', '响应要带上这次同步的真实结果');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
