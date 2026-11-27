// ── src/stream-breaker.js 的端到端行为测试 ─────────────────────────────────
//
// 为什么要有这一份：`llm/stream` 是不是真挂上、宿主到底怎么消费 chunk，
// 只有重启后真机触发才知道；但「截断器**算法**对不对」完全可以在本地确定性地验。
// 这个文件专门验后者 —— 伪造 options 和 next()，看它吐出的 chunk 序列。
//
// 三条硬约束各自对应一个用例，任何一条挂了都说明截断会出事故：
//   ① 有 tool-call 块开着时必须放弃切（否则会执行半截参数的调用）
//   ② 必须显式 yield finish（否则 assembler 自己兜底 stop，分不清故意切）
//   ③ finish 原因必须是 stop（error 会崩渲染器）

import test from 'node:test';
import assert from 'node:assert/strict';
import { createStreamBreaker, buildTerminal } from '../src/stream-breaker.js';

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

/** 造一个永远返回「重复」的判据。 */
const alwaysRepeat = () => ({ repeated: true, reason: '测试用：判定重复' });

/** 造一个永远不重复的判据。 */
const neverRepeat = () => ({ repeated: false });

test('① 只有 text 块开着时：闭合该块 + 显式 stop finish', async () => {
  const next = streamOf([
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: '循环' },
    { type: 'text-delta', index: 0, text: '循环' },
    { type: 'text-delta', index: 0, text: '循环' },
  ]);
  // 第 3 次判定才命中 —— 模拟真实判据要累积到阈值才触发。
  let calls = 0;
  const judge = () => (++calls >= 3 ? { repeated: true, reason: '测试用：判定重复' } : { repeated: false });
  const onStream = createStreamBreaker({ getAgent: () => ({}), judge });
  const out = await collect(onStream({ sessionId: 's1' }, next));

  // 命中前已产生的 delta 原样放行（一律保留）
  assert.equal(out.filter((c) => c.type === 'text-delta').length, 3, '命中前的 delta 必须全部保留');

  const blockEnds = out.filter((c) => c.type === 'block-end');
  assert.equal(blockEnds.length, 1, '开着的 text 块必须闭合');
  assert.equal(blockEnds[0].index, 0);
  assert.equal(blockEnds[0].block.type, 'text');
  assert.equal(blockEnds[0].block.text, '循环循环循环', '闭合块要带上本 wrapper 累积的**全部**文本');

  const finishes = out.filter((c) => c.type === 'finish');
  assert.equal(finishes.length, 1, '必须**显式**给 finish（约束②）');
  assert.equal(finishes[0].reason.kind, 'stop', 'finish 原因必须是 stop（约束③）');
  assert.equal(out[out.length - 1].type, 'finish', 'finish 必须是最后一块');
});

test('② 有 tool-call 块开着时：放弃截断，不吐 block-end、不吐 finish', async () => {
  const next = streamOf([
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: 'a' },
    { type: 'block-start', index: 1, blockType: 'tool-call' },
    { type: 'text-delta', index: 0, text: 'b' },
    { type: 'text-delta', index: 0, text: 'c' },
  ]);
  // 第一次判定（tool-call 还没来）放行；之后每次都命中，
  // 这样命中时机一定落在「tool-call 块已打开」之后。
  let calls = 0;
  const judge = () => (++calls >= 2 ? { repeated: true } : { repeated: false });
  const onStream = createStreamBreaker({ getAgent: () => ({}), judge });
  const out = await collect(onStream({ sessionId: 's2' }, next));

  assert.equal(out.filter((c) => c.type === 'finish').length, 0, '有 tool-call 块时**绝不能**切');
  assert.equal(out.filter((c) => c.type === 'block-end').length, 0, '也不能伪造 block-end');
  assert.equal(out.filter((c) => c.type === 'text-delta').length, 3, '但仍然原样放行所有 delta');
});

test('③ 判据说没重复时：完整放行，一个多余 chunk 都不加', async () => {
  const chunks = [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: '正常内容' },
    { type: 'block-end', index: 0 },
    { type: 'finish', reason: { kind: 'stop' } },
  ];
  const onStream = createStreamBreaker({ getAgent: () => ({}), judge: neverRepeat });
  const out = await collect(onStream({ sessionId: 's3' }, streamOf(chunks)));
  assert.deepEqual(out, chunks, '没命中时必须一字不改地透传');
});

test('④ 没有 sessionId / 拿不到 agent 时：直接交给 next()，不介入', async () => {
  const chunks = [{ type: 'text-delta', index: 0, text: 'x' }];
  let called = 0;
  const next = () => { called += 1; return streamOf(chunks)(); };

  const r1 = await collect(createStreamBreaker({ getAgent: () => ({}), judge: alwaysRepeat })({}, next));
  assert.equal(called, 1, '没有 sessionId 时应原样调用 next()');
  assert.deepEqual(r1, chunks);

  const r2 = await collect(createStreamBreaker({ getAgent: () => undefined, judge: alwaysRepeat })({ sessionId: 'x' }, next));
  assert.equal(called, 2, '拿不到 agent 时应原样调用 next()');
  assert.deepEqual(r2, chunks);
});

test('⑤ 判据自己抛错时：不许连累流，继续放行', async () => {
  const chunks = [{ type: 'text-delta', index: 0, text: 'y' }];
  const onStream = createStreamBreaker({
    getAgent: () => ({}),
    judge: () => { throw new Error('判据炸了'); },
  });
  const out = await collect(onStream({ sessionId: 's5' }, streamOf(chunks)));
  assert.deepEqual(out, chunks, '判据抛错必须被吞掉，流照常走完');
});

test('⑥ buildTerminal 只认 text / reasoning 两种块', () => {
  assert.equal(buildTerminal(new Map([[0, { blockType: 'tool-call', text: '' }]])), null);
  assert.equal(buildTerminal(new Map([[0, { blockType: 'image', text: '' }]])), null);

  const ok = buildTerminal(new Map([[0, { blockType: 'reasoning', text: '想' }], [1, { blockType: 'text', text: '说' }]]));
  assert.equal(ok.length, 3);
  assert.equal(ok[2].reason.kind, 'stop');
});

test('⑦ reasoning 重复不参与这条判据（只有 text-delta 会触发判定）', async () => {
  const chunks = [
    { type: 'block-start', index: 0, blockType: 'reasoning' },
    { type: 'reasoning-delta', index: 0, text: '反复想' },
    { type: 'reasoning-delta', index: 0, text: '反复想' },
  ];
  let judgeCalls = 0;
  const onStream = createStreamBreaker({
    getAgent: () => ({}),
    judge: () => { judgeCalls += 1; return { repeated: true }; },
  });
  const out = await collect(onStream({ sessionId: 's7' }, streamOf(chunks)));
  assert.equal(judgeCalls, 0, 'reasoning-delta 不该触发判定（模型正常复述计划）');
  assert.equal(out.filter((c) => c.type === 'finish').length, 0);
});
