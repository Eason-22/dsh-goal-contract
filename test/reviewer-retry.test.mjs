// 验收员「解析失败重试一次」的端到端测试（欠账 d56）。
//
// 为什么必须有：解析器本身已证明健壮（reviewer-parse 8 条全过），
// 所以「不是合法 JSON」只能是模型偶发没按格式回。重试一次就是为了救这种情况 ——
// 但「重试」这件事必须被证明真的发生了，否则代码里写了 for 循环也等于没写。
import test from 'node:test';
import assert from 'node:assert/strict';

const { reviewMilestoneEvidence } = await import('../src/critic.js');

/** 造一个假 llm：按顺序吐出预设的回复，并记录被调了几次。 */
function fakeLlm(replies) {
  const calls = [];
  return {
    calls,
    stream(options) {
      calls.push(options);
      const reply = replies[Math.min(calls.length - 1, replies.length - 1)];
      // ★ collectStream 只认 chunk.type === 'text-delta'（我第一版写成 'text'，\n      //   于是它读到的 text 永远是空串，三条测试以「降级」失败 —— 是测试错，不是代码错）。
      return (async function* () {
        yield { type: 'text-delta', text: reply };
      })();
    },
  };
}

const noopLogger = { info() {}, warn() {}, debug() {}, error() {} };

test('★ 验收员重试：第一次回非 JSON，第二次回合法 JSON → 应当采纳第二次的结论', async () => {
  const llm = fakeLlm([
    '我认为这份证据是充分的，可以算完成。',            // 第 1 次：不是 JSON
    '{"verdict":"pass","reason":"测试名与结论一致"}',   // 第 2 次：合法
  ]);
  const result = await reviewMilestoneEvidence({
    milestone: '某条验收',
    evidence: 'node --test x.mjs',
    exitCode: 0,
    output: 'tests 1 pass 1 fail 0',
    llm,
    logger: noopLogger,
  });
  assert.equal(llm.calls.length, 2, '必须真的调用了两次');
  assert.equal(result.verdict, 'pass', '应当采纳第二次的结论');
  assert.equal(result.degraded, false, '重试成功就不算降级');
  assert.equal(result.reason, '测试名与结论一致');
});

test('★ 验收员重试：两次都回非 JSON → 降级（不无限重试）', async () => {
  const llm = fakeLlm(['不是 JSON', '还不是 JSON']);
  const result = await reviewMilestoneEvidence({
    milestone: '某条验收',
    evidence: 'node --test x.mjs',
    exitCode: 0,
    output: '',
    llm,
    logger: noopLogger,
  });
  assert.equal(llm.calls.length, 2, '最多两次，不能无限重试');
  assert.equal(result.degraded, true, '两次都失败就该如实降级');
  assert.ok(String(result.reason).includes('不是合法 JSON'), '理由要说清是什么问题');
});

test('★ 验收员重试：第一次就合法 → 不许重试（省 token）', async () => {
  const llm = fakeLlm(['{"verdict":"insufficient","reason":"缺测试名"}']);
  const result = await reviewMilestoneEvidence({
    milestone: '某条验收',
    evidence: 'node --test x.mjs',
    exitCode: 0,
    output: '',
    llm,
    logger: noopLogger,
  });
  assert.equal(llm.calls.length, 1, '第一次成功就不该再调第二次');
  assert.equal(result.verdict, 'insufficient');
  assert.equal(result.degraded, false);
});

test('★ 验收员重试：模型返回带 ```json 围栏也认（不必浪费一次重试）', async () => {
  const llm = fakeLlm(['```json\n{"verdict":"pass","reason":"ok"}\n```']);
  const result = await reviewMilestoneEvidence({
    milestone: '某条验收',
    evidence: 'node --test x.mjs',
    exitCode: 0,
    output: '',
    llm,
    logger: noopLogger,
  });
  assert.equal(llm.calls.length, 1, '解析器能剥围栏，不该因此重试');
  assert.equal(result.verdict, 'pass');
});