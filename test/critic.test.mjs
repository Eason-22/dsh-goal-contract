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
  // ★★ t2（审批卡片第 3 层）：「要不要弹卡问用户」二审 —— **只产二值**。
  ASK_REVIEW_ASK,
  ASK_REVIEW_DECISIONS,
  ASK_REVIEW_NO_ASK,
  buildAskReviewSystemPrompt,
  buildAskReviewUserPrompt,
  parseAskReviewDecision,
  reviewAskDecision,
} from '../src/critic.js';
// ★★ t2：审批卡片闸的接线（危险类直接拒 / 越界 → 二审 → 交给用户）。
import { approvalCardDecision, decideApprovalCardAction } from '../src/index.js';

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

// ★★★ 2026-12-04（用户拍板「去掉冷静期」）：二审闸**不再拦任何东西** ——
//   ① 轮数限制（同会话每 N 轮最多送审一次）删了；
//   ② 指纹去重（同一份证据不重复送审）也删了。
//   原因：这两个条件命中 ⇒ `allowed:false` ⇒ 调用方直接 return ⇒ **这次证据根本没经过验收员**
//   （用户原话：「放行是不对的啊，要拒绝啊」「你这无脑放行不对啊」）。
//   ⇒ 现在**任何一次触发都真的送审**。
test('★ 二审闸不再节流：同一会话、同一指纹、同一轮连着两次都放行（都真的送审）', () => {
  const gate = createCriticGate();
  assert.deepEqual(gate.allow({ goalId: 's1', fingerprint: 'a', round: 0 }), { allowed: true, reason: 'ok' });
  assert.equal(gate.allow({ goalId: 's1', fingerprint: 'b', round: 5 }).allowed, true, '同一会话第 5 轮照送审（不再 throttled）');
  assert.equal(gate.allow({ goalId: 's1', fingerprint: 'a', round: 6 }).allowed, true, '同一指纹再提交也照送审（不再 duplicate-fingerprint）');
  assert.equal(gate.allow({ goalId: 's1', fingerprint: 'b', round: 6 }).reason, 'ok');
  assert.equal(gate.allow({ goalId: 's2', fingerprint: 'b', round: 6 }).allowed, true, '别的会话也一样放行');
});

test('★ 二审闸只记不拦：轮数参数不再有任何影响（旧的 rounds 参数被忽略）', () => {
  const gate = createCriticGate();
  assert.equal(gate.allow({ goalId: 's1', fingerprint: 'a', round: 0 }).allowed, true);
  assert.equal(gate.allow({ goalId: 's1', fingerprint: 'b', round: 1 }).allowed, true, '第 1 轮就放行（不再等 10 轮）');
  assert.equal(gate.allow({ goalId: 's1', fingerprint: 'b', round: 2 }).allowed, true);

  // ★ 旧的调用写法（带 rounds）**不许**报错，也不许重新引入节流。
  const legacy = createCriticGate({ rounds: 2 });
  assert.equal(legacy.allow({ goalId: 's1', fingerprint: 'a', round: 0 }).allowed, true);
  assert.equal(legacy.allow({ goalId: 's1', fingerprint: 'b', round: 1 }).allowed, true, '带 rounds 的旧调用也照送审');
});

test('★ 二审闸的快照照旧记着「最后一轮 + 指纹」（供日志看，不参与判定）', () => {
  const gate = createCriticGate();
  gate.allow({ goalId: 's1', fingerprint: 'a', round: 7 });
  const snap = gate.snapshot();
  assert.equal(snap.s1.lastRound, 7);
  assert.deepEqual(snap.s1.fingerprints, ['a']);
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

test('★★ 0.5.7 改写：固定验收员（里程碑证据）只收 parent + prompt；sessionId 不再透传给模型调用', async () => {
  const calls = [];
  const reviewer = {
    async review(request) {
      calls.push(request);
      return {
        ok: true, degraded: false, text: '{"verdict":"pass","reason":"证据充分"}', stopReason: 'completed', error: null,
        identity: { childId: 'child-1', name: 'reviewer', created: false, reused: true, coldRestore: true, persisted: true },
        messageId: 'm1', transport: 'send', aborted: false,
      };
    },
  };
  const withId = await reviewMilestoneEvidence({
    milestone: '甲-1',
    acceptanceTitle: '甲',
    evidence: 'exit 0',
    exitCode: 0,
    contract: CONTRACT,
    reviewer,
    route: { provider: 'p', model: 'm' },
    sessionId: 'session-abc-123',
    logger: { warn() {}, info() {} },
  });
  assert.deepEqual(Object.keys(calls[0]).sort(), ['parent', 'prompt'],
    '★ 固定验收员这一轮只收 parent + prompt（旧 llm.stream 的 sessionId / maxTokens 透传已随裸调用删除）');
  assert.equal(withId.degraded, false, '★ 照常出结论（不降级）');
  assert.equal(withId.provider, 'p');
  assert.equal(withId.model, 'm');

  const without = await reviewMilestoneEvidence({
    milestone: '甲-1',
    acceptanceTitle: '甲',
    evidence: 'exit 0',
    exitCode: 0,
    contract: CONTRACT,
    reviewer,
    route: { provider: 'p', model: 'm' },
    logger: { warn() {}, info() {} },
  });
  assert.deepEqual(Object.keys(calls[1]).sort(), ['parent', 'prompt'], '★ 没传 sessionId 时请求形状也不变');
  assert.equal(without.degraded, false, '★ 没有 sessionId 也照常出结论（不抛错、不降级）');
});

// ───────────────────────────────────────────────────────────────────────────
// ★★ t2（审批卡片第 3 层）：二审**只**回答「要不要弹卡问用户」，结构上没有放行权。
// ───────────────────────────────────────────────────────────────────────────

/** 接线用例用的契约（allow 用 `plugins/x/**`：后缀兜底也匹配不到 `plugins/y/**`）。 */
const WIRING_CONTRACT = {
  objective: '做目标面板',
  allow: ['plugins/x/**'],
  deny: [],
  acceptance: ['测试通过'],
};

/** 不许出现的「放行语义」字段名（用例直接对**键名**断言）。 */
const RELEASE_WORD = /pass|allow|approve|permit|release|grant|放行|通过|允许/iu;

test('★★ t2：二审只有「建议询问 / 建议不问」两种，返回值里**没有**任何放行字段', async () => {
  assert.deepEqual([...ASK_REVIEW_DECISIONS], ['ask', 'no-ask']);

  const calls = [];
  const llm = {
    stream: (options) => {
      calls.push(options);
      return (async function* generator() {
        yield { type: 'text-delta', index: 0, text: '{"decision":"ask","reason":"用户多半不知道他要动范围外的东西"}' };
      }());
    },
  };
  const review = await reviewAskDecision({
    classification: { class: 'askable', rule: 'path-not-allowed', reason: '写操作的目标路径 X 不在允许范围' },
    contract: CONTRACT,
    llm,
    logger: { warn() {}, info() {} },
  });
  assert.equal(review.decision, ASK_REVIEW_ASK);
  assert.equal(review.reason, '用户多半不知道他要动范围外的东西');
  assert.equal(review.degraded, false);
  // ★★★ **核心断言**：二审的返回值里不许出现任何「放行」语义的字段（直接对键名断言）。
  for (const key of Object.keys(review)) {
    assert.doesNotMatch(key, RELEASE_WORD, `★ 二审的返回值里不许有「放行」语义的字段：${key}`);
  }
  // ★ 结论本身也只有这两种。
  assert.ok(ASK_REVIEW_DECISIONS.includes(review.decision), '★ 结论只能是两种之一');
  assert.equal(calls.length, 1);
  // ★ 「你没有放行权」写进提示词（不靠调用方记着）。
  assert.match(calls[0].system, /没有放行权/);
  assert.match(calls[0].system, /做目标面板/);
  assert.match(calls[0].messages[0].content[0].text, /path-not-allowed/);
});

test('★★ t2：二审解析只认两种值；「放行 / 通过」不是合法结论；认不出来 → 降级成「建议不问」', async () => {
  assert.deepEqual(parseAskReviewDecision('{"decision":"ask","reason":"r"}'), { decision: 'ask', reason: 'r' });
  assert.deepEqual(
    parseAskReviewDecision('```json\n{"decision":"no-ask","reason":"r2"}\n```'),
    { decision: 'no-ask', reason: 'r2' },
  );
  assert.equal(parseAskReviewDecision('{"decision":"allow"}'), null, '★ 「放行」不是合法结论');
  assert.equal(parseAskReviewDecision('{"decision":"pass"}'), null, '★ 「通过」不是合法结论');
  assert.equal(parseAskReviewDecision('{"verdict":"none"}'), null, '★ 漂移评审员那套结论不认');
  assert.equal(parseAskReviewDecision('我看了一下，没问题'), null);
  assert.equal(parseAskReviewDecision(''), null);

  const noLlm = await reviewAskDecision({
    classification: { class: 'askable', rule: 'path-not-allowed', reason: 'r' },
    contract: CONTRACT,
    llm: null,
    logger: { warn() {}, info() {} },
  });
  assert.equal(noLlm.decision, ASK_REVIEW_NO_ASK, '★ 拿不准就不打扰人');
  assert.equal(noLlm.degraded, true);
  const garbage = await reviewAskDecision({
    classification: { class: 'askable', rule: 'path-not-allowed', reason: 'r' },
    contract: CONTRACT,
    llm: {
      stream: () => (async function* generator() {
        yield { type: 'text-delta', index: 0, text: '看起来没问题，可以放行' };
      }()),
    },
    logger: { warn() {}, info() {} },
  });
  assert.equal(garbage.decision, ASK_REVIEW_NO_ASK, '★ 没看懂模型的回复 → 降级成「建议不问」');
  assert.equal(garbage.degraded, true);
});

test('★★ t2：接线 —— 危险类**根本不调用二审**（调用次数 = 0），直接拒', async () => {
  let reviewCalls = 0;
  let pendingCalls = 0;
  // ★ 2026-11-21 撞车修复后，**仍然直接拒**的只有 flow 类（原生目标工具绕过契约改目标）。
  const decision = await approvalCardDecision(
    { tool: 'update_goal', args: { objective: '换个目标' }, contract: WIRING_CONTRACT, sessionId: 's1' },
    {
      logger: { warn() {}, info() {}, debug() {} },
      review: async () => { reviewCalls += 1; return { decision: ASK_REVIEW_ASK, reason: 'x' }; },
      onPending: () => { pendingCalls += 1; },
    },
  );
  assert.equal(reviewCalls, 0, '★ 危险类时二审调用次数必须是 0');
  assert.equal(pendingCalls, 0, '★ 危险类永远不进「待拍板」通道（不许弹卡）');
  assert.ok(decision, '★ 危险类必须被拒');
  assert.equal(decision.kind, 'deny');
  assert.match(decision.reason, /危险类/);
  assert.match(decision.reason, /不会.*弹卡/u);
});

test('★★ t2 补充：与受理门重叠的四类已降级 —— 不再本闸直接拒、也不调二审', async () => {
  let reviewCalls = 0;
  let pendingCalls = 0;
  const decision = await approvalCardDecision(
    { tool: 'pwsh', args: { command: 'git push origin main' }, contract: WIRING_CONTRACT, sessionId: 's1' },
    {
      logger: { warn() {}, info() {}, debug() {} },
      review: async () => { reviewCalls += 1; return { decision: ASK_REVIEW_ASK, reason: 'x' }; },
      onPending: () => { pendingCalls += 1; },
    },
  );
  assert.equal(decision, null, '★ 四类降级为放行档：本闸不处置（执行权交给受理门）');
  assert.equal(reviewCalls, 0, '★ 放行档不调二审');
  assert.equal(pendingCalls, 0, '★ 放行档不记「待拍板」');
});

test('★★ t2：接线 —— 非危险类的越界（契约偏离）现在放行档：二审不调、不记「待拍板」', async () => {
  const pending = [];
  let reviewCalls = 0;
  const decision = await approvalCardDecision(
    { tool: 'write', args: { file_path: 'plugins/y/src/a.js' }, contract: WIRING_CONTRACT, sessionId: 's1' },
    {
      logger: { warn() {}, info() {}, debug() {} },
      review: async () => { reviewCalls += 1; return { decision: ASK_REVIEW_ASK, reason: '用户多半不知道' }; },
      onPending: (item) => { pending.push(item); },
    },
  );
  // ★★ 分类器现在只把**四类真危险**判成「要拦的」；契约偏离（不属于那四类）落在放行档
  //    → 本闸不处置、二审不被调用、也不记「待拍板」。
  assert.equal(reviewCalls, 0, '★ 非危险类的越界现在放行档，二审一次都不调');
  assert.equal(pending.length, 0, '★ 非危险类的越界不记「待拍板」（弹卡问用户只留给真需要人拍板的场合）');
  assert.equal(pending[0], undefined, '★ 「待拍板」列表必须为空');
  assert.equal(decision, null, '★ 放行档 → 本闸不处置（别的闸照旧）');
  assert.equal(decision?.kind ?? null, null, '★ 没有处置就没有 kind');
  assert.doesNotMatch(String(decision?.reason ?? ''), /选择权在用户/, '★ 放行档不该再出现「选择权在用户」');
  assert.doesNotMatch(String(decision?.reason ?? ''), /用户多半不知道/, '★ 二审意见不该出现在放行档的处置里');
});

test('★★ t2：接线 —— 非危险类的越界不再问二审（本闸不处置；真危险另有分支）', async () => {
  let reviewCalls = 0;
  const decision = await approvalCardDecision(
    { tool: 'write', args: { file_path: 'plugins/y/src/a.js' }, contract: WIRING_CONTRACT, sessionId: 's1' },
    {
      logger: { warn() {}, info() {}, debug() {} },
      review: async () => { reviewCalls += 1; return { decision: ASK_REVIEW_NO_ASK, reason: '小出入' }; },
      onPending: () => { throw new Error('不该记待拍板'); },
    },
  );
  // ★ 非危险类的越界现在落在放行档 → 二审根本不被调用（这一档的处置是「本闸不管」）。
  assert.equal(reviewCalls, 0, '★ 非危险类的越界现在放行档，二审不被调用');
  assert.equal(decision, null, '★ 放行档 → 本闸不处置（危险类才走「直接拒」那条分支）');
});

test('★★ t2：接线 —— 放行档连二审都不调', async () => {
  let reviewCalls = 0;
  const decision = await approvalCardDecision(
    { tool: 'write', args: { file_path: 'plugins/x/src/a.js' }, contract: WIRING_CONTRACT, sessionId: 's1' },
    {
      logger: { warn() {}, info() {}, debug() {} },
      review: async () => { reviewCalls += 1; return { decision: ASK_REVIEW_ASK, reason: 'x' }; },
      onPending: () => { throw new Error('放行档不该记待拍板'); },
    },
  );
  assert.equal(reviewCalls, 0, '★ 放行档不该调二审');
  assert.equal(decision, null);
});

test('★★ t2：纯函数处置 —— 危险类恒拒、越界看二审、放行不管', () => {
  const danger = decideApprovalCardAction({ classification: { class: 'danger', reason: '动了密钥目录' } });
  assert.equal(danger.kind, 'deny');
  assert.match(danger.reason, /危险类/);
  // ★ 处置对象的键名里也不许有「放行」语义。
  for (const key of Object.keys(danger)) {
    assert.doesNotMatch(key, RELEASE_WORD, `★ 处置对象里不许有「放行」语义的字段：${key}`);
  }
  assert.equal(decideApprovalCardAction({ classification: { class: 'allow' } }), null);
  assert.equal(
    decideApprovalCardAction({ classification: { class: 'askable' }, review: { decision: ASK_REVIEW_NO_ASK } }),
    null,
    '★ 「建议不问」不是放行档，只是本闸不处置',
  );
  assert.equal(
    decideApprovalCardAction({ classification: { class: 'askable' }, review: { decision: ASK_REVIEW_ASK } }).kind,
    'deny',
  );
});
