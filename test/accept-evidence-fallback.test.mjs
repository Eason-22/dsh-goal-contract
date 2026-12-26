/**
 * task-21：**goal_accept 的 evidence 省略时，回落到契约里那条里程碑写的命令**。
 *
 * 缺口在写侧两处（读侧一直带着 evidence）：
 *   ① `src/tools.js` 构造 milestone 对象时把 evidence 丢了；
 *   ② evidence 的计算只认调用方**现传**的。
 * 于是模型在契约里明明给里程碑写了可核对的命令，goal_accept 还是要求它再传一遍。
 *
 * 本文件盯三条（对应任务单的 3 条验收）：
 *   ① 契约里里程碑写了 evidence，不传 evidence → 宿主真跑**契约那条**命令，退出码 0 才勾上；
 *   ② 显式传了 evidence → 优先用传的（契约那条不许跑）；
 *   ③ 两边都没有 → 仍失败，且失败文案与改前**逐字一致**（不许悄悄改口径）。
 *
 * ★ ①② 都用**真的跑命令**（临时目录里写脚本，跑完留 marker 文件），
 *   这样「跑的是哪条命令」是**磁盘上看得见的事实**，不是自报。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/accept-evidence-fallback.test.mjs' });

/** 按名字取工具。 */
const toolOf = (defs, name) => defs.find((def) => def.name === name);

/** 每个用例一个自己的会话 id —— goalId 就是会话 id，账本互不串。 */
const execOf = (sessionId) => ({ agent: { session: { id: sessionId } } });

/**
 * 造「已声明契约」的账本。
 *
 * @param {{sessionId: string, acceptance: any[]}} options
 */
async function declaredLedger({ sessionId, acceptance }) {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
  });
  const declared = await toolOf(defs, 'goal_lifecycle').execute({ action: 'declare', objective: '证据回落目标', acceptance },
    execOf(sessionId),
  );
  assert.equal(declared.ok, true, `声明契约必须成功（实际：${declared.message}）`);
  return { ledger, defs, exec: execOf(sessionId) };
}

/** 账本里「已勾选」的验收条（有没有记账的硬指标）。 */
const checkedEntries = async (ledger, sessionId) => (await ledger.history(sessionId))
  .filter((entry) => entry.kind === 'accept' && entry.accept?.checked === true);

/**
 * 造一条「真跑」的证据脚本：跑完在 marker 文件里留痕，并打印自己是谁。
 *
 * @param {string} dir 临时目录
 * @param {string} name 脚本名（也是它在 stdout 里自报的名字）
 * @param {string} marker 跑完要写的留痕文件
 * @returns {{script: string, command: string, marker: string}}
 */
function makeProbe(dir, name, marker) {
  const script = path.join(dir, `${name}.cjs`);
  fs.writeFileSync(script, [
    "const fs = require('node:fs');",
    `fs.writeFileSync(${JSON.stringify(marker)}, ${JSON.stringify(name)});`,
    `console.log(${JSON.stringify(`EVIDENCE-RAN:${name}`)});`,
    '',
  ].join('\n'), 'utf8');
  // Windows 的 cmd.exe 会吃掉 `node -e "…"` 的引号 —— 所以真跑一律用脚本文件 + 绝对路径。
  return { script, command: `node "${script}"`, marker };
}

/** 失败文案（改前逐字照抄 src/tools.js 里那条「必须带 evidence」的分支）。 */
const EXPECTED_FAILURE = '里程碑完成**必须带 evidence**：一条宿主能自己核对的断言——查文件内容用 {kind:"file"}、查账本用 {kind:"record"}、真跑程序才用 {kind:"command"}。'
  + '举不出可核对的证据就不算完成；如果是要撤销，请带 revoke:true + reason。'
  + '★ 如果是**用户本人当面确认**了这条已做到，请带 byUser:true（不用证据）。';

// ── ① 不传 evidence → 用契约里那条命令 ───────────────────────────────────────

test('★★ 契约里里程碑写了 evidence → 不传 evidence 时就用契约那条命令（宿主真跑）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-fallback-'));
  try {
    const contract = makeProbe(dir, 'contract', path.join(dir, 'contract-ran.txt'));
    const caller = makeProbe(dir, 'caller', path.join(dir, 'caller-ran.txt'));

    const sessionId = 's-fallback-contract';
    const { ledger, defs, exec } = await declaredLedger({
      sessionId,
      acceptance: [{
        title: '跑通测试套件',
        milestones: [{ id: 'm1', title: '里程碑一', evidence: contract.command }],
      }],
    });

    // ★ 关键：**不传 evidence**。
    const result = await toolOf(defs, 'goal_milestone').execute({ action: 'accept', index: 1, milestone: 'm1' }, exec);

    assert.equal(result.ok, true, `应该用契约里的命令跑通（实际：${result.message}）`);
    assert.equal(result.evidence, contract.command, '★★ 跑的命令必须是契约里那条');
    assert.equal(fs.existsSync(contract.marker), true, '★★ 契约那条命令必须真被宿主执行了');
    assert.equal(fs.existsSync(caller.marker), false, '★ 不该跑别的命令');

    const entries = await checkedEntries(ledger, sessionId);
    assert.equal(entries.length, 1, '★ 应该在账本里勾上这一条');
    assert.equal(entries[0].accept.evidence, contract.command, '★★ 账本里记的也是契约那条命令');
    assert.equal(entries[0].accept.exitCode, 0, '★ 退出码 0');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── ② 显式传 evidence → 优先用传的 ───────────────────────────────────────────

test('★★ 显式传了 evidence → 优先用传的（契约那条不许跑）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-fallback-'));
  try {
    const contract = makeProbe(dir, 'contract', path.join(dir, 'contract-ran.txt'));
    const caller = makeProbe(dir, 'caller', path.join(dir, 'caller-ran.txt'));

    const sessionId = 's-fallback-caller';
    const { ledger, defs, exec } = await declaredLedger({
      sessionId,
      acceptance: [{
        title: '跑通测试套件',
        milestones: [{ id: 'm1', title: '里程碑一', evidence: contract.command }],
      }],
    });

    const result = await toolOf(defs, 'goal_milestone').execute({ action: 'accept', index: 1, milestone: 'm1', evidence: caller.command },
      exec,
    );

    assert.equal(result.ok, true, `应该用传的那条命令跑通（实际：${result.message}）`);
    assert.equal(result.evidence, caller.command, '★★ 显式传的必须优先于契约里的');
    assert.equal(fs.existsSync(caller.marker), true, '★★ 传的那条命令必须真被宿主执行');
    assert.equal(fs.existsSync(contract.marker), false, '★ 契约那条不该跑');

    const entries = await checkedEntries(ledger, sessionId);
    assert.equal(entries.length, 1, '★ 应该在账本里勾上这一条');
    assert.equal(entries[0].accept.evidence, caller.command, '★★ 账本里记的也是传的那条命令');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── ③ 两边都没有 → 仍失败，文案逐字不变 ─────────────────────────────────────

test('★★ 两边都没有 evidence → 仍失败，且失败文案与改前逐字一致', async () => {
  const sessionId = 's-fallback-none';
  const { ledger, defs, exec } = await declaredLedger({
    sessionId,
    acceptance: [{
      title: '跑通测试套件',
      milestones: [{ id: 'm1', title: '没写证据的里程碑' }],
    }],
  });

  const result = await toolOf(defs, 'goal_milestone').execute({ action: 'accept', index: 1, milestone: 'm1' }, exec);

  assert.equal(result.ok, false, '★★ 没有证据就不许勾');
  assert.equal(result.status, 'error');
  assert.equal(result.message, EXPECTED_FAILURE, '★★ 失败文案必须与改前逐字一致');
  assert.equal((await checkedEntries(ledger, sessionId)).length, 0, '★ 失败不许记账');
});

// ── 工具说明：evidence 变成可省略 ───────────────────────────────────────────

test('★ 工具说明里写明 evidence 可省略（省略时用契约里该里程碑写的命令）', () => {
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger: createLedger(memoryLedgerPort()),
  });
  const dumped = JSON.stringify(toolOf(defs, 'goal_milestone').parameters);
  assert.match(dumped, /可省略：省略时用契约里该里程碑写的命令/u, '★★ 工具说明必须告诉模型 evidence 可以不传');
});
