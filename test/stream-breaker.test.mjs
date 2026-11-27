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
  createBlockRepeatCounter,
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

test('⑥ reasoning 重复不参与这条判据（只有 text-delta 计数）', async () => {
  const chunks = [{ type: 'block-start', index: 0, blockType: 'reasoning' }];
  for (let i = 0; i < 5; i += 1) chunks.push({ type: 'reasoning-delta', index: 0, text: '反复想' });
  const onStream = createStreamBreaker({ getAgent: () => ({}), max: 2 });
  const out = await collect(onStream({ sessionId: 's6' }, streamOf(chunks)));
  assert.equal(out.filter((c) => c.type === 'finish').length, 0, 'reasoning-delta 不该触发');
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

// ── 块重复判据（2026-11-27 补）──────────────────────────────────────────────
//
// 为什么补：delta 判据比的是「整个 delta 的归一化文本」。真实会话里最常见的重复
// 形态是「一口气把同一张表 / 同一段日志连贴三遍」——那整段落在一个 delta 里，
// 整段只算 1 次，于是原判据抓不到。这几条用例把那个洞钉住。

test('⑨ 块重复：同一张表连贴三遍 → 命中', () => {
  const table = [
    '| 姓名 | 角色 | 状态 |',
    '| 张三 | 工程师 | 在职 |',
    '| 李四 | 设计师 | 在职 |',
  ].join('\n');

  const c = createBlockRepeatCounter();
  assert.equal(c.push(table), null, '第 1 遍不该命中');
  assert.equal(c.push(table), null, '第 2 遍不该命中');
  const hit = c.push(table);
  assert.notEqual(hit, null, '第 3 遍必须命中');
  assert.ok(hit.count >= 2, `至少 2 个不同行达标，实际 ${hit.count}`);
});

test('⑩ 对照组：正常表格每行都不同 → 不命中（防误伤）', () => {
  const rows = ['| 编号 | 部门 | 状态 |'];
  for (let i = 0; i < 30; i += 1) rows.push(`| 员工 ${i} | 部门 ${i} | 在职 |`);
  const c = createBlockRepeatCounter();
  assert.equal(c.push(rows.join('\n')), null, '每行都不同，不该命中');
});

test('⑪ 对照组：代码里大量相同短行（} / }); / 空行）→ 不命中', () => {
  // 短行（< 8 字符）与纯标点行不参与统计 —— 这是防误伤的主要闸门。
  const code = Array.from({ length: 60 }, () => '  }\n});\n\n').join('');
  const c = createBlockRepeatCounter();
  assert.equal(c.push(code), null, '短行不该参与统计');
});

test('⑫ 单行：重复 3 次不命中、重复 6 次命中', () => {
  const line = '这是一句会重复很多遍的完整句子内容';
  const make = (n) => Array.from({ length: n }, () => line).join('\n');
  assert.equal(createBlockRepeatCounter().push(make(3)), null, '只有 1 个行、只 3 次 → 不该命中');
  const hit = createBlockRepeatCounter().push(make(6));
  assert.notEqual(hit, null, '1 个行重复 6 次 → 必须命中');
  assert.equal(hit.count, 1, '命中的是 1 行');
});

test('⑬ 开关关掉（max = Infinity）时，块判据完全不介入', async () => {
  const table = ['| 甲 | 乙 | 丙 |', '| 一 | 二 | 三 |'].join('\n');
  const chunks = Array.from({ length: 6 }, () => ({ type: 'text-delta', index: 0, text: table }));
  const onStream = createStreamBreaker({ getAgent: () => ({}), max: Number.POSITIVE_INFINITY });
  const out = await collect(onStream({ sessionId: 's13' }, streamOf(chunks)));
  assert.equal(out.filter((c) => c.type === 'finish').length, 0, '关着就一格都不许切');
});

test('⑭ ★ 端到端：单个 delta 里贴三遍表格 → 真截断（原判据在这里会漏）', async () => {
  const table = [
    '| 姓名 | 角色 | 状态 |',
    '| 张三 | 工程师 | 在职 |',
    '| 李四 | 设计师 | 在职 |',
  ].join('\n');
  // ★ 关键：三遍**拼在同一个 delta 里**。这就是线上真实发生的形态，
  //   也是原 delta 判据（max=30）完全抓不到的那一类。
  const oneDelta = `${table}\n${table}\n${table}`;

  const chunks = [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: oneDelta },
    { type: 'block-end', index: 0 },
  ];
  let called = 0;
  const onStream = createStreamBreaker({
    getAgent: () => ({}),
    max: DEFAULT_DELTA_REPEAT_MAX,   // 用线上真实阈值，证明不是靠调小阈值才过
    onBreak: (_agent, detail) => { called += 1; assert.equal(detail.kind, 'block'); },
  });
  const out = await collect(onStream({ sessionId: 's14' }, streamOf(chunks)));

  assert.equal(out.filter((c) => c.type === 'finish').length, 1, '必须在单个 delta 内就截断');
  assert.equal(called, 1, 'onBreak 必须被调一次');
});

test('⑮ 回归：delta 判据没被块判据挤掉（短 delta 仍按阈值命中）', async () => {
  // 「重复」只有 2 个字符 < 8 → 块判据不会碰它；命中的只能是 delta 判据。
  const chunks = [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: '重复' },
    { type: 'text-delta', index: 0, text: '重复' },
    { type: 'block-end', index: 0 },
  ];
  let kind = '';
  const onStream = createStreamBreaker({
    getAgent: () => ({}),
    max: 2,
    onBreak: (_agent, detail) => { kind = detail.kind; },
  });
  const out = await collect(onStream({ sessionId: 's15' }, streamOf(chunks)));
  assert.equal(out.filter((c) => c.type === 'finish').length, 1, 'delta 判据必须照旧生效');
  assert.equal(kind, 'delta', '命中原因必须是 delta');
});

test('⑯ 块计数器 reset() 会把窗口清干净', () => {
  const table = ['| 甲 | 乙 | 丙 |', '| 一 | 二 | 三 |', '| 三 | 四 | 五 |'].join('\n');
  const c = createBlockRepeatCounter();
  c.push(table);
  c.push(table);
  c.reset();
  assert.equal(c.push(table), null, 'reset 之后重新从第 1 遍算起');
  assert.equal(c.push(table), null, '第 2 遍仍不该命中');
  assert.notEqual(c.push(table), null, '第 3 遍重新命中');
});
