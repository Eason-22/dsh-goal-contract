/**
 * t19：**降级 / 缩减必须人类许可**（用户 2026-11-09 定的规矩）。
 *
 * 用户原话：「降级需要人类许可，否则只能继续做或者调研，如果人类一直超过 X 轮
 *   （我目前建议是 10 轮）没回复，就把所有目标的其他部分都跑完最后再统一汇报，
 *   不卡死在原地」。
 *
 * 起因：助手未经许可就把「契约对账闸」从「拦截」降成「只提示」，被用户当场纠正。
 *
 * ★ 本文件钉住**已经落地**的那两半：
 *   ① `rules.js` 的降级判定纯函数（条数变少 / 删掉已存在的验收条 / 目标被改写）；
 *   ② `tools.js` 工具层的 fail-closed 兜底（没拿到许可就不写账本）。
 * ★ **没有覆盖**的部分（本轮受 P0-5 源码守卫所限，未实现）：
 *   pre-execute 返回 ask 的审批通道、10 轮未回应的欠账兜底 —— 已在任务报告里如实说明。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { contractDowngradeReasons, isDowngradeAmend } from '../src/rules.js';
import { buildGoalToolDefinitions } from '../src/tools.js';
import { LEDGER_ALL_KINDS, createLedger, isLedgerKind, memoryLedgerPort } from '../src/ledger.js';
import { downgradePendingDebt } from '../src/debts.js';
import fs from 'node:fs';

const EXEC = { agent: { session: { id: 's-downgrade' } } };
const ACCEPTANCE = ['里程碑一：跑通测试', '里程碑二：真机验证', '里程碑三：重新启用插件'];

const toolOf = (defs, name) => defs.find((def) => def.name === name);

/** 造一个「已声明契约」的账本 + 工具集（可注入降级许可查询）。 */
async function declared(options = {}) {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    ledger,
    ...(typeof options.downgradeApproved === 'function'
      ? { downgradeApproved: options.downgradeApproved }
      : {}),
  });
  const declaredResult = await toolOf(defs, 'goal_declare').execute({
    objective: '修 dsh-goal-board 的「里程碑更新不了」：账本并发写、证据环境类失败、面板勾选一致',
    acceptance: ACCEPTANCE,
  }, EXEC);
  assert.equal(declaredResult.ok, true, `声明契约必须成功（实际：${declaredResult.message}）`);
  return { ledger, defs };
}

// ── ① 降级判定（纯函数）────────────────────────────────────────────────────

test('★ 降级判定：验收条变少 / 删掉已存在的验收条 / 目标被改写 → 是降级（并给出可读原因）', () => {
  const before = { objective: '修三个缺陷并真机验证', acceptance: [...ACCEPTANCE] };

  // 条数变少。
  const fewer = { ...before, acceptance: ACCEPTANCE.slice(0, 2) };
  assert.equal(isDowngradeAmend(before, fewer), true, '★★ 条数变少必须算降级');
  assert.match(contractDowngradeReasons(before, fewer).join('；'), /减到 2 条/u);

  // 条数不变但删掉了一条、换成新的。
  const swapped = { ...before, acceptance: ['里程碑一：跑通测试', '里程碑二：真机验证', '随便什么'] };
  assert.equal(isDowngradeAmend(before, swapped), true, '★★ 删掉已存在的验收条必须算降级');
  assert.match(contractDowngradeReasons(before, swapped).join('；'), /删掉了已存在的验收条/u);

  // 目标陈述被改写（保守：只要变了就要求人类确认）。
  const reworded = { ...before, objective: '先把能做的做了' };
  assert.equal(isDowngradeAmend(before, reworded), true, '★★ 目标被改写也必须确认');
  assert.match(contractDowngradeReasons(before, reworded).join('；'), /目标陈述被改写/u);
});

test('★★ 反证：只追加验收条 / 只改措辞且集合不变 / 只改 allow 或 deny 都不算降级', () => {
  const before = { objective: '同一句目标', acceptance: [...ACCEPTANCE] };
  // 追加。
  assert.deepEqual(contractDowngradeReasons(before, { ...before, acceptance: [...ACCEPTANCE, '里程碑四'] }), []);
  // 空白差异（同一条，换个空格写法）。
  assert.deepEqual(
    contractDowngradeReasons(before, { ...before, acceptance: ACCEPTANCE.map((text) => ` ${text} `) }),
    [],
    '★ 空白差异不算降级（否则正常 amend 会被误伤）',
  );
  // 只改 allow / deny。
  assert.deepEqual(contractDowngradeReasons(before, { ...before, allow: ['a.js'], deny: ['b.js'] }), []);
});

// ── ★★★ t83：降级判定按**里程碑总数**比较（两层验收）──────────────────────────

test('★★★ t83：删一条里程碑算降级；追加里程碑不算；删整条验收仍算降级', () => {
  const before = {
    objective: '同一句目标',
    acceptance: [{
      title: '跑通测试',
      milestones: [{ id: 'm1', title: '单测全绿' }, { id: 'm2', title: '真机跑一遍' }],
    }],
  };
  // ① 删一条里程碑 → 降级。
  const fewer = {
    ...before,
    acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿' }] }],
  };
  assert.equal(isDowngradeAmend(before, fewer), true, '★★ 删里程碑必须算降级');
  assert.match(contractDowngradeReasons(before, fewer).join('；'), /里程碑总数/u, '★ 要说清是里程碑少了');

  // ② 追加里程碑 → **不算**降级（总数变多）。
  const more = {
    ...before,
    acceptance: [{
      title: '跑通测试',
      milestones: [
        { id: 'm1', title: '单测全绿' },
        { id: 'm2', title: '真机跑一遍' },
        { id: 'm3', title: '再补一条' },
      ],
    }],
  };
  assert.deepEqual(contractDowngradeReasons(before, more), [], '★ 追加里程碑不算降级');

  // ③ 删掉整条验收 → 仍算降级。
  const dropped = { ...before, acceptance: [] };
  assert.equal(isDowngradeAmend(before, dropped), true, '★★ 删验收条目仍算降级');

  // ④ 里程碑**改名**（id 还在）→ 不算降级（它还在，只是换了说法）。
  const reworded = {
    ...before,
    acceptance: [{
      title: '跑通测试',
      milestones: [{ id: 'm1', title: '单测全绿（改个说法）' }, { id: 'm2', title: '真机跑一遍' }],
    }],
  };
  assert.deepEqual(contractDowngradeReasons(before, reworded), [], '★ 里程碑改名不算降级（id 还在）');

  // ⑤ 里程碑**换掉**（id 变了、总数没变）→ 算降级（总数没减，但少了一个）。
  const swapped = {
    ...before,
    acceptance: [{
      title: '跑通测试',
      milestones: [{ id: 'm1', title: '单测全绿' }, { id: 'm9', title: '换个说法' }],
    }],
  };
  assert.equal(isDowngradeAmend(before, swapped), true, '★★ 里程碑被换掉也算降级');
  assert.match(contractDowngradeReasons(before, swapped).join('；'), /删掉了已存在的里程碑/u);
});

// ── ② 工具层：未许可的降级被拒且不写账本 ────────────────────────────────────

test('★★ 未获人类许可的降级 → goal_amend 被拒、账本一条都没写', async () => {
  const { ledger, defs } = await declared({ downgradeApproved: async () => false });
  const revisionBefore = await ledger.currentRevision(EXEC.agent.session.id);
  const result = await toolOf(defs, 'goal_amend').execute({
    reason: '想先把验收标准降一降，做不完',
    acceptance: ['里程碑一：跑通测试'],
  }, EXEC);
  assert.equal(result.ok, false, '★★ 没许可的降级必须被拒');
  assert.match(result.message, /降级/u);
  assert.match(result.message, /人类许可/u, '★ 拒绝文案要说清「需要人类许可」');
  assert.match(result.message, /不改目标也一样能继续/u, '★ 要给另一条出路（继续做 / 调研）');
  assert.equal(await ledger.currentRevision(EXEC.agent.session.id), revisionBefore, '★★ 没写账本、修订号不动');
});

// ── ③ 反证：拿到许可后同一个降级被放行 ─────────────────────────────────────

test('★★ 拿到人类许可后，同一个降级照常执行（并真的写进账本）', async () => {
  const { ledger, defs } = await declared({ downgradeApproved: async () => true });
  const revisionBefore = await ledger.currentRevision(EXEC.agent.session.id);
  const result = await toolOf(defs, 'goal_amend').execute({
    reason: '用户已点头：先只做第一条里程碑',
    acceptance: ['里程碑一：跑通测试'],
  }, EXEC);
  assert.equal(result.ok, true, `★★ 有许可必须放行（实际：${result.message}）`);
  assert.equal(
    await ledger.currentRevision(EXEC.agent.session.id),
    revisionBefore + 1,
    '★ 放行后修订号必须 +1（账本真的写了）',
  );
  const current = await ledger.read(EXEC.agent.session.id);
  // ★ t83：验收读出来是**两层形状**（验收条目 + 里程碑）；旧式字符串被摊平成「没有里程碑的条目」。
  assert.deepEqual(current.acceptance, [{ title: '里程碑一：跑通测试', milestones: [] }]);
});

// ── ④ 反证：不减少验收条的普通 amend 不需要许可 ─────────────────────────────

test('★★ 普通 amend（只追加验收条 / 只改 allow）不需要人类点头，照常执行', async () => {
  const { defs } = await declared({ downgradeApproved: async () => false });
  const appended = await toolOf(defs, 'goal_amend').execute({
    reason: '追加一条新的验收条件',
    acceptance: [...ACCEPTANCE, '里程碑四：写回归用例'],
  }, EXEC);
  assert.equal(appended.ok, true, `★★ 追加不该被降级闸拦（实际：${appended.message}）`);

  const scopeOnly = await toolOf(defs, 'goal_amend').execute({
    reason: '只调允许范围，不动验收',
    allow: ['plugins/dsh-goal-board/src/rules.js'],
  }, EXEC);
  assert.equal(scopeOnly.ok, true, `★★ 只改 allow 不该被拦（实际：${scopeOnly.message}）`);
});

// ── ⑤ 账本 kind 白名单：两个留痕 kind 已被声明（严格 schema 不会炸）──────────

test('★ 账本 kind 白名单包含 downgrade-blocked / downgrade-approved，且能真的写进去', async () => {
  assert.equal(LEDGER_ALL_KINDS.includes('downgrade-blocked'), true, '★ 工具输出 schema 从这份常量派生');
  assert.equal(LEDGER_ALL_KINDS.includes('downgrade-approved'), true);
  assert.equal(isLedgerKind('downgrade-blocked'), true);
  assert.equal(isLedgerKind('downgrade-approved'), true);

  const ledger = createLedger(memoryLedgerPort());
  const blocked = await ledger.append({
    goalId: 's-downgrade', revision: 0, at: Date.now(), kind: 'downgrade-blocked', by: 'system',
    reasons: ['验收条从 3 条减到 1 条'],
  });
  const approved = await ledger.append({
    goalId: 's-downgrade', revision: 0, at: Date.now(), kind: 'downgrade-approved', by: 'user',
    reasons: ['验收条从 3 条减到 1 条'],
  });
  assert.equal(blocked.kind, 'downgrade-blocked');
  assert.equal(approved.kind, 'downgrade-approved');
  // ★ 已发现的缺口（如实钉住，不粉饰）：账本的 freezeEntry 只保留白名单字段，
  // ★ F2（t20 已修）：freezeEntry 现在保留 `reasons` —— 留痕读得出「为什么被判降级」。
  assert.match(String((approved.reasons ?? []).join('；')), /减到 1 条|删掉了已存在的验收条/u, '★ 留痕必须带具体原因');
});


test('★ waterfall：两个 pre-execute 监听器，前一个返回 undefined、后一个返回 ask → ask 生效', () => {
  // ★ 复刻本仓注释的结论（src/index.js:2689-2691）：tools/pre-execute 是**可扩展 waterfall**，
  //   前一个 listener 返回 undefined 只是「不表态」，后面的返回值继续生效；
  //   所以「问人」放这里，而「硬拦截」必须在工具层（tools.js 的 handleAmend）。
  const listeners = [
    () => undefined,
    () => ({ kind: 'ask', reason: '降级 / 缩减需要人类许可' }),
  ];
  const decide = () => {
    for (const listener of listeners) {
      const decision = listener();
      if (decision !== undefined && decision !== null) return decision;
    }
    return undefined;
  };
  const result = decide();
  assert.equal(result?.kind, 'ask', '★★ 后者返回的 ask 必须生效（并入宿主审批 seam）');
  assert.match(String(result.reason), /人类许可/u);
});

test('★★ 10 轮兜底：欠账写清「挂起 N 轮」+ 原因，且明确**不是**自动允许降级', async () => {
  const debt = downgradePendingDebt({ sessionId: 's-downgrade', rounds: 10, reasons: ['验收条从 3 条减到 1 条'], limit: 10 });
  assert.equal(debt.type, 'owed', '★ 类型是 owed（面板可见欠账）');
  assert.match(String(debt.content), /降级请求已挂起 10 轮/u, '★ 内容要写清挂了几轮');
  assert.match(String(debt.content), /减到 1 条/u, '★ 欠账要带具体原因');
  assert.match(String(debt.evidence), /降级永远需要人类点头/u, '★★ 兜底不许被理解成「10 轮后自动允许」');
  const ledger = createLedger(memoryLedgerPort());
  const pending = await ledger.append({
    goalId: 's-downgrade', revision: 0, at: Date.now(), kind: 'downgrade-pending',
    reasons: ['验收条从 3 条减到 1 条'],
  });
  assert.equal(pending.kind, 'downgrade-pending', '★ 轮次计数载体能落账本（抗重启）');
  assert.deepEqual(pending.reasons, ['验收条从 3 条减到 1 条'], '★ 兜底留痕也带原因');
});

test('★ 源码守卫：index.js 里必须真的挂了降级问人 handler（防止只改测试）', () => {
  const source = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
  assert.match(source, /tools\/pre-execute/u, '★ 问人只能放 pre-execute（guard 问不了人）');
  assert.doesNotMatch(source, /kind: 'ask'/u, '★★ 不许用 {kind:\'ask\'}：本机审批策略 never 会把它判成拒绝');
  assert.match(source, /kind: 'deny'/u, '★ 必须返回 deny（本机 ask 会被宿主确定性判成拒绝）');
  assert.match(source, /GOAL_DOWNGRADE_PENDING_ROUNDS/u, '★ 必须有轮次上限');
  assert.match(source, /downgradePendingDebt/u, '★ 兜底必须挂可见欠账');
  assert.match(source, /contractDowngradeReasons/u, '★ 判定必须走 rules.js 的纯函数');
  assert.match(source, /const goalChangeGate = \(execution\) => \{/u, '★★ P0-5 的闸必须仍是同步函数（本单没动它）');
});

// ★★★ t65：降级许可的唯一判定口（fail-closed）—— 这三条是「这道闸真的会拦」的守卫。
import { resolveDowngradeApproval } from '../src/tools.js';

test('★★★ t65 用户 10 分钟内发过话 → 降级允许', async () => {
    const ok = await resolveDowngradeApproval(
        async ({ goalId }) => goalId === 'goal-t65',
        { goalId: 'goal-t65', reasons: ['删掉一条验收'] },
    );
    assert.equal(ok, true, '用户本人刚发过话 → 允许降级');
});

test('★★★ t65 用户没发过话 → 拒绝（文案由工具层给出「本人发话」）', async () => {
    const ok = await resolveDowngradeApproval(
        async () => false,
        { goalId: 'goal-t65', reasons: ['降低目标要求'] },
    );
    assert.equal(ok, false, '没发话就是没许可，必须拒绝');
});

test('★★★ t65 回调**未注入** → fail-closed 拒绝（防止将来又变回恒真）', async () => {
    assert.equal(
        await resolveDowngradeApproval(undefined, { goalId: 'goal-t65', reasons: ['缩减范围'] }),
        false,
        '★ 未注入必须是拒绝，不是放行',
    );
    assert.equal(
        await resolveDowngradeApproval(null, { goalId: 'goal-t65', reasons: ['缩减范围'] }),
        false,
        '★ null 同样按未注入处理',
    );
});

test('★★ t65 回调抛错 → 拒绝（留痕但不放行）', async () => {
    const warned = [];
    const ok = await resolveDowngradeApproval(
        async () => { throw new Error('lookup-boom'); },
        { goalId: 'goal-t65', reasons: [] },
        { warn: (message) => warned.push(message) },
    );
    assert.equal(ok, false, '查询失败按未许可处理');
    assert.equal(warned.length, 1, '失败要留痕');
});
// ── ★★★ t69：接线守卫 + 工具层三条守卫 ─────────────────────────────────

/** 取一段源码里「对象字面量的键」（按行首缩进取，注释行跳过）。 */
function keysAtIndent(text, indent) {
  const out = new Set();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\/\/.*$/u, '');
    if (line.trim() === '') continue;
    const m = new RegExp('^\\s{' + indent + '}([A-Za-z_$][\\w$]*)\\s*(?:[,:=])', 'u').exec(line);
    if (m) out.add(m[1]);
  }
  return out;
}

/**
 * ★★★ t69 接线守卫：**index.js 注入给 registerGoalTools 的每一个键**，
 * 都必须在 registerGoalTools 的参数表和它对 buildGoalToolDefinitions 的调用里**同时出现**。
 *
 * 为什么要有这条：2026-11-10 实测发现 `downgradeApproved` 只注到了 registerGoalTools，
 * 中间层没转发 → 真机上降级闸永远拿不到许可 → **用户说了「可以降」也过不去**。
 * 同一个病已经复发过三次（reviewEvidence / userSpokeAtLookup / 现在这个），
 * 所以这里**遍历键名比对**，不是只钉那一个名字。
 */
test('★★★ t69 接线守卫：注入 registerGoalTools 的每个键都必须层层转发到 buildGoalToolDefinitions', () => {
  const indexSource = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
  const toolsSource = fs.readFileSync(new URL('../src/tools.js', import.meta.url), 'utf8');

  // ① index.js 里 registerGoalTools(ctx, { … }) 的键（8 空格缩进）。
  const callAt = indexSource.indexOf('registerGoalTools(ctx, {');
  assert.ok(callAt > 0, 'index.js 里要能找到 registerGoalTools(ctx, { 调用');
  const callEnd = indexSource.indexOf('\n      });', callAt);
  assert.ok(callEnd > callAt, 'index.js 的调用块要有明确的收尾');
  const injected = keysAtIndent(indexSource.slice(callAt, callEnd), 8);
  assert.ok(injected.size >= 5, `注入键要能解析出来（实际 ${injected.size} 个）`);

  // ② tools.js：参数表 / 转发调用 两段。
  const registerAt = toolsSource.indexOf('export function registerGoalTools(ctx, {');
  assert.ok(registerAt > 0, 'tools.js 里要能找到 registerGoalTools 定义');
  const forwardAt = toolsSource.indexOf('const definitions = buildGoalToolDefinitions({', registerAt);
  assert.ok(forwardAt > registerAt, 'registerGoalTools 里要能找到 buildGoalToolDefinitions 调用');
  const paramKeys = keysAtIndent(toolsSource.slice(registerAt, forwardAt), 4);
  // ★ 转发既可能是「平铺 + 默认值」，也可能是 `...(typeof x === 'function' ? { x } : {})` 这种条件转发，
  //   所以这里同时认两种写法：行首键名，以及对象里的 `{ x }` 短写。
  const forwardText = toolsSource.slice(forwardAt, forwardAt + 4000).replace(/\/\/.*$/gmu, '');
  const forwardKeys = new Set(keysAtIndent(forwardText, 8));
  for (const key of injected) {
    if (new RegExp('[{,]\\s*' + key + '\\s*[},:]', 'u').test(forwardText)) forwardKeys.add(key);
  }
  // ★ 中间层自己消费、按设计不往下转发的键（写清原因，别拿来当漏转发的遮羞布）。
  const NOT_FORWARDED_BY_DESIGN = new Set([
    'onToolsRegistered', // 它是 registerGoalTools 自己的注册回调，buildGoalToolDefinitions 不需要它
  ]);

  const missingParam = [...injected].filter((key) => !paramKeys.has(key));
  const missingForward = [...injected]
    .filter((key) => !NOT_FORWARDED_BY_DESIGN.has(key))
    .filter((key) => !forwardKeys.has(key));
  assert.deepEqual(missingParam, [], `★ 这些键注入了却没在 registerGoalTools 参数表里：${missingParam.join('、')}`);
  assert.deepEqual(missingForward, [], `★ 这些键在中间层断线（没转发给 buildGoalToolDefinitions）：${missingForward.join('、')}`);
});

test('★★★ t69 工具层：未注入降级许可 → 改写目标必须被拒（fail-closed）', async () => {
  const { defs } = await declared();
  const amended = await toolOf(defs, 'goal_amend').execute({
    reason: '用户要求换一个目标陈述',
    objective: '换一个不同的目标陈述（会触发降级判定）',
  }, EXEC);
  assert.equal(amended.ok, false, '★ 未注入 = 没有许可，必须拒绝');
  assert.match(String(amended.message ?? ''), /本人发话/u, '★ 文案要告诉用户真实出口：本人发话');
});

test('★★★ t69 工具层：注入「未许可」→ 拒绝；注入「已许可」→ 放行', async () => {
  const denied = await declared({ downgradeApproved: async () => false });
  const rejected = await toolOf(denied.defs, 'goal_amend').execute({
    reason: '用户要求换一个目标陈述',
    objective: '换一个不同的目标陈述（会触发降级判定）',
  }, EXEC);
  assert.equal(rejected.ok, false, '★ 回调说没许可就必须拒');

  const allowed = await declared({ downgradeApproved: async () => true });
  const accepted = await toolOf(allowed.defs, 'goal_amend').execute({
    reason: '用户要求换一个目标陈述',
    objective: '换一个不同的目标陈述（会触发降级判定）',
  }, EXEC);
  assert.equal(accepted.ok, true, `★ 回调说已许可就必须放行（实际：${accepted.message}）`);
});