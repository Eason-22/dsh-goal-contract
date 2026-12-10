/**
 * 甲方案②（2026-11-23 用户拍板）：**报告隔离** —— 验收员只看宿主采集事实。
 *
 * 契约口径：reviewMilestoneEvidence 的输入只含宿主采集事实
 * （验收文案 + 命令 + 退出码 + 输出原文），**不含模型自述段落**。
 *
 * 堵的是哪个洞：证据条目上的 `label` 是**模型自由发挥的文字**
 * （完全可以写「我已确认全部通过」）——拼进二审输入就成了「自己给自己作证」。
 * 现在二审输入里只有：验收文案（milestone/contract）、命令（evidence）、
 * 退出码（exitCode）、输出原文（output）+ 会话标识（sessionId）；
 * label 只留在 evidenceResults 里给人看，**不进验收员输入**。
 *
 * ⚠ 本文件**不写命名辅助函数**（口径同 tools.test.mjs）——一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

const EXEC = { agent: { session: { id: 's-iso' } } };

test('★ 报告隔离（多证据）：验收员输入只含宿主采集事实（验收文案+命令+退出码+输出原文），不含模型自述 label', async () => {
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

  const result = await named('goal_milestone').execute({ action: 'accept',
    index: 1,
    evidence: [
      { kind: 'command', command: 'node --version', label: '自述：我已确认全部通过 SELF_REPORT_MARKER' },
      { kind: 'command', command: 'node --help', label: '自述：没有任何问题' },
    ],
  }, EXEC);
  assert.equal(result.ok, true, '对照：证据跑通 + 验收员通过 → 照常完成（隔离不误伤）');
  assert.equal(captured.length, 1, '验收员被调用一次');

  const input = captured[0];
  const all = JSON.stringify(input);
  // ★ 不含模型自述段落：自定义 label 的一个字都不许进验收员输入
  assert.doesNotMatch(all, /SELF_REPORT_MARKER/u, '自定义 label 不得进入验收员输入');
  assert.doesNotMatch(all, /自述/u, 'label 文本不得出现在验收员输入的任何字段');
  // ★ 只含宿主采集事实四类 + 契约/会话上下文，没有别的字段
  assert.deepEqual(
    Object.keys(input).sort(),
    ['contract', 'evidence', 'exitCode', 'milestone', 'output', 'sessionId'],
    '输入字段恰为：验收文案(milestone/contract) + 命令(evidence) + 退出码(exitCode) + 输出原文(output) + 会话标识',
  );
  // ★ 四类事实一个不少
  assert.match(String(input.milestone ?? ''), /A 真的能跑/u, '验收文案在输入里');
  assert.match(String(input.evidence ?? ''), /node --version/u, '命令在输入里');
  assert.equal(input.exitCode, 0, '退出码在输入里');
  assert.match(String(input.output ?? ''), /v\d/u, '输出原文（宿主采集的 node --version 真实输出）在输入里');
});

test('★ 报告隔离（单证据）：验收员输入同样只含宿主采集事实（验收文案+命令+退出码+输出原文），无自述', async () => {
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

  const result = await named('goal_milestone').execute({ action: 'accept', index: 1, evidence: 'node --version' }, EXEC);
  assert.equal(result.ok, true);
  assert.equal(captured.length, 1);

  const input = captured[0];
  assert.deepEqual(
    Object.keys(input).sort(),
    ['contract', 'evidence', 'exitCode', 'milestone', 'output', 'sessionId'],
    '输入字段恰为四类宿主事实 + 契约/会话上下文',
  );
  assert.match(String(input.milestone ?? ''), /A 真的能跑/u, '验收文案在输入里');
  assert.match(String(input.evidence ?? ''), /node --version/u, '命令在输入里');
  assert.equal(input.exitCode, 0, '退出码在输入里');
  assert.match(String(input.output ?? ''), /v\d/u, '输出原文在输入里');
});

test('★ 对照：模型自述 label 仍留在 evidenceResults（隔离只针对验收员输入，不丢给人看的留痕）', async () => {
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

  const result = await named('goal_milestone').execute({ action: 'accept',
    index: 1,
    evidence: [{ kind: 'command', command: 'node --version', label: 'SELF_REPORT_MARKER 留痕看' }],
  }, EXEC);
  assert.equal(result.ok, true);
  // label 还在给人看的返回值里（隔离的是「作证资格」，不是「留痕」）
  assert.match(
    JSON.stringify(result.evidenceResults ?? []),
    /SELF_REPORT_MARKER/u,
    'label 仍留在 evidenceResults（人看的留痕不受影响）',
  );
  // 但验收员输入里没有
  assert.doesNotMatch(JSON.stringify(captured[0] ?? {}), /SELF_REPORT_MARKER/u, '验收员输入里没有自述');
});
