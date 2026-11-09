/**
 * 自动检查项⑤ 的**新口径**（2026-11-05 真机第三轮，用户拍板）：
 *
 * ★ 用户原话：
 *   「尾巴统计有问题，记录一堆工具调用失败，这些都是插件的闸拦截的，
 *     也就是合理的设计失败，其实不是尾巴」
 *   「是不是所有工具失败都值得作为尾巴记录进来，我怕到时候一两百轮的对话，
 *     这个尾巴也得上百条…清这个尾巴都清到吐都清不，回头核实更是一个难度」
 *
 * → **工具失败一律不再进账本**：它改成**轮次简报**里的一行
 *   （失败几次 / 几次被闸拦截或重试后成功 / 真失败逐条点名）。
 * → 唯一仍进账本的例外：**同一个工具连续失败 ≥3 次且中间没成功过**
 *   （那才可能是工具本身坏了）→ 记一条「工具 X 可能坏了」+ 证据 + 检索锚点。
 * → 账本里**老口径**记下的 tool-failed 条目：一次性 settle（留痕，不物理删除）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  TOOL_FAILURE_REJECTION_SIGNALS,
  TOOL_FAILURE_BROKEN_THRESHOLD,
  buildToolFailureBrief,
  checkToolFailed,
  classifyToolFailure,
  latestSuccessAfter,
  parseToolFailureEvidence,
  runDebtAutoChecks,
  toolFailureDebtsToClear,
  toolFailureText,
} from '../src/debts.js';

test('★ 规则：四类「被拒绝」都被识别（按返回文本里的确定信号，不看工具名）', () => {
  const cases = [
    ['goal-contract', '【目标契约守卫】这次操作被拦下：这个会话还没有目标契约。先调用 goal_declare 声明（目标 / 允许 / 禁止 / 验收），或用 goal_ack 记录「这次是只读探索」，然后再动手。'],
    ['delivery-mode', 'background delivery is not supported for this tool. Retry with delivery_mode:foreground'],
    ['not-owner', 'task ownership mismatch: this task belongs to another member (owner=impl)'],
    ['not-allowed', 'not allowed: a running team can only change pending tasks, remove_task is refused'],
  ];
  for (const [signal, message] of cases) {
    const verdict = classifyToolFailure(message);
    assert.equal(verdict.kind, 'rejected', `这条应当判成「被拒绝」：${message.slice(0, 40)}`);
    assert.equal(verdict.signal, signal, '命中的信号要与预期一致');
    assert.ok(verdict.label.length > 0, '要有人话说明（面板上能显示「为什么不算欠账」）');
  }
});

test('★ 规则：真失败**不**被当成被拒绝', () => {
  const reals = [
    'exit code 1: 命令以非零状态退出',
    'ENOENT: no such file or directory, open "C:/tmp/x.log"',
    'EACCES: permission denied, open "C:/secret.txt"',
    'fs.readFileSync failed: 磁盘读取失败',
  ];
  for (const message of reals) {
    const verdict = classifyToolFailure(message);
    assert.equal(verdict.kind, 'real', `这条是真失败：${message}`);
  }
});

test('★ 规则：工具结果里的失败原因要取人话（content 是对象时不能变成 [object Object]）', () => {
  assert.equal(toolFailureText({ content: '直接的一段文字' }), '直接的一段文字');
  assert.equal(toolFailureText({ content: { message: '对象里的 message' } }), '对象里的 message');
  assert.equal(toolFailureText({ content: { error: '对象里的 error' } }), '对象里的 error');
  assert.equal(toolFailureText({ content: [{ type: 'text', text: '第一段' }, { type: 'text', text: '第二段' }] }), '第一段 第二段');
  assert.equal(toolFailureText({ content: null, meta: { message: 'meta 里的原因' } }), 'meta 里的原因');
  assert.ok(toolFailureText({ content: { error: { message: '嵌套一层' } } }).includes('嵌套一层'), '嵌套的也要取到');
});

test('★ 新口径：**一次工具失败不再进账本**（真失败也不记 —— 它进轮次简报）', () => {
  const failures = [
    { tool: 'cua_driver_native__list_windows', at: 1000, message: '【目标契约守卫】这次操作被拦下：这个会话还没有目标契约。' },
    { tool: 'pwsh', at: 4000, message: 'exit code 1: 目标路径不存在' },
  ];
  assert.equal(checkToolFailed({ failures }).length, 0, '工具失败一律不产出欠账条目');
  assert.equal(checkToolFailed({ failures: [] }).length, 0);
});

test('★ 例外：同一工具连续失败 ≥3 次且中间没成功过 → 记一条「工具 X 可能坏了」', () => {
  const failures = [
    { tool: 'pwsh', at: 1000, message: 'exit code 1: 第一次没跑成' },
    { tool: 'pwsh', at: 2000, message: 'exit code 1: 第二次还没成' },
    { tool: 'pwsh', at: 3000, message: 'exit code 1: 第三次也不行' },
  ];
  const hits = checkToolFailed({ failures, successes: [], sessionId: 's1' });
  assert.equal(hits.length, 1, '连续 3 次失败 → 一条（一个工具最多一条）');
  assert.equal(hits[0].check, 'tool-failed-broken');
  assert.match(hits[0].content, /工具 pwsh 可能坏了/);
  assert.match(hits[0].evidence, /连续失败 3 次/);
  assert.match(hits[0].evidence, /exit code 1/, '证据里要带得住人话原因');
  // ★ 检索锚点：**分维度**（会话 / 时间窗 / 事件类型 / 工具名 / 错误类别）。
  assert.equal(hits[0].anchor.sessionId, 's1');
  assert.equal(hits[0].anchor.toolName, 'pwsh', '锚点里有工具名这一维');
  assert.equal(hits[0].anchor.errorClass, 'exit-code-1', '锚点里有错误类别这一维');
  assert.deepEqual([...hits[0].anchor.eventTypes], ['tool-call', 'tool-result'], '锚点里有事件类型这一维');
  assert.equal(hits[0].anchor.timeFrom, 3000 - 60 * 1000, '时间窗 = 最近一次失败往前 60 秒');
  assert.equal(hits[0].anchor.timeTo, 3000 + 60 * 1000, '时间窗 = 最近一次失败往后 60 秒');
  assert.ok(Array.isArray(hits[0].anchor.targetHints), '锚点里有目标特征这一维');
  assert.ok(Array.isArray(hits[0].anchor.textHints), '锚点里有文本特征这一维（只存片段）');
  assert.ok(hits[0].anchor.textHints.join(' ').length <= 80, '文本特征不许存全文');
  // 只失败 2 次 → 不记。
  assert.equal(checkToolFailed({ failures: failures.slice(0, 2) }).length, 0, '不足 3 次不记');
  // 中间成功过一次 → 重新开始数（不够 3 次 → 不记）。
  assert.equal(checkToolFailed({
    failures,
    successes: [{ tool: 'pwsh', at: 1500 }],
  }).length, 0, '成功过就重新数');
  assert.equal(TOOL_FAILURE_BROKEN_THRESHOLD, 3, '阈值是 3 次');
});

test('★ 轮次简报：一行说清失败几次 / 几次被闸拦截或重试后成功 / 真失败点名', () => {
  const failures = [
    { tool: 'cua_driver_native__type_text', at: 1000, message: 'Retry with delivery_mode:foreground' },
    { tool: 'pwsh', at: 2000, message: 'exit code 1: 目标路径不存在' },
    { tool: 'pwsh', at: 3000, message: 'exit code 1: 又失败了' },
  ];
  const brief = buildToolFailureBrief({ failures, successes: [] });
  assert.match(brief, /本轮工具失败 3 次/);
  assert.match(brief, /1 次是被闸拦截或重试后成功/);
  assert.match(brief, /真失败 2 次/);
  assert.match(brief, /pwsh：exit code 1/, '真失败逐条点名（工具名 + 人话原因）');
  assert.ok(!brief.includes('delivery_mode'), '被闸拦下的不点名（那是合理的设计失败）');
  // 重试后成功 → 那几次不算真失败（也不点名）。
  const forgiven = buildToolFailureBrief({
    failures,
    successes: [{ tool: 'pwsh', at: 4000 }],
  });
  assert.match(forgiven, /3 次是被闸拦截或重试后成功/);
  assert.match(forgiven, /没有真失败/);
  // 没有失败 → 空串（不注入废话）。
  assert.equal(buildToolFailureBrief({ failures: [] }), '');
});

test('★ 历史清理：老口径记下的 tool-failed **全部**一次性 settle（留痕，不物理删除）', () => {
  const existing = [
    {
      id: 'd1-mw3jowa1',
      type: 'loose-end',
      content: '工具 cua_driver_native__list_windows 刚失败过，还没处理',
      evidence: 'tools/result：cua_driver_native__list_windows 返回 isError（【目标契约守卫】…）',
      check: 'tool-failed',
      status: 'open',
      at: 1000,
    },
    {
      id: 'd2-mw3jowa2',
      type: 'loose-end',
      content: '工具 pwsh 刚失败过，还没处理',
      evidence: 'tools/result：pwsh 返回 isError（exit code 1: 目标路径不存在）',
      check: 'tool-failed',
      status: 'open',
      at: 2000,
    },
    {
      id: 'd3-mw3jowa3',
      type: 'loose-end',
      content: '工具 pwsh 可能坏了（连续失败 3 次都没成功过）',
      evidence: 'tools/result：pwsh 连续失败 3 次',
      check: 'tool-failed-broken',
      status: 'open',
      at: 3000,
    },
    {
      id: 'd4-mw3jowa4',
      type: 'loose-end',
      content: '别的欠账',
      evidence: 'docs/x.md',
      check: 'git-dirty',
      status: 'open',
      at: 4000,
    },
  ];
  const stale = toolFailureDebtsToClear(existing);
  assert.equal(stale.length, 2, '老口径的 tool-failed 两条都要清（真失败那条也清 —— 新口径一律不记）');
  assert.deepEqual(stale.map((item) => item.id), ['d1-mw3jowa1', 'd2-mw3jowa2']);
  assert.match(stale[0].reason, /工具失败不再计入欠账/, '要写明为什么清（留痕）');
  // 例外不动：内容带「可能坏了」的那条是新口径下唯一仍进账本的工具类欠账。
  assert.ok(!stale.some((item) => item.id === 'd3-mw3jowa3'), '「可能坏了」那条不许被一起清掉');
  // 已清的（done）不动。
  assert.equal(toolFailureDebtsToClear([{ ...existing[0], status: 'done' }]).length, 0);
});

test('★ 规则：证据串能解析回「工具名 + 失败文本」（自动清账靠它）', () => {
  const parsed = parseToolFailureEvidence('tools/result：pwsh 返回 isError（exit code 1: 目标路径不存在）');
  assert.equal(parsed.tool, 'pwsh');
  assert.equal(parsed.message, 'exit code 1: 目标路径不存在');
  assert.equal(parseToolFailureEvidence('别的证据'), null, '不是这个格式的证据 → 不认');
});

test('★ 规则：信号表是**文本**判据（不按工具名白名单）', () => {
  assert.ok(TOOL_FAILURE_REJECTION_SIGNALS.length >= 4, '至少覆盖四类');
  for (const signal of TOOL_FAILURE_REJECTION_SIGNALS) {
    assert.ok(signal.id && signal.label && signal.patterns.length > 0, '每条信号都要有 id / 人话说明 / 判据');
    for (const pattern of signal.patterns) assert.ok(pattern instanceof RegExp, '判据是正则');
  }
  // 同一个工具名，两种文本 → 一个判成被拒绝、一个判成真失败（证明看的是文本不是名字）。
  const rejected = classifyToolFailure('not allowed: 规则拒绝');
  const real = classifyToolFailure('exit code 2: 真的坏了');
  assert.equal(rejected.kind, 'rejected');
  assert.equal(real.kind, 'real');
});

test('★ 规则：五个检查项里只有第五项受影响（其余四类不许被改）', () => {
  const candidates = runDebtAutoChecks({
    cwd: '',
    failures: [
      { tool: 'pwsh', at: 1000, message: 'exit code 1: 真失败' },
      { tool: 'pwsh', at: 2000, message: 'exit code 1: 真失败' },
      { tool: 'pwsh', at: 3000, message: 'exit code 1: 真失败' },
    ],
    successes: [],
    run: () => ({ status: 0, stdout: '', stderr: '' }),
    exists: () => false,
    readVersion: () => '0.1.0',
  });
  const checks = [...new Set(candidates.map((item) => item.check))];
  assert.deepEqual(checks, ['tool-failed-broken'], '只产出工具坏了这一类（其余四项的输入都没给，不该凭空冒出来）');
});

test('★ 规则：latestSuccessAfter 只认同名工具、且时间在之后', () => {
  assert.equal(latestSuccessAfter([{ tool: 'a', at: 10 }], 'a', 5), 10);
  assert.equal(latestSuccessAfter([{ tool: 'a', at: 10 }], 'a', 10), 0, '同时刻不算「之后」');
  assert.equal(latestSuccessAfter([{ tool: 'b', at: 10 }], 'a', 5), 0, '别的工具不算');
});

test('★ 回归（2026-11-06 真机假欠账）：**被自身校验拒绝 ≠ 工具坏了**', () => {
  // 这五条全是「宿主/插件按规则拒绝了这次调用」，工具本身完全正常。
  // 第一条就是真机上那条假欠账的原文。
  const rejected = [
    'Error: 目标校验只针对已完成任务：t19 当前状态是 failed，先让它 completed 再判定。',
    'update_task rejected: the Host ran the verify command(s) this work task declares and one failed',
    'Error: task t24 cannot be taken over yet: unfinished dependencies: t23',
    'Error: abortReason is not a declared property (additionalProperties: false)',
    'Error: 参数校验失败：需先完成 t19',
  ];
  for (const message of rejected) {
    const verdict = classifyToolFailure(message);
    assert.equal(verdict.kind, 'rejected', `这条应当判成「被拒绝」：${message.slice(0, 40)}`);
    assert.equal(verdict.signal, 'validation-rejected', '命中校验拒绝这一类');
    assert.ok(verdict.label.length > 0, '要有人话说明');
  }

  // 连续 3 次「校验拒绝」→ 一条都不记（这正是真机那条假欠账的成因）。
  const rejectedFailures = rejected.slice(0, 3).map((message, index) => ({
    tool: 'agent_teams_update_task',
    at: 1000 * (index + 1),
    message,
  }));
  assert.equal(
    checkToolFailed({ failures: rejectedFailures, successes: [], sessionId: 's1' }).length,
    0,
    '被校验拒绝不计入连续失败 —— 否则账本里会出现「工具可能坏了」的假欠账',
  );

  // 对照组：同样的次数、同样一个工具，但换成**真失败** → 照记一条。
  const realFailures = [1, 2, 3].map((n) => ({
    tool: 'pwsh',
    at: 1000 * n,
    message: `exit code 1: 第 ${n} 次真没跑成`,
  }));
  assert.equal(
    checkToolFailed({ failures: realFailures, successes: [], sessionId: 's1' }).length,
    1,
    '真失败仍然要记（别把这次修正做成「什么都不记」）',
  );
});

test('★ 交替：校验拒绝**既不计入也不重置**连续失败（既不奖也不罚）', () => {
  const tool = 'agent_teams_update_task';
  const real = (at) => ({ tool, at, message: `exit code 1: 第 ${at} 毫秒这次真没跑成` });
  const rejected = (at) => ({
    tool,
    at,
    message: 'Error: 目标校验只针对已完成任务：t19 当前状态是 failed，先让它 completed 再判定。',
  });

  // ① 真失败 ×2，中间夹一次校验拒绝 → 真失败只有 2 次 → 不产生（拒绝没有把前两次「续上」成第 3 次）。
  assert.equal(
    checkToolFailed({ failures: [real(1000), rejected(2000), real(3000)], successes: [], sessionId: 's1' }).length,
    0,
    '交替时真失败不足 3 次 → 不该记「工具可能坏了」',
  );

  // ② 真失败 ×3，中间夹一次校验拒绝 → 仍然产生（拒绝**不清空**连续计数）。
  const produced = checkToolFailed({
    failures: [real(1000), rejected(2000), real(3000), real(4000)],
    successes: [],
    sessionId: 's1',
  });
  assert.equal(produced.length, 1, '校验拒绝不许把已经连起来的真失败打断');
  assert.match(produced[0].content, /连续失败 3 次/, '只数真失败（4 条里 3 条真失败）');
  assert.match(produced[0].evidence, /真没跑成/, '证据取的是最后一次**真失败**，不是那句校验拒绝');

  // ③ 反过来：真失败 ×1 + 校验拒绝 ×3 → 还是不足 3 次 → 不产生。
  assert.equal(
    checkToolFailed({
      failures: [real(1000), rejected(2000), rejected(3000), rejected(4000)],
      successes: [],
      sessionId: 's1',
    }).length,
    0,
    '校验拒绝一条都不许被算成失败次数',
  );
});
