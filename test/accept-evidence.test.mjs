/**
 * M5（P0-3b）：**证据必须真跑才能记账**。
 *
 * 用户的硬规矩（一个字不改）：「证据由宿主执行 / 退出码 0 才算完成」。
 * 本文件盯三件事：
 *   ① 退出码非 0 → **拒绝且不记账**（验收条保持未勾选），并把 **stdout / stderr 原文**回给调用方；
 *   ② 环境性失败（超时 / ENOENT / EACCES）同样**不记账**；
 *   ③ 反证：退出码 0 → **照常记账**（不许把成功也拒了）。
 *
 * ★ 全部用**真的跑命令**（node -e …）与**注入执行器**两条路各测一遍：
 *   注入那条能构造「超大输出 / env 失败」，真跑那条证明 stdout / stderr 确实是分开回传的。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  EVIDENCE_OUTPUT_LIMIT,
  buildGoalToolDefinitions,
  evidenceOutputOf,
  runEvidenceCommand,
  truncateEvidenceOutput,
} from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/accept-evidence.test.mjs' });

const EXEC = { agent: { session: { id: 's-m5' } } };
const ACCEPTANCE = ['跑通测试套件'];

/** 按名字取工具。 */
const toolOf = (defs, name) => defs.find((def) => def.name === name);

/**
 * 造「已声明契约」的账本，并按需注入证据执行器。
 *
 * @param {{runEvidence?: ((command: string, cwd: string) => Promise<any>)|null}} [options]
 */
async function declaredLedger(options = {}) {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    ...(typeof options.runEvidence === 'function' ? { runEvidence: options.runEvidence } : {}),
  });
  const declare = toolOf(defs, 'goal_lifecycle');
  const declared = await declare.execute({ action: 'declare', objective: '看板目标', acceptance: ACCEPTANCE }, EXEC);
  assert.equal(declared.ok, true, `声明契约必须成功（实际：${declared.message}）`);
  return { ledger, defs };
}

/** 账本里「已勾选」的验收条数量（这就是「有没有记账」的硬指标）。 */
const checkedCount = async (ledger) => (await ledger.history(EXEC.agent.session.id))
  .filter((entry) => entry.kind === 'accept' && entry.accept?.checked === true).length;

// ── ① 退出码非 0：拒绝 + 不记账 + 回真实输出 ─────────────────────────────────

test('★★ 证据退出码非 0 → 拒绝、不记账，并把 stdout / stderr 原文回给调用方', async () => {
  const { ledger, defs } = await declaredLedger({
    runEvidence: async () => ({
      exitCode: 2,
      stdout: 'STDOUT-原文：npm test 的中间输出\n第二行',
      stderr: 'STDERR-原文：AssertionError: expected 1 to be 2',
      failureKind: 'failed',
      envFailed: false,
      timedOut: false,
      errorCode: '',
    }),
  });
  const result = await toolOf(defs, 'goal_milestone').execute({ action: 'accept', index: 1, evidence: 'node ./check.mjs' }, EXEC);
  assert.equal(result.ok, false, '★★ 退出码 2 → 必须拒绝');
  assert.match(result.message, /退出码 2/u, '★ 拒绝理由要说清退出码');
  assert.match(result.message, /STDOUT-原文/u, '★★ 必须回 stdout 原文（不能只说「失败了」）');
  assert.match(result.message, /STDERR-原文/u, '★★ 必须回 stderr 原文');
  assert.match(result.message, /AssertionError/u, '★ 报错细节要原样带回来');
  assert.equal(result.failureKind, 'failed');
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout.includes('STDOUT-原文'), true, '★ 结构化字段里也要能直接拿到 stdout');
  assert.equal(result.stderr.includes('AssertionError'), true, '★ 结构化字段里也要能直接拿到 stderr');
  assert.equal(await checkedCount(ledger), 0, '★★ 没通过的证据绝不许把验收条勾上');
  const entries = await ledger.history(EXEC.agent.session.id);
  assert.equal(
    entries.filter((entry) => entry.kind === 'accept').length,
    0,
    '★★ 连 accept 条目都不许写（只留 reject 痕迹）',
  );
  assert.equal(
    entries.filter((entry) => entry.kind === 'reject').length,
    1,
    '★ 但被拒要留痕（补证次数靠它数）',
  );
});

// ── ② 输出截断：几 MB 日志不能把模型窗口撑爆，但要留头留尾 ────────────────────

test('★★ t95：同一条证据原样再交 ⇒ **不再执行命令**（原样重交闸与补证上限无关）', async () => {
  // ★ 为什么单独钉这一条（t94 真机复验 F1）：
  //   失败报文一直承诺「原样重复同一条证据会被直接退回（不跑命令、不调二审）」，
  //   但「原样重交闸」以前被关在 `if (escalated)` 里 ⇒ **没到补证上限时这句承诺是假的**
  //   （命令被又跑了一遍、又多写了一条 reject）。t95 把闸移出了锁上下文 ⇒ 承诺成真。
  let runs = 0;
  const { ledger, defs } = await declaredLedger({
    runEvidence: async () => {
      runs += 1;
      return {
        exitCode: 2,
        stdout: '',
        stderr: 'boom',
        output: 'boom',
        failureKind: 'failed',
        envFailed: false,
        timedOut: false,
        errorCode: '',
      };
    },
  });
  const accept = toolOf(defs, 'goal_milestone');
  const evidence = 'node ./check.mjs';

  const first = await accept.execute({ action: 'accept', index: 1, evidence }, EXEC);
  assert.equal(first.ok, false, '★ 第一次是被拒');
  assert.equal(runs, 1, '★ 第一次真的执行了命令');

  const second = await accept.execute({ action: 'accept', index: 1, evidence }, EXEC);
  assert.equal(second.ok, false, '★★ 原样重交仍然不算完成');
  assert.equal(second.repeatEvidence, true, '★★ 判成 repeat-evidence');
  assert.match(
    String(second.message),
    /没有执行命令、也没有调二审/u,
    '★★ 报文必须说清「没有执行命令、也没有调二审」（这句承诺以前是假的）',
  );
  assert.equal(runs, 1, '★★ 命令**不许再执行一次**（原样重交闸与补证上限无关）');
  const entries = await ledger.history(EXEC.agent.session.id);
  assert.equal(
    entries.filter((entry) => entry.kind === 'reject').length,
    1,
    '★★ 不许再多写一条 reject（原样重交不占补证次数）',
  );
});

test('★ 证据输出超长 → 每路截断到 EVIDENCE_OUTPUT_LIMIT（留头留尾，并标明省略字数）', async () => {
  const huge = `${'X'.repeat(EVIDENCE_OUTPUT_LIMIT * 3)}TAIL-MARKER`;
  const { defs } = await declaredLedger({
    runEvidence: async () => ({
      exitCode: 1,
      stdout: huge,
      stderr: 'ERR'.repeat(10),
      failureKind: 'failed',
      envFailed: false,
      timedOut: false,
      errorCode: '',
    }),
  });
  const result = await toolOf(defs, 'goal_milestone').execute({ action: 'accept', index: 1, evidence: 'node ./check.mjs' }, EXEC);
  assert.equal(result.ok, false);
  assert.equal(result.outputTruncated, true, '★ 必须标记「被截断过」');
  assert.ok(
    result.stdout.length <= EVIDENCE_OUTPUT_LIMIT + 200,
    `★ stdout 必须截断（实际 ${result.stdout.length}）`,
  );
  assert.match(result.stdout, /中间省略/u, '★ 要明确写出省略了多少字');
  assert.equal(result.stdout.includes('TAIL-MARKER'), true, '★ 末尾那一段要留下（汇总 / 退出信息在末尾）');
});

// ── ③ 环境性失败 / 超时：都不记账 ─────────────────────────────────────────────

test('★★ 环境性失败（子进程没起来）→ 拒绝、不记账、也不占补证次数，输出照样回传', async () => {
  const { ledger, defs } = await declaredLedger({
    runEvidence: async () => ({
      exitCode: 1,
      stdout: '',
      stderr: 'Error: spawn node EPERM（宿主拦了子进程）',
      failureKind: 'env',
      envFailed: true,
      timedOut: false,
      errorCode: 'EPERM',
    }),
  });
  const result = await toolOf(defs, 'goal_milestone').execute({ action: 'accept', index: 1, evidence: 'node ./check.mjs' }, EXEC);
  assert.equal(result.ok, false);
  assert.equal(result.envFailed, true, '★ 必须标成环境性失败');
  assert.equal(result.failureKind, 'env');
  assert.match(result.message, /EPERM/u);
  assert.match(result.message, /spawn node EPERM/u, '★★ 系统给的原始报错要原样回传');
  assert.equal(await checkedCount(ledger), 0, '★★ 环境失败也不许记账');
  const entries = await ledger.history(EXEC.agent.session.id);
  assert.equal(
    entries.filter((entry) => entry.kind === 'reject').length,
    0,
    '★★ 环境失败**不写 reject**（不占补证次数，否则两次 env 就把里程碑锁死）',
  );
});

test('★ 超时（timedOut）→ 拒绝 + 不记账，且文案说清是超时', async () => {
  const { ledger, defs } = await declaredLedger({
    runEvidence: async () => ({
      exitCode: 1,
      stdout: '',
      stderr: '命令被中止（SIGTERM）',
      failureKind: 'timeout',
      envFailed: false,
      timedOut: true,
      errorCode: 'SIGTERM',
    }),
  });
  const result = await toolOf(defs, 'goal_milestone').execute({ action: 'accept', index: 1, evidence: 'node ./long.mjs' }, EXEC);
  assert.equal(result.ok, false);
  assert.equal(result.failureKind, 'timeout');
  assert.match(result.message, /超时/u);
  assert.match(result.message, /SIGTERM/u, '★ 真实输出要带上');
  assert.equal(await checkedCount(ledger), 0, '★ 超时不算完成');
});

// ── ④ 反证：退出码 0 必须照常记账 ─────────────────────────────────────────────

test('★★ 反证：证据退出码 0 → 照常记账（不能把成功也拒了）', async () => {
  const { ledger, defs } = await declaredLedger({
    runEvidence: async () => ({
      exitCode: 0,
      stdout: 'all tests passed',
      stderr: '',
      failureKind: 'ok',
      envFailed: false,
      timedOut: false,
      errorCode: '',
    }),
  });
  const result = await toolOf(defs, 'goal_milestone').execute({ action: 'accept', index: 1, evidence: 'node --test ./check.mjs' }, EXEC);
  assert.equal(result.ok, true, `★★ 退出码 0 必须成功（实际：${result.message}）`);
  assert.equal(await checkedCount(ledger), 1, '★★ 成功的证据必须记账');
  const entries = await ledger.history(EXEC.agent.session.id);
  const accepted = entries.filter((entry) => entry.kind === 'accept' && entry.accept?.checked === true);
  assert.equal(accepted.length, 1);
  assert.equal(accepted[0].accept.exitCode, 0, '★ 账本里要记下真实退出码');
});

// ── ⑤ 真跑一条命令：stdout / stderr 确实是分开回来的 ─────────────────────────

test('★★ 真跑（不注入）：runEvidenceCommand 把 stdout / stderr 分开带回来', async () => {
  // ★ 真跑一个**真的会同时写两路输出并退出 3** 的脚本。
  //   不用 `node -e "…"`：那层引号在 Windows 的 cmd.exe 里会被吃掉（本条用例自己踩过），
  //   用「绝对路径脚本文件」才是跨平台稳的写法。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-evidence-'));
  try {
    const script = path.join(dir, 'probe.mjs');
    fs.writeFileSync(
      script,
      "process.stdout.write('OUT-A');\nprocess.stderr.write('ERR-B');\nprocess.exit(3);\n",
      'utf8',
    );
    const result = await runEvidenceCommand(`node "${script}"`);
    assert.equal(result.exitCode, 3, '★ 真实退出码是 3');
    assert.equal(result.stdout.includes('OUT-A'), true, `★ stdout 要单独拿到（实际 ${JSON.stringify(result.stdout)}）`);
    assert.equal(result.stderr.includes('ERR-B'), true, `★ stderr 要单独拿到（实际 ${JSON.stringify(result.stderr)}）`);
    assert.equal(
      result.stdout.includes('ERR-B'),
      false,
      '★★ 两路必须**分开**（stderr 不许串进 stdout，否则模型分不清谁在报错）',
    );
    assert.equal(result.failureKind, 'failed', '★ 命令真跑起来后返回非 0 → failed（不是 env）');
    assert.equal(result.envFailed, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── ⑥ 纯函数：evidenceOutputOf / truncateEvidenceOutput ──────────────────────

test('★★ t97：证据数组被**序列化成 JSON 字符串**传进来（真机真实形状）⇒ 同一条连交两次，第 2 次仍被直接退回', async () => {
  // ★ 为什么必须用这个形状：真机上模型把证据数组序列化成了 JSON 字符串
  //   （`'[{"kind":"command",…}]'`）⇒ 闸若拿**原始参数**算指纹，比的就是「字符串的指纹」，
  //   而账本存的是「还原后数组的指纹」⇒ 两份永不相等 ⇒ 闸永远不触发（t96 真机实测）。
  //   单测交的是数组形状 ⇒ 假绿。这条用例就是钉住「JSON 字符串形状也得认」。
  let runs = 0;
  const { ledger, defs } = await declaredLedger({
    runEvidence: async () => {
      runs += 1;
      return {
        exitCode: 2,
        stdout: '',
        stderr: 'boom',
        output: 'boom',
        failureKind: 'failed',
        envFailed: false,
        timedOut: false,
        errorCode: '',
      };
    },
  });
  const accept = toolOf(defs, 'goal_milestone');
  const query = toolOf(defs, 'goal_lifecycle');
  const evidence = JSON.stringify([{ kind: 'command', command: 'node --test test/x.test.mjs' }]);

  const first = await accept.execute({ action: 'accept', index: 1, evidence }, EXEC);
  assert.equal(first.ok, false, '★ 第一次是被拒');
  assert.equal(runs, 1, '★ 第一次真的执行了命令');

  const second = await accept.execute({ action: 'accept', index: 1, evidence }, EXEC);
  assert.equal(second.ok, false, '★★ 原样重交仍然不算完成');
  assert.equal(second.repeatEvidence, true, '★★ JSON 字符串形状也要判成 repeat-evidence（指纹要同口径）');
  assert.match(
    String(second.message),
    /没有执行命令、也没有调二审/u,
    '★★ 报文必须说清「没有执行命令、也没有调二审」',
  );
  assert.equal(runs, 1, '★★ 命令**不许再执行一次**');
  const entries = await ledger.history(EXEC.agent.session.id);
  assert.equal(
    entries.filter((entry) => entry.kind === 'reject').length,
    1,
    '★★ 不许再多写一条 reject',
  );
  const status = await query.execute({ action: 'status' }, EXEC);
  assert.equal(status.deviations.length, 0, '★★ 未到上限 ⇒ 不新增偏差单');
});

test('★ evidenceOutputOf：分开输出照搬；只有合并 output 时退回它；空就明说 (无输出)', () => {
  const split = evidenceOutputOf({ stdout: 'o1', stderr: 'e1' });
  assert.equal(split.stdout, 'o1');
  assert.equal(split.stderr, 'e1');
  assert.match(split.text, /stdout：o1/u);
  assert.match(split.text, /stderr：e1/u);

  const merged = evidenceOutputOf({ output: 'merged-both' });
  assert.equal(merged.stderr, 'merged-both', '★ 老形状（只有 output）要退回它，不能丢');
  assert.equal(merged.stdout, '', '★ 但要如实说 stdout 是空的');

  const empty = evidenceOutputOf({});
  assert.match(empty.text, /\(无输出\)/u, '★ 真的没有输出就明说，不许假装有');

  const short = truncateEvidenceOutput('abc', 10);
  assert.equal(short.truncated, false);
  assert.equal(short.text, 'abc');
  const long = truncateEvidenceOutput('y'.repeat(50), 20);
  assert.equal(long.truncated, true);
  assert.match(long.text, /中间省略/u);
});

// ── ⑦ 账本层兜底：任何分支都不许把「非 0 退出码」落成「已勾选」 ──────────────

test('★★ 账本层兜底：checked=true 且 exitCode≠0 的 accept 条目会被账本直接拒绝', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const base = { goalId: 's-m5', revision: 0, at: Date.now(), kind: 'accept', by: 'model' };
  await assert.rejects(
    () => ledger.append({ ...base, accept: { index: 0, checked: true, text: 'x', evidence: 'node x', exitCode: 3 } }),
    /非 0/u,
    '★★ 非 0 退出码不许落成「已勾选」（哪怕调用方忘了校验）',
  );
  // 反证一：exitCode 0 → 通过。
  const okEntry = await ledger.append({
    ...base, accept: { index: 0, checked: true, text: 'x', evidence: 'node x', exitCode: 0 },
  });
  assert.equal(okEntry.kind, 'accept');
  // 反证二：用户亲自确认（by: 'user'）不受证据口径限制（权威高于证据）。
  const userEntry = await ledger.append({
    ...base, by: 'user', accept: { index: 1, checked: true, text: 'y', evidence: '', exitCode: -1 },
  });
  assert.equal(userEntry.accept.checked, true);
  // 反证三：面板写入形状没有 exitCode 字段 → 不受这条兜底限制。
  const panelEntry = await ledger.append({
    ...base, by: 'user', accept: { index: 2, checked: true, text: 'z' },
  });
  assert.equal(panelEntry.accept.checked, true);
});
