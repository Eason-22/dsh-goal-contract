/**
 * lane-queue-visible：「系统自动兜底记下的队列条目」也要在面板「你说的待定」里看得见。
 *
 * ★ 事故背景（2026-11-26 用户报障原话）：
 *   用户提了一个新需求，模型没处理 → **系统在轮末兜底**记了一条：
 *     kind='route' / action='queue' / by='auto' / **没有 queue 字段**（也没有 id）。
 *   一小时后用户问：「我提的需求你怎么没记？」——
 *   他去面板「还没完的事 → 你说的待定」里**找不到**这条。
 *   对比：模型主动 queue 的条目有 id，能显示。
 *
 * ★ 根因（读源码 + **数真账本**查出来的，不是照抄判断）：
 *   读侧的队列归约**只认 kind='queue'**；兜底记录是 kind='route' + action='queue'
 *   → 它**结构上就进不了队列**，面板自然看不见（不是「按 queue.id 渲染」那回事）。
 *   真账本（DSH_HOME/storages/dsh-goal-contract/ledger）里：
 *   kind='route' + action='queue' 共 **1030 条**，**全部没有 queue 字段**
 *   （by='auto' 882 条、by='capture' 139 条）；而 kind='queue' 只有 110 条。
 *
 * ★ 合成 id 的口径：`makeQueueId(quote || hint)` —— **与真实队列条目同一把尺**
 *   （id 只由文字决定）。所以：同一份账本跑两次结果一模一样；同一句话既有真实条目
 *   又有兜底记录 → 归约成**一条**（不重复显示）；兜底条目也能被按 id 精确结算。
 *
 * ★ 这一张单钉五件事（每条一个独立用例）：
 *   ① 兜底记录（无 queue.id）→ 归约结果里**含**它；
 *   ② 对照组：有 queue.id 的 → 仍然含它（没被新逻辑弄坏）；
 *   ③ 确定性：同一份输入跑两次，合成 id **完全相同**（不许随机数 / 时间戳）；
 *   ④ 已结算的兜底条目（noted / done）→ **不出现**在待定列表里；
 *   ⑤ 混合场景：2 条有 id + 3 条无 id 未结算 + 1 条无 id 已结算 → 待定共 **5** 条。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  makeQueueId,
  normalizeAutoQueueEntry,
  reduceAllQueueEntries,
  reduceQueueEntries,
} from '../src/queue.js';

/** 造一条「系统自动兜底」的路由记录（kind='route' + action='queue'，**没有 queue 字段**）。 */
function autoRoute({ quote, hint = '', by = 'auto', at = 1_700_000_000_000 }) {
  return {
    kind: 'route',
    action: 'queue',
    by,
    quote,
    hint,
    near: '',
    conf: 0.9,
    at,
    reason: '目标路由兜底（这一轮结束还没处理）：模型没有处理这句话，按 queue 处理',
  };
}

/** 造一条真实的队列条目（kind='queue'，**带 queue.id**）。 */
function realQueue({ id, text, quote = '', status = 'open', at = 1_700_000_000_000 }) {
  return {
    kind: 'queue',
    by: 'model',
    queue: { id, text, quote, hint: '', near: '', conf: 0.8, status, source: 'route', at },
    reason: `新想法进队列：${text}`,
    at,
  };
}

test('① 系统兜底记下的那条（by=auto、action=queue、没有 queue.id）→ 队列归约结果里含它', () => {
  const quote = '为了避免我忘记了，加个目标执行文档和调整记录';
  const open = reduceQueueEntries([autoRoute({ quote })]);

  assert.equal(open.length, 1, '★ 兜底记录必须出现在队列里（记了就要看得见）');
  assert.equal(open[0].quote, quote, '★ 队列里要留住**用户原话**');
  assert.equal(open[0].text, quote, '★ 正文也是用户原话');
  assert.equal(open[0].status, 'open', '★ 兜底记录本身没有状态 → 视为还没处理');
  assert.ok(open[0].id !== '', '★ 必须有 id（面板靠它当 React key / 去重键）');
  assert.equal(open[0].id, makeQueueId(quote), '★ 合成 id 与真实队列条目同一把尺（只由文字决定）');

  // 写侧也要看得见它 —— 否则「处理过了」根本写不回账本。
  assert.equal(reduceAllQueueEntries([autoRoute({ quote })]).length, 1, '★ 写侧也必须看得见这条');
});

test('② 对照组：真实队列条目（有 queue.id）→ 仍然含它（没被新逻辑弄坏）', () => {
  const text = '顺便把 README 也更新一下';
  // ★ 生产里的真实 id 就是这么来的（只由文字决定 —— 见 src/queue.js 的 makeQueueId）。
  const id = makeQueueId(text);
  const open = reduceQueueEntries([realQueue({ id, text, quote: text })]);

  assert.equal(open.length, 1, '★ 有 id 的条目照旧在队列里');
  assert.equal(open[0].id, id, '★ id 不许被改（它是队列条目的身份）');
  assert.equal(open[0].text, text, '★ 正文不许被改');

  // ★ id 与文字无关的老条目 → 也照旧原样显示（不许被新逻辑改写）。
  const legacy = 'q-legacy01';
  const withLegacy = reduceQueueEntries([realQueue({ id: legacy, text: '老条目' })]);
  assert.equal(withLegacy.length, 1, '★ 老条目照旧在队列里');
  assert.equal(withLegacy[0].id, legacy, '★ 老条目的 id 不许被改');

  // ★ 对照：真实条目 + 同一句话的兜底记录 → **合并成一条**（不许显示两条一样的）。
  const merged = reduceQueueEntries([
    realQueue({ id, text, quote: text }),
    autoRoute({ quote: text }),
  ]);
  assert.equal(merged.length, 1, '★ 同一句话不许显示成两条');
  assert.equal(merged[0].id, id, '★ 合并后以真实条目的 id 为准');
});

test('③ 确定性：同一份输入跑两次，合成 id 完全相同（不许随机数 / 时间戳）', () => {
  const quote = '加个目标执行文档和调整记录';

  const first = reduceQueueEntries([autoRoute({ quote })]);
  const second = reduceQueueEntries([autoRoute({ quote })]);
  assert.deepEqual(
    first.map((one) => one.id),
    second.map((one) => one.id),
    '★ 同一份输入跑两次，合成 id 必须一模一样',
  );

  // ★ 更硬的一条：id 里**不许含时刻** —— 同一句话、不同的 at，id 仍是同一个。
  const earlier = reduceQueueEntries([autoRoute({ quote, at: 1_600_000_000_000 })]);
  const later = reduceQueueEntries([autoRoute({ quote, at: 1_800_000_000_000 })]);
  assert.equal(
    earlier[0].id,
    later[0].id,
    '★ 合成 id 只由文字决定 —— 时刻变了 id 不许变',
  );

  // ★ 纯函数入口也必须确定性（读侧与写侧用的是同一把尺）。
  assert.equal(
    normalizeAutoQueueEntry(autoRoute({ quote })).id,
    normalizeAutoQueueEntry(autoRoute({ quote, at: 1_900_000_000_000 })).id,
    '★ normalizeAutoQueueEntry 也必须确定性',
  );
});

test('④ 已结算的兜底条目（noted / done）→ 不出现在待定列表里（处理过的不能又翻出来）', () => {
  const quote = '这条已经处理完了';
  const id = makeQueueId(quote);

  // ① 兜底记录在前、后补一条已结算的真实条目（append-only 的正常顺序）。
  const settledAfter = reduceQueueEntries([
    autoRoute({ quote }),
    realQueue({ id, text: quote, quote, status: 'noted', at: 1_700_000_100_000 }),
  ]);
  assert.equal(settledAfter.length, 0, '★ 已 noted 的不许再出现在待定列表里');

  // ② 已结算的真实条目在前、兜底记录在后 —— **兜底记录不许把它复活**。
  const settledBefore = reduceQueueEntries([
    realQueue({ id, text: quote, quote, status: 'done', at: 1_700_000_100_000 }),
    autoRoute({ quote, at: 1_700_000_200_000 }),
  ]);
  assert.equal(settledBefore.length, 0, '★ 兜底记录不许复活已 done 的条目');

  // ③ dropped 同理（状态白名单里的三个都不许复活）。
  const dropped = reduceQueueEntries([
    autoRoute({ quote }),
    realQueue({ id, text: quote, quote, status: 'dropped', at: 1_700_000_100_000 }),
  ]);
  assert.equal(dropped.length, 0, '★ 已 dropped 的不许再出现在待定列表里');

  // ④ 但「全量」归约里它还在（写侧要看得见已结算的条目）。
  assert.equal(
    reduceAllQueueEntries([
      autoRoute({ quote }),
      realQueue({ id, text: quote, quote, status: 'noted', at: 1_700_000_100_000 }),
    ]).length,
    1,
    '★ 写侧仍要看得见这条（状态是 noted）',
  );
});

test('⑤ 混合场景：2 条有 id + 3 条无 id 未结算 + 1 条无 id 已结算 → 待定共 5 条', () => {
  const realIds = ['q-aaaaaaaa', 'q-bbbbbbbb'];
  const autoQuotes = ['兜底一：加个目标执行文档', '兜底二：补一条调整记录', '兜底三：把面板的待定排个序'];
  const settledQuote = '兜底四：这条已经处理完了';

  const entries = [
    realQueue({ id: realIds[0], text: '模型主动 queue 的一', quote: '模型主动 queue 的一' }),
    ...autoQuotes.map((quote) => autoRoute({ quote })),
    realQueue({ id: realIds[1], text: '模型主动 queue 的二', quote: '模型主动 queue 的二' }),
    // 已结算的那条：兜底记录 + 一条已 done 的真实条目（同一个 id）。
    autoRoute({ quote: settledQuote }),
    realQueue({
      id: makeQueueId(settledQuote),
      text: settledQuote,
      quote: settledQuote,
      status: 'done',
      at: 1_700_000_300_000,
    }),
  ];

  const open = reduceQueueEntries(entries);

  assert.equal(open.length, 5, '★ 待定共 5 条（2 条有 id + 3 条无 id；已结算那条不算）');
  const ids = open.map((one) => one.id);
  assert.ok(ids.includes(realIds[0]), '★ 有 id 的第一条必须在');
  assert.ok(ids.includes(realIds[1]), '★ 有 id 的第二条必须在');
  for (const quote of autoQuotes) {
    assert.ok(
      ids.includes(makeQueueId(quote)),
      `★ 兜底那条必须在：${quote}`,
    );
  }
  assert.ok(
    !ids.includes(makeQueueId(settledQuote)),
    '★ 已结算的那条不许在待定列表里',
  );
});
