/**
 * 目标状态路由的用例：纯函数（会话 id 解析 / 响应体组装）+ handler 的 HTTP 行为。
 *
 * ★ 跨会话隔离是这里的第一条规矩（真机踩过的坑）：
 *   用本会话的 id 查，却读回**另一个会话**的目标契约。
 *   现在路由只认请求里显式带来的 sessionId，且回之前会核对
 *   「返回的每一条都属于这个会话」。
 *
 * ⚠ 本文件**不写命名辅助函数**（图谱闸按「新增函数」授权，测试里的辅助函数
 *   也会被算成未授权的 fn_added）——一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  // ★★ t4：审批卡片的服务端接线（载荷字段 + 两个选择的写回）。
  APPROVAL_CHOICE_ALLOW,
  APPROVAL_CHOICE_DENY,
  APPROVAL_DECISION_OP,
  GOAL_CONTRACT_SERVICE_NAME,
  CRITIC_CONFIG_ROUTE_PATH,
  // ★★ t77：注入审计读侧的**尾部窗口上限**（字节）—— 读侧不再整文件读进内存。
  INJECTION_AUDIT_READ_MAX_BYTES,
  // ★★ t95：尾部窗口读的**总读取量硬上限**（含探测字节）+ 切片口径纯函数。
  INJECTION_AUDIT_READ_HARD_MAX_BYTES,
  MODEL_CATALOG_ROUTE_PATH,
  NATIVE_SYNC_FILE_NAME,
  NATIVE_SYNC_ROUTE_PATH,
  PLAIN_NOTES_FILE_NAME,
  STATE_MAX_BODY_BYTES,
  STATE_ROUTE_PATH,
  STATE_ROUTE_PREFIX,
  buildGoalStatus,
  buildModelCatalogPayload,
  buildSources,
  buildStatePayload,
  createNativeSyncStore,
  createStateRouteHandler,
  emptyModelCatalogPayload,
  isLoopbackHost,
  isSameOriginRequest,
  isTrustedDshAppSource,
  isTrustedLocalRequest,
  mergePlainNotes,
  nativeSyncPath,
  parseCriticConfigRequestBody,
  parseNativeSyncRequestBody,
  parseStateRequestBody,
  plainNotesPath,
  // ★★ t77：注入审计读侧（**只读文件尾部固定窗口**，不再整文件读进内存）。
  readInjectionAuditFile,
  // ★★ t95：尾部窗口的**切片口径纯函数**（「丢半行」钉在读层，不靠解析失败）。
  sliceAuditTailWindow,
  readNativeSyncStore,
  readPlainNotes,
  registerStateRoute,
  resolveRouteSessionId,
  writeNativeSyncStore,
} from '../src/state-route.js';
import {
  createLedger,
  emptyContract,
  memoryLedgerPort,
  reduceAcceptanceChecks,
} from '../src/ledger.js';
// ★ 真正建 / 改原生目标的同步器（tools.js 的 createNativeGoalSync）——
//   写路由要调的就是它（index.js 里把 nativeSync.sync 接进去的那条线）。
import { createNativeGoalSync } from '../src/tools.js';
// ★ 会话判定（isKnownSession）的接线用例要用**真实挂载**跑一遍（见文件末尾那一节）：
//   路由是 index.js 注册的，判定逻辑也在 index.js 里 —— 只测 createStateRouteHandler
//   注入的那个替身，测不到「宿主会话表 + 账本」这条真正的判定链。
import { apply, readPendingEntriesForSession, readCriticOverride, readModelCatalogFrom, writeCriticOverride, SERVICE_NAME } from '../src/index.js';
// ★★ t4：面板那个渲染函数（载荷里的条目要能被它认出来）+ 确定性分类器（写回之后不再被判越界）。
import { formatApprovalCard, APPROVAL_CHOICE_ALLOW as CLIENT_APPROVAL_CHOICE_ALLOW } from '../src/client.js';
import { classifyToolCall, classifyToolCallDetail, normalizeInjectionAudit } from '../src/rules.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根：本文件所有 mkdtemp(os.tmpdir()) 夹具都落进它的 os-temp。
// 有的用例不删除夹具，有的用例 rmSync 之后异步落盘又把目录建回来；统一守卫在退出时整根回收。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/state-route.test.mjs' });

const CONTRACT = {
  objective: '做目标面板',
  allow: ['src/**'],
  deny: ['dist/**'],
  acceptance: ['测试通过'],
};

const CONTRACT_S2 = {
  objective: '做安全扫描那条线',
  allow: ['docs/**'],
  deny: [],
  acceptance: ['安检清零'],
};

test('路由常量：前缀与状态路径对得上', () => {
  assert.equal(STATE_ROUTE_PREFIX, '/api/dsh-goal-contract');
  assert.equal(STATE_ROUTE_PATH, '/api/dsh-goal-contract/state');
  assert.ok(STATE_ROUTE_PATH.startsWith(STATE_ROUTE_PREFIX));
});

test('会话 id 解析：只认请求里显式带来的那个（没有回退到「当前会话」）', () => {
  assert.equal(resolveRouteSessionId(new URL('http://x/api/dsh-goal-contract/state?sessionId=s9')), 's9');
  assert.equal(resolveRouteSessionId(new URL('http://x/api/dsh-goal-contract/state')), '');
  assert.equal(resolveRouteSessionId(new URL('http://x/api/dsh-goal-contract/state?sessionId=')), '');
  assert.equal(resolveRouteSessionId(new URL('http://x/api/dsh-goal-contract/state?sessionId=%20s9%20')), 's9');
});

test('响应体：有契约时带契约与修订号，没有契约时是空壳（不报错）', () => {
  const filled = buildStatePayload({ sessionId: 's1', contract: CONTRACT, revision: 2, entries: [{ kind: 'declare' }] });
  assert.equal(filled.ok, true);
  assert.equal(filled.sessionId, 's1');
  assert.deepEqual(filled.contract, CONTRACT);
  assert.equal(filled.revision, 2);
  assert.equal(filled.entries.length, 1);

  const empty = buildStatePayload({ sessionId: 's1', contract: null, revision: 0, entries: [] });
  assert.equal(empty.ok, true);
  assert.equal(empty.contract, null);
  assert.equal(empty.revision, 0);
  assert.deepEqual(empty.entries, []);
});

test('★ 响应体：带二审的已解析状态（面板底部那行只读状态行的数据源）', () => {
  const withCritic = buildStatePayload({
    sessionId: 's1',
    contract: CONTRACT,
    revision: 1,
    entries: [],
    critic: { enabled: true, provider: 'deepseek-account', model: 'deepseek-flash', timeoutMs: 15000, rounds: 10 },
  });
  assert.equal(withCritic.critic.enabled, true);
  assert.equal(withCritic.critic.model, 'deepseek-flash');

  // 形状不对 / 没有 → null（面板据此显示占位，不崩）。
  assert.equal(buildStatePayload({ sessionId: 's1', entries: [] }).critic, null);
  assert.equal(buildStatePayload({ sessionId: 's1', entries: [], critic: 'oops' }).critic, null);
  assert.equal(buildStatePayload({ sessionId: 's1', entries: [], critic: [1, 2] }).critic, null);
});

test('★ 路由：二审状态随响应一起回（面板底部那行要读得到）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  await ledger.append({
    goalId: 's1',
    revision: 1,
    at: 1000,
    kind: 'declare',
    from: null,
    to: CONTRACT,
    reason: '首次声明目标契约',
    by: 'model',
  });
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: () => true,
    critic: { enabled: true, model: 'deepseek-flash' },
  });
  let body = '';
  const res = {
    statusCode: 0,
    end(payload) { body = payload; return this; },
  };
  await handler({ method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=s1', headers: {} }, res);
  assert.equal(res.statusCode, 200);
  const parsed = JSON.parse(body);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.critic.model, 'deepseek-flash');
});

test('★ 响应体：带原生目标的当前状态（没有就是 null）', () => {
  const withNative = buildStatePayload({
    sessionId: 's1',
    contract: CONTRACT,
    revision: 1,
    entries: [],
    nativeGoal: { phase: 'active', roundsStarted: 3, activation: 'armed', mismatch: false },
  });
  assert.equal(withNative.nativeGoal.phase, 'active');
  assert.equal(withNative.nativeGoal.roundsStarted, 3);
  assert.equal(buildStatePayload({ sessionId: 's1', entries: [] }).nativeGoal, null, '没有原生目标 → null');
  assert.equal(buildStatePayload({ sessionId: 's1', entries: [], nativeGoal: 'oops' }).nativeGoal, null);
});

test('★ 路由：原生目标状态随响应一起回；不一致要留痕（不许静默）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  await ledger.append({
    goalId: 's1',
    revision: 1,
    at: 1000,
    kind: 'declare',
    from: null,
    to: CONTRACT,
    reason: '首次声明目标契约',
    by: 'model',
  });
  const mismatches = [];
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: () => true,
    nativeGoalState: (sessionId, objective) => ({
      phase: 'active',
      roundsStarted: 2,
      activation: 'armed',
      objective: '原生那个目标',
      mismatch: true,
      boardObjective: objective,
      nativeObjective: '原生那个目标',
    }),
    onNativeMismatch: (info) => mismatches.push(info),
  });
  let body = '';
  const res = { statusCode: 0, end(payload) { body = payload; return this; } };
  await handler({ method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=s1', headers: {} }, res);
  assert.equal(res.statusCode, 200);
  const parsed = JSON.parse(body);
  assert.equal(parsed.nativeGoal.phase, 'active');
  assert.equal(parsed.nativeGoal.mismatch, true);
  assert.equal(mismatches.length, 1, '不一致要留一条痕');
  assert.equal(mismatches[0].goalId, 's1');
  assert.equal(mismatches[0].native, '原生那个目标');
  assert.equal(mismatches[0].board, CONTRACT.objective);
});

test('★ 路由：读原生目标状态抛错 → 只降级，不影响状态返回', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: () => true,
    nativeGoalState: () => { throw new Error('goals exploded'); },
  });
  let body = '';
  const res = { statusCode: 0, end(payload) { body = payload; return this; } };
  await handler({ method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=s1', headers: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(JSON.parse(body).nativeGoal, null, '读不到就当没有原生目标');
});

test('路由：宿主认识的会话 → 200 + 它自己的契约与台账', async () => {
  const ledger = createLedger(memoryLedgerPort());
  await ledger.append({
    goalId: 's1', revision: 1, at: 1000, kind: 'declare', from: null, to: CONTRACT,
    reason: '首次声明目标契约', by: 'model',
  });
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: (id) => id === 's1',
    logger: { warn() {}, debug() {} },
  });
  const res = { statusCode: 0, body: '', end(body) { this.body = body; return this; } };
  await handler({ method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=s1', headers: { host: 'localhost' } }, res);

  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(res.body);
  assert.equal(payload.ok, true);
  assert.equal(payload.sessionId, 's1');
  assert.equal(payload.revision, 1);
  assert.deepEqual(payload.contract, {
    ...CONTRACT,
    // ★ t83：验收读出来是**两层形状**（验收条目 + 里程碑）——
    //   旧账本里的 string[] 也摊平成这样（只读兼容，不迁移磁盘上的原文）。
    // ★ task-34：验收条目的内部形状还有第三个字段 trigger（用户原话摘录），没写就是空串。
    acceptance: [{ title: CONTRACT.acceptance[0], milestones: [], trigger: '' }],
    // ★ v5（0.5.0）：顶层键换成 `milestones`（里程碑为父、验收条目为子）——
    //   老会话读出来照样是「一条没有验收条目的里程碑」；运行时契约不再带 plan / workItemId。
    milestones: [{ id: 'm1', title: CONTRACT.acceptance[0], trigger: '', acceptance: [] }],
  });
  assert.equal(payload.entries.length, 1);
  assert.equal(payload.entries[0].reason, '首次声明目标契约');
});

test('★ 回归：两会话各自声明后，各查各的（s1 的 id → s1 的目标，s2 的 id → s2 的目标）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  await ledger.append({
    goalId: 's1', revision: 1, at: 1000, kind: 'declare', from: null, to: CONTRACT,
    reason: 's1 声明目标契约', by: 'model',
  });
  await ledger.append({
    goalId: 's2', revision: 1, at: 1000, kind: 'declare', from: null, to: CONTRACT_S2,
    reason: 's2 声明目标契约', by: 'model',
  });
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: (id) => id === 's1' || id === 's2',
    logger: { warn() {}, debug() {} },
  });

  const res1 = { statusCode: 0, body: '', end(body) { this.body = body; return this; } };
  await handler({ method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=s1', headers: { host: 'localhost' } }, res1);
  assert.equal(res1.statusCode, 200);
  const payload1 = JSON.parse(res1.body);
  assert.equal(payload1.sessionId, 's1');
  assert.equal(payload1.contract.objective, CONTRACT.objective, 's1 必须只看到 s1 的目标');
  assert.equal(payload1.entries.length, 1);

  const res2 = { statusCode: 0, body: '', end(body) { this.body = body; return this; } };
  await handler({ method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=s2', headers: { host: 'localhost' } }, res2);
  assert.equal(res2.statusCode, 200);
  const payload2 = JSON.parse(res2.body);
  assert.equal(payload2.sessionId, 's2');
  assert.equal(payload2.contract.objective, CONTRACT_S2.objective, 's2 必须只看到 s2 的目标');
  assert.equal(payload2.entries.length, 1);
});

test('★ 回归：账本里混进别的会话的条目 → 拒绝（403）且不泄露契约内容', async () => {
  // 模拟「账本被写串」：这个 key 下挂的是**别的会话**的条目。
  // ★ 用一个**假的账本**（绕过了 ledger 层的归属过滤）：路由自己那道同源校验
  //   必须独立生效 —— 宁可 403，也不能把别的会话的目标送出去。
  const tornLedger = {
    async read() {
      return { ...CONTRACT_S2, objective: CONTRACT_S2.objective };
    },
    async history() {
      return [{
        goalId: 's2', revision: 1, at: 1001, kind: 'declare', from: null,
        to: CONTRACT_S2, reason: 's2 声明', by: 'model',
      }];
    },
    async currentRevision() { return 1; },
  };
  const warns = [];
  const handler = createStateRouteHandler({
    ledger: tornLedger,
    isKnownSession: (id) => id === 's1',
    logger: { warn: (m) => warns.push(String(m)), debug() {} },
  });
  const res = { statusCode: 0, body: '', end(body) { this.body = body; return this; } };
  await handler({ method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=s1', headers: { host: 'localhost' } }, res);

  assert.equal(res.statusCode, 403, '串数据必须拒绝');
  const payload = JSON.parse(res.body);
  assert.equal(payload.ok, false);
  assert.equal(payload.error, 'ledger-mismatch');
  assert.equal(payload.contract, undefined, '拒绝时不能回任何契约内容');
  assert.ok(warns.some((m) => m.includes('别的会话')), '要留一行 warn（串数据是异常）');
});

test('路由：没有契约的会话 → 200 + 空契约（不是错误）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: (id) => id === 's1',
    logger: { warn() {}, debug() {} },
  });
  const res = { statusCode: 0, body: '', end(body) { this.body = body; return this; } };
  await handler({ method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=s1', headers: { host: 'localhost' } }, res);

  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(res.body);
  assert.equal(payload.ok, true);
  assert.equal(payload.contract, null);
  assert.equal(payload.revision, 0);
  assert.deepEqual(payload.entries, []);
});

test('路由：宿主不认识的会话 → 403（不泄露任何契约内容）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  await ledger.append({
    goalId: 'other', revision: 1, at: 1000, kind: 'declare', from: null, to: CONTRACT,
    reason: '别人的目标', by: 'model',
  });
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: (id) => id === 's1',
    logger: { warn() {}, debug() {} },
  });
  const res = { statusCode: 0, body: '', end(body) { this.body = body; return this; } };
  await handler({ method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=other', headers: { host: 'localhost' } }, res);

  assert.equal(res.statusCode, 403);
  const payload = JSON.parse(res.body);
  assert.equal(payload.ok, false);
  assert.equal(payload.error, 'session-not-current');
  assert.equal(payload.contract, undefined, '拒绝时不能回任何契约内容');
});

test('★ 路由：isKnownSession 返回 Promise（异步判定）→ 照样按它的结果放行 / 拒绝', async () => {
  // ★ 会话判定要问**宿主真实会话表** + **账本** → 是**异步**的（2026-11-05 真机修复：
  //   以前查的是插件自己进程内存里的 Map，重启后必空 → 每次重启后一律 403）。
  //   路由必须 await 它；await 一个布尔值原样透传，老的**同步**实现行为完全不变。
  const ledger = createLedger(memoryLedgerPort());
  await ledger.append({
    goalId: 's1', revision: 1, at: 1000, kind: 'declare', from: null, to: CONTRACT,
    reason: '首次声明目标契约', by: 'model',
  });
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: async (id) => id === 's1',
    logger: { warn() {}, debug() {} },
  });

  const allowed = { statusCode: 0, body: '', end(body) { this.body = body; return this; } };
  await handler({ method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=s1', headers: { host: 'localhost' } }, allowed);
  assert.equal(allowed.statusCode, 200, '异步判定为真 → 放行');
  assert.equal(JSON.parse(allowed.body).contract.objective, CONTRACT.objective);

  const denied = { statusCode: 0, body: '', end(body) { this.body = body; return this; } };
  await handler({ method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=other', headers: { host: 'localhost' } }, denied);
  assert.equal(denied.statusCode, 403, '异步判定为假 → 拒绝');
  assert.equal(JSON.parse(denied.body).error, 'session-not-current');
  assert.equal(JSON.parse(denied.body).contract, undefined, '拒绝时不能回任何契约内容');
});

test('★ 路由：会话判定自己抛错 → 按「不认识」处理（403，不给数据）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  await ledger.append({
    goalId: 's1', revision: 1, at: 1000, kind: 'declare', from: null, to: CONTRACT,
    reason: '首次声明目标契约', by: 'model',
  });
  const warns = [];
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: async () => { throw new Error('宿主会话表炸了'); },
    logger: { warn: (m) => warns.push(String(m)), debug() {} },
  });
  const res = { statusCode: 0, body: '', end(body) { this.body = body; return this; } };
  await handler({ method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=s1', headers: { host: 'localhost' } }, res);

  assert.equal(res.statusCode, 403, '判定失败时宁可 403，也不要在身份不明时给数据');
  assert.equal(JSON.parse(res.body).error, 'session-not-current');
  assert.ok(warns.some((m) => m.includes('会话判定失败')), '要留一行 warn（判定失败是异常，不是静默）');
});

test('路由：请求里没带 sessionId → 403（没有身份 = 不给数据）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  await ledger.append({
    goalId: 's1', revision: 1, at: 1000, kind: 'declare', from: null, to: CONTRACT,
    reason: '首次声明目标契约', by: 'model',
  });
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: (id) => id === 's1',
    logger: { warn() {}, debug() {} },
  });
  const res = { statusCode: 0, body: '', end(body) { this.body = body; return this; } };
  await handler({ method: 'GET', url: '/api/dsh-goal-contract/state', headers: { host: 'localhost' } }, res);

  assert.equal(res.statusCode, 403);
  const payload = JSON.parse(res.body);
  assert.equal(payload.ok, false);
  assert.equal(payload.error, 'session-id-required');
  assert.equal(payload.contract, undefined, '拒绝时不能回任何契约内容');
});

test('路由：路径不对 → 404；不支持的方法 → 405（只收 GET 与 POST）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: (id) => id === 's1',
    logger: { warn() {}, debug() {} },
  });
  const res2 = { statusCode: 0, body: '', end(body) { this.body = body; return this; } };
  await handler({ method: 'GET', url: '/api/dsh-goal-contract/other', headers: { host: 'localhost' } }, res2);
  assert.equal(res2.statusCode, 404);

  // ★ 这条路由**只读**：只收 GET（查询串）与 POST（JSON 请求体），
  //   其它方法（PUT / DELETE …）一律 405。
  const res3 = { statusCode: 0, body: '', end(body) { this.body = body; return this; } };
  await handler({ method: 'PUT', url: '/api/dsh-goal-contract/state?sessionId=s1', headers: { host: 'localhost' } }, res3);
  assert.equal(res3.statusCode, 405, '只收 GET 与 POST');
  assert.equal(JSON.parse(res3.body).error, 'method-not-allowed');
});

// ── POST 入口（2026-11-05：客户端改用 POST + JSON 请求体） ─────────────────────
//
// ★ 为什么加这条入口：桌面版取数 403 的最后一个未验证差别就是
//   「GET + 查询串」vs「POST + 请求体」—— 同 profile 里**已跑通**的 dsh-context
//   用的正是 POST + 请求体（`fetch('api/dsh-context/detail', { method:'POST', body: JSON.stringify({sessionId}) })`）。
// ★ 头号规矩：**POST 与 GET 必须走同一份校验与返回逻辑**。
//   下面这几条把「同一份」逐项钉死：同一份数据、同一个会话校验、同一个账本归属核对。

test('★ POST 入口：请求体里的 sessionId → 与 GET 同一份数据（200）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  await ledger.append({
    goalId: 's1', revision: 1, at: 1000, kind: 'declare', from: null, to: CONTRACT,
    reason: '首次声明目标契约', by: 'model',
  });
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: (id) => id === 's1',
    logger: { warn() {}, debug() {} },
  });

  const getRes = { statusCode: 0, body: '', end(body) { this.body = body; return this; } };
  await handler({ method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=s1', headers: { host: 'localhost' } }, getRes);
  assert.equal(getRes.statusCode, 200, 'GET 入口照常可用（兼容不能被改 POST 破坏）');

  const postRes = { statusCode: 0, body: '', end(body) { this.body = body; return this; } };
  await handler({
    method: 'POST',
    url: '/api/dsh-goal-contract/state',
    headers: { host: 'localhost' },
    body: JSON.stringify({ sessionId: 's1' }),
  }, postRes);
  assert.equal(postRes.statusCode, 200, 'POST 也要拿到数据');

  const getPayload = JSON.parse(getRes.body);
  const postPayload = JSON.parse(postRes.body);
  assert.equal(postPayload.ok, true);
  assert.equal(postPayload.sessionId, 's1');
  assert.deepEqual(postPayload.contract, getPayload.contract, '两种入口回同一份契约');
  assert.deepEqual(postPayload.entries, getPayload.entries, '两种入口回同一份台账');
  assert.equal(postPayload.revision, getPayload.revision, '两种入口回同一个修订号');
});

test('★ POST 入口：宿主不认识的会话 → 403（与 GET 同一个错误码 session-not-current）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  await ledger.append({
    goalId: 'other', revision: 1, at: 1000, kind: 'declare', from: null, to: CONTRACT,
    reason: '别人的目标', by: 'model',
  });
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: (id) => id === 's1',
    logger: { warn() {}, debug() {} },
  });
  const res = { statusCode: 0, body: '', end(body) { this.body = body; return this; } };
  await handler({
    method: 'POST',
    url: '/api/dsh-goal-contract/state',
    headers: { host: 'localhost' },
    body: JSON.stringify({ sessionId: 'other' }),
  }, res);

  assert.equal(res.statusCode, 403, '会话校验与 GET 一致：宿主不认就不给数据');
  const payload = JSON.parse(res.body);
  assert.equal(payload.ok, false);
  assert.equal(payload.error, 'session-not-current');
  assert.equal(payload.contract, undefined, '拒绝时不能回任何契约内容');
});

test('★ POST 入口：账本里混进别的会话的条目 → 403 ledger-mismatch（与 GET 同一份归属核对）', async () => {
  // 假的账本（绕过 ledger 层的归属过滤）：路由自己那道核对必须**独立生效**。
  const tornLedger = {
    async read() {
      return { ...CONTRACT_S2, objective: CONTRACT_S2.objective };
    },
    async history() {
      return [{
        goalId: 's2', revision: 1, at: 1001, kind: 'declare', from: null,
        to: CONTRACT_S2, reason: 's2 声明', by: 'model',
      }];
    },
    async currentRevision() { return 1; },
  };
  const warns = [];
  const handler = createStateRouteHandler({
    ledger: tornLedger,
    isKnownSession: (id) => id === 's1',
    logger: { warn: (m) => warns.push(String(m)), debug() {} },
  });
  const res = { statusCode: 0, body: '', end(body) { this.body = body; return this; } };
  await handler({
    method: 'POST',
    url: '/api/dsh-goal-contract/state',
    headers: { host: 'localhost' },
    body: JSON.stringify({ sessionId: 's1' }),
  }, res);

  assert.equal(res.statusCode, 403, '串数据必须拒绝（POST 入口也一样）');
  const payload = JSON.parse(res.body);
  assert.equal(payload.error, 'ledger-mismatch');
  assert.equal(payload.contract, undefined, '拒绝时不能回任何契约内容');
  assert.ok(warns.some((m) => m.includes('别的会话')), '要留一行 warn（串数据是异常）');
});

test('★ POST 入口：请求体不是 JSON / 缺 sessionId / sessionId 不是字符串 → 明确的错误码', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: () => true,
    logger: { warn() {}, debug() {} },
  });
  // [请求体, 期望状态码, 期望错误码]
  const cases = [
    ['', 400, 'empty-body'],
    ['{ 这不是 JSON', 400, 'invalid-json'],
    ['[1,2,3]', 400, 'not-an-object'],
    [JSON.stringify({}), 403, 'session-id-required'],
    [JSON.stringify({ sessionId: 123 }), 400, 'invalid-session-id'],
    [JSON.stringify({ sessionId: '   ' }), 400, 'invalid-session-id'],
  ];
  for (const [body, status, error] of cases) {
    const res = { statusCode: 0, body: '', end(text) { this.body = text; return this; } };
    await handler({
      method: 'POST', url: '/api/dsh-goal-contract/state', headers: { host: 'localhost' }, body,
    }, res);
    assert.equal(res.statusCode, status, `请求体「${body}」的状态码`);
    assert.equal(JSON.parse(res.body).error, error, `请求体「${body}」的错误码`);
  }
});

test('★ 请求体解析：纯函数口径（大小上限 / 多余字段照收不误 / 只用 sessionId）', () => {
  assert.equal(STATE_MAX_BODY_BYTES, 8 * 1024, '请求体有上限（不许往内存里灌任意大数据）');

  const ok = parseStateRequestBody(JSON.stringify({ sessionId: 's1' }));
  assert.equal(ok.ok, true);
  assert.equal(ok.value.sessionId, 's1');

  // ★ 多余字段**照收不误**（只用 sessionId）—— 与 GET 忽略多余查询参数的口径一致。
  const extra = parseStateRequestBody(JSON.stringify({ sessionId: 's1', whatever: 1 }));
  assert.equal(extra.ok, true, '多余字段不该被拒（POST 不比 GET 更严）');
  assert.equal(extra.value.sessionId, 's1');

  // 会话 id 前后空白照样认（跟查询参数那边的 trim 一样）。
  assert.equal(parseStateRequestBody(JSON.stringify({ sessionId: ' s1 ' })).value.sessionId, 's1');

  // 超大请求体 → 413，不解析。
  const huge = parseStateRequestBody(JSON.stringify({ sessionId: 's1', pad: 'x'.repeat(STATE_MAX_BODY_BYTES + 10) }));
  assert.equal(huge.ok, false);
  assert.equal(huge.error, 'body-too-large');
  assert.equal(huge.status, 413);
});

test('路由注册：等 webServer 就绪再挂上（未就绪不注册，就绪后才注册）', () => {
  // 假 ctx：inject 的回调**先不调用** —— 模拟「插件挂载那一刻 webServer 还没起来」。
  // 这一步就是 404 的根因：早期版本在 apply 里同步取 webServer，取不到就放弃注册。
  const routes = [];
  const injected = [];
  let pending = null;
  const ctx = {
    inject: (deps, callback) => { injected.push(deps); pending = callback; },
    effect: () => {},
  };
  const ledger = createLedger(memoryLedgerPort());
  const registered = registerStateRoute(ctx, {
    ledger,
    isKnownSession: (id) => id === 's1',
    logger: { warn() {}, info() {} },
  });
  assert.equal(registered, true, '排上注册就算成功（真正挂上取决于 webServer 何时就绪）');
  assert.deepEqual(injected, [['webServer']], '必须等 webServer，不能在 apply 里直接取');
  assert.equal(routes.length, 0, 'webServer 没就绪时不能注册');

  // webServer 就绪 → 注入回调被调用 → 路由挂上
  pending({
    webServer: { register: (route) => { routes.push(route); return () => {}; } },
    effect: () => {},
  });
  assert.equal(routes.length, 1);
  assert.equal(routes[0].kind, 'prefix');
  assert.equal(routes[0].path, STATE_ROUTE_PREFIX);
  assert.equal(typeof routes[0].handler, 'function');
});

test('路由注册：宿主没有 inject → 如实返回 false（插件照常挂载）', () => {
  const ledger = createLedger(memoryLedgerPort());
  const withoutInject = registerStateRoute(
    {},
    { ledger, isKnownSession: (id) => id === 's1', logger: { warn() {} } },
  );
  assert.equal(withoutInject, false, '没有 inject 就不能假装挂上了');
});

test('路由注册：注入回调里没有 webServer → 只 warn，不抛穿', () => {
  const warns = [];
  const ledger = createLedger(memoryLedgerPort());
  const registered = registerStateRoute(
    { inject: (_deps, callback) => callback({}), effect: () => {} },
    { ledger, isKnownSession: (id) => id === 's1', logger: { warn: (m) => warns.push(String(m)) } },
  );
  assert.equal(registered, true);
  assert.ok(warns.some((m) => m.includes('webServer')), '拿不到 webServer 要有一行 warn');
});

// ── 人话附注（plain-notes.json） ──────────────────────────────────────────────
//
// 老记录（append-only，**不许改写**）没有「人话」这一句 —— 人话走旁挂的附注文件：
//   `<stateDir>/plain-notes.json`，键是记录时刻 `String(entry.at)`（**不是修订号**：
//   修订号会重复，ack 沿用当时的修订号，按修订号做键会把不同记录的人话串在一起）。
// 任何读不到 / 格式坏 / 值不是字符串的情况都**只降级**，绝不抛穿状态路由。

/** 造一个临时状态目录（人话附注文件放这里）。 */
function tempStateDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'goal-board-plain-'));
}

/** 在状态目录里写一份人话附注。 */
function writePlainNotes(dir, content) {
  fs.writeFileSync(path.join(dir, PLAIN_NOTES_FILE_NAME), content, 'utf8');
}

test('★ 人话附注：按 String(entry.at) 合并进对应条目的 plain（台账原文不动）', async () => {
  const dir = tempStateDir();
  writePlainNotes(dir, JSON.stringify({ '111': '测试人话' }));
  const ledger = createLedger(memoryLedgerPort());
  await ledger.append({
    goalId: 's1', revision: 1, at: 111, kind: 'declare', from: null, to: CONTRACT,
    reason: '技术理由', by: 'model',
  });
  await ledger.append({
    goalId: 's1', revision: 1, at: 222, kind: 'ack', from: CONTRACT, to: CONTRACT,
    reason: '在允许范围内试了一下', by: 'model',
  });
  const handler = createStateRouteHandler({
    ledger, isKnownSession: (id) => id === 's1', stateDir: dir,
    logger: { warn() {}, debug() {} },
  });
  const res = { statusCode: 0, body: '', end(body) { this.body = body; return this; } };
  await handler({ method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=s1', headers: { host: 'localhost' } }, res);

  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(res.body);
  assert.equal(payload.entries[0].plain, '测试人话', 'at 匹配的条目要拿到人话');
  assert.equal('plain' in payload.entries[1], false, 'at 对不上的条目没有人话');
  // 台账原文一个字都没动（那是审计证据）。
  assert.equal(payload.entries[0].reason, '技术理由');
});

test('★ 人话附注：文件不存在 → 降级（200，条目没有人话，不报错）', async () => {
  const dir = tempStateDir();
  const ledger = createLedger(memoryLedgerPort());
  await ledger.append({
    goalId: 's1', revision: 1, at: 111, kind: 'declare', from: null, to: CONTRACT,
    reason: '技术理由', by: 'model',
  });
  const handler = createStateRouteHandler({
    ledger, isKnownSession: (id) => id === 's1', stateDir: dir,
    logger: { warn() {}, debug() {} },
  });
  const res = { statusCode: 0, body: '', end(body) { this.body = body; return this; } };
  await handler({ method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=s1', headers: { host: 'localhost' } }, res);
  assert.equal(res.statusCode, 200, '附注文件缺失不许影响台账本身');
  const payload = JSON.parse(res.body);
  assert.equal('plain' in payload.entries[0], false);
  assert.equal(payload.entries[0].reason, '技术理由');
});

test('★ 人话附注：JSON 坏了 / 顶层不是对象 / 值不是字符串 → 一律降级 + 一行 warn', async () => {
  for (const bad of ['{ 这不是 JSON', '[1,2,3]', JSON.stringify({ '111': 12345, '222': '   ' })]) {
    const dir = tempStateDir();
    writePlainNotes(dir, bad);
    const warns = [];
    const ledger = createLedger(memoryLedgerPort());
    await ledger.append({
      goalId: 's1', revision: 1, at: 111, kind: 'declare', from: null, to: CONTRACT,
      reason: '技术理由', by: 'model',
    });
    const handler = createStateRouteHandler({
      ledger, isKnownSession: (id) => id === 's1', stateDir: dir,
      logger: { warn: (m) => warns.push(String(m)), debug() {} },
    });
    const res = { statusCode: 0, body: '', end(body) { this.body = body; return this; } };
    await handler({ method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=s1', headers: { host: 'localhost' } }, res);
    assert.equal(res.statusCode, 200, '坏附注不许让路由失败');
    const payload = JSON.parse(res.body);
    assert.equal('plain' in payload.entries[0], false, '坏附注 → 那条没有人话');
    assert.equal(payload.entries[0].reason, '技术理由', '其它字段照旧');
    assert.ok(warns.length > 0, '坏附注要留一行 warn（不能静默）');
  }
});

test('★ 人话附注：条目自带的人话优先于附注文件', () => {
  const merged = mergePlainNotes(
    [{ at: 111, reason: '技术理由', plain: '条目自带的人话' }],
    { '111': '附注里的人话' },
  );
  assert.equal(merged[0].plain, '条目自带的人话', '自带的人话优先');
});

test('★ mergePlainNotes：只加 plain 字段，不动别的字段', () => {
  const entries = [{ at: 111, reason: '技术理由', revision: 3 }];
  const merged = mergePlainNotes(entries, { '111': '测试人话' });
  assert.equal(merged[0].plain, '测试人话');
  assert.equal(merged[0].reason, '技术理由');
  assert.equal(merged[0].revision, 3);
  assert.deepEqual(Object.keys(merged[0]).sort(), ['at', 'plain', 'reason', 'revision']);
  // 没有附注 → 原样返回（不新建条目）。
  const untouched = mergePlainNotes(entries, {});
  assert.equal(untouched[0].plain, undefined);
  assert.equal('plain' in untouched[0], false);
});

test('★ readPlainNotes / plainNotesPath：路径与容错口径', () => {
  assert.equal(plainNotesPath(''), '', '没有状态目录就没有附注文件');
  assert.equal(
    plainNotesPath('/tmp/goal-board'),
    path.join('/tmp/goal-board', 'plain-notes.json'),
  );
  // 路径不存在 → 空表（不吵）。
  assert.deepEqual(readPlainNotes(path.join(tempStateDir(), 'nope.json')), {});
  // 空路径 → 空表。
  assert.deepEqual(readPlainNotes(''), {});
  // 值不是字符串 → 只跳过那一条。
  const dir = tempStateDir();
  writePlainNotes(dir, JSON.stringify({ '111': '好的', '222': 42 }));
  assert.deepEqual(readPlainNotes(path.join(dir, PLAIN_NOTES_FILE_NAME)), { '111': '好的' });
});

// ── 会话级「同步目标」开关：存储 + 受控写入路由 ──────────────────────────────
//
// ★ 安全口径（外部输入完全不可信）：
//   - 只收 POST；
//   - 必须同源（Origin / Referer 缺失或不同源 → 一律 4xx）；
//   - 请求体恰好 { sessionId: 非空字符串, enabled: 布尔 }，多一个字段都拒绝；
//   - 超过体积上限 → 413。
// ★ 会话隔离：A 会话开了，B 会话读到的仍是关闭；重启（重新读文件）后状态保持。

test('★ 会话开关存储：按会话分键；A 开了 B 仍是关；重启后状态保持', async () => {
  const dir = tempStateDir();
  const store = createNativeSyncStore({ stateDir: dir, defaultEnabled: false });
  assert.deepEqual(store.get('s1'), { enabled: false, source: 'default' });
  await store.set('s1', true);
  assert.deepEqual(store.get('s1'), { enabled: true, source: 'session' });
  assert.deepEqual(store.get('s2'), { enabled: false, source: 'default' }, '别的会话不受影响');

  // 落盘的文件就是 <stateDir>/native-sync.json
  const file = nativeSyncPath(dir);
  assert.equal(path.basename(file), NATIVE_SYNC_FILE_NAME);
  assert.equal(path.dirname(file), dir);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { s1: true });

  // ★ 重启（新实例，从文件重读）→ 状态还在
  const restarted = createNativeSyncStore({ stateDir: dir, defaultEnabled: false });
  assert.deepEqual(restarted.get('s1'), { enabled: true, source: 'session' }, '重启后仍保持');
  assert.deepEqual(restarted.get('s2'), { enabled: false, source: 'default' });

  // 写坏了的开关文件 → 降级成「没有显式设置」（回退全局默认），不抛穿
  fs.writeFileSync(file, 'not json', 'utf8');
  const broken = createNativeSyncStore({ stateDir: dir, defaultEnabled: true });
  assert.deepEqual(broken.get('s1'), { enabled: true, source: 'default' }, '坏文件 → 回退默认');
});

test('★ 写入路由：只收 POST、必须同源、请求体恰好两个字段（逐条拒绝清单）', async () => {
  const dir = tempStateDir();
  const ledger = createLedger(memoryLedgerPort());
  const store = createNativeSyncStore({ stateDir: dir, defaultEnabled: false });
  const handler = createStateRouteHandler({ ledger, isKnownSession: () => true, syncStore: store });
  const call = async (method, body, headers) => {
    let text = '';
    const res = { statusCode: 0, setHeader() {}, end(payload) { text = payload; return this; } };
    await handler({
      method,
      url: NATIVE_SYNC_ROUTE_PATH,
      headers: { host: '127.0.0.1:52063', ...headers },
      body,
    }, res);
    return { status: res.statusCode, body: JSON.parse(text) };
  };
  const sameOrigin = { origin: 'http://127.0.0.1:52063' };

  // ① 正常写入
  const ok = await call('POST', JSON.stringify({ sessionId: 's1', enabled: true }), sameOrigin);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.nativeSync.enabled, true);
  assert.equal(ok.body.nativeSync.source, 'session');

  // ② GET → 405
  const get = await call('GET', undefined, sameOrigin);
  assert.equal(get.status, 405);

  // ③ 跨源 → 403
  const cross = await call('POST', JSON.stringify({ sessionId: 's1', enabled: false }), { origin: 'http://evil.example' });
  assert.equal(cross.status, 403);

  // ④ Origin / Referer 都缺失 → **本机可信调用**（Bug A）：
  //   Host 是回环地址 + 路径在 /api/dsh-goal-contract 下 → 放行。
  //   （桌面版的桥把 origin 与 referer **都剥掉**时，收到的就是这种请求。）
  const missing = await call('POST', JSON.stringify({ sessionId: 's2', enabled: true }), {});
  assert.equal(missing.status, 200, '本机回环 + 自己的路径 → 放行（桌面桥剥掉来源头的真机形态）');
  assert.equal(missing.body.nativeSync.source, 'session');

  // ⑤ 多余字段 → 400
  const extra = await call('POST', JSON.stringify({ sessionId: 's1', enabled: true, extra: 1 }), sameOrigin);
  assert.equal(extra.status, 400);

  // ⑥ 空 sessionId → 400
  const empty = await call('POST', JSON.stringify({ sessionId: '   ', enabled: true }), sameOrigin);
  assert.equal(empty.status, 400);

  // ⑦ 非法 JSON → 400
  const bad = await call('POST', 'not json', sameOrigin);
  assert.equal(bad.status, 400);

  // ⑧ enabled 不是布尔 → 400
  const notBool = await call('POST', JSON.stringify({ sessionId: 's1', enabled: 'yes' }), sameOrigin);
  assert.equal(notBool.status, 400);

  // ⑨ 少一个字段 → 400
  const missingField = await call('POST', JSON.stringify({ sessionId: 's1' }), sameOrigin);
  assert.equal(missingField.status, 400);

  // ⑩ 超大体积 → 413
  const huge = await call('POST', JSON.stringify({ sessionId: 's1', enabled: true, pad: 'x'.repeat(9000) }), sameOrigin);
  assert.equal(huge.status, 413);

  // 被拒的请求一个都没写进存储
  assert.deepEqual(store.get('s1'), { enabled: true, source: 'session' }, '只有第 ① 条写进去了');
});

test('★ 请求体解析与同源判定：纯函数逐条钉住', () => {
  assert.equal(parseNativeSyncRequestBody(JSON.stringify({ sessionId: 's1', enabled: true })).ok, true);
  assert.equal(parseNativeSyncRequestBody(JSON.stringify({ sessionId: 's1', enabled: true, x: 1 })).ok, false);
  assert.equal(parseNativeSyncRequestBody(JSON.stringify({ sessionId: '', enabled: true })).ok, false);
  assert.equal(parseNativeSyncRequestBody(JSON.stringify({ sessionId: 1, enabled: true })).ok, false);
  assert.equal(parseNativeSyncRequestBody(JSON.stringify({ sessionId: 's1', enabled: 'true' })).ok, false);
  assert.equal(parseNativeSyncRequestBody('[]').ok, false);
  assert.equal(parseNativeSyncRequestBody('nope').ok, false);

  assert.equal(isSameOriginRequest({ headers: { host: 'a:1', origin: 'http://a:1' } }), true);
  assert.equal(isSameOriginRequest({ headers: { host: 'a:1', referer: 'http://a:1/x' } }), true);
  assert.equal(isSameOriginRequest({ headers: { host: 'a:1', origin: 'http://b:1' } }), false);
  assert.equal(isSameOriginRequest({ headers: { host: 'a:1' } }), false, '缺失即拒绝');
  assert.equal(isSameOriginRequest({ headers: {} }), false);
});

// ── 桌面渲染进程来源（dsh-app://app）：写路由在桌面版能用的前提 ──────────────
//
// ★ 背景（真机实测）：桌面版的渲染进程在 `dsh-app://app/` 下，宿主转发成
//   `http://127.0.0.1:PORT/…` 时**删掉 origin 头**（只留 referer）。
//   于是写路由收到的请求：host=127.0.0.1:PORT、referer=dsh-app://app/…，
//   referer 的 host（app）跟 host 头对不上 → 老逻辑判跨源 → 403，
//   桌面版里「同步目标」按钮**永远写不进去**。
// ★ 口径：只认 `dsh-app:` 协议 **且** host 正好是 `app` 的来源；
//   `dsh-app://evil` 这类 host 不对的一律不认（见下面的用例）。

test('★ isTrustedDshAppSource：只认 dsh-app://app（host 必须正好是 app）', () => {
  // ① 受信任：桌面渲染进程自己的来源
  assert.equal(isTrustedDshAppSource('dsh-app://app'), true, 'dsh-app://app 受信任');
  assert.equal(isTrustedDshAppSource('dsh-app://app/index.html'), true, '带路径也受信任');
  assert.equal(isTrustedDshAppSource('  dsh-app://app/index.html  '), true, '首尾空白不算数');

  // ② host 不对 → **拒绝**（这是判定口径，别放宽）
  assert.equal(isTrustedDshAppSource('dsh-app://evil'), false, 'dsh-app://evil 不受信任');
  assert.equal(isTrustedDshAppSource('dsh-app://evil/x'), false, 'dsh-app://evil/… 不受信任');
  assert.equal(isTrustedDshAppSource('dsh-app://app.evil.example'), false, 'host 不是正好 app');
  assert.equal(isTrustedDshAppSource('dsh-app://app:123'), false, '带端口 → 不认（host 不完全等于 app）');

  // ③ 不是 dsh-app 协议 → 不是受信任来源（http 同源走**原逻辑**放行，不是这里放行）
  assert.equal(isTrustedDshAppSource('http://127.0.0.1:52063'), false, 'http 不是桌面来源');
  assert.equal(isTrustedDshAppSource('http://evil.example'), false, '外部站点不是桌面来源');

  // ④ 空值 / 垃圾值 → 一律 false
  assert.equal(isTrustedDshAppSource(''), false);
  assert.equal(isTrustedDshAppSource('   '), false);
  assert.equal(isTrustedDshAppSource(undefined), false);
  assert.equal(isTrustedDshAppSource(null), false);
  assert.equal(isTrustedDshAppSource(123), false, '非字符串 → false');
  assert.equal(isTrustedDshAppSource('dsh-app:app'), false, '不是 // 形式 → 没有 host');
  assert.equal(isTrustedDshAppSource('nonsense'), false, '解析不了 → false');
});

test('★ 同源判定：桌面来源放行；其余来源判定**一律不变**', () => {
  // ① 原行为**逐条不变**（托管模式的浏览器走的就是这些）
  assert.equal(isSameOriginRequest({ headers: { host: 'a:1', origin: 'http://a:1' } }), true, '同源 origin → 放行');
  assert.equal(isSameOriginRequest({ headers: { host: 'a:1', referer: 'http://a:1/x' } }), true, '同源 referer → 放行');
  assert.equal(isSameOriginRequest({ headers: { host: 'a:1', origin: 'http://b:1' } }), false, '跨源 → 拒绝');
  assert.equal(isSameOriginRequest({ headers: { host: 'a:1' } }), false, '两头都缺失 → 拒绝');
  assert.equal(isSameOriginRequest({ headers: {} }), false);
  assert.equal(isSameOriginRequest({ headers: { host: '127.0.0.1:52063', origin: 'http://127.0.0.1:52063' } }), true, '托管模式不变');

  // ② 桌面版：origin 被宿主桥删掉了，只剩 referer=dsh-app://app/… → 放行
  assert.equal(
    isSameOriginRequest({ headers: { host: '127.0.0.1:52063', referer: 'dsh-app://app/index.html' } }),
    true,
    '桌面渲染进程来源 → 放行（否则桌面版写路由永远 403）',
  );
  assert.equal(
    isSameOriginRequest({ headers: { host: '127.0.0.1:52063', origin: 'dsh-app://app' } }),
    true,
    'origin 是桌面来源 → 放行',
  );
  assert.equal(
    isSameOriginRequest({ headers: { host: '127.0.0.1:52063', origin: 'dsh-app://app', referer: 'dsh-app://app/index.html' } }),
    true,
    '两个头都是桌面来源 → 放行',
  );

  // ③ 但 host 不对的 dsh-app 来源**不认**（不因为协议一样就放行）
  assert.equal(
    isSameOriginRequest({ headers: { host: '127.0.0.1:52063', referer: 'dsh-app://evil/x' } }),
    false,
    'dsh-app://evil → 拒绝',
  );

  // ④ 外部站点 / 两个头都缺失 / host 缺失 → 仍然拒绝（没放松）
  assert.equal(
    isSameOriginRequest({ headers: { host: '127.0.0.1:52063', origin: 'http://evil.example' } }),
    false,
    '外部站点 → 拒绝',
  );
  assert.equal(
    isSameOriginRequest({ headers: { host: '127.0.0.1:52063' } }),
    false,
    '两个头都缺失 → 拒绝（没有可验证来源）',
  );
  assert.equal(
    isSameOriginRequest({ headers: { referer: 'dsh-app://app/index.html' } }),
    false,
    'host 头缺失 → 仍按原逻辑拒绝',
  );
});

test('★ 写路由在桌面版真能写进去：referer=dsh-app://app/… 的 POST → 200 且状态落盘', async () => {
  const dir = tempStateDir();
  const ledger = createLedger(memoryLedgerPort());
  const store = createNativeSyncStore({ stateDir: dir, defaultEnabled: false });
  const handler = createStateRouteHandler({ ledger, isKnownSession: () => true, syncStore: store });
  const call = async (method, body, headers) => {
    let text = '';
    const res = { statusCode: 0, setHeader() {}, end(payload) { text = payload; return this; } };
    await handler({
      method,
      url: NATIVE_SYNC_ROUTE_PATH,
      // ★ 桌面桥转发过来的请求长这样：host 是本机端口，origin 被删掉了，只剩 referer。
      headers: { host: '127.0.0.1:52063', ...headers },
      body,
    }, res);
    return { status: res.statusCode, body: JSON.parse(text) };
  };

  // ① 桌面版来源 → 200，且真的写进存储
  const desktop = await call('POST', JSON.stringify({ sessionId: 's1', enabled: true }), {
    referer: 'dsh-app://app/index.html',
  });
  assert.equal(desktop.status, 200, '桌面渲染进程来源的写请求不该再被 403');
  assert.equal(desktop.body.nativeSync.enabled, true);
  assert.equal(desktop.body.nativeSync.source, 'session');
  assert.deepEqual(store.get('s1'), { enabled: true, source: 'session' }, '状态真的落进存储了');

  // ② 但外部站点仍然被拒（这条闸没被拆掉）
  const evil = await call('POST', JSON.stringify({ sessionId: 's1', enabled: false }), {
    origin: 'http://evil.example',
    referer: 'http://evil.example/x',
  });
  assert.equal(evil.status, 403, '外部站点仍然 403');
  assert.deepEqual(store.get('s1'), { enabled: true, source: 'session' }, '被拒的请求一个都没写进去');

  // ③ 两个头都缺失 → **本机可信调用**（Bug A）：Host 是回环地址 + 路径在
  //   /api/dsh-goal-contract 下 → 放行（桌面桥把两个来源头都剥掉时的真机形态）。
  const missing = await call('POST', JSON.stringify({ sessionId: 's2', enabled: true }), {});
  assert.equal(missing.status, 200, '两头都缺失但来自本机 → 放行（Bug A）');
  assert.equal(missing.body.nativeSync.enabled, true);
  assert.deepEqual(store.get('s1'), { enabled: true, source: 'session' });
});

test('★ 状态路由 payload：带 nativeSync（enabled / source / available）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const store = createNativeSyncStore({ stateDir: '', defaultEnabled: true, available: false });
  const handler = createStateRouteHandler({ ledger, isKnownSession: () => true, syncStore: store });
  let text = '';
  const res = { statusCode: 0, end(payload) { text = payload; return this; } };
  await handler({ method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=s1', headers: { host: 'x' } }, res);
  const parsed = JSON.parse(text);
  assert.deepEqual(parsed.nativeSync, {
    enabled: true,
    source: 'default',
    available: false,
    lastSync: null,
    // ★ #98：账本里的目标状态一起下发（按钮据此区分「已完成 / 暂停 / 同步丢了」）。
    goalState: 'active',
  },
    'nativeSync 带 enabled / source / available / goalState（lastSync = 最近一次同步的真实结果，没有就是 null）');
});

test('★ available 是**动态**判定：服务后来才就绪 → 下一次请求就变 true（真机缺陷 D 的钉子）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  let ready = false;
  const store = createNativeSyncStore({
    stateDir: '',
    defaultEnabled: false,
    // ★ 惰性判定函数：每次请求重新问一次（服务可能晚于插件挂载才注册）。
    available: () => ready,
  });
  const handler = createStateRouteHandler({ ledger, isKnownSession: () => true, syncStore: store });
  const call = async () => {
    let text = '';
    const res = { statusCode: 0, end(payload) { text = payload; return this; } };
    await handler({ method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=s1', headers: { host: 'x' } }, res);
    return JSON.parse(text);
  };

  const before = await call();
  assert.equal(before.nativeSync.available, false, '服务还没就绪 → available=false（按钮「无法同步」）');
  assert.equal(before.nativeSync.enabled, false, 'enabled 仍是 false（默认关不变）');

  // ★ 服务注册了 → **下一次请求**就该是 true（不是挂载那一刻定死的）。
  ready = true;
  const after = await call();
  assert.equal(after.nativeSync.available, true, '服务后来才就绪 → 下一次请求就是 true');
  assert.equal(after.nativeSync.enabled, false, 'enabled 仍是 false（默认关不变）');

  // 写路由回的那一份也必须是**当下**的值。
  let posted = '';
  const res = { statusCode: 0, setHeader() {}, end(payload) { posted = payload; return this; } };
  await handler({
    method: 'POST',
    url: NATIVE_SYNC_ROUTE_PATH,
    headers: { host: '127.0.0.1:52063', origin: 'http://127.0.0.1:52063' },
    body: JSON.stringify({ sessionId: 's1', enabled: true }),
  }, res);
  assert.equal(JSON.parse(posted).nativeSync.available, true, '写路由也要给当下的值');
});

test('★ available 判定降级：判定函数抛错 → 按不可用处理（不抛穿请求）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const store = createNativeSyncStore({
    stateDir: '',
    defaultEnabled: false,
    available: () => { throw new Error('reflect exploded'); },
  });
  const handler = createStateRouteHandler({ ledger, isKnownSession: () => true, syncStore: store });
  let text = '';
  const res = { statusCode: 0, end(payload) { text = payload; return this; } };
  await handler({ method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=s1', headers: { host: 'x' } }, res);
  assert.equal(res.statusCode, 200, '判定炸了也不能让请求失败');
  assert.equal(JSON.parse(text).nativeSync.available, false, '判定失败 → 不可用（按钮「无法同步」）');
});

test('★ store.available 是 getter：读到的永远是**当下**的值（不是挂载那一刻的快照）', () => {
  let ready = false;
  const store = createNativeSyncStore({ stateDir: '', defaultEnabled: false, available: () => ready });
  assert.equal(store.available, false);
  assert.equal(store.isAvailable(), false);
  ready = true;
  assert.equal(store.available, true, 'ready 变 true 后再读就是 true');
  assert.equal(store.isAvailable(), true);

  // 老用法（静态布尔）照旧。
  const fixed = createNativeSyncStore({ stateDir: '', defaultEnabled: false, available: false });
  assert.equal(fixed.available, false);
  assert.equal(fixed.isAvailable(), false);
  const fixedTrue = createNativeSyncStore({ stateDir: '', defaultEnabled: false, available: true });
  assert.equal(fixedTrue.available, true);
});

// ── 会话判定（isKnownSession）的接线用例：真机缺陷「重启后一律 403 session-not-current」 ──
//
// ★ 这一节盯的是一个**真机缺陷**（不是猜的）：
//   以前 isKnownSession 查的是插件自己**进程内存里的 Map**（service.sessions），
//   唯一写入点是「本进程里声明过契约 / 跑过工具」。于是**每次 DSH 重启后这张表是空的**
//   → 状态路由一律 403 session-not-current → 「目标」页签空白 + 按钮「⚠ 无法同步」，
//   **每次重启必坏**。
//   现在判定问的是**宿主真实会话表**（agents 服务）与**账本**，
//   两者都拿不到时才退回旧的内存表。
//
// ★ 为什么这一节**真挂载**插件（而不是只测 createStateRouteHandler）：
//   判定逻辑（宿主会话表 + 账本 + 内存表三选一）在 **src/index.js** 里，
//   路由是 index.js 注册的 —— 只测注入的替身，测不到真正的判定链。
//
// ★ 这一节有命名辅助函数（造假宿主 / 假响应体）：文件头写的「不写命名辅助函数」
//   是因为**当时那单的 allow 里没有 fn_added**；本单的 allow 含 `fn_added:*`，
//   所以这些辅助函数**在授权范围内**（图谱 diff 记为 fn_added，由 fn_added:* 覆盖）。

/**
 * 造一个能挂载本插件、并把状态路由的 handler 抓下来的假宿主。
 *
 * @param {any} agentsService 宿主的 agents 服务（可为 null）。
 * @returns {{ctx: any, captured: any}}
 */
const makeHost = (agentsService) => {
  const captured = { route: null, tools: [], guards: [] };
  const ctx = {
    logger: { info() {}, warn() {}, debug() {}, error() {} },
    provide: () => {},
    // ★ 宿主的 agents 服务走 reflect 层（与本插件 serviceOf 的口径一致）。
    reflect: {
      get(name) {
        if (name === 'agents') return agentsService ?? null;
        return undefined;
      },
    },
    inject: (_deps, cb) => {
      cb({
        tools: {
          register: (definition) => { captured.tools.push(definition.name); return () => {}; },
          guard: (fn) => { captured.guards.push(fn); return () => {}; },
        },
        effect: () => {},
        // ★ 状态路由靠它挂上（webServer 就绪后才注册）。
        webServer: {
          register: (definition) => { captured.route = definition; return () => {}; },
        },
      });
    },
  };
  return { ctx, captured };
};

/** 造一个「记录响应」的假响应体。 */
const makeRes = () => ({
  statusCode: 0,
  body: '',
  end(body) { this.body = body; return this; },
});

test('★ 回归：重启后内存表为空 —— 账本里认得 → 路由 200（不是 403 session-not-current）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-restart-ledger-'));
  try {
    // 重启**之前**上个会话声明过的契约：磁盘上还在，内存里已经没了。
    fs.writeFileSync(path.join(dir, 'ledger.json'), JSON.stringify({
      'sess-restart': [{
        goalId: 'sess-restart',
        revision: 1,
        at: 1700000000000,
        kind: 'declare',
        from: null,
        to: CONTRACT,
        reason: '重启前声明的目标契约',
        by: 'model',
      }],
    }), 'utf8');

    // 宿主会话表里**没有** sess-restart（只有另一个活着的会话）→ 只能靠账本认。
    const { ctx, captured } = makeHost({
      get: (id) => (id === 'sess-live' ? { id: 'sess-live', status: 'running' } : undefined),
    });
    const service = await apply(ctx, { stateDir: dir });

    // ★ 这就是「重启」的模拟：本进程没声明过任何契约 → 内存表是空的。
    assert.equal(service.sessions.size, 0, '内存表必须是空的（模拟重启后的状态）');
    assert.ok(captured.route, '状态路由要挂上（webServer 就绪后注册）');

    const res = makeRes();
    await captured.route.handler(
      { method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=sess-restart', headers: { host: 'localhost' } },
      res,
    );

    assert.equal(res.statusCode, 200, '重启后不该再 403 session-not-current');
    const payload = JSON.parse(res.body);
    assert.equal(payload.ok, true);
    assert.equal(payload.sessionId, 'sess-restart');
    assert.equal(payload.contract.objective, CONTRACT.objective, '账本里的契约要取得到');
    assert.equal(payload.revision, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('★ 回归：重启后内存表为空 —— 宿主真实会话表里认得 → 路由 200（账本里没有它）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-restart-host-'));
  try {
    const { ctx, captured } = makeHost({
      get: (id) => (id === 'sess-live' ? { id: 'sess-live', status: 'running' } : undefined),
    });
    const service = await apply(ctx, { stateDir: dir });

    assert.equal(service.sessions.size, 0, '内存表必须是空的（模拟重启后的状态）');
    assert.ok(captured.route, '状态路由要挂上');

    const res = makeRes();
    await captured.route.handler(
      { method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=sess-live', headers: { host: 'localhost' } },
      res,
    );

    assert.equal(res.statusCode, 200, '宿主会话表里有它就该放行');
    const payload = JSON.parse(res.body);
    assert.equal(payload.ok, true);
    assert.equal(payload.sessionId, 'sess-live');
    assert.equal(payload.contract, null, '账本里没有契约就是空契约（不是错误）');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('★ 回归：agents 服务要每次现取（真机缺陷 D —— 挂载之后才出现的会话也要认）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-lazy-agents-'));
  try {
    const live = new Map();
    const { ctx, captured } = makeHost({ get: (id) => live.get(id) });
    await apply(ctx, { stateDir: dir });
    assert.ok(captured.route, '状态路由要挂上');

    // ★ 挂载**之后**宿主才出现这个会话 → 判定时现取 → 认得。
    live.set('sess-late', { id: 'sess-late', status: 'running' });
    const res = makeRes();
    await captured.route.handler(
      { method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=sess-late', headers: { host: 'localhost' } },
      res,
    );
    assert.equal(res.statusCode, 200, 'agents 服务不能被缓存成挂载那一刻的快照');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('★ 安全：编造的 sessionId（宿主没有、账本也没有）→ 仍然 403 session-not-current', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-ghost-'));
  try {
    fs.writeFileSync(path.join(dir, 'ledger.json'), JSON.stringify({
      'sess-restart': [{
        goalId: 'sess-restart',
        revision: 1,
        at: 1700000000000,
        kind: 'declare',
        from: null,
        to: CONTRACT,
        reason: '重启前声明的目标契约',
        by: 'model',
      }],
    }), 'utf8');

    const { ctx, captured } = makeHost({
      get: (id) => (id === 'sess-live' ? { id: 'sess-live', status: 'running' } : undefined),
    });
    const service = await apply(ctx, { stateDir: dir });
    assert.equal(service.sessions.size, 0, '内存表必须是空的（模拟重启后的状态）');

    const res = makeRes();
    await captured.route.handler(
      { method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=sess-ghost', headers: { host: 'localhost' } },
      res,
    );

    assert.equal(res.statusCode, 403, '编造的会话必须拒绝');
    const payload = JSON.parse(res.body);
    assert.equal(payload.ok, false);
    assert.equal(payload.error, 'session-not-current');
    assert.equal(payload.contract, undefined, '拒绝时不能回任何契约内容');
    assert.equal(payload.entries, undefined, '拒绝时不能回任何台账内容');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('★ 安全：宿主没有 agents 服务、账本也没有 → 编造的会话仍然 403', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-no-agents-'));
  try {
    const { ctx, captured } = makeHost(null);
    await apply(ctx, { stateDir: dir });
    assert.ok(captured.route, '状态路由要挂上');

    const res = makeRes();
    await captured.route.handler(
      { method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=sess-ghost', headers: { host: 'localhost' } },
      res,
    );

    assert.equal(res.statusCode, 403, '没有 agents 服务也不能变成「谁都能读」');
    assert.equal(JSON.parse(res.body).error, 'session-not-current');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── Bug A：桌面桥把来源头都剥掉 → 写路由不该再 403 ──────────────────────────
//
// ★ 真机现象：桌面版点「同步目标」→ 按钮变「⚠ 无法同步」。
//   根因：桌面桥转发写请求时把 **origin 与 referer 都剥掉了** →
//   老口径「两个头都缺失 → 拒绝」→ 403 cross-origin。
// ★ 新口径：**Host 是本机回环地址 + 路径在 /api/dsh-goal-contract 下**
//   → 视为本机可信调用放行；带外部来源头的一律仍拒绝。

test('★ Bug A：写路由四种来源形态逐条钉住（本机可信调用放行 / 外部来源仍拒绝）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-buga-'));
  try {
    const ledger = createLedger(memoryLedgerPort());
    const store = createNativeSyncStore({ stateDir: dir, defaultEnabled: false });
    const handler = createStateRouteHandler({ ledger, isKnownSession: () => true, syncStore: store });
    const call = async (sessionId, headers, url = NATIVE_SYNC_ROUTE_PATH) => {
      let text = '';
      const res = { statusCode: 0, setHeader() {}, end(payload) { text = payload; return this; } };
      await handler({
        method: 'POST',
        url,
        headers,
        body: JSON.stringify({ sessionId, enabled: true }),
      }, res);
      return { status: res.statusCode, body: JSON.parse(text) };
    };

    // ① 无任何来源头 + Host=127.0.0.1:PORT + 路径在我们自己的前缀下 → 200
    const local = await call('s-local', { host: '127.0.0.1:55794' });
    assert.equal(local.status, 200, '本机回环 + 自己的路径 → 放行（桌面桥剥掉来源头的真机形态）');
    assert.equal(local.body.nativeSync.enabled, true);
    assert.equal(local.body.nativeSync.source, 'session');

    // ② 带外部 Origin → 403（跨源闸没被拆掉）
    const evil = await call('s-evil', { host: '127.0.0.1:55794', origin: 'http://evil.example' });
    assert.equal(evil.status, 403, '外部站点带 Origin → 仍拒绝');
    assert.equal(evil.body.error, 'cross-origin');

    // ③ Host 头缺失 → 403（不许因为缺头就放行）
    const noHost = await call('s-nohost', {});
    assert.equal(noHost.status, 403, 'Host 头缺失 → 仍拒绝');
    assert.equal(noHost.body.error, 'cross-origin');

    // ④ dsh-app referer → 200（桌面渲染进程来源，老口径不变）
    const desktop = await call('s-desktop', { host: '127.0.0.1:55794', referer: 'dsh-app://app/index.html' });
    assert.equal(desktop.status, 200, '桌面渲染进程来源 → 放行');

    // ⑤ Host 不是回环地址（局域网 IP）→ 403（本机兜底只认回环）
    const lan = await call('s-lan', { host: '192.168.1.20:55794' });
    assert.equal(lan.status, 403, 'Host 不是回环地址 → 仍拒绝');

    // ⑥ Host 是回环地址但**路径不在**我们自己的前缀下 → 403
    const other = await call('s-other', { host: '127.0.0.1:55794' }, '/api/dsh-other/thing');
    assert.equal(other.status, 404, '路径不在本插件前缀下 → 不走本插件的路由（404）');

    // 被拒的三个一个都没写进存储
    assert.deepEqual(store.get('s-evil'), { enabled: false, source: 'default' });
    assert.deepEqual(store.get('s-nohost'), { enabled: false, source: 'default' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('★ Bug A：isLoopbackHost / isTrustedLocalRequest 纯函数逐条钉住', () => {
  // 回环判定：只认 127.0.0.1 / localhost / [::1]（端口随便带）
  assert.equal(isLoopbackHost('127.0.0.1:55794'), true);
  assert.equal(isLoopbackHost('127.0.0.1'), true);
  assert.equal(isLoopbackHost('localhost:55794'), true);
  assert.equal(isLoopbackHost('LOCALHOST:80'), true);
  assert.equal(isLoopbackHost('[::1]:55794'), true);
  assert.equal(isLoopbackHost('0.0.0.0:55794'), false, '0.0.0.0 不是回环');
  assert.equal(isLoopbackHost('192.168.1.20:55794'), false);
  assert.equal(isLoopbackHost('evil.example'), false);
  assert.equal(isLoopbackHost('127.0.0.1.evil.example:80'), false, '像回环的域名不认');
  assert.equal(isLoopbackHost(''), false, 'Host 缺失 → 不认');
  assert.equal(isLoopbackHost(undefined), false);

  // 本机可信调用：回环 Host + 我们的路径
  assert.equal(isTrustedLocalRequest({ headers: { host: '127.0.0.1:55794' }, url: '/api/dsh-goal-contract/native-sync' }), true);
  assert.equal(isTrustedLocalRequest({ headers: { host: 'localhost:55794' }, url: '/api/dsh-goal-contract/state' }), true);
  assert.equal(isTrustedLocalRequest({ headers: { host: '127.0.0.1:55794' }, url: '/api/dsh-goal-contract' }), true);
  assert.equal(isTrustedLocalRequest({ headers: { host: '127.0.0.1:55794' }, url: '/api/dsh-goal-contract/x?y=1' }), true);
  assert.equal(isTrustedLocalRequest({ headers: { host: '127.0.0.1:55794' }, url: '/api/dsh-goal-contract-evil/x' }), false, '前缀边界要严');
  assert.equal(isTrustedLocalRequest({ headers: { host: '127.0.0.1:55794' }, url: '/other' }), false);
  assert.equal(isTrustedLocalRequest({ headers: { host: '127.0.0.1:55794' } }), false, '没有路径 → 不认');
  assert.equal(isTrustedLocalRequest({ headers: {}, url: '/api/dsh-goal-contract/state' }), false, 'Host 缺失 → 不认');
  assert.equal(isTrustedLocalRequest({ headers: { host: 'evil.example' }, url: '/api/dsh-goal-contract/state' }), false);
});

test('★ Bug B：写入 session X 后读状态 → nativeSync 是这个会话自己的（enabled / source=session）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-bugb-'));
  try {
    const ledger = createLedger(memoryLedgerPort());
    const store = createNativeSyncStore({ stateDir: dir, defaultEnabled: false });
    const handler = createStateRouteHandler({ ledger, isKnownSession: () => true, syncStore: store });

    // ① 写入（桌面桥形态：来源头全被剥掉 → 现在也放行）
    let text = '';
    const writeRes = { statusCode: 0, setHeader() {}, end(payload) { text = payload; return this; } };
    await handler({
      method: 'POST',
      url: NATIVE_SYNC_ROUTE_PATH,
      headers: { host: '127.0.0.1:55794' },
      body: JSON.stringify({ sessionId: 'sess-x', enabled: true }),
    }, writeRes);
    assert.equal(writeRes.statusCode, 200, '写入要成功');

    // ② 立刻读状态 → 必须是**这个会话**的开关（以前漏传 sessionId → 读回默认值）
    text = '';
    const readRes = { statusCode: 0, end(payload) { text = payload; return this; } };
    await handler({
      method: 'GET',
      url: '/api/dsh-goal-contract/state?sessionId=sess-x',
      headers: { host: '127.0.0.1:55794' },
    }, readRes);
    assert.equal(readRes.statusCode, 200);
    const payload = JSON.parse(text);
    assert.equal(payload.nativeSync.enabled, true);
    assert.equal(payload.nativeSync.source, 'session',
      '写进去的会话开关必须读得回来（source=session，不是 default）');
    assert.equal(payload.nativeSync.available, true);
    // ★ 这个处理器**没接** sync 函数（syncNativeGoal 为空）→ 如实报降级，
    //   绝不许把「没建成原生目标」说成「已同步」。
    assert.equal(payload.nativeSync.lastSync.status, 'degraded',
      '没接同步通道时要如实报降级（不许假称已同步）');
    assert.equal(payload.nativeSync.lastSync.reason, 'sync-unavailable');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('★ 状态路由 payload：带 sources（主代理 / 子代理 / 未知），并合并相关会话的记录', async () => {
  const ledger = createLedger(memoryLedgerPort());
  await ledger.append({
    goalId: 's-root', revision: 1, at: 1000, kind: 'declare', from: null, to: CONTRACT,
    reason: '主代理声明', by: 'model',
  });
  await ledger.append({
    goalId: 's-child', revision: 1, at: 2000, kind: 'declare', from: null, to: CONTRACT,
    reason: '子代理声明', by: 'model',
  });
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: () => true,
    // 子代理会话被认成「属于主代理」。
    describeSession: (id) => (id === 's-root'
      ? { role: 'root', label: '队长', parentLabel: '' }
      : (id === 's-child'
        ? { role: 'member', label: 'ui2', parentLabel: '队长' }
        : { role: 'unknown', label: '', parentLabel: '' })),
    listRelatedSessions: (id) => (id === 's-root' ? ['s-child'] : []),
  });
  let text = '';
  const res = { statusCode: 0, end(payload) { text = payload; return this; } };
  await handler({ method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=s-root', headers: { host: 'x' } }, res);
  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(text);
  assert.equal(payload.entries.length, 2, '主代理与子代理的记录都要在台账里');
  assert.deepEqual(payload.sources['s-root'], { role: 'root', label: '队长', parentLabel: '' });
  assert.deepEqual(payload.sources['s-child'], { role: 'member', label: 'ui2', parentLabel: '队长' });
});

test('★ buildSources：形状不对 / 原型链上的键 → 一律降级（不许污染原型）', () => {
  assert.deepEqual(buildSources(null), {});
  assert.deepEqual(buildSources('oops'), {});
  assert.deepEqual(buildSources([]), {});
  assert.deepEqual(buildSources({ s1: { role: 'root', label: '队长', parentLabel: '' } }), {
    s1: { role: 'root', label: '队长', parentLabel: '' },
  });
  assert.deepEqual(buildSources({ s1: { role: 'wat', label: 1 } }), {
    s1: { role: 'unknown', label: '', parentLabel: '' },
  });
  const polluted = buildSources({ __proto__: { role: 'root' }, s1: { role: 'member', label: 'ui2', parentLabel: '队长' } });
  assert.equal(Object.getPrototypeOf(polluted), Object.prototype, '原型不许被改');
  assert.equal(polluted.s1.role, 'member');
});

test('★ 二审配置写路由：只收 POST、请求体字段在白名单里、值要合法', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const saved = [];
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: () => true,
    updateCriticConfig: (patch) => {
      saved.push(patch);
      return { enabled: true, provider: 'deepseek-account', model: patch.model, timeoutMs: 15000, rounds: patch.rounds };
    },
  });
  const call = async (method, body, headers) => {
    let text = '';
    const res = { statusCode: 0, setHeader() {}, end(payload) { text = payload; return this; } };
    await handler({
      method,
      url: CRITIC_CONFIG_ROUTE_PATH,
      headers: { host: '127.0.0.1:55794', ...headers },
      body,
    }, res);
    return { status: res.statusCode, body: JSON.parse(text) };
  };

  const ok = await call('POST', JSON.stringify({ model: 'deepseek-flash', rounds: 5 }), {});
  assert.equal(ok.status, 200, '本机可信调用 → 放行');
  assert.equal(ok.body.critic.model, 'deepseek-flash');
  assert.equal(ok.body.critic.rounds, 5);
  assert.deepEqual(saved, [{
    provider: '',
    model: 'deepseek-flash',
    reasoningEffort: '',
    fallback: null,
    rounds: 5,
  }]);

  const get = await call('GET', undefined, {});
  assert.equal(get.status, 405, '只收 POST');

  const evil = await call('POST', JSON.stringify({ model: 'x', rounds: 1 }), { origin: 'http://evil.example' });
  assert.equal(evil.status, 403, '外部来源 → 仍拒绝');

  const extra = await call('POST', JSON.stringify({ model: 'x', rounds: 1, extra: 1 }), {});
  assert.equal(extra.status, 400, '多余字段 → 400');

  const badRounds = await call('POST', JSON.stringify({ model: 'x', rounds: 0 }), {});
  assert.equal(badRounds.status, 400, '轮数非法 → 400');

  // 纯函数口径
  assert.equal(parseCriticConfigRequestBody(JSON.stringify({ model: 'm', rounds: 3 })).ok, true);
  assert.equal(parseCriticConfigRequestBody(JSON.stringify({ model: '', rounds: 3 })).ok, false);
  assert.equal(parseCriticConfigRequestBody(JSON.stringify({ model: 'm', rounds: 1.5 })).ok, false);
  assert.equal(parseCriticConfigRequestBody(JSON.stringify({ model: 'm' })).ok, false);
  assert.equal(parseCriticConfigRequestBody('nope').ok, false);
});

test('★ 二审配置写路由：新的三件套 + 兜底都认（旧的只传 model/rounds 也照样能用）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const saved = [];
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: () => true,
    updateCriticConfig: (patch) => {
      saved.push(patch);
      return { enabled: true, ...patch };
    },
  });
  const res = { statusCode: 0, setHeader() {}, end(payload) { this.payload = payload; return this; } };
  await handler({
    method: 'POST',
    url: CRITIC_CONFIG_ROUTE_PATH,
    headers: { host: '127.0.0.1:55794' },
    body: JSON.stringify({
      provider: 'deepseek-account',
      model: 'deepseek-flash',
      reasoningEffort: 'high',
      fallback: { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: '' },
      rounds: 5,
    }),
  }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(saved[0], {
    provider: 'deepseek-account',
    model: 'deepseek-flash',
    reasoningEffort: 'high',
    fallback: { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: '' },
    rounds: 5,
  });
  // 兜底里塞了不认识字段 → 400。
  const bad = { statusCode: 0, setHeader() {}, end() {} };
  await handler({
    method: 'POST',
    url: CRITIC_CONFIG_ROUTE_PATH,
    headers: { host: '127.0.0.1:55794' },
    body: JSON.stringify({ model: 'm', rounds: 3, fallback: { nope: 1 } }),
  }, bad);
  assert.equal(bad.statusCode, 400, '兜底里的野字段 → 400');
});

test('★ 模型清单路由：读得到就回清单；读不到就回空清单 + error（200，不抛）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const call = async (modelCatalog, method = 'POST') => {
    let text = '';
    const res = { statusCode: 0, setHeader() {}, end(payload) { text = payload; return this; } };
    await handler({
      method,
      url: MODEL_CATALOG_ROUTE_PATH,
      headers: { host: '127.0.0.1:55794' },
    }, res);
    return { status: res.statusCode, body: JSON.parse(text) };
  };
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: () => true,
    modelCatalog: async () => ({
      providers: [{
        id: 'deepseek-account',
        models: [{
          id: 'deepseek-flash',
          name: 'DeepSeek Flash',
          efforts: [{ id: 'low', name: '低' }],
          defaultEffort: 'low',
        }],
      }],
    }),
  });
  const ok = await call();
  assert.equal(ok.status, 200, '清单读得到 → 200');
  assert.equal(ok.body.providers.length, 1);
  assert.equal(ok.body.providers[0].id, 'deepseek-account');
  assert.deepEqual(ok.body.providers[0].models[0].efforts, [{ id: 'low', name: '低' }]);
  assert.equal(ok.body.providers[0].models[0].defaultEffort, 'low');

  // ctx.llm 不可用（抛错）→ 200 + 空清单 + error=llm-unavailable（**不 500、不抛**）。
  const broken = createStateRouteHandler({
    ledger,
    isKnownSession: () => true,
    modelCatalog: async () => { throw new Error('没有 llm 服务'); },
  });
  let text = '';
  const res = { statusCode: 0, setHeader() {}, end(payload) { text = payload; return this; } };
  await broken({ method: 'POST', url: MODEL_CATALOG_ROUTE_PATH, headers: { host: '127.0.0.1:55794' } }, res);
  assert.equal(res.statusCode, 200, '读不到清单也回 200');
  const payload = JSON.parse(text);
  assert.deepEqual(payload.providers, []);
  assert.equal(payload.error, 'llm-unavailable');

  // 清单规整函数：形状不对 → 空清单 + error。
  assert.deepEqual(buildModelCatalogPayload(null), { ok: true, providers: [], error: 'llm-unavailable' });
  assert.deepEqual(buildModelCatalogPayload({ providers: 'x' }), { ok: true, providers: [], error: 'llm-unavailable' });
  assert.deepEqual(emptyModelCatalogPayload(), { ok: true, providers: [], error: 'llm-unavailable' });
});

test('★ 读模型清单：listProviders / listModels / resolveModelInfo 三次都接线；某个模型查不到元数据也照样列出来', async () => {
  const calls = [];
  const catalog = await readModelCatalogFrom({
    listProviders: () => {
      calls.push('listProviders');
      return [{ id: 'p1' }];
    },
    listModels: async (providerId) => {
      calls.push(`listModels:${providerId}`);
      return [{ id: 'm1', name: 'M1' }, { id: 'm2' }];
    },
    resolveModelInfo: async (providerId, modelId) => {
      calls.push(`resolveModelInfo:${providerId}/${modelId}`);
      if (modelId === 'm2') throw new Error('查不到元数据');
      return { reasoning: { efforts: [{ id: 'high', name: '高' }], defaultEffort: 'high' } };
    },
  });
  assert.deepEqual(calls, [
    'listProviders',
    'listModels:p1',
    'resolveModelInfo:p1/m1',
    'resolveModelInfo:p1/m2',
  ]);
  assert.equal(catalog.providers.length, 1);
  assert.equal(catalog.providers[0].models.length, 2, '查不到元数据的模型**照样列出来**');
  assert.deepEqual(catalog.providers[0].models[0].efforts, [{ id: 'high', name: '高' }]);
  assert.equal(catalog.providers[0].models[0].defaultEffort, 'high');
  assert.deepEqual(catalog.providers[0].models[1].efforts, []);
  assert.equal(catalog.providers[0].models[1].defaultEffort, undefined, '没有默认强度就不写这个字段');
  // 宿主没有 llm 服务 → 抛错（由调用方降级成空清单）。
  await assert.rejects(() => readModelCatalogFrom(null), /llm/);
});

test('★ 二审配置落盘：旧配置读得到；保存后升级成四类字段', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-critic-'));
  try {
    // 旧形状：只有 enabled/provider/model/timeoutMs/rounds。
    fs.writeFileSync(path.join(dir, 'critic-config.json'), JSON.stringify({
      enabled: true,
      provider: 'deepseek-account',
      model: 'deepseek-flash',
      timeoutMs: 15000,
      rounds: 10,
    }), 'utf8');
    const legacy = readCriticOverride(dir);
    assert.equal(legacy.model, 'deepseek-flash', '旧配置照样读得到');
    assert.equal(legacy.rounds, 10);
    assert.equal(legacy.reasoningEffort, undefined, '旧配置没有强度这一项');
    // ★★★ 2026-12-08：盘上写了 enabled:true 就必须能读回来。
    //   以前读函数不解析 enabled ⇒ 每次重挂载回落到宿主默认 false（用户报障「审法自己回退」）。
    assert.equal(legacy.enabled, true, '盘上的开关必须读得回来（否则重启就回退）');

    // 保存 → 升级成新形状（服务商 / 模型 / 思考强度 / 兜底 / 轮数）。
    assert.equal(writeCriticOverride(dir, {
      provider: 'deepseek-account',
      model: 'deepseek-flash',
      reasoningEffort: 'high',
      fallback: { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: '' },
      rounds: 10,
    }), true);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'critic-config.json'), 'utf8'));
    assert.deepEqual(saved, {
      // ★★★ 2026-12-08：**不带 enabled 的保存不许把它抹掉**（本函数是整份覆盖）。
      //   盘上原本 enabled:true，这次 patch 没给 enabled ⇒ 必须沿用现值。
      enabled: true,
      provider: 'deepseek-account',
      model: 'deepseek-flash',
      reasoningEffort: 'high',
      fallback: { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: '' },
      rounds: 10,
    });
    const reread = readCriticOverride(dir);
    assert.equal(reread.reasoningEffort, 'high');
    assert.equal(reread.fallback.model, 'deepseek-chat');
    assert.equal(reread.enabled, true, '改完别的参数，开关还在');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── 开关打开即建原生目标（用户真机反馈的那一条） ──────────────────────────────
//
// ★ 用户原话：「我点了同步目标，它就直接显示已同步，它不会挂一个 DSH 原生的目标横幅出来，
//   正常，我们的期望不是点了之后，DSH 原生的目标横幅就会显示我们的目标选项卡里面的目标吗」
//
// ★ 根因：写路由以前**只写开关**（native-sync.json），没有任何人去建原生目标 ——
//   真正建/改原生目标的 `nativeSync.sync(...)` 只在 goal_lifecycle 工具里被调用过。
//   现在写路由接上了它：用**这个会话账本里的 objective** 建/改原生目标，
//   并把**真实结果**（syncStatus / syncReason / syncMessage）回给面板。

test('★ 写路由：开关打开 → 真的建原生目标（create 调 1 次，objective = 账本里的原文；响应带 syncStatus）', async () => {
  const dir = tempStateDir();
  const ledger = createLedger(memoryLedgerPort());
  await ledger.append({
    goalId: 's1', revision: 1, at: 1000, kind: 'declare', from: null, to: CONTRACT,
    reason: '首次声明目标契约', by: 'model',
  });
  const store = createNativeSyncStore({ stateDir: dir, defaultEnabled: false });
  const calls = { create: 0, edit: 0, resume: 0, clear: 0, pause: 0, complete: 0 };
  const createdObjectives = [];
  const goals = {
    goal: null,
    get() { return this.goal; },
    create(agent, payload) {
      calls.create += 1;
      createdObjectives.push(payload?.objective ?? '');
      this.goal = {
        id: 'g1', phase: 'active', objective: payload?.objective ?? '',
        revision: 1, roundsStarted: 0, activation: 'armed',
      };
      return this.goal;
    },
    edit(agent, ref, payload) {
      calls.edit += 1;
      this.goal = {
        ...(this.goal ?? {}), objective: payload?.objective ?? '',
        revision: (this.goal?.revision ?? 0) + 1,
      };
      return this.goal;
    },
    resume(agent, ref) {
      calls.resume += 1;
      this.goal = { ...(this.goal ?? {}), phase: 'active' };
      return this.goal;
    },
    clear() { calls.clear += 1; },
    pause() { calls.pause += 1; },
    complete() { calls.complete += 1; },
  };
  const agents = {
    // ★ 宿主 agents 服务只有 get/list（**没有 roots**）；活着的 agent 带会话头。
    get(id) {
      if (id !== 's1') return null;
      return { id: 's1', session: { header: { id: 's1', version: 4, createdAt: 0, isSeeded: false, delegationDepth: 0 } } };
    },
    list() { return [{ id: 's1' }]; },
  };
  const nativeSync = createNativeGoalSync({
    goals,
    agents,
    logger: { warn() {}, debug() {}, info() {} },
    enabled: false,
    sessionEnabled: (id) => {
      const state = store.get(id);
      return state.source === 'session' ? state.enabled : null;
    },
  });
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: () => true,
    syncStore: store,
    syncNativeGoal: (arg) => nativeSync.sync(arg),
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
  assert.equal(calls.create, 1, '开关打开 → 真的建一次原生目标（不是只写开关）');
  assert.deepEqual(createdObjectives, [CONTRACT.objective], '建目标用的就是账本里的 objective 原文');
  assert.equal(body.syncStatus, 'created', '响应要带上这次同步的真实结果');
  assert.equal(body.syncReason, '');
  assert.match(body.syncMessage, /已同步到原生目标/);
  assert.equal(body.nativeSync.enabled, true);
});

test('★ 写路由：账本里没有目标契约 → 不许建空目标（create 调 0 次，如实说「还没声明目标」）', async () => {
  const dir = tempStateDir();
  const ledger = createLedger(memoryLedgerPort());
  const store = createNativeSyncStore({ stateDir: dir, defaultEnabled: false });
  const calls = { create: 0, edit: 0, resume: 0, clear: 0, pause: 0, complete: 0 };
  const goals = {
    goal: null,
    get() { return this.goal; },
    create() { calls.create += 1; },
    edit() { calls.edit += 1; },
    resume() { calls.resume += 1; },
    clear() { calls.clear += 1; },
    pause() { calls.pause += 1; },
    complete() { calls.complete += 1; },
  };
  const agents = {
    // ★ 宿主 agents 服务只有 get/list（**没有 roots**）；活着的 agent 带会话头。
    get(id) {
      if (id !== 's1') return null;
      return { id: 's1', session: { header: { id: 's1', version: 4, createdAt: 0, isSeeded: false, delegationDepth: 0 } } };
    },
    list() { return [{ id: 's1' }]; },
  };
  const nativeSync = createNativeGoalSync({
    goals,
    agents,
    logger: { warn() {}, debug() {}, info() {} },
    enabled: false,
    sessionEnabled: (id) => {
      const state = store.get(id);
      return state.source === 'session' ? state.enabled : null;
    },
  });
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: () => true,
    syncStore: store,
    syncNativeGoal: (arg) => nativeSync.sync(arg),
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
  assert.equal(calls.create, 0, '没有目标契约 → 不许造空目标');
  assert.equal(calls.edit, 0);
  assert.equal(body.syncStatus, 'skipped');
  assert.equal(body.syncReason, 'no-contract');
  assert.equal(body.syncMessage, '还没声明目标，无法同步', '要如实说明「还没声明目标」');
  assert.equal(body.nativeSync.enabled, true, '开关本身还是写成功了');
});

test('★ 写路由：开关关闭 → 只关开关（clear / pause / complete 各 0 次，不删也不暂停）', async () => {
  const dir = tempStateDir();
  const ledger = createLedger(memoryLedgerPort());
  await ledger.append({
    goalId: 's1', revision: 1, at: 1000, kind: 'declare', from: null, to: CONTRACT,
    reason: '首次声明目标契约', by: 'model',
  });
  const store = createNativeSyncStore({ stateDir: dir, defaultEnabled: false });
  const calls = { create: 0, edit: 0, resume: 0, clear: 0, pause: 0, complete: 0 };
  const goals = {
    goal: null,
    get() { return this.goal; },
    create(agent, payload) {
      calls.create += 1;
      this.goal = {
        id: 'g1', phase: 'active', objective: payload?.objective ?? '',
        revision: 1, roundsStarted: 0, activation: 'armed',
      };
      return this.goal;
    },
    edit() { calls.edit += 1; },
    resume() { calls.resume += 1; },
    clear() { calls.clear += 1; },
    pause() { calls.pause += 1; },
    complete() { calls.complete += 1; },
  };
  const agents = {
    // ★ 宿主 agents 服务只有 get/list（**没有 roots**）；活着的 agent 带会话头。
    get(id) {
      if (id !== 's1') return null;
      return { id: 's1', session: { header: { id: 's1', version: 4, createdAt: 0, isSeeded: false, delegationDepth: 0 } } };
    },
    list() { return [{ id: 's1' }]; },
  };
  const nativeSync = createNativeGoalSync({
    goals,
    agents,
    logger: { warn() {}, debug() {}, info() {} },
    enabled: false,
    sessionEnabled: (id) => {
      const state = store.get(id);
      return state.source === 'session' ? state.enabled : null;
    },
  });
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: () => true,
    syncStore: store,
    syncNativeGoal: (arg) => nativeSync.sync(arg),
  });
  const call = async (enabled) => {
    let text = '';
    const res = { statusCode: 0, setHeader() {}, end(payload) { text = payload; return this; } };
    await handler({
      method: 'POST',
      url: NATIVE_SYNC_ROUTE_PATH,
      headers: { host: '127.0.0.1:55794' },
      body: JSON.stringify({ sessionId: 's1', enabled }),
    }, res);
    return { status: res.statusCode, body: JSON.parse(text) };
  };

  const on = await call(true);
  assert.equal(on.status, 200);
  assert.equal(calls.create, 1, '先打开 → 建一个原生目标');
  const before = { ...calls };

  const off = await call(false);
  assert.equal(off.status, 200);
  assert.equal(off.body.nativeSync.enabled, false, '开关确实关了');
  assert.equal(off.body.syncStatus, 'disabled');
  assert.equal(calls.clear, 0, '关同步**不许**删除已有原生目标');
  assert.equal(calls.pause, 0, '关同步**不许**暂停已有原生目标');
  assert.equal(calls.complete, 0, '关同步**不许**完成已有原生目标');
  assert.equal(calls.create, before.create, '关开关这一次不许再建 / 改原生目标');
  assert.equal(calls.edit, before.edit);
  assert.equal(calls.resume, before.resume);
});

test('★ 写路由：sync 抛错 → 开关照常写成功，但响应标 degraded + 原因（不许假称已同步）', async () => {
  const dir = tempStateDir();
  const ledger = createLedger(memoryLedgerPort());
  await ledger.append({
    goalId: 's1', revision: 1, at: 1000, kind: 'declare', from: null, to: CONTRACT,
    reason: '首次声明目标契约', by: 'model',
  });
  const store = createNativeSyncStore({ stateDir: dir, defaultEnabled: false });
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: () => true,
    syncStore: store,
    syncNativeGoal: async () => { throw new Error('原生目标服务炸了'); },
    logger: { warn() {}, debug() {} },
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

  assert.equal(res.statusCode, 200, '写开关照常成功（失败不许连累开关写入）');
  assert.equal(body.nativeSync.enabled, true, '开关确实写进去了');
  assert.equal(body.syncStatus, 'degraded');
  assert.match(body.syncMessage, /原生目标联动降级/, '要如实说降级');
  assert.match(body.syncMessage, /原生目标服务炸了/, '降级要把原因带出来');
});

test('★ 写路由：宿主没有 goals 服务 → 降级 + 原因（开关照常写成功）', async () => {
  const dir = tempStateDir();
  const ledger = createLedger(memoryLedgerPort());
  await ledger.append({
    goalId: 's1', revision: 1, at: 1000, kind: 'declare', from: null, to: CONTRACT,
    reason: '首次声明目标契约', by: 'model',
  });
  const store = createNativeSyncStore({ stateDir: dir, defaultEnabled: false });
  const nativeSync = createNativeGoalSync({
    goals: () => null,
    agents: () => null,
    logger: { warn() {}, debug() {}, info() {} },
    enabled: false,
    sessionEnabled: (id) => {
      const state = store.get(id);
      return state.source === 'session' ? state.enabled : null;
    },
  });
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: () => true,
    syncStore: store,
    syncNativeGoal: (arg) => nativeSync.sync(arg),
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
  assert.equal(body.nativeSync.enabled, true);
  assert.equal(body.syncStatus, 'degraded');
  assert.match(body.syncMessage, /goals 服务/, '要如实说「宿主没有 goals 服务」');
});

test('★ 写路由：子代理会话 → 如实跳过（skipped / not-root-agent），不建原生目标', async () => {
  const dir = tempStateDir();
  const ledger = createLedger(memoryLedgerPort());
  await ledger.append({
    goalId: 's2', revision: 1, at: 1000, kind: 'declare', from: null, to: CONTRACT,
    reason: '子代理声明目标契约', by: 'model',
  });
  const store = createNativeSyncStore({ stateDir: dir, defaultEnabled: false });
  const calls = { create: 0 };
  const goals = {
    goal: null,
    get() { return this.goal; },
    create() { calls.create += 1; },
  };
  const agents = {
    // ★ s2 的会话头标了 origin=subagent → 它是子代理会话（用户拍板：只主会话建原生目标）。
    get(id) {
      if (id !== 's2') return null;
      return { id: 's2', session: { header: { id: 's2', version: 4, createdAt: 0, isSeeded: false, origin: 'subagent', parentSession: 'session-s1', delegationDepth: 1 } } };
    },
    list() { return []; },
  };
  const nativeSync = createNativeGoalSync({
    goals,
    agents,
    logger: { warn() {}, debug() {}, info() {} },
    enabled: false,
    sessionEnabled: (id) => {
      const state = store.get(id);
      return state.source === 'session' ? state.enabled : null;
    },
  });
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: () => true,
    syncStore: store,
    syncNativeGoal: (arg) => nativeSync.sync(arg),
  });
  let text = '';
  const res = { statusCode: 0, setHeader() {}, end(payload) { text = payload; return this; } };
  await handler({
    method: 'POST',
    url: NATIVE_SYNC_ROUTE_PATH,
    headers: { host: '127.0.0.1:55794' },
    body: JSON.stringify({ sessionId: 's2', enabled: true }),
  }, res);
  const body = JSON.parse(text);

  assert.equal(res.statusCode, 200);
  assert.equal(calls.create, 0, '子代理会话不建原生目标');
  assert.equal(body.syncStatus, 'skipped');
  assert.equal(body.syncReason, 'not-root-agent');
  assert.equal(body.syncMessage, '子代理会话不建原生目标');
});

test('★ 建好目标后：下一次读状态就能读到刚建的原生目标（phase / objective / revision）', async () => {
  const dir = tempStateDir();
  const ledger = createLedger(memoryLedgerPort());
  await ledger.append({
    goalId: 's1', revision: 1, at: 1000, kind: 'declare', from: null, to: CONTRACT,
    reason: '首次声明目标契约', by: 'model',
  });
  const store = createNativeSyncStore({ stateDir: dir, defaultEnabled: false });
  const goals = {
    goal: null,
    get() { return this.goal; },
    create(agent, payload) {
      this.goal = {
        id: 'g1', phase: 'active', objective: payload?.objective ?? '',
        revision: 1, roundsStarted: 0, activation: 'armed',
      };
      return this.goal;
    },
  };
  const agents = {
    // ★ 宿主 agents 服务只有 get/list（**没有 roots**）；活着的 agent 带会话头。
    get(id) {
      if (id !== 's1') return null;
      return { id: 's1', session: { header: { id: 's1', version: 4, createdAt: 0, isSeeded: false, delegationDepth: 0 } } };
    },
    list() { return [{ id: 's1' }]; },
  };
  const nativeSync = createNativeGoalSync({
    goals,
    agents,
    logger: { warn() {}, debug() {}, info() {} },
    enabled: false,
    sessionEnabled: (id) => {
      const state = store.get(id);
      return state.source === 'session' ? state.enabled : null;
    },
  });
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: () => true,
    syncStore: store,
    syncNativeGoal: (arg) => nativeSync.sync(arg),
    nativeGoalState: (sessionId, objective) => nativeSync.readState({ agentId: sessionId, objective }),
  });
  let text = '';
  const writeRes = { statusCode: 0, setHeader() {}, end(payload) { text = payload; return this; } };
  await handler({
    method: 'POST',
    url: NATIVE_SYNC_ROUTE_PATH,
    headers: { host: '127.0.0.1:55794' },
    body: JSON.stringify({ sessionId: 's1', enabled: true }),
  }, writeRes);
  assert.equal(writeRes.statusCode, 200);
  assert.equal(JSON.parse(text).syncStatus, 'created');

  text = '';
  const readRes = { statusCode: 0, end(payload) { text = payload; return this; } };
  await handler({
    method: 'GET',
    url: '/api/dsh-goal-contract/state?sessionId=s1',
    headers: { host: '127.0.0.1:55794' },
  }, readRes);
  const payload = JSON.parse(text);
  assert.equal(readRes.statusCode, 200);
  assert.ok(payload.nativeGoal, '重读状态要能读到刚建的原生目标');
  assert.equal(payload.nativeGoal.phase, 'active');
  assert.equal(payload.nativeGoal.objective, CONTRACT.objective);
  assert.equal(payload.nativeGoal.revision, 1);
  assert.equal(payload.nativeSync.lastSync, null, '建成了 → 没有失败理由要透出');
});

// ── 看板目标状态（active / complete / paused）与反向同步 ─────────────────────
//
// ★ 用户原话：「如果目标是完结了呢？也应该同步过来才对吧？」
//   原生目标那边 complete / paused / blocked 时，看板显示的状态要跟着变
//   （**不许继续显示「驱动已开」**），但账本里的记录一个字都不改。

test('★ buildGoalStatus：账本状态为准；原生侧 complete/paused/blocked 反向同步（账本不被覆盖）', () => {
  // 账本是进行中、原生侧已完成 → 看板显示「已完成」，但 boardState 仍原样带着。
  const nativeDone = buildGoalStatus({ boardState: 'active', nativeState: 'complete' });
  assert.equal(nativeDone.state, 'complete', '原生侧完成了 → 看板显示已完成');
  assert.equal(nativeDone.boardState, 'active', '账本状态不被覆盖');
  assert.equal(nativeDone.nativeState, 'complete');
  assert.equal(nativeDone.source, 'native');

  // 原生侧暂停 / 阻塞 → 看板显示「已暂停」。
  assert.equal(buildGoalStatus({ boardState: 'active', nativeState: 'paused' }).state, 'paused');
  assert.equal(buildGoalStatus({ boardState: 'active', nativeState: 'blocked' }).state, 'paused');

  // 账本已完成 → 以账本为准（即使原生侧还在 active，也不许显示进行中）。
  const boardDone = buildGoalStatus({ boardState: 'complete', nativeState: 'active', at: 1000, reason: '做完了' });
  assert.equal(boardDone.state, 'complete');
  assert.equal(boardDone.source, 'ledger');
  assert.equal(boardDone.at, 1000);
  assert.equal(boardDone.reason, '做完了');

  // 形状不对 / 白名单外的值 → 降级成「进行中」，**不许炸**。
  assert.equal(buildGoalStatus(null).state, 'active');
  assert.equal(buildGoalStatus('oops').state, 'active');
  assert.equal(buildGoalStatus({ boardState: 'weird' }).state, 'active');
  assert.equal(buildGoalStatus({ boardState: 'complete', nativeState: 'weird' }).nativeState, '');
  assert.equal(buildGoalStatus({}).by, 'unknown', '来源拿不到就是 unknown（不许瞎猜）');
});

test('★ 状态路由 payload：带 goalStatus（账本归约 + 原生侧反向同步）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  await ledger.append({
    goalId: 's1', revision: 1, at: 1000, kind: 'declare', from: null, to: CONTRACT,
    reason: '首次声明目标契约', by: 'model', state: 'active',
  });
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: () => true,
    // ★ 原生目标那边**已经完成**了。
    nativeGoalState: () => ({ phase: 'complete', roundsStarted: 7, activation: 'disarmed', mismatch: false }),
  });
  let body = '';
  const res = { statusCode: 0, end(payload) { body = payload; return this; } };
  await handler({ method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=s1', headers: {} }, res);
  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(body);
  assert.ok(payload.goalStatus, 'payload 里要带看板目标状态');
  assert.equal(payload.goalStatus.state, 'complete', '原生 phase=complete → 看板状态是已完成');
  assert.equal(payload.goalStatus.nativeState, 'complete');
  assert.equal(payload.goalStatus.boardState, 'active', '账本状态不被覆盖');
});

test('★ 状态路由：账本里标了完成 → 看板状态已完成，带完成时刻与原因', async () => {
  const ledger = createLedger(memoryLedgerPort());
  await ledger.append({
    goalId: 's1', revision: 1, at: 1000, kind: 'declare', from: null, to: CONTRACT,
    reason: '首次声明目标契约', by: 'model', state: 'active',
  });
  await ledger.append({
    goalId: 's1', revision: 1, at: 2500, kind: 'complete', from: CONTRACT, to: CONTRACT,
    reason: '面板做完了，验收通过', by: 'root', state: 'complete',
  });
  const handler = createStateRouteHandler({ ledger, isKnownSession: () => true });
  let body = '';
  const res = { statusCode: 0, end(payload) { body = payload; return this; } };
  await handler({ method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=s1', headers: {} }, res);
  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(body);
  assert.equal(payload.goalStatus.state, 'complete');
  assert.equal(payload.goalStatus.at, 2500, '要带完成时刻');
  assert.equal(payload.goalStatus.reason, '面板做完了，验收通过', '要带完成原因');
  assert.equal(payload.goalStatus.by, 'root');
  assert.equal(payload.goalStatus.source, 'ledger');
});

test('★ 状态路由：还没声明目标的会话 → 状态是进行中（不是空白、不是已完成）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const handler = createStateRouteHandler({ ledger, isKnownSession: () => true });
  let body = '';
  const res = { statusCode: 0, end(payload) { body = payload; return this; } };
  await handler({ method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=s1', headers: {} }, res);
  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(body);
  assert.equal(payload.goalStatus.state, 'active');
  assert.equal(payload.goalStatus.at, null);
  assert.equal(payload.goalStatus.reason, '');
});

// ── 2026-11-09：勾选写回 → 刷新读回，端到端（用户看到的症状在这条链上）──────
//
// ★ 为什么必须有这条：单测「写进账本的 text 是契约原文」只证明了一半 ——
//   用户真正看到的是**刷新后**面板按账本归约出来的勾选态。所以这里走完整的
//   POST（写回，客户端故意传错文本）→ GET（刷新读回）→ 归约 三步。
test('★★ 状态路由端到端：勾选写回（客户端传错文本）→ 刷新读回来仍是已勾选', async () => {
  const contract = {
    objective: '把看板做对',
    allow: [],
    deny: [],
    acceptance: ['跑通测试套件（node --test）'],
  };
  const ledger = createLedger(memoryLedgerPort());
  await ledger.append({
    goalId: 's1',
    revision: 0,
    at: 1700000000000,
    kind: 'declare',
    from: emptyContract(),
    to: contract,
    reason: '用例前置：初始声明',
    by: 'model',
  });
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: () => true,
    logger: { debug() {}, warn() {}, info() {}, error() {} },
  });
  // ① 写回：客户端手里的文本与契约**不一致**（真机上就是这么对不上的）
  let writeBody = '';
  const writeRes = { statusCode: 0, end(value) { writeBody = value; return this; } };
  await handler({
    method: 'POST',
    url: STATE_ROUTE_PATH,
    headers: { host: '127.0.0.1:50308', origin: 'http://127.0.0.1:50308' },
    body: JSON.stringify({
      op: 'acceptance',
      sessionId: 's1',
      index: 0,
      text: '跑通测试套件',
      checked: true,
    }),
  }, writeRes);
  assert.equal(writeRes.statusCode, 200, `写回必须成功（实际 body：${writeBody}）`);
  // ② 刷新读回（面板重开时走的就是这条 GET）
  let readBody = '';
  const readRes = { statusCode: 0, end(value) { readBody = value; return this; } };
  await handler({
    method: 'GET',
    url: `${STATE_ROUTE_PATH}?sessionId=s1`,
    headers: { host: '127.0.0.1:50308', origin: 'http://127.0.0.1:50308' },
  }, readRes);
  assert.equal(readRes.statusCode, 200, `读回必须成功（实际 body：${readBody}）`);
  const payload = JSON.parse(readBody);
  const entries = Array.isArray(payload.entries) ? payload.entries : [];
  const lastAccept = [...entries].reverse().find((entry) => entry?.kind === 'accept');
  assert.ok(lastAccept, '★ 读回来的条目里必须有那条 accept');
  assert.equal(
    lastAccept.accept.text,
    contract.acceptance[0],
    '★ 账本里存的必须是契约原文（写客户端那份就永远归约不上）',
  );
  // ③ 归约（面板就是这么算 ✅ 的）
  const checks = reduceAcceptanceChecks(entries, contract.acceptance);
  assert.equal(checks.get(0)?.checked, true, '★★ 刷新后必须仍是已勾选 —— 这就是用户报的那个症状');
});

// ════════════════════════════════════════════════════════════════════════════
// ★★ t4：审批卡片的服务端接线
//   （载荷带出「待拍板」条目 + 面板那两个选择的写回）
// ════════════════════════════════════════════════════════════════════════════

test('★★ t4：载荷里带上「待拍板」条目（字段名 state.approvalPending），结构与面板那张卡对得上', async () => {
  const PENDING = {
    sessionId: 's1',
    tool: 'write',
    rule: 'path-not-allowed',
    reason: '写操作的目标路径 plugins/y/src/a.js 不在允许范围（src/**）。',
    question: '【越界 · 等用户拍板】写操作的目标路径 plugins/y/src/a.js 不在允许范围（二审意见：用户多半不知道）。',
    at: 1700000000000,
  };
  // ① 纯函数：载荷里确实有这个字段。
  const payload = buildStatePayload({
    sessionId: 's1', contract: CONTRACT, revision: 1, entries: [], approvalPending: PENDING,
  });
  assert.deepEqual(payload.approvalPending, PENDING, '★ 载荷里必须带着那条待拍板（面板按这个字段名读）');
  assert.equal(
    buildStatePayload({ sessionId: 's1', entries: [] }).approvalPending,
    null,
    '★ 没有待拍板 → null（面板就不显示那张卡）',
  );
  // ② 结构与面板那个渲染函数对得上（直接拿载荷喂它）。
  const card = formatApprovalCard(payload.approvalPending);
  assert.ok(card, '★ 面板那个渲染函数认这条数据');
  assert.equal(card.title, '待你拍板');
  assert.deepEqual(
    card.lines.map((line) => line.label),
    ['它想做什么', '约定为什么拦', '你这轮说了什么', '二审怎么看'],
    '★ 四行缺一不可',
  );
  assert.equal(card.options.length, 2, '★ 只有两个选项');
  assert.equal(card.allowEntry, 'plugins/y/src/a.js', '★ 要加进允许范围的就是那条路径');
  // ③ 真路由：GET 的载荷里确实有它。
  const ledger = createLedger(memoryLedgerPort());
  await ledger.append({
    goalId: 's1', revision: 1, at: 1000, kind: 'declare', from: null, to: CONTRACT,
    reason: '首次声明目标契约', by: 'model',
  });
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: () => true,
    approvalPending: () => PENDING,
  });
  let text = '';
  const res = { statusCode: 0, setHeader() {}, end(value) { text = value; return this; } };
  await handler({
    method: 'GET',
    url: `${STATE_ROUTE_PATH}?sessionId=s1`,
    headers: { host: '127.0.0.1:50308', origin: 'http://127.0.0.1:50308' },
  }, res);
  assert.equal(res.statusCode, 200, `读回必须成功（实际 body：${text}）`);
  assert.deepEqual(JSON.parse(text).approvalPending, PENDING, '★ 真路由的载荷里也要有它');
});

test('★★ t4：选「加到契约」→ 那一条路径写进允许范围（之后不再被判越界）', async () => {
  const PENDING = {
    sessionId: 's1',
    tool: 'write',
    rule: 'path-not-allowed',
    reason: '写操作的目标路径 plugins/y/src/a.js 不在允许范围（src/**）。',
    question: '【越界 · 等用户拍板】写操作的目标路径 plugins/y/src/a.js 不在允许范围（二审意见：用户多半不知道）。',
    at: 1700000000000,
  };
  const decided = [];
  const ledger = createLedger(memoryLedgerPort());
  await ledger.append({
    goalId: 's1', revision: 1, at: 1000, kind: 'declare', from: null, to: CONTRACT,
    reason: '首次声明目标契约', by: 'model',
  });
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: () => true,
    approvalPending: () => PENDING,
    // t2 的 service.allowApprovalDecision 干的就是「记录这次拍板 + 吃掉待拍板那条」。
    allowApprovalDecision: (sessionId, choice) => {
      decided.push({ sessionId, choice });
      return { ok: true, choice, pending: PENDING };
    },
  });
  let text = '';
  const res = { statusCode: 0, setHeader() {}, end(value) { text = value; return this; } };
  await handler({
    method: 'POST',
    url: STATE_ROUTE_PATH,
    headers: { host: '127.0.0.1:50308', origin: 'http://127.0.0.1:50308' },
    body: JSON.stringify({
      op: APPROVAL_DECISION_OP,
      sessionId: 's1',
      choice: APPROVAL_CHOICE_ALLOW,
      entry: 'plugins/y/src/a.js',
    }),
  }, res);
  assert.equal(res.statusCode, 200, `「加到契约」必须成功（实际 body：${text}）`);
  assert.deepEqual(decided, [{ sessionId: 's1', choice: APPROVAL_CHOICE_ALLOW }], '★ 拍板通道要被调到');
  const afterAllow = await ledger.read('s1');
  assert.deepEqual(
    afterAllow.allow,
    ['src/**', 'plugins/y/src/a.js'],
    '★★ 只多这一条路径（不许顺手把父目录或通配符加进去）',
  );
  assert.equal(afterAllow.objective, CONTRACT.objective, '★ 目标一个字不许动');
  // 账本里确实多了一条 amend（而且是用户点的）。
  const history = await ledger.history('s1');
  const amends = history.filter((entry) => entry?.kind === 'amend');
  assert.equal(amends.length, 1, '★ 账本里要有一条 amend');
  assert.equal(amends[0].by, 'user', '★ 这是用户点的');
  assert.deepEqual(amends[0].to.allow, ['src/**', 'plugins/y/src/a.js'], '★ amend 里带的就是新的允许范围');
  // ③ 之后同一路径不再被判越界（**确定性分类器**说了算）。
  assert.equal(
    classifyToolCall({ tool: 'write', args: { file_path: 'plugins/y/src/a.js' }, contract: afterAllow }),
    'allow',
    '★★ 「加到契约」之后同一路径不再被判越界',
  );
});

test('★★ t4：选「不许」→ 只记录，契约一个字不动（与「加到契约」结果不同）', async () => {
  const PENDING = {
    sessionId: 's1',
    tool: 'write',
    rule: 'path-not-allowed',
    reason: '写操作的目标路径 plugins/y/src/a.js 不在允许范围（src/**）。',
    question: '【越界 · 等用户拍板】写操作的目标路径 plugins/y/src/a.js 不在允许范围（二审意见：用户多半不知道）。',
    at: 1700000000000,
  };
  const decided = [];
  const ledger = createLedger(memoryLedgerPort());
  await ledger.append({
    goalId: 's1', revision: 1, at: 1000, kind: 'declare', from: null, to: CONTRACT,
    reason: '首次声明目标契约', by: 'model',
  });
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: () => true,
    approvalPending: () => PENDING,
    allowApprovalDecision: (sessionId, choice) => {
      decided.push({ sessionId, choice });
      return { ok: true, choice, pending: PENDING };
    },
  });
  // ★ 前后**读回来**的契约要比（账本读出来的是归一化后的形状，不是那个原始常量）。
  const beforeDeny = await ledger.read('s1');
  let text = '';
  const res = { statusCode: 0, setHeader() {}, end(value) { text = value; return this; } };
  await handler({
    method: 'POST',
    url: STATE_ROUTE_PATH,
    headers: { host: '127.0.0.1:50308', origin: 'http://127.0.0.1:50308' },
    body: JSON.stringify({
      op: APPROVAL_DECISION_OP,
      sessionId: 's1',
      choice: APPROVAL_CHOICE_DENY,
    }),
  }, res);
  assert.equal(res.statusCode, 200, `「不许」必须成功（实际 body：${text}）`);
  assert.deepEqual(decided, [{ sessionId: 's1', choice: APPROVAL_CHOICE_DENY }], '★ 拍板通道要被调到');
  const afterDeny = await ledger.read('s1');
  assert.deepEqual(afterDeny.allow, CONTRACT.allow, '★★ 「不许」→ 允许范围一个字不许动');
  assert.deepEqual(afterDeny, beforeDeny, '★★ 「不许」→ 契约整体都不许动（前后读回来逐字相同）');
  const history = await ledger.history('s1');
  assert.equal(history.filter((entry) => entry?.kind === 'amend').length, 0, '★ 不许有 amend');
  // 之后那条路径**仍然**不在契约的允许范围里（不许因为点过「不许」就放开了）。
  // ★ 新口径：非危险类的越界不再判「越界可询问」，而是放行 + 提示；
  //   但契约里依然没有这条路径 —— 判定规则仍是 path-not-allowed。
  const detailAfterDeny = classifyToolCallDetail({
    tool: 'write',
    args: { file_path: 'plugins/y/src/a.js' },
    contract: afterDeny,
  });
  assert.equal(
    classifyToolCall({ tool: 'write', args: { file_path: 'plugins/y/src/a.js' }, contract: afterDeny }),
    'allow',
    '★★ 「不许」之后同一路径在分类器眼里是「放行 + 提示」（非危险类的越界不再弹卡问用户）',
  );
  assert.equal(detailAfterDeny.rule, 'path-not-allowed', '★★ 「不许」之后同一路径仍然不在契约允许范围（规则还是 path-not-allowed）');
  assert.equal(detailAfterDeny.class, 'allow', '★★ 非危险类的越界现在是放行档（只提示、不拦）');
  assert.equal(detailAfterDeny.dangerKind, null, '★★ 放行档不是危险类');
  assert.ok(!afterDeny.allow.includes('plugins/y/src/a.js'), '★★ 「不许」之后契约的允许范围里仍然没有这条路径');
});

test('★★ t4：只许放行「这次被拦的那一条」—— 通配符 / 别的路径一律拒（不许顺手放宽）', async () => {
  const PENDING = {
    sessionId: 's1',
    tool: 'write',
    rule: 'path-not-allowed',
    reason: '写操作的目标路径 plugins/y/src/a.js 不在允许范围（src/**）。',
    question: '【越界 · 等用户拍板】写操作的目标路径 plugins/y/src/a.js 不在允许范围（二审意见：用户多半不知道）。',
    at: 1700000000000,
  };
  const decided = [];
  const ledger = createLedger(memoryLedgerPort());
  await ledger.append({
    goalId: 's1', revision: 1, at: 1000, kind: 'declare', from: null, to: CONTRACT,
    reason: '首次声明目标契约', by: 'model',
  });
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: () => true,
    approvalPending: () => PENDING,
    allowApprovalDecision: (sessionId, choice) => {
      decided.push({ sessionId, choice });
      return { ok: true, choice, pending: PENDING };
    },
  });
  const post = async (entry) => {
    let text = '';
    const res = { statusCode: 0, setHeader() {}, end(value) { text = value; return this; } };
    await handler({
      method: 'POST',
      url: STATE_ROUTE_PATH,
      headers: { host: '127.0.0.1:50308', origin: 'http://127.0.0.1:50308' },
      body: JSON.stringify({
        op: APPROVAL_DECISION_OP,
        sessionId: 's1',
        choice: APPROVAL_CHOICE_ALLOW,
        entry,
      }),
    }, res);
    return { status: res.statusCode, body: JSON.parse(text) };
  };
  const wildcard = await post('plugins/**');
  assert.equal(wildcard.status, 400, '★ 带通配符的必须被拒');
  assert.equal(wildcard.body.error, 'entry-has-wildcard');
  const other = await post('plugins/z/other.js');
  assert.equal(other.status, 400, '★ 不是这次被拦的那一条必须被拒');
  assert.equal(other.body.error, 'entry-not-in-pending');
  const contract = await ledger.read('s1');
  assert.deepEqual(contract.allow, CONTRACT.allow, '★★ 被拒的两次都不许动契约');
  assert.deepEqual(decided, [], '★ 写坏的那一次不许把拍板吃掉（用户还能重试）');
});

test('★★ t4：服务名与两个选择 id 与面板那边逐字一致（接口漂了就红）', () => {
  assert.equal(
    GOAL_CONTRACT_SERVICE_NAME,
    SERVICE_NAME,
    '★ state-route 里的服务名必须与 index.js 的 SERVICE_NAME 一致（两边各写一份，不一致就接不上）',
  );
  assert.equal(
    APPROVAL_CHOICE_ALLOW,
    CLIENT_APPROVAL_CHOICE_ALLOW,
    '★ 「加到契约」这个 id：服务端与面板必须一致',
  );
  assert.equal(APPROVAL_CHOICE_DENY, 'not-allowed', '★ 「不许」这个 id');
  assert.equal(APPROVAL_DECISION_OP, 'approval-allow', '★ 面板发过来的那个 op 名');
});

// ── 待答问题清单（面板「还有 N 个问题」的那两个键） ────────────────────────────
//
// ★ 这是服务端最后一环：状态路由的返回载荷必须带 `pendingCount` / `pending`，
//   否则客户端挂载时那条「状态路由兜底取数」拿不到数据
//   （真机症状：重启 DSH 后输入框上方没有「还有 N 个问题」）。
// ★ 三条降级口径（回调没接上 / 回调抛错 / 回调返回坏形状）都必须是
//   `pendingCount: 0` + `pending: []`，**绝不许让整条路由 500**。

/** 一条待答问题（投影里的原样形状：callId / status / questions）。 */
const PENDING_QUESTION_ENTRY = {
    callId: 'call-1',
    status: 'pending',
    questions: [
        {
            id: 'q1',
            question: '这一轮先做哪一件？',
            header: '开工口径',
            detail: '挑一件先动手',
            options: [{ label: 'A', description: '先做 A' }],
        },
    ],
};

test('★ 待答问题：载荷带 pendingCount / pending（形状：callId/status/标题/完整题目）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const handler = createStateRouteHandler({
        ledger,
        isKnownSession: () => true,
        listPendingQuestions: () => [PENDING_QUESTION_ENTRY],
    });
    let body = '';
    const res = { statusCode: 0, end(payload) { body = payload; return this; } };
    await handler({ method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=s1', headers: {} }, res);
    assert.equal(res.statusCode, 200);
    const parsed = JSON.parse(body);
    assert.equal(parsed.pendingCount, 1, '★ 载荷里有待答条数');
    assert.equal(parsed.pending.length, 1);
    assert.deepEqual(
        Object.keys(parsed.pending[0]).sort(),
        ['callId', 'questions', 'status', 'title'],
        '★ 摘要里不许有派生时间（每次读都一样 ⇒ 客户端才不会一直重渲染）',
    );
    assert.equal(parsed.pending[0].callId, 'call-1');
    assert.equal(parsed.pending[0].status, 'pending');
    assert.equal(parsed.pending[0].title, '这一轮先做哪一件？', '★ 标题 = 第一条有正文的那个问题的原文');
    assert.deepEqual(
        parsed.pending[0].questions,
        PENDING_QUESTION_ENTRY.questions,
        '★ 题目原样（答题界面靠它画题）',
    );
});

test('★ 待答问题：回调抛错 → 路由仍 200，且 pendingCount=0 / pending=[]（不许 500）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const warns = [];
    const handler = createStateRouteHandler({
        ledger,
        isKnownSession: () => true,
        logger: { warn: (m) => warns.push(String(m)), debug() {} },
        listPendingQuestions: () => { throw new Error('projection exploded'); },
    });
    let body = '';
    const res = { statusCode: 0, end(payload) { body = payload; return this; } };
    await handler({ method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=s1', headers: {} }, res);
    assert.equal(res.statusCode, 200, '★ 读不到待答问题不许把整条路由打成 500');
    const parsed = JSON.parse(body);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.pendingCount, 0);
    assert.deepEqual(parsed.pending, []);
    assert.ok(warns.some((m) => m.includes('待答问题')), '★ 要留一行 warn（不许静默吞掉）');
});

test('★ 待答问题：回调没接上 → 载荷里也是 0 / []（面板就当「没有待答问题」）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const handler = createStateRouteHandler({
        ledger,
        isKnownSession: () => true,
    });
    let body = '';
    const res = { statusCode: 0, end(payload) { body = payload; return this; } };
    await handler({ method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=s1', headers: {} }, res);
    assert.equal(res.statusCode, 200);
    const parsed = JSON.parse(body);
    assert.equal(parsed.pendingCount, 0);
    assert.deepEqual(parsed.pending, []);
});

test('★★ 待答问题：registerStateRoute **真的**把回调转发下去了（不转发 = 面板那条路是死的）', async () => {
    const routes = [];
    let pendingInject = null;
    const ctx = {
        inject: (_deps, callback) => { pendingInject = callback; },
        effect: () => {},
    };
    const ledger = createLedger(memoryLedgerPort());
    let calls = 0;
    const registered = registerStateRoute(ctx, {
        ledger,
        isKnownSession: (id) => id === 's1',
        logger: { warn() {}, info() {}, debug() {} },
        listPendingQuestions: (sessionId) => {
            calls += 1;
            assert.equal(sessionId, 's1', '★ 回调拿到的是被请求的那个会话 id');
            return [PENDING_QUESTION_ENTRY];
        },
    });
    assert.equal(registered, true);
    pendingInject({
        webServer: { register: (route) => { routes.push(route); return () => {}; } },
        effect: () => {},
    });
    assert.equal(routes.length, 1, '路由挂上了');
    const res = { statusCode: 0, body: '', end(body) { this.body = body; return this; } };
    await routes[0].handler(
        { method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=s1', headers: { host: 'localhost' } },
        res,
    );
    assert.equal(res.statusCode, 200);
    assert.equal(calls, 1, '★ 回调被调了 1 次（registerStateRoute 收了但没转发 = 面板永远拿不到数据）');
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.pendingCount, 1, '★ 载荷里有待答条数');
    assert.equal(parsed.pending[0].callId, 'call-1');
});

test('★★ P6 待答问题：重启后 agents.get 返回 null（旧会话未加载）⇒ 冷读持久化事件，路由 pendingCount 仍为 1', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const persistedEvents = [
        { type: 'session/end-seed', seq: 0, time: 1, data: {} },
        {
            type: 'tool/call',
            seq: 1,
            time: 1000,
            data: {
                name: 'goal_ask',
                callId: 'call-cold-route',
                arguments: JSON.stringify({
                    questions: [{ id: 'q1', question: '重启后界面还看得到这题吗？', header: 'P6' }],
                }),
            },
        },
        { type: 'session/end-seed', seq: 2, time: 1001, data: {} },
    ];
    const handler = createStateRouteHandler({
        ledger,
        isKnownSession: () => true,
        logger: { warn() {}, debug() {}, info() {}, error() {} },
        listPendingQuestions: (sessionId) => readPendingEntriesForSession(sessionId, null, {
            handle: null,
            resolveAgents: () => ({ get: () => null }),
            resolveSession: () => null,
            loadEvents: async () => persistedEvents,
            logger: { warn() {}, debug() {}, info() {}, error() {} },
            stateDir: '',
        }),
    });
    let body = '';
    const res = { statusCode: 0, end(payload) { body = payload; return this; } };
    await handler({ method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=s1', headers: {} }, res);
    assert.equal(res.statusCode, 200);
    const parsed = JSON.parse(body);
    assert.equal(parsed.pendingCount, 1, '★★ 重启后旧会话未加载，pendingCount 不许变成 0');
    assert.equal(parsed.pending.length, 1);
    assert.equal(parsed.pending[0].callId, 'call-cold-route');
    assert.equal(parsed.pending[0].status, 'pending', '★★ 仍是挂起状态（不因重启/时间清掉）');
    assert.equal(parsed.pending[0].title, '重启后界面还看得到这题吗？');
    assert.deepEqual(parsed.pending[0].questions, [{ id: 'q1', question: '重启后界面还看得到这题吗？', header: 'P6' }]);
});

test('★ P6 待答问题：冷读抛错 / 损坏 ⇒ 路由仍 200，pendingCount=0 / pending=[]（fail-open）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const handler = createStateRouteHandler({
        ledger,
        isKnownSession: () => true,
        logger: { warn() {}, debug() {}, info() {}, error() {} },
        listPendingQuestions: (sessionId) => readPendingEntriesForSession(sessionId, null, {
            handle: null,
            resolveAgents: () => ({ get: () => null }),
            resolveSession: () => null,
            loadEvents: async () => { throw new Error('persisted store broken'); },
            logger: { warn() {}, debug() {}, info() {}, error() {} },
            stateDir: '',
        }),
    });
    let body = '';
    const res = { statusCode: 0, end(payload) { body = payload; return this; } };
    await handler({ method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=s1', headers: {} }, res);
    assert.equal(res.statusCode, 200);
    const parsed = JSON.parse(body);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.pendingCount, 0);
    assert.deepEqual(parsed.pending, []);
});

// ═══════════════════════════════════════════════════════════════════════════
// 注入审计读侧（t77）：**只读文件尾部固定窗口**，不再整文件读进内存
//
// ★ 为什么要有这一组用例：真机上 `injections.jsonl` 已经到 **1.7 亿字节**级，
//   以前每次开面板都把**整份**文件 `readFileSync` 进内存再 `slice(-200)` ——
//   内存占用与文件大小成正比，又慢又拖累宿主。
//   现在改成「只读末尾固定字节上限」⇒ 内存/读取量与文件大小**无关**。
//   降级口径一个字没变：读不到 ⇒ 空数组；坏行 / 空行 ⇒ 跳过那一行。
// ═══════════════════════════════════════════════════════════════════════════

test('★★ 注入审计读侧：坏行跳过 / 空行跳过 / 文件读不到 ⇒ 空数组（降级口径逐字不变）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-audit-degrade-'));
    const file = path.join(dir, 'injections.jsonl');
    fs.writeFileSync(file, [
        JSON.stringify({ at: 1, sessionId: 's1', turn: 1, class: 'status', chars: 3, reason: 'ok', injected: true }),
        '',
        '   ',
        '{ 这行不是 json',
        'null',
        JSON.stringify({ at: 2, sessionId: 's1', turn: 2, class: 'status', chars: 5, reason: 'ok', injected: true }),
        JSON.stringify({ at: 3, sessionId: 's1', turn: 3, class: 'status', chars: 7, reason: 'ok', injected: true }),
    ].join('\n') + '\n', 'utf8');
    const rows = readInjectionAuditFile(dir, 200);
    assert.equal(rows.length, 3, '★ 坏行 / 空行都跳过，只剩三条好行');
    assert.deepEqual(rows.map((one) => one.at), [1, 2, 3], '★ 顺序照旧（文件顺序 = 时间正序）');
    assert.equal(rows[0].chars, 3, '★ 好行照旧按原样规整');
    assert.equal(rows[0].class, 'status', '★ 好行的字段照旧');
    assert.deepEqual(
        readInjectionAuditFile(path.join(dir, 'not-there'), 200),
        [],
        '★ 文件读不到 ⇒ 空数组（不许抛）',
    );
    assert.deepEqual(readInjectionAuditFile('', 200), [], '★ 没给状态目录 ⇒ 空数组');
    fs.rmSync(dir, { recursive: true, force: true });
});

test('★★ 注入审计读侧：返回最近 limit 行、按时间正序', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-audit-limit-'));
    const file = path.join(dir, 'injections.jsonl');
    const lines = [];
    for (let i = 1; i <= 300; i += 1) {
        lines.push(JSON.stringify({ at: i, sessionId: 's1', turn: i, class: 'status', chars: 1, reason: 'r', injected: true }));
    }
    fs.writeFileSync(file, lines.join('\n') + '\n', 'utf8');
    const rows = readInjectionAuditFile(dir, 200);
    assert.equal(rows.length, 200, '★ 只回最近 200 行');
    assert.equal(rows[0].at, 101, '★ 第一行 = 第 101 行（最近 200 行里的第一条）');
    assert.equal(rows[199].at, 300, '★ 最后一行 = 第 300 行（最新那条）');
    for (let i = 1; i < rows.length; i += 1) {
        assert.ok(rows[i].at > rows[i - 1].at, '★ 必须按时间正序（不许倒着来）');
    }
    fs.rmSync(dir, { recursive: true, force: true });
});

test('★★ 注入审计读侧：小文件（≤ 窗口上限）与「整读再 slice」的老口径逐字一致', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-audit-equiv-'));
    const file = path.join(dir, 'injections.jsonl');
    fs.writeFileSync(file, [
        JSON.stringify({ at: 1, sessionId: 's', turn: 1, class: 'status', chars: 1, reason: 'r', injected: true }),
        '{ 这行不是 json',
        '',
        '   ',
        JSON.stringify({ at: 2, sessionId: 's', turn: 2, class: 'status', chars: 1, reason: 'r', injected: true }),
        JSON.stringify({ at: 3, sessionId: 's', turn: 3, class: 'status', chars: 1, reason: 'r', injected: true }),
    ].join('\n') + '\n', 'utf8');
    // 老口径（整文件读进来再 slice）—— 当作对照。
    const oldRows = [];
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        const trimmed = line.trim();
        if (trimmed === '') continue;
        try {
            oldRows.push(normalizeInjectionAudit(JSON.parse(trimmed)));
        } catch {
            // 坏行跳过（对照口径也一样）
        }
    }
    const fresh = readInjectionAuditFile(dir, 200);
    assert.deepEqual(fresh, oldRows, '★ 小文件上，新旧两种读法逐字一致（坏行 / 空行照样跳过）');
    fs.rmSync(dir, { recursive: true, force: true });
});

test('★★★ 注入审计读侧：20MB 以上的文件也只读尾部固定窗口（读取量与文件大小无关）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-audit-big-'));
    const file = path.join(dir, 'injections.jsonl');
    // 造一个 20MB 以上的审计文件：14 万行老记录 + 最后 250 行新记录。
    const fd = fs.openSync(file, 'w');
    let at = 0;
    for (let i = 0; i < 140; i += 1) {
        const part = [];
        for (let j = 0; j < 1000; j += 1) {
            part.push(JSON.stringify({ at: at + j, sessionId: 's1', turn: at + j, class: 'status', chars: 1, reason: 'r'.repeat(100), injected: true }));
        }
        fs.writeSync(fd, part.join('\n') + '\n');
        at += 1000;
    }
    const tail = [];
    for (let i = 0; i < 250; i += 1) {
        tail.push(JSON.stringify({ at: at + i, sessionId: 's1', turn: at + i, class: 'status', chars: 1, reason: 'r'.repeat(100), injected: true }));
    }
    fs.writeSync(fd, tail.join('\n') + '\n');
    fs.closeSync(fd);
    const fileSize = fs.statSync(file).size;
    assert.ok(fileSize > 20 * 1024 * 1024, `★ 造出来的审计文件必须超过 20MB（实际 ${fileSize} 字节）`);

    // 取证：把 fs 的读接口盯上 —— 整读一次都不许发生，读到的字节数必须有上限。
    const origReadSync = fs.readSync;
    const origReadFileSync = fs.readFileSync;
    let bytesRead = 0;
    let wholeFileReads = 0;
    fs.readSync = function patchedReadSync(target, buffer, offset, length, position) {
        const n = origReadSync.call(fs, target, buffer, offset, length, position);
        bytesRead += n;
        return n;
    };
    fs.readFileSync = function patchedReadFileSync(target, ...rest) {
        if (String(target) === file) {
            wholeFileReads += 1;
            throw new Error('注入审计文件不许再被整读');
        }
        return origReadFileSync.call(fs, target, ...rest);
    };
    let rows = [];
    try {
        rows = readInjectionAuditFile(dir, 200);
    } finally {
        fs.readSync = origReadSync;
        fs.readFileSync = origReadFileSync;
    }
    assert.equal(wholeFileReads, 0, '★ 审计文件一次都不许被整读');
    assert.ok(bytesRead > 0, '★ 确实读了东西');
    assert.ok(
        bytesRead <= INJECTION_AUDIT_READ_MAX_BYTES + 1,
        `★ 实际只读了 ${bytesRead} 字节（上限 ${INJECTION_AUDIT_READ_MAX_BYTES}，+1 是那个「判断行首」的探测字节）`,
    );
    assert.ok(bytesRead < fileSize / 10, `★ 读的量必须远小于文件大小（${bytesRead} vs ${fileSize}）`);
    assert.equal(rows.length, 200, '★ 20MB 的文件照样回最近 200 行');
    assert.equal(rows[0].at, at + 50, '★ 第一行 = 最后 250 行里的第 51 行（最近 200 行从这儿开始）');
    assert.equal(rows[199].at, at + 249, '★ 最后一行 = 最新那条记录');
    for (let i = 1; i < rows.length; i += 1) {
        assert.ok(rows[i].at > rows[i - 1].at, '★ 按时间正序');
    }
    fs.rmSync(dir, { recursive: true, force: true });
});

test('★★ 注入审计读侧：窗口起点正好是行首时，那一条完整行不许被丢掉', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-audit-edge-'));
    const file = path.join(dir, 'injections.jsonl');
    // 每条记录**正好 256 字节**（JSON 255 + 一个换行）⇒ 行边界位置可算（窗口上限 1MB = 4096 条）。
    const windowLines = INJECTION_AUDIT_READ_MAX_BYTES / 256;
    const base = { sessionId: 's1', class: 'status', chars: 1, injected: true };
    const lines = [];
    for (let i = 0; i <= windowLines; i += 1) {
        const skeleton = JSON.stringify({ ...base, at: 1000000 + i, turn: 1000000 + i, reason: '' });
        lines.push(JSON.stringify({ ...base, at: 1000000 + i, turn: 1000000 + i, reason: 'r'.repeat(255 - skeleton.length) }));
    }
    fs.writeFileSync(file, lines.join('\n') + '\n', 'utf8');
    const fileSize = fs.statSync(file).size;
    assert.equal(fileSize, (windowLines + 1) * 256, '★ 每行 256 字节，行数算得出来');
    assert.ok(fileSize > INJECTION_AUDIT_READ_MAX_BYTES, '★ 文件比窗口大 ⇒ 才会走「读尾部窗口」这条路');
    // limit 开大一点，好把「窗口里到底有几行」看清楚（旧口径会回全文件 4097 行）。
    const rows = readInjectionAuditFile(dir, windowLines + 100);
    assert.equal(rows.length, windowLines, '★ 窗口里整整齐齐 4096 行（窗口起点落在行首时，第一行不许丢）');
    assert.equal(rows[0].at, 1000001, '★ 第一行 = 窗口里的第一行（第 2 行，at=1000001）');
    assert.equal(rows[rows.length - 1].at, 1000000 + windowLines, '★ 最后一行 = 文件的最后一行');
    assert.equal(
        rows.filter((one) => one.at === 1000000).length,
        0,
        '★ 文件第 1 行在窗口之外（读的是尾部窗口，不是整文件）',
    );
    fs.rmSync(dir, { recursive: true, force: true });
});


// ════════════════════════════════════════════════════════════════════════════
// t89（t84 审查的 3 条 low）：把「尾部窗口读」的边界语义钉死
//   F1 窗口起点落在**行中间** ⇒ 那半行丢弃，其余与「整读再 slice」逐字一致
//   F2 单行**超过整个窗口** ⇒ 该行整条丢弃、不抛、后续行照常
//   F3 limit 是**上限**（装不下就少于 limit；0/负数/非数字/undefined 回落 200；小数向下取整）
// ════════════════════════════════════════════════════════════════════════════

// ★ 测试自己的「整读 + 解析」口径（与产品实现无关，只用来算对照答案）。
const parseAuditLinesWholeFile = (file) => {
    const out = [];
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        const trimmed = line.trim();
        if (trimmed === '') continue;
        try {
            out.push(JSON.parse(trimmed));
        } catch {
            // 坏行跳过（与产品口径一致）
        }
    }
    return out;
};

test('★★★ F1：窗口起点落在**行中间** ⇒ 那半行被丢弃，其余与「整读再 slice」逐字一致', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-audit-midline-'));
    const file = path.join(dir, 'injections.jsonl');
    const W = INJECTION_AUDIT_READ_MAX_BYTES;
    // ★ 构造：第一行比别的行**长 100 字节** ⇒ 窗口起点（size - W - 1）落进行中间而不是行首。
    //   其余行统一 256 字节（JSON 255 + 换行），行边界算得出来。
    const SHIFT = 100;
    const base = { sessionId: 's1', class: 'status', chars: 1, injected: true };
    const lineOf = (i) => {
        const skeleton = JSON.stringify({ ...base, at: 2000000 + i, turn: 2000000 + i, reason: '' });
        return JSON.stringify({ ...base, at: 2000000 + i, turn: 2000000 + i, reason: 'r'.repeat(255 - skeleton.length) });
    };
    const windowLines = W / 256; // 4096
    const total = windowLines + 5;
    // ★ 第一行比别的行多 pad 一点，把窗口起点推进行中间。pad 长度要**试出来**：
    //   对齐正好落在换行符上就再加 1 个字节（不然这条用例根本没测到「行中间」那条路径）。
    let SHIFT_BYTES = 1;
    let content = '';
    let size = 0;
    for (; SHIFT_BYTES < 512; SHIFT_BYTES += 1) {
        const lines = [];
        for (let i = 0; i < total; i += 1) lines.push(lineOf(i));
        // ★ pad 加在**最后一行**、不是第一行：加在第一行会让「窗口起点」和「行网格」
        //   同步平移，永远落在换行符上（试了 511 次都对齐）；加在最后一行才真正错开字节数。
        // ★ 用**已有字段**（reason）加长最后一行，不另加新字段 ——
        //   这样「整读 + JSON.parse」与产品实现归一化后的记录逐字可比（新字段会被归一化丢掉）。
        const lastIdx = lines.length - 1;
        const lastObj = JSON.parse(lines[lastIdx]);
        lastObj.reason = lastObj.reason + 'p'.repeat(SHIFT_BYTES);
        lines[lastIdx] = JSON.stringify(lastObj);
        content = lines.join('\n') + '\n';
        size = Buffer.byteLength(content, 'utf8');
        if (size <= W) continue;
        // 窗口起点不是换行符 ⇒ 这次真的落在行中间。
        if (content.charCodeAt(size - W - 1) !== 10) break;
    }
    fs.writeFileSync(file, content, 'utf8');

    // ① 先证明「这次构造真的让窗口起点落在行中间」（否则用例白跑）。
    const size2 = fs.statSync(file).size;
    assert.ok(size2 > W, `★ 文件必须比窗口大（${size2} vs ${W}）`);
    assert.equal(size2, size, '★ 写下去的字节数要与算的一致');
    const cut = size2 - W - 1;
    assert.notEqual(content.charCodeAt(cut), 10, '★ 前提：窗口起点必须是「行中间」（不是行首）');
    // 那半行属于第几条记录 —— 用它断言「它确实不见了」。
    const lineStartBefore = content.lastIndexOf('\n', cut - 1) + 1;
    const cutRecordAt = JSON.parse(content.slice(lineStartBefore, content.indexOf('\n', lineStartBefore) + 1)).at;
    assert.ok(cutRecordAt >= 2000000, '★ 被切掉的那半行确实是一条真记录');

    // ② 产品实现：窗口是瓶颈（limit 开到很大），它只能返回窗口里的完整行。
    const rows = readInjectionAuditFile(dir, total + 1000);

    // ③ 对照答案 = **整读 + 解析** 那条尾巴（逐字比记录数组，不是只比条数）。
    const whole = parseAuditLinesWholeFile(file);
    assert.ok(rows.length > 0, '★ 窗口里必须有完整行');
    assert.ok(rows.length < whole.length, `★ 窗口确实截断了（窗口 ${rows.length} 行 / 全文件 ${whole.length} 行）`);
    assert.deepEqual(rows, whole.slice(-rows.length), '★★ 窗口内的完整行必须与「整读再 slice 同长度」逐字一致');

    // ④ 被切掉的那半行**不许**出现（这正是 F1 要钉的语义）。
    assert.equal(
        rows.filter((one) => one.at === cutRecordAt).length,
        0,
        '★★ 窗口起点落在行中间 ⇒ 那半行必须被丢弃（不许出现在返回里）',
    );
    // ⑤ 紧跟在它后面的那一条必须在（证明只丢了那半行，没有多丢）。
    assert.equal(rows[0].at, cutRecordAt + 1, '★ 第一条 = 被切掉那半行的**下一条**完整记录');
    fs.rmSync(dir, { recursive: true, force: true });
});

test('★★★ F2（t95 改）：单行**超过整个窗口** ⇒ 窗口内无换行就扩窗，把它读出来（不再静默丢整条）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-audit-huge-'));
    const file = path.join(dir, 'injections.jsonl');
    const W = INJECTION_AUDIT_READ_MAX_BYTES;
    const base = { sessionId: 's1', class: 'status', chars: 1, injected: true };

    // ① 一条 2MB 的超长行（比窗口大一倍）+ 后面 3 条正常行。
    const huge = JSON.stringify({ ...base, at: 3000000, turn: 3000000, reason: 'h'.repeat(2 * W) });
    assert.ok(Buffer.byteLength(huge, 'utf8') > W, '★ 这一行必须比整个窗口还大');
    const after = [1, 2, 3].map((i) => JSON.stringify({ ...base, at: 3000000 + i, turn: 3000000 + i, reason: 'after-' + i }));
    fs.writeFileSync(file, [huge, ...after].join('\n') + '\n', 'utf8');

    // ② 窗口里**有**换行（后面三条都在）⇒ 窗口起点落在超长行中间 ⇒ 那半行照旧丢
    //     （与 F1 同一条语义），后面的完整行照常读出来。
    const rows = readInjectionAuditFile(dir, 200);
    assert.equal(rows.filter((one) => one.at === 3000000).length, 0, '★ 窗口起点落在超长行中间 ⇒ 那半行丢掉（同 F1）');
    assert.deepEqual(rows.map((one) => one.at), [3000001, 3000002, 3000003], '★ 后续行照常解析，顺序不变');

    // ③ ★★★ t95：**超长行是最后一行**（窗口整段落在它内部 ⇒ 窗口内**没有换行**）
    //     ⇒ 以前整条静默消失、连返回都是空的；现在**扩窗**把它读出来。
    fs.writeFileSync(file, [after[0], huge].join('\n') + '\n', 'utf8');
    const onlyHuge = readInjectionAuditFile(dir, 200);
    assert.deepEqual(
        onlyHuge.map((one) => one.at),
        [3000001, 3000000],
        '★ 窗口整段落在超长行内部 ⇒ 扩窗后**读得出来**（不许静默丢整条），不抛',
    );

    // ④ 超长行**独占整个文件** ⇒ 同样读得出来（不抛）。
    fs.writeFileSync(file, huge + '\n', 'utf8');
    assert.deepEqual(
        readInjectionAuditFile(dir, 200).map((one) => one.at),
        [3000000],
        '★ 超长行独占文件 ⇒ 扩窗后读得出来',
    );

    // ⑤ 空文件 / 0 字节 ⇒ 空数组（不抛）。
    fs.writeFileSync(file, '', 'utf8');
    assert.deepEqual(readInjectionAuditFile(dir, 200), [], '★ 0 字节文件 ⇒ 空数组');
    fs.rmSync(dir, { recursive: true, force: true });
});

test('★★★ F3：limit 是**上限**不是承诺 —— 装不下就少于 limit；0/负数/非数字/undefined 回落 200；小数向下取整', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-audit-limit-'));
    const file = path.join(dir, 'injections.jsonl');
    const base = { sessionId: 's1', class: 'status', chars: 1, injected: true };
    const rows = [1, 2, 3, 4, 5].map((i) => JSON.stringify({ ...base, at: 4000000 + i, turn: 4000000 + i, reason: 'r' + i }));
    fs.writeFileSync(file, rows.join('\n') + '\n', 'utf8');

    // ① 上限比文件里的行数大 ⇒ 只返回真实存在的 5 条（少于 limit，不是补空、也不是报错）。
    const over = readInjectionAuditFile(dir, 100000);
    assert.equal(over.length, 5, '★ limit 很大时只返回文件里真实有的行数（少于 limit）');
    assert.deepEqual(over.map((one) => one.at), [4000001, 4000002, 4000003, 4000004, 4000005]);

    // ② 小数向下取整：3.7 ⇒ 3 条（最近 3 条）。
    const floored = readInjectionAuditFile(dir, 3.7);
    assert.deepEqual(floored.map((one) => one.at), [4000003, 4000004, 4000005], '★ 3.7 向下取整成 3（取最近 3 条）');

    // ③ 0 / 负数 / 非数字 / undefined ⇒ 一律回落 200（这里文件只有 5 条，所以都回 5 条全部）。
    for (const [label, value] of [['0', 0], ['负数', -7], ['NaN', Number.NaN], ['字符串', 'abc'], ['undefined', undefined]]) {
        const got = readInjectionAuditFile(dir, value);
        assert.equal(got.length, 5, `★ limit=${label} ⇒ 回落 200（文件只有 5 条 ⇒ 全给）`);
    }

    // ④ 真的能截到 200 这个默认值：造 250 条，默认调用只回 200（最近 200）。
    const many = [];
    for (let i = 0; i < 250; i += 1) many.push(JSON.stringify({ ...base, at: 5000000 + i, turn: 5000000 + i, reason: 'r' }));
    fs.writeFileSync(file, many.join('\n') + '\n', 'utf8');
    const dflt = readInjectionAuditFile(dir);
    assert.equal(dflt.length, 200, '★ 默认 limit = 200');
    assert.equal(dflt[0].at, 5000050, '★ 默认取的是**最近** 200 条（第 51 条起）');
    assert.equal(dflt[199].at, 5000249, '★ 最后一条 = 最新那条');
    fs.rmSync(dir, { recursive: true, force: true });
});

// ── t95：尾部窗口读的三条收口 ──────────────────────────────────────────────
//   背景（reviewer-3 / reviewer-5 交叉复核补出）：
//     ① limit 非法值口径变了且**无任何用例**（船长裁定：保留「一律回落 200」）；
//     ② 单行超过整个窗口 ⇒ 整条记录**被静默丢掉**（老口径读得到 ⇒ 属静默数据丢失）；
//     ③ 「半行被显式丢弃」的钉子**不成立** —— 旧断言在「读层丢」与「解析层跳过」
//        两种实现下结果完全相同 ⇒ 没钉住。
//   本组用例分别钉住这三条（每条都有独立的行为断言，不是同一条的复述）。

test('★★★ t95-①：limit 六种非法值（0 / -5 / abc / null / undefined / NaN）一律回落 200，且是**最近 200 行**', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-audit-badlimit-'));
    const file = path.join(dir, 'injections.jsonl');
    const base = { sessionId: 's1', class: 'status', chars: 1, injected: true };
    // 造 260 条 ⇒ 回落 200 时必须正好给回 200 条（而不是「全部 260 条」）。
    const all = [];
    for (let i = 0; i < 260; i += 1) {
        all.push(JSON.stringify({ ...base, at: 6000000 + i, turn: 6000000 + i, reason: 'r' + i }));
    }
    fs.writeFileSync(file, all.join('\n') + '\n', 'utf8');

    // ★ 期望答案：**最近 200 条**（逐条记录的内容，不只比条数）。
    const expected = all.slice(-200).map((one) => normalizeInjectionAudit(JSON.parse(one)));

    const illegal = [['0', 0], ['负数', -5], ['abc', 'abc'], ['null', null], ['undefined', undefined], ['NaN', Number.NaN]];
    for (const [label, value] of illegal) {
        const got = readInjectionAuditFile(dir, value);
        assert.equal(got.length, 200, `★ limit=${label} ⇒ 回落 200（正好 200 条，不是全部 260 条）`);
        // ★★★ 断言比**行内容**（deepEqual 整份记录数组），不许只比条数。
        assert.deepEqual(got, expected, `★ limit=${label} ⇒ 回落 200 且是**最近 200 行**（逐条内容一致）`);
    }
    fs.rmSync(dir, { recursive: true, force: true });
});

test('★★★ t95-②：单行超过整个窗口 ⇒ 扩窗读得出来；总读取量有 8MB 硬上限（钉死）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-audit-grow-'));
    const file = path.join(dir, 'injections.jsonl');
    const base = { sessionId: 's1', class: 'status', chars: 1, injected: true };
    // 一条 2MB 的超长行（比 1MB 初始窗口大一倍）⇒ 扩窗到 2MB 才读得出来。
    const huge = JSON.stringify({ ...base, at: 7000000, turn: 7000000, reason: 'h'.repeat(2 * 1024 * 1024) });
    fs.writeFileSync(file, huge + '\n', 'utf8');

    // 取证：盯住 fs.readSync ⇒ 数一数**实际读了多少字节**。
    const origReadSync = fs.readSync;
    let bytesRead = 0;
    fs.readSync = function patchedReadSync(target, buffer, offset, length, position) {
        const n = origReadSync.call(fs, target, buffer, offset, length, position);
        bytesRead += n;
        return n;
    };
    let rows = [];
    try {
        rows = readInjectionAuditFile(dir, 200);
    } finally {
        fs.readSync = origReadSync;
    }

    // ① 超长行**读得出来**（不再静默丢整条）。
    assert.equal(rows.filter((one) => one.at === 7000000).length, 1, '★★ 超长行必须读得出来');
    // ② ★★★ 总读取量**有硬上限**（防止「按需扩窗」退化成无上限读）。
    assert.ok(
        bytesRead <= INJECTION_AUDIT_READ_HARD_MAX_BYTES,
        `★ 实际读了 ${bytesRead} 字节 ⇒ 必须不超过硬上限 ${INJECTION_AUDIT_READ_HARD_MAX_BYTES}`,
    );
    assert.ok(bytesRead > 0, '★ 确实读了东西');
    fs.rmSync(dir, { recursive: true, force: true });
});

test('★★★ t95-②续：连 8MB 上限都读不下的那一行 ⇒ 返回**可区分的截断标记**（不是静默空数组）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-audit-trunc-'));
    const file = path.join(dir, 'injections.jsonl');
    const base = { sessionId: 's1', class: 'status', chars: 1, injected: true };
    // 一条**超过 8MB 硬上限**的行 ⇒ 扩窗到顶也读不出完整的一行。
    const giant = JSON.stringify({
        ...base,
        at: 8000000,
        turn: 8000000,
        reason: 'g'.repeat(INJECTION_AUDIT_READ_HARD_MAX_BYTES + 4096),
    });
    fs.writeFileSync(file, giant + '\n', 'utf8');

    const rows = readInjectionAuditFile(dir, 200);
    // ★★★ 必须**可区分**：有一条带 truncated 标记 ⇒ 调用方分得清
    //   「这行被丢了」与「这行本来没有」（以前是静默返回空数组 ⇒ 两者分不清）。
    const truncated = rows.filter((one) => one?.truncated === true);
    assert.equal(truncated.length, 1, '★★ 必须有一条**带 truncated 标记**的行（不许静默返回空数组）');
    assert.equal(rows.length, 1, '★ 这一条就是那个标记（没有别的记录被误标）');
    assert.match(String(truncated[0].reason), /截断/u, '★ 标记行要说清「这条被截断了」');

    // ★ 对照：文件**本来就没有**那条记录时（只有别的行）⇒ **不带** truncated 标记
    //   ⇒ 两种情况分得开。
    fs.writeFileSync(file, JSON.stringify({ ...base, at: 8000001, turn: 8000001, reason: 'normal' }) + '\n', 'utf8');
    const normal = readInjectionAuditFile(dir, 200);
    assert.equal(normal.filter((one) => one?.truncated === true).length, 0, '★ 没有超长行时**不许**出现 truncated 标记');
    assert.deepEqual(normal.map((one) => one.at), [8000001], '★ 正常记录照常读出来');
    fs.rmSync(dir, { recursive: true, force: true });
});

test('★★★ t95-③：「半行被读层丢弃」钉在**读层**（两条独立用例，不靠解析失败得到同样结果）', async () => {
    // ① 「读层**显式**丢半行」：窗口起点落在行中间 ⇒ 读层丢掉那半行 + 它的换行符。
    //    ★ 关键：这里断言的是**丢多少字节 / 是不是丢了半行** —— 这是读层的**决定**，
    //      「解析层跳过坏行」的实现**给不出**这两个值（它只会让结果里少一条）。
    const dropped = sliceAuditTailWindow(0x41 /* 'A'，不是换行 */, '{"at":1}\n{"at":2}\n');
    assert.equal(dropped.droppedHalfLine, true, '★ 窗口起点落在行中间 ⇒ 读层**显式**标记「丢了半行」');
    assert.equal(dropped.droppedBytes, 9, '★ 丢的是那半行 + 它的换行符（9 字节）');
    assert.equal(dropped.text, '{"at":2}\n', '★ 剩下的只有**完整行**');

    // ② 「完整行照常返回」：窗口起点正好在行首（前一个字节是换行）⇒ 一行都不丢。
    const kept = sliceAuditTailWindow(0x0a /* '\n' */, '{"at":1}\n{"at":2}\n');
    assert.equal(kept.droppedHalfLine, false, '★ 窗口起点在行首 ⇒ **不许**丢半行');
    assert.equal(kept.droppedBytes, 0, '★ 一行都不丢（丢了 0 字节）');
    assert.equal(kept.text, '{"at":1}\n{"at":2}\n', '★ 完整行照常返回（逐字一致）');
});

// ── ★★ t5：状态载荷的 taskReadiness 是**可选**字段（旧调用方零变化） ─────────────
//   完整用例见 test/task-readiness-state.test.mjs；这里只钉住旧调用方最关心的两条：
//   未传 ⇒ 键不存在、输出逐字节不变；传了 null / 坏值 ⇒ 归一成 unavailable 空对象（不抛错）。

test('★★ t5：buildStatePayload 未传 taskReadiness 时不带该键（与旧输出逐字节相同）；传 null 归一成 unavailable', () => {
    const base = { sessionId: 's1', contract: CONTRACT, revision: 1, entries: [] };
    const old = buildStatePayload(base);
    assert.equal(Object.prototype.hasOwnProperty.call(old, 'taskReadiness'), false, '未传 ⇒ 载荷里没有 taskReadiness 键');
    assert.equal(
        JSON.stringify(old),
        JSON.stringify(buildStatePayload({ ...base, taskReadiness: undefined })),
        '未传与显式 undefined 逐字节相同',
    );
    const withNull = buildStatePayload({ ...base, taskReadiness: null });
    assert.equal(Object.prototype.hasOwnProperty.call(withNull, 'taskReadiness'), true, '传了 ⇒ 字段存在');
    assert.equal(withNull.taskReadiness.status, 'unavailable');
    assert.equal(withNull.taskReadiness.degraded, true);
    assert.deepEqual(withNull.taskReadiness.items, []);
    assert.equal(withNull.ok, true);
});
