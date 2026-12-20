/**
 * 里程碑验收员的**自动超时 / 总时长预算已取消**（2026-12-20 用户拍板；0.5.7 起走固定 reviewer 子代理）。
 *
 * 新设计（0.5.7）：
 *   · 里程碑验收员 = 每会话固定的具名 reviewer 子代理（controller.review({ parent, prompt, signal? })）；
 *     控制器与 critic.js 都不设任何自动超时 / 总时长预算 / 截断预算 —— 不再建 AbortController 或定时器；
 *     再慢也等它把话说完；旧调用方残留的 config.timeoutMs / config.budgetMs 对这一路不再生效；
 *   · 但**调用方显式传入的取消信号（signal）仍要能中止**（原样透传给固定验收员），
 *     且被取消 ⇒ degraded（未评审）、不算通过；
 *   · 共享配置的 timeoutMs 仍照旧作用于软信号二审 / 问句卡审批二审（这两条旧路径不改）。
 *
 * ⚠ 本文件不写命名辅助函数，一律用内联表达式与常量（口径同 tools.test.mjs）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import * as critic from '../src/critic.js';
import { reviewMilestoneEvidence, reviewSoftSignal, reviewAskDecision } from '../src/critic.js';

const QUIET = { warn() {}, info() {}, debug() {} };

test('★ 固定验收员不受 config.timeoutMs / budgetMs 限制：再慢也等它说完（不自设定时器）', async () => {
  const calls = [];
  const reviewer = {
    async review(request) {
      calls.push(request);
      await new Promise((resolve) => setTimeout(resolve, 120));
      return {
        ok: true, degraded: false, text: '{"verdict":"pass","reason":"慢但说完了"}', stopReason: 'completed', error: null,
        identity: { childId: 'child-1', name: 'reviewer', created: false, reused: true, coldRestore: true, persisted: true },
        messageId: 'm1', transport: 'send', aborted: false,
      };
    },
  };
  const startedAt = Date.now();
  const review = await reviewMilestoneEvidence({
    milestone: 'M1 能过',
    evidence: 'node --version',
    exitCode: 0,
    output: 'v22.11.0',
    reviewer,
    route: { provider: 'p', model: 'm' },
    // 故意把两个旧上限都设成 10ms：旧设计会在调用途中自动 abort。
    config: { timeoutMs: 10, budgetMs: 10 },
    logger: QUIET,
  });
  const elapsed = Date.now() - startedAt;

  assert.equal(calls.length, 1, '只该调用一次');
  assert.deepEqual(Object.keys(calls[0]).sort(), ['parent', 'prompt'],
    '★ 没有外部取消信号时，不给固定验收员传 signal / maxTokens / timeout / budget（不自建 AbortController）');
  assert.equal(review.degraded, false, '★ 慢但说完了就正常采纳（不再被 10ms 超时掐断）');
  assert.equal(review.verdict, 'pass');
  assert.equal(review.reason, '慢但说完了');
  assert.ok(elapsed >= 100, `★ 真的等满了 120ms（实测 ${elapsed}ms）`);
  assert.doesNotMatch(String(review.reason), /超时|预算/u);
});

test('★ 没有总预算 / 重试 / 兜底逻辑：慢且回非 JSON 的固定验收员只发一轮，直接未评审', async () => {
  let calls = 0;
  const reviewer = {
    async review() {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 30));
      return {
        ok: true, degraded: false, text: '我不是 JSON', stopReason: 'completed', error: null,
        identity: { childId: 'child-1', name: 'reviewer', created: false, reused: true, coldRestore: true, persisted: true },
        messageId: 'm1', transport: 'send', aborted: false,
      };
    },
  };
  const startedAt = Date.now();
  const review = await reviewMilestoneEvidence({
    milestone: 'M1 能过',
    evidence: 'node --version',
    exitCode: 0,
    output: 'v22.11.0',
    reviewer,
    route: { provider: 'p', model: 'm' },
    config: { timeoutMs: 5, budgetMs: 5, fallback: { provider: 'fb', model: 'fb-model' } },
    logger: QUIET,
  });
  const elapsed = Date.now() - startedAt;

  assert.equal(calls, 1, '★ 没有「预算用完就换模型」也没有重试：固定验收员只发一轮');
  assert.equal(review.degraded, true, '★ 没给出合法结论 ⇒ 未评审（不许当成通过）');
  assert.equal(review.provider, 'p', '★ 没有切到 fallback 模型（换模型 = 换人）');
  assert.equal(review.model, 'm');
  assert.doesNotMatch(String(review.reason), /预算/u, '★ 理由里不许再出现「预算」');
  assert.ok(elapsed >= 25, `★ 没有在 5ms 处被自动掐断（实测 ${elapsed}ms）`);
});

test('★ 旧设计的额度 / 预算常量已删除（不是一个换了名字还活着的上限）', () => {
  assert.equal('CRITIC_DEFAULT_BUDGET_MS' in critic, false, '★ CRITIC_DEFAULT_BUDGET_MS 已删');
  assert.equal('REVIEWER_MAX_TOKENS' in critic, false, '★ REVIEWER_MAX_TOKENS 已删');
  assert.equal('REVIEWER_MAX_TOKENS_BOOSTED' in critic, false, '★ REVIEWER_MAX_TOKENS_BOOSTED 已删');
  assert.equal('RUBRIC_REVIEW_HISTORY_LIMIT' in critic, false, '★ RUBRIC_REVIEW_HISTORY_LIMIT 已删');
  assert.equal('RUBRIC_HISTORY_EVIDENCE_MAX' in critic, false, '★ RUBRIC_HISTORY_EVIDENCE_MAX 已删');
  assert.equal('CRITIC_DEFAULT_TIMEOUT_MS' in critic, true, '对照：软信号二审的默认超时仍在（旧用途不改）');
});

test('★ 外部用户取消：signal 原样透传给固定验收员；被取消 ⇒ degraded（未评审）', async () => {
  const controller = new AbortController();
  const calls = [];
  const reviewer = {
    review(request) {
      calls.push(request);
      return new Promise((resolve) => {
        request.signal.addEventListener('abort', () => resolve({
          ok: false, degraded: true, text: '{"verdict":"pass","reason":"看似够', stopReason: 'aborted',
          error: '评审已取消（等待验收员子代理结果时外部取消）',
          identity: { childId: 'child-1', name: 'reviewer', created: false, reused: true, coldRestore: true, persisted: true },
          messageId: 'm-cancel', transport: 'send', aborted: true,
        }), { once: true });
      });
    },
  };
  setTimeout(() => controller.abort(), 30);
  const startedAt = Date.now();
  const review = await reviewMilestoneEvidence({
    milestone: 'M1 能过',
    evidence: 'node --version',
    exitCode: 0,
    output: 'v22.11.0',
    reviewer,
    route: { provider: 'p', model: 'm' },
    signal: controller.signal,
    config: { fallback: { provider: 'fb', model: 'fb-model' } },
    logger: QUIET,
  });
  const elapsed = Date.now() - startedAt;

  assert.equal(calls.length, 1, '★ 取消后立刻停手：不重试、不换兜底');
  assert.equal(calls[0].signal, controller.signal, '★ 外部 signal 原样传给固定验收员（控制器据此中止/中断子代理）');
  assert.equal(review.degraded, true, '★★ 被取消 ⇒ degraded（未评审），绝不算通过');
  assert.match(String(review.reason), /取消/u, `★ 理由要说清是用户取消（实际：${review.reason}）`);
  assert.ok(elapsed < 2000, `★ 取消要能及时结束（实测 ${elapsed}ms）`);
});

test('★ 已经取消的 signal：一次固定验收员调用都不发，直接 degraded（未评审）', async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  const reviewer = {
    async review() {
      calls += 1;
      return { ok: true, degraded: false, text: '{"verdict":"pass"}', stopReason: 'completed', error: null, identity: null, messageId: 'm', transport: 'send', aborted: false };
    },
  };
  const review = await reviewMilestoneEvidence({
    milestone: 'M1 能过', evidence: 'node --version', exitCode: 0, output: 'v22.11.0',
    reviewer, route: { provider: 'p', model: 'm' }, signal: controller.signal, logger: QUIET,
  });
  assert.equal(calls, 0, '★ 已取消就不再调用验收员子代理');
  assert.equal(review.degraded, true, '★ 未评审');
  assert.match(String(review.reason), /取消/u);
});

test('★ 共享配置的 timeoutMs 仍作用于软信号二审与问句卡审批二审（其他路径的限制没被改坏）', async () => {
  const hangingLlm = {
    stream: (options) => (async function* generate() {
      await new Promise((_, reject) => {
        options.signal.addEventListener('abort', () => reject(new Error('aborted by timeout')), { once: true });
      });
    })(),
  };
  const startedAt = Date.now();
  const soft = await reviewSoftSignal({
    signal: { rule: 'no-progress', detail: '6 轮没进展', tool: 'write_file', goalId: 's1' },
    contract: { objective: '做 A', allow: ['src/**'], deny: [], acceptance: ['测试通过'] },
    llm: hangingLlm,
    config: { timeoutMs: 40 },
    logger: QUIET,
  });
  assert.equal(soft.degraded, true, '★ 软信号二审仍被 timeoutMs 掐断并按 none 降级');
  assert.equal(soft.verdict, 'none');

  const ask = await reviewAskDecision({
    classification: { class: 'askable', rule: 'path-not-allowed', reason: '写操作路径不在允许范围' },
    contract: { objective: '做 A', allow: ['src/**'], deny: [], acceptance: ['测试通过'] },
    llm: hangingLlm,
    config: { timeoutMs: 40 },
    logger: QUIET,
  });
  assert.equal(ask.degraded, true, '★ 问句卡审批二审仍被 timeoutMs 掐断并按「建议不问」降级');
  assert.equal(ask.decision, 'no-ask');
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed < 3000, `★ 两条旧路径的超时仍然生效（实测 ${elapsed}ms）`);
});
