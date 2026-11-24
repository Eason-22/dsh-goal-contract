/**
 * 同步按钮的**目标生命周期**口径（用户报障 #98）：
 * 以前按钮只看「链接还在不在」，目标正常完成 → 原生目标被收走 → 显示「同步丢了」，
 * 把正常完成说成了故障。现在按「目标走到哪一步」显示：
 *   已完成 → 「已完成」；被暂停/阻塞 → 「同步已暂停」；在推进 → 「已同步 · 推进中」；
 *   只有「目标还在跑、原生目标却不见了」才是真的「同步丢了」。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { formatSyncButtonState } from '../src/client.js';

const ON = { enabled: true, source: 'session', available: true };

test('★ 目标已完成：显示「已完成」，不再显示「同步丢了」', () => {
  const view = formatSyncButtonState(ON, false, null, null, {
    outcome: null,
    nativeGoal: null,
    goalState: 'complete',
  });
  assert.equal(view.state, 'done', '完成态必须单独成一态');
  assert.equal(view.text, '已完成');
  assert.ok(!/同步丢了/u.test(view.text), '正常完成不许说成「同步丢了」');
  assert.ok(!/同步丢了/u.test(view.tooltip), 'tooltip 也不许说成「同步丢了」');
});

test('★ 原生目标被暂停 / 阻塞：显示「同步已暂停」', () => {
  const view = formatSyncButtonState(ON, false, null, null, {
    outcome: null,
    nativeGoal: { state: 'paused' },
  });
  assert.equal(view.state, 'paused');
  assert.equal(view.text, '同步已暂停');
});

test('★ 目标在推进：显示「已同步 · 推进中」', () => {
  const view = formatSyncButtonState(ON, false, null, null, {
    outcome: null,
    nativeGoal: { state: 'active' },
  });
  assert.equal(view.state, 'synced');
  assert.equal(view.text, '已同步 · 推进中', '用户要看见「推进中」，不是干巴巴一句「已同步」');
});

test('★ 真的丢了（目标还在跑、原生目标却不见了）：仍然显示「同步丢了」', () => {
  const view = formatSyncButtonState(ON, false, null, null, {
    outcome: null,
    nativeGoal: null,
    goalState: 'active',
  });
  assert.equal(view.state, 'lost', '真丢了才是 lost，别因为新增了完成态就把故障也吞掉');
});
