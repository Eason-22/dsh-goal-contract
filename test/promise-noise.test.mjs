/**
 * M6（P1-3）：承诺捕获的**噪声过滤**。
 *
 * 背景：宿主会扫模型自己的输出、命中承诺句式就自动记一条 `promise` 欠账
 * （不靠模型主动调 `goal_owe`）。问题是它把**根本不是对用户说的话**也记了：
 *   · `call_abc123`（工具调用编号，被句式正则从中间切出来的碎片）
 *   · `{"next": "明天我把它改掉"}`（JSON 片段 —— 那是数据结构，不是承诺）
 *   · ```` ``` ```` 围栏里的内容（代码块里是代码，包括被截断的半截围栏）
 *   · 200+ 字的报告正文（撞上一个时间词就整段被记）
 *
 * ★ 但反证同样要命：**不许把真承诺一起过滤掉**。
 *   「我稍后把命令发你」「我会立刻汇报」「明天给你结果」必须照常捕获 ——
 *   漏抓承诺正是用户要防的那一头（他为此专门定过规矩）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  PROMISE_NOISE_MAX_LEN,
  detectPromises,
  isPromiseNoise,
  passesPromiseGates,
  promiseNoiseReason,
  promiseNoiseReport,
  stripMarkdownForPromise,
} from '../src/debts.js';

// ★★ t48：噪声过滤（M6）之后再加一层**六道纯规则闸**。这条用例把两层串起来：
//   「引号/括号都不成对的碎片」在句式层还能被抓到，但必须被闸判否 —— 两层都不许放它进账本。
test('★ t48：M6 漏掉的碎片由六道闸兜住（引号括号不成对 / 含省略号）', () => {
  for (const fragment of ['我回头看看”这类）', '回头补验，或者你告诉我这条要求怎么算达标… 真的（关于 #18）']) {
    assert.equal(detectPromises(fragment).length >= 1, true, `句式层仍会抓到：${fragment}`);
    assert.equal(passesPromiseGates(fragment).passed, false, `闸必须判否：${fragment}`);
  }
});

// ── ① callId：整句基本就是一个调用编号 → 不算承诺 ──────────────────────────

test('★ 噪声①：callId（call_ / tool_ / msg_ / req_ / run_ 前缀）不算承诺', () => {
  for (const text of [
    'call_abc123',
    'call_abc123xyz',
    'tool_call_9f8e7d6c',
    'msg_1234567890',
    'req_abcdef1',
    'run_2026_11_09_abc',
    '（call_abc123）',
  ]) {
    assert.equal(isPromiseNoise(text), true, `★★ 必须判成噪声：${text}`);
    assert.equal(promiseNoiseReason(text), 'callId', `★ 原因要写 callId：${text}`);
  }
  // ★ 反过来：句子里带编号但**明确在说人话**的，不算噪声（不能误杀）。
  assert.equal(isPromiseNoise('我看到 call_abc123 报错了，明天我把它修掉'), false);
});

// ── ② JSON 片段 ───────────────────────────────────────────────────────────

test('★ 噪声②：JSON 片段（"key": 或整句一对括号）不算承诺', () => {
  for (const text of [
    '{"next": "明天我把它改掉"}',
    '{"a":1',
    '"next": "我会立刻汇报"',
    '[1, 2, 3]',
    '{"items":[{"id":1}]}',
  ]) {
    assert.equal(isPromiseNoise(text), true, `★★ 必须判成噪声：${text}`);
    assert.equal(promiseNoiseReason(text), 'json');
  }
  // ★ 反证：正常带引号的中文人话不该被当成 JSON。
  assert.equal(isPromiseNoise('我会把「明天发你」这句话删掉'), false);
});

// ── ③ markdown 代码块（含未闭合围栏） ────────────────────────────────────

test('★ 噪声③：代码块内容（``` / ~~~ 围栏，含**未闭合**）不算承诺', () => {
  assert.equal(isPromiseNoise('```js 明天我把它补上 ```'), true);
  assert.equal(promiseNoiseReason('```js 明天我把它补上 ```'), 'code');
  assert.equal(isPromiseNoise('~~~ 明天我把它补上'), true);

  // ★★ 未闭合围栏：模型输出被截断时很常见 —— 围栏之后的内容整段都不算「说的话」。
  const truncated = '这里是说明。\n```js\n// 明天我把这个改掉\nconst a = 1;\n';
  const cleaned = stripMarkdownForPromise(truncated);
  assert.equal(cleaned.includes('明天我把这个改掉'), false, '★★ 未闭合围栏内的内容必须被整段丢掉');
  assert.equal(cleaned.includes('这里是说明'), true, '★ 围栏之前的话要留下（不许连正文一起丢）');
  assert.deepEqual(detectPromises(truncated), [], '★★ 半截代码块里的时间词不许被记成承诺');
});

// ── ④ 超长文本 ───────────────────────────────────────────────────────────

test('★ 噪声④：超长（>120 字）不算承诺；刚好 120 字以内照常判', () => {
  const longText = `明天我把${'很长的报告正文'.repeat(30)}`;
  assert.ok(longText.length > PROMISE_NOISE_MAX_LEN);
  assert.equal(promiseNoiseReason(longText), 'too-long');
  assert.equal(isPromiseNoise(longText), true);
  // ★ 这道闸的定位要写清：现有句式正则本身就把一句截到 ~62 字，
  //   所以「超长」主要是**给未来更长句式 / 直接调用兜底**的安全网，
  //   而不是靠它去挡眼下的候选。这里直接对纯函数钉住它的判据即可。
  assert.equal(promiseNoiseReason(`明天我把${'啊'.repeat(400)}`), 'too-long');

  const okText = `明天我把${'啊'.repeat(PROMISE_NOISE_MAX_LEN - 6)}`;
  assert.ok(okText.length <= PROMISE_NOISE_MAX_LEN);
  assert.equal(promiseNoiseReason(okText), '', '★ 120 字以内不算超长（边界不能一刀切错）');
  // ★ 边界另一侧：一句正常的短承诺当然也不该被判超长。
  assert.equal(promiseNoiseReason('明天我把清单发你'), '');
});

// ── ⑤ 反证：真承诺必须照常捕获 ─────────────────────────────────────────────

test('★★ 反证：正常口语化承诺照常被捕获（不能把真承诺也过滤掉）', () => {
  const samples = [
    '我稍后把命令发你',
    '我会立刻汇报',
    '明天给你结果',
    '明天我把清单发你',
    '下轮我把这个改掉',
    '晚点再处理这个边界情况',
  ];
  for (const sample of samples) {
    assert.equal(isPromiseNoise(sample), false, `★★ 真承诺不许判成噪声：${sample}`);
    const captured = detectPromises(sample);
    assert.equal(captured.length >= 1, true, `★★ 真承诺必须被捕获：${sample}（实际：${JSON.stringify(captured)}）`);
  }
  // 一段混排文本：承诺要留下，噪声要挡掉。
  const mixed = '我稍后把命令发你。另外这是工具编号 call_abc123。明天我把清单发你。';
  const captured = detectPromises(mixed);
  assert.equal(captured.some((s) => s.includes('命令发你')), true, '★ 承诺①要留下');
  assert.equal(captured.some((s) => s.includes('清单发你')), true, '★ 承诺②要留下');
  assert.equal(captured.some((s) => s.includes('call_abc123')), false, '★★ 调用编号不许进账本');
});

// ── ⑥ 诊断读数：分得清「没匹配上」和「全被当噪声挡了」 ──────────────────────

test('★ promiseNoiseReport：给出候选数 / 噪声数 / 保留数 / 原因分布', () => {
  // ★ 候选来自「句式正则切出来的片段」——光有编号本身构不成候选，
  //   真机上出现的是「明天 call_abc123」这种（时间词 + 编号）。
  const onlyNoise = promiseNoiseReport('明天 call_abc123');
  assert.equal(onlyNoise.candidates, 1);
  assert.equal(onlyNoise.noise, 1);
  assert.equal(onlyNoise.kept, 0);
  assert.equal(onlyNoise.reasons.callId, 1);

  const onlyReal = promiseNoiseReport('明天我把清单发你');
  assert.equal(onlyReal.noise, 0);
  assert.ok(onlyReal.kept >= 1, '★ 真承诺要算在 kept 里');
  assert.deepEqual(onlyReal.reasons, {});

  const empty = promiseNoiseReport('');
  assert.deepEqual(empty, { candidates: 0, noise: 0, kept: 0, reasons: {} });
});

// ── ⑦ 纯函数性质：确定性 + 不炸 ─────────────────────────────────────────────

test('★ isPromiseNoise：确定性、对空值/非字符串不炸', () => {
  assert.equal(promiseNoiseReason(''), '');
  assert.equal(promiseNoiseReason(undefined), '');
  assert.equal(promiseNoiseReason(null), '');
  assert.equal(promiseNoiseReason(12345), '');
  // 同一段文字两次判定必须一致（纯函数，不依赖外部状态）。
  // ★★★ t198：原来写成 `assert.equal(promiseNoiseReason(sample), promiseNoiseReason(sample))` ——
  //   那是**自指断言**（两侧同一个表达式 ⇒ 恒过 ⇒ 什么也抓不到）。
  //   现在两次**分别**调用、断言两个结果相等 ⇒ 真的在验「同输入同输出」。
  const sample = 'call_abc123';
  const noiseFirst = promiseNoiseReason(sample);
  const noiseSecond = promiseNoiseReason(sample);
  assert.equal(noiseFirst, noiseSecond);
});
