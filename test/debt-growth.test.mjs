/**
 * t27 / M12（P2-9）：**欠账不因干活增长**。
 *
 * 用户的核心抱怨：越干活欠账越多。口径与护栏：
 *  ① 增长 = **欠账集合的差集**（`newDebtIds`），不是「本轮有没有工具调用」；
 *  ② 纯干活 N 轮 → 未清欠账数**不增**；临时文件删掉后**自动清账**；
 *  ③ 反证：真承诺 / 真欠交付 / 确实还在的临时文件 → **照样记**。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { isVanishedTempDebt, newDebtIds } from '../src/rules.js';
import {
  TEMP_FILE_CLEARED_REASON,
  detectPromises,
  newAutoDebts,
  reduceDebts,
  runDebtAutoChecks,
  tempFileDebtsToClear,
} from '../src/debts.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { buildGoalToolDefinitions } from '../src/tools.js';

const GOAL = 's-growth';
const EXEC = { agent: { session: { id: GOAL } } };
const CWD = process.cwd();

// 假 git：永远有 2 处未提交改动（干活时的正常现象，不是增长源）
const fakeGit = (args) => {
  if (args[0] === 'status') return { ok: true, stdout: ' M src/a.js\n M src/b.js\n' };
  if (args[0] === 'log') return { ok: true, stdout: '' };
  if (args[0] === 'tag') return { ok: true, stdout: '' };
  return { ok: true, stdout: '' };
};

const openOf = (entries) => reduceDebts(entries).filter((debt) => debt.status !== 'done');

const addCandidates = (entries, candidates) => {
  const existing = reduceDebts(entries);
  const fresh = newAutoDebts(candidates, existing);
  let out = entries;
  for (const item of fresh) {
    out = [...out, {
      goalId: GOAL, revision: 0, at: Date.now(), kind: 'owe', reason: item.content, by: 'model',
      debt: { ...item, at: Date.now() },
    }];
  }
  return { entries: out, fresh };
};

// ── ① 差集口径 ─────────────────────────────────────────────────────────────
test('★★ 增长判定用集合差集：同 id 不计增长，「本轮有工具调用」不进入判定', () => {
  const before = [{ id: 'a', status: 'open' }, { id: 'b', status: 'open' }];
  assert.deepEqual(newDebtIds(before, before), [], '★★ 集合没变 → 增长 0');
  assert.deepEqual(newDebtIds(before, [...before, { id: 'c', status: 'open' }]), ['c'], '★ 只算真正新增的 id');
  assert.deepEqual(newDebtIds([], before), ['a', 'b'], '★ 从空到有：两条都算新增');
  assert.deepEqual(newDebtIds(before, [{ id: 'a', status: 'done' }, { id: 'b', status: 'open' }]), [],
    '★ 清账不是增长');
});

test('★★ isVanishedTempDebt：只认「temp-file 且路径确实不在了」', () => {
  const exists = (target) => target === '/still/here.tmp';
  assert.equal(isVanishedTempDebt({ type: 'temp-file', evidence: '/gone.tmp', status: 'open' }, exists), true);
  assert.equal(isVanishedTempDebt({ type: 'temp-file', evidence: '/still/here.tmp', status: 'open' }, exists), false,
    '★ 文件还在 → 不许清（真临时文件仍然是欠账）');
  assert.equal(isVanishedTempDebt({ type: 'promise', evidence: '/gone.tmp', status: 'open' }, exists), false,
    '★★ 承诺不在这条自动清账的射程内');
  assert.equal(isVanishedTempDebt({ type: 'temp-file', evidence: '/gone.tmp', status: 'done' }, exists), false,
    '★ 已经清过的不重复清');
});

// ── ② 纯干活 N 轮：欠账数不增 ──────────────────────────────────────────────
test('★★ 纯干活 5 轮（读 / 跑 / 改 / 派活，只多写普通源文件）：未清欠账数不增长', () => {
  let entries = [];
  let writePaths = [];
  const counts = [];
  for (let round = 1; round <= 5; round += 1) {
    writePaths = [...writePaths, `src/feature-${round}.js`];
    const candidates = runDebtAutoChecks({
      cwd: CWD,
      writePaths,
      failures: [],
      successes: [{ tool: 'pwsh', ok: true }, { tool: 'read', ok: true }],
      sessionId: GOAL,
      run: fakeGit,
      exists: () => true,
    });
    const applied = addCandidates(entries, candidates);
    entries = applied.entries;
    counts.push(openOf(entries).length);
  }
  assert.deepEqual(counts, counts.map(() => counts[0]),
    `★★ 干活 5 轮后未清欠账条数必须持平（实际：${counts.join(' → ')}）`);
});

test('★★ 干活写的临时文件删掉后 → 自动清账，未清数回落（这就是「越干活越多」的病根）', () => {
  const tmpPath = 'C:\\tmp\\build\\out.json';
  const existsWhileThere = (target) => target === tmpPath;
  let entries = [];
  {
    const candidates = runDebtAutoChecks({
      cwd: CWD, writePaths: [tmpPath], failures: [], successes: [],
      sessionId: GOAL, run: fakeGit, exists: existsWhileThere, tmpDir: 'C:\\tmp',
    });
    const applied = addCandidates(entries, candidates);
    entries = applied.entries;
  }
  const openAfterWrite = openOf(entries).length;
  const tempDebts = openOf(entries).filter((debt) => debt.type === 'temp-file');
  assert.equal(tempDebts.length, 1, `★ 临时文件还在时必须记一条（实际未清 ${openAfterWrite} 条）`);

  // 干活结束把临时文件删了 —— 该条必须被自动清掉（否则欠账只增不减）
  const existsAfterDelete = () => false;
  const toClear = tempFileDebtsToClear(openOf(entries), existsAfterDelete);
  assert.equal(toClear.length, 1, '★★ 文件已删 → 必须自动清账');
  assert.equal(toClear[0].reason, TEMP_FILE_CLEARED_REASON, '★ 清账要写清理由');

  const id = toClear[0].id;
  entries = [...entries, {
    goalId: GOAL, revision: 0, at: Date.now(), kind: 'settle', reason: toClear[0].reason, by: 'auto',
    debt: { id, status: 'open', action: 'done', reason: toClear[0].reason, at: Date.now() },
  }];
  assert.equal(openOf(entries).length, openAfterWrite - 1, '★★ 清账后未清数必须回落（不是只增不减）');
});

// ── ③ 反证：真承诺 / 真临时文件仍然记账 ──────────────────────────────────
test('★★ 反证：真承诺仍然被抓出来 → 欠账 +1（不许为了不增长把记账关掉）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({ ledger });
  const declare = defs.find((def) => def.name === 'goal_declare');
  const owe = defs.find((def) => def.name === 'goal_owe');

  const declared = await declare.execute({
    objective: '把欠账增长压住',
    acceptance: ['干活不涨欠账'],
  }, EXEC);
  assert.equal(declared.ok, true, `声明契约必须成功（实际：${declared.message}）`);
  const before = openOf(await ledger.history(GOAL));

  const promised = detectPromises('我明天把这份清单发你，别担心。');
  assert.ok(promised.length >= 1, `★★ 真承诺必须抓出来（实际：${promised.join(' / ')}）`);
  for (const sentence of promised) {
    const added = await owe.execute({
      type: 'promise',
      content: sentence,
      evidence: `原话：「${sentence}」`,
    }, EXEC);
    assert.equal(added.ok, true, `记承诺必须成功（实际：${added.message}）`);
  }

  const after = reduceDebts(await ledger.history(GOAL)).filter((debt) => debt.status !== 'done');
  assert.equal(after.length, before.length + promised.length,
    '★★ 真承诺仍然让欠账变多（不能为了不增长把所有记账关掉）');
  assert.deepEqual(newDebtIds(before, after).length, promised.length, '★ 差集口径也认同这确实是增长');
});

test('★★ 反证：确实还在的临时文件仍然记账（清理只对「已消失」生效）', () => {
  const tmpPath = 'C:\\tmp\\keep\\debug.log';
  const candidates = runDebtAutoChecks({
    cwd: CWD, writePaths: [tmpPath], failures: [], successes: [],
    sessionId: GOAL, run: fakeGit, exists: (target) => target === tmpPath, tmpDir: 'C:\\tmp',
  });
  const tempCandidates = candidates.filter((item) => item.type === 'temp-file');
  assert.equal(tempCandidates.length, 1, '★★ 还在的临时文件仍然是真欠账');
  const toClear = tempFileDebtsToClear(
    [{ id: 'x', type: 'temp-file', evidence: tmpPath, status: 'open' }],
    (target) => target === tmpPath,
  );
  assert.deepEqual(toClear, [], '★★ 文件还在 → 不许自动清账');
});
