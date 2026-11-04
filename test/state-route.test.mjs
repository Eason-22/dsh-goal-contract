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

import {
  STATE_ROUTE_PATH,
  STATE_ROUTE_PREFIX,
  buildStatePayload,
  createStateRouteHandler,
  registerStateRoute,
  resolveRouteSessionId,
} from '../src/state-route.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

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
  assert.equal(STATE_ROUTE_PREFIX, '/_dsh/goal-board');
  assert.equal(STATE_ROUTE_PATH, '/_dsh/goal-board/state');
  assert.ok(STATE_ROUTE_PATH.startsWith(STATE_ROUTE_PREFIX));
});

test('会话 id 解析：只认请求里显式带来的那个（没有回退到「当前会话」）', () => {
  assert.equal(resolveRouteSessionId(new URL('http://x/_dsh/goal-board/state?sessionId=s9')), 's9');
  assert.equal(resolveRouteSessionId(new URL('http://x/_dsh/goal-board/state')), '');
  assert.equal(resolveRouteSessionId(new URL('http://x/_dsh/goal-board/state?sessionId=')), '');
  assert.equal(resolveRouteSessionId(new URL('http://x/_dsh/goal-board/state?sessionId=%20s9%20')), 's9');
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
  await handler({ method: 'GET', url: '/_dsh/goal-board/state?sessionId=s1', headers: { host: 'localhost' } }, res);

  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(res.body);
  assert.equal(payload.ok, true);
  assert.equal(payload.sessionId, 's1');
  assert.equal(payload.revision, 1);
  assert.deepEqual(payload.contract, CONTRACT);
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
  await handler({ method: 'GET', url: '/_dsh/goal-board/state?sessionId=s1', headers: { host: 'localhost' } }, res1);
  assert.equal(res1.statusCode, 200);
  const payload1 = JSON.parse(res1.body);
  assert.equal(payload1.sessionId, 's1');
  assert.equal(payload1.contract.objective, CONTRACT.objective, 's1 必须只看到 s1 的目标');
  assert.equal(payload1.entries.length, 1);

  const res2 = { statusCode: 0, body: '', end(body) { this.body = body; return this; } };
  await handler({ method: 'GET', url: '/_dsh/goal-board/state?sessionId=s2', headers: { host: 'localhost' } }, res2);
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
  await handler({ method: 'GET', url: '/_dsh/goal-board/state?sessionId=s1', headers: { host: 'localhost' } }, res);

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
  await handler({ method: 'GET', url: '/_dsh/goal-board/state?sessionId=s1', headers: { host: 'localhost' } }, res);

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
  await handler({ method: 'GET', url: '/_dsh/goal-board/state?sessionId=other', headers: { host: 'localhost' } }, res);

  assert.equal(res.statusCode, 403);
  const payload = JSON.parse(res.body);
  assert.equal(payload.ok, false);
  assert.equal(payload.error, 'session-not-current');
  assert.equal(payload.contract, undefined, '拒绝时不能回任何契约内容');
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
  await handler({ method: 'GET', url: '/_dsh/goal-board/state', headers: { host: 'localhost' } }, res);

  assert.equal(res.statusCode, 403);
  const payload = JSON.parse(res.body);
  assert.equal(payload.ok, false);
  assert.equal(payload.error, 'session-id-required');
  assert.equal(payload.contract, undefined, '拒绝时不能回任何契约内容');
});

test('路由：路径不对 → 404；非 GET → 405', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: (id) => id === 's1',
    logger: { warn() {}, debug() {} },
  });
  const res2 = { statusCode: 0, body: '', end(body) { this.body = body; return this; } };
  await handler({ method: 'GET', url: '/_dsh/goal-board/other', headers: { host: 'localhost' } }, res2);
  assert.equal(res2.statusCode, 404);

  const res3 = { statusCode: 0, body: '', end(body) { this.body = body; return this; } };
  await handler({ method: 'POST', url: '/_dsh/goal-board/state?sessionId=s1', headers: { host: 'localhost' } }, res3);
  assert.equal(res3.statusCode, 405, '这条路由是只读的');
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
