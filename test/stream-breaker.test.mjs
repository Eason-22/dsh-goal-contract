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
  normalizeDelta,
} from '../src/stream-breaker.js';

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
  assert.equal(createDeltaCounter(undefined).limit, 30, '用户 2026-11-27 指定 30（原抄对方 60）');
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
