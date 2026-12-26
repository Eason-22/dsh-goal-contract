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
import { buildGoalToolDefinitions, createDebtService } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
// ★★★ v5（0.5.0）/ P3-1：欠账的写入口已随老工具下线 ⇒ 老欠账用夹具直接写账本。
import { seedLegacyDebt } from './_legacy-debt.mjs';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/temp-doc-gate.test.mjs' });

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
    'plugins/dsh-goal-contract/src/issues.js',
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

test('★★★ 真实链路：临时文档欠账按路径核对「可清账」，goal_todo{settle} 的 temp-file 语义不另立一套', async () => {
  const { root, cleanup } = makeWorkspace();
  const docPath = path.join(root, 'docs', 'handoff-2026-11-09.md');
  try {
    fs.writeFileSync(docPath, '# 交接\n', 'utf8');
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ ledger });

    // ① 记一条**老欠账**（临时文档类）。
    //   ★★★ v5（0.5.0）/ P3-1：欠账的**写入口已随老工具下线**（欠账从此只读兼容）⇒
    //   这里用夹具直接写账本（等价于「自动检查把它记下来」）。
    const [candidate] = checkTempDoc({ writePaths: ['docs/handoff-2026-11-09.md'], root });
    assert.ok(candidate, '候选必须存在');
    const seeded = await seedLegacyDebt(ledger, EXEC.agent.session.id, {
      type: 'temp-file',
      content: candidate.content,
      evidence: candidate.evidence,
      check: candidate.check,
    });
    const debtId = String(seeded.id ?? '');
    assert.notEqual(debtId, '');

    // ② 文件还在 → 查询时 settleable=false，文案说「文档还在」而不是「已删」。
    const before = await toolOf(defs, 'goal_note').execute({ action: 'list' }, EXEC);
    const beforeItem = before.debts.find((item) => item.id === debtId);
    assert.ok(beforeItem, '欠账必须能被查到');
    assert.equal(beforeItem.settleable, false, '★★ 文件还在 → 不可清账');
    assert.equal(beforeItem.isTempDoc, true, '★ 按**路径特征**认出这是一条临时文档欠账（模型记的没有 check 字段）');
    assert.match(before.message, /状态 open/u);

    // ③ 文件还在时清账 → 必须拒绝（与既有 temp-file 语义一致）。
    //   ★ 清账入口现在是**面板**那条（模型侧的老 goal_todo 随老工具下线）⇒ 走欠账服务。
    const debtService = createDebtService({ ledger });
    const blocked = await debtService.settle({ sessionId: EXEC.agent.session.id, id: debtId, action: 'done', why: '清掉它' });
    assert.equal(blocked.ok, false, '★★ 文件还在就绝不许说清掉了（不管它是文档还是文件）');
    const blockedText = String(blocked.message ?? blocked.error ?? '');
    assert.match(blockedText, /临时文档还在/u, '★ 文案要说清是「临时文档」');
    assert.match(blockedText, /先删掉/u);

    // ④ 用户把文档删掉 → 查询时 settleable=true，且文案明确提示「文档已删」
    fs.rmSync(docPath);
    const after = await toolOf(defs, 'goal_note').execute({ action: 'list' }, EXEC);
    const afterItem = after.debts.find((item) => item.id === debtId);
    assert.equal(afterItem.settleable, true, '★★ 文件已删 → 标为「可清账」');
    assert.equal(afterItem.gone, true);
    assert.match(after.message, /文档已删/u, '★ 文案要明说可以清账了');

    // ⑤ 现在清账必须成功（清账入口 = 面板那条：欠账服务）。
    const settled = await debtService.settle({ sessionId: EXEC.agent.session.id, id: debtId, action: 'done', why: '文件真的不在了' });
    assert.equal(settled.ok, true, `★★ 文件真的不在了 → 清账必须成功（实际：${settled.error ?? ''}）`);
    const finalList = await toolOf(defs, 'goal_note').execute({ action: 'list' }, EXEC);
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

// ── ⑥ t2（修「假欠账」）：解析基准必须是**会话工作区**，取不到就不落账 ─────────
//
// 病根（真机实录）：账本把相对路径按 **profile 目录** 解析
// （`process.cwd()` 兜底 = `~/.dsh/profiles/desktop`），
// 于是留下一条指向 `~/.dsh/profiles/desktop/docs/x.md` 的欠账 ——
// 那条路径**从来不存在**（用户体感：「我没欠账，它却说我欠账」）。
//
// 四条必须同时成立：
//   ① 给得出根 → 相对路径按**工作区根**解析（evidence = `<根>/docs/...`）；
//   ② 给不出根 → **一条都不记**（宁可漏报，也不制造指向 profile 目录的假账）；
//   ③ git 三项仍用原来的 cwd（拆的是「欠账判定基准」，不是 git 的工作目录）；
//   ④ 绝对路径不需要根（照旧记账 —— 别把真欠账也漏掉）。

/** 读插件源码（接线用源码断言钉死）。 */
const sourceOf = (file) => fs.readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
/** 归一化成 `/` 分隔（Windows 上好比对）。 */
const slash = (value) => String(value ?? '').replace(/\\/g, '/');
/** 造一个临时目录（当「会话工作区根」用）。 */
const tempRoot = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `dsh-goal-${tag}-`));

test('★★ t2：给得出根 → 相对路径按会话工作区根解析（evidence = <根>/docs/...）', () => {
  const root = tempRoot('wsroot');
  try {
    const out = checkTempDoc({ writePaths: ['docs/handoff-2026.md'], root });
    assert.equal(out.length, 1, '★ 临时文档仍要记一条欠账');
    assert.equal(out[0].check, TEMP_DOC_CHECK_ID);
    assert.equal(path.isAbsolute(out[0].evidence), true, '★★ evidence 必须是绝对路径');
    assert.equal(out[0].evidence, path.resolve(root, 'docs/handoff-2026.md'),
      '★★ 相对路径必须按**给的那个根**展开');
    assert.ok(!slash(out[0].evidence).includes('/.dsh/profiles/'),
      '★★ 绝不能落在 DSH profile 目录里（那正是假欠账的病根）');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('★★★ t2：给不出根 → 相对路径**一条欠账都不记**（不许出现指向 profile 目录的假账）', () => {
  const out = checkTempDoc({ writePaths: ['docs/handoff-2026.md', 'docs/issues.md'], root: '' });
  assert.deepEqual(out, [], '★★ 取不到根 → 相对路径一条都不许落账（宁可漏报）');

  // 自动检查那条链路也一样（debtRoot 明确给 ''）。
  const auto = runDebtAutoChecks({
    cwd: '',
    debtRoot: '',
    writePaths: ['docs/handoff-2026.md'],
    run: () => ({ ok: true, stdout: '' }),
    readVersion: () => '',
    exists: () => true,
  });
  assert.equal(auto.filter((item) => item.check === TEMP_DOC_CHECK_ID).length, 0,
    '★★ 自动检查里也不许出现 temp-doc 假账');
  for (const item of auto) {
    assert.ok(!slash(item.evidence).includes('/.dsh/profiles/'),
      `★★ 任何一条欠账都不许指向 profile 目录（实际：${item.evidence}）`);
  }
});

test('★★★ t2：源码钉死 —— checkTempDoc / isTempDocPath 不许再拿 process.cwd() 兜底', () => {
  const source = sourceOf('debts.js');
  const from = source.indexOf('export function isTempDocPath(');
  const to = source.indexOf('// ── 承诺捕获的**噪声**过滤');
  assert.ok(from >= 0 && to > from, '★ 定位这两个函数的源码区间');
  // 只看**代码行**：注释里提到旧口径是允许的（那正是要留的说明）。
  const codeLines = source.slice(from, to)
    .split('\n')
    .map((line) => line.replace(/\/\/.*$/, '').trim())
    .filter((line) => line !== '' && !line.startsWith('*'));
  assert.ok(!codeLines.some((line) => line.includes('process.cwd()')),
    '★★ 这两个函数的代码里不许再出现 process.cwd()（那 = DSH profile 目录）');
});

test('★★ t2：git 三项仍用原来的 cwd（拆的是「欠账判定基准」，不是 git 的工作目录）', () => {
  const seen = [];
  const fakeRun = (argv, dir) => {
    seen.push({ argv, dir });
    return { ok: true, stdout: '' };
  };
  const gitDir = path.join(os.tmpdir(), 'dsh-goal-gitcwd');
  const wsDir = path.join(os.tmpdir(), 'dsh-goal-wsdir');
  const candidates = runDebtAutoChecks({
    cwd: gitDir,
    debtRoot: wsDir,
    writePaths: ['docs/handoff-2026.md'],
    run: fakeRun,
    readVersion: () => '',
    exists: () => true,
  });
  assert.ok(seen.length >= 1, '★ git 检查必须照旧跑起来');
  for (const call of seen) {
    assert.equal(call.dir, gitDir, '★★ git 三项的工作目录必须还是 cwd');
  }
  const tempDoc = candidates.filter((item) => item.check === TEMP_DOC_CHECK_ID);
  assert.equal(tempDoc.length, 1, '★ 欠账候选照旧产生');
  assert.equal(tempDoc[0].evidence, path.resolve(wsDir, 'docs/handoff-2026.md'),
    '★★ 欠账按**会话工作区根**解析（与 git 的 cwd 无关）');
});

test('★★ t2 反证：绝对路径照旧记账（它自己就是绝对路径，不需要根）', () => {
  const abs = path.join(os.tmpdir(), 'dsh-goal-abs', 'docs', 'handoff.md');
  const out = checkTempDoc({ writePaths: [abs], root: '' });
  assert.equal(out.length, 1, '★★ 绝对路径不许被「取不到根」连累');
  assert.equal(out[0].evidence, path.normalize(abs));
});

test('★★ t2：取不到根时 isTempDocPath 仍按路径本身判特征（面板口径不许变）', () => {
  assert.equal(isTempDocPath('docs/handoff-2026.md'), true, '★ 相对路径按自身特征判');
  assert.equal(isTempDocPath('docs/plugin-market-listing.md'), false, '★ 正式文档仍不算');
  assert.equal(isTempDocPath('README.md'), false);
  assert.equal(isTempDocPath('src/handoff.ts'), false);
});

test('★★ t2 接线：index.js 的 turn-stopping 把「会话工作区根」作为 debtRoot 传进去', () => {
  const source = sourceOf('index.js');
  assert.ok(
    /debtRoot:\s*sessionWorkspaceRootOf\(payload\)/.test(source),
    '★★ 自动欠账必须用会话工作区根当解析基准（不许再共用 git 的 cwd）',
  );
  const start = source.indexOf('const sessionWorkspaceRootOf = (exec) =>');
  assert.ok(start >= 0, '★ 必须有独立的会话工作区根解析器');
  const body = source.slice(start, start + 2500);
  assert.ok(body.includes('sessionWorkspaceOf(exec, {'),
    '★★ 必须复用现成的 sessionWorkspaceOf（不新写解析器）');
  assert.ok(/isDegradedRoot\(text\)/.test(body),
    '★★ 退化根（DSH profile 目录）必须被拒 —— 它不是会话工作区');
});
