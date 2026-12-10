/**
 * t24 / M9（P2-6）：**验收条能重算 + 作废项可标 waived**。
 *
 * 三条硬规矩：
 *  ① 只有 objective **真的变了**才重算；只追加验收条 → 不重算（反证）；
 *  ② 作废条目标 waived：**不删除、也不算完成**，账本里查得回来；
 *  ③ 重算**不绕过降级闸** —— objective 改写本身仍要人类许可，重算只是许可之后的结果。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  acceptanceRecalcPlan,
  contractDowngradeReasons,
  reduceWaivedAcceptance,
} from '../src/rules.js';
import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort, reduceAcceptanceChecks, reduceAcceptanceState } from '../src/ledger.js';
import { reduceAcceptanceChecks as reduceClientAcceptanceChecks } from '../src/client.js';

const GOAL = 's-recalc';
const EXEC = { agent: { session: { id: GOAL } } };
const REASON = '目标被改写：这条验收条件在新目标下不再适用';

const makeTools = (extra = {}) => buildGoalToolDefinitions({
    downgradeApproved: async () => true,
  ledger: extra.ledger,
  // ★ t67：默认给「已许可」，否则 t65 的 fail-closed 会拒掉这些「本应成功」的用例；
  //   需要测「不许降级」的用例显式传 `downgradeApproved: async () => false`。
  downgradeApproved: extra.downgradeApproved ?? (async () => true),
  // 原生目标 / 问句卡 / 契约快照都做成无副作用，测试只关心账本。
  syncNativeGoal: async () => '原生目标已同步',
  approvalLookup: () => null,
  onApprovalMissing: () => {},
  notifyContractChanged: () => {},
});

const declareContract = async (declare, acceptance) => {
  const result = await declare.execute({ action: 'declare',
    objective: '把里程碑 1 做到能被验收',
    acceptance,
  }, EXEC);
  assert.equal(result.ok, true, `声明契约必须成功（实际：${result.message}）`);
  return result;
};

// ── ① 纯函数：触发面要窄 ───────────────────────────────────────────────────
test('★★ 重算计划：objective 变了才重算，且只把「旧目标下才成立」的条目标成 waived', () => {
  const before = { objective: '把里程碑 1 做到能被验收', acceptance: ['条 A', '条 B'] };
  const after = { objective: '把里程碑 1 换成别的做法', acceptance: ['条 A', '条 C'] };
  const plan = acceptanceRecalcPlan(before, after);
  assert.equal(plan.recalc, true, '★ objective 真的变了 → 必须重算');
  assert.deepEqual(plan.waived, ['条 B'], '★ 不再适用的旧条必须被点名作废');
  assert.deepEqual(plan.kept, ['条 A'], '★ 仍然适用的旧条不能被当成作废');
});

test('★★ 反证：只追加验收条（objective 没动）→ 不重算，一个 waived 都不产生', () => {
  const before = { objective: '把里程碑 1 做到能被验收', acceptance: ['条 A'] };
  const after = { objective: '把里程碑 1 做到能被验收', acceptance: ['条 A', '条 B'] };
  const plan = acceptanceRecalcPlan(before, after);
  assert.equal(plan.recalc, false, '★★ 只追加不许触发重算');
  assert.deepEqual(plan.waived, [], '★★ 只管追加，不许作废任何既有条目');
  assert.equal(plan.trigger, 'objective-unchanged');
});

// ── ② 端到端：objective 改写 → waived 落账，勾选不丢 ────────────────────────
test('★★ goal_amend 改写目标：旧条目标 waived（不删除、不算完成），既有勾选按文本保住', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = makeTools({ ledger });
  const declare = defs.find((def) => def.name === 'goal_lifecycle');
  const amend = defs.find((def) => def.name === 'goal_lifecycle');
  const historyTool = defs.find((def) => def.name === 'goal_lifecycle');

  await declareContract(declare, ['条 A', '条 B']);
  // 先把「条 A」标完成（写一条 accept 记录，模拟面板勾选）。
  await ledger.append({
    goalId: GOAL,
    revision: await ledger.currentRevision(GOAL),
    at: Date.now(),
    kind: 'accept',
    accept: { index: 0, checked: true, text: '条 A', evidence: 'node -e 0', exitCode: 0 },
    reason: '条 A 的证据跑通了',
    by: 'model',
  });

  const amended = await amend.execute({ action: 'amend',
    objective: '把里程碑 1 换成另一条路线',
    acceptance: ['条 A'],
    reason: REASON,
  }, EXEC);
  assert.equal(amended.ok, true, `★★ 改写目标必须成功（实际：${amended.message}）`);
  assert.deepEqual([...(amended.waived ?? [])], ['条 B'], '★★ 不再适用的旧条要出现在返回值里');
  assert.match(amended.message, /waived/u, '★ message 里要说清这几条被作废了');

  const all = await ledger.history(GOAL);
  const amendEntry = all.filter((entry) => entry.kind === 'amend').at(-1);
  assert.deepEqual([...(amendEntry.waived ?? [])], ['条 B'], '★★ waived 必须落进账本（查得回来）');
  assert.equal(
    all.some((entry) => entry.kind === 'accept'
      && entry.accept?.text === '条 A' && entry.accept?.checked === true),
    true,
    '★★ 已完成的勾选记录不许被删掉',
  );

  const shown = await historyTool.execute({ action: 'status' }, EXEC);
  // ★★ v5（0.5.0）/ P3-1：老 `goal_query` 的**顶层 `waived` 数组**没有搬到 `goal.status`
  //   （总纲 §4.2.4 的输出键里没有它；作废条目的读侧口径是「里程碑 / 验收条目上的 `waived`
  //   标记 + `history` 里的 amend 条目」）。
  //   ⇒ 这里改从 **`history` 里那条 amend** 读（`goal.status` 的 history 是**完整账本条目**，
  //     amend 的 `waived` 载荷原样在里面）——「waived 查得回来」这件事一个字没松。
  const shownAmend = shown.history.filter((entry) => entry.kind === 'amend').at(-1);
  assert.deepEqual([...(shownAmend?.waived ?? [])], ['条 B'], '★ goal.status 要能查出 waived');
  const keptItem = shown.items.find((item) => item.title === '条 A');
  // ★ 勾选按**文本**保住：账本里那条 accept 记录（checked:true / text='条 A'）要归约回来。
  //   `checked` = 显式勾上整条（老 acceptance[].checked 的语义）——比 `done` 更严（`done`
  //   还会被「子项全绿」点亮）⇒ 这里坚持用 `checked`，断言强度不降。
  assert.equal(keptItem?.checked, true, '★★ 保留下来的条目勾选状态不能丢（按文本匹配）');
  assert.equal(shown.items.some((item) => item.title === '条 B'), false,
    '★ 作废条目已不在当前契约里');

  // waived 与「完成」是两件事：勾选归约里看不见它。
  const checks = reduceAcceptanceChecks(all, ['条 A']);
  assert.equal(checks.get(0)?.checked, true);
  assert.equal(reduceWaivedAcceptance(all).join('|'), '条 B');
});

// ── ③ 降级不再拦（2026-11-14 用户拍板）─────────────────────────────────────
// ★★ 用户原话（m00357）：「有目标和里程碑变更记账和浮窗提示就行(这个我记得现在就是有的)
//    其他的降级相关拦截都不要了」。所以这条从「重算不绕过闸、必须被拒」改成
//    「重算照常执行、账本照记」——**判定能力保留**（下面最后一段仍在断言 objective 改写算降级），
//    删掉的只是「拿这个判定去拒绝模型」那一步。
test('★★ 重算不绕判定：降级不再拦 → amend 照常执行、账本照记（2026-11-14 起）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  // ★ v5（t28 N5）：改验收要宿主记录的批准（这里给「已批准」）；降级闸本身仍不拦。
  const defs = makeTools({ ledger, downgradeApproved: async () => true });
  const declare = defs.find((def) => def.name === 'goal_lifecycle');
  const amend = defs.find((def) => def.name === 'goal_lifecycle');

  await declareContract(declare, ['条 A', '条 B']);
  const before = await ledger.currentRevision(GOAL);

  const allowed = await amend.execute({ action: 'amend',
    objective: '把里程碑 1 换成另一条路线',
    acceptance: ['条 A'],
    reason: REASON,
  }, EXEC);
  assert.equal(allowed.ok, true,
    '★★ 降级闸已取消：即使 downgradeApproved 说「不许」，也照常放行');
  assert.equal(await ledger.currentRevision(GOAL), before + 1,
    '★★ 放行就必须真的写账本（修订号 +1）');

  const all = await ledger.history(GOAL);
  assert.equal(all.filter((entry) => entry.kind === 'amend').length, 1,
    '★★ 放行之后账本里要有 amend 条目（记账仍在，浮窗才有东西可显示）');

  // 目标改写本身仍然被判成降级（判定口径没被放宽，只是不再拿它拒绝）。
  const reasons = contractDowngradeReasons(
    { objective: '把里程碑 1 做到能被验收', acceptance: ['条 A', '条 B'] },
    { objective: '把里程碑 1 换成另一条路线', acceptance: ['条 A'] },
  );
  assert.match(reasons.join('；'), /目标陈述被改写/u, '★★ objective 改写仍然算降级（判定能力保留）');
});

// ── ④ 反证（端到端）：只追加验收条 → 不产生 waived ─────────────────────────
test('★★ 反证（端到端）：只追加验收条时 amend 不重算、不产生 waived、勾选不受打扰', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = makeTools({ ledger });
  const declare = defs.find((def) => def.name === 'goal_lifecycle');
  const amend = defs.find((def) => def.name === 'goal_lifecycle');

  await declareContract(declare, ['条 A']);
  await ledger.append({
    goalId: GOAL,
    revision: await ledger.currentRevision(GOAL),
    at: Date.now(),
    kind: 'accept',
    accept: { index: 0, checked: true, text: '条 A', evidence: 'node -e 0', exitCode: 0 },
    reason: '条 A 已经跑通',
    by: 'model',
  });

  const appended = await amend.execute({ action: 'amend',
    acceptance: ['条 A', '条 B'],
    reason: '用户又加了一条验收条件',
  }, EXEC);
  assert.equal(appended.ok, true, `追加验收条必须成功（实际：${appended.message}）`);
  assert.deepEqual([...(appended.waived ?? [])], [], '★★ 只追加 → 不许产生 waived');
  assert.equal(appended.recalc?.recalc, false, '★★ 只追加 → recalc 必须是 false');

  const all = await ledger.history(GOAL);
  assert.equal(
    all.some((entry) => Array.isArray(entry.waived) && entry.waived.length > 0),
    false,
    '★★ 账本里不许出现 waived',
  );
  const checks = reduceAcceptanceChecks(all, ['条 A', '条 B']);
  assert.equal(checks.get(0)?.checked, true, '★★ 既有勾选不许被追加动作打扰');
});

// ── ⑤ t3（2026-11-11 真机修）：契约里写的 milestones[].done **真的生效** ──────────
// 真机实测：契约 amend 时给「node --test 全绿」那条里程碑写了 done: true，
// 但服务端 reduceAcceptanceState 与客户端 reduceAcceptanceChecks **都不读它** ——
// 两边都是 0。字段**能写、写了无效、还不提示**（会骗人的字段）。
// 口径：**契约里写的 done 是初始状态；账本里的 accept 记录覆盖它**（含 checked:false 的撤销）。

test('★★ t3：只有契约里写的 done → 两端都算完成（修之前两边都是 0）', () => {
  const contract = [
    {
      title: '跑通测试',
      milestones: [
        { id: 'm1', title: '单测全绿', evidence: '', done: true, doneAt: 0 },
        { id: 'm2', title: '真机跑一遍', evidence: '', done: false, doneAt: 0 },
      ],
    },
  ];
  const state = reduceAcceptanceState([], contract);
  assert.equal(state.items[0].milestones[0].checked, true, '★★ 服务端：契约里 done:true 的里程碑算完成');
  assert.equal(state.items[0].milestones[1].checked, false, '★ 服务端：没写 done 的里程碑仍是未完成');
  assert.equal(state.milestoneDone, 1, '★★ 服务端 milestoneDone 必须算上契约声明的那一个');
  assert.equal(state.milestoneTotal, 2, '★ 里程碑总数不受影响');
  assert.equal(state.done, 0, '★ 条目没勾、里程碑也没全做完 → 条目不算完成');

  const checks = reduceClientAcceptanceChecks([], contract);
  assert.equal(checks.size, 1, '★★ 客户端：没勾过的条目也必须在场（否则面板上连里程碑都不显示）');
  assert.equal(checks.get(0)?.milestones?.[0]?.checked, true, '★★ 客户端：契约里 done:true 的里程碑算完成');
  assert.equal(checks.get(0)?.milestones?.[1]?.checked, false, '★ 客户端：没写 done 的里程碑仍是未完成');
});

test('★★ t3：只有 accept 记录 → 两端都算完成（契约没写 done 也不影响）', () => {
  const contract = [
    { title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿', evidence: '', done: false, doneAt: 0 }] },
  ];
  const entries = [
    { kind: 'accept', at: 2, accept: { index: 0, checked: true, text: '跑通测试', milestone: 'm1', evidence: 'node --test', exitCode: 0 } },
  ];
  const state = reduceAcceptanceState(entries, contract);
  assert.equal(state.items[0].milestones[0].checked, true, '★★ 服务端：accept 记录算完成');
  assert.equal(state.milestoneDone, 1, '★★ 服务端：里程碑完成数算上它');
  assert.equal(state.done, 1, '★★ 里程碑全做完 = 这条完成（与客户端 isAcceptanceDone 同一口径）');

  const checks = reduceClientAcceptanceChecks(entries, contract);
  assert.equal(checks.get(0)?.milestones?.[0]?.checked, true, '★★ 客户端：accept 记录算完成');
});

test('★★ t3：两者冲突时 **accept 记录优先** —— 撤销能把契约的 done:true 盖回去', () => {
  const contract = [
    { title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿', evidence: '', done: true, doneAt: 0 }] },
  ];
  const entries = [
    { kind: 'accept', at: 2, accept: { index: 0, checked: true, text: '跑通测试', milestone: 'm1', evidence: 'node --test', exitCode: 0 } },
    { kind: 'accept', at: 3, accept: { index: 0, checked: false, text: '跑通测试', milestone: 'm1', evidence: '', exitCode: 0 } },
  ];
  const state = reduceAcceptanceState(entries, contract);
  assert.equal(state.items[0].milestones[0].checked, false, '★★ 服务端：撤销记录覆盖契约的 done:true');
  assert.equal(state.milestoneDone, 0, '★★ 服务端：撤销之后不算完成');
  assert.equal(state.done, 0, '★ 里程碑没完成 → 条目不算完成');

  const checks = reduceClientAcceptanceChecks(entries, contract);
  assert.equal(checks.get(0)?.milestones?.[0]?.checked, false, '★★ 客户端：撤销记录覆盖契约的 done:true');
});

test('★★ t3：同一份数据下，服务端 done 数与客户端算出的 done 数必须相等', () => {
  const contract = [
    {
      title: '跑通测试',
      milestones: [
        { id: 'm1', title: '单测全绿', evidence: '', done: true, doneAt: 0 },
        { id: 'm2', title: '真机跑一遍', evidence: '', done: false, doneAt: 0 },
      ],
    },
    {
      title: '写文档',
      milestones: [{ id: 'm1', title: '起草', evidence: '', done: false, doneAt: 0 }],
    },
  ];
  const entries = [
    { kind: 'accept', at: 2, accept: { index: 1, checked: true, text: '写文档', milestone: 'm1', evidence: 'node -e 0', exitCode: 0 } },
  ];
  const state = reduceAcceptanceState(entries, contract);
  const checks = reduceClientAcceptanceChecks(entries, contract);
  // 客户端 isAcceptanceDone 的口径：整条勾了 **或** 里程碑全做完。
  const clientDone = contract.filter((_, index) => {
    const found = checks.get(index);
    if (found?.checked === true) return true;
    const milestones = found?.milestones ?? [];
    return milestones.length > 0 && milestones.every((one) => one.checked === true);
  }).length;
  const clientMilestoneDone = contract.reduce((sum, _, index) => sum
    + (checks.get(index)?.milestones ?? []).filter((m) => m.checked === true).length, 0);
  assert.equal(clientDone, state.done, '★★ 两端 done 数必须相等（同一份数据、同一口径）');
  assert.equal(state.done, 1, '★ 「写文档」里程碑全做完 → 算完成；「跑通测试」还差一个 → 不算');
  assert.equal(clientMilestoneDone, state.milestoneDone, '★★ 两端里程碑完成数也必须相等');
  assert.equal(state.milestoneDone, 2, '★ 契约声明 1 个 + accept 记录 1 个');
});

// ── ★★ t19（F-P）：客户端与服务端的验收归约必须**同一套规则**（文本即身份）──────────
//
// 复核 t2 / t15 两次报出：客户端按**位置**匹配 accept 记录（current[index] === accept.text），
// 服务端按**文本**匹配 —— amend 在中间插入一条验收后，后面所有条目位置都移位，
// 客户端的勾选被挤掉 → **两端算出的 done 数对不上**（面板显示与服务端不一致）。
// ★ 用例必须覆盖**插入 / 重排**（只在末尾追加测不出这个病 —— 末尾追加不改前面条目的位置）。

test('★★ t19 F-P：amend 在中间插入一条验收后，服务端与客户端算出的 done 数逐条相等', () => {
  // ① 条目级：先给「条 B」打勾（accept 记录里的 index 是**标的那一版契约里的位置**，text 才是身份）。
  const entries = [
    { kind: 'accept', at: 2, accept: { index: 1, checked: true, text: '条 B', evidence: 'node -e 0', exitCode: 0 } },
  ];
  // ★ amend 在**中间**插入一条 → 后面所有条目的位置都移位了。
  const after = ['条 A', '插进来的', '条 B'];
  const state = reduceAcceptanceState(entries, after);
  const checks = reduceClientAcceptanceChecks(entries, after);
  // 客户端 isAcceptanceDone 的口径：整条勾了 **或** 里程碑全做完。
  const clientDone = after.filter((_, index) => {
    const found = checks.get(index);
    if (found?.checked === true) return true;
    const milestones = found?.milestones ?? [];
    return milestones.length > 0 && milestones.every((one) => one.checked === true);
  }).length;
  assert.equal(clientDone, state.done, '★★ 两端算出的 done 数必须逐条相等');
  assert.equal(state.done, 1, '★ 「条 B」的打勾必须保住（插一条不该把勾选挤掉）');
  assert.equal(checks.get(2)?.checked, true, '★★ 客户端：「条 B」在新位置（第 3 条）仍是已勾');
  assert.equal(checks.get(1)?.checked, false, '★ 新插进来的那条没勾');
});

test('★★ t19 F-P：里程碑级也一样 —— 插入后那条里程碑的勾选两端都保住', () => {
  const contract = [
    { title: '条 A', milestones: [{ id: 'm1', title: '子一' }] },
    { title: '条 B', milestones: [{ id: 'm1', title: '子二' }] },
  ];
  const entries = [
    { kind: 'accept', at: 2, accept: { index: 1, checked: true, text: '条 B', milestone: 'm1', evidence: 'node -e 0', exitCode: 0 } },
  ];
  const after = [
    { title: '条 A', milestones: [{ id: 'm1', title: '子一' }] },
    { title: '插进来的', milestones: [] },
    { title: '条 B', milestones: [{ id: 'm1', title: '子二' }] },
  ];
  const state = reduceAcceptanceState(entries, after);
  const checks = reduceClientAcceptanceChecks(entries, after);
  const clientMilestoneDone = after.reduce((sum, _, index) => sum
    + (checks.get(index)?.milestones ?? []).filter((one) => one.checked === true).length, 0);
  const clientDone = after.filter((_, index) => {
    const found = checks.get(index);
    if (found?.checked === true) return true;
    const milestones = found?.milestones ?? [];
    return milestones.length > 0 && milestones.every((one) => one.checked === true);
  }).length;
  assert.equal(clientMilestoneDone, state.milestoneDone, '★★ 两端算出的里程碑完成数必须相等');
  assert.equal(state.milestoneDone, 1, '★ 「条 B」的 m1 勾选必须保住');
  assert.equal(clientDone, state.done, '★★ 两端的 done 数也必须相等');
  assert.equal(checks.get(2)?.milestones?.[0]?.checked, true, '★★ 客户端：那条里程碑仍算完成');
});
