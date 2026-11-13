/**
 * 面板勾选写回（2026-11-09 修「勾了刷新又变回未勾」）。
 *
 * 病根：写路由**采信客户端传来的 text** —— 而读侧归约（reduceAcceptanceChecks）
 * 要求 `accept.text` 与**当前契约**的 acceptance[index] **逐字一致**（P0-3a 的判据，
 * 防「amend 之后旧 ✅ 凭空长回来」）。客户端手里的文本可能差一个空格 / 一个标点，
 * 也可能是 amend 之前的旧版本 → 记录写进去了，却永远归约不成「已勾选」，
 * 刷新后又变回未勾（用户在面板上看到的就是「勾选更新不了」）。
 *
 * 现在：**服务端按契约取 text**，客户端那个 text 只用于日志；序号越界 → 400。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createStateRouteHandler, STATE_ROUTE_PATH } from '../src/state-route.js';
import { reduceAcceptanceChecks } from '../src/ledger.js';

const CONTRACT = {
  objective: '把看板做对',
  allow: ['src/'],
  deny: [],
  // ★ 故意带「容易被客户端改坏」的细节：全角标点、空格、括号。
  acceptance: ['跑通测试套件（node --test）', '安检 exit 0', '构建产物与源码哈希一致'],
};

/**
 * 假账本：只实现写路由真正用到的那四个方法（read / currentRevision / append / history）。
 *
 * @param {object|null} contract 当前契约。
 */
function fakeLedger(contract = CONTRACT) {
  const entries = [];
  return {
    entries,
    async read() { return contract; },
    async currentRevision() { return 1; },
    async append(entry) {
      entries.push(entry);
      return entry;
    },
    async history() { return entries; },
  };
}

/**
 * 造一次同源的 POST /api/dsh-goal-contract/state 请求与假响应对象。
 *
 * @param {any} payload 请求体（会被 JSON.stringify）。
 * @param {{origin?: string}} [options]
 */
function postState(payload, { origin = 'http://127.0.0.1:50308' } = {}) {
  const headers = { host: '127.0.0.1:50308' };
  if (origin !== null) headers.origin = origin;
  const res = {
    statusCode: 0,
    headers: {},
    body: null,
    setHeader(name, value) { this.headers[name] = value; },
    end(body) {
      this.body = body;
      return undefined;
    },
  };
  return {
    req: {
      method: 'POST',
      url: STATE_ROUTE_PATH,
      headers,
      body: JSON.stringify(payload),
    },
    res,
    json() { return JSON.parse(res.body); },
  };
}

/** 造一个只读够用的路由处理器。 */
function handlerWith(ledger) {
  return createStateRouteHandler({
    ledger,
    isKnownSession: async () => true,
    logger: { debug() {}, warn() {}, info() {}, error() {} },
    stateDir: '',
  });
}

test('★★ 勾选写回：客户端 text 与契约原文不一致 → 账本里存的是**契约原文**，且能归约成已勾选', async () => {
  const ledger = fakeLedger();
  const handle = handlerWith(ledger);
  const call = postState({
    op: 'acceptance',
    sessionId: 's1',
    index: 0,
    // ★ 客户端手里的文本：少了全角括号里的那半句（真机上就是这么对不上的）。
    text: '跑通测试套件',
    checked: true,
  });
  await handle(call.req, call.res);
  assert.equal(call.res.statusCode, 200, `写回必须成功（实际 body：${call.res.body}）`);
  assert.equal(ledger.entries.length, 1, '★ 只追加一条 accept 记录');
  const entry = ledger.entries[0];
  assert.equal(entry.kind, 'accept');
  assert.equal(entry.accept.index, 0);
  assert.equal(entry.accept.checked, true);
  assert.equal(
    entry.accept.text,
    CONTRACT.acceptance[0],
    '★★ 写进账本的必须是**契约原文**，不是客户端传的那份（不逐字一致就永远归约不成已勾选）',
  );
  // ★ 这条才是用户看到的症状：归约出来必须是 checked=true（否则刷新又变回未勾）。
  const reduce = reduceAcceptanceChecks(ledger.entries, CONTRACT.acceptance);
  assert.equal(reduce.get(0)?.checked, true, '★★ 归约后必须算出「第 1 条已勾选」');
  assert.equal(reduce.get(0)?.text, CONTRACT.acceptance[0]);
});

test('★ 勾选写回：另一条验收项的序号也一样按契约原文写（不是按客户端文本对齐）', async () => {
  const ledger = fakeLedger();
  const handle = handlerWith(ledger);
  const call = postState({
    op: 'acceptance',
    sessionId: 's1',
    index: 1,
    text: '完全不相干的文本',
    checked: true,
  });
  await handle(call.req, call.res);
  assert.equal(call.res.statusCode, 200);
  assert.equal(ledger.entries[0].accept.text, CONTRACT.acceptance[1]);
  const reduce = reduceAcceptanceChecks(ledger.entries, CONTRACT.acceptance);
  assert.equal(reduce.get(1)?.checked, true, '★ 第 2 条必须能归约成已勾选');
  assert.equal(reduce.get(0), undefined, '★ 不许顺带把别的条目点亮');
});

test('★ 勾选写回：取消勾选（checked:false）写回后归约出来是未勾选', async () => {
  const ledger = fakeLedger();
  const handle = handlerWith(ledger);
  const first = postState({ op: 'acceptance', sessionId: 's1', index: 2, text: '旧文本', checked: true });
  await handle(first.req, first.res);
  const second = postState({ op: 'acceptance', sessionId: 's1', index: 2, text: '旧文本', checked: false });
  await handle(second.req, second.res);
  assert.equal(ledger.entries.length, 2, '★ append-only：取消勾选也是**追加**一条，不改旧记录');
  assert.equal(ledger.entries[1].accept.text, CONTRACT.acceptance[2]);
  const reduce = reduceAcceptanceChecks(ledger.entries, CONTRACT.acceptance);
  assert.equal(reduce.get(2)?.checked, false, '★ 最后一条 accept 说了算（取消勾选要生效）');
});

test('★ 勾选写回：序号越界 → 400 + 中文说明，账本一个字都不动', async () => {
  const ledger = fakeLedger();
  const handle = handlerWith(ledger);
  const call = postState({
    op: 'acceptance',
    sessionId: 's1',
    index: CONTRACT.acceptance.length,
    text: '凭空造一条',
    checked: true,
  });
  await handle(call.req, call.res);
  assert.equal(call.res.statusCode, 400, '★ 越界必须 400（不许凭空造一条验收项）');
  const payload = call.json();
  assert.equal(payload.error, 'acceptance-index-out-of-range');
  assert.ok(
    String(payload.message).includes('越界') && String(payload.message).includes('3'),
    `★ 中文说明要点出「越界」和契约里有几条（实际：${payload.message}）`,
  );
  assert.equal(ledger.entries.length, 0, '★ 越界不许写账本');
});

test('★ 勾选写回：这个会话还没有契约（read 返回 null）→ 400，不写账本', async () => {
  const ledger = fakeLedger(null);
  const handle = handlerWith(ledger);
  const call = postState({ op: 'acceptance', sessionId: 's1', index: 0, text: 'x', checked: true });
  await handle(call.req, call.res);
  assert.equal(call.res.statusCode, 400, '★ 没有契约时勾不了（也就没有序号）');
  assert.equal(ledger.entries.length, 0);
});

test('★ 勾选写回：非同源请求仍然 403（这条规矩没变）', async () => {
  const ledger = fakeLedger();
  const handle = handlerWith(ledger);
  const call = postState(
    { op: 'acceptance', sessionId: 's1', index: 0, text: CONTRACT.acceptance[0], checked: true },
    { origin: 'https://evil.example.com' },
  );
  await handle(call.req, call.res);
  assert.equal(call.res.statusCode, 403, '★ 跨源写回必须拒绝');
  assert.equal(ledger.entries.length, 0);
});
