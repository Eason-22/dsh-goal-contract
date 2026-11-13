/**
 * LLM 二审的用例：正常结构化返回、非法 JSON 降级、无 llm 降级、节流生效。
 *
 * ⚠ 本文件**不写命名辅助函数**（图谱闸按「新增函数」授权，测试里的辅助函数
 *   也会被算成未授权的 fn_added）——一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CRITIC_DEFAULT_MODEL,
  CRITIC_DEFAULT_PROVIDER,
  CRITIC_DEFAULT_ROUNDS,
  CRITIC_VERDICTS,
  buildCriticSystemPrompt,
  buildCriticUserPrompt,
  createCriticGate,
  parseCriticVerdict,
  reviewMilestoneEvidence,
  reviewSoftSignal,
  signalFingerprint,
} from '../src/critic.js';

const CONTRACT = {
  objective: '做目标面板',
  allow: ['src/**'],
  deny: ['dist/**'],
  acceptance: ['测试通过'],
};

const SIGNAL = {
  rule: 'no-progress',
  detail: '距离上一次可核对的进展已经过去 6 轮（门槛 6 轮）。',
  tool: 'write_file',
  goalId: 's1',
};

test('二审：默认 provider / model / 节流轮数是写死的契约', () => {
  assert.equal(CRITIC_DEFAULT_PROVIDER, 'deepseek-account');
  assert.equal(CRITIC_DEFAULT_MODEL, 'deepseek-flash');
  assert.equal(CRITIC_DEFAULT_ROUNDS, 10);
  assert.deepEqual([...CRITIC_VERDICTS], ['none', 'soft', 'hard']);
});

test('提示词：system 带契约四段，user 带信号与动作摘要', () => {
  const system = buildCriticSystemPrompt(CONTRACT);
  assert.match(system, /目标漂移评审员/);
  assert.match(system, /做目标面板/);
  assert.match(system, /src\/\*\*/);
  assert.match(system, /dist\/\*\*/);
  assert.match(system, /"verdict":"none\|soft\|hard"/);
  assert.match(buildCriticSystemPrompt(null), /还没有目标契约/);

  const user = buildCriticUserPrompt(SIGNAL, ['写了 src/a.js']);
  assert.match(user, /no-progress/);
  assert.match(user, /写了 src\/a\.js/);
  assert.match(user, /请只回 JSON/);
});

test('信号指纹：同一信号（rule + detail）指纹相同', () => {
  assert.equal(signalFingerprint(SIGNAL), signalFingerprint({ ...SIGNAL }));
  assert.notEqual(signalFingerprint(SIGNAL), signalFingerprint({ ...SIGNAL, detail: '别的' }));
});

test('JSON 解析：纯 JSON / 带代码块围栏 / 非法 JSON / 非法 verdict', () => {
  assert.deepEqual(
    parseCriticVerdict('{"verdict":"soft","reason":"有点像","suggestion":"看一眼"}'),
    { verdict: 'soft', reason: '有点像', suggestion: '看一眼' },
  );
  assert.deepEqual(
    parseCriticVerdict('```json\n{"verdict":"hard","reason":"越界了","suggestion":"改契约"}\n```'),
    { verdict: 'hard', reason: '越界了', suggestion: '改契约' },
  );
  assert.equal(parseCriticVerdict('我看了一下，没问题'), null);
  assert.equal(parseCriticVerdict('{"verdict":"maybe"}'), null, 'verdict 不在允许集合里就不认');
  assert.equal(parseCriticVerdict(''), null);
});

test('二审：模型正常返回 → 结构化结论', async () => {
  const calls = [];
  const llm = {
    stream: (options) => {
      calls.push(options);
      return (async function* generator() {
        yield { type: 'text-delta', index: 0, text: '{"verdict":"soft","reason":"三轮没动文件","suggestion":"确认一下方向"}' };
        yield { type: 'finish', index: 0, reason: { kind: 'stop' } };
      }());
    },
  };
  const review = await reviewSoftSignal({ signal: SIGNAL, contract: CONTRACT, llm, logger: { warn() {}, info() {} } });
  assert.equal(review.verdict, 'soft');
  assert.equal(review.reason, '三轮没动文件');
  assert.equal(review.suggestion, '确认一下方向');
  assert.equal(review.degraded, false);
  assert.equal(review.model, CRITIC_DEFAULT_MODEL);
  assert.equal(review.provider, CRITIC_DEFAULT_PROVIDER);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].provider, CRITIC_DEFAULT_PROVIDER);
  assert.equal(calls[0].model, CRITIC_DEFAULT_MODEL);
  assert.match(calls[0].system, /目标漂移评审员/);
  assert.equal(calls[0].messages[0].role, 'user');
});

test('二审：provider / model 可配', async () => {
  const calls = [];
  const llm = {
    stream: (options) => {
      calls.push(options);
      return (async function* generator() {
        yield { type: 'text-delta', index: 0, text: '{"verdict":"none","reason":"","suggestion":""}' };
      }());
    },
  };
  const review = await reviewSoftSignal({
    signal: SIGNAL,
    contract: CONTRACT,
    llm,
    config: { provider: 'my-provider', model: 'my-model' },
    logger: { warn() {}, info() {} },
  });
  assert.equal(calls[0].provider, 'my-provider');
  assert.equal(calls[0].model, 'my-model');
  assert.equal(review.provider, 'my-provider');
  assert.equal(review.model, 'my-model');
});

test('二审：非法 JSON → 降级为 none（不判罪）且记 warn', async () => {
  const warns = [];
  const llm = {
    stream: () => (async function* generator() {
      yield { type: 'text-delta', index: 0, text: '我觉得可能有点问题吧' };
    }()),
  };
  const review = await reviewSoftSignal({
    signal: SIGNAL,
    contract: CONTRACT,
    llm,
    logger: { warn: (...args) => warns.push(args.join(' ')), info() {} },
  });
  assert.equal(review.verdict, 'none');
  assert.equal(review.degraded, true);
  assert.match(review.reason, /合法 JSON/);
  assert.ok(warns.some((line) => /合法 JSON/.test(line)), '要记一条 warn');
});

test('二审：模型报错误 / 调用抛错 → 降级为 none，绝不抛错', async () => {
  const errored = await reviewSoftSignal({
    signal: SIGNAL,
    contract: CONTRACT,
    llm: {
      stream: () => (async function* generator() {
        yield { type: 'finish', index: 0, reason: { kind: 'error', failure: { message: '上游 503' } } };
      }()),
    },
    logger: { warn() {}, info() {} },
  });
  assert.equal(errored.verdict, 'none');
  assert.equal(errored.degraded, true);
  assert.match(errored.reason, /上游 503/);

  const thrown = await reviewSoftSignal({
    signal: SIGNAL,
    contract: CONTRACT,
    llm: { stream: () => { throw new Error('适配器炸了'); } },
    logger: { warn() {}, info() {} },
  });
  assert.equal(thrown.verdict, 'none');
  assert.equal(thrown.degraded, true);
  assert.match(thrown.reason, /适配器炸了/);
});

test('二审：没有 llm 服务 → 降级为 none，记 warn，不抛错', async () => {
  const warns = [];
  const review = await reviewSoftSignal({
    signal: SIGNAL,
    contract: CONTRACT,
    llm: null,
    logger: { warn: (...args) => warns.push(args.join(' ')), info() {} },
  });
  assert.equal(review.verdict, 'none');
  assert.equal(review.degraded, true);
  assert.match(review.reason, /没有 llm 服务/);
  assert.ok(warns.length > 0, '要记一条 warn');
});

test('节流：同会话每 N 轮最多一次；同一指纹不重复调用', () => {
  const gate = createCriticGate({ rounds: 10 });
  assert.deepEqual(gate.allow({ goalId: 's1', fingerprint: 'a', round: 0 }), { allowed: true, reason: 'ok' });
  assert.equal(gate.allow({ goalId: 's1', fingerprint: 'b', round: 5 }).allowed, false, '第 5 轮还没到 10 轮');
  assert.equal(gate.allow({ goalId: 's1', fingerprint: 'b', round: 5 }).reason, 'throttled');
  assert.equal(gate.allow({ goalId: 's1', fingerprint: 'a', round: 20 }).reason, 'duplicate-fingerprint', '同一指纹不重复送审');
  assert.equal(gate.allow({ goalId: 's1', fingerprint: 'b', round: 20 }).allowed, true, '过了 10 轮就放行');
  assert.equal(gate.allow({ goalId: 's2', fingerprint: 'b', round: 20 }).allowed, true, '节流是按会话算的');
});

test('节流：轮数可配，默认 10', () => {
  const gate = createCriticGate();
  assert.equal(gate.allow({ goalId: 's1', fingerprint: 'a', round: 0 }).allowed, true);
  assert.equal(gate.allow({ goalId: 's1', fingerprint: 'b', round: 9 }).allowed, false);
  assert.equal(gate.allow({ goalId: 's1', fingerprint: 'b', round: 10 }).allowed, true);

  const tight = createCriticGate({ rounds: 2 });
  assert.equal(tight.allow({ goalId: 's1', fingerprint: 'a', round: 0 }).allowed, true);
  assert.equal(tight.allow({ goalId: 's1', fingerprint: 'b', round: 1 }).allowed, false);
  assert.equal(tight.allow({ goalId: 's1', fingerprint: 'b', round: 2 }).allowed, true);
});

// ── t35：opencode-go 这类 provider 会**严格校验** sessionId（缺了报 MissingSessionID）。
//   口径：**传了就带、没传就不带这个键**（不是 undefined、不是空串 —— 别给 provider 传空串）。
test('★★ t35：二审传了 sessionId → llm.stream 收到它；没传就不带这个键', async () => {
  const calls = [];
  const llm = {
    stream: (options) => {
      calls.push(options);
      return (async function* generator() {
        yield { type: 'text-delta', index: 0, text: '{"verdict":"soft","reason":"像是在绕路","suggestion":"看一眼"}' };
      }());
    },
  };
  const withId = await reviewSoftSignal({
    signal: SIGNAL,
    contract: CONTRACT,
    llm,
    sessionId: 'session-abc-123',
    logger: { warn() {}, info() {} },
  });
  assert.equal(calls[0].sessionId, 'session-abc-123', '★ 传了就必须原样带过去');
  assert.equal(withId.degraded, false, '★ 带了 sessionId 照常出结论（不降级）');

  const without = await reviewSoftSignal({
    signal: SIGNAL,
    contract: CONTRACT,
    llm,
    logger: { warn() {}, info() {} },
  });
  assert.equal('sessionId' in calls[1], false, '★ 没传就不带这个键（不是 undefined、不是空串）');
  assert.equal(without.degraded, false, '★ 没有 sessionId 也照常出结论（不抛错、不降级）');
});

test('★★ t35：验收员（里程碑证据）同样带 sessionId；没传就不带这个键', async () => {
  const calls = [];
  const llm = {
    stream: (options) => {
      calls.push(options);
      return (async function* generator() {
        yield { type: 'text-delta', index: 0, text: '{"verdict":"pass","reason":"证据充分"}' };
      }());
    },
  };
  const withId = await reviewMilestoneEvidence({
    milestone: '甲-1',
    acceptanceTitle: '甲',
    evidence: 'exit 0',
    exitCode: 0,
    contract: CONTRACT,
    llm,
    sessionId: 'session-abc-123',
    logger: { warn() {}, info() {} },
  });
  assert.equal(calls[0].sessionId, 'session-abc-123', '★ 验收员也要带上会话 id');
  assert.equal(withId.degraded, false, '★ 带了 sessionId 照常出结论（不降级）');

  const without = await reviewMilestoneEvidence({
    milestone: '甲-1',
    acceptanceTitle: '甲',
    evidence: 'exit 0',
    exitCode: 0,
    contract: CONTRACT,
    llm,
    logger: { warn() {}, info() {} },
  });
  assert.equal('sessionId' in calls[1], false, '★ 没传就不带这个键（不是 undefined、不是空串）');
  assert.equal(without.degraded, false, '★ 没有 sessionId 也照常出结论（不抛错、不降级）');
});
