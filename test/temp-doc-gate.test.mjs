/**
 * M15（P0-4）：文档生命周期闸。
 *
 * 用户的问题：交接文档 / 问题清单 / 排查记录这类**一次性产物**写完就留在仓库里，
 * 悄悄堆成永久垃圾，没人记得删。
 *
 * 本闸做两件事：
 *   ① 写「临时文档」（`docs/` 下、且文件名/路径命中 handoff / issues / 交接 / 问题清单 /
 *      排查 / 诊断 …）时，自动记一条 **temp-doc** 欠账（类型仍是 `temp-file`，不新造 kind），
 *      内容里带**绝对路径**（否则清账时无法核对）；
 *   ② 查询 / 清账时**按文件是否真的还在**核对：还在 → 保持 open；
 *      已删 → 给出明确的「可清账」标记，`goal_settle(how=done)` 才真的清得掉。
 *
 * ★ 反证同样重要：正式文档（`docs/plugin-market-listing.md`、`README.md`）与普通代码文件
 *   **不许**被记成欠账 —— 否则这个功能只会制造噪音，用户第一件事就是把它关掉。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  AUTO_CHECK_IDS,
  TEMP_DOC_CHECK_ID,
  TEMP_DOC_PATTERNS,
  buildBlockNotices,
  checkTempDoc,
  isTempDocPath,
  runDebtAutoChecks,
} from '../src/debts.js';
import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

const EXEC = { agent: { session: { id: 's-doc' } } };
const toolOf = (defs, name) => defs.find((def) => def.name === name);

/** 造一个临时工作区，返回 { root, cleanup }。 */
function makeWorkspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-doc-gate-'));
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  return { root, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

// ── ① 判定：哪些路径算「临时文档」 ─────────────────────────────────────────

test('★ temp-doc 判定：docs/ 下的交接 / 问题清单 / 排查 / 诊断 都算', () => {
  const root = process.cwd();
  for (const target of [
    'docs/handoff-2026-11-09.md',
    'docs/issues.md',
    'docs/issues-2026.md',
    'docs/交接说明.md',
    'docs/问题清单.md',
    'docs/排查记录.md',
    'docs/诊断日志.md',
    'docs/sub/diagnose-run1.md',
    'docs/troubleshooting.md',
  ]) {
    assert.equal(isTempDocPath(target, { root }), true, `★ 应判为临时文档：${target}`);
  }
  assert.ok(TEMP_DOC_PATTERNS.includes('handoff'));
  assert.ok(TEMP_DOC_PATTERNS.some((p) => p === '交接'));
});

test('★★ 反证：正式文档、普通代码文件、没有临时特征的 docs 都不许命中', () => {
  const root = process.cwd();
  for (const target of [
    'docs/plugin-market-listing.md',
    'docs/web-dev-instance.md',
    'README.md',
    'src/handoff.ts',
    'plugins/dsh-goal-board/src/issues.js',
    'docs/architecture.md',
    'docs/guide.md',
    '',
  ]) {
    assert.equal(isTempDocPath(target, { root }), false, `★ 不该判为临时文档：${target}`);
  }
});

// ── ② 候选欠账：内容带绝对路径，类型沿用 temp-file ─────────────────────────

test('★ checkTempDoc：给出 temp-doc 候选，evidence 是**绝对路径**，类型仍是 temp-file', () => {
  const root = path.join(os.tmpdir(), 'dsh-goal-doc-candidate');
  const out = checkTempDoc({ writePaths: ['docs/handoff.md', 'README.md'], root });
  assert.equal(out.length, 1, '★ 只有那条临时文档会产生候选');
  const [candidate] = out;
  assert.equal(candidate.type, 'temp-file', '★ 沿用既有欠账类型，不新造 kind');
  assert.equal(candidate.check, TEMP_DOC_CHECK_ID);
  assert.equal(path.isAbsolute(candidate.evidence), true, '★★ evidence 必须是绝对路径（清账要靠它核对）');
  assert.equal(candidate.evidence, path.resolve(root, 'docs/handoff.md'));
  assert.match(candidate.content, /临时文档/u);
  assert.match(candidate.content, /handoff\.md/u);
});

test('★ runDebtAutoChecks 会把 temp-doc 候选一起带出来（原有 5 项白名单不变）', () => {
  assert.equal(AUTO_CHECK_IDS.length, 5, '★ 自动检查项白名单仍是原来的 5 项（temp-doc 是额外候选来源）');
  const candidates = runDebtAutoChecks({
    cwd: process.cwd(),
    writePaths: ['docs/handoff-2026.md'],
    run: () => ({ ok: true, stdout: '' }),
    readVersion: () => '',
    exists: () => true,
  });
  const tempDoc = candidates.filter((item) => item.check === TEMP_DOC_CHECK_ID);
  assert.equal(tempDoc.length, 1, '★★ temp-doc 候选必须出现在自动检查结果里');
  assert.equal(path.isAbsolute(tempDoc[0].evidence), true);
});

// ── ③ 账本层兜底：temp-doc 欠账的 evidence 必须是绝对路径 ──────────────────

test('★★ 账本层兜底：temp-doc 欠账带相对路径会被账本直接拒绝', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const base = { goalId: 's-doc', revision: 0, at: Date.now(), kind: 'owe', by: 'model' };
  await assert.rejects(
    () => ledger.append({
      ...base,
      debt: { id: 'temp-doc-1', type: 'temp-file', check: 'temp-doc', content: 'x', evidence: 'docs/handoff.md' },
    }),
    /绝对路径/u,
    '★★ 相对路径会让清账核对核错文件 → 账本必须拒',
  );
  const ok = await ledger.append({
    ...base,
    debt: {
      id: 'temp-doc-2', type: 'temp-file', check: 'temp-doc', content: 'x',
      evidence: path.resolve(process.cwd(), 'docs/handoff.md'),
    },
  });
  assert.equal(ok.kind, 'owe', '★ 绝对路径正常入账');
});

// ── ④ 真实链路：写临时文档 → 记欠账 → 文件还在 → 不能清；删掉 → 可清 ──────

test('★★★ 真实链路：临时文档欠账按路径核对「可清账」，goal_settle 的 temp-file 语义不另立一套', async () => {
  const { root, cleanup } = makeWorkspace();
  const docPath = path.join(root, 'docs', 'handoff-2026-11-09.md');
  try {
    fs.writeFileSync(docPath, '# 交接\n', 'utf8');
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ ledger });

    // ① 模型按候选记一条欠账（等价于自动检查把它记下来）。
    const [candidate] = checkTempDoc({ writePaths: ['docs/handoff-2026-11-09.md'], root });
    assert.ok(candidate, '候选必须存在');
    const owed = await toolOf(defs, 'goal_owe').execute({
      type: 'temp-file',
      content: candidate.content,
      evidence: candidate.evidence,
    }, EXEC);
    assert.equal(owed.ok, true, `记欠账必须成功（实际：${owed.message}）`);
    const debtId = String(owed.debtId ?? '');
    assert.notEqual(debtId, '');

    // ② 文件还在 → 查询时 settleable=false，文案说「文档还在」而不是「已删」。
    const before = await toolOf(defs, 'goal_debts').execute({}, EXEC);
    const beforeItem = before.debts.find((item) => item.id === debtId);
    assert.ok(beforeItem, '欠账必须能被查到');
    assert.equal(beforeItem.settleable, false, '★★ 文件还在 → 不可清账');
    assert.equal(beforeItem.isTempDoc, true, '★ 按**路径特征**认出这是一条临时文档欠账（模型记的没有 check 字段）');
    assert.match(before.message, /状态 open/u);

    // ③ 文件还在时清账 → 必须拒绝（与既有 temp-file 语义一致）。
    const blocked = await toolOf(defs, 'goal_settle').execute({ id: debtId, how: 'done' }, EXEC);
    assert.equal(blocked.ok, false, '★★ 文件还在就绝不许说清掉了（不管它是文档还是文件）');
    const blockedText = String(blocked.message ?? blocked.error ?? '');
    assert.match(blockedText, /临时文档还在/u, '★ 文案要说清是「临时文档」');
    assert.match(blockedText, /先删掉/u);

    // ④ 用户把文档删掉 → 查询时 settleable=true，且文案明确提示「文档已删」
    fs.rmSync(docPath);
    const after = await toolOf(defs, 'goal_debts').execute({}, EXEC);
    const afterItem = after.debts.find((item) => item.id === debtId);
    assert.equal(afterItem.settleable, true, '★★ 文件已删 → 标为「可清账」');
    assert.equal(afterItem.gone, true);
    assert.match(after.message, /文档已删/u, '★ 文案要明说可以清账了');

    // ⑤ 现在清账必须成功。
    const settled = await toolOf(defs, 'goal_settle').execute({ id: debtId, how: 'done' }, EXEC);
    assert.equal(settled.ok, true, `★★ 文件真的不在了 → 清账必须成功（实际：${settled.error ?? ''}）`);
    const finalList = await toolOf(defs, 'goal_debts').execute({}, EXEC);
    assert.equal(
      finalList.debts.filter((item) => item.id === debtId && item.status !== 'done').length,
      0,
      '★ 清完就不再是未清欠账',
    );
  } finally {
    cleanup();
  }
});

// ── ⑤ 反证（端到端）：正式文档不会进入欠账候选，也就不会被记成欠账 ──────────

test('★★ 反证（端到端）：正式文档与普通代码文件都不产生 temp-doc 候选', () => {
  const candidates = checkTempDoc({
    writePaths: ['docs/plugin-market-listing.md', 'README.md', 'src/handoff.ts', 'plugins/x/docs/guide.md'],
    root: process.cwd(),
  });
  assert.deepEqual(candidates, [], '★★ 正式文档 / 代码文件一条候选都不许产生');
  // 顺带确认：自动检查的结果里也不会凭空出现 temp-doc。
  const auto = runDebtAutoChecks({
    cwd: process.cwd(),
    writePaths: ['docs/plugin-market-listing.md'],
    run: () => ({ ok: true, stdout: '' }),
    readVersion: () => '',
    exists: () => true,
  });
  assert.equal(auto.filter((item) => item.check === TEMP_DOC_CHECK_ID).length, 0);
  // buildBlockNotices 也不该因此产生噪音（保留既有签名，只为证明没有副作用）。
  assert.deepEqual(buildBlockNotices([]), []);
});
