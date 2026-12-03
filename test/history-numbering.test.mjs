/**
 * t25 / M10（P2-7）：**goal_query 的流水行号用顺序编号 #1 #2 #3**，不再拿契约修订号当行号。
 *
 * 三条必须同时成立：
 *  ① 位置：序号 = 条目在**全量账本**里的追加位置（1 起、连续、每会话独立）；
 *  ② 稳定：追加新条目只让编号往后长，**既有条目的编号永不改变**（不能整体重排）；
 *  ③ 不丢信息：`revision` 原样保留。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { numberHistoryEntries } from '../src/rules.js';
import {
  createLedger,
  memoryLedgerPort,
  numberHistoryEntries as ledgerNumbering,
} from '../src/ledger.js';
import { buildGoalToolDefinitions } from '../src/tools.js';

const GOAL = 's-numbering';
const EXEC = { agent: { session: { id: GOAL } } };
const REASON = '编号口径测试：这次修订只为了推进修订号';

const makeTools = (ledger) => buildGoalToolDefinitions({
    downgradeApproved: async () => true,
  ledger,
  syncNativeGoal: async () => '原生目标已同步',
  approvalLookup: () => null,
  onApprovalMissing: () => {},
  notifyContractChanged: () => {},
});

const rowsOf = (shown) => String(shown.message ?? '').split('\n').filter((line) => line.startsWith('#'));
const ranksOf = (rows) => rows.map((line) => Number(/^#(\d+)/u.exec(line)?.[1]));

// ── ① 纯函数：序号就是位置，与 revision 无关 ───────────────────────────────
test('★★ 纯函数：序号从 1 起连续，且**同一个 revision 的多条流水序号不同**', () => {
  const entries = [
    { kind: 'declare', revision: 1 },
    { kind: 'accept', revision: 1 },
    { kind: 'accept', revision: 1 },
    { kind: 'amend', revision: 2 },
    { kind: 'ack', revision: 2 },
  ];
  const numbered = numberHistoryEntries(entries);
  assert.deepEqual(numbered.map((item) => item.ordinal), [1, 2, 3, 4, 5], '★★ 必须从 1 起连续编号');
  assert.deepEqual(numbered.map((item) => item.entry.revision), [1, 1, 1, 2, 2],
    '★ revision 原样保留（只改行号口径，不丢信息）');
  assert.equal(new Set(numbered.map((item) => item.ordinal)).size, entries.length,
    '★★ 编号不许重复（不能两条都 #3）');
  assert.equal(ledgerNumbering, numberHistoryEntries,
    '★ ledger 对外暴露的是同一个纯函数（不各写一份）');
});

test('★★ 稳定性：追加新条目只让编号往后长，既有条目的编号一个都不变', () => {
  const first = [{ kind: 'declare', revision: 1 }, { kind: 'ack', revision: 1 }];
  const before = numberHistoryEntries(first).map((item) => item.ordinal);

  const grown = [...first, { kind: 'accept', revision: 1 }, { kind: 'amend', revision: 2 }];
  const after = numberHistoryEntries(grown);
  assert.deepEqual(after.slice(0, before.length).map((item) => item.ordinal), before,
    '★★ 既有条目编号不许因为追加而改变');
  assert.deepEqual(after.map((item) => item.ordinal), [1, 2, 3, 4], '★ 新条目接着往后长');

  // 过滤不影响编号：只显示后两条时，它们仍是 #3 #4（不是重新从 1 数）。
  const filtered = numberHistoryEntries(grown).slice(-2).map((item) => item.ordinal);
  assert.deepEqual(filtered, [3, 4], '★★ 过滤/截断后编号仍是账本位置（否则一过滤就整体重排）');
});

// ── ② 端到端：一次 amend 的多条流水各自独立编号 ───────────────────────────
test('★★ goal_query 行首是顺序编号（#1 #2 #3…），不是 revision；amend 后不出现两个相同编号', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = makeTools(ledger);
  const declare = defs.find((def) => def.name === 'goal_lifecycle');
  const amend = defs.find((def) => def.name === 'goal_contract');
  const milestone = defs.find((def) => def.name === 'goal_item');
  const historyTool = defs.find((def) => def.name === 'goal_query');

  const declared = await declare.execute({ action: 'declare',
    objective: '把流水编号改对',
    acceptance: ['编号从 1 起连续'],
  }, EXEC);
  assert.equal(declared.ok, true, `声明契约必须成功（实际：${declared.message}）`);
  await amend.execute({ action: 'amend', reason: REASON, acceptance: ['编号从 1 起连续', '多行流水编号不重复'] }, EXEC);
  await milestone.execute({ action: 'milestone', what: '改完了编号' }, EXEC);

  const shown = await historyTool.execute({ what: 'history' }, EXEC);
  assert.equal(shown.ok, true, `goal_query 必须成功（实际：${shown.message}）`);

  const rows = rowsOf(shown);
  assert.ok(rows.length >= 3, `至少应有 3 行流水（实际 ${rows.length} 行）`);
  const numbers = ranksOf(rows);
  assert.deepEqual(numbers, numbers.map((_, index) => index + 1),
    `★★ 行首编号必须是 #1 #2 #3…（实际：${numbers.join(' ')}）`);
  assert.equal(new Set(numbers).size, numbers.length, '★★ 不许出现两个相同编号');

  // ★ 关键：declare 与 amend 的 revision 不同，但行号只跟位置走，且 revision 仍然写着。
  assert.ok(rows[0].includes('修订 r1'), `行里要保留 revision（实际：${rows[0]}）`);
  assert.ok(rows[1].includes('修订 r2'), `amend 那行也要保留自己的 revision（实际：${rows[1]}）`);

  assert.deepEqual(shown.entries.map((entry) => entry.ordinal),
    shown.entries.map((_, index) => index + 1));
  assert.ok(shown.entries.every((entry) => Number.isFinite(Number(entry.revision))),
    '★★ revision 字段必须还在（不丢信息）');
  assert.equal(shown.entries[0].kind, 'declare');
  assert.equal(shown.entries[0].revision, 1);
});

// ── ③ 端到端：再追加一条 → 旧编号不变 ─────────────────────────────────────
test('★★ 再追加一条流水后，旧条目的编号与行号一个字都不变', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = makeTools(ledger);
  const declare = defs.find((def) => def.name === 'goal_lifecycle');
  const milestone = defs.find((def) => def.name === 'goal_item');
  const historyTool = defs.find((def) => def.name === 'goal_query');

  await declare.execute({ action: 'declare', objective: '把流水编号改对', acceptance: ['编号从 1 起连续'] }, EXEC);
  await milestone.execute({ action: 'milestone', what: '第一条进展' }, EXEC);
  const before = await historyTool.execute({ what: 'history' }, EXEC);
  const beforeRanks = before.entries.map((entry) => [entry.ordinal, entry.kind, entry.revision]);
  const beforeRows = rowsOf(before);

  await milestone.execute({ action: 'milestone', what: '第二条进展' }, EXEC);
  const after = await historyTool.execute({ what: 'history' }, EXEC);
  const afterRanks = after.entries.map((entry) => [entry.ordinal, entry.kind, entry.revision]);

  assert.deepEqual(afterRanks.slice(0, beforeRanks.length), beforeRanks,
    '★★ 旧条目的 ordinal / kind / revision 三元组不许变');
  assert.deepEqual(rowsOf(after).slice(0, beforeRows.length), beforeRows,
    '★★ 旧行号原文也不许变（不是整体重排）');
  assert.equal(after.entries.length, before.entries.length + 1, '★ 只多了一条');

  // 跨重启一致：重新从同一份账本读，编号还是同一套。
  const again = await historyTool.execute({ what: 'history' }, EXEC);
  assert.deepEqual(again.entries.map((entry) => entry.ordinal),
    after.entries.map((entry) => entry.ordinal),
    '★★ 重复读取（等价于重启后再读）编号必须稳定');
});

// ── ④ limit 截断不改变编号 ─────────────────────────────────────────────────
test('★ limit 只截断显示条数，不重排编号', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = makeTools(ledger);
  const declare = defs.find((def) => def.name === 'goal_lifecycle');
  const milestone = defs.find((def) => def.name === 'goal_item');
  const historyTool = defs.find((def) => def.name === 'goal_query');

  await declare.execute({ action: 'declare', objective: '把流水编号改对', acceptance: ['编号从 1 起连续'] }, EXEC);
  await milestone.execute({ action: 'milestone', what: '进展一' }, EXEC);
  await milestone.execute({ action: 'milestone', what: '进展二' }, EXEC);

  const limited = await historyTool.execute({ what: 'history', limit: 2 }, EXEC);
  assert.equal(limited.entries.length, 2, '★ limit 生效');
  assert.deepEqual(limited.entries.map((entry) => entry.ordinal), [2, 3],
    '★★ 截断后编号仍是账本位置（#2 #3），不是重新从 #1 数');
  assert.deepEqual(ranksOf(rowsOf(limited)), [2, 3]);
});
