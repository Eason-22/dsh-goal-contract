/**
 * task-174：首次引导「已看过」状态 + 二审「未评审」标记（服务端那半）。
 *
 * 覆盖三件事：
 *   ① `onboarding.json` 的读 / 写（**三种异常都不抛错**、写**幂等**）；
 *   ② 「该不该弹引导」这条判据的**两条反例**（routeExtract 已配 ⇒ false；seen:true ⇒ false）；
 *   ③ 二审「为什么没评审」的**四个取值**（disabled / unavailable / timeout / invalid-output）+ 正常评审过 = null。
 *
 * ★ 这份状态**只落插件自己的 stateDir 文件** —— 绝不往宿主会话日志写自定义事件类型
 *   （宿主只认 KNOWN_SESSION_EVENT_TYPES，仓库外插件写自定义类型会让会话下次打不开）。
 *
 * ⚠ 本文件**不写命名辅助函数**（本仓约定：测试里的辅助函数也会被图谱闸算成未授权的 fn_added）
 *   —— 一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  ONBOARDING_FILE_NAME,
  ONBOARDING_ROUTE_PATH,
  buildStatePayload,
  createStateRouteHandler,
  normalizeCriticUnreviewedPayload,
  normalizeOnboardingPayload,
  onboardingPath,
  readOnboardingState,
  writeOnboardingSeen,
} from '../src/state-route.js';
import {
  CRITIC_UNREVIEWED_REASONS,
  classifyCriticUnreviewedReason,
  criticRouteExtractConfigured,
  shouldShowOnboarding,
} from '../src/index.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/onboarding-state.test.mjs' });

// ── ① onboarding.json 的读 / 写 ────────────────────────────────────────────

test('★ onboarding：文件不存在 ⇒ 视为「没看过」（正常起步，不吵也不抛错）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-onb-'));
  const warns = [];
  const state = readOnboardingState(dir, { logger: { warn: (m) => warns.push(String(m)) } });
  assert.deepEqual(state, { seen: false, seenAt: 0 }, '★ 没看过就是 { seen:false, seenAt:0 }');
  assert.deepEqual(warns, [], '★ 文件不存在是正常起步 ⇒ 不该 warn');
  assert.equal(fs.existsSync(path.join(dir, ONBOARDING_FILE_NAME)), false, '★ 读不写文件');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('★ onboarding：内容不是合法 JSON ⇒ 按「没看过」处理（**不抛错** + 一条 warn）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-onb-'));
  fs.writeFileSync(path.join(dir, ONBOARDING_FILE_NAME), '{ 这不是 JSON', 'utf8');
  const warns = [];
  const state = readOnboardingState(dir, { logger: { warn: (m) => warns.push(String(m)) } });
  assert.deepEqual(state, { seen: false, seenAt: 0 }, '★ 坏 JSON ⇒ 按没看过处理');
  assert.equal(warns.length, 1, '★ 坏 JSON 要留一条 warn（不许静默）');
  assert.match(warns[0], /首次引导状态 JSON 坏了/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('★ onboarding：内容不是对象（数组 / 字符串）⇒ 按「没看过」处理（**不抛错**）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-onb-'));
  fs.writeFileSync(path.join(dir, ONBOARDING_FILE_NAME), '[1,2,3]', 'utf8');
  assert.deepEqual(
    readOnboardingState(dir, { logger: { warn: () => {} } }),
    { seen: false, seenAt: 0 },
    '★ 数组不是对象 ⇒ 按没看过处理',
  );
  fs.writeFileSync(path.join(dir, ONBOARDING_FILE_NAME), '"字符串"', 'utf8');
  assert.deepEqual(
    readOnboardingState(dir, { logger: { warn: () => {} } }),
    { seen: false, seenAt: 0 },
    '★ 字符串不是对象 ⇒ 按没看过处理',
  );
  fs.rmSync(dir, { recursive: true, force: true });
});

test('★ onboarding：状态目录**不可写**（路径被一个文件占住）⇒ 写**不抛错**、回 null + 一条 warn', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-onb-'));
  const blocker = path.join(dir, 'blocker');
  fs.writeFileSync(blocker, '我是个文件，不是目录', 'utf8');
  const warns = [];
  const logger = { warn: (m) => warns.push(String(m)) };
  // ★ 读：路径不可达 ⇒ 按「没看过」处理（不抛错）。
  assert.deepEqual(readOnboardingState(blocker, { logger }), { seen: false, seenAt: 0 });
  // ★ 写：写不进去 ⇒ 回 null（**不抛错**）+ 一条 warn。
  assert.equal(writeOnboardingSeen(blocker, { logger }), null, '★ 写不进去 ⇒ null（不假装成功）');
  assert.ok(warns.length >= 1, '★ 写不进去要留 warn');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('★ onboarding：状态目录为空串 ⇒ 读按「没看过」、写回 null（**都不抛错**）', () => {
  const warns = [];
  const logger = { warn: (m) => warns.push(String(m)) };
  assert.deepEqual(readOnboardingState('', { logger }), { seen: false, seenAt: 0 });
  assert.equal(writeOnboardingSeen('', { logger }), null);
  assert.equal(onboardingPath(''), '', '★ 没有目录 ⇒ 没有路径');
  assert.ok(warns.length >= 2, '★ 两种情况都要留 warn（不许静默）');
});

test('★ onboarding：写 ⇒ 落盘成 `{ seen:true, seenAt:<毫秒> }`，读回来一致', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-onb-'));
  const before = Date.now();
  const written = writeOnboardingSeen(dir, { logger: { warn: () => {} } });
  assert.equal(written.seen, true, '★ 写完就是 seen:true');
  assert.ok(written.seenAt >= before, '★ seenAt 是毫秒时间戳');
  const onDisk = JSON.parse(fs.readFileSync(path.join(dir, ONBOARDING_FILE_NAME), 'utf8'));
  assert.equal(onDisk.seen, true, '★ 磁盘上也是 seen:true');
  assert.equal(onDisk.seenAt, written.seenAt, '★ 磁盘上的 seenAt 与返回值一致');
  const reread = readOnboardingState(dir, { logger: { warn: () => {} } });
  assert.equal(reread.seen, true, '★ 读回来是「看过」');
  assert.equal(reread.seenAt, written.seenAt, '★ 读回来的 seenAt 与写进去的一致');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('★ onboarding：写是**幂等**的 —— 重复写不报错、**不改第一次的 seenAt**', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-onb-'));
  const first = writeOnboardingSeen(dir, { logger: { warn: () => {} } });
  const second = writeOnboardingSeen(dir, { logger: { warn: () => {} } });
  const third = writeOnboardingSeen(dir, { logger: { warn: () => {} } });
  assert.equal(second.seen, true, '★ 重复写还是 seen:true（不报错）');
  assert.equal(second.seenAt, first.seenAt, '★ ★ 重复写**不改第一次的 seenAt**');
  assert.equal(third.seenAt, first.seenAt, '★ 再写一次也不改');
  const onDisk = JSON.parse(fs.readFileSync(path.join(dir, ONBOARDING_FILE_NAME), 'utf8'));
  assert.equal(onDisk.seenAt, first.seenAt, '★ 磁盘上的 seenAt 还是第一次那次的');
  fs.rmSync(dir, { recursive: true, force: true });
});

// ── ② 「该不该弹引导」这条判据（两条反例） ─────────────────────────────────

test('★ 引导判据：抽取模型已单独配过 ⇒ **false**（用户自己会用了，不用再弹）', () => {
  assert.equal(
    shouldShowOnboarding({ seen: false, routeExtractConfigured: true }),
    false,
    '★ 反例一：critic-config.json 里有 routeExtract ⇒ 不弹',
  );
});

test('★ 引导判据：已经看过（seen:true）⇒ **false**（不重复弹）', () => {
  assert.equal(
    shouldShowOnboarding({ seen: true, routeExtractConfigured: false }),
    false,
    '★ 反例二：onboarding.json 里 seen:true ⇒ 不弹',
  );
  assert.equal(
    shouldShowOnboarding({ seen: true, routeExtractConfigured: true }),
    false,
    '★ 两个条件同时满足 ⇒ 也不弹',
  );
});

test('★ 引导判据：两个条件都不满足 ⇒ true（该弹）', () => {
  assert.equal(shouldShowOnboarding({ seen: false, routeExtractConfigured: false }), true);
  assert.equal(shouldShowOnboarding({}), true, '★ 缺参数 ⇒ 当成「都没满足」⇒ 弹');
});

test('★ 引导判据的输入来自真文件：critic-config.json 里**有没有** routeExtract 字段', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-onb-'));
  // ★ 没有这个文件 ⇒ 没配过。
  assert.equal(criticRouteExtractConfigured(dir), false, '★ 文件不存在 ⇒ 没配过');
  // ★ 有文件但没有 routeExtract 字段 ⇒ 没配过。
  fs.writeFileSync(path.join(dir, 'critic-config.json'), JSON.stringify({ provider: 'x', model: 'y' }), 'utf8');
  assert.equal(criticRouteExtractConfigured(dir), false, '★ 没有 routeExtract 字段 ⇒ 没配过');
  // ★ 有 routeExtract 字段 ⇒ 配过了。
  fs.writeFileSync(
    path.join(dir, 'critic-config.json'),
    JSON.stringify({ provider: 'x', model: 'y', routeExtract: { provider: 'siliconflow', model: 'Qwen/Qwen3-8B' } }),
    'utf8',
  );
  assert.equal(criticRouteExtractConfigured(dir), true, '★ 有 routeExtract 字段 ⇒ 配过了');
  // ★ 文件坏了 ⇒ 安静地当成「没配过」（不抛错）。
  fs.writeFileSync(path.join(dir, 'critic-config.json'), '{ 坏了', 'utf8');
  assert.equal(criticRouteExtractConfigured(dir), false, '★ 坏 JSON ⇒ 当成没配过（不抛错）');
  fs.rmSync(dir, { recursive: true, force: true });
});

// ── ③ 二审「为什么没评审」的四个取值 ───────────────────────────────────────

test('★ 二审未评审原因：四个取值各自在什么情况下产生', () => {
  assert.deepEqual(
    [...CRITIC_UNREVIEWED_REASONS].sort(),
    ['disabled', 'invalid-output', 'timeout', 'unavailable'],
    '★ 原因**只有**这四个取值',
  );
  // ① disabled：二审总开关关着（压根没调模型）。
  assert.equal(classifyCriticUnreviewedReason({ enabled: false }), 'disabled');
  // ② unavailable：没有 llm 服务 / 调模型失败。
  assert.equal(
    classifyCriticUnreviewedReason({ degraded: true, reason: '宿主没有 llm 服务（或它没有 stream 方法），本次未评审' }),
    'unavailable',
  );
  assert.equal(
    classifyCriticUnreviewedReason({ degraded: true, reason: '调用模型失败（主路线与兜底路线都试过）：429' }),
    'unavailable',
  );
  // ③ timeout：单次超时到了（AbortController 掐断）。
  assert.equal(
    classifyCriticUnreviewedReason({ degraded: true, reason: '调用模型失败：The operation was aborted' }),
    'timeout',
  );
  assert.equal(
    classifyCriticUnreviewedReason({ degraded: true, reason: '调用模型失败：request timeout' }),
    'timeout',
  );
  assert.equal(
    classifyCriticUnreviewedReason({ degraded: true, reason: '调用模型失败：请求超时' }),
    'timeout',
  );
  // ④ invalid-output：模型回的不是合法 JSON。
  assert.equal(
    classifyCriticUnreviewedReason({ degraded: true, reason: '模型返回的不是合法 JSON' }),
    'invalid-output',
  );
  assert.equal(
    classifyCriticUnreviewedReason({ degraded: true, reason: '兜底模型返回的不是合法 JSON' }),
    'invalid-output',
  );
  // ★ 正常评审过 ⇒ null（不是「没评审」）。
  assert.equal(classifyCriticUnreviewedReason({ degraded: false, reason: '说得挺好' }), null);
  assert.equal(classifyCriticUnreviewedReason({}), null);
});

test('★ 二审未评审原因：**只读已有的信息**（不改 verdict、不改降级行为、不多调模型）', () => {
  // ★ 输入只有三个字段：开关、降级标记、critic.js 已经写好的原因文本。
  assert.equal(
    typeof classifyCriticUnreviewedReason({ enabled: true, degraded: true, reason: 'x' }),
    'string',
    '★ 分类结果是一个字符串（不是对象）',
  );
  // ★ 非降级 ⇒ 一律 null（哪怕原因文本里带着「不是合法 JSON」也不算数）。
  assert.equal(
    classifyCriticUnreviewedReason({ degraded: false, reason: '模型返回的不是合法 JSON' }),
    null,
    '★ 没降级就是审过了 ⇒ null',
  );
});

// ── ④ 载荷里多出来的两个键 ────────────────────────────────────────────────

test('★ 载荷：传了 onboarding / criticUnreviewed ⇒ 两个键都在，且形状固定', () => {
  const payload = buildStatePayload({
    sessionId: 's1',
    entries: [],
    onboarding: { shouldShow: true, seen: false, seenAt: 0 },
    criticUnreviewed: { reason: 'timeout', at: 1234 },
  });
  assert.deepEqual(payload.onboarding, { shouldShow: true, seen: false, seenAt: 0 });
  assert.deepEqual(payload.criticUnreviewed, { reason: 'timeout', at: 1234 });
  assert.deepEqual(
    Object.keys(payload.onboarding).sort(),
    ['seen', 'seenAt', 'shouldShow'],
    '★ onboarding 的形状永远是三个键',
  );
  assert.deepEqual(
    Object.keys(payload.criticUnreviewed).sort(),
    ['at', 'reason'],
    '★ criticUnreviewed 的形状永远是两个键',
  );
});

test('★ 载荷：**没传**这两个键 ⇒ 载荷里一个字都不多（投影那条路的载荷不变）', () => {
  const payload = buildStatePayload({ sessionId: 's1', entries: [] });
  assert.equal('onboarding' in payload, false, '★ 没传就没有 onboarding 键');
  assert.equal('criticUnreviewed' in payload, false, '★ 没传就没有 criticUnreviewed 键');
});

test('★ 载荷：形状不对 ⇒ 净化成安全形状（不该把脏数据带给前端）', () => {
  assert.deepEqual(normalizeOnboardingPayload(null), { shouldShow: false, seen: false, seenAt: 0 });
  assert.deepEqual(normalizeOnboardingPayload('乱来'), { shouldShow: false, seen: false, seenAt: 0 });
  assert.deepEqual(
    normalizeOnboardingPayload({ shouldShow: '是', seen: 1, seenAt: 'x' }),
    { shouldShow: false, seen: false, seenAt: 0 },
    '★ 非布尔一律当 false',
  );
  assert.deepEqual(normalizeCriticUnreviewedPayload({ reason: '瞎编的', at: 5 }), { reason: null, at: 5 });
  assert.deepEqual(normalizeCriticUnreviewedPayload(null), { reason: null, at: 0 });
  assert.deepEqual(
    normalizeCriticUnreviewedPayload({ reason: 'invalid-output', at: 7 }),
    { reason: 'invalid-output', at: 7 },
    '★ 白名单里的取值原样保留',
  );
});

// ── ⑤ 状态路由：GET 读 / POST 写（幂等） ───────────────────────────────────

test('★ 路由：POST /api/dsh-goal-contract/onboarding ⇒ 写盘；GET ⇒ 读回；重复 POST 不改 seenAt', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-onb-'));
  const ledger = createLedger(memoryLedgerPort());
  const handler = createStateRouteHandler({ ledger, isKnownSession: () => true, stateDir: dir });
  const headers = { host: '127.0.0.1:56740', origin: 'http://127.0.0.1:56740' };

  // ★ 先 GET：还没看过。
  let body = '';
  let res = { statusCode: 0, end(payload) { body = payload; return this; } };
  await handler({ method: 'GET', url: ONBOARDING_ROUTE_PATH, headers }, res);
  assert.equal(res.statusCode, 200);
  let parsed = JSON.parse(body);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.onboarding.seen, false, '★ 还没写 ⇒ 没看过');
  assert.equal(fs.existsSync(path.join(dir, ONBOARDING_FILE_NAME)), false, '★ GET 不写盘');

  // ★ POST：写「已经看过」。
  body = '';
  res = { statusCode: 0, end(payload) { body = payload; return this; } };
  await handler({ method: 'POST', url: ONBOARDING_ROUTE_PATH, headers }, res);
  assert.equal(res.statusCode, 200, '★ POST 成功');
  parsed = JSON.parse(body);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.onboarding.seen, true, '★ 写完就是看过');
  const firstSeenAt = parsed.onboarding.seenAt;
  assert.ok(firstSeenAt > 0, '★ seenAt 是毫秒时间戳');

  // ★ 再 GET：读得到。
  body = '';
  res = { statusCode: 0, end(payload) { body = payload; return this; } };
  await handler({ method: 'GET', url: ONBOARDING_ROUTE_PATH, headers }, res);
  parsed = JSON.parse(body);
  assert.equal(parsed.onboarding.seen, true, '★ GET 读得到「看过」');
  assert.equal(parsed.onboarding.seenAt, firstSeenAt, '★ GET 读到的 seenAt 与写进去的一致');

  // ★ 再 POST：**幂等** —— 不报错、不改第一次的 seenAt。
  body = '';
  res = { statusCode: 0, end(payload) { body = payload; return this; } };
  await handler({ method: 'POST', url: ONBOARDING_ROUTE_PATH, headers }, res);
  assert.equal(res.statusCode, 200, '★ 重复 POST 不报错');
  parsed = JSON.parse(body);
  assert.equal(parsed.onboarding.seenAt, firstSeenAt, '★ ★ 重复 POST 不改第一次的 seenAt');

  fs.rmSync(dir, { recursive: true, force: true });
});

test('★ 路由：POST 到 onboarding 走**同源判定**（非同源 ⇒ 403，不写盘）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-onb-'));
  const ledger = createLedger(memoryLedgerPort());
  const handler = createStateRouteHandler({ ledger, isKnownSession: () => true, stateDir: dir });
  let body = '';
  const res = { statusCode: 0, end(payload) { body = payload; return this; } };
  await handler({
    method: 'POST',
    url: ONBOARDING_ROUTE_PATH,
    headers: { host: '127.0.0.1:56740', origin: 'http://evil.example.com' },
  }, res);
  assert.equal(res.statusCode, 403, '★ 跨源请求被拒');
  assert.equal(JSON.parse(body).ok, false);
  assert.equal(fs.existsSync(path.join(dir, ONBOARDING_FILE_NAME)), false, '★ 被拒的请求不写盘');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('★ 路由：状态载荷里带得到 onboarding / criticUnreviewed 两个键（回调给了就有）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: () => true,
    onboardingState: () => ({ shouldShow: true, seen: false, seenAt: 0 }),
    criticUnreviewed: () => ({ reason: 'unavailable', at: 99 }),
  });
  let body = '';
  const res = { statusCode: 0, end(payload) { body = payload; return this; } };
  await handler({ method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=s1', headers: {} }, res);
  assert.equal(res.statusCode, 200);
  const parsed = JSON.parse(body);
  assert.deepEqual(parsed.onboarding, { shouldShow: true, seen: false, seenAt: 0 }, '★ 载荷带 onboarding');
  assert.deepEqual(parsed.criticUnreviewed, { reason: 'unavailable', at: 99 }, '★ 载荷带 criticUnreviewed');
});

test('★ 路由：回调抛错 ⇒ 降级成「不弹 / 没未评审」，**不许打穿整条状态路由**', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: () => true,
    onboardingState: () => { throw new Error('读盘炸了'); },
    criticUnreviewed: () => { throw new Error('读盘炸了'); },
  });
  let body = '';
  const res = { statusCode: 0, end(payload) { body = payload; return this; } };
  await handler({ method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=s1', headers: {} }, res);
  assert.equal(res.statusCode, 200, '★ 路由还活着');
  const parsed = JSON.parse(body);
  assert.equal(parsed.onboarding.shouldShow, false, '★ 读不到 ⇒ 按「不弹」处理');
  assert.equal(parsed.criticUnreviewed.reason, null, '★ 读不到 ⇒ 按「没未评审」处理');
});
