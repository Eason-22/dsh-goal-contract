/**
 * 甲方案④（2026-11-23 用户拍板）：**结构化声明 + 机器核对前置**。
 *
 * 契约口径：goal_accept 证据支持命令/文件/记录/语义四类声明，
 * 机器可核项先核、全过才调语义评审。
 *
 * 实现口径（施工单 #86）：
 *   ① record 声明 = 账本里存在含指定文字的记录（宿主拿账本序列化文本逐字找，机器可核）；
 *   ② semantic 声明 = 带 claim 的待判断言（进二审 evidence 栏标「语义断言（待判）」，
 *      label 自述照旧不进验收员输入 —— 报告隔离不回退）；
 *   ③ claim 只许 kind=semantic 用，其它 kind 带 claim 直接拒；
 *   ④ 有语义声明但没配验收员 = 不放行（语义断言只能由验收员判，机器不许代过）。
 *
 * ⚠ 本文件**不写命名辅助函数**（口径同 tools.test.mjs）——一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/structured-claims.test.mjs' });

const EXEC = { agent: { session: { id: 's-sc' } } };

test('★ 四类声明：goal_accept 证据支持命令/文件/记录/语义四类声明（机器全过 + 验收员过 → 记完成）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const captured = [];
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    reviewEvidence: async (input) => {
      captured.push(input);
      return { verdict: 'pass', reason: '事实齐了', degraded: false };
    },
  });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare', objective: '做 A', acceptance: ['A 真的能跑'] }, EXEC);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'structured-claims-'));
  const doc = path.join(dir, '交付物.md');
  fs.writeFileSync(doc, '结论：根因是缓存键没带租户维度。', 'utf8');
  try {
    const result = await named('goal_milestone').execute({ action: 'accept',
      index: 1,
      evidence: [
        { kind: 'command', command: 'node --version' },
        { kind: 'file', path: doc, expectContains: '缓存键没带租户维度' },
        { kind: 'record', expectContains: '做 A' },
        { kind: 'semantic', claim: '根因是缓存键没带租户维度' },
      ],
    }, EXEC);
    assert.equal(result.ok, true, '四类声明一条不落、机器全过 + 验收员通过 → 记完成');
    assert.deepEqual(
      (result.evidenceResults ?? []).map((one) => one.kind),
      ['command', 'file', 'record', 'semantic'],
      '四类声明各自给出分项结论、kind 各归各',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('★ 机器可核项先核：机器项（命令）没过 → 语义评审一次都不调（不白烧验收员）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  let reviewCalls = 0;
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    reviewEvidence: async () => {
      reviewCalls += 1;
      return { verdict: 'pass', reason: '不该走到这', degraded: false };
    },
  });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare', objective: '做 B', acceptance: ['B 真的能跑'] }, EXEC);

  const result = await named('goal_milestone').execute({ action: 'accept',
    index: 1,
    evidence: [
      { kind: 'command', command: 'node definitely-not-exist-xyz.mjs' },
      { kind: 'semantic', claim: '一句断言' },
    ],
  }, EXEC);
  assert.equal(result.ok, false, '机器项（命令）失败 → 整体拒');
  assert.equal(reviewCalls, 0, '机器可核项先核、没过就退回：语义评审一次都不调');
});

test('★ 全过才调语义评审：机器项全过 → 验收员恰好一次，语义断言进 evidence 栏标「语义断言（待判）」', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const captured = [];
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    reviewEvidence: async (input) => {
      captured.push(input);
      return { verdict: 'pass', reason: '事实齐了', degraded: false };
    },
  });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare', objective: '做 C', acceptance: ['C 真的能跑'] }, EXEC);

  const result = await named('goal_milestone').execute({ action: 'accept',
    index: 1,
    evidence: [
      { kind: 'command', command: 'node --version' },
      {
        kind: 'semantic',
        claim: '根因是缓存键没带租户维度',
        label: '自述：我已确认全部通过 SELF_REPORT_MARKER',
      },
    ],
  }, EXEC);
  assert.equal(result.ok, true, '机器全过 + 验收员过 → 记完成');
  assert.equal(captured.length, 1, '全过才调语义评审：验收员恰好调一次');
  assert.match(
    String(captured[0].evidence ?? ''),
    /语义断言（待判）：根因是缓存键没带租户维度/u,
    '语义断言进二审 evidence 栏当断言交验收员判',
  );
  assert.doesNotMatch(
    JSON.stringify(captured[0]),
    /SELF_REPORT_MARKER/u,
    'label 自述照旧不进验收员输入（报告隔离不回退）',
  );
});

test('★ 记录声明机器核对：账本里有那段记录 → 过；账本里没有 → 拒并点名缺哪段', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    reviewEvidence: async () => ({ verdict: 'pass', reason: '事实齐了', degraded: false }),
  });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare', objective: '做 C2', acceptance: ['C2-1 能过', 'C2-2 也能过'] }, EXEC);

  const good = await named('goal_milestone').execute({ action: 'accept',
    index: 1,
    evidence: [{ kind: 'record', expectContains: '做 C2' }],
  }, EXEC);
  assert.equal(good.ok, true, '账本里有那段记录 → 过（机器核对账本）');

  const bad = await named('goal_milestone').execute({ action: 'accept',
    index: 2,
    evidence: [{ kind: 'record', expectContains: '账本里绝不会有这段话' }],
  }, EXEC);
  assert.equal(bad.ok, false, '账本里没有那段记录 → 拒');
  assert.match(
    String(bad.message ?? ''),
    /账本里没有「账本里绝不会有这段话」/u,
    '逐条点名缺的是哪段记录',
  );
});

test('★ claim 只许 kind=semantic 用：命令条目夹带 claim → 直接拒（不给自述冒充证据留门）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    reviewEvidence: async () => ({ verdict: 'pass', reason: '不该走到这', degraded: false }),
  });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare', objective: '做 D', acceptance: ['D 真的能跑'] }, EXEC);

  const result = await named('goal_milestone').execute({ action: 'accept',
    index: 1,
    evidence: [{ kind: 'command', command: 'node --version', claim: '夹带的断言' }],
  }, EXEC);
  assert.equal(result.ok, false, '命令条目夹带 claim → 直接拒');
  assert.match(String(result.message ?? ''), /claim 只许 kind=semantic/u, '拒绝理由点名 claim 越界');
});

test('★ 语义声明没配验收员 = 不放行（语义断言只能由验收员判，机器不许代过）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  // ★ 刻意不配 reviewEvidence —— 语义断言没有验收员判就该拦住
  const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare', objective: '做 E', acceptance: ['E 真的能跑'] }, EXEC);

  const result = await named('goal_milestone').execute({ action: 'accept',
    index: 1,
    evidence: [{ kind: 'semantic', claim: '一句没有机器证据的断言' }],
  }, EXEC);
  assert.equal(result.ok, false, '语义断言没有验收员判 → 不许落完成');
  assert.match(String(result.message ?? ''), /没配验收员/u, '拒绝理由点名没配验收员');
});
