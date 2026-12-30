/**
 * 「欠账清单」的用例：两个新工具、四类欠账、证据必填、状态流转与撤销、
 * goal_complete 的欠账硬闸、五个客观自动检查项、临时文件的**本会话归属**、
 * 归档硬拦（workspace/session-activity）、开工前注入、以及面板那一块的渲染口径。
 *
 * ⚠ 本文件**不写命名辅助函数**（图谱闸按「新增函数」授权，测试里的辅助函数
 *   也会被算成未授权的 fn_added）——一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { apply } from '../src/index.js';
import { MILESTONE_CLOSURE_REMINDER_TEXT } from '../src/milestone-reminder.js';
import { buildGoalToolDefinitions, createDebtService, NOTE_ACTIONS } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
// ★★★ v5（0.5.0）/ P3-1：欠账的写入口已随老工具下线 ⇒ 老欠账用夹具直接写账本。
import { seedLegacyDebt, settleLegacyDebt } from './_legacy-debt.mjs';
import {
  AUTO_CHECK_IDS,
  DEBT_AGE_ERROR_MS,
  DEBT_AGE_WARN_MS,
  DEBT_KINDS,
  DEBT_SETTLE_ACTIONS,
  DEBT_STATES,
  buildAnchor,
  buildBlockNotices,
  buildDebtBriefing,
  checkGitDirty,
  checkGitUnpushed,
  checkTempLeftover,
  checkToolFailed,
  checkVersionBumped,
  classifyErrorClass,
  debtSeverity,
  extractTargetHints,
  hardFilterAnchor,
  isAnomalyDebt,
  isDebtKind,
  looksTemporaryPath,
  makeDebtId,
  newAutoDebts,
  normalizeDebtInput,
  openDebts,
  rankAnchorMatches,
  reduceDebts,
  runDebtAutoChecks,
  writePathOf,
} from '../src/debts.js';
import { buildDebtsPayload, buildStatePayload, parseDebtRequestBody } from '../src/state-route.js';
import { DEBT_KINDS as CLIENT_DEBT_KINDS, createDebtCardSection, createGoalPanel, formatDebtRows } from '../src/client.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/debts.test.mjs' });

/** 进程退出时兜底清理的一次性 fixture（t37：防止被 kill 的用例把目录留在 cwd）。 */
const exitCleanup = [];
process.once('exit', () => {
    for (const run of exitCleanup) {
        try { run(); } catch { /* 清理失败不影响退出码 */ }
    }
});

const EXEC = { agent: { session: { id: 's1' } } };

// ── 1. 数据模型 ─────────────────────────────────────────────────────────────

/**
 * ★★ t44：把「自动检查」看到的**工作区根**切到一个一次性空目录里。
 *
 * 前因（真实事故）：这几条用例走的自动检查会跑 `git status` / `git log --branches --not --remotes`
 *   / `git tag --list`，读的是 **process.cwd()** —— 也就是这个仓库本人。于是「仓库脏不脏、
 *   有没有未推提交、版本改了没打 tag」会让**额外冒出 1~3 条 promise 欠账**，
 *   把「必须恰好 1 条」变成「实际 3~4 条」，看起来像临时文件检测失灵，其实完全无关。
 *   （同一现象也能由 `%TEMP%` 里历史残留的 `dsh-goal-contract-*` 目录触发。）
 *
 * 口径：结论只该依赖用例自己造的数据 → 把 cwd 换成一个**不是 git 仓库**的空目录，
 *   自动检查自然什么也发现不了。**断言一个字都不改**（仍是「恰好 1 条」）。
 *
 * @returns {() => void} 还原函数（必须放进 finally，否则后续用例会跑在错的 cwd 上）。
 */
const isolateWorkspace = () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-ws-'));
  const previous = process.cwd();
  const previousPwd = process.env.PWD;
  process.chdir(workspace);
  // ★★ 只换 process.cwd() **不够**（2026-11-28：修「只有 Linux CI 红」的那 4 条）：
  //   插件判「会话工作区根」的探测顺序是 `exec.cwd → … → env.PWD → process.cwd()`
  //   （src/rules.js `detectWorkspaceRoot`），而 `process.chdir()` **不会**改 `env.PWD`。
  //   ⇒ Linux 上 env.PWD 仍指向**仓库根** → 该根被判成「可信」→ 回合结束时 git 三项
  //     （git-dirty / git-unpushed / version-bumped）对着**真仓库**跑 →
  //     多出 3 条与本用例无关的欠账（「必须恰好 1 条」变成「实际 4 条」）。
  //   Windows 上 env.PWD 是 MSYS 风格的 `/c/...`，Windows 眼里那个路径不存在 →
  //     git 命令根本起不来 → 碰巧不红 —— 这就是「本地全绿、Linux CI 全红」的全部原因。
  //   口径：隔离工作区 = cwd **和** env.PWD 一起换（env.PWD 跟着 cwd 走）。
  process.env.PWD = workspace;
  return () => {
    try { process.chdir(previous); } catch { /* 目录被删也要还原回去 */ }
    if (previousPwd === undefined) delete process.env.PWD;
    else process.env.PWD = previousPwd;
    try { fs.rmSync(workspace, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
  };
};

test('欠账：四类类型 + 三个状态都在白名单里，别的值一律不认', () => {
  assert.deepEqual([...DEBT_KINDS], ['promise', 'owed', 'loose-end', 'temp-file']);
  assert.deepEqual([...DEBT_STATES], ['open', 'doing', 'done']);
  assert.deepEqual([...DEBT_SETTLE_ACTIONS], ['done', 'doing', 'reopen', 'waive']);
  assert.equal(isDebtKind('promise'), true);
  assert.equal(isDebtKind('promise2'), false);
  assert.equal(isDebtKind(''), false);
  assert.deepEqual([...CLIENT_DEBT_KINDS], [...DEBT_KINDS], '客户端那份副本必须与服务端一致');
});

test('欠账：证据必填 —— 空证据 / 缺证据 / 空白证据都记不下来', () => {
  assert.throws(() => normalizeDebtInput({ type: 'promise', content: '写 README' }), /证据必填/);
  assert.throws(() => normalizeDebtInput({ type: 'promise', content: '写 README', evidence: '' }), /证据必填/);
  assert.throws(() => normalizeDebtInput({ type: 'promise', content: '写 README', evidence: '   ' }), /证据必填/);
  const ok = normalizeDebtInput({ type: 'promise', content: '写 README', evidence: 'docs/README.md' });
  assert.equal(ok.type, 'promise');
  assert.equal(ok.evidence, 'docs/README.md');
  assert.throws(() => normalizeDebtInput({ type: 'nope', content: 'x', evidence: 'y' }), /类型必须是/);
  assert.throws(() => normalizeDebtInput({ type: 'promise', content: '  ', evidence: 'y' }), /内容不能为空/);
});

test('欠账：归约 —— owe 建、settle 改状态，历史条目一个字不改', () => {
  const entries = [
    { kind: 'owe', at: 1000, debt: { id: 'd1', type: 'promise', content: 'A', evidence: 'a.md', status: 'open' } },
    { kind: 'owe', at: 2000, debt: { id: 'd2', type: 'owed', content: 'B', evidence: 'b.md', status: 'open' } },
    { kind: 'settle', at: 3000, debt: { id: 'd1', action: 'done' } },
  ];
  const debts = reduceDebts(entries);
  assert.equal(debts.length, 2);
  assert.equal(debts[0].status, 'done');
  assert.equal(debts[0].settledAt, 3000);
  assert.equal(debts[1].status, 'open');
  assert.equal(openDebts(debts).length, 1);
  // 非法载荷（没有 id / 类型不在白名单）→ 整条丢掉，不许造出假欠账。
  assert.equal(reduceDebts([{ kind: 'owe', at: 1, debt: { type: 'promise' } }]).length, 0);
  assert.equal(reduceDebts([{ kind: 'owe', at: 1, debt: { id: 'x', type: 'nope' } }]).length, 0);
  assert.equal(reduceDebts([{ kind: 'declare', at: 1 }]).length, 0);
});

test('欠账：欠多久 → 严重度（>24h 标黄 / >72h 标红）', () => {
  const now = 100 * 60 * 60 * 1000;
  const at = now - 10 * 60 * 60 * 1000;
  assert.equal(debtSeverity({ at }, now), 'normal');
  assert.equal(debtSeverity({ at: now - DEBT_AGE_WARN_MS - 1 }, now), 'warn');
  assert.equal(debtSeverity({ at: now - DEBT_AGE_ERROR_MS - 1 }, now), 'error');
  assert.equal(debtSeverity({ at: now }, now), 'normal');
});

test('欠账：开工简报 —— 有未清欠账才有文字，没有就是空串', () => {
  assert.equal(buildDebtBriefing([]), '');
  const text = buildDebtBriefing([
    { id: 'd1', type: 'promise', content: '补 README', evidence: 'docs/README.md', status: 'open', at: Date.now() },
    { id: 'd2', type: 'temp-file', content: '删临时文件', evidence: '/tmp/x.tmp', status: 'done', at: Date.now() },
  ]);
  assert.match(text, /补 README/);
  assert.match(text, /docs\/README\.md/);
  assert.doesNotMatch(text, /删临时文件/, '已清的不该出现在简报里');
});

// ── 2. 两个新工具 ───────────────────────────────────────────────────────────

test('★ v5 / P3-1：欠账的**写入口已下线**（归位到 note.add）—— 老欠账仍**读得到**（只读兼容）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const note = buildGoalToolDefinitions({ ledger }).find((d) => d.name === 'goal_note');
  // ★ 老 goal_todo(action:"owe") 随 8 个老工具定义一起下线 ⇒ 模型侧再也写不了欠账。
  //   老欠账**只读兼容**：账本里已有的那些，goal_note(action:"list") 照样读得到。
  const refused = await note.execute({ action: 'add',
    type: 'promise',
    content: '欠一条 promise',
    evidence: 'evidence/promise.md',
  }, EXEC);
  assert.equal(refused.ok, false, '★ note.add 不认 type（不分类型）');
  assert.match(refused.message, /没有 type 参数/);

  // 老欠账（直接写账本造的）⇒ goal_note(action:"list") 的欠账投影里读得到。
  for (const type of DEBT_KINDS) {
    await seedLegacyDebt(ledger, 's1', { type, content: `欠一条 ${type}` });
  }
  const listed = await note.execute({ action: 'list' }, EXEC);
  assert.equal(listed.ok, true);
  assert.equal(listed.count, DEBT_KINDS.length, '★ 老欠账一条都不许丢');
  assert.equal(openDebts(listed.debts ?? []).length, DEBT_KINDS.length);
});

test('★ v5 / P3-1：note.add 没有线索 → 拒绝，且不写账本', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const note = buildGoalToolDefinitions({ ledger }).find((d) => d.name === 'goal_note');
  const result = await note.execute({ action: 'add', text: '写 README' }, EXEC);
  assert.equal(result.ok, false);
  assert.match(result.message, /线索/);
  assert.equal((await ledger.debts('s1')).length, 0, '拒绝了就一条都不许写');
});

test('★ v5 / P3-1：note.add 未知键一律拒收（白名单校验）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const note = buildGoalToolDefinitions({ ledger }).find((d) => d.name === 'goal_note');
  const result = await note.execute({ action: 'add',
    text: '写 README', cue: { keywords: ['README'] }, extra: '偷偷塞进来的',
  }, EXEC);
  assert.equal(result.ok, false);
  assert.match(result.message, /不接受这些字段/);
  assert.equal((await ledger.debts('s1')).length, 0);
});

test('★ v5 / P3-1：note{settle} 的 status 只有 done / dropped —— 销掉后未结数归零', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const note = buildGoalToolDefinitions({ ledger }).find((d) => d.name === 'goal_note');
  const created = await note.execute({ action: 'add', text: 'A', cue: { keywords: ['A'] } }, EXEC);
  assert.equal(created.ok, true);
  assert.equal(created.noteStatus, 'open');

  const done = await note.execute({ action: 'settle', id: created.noteId, status: 'done', reason: '已经做完了' }, EXEC);
  assert.equal(done.ok, true);
  assert.equal(done.noteStatus, 'done');
  assert.equal(done.openCount, 0, '销掉之后未结数归零');

  // ★ 非法 status → 明确失败（并说清两个合法值）。
  const bad = await note.execute({ action: 'settle', id: created.noteId, status: 'whatever' }, EXEC);
  assert.equal(bad.ok, false);
  assert.match(bad.message, /done \/ dropped/);
});

test('★ v5 / P3-1：临时物类 note 的线索是路径 —— 模型侧**不许替用户删东西**', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const note = buildGoalToolDefinitions({
    ledger,
    // 路径还在（exists 恒为 true）。
    pathExists: () => true,
  }).find((d) => d.name === 'goal_note');
  const created = await note.execute({ action: 'add',
    text: '删掉临时文件', cue: { paths: ['/tmp/x.tmp'] },
  }, EXEC);
  assert.equal(created.ok, true, '★ 临时物也要能记（线索是路径）');
  assert.equal(created.noteStatus, 'open');

  // ★ note 的三个动作里**没有「删文件」** —— 删除永远要用户自己确认。
  assert.deepEqual([...NOTE_ACTIONS].sort(), ['add', 'list', 'settle'], '★ note 只有三个动作，没有删除');
  const listed = await note.execute({ action: 'list' }, EXEC);
  assert.equal(listed.ok, true);
  const found = (listed.notes ?? []).find((one) => one.id === created.noteId);
  assert.ok(found, '★ 这条临时物 note 要在清单里看得见');
  assert.deepEqual(found.cue?.paths, ['/tmp/x.tmp'], '★ 线索里的路径原样带出来（自动清账按它核对）');
});

// ── 3. goal_complete 的欠账硬闸 ─────────────────────────────────────────────

test('goal_complete：有未清欠账 → 拒绝，并逐条列出欠的是什么', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const declare = buildGoalToolDefinitions({ ledger }).find((d) => d.name === 'goal_lifecycle');
  const owe = buildGoalToolDefinitions({ ledger }).find((d) => d.name === 'goal_note');
  const complete = buildGoalToolDefinitions({ ledger }).find((d) => d.name === 'goal_lifecycle');
  await declare.execute({ action: 'declare', objective: '做完欠账功能' }, EXEC);
  // ★★★ v5（0.5.0）/ P3-1：欠账的**写入口已随老工具下线** ⇒ 老欠账用夹具直接写账本。
  await seedLegacyDebt(ledger, 's1', { type: 'promise', content: '补 README', evidence: 'docs/README.md' });
  await seedLegacyDebt(ledger, 's1', { type: 'owed', content: '给用户那版方案', evidence: 'plan.md' });

  const refused = await complete.execute({ action: 'complete', reason: '做完了应该收工了' }, EXEC);
  assert.equal(refused.ok, false);
  assert.match(refused.message, /还有 2 条欠账/);
  assert.match(refused.message, /补 README/);
  assert.match(refused.message, /docs\/README\.md/);
  assert.match(refused.message, /给用户那版方案/);
  assert.equal(refused.openCount, 2);
  assert.equal(refused.debts.length, 2);
  // 完成记录**没写进账本**。
  const state = await ledger.state('s1');
  assert.equal(state.state, 'active');
});

test('goal_complete：欠账清完 → 允许完成', async () => {
  const ledger = createLedger(memoryLedgerPort());
  // ★★★ t32（高-1）：complete 要用户确认（没通道只申请完成、先挂着）⇒ 给「先申请、点头后才完成」的通道。
  let __confirmN = 0;
  const __confirm = async () => {
    __confirmN += 1;
    return __confirmN === 1
      ? { confirmed: false, rejected: false, at: 0, quote: '', question: '' }
      : { confirmed: true, rejected: false, at: Date.now() + 60_000, quote: '确认收尾', question: '要不要现在收尾？' };
  };
  const declare = buildGoalToolDefinitions({ ledger, confirmCompletion: __confirm }).find((d) => d.name === 'goal_lifecycle');
  const owe = buildGoalToolDefinitions({ ledger }).find((d) => d.name === 'goal_note');
  const settle = buildGoalToolDefinitions({ ledger }).find((d) => d.name === 'goal_note');
  const complete = buildGoalToolDefinitions({ ledger, confirmCompletion: __confirm }).find((d) => d.name === 'goal_lifecycle');
  await declare.execute({ action: 'declare', objective: '做完欠账功能' }, EXEC);
  const created = await owe.execute({ action: 'add', type: 'promise', content: '补 README', evidence: 'docs/README.md' }, EXEC);
  await settle.execute({ action: 'settle', id: created.debtId, how: 'done' }, EXEC);
  await complete.execute({ action: 'complete', reason: '欠账都清了，可以收工' }, EXEC);   // 申请完成
  const done = await complete.execute({ action: 'complete', reason: '欠账都清了，可以收工' }, EXEC);   // 用户确认后
  assert.equal(done.ok, true);
  assert.equal(done.state, 'complete');
  assert.equal((await ledger.state('s1')).state, 'complete');
});

// ── 4. 五个客观自动检查项 ───────────────────────────────────────────────────

test('自动检查①：git 有未提交改动 → 候选欠账带可核对的命令', () => {
  const hit = checkGitDirty({
    cwd: '/repo',
    run: () => ({ ok: true, stdout: ' M src/a.js\n?? b.txt\n', stderr: '', code: 0 }),
  });
  assert.ok(hit);
  assert.equal(hit.check, 'git-dirty');
  assert.match(hit.content, /2 处未提交/);
  assert.match(hit.evidence, /git status --porcelain/);
  // 仓库干净 → 没有候选。
  assert.equal(checkGitDirty({ cwd: '/repo', run: () => ({ ok: true, stdout: '', stderr: '', code: 0 }) }), null);
});

test('自动检查②：已提交未 push → 候选欠账带可核对的命令', () => {
  const hit = checkGitUnpushed({
    cwd: '/repo',
    run: () => ({ ok: true, stdout: 'abc123 改了点东西\n', stderr: '', code: 0 }),
  });
  assert.ok(hit);
  assert.equal(hit.check, 'git-unpushed');
  assert.match(hit.content, /1 个提交还没 push/);
  assert.match(hit.evidence, /git log --branches --not --remotes --oneline/);
  assert.equal(checkGitUnpushed({ cwd: '/repo', run: () => ({ ok: true, stdout: '\n', stderr: '', code: 0 }) }), null);
});

test('自动检查③：版本变了但没发版记录（tag）→ 候选欠账带路径与命令', () => {
  const hit = checkVersionBumped({
    cwd: '/repo',
    readVersion: () => '0.2.0',
    run: () => ({ ok: true, stdout: 'v0.1.0\n', stderr: '', code: 0 }),
  });
  assert.ok(hit);
  assert.equal(hit.check, 'version-bumped');
  assert.match(hit.content, /0\.2\.0/);
  assert.match(hit.evidence, /package\.json/);
  assert.match(hit.evidence, /git tag --list/);
  // tag 已经追上版本 → 没有候选。
  assert.equal(checkVersionBumped({
    cwd: '/repo',
    readVersion: () => '0.1.0',
    run: () => ({ ok: true, stdout: 'v0.1.0\n', stderr: '', code: 0 }),
  }), null);
});

test('自动检查④：临时路径只认「本会话写过的」且仍然存在的那条', () => {
  const hits = checkTempLeftover({
    writePaths: ['/repo/.work/x.tmp', '/repo/src/a.js', '/repo/.work/gone.tmp'],
    exists: (target) => target !== '/repo/.work/gone.tmp',
  });
  assert.equal(hits.length, 1, '只有「本会话写过 + 还在 + 像临时物」的那条');
  assert.equal(hits[0].check, 'temp-leftover');
  assert.equal(hits[0].type, 'temp-file');
  assert.equal(hits[0].evidence, '/repo/.work/x.tmp');
  // 源码路径不算临时物。
  assert.equal(checkTempLeftover({ writePaths: ['/repo/src/a.js'], exists: () => true }).length, 0);
  // 不在本会话写过的路径**根本不进来**（绝不扫描目录）。
  assert.equal(checkTempLeftover({ writePaths: [], exists: () => true }).length, 0);
});

test('自动检查⑤：**一次工具失败不记欠账**；连续失败 ≥3 次才记「工具可能坏了」', () => {
  // ★ 新口径（2026-11-05 真机第三轮）：工具失败**不进账本**，只进轮次简报。
  assert.equal(checkToolFailed({ failures: [{ tool: 'pwsh', at: 1, message: 'exit 1' }] }).length, 0);
  const broken = checkToolFailed({
    failures: [
      { tool: 'pwsh', at: 1, message: 'exit 1' },
      { tool: 'pwsh', at: 2, message: 'exit 1' },
      { tool: 'pwsh', at: 3, message: 'exit 1' },
    ],
    sessionId: 's1',
  });
  assert.equal(broken.length, 1, '连续 3 次失败才记一条');
  assert.equal(broken[0].check, 'tool-failed-broken');
  assert.match(broken[0].content, /pwsh/);
  assert.match(broken[0].evidence, /tools\/result/);
  assert.equal(checkToolFailed({ failures: [] }).length, 0);
});

test('五个自动检查项：id 齐全 + 一次跑完五项，每项都给得出路径或命令', () => {
  assert.deepEqual([...AUTO_CHECK_IDS], [
    'git-dirty', 'git-unpushed', 'version-bumped', 'temp-leftover', 'tool-failed-broken',
  ]);
  const candidates = runDebtAutoChecks({
    cwd: '/repo',
    writePaths: ['/repo/.work/x.tmp'],
    // ★ 工具失败要**连续 3 次**才产出候选（一次失败只进轮次简报）。
    failures: [
      { tool: 'pwsh', at: 1, message: 'exit 1' },
      { tool: 'pwsh', at: 2, message: 'exit 1' },
      { tool: 'pwsh', at: 3, message: 'exit 1' },
    ],
    readVersion: () => '0.2.0',
    exists: () => true,
    run: (args) => {
      if (args[0] === 'status') return { ok: true, stdout: ' M a.js\n', stderr: '', code: 0 };
      if (args[0] === 'log') return { ok: true, stdout: 'abc 提交\n', stderr: '', code: 0 };
      return { ok: true, stdout: 'v0.1.0\n', stderr: '', code: 0 };
    },
  });
  const checks = candidates.map((item) => item.check).sort();
  assert.deepEqual(checks, [...AUTO_CHECK_IDS].sort());
  for (const item of candidates) {
    assert.ok(item.evidence.trim() !== '', '每项都要有可核对的路径或命令');
    assert.ok(item.content.trim() !== '');
  }
});

test('自动检查：同一候选不重复记（去重按 check + 证据）', () => {
  const existing = [{ id: 'd1', check: 'git-dirty', evidence: '/repo（git status --porcelain）', status: 'open' }];
  const fresh = newAutoDebts([
    { check: 'git-dirty', evidence: '/repo（git status --porcelain）' },
    { check: 'tool-failed', evidence: 'tools/result：pwsh' },
  ], existing);
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0].check, 'tool-failed');
});

// ── 5. 临时文件的本会话归属 ────────────────────────────────────────────────

test('临时文件归属：只取写文件类工具的路径，命令类一律不取', () => {
  assert.equal(writePathOf({ name: 'write', args: { file_path: '/repo/.work/a.tmp' } }), '/repo/.work/a.tmp');
  assert.equal(writePathOf({ name: 'edit', args: { file_path: '/repo/b.js' } }), '/repo/b.js');
  assert.equal(writePathOf({ name: 'pwsh', args: { command: 'rm /repo/.work/a.tmp' } }), '', '命令里出现的路径可能是读');
  assert.equal(writePathOf({ name: 'read', args: { path: '/repo/a.js' } }), '');
  assert.equal(writePathOf({}), '');
});

test('临时路径判定：系统临时目录 / 临时后缀 / 临时目录段，三条客观规则', () => {
  assert.equal(looksTemporaryPath('/tmp/x', { tmpDir: '/tmp' }), true);
  assert.equal(looksTemporaryPath('/repo/a.tmp'), true);
  assert.equal(looksTemporaryPath('/repo/a.bak'), true);
  assert.equal(looksTemporaryPath('/repo/.work/a.js'), true);
  assert.equal(looksTemporaryPath('/repo/src/a.js'), false);
  assert.equal(looksTemporaryPath(''), false);
});

// ── 6. 状态路由：欠账写回 + 返回 ────────────────────────────────────────────

test('欠账写回请求体：字段白名单 —— 多一个键就拒', () => {
  const ok = parseDebtRequestBody(JSON.stringify({
    sessionId: 's1', op: 'add', type: 'promise', content: 'A', evidence: 'a.md', dueHint: '周三',
  }));
  assert.equal(ok.ok, true);
  assert.equal(ok.value.type, 'promise');

  const extra = parseDebtRequestBody(JSON.stringify({
    sessionId: 's1', op: 'add', type: 'promise', content: 'A', evidence: 'a.md', evil: 1,
  }));
  assert.equal(extra.ok, false);
  assert.equal(extra.error, 'unexpected-fields');

  const noEvidence = parseDebtRequestBody(JSON.stringify({
    sessionId: 's1', op: 'add', type: 'promise', content: 'A', evidence: '',
  }));
  assert.equal(noEvidence.ok, false);
  assert.equal(noEvidence.error, 'evidence-required');

  const badType = parseDebtRequestBody(JSON.stringify({
    sessionId: 's1', op: 'add', type: 'nope', content: 'A', evidence: 'a.md',
  }));
  assert.equal(badType.ok, false);
  assert.equal(badType.error, 'invalid-type');

  const badOp = parseDebtRequestBody(JSON.stringify({ sessionId: 's1', op: 'delete' }));
  assert.equal(badOp.ok, false);
  assert.equal(badOp.error, 'invalid-op');

  const badSettle = parseDebtRequestBody(JSON.stringify({ sessionId: 's1', op: 'settle', id: 'd1', how: 'nope' }));
  assert.equal(badSettle.ok, false);
  assert.equal(badSettle.error, 'invalid-how');

  assert.equal(parseDebtRequestBody('').ok, false);
  assert.equal(parseDebtRequestBody('not json').ok, false);
});

test('欠账写回请求体：settle 只收 id + how 两个字段', () => {
  const ok = parseDebtRequestBody(JSON.stringify({ sessionId: 's1', op: 'settle', id: 'd1', how: 'done' }));
  assert.equal(ok.ok, true);
  assert.equal(ok.value.id, 'd1');
  const extra = parseDebtRequestBody(JSON.stringify({
    sessionId: 's1', op: 'settle', id: 'd1', how: 'done', note: 'x',
  }));
  assert.equal(extra.ok, false);
  assert.equal(extra.error, 'unexpected-fields');
});

test('欠账返回体：逐项严查 + 带上欠了多久与严重度', () => {
  const now = Date.now();
  const payload = buildDebtsPayload([
    { id: 'd1', type: 'promise', content: 'A', evidence: 'a.md', status: 'open', at: now - DEBT_AGE_WARN_MS - 1 },
    { id: 'd2', type: 'temp-file', content: 'B', evidence: '/tmp/x', status: 'done', at: now },
    { id: 'd3', type: 'nope', content: 'C', evidence: 'c', status: 'open', at: now },
  ], now);
  assert.equal(payload.length, 2, '非法类型的那条直接跳过（已清的那条仍在，由面板决定显示哪些）');
  assert.equal(payload[0].id, 'd1');
  assert.equal(payload[0].severity, 'warn');
  assert.equal(typeof payload[0].ageText, 'string');
  assert.equal(payload[1].status, 'done');
});

// ── 7. 面板那一块 ───────────────────────────────────────────────────────────

test('面板：欠账行 —— 已清的不显示，超 24h 标黄、超 72h 标红', () => {
  const now = Date.now();
  const rows = formatDebtRows([
    { id: 'd1', type: 'promise', content: 'A', evidence: 'a.md', status: 'open', at: now - DEBT_AGE_WARN_MS - 1 },
    { id: 'd2', type: 'owed', content: 'B', evidence: 'b.md', status: 'done', at: now },
    { id: 'd3', type: 'loose-end', content: 'C', evidence: 'c.md', status: 'open', at: now - DEBT_AGE_ERROR_MS - 1 },
  ], now);
  assert.equal(rows.length, 2, '已清的那条不显示');
  assert.equal(rows[0].severity, 'warn');
  assert.equal(rows[1].severity, 'error');
  assert.equal(rows[0].typeLabel, '承诺');
  assert.equal(rows[1].typeLabel, '尾巴');
  assert.equal(rows[0].evidence, 'a.md');
  assert.equal(typeof rows[0].ageText, 'string');
  assert.equal(typeof rows[0].timeText, 'string');
  assert.deepEqual(formatDebtRows('oops'), []);
  assert.deepEqual(formatDebtRows([null]), []);
});

test('面板：欠账 id 是可复算的（确定性）', () => {
  assert.equal(makeDebtId(1, 1000), makeDebtId(1, 1000));
  assert.notEqual(makeDebtId(1, 1000), makeDebtId(2, 1000));
});

// ── 8. 宿主三个信号的接线（归档硬拦 / 开工前注入 / turn 结束只记不拦） ────────

test('面板：第四块「欠账清单」卡片 —— 类型 · 内容 · 何时欠的 · 已欠多久 · 证据 + 勾选框 + 新增表单', () => {
    let calls = 0;
    const React = {
        createElement: (type, props, ...children) => ({ type, props, children }),
        // 第 1 次 useState 拿预设的 state（面板的状态），之后的拿各自的初值。
        useState: (initial) => {
            calls += 1;
            return [calls === 1
                ? {
                    debts: [{
                        id: 'd1',
                        type: 'promise',
                        content: '补 README',
                        evidence: 'docs/README.md',
                        status: 'open',
                        at: Date.now() - 1000,
                    }],
                }
                : initial, () => {}];
        },
        useEffect: () => {},
    };
    const page = createGoalPanel(React)({ sessionId: 's1' });
    // 找「欠账清单」那块（它是独立组件，props 里带着 debts）。
    const stack = [page];
    let section = null;
    while (stack.length > 0 && section === null) {
        const node = stack.shift();
        if (!node || typeof node !== 'object') continue;
        if (node.props && Array.isArray(node.props.debts)) {
            section = node;
            break;
        }
        for (const child of (Array.isArray(node.children) ? node.children : [])) stack.push(child);
    }
    // ★★ 2026-11-24：面板上**不再有欠账卡** —— 用户口径「最后只留那个台账」。
    // ★★ 2026-11-24：那些「卡里长什么样」的断言**跟着卡一起从面板上撤走了** ——
    //   卡本身还在（createDebtCardSection 仍导出，本文件后面有用例直接钉它），
    //   只是**面板上不再渲染它**（用户口径：「最后只留那个台账」）。
    assert.equal(section, null, '★ 面板上不再有欠账卡（旧界面内容已撤）');
});

test('归档硬拦：该会话有未清欠账 → session-activity 返回非空（归档被拒），并写一条 archive-blocked 记录', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-archive-'));
  try {
    const handlers = new Map();
    const ctx = {
      logger: { info() {}, warn() {}, debug() {}, error() {} },
      provide: () => {},
      inject: (_deps, cb) => cb({
        tools: { register: () => () => {}, guard: () => () => {} },
        effect: () => {},
      }),
      on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    const service = apply(ctx, { stateDir: dir });
    await service.debts.add({
      sessionId: 's1', type: 'promise', content: '补 README', evidence: 'docs/README.md',
    });

    const activity = await handlers.get('workspace/session-activity')(
      { sessionId: 's1' },
      async () => [],
    );
    assert.equal(activity.length, 1, '返回非空数组 = 直接拒绝归档');
    assert.equal(activity[0].kind, 'goal-guard-debts');
    assert.equal(activity[0].items.length, 1);
    assert.equal(activity[0].items[0].id !== '', true);
    assert.match(activity[0].items[0].label, /补 README/);

    // ★ 账本里那条 archive-blocked 记录（时间 / 条数 / 会话都要在里面）。
    const entries = await service.ledger.history('s1');
    const blocked = entries.filter((entry) => entry.kind === 'archive-blocked');
    assert.equal(blocked.length, 1, '归档被拦要留一条记录');
    assert.ok(Number(blocked[0].at) > 0, '记录要有时间');
    assert.match(blocked[0].reason, /归档被拦/);
    assert.match(blocked[0].reason, /1 条/);
    assert.match(blocked[0].debt.evidence, /s1/, '记录里要带上会话');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('归档硬拦：这个会话没有欠账 → 返回下游的结果（不添乱）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-archive2-'));
  try {
    const handlers = new Map();
    const ctx = {
      logger: { info() {}, warn() {}, debug() {}, error() {} },
      provide: () => {},
      inject: (_deps, cb) => cb({
        tools: { register: () => () => {}, guard: () => () => {} },
        effect: () => {},
      }),
      on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    apply(ctx, { stateDir: dir });
    const downstream = [{ kind: 'other-plugin', items: [] }];
    const activity = await handlers.get('workspace/session-activity')(
      { sessionId: 's1' },
      async () => downstream,
    );
    assert.equal(activity, downstream, '没有欠账 → 原样放行');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('开工前注入（v4）：会话第一轮 pre-step 不再注入欠账/会话开始状态行（旧通道已全部退场）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-brief-'));
  try {
    const handlers = new Map();
    const ctx = {
      logger: { info() {}, warn() {}, debug() {}, error() {} },
      provide: () => {},
      inject: (_deps, cb) => cb({
        tools: { register: () => () => {}, guard: () => () => {} },
        effect: () => {},
      }),
      on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    const service = apply(ctx, { stateDir: dir });
    await service.debts.add({
      sessionId: 's1', type: 'promise', content: '补 README', evidence: 'docs/README.md',
    });
    // ★ 2026-11-26 用户决策：欠账提醒**只在「目标全部里程碑完成」那一刻**汇总一次
    //   （以前是「有未清欠账就每 3 轮贴一次」）→ 这里立一个全部做完的契约。
    await service.ledger.append({
      kind: 'declare', goalId: 's1', revision: 1, at: Date.now(), reason: '立契约',
      to: {
        objective: '把欠账提醒改成只在目标做完时汇总',
        allow: [], deny: [],
        acceptance: [{ title: '第 1 条验收', milestones: [{ id: 'm1', title: '触发点改成全部完成时', done: true }] }],
      },
    });

    const decision = { messages: [{ role: 'user', content: [{ type: 'text', text: '开工' }] }] };
    const first = await handlers.get('agent/pre-step')(
      { agent: { session: { id: 's1' } } },
      async () => decision,
    );
    // ★★ v4：欠账汇总不再每轮注入；旧「会话开始状态行」通道也已删除。2026-12-29 起该契约全部条目已勾选，
    //   按新口径唯一允许的系统注入是【目标收尾确认提醒】（全部勾选但目标尚未标记完成）。
    const firstSystem = first.messages.filter((m) => m?.source?.kind === 'system')
      .map((m) => (Array.isArray(m?.content) ? m.content.map((part) => String(part?.text ?? '')).join('') : String(m?.content ?? '')));
    assert.equal(first.messages.length, 2, '第一轮只有原始用户消息 + 目标收尾确认提醒，不再有状态行/欠账简报');
    assert.deepEqual(firstSystem, [MILESTONE_CLOSURE_REMINDER_TEXT], '★ 唯一系统注入是目标收尾确认提醒（逐字）');
    const firstJson = JSON.stringify(first.messages);
    assert.ok(!/补 README/.test(firstJson), '★★ 欠账不许贴进上下文（并入收尾清单）');
    assert.ok(!/目标：/.test(firstJson), '★★ 旧会话开始状态行注入已退场');

    // 同一会话第二次开工 → 同样无注入。
    const second = await handlers.get('agent/pre-step')(
      { agent: { session: { id: 's1' } } },
      async () => decision,
    );
    assert.equal(second.messages.length, 1, '第二轮也无状态行/简报注入');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('turn 结束（只记不拦）：本会话写过的临时文件还在 → 系统临时目录不再落 note/欠账；工作区路径仍落一条未完结事项', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-turn-'));
  // ★ 系统临时目录（os.tmpdir()）下的验证脚本不是待办；工作区类比路径（本次运行根下、**不在 os-tmp 里**的一次性目录）的临时物仍落 note。
  //   不再写真实用户主目录：这个目录与 os-temp 同级，随整根回收，断言失败也不会留在 ~ 下。
  const workDir = fs.mkdtempSync(path.join(__dshSandbox.root, 'workspace-'));
  const tmpInSystemTemp = path.join(dir, 'scratch.tmp');
  const tmpInWorkspace = path.join(workDir, 'scratch.tmp');
  const restoreWorkspace = isolateWorkspace();
  try {
    fs.writeFileSync(tmpInSystemTemp, 'x', 'utf8');
    fs.writeFileSync(tmpInWorkspace, 'x', 'utf8');
    const handlers = new Map();
    const ctx = {
      logger: { info() {}, warn() {}, debug() {}, error() {} },
      provide: () => {},
      inject: (_deps, cb) => cb({
        tools: { register: () => () => {}, guard: () => () => {} },
        effect: () => {},
      }),
      on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    const service = apply(ctx, { stateDir: dir });

    // ① 模拟写一个系统临时目录下的文件（本会话写过的路径）。
    await handlers.get('tools/pre-execute')(
      { name: 'write', args: { file_path: tmpInSystemTemp }, agent: { session: { id: 's1' } } },
      async () => undefined,
    );
    // ② turn 结束 → 跑自动检查（**不拦**）。
    const result = await handlers.get('agent/turn-stopping')({ agent: { session: { id: 's1' } } });
    assert.equal(result, undefined, 'turn 结束只记不拦（不返回拒绝）');

    // ★ 新口径：系统临时目录里的临时物不再落 note / 欠账（它不是待办）。
    let debts = await service.ledger.debts('s1');
    assert.equal(debts.length, 0, '★★ 临时物不许再落欠账（同一句不许两遍）');
    let notes = await service.notes.list('s1');
    assert.equal(notes.length, 0, '★ 系统临时目录里的文件不记未完结事项');
    const historyAfterTmp = await service.ledger.history('s1');
    assert.equal(historyAfterTmp.some((entry) => entry.kind === 'note' && entry.note?.source === 'temp-artifact'), false, '★ 账本里没有 temp-artifact note 事件');

    // ③ 对照：工作区（不在 os.tmpdir() 下）的临时物仍落成一条未完结事项（不再新建欠账）。
    await handlers.get('tools/pre-execute')(
      { name: 'write', args: { file_path: tmpInWorkspace }, agent: { session: { id: 's1' } } },
      async () => undefined,
    );
    await handlers.get('agent/turn-stopping')({ agent: { session: { id: 's1' } } });
    debts = await service.ledger.debts('s1');
    assert.equal(debts.length, 0, '★★ 工作区临时物也只落 note，不落欠账');
    notes = await service.notes.list('s1');
    assert.equal(notes.length, 1, '★ 工作区临时物仍落成一条未完结事项');
    assert.equal(notes[0].source, 'temp-artifact', '★ 来源仍是 temp-artifact');
    assert.deepEqual(notes[0].cue.paths, [tmpInWorkspace], '线索里就是那个工作区路径（可核对）');
    assert.equal(notes.some((one) => Array.isArray(one.cue?.paths) && one.cue.paths.includes(tmpInSystemTemp)), false, '★ 系统临时目录那条没有混进来');
  } finally {
    restoreWorkspace();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

// ── 9. 第二轮修复（F-A ~ F-F） ────────────────────────────────────────────

test('F-A 开工前注入（v4）：无债/记欠账后再跑 pre-step 都不注入欠账或状态行，账本不写 brief', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-faa-'));
  try {
    const handlers = new Map();
    const ctx = {
      logger: { info() {}, warn() {}, debug() {}, error() {} },
      provide: () => {},
      inject: (_deps, cb) => cb({
        tools: { register: () => () => {}, guard: () => () => {} },
        effect: () => {},
      }),
      on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    const service = apply(ctx, { stateDir: dir });
    // ★ 2026-11-26 用户决策：欠账提醒**只在「目标全部里程碑完成」那一刻**汇总一次
    //   （以前是「有未清欠账就每 3 轮贴一次」）→ 这里立一个全部做完的契约。
    await service.ledger.append({
      kind: 'declare', goalId: 's1', revision: 1, at: Date.now(), reason: '立契约',
      to: {
        objective: '把欠账提醒改成只在目标做完时汇总',
        allow: [], deny: [],
        acceptance: [{ title: '第 1 条验收', milestones: [{ id: 'm1', title: '触发点改成全部完成时', done: true }] }],
      },
    });
    const decision = { messages: [{ role: 'user', content: [{ type: 'text', text: '开工' }] }] };

    // ★ 2026-11-06：用户发话的轮次现在**必须**注入「契约对账」提醒（契约第⑦条），
    //   所以整条测试改用「assistant 结尾」的 messages 来表示「不是用户刚发话那一轮」。
    //   这条测试守的不变式是「**没有可提醒的事**就别注入」，不是「任何情况下都别注入」。
    const idleDecision = {
      messages: [{ role: 'assistant', content: [{ type: 'text', text: '（上一轮模型输出）' }] }],
    };

    // ① 第一步：**非用户轮次 + 没有欠账** → 不注入，也**不消耗额度**。
    const first = await handlers.get('agent/pre-step')(
      { agent: { session: { id: 's1' } } },
      async () => idleDecision,
    );
    // ★★ v4：旧会话开始状态行注入也已删除；该契约全部条目已勾选 → 第一轮唯一系统注入是目标收尾确认提醒（逐字）。
    const firstSystem = first.messages.filter((m) => m?.source?.kind === 'system')
      .map((m) => (Array.isArray(m?.content) ? m.content.map((part) => String(part?.text ?? '')).join('') : String(m?.content ?? '')));
    assert.equal(first.messages.length, 2, '★ 第一轮无状态行、无欠账简报，只有目标收尾确认提醒');
    assert.deepEqual(firstSystem, [MILESTONE_CLOSURE_REMINDER_TEXT], '★ 唯一系统注入是目标收尾确认提醒（逐字）');
    assert.ok(!/目标：/.test(JSON.stringify(first.messages)), '★ 旧会话开始状态行不再出现');

    // ② 中途**真实 add** 记一条欠账（走 createDebtService.add → 账本）。
    await service.debts.add({
      sessionId: 's1', type: 'promise', content: '补 README', evidence: 'docs/README.md',
    });

    // ③ 再跑一次 pre-step → **必须**注入（额度没被白白吃掉）。
    const second = await handlers.get('agent/pre-step')(
      { agent: { session: { id: 's1' } } },
      async () => idleDecision,
    );
    // ★★ v5（P3-3）：欠账汇总**不再每轮注入**（§5.1 #15 ⇒ 并入收尾清单，一次）。
    //   ⇒ 中途新增的欠账**不会**出现在这一轮的上下文里。
    assert.equal(second.messages.length, 1, '★ 欠账不许再每轮进上下文（并入收尾清单）');
    assert.ok(!/补 README/.test(JSON.stringify(second.messages)), '★★ 欠账原文不许出现在上下文里');

    // ④ ★★ v5（P3-3）：「开工前简报」这条注入通道**已删除**（§5.1 #16）⇒ 账本里不再留 brief。
    const entries = await service.ledger.history('s1');
    const briefs = entries.filter((entry) => entry.kind === 'brief');
    assert.equal(briefs.length, 0, '★ 不再往账本里写 brief（那条通道删了）');

    // ⑤ 指纹没变 → 不重复注入。
    const third = await handlers.get('agent/pre-step')(
      { agent: { session: { id: 's1' } } },
      async () => idleDecision,
    );
    assert.equal(third.messages.length, 1, '欠账没变就不重复注入');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F-B 豁免：how=waive + why → 不再阻塞完成，留痕（谁/什么时候/为什么），且能 reopen 撤销', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const debts = createDebtService({ ledger, now: () => 1700000000000, pathExists: () => true });
  const added = await debts.add({
    sessionId: 's1', type: 'temp-file', content: '留着的临时文件', evidence: '/repo/.work/a.tmp',
  });
  assert.equal(added.ok, true);

  // ★ 临时文件**还在** → 普通清账（done）被拒（核对口径不变）。
  const refused = await debts.settle({ sessionId: 's1', id: added.debtId, action: 'done' });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /临时文件还在/);

  // ★ 豁免：**不用删文件**也能过（不是死路），但必须写清理由。
  const noWhy = await debts.settle({ sessionId: 's1', id: added.debtId, action: 'waive', why: '' });
  assert.equal(noWhy.ok, false, '没有理由的豁免要拒收');
  assert.match(noWhy.error, /写清为什么/);

  const waived = await debts.settle({
    sessionId: 's1', id: added.debtId, action: 'waive', why: '这个临时文件是我故意留着的',
  });
  assert.equal(waived.ok, true, '豁免要能过（文件还在也放过）');
  assert.equal(waived.status, 'done', '豁免后不再阻塞完成 / 归档');

  // ★ 留痕：谁 / 什么时候 / 为什么都在账本里。
  const entries = await ledger.history('s1');
  const settleEntry = entries.filter((entry) => entry.kind === 'settle').pop();
  assert.ok(settleEntry, '豁免要写一条 settle');
  assert.equal(settleEntry.debt.waiveReason, '这个临时文件是我故意留着的');
  assert.equal(settleEntry.debt.waivedBy, 'model');
  assert.ok(settleEntry.debt.waivedAt > 0, '豁免要带时间');
  assert.match(settleEntry.reason, /豁免/);

  // ★ 可撤销：reopen 把它重新打开（又变成未清欠账）。
  const reopened = await debts.settle({ sessionId: 's1', id: added.debtId, action: 'reopen' });
  assert.equal(reopened.ok, true);
  assert.equal(reopened.status, 'open', 'reopen 之后又欠着了');
  const after = await ledger.debts('s1');
  assert.equal(after.length, 1);
  assert.equal(after[0].status, 'open');
});

test('F-B2 临时路径判定：src/temp/x.ts 与 .cache/x.json **不是**临时文件（源码不许被误判）', () => {
  assert.equal(looksTemporaryPath('/repo/src/temp/x.ts'), false, 'src/temp 是源码目录');
  assert.equal(looksTemporaryPath('/repo/tests/temp/y.ts'), false, 'tests/temp 是源码目录');
  assert.equal(looksTemporaryPath('/repo/.cache/x.json'), false, '.cache 是产物目录');
  assert.equal(looksTemporaryPath('/repo/dist/x.js'), false);
  assert.equal(looksTemporaryPath('/repo/node_modules/.tmp/x'), false);
  // ★ 真正的临时物还是认得的。
  assert.equal(looksTemporaryPath('/repo/.work/a.tmp'), true, '临时后缀');
  assert.equal(looksTemporaryPath('/repo/tmp/scratch.json'), true, '专门的临时目录');
  assert.equal(looksTemporaryPath('/repo/src/a.tmp'), true, '临时后缀照样算');
});

test('F-B2 反例（真实链路）：本会话写过的 src/temp/x.ts 不进临时候选', async () => {
  // ★★ 这条用例的结论必须**只由「写过的路径」决定**，不能由「仓库被检出到哪」决定。
  //   病根（原写法）：fixture 造在 **cwd 下**，写入路径是绝对路径
  //   `<cwd>/.goal-guard-fixture-XXX/src/temp/x.ts`；而 `looksTemporaryPath` 的判定顺序里
  //   **②「落在系统临时目录里」先于 ③「源码目录不算临时物」** ——
  //   仓库一旦检出在系统临时目录底下（CI 常见形态：%TEMP%\xxx\repo），
  //   ② 先命中 ⇒ 源码文件被判成临时物 ⇒ 真链路里真记了一条「临时文件欠账」
  //   ⇒ 同一条断言，换个检出目录就红（实测：检出到 %TEMP% 下红，检出到工作区下绿）。
  //   修法：写入路径改用**相对路径** `src/temp/x.ts`（相对路径永远不在系统临时目录里），
  //   文件真真切切落在隔离工作区里（下面 assert exists 守住 —— 不是空转），
  //   于是结论只由这条路径本身决定：③「src 是源码目录」⇒ 不进临时候选。
  //   ★ 规则②「落在系统临时目录里」另有专门的单测兜底
  //     （`looksTemporaryPath(path.join(tmp, 'build', 'out.json'), { tmpDir: tmp })` → true）。
  //   ★ 附带好处：仓库 / 工作区**不再被写脏**（原来会在 cwd 下留 `.goal-guard-fixture-*`）。
  const restoreWorkspace = isolateWorkspace();
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-ledger-'));
  exitCleanup.push(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  try {
    const src = path.join('src', 'temp');
    fs.mkdirSync(src, { recursive: true });
    const file = path.join(src, 'x.ts');
    fs.writeFileSync(file, 'x', 'utf8');
    assert.ok(fs.existsSync(file), 'fixture 必须真的落在磁盘上（否则「0 条」是空转）');
    const handlers = new Map();
    const ctx = {
      logger: { info() {}, warn() {}, debug() {}, error() {} },
      provide: () => {},
      inject: (_deps, cb) => cb({
        tools: { register: () => () => {}, guard: () => () => {} },
        effect: () => {},
      }),
      on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    const service = apply(ctx, { stateDir });
    await handlers.get('tools/pre-execute')(
      { name: 'write', args: { file_path: file }, agent: { session: { id: 's1' } } },
      async () => undefined,
    );
    await handlers.get('agent/turn-stopping')({ agent: { session: { id: 's1' } } });
    const debts = await service.ledger.debts('s1');
    assert.equal(debts.length, 0, '源码文件不该被当成「临时文件欠账」');
  } finally {
    restoreWorkspace();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('连跑两次 turn-stopping：欠账数量不增长（真实链路，去重不许失效；工作区临时物对照）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-twice-'));
  // ★ 新口径下只有工作区（不在 os.tmpdir() 下）的临时物才会落 note；去重用例改用本次运行根下、os-temp 同级的一次性目录当工作区。
  const workDir = fs.mkdtempSync(path.join(__dshSandbox.root, 'workspace-'));
  const tmp = path.join(workDir, 'scratch.tmp');
  const restoreWorkspace = isolateWorkspace();
  try {
    fs.writeFileSync(tmp, 'x', 'utf8');
    const handlers = new Map();
    const ctx = {
      logger: { info() {}, warn() {}, debug() {}, error() {} },
      provide: () => {},
      inject: (_deps, cb) => cb({
        tools: { register: () => () => {}, guard: () => () => {} },
        effect: () => {},
      }),
      on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    const service = apply(ctx, { stateDir: dir });
    await handlers.get('tools/pre-execute')(
      { name: 'write', args: { file_path: tmp }, agent: { session: { id: 's1' } } },
      async () => undefined,
    );
    await handlers.get('agent/turn-stopping')({ agent: { session: { id: 's1' } } });
    // ★★ v5（P3-3 / O2）：临时物落成**note** ⇒ 去重口径也看 note（同指纹 24h 内不重复记）。
    const afterFirst = await service.notes.list('s1');
    assert.equal(afterFirst.length, 1, '第一轮记一条');
    await handlers.get('agent/turn-stopping')({ agent: { session: { id: 's1' } } });
    const afterSecond = await service.notes.list('s1');
    assert.equal(afterSecond.length, 1, `第二轮不许再记一条（实际 ${afterSecond.length} 条）`);
    assert.deepEqual(afterSecond[0].cue.paths, [tmp], '线索里要留着那个路径（可核对）');
  } finally {
    restoreWorkspace();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('F-E 标完成被拒：账本里留一条 complete-blocked（面板上查得到）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-cb-'));
  try {
    const handlers = new Map();
    const ctx = {
      logger: { info() {}, warn() {}, debug() {}, error() {} },
      provide: () => {},
      inject: (_deps, cb) => cb({
        tools: { register: () => () => {}, guard: () => () => {} },
        effect: () => {},
      }),
      on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    const service = apply(ctx, { stateDir: dir });
    const definitions = buildGoalToolDefinitions({ ledger: service.ledger });
    // ★ 先声明契约（没有契约时 goal_complete 早早就拒了，压根到不了欠账闸）。
    const declare = definitions.find((tool) => tool.name === 'goal_lifecycle');
    await declare.execute({ action: 'declare', objective: '把欠账清单做完', allow: ['**'], deny: [], acceptance: ['欠账能看清'] },
      { agent: { session: { id: 's1' } } },
    );
    await service.debts.add({
      sessionId: 's1', type: 'promise', content: '补 README', evidence: 'docs/README.md',
    });
    const complete = definitions.find((tool) => tool.name === 'goal_lifecycle');
    const result = await complete.execute({ action: 'complete', reason: '做完了，标完成（这条理由只是测试用的）' },
      { agent: { session: { id: 's1' } } },
    );
    assert.equal(result.ok, false, '有欠账不许标完成');
    assert.match(result.message, /欠账/, '拒绝原因要写清是欠账挡着');

    const entries = await service.ledger.history('s1');
    const blocked = entries.filter((entry) => entry.kind === 'complete-blocked');
    assert.equal(blocked.length, 1, '被拒也要留一条记录（面板可查）');
    assert.match(blocked[0].reason, /标完成被拒/);
    assert.match(blocked[0].reason, /1 条欠账/);
    assert.equal(blocked[0].debt.count, 1);
    assert.equal(blocked[0].debt.items.length, 1, '要写清还欠哪几条');
    assert.match(blocked[0].debt.items[0].label, /补 README/);
    assert.ok(blocked[0].at > 0, '记录要有时间');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F-D 归档被拦：账本留一条 archive-blocked（带要清的那几条），面板能查到', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-ab-'));
  try {
    const handlers = new Map();
    const ctx = {
      logger: { info() {}, warn() {}, debug() {}, error() {} },
      provide: () => {},
      inject: (_deps, cb) => cb({
        tools: { register: () => () => {}, guard: () => () => {} },
        effect: () => {},
      }),
      on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    const service = apply(ctx, { stateDir: dir });
    await service.debts.add({
      sessionId: 's1', type: 'promise', content: '补 README', evidence: 'docs/README.md',
    });
    const activity = await handlers.get('workspace/session-activity')(
      { sessionId: 's1' },
      async () => [],
    );
    assert.equal(activity.length, 1, '有未清欠账 → 拒绝归档');

    const entries = await service.ledger.history('s1');
    const blocked = entries.filter((entry) => entry.kind === 'archive-blocked');
    assert.equal(blocked.length, 1);
    assert.equal(blocked[0].debt.count, 1);
    assert.equal(blocked[0].debt.items.length, 1, '要写清该清哪几条');
    assert.match(blocked[0].debt.items[0].label, /补 README/);

    // ★ 面板能查到：状态载荷里带 blocks（归档被拦 / 标完成被拒）。
    const payload = buildStatePayload({
      sessionId: 's1',
      entries,
      debts: await service.ledger.debts('s1'),
    });
    assert.equal(payload.blocks.length, 1);
    assert.equal(payload.blocks[0].kind, 'archive-blocked');
    assert.equal(payload.blocks[0].count, 1);
    assert.match(payload.blocks[0].items[0].label, /补 README/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F-F 面板每行都有来源标签：自动检查 → 检查项中文名 / 模型 → 我记的 / 面板 → 我加的', () => {
  const rows = formatDebtRows([
    { id: 'd1', type: 'promise', content: 'A', evidence: 'a.md', source: 'auto', check: 'git-dirty', at: Date.now() },
    { id: 'd2', type: 'promise', content: 'B', evidence: 'b.md', source: 'model', at: Date.now() },
    { id: 'd3', type: 'promise', content: 'C', evidence: 'c.md', source: 'panel', at: Date.now() },
  ]);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].sourceLabel, 'git 有未提交改动', '自动检查 → 那项检查的中文名');
  assert.equal(rows[1].sourceLabel, '我记的');
  assert.equal(rows[2].sourceLabel, '我加的');
});

test('F-C/F-D/F-F 面板：勾选失败回滚 + 显示服务端人话 + 归档被拦状态条 + 来源标签 + 不追究了按钮', async () => {
  // ★ 假 React（**带状态**：setState 之后重新渲染，模拟真实交互）。
  const states = [];
  let cursor = 0;
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (initial) => {
      const i = cursor++;
      if (states.length <= i) states[i] = typeof initial === 'function' ? initial() : initial;
      const set = (next) => { states[i] = typeof next === 'function' ? next(states[i]) : next; };
      return [states[i], set];
    },
    useEffect: () => {},
  };
  const Card = createDebtCardSection(React);
  const props = {
    sessionId: 's1',
    onChanged: () => {},
    debts: [
      { id: 'd1', type: 'temp-file', content: '留着的临时文件', evidence: '/repo/.work/a.tmp', status: 'open', at: Date.now(), source: 'auto', check: 'temp-leftover' },
      { id: 'd2', type: 'promise', content: '补 README', evidence: 'docs/README.md', status: 'open', at: Date.now(), source: 'model' },
      { id: 'd3', type: 'loose-end', content: '面板加的尾巴', evidence: 'x.md', status: 'open', at: Date.now(), source: 'panel' },
    ],
    blocks: [{
      kind: 'archive-blocked',
      count: 1,
      message: '归档被拦：这个会话还有 1 条欠账没清',
      items: [{ id: 'd1', label: '临时文件 · 留着的临时文件' }],
    }],
  };
  const render = () => { cursor = 0; return Card(props); };
  const findByRole = (tree, role) => {
    const stack = [tree];
    while (stack.length > 0) {
      const node = stack.shift();
      if (!node || typeof node !== 'object') continue;
      if (node.props && node.props['data-role'] === role) return node;
      for (const child of (Array.isArray(node.children) ? node.children : [])) stack.push(child);
    }
    return null;
  };

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: false,
    status: 400,
    json: async () => ({ ok: false, error: '这条欠账的临时文件还在（/repo/.work/a.tmp）：先删掉再清账。' }),
  });
  try {
    // ── F-D：归档被拦 → 卡片顶部一条状态条，列出该清哪几条。
    const tree = render();
    const text = JSON.stringify(tree);
    assert.match(text, /刚才归档被拦/, '归档被拦要有状态条');
    assert.match(text, /还有 1 条未清欠账/);
    assert.match(text, /临时文件 · 留着的临时文件/, '要列出该清哪几条');
    assert.match(text, /debt-block-archive-blocked/);

    // ── F-F：三种来源标签都在行上可见。
    assert.match(text, /本会话写过的临时路径仍存在/, '自动检查 → 检查项中文名');
    assert.match(text, /我记的/);
    assert.match(text, /我加的/);
    assert.match(text, /debt-source/);

    // ── 豁免出口：每行有「不追究」按钮（点了弹小窗写理由）。
    assert.match(text, /debt-waive/);
    assert.match(text, /不追究/);

    // ── F-C：勾选写回失败 → 勾选框回滚 + 行内显示服务端给的人话原因。
    const checkbox = findByRole(tree, 'debt-settle');
    assert.ok(checkbox, '面板上要有勾选框');
    assert.equal(checkbox.props.checked, false, '勾选框是受控的（不是勾上的）');
    checkbox.props.onChange();
    await new Promise((resolve) => { setTimeout(resolve, 30); });
    const after = render();
    const checkbox2 = findByRole(after, 'debt-settle');
    assert.equal(checkbox2.props.checked, false, '写回失败 → 勾选框弹回原状');
    assert.match(JSON.stringify(after), /这条欠账的临时文件还在/, '行内要显示服务端给的中文原因');
    assert.match(JSON.stringify(after), /debt-row-error/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// ── 10. 第二轮修复（R2-1 / R2-2 / R2-3） ─────────────────────────────────

test('R2-3 临时路径判定：系统临时目录**先于**源码目录排除（%TEMP%\\build\\out.json 算临时物，src/temp/x.ts 不算）', () => {
  const tmp = os.tmpdir();
  assert.equal(
    looksTemporaryPath(path.join(tmp, 'build', 'out.json')),
    true,
    '落在系统临时目录里的构建产物要算临时物（哪怕目录名撞了 build）',
  );
  assert.equal(
    looksTemporaryPath(path.join(tmp, 'a.tmp')),
    true,
    '系统临时目录里的临时后缀文件当然也算',
  );
  assert.equal(looksTemporaryPath('/repo/src/temp/x.ts'), false, '不在系统临时目录里的 src/temp/x.ts 不算临时物');
  assert.equal(looksTemporaryPath('/repo/tests/temp/y.ts'), false, 'tests/temp 同样不算');
  assert.equal(looksTemporaryPath('/repo/.cache/x.json'), false, '.cache 不是临时物');
  assert.equal(looksTemporaryPath('/repo/dist/x.js'), false, 'dist 不是临时物');
  assert.equal(looksTemporaryPath('/repo/node_modules/.tmp/x'), false, 'node_modules 不是临时物');
  assert.equal(looksTemporaryPath('/repo/.work/a.tmp'), true, '临时后缀照样算');
  assert.equal(looksTemporaryPath('/repo/tmp/scratch.json'), true, '临时目录段照样算');
});

test('R2-3 真实链路：%TEMP%\\build\\out.json 不再落 note/欠账（新口径：系统临时目录临时物不是待办）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-tmpdir-'));
  const file = path.join(dir, 'build', 'out.json');
  const restoreWorkspace = isolateWorkspace();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{}', 'utf8');
    const handlers = new Map();
    const ctx = {
      logger: { info() {}, warn() {}, debug() {}, error() {} },
      provide: () => {},
      inject: (_deps, cb) => cb({
        tools: { register: () => () => {}, guard: () => () => {} },
        effect: () => {},
      }),
      on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    const service = apply(ctx, { stateDir: dir });
    await handlers.get('tools/pre-execute')(
      { name: 'write', args: { file_path: file }, agent: { session: { id: 's1' } } },
      async () => undefined,
    );
    await handlers.get('agent/turn-stopping')({ agent: { session: { id: 's1' } } });
    // ★ 新口径：os.tmpdir() 下的临时物不是待办 —— 不落 note / 欠账，也不进可处理 open 清单。
    const debts = await service.ledger.debts('s1');
    assert.equal(debts.length, 0, '★★ 临时物不许再落欠账');
    const notes = await service.notes.list('s1');
    assert.equal(notes.length, 0, '★ 系统临时目录里的文件不再记未完结事项');
    const open = await service.notes.open('s1');
    assert.equal(open.length, 0, '★ 可处理 open 清单为空');
    const history = await service.ledger.history('s1');
    assert.equal(history.some((entry) => entry.kind === 'note' && entry.note?.source === 'temp-artifact'), false, '★ 账本里没有 temp-artifact note 事件');
    // 对照：纯判定层仍认得出这类路径是「临时物」（只是不再落成待办）；系统临时目录里的文件本身也不会被删。
    assert.equal(looksTemporaryPath(file), true, '★ looksTemporaryPath 仍认它是临时物（分类口径未变）');
    assert.equal(fs.existsSync(file), true, '★ 文件本身不被删除（只是不当待办）');
  } finally {
    restoreWorkspace();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('R2-1 豁免可见：面板上单列「已豁免」（谁/何时/为什么），模型自动豁免标「已通过」（2026-11-06 改）', () => {
  const states = [];
  let cursor = 0;
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (initial) => {
      const i = cursor++;
      if (states.length <= i) states[i] = typeof initial === 'function' ? initial() : initial;
      const set = (next) => { states[i] = typeof next === 'function' ? next(states[i]) : next; };
      return [states[i], set];
    },
    useEffect: () => {},
  };
  const Card = createDebtCardSection(React);
  const props = {
    sessionId: 's1',
    onChanged: () => {},
    debts: [],
    waived: [
      {
        id: 'w1', type: 'promise', content: '模型自己豁免的尾巴', waivedBy: 'model',
        waivePending: true, waivedAtText: '2 分钟', waiveReason: '模型写的具体原因',
      },
      {
        id: 'w2', type: 'temp-file', content: '用户豁免的临时文件', waivedBy: 'user',
        waivePending: false, waivedAtText: '1 分钟', waiveReason: '',
      },
    ],
  };
  let tree = Card(props);
  // ★★ t46：t45 起「已豁免」与「已完结」同一套折叠 —— **默认收起，明细不渲染**。
  //   所以先断言「收起」，再点一下折叠按钮、重渲，下面那批原有断言才继续跑（断言本身一字未改）。
  const collect0 = (node, role, out = []) => {
    if (Array.isArray(node)) { for (const item of node) collect0(item, role, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (node.props?.['data-role'] === role) out.push(node);
    for (const child of node.children ?? []) collect0(child, role, out);
    return out;
  };
  const toggle = collect0(tree, 'debt-waived-toggle')[0];
  assert.ok(toggle, '「已豁免」分区要有一个折叠按钮（不然收起来就没法展开）');
  assert.equal(toggle.props['aria-expanded'], 'false', '★ 默认必须是收起的（用户要的：别摊在外面）');
  assert.equal(collect0(tree, 'debt-waived-row').length, 0, '★ 收起时不渲染明细行');
  toggle.props.onClick();
  cursor = 0;
  tree = Card(props);
  assert.equal(collect0(tree, 'debt-waived-toggle')[0].props['aria-expanded'], 'true', '点一下要真的展开');
  const text = JSON.stringify(tree);
  assert.match(text, /debt-waived/, '卡片上要有「已豁免」分区');
  assert.match(text, /已豁免 2 条/, '分区要写清有几条被豁免了');
  // ★ 2026-11-06 改：模型自动豁免**不再要求用户确认**（用户原话：
  //   「这些我不看就要一直挂着吗？能不能直接通过，就留记录」）。
  //   以前标「待你确认」却没有确认按钮，等于把条目标成永远等你。
  assert.match(text, /模型自动豁免（已通过）/, '模型自行豁免的必须标「已通过」——不需要用户点确认');
  assert.match(text, /你豁免的/, '用户自己豁免的要单独标');
  assert.match(text, /理由：模型写的具体原因/, '要显示为什么');
  assert.match(text, /（没写理由）/, '没写理由就如实写没写（不编假理由）');
  assert.match(text, /debt-reopen/, '每条要有「撤销豁免」');
  assert.match(text, /撤销豁免/);
});

test('R2-1 豁免 ≠ 删除：账本保留原记录，reopen 后回到未清并重新参与硬拦（真实链路）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-waive-'));
  try {
    const handlers = new Map();
    const ctx = {
      logger: { info() {}, warn() {}, debug() {}, error() {} },
      provide: () => {},
      inject: (_deps, cb) => cb({
        tools: { register: () => () => {}, guard: () => () => {} },
        effect: () => {},
      }),
      on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    const service = apply(ctx, { stateDir: dir });
    const definitions = buildGoalToolDefinitions({ ledger: service.ledger });
    const exec = { agent: { session: { id: 's1' } } };
    // ★ 2026-12-19（§4.5）：本条只测欠账豁免/reopen；不声明未勾的独立里程碑（否则会被验收闸先挡）。
    await definitions.find((tool) => tool.name === 'goal_lifecycle').execute({ action: 'declare', objective: '把欠账清单做完', allow: ['**'], deny: [], acceptance: [] },
      exec,
    );
    // ★★★ v5（0.5.0）/ P3-1：老欠账的**豁免 / 重开**入口只剩**面板**（模型侧的老 goal_todo 随老工具下线）⇒
    //   这里用夹具直接写那条事实条目（等价于「面板上豁免了它」）。
    await seedLegacyDebt(service.ledger, 's1', { type: 'promise', content: '补 README', evidence: 'docs/README.md' });
    const debtId = (await service.ledger.debts('s1'))[0].id;
    // ① 豁免（必须写清理由）。
    await settleLegacyDebt(service.ledger, 's1', debtId, {
        action: 'waive',
        by: 'model',
        settleHow: 'waive',
        waiveReason: '模型写的具体原因',
        waivedBy: 'model',
        waivePending: true,
        reason: '模型写的具体原因',
    });

    // ② 账本里**记录还在**（豁免 ≠ 删除）：一条 owe + 一条 settle。
    const entries = await service.ledger.history('s1');
    assert.equal(entries.filter((entry) => entry.kind === 'owe').length, 1, '原记录不许被删掉');
    assert.equal(entries.filter((entry) => entry.kind === 'settle').length, 1);

    // ③ 归约后：已豁免（done + settleHow=waive + 谁/何时/为什么 + 待确认）。
    const debts = await service.ledger.debts('s1');
    assert.equal(debts.length, 1);
    assert.equal(debts[0].status, 'done');
    assert.equal(debts[0].settleHow, 'waive');
    assert.equal(debts[0].waivedBy, 'model');
    assert.equal(debts[0].waiveReason, '模型写的具体原因');
    assert.ok(debts[0].waivedAt > 0);
    assert.equal(debts[0].waivePending, true, '模型自己豁免的 → 待用户确认');

    // ④ 豁免期间：不再阻塞标完成。
    const during = await definitions.find((tool) => tool.name === 'goal_lifecycle').execute({ action: 'complete', reason: '豁免过了，这条不用再追了（测试用）' },
      exec,
    );
    assert.equal(during.ok, true, '豁免后不该再被欠账闸拦住');

    // ⑤ reopen → 回到未清，**重新参与硬拦**。
    await settleLegacyDebt(service.ledger, 's1', debts[0].id, { action: 'reopen', reason: '撤销豁免' });
    const after = await service.ledger.debts('s1');
    assert.equal(after.length, 1, '豁免的记录还在账本里');
    assert.equal(after[0].status, 'open', 'reopen 之后回到未清');
    assert.equal(after[0].waivedBy, '', '豁免痕迹清掉');
    const blocked = await definitions.find((tool) => tool.name === 'goal_lifecycle').execute({ action: 'complete', reason: 'reopen 之后又欠着了（测试用）' },
      exec,
    );
    assert.equal(blocked.ok, false, 'reopen 之后重新参与 goal_complete 的硬拦');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('R2-2 面板豁免理由：用用户自己写的（可为空），**不自动填模板句**', async () => {
  const states = [];
  let cursor = 0;
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (initial) => {
      const i = cursor++;
      if (states.length <= i) states[i] = typeof initial === 'function' ? initial() : initial;
      const set = (next) => { states[i] = typeof next === 'function' ? next(states[i]) : next; };
      return [states[i], set];
    },
    useEffect: () => {},
  };
  const Card = createDebtCardSection(React);
  const props = {
    sessionId: 's1',
    onChanged: () => {},
    debts: [{ id: 'd1', type: 'promise', content: '留着的尾巴', evidence: 'a.md', status: 'open', at: Date.now(), source: 'model' }],
    waived: [],
  };
  const render = () => { cursor = 0; return Card(props); };
  const findByRole = (tree, role) => {
    const stack = [tree];
    while (stack.length > 0) {
      const node = stack.shift();
      if (!node || typeof node !== 'object') continue;
      if (node.props && node.props['data-role'] === role) return node;
      for (const child of (Array.isArray(node.children) ? node.children : [])) stack.push(child);
    }
    return null;
  };
  const originalFetch = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  try {
    // ① 空理由 → 发出去的就是空串（**没有模板句**）。
    //   ★ 用户拍板：表格里**不再有**内联理由输入框 → 「不追究」按钮**弹小窗**写理由。
    const tree = render();
    const button = findByRole(tree, 'debt-waive');
    assert.ok(button, '面板上要有「不追究」按钮');
    assert.equal(findByRole(tree, 'debt-waive-reason'), null, '表格里没有内联的理由输入框');
    button.props.onClick();
    const dialog = findByRole(render(), 'debt-waive-dialog');
    assert.ok(dialog, '点了「不追究」弹出小窗（写理由）');
    assert.equal(sent.length, 0, '只是开小窗 → 一个写回都还没发');
    findByRole(render(), 'debt-waive-confirm').props.onClick();
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].how, 'waive');
    assert.equal(sent[0].why, '', '没写理由就发空串，不许自动填假理由');
    assert.ok(!String(sent[0].why).includes('用户决定不追究'), '不许出现模板理由');

    // ② 用户自己写了理由 → 原样发出去。
    findByRole(render(), 'debt-waive').props.onClick();
    const input = findByRole(render(), 'debt-waive-reason');
    assert.ok(input, '小窗里要有写理由的输入框');
    input.props.onChange({ target: { value: '我说的原话：这个先留着' } });
    findByRole(render(), 'debt-waive-confirm').props.onClick();
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    assert.equal(sent.length, 2);
    assert.equal(sent[1].why, '我说的原话：这个先留着', '用户写的理由原样写进账本');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('R2-2 模型侧豁免仍必须写理由（模型不能自己编一句「用户说的」）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const debts = createDebtService({ ledger, now: () => 1700000000000, pathExists: () => true });
  const added = await debts.add({
    sessionId: 's1', type: 'promise', content: '补 README', evidence: 'docs/README.md',
  });
  assert.equal(added.ok, true);
  const noWhy = await debts.settle({ sessionId: 's1', id: added.debtId, action: 'waive', why: '' });
  assert.equal(noWhy.ok, false, '模型豁免不写理由 → 拒收');
  assert.match(noWhy.error, /写清为什么/);
  const withWhy = await debts.settle({
    sessionId: 's1', id: added.debtId, action: 'waive', why: '模型写的具体原因',
  });
  assert.equal(withWhy.ok, true);
  const entries = await ledger.history('s1');
  const settleEntry = entries.filter((entry) => entry.kind === 'settle').pop();
  assert.equal(settleEntry.debt.waivedBy, 'model');
  assert.equal(settleEntry.debt.waivePending, true, '模型自己豁免的 → 待用户确认');
  assert.equal(settleEntry.debt.waiveReason, '模型写的具体原因');
});

test('R2-1 服务端把豁免单列给面板（buildStatePayload.waived：谁/何时/为什么 + 待确认）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const debts = createDebtService({ ledger, now: () => 1700000000000, pathExists: () => true });
  const added = await debts.add({
    sessionId: 's1', type: 'promise', content: '补 README', evidence: 'docs/README.md',
  });
  await debts.settle({ sessionId: 's1', id: added.debtId, action: 'waive', why: '模型写的具体原因' });
  const payload = buildStatePayload({
    sessionId: 's1',
    entries: await ledger.history('s1'),
    debts: await ledger.debts('s1'),
    now: 1700000000000,
  });
  assert.equal(payload.waived.length, 1, '豁免的要单列给面板');
  assert.equal(payload.waived[0].id, added.debtId);
  assert.equal(payload.waived[0].waivedBy, 'model');
  assert.equal(payload.waived[0].waivePending, true);
  assert.equal(payload.waived[0].waiveReason, '模型写的具体原因');
  assert.ok(payload.waived[0].waivedAt > 0, '什么时候豁免的也要给');
  assert.equal(payload.debts[0].status, 'done', '豁免的不再算未清（未清清单会跳过 done）');
  assert.equal(formatDebtRows(payload.debts).length, 0, '面板的未清清单里不出现被豁免的');
});

// ── t18：注入瘦身 / goal_debts 查询工具 / 检索锚点 ─────────────────────────────

test('★ 开工注入瘦身：最多列 3 条 + 一句「另有 N 条…用 goal_debts 查」', () => {
  const now = Date.now();
  const debts = [
    { id: 'd1', type: 'promise', content: '最老的一条', evidence: 'a.md', status: 'open', at: now - 72 * 60 * 60 * 1000 },
    { id: 'd2', type: 'owed', content: '第二条', evidence: 'b.md', status: 'open', at: now - 48 * 60 * 60 * 1000 },
    { id: 'd3', type: 'loose-end', content: '第三条', evidence: 'c.md', status: 'open', at: now - 24 * 60 * 60 * 1000 },
    { id: 'd4', type: 'temp-file', content: '第四条', evidence: 'd.md', status: 'open', at: now - 60 * 60 * 1000 },
    { id: 'd5', type: 'promise', content: '第五条', evidence: 'e.md', status: 'open', at: now - 1000 },
  ];
  const text = buildDebtBriefing(debts, now);
  const lines = text.split('\n').filter((line) => line.startsWith('- '));
  assert.equal(lines.length, 3, '最多列 3 条（用户原话：尾巴上百条清到吐都清不）');
  assert.match(lines[0], /最老的一条/, '超期最久的排最前');
  assert.match(text, /另有 2 条/, '末尾写清还有几条');
  // ★ v5（P3-2 旧名清理）：查询工具改叫 goal_note(action:"list") —— 文案跟着改。
  assert.match(text, /goal_note（action:"list"）/u, '告诉模型可以用查询工具');
  // 没有欠账 → 什么都不注入。
  assert.equal(buildDebtBriefing([], now), '');
  // **不做自动过期**（用户明确不要）：老的欠账照样在清单里。
  const old = [{ id: 'd9', type: 'promise', content: '很久以前的', evidence: 'z.md', status: 'open', at: now - 365 * 24 * 60 * 60 * 1000 }];
  assert.match(buildDebtBriefing(old, now), /很久以前的/, '不自动过期');
});

test('★ goal_debts：主代理能自己查欠账（kind/status/会话/limit 过滤 + 带 anchor）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const definitions = buildGoalToolDefinitions({ ledger });
  const owe = definitions.find((d) => d.name === 'goal_note');
  const query = definitions.find((d) => d.name === 'goal_note');
  assert.ok(query, 'goal_debts 这个工具要注册（用户点名要的）');
  // ★★★ 第八组（goal_debts → goal_query 的 what:"debts"）：严格性**下沉到欠账分支**。
  //   顶层三路（status / history / debts）返回的键各不相同，所以顶层只能是
  //   additionalProperties: true、也不设 required（见 src/tools.js 里那段说明）。
  //   真正不许漂移的是 debts / coveredByMilestone / anomalies 三个数组里的**条目**。
  const debtsOut = query.output.schema.properties.debts;
  const coveredOut = query.output.schema.properties.coveredByMilestone;
  const anomaliesOut = query.output.schema.properties.anomalies;
  assert.ok(debtsOut, '输出里声明 debts');
  assert.equal(debtsOut.items.additionalProperties, false, '欠账条目的 schema 必须是严格的');
  assert.equal(coveredOut.items.additionalProperties, false, 'coveredByMilestone 条目也必须严格');
  assert.equal(anomaliesOut.items.additionalProperties, false, 'anomalies 条目也必须严格');
  assert.deepEqual(
    debtsOut.items.required,
    // ★★ t39（2026-11-28 真机事故）：check 是模型认出「异常提醒」的凭据，必须逐个声明。
    ['id', 'kind', 'content', 'evidence', 'createdAt', 'status', 'source', 'sessionId', 'anchor', 'check', 'settleable', 'isTempDoc'],
    '返回的字段一个不落地写进 schema',
  );
  // ★★★ v5（0.5.0）/ P3-1：欠账的**写入口已随老工具下线** ⇒ 老欠账用夹具直接写账本。
  await seedLegacyDebt(ledger, 's1', { type: 'promise', content: '补 README', evidence: 'docs/README.md' });
  await seedLegacyDebt(ledger, 's1', { type: 'owed', content: '交测试报告', evidence: 'docs/report.md' });
  const all = await query.execute({ action: 'list', }, EXEC);
  assert.equal(all.ok, true);
  assert.equal(all.count, 2);
  // ★ 两条欠账可能落在**同一毫秒**（排序打平）→ 断言**集合**，不断言先后
  //   （否则这条用例会偶发红，害得整轮验收陪它一起红）。
  assert.deepEqual(all.debts.map((item) => item.kind).sort(), ['owed', 'promise'], '两条欠账都在');
  assert.ok(all.debts[0].id !== '', '每条带 id');
  assert.equal(all.debts[0].status, 'open');
  assert.equal(typeof all.debts[0].createdAt, 'number');
  assert.equal(typeof all.debts[0].source, 'string');
  assert.ok('anchor' in all.debts[0], '每条带 anchor（检索线索）');
  // 按类型过滤。
  const promises = await query.execute({ action: 'list', kind: 'promise' }, EXEC);
  assert.equal(promises.count, 1);
  assert.equal(promises.debts[0].kind, 'promise');
  // limit 上限（total 仍是范围内总数）。
  const limited = await query.execute({ action: 'list', limit: 1 }, EXEC);
  assert.equal(limited.count, 1);
  assert.equal(limited.total, 2);
  // 状态过滤 + 非法值要说人话。
  // ★★★ v5（0.5.0）/ P3-1：欠账那一册的状态过滤走 **`debtStatus`** ——
  //   `status` 那一键说的是「note 的状态」（同键两义会让模型自己踩坑）。
  const open = await query.execute({ action: 'list', debtStatus: 'open' }, EXEC);
  assert.equal(open.count, 2);
  const bad = await query.execute({ action: 'list', kind: 'nope' }, EXEC);
  assert.equal(bad.ok, false);
  assert.match(bad.message, /kind/);
  // 只读：查完账本一个字都没变。
  assert.equal((await ledger.debts('s1')).length, 2, '只读工具不改账本');
});

test('★ 检索锚点：**分维度**存进账本 → 服务端载荷带全 → 面板**不展示内部字段**', () => {
  const entries = [
    {
      kind: 'owe',
      at: 100000,
      debt: {
        id: 'd1',
        type: 'loose-end',
        content: '工具 pwsh 坏了',
        evidence: 'tools/result：pwsh',
        status: 'open',
        anchor: {
          sessionId: 's1',
          timeFrom: 40000,
          timeTo: 160000,
          eventTypes: ['tool-call', 'tool-result'],
          toolName: 'pwsh',
          targetHints: ['pnpm'],
          errorClass: 'exit-code-1',
          textHints: ['exit code 1'],
          seq: 0,
        },
      },
    },
  ];
  const reduced = reduceDebts(entries);
  assert.equal(reduced[0].anchor.sessionId, 's1', '锚点随欠账一起归约出来');
  assert.equal(reduced[0].anchor.toolName, 'pwsh', '锚点带工具名这一维');
  assert.equal(reduced[0].anchor.errorClass, 'exit-code-1', '锚点带错误类别这一维');
  assert.deepEqual([...reduced[0].anchor.eventTypes], ['tool-call', 'tool-result']);
  const payload = buildDebtsPayload(reduced);
  assert.equal(payload[0].anchor.sessionId, 's1', '服务端载荷里带锚点');
  assert.equal(payload[0].anchor.toolName, 'pwsh');
  assert.equal(payload[0].anchor.targetHints.length, 1);
  // ★ 面板**不展示锚点的内部字段**（用户只看按钮与结果）。
  const rows = formatDebtRows(payload);
  assert.equal(rows[0].anchorText, undefined, '面板那一行不带锚点字段');
});

// ── t19：多维检索（硬过滤 + 加权排序，**确定性、零模型调用**） ─────────────────────

test('★ 锚点分维度：工具名 / 目标特征 / 错误类别 / 文本片段（只存片段不存全文）', () => {
  const anchor = buildAnchor({
    sessionId: 's1',
    tool: 'pwsh',
    message: 'exit code 1: pnpm test 失败（E:/repo/pkg/x.json 不存在）',
    at: 100000,
  });
  assert.equal(anchor.sessionId, 's1');
  assert.equal(anchor.toolName, 'pwsh', '工具名这一维');
  assert.equal(anchor.errorClass, 'exit-code-1', '错误类别这一维');
  assert.ok(anchor.targetHints.includes('pnpm'), '目标特征含命令首词');
  assert.ok(anchor.targetHints.some((hint) => hint.includes('x.json')), '目标特征含文件路径');
  assert.equal(anchor.textHints.length, 1, '文本特征只存片段');
  assert.ok(anchor.textHints[0].length <= 40, '文本特征不许存全文');
  assert.equal(anchor.timeFrom, 100000 - 60 * 1000, '时间窗 = 发生时间往前 60 秒');
  assert.equal(anchor.timeTo, 100000 + 60 * 1000, '时间窗 = 发生时间往后 60 秒');
  assert.deepEqual([...anchor.eventTypes], ['tool-call', 'tool-result'], '事件类型这一维');
  // 错误类别：确定信号。
  assert.equal(classifyErrorClass('ENOENT: no such file or directory'), 'ENOENT');
  assert.equal(classifyErrorClass('EACCES: permission denied'), 'EACCES');
  assert.equal(classifyErrorClass('ETIMEDOUT: timeout'), 'timeout');
  assert.equal(classifyErrorClass('exit code 7: 挂了'), 'exit-code-7');
  assert.equal(classifyErrorClass('随便什么错'), 'other');
  assert.ok(extractTargetHints('pnpm test 失败').includes('pnpm'), '目标特征提取命令首词');
});

test('★ 检索第一阶段：硬过滤（会话 + 时间窗 + 事件类型）把不相干的滤掉', () => {
  const anchor = buildAnchor({ sessionId: 's1', tool: 'pwsh', message: 'exit code 1', at: 100000 });
  const events = [
    { at: 100000, sessionId: 's1', type: 'tool-result', tool: 'pwsh', summary: 'exit code 1' },
    { at: 100000, sessionId: 's1', type: 'tool-call', tool: 'pwsh', summary: 'pwsh' },
    { at: 100000, sessionId: 'other', type: 'tool-result', tool: 'pwsh', summary: 'exit code 1' },
    { at: 500000, sessionId: 's1', type: 'tool-result', tool: 'pwsh', summary: 'exit code 1' },
    { at: 100000, sessionId: 's1', type: 'user-message', tool: 'pwsh', summary: 'exit code 1' },
  ];
  const filtered = hardFilterAnchor(anchor, events);
  assert.equal(filtered.length, 2, '别的会话 / 时间窗外 / 别的类型都滤掉');
});

test('★ 检索第二阶段：加权排序（工具名 > 目标特征 > 错误类别 > 文本）+ 命中多的排前 + 「建议」是确定性结果', () => {
  const anchor = buildAnchor({
    sessionId: 's1', tool: 'pwsh', message: 'exit code 1: pnpm test 失败', at: 100000,
  });
  const events = [
    { at: 100000, sessionId: 's1', type: 'tool-result', tool: 'pwsh', summary: 'exit code 1: pnpm test 失败', errorClass: 'exit-code-1', targets: ['pnpm'] },
    { at: 100001, sessionId: 's1', type: 'tool-result', tool: 'other', summary: 'exit code 1: pnpm test 失败', errorClass: 'exit-code-1', targets: ['pnpm'] },
    { at: 100002, sessionId: 's1', type: 'tool-result', tool: 'pwsh', summary: '别的', errorClass: 'other', targets: [] },
  ];
  const ranked = rankAnchorMatches(anchor, events);
  assert.equal(ranked.length, 3);
  assert.equal(ranked[0].event.tool, 'pwsh', '命中维度多的排最前');
  assert.deepEqual([...ranked[0].hits].sort(), ['error', 'target', 'text', 'tool'], '标出命中了哪些维度');
  assert.equal(ranked[0].suggested, true, '第一条是「建议这条」');
  assert.match(ranked[0].reason, /工具名/, '理由可读');
  assert.equal(ranked[1].suggested, false, '只有第一条是建议');
  // ★ **确定性**：同输入同输出（零模型调用）。
  const again = rankAnchorMatches(anchor, events);
  assert.deepEqual(
    again.map((item) => [item.event.tool, item.score, item.suggested]),
    ranked.map((item) => [item.event.tool, item.score, item.suggested]),
    '同输入同输出',
  );
});

test('★ 同工具不同时间窗 / 同时间窗不同工具：时间窗外的不进候选，工具名只影响排序', () => {
  const anchor = buildAnchor({ sessionId: 's1', tool: 'pwsh', message: 'exit code 1', at: 100000 });
  const sameToolOtherTime = { at: 300000, sessionId: 's1', type: 'tool-result', tool: 'pwsh', summary: 'exit code 1' };
  const otherToolSameTime = { at: 100000, sessionId: 's1', type: 'tool-result', tool: 'read', summary: 'exit code 1' };
  const hit = { at: 100000, sessionId: 's1', type: 'tool-result', tool: 'pwsh', summary: 'exit code 1' };
  const ranked = rankAnchorMatches(anchor, [sameToolOtherTime, otherToolSameTime, hit]);
  // ★ 硬过滤只管**会话 + 时间窗 + 事件类型**；工具名是**打分维度**，不是过滤条件
  //   （同时间窗里别的工具也是候选，只是排后面 —— 这正是「多命中弹列表」的来源）。
  assert.equal(ranked.length, 2, '时间窗外的被滤掉；同时间窗不同工具的**留着**（只是排后面）');
  assert.equal(ranked[0].event.tool, 'pwsh', '工具名命中的排最前');
  assert.equal(ranked[1].event.tool, 'read');
  assert.ok(!ranked.some((item) => item.event.at === 300000), '时间窗外的那个不进候选');
});

// ── t51：评分只在面板排序，服务端顺序不动 ─────────────────────────────────────

test('★ t51 边界：服务端不排序 —— 排序只发生在面板（reduceDebts 保持账本顺序）', async () => {
  const { reduceDebts } = await import('../src/debts.js');
  const now = Date.UTC(2026, 10, 10, 0, 0, 0);
  const DAY = 24 * 60 * 60 * 1000;
  // 故意把「轻的」放前面、「重的」放后面。
  const entries = [
    { kind: 'owe', at: now, debt: { id: 'light', type: 'temp-file', content: '临时文件', evidence: 'x', status: 'open' } },
    { kind: 'owe', at: now - 20 * DAY, debt: { id: 'heavy', type: 'owed', content: '最重的欠交付', evidence: '', status: 'open' } },
  ];
  const listed = reduceDebts(entries);
  assert.deepEqual(listed.map((debt) => debt.id), ['light', 'heavy'],
    '★ 服务端保持账本顺序（排序是面板的事，改到这里会打乱账本语义）');
});

// ── task-25：欠账字段名统一（产出侧只写 `type`；读取侧 `type` / `kind` 都认）─────────

test('★ task-25 产出侧：欠账条目的类型字段只有 `type` 一个名字（不再同时写 `kind`）', () => {
  // 自动检查⑤产出的那条「工具可能坏了」：以前 `kind` + `type` 把同一个值写了两遍。
  const broken = checkToolFailed({
    failures: [
      { tool: 'pwsh', at: 1, message: 'exit 1' },
      { tool: 'pwsh', at: 2, message: 'exit 1' },
      { tool: 'pwsh', at: 3, message: 'exit 1' },
    ],
    sessionId: 's1',
  });
  assert.equal(broken.length, 1, '连续 3 次失败才记一条');
  assert.equal(broken[0].type, 'anomaly', '类型写在 `type` 上');
  assert.equal(Object.prototype.hasOwnProperty.call(broken[0], 'kind'), false,
    '★ 产出侧不再同时写 `kind`（同一个值两个名字 → 改动时只改一边就坏了）');

  // 其余产出点也一样：只有 `type`。
  const dirty = checkGitDirty({ cwd: '/repo', run: () => ({ ok: true, stdout: ' M a.js\n' }) });
  assert.equal(dirty.type, 'loose-end', 'git 有未提交改动 → type=loose-end');
  assert.equal(Object.prototype.hasOwnProperty.call(dirty, 'kind'), false, '只有 `type` 一个名字');

  const temps = checkTempLeftover({ writePaths: ['/repo/scratch.tmp'], exists: () => true });
  assert.equal(temps.length, 1, '临时文件那条记一条');
  assert.equal(temps[0].type, 'temp-file', 'type=temp-file');
  assert.equal(Object.prototype.hasOwnProperty.call(temps[0], 'kind'), false, '只有 `type` 一个名字');

  // 归约出来的欠账清单也只带 `type`。
  const listed = reduceDebts([
    { kind: 'owe', at: 1000, debt: { id: 'd1', type: 'promise', content: 'A', evidence: 'a.md', status: 'open' } },
  ]);
  assert.equal(listed[0].type, 'promise', '清单里的类型字段叫 `type`');
  assert.equal(Object.prototype.hasOwnProperty.call(listed[0], 'kind'), false, '清单里不再冒出 `kind`');
});

test('★ task-25 读取侧：旧形状（`kind`）的欠账照样读得出，读出来统一成 `type`', () => {
  const listed = reduceDebts([
    { kind: 'owe', at: 1000, debt: { id: 'old-1', kind: 'promise', content: '写 README', evidence: 'docs/README.md', status: 'open' } },
    { kind: 'owe', at: 2000, debt: { id: 'old-2', kind: 'owed', content: '欠一次交付', evidence: 'docs/x.md', status: 'open' } },
  ]);
  assert.equal(listed.length, 2, '旧形状（kind）的欠账一条都不许丢');
  assert.equal(listed[0].type, 'promise', '读出来统一成 `type`（promise）');
  assert.equal(listed[1].type, 'owed', '读出来统一成 `type`（owed）');
  assert.equal(listed[0].content, '写 README', '内容一个字没改');
  assert.equal(listed[0].evidence, 'docs/README.md', '证据一个字没改');
  assert.equal(openDebts(listed).length, 2, '两条都还是未清欠账');

  // 两个名字都在时以 `type` 为准（`type` 是唯一口径，`kind` 只是兜底）。
  const both = reduceDebts([
    { kind: 'owe', at: 3000, debt: { id: 'both', type: 'promise', kind: 'owed', content: 'C', evidence: 'c.md', status: 'open' } },
  ]);
  assert.equal(both.length, 1, '两个名字都在也要读出来');
  assert.equal(both[0].type, 'promise', '★ `type` 优先（`kind` 只是兜底）');
});

test('★ task-25 读取侧：旧形状（`kind`）的异常提醒照旧归类成 anomaly（不挡收尾）', () => {
  const listed = reduceDebts([
    {
      kind: 'owe',
      at: 1000,
      debt: {
        id: 'old-a',
        kind: 'anomaly',
        content: '工具 pwsh 可能坏了（连续失败 3 次都没成功过）',
        evidence: 'tools/result：pwsh 连续失败 3 次',
        check: 'tool-failed-broken',
        status: 'open',
      },
    },
  ]);
  assert.equal(listed.length, 1, '一条都不许丢');
  assert.equal(listed[0].type, 'anomaly', '读出来还是异常提醒');
  assert.equal(isAnomalyDebt(listed[0]), true, '身份还是 anomaly');
  assert.equal(openDebts(listed).length, 0, '异常提醒不进未清欠账（不挡收尾）');
});

test('★ task-25 输入侧：`kind` 形状的欠账输入也认（旧调用方兼容），`type` 优先', () => {
  const viaKind = normalizeDebtInput({ kind: 'promise', content: '写 README', evidence: 'docs/README.md' });
  assert.equal(viaKind.type, 'promise', '旧调用方传 `kind` 也认');
  const both = normalizeDebtInput({ type: 'promise', kind: 'owed', content: '写 README', evidence: 'docs/README.md' });
  assert.equal(both.type, 'promise', '★ `type` 优先');
  assert.throws(() => normalizeDebtInput({ content: 'x', evidence: 'y' }), /类型必须是/,
    '两个名字都没有 → 照样报「类型必须是」（口径没被放宽）');
});

test('★ task-25 `buildBlockNotices` 的 `kind` 保持不动：那是「出口被拦」的留痕，不是欠账类型', () => {
  const notices = buildBlockNotices([
    { kind: 'archive-blocked', at: 1000, reason: '还有 2 条没清', debt: { count: 2, items: [{ id: 'd1', label: 'A' }] } },
    { kind: 'complete-blocked', at: 2000, reason: '还有 1 条没清', debt: { count: 1, items: [{ id: 'd2', label: 'B' }] } },
  ]);
  assert.equal(notices.length, 2, '两类留痕都在');
  assert.equal(notices[0].kind, 'archive-blocked', '归档被拦的留痕类别仍叫 `kind`');
  assert.equal(notices[1].kind, 'complete-blocked', '标完成被拒的留痕类别仍叫 `kind`');
  assert.equal(notices[0].count, 2, '计数一个字没改');
  assert.deepEqual(notices[0].items, [{ id: 'd1', label: 'A' }], '被拦的那几条 id/说明没改');
});
