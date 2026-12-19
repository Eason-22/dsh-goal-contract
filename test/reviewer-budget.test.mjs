/**
 * 二审（验收员）的**总时长预算**：用户报障「二审老把别的会话卡死」。
 *
 * 根因（已用代码核实）：单次调用超时 15 秒 × 路线最多 2 条 × 每条最多重试 1 次
 * = 最坏 **60 秒**，而整次验收没有任何总预算 —— 这段最坏路径会把整条会话拖住。
 *
 * 修法：给整次评审一个硬预算（默认 20 秒）。到点立刻停手，按「未评审」降级，
 * 由 goal_accept 照旧记欠账、提示用户 —— 会话继续往下走，不再等。
 *
 * ⚠ 本文件不写命名辅助函数，一律用内联表达式与常量（口径同 tools.test.mjs）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { reviewMilestoneEvidence, CRITIC_DEFAULT_BUDGET_MS } from '../src/critic.js';

const QUIET = { warn() {}, info() {}, debug() {} };

test('★ 二审总预算：预算花完就停手，不再逐条路线重试（原来最坏 4 次 × 15 秒）', async () => {
  let calls = 0;
  // 假 LLM：每次都要 50ms 才回一句「不是 JSON」——足够把 20ms 的预算花光。
  const llm = {
    stream: () => (async function* generate() {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 50));
      yield { type: 'text-delta', text: '我不是 JSON' };
    })(),
  };

  const startedAt = Date.now();
  const review = await reviewMilestoneEvidence({
    milestone: 'M1 能过',
    evidence: 'node --version',
    exitCode: 0,
    output: 'v22.11.0',
    llm,
    // 单次超时给得很大（不该被用满），预算给小：一次调用就把预算花光。
    config: { timeoutMs: 5000, budgetMs: 20, fallback: { provider: 'fb', model: 'fb-model' } },
    logger: QUIET,
  });
  const elapsed = Date.now() - startedAt;

  assert.equal(calls, 1, '★ 预算用完后不再重试：只该调用 1 次（原来会 2 条路线 × 2 次 = 4 次）');
  assert.equal(review.degraded, true, '预算用尽 = 未评审（降级），不许当成通过');
  assert.match(String(review.reason), /预算/u, '理由里说清是总时长超预算');
  assert.ok(elapsed < 5000, `总耗时必须被预算卡住（实测 ${elapsed}ms），不许等 4 次超时`);
});

test('★ 截断加额重试也要守 120 秒总预算：第一次截断就把预算花光 ⇒ 不再加额重试', async () => {
  let calls = 0;
  const llm = {
    stream: () => (async function* generate() {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 50));
      yield { type: 'reasoning-delta', index: 0, text: '思考占满' };
      yield { type: 'finish', reason: { kind: 'max-tokens' } };
    })(),
  };
  const review = await reviewMilestoneEvidence({
    milestone: 'M1 能过', evidence: 'node --version', exitCode: 0, output: 'v22.11.0',
    llm, config: { timeoutMs: 5000, budgetMs: 20, fallback: { provider: 'fb', model: 'fb-model' } },
    logger: QUIET,
  });
  assert.equal(calls, 1, '★ 预算用完后截断也不再重试（不会从 2 次变更多）');
  assert.equal(review.degraded, true, '★ 仍是未评审');
  assert.match(String(review.reason), /预算/u, '★ 理由说清是总时长超预算');
});

test('★ 默认预算是有限值且不超过 120 秒（不许回到「最坏 4 次超时」）', () => {
  assert.ok(Number.isFinite(CRITIC_DEFAULT_BUDGET_MS), '默认预算必须是有限数字');
  assert.ok(
    CRITIC_DEFAULT_BUDGET_MS >= 30000,
    `默认预算 ${CRITIC_DEFAULT_BUDGET_MS}ms 要够啰嗦模型把话说完（≥30 秒）`,
  );
  assert.ok(
    CRITIC_DEFAULT_BUDGET_MS <= 120000,
    `默认预算 ${CRITIC_DEFAULT_BUDGET_MS}ms 不该超过 120 秒（那又会把会话拖住）`,
  );
});
