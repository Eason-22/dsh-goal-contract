/**
 * goal_accept 的**环境类失败**（2026-11-09 修「里程碑更新不了」的第②条缺陷）。
 *
 * 病根：`runEvidenceCommand` 以前只回 `{exitCode, output}` —— 于是
 *   「子进程根本没起来」（受限权限的会话 / 宿主拦了子进程 → EPERM / EACCES / ENOENT）
 *   和「命令真跑起来了但退出码非 0」在返回值上**长得一模一样**，
 *   handleAccept 就一律记一条 reject。两次环境问题 → 补证次数用完 → 里程碑被锁死，
 *   而模型**一次都没真正证伪过**这条验收条件（用户看到的就是「更新不了」）。
 *
 * 现在：失败分三类（env / timeout / failed）：
 *   - env     → **不写 reject、不占补证次数**，返回 envFailed=true + 可执行解法；
 *   - timeout → 仍算失败（写 reject），但文案必须说清是超时；
 *   - failed  → 行为保持不变（写 reject、算一次补证）。
 *
 * ★ 两条用户定过的规矩：「必须带证据才可标完成」「补证不再硬锁死 —— 只有原样重复会被退回」。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';

import {
  buildGoalToolDefinitions,
  classifyEvidenceFailure,
  runEvidenceCommand,
} from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/accept-env-failure.test.mjs' });

const EXEC = { agent: { session: { id: 's1' } } };

const ACCEPTANCE = ['跑通测试套件'];

/** 按名字取工具（往中间加工具不会让位置整体后移）。 */
const toolOf = (defs, name) => defs.find((def) => def.name === name);

/**
 * 造一个「已声明契约」的账本（契约是 accept 的前提）。
 *
 * @param {any[]} [extra]
 */
async function declaredLedger() {
  const ledger = createLedger(memoryLedgerPort());
  const declare = toolOf(buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger }), 'goal_lifecycle');
  const declared = await declare.execute({ action: 'declare', objective: '看板目标', acceptance: ACCEPTANCE }, EXEC);
  assert.equal(declared.ok, true, `声明契约必须成功（实际：${declared.message}）`);
  return ledger;
}

// ── ① 分类纯函数（判据顺序是「起没起来」→「是不是被中止」→「跑完但失败」）───

test('★ 证据失败分类：EPERM / EACCES / ENOENT 都是 env（子进程没起来，不算补证失败）', () => {
  for (const code of ['EPERM', 'EACCES', 'ENOENT']) {
    const verdict = classifyEvidenceFailure(Object.assign(new Error(code), { code }));
    assert.equal(verdict.kind, 'env', `★ ${code} 必须归 env（实际 ${verdict.kind}）`);
    assert.equal(verdict.code, code);
  }
});

test('★ 证据失败分类：killed / signal 都是 timeout（仍算失败，但要说清是超时）', () => {
  const byKilled = classifyEvidenceFailure(
    Object.assign(new Error('killed'), { killed: true, signal: 'SIGTERM', code: null }),
  );
  assert.equal(byKilled.kind, 'timeout');
  assert.equal(byKilled.code, 'SIGTERM');
  const bySignal = classifyEvidenceFailure(
    Object.assign(new Error('signal'), { signal: 'SIGKILL', code: null }),
  );
  assert.equal(bySignal.kind, 'timeout');
});

test('★ 证据失败分类：有退出码（命令跑起来了、自己返回非 0）仍是 failed；没有错误是 ok', () => {
  assert.equal(classifyEvidenceFailure(Object.assign(new Error('exit 2'), { code: 2 })).kind, 'failed');
  assert.equal(classifyEvidenceFailure(Object.assign(new Error('exit 1'), { code: 1 })).kind, 'failed');
  assert.equal(classifyEvidenceFailure(null).kind, 'ok');
  assert.equal(classifyEvidenceFailure(undefined).kind, 'ok');
});

test('★ 证据失败分类：**真的**跑一条不可能起来的命令（cwd 不存在）→ 真实读数是 env', async () => {
  // ★ 这不是注入的假数据：exec 在 chdir 到不存在的目录时**真的**会 ENOENT。
  const missingDir = path.join(os.tmpdir(), `dsh-goal-contract-no-such-dir-${process.pid}-${Date.now()}`);
  const result = await runEvidenceCommand('node --version', missingDir);
  assert.notEqual(result.exitCode, 0, '★ 必须算失败（退出码非 0）');
  assert.equal(result.failureKind, 'env', `★ 真实读数是 env（实际 ${result.failureKind}，输出 ${result.output}）`);
  assert.equal(result.envFailed, true, '★ envFailed 必须为 true');
  assert.equal(result.timedOut, false);
  assert.ok(
    result.errorCode === 'ENOENT' || result.errorCode === 'EPERM' || result.errorCode === 'EACCES',
    `★ 要带原始错误码（实际 ${result.errorCode}）`,
  );
});

test('★ 证据失败分类：正常命令的返回值也带分类字段（ok / false / false）', async () => {
  const result = await runEvidenceCommand('node -e "process.stdout.write(String(7 * 6))"');
  assert.equal(result.exitCode, 0);
  assert.equal(result.failureKind, 'ok');
  assert.equal(result.envFailed, false);
  assert.equal(result.timedOut, false);
});

// ── ② 环境类失败：不写 reject、不占补证次数、不锁死里程碑 ──────────────────

test('★ goal_accept：env 类失败不写 reject（补证次数不动），返回 envFailed=true + 可执行解法', async () => {
  const ledger = await declaredLedger();
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    runEvidence: async () => ({
      exitCode: 1,
      output: 'spawn EPERM: operation not permitted',
      failureKind: 'env',
      envFailed: true,
      timedOut: false,
      errorCode: 'EPERM',
    }),
  });
  const accept = toolOf(defs, 'goal_milestone');
  const result = await accept.execute({ action: 'accept', index: 1, evidence: 'node --version' }, EXEC);
  assert.equal(result.ok, false, '★ 没跑起来就是没完成（不许算通过）');
  assert.equal(result.status, 'error');
  assert.equal(result.envFailed, true, '★ 必须能一眼看出是环境类失败（结构化标记，不靠读中文猜）');
  assert.equal(result.failureKind, 'env');
  assert.ok(
    result.message.includes('没跑起来'),
    `★ 正文必须说清「命令没跑起来」（实际：${result.message}）`,
  );
  assert.ok(
    result.message.includes('不算补证失败'),
    `★ 必须说清这条不算补证失败（实际：${result.message}）`,
  );
  assert.ok(
    result.message.includes('完全访问'),
    `★ 必须给可执行解法（把会话权限设为完全访问；实际：${result.message}）`,
  );
  assert.ok(
    result.message.includes('byUser'),
    `★ 必须提到另一条出路（byUser 通道；实际：${result.message}）`,
  );
  const history = await ledger.history('s1');
  assert.equal(
    history.filter((entry) => entry.kind === 'reject').length,
    0,
    '★ 环境类失败**一条 reject 都不许写**（写了就占补证次数）',
  );
  assert.equal(history.filter((entry) => entry.kind === 'accept').length, 0, '★ 也不许写 accept');
});

test('★★ goal_accept：连着 3 次环境类失败也不许升级 —— 里程碑还能正常标完成', async () => {
  let mode = 'env';
  const ledger = await declaredLedger();
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    runEvidence: async () => (mode === 'env'
      ? {
        exitCode: 1,
        output: 'spawn EACCES',
        failureKind: 'env',
        envFailed: true,
        timedOut: false,
        errorCode: 'EACCES',
      }
      : { exitCode: 0, output: 'ok', failureKind: 'ok', envFailed: false, timedOut: false, errorCode: '' }),
  });
  const accept = toolOf(defs, 'goal_milestone');
  for (let round = 1; round <= 3; round += 1) {
    const failed = await accept.execute({ action: 'accept', index: 1, evidence: 'node --version' }, EXEC);
    assert.equal(failed.ok, false);
    assert.equal(failed.envFailed, true, `★ 第 ${round} 次仍要标成环境类失败`);
  }
  const history = await ledger.history('s1');
  assert.equal(
    history.filter((entry) => entry.kind === 'reject').length,
    0,
    '★ 3 次环境失败一条 reject 都不许写（旧代码这里已经锁死了）',
  );
  // ★ 关键回归：环境问题之后**还能**继续标完成（以前两次就再也标不上了）。
  mode = 'ok';
  const done = await accept.execute({ action: 'accept', index: 1, evidence: 'node --version' }, EXEC);
  assert.equal(done.ok, true, `★★ 环境类失败不许锁死里程碑（实际：${done.message}）`);
  const after = await ledger.history('s1');
  assert.equal(after.filter((entry) => entry.kind === 'accept' && entry.accept?.checked === true).length, 1);
});

// ── ②' t93（F3）：环境类失败**不占补证次数**（计数与诊断口径对齐）──────────

test('★★ t93（F3）：连续两次环境类失败（退出码 127）仍显示「第 1 次」，不 escalate、不登记偏差单', async () => {
  // 退出码 127 = 子进程起来了、但**命令没找到** ⇒ 这条**会写 reject 留痕**，
  //   但按诊断口径它归 env ⇒ 明写着「不占补证次数」⇒ 计数就**不许**涨。
  //   （以前计数只看 kind='reject' ⇒ 文案说「不占补证次数」、行为却照涨 —— t89 真机实测的矛盾。）
  const ledger = await declaredLedger();
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    runEvidence: async () => ({
      exitCode: 127,
      output: 'node: command not found',
      failureKind: 'failed',
      envFailed: false,
      timedOut: false,
      errorCode: '',
    }),
  });
  const accept = toolOf(defs, 'goal_milestone');
  const query = toolOf(defs, 'goal_lifecycle');

  const first = await accept.execute({ action: 'accept', index: 1, evidence: 'node --test test/env127-a.test.mjs' }, EXEC);
  assert.equal(first.ok, false);
  assert.equal(first.diagnosis?.category, 'env', '★ 诊断归 env');
  assert.equal(first.diagnosis?.countsAsRetryAttempt, false, '★ 诊断明说「不占补证次数」');
  assert.match(String(first.message), /第 1 次被拒/u);

  const second = await accept.execute({ action: 'accept', index: 1, evidence: 'node --test test/env127-b.test.mjs' }, EXEC);
  assert.equal(second.ok, false);
  assert.equal(second.diagnosis?.category, 'env');
  assert.match(
    String(second.message),
    /第 1 次被拒/u,
    '★★ 连续两次环境类失败仍算「第 1 次」（env 不占补证次数 ⇒ 计数不许涨）',
  );
  assert.equal(second.escalated, undefined, '★★ 环境类失败不许 escalate');

  const history = await ledger.history('s1');
  assert.equal(
    history.filter((entry) => entry.kind === 'reject').length,
    2,
    '★ 环境类失败仍留痕（reject 记录照旧，只是不占补证次数）',
  );
  assert.equal(
    history.filter((entry) => entry.kind === 'deviation').length,
    0,
    '★★ 没到上限 ⇒ 不许登记偏差单',
  );
  const status = await query.execute({ action: 'status' }, EXEC);
  assert.equal(status.deviations.length, 0, '★ 读侧也没有偏差单');
});

// ── ③ 超时：仍算失败，但文案必须说清 ─────────────────────────────────────

test('★★ 环境类失败**不登记**正式偏差单（偏差单是「标准可能写错」的出口，环境问题不是）', async () => {
  let mode = 'failed';
  const ledger = await declaredLedger();
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    runEvidence: async () => (mode === 'env'
      ? {
        exitCode: 1,
        output: 'spawn EACCES',
        failureKind: 'env',
        envFailed: true,
        timedOut: false,
        errorCode: 'EACCES',
      }
      : { exitCode: 1, output: 'assertion failed: 3 !== 4', failureKind: 'failed', envFailed: false, timedOut: false, errorCode: '' }),
  });
  const accept = toolOf(defs, 'goal_milestone');
  // 先两次**真失败**（把补证次数顶到上限），再换成环境类失败。
  await accept.execute({ action: 'accept', index: 1, evidence: 'node --test test/env-a.test.mjs' }, EXEC);
  await accept.execute({ action: 'accept', index: 1, evidence: 'node --test test/env-b.test.mjs' }, EXEC);
  mode = 'env';
  const envResult = await accept.execute({ action: 'accept', index: 1, evidence: 'node --test test/env-c.test.mjs' }, EXEC);
  assert.equal(envResult.ok, false);
  assert.equal(envResult.envFailed, true, '★ 这次是环境类失败');
  assert.equal(envResult.diagnosis?.countsAsRetryAttempt, false, '★ 环境类不算又一次补证失败');

  const history = await ledger.history('s1');
  assert.equal(
    history.filter((entry) => entry.kind === 'deviation').length,
    0,
    '★★ 环境类失败**不许登记偏差单**（它不是「标准可能写错」，也不占补证次数）',
  );
  assert.equal(
    history.filter((entry) => entry.kind === 'reject').length,
    2,
    '★ 只有前两次真失败各写一条 reject（环境类一条都不写）',
  );
});

test('★ goal_accept：超时仍算失败（写 reject），但正文与账本记录都要说清是超时', async () => {
  const ledger = await declaredLedger();
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    runEvidence: async () => ({
      exitCode: 1,
      output: 'partial output before timeout',
      failureKind: 'timeout',
      envFailed: false,
      timedOut: true,
      errorCode: 'SIGTERM',
    }),
  });
  const accept = toolOf(defs, 'goal_milestone');
  const result = await accept.execute({ action: 'accept', index: 1, evidence: 'node --version' }, EXEC);
  assert.equal(result.ok, false, '★ 超时就是没完成');
  assert.equal(result.envFailed, false, '★ 超时不算环境类失败（不能白拿豁免）');
  assert.equal(result.failureKind, 'timeout');
  assert.ok(result.message.includes('超时'), `★ 正文必须说清是超时（实际：${result.message}）`);
  const history = await ledger.history('s1');
  const rejects = history.filter((entry) => entry.kind === 'reject');
  assert.equal(rejects.length, 1, '★ 超时必须写 reject（占一次补证）');
  assert.ok(
    String(rejects[0].reason).includes('超时'),
    `★ 账本里的拒因也要说清是超时（实际：${rejects[0].reason}）`,
  );
});

// ── ④ 真失败：行为保持不变（写 reject、算一次补证、2 次升级）──────────────

test('★ goal_accept：真失败（有退出码）行为不变 —— 写 reject、2 次后升级给用户', async () => {
  const ledger = await declaredLedger();
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    runEvidence: async () => ({
      exitCode: 3,
      output: 'boom',
      failureKind: 'failed',
      envFailed: false,
      timedOut: false,
      errorCode: '',
    }),
  });
  const accept = toolOf(defs, 'goal_milestone');
  const first = await accept.execute({ action: 'accept', index: 1, evidence: 'node --version' }, EXEC);
  // ★ t95：第 2 次用**不同**的证据 —— 补证次数只数「换了证据的真失败」；
  //   同一条证据原样再交现在会被「原样重交闸」直接退回（不跑命令、不占次数）。
  const second = await accept.execute({ action: 'accept', index: 1, evidence: 'node -v' }, EXEC);
  assert.equal(first.ok, false);
  assert.equal(first.envFailed, false);
  assert.ok(first.message.includes('退出码 3'), `★ 要回真实退出码（实际：${first.message}）`);
  assert.equal(second.ok, false);
  const history = await ledger.history('s1');
  assert.equal(
    history.filter((entry) => entry.kind === 'reject').length,
    2,
    '★ 真失败两次就是两条 reject（补证规矩一个字不改）',
  );
  const third = await accept.execute({ action: 'accept', index: 1, evidence: 'node --version' }, EXEC);
  assert.equal(third.ok, false, '★ 同一条证据原样再交仍然不算完成');
  assert.equal(third.repeatEvidence, true, '★ 到上限后「原样重复」会被直接退回');
  assert.equal(third.escalated, true, '★ 已经到阈值（如实回显）');
  assert.match(third.message, /一模一样/u, '★ 要说清这次没跑命令是因为证据一模一样');
  assert.match(third.message, /不会拦你继续试/u, '★ 不再把用户拍板当成唯一出路');

  // 原样重复不跑命令 → 账本里仍然只有 2 条 reject
  const afterRepeat = await ledger.history('s1');
  assert.equal(
    afterRepeat.filter((entry) => entry.kind === 'reject').length,
    2,
    '★ 原样重复不占补证次数（不写新 reject）',
  );
});

// ── ⑤ 严格输出 schema：新字段必须声明（历史坑：漏声明 = 整个工具报废）──────

test('★ 输出 schema：goal_accept 的 envFailed / failureKind 必须声明在 properties 里', () => {
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger: createLedger(memoryLedgerPort()) });
  const accept = toolOf(defs, 'goal_milestone');
  assert.ok(accept?.output?.schema, '★ goal_accept 必须有 output.schema');
  const properties = accept.output.schema.properties;
  assert.ok(properties.envFailed, '★ schema 必须声明 envFailed');
  assert.equal(properties.envFailed.type, 'boolean');
  assert.ok(properties.failureKind, '★ schema 必须声明 failureKind');
  assert.deepEqual(
    properties.failureKind.enum,
    ['ok', 'env', 'timeout', 'failed'],
    '★ failureKind 的 enum 必须与 classifyEvidenceFailure 的四种取值逐字一致',
  );
});
