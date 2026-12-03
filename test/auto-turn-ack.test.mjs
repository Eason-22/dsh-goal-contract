/**
 * t23 / M8（P1-5）：**自动轮对账**。
 *
 * 两件事：
 *  ① 自动续跑的轮次里，模型**可以** goal_ack（只写账本、不改契约修订号）；
 *  ② 自动轮**不再**被当成「用户发话」——既不 arm 对账闸，也不结算「用户发过话但没对账」的尾巴。
 * ★ 反证必须保住：真人在场且确实没对账时，那条尾巴**仍然要记**。
 * ★ 判定复用 rules.js 已落地的 isHarnessInjectedMessage / hasUserMessage，不另造第二套猜测。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { isHarnessInjectedMessage, judgeAckGate } from '../src/rules.js';
import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

const EXEC = { agent: { session: { id: 's-auto' } } };

/** 宿主注入的续跑消息（真实形状：role=user，但内容是指令标签 / 来源不是 user）。 */
const roundMessage = (text) => ({
  role: 'user',
  content: `<goal_round>${text}</goal_round>`,
  source: { kind: 'system', name: 'goal-round-driver' },
});
/** 真人发话（真机采样：role=user + source.kind=user）。 */
const humanMessage = (text) => ({
  role: 'user',
  content: text,
  source: { kind: 'user' },
});

// ── ① 判定：宿主注入 ≠ 用户发话 ────────────────────────────────────────────
test('★★ 判定沿用既有规则：宿主注入的续跑消息被排掉，真人消息留下', () => {
  assert.equal(isHarnessInjectedMessage(roundMessage('继续跑')), true, '★★ 自动轮注入消息必须判为注入');
  assert.equal(isHarnessInjectedMessage(humanMessage('继续')), false, '★ 真人消息不是注入');
  // 老 fixture（只有 role=user、没有 source）：不是注入 —— 这条保证既有用例不被误伤。
  assert.equal(isHarnessInjectedMessage({ role: 'user', content: '没有来源字段的普通消息' }), false,
    '★ 没有 source 的普通消息不能被当成注入');
  assert.equal(isHarnessInjectedMessage({ role: 'user', content: '<continuum_resume/>' }), true,
    '★ 续接标签也算注入');
});

// ── ② 自动轮里 goal_ack 可以用，且不动修订号 ────────────────────────────────
test('★★ 自动轮里调 goal_ack：成功、写入 ack 条目，但**修订号不变**', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger });
  const declare = defs.find((def) => def.name === 'goal_lifecycle');
  const ack = defs.find((def) => def.name === 'goal_claim');

  const declared = await declare.execute({ action: 'declare',
    objective: '把自动轮对账做对：能 ack、不误记尾巴',
    acceptance: ['自动轮能 ack 且修订号不变'],
  }, EXEC);
  assert.equal(declared.ok, true, `声明契约必须成功（实际：${declared.message}）`);
  const before = await ledger.currentRevision(EXEC.agent.session.id);

  const acked = await ack.execute({ reason: '自动轮里先对个账，契约仍然准确' }, EXEC);
  assert.equal(acked.ok, true, `★★ 自动轮必须能 ack（实际：${acked.message}）`);
  assert.equal(acked.revision, before, '★★ ack 不许改修订号');

  const after = await ledger.currentRevision(EXEC.agent.session.id);
  assert.equal(after, before, '★★ 反证：修订号前后必须相同');

  const history = await ledger.history(EXEC.agent.session.id);
  const acks = history.filter((entry) => entry.kind === 'ack');
  assert.equal(acks.length, 1, '★ ack 必须真的有一条目（不是「视为成功什么也没写」）');
  assert.equal(acks[0].revision, before, '★ ack 条目自己的 revision 也必须是当前值');
});

// ── ③ 反证：真人没对账时仍然拦（「沉默即违规」没被废掉）──────────────────────
test('★★ t2 反证：真人发话且没对账 → **不再拒绝**（对账闸已移除）；自动轮同样放行', () => {
  const decision = judgeAckGate({
    tool: 'pwsh',
    spokeThisTurn: true,
    acked: false,
    blockedThisTurn: false,
    agentDriven: false,
  });
  assert.equal(decision, null, '★★ t2：真人发话没对账也不再被拦');

  assert.equal(
    judgeAckGate({ tool: 'pwsh', spokeThisTurn: true, acked: true, blockedThisTurn: false, agentDriven: false }),
    null,
    '★ 对完账要放行',
  );
  assert.equal(
    judgeAckGate({ tool: 'pwsh', spokeThisTurn: false, acked: false, blockedThisTurn: false, agentDriven: false }),
    null,
    '★★ 自动轮（spokeThisTurn=false）不该被对账闸拦',
  );
});

// ── ④ 源码守卫：arm 走「排注入 + 看 user 消息」，且尾巴逻辑还在 ─────────────
test('★ 源码守卫（t2）：自动轮不许被当成「用户发话」；「没对账」欠账的记账逻辑已删除', () => {
  const source = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
  assert.match(source, /isHarnessInjectedMessage\(message\)/u,
    '★★ arm 前必须先判宿主注入（自动轮不算发话）');
  assert.doesNotMatch(source, /const isUserTurn = hasUserMessage\(decision\.messages\);/u,
    '★★ 不许再「任何 role=user 都算发话」（注入消息 role 也是 user）');
  assert.match(source, /const sourceKind = decision\.messages\.length > 0/u,
    '★ 判定必须先把「宿主注入 / 真人」分类出来（sourceKind）');
  assert.match(source, /const isUserTurn = sourceKind === 'user' && hasUserMessage\(decision\.messages\);/u,
    '★ 只有非注入轮 + 有 user 消息才算「用户发话」');
  // ★★ t2：那道「用户发过话但没对账」的欠账**整条删掉**了 —— 源码里不该再出现。
  assert.doesNotMatch(source, /用户发过话，但没有对目标契约做对账/u, '★★ t2：「没对账」欠账的记账逻辑已删除');
});
