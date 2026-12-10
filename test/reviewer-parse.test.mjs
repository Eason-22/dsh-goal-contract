// 验收员解析器的**边界测试**（查 d45 根因用）。
//
// 起因：标 ⑦ 时 goal_accept 返回「验收员未评审（验收员返回的不是合法 JSON）」，
// 但里程碑照样标成了 —— 说明验收员失效时是静默放行的。
//
// 要查清根因，先得排除「解析器本身太脆弱」这种可能：
// 如果它连合法输入都拒绝，那问题在解析器；如果它健壮，问题就在模型输出。
import test from 'node:test';
import assert from 'node:assert/strict';

const { parseReviewerVerdict } = await import('../src/critic.js');

test('★ 解析器：标准 JSON 必须认', () => {
  assert.deepEqual(
    parseReviewerVerdict('{"verdict":"pass","reason":"证据直接支持"}'),
    { verdict: 'pass', reason: '证据直接支持' },
  );
  assert.deepEqual(
    parseReviewerVerdict('{"verdict":"insufficient","reason":"缺测试名"}'),
    { verdict: 'insufficient', reason: '缺测试名' },
  );
});

test('★ 解析器：```json 围栏必须剥掉（模型最爱包一层）', () => {
  const text = '```json\n{"verdict":"pass","reason":"ok"}\n```';
  assert.deepEqual(parseReviewerVerdict(text), { verdict: 'pass', reason: 'ok' });
});

test('★ 解析器：JSON 前后有多余说明文字时，取第一个 { 到最后一个 }', () => {
  const text = '我的判断如下：\n{"verdict":"insufficient","reason":"证据与结论无关"}\n以上。';
  assert.deepEqual(parseReviewerVerdict(text), { verdict: 'insufficient', reason: '证据与结论无关' });
});

test('★ 解析器：verdict 有首尾空格也要认（模型常带空格）', () => {
  const text = '{"verdict":"  pass  ","reason":"ok"}';
  assert.deepEqual(parseReviewerVerdict(text), { verdict: 'pass', reason: 'ok' });
});

test('★ 解析器：reason 缺失时给空串，不该整条作废', () => {
  const text = '{"verdict":"pass"}';
  assert.deepEqual(parseReviewerVerdict(text), { verdict: 'pass', reason: '' });
});

test('★ 解析器：非法 verdict 值必须拒绝（只认 pass / insufficient / needs-human）', () => {
  for (const bad of ['"通过"', '"approved"', '"ok"', '""', '"maybe"', '"need-human"']) {
    const text = `{"verdict":${bad},"reason":"x"}`;
    assert.equal(parseReviewerVerdict(text), null, `不该接受 verdict=${bad}`);
  }
});

test('★ 解析器：verdict 大小写**不区分**（Pass 与 pass 同义 —— 与 rubric 解析器口径统一）', () => {
  // ★ t85：原来 reviewer 解析器大小写敏感（"Pass" 判解析失败）、
  //   rubric 解析器不敏感 —— 两条解析器口径不一致，模型随手改个大小写就整条作废。
  for (const [text, expected] of [
    ['{"verdict":"Pass","reason":"ok"}', 'pass'],
    ['{"verdict":"PASS","reason":"ok"}', 'pass'],
    ['{"verdict":"Insufficient","reason":"ok"}', 'insufficient'],
    ['{"verdict":"NEEDS-HUMAN","reason":"ok"}', 'needs-human'],
  ]) {
    assert.equal(parseReviewerVerdict(text)?.verdict, expected, `★ ${text} 应当认成 ${expected}`);
  }
});

test('★ 解析器：完全不是 JSON 时返回 null（不是抛错）', () => {
  for (const text of ['', '   ', '我认为证据不够。', 'pass', '{"verdict":']) {
    assert.equal(parseReviewerVerdict(text), null, `不该把「${text}」当成结论`);
  }
});

test('★ 解析器：JSON 被截断（maxTokens 用完）时返回 null，不崩', () => {
  const truncated = '{"verdict":"insufficient","reason":"证据只证明了文件存在，却证明不了';
  assert.equal(parseReviewerVerdict(truncated), null, '截断的 JSON 必须安全失败');
});