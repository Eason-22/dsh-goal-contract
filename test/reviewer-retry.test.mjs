// 0.5.7：里程碑验收员改走每会话固定 reviewer 子代理 —— 旧的「同路线重试一次 / 主+兜底」随裸 llm.stream 路径删除。
//
// 新口径（用户拍板 A 方案）：
//   · 每次验收只给固定 reviewer 发一轮：有效 1 次 / 非 JSON 1 次 / 抛错 1 次；
//   · 非 JSON、抛错、子代理失败 ⇒ 直接 degraded（未评审），不重试、不换 config.fallback 的模型（换模型=换人）；
//   · 下一次验收仍交给同一个 reviewer 实例（身份由 reviewer-agent 控制器按父会话固定）；
//   · 任何一次请求都不带 maxTokens / timeout / budget（沿用 I2 去上限成果）。
import test from 'node:test';
import assert from 'node:assert/strict';

const { reviewMilestoneEvidence } = await import('../src/critic.js');

const noopLogger = { info() {}, warn() {}, debug() {}, error() {} };

const identity = {
  parentSessionId: 'lead-retry', childId: 'child-1', name: 'reviewer', label: '里程碑验收员',
  provider: 'spawn', presetId: 'dsh-goal-contract-reviewer',
  created: false, reused: true, coldRestore: true, persisted: true,
};

const makeReviewer = (replies, { throwAt = null } = {}) => {
  const calls = [];
  return {
    calls,
    async review(request) {
      calls.push(request);
      if (throwAt !== null && throwAt === calls.length) throw new Error('上游 503 unavailable');
      const reply = replies[Math.min(calls.length - 1, replies.length - 1)];
      return {
        ok: true, degraded: false, text: reply, stopReason: 'completed', error: null,
        identity, messageId: 'msg-1', transport: 'send', aborted: false,
      };
    },
  };
};

test('★ 固定验收员：第一次就合法 → 只发一轮；pass / insufficient 原样采纳', async () => {
  for (const [reply, expected] of [
    ['{"verdict":"pass","reason":"测试名与结论一致"}', 'pass'],
    ['{"verdict":"insufficient","reason":"缺测试名"}', 'insufficient'],
  ]) {
    const reviewer = makeReviewer([reply]);
    const result = await reviewMilestoneEvidence({
      milestone: '某条验收', evidence: 'node --test x.mjs', exitCode: 0, output: 'tests 1 pass 1 fail 0',
      reviewer, route: { provider: 'p', model: 'm' }, logger: noopLogger,
    });
    assert.equal(reviewer.calls.length, 1, '第一次成功就不该再发第二轮');
    assert.equal(result.degraded, false);
    assert.equal(result.verdict, expected);
    assert.equal(result.reason, JSON.parse(reply).reason);
    assert.deepEqual(Object.keys(reviewer.calls[0]).sort(), ['parent', 'prompt'], '★ 每轮只有 parent + prompt（不传 maxTokens/timeout/budget）');
  }
});

test('★ 固定验收员回非 JSON → 不重试：只发一轮，直接 degraded（未评审）', async () => {
  const reviewer = makeReviewer(['我认为这份证据是充分的，可以算完成。']);
  const result = await reviewMilestoneEvidence({
    milestone: '某条验收', evidence: 'node --test x.mjs', exitCode: 0, output: '',
    reviewer, route: { provider: 'p', model: 'm' }, logger: noopLogger,
  });
  assert.equal(reviewer.calls.length, 1, '★ 子代理非 JSON ⇒ 不再同路线重试一次（旧重试已随裸 llm 路径删除）');
  assert.equal(result.degraded, true, '如实降级，绝不假装通过');
  assert.match(String(result.reason), /不是合法 JSON/u, '理由要说清是什么问题');
  assert.match(String(result.reason), /没有经过有效评审/u);
});

test('★ 固定验收员抛错 → 不重试、不换模型：只发一轮，直接 degraded（未评审）', async () => {
  const reviewer = makeReviewer(['never'], { throwAt: 1 });
  const result = await reviewMilestoneEvidence({
    milestone: '某条验收', evidence: 'node --test x.mjs', exitCode: 0, output: '',
    reviewer, route: { provider: 'p', model: 'm' },
    config: { provider: 'p', model: 'm', fallback: { provider: 'f', model: 'fm' } },
    logger: noopLogger,
  });
  assert.equal(reviewer.calls.length, 1, '★ 抛错也只发一轮：不重试、不换兜底模型');
  assert.equal(result.degraded, true);
  assert.match(String(result.reason), /调用出错.*上游 503 unavailable/u);
  assert.match(String(result.reason), /没有经过有效评审/u);
  assert.equal(result.provider, 'p');
  assert.equal(result.model, 'm');
});

test('★ 配置了 fallback 也不换模型：固定验收员只发一轮，结果身份仍是 critic 配置的主路线', async () => {
  const reviewer = makeReviewer(['不是 JSON', '{"verdict":"pass","reason":"第二次合法"}']);
  const result = await reviewMilestoneEvidence({
    milestone: '某条验收', evidence: 'node --test x.mjs', exitCode: 0, output: '',
    reviewer, route: { provider: 'p', model: 'm' },
    config: { provider: 'p', model: 'm', fallback: { provider: 'f', model: 'fm' } },
    logger: noopLogger,
  });
  assert.equal(reviewer.calls.length, 1, '★ 没有「重试 + 兜底」：换模型 = 换人');
  assert.equal(result.degraded, true, '第一轮非 JSON ⇒ 未评审（不偷偷再问一次）');
  assert.equal(result.provider, 'p');
  assert.equal(result.model, 'm');
  for (const call of reviewer.calls) {
    assert.equal('maxTokens' in call, false, '★ 固定验收员请求从不带 maxTokens');
  }
});

test('★ 同一个 reviewer 控制器连续两轮验收：两轮都发给同一个身份；第二轮成功即采纳', async () => {
  const reviewer = makeReviewer(['不是 JSON', '{"verdict":"pass","reason":"新一轮证据够了"}']);
  const first = await reviewMilestoneEvidence({
    milestone: '某条验收', evidence: '第一轮证据', exitCode: 0, output: '',
    reviewer, route: { provider: 'p', model: 'm' }, logger: noopLogger,
  });
  assert.equal(first.degraded, true, '第一轮非 JSON ⇒ 未评审');
  const second = await reviewMilestoneEvidence({
    milestone: '某条验收', evidence: '第一轮证据', exitCode: 0, output: '',
    reviewer, route: { provider: 'p', model: 'm' }, logger: noopLogger,
  });
  assert.equal(reviewer.calls.length, 2, '两轮验收各发一轮（不是一次验收内重试）');
  assert.equal(second.degraded, false, '验收员恢复后同一份证据再交能通过');
  assert.equal(second.verdict, 'pass');
  assert.equal(second.reason, '新一轮证据够了');
  assert.ok(reviewer.calls[1].prompt.includes('第一轮证据'), '第二轮仍把同样的证据交给同一个 reviewer');
});

test('★ 固定验收员回带 ```json 围栏的合法结论也认（不必浪费第二轮）', async () => {
  const reviewer = makeReviewer(['```json\n{"verdict":"pass","reason":"ok"}\n```']);
  const result = await reviewMilestoneEvidence({
    milestone: '某条验收', evidence: 'node --test x.mjs', exitCode: 0, output: '',
    reviewer, route: { provider: 'p', model: 'm' }, logger: noopLogger,
  });
  assert.equal(reviewer.calls.length, 1, '解析器能剥围栏，不该因此重试');
  assert.equal(result.verdict, 'pass');
  assert.equal(result.degraded, false);
});
