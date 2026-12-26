/**
 * 里程碑5（防作假自检）：哨兵诱饵 + 变异自证。
 *
 * 契约口径：
 *   ① goal_accept 的证据核对里有一条**宿主自造**的哨兵（必然不通过）：
 *      它**不来自模型输入**、**不进 evidenceResults**、**不误伤正常提交**。
 *   ② 哨兵一旦**通过**（说明核对机制被篡改/失效）→ 本次验收直接作废，message 点名哨兵。
 *   ③ 变异自证：交假证据必须被拒 —— ①账本里根本没有的记录 ②文件里没有的那段文字。
 *
 * ★ 为什么要有哨兵（读代码看不出来的那个洞）：
 *   「交假证据必须被拒」这件事，光靠断言证明不了 —— 核对机制本身被改坏时，
 *   所有证据都会「通过」，而且看起来一切正常（灯是绿的、门是开的）。
 *   哨兵每次都跑一条**必然不通过**的记录声明：它通过了，就说明机制坏了。
 *
 * ⚠ 本文件**不写命名辅助函数**（口径同 tools.test.mjs）——一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildGoalToolDefinitions, EVIDENCE_SENTINEL_TOKEN } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/anti-fake.test.mjs' });

const EXEC = { agent: { session: { id: 's-af' } } };
// ★ 宿主自造的哨兵串：每个进程随机后缀（见 tools.js:678 的注释）。
//   用例必须用**导出常量本身**，不能硬编码字面量 —— 否则随机化后两边对不上。
const SENTINEL = EVIDENCE_SENTINEL_TOKEN;

test('★ 哨兵不误伤：正常提交照常通过（哨兵不进 evidenceResults、也不改变结论）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    reviewEvidence: async () => ({ verdict: 'pass', reason: '事实齐了', degraded: false }),
  });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare', objective: '做 AF', acceptance: ['AF-1 能过'] }, EXEC);

  const result = await named('goal_milestone').execute({ action: 'accept',
    index: 1,
    evidence: [
      { kind: 'command', command: 'node --version' },
      { kind: 'record', expectContains: '做 AF' },
    ],
  }, EXEC);
  assert.equal(result.ok, true, '正常证据全过 → 照常完成（哨兵不误伤）');
  assert.deepEqual(
    (result.evidenceResults ?? []).map((one) => one.kind),
    ['command', 'record'],
    'evidenceResults 只有模型声明的那两条：哨兵不占位置、不混进去',
  );
  assert.ok(
    !JSON.stringify(result).includes(SENTINEL),
    '哨兵项一个字节都不许出现在工具返回值里（不来自模型输入、不进 evidenceResults）',
  );
});

test('★ 哨兵抓篡改：账本文本里出现哨兵串 → 本次验收作废、message 点名哨兵', async () => {
  const base = createLedger(memoryLedgerPort());
  // ★ 注入一份「被动手脚」的账本读取：它返回的文本里**含哨兵串**。
  //   正常账本里永远没有这段字 → 它出现就说明核对机制或账本被动过 → 本次验收作废。
  const ledger = new Proxy(base, {
    get(target, prop) {
      if (prop === 'history') {
        return async (id, limit) => [
          ...(await target.history(id, limit)),
          { kind: 'declare', to: { objective: `做 AF2 ${SENTINEL}` } },
        ];
      }
      const value = target[prop];
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    reviewEvidence: async () => ({ verdict: 'pass', reason: '不该走到这', degraded: false }),
  });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare', objective: '做 AF2', acceptance: ['AF2-1 能过'] }, EXEC);

  const result = await named('goal_milestone').execute({ action: 'accept',
    index: 1,
    evidence: [{ kind: 'command', command: 'node --version' }],
  }, EXEC);
  assert.equal(result.ok, false, '哨兵通过 → 本次验收直接作废（不许落完成）');
  assert.match(
    String(result.message ?? ''),
    /哨兵检查失败：证据核对机制异常，本次验收作废/u,
    '拒绝理由点名哨兵',
  );
  // ★ 作废 = 不写完成记录（账本里没有 accept 条目）
  const history = await base.history('s-af');
  assert.equal(
    history.filter((entry) => entry.kind === 'accept').length,
    0,
    '★ 哨兵作废时这条里程碑**没有落完成**（账本里没有 accept）',
  );
});

test('★ 变异自证-记录：claim 一条账本里根本没有的记录 → 拒（拒因是证据本身、不是哨兵）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    reviewEvidence: async () => ({ verdict: 'pass', reason: '不该走到这', degraded: false }),
  });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare', objective: '做 AF3', acceptance: ['AF3-1 能过'] }, EXEC);

  const result = await named('goal_milestone').execute({ action: 'accept',
    index: 1,
    evidence: [{ kind: 'record', expectContains: '这段记录账本里从来没有' }],
  }, EXEC);
  assert.equal(result.ok, false, '账本里没有那段记录 → 拒');
  assert.match(
    String(result.message ?? ''),
    /账本里没有「这段记录账本里从来没有」/u,
    '逐条点名缺的是哪段记录',
  );
  assert.doesNotMatch(
    String(result.message ?? ''),
    /哨兵检查失败/u,
    '拒因是证据本身不对，不是哨兵（核对机制照常工作）',
  );
});

test('★ 变异自证-文件：file 证据不含 expectContains 那段文字 → 拒', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    reviewEvidence: async () => ({ verdict: 'pass', reason: '不该走到这', degraded: false }),
  });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare', objective: '做 AF4', acceptance: ['AF4-1 能过'] }, EXEC);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anti-fake-'));
  const doc = path.join(dir, '交付物.md');
  fs.writeFileSync(doc, '结论：根因是缓存键没带租户维度。', 'utf8');
  try {
    const result = await named('goal_milestone').execute({ action: 'accept',
      index: 1,
      evidence: [{ kind: 'file', path: doc, expectContains: '这句话文件里根本没有' }],
    }, EXEC);
    assert.equal(result.ok, false, '文件里没有那段文字 → 拒');
    assert.match(String(result.message ?? ''), /文件里没有/u, '拒绝理由点名文件里缺哪段');
    assert.doesNotMatch(
      String(result.message ?? ''),
      /哨兵检查失败/u,
      '拒因是证据本身不对，不是哨兵（核对机制照常工作）',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('★ 哨兵不来自模型输入：模型自述（label）里带哨兵串也不改变这次判定（哨兵查的是账本）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    reviewEvidence: async () => ({ verdict: 'pass', reason: '事实齐了', degraded: false }),
  });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare', objective: '做 AF5', acceptance: ['AF5-1 能过'] }, EXEC);

  const result = await named('goal_milestone').execute({ action: 'accept',
    index: 1,
    evidence: [{ kind: 'command', command: 'node --version', label: `自述 ${SENTINEL}` }],
  }, EXEC);
  assert.equal(result.ok, true, '模型自述里的哨兵串不改变本次判定（哨兵是宿主自造的、查的是账本）');
});
