/**
 * T3（回包瘦身）的用例：状态回包**默认只发最近 PANEL_ENTRY_LIMIT 条**，
 * 外加 `entryTotal` / `entriesTruncated` 两个新字段与 `entryLimit` 请求参数。
 *
 * ★ 本单最容易踩的坑：**派生字段必须按全量算**。
 *   轮次流水 / 目标卡 / 未完结清单 / 拦截留痕 都是从**全量历史**归约出来的 ——
 *   拿裁剪后的那 200 条去算，面板会少算轮次、丢掉早年的目标卡。
 *   所以下面每条用例都把「老条目」放在**最前面**（必然落在裁剪之外），
 *   然后断言它**照样**出现在派生字段里。
 *
 * ⚠ 本文件**不写命名辅助函数**（图谱闸按「新增函数」授权，测试里的辅助函数
 *   也会被算成未授权的 fn_added）——一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PANEL_ENTRY_LIMIT,
  PANEL_ENTRY_MAX_LIMIT,
  buildAcceptanceProgress,
  buildStatePayload,
  createStateRouteHandler,
  normalizeEntryLimit,
  parseStateRequestBody,
  resolveRouteEntryLimit,
  trimEntriesToLimit,
} from '../src/state-route.js';

const CONTRACT = {
  objective: '做目标面板',
  allow: ['src/**'],
  deny: ['dist/**'],
  acceptance: ['测试通过'],
};

test('T3-1 面板条数上限：默认 200（唯一真相在 ledger.js，这里只是再导出）', () => {
  assert.equal(PANEL_ENTRY_LIMIT, 200);
  assert.equal(PANEL_ENTRY_MAX_LIMIT, 5000);
});

test('T3-2 归一化 entryLimit：缺省/非法值回落默认，0 = 全量，超过上限按上限', () => {
  assert.equal(normalizeEntryLimit(undefined), PANEL_ENTRY_LIMIT);
  assert.equal(normalizeEntryLimit(null), PANEL_ENTRY_LIMIT);
  assert.equal(normalizeEntryLimit(-1), PANEL_ENTRY_LIMIT);
  assert.equal(normalizeEntryLimit(-100), PANEL_ENTRY_LIMIT);
  assert.equal(normalizeEntryLimit('abc'), PANEL_ENTRY_LIMIT);
  assert.equal(normalizeEntryLimit(1.5), PANEL_ENTRY_LIMIT);
  assert.equal(normalizeEntryLimit(Number.NaN), PANEL_ENTRY_LIMIT);
  assert.equal(normalizeEntryLimit(Number.POSITIVE_INFINITY), PANEL_ENTRY_LIMIT);
  assert.equal(normalizeEntryLimit(0), 0);
  assert.equal(normalizeEntryLimit(1), 1);
  assert.equal(normalizeEntryLimit(50), 50);
  assert.equal(normalizeEntryLimit(PANEL_ENTRY_MAX_LIMIT), PANEL_ENTRY_MAX_LIMIT);
  assert.equal(normalizeEntryLimit(PANEL_ENTRY_MAX_LIMIT + 1), PANEL_ENTRY_MAX_LIMIT);
});

test('T3-3 裁剪纯函数：取最后 N 条（最新的在末尾），全量也受硬上限约束', () => {
  const list = Array.from({ length: 300 }, (_, i) => ({ kind: 'note', at: i }));
  const trimmed = trimEntriesToLimit(list, PANEL_ENTRY_LIMIT);
  assert.equal(trimmed.total, 300);
  assert.equal(trimmed.entries.length, 200);
  assert.equal(trimmed.truncated, true);
  assert.equal(trimmed.entries[0].at, 100, '留的是最后 200 条（最老的那条是第 101 条）');
  assert.equal(trimmed.entries[trimmed.entries.length - 1].at, 299, '最后一条是最新的');

  const full = trimEntriesToLimit(list, 0);
  assert.equal(full.entries.length, 300);
  assert.equal(full.truncated, false);

  const big = trimEntriesToLimit(
    Array.from({ length: PANEL_ENTRY_MAX_LIMIT + 10 }, (_, i) => ({ kind: 'note', at: i })),
    0,
  );
  assert.equal(big.total, PANEL_ENTRY_MAX_LIMIT + 10);
  assert.equal(big.entries.length, PANEL_ENTRY_MAX_LIMIT);
  assert.equal(big.truncated, true, '全量也受硬上限约束，超了如实标「裁过」');
});

test('T3-4 请求体解析：entryLimit 缺省 = 默认；非法值不抛、回落默认', () => {
  assert.equal(parseStateRequestBody(JSON.stringify({ sessionId: 's1' })).value.entryLimit, PANEL_ENTRY_LIMIT);
  assert.equal(parseStateRequestBody(JSON.stringify({ sessionId: 's1', entryLimit: 0 })).value.entryLimit, 0);
  assert.equal(parseStateRequestBody(JSON.stringify({ sessionId: 's1', entryLimit: 30 })).value.entryLimit, 30);
  assert.equal(parseStateRequestBody(JSON.stringify({ sessionId: 's1', entryLimit: -3 })).value.entryLimit, PANEL_ENTRY_LIMIT);
  assert.equal(parseStateRequestBody(JSON.stringify({ sessionId: 's1', entryLimit: 'x' })).value.entryLimit, PANEL_ENTRY_LIMIT);
  assert.equal(parseStateRequestBody(JSON.stringify({ sessionId: 's1', entryLimit: 1.5 })).value.entryLimit, PANEL_ENTRY_LIMIT);
  // ★ GET 入口同一套口径（老入口也认「要几条」）。
  assert.equal(resolveRouteEntryLimit(new URL('http://x/api/dsh-goal-contract/state?sessionId=s1')), PANEL_ENTRY_LIMIT);
  assert.equal(resolveRouteEntryLimit(new URL('http://x/api/dsh-goal-contract/state?entryLimit=0')), 0);
  assert.equal(resolveRouteEntryLimit(new URL('http://x/api/dsh-goal-contract/state?entryLimit=7')), 7);
  assert.equal(resolveRouteEntryLimit(new URL('http://x/api/dsh-goal-contract/state?entryLimit=zzz')), PANEL_ENTRY_LIMIT);
});

test('T3-5 buildStatePayload：缺省时 entryTotal = 全量条数、entriesTruncated = false（老行为兼容）', () => {
  const payload = buildStatePayload({ sessionId: 's1', contract: CONTRACT, revision: 3, entries: [{ kind: 'declare' }, { kind: 'note' }] });
  assert.equal(payload.ok, true);
  assert.equal(payload.sessionId, 's1');
  assert.equal(payload.revision, 3);
  assert.equal(payload.entries.length, 2, '没传裁剪结果 → entries 仍是全量（老行为）');
  assert.equal(payload.entryTotal, 2);
  assert.equal(payload.entriesTruncated, false);
});

test('T3-6 路由默认裁剪：只回最近 200 条，entryTotal 如实报全量条数', async () => {
  const entries = Array.from({ length: 300 }, (_, i) => ({ kind: 'note', at: i, goalId: 's1' }));
  const handler = createStateRouteHandler({
    ledger: {
      read: async () => CONTRACT,
      history: async () => entries,
      currentRevision: async () => 7,
      debts: async () => [],
    },
    isKnownSession: () => true,
    logger: { warn() {}, debug() {} },
  });
  let body = '';
  const res = { statusCode: 0, end(payload) { body = payload; return this; } };
  await handler({ method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=s1', headers: {} }, res);
  assert.equal(res.statusCode, 200);
  const parsed = JSON.parse(body);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.entries.length, PANEL_ENTRY_LIMIT, '默认只发最近 200 条');
  assert.equal(parsed.entryTotal, 300, '全量条数如实报出来');
  assert.equal(parsed.entriesTruncated, true);
  assert.equal(parsed.entries[0].at, 100, '留的是最后 200 条');
  assert.equal(parsed.entries[parsed.entries.length - 1].at, 299);
  assert.equal(parsed.sessionId, 's1', '旧字段语义没变');
  assert.equal(parsed.revision, 7);
  assert.deepEqual(parsed.contract, CONTRACT);
});

test('T3-7 entryLimit=0 → 全量；超过硬上限就截到上限并如实标「裁过」', async () => {
  const entries = Array.from({ length: 300 }, (_, i) => ({ kind: 'note', at: i, goalId: 's1' }));
  const handler = createStateRouteHandler({
    ledger: {
      read: async () => CONTRACT,
      history: async () => entries,
      currentRevision: async () => 7,
      debts: async () => [],
    },
    isKnownSession: () => true,
    logger: { warn() {}, debug() {} },
  });
  let body = '';
  const res = { statusCode: 0, end(payload) { body = payload; return this; } };
  await handler({
    method: 'POST',
    url: '/api/dsh-goal-contract/state',
    headers: {},
    body: JSON.stringify({ sessionId: 's1', entryLimit: 0 }),
    onData: () => {},
    onEnd: () => {},
  }, res);
  assert.equal(res.statusCode, 200);
  const parsed = JSON.parse(body);
  assert.equal(parsed.entries.length, 300, 'entryLimit=0 → 全量');
  assert.equal(parsed.entryTotal, 300);
  assert.equal(parsed.entriesTruncated, false);

  const big = Array.from({ length: PANEL_ENTRY_MAX_LIMIT + 25 }, (_, i) => ({ kind: 'note', at: i, goalId: 's1' }));
  const handler2 = createStateRouteHandler({
    ledger: {
      read: async () => CONTRACT,
      history: async () => big,
      currentRevision: async () => 9,
      debts: async () => [],
    },
    isKnownSession: () => true,
    logger: { warn() {}, debug() {} },
  });
  let body2 = '';
  const res2 = { statusCode: 0, end(payload) { body2 = payload; return this; } };
  await handler2({
    method: 'POST',
    url: '/api/dsh-goal-contract/state',
    headers: {},
    body: JSON.stringify({ sessionId: 's1', entryLimit: 0 }),
    onData: () => {},
    onEnd: () => {},
  }, res2);
  const parsed2 = JSON.parse(body2);
  assert.equal(parsed2.entries.length, PANEL_ENTRY_MAX_LIMIT, '全量也受硬上限约束');
  assert.equal(parsed2.entryTotal, PANEL_ENTRY_MAX_LIMIT + 25);
  assert.equal(parsed2.entriesTruncated, true);
});

test('T3-8 非法 entryLimit 回落默认（不抛错、不当全量）', async () => {
  const entries = Array.from({ length: 300 }, (_, i) => ({ kind: 'note', at: i, goalId: 's1' }));
  const handler = createStateRouteHandler({
    ledger: {
      read: async () => CONTRACT,
      history: async () => entries,
      currentRevision: async () => 7,
      debts: async () => [],
    },
    isKnownSession: () => true,
    logger: { warn() {}, debug() {} },
  });
  for (const bad of [-1, 'abc', 1.5, null, Number.NaN]) {
    let body = '';
    const res = { statusCode: 0, end(payload) { body = payload; return this; } };
    await handler({
      method: 'POST',
      url: '/api/dsh-goal-contract/state',
      headers: {},
      body: JSON.stringify({ sessionId: 's1', entryLimit: bad }),
      onData: () => {},
      onEnd: () => {},
    }, res);
    assert.equal(res.statusCode, 200, `entryLimit=${String(bad)} 不该把路由打穿`);
    const parsed = JSON.parse(body);
    assert.equal(parsed.entries.length, PANEL_ENTRY_LIMIT, `entryLimit=${String(bad)} → 回落默认 200`);
    assert.equal(parsed.entryTotal, 300);
    assert.equal(parsed.entriesTruncated, true);
  }
});

test('T3-9 ★ 派生字段仍按**全量**算：老目标卡 / 未完结清单 / 轮次流水一个都不能少', async () => {
  // ★ 老条目放在**最前面**（必然落在「最近 200 条」之外）。
  const entries = [
    { kind: 'card', at: 1, goalId: 's1', card: { objective: '老目标卡', doing: ['在做'], done: [], next: '下一步', quote: '', hint: '', near: '', conf: 0.9, notes: [], at: 1 } },
    { kind: 'queue', at: 2, goalId: 's1', queue: { id: 'q-old', text: '老想法', status: 'open' } },
    ...Array.from({ length: 250 }, (_, i) => ({
      kind: 'round',
      at: 10 + i,
      goalId: 's1',
      intent: '推进',
      outcome: 'progressed',
      effectiveOutcome: 'progressed',
      suspicious: false,
      blocker: '',
    })),
  ];
  const handler = createStateRouteHandler({
    ledger: {
      read: async () => CONTRACT,
      history: async () => entries,
      currentRevision: async () => 11,
      debts: async () => [],
    },
    isKnownSession: () => true,
    logger: { warn() {}, debug() {} },
  });
  let body = '';
  const res = { statusCode: 0, end(payload) { body = payload; return this; } };
  await handler({ method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=s1', headers: {} }, res);
  assert.equal(res.statusCode, 200);
  const parsed = JSON.parse(body);
  assert.equal(parsed.entries.length, PANEL_ENTRY_LIMIT, '条目被裁到 200');
  assert.equal(parsed.entryTotal, 252);
  assert.equal(parsed.entriesTruncated, true);
  // ★ 老目标卡在**裁剪之外**，但派生字段照样算得出来。
  assert.ok(parsed.card, '目标卡按全量算 —— 老的那张也得在');
  assert.equal(parsed.card.objective, '老目标卡');
  assert.equal(parsed.queue.length, 1, '未完结清单按全量算');
  assert.equal(parsed.queue[0].id, 'q-old');
  assert.equal(parsed.rounds.total, 250, '轮次流水按全量算（不是只算可见的那 200 条里那几条）');
});

test('T3-10 旧请求（不带 entryLimit）行为兼容：老字段一个都不少，形状不变', async () => {
  const entries = [{ kind: 'note', at: 1, goalId: 's1' }];
  const handler = createStateRouteHandler({
    ledger: {
      read: async () => CONTRACT,
      history: async () => entries,
      currentRevision: async () => 2,
      debts: async () => [],
    },
    isKnownSession: () => true,
    logger: { warn() {}, debug() {} },
  });
  let body = '';
  const res = { statusCode: 0, end(payload) { body = payload; return this; } };
  await handler({ method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=s1', headers: {} }, res);
  assert.equal(res.statusCode, 200);
  const parsed = JSON.parse(body);
  for (const key of ['ok', 'sessionId', 'contract', 'revision', 'entries', 'recalls', 'injectionToggles', 'injectionAudit', 'notes', 'debts', 'rounds', 'card', 'queue', 'waived', 'blocks', 'critic', 'stuck', 'nativeGoal', 'nativeSync', 'goalStatus', 'sources', 'align', 'goalChangePending', 'goalGateDebug', 'approvalPending', 'contractStale']) {
    assert.ok(Object.prototype.hasOwnProperty.call(parsed, key), `字段 ${key} 不能少`);
  }
  assert.ok(Array.isArray(parsed.notes), 'state.notes 恒为数组');
  assert.equal(Object.prototype.hasOwnProperty.call(parsed, 'execDoc'), false, 'state 不再下发 execDoc');
  assert.equal(parsed.entries.length, 1);
  assert.equal(parsed.entryTotal, 1);
  assert.equal(parsed.entriesTruncated, false);
});

// ── t10：把「200 是**计数上限**、不是体积上限」钉成会红的断言 ──────────────────
//
// ★ 为什么要多这两条（t6 验证的教训）：T1 的回包裁剪只承诺「最近 200 条」，
//   而当时的验收目标写的是「≤0.30MB」—— 实测 200 条 = 1.05MB，两者互相矛盾。
//   队长拍板（t10）：保留 200 这个**条数**口径，把「它不是体积承诺」写进代码与测试。
//   ⇒ 下面两条防的是**同一个误解的复发**：
//     ① 裁剪结果必须**恰好** min(200, 全量) 条（多一条少一条都红）；
//     ② 同样 200 条下，条目越大回包字节数必须**严格变大**（200 条 ≠ 固定体积）。

test('T3-11 ★ 裁剪恰好 min(PANEL_ENTRY_LIMIT, 全量) 条：entryTotal 是全量、entriesTruncated 只在真裁时 true', () => {
  for (const total of [0, 1, 199, 200, 201, 300]) {
    const list = Array.from({ length: total }, (_, i) => ({ kind: 'note', at: i }));
    const trimmed = trimEntriesToLimit(list, PANEL_ENTRY_LIMIT);
    assert.equal(
      trimmed.entries.length,
      Math.min(PANEL_ENTRY_LIMIT, total),
      `total=${total}：裁剪结果必须恰好是 min(200, ${total}) 条`,
    );
    assert.equal(trimmed.total, total, `total=${total}：entryTotal 必须是全量条数`);
    assert.equal(
      trimmed.truncated,
      total > PANEL_ENTRY_LIMIT,
      `total=${total}：entriesTruncated 只在真的裁掉时才是 true`,
    );

    // ★ 同一份口径也要在**回包**上成立（buildStatePayload 是状态路由与投影共用的出口）。
    const payload = buildStatePayload({
      sessionId: 's1',
      contract: CONTRACT,
      revision: 1,
      entries: list,
      visibleEntries: trimmed.entries,
      entryTotal: trimmed.total,
      entriesTruncated: trimmed.truncated,
    });
    assert.equal(
      payload.entries.length,
      Math.min(PANEL_ENTRY_LIMIT, total),
      `total=${total}：回包 entries 必须是 min(200, ${total}) 条`,
    );
    assert.equal(payload.entryTotal, total, `total=${total}：回包 entryTotal 必须是全量`);
    assert.equal(
      payload.entriesTruncated,
      total > PANEL_ENTRY_LIMIT,
      `total=${total}：回包 entriesTruncated 必须如实`,
    );
  }
});

test('T3-12 ★ 200 是**计数上限**、不是体积上限：同样 200 条，条目越大回包字节数严格变大', () => {
  // ★ 同样 200 条，只有「条目里的大字段」不同 —— 回包字节数必须严格变大。
  //   这条是**防复发断言**：以后谁把「200 条」当成「0.3MB 的等价物」，
  //   或者拿「条数对了」当成「体积达标」，这里就会红。
  const small = Array.from({ length: PANEL_ENTRY_LIMIT }, (_, i) => ({ kind: 'note', at: i, goalId: 's1' }));
  const big = Array.from({ length: PANEL_ENTRY_LIMIT }, (_, i) => ({
    kind: 'note',
    at: i,
    goalId: 's1',
    // ★ 真实账本里的大字段就是这个量级（accept / milestone / amend 带整份契约快照）。
    reason: 'x'.repeat(4000),
  }));
  const smallTrim = trimEntriesToLimit(small, PANEL_ENTRY_LIMIT);
  const bigTrim = trimEntriesToLimit(big, PANEL_ENTRY_LIMIT);
  assert.equal(smallTrim.entries.length, PANEL_ENTRY_LIMIT, '小条目：正好 200 条');
  assert.equal(bigTrim.entries.length, PANEL_ENTRY_LIMIT, '大条目：也正好 200 条（条数一样）');
  assert.equal(smallTrim.truncated, false, '200 条本身没超上限 ⇒ 没裁');
  assert.equal(bigTrim.truncated, false, '200 条本身没超上限 ⇒ 没裁');

  const smallBytes = Buffer.byteLength(JSON.stringify(buildStatePayload({
    sessionId: 's1',
    contract: CONTRACT,
    revision: 1,
    entries: small,
    visibleEntries: smallTrim.entries,
    entryTotal: smallTrim.total,
    entriesTruncated: smallTrim.truncated,
  })), 'utf8');
  const bigBytes = Buffer.byteLength(JSON.stringify(buildStatePayload({
    sessionId: 's1',
    contract: CONTRACT,
    revision: 1,
    entries: big,
    visibleEntries: bigTrim.entries,
    entryTotal: bigTrim.total,
    entriesTruncated: bigTrim.truncated,
  })), 'utf8');

  assert.ok(
    bigBytes > smallBytes,
    `★★ 同样 200 条，大字段条目必须产生更大的回包（小 ${smallBytes}B / 大 ${bigBytes}B）`,
  );
  // ★ 差值要**足够大**才说明「体积由条目内容决定」（4000 字 × 200 条 ≈ 800KB 量级）。
  assert.ok(
    bigBytes - smallBytes > 500 * 1024,
    `★★ 体积差必须来自条目内容本身（小 ${smallBytes}B / 大 ${bigBytes}B，差 ${bigBytes - smallBytes}B）`,
  );
});

test('T3-13 ★★★ B2b：父项 checked 与客户端树同一把尺（里程碑全做完 ⇒ 父项勾上，explicit 仍是 false）', () => {
  // ★ t15 复审 blocker：服务端 rows.checked 只发「显式勾选」时，把里程碑逐条勾完的
  //   条目在树上不勾 —— 计数 1/1、树 0/1，两把尺。这里钉住父项聚合口径。
  const contract = {
    objective: '做目标面板',
    acceptance: [{
      title: '验收A',
      milestones: [{ id: 'm1', title: '一' }, { id: 'm2', title: '二' }],
    }],
  };
  const entries = [
    { kind: 'accept', at: 1, goalId: 's1', accept: { text: '验收A', milestone: 'm1', checked: true } },
    { kind: 'accept', at: 2, goalId: 's1', accept: { text: '验收A', milestone: 'm2', checked: true } },
  ];
  const progress = buildAcceptanceProgress(entries, contract);
  assert.equal(progress.rows.length, 1, '一条验收条目');
  assert.equal(progress.rows[0].checked, true, '★★ 里程碑全做完 ⇒ 父项聚合勾上（与客户端 formatAcceptanceProgressView 同尺）');
  assert.equal(progress.rows[0].explicit, false, '★★ 但显式态仍是 false —— 写回翻转必须用它');
  assert.deepEqual(progress.rows[0].children.map((one) => one.checked), [true, true], '两个里程碑都勾上');
  // ★ 反向：显式勾了父项 ⇒ explicit=true、checked=true。
  const explicit = buildAcceptanceProgress(
    [{ kind: 'accept', at: 3, goalId: 's1', accept: { text: '验收A', checked: true } }],
    contract,
  );
  assert.equal(explicit.rows[0].explicit, true, '★ 显式勾父项时 explicit=true');
  assert.equal(explicit.rows[0].checked, true, '★ checked 也为 true');
});
