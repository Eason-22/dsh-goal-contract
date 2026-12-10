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
test('★★ v5：流水在 goal_lifecycle(action:"status") 的 history 里（按账本顺序、revision 原样保留）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = makeTools(ledger);
  const declare = defs.find((def) => def.name === 'goal_lifecycle');
  const amend = defs.find((def) => def.name === 'goal_lifecycle');
  const note = defs.find((def) => def.name === 'goal_note');
  const historyTool = defs.find((def) => def.name === 'goal_lifecycle');

  const declared = await declare.execute({ action: 'declare',
    objective: '把流水编号改对',
    acceptance: ['编号从 1 起连续'],
  }, EXEC);
  assert.equal(declared.ok, true, `声明契约必须成功（实际：${declared.message}）`);
  await amend.execute({ action: 'amend', reason: REASON, acceptance: ['编号从 1 起连续', '多行流水编号不重复'] }, EXEC);
  // ★ v5（0.5.0）/ P3-1：「记一次进展」不再是独立动作 ⇒ 归位成 note.add（阶段成果）。
  await note.execute({ action: 'add', text: '改完了编号', cue: { keywords: ['编号'] } }, EXEC);

  const shown = await historyTool.execute({ action: 'status' }, EXEC);
  assert.equal(shown.ok, true, `goal_lifecycle(action:"status") 必须成功（实际：${shown.message}）`);

  const rows = shown.history;
  assert.ok(rows.length >= 3, `至少应有 3 条流水（实际 ${rows.length} 条）`);
  // ★ 顺序 = 账本追加顺序；revision 原样保留（不丢信息）。
  assert.equal(rows[0].kind, 'declare');
  assert.equal(rows[0].revision, 1);
  assert.equal(rows[1].kind, 'amend');
  assert.equal(rows[1].revision, 2);
  assert.ok(rows.every((entry) => Number.isFinite(Number(entry.revision))),
    '★★ revision 字段必须还在（不丢信息）');
  // ★ 老 goal_query 那个「行首 #1 #2 #3」的渲染**随工具下线**了（总纲 §4.2.4 的
  //   history 形状是 [{at,kind,reason,by}]）⇒ 顺序编号的口径只剩纯函数那一层。
  assert.deepEqual(numberHistoryEntries(rows).map((item) => item.ordinal),
    rows.map((_, index) => index + 1),
    '★★ 纯函数那一层仍按位置连续编号');
  assert.ok(
    !defs.some((def) => def.name === 'goal_query'),
    '★ 老 goal_query 工具不再注册（查询归 goal_lifecycle(action:"status")）',
  );
});

// ── ③ 端到端：再追加一条 → 旧编号不变 ─────────────────────────────────────
test('★★ 再追加一条流水后，旧条目的顺序与内容一个字都不变', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = makeTools(ledger);
  const declare = defs.find((def) => def.name === 'goal_lifecycle');
  const note = defs.find((def) => def.name === 'goal_note');
  const historyTool = defs.find((def) => def.name === 'goal_lifecycle');

  await declare.execute({ action: 'declare', objective: '把流水编号改对', acceptance: ['编号从 1 起连续'] }, EXEC);
  await note.execute({ action: 'add', text: '第一条进展', cue: { keywords: ['进展'] } }, EXEC);
  const before = await historyTool.execute({ action: 'status' }, EXEC);
  const beforeRows = before.history.map((entry) => [entry.kind, entry.revision]);

  await note.execute({ action: 'add', text: '第二条进展', cue: { keywords: ['进展'] } }, EXEC);
  const after = await historyTool.execute({ action: 'status' }, EXEC);
  const afterRows = after.history.map((entry) => [entry.kind, entry.revision]);

  assert.deepEqual(afterRows.slice(0, beforeRows.length), beforeRows,
    '★★ 旧条目的 kind / revision 顺序不许变');
  assert.equal(after.history.length, before.history.length + 1, '★ 只多了一条');

  // 跨重启一致：重新从同一份账本读，顺序还是同一套（纯函数那一层的编号也不许变）。
  const again = await historyTool.execute({ action: 'status' }, EXEC);
  assert.deepEqual(again.history.map((entry) => [entry.kind, entry.revision]), afterRows,
    '★★ 重复读取（等价于重启后再读）顺序必须稳定');
  const ordinalsBefore = numberHistoryEntries(await ledger.history(GOAL)).map((item) => item.ordinal);
  const ordinalsAfter = numberHistoryEntries(await ledger.history(GOAL)).map((item) => item.ordinal);
  assert.deepEqual(ordinalsAfter.slice(0, ordinalsBefore.length), ordinalsBefore,
    '★★ 旧条目的位置编号不许变（只往后长）');
});

// ── ④ limit 截断不改变编号 ─────────────────────────────────────────────────
test('★ v5：status 这一路零字段 —— limit 不再是它的参数（明确失败，不静默截断）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = makeTools(ledger);
  const declare = defs.find((def) => def.name === 'goal_lifecycle');
  const note = defs.find((def) => def.name === 'goal_note');
  const historyTool = defs.find((def) => def.name === 'goal_lifecycle');

  await declare.execute({ action: 'declare', objective: '把流水编号改对', acceptance: ['编号从 1 起连续'] }, EXEC);
  await note.execute({ action: 'add', text: '进展一', cue: { keywords: ['进展'] } }, EXEC);
  await note.execute({ action: 'add', text: '进展二', cue: { keywords: ['进展'] } }, EXEC);

  // ★ 老 goal_query(what:"history") 有个 limit；新 status 这一路**零字段** ⇒
  //   多余字段要**明确失败**（不许悄悄截断一半流水给模型）。
  const limited = await historyTool.execute({ action: 'status', limit: 2 }, EXEC);
  assert.equal(limited.ok, false, '★ status 不接受 limit（多余字段必须明确失败）');
  assert.match(String(limited.message ?? ''), /limit/u, '★ 失败文案要点名那个多余的字段');

  // 完整流水照旧全给（不截断、不重排）。
  const full = await historyTool.execute({ action: 'status' }, EXEC);
  assert.equal(full.ok, true);
  assert.ok(full.history.length >= 3, `★ 完整流水要全给（实际 ${full.history.length} 条）`);
  assert.deepEqual(
    numberHistoryEntries(full.history).map((item) => item.ordinal),
    full.history.map((_, index) => index + 1),
    '★★ 编号仍是位置（#1 #2 #3…）',
  );
});
