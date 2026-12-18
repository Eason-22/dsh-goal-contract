/**
 * 「等你确认完成」的读侧口径：completionRequestOf。
 *
 * ★ 2026-12-18 修复②：从后往前扫时遇到 amend / declare（新目标或修订已写入账本）
 *   ⇒ 旧目标上的完成申请作废（status='superseded'、pending=false），
 *   与 waitingHumanOf 在 amend/declare 判 waiting:false 同一口径。
 *   没有 amend/declare 的老序列（pending / declined / complete→confirmed / restart→restarted）一字不变。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { completionRequestOf, waitingHumanOf } from '../src/ledger.js';

test('完成申请：complete-requested(pending) 无修订仍是 pending，字段原样保留', () => {
  const entries = [
    { kind: 'declare', at: 1000, reason: '首次声明' },
    { kind: 'milestone', at: 1500, reason: '干了一半' },
    {
      kind: 'complete-requested',
      at: 2000,
      by: 'model',
      reason: '收尾：验收都判完了',
      request: { status: 'pending', reason: '验收条目都判完了', summary: '全部完成' },
    },
    { kind: 'action', at: 2100, reason: '普通记账不打断扫描' },
  ];
  const result = completionRequestOf(entries);
  assert.equal(result.pending, true);
  assert.equal(result.status, 'pending');
  assert.equal(result.at, 2000);
  assert.equal(result.by, 'model');
  assert.equal(result.reason, '收尾：验收都判完了');
  assert.equal(result.requestReason, '验收条目都判完了');
  assert.equal(result.requestSummary, '全部完成');
});

test('完成申请：amend 之后旧的 pending 申请作废（superseded，其余默认字段）', () => {
  const entries = [
    { kind: 'declare', at: 1000, reason: '首次声明' },
    { kind: 'complete-requested', at: 2000, by: 'model', reason: '申请完成', request: { status: 'pending' } },
    { kind: 'amend', at: 3000, reason: '修订目标：换新目标' },
  ];
  assert.equal(completionRequestOf(entries.slice(0, 2)).pending, true, '★ amend 前仍是 pending');
  const after = completionRequestOf(entries);
  assert.equal(after.pending, false, '★★ amend 后旧完成申请作废');
  assert.equal(after.status, 'superseded');
  assert.deepEqual(after, {
    pending: false,
    status: 'superseded',
    at: 0,
    reason: '',
    by: '',
    requestReason: '',
    requestSummary: '',
  });
  // 与 waitingHumanOf 对齐：amend 后 waiting 也是 false。
  assert.equal(waitingHumanOf(entries).waiting, false);
});

test('完成申请：declare 之后旧的 pending 申请同样作废', () => {
  const entries = [
    { kind: 'complete-requested', at: 2000, request: { status: 'pending' } },
    { kind: 'declare', at: 3000, reason: '重新声明目标' },
  ];
  const result = completionRequestOf(entries);
  assert.equal(result.pending, false);
  assert.equal(result.status, 'superseded');
});

test('完成申请：amend 之后又出现新的 pending 申请 ⇒ 以最新那条为准', () => {
  const entries = [
    { kind: 'declare', at: 1000 },
    { kind: 'complete-requested', at: 2000, request: { status: 'pending' } },
    { kind: 'amend', at: 3000, reason: '修订目标' },
    { kind: 'complete-requested', at: 4000, by: 'model', request: { status: 'pending', reason: '新目标完成' } },
  ];
  const result = completionRequestOf(entries);
  assert.equal(result.pending, true, '★ amend 之后重新申请的 pending 仍然有效');
  assert.equal(result.status, 'pending');
  assert.equal(result.at, 4000);
  assert.equal(result.requestReason, '新目标完成');
});

test('完成申请：旧行为不变 —— declined / complete→confirmed / restart→restarted', () => {
  const pending = { kind: 'complete-requested', at: 2000, request: { status: 'pending' } };
  const declined = completionRequestOf([
    { kind: 'declare', at: 1000 },
    pending,
    { kind: 'complete-requested', at: 3000, request: { status: 'declined' } },
  ]);
  assert.equal(declined.pending, false);
  assert.equal(declined.status, 'declined', '★ declined 照旧，不被 amend 规则吞掉');

  const confirmed = completionRequestOf([
    { kind: 'declare', at: 1000 },
    pending,
    { kind: 'complete', at: 3000, reason: '完成' },
  ]);
  assert.equal(confirmed.pending, false);
  assert.equal(confirmed.status, 'confirmed');

  const restarted = completionRequestOf([
    { kind: 'declare', at: 1000 },
    pending,
    { kind: 'restart', at: 3000, reason: '恢复' },
  ]);
  assert.equal(restarted.pending, false);
  assert.equal(restarted.status, 'restarted');

  const pendingAgain = completionRequestOf([
    { kind: 'declare', at: 1000 },
    pending,
    { kind: 'restart', at: 3000 },
    { kind: 'complete-requested', at: 4000, request: { status: 'pending' } },
  ]);
  assert.equal(pendingAgain.pending, true, '★ restart 之后的新申请仍判 pending');
  assert.equal(pendingAgain.status, 'pending');
});

test('完成申请：畸形入参返回默认值且不抛错；纯函数不改入参', () => {
  for (const bad of [null, undefined, '不是数组', 42, [null, undefined, '字符串条目', 42]]) {
    const result = completionRequestOf(bad);
    assert.equal(result.pending, false);
    assert.equal(result.status, '');
  }
  const entries = [
    { kind: 'declare', at: 1000 },
    { kind: 'complete-requested', at: 2000, request: { status: 'pending' } },
    { kind: 'amend', at: 3000, reason: '修订' },
  ];
  const before = JSON.stringify(entries);
  completionRequestOf(entries);
  assert.equal(JSON.stringify(entries), before);
});
