/**
 * 「轮次控制 · 软提示」判定内核的用例。
 *
 * ★ 这一张单**只建零件、不接线**：本文件测的五个能力在插件里**还没有调用点**
 *   （接线是下一张单的事）。所以这份用例只碰新建的纯函数，
 *   不启动任何东西、不碰任何真实会话、不读任何全局配置。
 *
 * ★ 测的四组（每组都带对照组 —— 没有对照组的判定等于没测）：
 *   ① judgeSelfAcceptFail：命中 / 句中命中 / 不命中 / 非字符串 / detail 只取同一行且截断
 *   ② judgeUserReject：explicit 逐词 / vague 逐词 / 都不命中 / explicit 优先于 vague
 *   ③ createShortfallCounter：累加 / 达阈值 / reset / 非法阈值回落 / 默认值
 *   ④ 三段文案：标记词齐、写了「不是拦截」、写了次数与阈值
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SELF_ACCEPT_FAIL_MARKER,
  USER_REJECT_MARKER,
  judgeSelfAcceptFail,
  judgeUserReject,
  createShortfallCounter,
  selfAcceptConfirmText,
  userRejectConfirmText,
  shortfallNoticeText,
} from '../src/shortfall.js';

/** 用户驳回的**明确**词表（逐词断言：每一个都必须判成 explicit）。 */
const EXPLICIT_SAMPLES = [
  '不对',
  '错了',
  '不行',
  '重做',
  '重来',
  '还是不对',
  '没修好',
  '没有修好',
  '没做',
  '漏了',
  '又坏了',
  '你搞错了',
  '我说的不是这个',
  '不是我要的',
];

/**
 * 用户驳回的**含糊**词表。
 *
 * ★ 注意「好像不对」被单独拎出来了：它**同时**含 explicit 的「不对」，
 *   按「explicit 优先」的口径，它一定会被判成 explicit —— 这是规格决定的，
 *   不是 bug。这里留着它是为了把这条重叠**写死在用例里**，
 *   以后谁改词表，一眼就能看到影响面。
 */
const VAGUE_SAMPLES = [
  '这样行吗',
  '是不是',
  '你确定',
  '有点问题',
  '怪怪的',
  '嗯…',
  '嗯...',
];

// ── ① judgeSelfAcceptFail ────────────────────────────────────────────────────

test('① 命中：标记独占一行 → hit=true，detail 取该行标记后面的原文', () => {
  const r1 = judgeSelfAcceptFail(`${SELF_ACCEPT_FAIL_MARKER} —— 少了一条空指针检查`);
  assert.equal(r1.hit, true, '标记独占一行必须命中');
  assert.equal(r1.detail, '—— 少了一条空指针检查', 'detail 取标记同一行后面的原文');

  const r2 = judgeSelfAcceptFail(`刚才那批改动\n${SELF_ACCEPT_FAIL_MARKER} —— 改坏了入口`);
  assert.equal(r2.hit, true, '标记在第二行也算命中');
  assert.equal(r2.detail, '—— 改坏了入口', 'detail 只取标记所在行');
});

test('② 命中：标记出现在句中（非行首）也算 —— 漏判比误判危险', () => {
  const r = judgeSelfAcceptFail(`我检查了三处，自我验收未通过 —— 少了边界处理`);
  assert.equal(r.hit, true, '标记在句中必须命中（要求独占一行会把真实命中挡掉）');
  assert.equal(r.detail, '—— 少了边界处理', 'detail 取标记之后同一行的内容');
});

test('③ 对照组：不含标记的正文一律不命中（三组样本）', () => {
  const samples = [
    '我把改动写完了，测试也跑过了。',
    '这次已经修好了，你看下行不行。',
    '自我 验收 未通过（中间有空格，不是协议标记）',
  ];
  for (const s of samples) {
    const r = judgeSelfAcceptFail(s);
    assert.equal(r.hit, false, `不该命中：${s}`);
    assert.equal(r.detail, '', `不命中时 detail 必须是空串：${s}`);
  }
});

test('④ 非字符串 / 空串 → 一律 {hit:false, detail:""}，不许抛错', () => {
  for (const bad of [null, undefined, 42, {}, [], true]) {
    const r = judgeSelfAcceptFail(bad);
    assert.equal(r.hit, false, `非字符串不许命中：${String(bad)}`);
    assert.equal(r.detail, '', `非字符串不许有 detail：${String(bad)}`);
  }
  const empty = judgeSelfAcceptFail('');
  assert.equal(empty.hit, false, '空串不许命中');
  assert.equal(empty.detail, '', '空串不许有 detail');
});

test('⑤ detail 只取同一行（不跨行捞），且超过 200 字要截断', () => {
  // 多行：标记后面那一行之外的段落不许被捞进 detail。
  const multi = judgeSelfAcceptFail(`${SELF_ACCEPT_FAIL_MARKER} —— 第一行说明\n第二行是别的段落`);
  assert.equal(multi.detail, '—— 第一行说明', 'detail 不许跨行');

  // 超长：截到 200 字。
  const long = judgeSelfAcceptFail(`${SELF_ACCEPT_FAIL_MARKER} ${'甲'.repeat(500)}`);
  assert.equal(long.hit, true, '超长也必须命中');
  assert.equal(long.detail.length, 200, 'detail 必须截到 200 字');
});

// ── ② judgeUserReject ────────────────────────────────────────────────────────

test('① explicit：词表里每一个词都必须判成 explicit（逐词断言）', () => {
  for (const word of EXPLICIT_SAMPLES) {
    const r = judgeUserReject(word);
    assert.equal(r.level, 'explicit', `「${word}」必须判成 explicit`);
    assert.match(r.reason, /^命中「.+」$/, `reason 必须写清命中哪个词：${word}`);
  }
});

test('② vague：含糊词表判成 vague（逐词断言）', () => {
  for (const word of VAGUE_SAMPLES) {
    if (word === '好像不对') continue; // 含 explicit 的「不对」，按 explicit 优先 → explicit（见 ④）。
    const r = judgeUserReject(word);
    assert.equal(r.level, 'vague', `「${word}」必须判成 vague`);
    assert.match(r.reason, /^命中「.+」$/, `reason 必须写清命中哪个词：${word}`);
  }
});

test('③ 对照组：都不命中 → level=none、reason 空串（三组样本）', () => {
  const samples = [
    '把单测补上了，跑通了。',
    '我先去看一眼文档再回来说。',
    '这个方案可以，下一步按计划走。',
  ];
  for (const s of samples) {
    const r = judgeUserReject(s);
    assert.equal(r.level, 'none', `不该有信号：${s}`);
    assert.equal(r.reason, '', `没信号时 reason 必须是空串：${s}`);
  }
});

test('④ explicit 优先于 vague：同一句里两类词都有 → 判 explicit（三组样本）', () => {
  const samples = [
    '是不是不对？',
    '重做，这是不是又错了？',
    '你确定这次没修好？',
  ];
  for (const s of samples) {
    const r = judgeUserReject(s);
    assert.equal(r.level, 'explicit', `明确否认必须压过含糊犹疑：${s}`);
  }
  // 「好像不对」含 explicit 的「不对」→ 同样判 explicit（词表重叠的可见后果）。
  const overlap = judgeUserReject('好像不对');
  assert.equal(overlap.level, 'explicit', '「好像不对」含「不对」→ explicit（explicit 优先）');
});

test('⑤ reason 写清命中哪个词；同一句命中多个词时报词表里靠前的那个', () => {
  assert.equal(judgeUserReject('这个不对').reason, '命中「不对」');
  assert.equal(judgeUserReject('还是不对').reason, '命中「不对」', '「还是不对」里「不对」在词表更靠前');
  assert.equal(judgeUserReject('不是我要的').reason, '命中「不是我要的」');
  assert.equal(judgeUserReject('这样行吗').reason, '命中「这样行吗」');
  // 非字符串 / 空串：跟 judgeSelfAcceptFail 同一口径 —— 不炸、不给信号。
  assert.deepEqual(judgeUserReject(null), { level: 'none', reason: '' });
  assert.deepEqual(judgeUserReject(''), { level: 'none', reason: '' });
});

test('⑥ 英文 explicit / vague：词边界、大小写不敏感、不误伤子串与排除语境', () => {
  for (const [text, level] of [
    ['wrong', 'explicit'],
    ['Wrong!', 'explicit'],
    ['not what I wanted', 'explicit'],
    ["That's not what I asked for", 'explicit'],
    ['redo', 'explicit'],
    ['still not fixed', 'explicit'],
    ['not yet', 'explicit'],
    ['still broken', 'explicit'],
    ["doesn't work", 'explicit'],
    ['This is not working', 'explicit'],
    ['you misunderstood', 'explicit'],
    ['how does this work', 'vague'],
    ['How does this work?', 'vague'],
    ['are you sure', 'vague'],
    ['is this right', 'vague'],
    ['seems off', 'vague'],
    ['not sure', 'vague'],
  ]) {
    assert.equal(judgeUserReject(text).level, level, `「${text}」应为 ${level}`);
  }
  assert.equal(judgeUserReject('wrong').reason, '命中「wrong」');
  assert.equal(judgeUserReject('still not fixed').reason, '命中「still not fixed」');
  // 排除表与词边界：nothing wrong 不算驳回；wrongdoing / redone 不因子串被当成 wrong / redo。
  assert.equal(judgeUserReject('Nothing wrong, looks fine.').level, 'none');
  assert.equal(judgeUserReject('The wrongdoing is unrelated.').level, 'none');
  assert.equal(judgeUserReject('I redone nothing').level, 'none');
  // 中文旧断言仍成立。
  assert.equal(judgeUserReject('这个不对').level, 'explicit');
  assert.equal(judgeUserReject('有点问题').level, 'vague');
  assert.equal(judgeUserReject('这行不行').level, 'none');
});

test('⑦ 英文否定语境排除：not broken / no redo needed / nothing to fix 不算驳回；真正 broken / redo 仍 explicit', () => {
  for (const benign of ['not broken', 'Not broken.', 'no redo needed', 'No redo needed.', 'nothing to fix', 'no fix needed']) {
    assert.equal(judgeUserReject(benign).level, 'none', `「${benign}」不应判 explicit`);
  }
  for (const reject of ['broken', 'still broken', 'redo', 'not fixed', 'still not fixed', "doesn't work", 'not working']) {
    assert.equal(judgeUserReject(reject).level, 'explicit', `「${reject}」仍应 explicit`);
  }
  assert.equal(judgeUserReject('这个不对').level, 'explicit');
  assert.equal(judgeUserReject('这样行吗').level, 'vague');
});

// ── ③ createShortfallCounter ────────────────────────────────────────────────

test('① 累加：hit() 记一次并返回累计数，count() 与之同步', () => {
  const c = createShortfallCounter();
  assert.equal(c.count(), 0, '新建时必须是 0');
  assert.equal(c.hit(), 1, '第一次 hit 返回 1');
  assert.equal(c.hit(), 2, '第二次 hit 返回 2');
  assert.equal(c.hit(), 3, '第三次 hit 返回 3');
  assert.equal(c.count(), 3, 'count 必须与累计数一致');
});

test('② 达阈值：threshold=3 时第 3 次 reached=true，前两次 false', () => {
  const c = createShortfallCounter({ threshold: 3 });
  assert.equal(c.reached(), false, '一开始不该到达阈值');
  c.hit();
  assert.equal(c.reached(), false, '第 1 次还没到阈值');
  c.hit();
  assert.equal(c.reached(), false, '第 2 次还没到阈值');
  c.hit();
  assert.equal(c.reached(), true, '第 3 次必须到达阈值');
});

test('③ reset：归零后 count=0、reached=false，再记又从 1 开始', () => {
  const c = createShortfallCounter({ threshold: 2 });
  c.hit();
  c.hit();
  assert.equal(c.reached(), true, '2 次（threshold=2）必须到达阈值');
  c.reset();
  assert.equal(c.count(), 0, 'reset 之后必须归零');
  assert.equal(c.reached(), false, 'reset 之后不该到达阈值');
  assert.equal(c.hit(), 1, 'reset 之后重新计数从 1 开始');
});

test('④ 非法 threshold 一律回落 3（0 / 负数 / 非整数 / 字符串 / 缺省）', () => {
  for (const bad of [0, -1, -5, 2.5, '3', 'x', null, undefined, NaN, {}]) {
    const c = createShortfallCounter({ threshold: bad });
    c.hit();
    c.hit();
    assert.equal(c.reached(), false, `非法阈值 ${String(bad)} 必须回落 3（第 2 次不该到阈值）`);
    c.hit();
    assert.equal(c.reached(), true, `非法阈值 ${String(bad)} 必须回落 3（第 3 次到阈值）`);
  }
});

test('⑤ 缺省 threshold=3；两个计数器互不影响（工厂隔离，不是模块级共享）', () => {
  const a = createShortfallCounter();
  const b = createShortfallCounter();
  assert.equal(a.threshold, 3, '缺省阈值必须是 3');
  a.hit();
  a.hit();
  assert.equal(b.count(), 0, '另一个计数器不许被带着涨');
  assert.equal(b.reached(), false, '另一个计数器不该到达阈值');
});

// ── ④ 三段文案 ──────────────────────────────────────────────────────────────

test('① selfAcceptConfirmText：写明「如果属实」要输出标记行，并给出「不属实不用输出」', () => {
  const t = selfAcceptConfirmText();
  assert.ok(t.includes(SELF_ACCEPT_FAIL_MARKER), '必须原样包含协议标记词');
  assert.ok(t.includes('如果属实'), '必须写「如果属实」');
  assert.ok(t.includes('如果不属实，不用输出'), '必须写「如果不属实，不用输出」');
  assert.ok(t.includes('——'), '必须给出「标记 —— 说明」的格式');
});

test('② userRejectConfirmText：写明「如果属实」要输出标记行，并给出「不属实不用输出」', () => {
  const t = userRejectConfirmText();
  assert.ok(t.includes(USER_REJECT_MARKER), '必须原样包含协议标记词');
  assert.ok(t.includes('如果属实'), '必须写「如果属实」');
  assert.ok(t.includes('如果不属实，不用输出'), '必须写「如果不属实，不用输出」');
});

test('③ shortfallNoticeText：写明「这是提醒、不是拦截」，并写出实际次数与阈值', () => {
  const t = shortfallNoticeText(3, 3);
  assert.ok(t.includes('不是拦截'), '软提示必须写明「不是拦截」');
  assert.ok(t.includes('提醒'), '必须写明这是提醒');
  assert.ok(t.includes('3'), '必须写出实际次数');
  assert.ok(t.includes('阈值'), '必须写出阈值');
  assert.ok(t.includes('回看'), '必须给出该怎么做（回看哪一条没做好）');

  const t2 = shortfallNoticeText(5, 3);
  assert.ok(t2.includes('5'), '必须写出实际次数 5');
  assert.ok(t2.includes('阈值 3'), '必须写出阈值 3');
});

test('④ 三段文案互不串味：自我确认里不许出现用户标记，反之亦然', () => {
  const self = selfAcceptConfirmText();
  const user = userRejectConfirmText();
  assert.ok(!self.includes(USER_REJECT_MARKER), '自我确认文案不许混入用户标记词');
  assert.ok(!user.includes(SELF_ACCEPT_FAIL_MARKER), '用户确认文案不许混入自我标记词');
  assert.ok(!shortfallNoticeText(3, 3).includes(SELF_ACCEPT_FAIL_MARKER), '提醒文案不承载标记确认');
  assert.ok(!shortfallNoticeText(3, 3).includes(USER_REJECT_MARKER), '提醒文案不承载标记确认');
});
