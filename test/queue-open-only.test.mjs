/**
 * 「当前队列只留 open」的回归用例（task-5）。
 *
 * ★ 要钉住的行为：`reduceQueueEntries` 归约出来的**当前队列**里只该有 `open` 的条目。
 *   路由闸把一条想法 `append` 进目标之后，它的状态变成 `noted`（已并入目标、
 *   不再是待办）—— 这时它**不该再出现在队列里**。否则就是「只进不出」：
 *   队列越攒越多，用户看到的待办全是早就并进目标的东西。
 *
 * ★ 钉住的方式是**真跑归约**，不是读源码断言字样：
 *   账本条目按真实形状 `{kind:'queue', queue:{...}}` 造，归约后看结果数组。
 *
 * ★ 同时钉住「不许改的东西」：`noted` 仍在状态白名单里、路由映射一字未动
 *   （append→noted / skip→dropped / queue→open）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  QUEUE_STATUSES,
  ROUTE_QUEUE_STATUS,
  normalizeQueueEntry,
  queueStatusAfterRoute,
  reduceQueueEntries,
} from '../src/queue.js';

/**
 * 造一条账本里的队列条目（append-only 账本里的真实形状）。
 * @param {any} payload 队列条目内容。
 * @returns {any} 账本条目。
 */
const ledgerEntry = (payload) => ({ kind: 'queue', queue: payload });

test('★ 队列归约：open 的条目照常出现在当前队列里', () => {
  const entries = [
    ledgerEntry(normalizeQueueEntry({
      id: 'q-open-1',
      text: '还想做的那件事',
      status: 'open',
      at: 1700000000000,
    })),
  ];
  const reduced = reduceQueueEntries(entries);
  assert.equal(reduced.length, 1, 'open 的条目必须留在队列里');
  assert.equal(reduced[0].id, 'q-open-1');
  assert.equal(reduced[0].text, '还想做的那件事');
  assert.equal(reduced[0].status, 'open');
});

test('★ 队列归约：noted（已并入目标）不再出现在队列里', () => {
  const entries = [
    ledgerEntry({
      id: 'q-noted-1',
      text: '已经并进目标的想法',
      status: 'noted',
      at: 1700000000001,
    }),
  ];
  const reduced = reduceQueueEntries(entries);
  assert.equal(
    reduced.length,
    0,
    'noted 的条目不该再出现在队列里（它是「只进不出」的根因）',
  );
});

test('★ 队列归约：dropped 不出现在队列里', () => {
  const entries = [
    ledgerEntry({
      id: 'q-dropped-1',
      text: '明确丢弃的想法',
      status: 'dropped',
      at: 1700000000002,
    }),
  ];
  const reduced = reduceQueueEntries(entries);
  assert.equal(reduced.length, 0, 'dropped 的条目不该出现在队列里');
});

test('★ 队列归约：同一条想法先 open、append 之后变成 noted → 归约后不再留在队列里', () => {
  // 「最后一条说了算」：append 之后状态就是 noted，那它该从队列里消失。
  const entries = [
    ledgerEntry({ id: 'q-same', text: '同一个想法', status: 'open', at: 1700000000003 }),
    ledgerEntry({
      id: 'q-same',
      text: '同一个想法',
      status: queueStatusAfterRoute('append'),
      at: 1700000000004,
    }),
  ];
  const reduced = reduceQueueEntries(entries);
  assert.equal(reduced.length, 0, 'append 之后它已经并入目标，不该继续占着队列');
});

test('★ 状态白名单与路由映射一字未动（noted 仍是合法状态）', () => {
  assert.deepEqual(
    [...QUEUE_STATUSES],
    ['open', 'noted', 'done', 'dropped'],
    'noted 必须仍在 QUEUE_STATUSES 里（不许从白名单里删掉）',
  );
  assert.equal(ROUTE_QUEUE_STATUS.append, 'noted');
  assert.equal(ROUTE_QUEUE_STATUS.skip, 'dropped');
  assert.equal(ROUTE_QUEUE_STATUS.queue, 'open');
  assert.equal(queueStatusAfterRoute('append'), 'noted');
  assert.equal(queueStatusAfterRoute('skip'), 'dropped');
  assert.equal(queueStatusAfterRoute('queue'), 'open');
});

test('★ 队列归约：不是队列的账本条目照旧被忽略', () => {
  const entries = [
    { kind: 'declare', queue: { id: 'q-other', text: '别的种类的账本条目', status: 'open' } },
    ledgerEntry({ id: 'q-ok', text: '真队列条目', status: 'open', at: 1700000000005 }),
  ];
  const reduced = reduceQueueEntries(entries);
  assert.equal(reduced.length, 1, '只有 kind=queue 的条目才进队列');
  assert.equal(reduced[0].id, 'q-ok');
});
