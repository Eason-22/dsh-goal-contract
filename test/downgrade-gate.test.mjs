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
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/downgrade-gate.test.mjs' });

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
  const declaredResult = await toolOf(defs, 'goal_lifecycle').execute({ action: 'declare',
    objective: '修 dsh-goal-contract 的「里程碑更新不了」：账本并发写、证据环境类失败、面板勾选一致',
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

// ── ★★ t5：里程碑 done 翻转 = 降级（模型不许自己宣布验收已完成）──────────────────
//
// 复核者 t4 发现的 F-D：模型可以调 goal_amend 把某条里程碑写成 done:true，
// 而这个动作**不算降级** → reasons 为空 → 不触发人类许可闸 →
// 那条里程碑从此不再进 goal_complete 的验收拦截清单（账本里没有对应的 accept 记录，
// 只有契约里的声明）—— 净效果就是「模型自己把验收标成完成，绕过人类确认」。
// 而别的放松动作（删条目 / 删里程碑）都要人类点头，唯独这个不用 → 不一致。
//
// ★ 判据是**方向敏感**的（最容易写反的地方）：
//   · done false → true = **放松**（宣布做到了）→ 判降级；
//   · done true → false = **收紧**（收回声明）→ 不判降级；
//   · **新增**一条带 done:true 的里程碑 → ★★ t85（F-3）**已改口径**：也判降级。
//     以前这里写着「新增 = 追加，不是翻转 → 不判降级」—— 那正是漏洞：
//     模型只要**新增**一条带 done:true 的里程碑（不动任何已有里程碑），
//     就能凭空造出「已完成」，账本里却没有 accept 记录（= 没有证据）。
//     追加**不带 done** 的里程碑仍然不算降级（那只是把验收拆细）。

const MILESTONE_ACCEPTANCE = [{
  title: '跑通测试',
  milestones: [
    { id: 'm1', title: '单测全绿' },
    { id: 'm2', title: '真机跑一遍' },
  ],
}];

const MILESTONE_ACCEPTANCE_M1_DONE = [{
  title: '跑通测试',
  milestones: [
    { id: 'm1', title: '单测全绿', done: true },
    { id: 'm2', title: '真机跑一遍' },
  ],
}];

test('★★ t5：已存在的里程碑 done 从 false 翻成 true → 判降级（并给出可读原因）', () => {
  const before = { objective: '把里程碑做完并真机验证', acceptance: MILESTONE_ACCEPTANCE };
  const after = { objective: '把里程碑做完并真机验证', acceptance: MILESTONE_ACCEPTANCE_M1_DONE };
  assert.equal(isDowngradeAmend(before, after), true, '★★ 自己把里程碑标成已完成 = 放松验收 = 降级');
  const reasons = contractDowngradeReasons(before, after);
  assert.equal(reasons.length, 1, '★★ 只报这一条（别的都没变）');
  assert.match(reasons.join('；'), /标成已完成/u, '★ 原因要说清是「把里程碑标成已完成」');
  assert.match(reasons.join('；'), /m1/u, '★ 原因要点名是哪一个里程碑');
});

test('★★ t5 反证①：done 从 true 翻成 false（收紧方向）不得判降级', () => {
  const before = {
    objective: '把里程碑做完并真机验证',
    acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿', done: true }] }],
  };
  const after = {
    objective: '把里程碑做完并真机验证',
    acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿', done: false }] }],
  };
  assert.deepEqual(contractDowngradeReasons(before, after), [], '★★ 收回「已完成」声明是收紧，不算降级');
  assert.equal(isDowngradeAmend(before, after), false);
});

test('★★ t5 反证②（t85 F-3 已改口径）：新增一条带 done:true 的里程碑 → **算降级**', () => {
  const before = {
    objective: '把里程碑做完并真机验证',
    acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿' }] }],
  };
  const after = {
    objective: '把里程碑做完并真机验证',
    acceptance: [{
      title: '跑通测试',
      milestones: [
        { id: 'm1', title: '单测全绿' },
        { id: 'm2', title: '顺带写个文档', done: true },
      ],
    }],
  };
  // ★★ t85（F-3）改判据：以前这里断言「不算降级（哪怕它自带 done:true）」——
  //   那正是「无证据的自我宣布完成」那条漏洞（模型只要**新增**一条带 done:true 的
  //   里程碑，就能凭空造出「已完成」，账本里却没有 accept 记录）。
  //   现在：新增带 done:true 的里程碑 = **放松验收标准** = 要人类点头（同删条目 / 删里程碑）。
  const reasons = contractDowngradeReasons(before, after);
  assert.equal(reasons.length > 0, true, '★★ 新增带 done:true 的里程碑必须算降级');
  assert.match(reasons.join('；'), /新增一条已标成完成的里程碑/u, '★ 拒因要说清是哪一条动作');
  assert.equal(isDowngradeAmend(before, after), true);

  // ★ 反过来：**追加一条不带 done 的里程碑**仍然不算降级（不许把闸变成死锁）。
  const plainAdd = {
    objective: '把里程碑做完并真机验证',
    acceptance: [{
      title: '跑通测试',
      milestones: [
        { id: 'm1', title: '单测全绿' },
        { id: 'm2', title: '顺带写个文档' },
      ],
    }],
  };
  assert.deepEqual(contractDowngradeReasons(before, plainAdd), [], '★★ 追加不带 done 的里程碑不算降级');
});

// ★★ 2026-11-14 用户拍板（原话：「再把降级判断去掉，降级的闸不要了，误判率太高了」；
//    追问「要不要至少留一句提示」→「有目标和里程碑变更记账和浮窗提示就行，其他的降级相关拦截都不要了」）：
//    降级**不再拦截**，但判定能力仍然保留（纯函数那几条测试还在测原因文案），
//    账本照写、面板照弹 —— 所以这条从「必须被拒」改成「必须放行且账本真的写了」。
test('★★ t5：模型用 goal_amend 把里程碑标成已完成 → **放行**、账本照记（2026-11-14 起降级闸不拦）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({ ledger, downgradeApproved: async () => false });
  const declaredResult = await toolOf(defs, 'goal_lifecycle').execute({ action: 'declare',
    objective: '把里程碑做完并真机验证',
    acceptance: MILESTONE_ACCEPTANCE,
  }, EXEC);
  assert.equal(declaredResult.ok, true, `声明契约必须成功（实际：${declaredResult.message}）`);
  const revisionBefore = await ledger.currentRevision(EXEC.agent.session.id);
  const result = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend',
    reason: '这条其实已经做完了，我先标上',
    acceptance: MILESTONE_ACCEPTANCE_M1_DONE,
  }, EXEC);
  assert.equal(result.ok, true, `★★ 降级闸已取消：没人类许可也要放行（实际：${result.message}）`);
  assert.equal(
    await ledger.currentRevision(EXEC.agent.session.id),
    revisionBefore + 1,
    '★★ 放行后账本照记（修订号 +1）—— 用户要的是「有记账和浮窗提示就行」',
  );
  const current = await ledger.read(EXEC.agent.session.id);
  assert.equal(current.acceptance[0].milestones[0].done, true, '★ 契约里那条里程碑真的被标成已完成');
});

test('★★ t5：拿到人类许可后，同一个「标成已完成」照常执行（闸被触发了，不是硬拦）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({ ledger, downgradeApproved: async () => true });
  await toolOf(defs, 'goal_lifecycle').execute({ action: 'declare',
    objective: '把里程碑做完并真机验证',
    acceptance: MILESTONE_ACCEPTANCE,
  }, EXEC);
  const revisionBefore = await ledger.currentRevision(EXEC.agent.session.id);
  const result = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend',
    reason: '用户已点头：这条确实做完了',
    acceptance: MILESTONE_ACCEPTANCE_M1_DONE,
  }, EXEC);
  assert.equal(result.ok, true, `★★ 有许可必须放行（实际：${result.message}）`);
  assert.equal(
    await ledger.currentRevision(EXEC.agent.session.id),
    revisionBefore + 1,
    '★ 放行后修订号 +1（账本真的写了）',
  );
  const current = await ledger.read(EXEC.agent.session.id);
  assert.equal(current.acceptance[0].milestones[0].done, true, '★ 契约里那条里程碑真的被标成已完成');
});

test('★ t5（t85 F-3 已改口径）：首次声明带 done:true 的里程碑 → 没人类许可就拒、账本一字不写', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({ ledger, downgradeApproved: async () => false });
  const result = await toolOf(defs, 'goal_lifecycle').execute({ action: 'declare',
    objective: '把里程碑做完并真机验证',
    acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿', done: true }] }],
  }, EXEC);
  // ★★ t85（F-3）：以前这里断言「首次声明不是降级，不该被许可闸拦」——
  //   那正是漏洞：模型从零声明一份带 done:true 的契约，就把整道降级闸绕开了
  //   （账本里没有任何 accept 记录 = 没有证据，却已经是「已完成」）。
  //   现在：首次声明与修订走**同一把尺子** —— 声明即已完成也算「放松验收标准」，要人类点头。
  assert.equal(result.ok, false, `★★ 没人类许可就自己标完成必须被拒（实际：${result.message}）`);
  assert.match(result.message, /人类许可/u, '★ 拒因要说清要人类许可');
  assert.match(result.message, /done/u, '★ 拒因要说清是哪个字段');
  assert.equal(await ledger.read(EXEC.agent.session.id), null, '★★ 没写账本、契约一个字都没落');
});

test('★ t5（t85 F-3 已改口径）：拿到人类许可后，首次声明带 done:true 的里程碑照常成功', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({ ledger, downgradeApproved: async () => true });
  const result = await toolOf(defs, 'goal_lifecycle').execute({ action: 'declare',
    objective: '把里程碑做完并真机验证',
    acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿', done: true }] }],
  }, EXEC);
  assert.equal(result.ok, true, `★★ 有许可必须放行（实际：${result.message}）`);
  const current = await ledger.read(EXEC.agent.session.id);
  assert.equal(current.acceptance[0].milestones[0].done, true, '★ 声明里的 done 原样落契约');
});

// ── ★★ t7（F-E）：重复 goal_lifecycle 也必须过降级闸（换个工具名不能绕过）─────────
//
// 复核者 t6 发现的 F-E：handleDeclare 以前**不调用** contractDowngradeReasons，
// 而重复 declare 记进账本的却是 kind='amend' 的条目 ——
// 「账本记的是修订，走的却是没有闸的那条路」：
// 模型把里程碑写成 done:true、改调 goal_lifecycle 就能绕过 goal_amend 的闸。
// ★ 顺序跟 handleAmend 一样：闸在**写账本之前**（拒绝 → 账本一字不写）。

test('★★ t7：重复 goal_lifecycle 把里程碑标成已完成 → **放行**、账本照记（2026-11-14 起降级闸不拦）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({ ledger, downgradeApproved: async () => false });
  const declare = toolOf(defs, 'goal_lifecycle');
  const declared = await declare.execute({ action: 'declare',
    objective: '把里程碑做完并真机验证',
    acceptance: MILESTONE_ACCEPTANCE,
  }, EXEC);
  assert.equal(declared.ok, true, `首次声明必须成功（实际：${declared.message}）`);
  const revisionBefore = await ledger.currentRevision(EXEC.agent.session.id);
  // ★ 换个工具名（goal_lifecycle 而不是 goal_amend）把 m1 写成 done:true —— 以前是一条绕过闸的路，
  //   现在闸本身取消，两条路都放行；这条测试保证「换工具名」不会再有任何差异。
  const result = await declare.execute({ action: 'declare',
    objective: '把里程碑做完并真机验证',
    acceptance: MILESTONE_ACCEPTANCE_M1_DONE,
  }, EXEC);
  assert.equal(result.ok, true, `★★ 降级闸已取消：重复 declare 也必须放行（实际：${result.message}）`);
  assert.equal(
    await ledger.currentRevision(EXEC.agent.session.id),
    revisionBefore + 1,
    '★★ 放行后账本照记（修订号 +1）',
  );
  const current = await ledger.read(EXEC.agent.session.id);
  assert.equal(current.acceptance[0].milestones[0].done, true, '★ 契约里那条里程碑真的被标成已完成');
});

test('★★ t7：重复 goal_lifecycle 但没有降级改动（只追加一条验收）→ 正常通过', async () => {
  const ledger = createLedger(memoryLedgerPort());
  // ★ v5（t28 N5）：改验收现在要**宿主记录的批准**（面板点击 / 闸问过之后用户本人发过话）；
  //   降级闸本身仍然不拦（它只记录、不拒绝）—— 这里给的是「用户已批准」。
  const defs = buildGoalToolDefinitions({ ledger, downgradeApproved: async () => true });
  const declare = toolOf(defs, 'goal_lifecycle');
  await declare.execute({ action: 'declare',
    objective: '把里程碑做完并真机验证',
    acceptance: MILESTONE_ACCEPTANCE,
  }, EXEC);
  const revisionBefore = await ledger.currentRevision(EXEC.agent.session.id);
  const result = await declare.execute({ action: 'declare',
    objective: '把里程碑做完并真机验证',
    acceptance: [
      ...MILESTONE_ACCEPTANCE,
      { title: '写文档', milestones: [{ id: 'm1', title: '起草' }] },
    ],
  }, EXEC);
  assert.equal(result.ok, true, `★★ 正常修订不许被降级闸拦（实际：${result.message}）`);
  assert.equal(
    await ledger.currentRevision(EXEC.agent.session.id),
    revisionBefore + 1,
    '★ 修订号 +1（账本真的写了）',
  );
});

test('★★ t7：拿到人类许可后，重复 declare 的降级照常执行（闸被触发了，不是硬拦）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({ ledger, downgradeApproved: async () => true });
  const declare = toolOf(defs, 'goal_lifecycle');
  await declare.execute({ action: 'declare',
    objective: '把里程碑做完并真机验证',
    acceptance: MILESTONE_ACCEPTANCE,
  }, EXEC);
  const revisionBefore = await ledger.currentRevision(EXEC.agent.session.id);
  const result = await declare.execute({ action: 'declare',
    objective: '把里程碑做完并真机验证',
    acceptance: MILESTONE_ACCEPTANCE_M1_DONE,
  }, EXEC);
  assert.equal(result.ok, true, `★★ 有许可必须放行（实际：${result.message}）`);
  assert.equal(
    await ledger.currentRevision(EXEC.agent.session.id),
    revisionBefore + 1,
    '★ 放行后修订号 +1（账本真的写了）',
  );
  const current = await ledger.read(EXEC.agent.session.id);
  assert.equal(current.acceptance[0].milestones[0].done, true, '★ 契约里那条里程碑真的被标成已完成');
});

test('★ t7：首次 declare（current 为 null）记的是 declare，不是修订', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({ ledger, downgradeApproved: async () => false });
  const result = await toolOf(defs, 'goal_lifecycle').execute({ action: 'declare',
    objective: '把里程碑做完并真机验证',
    acceptance: MILESTONE_ACCEPTANCE,
  }, EXEC);
  // ★ 这条用例的**本意**是「首次声明记成 declare，不是 amend」。
  //   ★ t85（F-3）改了夹具：以前这里用「带 done:true 的里程碑」当夹具，
  //     那条断言正好钉住了 F-3 那个漏洞（首次声明可以凭空宣布完成）。
  //     现在夹具换成**不带 done** 的正常里程碑，用例的本意（declare vs amend）不受影响。
  assert.equal(result.ok, true, `★ 首次声明（不带 done）照常成功（实际：${result.message}）`);
  const current = await ledger.read(EXEC.agent.session.id);
  assert.ok(current, '★ 契约落账了');
  const entries = await ledger.history(EXEC.agent.session.id);
  assert.equal(entries.filter((entry) => entry.kind === 'amend').length, 0, '★ 首次声明不许记成修订');
  assert.equal(entries.filter((entry) => entry.kind === 'declare').length, 1, '★ 首次声明记成 declare');
});

// ── ★★ t9（F-H / F-I）：重复 declare 的两种「静默清空」都要堵住 ──────────────────
//
// F-H（high）：「清空验收清单」这个行为要**有用例钉住** —— 重复 declare 想把验收清单清掉，
//   必须被降级闸拒（账本零写入），读回来的契约里验收条一条不少。
//
// F-I（medium）：重复 declare 的**未给字段不许被清空** —— 以前 base 是 emptyContract()，
//   「只带 objective」会把 allow / deny 一起清掉；deny（禁止项）被清空 = 范围变宽 = 实质放松，
//   而降级判定按设计不看 allow / deny → 那把闸拦不住。
//   修法：已有契约时 base = current（与 handleAmend 的 normalizeContract(patch, current) 一致）——
//   **没给 = 继承**，不是清空。

test('★★ t9 F-H：重复 declare 想清空验收清单 → **放行**、账本照记（2026-11-14 起降级闸不拦）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  // ★ v5（t28 N5）：重复 declare 改验收也要宿主记录的批准（这里给「已批准」）。
  const defs = buildGoalToolDefinitions({ ledger, downgradeApproved: async () => true });
  const declare = toolOf(defs, 'goal_lifecycle');
  await declare.execute({ action: 'declare',
    objective: '把里程碑做完并真机验证',
    acceptance: MILESTONE_ACCEPTANCE,
  }, EXEC);
  const revisionBefore = await ledger.currentRevision(EXEC.agent.session.id);
  const entriesBefore = (await ledger.history(EXEC.agent.session.id)).length;

  // ① **显式**把验收清单清空 → 现在放行（降级闸已取消），账本照记。
  //    ★★ 这是用户 2026-11-14 亲口认下的代价：「有目标和里程碑变更记账和浮窗提示就行，
  //       其他的降级相关拦截都不要了」。所以这里要**钉住放行 + 记账**，
  //       而不是继续断言「必须被拒」——后者测的是已经不存在的闸。
  const cleared = await declare.execute({ action: 'declare',
    objective: '把里程碑做完并真机验证',
    acceptance: [],
  }, EXEC);
  assert.equal(cleared.ok, true, `★★ 降级闸已取消：清空验收清单也必须放行（实际：${cleared.message}）`);
  assert.equal(
    await ledger.currentRevision(EXEC.agent.session.id),
    revisionBefore + 1,
    '★★ 放行后账本照记（修订号 +1）',
  );
  assert.equal(
    (await ledger.history(EXEC.agent.session.id)).length,
    entriesBefore + 1,
    '★★ 账本真的多了一条（变更可追）',
  );
  let current = await ledger.read(EXEC.agent.session.id);
  assert.equal(current.acceptance.length, 0, '★ 验收条确实被清空（这是这个决定的真实后果，不许装作没发生）');

  // ② **只带 objective**（目标陈述改了）→ 同样放行；未给的字段仍然继承（不是清空）。
  const onlyObjective = await declare.execute({ action: 'declare', objective: '换个目标先做别的' }, EXEC);
  assert.equal(onlyObjective.ok, true, `★★ 只带 objective 的重复 declare 也必须放行（实际：${onlyObjective.message}）`);
  assert.equal(
    await ledger.currentRevision(EXEC.agent.session.id),
    revisionBefore + 2,
    '★★ 修订号再 +1',
  );
  current = await ledger.read(EXEC.agent.session.id);
  assert.equal(current.objective, '换个目标先做别的', '★ 目标陈述真的改了');
  assert.equal(current.acceptance.length, 0, '★ 未给 acceptance = 继承（上一轮已经是 0 条，不是被这次清掉的）');
});

test('★★ t9 F-I：重复 declare 只带 objective → deny / allow / 验收条都不许被静默清空', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({ ledger, downgradeApproved: async () => false });
  const declare = toolOf(defs, 'goal_lifecycle');
  await declare.execute({ action: 'declare',
    objective: '把里程碑做完并真机验证',
    allow: ['plugins/dsh-goal-contract/src/'],
    deny: ['plugins/dsh-goal-contract/dist/'],
    acceptance: MILESTONE_ACCEPTANCE,
  }, EXEC);
  const revisionBefore = await ledger.currentRevision(EXEC.agent.session.id);

  // ① 改目标陈述 → 现在放行（降级闸已取消），但**不许把 deny / allow 悄悄清掉**
  //    （未给字段 = 继承，不是清空 —— 这条与降级闸无关，是 normalizeContract 的继承语义）。
  const passed = await declare.execute({ action: 'declare', objective: '换个目标先做别的' }, EXEC);
  assert.equal(passed.ok, true, `★★ 降级闸已取消：只带 objective 的重复 declare 必须放行（实际：${passed.message}）`);
  assert.equal(await ledger.currentRevision(EXEC.agent.session.id), revisionBefore + 1, '★★ 放行后账本照记');
  let current = await ledger.read(EXEC.agent.session.id);
  assert.deepEqual(current.deny, ['plugins/dsh-goal-contract/dist/'], '★★ deny 不许被静默清空');
  assert.deepEqual(current.allow, ['plugins/dsh-goal-contract/src/'], '★★ allow 不许被静默清空');
  assert.equal(current.acceptance.length, 1, '★★ 验收条一条不少');

  // ② 再改一次目标陈述（换个新句子，避免撞上 t11 的空修订守卫）→ 照样放行、未给字段照样继承。
  const allowedDefs = buildGoalToolDefinitions({ ledger, downgradeApproved: async () => true });
  const allowed = await toolOf(allowedDefs, 'goal_lifecycle').execute({ action: 'declare', objective: '再换个说法试试' }, EXEC);
  assert.equal(allowed.ok, true, `★★ 改目标陈述必须放行（实际：${allowed.message}）`);
  current = await ledger.read(EXEC.agent.session.id);
  assert.deepEqual(current.deny, ['plugins/dsh-goal-contract/dist/'], '★★ 也不许静默清空 deny');
  assert.deepEqual(current.allow, ['plugins/dsh-goal-contract/src/'], '★★ 也不许静默清空 allow');
  assert.equal(current.acceptance.length, 1, '★★ 验收条也一条不少');
  assert.equal(current.objective, '再换个说法试试', '★ 改掉的目标陈述确实写进去了（只有未给字段才继承）');

  // ③ 只带 objective、目标陈述**不变** → 什么都没变（空转修订）→ **被 t11 的空修订守卫拒**
  //    （拒因不是降级，是「没有任何字段真的变化」），但契约一条都没被动过。
  const same = await toolOf(allowedDefs, 'goal_lifecycle').execute({ action: 'declare', objective: '再换个说法试试' }, EXEC);
  assert.equal(same.ok, false, '★★ 空转修订必须被拒（t11 的空修订硬拒绝）');
  assert.match(same.message, /没有任何字段真的变化/u, '★ 拒因要说清是空修订');
  current = await ledger.read(EXEC.agent.session.id);
  assert.deepEqual(current.deny, ['plugins/dsh-goal-contract/dist/'], '★★ 空转修订也不许清空 deny');
  assert.deepEqual(current.allow, ['plugins/dsh-goal-contract/src/'], '★★ 空转修订也不许清空 allow');
  assert.equal(current.acceptance.length, 1, '★★ 验收条一条不少');
});

// ── ★★ t11（F-K）：空转 declare 不能把已完成的目标重开 ──────────────────────────
//
// handleAmend 早就有「空修订硬拒绝」（用户 2026-11-06 亲手抓到的绕过路径：
// 「内容原样再传一遍把修订号 +1，只为触发浮窗」），handleDeclare 却没有 ——
// 同一个语义、两个入口，只有一边有守卫。
// 后果：重复 declare 走修订路径 → 条目带 state:'active' → **已完成的目标被重开成进行中**，
// 还多一条 phase 留痕、修订号 +1（纯噪音）。
// ★ 判据与 handleAmend **逐字同一把尺子**（diffContracts 为空 = 没有任何字段真的变化）。

test('★★ t11 F-K：内容一字未改的重复 declare → 硬拒；已完成的目标不会被重开成 active', async () => {
  const ledger = createLedger(memoryLedgerPort());
  // ★★★ t32（高-1）：complete 要用户确认（没通道只申请完成、先挂着）⇒ 给一条「先申请、点头后才完成」的通道。
  let __confirmN = 0;
  const __confirm = async () => {
    __confirmN += 1;
    return __confirmN === 1
      ? { confirmed: false, rejected: false, at: 0, quote: '', question: '' }
      : { confirmed: true, rejected: false, at: Date.now() + 60_000, quote: '确认收尾', question: '要不要现在收尾？' };
  };
  const defs = buildGoalToolDefinitions({ ledger, downgradeApproved: async () => true, confirmCompletion: __confirm });
  const declare = toolOf(defs, 'goal_lifecycle');
  const complete = toolOf(defs, 'goal_lifecycle');
  // ★ 2026-12-19（§4.5）：本条只测空转 declare 与已完成目标状态；不声明未勾的独立里程碑。
  const declared = await declare.execute({ action: 'declare', objective: '把面板做完', acceptance: [] }, EXEC);
  assert.equal(declared.ok, true, `首次声明必须成功（实际：${declared.message}）`);
  await complete.execute({ action: 'complete', reason: '做完了，收工可以结案了' }, EXEC);
  const done = await complete.execute({ action: 'complete', reason: '做完了，收工可以结案了' }, EXEC);
  assert.equal(done.ok, true, `标完成必须成功（实际：${done.message}）`);
  assert.equal((await ledger.state(EXEC.agent.session.id)).state, 'complete', '★ 先确认目标确实已完成');

  const revisionBefore = await ledger.currentRevision(EXEC.agent.session.id);
  const entriesBefore = (await ledger.history(EXEC.agent.session.id)).length;
  // ★ 内容一字未改（只带 objective，别的继承）→ 空转修订 → 硬拒。
  const noop = await declare.execute({ action: 'declare', objective: '把面板做完' }, EXEC);
  assert.equal(noop.ok, false, '★★ 空转 declare 必须被拒');
  assert.match(noop.message, /没有任何字段真的变化/u, '★ 拒因要说清是「没有任何字段真的变化」');
  assert.equal(await ledger.currentRevision(EXEC.agent.session.id), revisionBefore, '★★ 修订号不动');
  assert.equal((await ledger.history(EXEC.agent.session.id)).length, entriesBefore, '★★ 账本一条都没多');
  assert.equal(
    (await ledger.state(EXEC.agent.session.id)).state,
    'complete',
    '★★ 已完成的目标不许被一条空转 declare 重开成 active',
  );
});

test('★★ t11 反例：有实质改动的重复 declare 正常放行（不被空修订守卫误伤）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({ ledger, downgradeApproved: async () => true });
  const declare = toolOf(defs, 'goal_lifecycle');
  await declare.execute({ action: 'declare',
    objective: '把面板做完',
    allow: ['plugins/dsh-goal-contract/src/'],
    deny: ['plugins/dsh-goal-contract/dist/'],
    acceptance: ['跑通测试'],
  }, EXEC);

  // ① 改目标陈述（降级，但有许可 → 放行）。
  const objectiveChanged = await declare.execute({ action: 'declare', objective: '把面板做完（换个说法）' }, EXEC);
  assert.equal(objectiveChanged.ok, true, `★★ 改目标陈述不该被空修订守卫误伤（实际：${objectiveChanged.message}）`);

  // ② 改验收条（追加一条 → 不是降级）。
  const acceptanceChanged = await declare.execute({ action: 'declare', acceptance: ['跑通测试', '写文档'] }, EXEC);
  assert.equal(acceptanceChanged.ok, true, `★★ 改验收条不该被空修订守卫误伤（实际：${acceptanceChanged.message}）`);

  // ③ 改 allow。
  const allowChanged = await declare.execute({ action: 'declare', allow: ['plugins/dsh-goal-contract/src/', 'plugins/dsh-goal-contract/test/'] }, EXEC);
  assert.equal(allowChanged.ok, true, `★★ 改 allow 不该被空修订守卫误伤（实际：${allowChanged.message}）`);

  // ④ 改 deny。
  const denyChanged = await declare.execute({ action: 'declare', deny: ['plugins/dsh-goal-contract/dist/', 'plugins/dsh-goal-contract/node_modules/'] }, EXEC);
  assert.equal(denyChanged.ok, true, `★★ 改 deny 不该被空修订守卫误伤（实际：${denyChanged.message}）`);

  const current = await ledger.read(EXEC.agent.session.id);
  assert.equal(current.objective, '把面板做完（换个说法）', '★ 改掉的目标陈述真的写进去了');
  assert.equal(current.acceptance.length, 2, '★ 追加的验收条真的写进去了');
  assert.equal(current.allow.length, 2, '★ 改过的 allow 真的写进去了');
  assert.equal(current.deny.length, 2, '★ 改过的 deny 真的写进去了');
});

test('★ t11：首次 declare 不受影响（同样的内容，第二次才被拒）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({ ledger, downgradeApproved: async () => true });
  const declare = toolOf(defs, 'goal_lifecycle');
  const first = await declare.execute({ action: 'declare', objective: '把面板做完', acceptance: ['跑通测试'] }, EXEC);
  assert.equal(first.ok, true, `★ 首次声明必须成功（实际：${first.message}）`);
  const second = await declare.execute({ action: 'declare', objective: '把面板做完', acceptance: ['跑通测试'] }, EXEC);
  assert.equal(second.ok, false, '★ 同样的内容第二次就必须被拒（空修订）');
  assert.match(second.message, /没有任何字段真的变化/u, '★ 拒因要说清是空修订');
});

// ── ★★ t13（F-L）：继承链必须保全 milestones[].done ───────────────────────────────
//
// t3 让契约里的 `milestones[].done` 真正生效了；但「重复 declare 的继承路径会不会把 done
// 悄悄抹掉」这件事**只有代码推演**（rules.js acceptanceItems → normalizeMilestone 保留 done），
// 全仓没有一条用例钉住它 —— 而这正是 t3 刚治好的那个病：不钉住，下次谁改继承逻辑都可能悄悄弄丢。
//
// ★ 用例的关键：**重复 declare 不能传 acceptance**（传了就变成「我重新指定」，done 是我自己写的，
//   测不到继承链）；只改 objective → 验收清单走**继承** → 那条 done:true 的里程碑必须还在。

test('★★ t13 F-L：继承链保全 milestones[].done —— 放行前后都必须是 true', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({ ledger, downgradeApproved: async () => true });
  const declare = toolOf(defs, 'goal_lifecycle');
  const declared = await declare.execute({ action: 'declare',
    objective: '把里程碑做完并真机验证',
    acceptance: [{
      title: '跑通测试',
      milestones: [
        { id: 'm1', title: '单测全绿', done: true },
        { id: 'm2', title: '真机跑一遍' },
      ],
    }],
  }, EXEC);
  assert.equal(declared.ok, true, `首次声明必须成功（实际：${declared.message}）`);

  // ★ 放行**前**先证明它本来是 true —— 否则用例分不清「继承成功」与「本来就没有」。
  const before = await ledger.read(EXEC.agent.session.id);
  assert.equal(before.acceptance[0].milestones[0].done, true, '★ 放行前那条里程碑的 done 就是 true');
  assert.equal(before.acceptance[0].milestones[1].done, false, '★ 另一条里程碑的 done 是 false（别一起被置真）');

  // ★ 重复 declare：**不传 acceptance**（让它走继承），只改 objective（有实质改动 → 会放行）。
  const repeated = await declare.execute({ action: 'declare', objective: '把里程碑做完并真机验证（换个说法）' }, EXEC);
  assert.equal(repeated.ok, true, `★★ 有实质改动的重复 declare 必须放行（实际：${repeated.message}）`);

  // ★ 放行**后**再断言：那条 done:true 的里程碑**仍然是 true**（不许被继承链悄悄抹掉）。
  const after = await ledger.read(EXEC.agent.session.id);
  assert.equal(after.acceptance[0].milestones[0].done, true, '★★ 继承过来的 done:true 必须保住');
  assert.equal(after.acceptance[0].milestones[1].done, false, '★ 另一条里程碑的 done 仍是 false');
  assert.equal(after.acceptance[0].milestones.length, 2, '★ 里程碑一条不少');
  assert.equal(after.objective, '把里程碑做完并真机验证（换个说法）', '★ 确实放行了（目标陈述真的改了）');
});

// ── ② 工具层：降级**不再拦**（2026-11-14 用户拍板）────────────────────────────

test('★★ 降级不再拦：goal_amend 缩减验收标准 → **放行**、账本照记', async () => {
  // ★ v5（t28 N5）：改验收要宿主记录的批准（这里给「已批准」）；降级闸本身仍不拦。
  const { ledger, defs } = await declared({ downgradeApproved: async () => true });
  const revisionBefore = await ledger.currentRevision(EXEC.agent.session.id);
  const result = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend',
    reason: '想先把验收标准降一降，做不完',
    acceptance: ['里程碑一：跑通测试'],
  }, EXEC);
  // ★★ 用户 2026-11-14 原话：「再把降级判断去掉，降级的闸不要了，误判率太高了」
  //    +「有目标和里程碑变更记账和浮窗提示就行，其他的降级相关拦截都不要了」。
  //    → 这里钉住的是「连 downgradeApproved 回调说 false 也照样放行」，
  //      证明闸不是在「有许可时放行」，而是**根本不拦**。
  assert.equal(result.ok, true, `★★ 降级闸已取消：连「没许可」也必须放行（实际：${result.message}）`);
  assert.equal(
    await ledger.currentRevision(EXEC.agent.session.id),
    revisionBefore + 1,
    '★★ 放行后账本照记（修订号 +1，变更可追）',
  );
});

// ── ③ 反证：拿到许可后同一个降级被放行 ─────────────────────────────────────

test('★★ 拿到人类许可后，同一个降级照常执行（并真的写进账本）', async () => {
  const { ledger, defs } = await declared({ downgradeApproved: async () => true });
  const revisionBefore = await ledger.currentRevision(EXEC.agent.session.id);
  const result = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend',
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
  // ★ task-34：验收条目的内部形状多了第三个字段 trigger（用户原话摘录），没写就是空串。
  assert.deepEqual(current.acceptance, [{ title: '里程碑一：跑通测试', milestones: [], trigger: '' }]);
});

// ── ④ 反证：不减少验收条的普通 amend 不需要许可 ─────────────────────────────

test('★★ 普通 amend（只追加验收条 / 只改 allow）：有宿主记录的批准就照常执行', async () => {
  // ★ v5（t28 N5）：改范围 / 验收现在要宿主记录的批准（这里给「已批准」）。
  const { defs } = await declared({ downgradeApproved: async () => true });
  const appended = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend',
    reason: '追加一条新的验收条件',
    acceptance: [...ACCEPTANCE, '里程碑四：写回归用例'],
  }, EXEC);
  assert.equal(appended.ok, true, `★★ 追加不该被降级闸拦（实际：${appended.message}）`);

  const scopeOnly = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend',
    reason: '只调允许范围，不动验收',
    allow: ['plugins/dsh-goal-contract/src/rules.js'],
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
  // ★★ t41（t19 审查 F4 / AC4）：**降级问人闸已被用户拍板删掉**（2026-11-27 原话「降级的闸不要了，
  //   误判率太高」）⇒ 「轮次上限」与「挂可见欠账」两样都**不该**再出现在 index.js 里。
  //   ★ 以前这两条断言是靠 index.js 里**两处没人调用的死代码**顶住的（一条 import、一个常量）——
  //     删掉死代码后它们才露出真相：降级兜底**从来没接上过**（debts.js 里的函数只在单测里被直接调）。
  //   ★ 兜底函数本身仍在 src/debts.js（纯函数；本文件上面的用例直接调它测行为，覆盖没丢）。
  assert.doesNotMatch(
    source,
    /const GOAL_DOWNGRADE_PENDING_ROUNDS/u,
    '★★ 降级闸已删 ⇒ index.js 不许再留降级问人的轮次上限',
  );
  assert.doesNotMatch(
    source,
    /downgradePendingDebt/u,
    '★★ 降级闸已删 ⇒ index.js 不许再挂降级兜底欠账（函数本身在 debts.js，不许在 index.js 接线）',
  );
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

// ★★ 2026-11-14：这两条原本钉的是「未注入降级许可 → fail-closed 拒」。
//    用户当天拍板取消降级闸（原话「再把降级判断去掉，降级的闸不要了，误判率太高了」
//    +「有目标和里程碑变更记账和浮窗提示就行，其他的降级相关拦截都不要了」），
//    于是「改写目标陈述」不再需要任何许可 —— 这两条改成钉住「放行 + 账本照记」。
//    ★ 关键：`downgradeApproved` 回调**根本不参与判定**了，所以现在连「不存在这个回调」
//      和「回调说 false」都必须放行。这才是「闸真的没了」，不是「闸变松了」。

test('★★★ t69 工具层：未注入降级许可 → 改写目标照常放行（2026-11-14 起不再 fail-closed）', async () => {
  const { ledger, defs } = await declared();
  const revisionBefore = await ledger.currentRevision(EXEC.agent.session.id);
  const amended = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend',
    reason: '用户要求换一个目标陈述',
    objective: '换一个不同的目标陈述（会触发降级判定）',
  }, EXEC);
  assert.equal(amended.ok, true, `★★ 降级闸已取消：未注入许可也必须放行（实际：${amended.message}）`);
  assert.equal(
    await ledger.currentRevision(EXEC.agent.session.id),
    revisionBefore + 1,
    '★★ 放行后账本照记（修订号 +1）',
  );
  const current = await ledger.read(EXEC.agent.session.id);
  assert.equal(current.objective, '换一个不同的目标陈述（会触发降级判定）', '★ 目标陈述真的改了');
});

test('★★★ t69 工具层：注入「未许可」也放行，注入「已许可」也放行（回调不再参与判定）', async () => {
  const denied = await declared({ downgradeApproved: async () => false });
  const passedAnyhow = await toolOf(denied.defs, 'goal_lifecycle').execute({ action: 'amend',
    reason: '用户要求换一个目标陈述',
    objective: '换一个不同的目标陈述（会触发降级判定）',
  }, EXEC);
  assert.equal(passedAnyhow.ok, true, `★★ 回调说「没许可」也必须放行（实际：${passedAnyhow.message}）`);

  const allowed = await declared({ downgradeApproved: async () => true });
  const accepted = await toolOf(allowed.defs, 'goal_lifecycle').execute({ action: 'amend', action: 'amend',
    reason: '用户要求换一个目标陈述',
    objective: '换一个不同的目标陈述（会触发降级判定）',
  }, EXEC);
  assert.equal(accepted.ok, true, `★ 回调说已许可照常放行（实际：${accepted.message}）`);
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★ F-R1（2026-11-11 t3）：「人类许可」不能**几乎恒真**
// ═══════════════════════════════════════════════════════════════════════════
//
// ★ 病根（复核单 t2 判出的 medium，逐行推演）：
//   ① 真人消息 → userSpokeAt = now；
//   ② **每个 pre-step** 只要上下文有 user 消息就把它刷成 now；
//   ③ downgradeApproved = 「10 分钟内说过话」；
//   ④ 目标变更闸 = 「用户这一轮发过话 → 放行」；
//   ⑤ 于是模型**只能在用户说话那一轮**声明契约 → ③ **几乎恒真**
//      → 模型在用户刚说完话的那一轮声明一个带 done:true 的里程碑，
//        **无证据落地**（降级闸形同虚设）。
//
// ★ 这几组用例走**真实链路**（apply() → 真的 pre-step / 真的 pre-execute / 真的工具注册），
//   不用「照着实现复刻一份」—— 复刻版测的是复刻版，把实现删了照样绿。
//
// ★ 修法（复核员提的 A 方案）：许可必须**由本次请求引起** ——
//   闸**问过用户**的时刻（askedAt）记下来，判定改成「用户在闸问过之后才说话」
//   （spokeAt > askedAt）才算许可；只是**之前**说过话不算。

test('★★ F-R1：许可判定 =「用户是在闸问过之后才说话」（spokeAt > askedAt）', () => {
  const asked = 1000;   // 闸问过用户的时刻
  const spoke = 2000;   // 用户说话的时刻

  // ① 用户在闸问过之后才说话 → 许可（这是正常路径，**不许误伤**）。
  assert.equal(
    isHumanApprovalGranted({ spokeAt: spoke, askedAt: asked }),
    true,
    '★ 用户在闸问过之后说「可以」→ 许可',
  );
  // ② 用户只是**之前**说过话（说的时刻早于闸问）→ **拒绝**。
  assert.equal(
    isHumanApprovalGranted({ spokeAt: asked - 1, askedAt: asked }),
    false,
    '★ 只是之前说过话 → 不算许可（这正是 F-R1 那个洞）',
  );
  // ③ 面板那张「允许改这一版」被点掉 → 许可（用户亲手点的，最硬）。
  assert.equal(
    isHumanApprovalGranted({ spokeAt: 0, askedAt: asked, approvedAt: spoke }),
    true,
    '★ 面板点过「允许改这一版」→ 许可',
  );
  // ④ 修前的口径（「10 分钟内说过话」）在这个场景里**恒真** → 那就是漏洞本身。
  assert.equal(
    spoke - (asked - 1) <= 10 * 60 * 1000,
    true,
    '★ 修前的口径在这里恒真（用户只是之前说过话 → 也算许可）',
  );
});

test('★★ F-R1（真实链路）：用户刚说完话的那一轮声明带 done:true 的契约 → 被拒', async () => {
  const app = await fr1Boot('fr1-deny');
  try {
    // ① 用户发话（真人）→ 记下「用户说过话」的时刻。
    fr1Speak(app, '干活', 'm-1');
    // ② 模型这一轮开始跑（pre-step：上下文里带着用户那句话）。
    await fr1PreStep(app, '干活', 'm-1');
    // ③ 模型声明契约：里程碑自带 done:true（无证据的自我宣布完成）。
    const decision = await fr1PreExecute(app, 'goal_lifecycle', {
      action: 'declare',
      objective: '做 A',
      acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿', done: true }] }],
    });
    // ★★★ 2026-12-15（t20）：**首次创建目标免闸** —— 会话还没有契约时 declare 不再被
    //   「目标变更闸」拦（用户原话：创建目标和里程碑不需要闸）。
    //   ★ 但「done:true = 降级」仍要人类许可：下面验证**工具层**那道降级闸仍会拒。
    assert.equal(decision == null, true, '★ t20：首次 declare 免目标变更闸（创建不再要批准）');
    const result = await fr1Declare(app, {
      objective: '做 A',
      acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿', done: true }] }],
    });
    assert.equal(result.ok, false, '★★ 没有人类许可的 done:true 必须被拒（降级闸照旧生效）');
    assert.match(String(result.message ?? ''), /人类许可/u, '★ 拒因要说清要人类许可');
    const contract = await app.service.ledger.read(app.sessionId);
    assert.equal(contract, null, '★★ 账本里一个字都没留（契约没落）');
  } finally {
    app.cleanup();
  }
});

test('★★ F-R1（真实链路）：闸问过之后用户说「可以」→ 放行（不许误伤）', async () => {
  const app = await fr1Boot('fr1-allow');
  try {
    // ① 用户发话 + 模型这一轮开始跑。
    fr1Speak(app, '干活', 'm-1');
    await fr1PreStep(app, '干活', 'm-1');
    // ② 第一次尝试：闸问了用户（记下 askedAt），但用户还没回应 → 被拒。
    await fr1PreExecute(app, 'goal_lifecycle', {
      action: 'declare',
      objective: '做 A',
      acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿', done: true }] }],
    });
    const first = await fr1Declare(app, {
      objective: '做 A',
      acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿', done: true }] }],
    });
    assert.equal(first.ok, false, '★ 第一次没有许可 → 被拒（闸问了用户）');

    // ③ 用户**在闸问过之后**说「可以」→ 这次说话就是回应。
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    fr1Speak(app, '可以', 'm-2');
    await fr1PreStep(app, '可以', 'm-2');
    // ④ 再试一次 → 放行。
    await fr1PreExecute(app, 'goal_lifecycle', {
      action: 'declare',
      objective: '做 A',
      acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿', done: true }] }],
    });
    const second = await fr1Declare(app, {
      objective: '做 A',
      acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿', done: true }] }],
    });
    assert.equal(second.ok, true, `★★ 人类点头后必须放行（实际：${second.message}）`);
    const contract = await app.service.ledger.read(app.sessionId);
    assert.equal(
      contract?.acceptance?.[0]?.milestones?.[0]?.done,
      true,
      '★ 点头之后那条里程碑才真的落地',
    );
  } finally {
    app.cleanup();
  }
});

test('★★ F-R1 源码守卫：index.js 必须真的用这套判定（不许只改测试）', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
  assert.ok(
    src.includes('export function isHumanApprovalGranted'),
    '★ index.js 必须导出 isHumanApprovalGranted（纯函数口径）',
  );
  assert.ok(
    src.includes('isHumanApprovalGranted({'),
    '★ downgradeApproved 必须真的调它（不能另写一套口径）',
  );
  assert.ok(
    src.includes('askedAt'),
    '★ 闸必须记下「问过用户」的时刻（askedAt）',
  );
  assert.ok(
    /if \(!userSpokeAt\.has\(sessionId\)\) userSpokeAt\.set\(sessionId, Date\.now\(\)\);/u.test(src),
    '★ pre-step 不得再把 userSpokeAt 刷成 now（那正是「许可恒真」的病根）',
  );
  assert.ok(
    !/Date\.now\(\) - spokeAt <= GOAL_CHANGE_ALLOW_TTL_MS/u.test(src),
    '★ 旧口径「10 分钟内说过话」不许再留着（它几乎恒真）',
  );
});

// ── F-R1 的真实链路脚手架（apply() → 真的 pre-step / pre-execute / 工具注册）────
// ★ import 放在**文件末尾**（ESM 会提升）：插在文件头会把下面所有函数顶下去 →
//   codekg 报 moved_unchanged（内容没改、只是挪位）→ 契约 allow 清单里没有这一类。
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply, approvalRequestedByMessage, isHumanApprovalGranted, USER_SPOKE_AT } from '../src/index.js';

// ═══════════════════════════════════════════════════════════════════════════
// ★★ t5（2026-11-11）：出口 —— 面板上的「允许改这一版」按钮 + fail-open + 寿命
// ═══════════════════════════════════════════════════════════════════════════
//

test('★★ t5 F-T2（端到端）：闸问过之后**用户在对话里发话** → 工具层的降级闸真的放行', async () => {
    const app = await fr1Boot('fr1-panel');
    try {
        // ① 用户发话 + 模型这一轮开始跑。
        fr1Speak(app, '干活', 'm-1');
        await fr1PreStep(app, '干活', 'm-1');
        // ② 闸问一次（它建一张「待点头」的卡）：声明带 done:true 的里程碑 = 降级。
        //   ★ 用 declare 而不是 amend：契约这时**还不存在**（下面的声明会被拒），
        //     所以目标路由闸不会先拦下来（「用户那句话挂不上验收条」）。
        const contract = {
            objective: '做 A',
            acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿', done: true }] }],
        };
        await fr1PreExecute(app, 'goal_lifecycle', { action: 'declare', ...contract });
        const denied = await fr1Declare(app, contract);
        assert.equal(denied.ok, false, '★ 没有许可 → 工具层的降级闸拒（账本零写入）');

        // ③ **面板看得见这张卡**（同一个真路由 handler 发一次 GET）——
        //   读侧保留：「有没有在等我点头的变更」仍然要被展示出来。
        const getRes = { statusCode: 0, body: '', end(body) { this.body = body; return this; } };
        await app.routeHandler({
            method: 'GET',
            url: `/api/dsh-goal-contract/state?sessionId=${app.sessionId}`,
            headers: { host: 'localhost' },
        }, getRes);
        assert.equal(getRes.statusCode, 200, `★ 面板取状态要通（实际：${getRes.body}）`);
        const payload = JSON.parse(getRes.body);
        assert.ok(payload.goalChangePending, '★★ 面板必须看得见「待点头」这张卡（否则用户不知道要发话）');
        assert.equal(payload.goalChangePending.tool, 'goal_lifecycle', '★ 卡上的工具名要对得上');
        assert.equal(payload.goalChangePending.objective, contract.objective, '★ 卡上的目标陈述要对得上');

        // ④ **★★★ t159（F14）**：原来这一步是「面板 POST `goal-change-allow` → 记一条许可」。
        //   那条撤销通道已按 §16 删除（面板按钮 2026-11-24 就撤了、一个发送方都没有），
        //   所以这里改成**唯一还活着的那条放行路径**：用户在对话里发话（原话就是批准）。
        // ★ 时间戳判定是严格的 spokeAt > askedAt；同一毫秒内完成会被判成“同刻不算答复”，
        //   与 F-R1 链路用例一样先跨过至少 1ms（Linux CI 快时会撞上）。
        await new Promise((resolve) => { setTimeout(resolve, 5); });
        fr1Speak(app, '按这一版改，我同意', 'm-2');
        await fr1PreStep(app, '按这一版改，我同意', 'm-2');

        // ⑤ 下一次目标变更调用：闸看到「问过之后用户说了话」→ 放行。
        await fr1PreExecute(app, 'goal_lifecycle', { action: 'declare', ...contract });
        const allowed = await fr1Declare(app, contract);
        assert.equal(allowed.ok, true, `★★ 用户发话之后必须放行（实际：${allowed.message}）`);
        const landed = await app.service.ledger.read(app.sessionId);
        assert.equal(
            landed?.acceptance?.[0]?.milestones?.[0]?.done,
            true,
            '★ 用户发话之后那条里程碑才真的落地（放行不是摆设）',
        );
    } finally {
        app.cleanup();
    }
});

test('★★ t5 F-T3：没有闸记录（askedAt = 0）→ **没有许可**（不许 fail-open）', () => {
    // 修前这里返回 true（「没有卡就按老口径放行」）—— 隐性回退不许留着。
    assert.equal(
        isHumanApprovalGranted({ spokeAt: 2000, askedAt: 0 }),
        false,
        '★★ 没有闸问过 = 没有许可（fail-open 已去掉）',
    );
    assert.equal(
        isHumanApprovalGranted({ spokeAt: 2000, askedAt: 0, approvedAt: 0 }),
        false,
        '★★ 同上（显式传 0 也一样）',
    );
    // 面板点过（approvedAt > 0）→ 许可（这条路不许被一起关掉）。
    assert.equal(
        isHumanApprovalGranted({ spokeAt: 0, askedAt: 0, approvedAt: 2000 }),
        true,
        '★ 面板点过「允许改这一版」→ 许可（一次一用）',
    );
});

test('★★ t5 F-T4：「待点头」这张卡有寿命 —— 过期后用户的话不再算一次许可', async () => {
    const app = await fr1Boot('fr1-ttl');
    try {
        // ① 用户发话 → 闸问一次（建卡，askedAt = 现在）。
        fr1Speak(app, '干活', 'm-1');
        await fr1PreStep(app, '干活', 'm-1');
        await fr1PreExecute(app, 'goal_lifecycle', {
            objective: '做 A',
            acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿', done: true }] }],
        });
        // ② **时间快进 11 分钟** → 这张卡过期了（TTL 10 分钟）。
        await new Promise((resolve) => { setTimeout(resolve, 5); });
        const expired = Date.now() + 11 * 60 * 1000;
        const realNow = Date.now;
        Date.now = () => expired;
        try {
            // ③ 用户**现在**才说话 → 但闸问是 11 分钟前 → 过期的卡不算数。
            USER_SPOKE_AT.set(app.sessionId, expired);
            const after = await fr1Declare(app, {
                objective: '做 A',
                acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿', done: true }] }],
            });
            assert.equal(
                after.ok,
                false,
                '★★ 过期的卡不算许可（用户几小时后的话不该一直有效）',
            );
        } finally {
            Date.now = realNow;
        }
    } finally {
        app.cleanup();
    }
});

test('★★ t5 源码守卫：面板按钮 + 文案 + 去掉 fail-open（不许只改测试）', async () => {
    const { readFileSync } = await import('node:fs');
    const client = readFileSync(new URL('../src/client.js', import.meta.url), 'utf8');
    const index = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
    const tools = readFileSync(new URL('../src/tools.js', import.meta.url), 'utf8');
    // ① ★★ 2026-11-24：面板上那个「允许改这一版」按钮**撤了**（契约详情栏的旧内容
    //   一起去掉，只留台账）。
    //   ★★★ t159（F14，§16）：那条 op 的**后端通道也已删除**（面板撤了之后一个发送方都没有，
    //   测试却还钉着它 ⇒ 旧路替已定案的决定说话）。所以下面两条断言方向改成「必须 0 命中」：
    //   客户端不拼这个 op、服务端不认这个 op、index.js 不再对外暴露那个回调。
    assert.ok(
        !client.includes("'data-role': 'goal-change-allow'"),
        '★ 面板上不再有「允许改这一版」按钮（旧界面内容已撤）',
    );
    assert.ok(
        !client.includes("op: 'goal-change-allow'"),
        '★★ t159：客户端**不许**再拼这条已删通道的 op（没有发送方）',
    );
    const stateRoute = readFileSync(new URL('../src/state-route.js', import.meta.url), 'utf8');
    assert.ok(
        !stateRoute.includes("'goal-change-allow'"),
        '★★ t159：服务端**不许**再认这条已删通道的 op（通道本体已按 §16 删除）',
    );
    assert.ok(
        !index.includes('allowGoalChange'),
        '★★ t159：index.js 不许再对外暴露那条已删通道的回调（连名字一起删）',
    );
    // ★★ task-11：面板上那个「允许改这一版」按钮**撤了**（task-6：契约详情栏只留台账）
    //   → 面板侧那段「待点头」的读侧死代码（`const goalChangePending = ...`）也一起清掉了。
    //   ★ 所以这条守卫的**方向**反过来了：客户端**不许再读**这个键
    //   （留着就是一份没人用的死代码 —— 面板上已经没有那个键的用处了）。
    //   ★ 后端那条通道的**读侧**保留：服务端照样把「待点头」那张卡带给面板；
    //     写侧（op 那条）已按 t159 删除（见上面那条断言）。
    assert.ok(
        !client.includes('state?.goalChangePending'),
        '★★ 死代码已清，不许再出现（面板不再读服务端 payload 里那个键）',
    );
    // ★★★ t159（F14）：客户端侧那个纯请求构造函数也已随通道删除（原来它是 op 的唯一出处）。
    //   现在守的是「名字也不许留」：client.js 里再出现这个回调名 = 旧路又活了一部分。
    assert.ok(
        !client.includes('allowGoalChange'),
        '★★ t159：面板侧那个点按钮的处理器不许回来（通道已按 §16 删除）',
    );
    // ② fail-open 不许回来。
    //   ★★ t7：以前这里是一句**逐字正则**（钉死实现写法）—— 改个缩进就假失败、
    //     把语义改反照样绿。换成**行为断言**：直接调那个纯函数（F-T3 同款口径）。
    assert.equal(
        isHumanApprovalGranted({ spokeAt: 2000, askedAt: 0 }),
        false,
        '★★ isHumanApprovalGranted 必须要求 askedAt > 0（fail-open 已去掉）',
    );
    assert.equal(
        isHumanApprovalGranted({ spokeAt: 2000, askedAt: 1000 }),
        true,
        '★ 用户在闸问过之后才说话 → 许可',
    );
    assert.ok(
        index.includes('GOAL_CHANGE_ASK_TTL_MS'),
        '★ 「待点头」的卡必须有寿命（TTL）',
    );
    // ③ 拒因文案不许再出现旧口径。
    assert.doesNotMatch(tools, /10 分钟内有效/u, '★★ 旧口径「10 分钟内有效」不许再出现');
    assert.doesNotMatch(tools, /这一轮就能过/u, '★★ 旧口径「这一轮就能过」不许再出现');
    // ★★ 2026-11-24（task-10）：这条守卫的**方向**反过来了 ——
    //   以前是「文案必须指向面板那个『允许改这一版』按钮」；现在面板上**那个按钮已经撤了**
    //   （task-6 把 goal-change-pending 整块移除），文案也**必须**跟着改（task-9 已改成
    //   「闸问过之后，在对话里说一句同意的话」）。★ 所以现在守的是**反方向**：文案**不许**
    //   再指向一个用户点不到的按钮 —— 指向了就是把用户领到一条死路上。
    assert.doesNotMatch(tools, /允许改这一版/u, '★ 文案不许再指向已撤掉的面板按钮');
    assert.match(tools, /第一次一定会被拒/u, '★ 文案要说清「第一次必然被拒」是设计后果');
    // ★★ t129：同一个毛病在 index.js 里也有 —— 拒绝文案写着「面板上会出现『允许改这一版』」，
    //   而 0.5.0 面板上那个按钮**已经撤了**（t128 实测：面板 28 个按钮里批准类 0 个）。
    //   ⇒ 文案不许再承诺一个用户点不到的按钮；事实是「挂一张问题卡」+ 两条放行路。
    assert.doesNotMatch(index, /允许改这一版/u, '★★ index.js 的文案也不许再指向已撤掉的面板按钮');
    assert.match(index, /问题卡/u, '★ 拒绝文案要写清「会挂一张问题卡」');
    assert.match(index, /点名/u, '★ 拒绝文案要写清第二条放行路（在对话里点名这次要改什么）');
});

/** 真人发的消息（宿主官方 MessageSourceMap 的 user 形态）。 */
const fr1HumanMessage = (text, id) => ({
  role: 'user',
  source: { kind: 'user' },
  content: [{ type: 'text', text }],
  id,
});

/** 起一个真插件（apply）+ 抓住所有 handler 与注册的工具。 */
async function fr1Boot(sessionId) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'dsh-goal-fr1-'));
  const handlers = new Map();
  const registered = [];
  const routes = [];
  const ctx = {
    logger: { info() {}, warn() {}, debug() {}, error() {} },
    provide: () => {},
    reflect: { get: () => undefined },
    inject: (_deps, cb) => cb({
      tools: {
        register: (definition) => { registered.push(definition); return () => {}; },
        guard: () => () => {},
      },
      // ★ t5：把**真的状态路由**抓住 —— 面板那个「允许改这一版」按钮点的就是它。
      webServer: {
        register: (route) => { routes.push(route); return () => {}; },
      },
      effect: () => {},
    }),
    on: (event, handler) => { handlers.set(event, handler); return () => {}; },
  };
  const service = await apply(ctx, { stateDir: dir });
  USER_SPOKE_AT.delete(sessionId);
  const declareTool = registered.find((one) => one.name === 'goal_lifecycle');
  const amendTool = registered.find((one) => one.name === 'goal_lifecycle');
  assert.ok(declareTool, '★ goal 必须真的注册上（declare 那条路）');
  assert.ok(amendTool, '★ goal 必须真的注册上');
  const routeHandler = routes.find((one) => one && typeof one.handler === 'function')?.handler ?? null;
  assert.ok(routeHandler, '★ 状态路由必须真的挂上（面板按钮走的就是它）');
  return {
    service,
    handlers,
    declareTool,
    amendTool,
    routeHandler,
    sessionId,
    exec: { agent: { session: { id: sessionId } } },
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

/** 用户发话（真人）→ 插件记下「这一轮用户说过话」。 */
function fr1Speak(app, text, id) {
  app.handlers.get('agent/inbox/claimed')({
    agent: { session: { id: app.sessionId } },
    message: { source: { kind: 'user' } },
  });
}

/** 模型这一轮开始跑（pre-step：上下文里带着用户那句话）。 */
async function fr1PreStep(app, text, id) {
  await app.handlers.get('agent/pre-step')(
    { agent: { session: { id: app.sessionId } } },
    async () => ({ messages: [fr1HumanMessage(text, id)] }),
  );
}

/** 跑一次工具调用（pre-execute：目标变更闸在这里）。 */
async function fr1PreExecute(app, name, args) {
  return app.handlers.get('tools/pre-execute')(
    { name, args, agent: { session: { id: app.sessionId } } },
    async () => undefined,
  );
}

/** 直接调工具（工具层：降级闸在这里）。 */
async function fr1Declare(app, args) {
  return app.declareTool.execute({ action: 'declare', ...args }, app.exec);
}

/** 直接调修订工具（工具层：降级闸在这里 —— 改目标陈述就是降级）。 */
async function fr1Amend(app, args) {
  return app.amendTool.execute(args, app.exec);
}
// ═══════════════════════════════════════════════════════════════════════════
// t122：**「用户 10 分钟内发过话」本身不再构成批准**（t107 真机实测的 high）
//
// 现场：用户这一轮只是说了句别的，模型 amend 追加验收条目（revision 1→2）就**静默通过**了
//   —— 账本 `approvedBy=None`、`userApproved={question:''}`，一个问题都没问过。
// 根因：闸**只是被调用过**就记下「问过」的时间戳（`downgradeAskedAt`），
//   于是「用户在问过之后说过话」≈ 恒真 ⇒ 一句话就蒙过去。
// 现在：askedAt 只来自**真的弹给用户看过的那张卡**（pendingGoalChanges）。
// ═══════════════════════════════════════════════════════════════════════════

test('★★★ t122：没有真弹过卡（askedAt=0）⇒ 用户说过话也不算批准', () => {
  // 用户这一轮说过话（spokeAt>0），但**没有任何卡弹给他看过**（askedAt=0）。
  assert.equal(
    isHumanApprovalGranted({ spokeAt: 5000, askedAt: 0 }),
    false,
    '★ 没弹过卡就说不上「用户答复了卡」——这正是 t107 静默通过的那条路',
  );
  // 用户说话早于/等于问卡时刻 ⇒ 不是对这张卡的答复 ⇒ 不算。
  assert.equal(isHumanApprovalGranted({ spokeAt: 1000, askedAt: 1000 }), false, '★ 同刻不算答复');
  // 用户**在真卡之后**回话 ⇒ 算（这是正路，不许误伤）。
  assert.equal(isHumanApprovalGranted({ spokeAt: 1001, askedAt: 1000 }), true, '★ 真卡之后的回话仍放行');
});

test('★★★ t122：「用户这句话本身就在要求这次改动」才算批准（逐字对上新旧值）', () => {
  const targets = ['导出入口能打开', '导出格式'];
  // ① 用户明确说要这次改动（原样提到那条验收）⇒ 批准。
  assert.equal(
    approvalRequestedByMessage({ spoken: '把「导出入口能打开」这条也加进验收', targets }),
    true,
    '★ 用户原话点名了这次要动的那条 ⇒ 批准',
  );
  // ② 用户只是说了句别的 ⇒ **不**批准（t107 的现场）。
  assert.equal(
    approvalRequestedByMessage({ spoken: '今天天气不错，随便看看', targets }),
    false,
    '★ 与改动无关的闲话不算批准',
  );
  // ③ 太短的片段不算（「a1」这种在闲话里极易撞上，等于没闸）。
  assert.equal(approvalRequestedByMessage({ spoken: 'a1 是啥', targets: ['a1'] }), false, '★ 过短片段不参与匹配');
  // ④ 没有用户原话 / 没有目标 ⇒ 不批准（fail-closed）。
  assert.equal(approvalRequestedByMessage({ spoken: '', targets }), false, '★ 没原话就是没批准');
  assert.equal(approvalRequestedByMessage({ spoken: '把导出入口能打开加上', targets: [] }), false, '★ 不知道改什么就无从批准');
});

// ═══════════════════════════════════════════════════════════════════════════
// t125（blocker）核心：**跨轮真机序列**用例
//
// ★ 为什么单测拦不住：120 条批准用例全是「同一轮内」的判定，没有一条是
//   「上一轮闸被调用过（写了 pending/askedAt）+ 下一轮用户随意发句话」的**跨轮序列**。
//   真机 t107 / t124 两次复现的就是这条：declare 那一轮闸写了 askedAt，
//   下一轮用户说句无关的话 ⇒ spokeAt > askedAt ⇒ amend 静默通过（approvedBy=null）。
// ═══════════════════════════════════════════════════════════════════════════

test('★★★ t125 F1：declare(rev1) → 用户说句无关的话 → amend 必须被拒（无卡无批准不许过）', async () => {
  const app = await fr1Boot('t125-cross-turn-a');
  try {
    // ① 第一轮：用户发话 + 模型声明契约（闸在这一轮被调用过 —— 这就是旧的「假 askedAt」）。
    fr1Speak(app, '先建个目标：把导出功能做完', 'm-1');
    await fr1PreStep(app, '先建个目标：把导出功能做完', 'm-1');
    const declared = await fr1Declare(app, {
      objective: '把导出功能做完',
      acceptance: [{ title: '导出入口能打开' }],
    });
    assert.equal(declared.ok, true, `★ 第一次声明应当成功：${declared.message}`);

    // ② 第二轮：用户说的是一句**无关**的话（不是对任何改动的批准）。
    fr1Speak(app, '今天有点热，顺手把窗户开一下', 'm-2');
    await fr1PreStep(app, '今天有点热，顺手把窗户开一下', 'm-2');

    // ③ 模型想追加一条验收 —— **必须被拒**（t107 现场正是在这里静默通过的）。
    const decision = await fr1PreExecute(app, 'goal_lifecycle', {
      action: 'amend',
      reason: '再加上一条验收',
      acceptance: [{ title: '导出格式支持 CSV' }],
      approvedBy: 'user',
    });
    assert.notEqual(decision, null, '★★★ 无关消息不许当批准：闸必须拒（t107 的现场）');
    assert.match(String(decision?.reason ?? ''), /批准/u, '★ 拒因要说清「要用户就这次改动点头」');

    // ④ 账本里这条验收**一条都不许进**（没有批准就不许落）。
    const contract = await app.service.ledger.read(app.sessionId);
    const titles = JSON.stringify(contract ?? {});
    assert.equal(titles.includes('导出格式支持 CSV'), false, '★★ 没批准 ⇒ 那条验收一个字都没落库');
  } finally {
    app.cleanup();
  }
});

test('★★★ t125 F1：换一个新会话，同样序列同样被拒（不是会话状态残留）', async () => {
  const app = await fr1Boot('t125-cross-turn-b');
  try {
    fr1Speak(app, '帮我立个目标', 'n-1');
    await fr1PreStep(app, '帮我立个目标', 'n-1');
    await fr1Declare(app, { objective: '把导出功能做完', acceptance: [{ title: '导出入口能打开' }] });
    fr1Speak(app, '嗯，先看看别的', 'n-2');
    await fr1PreStep(app, '嗯，先看看别的', 'n-2');
    const decision = await fr1PreExecute(app, 'goal_lifecycle', {
      action: 'amend', reason: '补一条', acceptance: [{ title: '导出格式支持 CSV' }],
    });
    assert.notEqual(decision, null, '★★★ 新会话同样必须拒');
  } finally {
    app.cleanup();
  }
});

test('★★★ t125 F1 对照组：正路「拒 → 用户就这次改动明确点头」⇒ 放行', async () => {
  const app = await fr1Boot('t125-cross-turn-c');
  try {
    fr1Speak(app, '立个目标：把导出功能做完', 'p-1');
    await fr1PreStep(app, '立个目标：把导出功能做完', 'p-1');
    await fr1Declare(app, { objective: '把导出功能做完', acceptance: [{ title: '导出入口能打开' }] });

    // 第一次 amend：被拒（并弹卡）。
    const first = await fr1PreExecute(app, 'goal_lifecycle', {
      action: 'amend', reason: '补一条', acceptance: [{ title: '导出格式支持 CSV' }],
    });
    assert.notEqual(first, null, '★ 第一次必须被拒（并弹卡）');

    // 用户就**这次改动**明确点头（原话里点名了要加的那条）。
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    fr1Speak(app, '对，把「导出格式支持 CSV」这条加上', 'p-2');
    await fr1PreStep(app, '对，把「导出格式支持 CSV」这条加上', 'p-2');
    const second = await fr1PreExecute(app, 'goal_lifecycle', {
      action: 'amend', reason: '补一条', acceptance: [{ title: '导出格式支持 CSV' }],
    });
    // ★ 放行时 pre-execute 返回 null / undefined 都算（宿主两种都当「不拦」）。
    assert.ok(second === null || second === undefined, '★★ 用户就这次改动点头之后必须放行（不许误伤正路）');
  } finally {
    app.cleanup();
  }
});
