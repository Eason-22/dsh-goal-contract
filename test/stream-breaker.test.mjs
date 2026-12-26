// ── src/stream-breaker.js 的端到端行为测试 ─────────────────────────────────
//
// 判据照抄 dsh-loop-guard 的 `TextRepetitionDetector`：**连续 N 个规范化后
// 完全相同的 text-delta** 才算重复（默认 60）。这个文件验两件事：
//   ① 计数判据本身对不对（含对照组，防误报）
//   ② 命中后吐出的终止 chunk 是否满足三条硬约束（tool-call 不许切 / 显式 finish / 用 stop）

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTerminal,
  createDeltaCounter,
  createStreamBreaker,
  DEFAULT_DELTA_REPEAT_MAX,
  MIN_SOFT_REPEAT,
  normalizeDelta,
  resolveSoftLimit,
  SOFT_WARN_LEAD,
} from '../src/stream-breaker.js';

// ★★ 2026-12-08：第四节要起**真插件**（apply）验接线（命中后不许再 steer）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply, writeStuckOverride } from '../src/index.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/stream-breaker.test.mjs' });

/** 造一个假的 next()：把给定 chunk 数组当成流吐出来。 */
const streamOf = (chunks) => () => (async function* () {
  for (const c of chunks) yield c;
})();

/** 收集一个 async iterable 的全部产出。 */
const collect = async (iterable) => {
  const out = [];
  for await (const c of iterable) out.push(c);
  return out;
};

// ── 一、判据本身 ──────────────────────────────────────────────────────────

test('normalizeDelta：折叠空白、去首尾，不折叠大小写', () => {
  assert.equal(normalizeDelta('  执行。  '), '执行。');
  assert.equal(normalizeDelta('好。\n\n执行。'), '好。 执行。');
  assert.equal(normalizeDelta('ABC'), 'ABC', '不许大小写折叠（会把正常改写误判成重复）');
  assert.equal(normalizeDelta(''), '');
  assert.equal(normalizeDelta(null), '');
  assert.equal(normalizeDelta(123), '');
});

test('createDeltaCounter：连续相同才累加，不同就归 1', () => {
  const c = createDeltaCounter(3);
  assert.equal(c.push('好。'), false, '第 1 次不达标');
  assert.equal(c.push('好。'), false, '第 2 次不达标');
  assert.equal(c.push('好。'), true, '第 3 次达标（阈值 3）');
});

test('createDeltaCounter：中间插一个不同就重新计数（防误报的关键）', () => {
  const c = createDeltaCounter(3);
  c.push('好。');
  c.push('好。');
  assert.equal(c.push('停。'), false, '换内容必须归 1，不能延续旧计数');
  assert.equal(c.push('好。'), false, '重新从 1 开始');
  assert.equal(c.push('好。'), false, '第 2 次');
  assert.equal(c.push('好。'), true, '第 3 次才达标');
});

test('createDeltaCounter：空 delta 不参与计数也不清零', () => {
  const c = createDeltaCounter(2);
  c.push('好。');
  assert.equal(c.push('   '), false, '空白 delta 应被跳过');
  assert.equal(c.push('好。'), true, '前面的计数要保留');
});

test('createDeltaCounter：阈值缺省与非法值都退回 DEFAULT_DELTA_REPEAT_MAX', () => {
  assert.equal(createDeltaCounter(undefined).limit, DEFAULT_DELTA_REPEAT_MAX);
  assert.equal(createDeltaCounter(0).limit, DEFAULT_DELTA_REPEAT_MAX);
  assert.equal(createDeltaCounter(-5).limit, DEFAULT_DELTA_REPEAT_MAX);
  // ★ 2026-12-08：用户把默认阈值从 30 改成 50（主代理改的常量 DEFAULT_DELTA_REPEAT_MAX）——
  //   这条**钉住用户的当前值**（写死数字是为了「谁偷偷改了阈值」当场红），
  //   但必须与常量一致；否则常量一改、这条就红，且看不出到底谁对。
  assert.equal(DEFAULT_DELTA_REPEAT_MAX, 50, '用户 2026-12-08 指定的默认阈值是 50（2026-11-27 那一版是 30）');
  assert.equal(createDeltaCounter(undefined).limit, DEFAULT_DELTA_REPEAT_MAX, '缺省必须等于当前默认值');
});

// ★ 回归：2026-11-27 发现「关掉开关仍会截断」。
//   index.js 在开关关掉时**主动**传 Number.POSITIVE_INFINITY 表示「永不命中」，
//   但旧实现用 Number.isFinite(max) 判定，而 Number.isFinite(Infinity) === false，
//   于是把它当成「没配」兜底成 30 —— 关闭语义被兜底吃掉。
//   这条测试锁住「显式关闭 ≠ 非法值」这条分界，防止再退化。
test('createDeltaCounter：Infinity 是「显式关闭」，必须保留而不是兜底成默认值', () => {
  assert.equal(
    createDeltaCounter(Number.POSITIVE_INFINITY).limit,
    Number.POSITIVE_INFINITY,
    'Infinity 不能被兜底成 DEFAULT_DELTA_REPEAT_MAX，否则关掉开关照样会截断',
  );
  // 与「非法值兜底」对照，二者不能混
  assert.notEqual(createDeltaCounter(Number.POSITIVE_INFINITY).limit, DEFAULT_DELTA_REPEAT_MAX);
});

test('createStreamBreaker：max 返回 Infinity 时一个 delta 都不截（端到端）', async () => {
  const chunks = [{ type: 'block-start', index: 0, blockType: 'text' }];
  for (let i = 0; i < 40; i++) chunks.push({ type: 'text-delta', index: 0, text: '一样的话' });
  const breaker = createStreamBreaker({ getAgent: () => ({}), max: () => Number.POSITIVE_INFINITY });
  const got = [];
  const src = (async function* () { for (const c of chunks) yield c; })();
  for await (const c of breaker({ sessionId: 's' }, () => src)) got.push(c);
  assert.equal(got.filter((c) => c.type === 'text-delta').length, 40, '40 个 delta 应全透传');
  assert.equal(got.some((c) => c.type === 'finish'), false, '关闭状态下不该补 finish');
});

// ── 二、切流行为（三条硬约束）─────────────────────────────────────────────

test('① 连续相同 delta 达阈值：闭合已开块 + 显式 stop finish', async () => {
  const chunks = [{ type: 'block-start', index: 0, blockType: 'text' }];
  for (let i = 0; i < 4; i += 1) chunks.push({ type: 'text-delta', index: 0, text: '好。' });
  const onStream = createStreamBreaker({ getAgent: () => ({}), max: 3 });
  const out = await collect(onStream({ sessionId: 's1' }, streamOf(chunks)));

  assert.equal(out.filter((c) => c.type === 'text-delta').length, 3, '命中前的 delta 必须全部保留');

  const blockEnds = out.filter((c) => c.type === 'block-end');
  assert.equal(blockEnds.length, 1, '开着的 text 块必须闭合');
  assert.equal(blockEnds[0].block.text, '好。好。好。', '闭合块要带上本 wrapper 累积的全部文本');

  const finishes = out.filter((c) => c.type === 'finish');
  assert.equal(finishes.length, 1, '必须**显式**给 finish（约束②）');
  assert.equal(finishes[0].reason.kind, 'stop', 'finish 原因必须是 stop（约束③）');
  assert.equal(out[out.length - 1].type, 'finish', 'finish 必须是最后一块');
});

test('② 有 tool-call 块开着时：放弃截断，不吐 block-end、不吐 finish', async () => {
  const chunks = [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: 'a' },
    { type: 'block-start', index: 1, blockType: 'tool-call' },
  ];
  for (let i = 0; i < 4; i += 1) chunks.push({ type: 'text-delta', index: 0, text: 'b' });
  const onStream = createStreamBreaker({ getAgent: () => ({}), max: 2 });
  const out = await collect(onStream({ sessionId: 's2' }, streamOf(chunks)));

  assert.equal(out.filter((c) => c.type === 'finish').length, 0, '有 tool-call 块时**绝不能**切');
  assert.equal(out.filter((c) => c.type === 'block-end').length, 0, '也不能伪造 block-end');
  assert.equal(out.filter((c) => c.type === 'text-delta').length, 5, '仍然原样放行所有 delta');
});

test('③ 内容不重复时：一字不改透传（对照组，最重要）', async () => {
  const chunks = [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: '第一句。' },
    { type: 'text-delta', index: 0, text: '第二句。' },
    { type: 'text-delta', index: 0, text: '第三句。' },
    { type: 'block-end', index: 0 },
    { type: 'finish', reason: { kind: 'stop' } },
  ];
  const onStream = createStreamBreaker({ getAgent: () => ({}), max: 2 });
  const out = await collect(onStream({ sessionId: 's3' }, streamOf(chunks)));
  assert.deepEqual(out, chunks, '没命中时必须一字不改地透传');
});

test('④ 没有 sessionId / 拿不到 agent 时：直接交给 next()，不介入', async () => {
  const chunks = [{ type: 'text-delta', index: 0, text: 'x' }];
  let called = 0;
  const next = () => { called += 1; return streamOf(chunks)(); };

  const r1 = await collect(createStreamBreaker({ getAgent: () => ({}), max: 1 })({}, next));
  assert.equal(called, 1, '没有 sessionId 时应原样调用 next()');
  assert.deepEqual(r1, chunks);

  const r2 = await collect(createStreamBreaker({ getAgent: () => undefined, max: 1 })({ sessionId: 'x' }, next));
  assert.equal(called, 2, '拿不到 agent 时应原样调用 next()');
  assert.deepEqual(r2, chunks);
});

test('⑤ max 传函数时每次流开始时求值（改配置不用重启）', async () => {
  let limit = 99;
  const chunks = [];
  for (let i = 0; i < 4; i += 1) chunks.push({ type: 'text-delta', index: 0, text: '同。' });
  const onStream = createStreamBreaker({ getAgent: () => ({}), max: () => limit });

  const first = await collect(onStream({ sessionId: 's5' }, streamOf(chunks)));
  assert.equal(first.filter((c) => c.type === 'finish').length, 0, 'limit=99 时不命中');

  limit = 2;
  const second = await collect(onStream({ sessionId: 's5' }, streamOf(chunks)));
  assert.equal(second.filter((c) => c.type === 'finish').length, 1, 'limit 改成 2 后下一次流就生效');
});

// ★★ 2026-11-28 真机事故后**改口径**（这条断言的是**已被推翻**的旧行为）。
//   旧口径写的是「reasoning 合理会复述计划，不参与这条判据」——
//   这次事故恰恰是模型在 **reasoning 通道**里把同一个单元连刷了 699 次，
//   而 reasoning 的分片碎成 1~5 个字符，旧口径（只看整条 delta 是否完全相同）一个都没吃到。
//   现在 text-delta 与 reasoning-delta **一视同仁**参与判据（见 src/stream-breaker.js）。
test('⑥ reasoning 重复**参与**这条判据（reasoning-delta 也会触发截断）', async () => {
  const chunks = [{ type: 'block-start', index: 0, blockType: 'reasoning' }];
  for (let i = 0; i < 5; i += 1) chunks.push({ type: 'reasoning-delta', index: 0, text: '反复想' });
  let detail = null;
  const onStream = createStreamBreaker({
    getAgent: () => ({}),
    max: 2,
    onBreak: (_agent, d) => { detail = d; },
  });
  const out = await collect(onStream({ sessionId: 's6' }, streamOf(chunks)));

  const finishes = out.filter((c) => c.type === 'finish');
  assert.equal(finishes.length, 1, 'reasoning-delta 连续重复必须触发截断（旧口径说「不触发」，已作废）');
  assert.equal(finishes[0].reason.kind, 'stop', 'finish 原因必须是 stop（约束③）');
  assert.ok(detail !== null, '命中后必须回调 onBreak');
  assert.equal(detail.kind, 'cycle', '「反复想」是 3 字符单元 ⇒ 走「尾部连续周期」判据');
});

test('⑦ onBreak 在命中后被调一次；它抛错不影响截断', async () => {
  const chunks = [];
  for (let i = 0; i < 3; i += 1) chunks.push({ type: 'text-delta', index: 0, text: '重复' });
  let called = 0;
  const onStream = createStreamBreaker({
    getAgent: () => ({}),
    max: 2,
    onBreak: () => { called += 1; throw new Error('提示发送失败'); },
  });
  const out = await collect(onStream({ sessionId: 's7' }, streamOf(chunks)));
  assert.equal(called, 1, 'onBreak 必须被调一次');
  assert.equal(out.filter((c) => c.type === 'finish').length, 1, 'onBreak 抛错也不能吞掉截断');
});

test('⑧ buildTerminal 只认 text / reasoning 两种块', () => {
  assert.equal(buildTerminal(new Map([[0, { blockType: 'tool-call', text: '' }]])), null);
  assert.equal(buildTerminal(new Map([[0, { blockType: 'image', text: '' }]])), null);

  const ok = buildTerminal(new Map([[0, { blockType: 'reasoning', text: '想' }], [1, { blockType: 'text', text: '说' }]]));
  assert.equal(ok.length, 3);
  assert.equal(ok[2].reason.kind, 'stop');
});

// ── 三、「尾部连续周期」判据（2026-11-28 新增） ────────────────────────────
//
// 下面三条**只**针对周期判据：构造时故意把「整条 delta 规范化后相同」那条老判据**排除掉**
// —— 每个单元拆成 'AB' + 'C' 两片喂进去 ⇒ 相邻两片永远不同 ⇒ 老判据永远不计数。
// 这样一旦命中，就只可能是「尾部连续周期」判据干的活（detail.kind === 'cycle'）。

/** 造 n 个「ABC」单元；每个单元拆成 'AB' + 'C' 两片（让老判据失效）。 */
const unitPieces = (n) => {
  const out = [];
  for (let i = 0; i < n; i += 1) out.push('AB', 'C');
  return out;
};

/** 把若干片包成一个块的 chunk 序列。 */
const chunksOf = (pieces, blockType = 'reasoning', index = 0) => {
  const chunks = [{ type: 'block-start', index, blockType }];
  const deltaType = blockType === 'text' ? 'text-delta' : 'reasoning-delta';
  for (const text of pieces) chunks.push({ type: deltaType, index, text });
  return chunks;
};

test('⑨ 周期判据只认连续：同一单元连刷 40 次命中；中间插一次别的内容、分成 20+20 次不命中', async () => {
  // ① 连续 40 个单元 ⇒ 命中。
  let detail = null;
  const onStream = createStreamBreaker({
    getAgent: () => ({}),
    max: 30,
    onBreak: (_agent, d) => { detail = d; },
  });
  const hit = await collect(onStream({ sessionId: 's9a' }, streamOf(chunksOf(unitPieces(40)))));
  assert.equal(hit.filter((c) => c.type === 'finish').length, 1, '连续 40 个单元必须被截断');
  assert.equal(detail?.kind, 'cycle', '必须由「尾部连续周期」判据命中（老判据已被排除）');
  assert.equal(detail?.count, 30, '命中时报的是阈值（跨过阈值就切流），不是真实连续次数');

  // ② 中间插一次别的内容 ⇒ 40 个单元被劈成 20 + 20 ⇒ 不命中。
  //   用户原话：「不要累计，就只统计连续」——这条就是锁死那句话的。
  const pieces = unitPieces(20);
  pieces.push('Z');                    // ← 中间断一次
  pieces.push(...unitPieces(20));
  let detail2 = null;
  const onStream2 = createStreamBreaker({
    getAgent: () => ({}),
    max: 30,
    onBreak: (_agent, d) => { detail2 = d; },
  });
  const miss = await collect(onStream2({ sessionId: 's9b' }, streamOf(chunksOf(pieces))));
  assert.equal(miss.filter((c) => c.type === 'finish').length, 0, '中间插一次内容后不许把两段累计起来');
  assert.equal(detail2, null, '不该有命中回调');
});

test('⑩ reasoning 与 text 两条通道都参与判据：各自单独连刷都会命中', async () => {
  for (const blockType of ['reasoning', 'text']) {
    let detail = null;
    const onStream = createStreamBreaker({
      getAgent: () => ({}),
      max: 30,
      onBreak: (_agent, d) => { detail = d; },
    });
    const out = await collect(onStream(
      { sessionId: `s10-${blockType}` },
      streamOf(chunksOf(unitPieces(40), blockType)),
    ));
    assert.equal(
      out.filter((c) => c.type === 'finish').length,
      1,
      `${blockType} 通道连刷必须被截断`,
    );
    assert.equal(detail?.kind, 'cycle', `${blockType} 通道必须由「尾部连续周期」判据命中`);
  }
});

test('⑪ 两个通道混着来但各自都不够连续：不命中（不许跨 block 累计）', async () => {
  // 场景甲：每个 block 各 20 个连续单元（**合计 40 > 阈值 30**），两块的单元交错喂入。
  //   单看每个 block：20 个单元连着但不到 30 ⇒ 谁都不该命中；跨 block 累计也不行。
  const chunksA = [
    { type: 'block-start', index: 0, blockType: 'reasoning' },
    { type: 'block-start', index: 1, blockType: 'text' },
  ];
  for (let i = 0; i < 20; i += 1) {
    chunksA.push({ type: 'reasoning-delta', index: 0, text: 'AB' });
    chunksA.push({ type: 'reasoning-delta', index: 0, text: 'C' });
    chunksA.push({ type: 'text-delta', index: 1, text: 'AB' });
    chunksA.push({ type: 'text-delta', index: 1, text: 'C' });
  }
  let detailA = null;
  const onStreamA = createStreamBreaker({
    getAgent: () => ({}),
    max: 30,
    onBreak: (_agent, d) => { detailA = d; },
  });
  const outA = await collect(onStreamA({ sessionId: 's11a' }, streamOf(chunksA)));
  assert.equal(outA.filter((c) => c.type === 'finish').length, 0, '跨 block 累计是不允许的');
  assert.equal(detailA, null, '不该有命中回调');

  // 场景乙：每个 block 内部的连刷还被 'Z' 打断（15 + 15），同样不命中。
  const chunksB = [
    { type: 'block-start', index: 0, blockType: 'reasoning' },
    { type: 'block-start', index: 1, blockType: 'text' },
  ];
  for (let round = 0; round < 15; round += 1) {
    chunksB.push({ type: 'reasoning-delta', index: 0, text: 'AB' });
    chunksB.push({ type: 'reasoning-delta', index: 0, text: 'C' });
    chunksB.push({ type: 'text-delta', index: 1, text: 'AB' });
    chunksB.push({ type: 'text-delta', index: 1, text: 'C' });
  }
  chunksB.push({ type: 'reasoning-delta', index: 0, text: 'Z' });
  chunksB.push({ type: 'text-delta', index: 1, text: 'Z' });
  for (let round = 0; round < 15; round += 1) {
    chunksB.push({ type: 'reasoning-delta', index: 0, text: 'AB' });
    chunksB.push({ type: 'reasoning-delta', index: 0, text: 'C' });
    chunksB.push({ type: 'text-delta', index: 1, text: 'AB' });
    chunksB.push({ type: 'text-delta', index: 1, text: 'C' });
  }
  let detailB = null;
  const onStreamB = createStreamBreaker({
    getAgent: () => ({}),
    max: 30,
    onBreak: (_agent, d) => { detailB = d; },
  });
  const outB = await collect(onStreamB({ sessionId: 's11b' }, streamOf(chunksB)));
  assert.equal(outB.filter((c) => c.type === 'finish').length, 0, '被打断的两段不许累计起来');
  assert.equal(detailB, null, '不该有命中回调');
});

// ── 四、插件接线（2026-12-08 用户拍板「要真打断」）──────────────────────────
//
// ★ 病根（已核实的宿主语义，不要再翻案）：
//   插件那处 `onBreak` 命中后调了 `agent.steer({...})`。
//   宿主 steer = `send(input,'next-step',true)` + `wakeDriver`
//   ⇒ **主动把驱动叫醒、再开一步** ⇒ 这一轮就又继续了
//     （边喊「已强制打断」、边亲手叫醒它继续干）。
//   用户已拍板：要**真打断**（这一轮真的结束），并保留用户可见的浮窗提醒。
// ★ 这一节用**真插件**跑一遍：命中后 `agent.steer` 一次都不许被调，
//   而流的截断（finish/stop）照旧 —— 断的是「这一轮」，不是「这次截断」。

/**
 * 造一个能挂 handler 的假 ctx（与 test/text-repeat.test.mjs 同一套写法）。
 *
 * @param {string} stateDir 插件状态目录（临时目录）。
 * @param {object} config 追加的插件配置。
 * @param {object|null} agents 假 agents 服务（null = 宿主没有这个服务）。
 * @returns {{ handlers: Map<string, Function>, logs: string[] }} 收集到的 handler 与日志。
 */
function makeHarness(stateDir, config = {}, agents = null) {
  const handlers = new Map();
  const logs = [];
  apply({
    logger: {
      info: (...args) => logs.push(['info', ...args].join(' ')),
      warn: (...args) => logs.push(['warn', ...args].join(' ')),
      debug: () => {},
      error: (...args) => logs.push(['error', ...args].join(' ')),
    },
    provide: () => {},
    get: (serviceName) => (serviceName === 'agents' ? agents : null),
    inject: (_deps, cb) => cb({
      tools: {
        register: () => () => {},
        guard: () => () => {},
      },
      effect: () => {},
    }),
    on: (event, handler) => { handlers.set(event, handler); return () => {}; },
  }, { stateDir, ...config });
  return { handlers, logs };
}

test('⑫ 插件接线：文本重复命中后 **agent.steer 一次都不许被调**（真打断，不许再叫醒驱动）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gc-stream-nosteer-'));
  try {
    const steerCalls = [];
    const agent = {
      // ★ resolveAgentOfSession 要求 agent 上有 cancel 才认这个 agent（照宿主形状）。
      cancel: () => {},
      steer: (...args) => { steerCalls.push(args); },
    };
    const sid = 'sess-stream-nosteer-1';
    const agents = { get: (id) => (id === sid ? agent : undefined) };
    // ★ 2026-12-19 v4：配置唯一真相是 <stateDir>/stuck-config.json version 2；旧 stuck.interrupt 键不再生效。
    assert.equal(writeStuckOverride(dir, { hard: { textRepeat: { enabled: true, max: 3 } } }), true, '写入 v2 hard.textRepeat.max=3');
    const { handlers, logs } = makeHarness(dir, {}, agents);

    const onStream = handlers.get('llm/stream');
    assert.ok(onStream, 'llm/stream 必须挂上了（没挂 = 根本不会截断）');

    const chunks = [{ type: 'block-start', index: 0, blockType: 'text' }];
    for (let i = 0; i < 5; i += 1) chunks.push({ type: 'text-delta', index: 0, text: '重复。' });
    const out = [];
    for await (const chunk of onStream({ sessionId: sid }, streamOf(chunks))) out.push(chunk);

    const finishes = out.filter((c) => c.type === 'finish');
    assert.equal(finishes.length, 1, '命中后必须截断（补一个 finish/stop）');
    assert.equal(finishes[0].reason.kind, 'stop', 'finish 原因必须是 stop');
    assert.equal(
      steerCalls.length,
      0,
      `agent.steer 一次都不许被调（实际 ${steerCalls.length} 次）——它会把驱动叫醒、这一轮就又继续了`,
    );
    // 留痕：命中这件事本身要有日志（证明 onBreak 真的跑了，不是压根没触发）。
    assert.ok(
      logs.some((line) => line.includes('已截断本轮')),
      `命中必须留一条日志（实际日志：${JSON.stringify(logs)}）`,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── 五、软提醒（2026-12-08 用户口径「提前 5 次提醒」）────────────────────────
//
// ★ 用户原话：「先注入提醒，提醒无效再拦截，这个设计我认可，
//   建议改成提前5次提醒，比如设置是30次重复拦截，那就是第25次提醒。」
// ★ 这一节钉四件事：
//   ① 到「阈值 - 5」触发**一次** onSoftWarn；再重复**不重复触发**（不许刷屏）。
//   ② 软提醒**不截断**（一个终止 chunk 都不许吐）；到阈值照旧硬截断。
//   ③ 开关关掉（limit=Infinity）⇒ 软提醒也不触发。
//   ④ 不传 onSoftWarn ⇒ 输出与改前**逐字一致**（零副作用）。

test('⑬ 软提醒：到「阈值 - 5」提醒一次（同一 block 不许刷屏）；软提醒不截断，到阈值照旧硬截断', async () => {
  const chunks = [{ type: 'block-start', index: 0, blockType: 'text' }];
  for (let i = 0; i < 12; i += 1) chunks.push({ type: 'text-delta', index: 0, text: '好' });
  const warns = [];
  let breaks = 0;
  const onStream = createStreamBreaker({
    getAgent: () => ({}),
    max: 10,
    onSoftWarn: (_agent, detail) => { warns.push(detail); },
    onBreak: () => { breaks += 1; },
  });
  const out = await collect(onStream({ sessionId: 's13' }, streamOf(chunks)));

  assert.equal(warns.length, 1, `软提醒只许触发一次（实际 ${warns.length} 次）——刷屏比不提醒更糟`);
  assert.equal(warns[0].count, 5, '阈值 10 ⇒ 第 5 次（= 阈值 - 5）就该提醒');
  assert.equal(warns[0].soft, 5, '软提醒阈值 = 阈值 - 5');
  assert.equal(warns[0].limit, 10, '详情里必须带硬阈值（模型要知道还差几次）');
  assert.equal(warns[0].kind, 'same', '单字符连刷归「整条 delta 相同」那条判据');
  assert.equal(breaks, 1, '到阈值照旧硬截断（软提醒不许改硬拦截行为）');
  assert.equal(out.filter((c) => c.type === 'finish').length, 1, '必须只有一个 finish');
  assert.equal(
    out.filter((c) => c.type === 'text-delta').length,
    10,
    '截断前的 delta 一律保留（软提醒不许吞输出）',
  );
  // ★ 读数留痕（真机验收要看的就是这一行）：
  //   「到阈值时 onSoftWarn 的调用次数」必须仍然是 1（软提醒不与硬截断同时触发）。
  console.log(
    `[软提醒读数] 阈值 ${10}：onSoftWarn 调用 ${warns.length} 次`
    + `（第 ${warns[0]?.count} 次触发 = 阈值 - ${SOFT_WARN_LEAD}；到阈值 ${10} 时仍是 ${warns.length} 次 ⇒ 阈值处不再触发）`
    + `；硬截断 onBreak ${breaks} 次、finish ${out.filter((c) => c.type === 'finish').length} 个`
    + `；透传 delta ${out.filter((c) => c.type === 'text-delta').length} 个`,
  );
});

test('⑭ 软提醒（周期判据）：同一个单元连刷到「阈值 - 5」也提醒一次（kind=cycle）', async () => {
  // 与 ⑬ 同一套阈值口径，只是换成「尾部连续周期」那条判据（真实事故的形态）。
  const warns = [];
  const onStream = createStreamBreaker({
    getAgent: () => ({}),
    max: 30,
    onSoftWarn: (_agent, detail) => { warns.push(detail); },
  });
  const out = await collect(onStream({ sessionId: 's14' }, streamOf(chunksOf(unitPieces(40)))));
  assert.equal(warns.length, 1, '周期判据同样只提醒一次');
  assert.equal(warns[0].count, 25, '阈值 30 ⇒ 第 25 次（= 阈值 - 5）就该提醒');
  assert.equal(warns[0].kind, 'cycle', '必须由「尾部连续周期」判据报出');
  assert.equal(out.filter((c) => c.type === 'finish').length, 1, '到阈值照旧硬截断');
});

test('⑮ 开关关掉（limit=Infinity）⇒ 软提醒也不触发（与「永不命中」同一条口径）', async () => {
  const chunks = [{ type: 'block-start', index: 0, blockType: 'text' }];
  for (let i = 0; i < 60; i += 1) chunks.push({ type: 'text-delta', index: 0, text: '好' });
  const warns = [];
  const onStream = createStreamBreaker({
    getAgent: () => ({}),
    max: () => Number.POSITIVE_INFINITY,
    onSoftWarn: (_agent, detail) => { warns.push(detail); },
  });
  const out = await collect(onStream({ sessionId: 's15' }, streamOf(chunks)));
  assert.equal(warns.length, 0, '关掉开关时软提醒也不许触发');
  assert.equal(out.filter((c) => c.type === 'finish').length, 0, '关掉开关时不许截断');
  assert.equal(resolveSoftLimit(Number.POSITIVE_INFINITY), Number.POSITIVE_INFINITY, 'Infinity 必须原样保留');
  // ★ 读数留痕（真机验收要看的就是这一行）。
  console.log(
    `[软提醒读数] 开关关掉（limit=Infinity）：onSoftWarn 调用 ${warns.length} 次、finish ${out.filter((c) => c.type === 'finish').length} 个`
    + `、透传 delta ${out.filter((c) => c.type === 'text-delta').length} 个 ⇒ 关着时既不提醒也不截断`,
  );
});

test('⑯ 不传 onSoftWarn ⇒ 输出与改前**逐字一致**（零副作用）', async () => {
  const chunks = [{ type: 'block-start', index: 0, blockType: 'text' }];
  for (let i = 0; i < 12; i += 1) chunks.push({ type: 'text-delta', index: 0, text: '好' });
  const without = await collect(
    createStreamBreaker({ getAgent: () => ({}), max: 10 })({ sessionId: 's16' }, streamOf(chunks)),
  );
  const withWarn = await collect(
    createStreamBreaker({
      getAgent: () => ({}),
      max: 10,
      onSoftWarn: () => {},
    })({ sessionId: 's16b' }, streamOf(chunks)),
  );
  assert.deepEqual(withWarn, without, '不接 onSoftWarn 时行为必须与改前完全一致');
  // ★ 读数留痕（真机验收要看的就是这一行）。
  console.log(
    `[软提醒读数] 不接 onSoftWarn：与改前输出逐字一致 = ${JSON.stringify(withWarn) === JSON.stringify(without)}`
    + `；finish ${withWarn.filter((c) => c.type === 'finish').length} 个、透传 delta ${withWarn.filter((c) => c.type === 'text-delta').length} 个`
    + ` ⇒ 没接回调时零副作用`,
  );
});

test('⑰ 软提醒回调抛错 ⇒ 不许影响流（照旧硬截断）', async () => {
  const chunks = [{ type: 'block-start', index: 0, blockType: 'text' }];
  for (let i = 0; i < 12; i += 1) chunks.push({ type: 'text-delta', index: 0, text: '好' });
  let breaks = 0;
  const onStream = createStreamBreaker({
    getAgent: () => ({}),
    max: 10,
    onSoftWarn: () => { throw new Error('提醒发送失败'); },
    onBreak: () => { breaks += 1; },
  });
  const out = await collect(onStream({ sessionId: 's17' }, streamOf(chunks)));
  assert.equal(out.filter((c) => c.type === 'finish').length, 1, '软提醒抛错也不能吞掉硬截断');
  assert.equal(breaks, 1, '硬截断照旧发生');
});

test('⑱ 软提醒阈值口径：SOFT_WARN_LEAD=5，soft = max(1, limit - 5)', () => {
  assert.equal(SOFT_WARN_LEAD, 5, '用户 2026-12-08 定的提前量是 5 次');
  assert.equal(resolveSoftLimit(50), 45, '默认阈值 50 ⇒ 第 45 次提醒');
  assert.equal(resolveSoftLimit(30), 25, '阈值 30 ⇒ 第 25 次提醒');
  assert.equal(resolveSoftLimit(6), 1, '阈值很小时软提醒不得晚于第 1 次');
  assert.equal(resolveSoftLimit(1), 1, '阈值 1 ⇒ 软提醒档也是 1（但硬命中优先，软提醒不会触发）');
  assert.equal(MIN_SOFT_REPEAT, 2, '少于两次重复不算「在重复」（不许第一句话就提醒）');
});

test('⑲ 阈值很小时（limit=6）⇒ 软提醒**不许**在第一句话就触发（不许变成刷屏）', async () => {
  // ★ 这条是自己实现时踩到的坑：任务单的字面公式是 `max(1, limit - 5)`，
  //   limit=6 时软提醒档会掉到 1 ⇒ 「连续重复 1 次就提醒」——
  //   而「重复 1 次」就是**每一段输出的第一句话** ⇒ 每个流都在提醒（刷屏）。
  // ⇒ 实际触发档位再取 `max(soft, MIN_SOFT_REPEAT)`（至少两次才算在重复）。
  const chunks = [{ type: 'block-start', index: 0, blockType: 'text' }];
  chunks.push({ type: 'text-delta', index: 0, text: '第一句。' });
  const warns = [];
  const onStream = createStreamBreaker({
    getAgent: () => ({}),
    max: 6,
    onSoftWarn: (_agent, detail) => { warns.push(detail); },
  });
  const out = await collect(onStream({ sessionId: 's19' }, streamOf(chunks)));
  assert.equal(warns.length, 0, '第一句话不许触发提醒（那不是重复）');
  assert.equal(out.filter((c) => c.type === 'finish').length, 0, '还没到阈值，不许截断');

  // 对照：真的重复到 2 次以上（但没到 6）⇒ 这时候提醒是对的。
  const chunks2 = [{ type: 'block-start', index: 0, blockType: 'text' }];
  for (let i = 0; i < 3; i += 1) chunks2.push({ type: 'text-delta', index: 0, text: '重复。' });
  const warns2 = [];
  const onStream2 = createStreamBreaker({
    getAgent: () => ({}),
    max: 6,
    onSoftWarn: (_agent, detail) => { warns2.push(detail); },
  });
  await collect(onStream2({ sessionId: 's19b' }, streamOf(chunks2)));
  assert.equal(warns2.length, 1, '真的在重复（≥2 次）时提醒一次');
  assert.equal(warns2[0].count, 2, '至少两次同样的内容才算「在重复」');
});
