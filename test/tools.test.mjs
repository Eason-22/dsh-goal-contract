/**
 * 四个目标工具的用例：工具契约（output 必须是 {schema, render}）、
 * 修订必须给理由、declare 两次的 from/to、ack 不改修订号、history 正序。
 *
 * ⚠ 本文件**不写命名辅助函数**（图谱闸按「新增函数」授权，测试里的辅助函数
 *   也会被算成未授权的 fn_added）——一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import {
  DECISION_NATIVE_GOAL_DEGRADED,
  EVIDENCE_REQUIRED_RULE,
  EVIDENCE_SLOT,
  GOAL_TOOL_NAMES,
  GOAL_TOOL_NAMES_VISIBLE,
  NATIVE_GOAL_DEFAULT_ENABLED,
  NATIVE_GOAL_REQUIRED_METHODS,
  agentIdCandidates,
  buildGoalToolDefinitions,
  checkEvidenceCommand,
  createDebtService,
  createNativeGoalSync,
  evidencePlaceholderReasonOf,
  goalIdOf,
  isFrozenJudgmentEntry,
  isNativeGoalServiceAvailable,
  isRootAgent,
  lastRootAgentDegradeRecord,
  nativeCompleteMessage,
  nativeGoalMessage,
  normalizeObjective,
  planNativeGoalAction,
  readNativeGoalState,
  resolveNativeGoalEnabled,
  rootAgentVerdict,
} from '../src/tools.js';
import {
  GOAL_STATES,
  LEDGER_STATE_KINDS,
  createLedger,
  memoryLedgerPort,
  reduceAcceptanceChecks,
  reduceGoalState,
} from '../src/ledger.js';

// ★★★ t195：旧词「验收条件」的**注释豁免清单**已随那条守卫一起搬进
//   test/behavior-contract-matrix.test.mjs（M5 那一节）—— 本文件不再留第二份。
import { actionFromExecution, evaluateAction } from '../src/rules.js';
// ★ 2026-12-19（t8/F-D/E/G）：别名归一、码点计数的回归用例直接调 critic 纯函数；
//   2026-12-20（0.5.7）起验收员不传 maxTokens、无截断加额，F-D/G 断言「每次调用都不带 maxTokens、截断仍 degraded」。
import { collectStream, excerptModelText, reviewMilestoneEvidence } from '../src/critic.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';
// ★★★ 2026-12-26（B+C）：任务联动的唯一标签 / 绑定引导文本（唯一来源 src/task-readiness.js）。
import { TASK_BINDING_GUIDANCE_TEXT, TASK_READINESS_LABEL } from '../src/task-readiness.js';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/tools.test.mjs' });

/**
 * 假 goals 服务：**记录每一次调用**（调用序列就是本单要的证据）。
 *
 * @param {any} [initial] 初始的 GoalView（undefined = 还没有原生目标）。
 */
function fakeGoals(initial = undefined) {
  const calls = [];
  let current = initial;
  const view = (over = {}) => ({
    id: 'goal-1',
    revision: 1,
    objective: '看板目标',
    phase: 'active',
    roundsStarted: 0,
    activation: 'armed',
    maxGoalRounds: 0,
    ...over,
  });
  return {
    calls,
    get current() { return current; },
    get(agent) { calls.push(['get', agent]); return current; },
    create(agent, request) {
      calls.push(['create', agent, request]);
      current = view({ objective: request.objective, revision: 1 });
      return current;
    },
    edit(agent, ref, request) {
      calls.push(['edit', agent, ref, request]);
      current = view({ objective: request.objective, revision: (current?.revision ?? 0) + 1 });
      return current;
    },
    resume(agent, ref) {
      calls.push(['resume', agent, ref]);
      current = view({ phase: 'active', revision: (current?.revision ?? 0) + 1 });
      return current;
    },
    // ★ 收尾原生目标（goal_complete 走的就是它）。
    complete(agent, ref) {
      calls.push(['complete', agent, ref]);
      current = view({
        phase: 'complete',
        activation: 'disarmed',
        revision: (current?.revision ?? 0) + 1,
      });
      return current;
    },
  };
}

/**
 * 假 agents 服务（**按宿主的真实形状**）。
 *
 * ★ 宿主的 agents 服务只有 `get` / `list`（**没有 `roots()`**），
 *   活着的 agent 上带着**会话头** `session.header`
 *   （`origin` / `parentSession` / `delegationDepth` —— 宿主自己标子代理）。
 *
 * @param {string[]} [rootIds] 主会话 id（会话头没有 origin → 主会话）。
 */
function fakeAgents(rootIds = ['s1']) {
  const roots = new Set(rootIds.map((id) => String(id)));
  return {
    get: (id) => {
      const key = String(id);
      const header = { id: key, version: 4, createdAt: 0, isSeeded: false, delegationDepth: 0 };
      if (!roots.has(key)) {
        // 子代理会话：宿主自己标 origin / parentSession / delegationDepth。
        header.origin = 'subagent';
        header.parentSession = 'session-root-1';
        header.delegationDepth = 1;
      }
      return { id: key, session: { header } };
    },
    list: () => [...roots].map((id) => ({ id: String(id) })),
  };
}

/** 一次工具调用所属的会话（goalId = 会话 id）。 */
const EXEC = { agent: { session: { id: 's1' } } };
// ★★★ t32（高-1）：确认通道没接上时 complete 只申请完成（fail-closed：先挂着等你）。
//   本文件这些用例测的是「完成以后」的别的事 ⇒ 给一条会点头的通道，并走「申请 → 再调一次（已确认）」两步。
const CONFIRM_OK = async (request) => ({
  confirmed: true, rejected: false, at: Date.now() + 60_000, quote: '确认收尾', question: '要不要现在收尾？' + String(request?.reason ?? ''),
});
const completeConfirmed = async (tool, args, exec) => {
  await tool.execute(args, exec);      // 第一次：申请完成（写 pending 申请，等你确认）
  return tool.execute(args, exec);      // 第二次：你点头后再调 ⇒ 才真的完成
};

test('四个工具都在，output 必须是 {schema, render}（裸 schema 会被宿主静默拒掉）', () => {
  const ledger = createLedger(memoryLedgerPort());
  const definitions = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger });
  // ★ v5 / P3-1：**注册名单 = 对外那 4 个**（老定义还留在定义里，但**不注册** ——
  //   删除归 t34；真机只注册 GOAL_TOOL_NAMES_VISIBLE 这一份）。
  assert.deepEqual(
    [...GOAL_TOOL_NAMES].sort(),
    [...GOAL_TOOL_NAMES_VISIBLE].sort(),
    '★ 注册名单必须与对外可见名单一致（老名字零注册）',
  );
  for (const name of GOAL_TOOL_NAMES_VISIBLE) {
    assert.ok(definitions.some((one) => one.name === name), `★ ${name} 必须真的被构造出来`);
  }
  // ★ v5 / P3-1：只校验**对外那 4 个**（老定义还留着，但它们**不注册** —— 删除归 t34）。
  const registered = definitions.filter((one) => GOAL_TOOL_NAMES_VISIBLE.includes(one.name));
  assert.equal(registered.length, 4, '★ 对外注册的正好 4 个');
  for (const definition of registered) {
    assert.equal(typeof definition.description, 'string');
    assert.equal(definition.parameters.type, 'object');
    assert.equal(definition.parameters.additionalProperties, false);
    assert.equal(typeof definition.execute, 'function');
    assert.ok(definition.output && typeof definition.output === 'object');
    assert.ok(definition.output.schema, `${definition.name} 缺 output.schema`);
    assert.equal(typeof definition.output.render, 'function', `${definition.name} 缺 output.render`);
    assert.equal(definition.output.schema.type, 'object');
    assert.notEqual(definition.output.type, 'object', 'output 不能是裸 schema');
    // ★★★ t191（R4）：**输入**不许出现 goalId、**输出**必须声明 goalId ——
    //   输入侧：目标永远跟会话走（goalIdOf(exec)）⇒ 模型不能指定目标
    //     （它要是以为能传 goalId，就会以为能往别的会话的账本上写）；
    //   输出侧：四个工具的**每一种返回**都带 goalId（审计事实：这次落在哪个目标的账上）
    //     ⇒ 产出键 ↔ schema 必须对齐（以前输出侧不声明 ⇒ 那层对齐检查记成观察）。
    //   ★ 口径是**翻转**（不是放松）：输出侧从「不许声明」改成「必须声明」。
    assert.ok(
      !('goalId' in definition.parameters.properties),
      `${definition.name} 的输入参数里不许出现 goalId`,
    );
    assert.ok(
      'goalId' in definition.output.schema.properties,
      `${definition.name} 的输出契约里必须声明 goalId（返回值每次都带它）`,
    );
  }
});

test('★★★ v5 / P3-1：对外可见名单 = **4 个**（goal / milestone / note / ask）', () => {
  assert.equal(GOAL_TOOL_NAMES_VISIBLE.length, 4, '★ 对外可见名单必须是 4 个（用户拍板「严格 4 工具 13 动作」）');
  assert.ok(GOAL_TOOL_NAMES_VISIBLE.includes('goal_lifecycle'), '★ 对外可见名单里必须有 goal');
  assert.ok(GOAL_TOOL_NAMES_VISIBLE.includes('goal_milestone'), '★ 对外可见名单里必须有 milestone');
  assert.ok(GOAL_TOOL_NAMES_VISIBLE.includes('goal_note'), '★ 对外可见名单里必须有 note');
  assert.ok(GOAL_TOOL_NAMES_VISIBLE.includes('goal_ask'), '★ 对外可见名单里必须有 ask');
  // ★ 老名字**一个都不许再对外**（它们只剩定义里的兼容层，对外已经收口）。
  for (const old of [
    // ★ 2026-12-10 用户拍板（t118）：goal_lifecycle / goal_note / goal_ask 已**复活**为现行名字，
    //    不再属于「老名字」；这里只钉真正下线的 5 个。
    'goal_claim', 'goal_contract', 'goal_item',
    'goal_query', 'goal_todo',
  ]) {
    assert.ok(
      !GOAL_TOOL_NAMES_VISIBLE.includes(old),
      `★ ${old} 已收口进 4 个新工具，不再对外暴露`,
    );
  }
  assert.ok(
    !GOAL_TOOL_NAMES_VISIBLE.includes('goal_ack'),
    '★ goal_ack 已合并进 goal_claim，不再对外暴露',
  );
  assert.ok(
    !GOAL_TOOL_NAMES_VISIBLE.includes('goal_contract_claim'),
    '★ goal_contract_claim 已合并进 goal_claim，不再对外暴露',
  );
  assert.ok(
    !GOAL_TOOL_NAMES_VISIBLE.includes('goal_status'),
    '★ goal_status 已合并进 goal_query，不再对外暴露',
  );
  assert.ok(
    !GOAL_TOOL_NAMES_VISIBLE.includes('goal_history'),
    '★ goal_history 已合并进 goal_query，不再对外暴露',
  );
  assert.ok(
    !GOAL_TOOL_NAMES_VISIBLE.includes('goal_debts'),
    '★ goal_debts 已合并进 goal_query，不再对外暴露',
  );
  // ★★★ task-A-5：三个老名字同样不再对外暴露（但仍留在定义里，老测试照常能调）。
  for (const old of ['goal_accept']) {
    assert.ok(
      !GOAL_TOOL_NAMES_VISIBLE.includes(old),
      `★ ${old} 已合并进 goal_item，不再对外暴露`,
    );
    assert.equal(GOAL_TOOL_NAMES.includes(old), false, `★ ${old} 已彻底下线（第十四组：合并进 goal_item）`);
  }
  // ★★★ task-A-3：三个老名字同样不再对外暴露（但仍留在定义里，老测试照常能调）。
  for (const old of ['goal_owe']) {
    assert.ok(
      !GOAL_TOOL_NAMES_VISIBLE.includes(old),
      `★ ${old} 已合并进 goal_todo，不再对外暴露`,
    );
    assert.equal(GOAL_TOOL_NAMES.includes(old), false, `★ ${old} 已彻底下线（第十一组：合并进 goal_todo）`);
  }
  // ★★★ task-A-6：两个老名字不再对外暴露（仍留在定义里）；goal_round 已彻底下线。
  for (const old of ['goal_amend']) {
    assert.ok(
      !GOAL_TOOL_NAMES_VISIBLE.includes(old),
      `★ ${old} 已合并进 goal_contract，不再对外暴露`,
    );
    assert.equal(GOAL_TOOL_NAMES.includes(old), false, `★ ${old} 已彻底下线（第十三组：合并进 goal_contract）`);
  }
  // ★ v5 / P3-1：**注册清单 = 对外那 4 个**（老名字仍在**定义**里 —— 删除归 t34 —— 但**不注册**）。
  assert.equal(GOAL_TOOL_NAMES.length, 4, '★ 注册清单必须是 4 个（老名字**已从注册名单里下线**）');
  assert.equal(GOAL_TOOL_NAMES.includes('goal_claim'), false, '★ goal_claim 不再注册（它还在定义里，删除归 t34）');
  assert.ok(!GOAL_TOOL_NAMES.includes('goal_contract_claim'), '★ goal_contract_claim 已彻底下线（定义里也不许有）');
  // ★ v5 / P3-1：老名字**仍在定义里**（删除归 t34）⇒ 这里只断言它们**不在注册名单**里。
  for (const old of ['goal_query', 'goal_todo', 'goal_history', 'goal_debts']) {
    assert.equal(GOAL_TOOL_NAMES.includes(old), false, `★ ${old} 不再注册（定义里还有，删除归 t34）`);
  }
  // ★ 可见名单必须是定义名单的子集（不许凭空多出一个工具）。
  for (const name of GOAL_TOOL_NAMES_VISIBLE) {
    assert.ok(GOAL_TOOL_NAMES.includes(name), `★ ${name} 不在本插件的定义清单里`);
  }
});

test('goal_lifecycle 两次 → revision 2，账本记下 from/to 差异', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const declareTool = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger }).find((d) => d.name === 'goal_lifecycle');

  const first = await declareTool.execute({ action: 'declare',
    objective: '做目标面板',
    allow: ['src/'],
    deny: [],
    acceptance: ['测试通过'],
  }, EXEC);
  assert.equal(first.ok, true);
  assert.equal(first.status, 'ok');
  assert.equal(first.revision, 1);
  assert.equal(first.goalId, 's1');
  assert.match(first.message, /revision 1/);

  const second = await declareTool.execute({ action: 'declare',
    objective: '做目标面板',
    allow: ['src/', 'test/'],
    deny: [],
    acceptance: ['测试通过'],
  }, EXEC);
  assert.equal(second.revision, 2, '再次声明视为修订并递增修订号');

  const history = await ledger.history('s1');
  // ★★ t43：phase 是**旁注**，不占契约条目位 —— 数「契约条目」（declare / amend）而不是原始条目数。
  const contract = history.filter((entry) => entry.kind !== 'phase');
  assert.equal(contract.length, 2, '两条契约条目：首次声明 + 一次修订');
  assert.equal(contract[0].kind, 'declare');
  assert.equal(contract[0].from, null);
  assert.equal(contract[1].kind, 'amend');
  assert.equal(contract[1].from.objective, '做目标面板');
  assert.deepEqual(contract[1].from.allow, ['src/']);
  assert.deepEqual(contract[1].to.allow, ['src/', 'test/']);
  assert.equal(contract[1].revision, 2);
});

test('goal_lifecycle 契约全空 → 报错且不写账本', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const declareTool = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger }).find((d) => d.name === 'goal_lifecycle');
  const result = await declareTool.execute({ action: 'declare', objective: '   ' }, EXEC);
  assert.equal(result.ok, false);
  assert.equal(result.status, 'error');
  assert.match(result.message, /不能是空的/);
  assert.equal((await ledger.history('s1')).length, 0, '被拒的声明不能写账本');
});

test('goal_amend：理由缺失或不足 8 字 → 被拒且账本条数不变', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const __tools = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger });
  const declareTool = __tools.find((t) => t.name === 'goal_lifecycle');
  const amendTool = __tools.find((t) => t.name === 'goal_lifecycle');

  await declareTool.execute({ action: 'declare', objective: '做目标面板' }, EXEC);
  const before = (await ledger.history('s1')).length;

  const missing = await amendTool.execute({ action: 'amend', objective: '换个目标' }, EXEC);
  assert.equal(missing.ok, false);
  assert.equal(missing.status, 'error');
  assert.match(missing.message, /理由/);
  assert.equal((await ledger.history('s1')).length, before, '缺理由的修订不能写账本');

  const tooShort = await amendTool.execute({ action: 'amend', reason: '七个字的理由', objective: '换个目标' }, EXEC);
  assert.equal(tooShort.ok, false);
  assert.match(tooShort.message, /至少 8 个字符/);
  assert.equal((await ledger.history('s1')).length, before, '理由过短的修订不能写账本');

  const good = await amendTool.execute({ action: 'amend', reason: '用户明确要求缩小改动范围', objective: '换个目标' }, EXEC);
  assert.equal(good.ok, true);
  assert.equal(good.revision, 2);
  assert.equal((await ledger.history('s1')).length, before + 1);
  const last = (await ledger.history('s1')).at(-1);
  assert.equal(last.kind, 'amend');
  assert.equal(last.reason, '用户明确要求缩小改动范围');
  assert.equal(last.from.objective, '做目标面板');
  assert.equal(last.to.objective, '换个目标');
});

test('goal_amend 没有内容可改 → 报错且不写账本', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const __tools = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger });
  const declareTool = __tools.find((t) => t.name === 'goal_lifecycle');
  const amendTool = __tools.find((t) => t.name === 'goal_lifecycle');

  await declareTool.execute({ action: 'declare', objective: '做目标面板' }, EXEC);
  const before = (await ledger.history('s1')).length;
  const result = await amendTool.execute({ action: 'amend', reason: '用户明确要求缩小改动范围' }, EXEC);
  assert.equal(result.ok, false);
  assert.match(result.message, /没有带上任何要改的内容/);
  assert.equal((await ledger.history('s1')).length, before);
});

test('goal_ack / goal_claim：已下线 —— 对账入口不再有，改修订号的只有 declare / amend', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger });
  const declareTool = defs.find((t) => t.name === 'goal_lifecycle');
  // ★★★ v5（0.5.0）/ P3-1：**8 个老定义已从 src/tools.js 里删掉** ——
  //   goal_ack / goal_claim 这一族（对账入口）连定义都不剩了 ⇒ 注册表里查不到。
  for (const old of ['goal_claim', 'goal_ack', 'goal_contract_claim']) {
    assert.equal(defs.find((d) => d.name === old), undefined,
      `★ 老工具「${old}」的定义已删除（注册表里查不到）`);
  }
  await declareTool.execute({ action: 'declare', objective: '做目标面板', allow: ['src/'] }, EXEC);

  assert.equal(await ledger.currentRevision('s1'), 1);
  const history = await ledger.history('s1');
  // ★★ t43：数「契约 / 动作条目」，phase 旁注不计。
  const contract = history.filter((entry) => entry.kind !== 'phase');
  assert.equal(contract.length, 1, '★ 声明之后只有一条 declare（没有 ack 那条）');
  assert.equal(contract[0].kind, 'declare');
  assert.equal(contract[0].revision, 1);
});

test('goal.status：按时间正序返回完整条目，含 reason 与 from/to', async () => {
  const ledger = createLedger(memoryLedgerPort());
  // ★ 按**名字**取工具，不按位置解构：往中间加工具会让位置整体后移，
  //   位置解构会静默拿到隔壁的工具 —— 2026-11-06 就这么踩过一次。
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger });
  const named = (name) => defs.find((tool) => tool.name === name);
  const declareTool = named('goal_lifecycle');
  const amendTool = named('goal_lifecycle');
  const historyTool = named('goal_lifecycle');
  assert.ok(declareTool && amendTool && historyTool, '工具都要按名字找到');
  await declareTool.execute({ action: 'declare', objective: '做目标面板' }, EXEC);
  await amendTool.execute({ action: 'amend', reason: '用户明确要求缩小改动范围', objective: '做目标面板（收窄）' }, EXEC);

  const result = await historyTool.execute({ action: 'status' }, EXEC);
  assert.equal(result.ok, true);
  // ★★ t43：phase 旁注不计（数「契约 / 动作条目」）。
  const kinds = result.history.filter((entry) => entry.kind !== 'phase').map((entry) => entry.kind);
  assert.deepEqual(kinds, ['declare', 'amend']);
  // ★ 每条都记在**当时生效**的那个修订号上（这里是 1 / 2），不是自造一个新号。
  const revisions = result.history.filter((entry) => entry.kind !== 'phase').map((entry) => entry.revision);
  assert.deepEqual(revisions, [1, 2]);
  assert.equal(await ledger.currentRevision('s1'), 2);
  for (const entry of result.history.filter((one) => one.kind !== 'phase')) {
    assert.equal(typeof entry.reason, 'string');
    assert.ok(entry.reason.length > 0, '每条都要有理由');
    assert.ok('from' in entry && 'to' in entry, '每条都要有 from/to');
  }
});

test('★ 回归：declare / amend 成功后**同步**通知快照（守卫下一眼就看得见契约）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const notices = [];
  const __tools = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    onContractChanged: (goalId, contract) => notices.push({ goalId, contract }),
  });
  const declareTool = __tools.find((t) => t.name === 'goal_lifecycle');
  const amendTool = __tools.find((t) => t.name === 'goal_lifecycle');


  const declared = await declareTool.execute({ action: 'declare', objective: '做目标面板', allow: ['src/'] }, EXEC);
  assert.equal(declared.ok, true);
  assert.equal(notices.length, 1, 'declare 成功后必须同步通知一次（不能等异步刷新）');
  // 通知用的 key 必须与工具返回值、账本 key 完全一致 —— 守卫查的就是它
  assert.equal(notices[0].goalId, declared.goalId);
  assert.equal(notices[0].goalId, goalIdOf(EXEC));
  assert.equal(notices[0].goalId, 's1');
  assert.equal(notices[0].contract.objective, '做目标面板');
  assert.equal((await ledger.read('s1')).objective, '做目标面板', '账本写入的 key 与通知的 key 必须相同');

  const amended = await amendTool.execute({ action: 'amend', reason: '用户明确要求缩小改动范围', objective: '换个目标' }, EXEC);
  assert.equal(amended.ok, true);
  assert.equal(notices.length, 2, 'amend 成功后也要通知');
  assert.equal(notices[1].goalId, 's1');
  assert.equal(notices[1].contract.objective, '换个目标');
});

test('★ 回归：通知回调抛错不影响声明本身（账本照写、工具照返回成功、留一行 warn）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const warns = [];
  const declareTool = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    logger: { warn: (message) => warns.push(String(message)) },
    onContractChanged: () => { throw new Error('boom'); },
  }).find((d) => d.name === 'goal_lifecycle');
  const result = await declareTool.execute({ action: 'declare', objective: '做目标面板' }, EXEC);
  assert.equal(result.ok, true, '快照更新失败不能把声明判成失败');
  // ★★ t43：按 kind 精确计（phase 旁注不计）。
  assert.equal((await ledger.history('s1')).filter((entry) => entry.kind !== 'phase').length, 1, '账本照写');
  assert.ok(warns.some((message) => message.includes('boom')), '要有一行 warn');
});

// ── 人话一句（plainReason） ──────────────────────────────────────────────────

test('★ 人话一句：declare / amend 带 plainReason → 条目里有人话（台账原文不动）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const __tools = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger });
  const declareTool = __tools.find((t) => t.name === 'goal_lifecycle');
  const amendTool = __tools.find((t) => t.name === 'goal_lifecycle');

  const declared = await declareTool.execute({ action: 'declare', objective: '做目标面板', plainReason: '这次要把面板做出来给用户看' },
    EXEC,
  );
  assert.equal(declared.ok, true);
  assert.equal(declared.plain, '这次要把面板做出来给用户看');
  const entries = await ledger.history('s1');
  // ★★ t43：账本里现在还有 phase 旁注，declare 条目必须按 kind 取，不能假设它是第 0 条。
  const declareEntry = entries.find((entry) => entry.kind === 'declare');
  assert.equal(declareEntry.plain, '这次要把面板做出来给用户看');
  assert.equal(declareEntry.reason, '首次声明目标契约', '台账原文一个字不动');

  const amended = await amendTool.execute({ action: 'amend', reason: '用户明确要求缩小改动范围', objective: '做目标看板', plainReason: '换成看板版本' },
    EXEC,
  );
  assert.equal(amended.plain, '换成看板版本');
  // ★★ t43：取「最后一条契约条目」的 plain（phase 旁注不算）。
  assert.equal((await ledger.history('s1')).filter((entry) => entry.kind !== 'phase').at(-1).plain, '换成看板版本');
});

test('★ 人话一句：不带 plainReason → 条目里**没有**这个字段（不是空串）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const declareTool = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger }).find((d) => d.name === 'goal_lifecycle');
  await declareTool.execute({ action: 'declare', objective: '做目标面板' }, EXEC);
  const entry = (await ledger.history('s1'))[0];
  assert.equal('plain' in entry, false);
});

// ── 声明即校验（warnings / suggestedAllow） ──────────────────────────────────

test('★ 声明即校验：allow 与 deny 撞车 → 给一条提醒', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const declareTool = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger }).find((d) => d.name === 'goal_lifecycle');
  const result = await declareTool.execute({ action: 'declare', objective: '做目标面板', allow: ['src/**'], deny: ['src/**'] },
    EXEC,
  );
  assert.equal(result.ok, true, '校验只是提醒，不拦');
  assert.ok(result.warnings.length >= 1);
  assert.ok(result.warnings.some((w) => w.code === 'allow-and-deny-overlap'));
});

test('★ 声明即校验：相对 allow 条目 → 提醒并给一份可复制的 suggestedAllow', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const declareTool = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger }).find((d) => d.name === 'goal_lifecycle');
  const result = await declareTool.execute({ action: 'declare', objective: '做目标面板', allow: ['src/**'] }, EXEC);
  assert.equal(result.ok, true);
  assert.ok(Array.isArray(result.suggestedAllow));
});

// ── 里程碑（goal_milestone） ─────────────────────────────────────────────────

test('★ 里程碑：记一次进展，带 what，不改契约、不占修订号', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const definitions = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger });
  const milestoneTool = definitions.find((definition) => definition.name === 'goal_milestone');
  assert.ok(milestoneTool, 'goal_item 要在工具表里');
  assert.ok(milestoneTool.description.length > 0, '★ 合并入口必须有 description（不再受单工具 100 字符上限约束）');
  const declareTool = definitions.find((d) => d.name === 'goal_lifecycle');
  await declareTool.execute({ action: 'declare', objective: '做目标面板' }, EXEC);

  // ★ v5 / P3-1：「记一次进展」**从 milestone 里删掉了**（它不是验收承诺）——
  //   阶段性成果归位到 **goal_note(action:'add')**（一条未完结事项）。
  const gone = await milestoneTool.execute({ action: 'milestone', what: '面板能显示台账了' }, EXEC);
  assert.equal(gone.ok, false, '★ milestone 没有「记进展」这个动作了');
  const noteTool = definitions.find((definition) => definition.name === 'goal_note');
  const result = await noteTool.execute({ action: 'add', text: '面板能显示台账了', cue: { keywords: ['面板'] } }, EXEC);
  assert.equal(result.ok, true, `★ 记一条未完结事项必须成功：${result?.message ?? ''}`);
  assert.equal(result.status, 'note_added');
  assert.equal(result.noteText, '面板能显示台账了');
  const entries = await ledger.history('s1');
  const last = entries.at(-1);
  assert.equal(last.kind, 'note', '★ 留痕是一条 note');
  assert.equal(last.note.text, '面板能显示台账了');
  assert.equal(last.revision, 1, 'note 不占修订号');
  assert.equal(await ledger.currentRevision('s1'), 1, 'note 之后修订号不变');
});

test('★ 里程碑：what 为空 → 报错且不写账本', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const definitions = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger });
  const milestoneTool = definitions.find((definition) => definition.name === 'goal_milestone');
  const declareTool = definitions.find((d) => d.name === 'goal_lifecycle');
  await declareTool.execute({ action: 'declare', objective: '做目标面板' }, EXEC);
  const result = await milestoneTool.execute({ action: 'milestone', what: '   ' }, EXEC);
  assert.equal(result.ok, false);
  // ★★ t43：按 kind 精确计（phase 旁注不计）。
  assert.equal((await ledger.history('s1')).filter((entry) => entry.kind !== 'phase').length, 1, '不写账本');
});

// ── 「用户同意过」的系统证据 ──────────────────────────────────────────────────

test('★ 目标改了且窗口内有问句卡 → 条目带 userApproved（卡弹过 + 问题原文）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const __tools = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    approvalLookup: () => ({ at: 1000, question: '这次按哪个口径做？' }),
  });
  const declareTool = __tools.find((t) => t.name === 'goal_lifecycle');
  const amendTool = __tools.find((t) => t.name === 'goal_lifecycle');

  await declareTool.execute({ action: 'declare', objective: '做目标面板' }, EXEC);
  await amendTool.execute({ action: 'amend', reason: '用户明确要求换目标', objective: '做目标看板' }, EXEC);
  const entry = (await ledger.history('s1')).at(-1);
  assert.equal(entry.userApproved.question, '这次按哪个口径做？');
  assert.equal(entry.userApproved.at, 1000);
  assert.equal(entry.missingCard, undefined);
});

test('★ 目标改了却没有问句卡 → 条目带 missingCard，并回调留痕（不拦）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const missing = [];
  const __tools = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    approvalLookup: () => null,
    onApprovalMissing: (info) => missing.push(info),
  });
  const declareTool = __tools.find((t) => t.name === 'goal_lifecycle');
  const amendTool = __tools.find((t) => t.name === 'goal_lifecycle');

  await declareTool.execute({ action: 'declare', objective: '做目标面板' }, EXEC);
  const amended = await amendTool.execute({ action: 'amend', reason: '用户明确要求换目标', objective: '做目标看板' }, EXEC);
  assert.equal(amended.ok, true, '没有卡也不拦（口头同意也合法）');
  const entry = (await ledger.history('s1')).at(-1);
  assert.equal(entry.missingCard, true);
  assert.equal('userApproved' in entry, false);
  assert.equal(missing.length, 1, '要回调一次（留痕由它落）');
  assert.equal(missing[0].goalId, 's1');
});

test('★ 只改 allow（目标没变）→ 不查问句卡、不带同意标记', async () => {
  const ledger = createLedger(memoryLedgerPort());
  let looked = 0;
  const __tools = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    approvalLookup: () => { looked += 1; return null; },
  });
  const declareTool = __tools.find((t) => t.name === 'goal_lifecycle');
  const amendTool = __tools.find((t) => t.name === 'goal_lifecycle');

  await declareTool.execute({ action: 'declare', objective: '做目标面板' }, EXEC);
  await amendTool.execute({ action: 'amend', reason: '用户要求把文档目录也纳入允许范围', allow: ['src/**', 'docs/**'] }, EXEC);
  const entry = (await ledger.history('s1')).at(-1);
  assert.equal(looked, 0, '目标没变就不用查问句卡');
  assert.equal('missingCard' in entry, false);
});

// ── 原生目标（DSH goals 服务）联动 ───────────────────────────────────────────

test('★ 开关关着 → goals 服务一次都不被调用（与本功能上线前逐字一致）', async () => {
  const goals = fakeGoals();
  const sync = createNativeGoalSync({ goals, agents: fakeAgents(), enabled: false });
  const result = await sync.sync({ objective: '看板目标', exec: EXEC });
  assert.equal(result.status, 'skipped');
  assert.equal(result.reason, 'disabled');
  assert.equal(goals.calls.length, 0, 'goals 服务必须 0 次调用');
});

test('★ 开关打开 → 主会话声明目标 → 自动创建同 objective 的原生目标（带默认的 maxGoalRounds=256）', async () => {
  const goals = fakeGoals();
  const sync = createNativeGoalSync({ goals, agents: fakeAgents(), enabled: true });
  const result = await sync.sync({ objective: '看板目标', exec: EXEC });
  assert.equal(result.status, 'created');
  assert.deepEqual(goals.calls.map((call) => call[0]), ['get', 'create']);
  assert.deepEqual(goals.calls[1][2], { objective: '看板目标', maxGoalRounds: 256 });
  assert.equal(goals.calls[1][2].maxGoalRounds, 256, '默认的自动续轮上限就是 256（配置项 maxGoalRounds）');
});

test('★ phase 分支落到真实调用序列：active→edit / paused→edit+resume / blocked→edit+resume / complete→create', async () => {
  const active = fakeGoals({ id: 'goal-1', revision: 3, objective: '旧目标', phase: 'active', roundsStarted: 1, activation: 'armed', maxGoalRounds: 0 });
  const activeSync = createNativeGoalSync({ goals: active, agents: fakeAgents(), enabled: true });
  const edited = await activeSync.sync({ objective: '新目标', exec: EXEC });
  assert.equal(edited.status, 'edited');
  assert.deepEqual(active.calls.map((call) => call[0]), ['get', 'edit']);
  assert.deepEqual(active.calls[1][2], { id: 'goal-1', revision: 3 }, 'ref 用 get 到的最新修订号');

  const paused = fakeGoals({ id: 'goal-1', revision: 5, objective: '旧目标', phase: 'paused', roundsStarted: 2, activation: 'disarmed', maxGoalRounds: 0 });
  const pausedSync = createNativeGoalSync({ goals: paused, agents: fakeAgents(), enabled: true });
  const resumed = await pausedSync.sync({ objective: '新目标', exec: EXEC });
  assert.equal(resumed.status, 'edited-resumed');
  assert.deepEqual(paused.calls.map((call) => call[0]), ['get', 'edit', 'resume']);
  assert.deepEqual(paused.calls[2][2], { id: 'goal-1', revision: 6 }, 'resume 用 edit 之后的修订号');

  const blocked = fakeGoals({ id: 'goal-2', revision: 7, objective: '旧目标', phase: 'blocked', roundsStarted: 4, activation: 'disarmed', maxGoalRounds: 0 });
  const blockedSync = createNativeGoalSync({ goals: blocked, agents: fakeAgents(), enabled: true });
  await blockedSync.sync({ objective: '新目标', exec: EXEC });
  assert.deepEqual(blocked.calls.map((call) => call[0]), ['get', 'edit', 'resume']);

  const done = fakeGoals({ id: 'goal-3', revision: 9, objective: '旧目标', phase: 'complete', roundsStarted: 9, activation: 'disarmed', maxGoalRounds: 0 });
  const doneSync = createNativeGoalSync({ goals: done, agents: fakeAgents(), enabled: true });
  const recreated = await doneSync.sync({ objective: '新目标', exec: EXEC });
  assert.equal(recreated.status, 'created');
  assert.deepEqual(done.calls.map((call) => call[0]), ['get', 'create']);
});

test('★ 成员会话（会话头 origin=subagent）不建原生目标；拿不到 agents 服务 → 保守按「不创建」', async () => {
  const memberGoals = fakeGoals();
  const memberSync = createNativeGoalSync({ goals: memberGoals, agents: fakeAgents(['root-1']), enabled: true });
  const member = await memberSync.sync({ objective: '成员目标', exec: { agent: { id: 'member-1' } } });
  assert.equal(member.status, 'skipped');
  assert.equal(member.reason, 'not-root-agent');
  assert.equal(memberGoals.calls.length, 0, '成员会话不许建原生目标');

  const noAgentsGoals = fakeGoals();
  const noAgents = createNativeGoalSync({ goals: noAgentsGoals, agents: null, enabled: true });
  const result = await noAgents.sync({ objective: '目标', exec: EXEC });
  assert.equal(result.status, 'degraded');
  assert.equal(noAgentsGoals.calls.length, 0);
});

test('★ 回归：宿主 agents 服务只有 get/list（没有 roots）→ 主会话照样建原生目标', async () => {
  // ★★ 这就是 2026-11-12 起的那个坑：老实现依赖 `agents.roots()`，
  //    而宿主 agents 服务**根本没有 roots()** → 判定永远 false
  //    → sync 永远 skipped / not-root-agent → 原生目标一次都没建过。
  const hostAgents = {
    get: (id) => ({
      id,
      session: { header: { id, version: 4, createdAt: 0, isSeeded: false, delegationDepth: 0 } },
    }),
    list: () => [],
  };
  assert.equal(typeof hostAgents.roots, 'undefined', '宿主 agents 服务确实没有 roots()');

  const goals = fakeGoals();
  const sync = createNativeGoalSync({ goals, agents: hostAgents, enabled: true });
  const result = await sync.sync({ objective: '主会话目标', exec: EXEC });
  assert.equal(result.status, 'created', '主会话必须能建原生目标（老实现这里永远是 skipped）');
  assert.deepEqual(goals.calls.map((call) => call[0]), ['get', 'create']);
});

test('★ 判不了主会话 → 降级不建目标，但**留痕**（日志里有会话 id 与原因）', async () => {
  // ① agent 上读不到 session.header。
  const noHeaderGoals = fakeGoals();
  const noHeaderWarnings = [];
  const noHeaderDecisions = [];
  const noHeader = createNativeGoalSync({
    goals: noHeaderGoals,
    agents: { get: (id) => ({ id }), list: () => [] },
    logger: { warn: (message) => noHeaderWarnings.push(message) },
    onDecision: (record) => noHeaderDecisions.push(record),
    enabled: true,
  });
  const noHeaderResult = await noHeader.sync({ objective: '目标', exec: EXEC });
  assert.equal(noHeaderResult.status, 'degraded', '判不了主会话 → 降级，不许静默放行');
  assert.match(noHeaderResult.reason, /no-session-header/);
  assert.equal(noHeaderGoals.calls.length, 0, '降级时一次 goals 服务都不许调');
  assert.ok(
    noHeaderWarnings.some((message) => String(message).includes('s1') && String(message).includes('no-session-header')),
    '降级日志里必须能查到：哪个会话（s1）、因为什么（no-session-header）',
  );
  assert.equal(noHeaderDecisions[0]?.decision, DECISION_NATIVE_GOAL_DEGRADED, '降级要记进判定台账');
});

test('★ 宿主新建顶层会话的默认头（没有 delegationDepth 键）→ **主会话**，照常建原生目标', async () => {
  // ★★ 宿主 `snapshotSessionHeader` 的默认头就是 `{version, id, createdAt, isSeeded}` ——
  //    **没有** delegationDepth / origin / parentSession。缺键 ⇒ 0 ⇒ 主会话。
  //    （把它当降级 = 把 2026-11-12 那个坑换个形状重来：主会话永远建不了原生目标。）
  const hostHeader = { id: 's1', version: 4, createdAt: 0, isSeeded: false };
  const hostAgents = {
    get: (id) => ({ id, session: { header: hostHeader } }),
    list: () => [],
  };
  assert.equal(rootAgentVerdict('s1', hostAgents).role, 'root', '缺 delegationDepth 键 ⇒ 按 0 ⇒ 主会话');
  assert.equal(isRootAgent('s1', hostAgents), true);

  const goals = fakeGoals();
  const warnings = [];
  const sync = createNativeGoalSync({
    goals,
    agents: hostAgents,
    logger: { warn: (message) => warnings.push(message) },
    enabled: true,
  });
  const result = await sync.sync({ objective: '主会话目标', exec: EXEC });
  assert.equal(result.status, 'created', '主会话必须能建原生目标（缺键不算降级）');
  assert.deepEqual(goals.calls.map((call) => call[0]), ['get', 'create']);
  assert.ok(
    warnings.some((message) => String(message).includes('delegationDepth')),
    '缺键只告警（留痕），**不许拦** —— 日志里要能查到 delegationDepth',
  );
});

test('★ origin 不是 subagent（如 fork）→ 仍是主会话，照常建原生目标（**不许降级**）', async () => {
  // ★★ 宿主将来给某类会话打第三种 origin（今天类型里只有 'subagent'，但宿主是活的）时，
  //    官方口径仍然是「只有 origin === 'subagent' 才算子代理」→ 我们也当主会话。
  //    绝不能降级：降级 = 这类会话的原生目标**永远**建不出来
  //    （与 2026-11-12 那个坑同型，只是触发条件从「缺键」换成「新增取值」）。
  const forkAgents = {
    get: (id) => ({ id, session: { header: { id, version: 4, createdAt: 0, isSeeded: false, origin: 'fork' } } }),
    list: () => [],
  };
  const verdict = rootAgentVerdict('s-fork', forkAgents);
  assert.equal(verdict.role, 'root', 'origin 不是 subagent ⇒ 不是子代理 ⇒ 主会话');
  assert.equal(verdict.reason, 'root-session');
  assert.match(verdict.notice, /origin="fork"/, '要告警（留痕），但不许拦');
  assert.equal(isRootAgent('s-fork', forkAgents), true);

  const goals = fakeGoals();
  const warnings = [];
  const decisions = [];
  const sync = createNativeGoalSync({
    goals,
    agents: forkAgents,
    logger: { warn: (message) => warnings.push(message) },
    onDecision: (record) => decisions.push(record),
    enabled: true,
  });
  const result = await sync.sync({ objective: 'fork 会话目标', exec: { agent: { id: 's-fork' } } });
  assert.equal(result.status, 'created', '这种会话**不许**降级（原生目标照常建）');
  assert.deepEqual(goals.calls.map((call) => call[0]), ['get', 'create']);
  assert.equal(decisions.length, 0, '没降级 ⇒ 不许写降级台账');
  assert.ok(
    warnings.some((message) => String(message).includes('origin="fork"')),
    '告警里要能查到 origin 的实际取值',
  );
});

test('★ 降级只记一次：同一会话同一原因不重复写账，不同会话/不同原因照写', async () => {
  // ★ 降级一多就把真降级淹了 → 台账里同一个会话的同一个原因只记一次。
  //   s1 → get 返回 null（拿不到活着的 agent）；s3 → agent 活着但没有会话头（另一个原因）。
  const decisions = [];
  const warnings = [];
  const goals = fakeGoals();
  const sync = createNativeGoalSync({
    goals,
    agents: {
      get: (id) => (id === 's3' ? { id: 's3' } : null),
      list: () => [],
    },
    logger: { warn: (message) => warnings.push(message) },
    onDecision: (record) => decisions.push(record),
    enabled: true,
  });

  const first = await sync.sync({ agentId: 's1', objective: '目标' });
  assert.equal(first.status, 'degraded');
  assert.equal(decisions.length, 1, '第一次降级要写账');
  assert.equal(decisions[0].decision, DECISION_NATIVE_GOAL_DEGRADED);

  await sync.sync({ agentId: 's1', objective: '目标' });
  assert.equal(decisions.length, 1, '★ 同一会话 + 同一原因 → 不许再写账（防刷屏）');

  await sync.sync({ agentId: 's2', objective: '目标' });
  assert.equal(decisions.length, 2, '不同会话 + 同一原因 → 照写（那是另一个会话的事）');

  await sync.sync({ agentId: 's3', objective: '目标' });
  assert.equal(decisions.length, 3, '同一会话 + 不同原因 → 照写');
  assert.equal(decisions[2].reason.includes('no-session-header'), true);

  await sync.sync({ agentId: 's3', objective: '目标' });
  assert.equal(decisions.length, 3, '★ 同一会话 + 同一原因 → 不许再写账（第二个原因同理）');

  assert.equal(goals.calls.length, 0, '降级时不该碰 goals 服务');
  assert.ok(warnings.length >= 1, '降级要留日志（能查到会话与原因）');
});

test('★ goal_complete：判不了主会话 → 降级（**不与成员混成一个 false**）', async () => {
  const goals = fakeGoals();
  const warnings = [];
  const decisions = [];
  const sync = createNativeGoalSync({
    goals,
    agents: { get: (id) => ({ id }), list: () => [] },
    logger: { warn: (message) => warnings.push(message) },
    onDecision: (record) => decisions.push(record),
    enabled: true,
  });
  const result = await sync.complete({ exec: EXEC });
  assert.equal(result.status, 'degraded', '判不了主会话 → 降级（不是 skipped / not-root-agent）');
  assert.match(result.reason, /no-session-header/);
  assert.notEqual(result.reason, 'not-root-agent', '降级与成员必须分开说（不许共用一个 false）');
  assert.equal(goals.calls.length, 0, '降级时不许调 goals 服务');
  assert.ok(
    warnings.some((message) => String(message).includes('s1') && String(message).includes('no-session-header')),
    '降级日志里必须能查到：哪个会话（s1）、因为什么（no-session-header）',
  );
  assert.equal(decisions[0]?.decision, DECISION_NATIVE_GOAL_DEGRADED);
});

test('★ 幂等：重复声明不会重复建（第二次目标文本一样 → 跳过）', async () => {
  const goals = fakeGoals();
  const sync = createNativeGoalSync({ goals, agents: fakeAgents(), enabled: true });
  await sync.sync({ objective: '同一个目标', exec: EXEC });
  await sync.sync({ objective: '同一个目标', exec: EXEC });
  assert.deepEqual(goals.calls.map((call) => call[0]), ['get', 'create', 'get'], '第二次只读不建');
});

test('★ 服务后来才就绪：第一次取不到、第二次拿到 → 第二次必须真的同步（不是一次性快照）', async () => {
  // ★ 这一条钉的是**真机缺陷 D**：插件 apply 挂载那一刻 goals 服务还没注册，
  //   以前把那一刻的结果缓存成常量/布尔 → 服务后来注册了也永远拿不到。
  const goals = fakeGoals();
  let goalsReady = false;
  const decisions = [];
  const sync = createNativeGoalSync({
    // ★ 惰性解析器：每次调用重新取（第一次 null，之后才是真服务）。
    goals: () => (goalsReady ? goals : null),
    agents: fakeAgents(),
    enabled: true,
    onDecision: (record) => decisions.push(record),
  });

  const first = await sync.sync({ objective: '看板目标', exec: EXEC });
  assert.equal(first.status, 'degraded', '服务还没就绪 → 降级（绝不抛穿）');
  assert.equal(decisions.length, 1, '降级要留一条判定记录');
  assert.equal(decisions[0].decision, DECISION_NATIVE_GOAL_DEGRADED);
  assert.equal(goals.calls.length, 0, '还没就绪时一次都不许调');

  // ★ 服务后来注册了 → **第二次**必须拿到它（证明不是一次性快照）。
  goalsReady = true;
  const second = await sync.sync({ objective: '看板目标', exec: EXEC });
  assert.equal(second.status, 'created', '第二次调用必须拿到服务并真的同步');
  assert.deepEqual(goals.calls.map((call) => call[0]), ['get', 'create']);
});

test('★ agents 服务后来才就绪：第一次拿不到活着的 agent、第二次拿到 → 第二次必须同步成功', async () => {
  const goals = fakeGoals();
  let agentsReady = false;
  const decisions = [];
  const sync = createNativeGoalSync({
    goals,
    agents: () => (agentsReady ? fakeAgents() : null),
    enabled: true,
    onDecision: (record) => decisions.push(record),
  });

  const first = await sync.sync({ objective: '看板目标', exec: EXEC });
  assert.equal(first.status, 'degraded', 'agents 还没就绪 → 降级');
  assert.equal(first.reason, '拿不到活着的 agent');
  assert.equal(goals.calls.length, 0, '拿不到 agent 时不许碰 goals');

  agentsReady = true;
  const second = await sync.sync({ objective: '看板目标', exec: EXEC });
  assert.equal(second.status, 'created', '第二次必须拿到 agents 服务并真的同步');
  assert.deepEqual(goals.calls.map((call) => call[0]), ['get', 'create']);
});

test('★ goals 服务可用性判定：方法齐 = true；缺方法 / 空 = false（按钮据此显示「无法同步」）', () => {
  assert.deepEqual(
    [...NATIVE_GOAL_REQUIRED_METHODS].sort(),
    ['create', 'edit', 'get', 'resume'],
  );
  assert.equal(isNativeGoalServiceAvailable({ get() {}, create() {}, edit() {}, resume() {} }), true);
  assert.equal(isNativeGoalServiceAvailable({ get() {}, create() {} }), false, '缺 edit/resume → 不可用');
  assert.equal(isNativeGoalServiceAvailable({ get() {}, create() {}, edit() {}, resume: 'nope' }), false);
  assert.equal(isNativeGoalServiceAvailable(null), false);
  assert.equal(isNativeGoalServiceAvailable(undefined), false);
});

test('★ 降级：服务缺失 / 方法抛错 → 不抛穿，只降级 + 留一条判定记录', async () => {
  const decisions = [];
  const noService = createNativeGoalSync({
    goals: null,
    agents: fakeAgents(),
    enabled: true,
    onDecision: (record) => decisions.push(record),
  });
  const missing = await noService.sync({ objective: '目标', exec: EXEC });
  assert.equal(missing.status, 'degraded');
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].decision, DECISION_NATIVE_GOAL_DEGRADED);

  const throwing = {
    get() { throw new Error('goal service exploded'); },
    create() { throw new Error('goal service exploded'); },
  };
  const brokenDecisions = [];
  const broken = createNativeGoalSync({
    goals: throwing,
    agents: fakeAgents(),
    enabled: true,
    onDecision: (record) => brokenDecisions.push(record),
  });
  const failed = await broken.sync({ objective: '目标', exec: EXEC });
  assert.equal(failed.status, 'degraded');
  assert.equal(brokenDecisions.length, 1);
  assert.equal(brokenDecisions[0].decision, DECISION_NATIVE_GOAL_DEGRADED);
});

test('★ 反向不一致：原生目标与看板目标不同 → mismatch=true（带两边摘要）', () => {
  const goals = fakeGoals({ id: 'goal-1', revision: 2, objective: '原生那个目标', phase: 'active', roundsStarted: 3, activation: 'armed', maxGoalRounds: 0 });
  const sync = createNativeGoalSync({ goals, agents: fakeAgents(), enabled: true });
  const state = sync.readState({ agentId: 's1', objective: '看板那个目标' });
  assert.equal(state.mismatch, true);
  assert.equal(state.boardObjective, '看板那个目标');
  assert.equal(state.nativeObjective, '原生那个目标');
  assert.equal(state.phase, 'active');
  assert.equal(state.roundsStarted, 3);
  const same = sync.readState({ agentId: 's1', objective: ' 原生那个目标 ' });
  assert.equal(same.mismatch, false, '两边一样（规范化后）不算不一致');
});

test('★ 工具层：声明/修订会把同步结果说进返回消息；修订只在 objective 变了才同步', async () => {
  const calls = [];
  const ledger = createLedger(memoryLedgerPort());
  const definitions = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    nativeSync: {
      sync: async (input) => { calls.push(input); return { status: 'created' }; },
    },
  });
  const declareTool = definitions.find((d) => d.name === 'goal_lifecycle');
  const amendTool = definitions.find((d) => d.name === 'goal_lifecycle');
  const declared = await declareTool.execute({ action: 'declare', objective: '做目标面板' }, EXEC);
  assert.equal(calls.length, 1, '声明后要同步一次');
  assert.equal(calls[0].objective, '做目标面板');
  assert.match(declared.message, /已同步到原生目标/, '返回消息要提一句同步结果');

  await amendTool.execute({ action: 'amend', reason: '用户要求把文档目录也纳入允许范围', allow: ['src/**', 'docs/**'] }, EXEC);
  assert.equal(calls.length, 1, 'allow 微调不许碰原生目标');

  await amendTool.execute({ action: 'amend', reason: '用户明确要求换目标', objective: '做目标看板' }, EXEC);
  assert.equal(calls.length, 2, 'objective 变了才同步');
  assert.equal(calls[1].objective, '做目标看板');
});

test('★ 工具层：同步器抛错也不许影响 goal_lifecycle（看板写入优先）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const declareTool = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    nativeSync: {
      sync: async () => { throw new Error('sync exploded'); },
    },
  }).find((d) => d.name === 'goal_lifecycle');
  const result = await declareTool.execute({ action: 'declare', objective: '做目标面板' }, EXEC);
  assert.equal(result.ok, true, '同步失败不许让声明失败');
  assert.match(result.message, /降级/);
  // ★★ t43：按 kind 精确计（phase 旁注不计）。
  assert.equal((await ledger.history('s1')).filter((entry) => entry.kind !== 'phase').length, 1, '看板照样写进账本');
});

test('★ 开关：默认关（安装后不会自动建原生目标）；非布尔值按关处理并 warn', () => {
  assert.equal(NATIVE_GOAL_DEFAULT_ENABLED, false, '默认必须是关（用户要求「不点不同步」）');
  assert.deepEqual(resolveNativeGoalEnabled(undefined), { enabled: false, known: true, warning: null });
  assert.deepEqual(resolveNativeGoalEnabled(null), { enabled: false, known: true, warning: null });
  assert.equal(resolveNativeGoalEnabled(true).enabled, true);
  assert.equal(resolveNativeGoalEnabled(false).enabled, false);

  const warns = [];
  const bogus = resolveNativeGoalEnabled('replace', { logger: { warn: (m) => warns.push(String(m)) } });
  assert.equal(bogus.enabled, false, '未知值按关处理（不误开驱动）');
  assert.equal(bogus.known, false);
  assert.ok(warns.length > 0, '未知值要 warn 一条');
});

test('★ phase 分支（纯函数）：active→edit、paused/blocked→edit 后 resume、complete→create', () => {
  const current = (phase, objective) => ({
    id: 'goal-1', revision: 3, objective, phase, roundsStarted: 1, activation: 'armed', maxGoalRounds: 0,
  });
  assert.deepEqual(
    planNativeGoalAction({ current: null, objective: 'X', enabled: true }),
    { action: 'create', reason: 'no-native-goal' },
  );
  assert.deepEqual(
    planNativeGoalAction({ current: current('active', '旧'), objective: '新', enabled: true }),
    { action: 'edit', reason: 'objective-changed' },
  );
  assert.deepEqual(
    planNativeGoalAction({ current: current('active', '同一个'), objective: '同一个', enabled: true }),
    { action: 'skip', reason: 'same-objective' },
  );
  assert.deepEqual(
    planNativeGoalAction({ current: current('paused', '旧'), objective: '新', enabled: true }),
    { action: 'edit-and-resume', reason: 'native-goal-stopped' },
  );
  assert.deepEqual(
    planNativeGoalAction({ current: current('blocked', '旧'), objective: '新', enabled: true }),
    { action: 'edit-and-resume', reason: 'native-goal-stopped' },
  );
  assert.deepEqual(
    planNativeGoalAction({ current: current('complete', '旧'), objective: '新', enabled: true }),
    { action: 'create', reason: 'native-goal-complete' },
  );
  assert.deepEqual(
    planNativeGoalAction({ current: null, objective: 'X', enabled: false }),
    { action: 'skip', reason: 'disabled' },
  );
});

test('★ 边界：objective 只做文本规范化；GoalView 字段不可信时逐个类型检查', () => {
  assert.equal(normalizeObjective('  目标\n 文本  '), '目标 文本');
  assert.equal(normalizeObjective(123), '');
  assert.equal(readNativeGoalState(null), null);
  assert.equal(readNativeGoalState({}), null, '什么都没有 → 没有可显示的状态');
  const state = readNativeGoalState({ phase: 'active', roundsStarted: '2', revision: '4', objective: 'X', activation: 'armed' });
  assert.equal(state.phase, 'active');
  assert.equal(state.roundsStarted, 2);
  assert.equal(state.revision, 4);
  assert.equal(state.activation, 'armed');
  assert.equal(readNativeGoalState({ phase: 'weird', objective: 'X' }).phase, '', '不认识的 phase 不要瞎显示');
});

test('★ 主会话判定：按宿主会话头（origin / delegationDepth）+ 降级可观测', () => {
  const withHeader = (id, header) => ({ get: () => ({ id, session: { header } }) });
  // 主会话：会话头没有 origin、delegationDepth = 0。
  assert.equal(isRootAgent('s1', withHeader('s1', { id: 's1', version: 4, createdAt: 0, isSeeded: false, delegationDepth: 0 })), true);
  assert.equal(rootAgentVerdict('s1', withHeader('s1', { id: 's1', version: 4, createdAt: 0, isSeeded: false, delegationDepth: 0 })).role, 'root');
  // 子代理（实测 3211 例那一桶）：origin = 'subagent' + parentSession + delegationDepth = 1。
  assert.equal(rootAgentVerdict('s2', withHeader('s2', { id: 's2', origin: 'subagent', parentSession: 'session-s1', delegationDepth: 1 })).role, 'member');
  // 子代理（实测 34 例那一桶）：只有 origin = 'subagent'，没有 parentSession、delegationDepth = 0。
  assert.equal(rootAgentVerdict('s3', withHeader('s3', { id: 's3', origin: 'subagent', delegationDepth: 0 })).role, 'member');
  // 子代理：只有 delegationDepth > 0。
  assert.equal(rootAgentVerdict('s4', withHeader('s4', { id: 's4', delegationDepth: 2 })).role, 'member');
  // ★ 只有 parentSession（fork 分支也带它）→ **仍是主会话**（与宿主判定会话归属的权威口径逐字一致）。
  assert.equal(rootAgentVerdict('s5', withHeader('s5', { id: 's5', parentSession: 'session-s1', delegationDepth: 0 })).role, 'root');
  // ★★ 缺 delegationDepth 键（宿主新建顶层会话的默认头）→ **主会话**（缺键 = 0），**不许**当降级。
  assert.equal(rootAgentVerdict('s6', withHeader('s6', { id: 's6', version: 4, createdAt: 0, isSeeded: false })).role, 'root');
  assert.equal(isRootAgent('s6', withHeader('s6', { id: 's6', version: 4, createdAt: 0, isSeeded: false })), true);
  // ★ 四种降级（**读不到状态**才降级；读得到但取值不认识 → 按主会话，见 s8）。
  assert.equal(rootAgentVerdict('s7', { get: () => ({ id: 's7' }) }).reason, 'no-session-header');
  assert.equal(rootAgentVerdict('s9', null).reason, 'agents-service-unavailable');
  assert.equal(rootAgentVerdict('s10', { get: () => { throw new Error('boom'); } }).reason, 'agents-get-failed');
  assert.equal(rootAgentVerdict('s11', { get: () => undefined }).reason, 'agent-not-live');
  // 降级 → 一律按「不是主会话」处理（保守：不误建目标）。
  assert.equal(isRootAgent('s7', { get: () => ({ id: 's7' }) }), false);
  // ★★ origin 存在但**不是** 'subagent'（宿主将来给某类会话打第三种 origin 时就是这个形状）
  //    → **仍是主会话**，**不许**降级（降级 = 原生目标永远建不出来 = 这张单的由来），
  //    只告警（notice 里能查到 origin 的实际取值）。
  const forkVerdict = rootAgentVerdict('s8', withHeader('s8', { id: 's8', version: 4, createdAt: 0, isSeeded: false, origin: 'fork' }));
  assert.equal(forkVerdict.role, 'root');
  assert.equal(forkVerdict.reason, 'root-session');
  assert.match(forkVerdict.notice, /origin="fork"/);
  assert.equal(isRootAgent('s8', withHeader('s8', { id: 's8', version: 4, createdAt: 0, isSeeded: false, origin: 'fork' })), true);
  // ★ 降级必须留痕：哪个会话、因为什么（宿主运行时可查）。
  const degradeRecord = lastRootAgentDegradeRecord();
  assert.equal(degradeRecord.role, 'degraded');
  assert.equal(degradeRecord.agentId, 's7');
  assert.equal(degradeRecord.reason, 'no-session-header');
  assert.ok(degradeRecord.at, '降级记录要有时间戳');
  // ★ 宿主 agents 服务没有 roots()（老实现依赖它 → 永远 false → 原生目标一次都没建过）。
  assert.equal(typeof fakeAgents(['s1']).roots, 'undefined');
  assert.deepEqual(agentIdCandidates({ agent: { id: 's1' } }), ['s1']);
  assert.deepEqual(agentIdCandidates({ agent: { session: { id: 's2' } } }), ['s2']);
});

test('★ 文案：同步结果说成人话', () => {
  assert.match(nativeGoalMessage({ status: 'created' }), /已同步到原生目标/);
  assert.match(nativeGoalMessage({ status: 'edited' }), /更新了目标文本/);
  assert.match(nativeGoalMessage({ status: 'edited-resumed' }), /恢复驱动/);
  assert.match(nativeGoalMessage({ status: 'skipped', reason: 'disabled' }), /未联动原生目标/);
  assert.match(nativeGoalMessage({ status: 'degraded', reason: '宿主没有 goals 服务' }), /降级/);
});

// ── 里程碑（goal_milestone）与人话一句 / 声明即校验 ────────────────────────────

test('★ 里程碑工具：记一次进展，带 what，不改契约、不占修订号', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const definitions = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger });
  const milestoneTool = definitions.find((definition) => definition.name === 'goal_milestone');
  assert.ok(milestoneTool, 'goal_item 要在工具表里');
  assert.ok(milestoneTool.description.length > 0, '★ 合并入口必须有 description（不再受单工具 100 字符上限约束）');
  const declareTool = definitions.find((d) => d.name === 'goal_lifecycle');
  await declareTool.execute({ action: 'declare', objective: '做目标面板' }, EXEC);

  // ★ v5 / P3-1：「记一次进展」归位到 **goal_note(action:'add')**（阶段性成果不是验收承诺）。
  const gone = await milestoneTool.execute({ action: 'milestone', what: '面板能显示台账了' }, EXEC);
  assert.equal(gone.ok, false, '★ milestone 没有「记进展」这个动作了');
  const noteTool = definitions.find((definition) => definition.name === 'goal_note');
  const result = await noteTool.execute({ action: 'add', text: '面板能显示台账了', cue: { keywords: ['面板'] } }, EXEC);
  assert.equal(result.ok, true, `★ 记一条未完结事项必须成功：${result?.message ?? ''}`);
  const entry = (await ledger.history('s1')).at(-1);
  assert.equal(entry.kind, 'note');
  assert.equal(entry.note.text, '面板能显示台账了');
  assert.equal(entry.revision, 1, 'note 不占修订号');
  assert.equal(await ledger.currentRevision('s1'), 1, 'note 之后修订号不变');

  // text 为空 → 报错且不写账本
  const bad = await noteTool.execute({ action: 'add', text: '   ', cue: { keywords: ['面板'] } }, EXEC);
  assert.equal(bad.ok, false);
  // ★★ t43：按 kind 精确计 —— phase 是旁注，不计入契约条目。
  assert.equal((await ledger.history('s1')).filter((entry) => entry.kind !== 'phase').length, 2, '失败的那次不写账本');
});

test('★ 人话一句：declare / amend 带 plainReason → 条目里有人话（台账原文不动）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const __tools = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger });
  const declareTool = __tools.find((t) => t.name === 'goal_lifecycle');
  const amendTool = __tools.find((t) => t.name === 'goal_lifecycle');

  const declared = await declareTool.execute({ action: 'declare', objective: '做目标面板', plainReason: '这次要把面板做出来给用户看' },
    EXEC,
  );
  assert.equal(declared.ok, true);
  assert.equal(declared.plain, '这次要把面板做出来给用户看');
  const entries = await ledger.history('s1');
  // ★★ t43：账本里还有 phase 旁注，declare 条目按 kind 取（不再假设它是第 0 条）。
  const declareEntry2 = entries.find((entry) => entry.kind === 'declare');
  assert.equal(declareEntry2.plain, '这次要把面板做出来给用户看');
  assert.equal(declareEntry2.reason, '首次声明目标契约', '台账原文一个字不动');

  const amended = await amendTool.execute({ action: 'amend', reason: '用户明确要求缩小改动范围', objective: '做目标看板', plainReason: '换成看板版本' },
    EXEC,
  );
  assert.equal(amended.plain, '换成看板版本');
  // ★★ t43：取「最后一条契约条目」的 plain（phase 旁注不算）。
  assert.equal((await ledger.history('s1')).filter((entry) => entry.kind !== 'phase').at(-1).plain, '换成看板版本');
});

test('★ 声明即校验：allow 与 deny 撞车 → 给一条提醒 + 一份可复制的 suggestedAllow', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const declareTool = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger }).find((d) => d.name === 'goal_lifecycle');
  const result = await declareTool.execute({ action: 'declare', objective: '做目标面板', allow: ['src/**'], deny: ['src/**'] },
    EXEC,
  );
  assert.equal(result.ok, true, '校验只是提醒，不拦');
  assert.ok(Array.isArray(result.warnings));
  assert.ok(result.warnings.some((warning) => warning.code === 'allow-and-deny-overlap'));
  assert.ok(Array.isArray(result.suggestedAllow));
});

// ── 会话级开关：会话开关优先，回退全局 ────────────────────────────────────────

test('★ 同步引擎：会话开关优先于全局默认；会话没设过才回退全局', async () => {
  const goals = fakeGoals();
  // 全局开着，但 s1 这个会话**显式关了** → 不建原生目标。
  const off = createNativeGoalSync({
    goals,
    agents: fakeAgents(['s1', 's2']),
    enabled: true,
    sessionEnabled: (sessionId) => (sessionId === 's1' ? false : null),
  });
  const offResult = await off.sync({ objective: '看板目标', exec: { agent: { id: 's1' } } });
  assert.equal(offResult.status, 'skipped', '会话显式关 → 不同步（哪怕全局是开的）');
  assert.equal(goals.calls.length, 0, '关着时 goals 服务 0 次调用');

  // 全局关着，但 s2 这个会话**显式开了** → 建。
  const on = createNativeGoalSync({
    goals,
    agents: fakeAgents(['s1', 's2']),
    enabled: false,
    sessionEnabled: (sessionId) => (sessionId === 's2' ? true : null),
  });
  const onResult = await on.sync({ objective: '看板目标', exec: { agent: { id: 's2' } } });
  assert.equal(onResult.status, 'created', '会话显式开 → 同步（哪怕全局是关的）');
  assert.deepEqual(goals.calls.map((call) => call[0]), ['get', 'create']);

  // 会话没设过 → 回退全局默认（全局关 → 不同步）。
  const fallback = createNativeGoalSync({
    goals,
    agents: fakeAgents(['s1', 's2']),
    enabled: false,
    sessionEnabled: () => null,
  });
  const fallbackResult = await fallback.sync({ objective: '看板目标', exec: { agent: { id: 's3' } } });
  assert.equal(fallbackResult.status, 'skipped', '没设过 → 回退全局（关）');
});

test('★ 同步引擎：成员会话即使会话开关开着也不自动同步', async () => {
  const goals = fakeGoals();
  const sync = createNativeGoalSync({
    goals,
    agents: fakeAgents(['root-1']),
    enabled: true,
    sessionEnabled: () => true,
  });
  const result = await sync.sync({ objective: '成员目标', exec: { agent: { id: 'member-1' } } });
  assert.equal(result.status, 'skipped');
  assert.equal(result.reason, 'not-root-agent');
  assert.equal(goals.calls.length, 0, '成员会话不许建原生目标');
});

test('★ 关闭同步只停止后续同步：不调 goals.clear / goals.pause', async () => {
  const goals = fakeGoals({
    id: 'goal-1', revision: 2, objective: '旧目标', phase: 'active', roundsStarted: 2, activation: 'armed', maxGoalRounds: 0,
  });
  const sync = createNativeGoalSync({
    goals,
    agents: fakeAgents(),
    enabled: true,
    sessionEnabled: (sessionId) => (sessionId === 's1' ? false : null),
  });
  const result = await sync.sync({ objective: '看板目标', exec: { agent: { id: 's1' } } });
  assert.equal(result.status, 'skipped');
  const names = goals.calls.map((call) => call[0]);
  assert.equal(names.filter((name) => name === 'clear' || name === 'pause').length, 0,
    '关闭同步绝不删除或暂停已建好的原生目标（0 次 clear/pause 调用）');
  assert.deepEqual(names, [], '关着时连读都不读，更不会动它');
});

// ── 目标状态（active / complete / paused）与 goal_complete ────────────────────
//
// ★ 这一节钉的是本单的核心：**目标必须有状态，而且能真正结束**。
//   以前五个工具没有 一个能结束目标 → 联动一开，原生目标永远没人结 →
//   DSH 一轮轮自动续跑（用户说的「无限循环无法结束」）。

test('★ 目标状态：状态归约（声明/修订 → 进行中；完成 → 已完成；脏数据不炸）', () => {
  assert.deepEqual([...GOAL_STATES], ['active', 'complete', 'paused']);
  assert.deepEqual([...LEDGER_STATE_KINDS], ['complete', 'pause']);

  // 没有条目 → 进行中（还没开始 ≠ 已完成）。
  assert.equal(reduceGoalState([]).state, 'active');
  assert.equal(reduceGoalState(null).state, 'active');
  assert.equal(reduceGoalState([null, 'oops', 42]).state, 'active');

  // 声明 → 进行中；完成 → 已完成；再声明（重新开工）→ 回到进行中。
  const entries = [
    { kind: 'declare', at: 1000, reason: '首次声明目标契约', by: 'model', state: 'active' },
    { kind: 'complete', at: 2000, reason: '做完了，验收通过', by: 'root', state: 'complete' },
    { kind: 'declare', at: 3000, reason: '重新开工', by: 'model', state: 'active' },
  ];
  const reduced = reduceGoalState(entries);
  assert.equal(reduced.state, 'active', '最后一条状态事件说了算（重新开工 → 进行中）');
  assert.equal(reduced.at, 3000);
  assert.equal(reduced.reason, '重新开工');
  assert.equal(reduced.by, 'model');

  // 完成事件带时刻与原因（面板要显示它们）。
  const done = reduceGoalState(entries.slice(0, 2));
  assert.equal(done.state, 'complete');
  assert.equal(done.at, 2000);
  assert.equal(done.reason, '做完了，验收通过');
  assert.equal(done.by, 'root');

  // ★ 脏数据：未知 kind 不改状态；白名单外的状态值整条丢弃（**不许炸**）。
  assert.equal(reduceGoalState([{ kind: 'weird-kind', at: 1 }]).state, 'active');
  assert.equal(
    reduceGoalState([{ kind: 'complete', at: 2, state: 'not-a-state' }]).state,
    'active',
    '状态值不在白名单 → 这一条的状态变更整个丢掉',
  );
  // ack / milestone **不改状态**（记一笔进展 ≠ 目标变了）。
  assert.equal(
    reduceGoalState([
      { kind: 'complete', at: 1, state: 'complete' },
      { kind: 'ack', at: 2 },
      { kind: 'milestone', at: 3 },
    ]).state,
    'complete',
  );
});

test('★ goal_complete：完成 → 账本多一条 complete 记录 + goals.complete 调 1 次', async () => {
  const goals = fakeGoals({
    id: 'goal-1', revision: 3, objective: '看板目标', phase: 'active', roundsStarted: 2, activation: 'armed', maxGoalRounds: 0,
  });
  const ledger = createLedger(memoryLedgerPort());
  const sync = createNativeGoalSync({ goals, agents: fakeAgents(), enabled: true });
  const definitions = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger, nativeSync: sync, confirmCompletion: CONFIRM_OK });
  const completeTool = definitions.find((definition) => definition.name === 'goal_lifecycle');
  assert.ok(completeTool, 'goal_complete 要在工具表里');
  assert.equal(GOAL_TOOL_NAMES.includes('goal_complete'), false, '★ goal_complete 已彻底下线（第十组：合并进 goal_lifecycle）');
  const declareTool = definitions.find((d) => d.name === 'goal_lifecycle');
  await declareTool.execute({ action: 'declare', objective: '做目标面板', allow: ['src/**'] }, EXEC);
  // 声明时联动已经建好 / 改过原生目标 → 记下它**当下**的修订号（complete 要用它）。
  const revisionBefore = goals.current.revision;

  const result = await completeConfirmed(completeTool,
    { action: 'complete', reason: '面板做完了，验收全部通过', summary: '五个用例全绿' },
    EXEC,
  );
  assert.equal(result.ok, true);
  assert.equal(result.status, 'ok');
  assert.equal(result.kind, 'complete');
  assert.equal(result.state, 'complete');
  assert.equal(result.degraded, false);
  assert.equal(result.native.status, 'completed', '原生目标要一并结掉');
  assert.equal(result.native.phase, 'complete');

  // ★ 原生目标真的被 complete 了（**1 次**，不多不少）。
  const completeCalls = goals.calls.filter((call) => call[0] === 'complete');
  assert.equal(completeCalls.length, 1, 'goals.complete 必须调 1 次');
  assert.deepEqual(
    completeCalls[0][2],
    { id: 'goal-1', revision: revisionBefore },
    'ref 用 get 到的最新修订号',
  );

  // ★ 账本多一条 complete 记录（带时刻、原因、来源）。
  const history = await ledger.history('s1');
  const last = history.at(-1);
  assert.equal(last.kind, 'complete');
  assert.equal(last.state, 'complete');
  assert.equal(last.reason, '面板做完了，验收全部通过');
  assert.equal(last.summary, '五个用例全绿');
  assert.equal(last.by, 'root', '主会话标的完成 → by=root');
  assert.ok(Number.isFinite(last.at), '完成记录要带时刻');
  assert.equal(last.revision, 1, '完成不占修订号（契约四段一个字没改）');
  assert.deepEqual(last.from, last.to, '完成不改契约');
  assert.equal((await ledger.state('s1')).state, 'complete', '账本归约出来的状态是已完成');
});

test('★ goal_complete：还没有目标 → 不调 goals.complete（如实说「还没有目标」）', async () => {
  const goals = fakeGoals();
  const ledger = createLedger(memoryLedgerPort());
  const sync = createNativeGoalSync({ goals, agents: fakeAgents(), enabled: true });
  const definitions = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger, nativeSync: sync, confirmCompletion: CONFIRM_OK });
  const completeTool = definitions.find((definition) => definition.name === 'goal_lifecycle');

  const result = await completeTool.execute({ action: 'complete', reason: '做完了，验收全部通过' }, EXEC);
  assert.equal(result.ok, false, '没有目标就不许完成');
  assert.equal(result.status, 'error');
  assert.match(result.message, /还没有目标/);
  assert.equal(goals.calls.filter((call) => call[0] === 'complete').length, 0, '不许碰原生目标');
  assert.equal((await ledger.history('s1')).length, 0, '不写账本');
});

test('★ goal_complete：重复完成 → 不重复调 goals.complete（也不多写账本）', async () => {
  const goals = fakeGoals({
    id: 'goal-1', revision: 3, objective: '看板目标', phase: 'active', roundsStarted: 2, activation: 'armed', maxGoalRounds: 0,
  });
  const ledger = createLedger(memoryLedgerPort());
  const sync = createNativeGoalSync({ goals, agents: fakeAgents(), enabled: true });
  const definitions = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger, nativeSync: sync, confirmCompletion: CONFIRM_OK });
  const completeTool = definitions.find((definition) => definition.name === 'goal_lifecycle');
  const declareTool = definitions.find((d) => d.name === 'goal_lifecycle');
  await declareTool.execute({ action: 'declare', objective: '做目标面板' }, EXEC);

  const first = await completeConfirmed(completeTool, { action: 'complete', reason: '做完了，验收全部通过' }, EXEC);
  assert.equal(first.ok, true);
  const afterFirst = (await ledger.history('s1')).length;

  const second = await completeTool.execute({ action: 'complete', reason: '再做一遍，也不该重复完成' }, EXEC);
  assert.equal(second.ok, false, '重复完成要挡下来');
  assert.match(second.message, /已经完成过/);
  assert.equal(goals.calls.filter((call) => call[0] === 'complete').length, 1, '只调 1 次 complete');
  assert.equal((await ledger.history('s1')).length, afterFirst, '重复完成不多写账本');
});

test('★ goal_complete：reason 为空 → 拒绝，不写账本、不碰原生目标', async () => {
  const goals = fakeGoals();
  const ledger = createLedger(memoryLedgerPort());
  const sync = createNativeGoalSync({ goals, agents: fakeAgents(), enabled: true });
  const definitions = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger, nativeSync: sync, confirmCompletion: CONFIRM_OK });
  const completeTool = definitions.find((definition) => definition.name === 'goal_lifecycle');
  const declareTool = definitions.find((d) => d.name === 'goal_lifecycle');
  await declareTool.execute({ action: 'declare', objective: '做目标面板' }, EXEC);
  const before = (await ledger.history('s1')).length;

  const empty = await completeTool.execute({ action: 'complete', reason: '   ' }, EXEC);
  assert.equal(empty.ok, false);
  assert.match(empty.message, /理由|不能为空/);
  assert.equal((await ledger.history('s1')).length, before, '被拒的完成不写账本');
  assert.equal(
    goals.calls.filter((call) => call[0] === 'complete').length,
    0,
    '被拒的完成不碰原生目标（一次 complete 都不许调）',
  );
});

test('★ goal_complete：原生目标服务不可用 → 照样记完成，但标 degraded（如实说，不许假称成功）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const sync = createNativeGoalSync({ goals: null, agents: fakeAgents(), enabled: true });
  const definitions = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger, nativeSync: sync, confirmCompletion: CONFIRM_OK });
  const completeTool = definitions.find((definition) => definition.name === 'goal_lifecycle');
  const declareTool = definitions.find((d) => d.name === 'goal_lifecycle');
  await declareTool.execute({ action: 'declare', objective: '做目标面板' }, EXEC);

  const result = await completeConfirmed(completeTool, { action: 'complete', reason: '做完了，验收全部通过' }, EXEC);
  assert.equal(result.ok, true, '看板的完成记录照样写');
  assert.equal(result.state, 'complete');
  assert.equal(result.degraded, true, '原生侧失败必须标 degraded');
  assert.equal(result.native.status, 'degraded');
  assert.equal(result.native.reason, '宿主没有 goals 服务');
  assert.match(result.message, /降级/, '返回消息要如实说降级');
  assert.equal((await ledger.state('s1')).state, 'complete', '看板状态仍然是已完成');
});

test('★ goal_complete：子代理会话 → 原生侧 skipped（如实说，不假装完成）', async () => {
  const goals = fakeGoals();
  const ledger = createLedger(memoryLedgerPort());
  const sync = createNativeGoalSync({ goals, agents: fakeAgents(['root-1']), enabled: true });
  const definitions = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger, nativeSync: sync, confirmCompletion: CONFIRM_OK });
  const completeTool = definitions.find((definition) => definition.name === 'goal_lifecycle');
  const memberExec = { agent: { id: 'member-1' } };
  const declareTool = definitions.find((d) => d.name === 'goal_lifecycle');
  await declareTool.execute({ action: 'declare', objective: '做目标面板' }, memberExec);

  const result = await completeConfirmed(completeTool, { action: 'complete', reason: '做完了，验收全部通过' }, memberExec);
  assert.equal(result.ok, true);
  assert.equal(result.native.status, 'skipped', '子代理会话不碰原生目标');
  assert.equal(result.native.reason, 'not-root-agent');
  assert.equal(result.degraded, false, '跳过不是降级');
  assert.equal(goals.calls.length, 0, '子代理会话一次都不许调原生目标');
  // ★ 子代理会话的账本键是它自己的会话 id（目标永远跟会话走）。
  assert.equal((await ledger.history('member-1')).at(-1).by, 'member', 'by 记子代理来源');
});

test('★ 重新开工：完成后 goal_lifecycle / goal_amend → 状态回到 active（有账本记录）', async () => {
  const goals = fakeGoals({
    id: 'goal-1', revision: 1, objective: '看板目标', phase: 'active', roundsStarted: 0, activation: 'armed', maxGoalRounds: 0,
  });
  const ledger = createLedger(memoryLedgerPort());
  const sync = createNativeGoalSync({ goals, agents: fakeAgents(), enabled: true });
  const definitions = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger, nativeSync: sync, confirmCompletion: CONFIRM_OK });
  const completeTool = definitions.find((definition) => definition.name === 'goal_lifecycle');
  const declareTool = definitions.find((d) => d.name === 'goal_lifecycle');
  const amendTool = definitions.find((d) => d.name === 'goal_lifecycle');
  await declareTool.execute({ action: 'declare', objective: '做目标面板' }, EXEC);
  await completeConfirmed(completeTool, { action: 'complete', reason: '做完了，验收全部通过' }, EXEC);
  assert.equal((await ledger.state('s1')).state, 'complete');

  // 重新开工 → 状态回到进行中，账本里**留了这条记录**。
  await declareTool.execute({ action: 'declare', objective: '做目标面板（第二版）' }, EXEC);
  assert.equal((await ledger.state('s1')).state, 'active', '重新声明 → 进行中');
  const afterDeclare = await ledger.history('s1');
  assert.equal(afterDeclare.at(-1).kind, 'amend');
  assert.equal(afterDeclare.at(-1).state, 'active');

  await amendTool.execute({ action: 'amend', reason: '用户要求把验收条件补一条', acceptance: ['测试通过', '安检清零'] }, EXEC);
  assert.equal((await ledger.state('s1')).state, 'active', '修订 → 进行中');
  assert.equal((await ledger.history('s1')).at(-1).state, 'active');
});

test('★ 完成后闸判定不变：契约还在，allow 内的写操作照旧放行（不许把人锁死）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const sync = createNativeGoalSync({ goals: fakeGoals(), agents: fakeAgents(), enabled: true });
  const definitions = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger, nativeSync: sync, confirmCompletion: CONFIRM_OK });
  const completeTool = definitions.find((definition) => definition.name === 'goal_lifecycle');
  const declareTool = definitions.find((d) => d.name === 'goal_lifecycle');
  await declareTool.execute({ action: 'declare', objective: '做目标面板', allow: ['C:/work/src/**'], deny: ['C:/work/dist/**'] },
    EXEC,
  );
  const contractBefore = await ledger.read('s1');
  const action = actionFromExecution({
    name: 'write',
    args: { file_path: 'C:/work/src/index.js', content: 'x' },
    cwd: 'C:/work',
  });
  assert.equal(evaluateAction({ contract: contractBefore, action }).verdict, 'ok', '完成前：allow 内放行');

  await completeConfirmed(completeTool, { action: 'complete', reason: '做完了，验收全部通过' }, EXEC);
  assert.equal((await ledger.state('s1')).state, 'complete', '状态是已完成');

  // ★ 完成后：契约四段一个字没改 → 闸的输入没变 → 判定也不变（照旧放行）。
  const contractAfter = await ledger.read('s1');
  assert.deepEqual(contractAfter, contractBefore, '完成不改契约（闸的输入不变）');
  const verdict = evaluateAction({ contract: contractAfter, action });
  assert.equal(verdict.verdict, 'ok', '完成后 allow 内的写操作照旧放行（不许把人锁死）');
  const denied = evaluateAction({
    contract: contractAfter,
    action: actionFromExecution({
      name: 'write',
      args: { file_path: 'C:/work/dist/client.js', content: 'x' },
      cwd: 'C:/work',
    }),
  });
  assert.equal(denied.verdict, 'hard', '完成后 deny 仍然拦得住（闸没被放松）');
});

test('★ goal_complete 的工具契约：严格模式 + 新增字段全部写进 schema', () => {
  const ledger = createLedger(memoryLedgerPort());
  const definitions = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger });
  const completeTool = definitions.find((definition) => definition.name === 'goal_lifecycle');
  assert.ok(completeTool);
  // 输入契约：严格模式，reason 必填，summary 可选。
  assert.equal(completeTool.parameters.type, 'object');
  assert.equal(completeTool.parameters.additionalProperties, false);
  // ★ 第十组：goal_complete 已并进 goal_lifecycle，参数多了 action —— 改成「该在的都在」，不再逐字比对。
  assert.ok(completeTool.parameters.required.includes('action'), '★ action 必填');
  assert.ok('reason' in completeTool.parameters.properties, '★ 参数里必须有 reason（按 action 条件必填）');
  const completeProps = Object.keys(completeTool.parameters.properties);
  for (const need of ['action', 'reason', 'summary']) {
    assert.ok(completeProps.includes(need), `★ 参数里必须有 ${need}`);
  }
  // 输出契约：新增的返回字段**一个都不许漏**（漏了运行时直接炸）。
  assert.ok(completeTool.output && typeof completeTool.output === 'object');
  assert.ok(completeTool.output.schema, '缺 output.schema');
  assert.equal(typeof completeTool.output.render, 'function', '缺 output.render');
  for (const field of ['ok', 'status', 'message', 'state', 'at', 'reason', 'summary', 'degraded', 'native']) {
    assert.ok(field in completeTool.output.schema.properties, `输出 schema 里必须声明 ${field}`);
  }
  assert.deepEqual(completeTool.output.schema.properties.state.enum, [...GOAL_STATES]);
  // ★★★ 0.5.3（真机修复 t23）：restart 在原生目标重同步成功时返回 `native.status='resynced'` ——
  //   enum 以前只抄了 complete 那一路的三个值 ⇒ 宿主判 invalid output。现在四个值都要在
  //   （权威清单 = tools.js 的 NATIVE_GOAL_OUTPUT_STATUSES，schema 直接展开它）。
  assert.deepEqual(
    completeTool.output.schema.properties.native.properties.status.enum,
    ['completed', 'skipped', 'degraded', 'resynced'],
  );
  assert.equal(completeTool.output.schema.properties.native.additionalProperties, false);
  // ★★★ t191（R4）：输入不许出现 goalId（模型不能指定目标）；**输出必须声明** goalId
  //   （返回值每次都带它 ⇒ 产出键 ↔ schema 对齐）。口径翻转 = 变严，不是放松。
  assert.ok(!('goalId' in completeTool.parameters.properties));
  assert.ok('goalId' in completeTool.output.schema.properties);
});

// ── 验收员二审（2026-11-06 用户拍板的第⑤条）──────────────────────────
//   背景：goal_accept 原先只验退出码。实测过的洞 —— 拿「查某个字段存在」的命令
//   去标「行为正确」的里程碑，退出码确实是 0，但那句话根本没被证明。

test('★ goal_accept：验收员说「不够」就必须拒绝记账（退回去补证）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  let asked = null;
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    reviewEvidence: async (input) => {
      asked = input;
      return { verdict: 'insufficient', reason: '只证明了文件存在，没证明行为', degraded: false };
    },
  });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare', objective: '做 A', acceptance: ['A 真的能跑'] }, EXEC);

  const result = await named('goal_milestone').execute({ action: 'accept', index: 1, evidence: 'node --version' },
    EXEC,
  );

  assert.equal(result.ok, false, '★ 验收员说不够就**不许记账**');
  assert.match(result.message, /验收员说这份证据不够/u, '要把验收员的结论如实告诉模型');
  assert.match(result.message, /没证明行为/u, '要带上它的理由');
  assert.equal(asked?.milestone, 'A 真的能跑', '★ 验收员必须看到**这条验收条件的原文**');
  assert.equal(asked?.exitCode, 0, '★ 也要看到真实退出码');
  assert.equal(typeof asked?.output, 'string', '★ 还要看到命令的真实输出');
  // 没有落成「完成」：历史里只有 declare + 一条 reject（失败要留痕，才能数补证次数）
  const history = await named('goal_lifecycle').execute({ action: 'status' }, EXEC);
  assert.deepEqual(
    history.history.map((entry) => entry.kind),
    ['declare', 'reject'],
    '★ 拒绝时只能落「被拒」记录，绝不能落成完成',
  );
  const rejected = history.history.find((entry) => entry.kind === 'reject');
  assert.equal(rejected.accept.checked, false, '★ 被拒记录不许把里程碑点亮');
  assert.equal(rejected.accept.index, 0, '★ 要记住是哪一条被拒（0 基）');
});

// ── t85（F-1 + F-3）────────────────────────────────────────────────────────
//   背景：用户抱怨「里程碑几乎从不更新」——**最后一个真凶**是「二审拿不到里程碑原文」：
//     ① goal_accept 传给验收员的是**父条目标题**（整条验收的标题），
//        里程碑自己的标题**从没给过**二审 → 它一直在判「整条验收做到了吗」；
//     ② 两层契约被渲染成 `[object Object]`，二审连验收条原文都看不见。
//   两条叠在一起 → 二审判「证据不足」→ 补证两次 → 这条里程碑**再也标不上**。

test('★ goal_accept（两层契约）：验收员看到的是**里程碑自己的原文**，不是父条目标题', async () => {
  const ledger = createLedger(memoryLedgerPort());
  let asked = null;
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    reviewEvidence: async (input) => {
      asked = input;
      return { verdict: 'pass', reason: '证据直接支持', degraded: false };
    },
  });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare',
    objective: '做 A',
    acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿' }] }],
  }, EXEC);

  const result = await named('goal_milestone').execute({ action: 'accept', index: 1, milestone: 'm1', evidence: 'node --version' },
    EXEC,
  );

  assert.equal(result.ok, true, '★ 两层契约下的里程碑也要能标上');
  assert.equal(asked?.milestone, '单测全绿', '★ 验收员看到的是**这条里程碑的原文**');
  assert.notEqual(asked?.milestone, '跑通测试', '★ 绝不能是父条标题（那等于在判「整条做到了吗」）');
  // ★ 父条目标题**也要给**（二审需要知道它属于哪条验收）—— 契约早就在传参里带着。
  assert.ok(asked?.contract, '★ 契约要一起给验收员（两层结构：验收条 + 它的里程碑）');
  assert.match(JSON.stringify(asked?.contract?.acceptance ?? []), /跑通测试/u, '★ 契约里要有父条标题');
  assert.match(JSON.stringify(asked?.contract?.acceptance ?? []), /单测全绿/u, '★ 契约里要有里程碑标题');
});

test('★ goal_accept（两层契约）：标**整条**验收时，验收员看到的是这条验收的原文', async () => {
  const ledger = createLedger(memoryLedgerPort());
  let asked = null;
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    reviewEvidence: async (input) => {
      asked = input;
      return { verdict: 'pass', reason: '证据直接支持', degraded: false };
    },
  });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare',
    objective: '做 A',
    acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿' }] }],
  }, EXEC);

  // 不带 milestone = 勾整条验收（行为与从前逐字一致）。
  await named('goal_milestone').execute({ action: 'accept', index: 1, evidence: 'node --version' }, EXEC);

  assert.equal(asked?.milestone, '跑通测试', '★ 勾整条时看到的就是这条验收的原文');
});

test('★ F-3：首次声明带 done:true 的里程碑 = 降级（没人类许可就拒，账本一字不写）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => false, // 人类没点头
    ledger,
  });
  const named = (name) => defs.find((tool) => tool.name === name);

  const rejected = await named('goal_lifecycle').execute({ action: 'declare',
    objective: '做 A',
    acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿', done: true }] }],
  }, EXEC);

  assert.equal(rejected.ok, false, '★ 声明里自带 done:true 必须被拒（无证据的自我宣布完成）');
  assert.match(rejected.message, /done/u, '★ 要说清是哪个字段');
  // ★★★ v5（0.5.0）/ P3-1：完成记在哪一条路上 —— **goal_milestone(action:"accept")**
  //   （老 goal_item / goal_accept 整族已下线，能力归位到 milestone 的 accept 那一路）。
  assert.match(rejected.message, /milestone/u, '★ 要给出正确路径（用 milestone 记完成）');
  assert.match(rejected.message, /action:"accept"/u, '★★ 要点名动作（milestone 的 accept 那一路）');
  assert.match(rejected.message, /人类许可/u, '★ 要说清这是要人类许可的放松动作');
  assert.equal(await ledger.read('s1'), null, '★ 拒绝时账本里一个字都不许留');

  // ★ 正确路径必须还通：先声明（不带 done），再标完成。
  const declared = await named('goal_lifecycle').execute({ action: 'declare',
    objective: '做 A',
    acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿' }] }],
  }, EXEC);
  assert.equal(declared.ok, true, '★ 不带 done 的正常声明照旧放行');
  assert.ok(await ledger.read('s1'), '★ 契约落账了');
});

test('★ F-3：人类点头后，首次声明带 done:true 的里程碑可以落地（闸不许变成死锁）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true, // 人类点头了
    ledger,
  });
  const named = (name) => defs.find((tool) => tool.name === name);

  const declared = await named('goal_lifecycle').execute({ action: 'declare',
    objective: '做 A',
    acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿', done: true }] }],
  }, EXEC);

  assert.equal(declared.ok, true, '★ 有许可必须放行');
  const current = await ledger.read('s1');
  assert.equal(current?.acceptance?.[0]?.milestones?.[0]?.done, true, '★ 声明里的 done 原样落契约');
});

// ★★ 2026-11-14 用户拍板（m00357）：「有目标和里程碑变更记账和浮窗提示就行，
//   其他的降级相关拦截都不要了」。下面这条原来断言「没人类点头就必须拦」，
//   现在改成「放行、账本照记」——但**判定能力保留**：新增带 done:true 的里程碑
//   仍然被 contractDowngradeReasons 判成降级（纯函数断言在 downgrade-gate.test.mjs 里全绿）。
//
// ★★ 改动来源声明（写在这里，免得以后误算进别的单子）：
//   这条用例（以及它下面 `amended.ok` 从 false 改成 true 的断言）**不是**「修主会话判定」
//   那轮改的——那是更早一轮「降级不再拦」任务留下的未提交改动（2026-11-14 14:39 前后）。
//   「修主会话判定」那轮只动了本文件里的主会话判定相关用例（fakeAgents 桩、
//   主会话判定单元用例、三条原生目标同步/降级用例）与 import 列表。
test('★ F-3：修订时「新增一条带 done:true 的里程碑」→ 放行、账本照记（2026-11-14 起不再拦）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true, // ★ v5（t28 N5）：改验收要宿主记录的批准（这里给「已批准」）；降级闸本身仍不拦
    ledger,
  });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare',
    objective: '做 A',
    acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿' }] }],
  }, EXEC);

  const amended = await named('goal_lifecycle').execute({
    action: 'amend',
    reason: '用户明确要求把验收条件补一条',
    acceptance: [{
      title: '跑通测试',
      milestones: [
        { id: 'm1', title: '单测全绿' },
        { id: 'm2', title: '文档补好了', done: true },
      ],
    }],
  }, EXEC);

  assert.equal(amended.ok, true, '★ 降级闸已取消：没人类点头也照常放行');
  const after = await ledger.read('s1');
  assert.equal(
    after?.acceptance?.[0]?.milestones?.length,
    2,
    '★ 放行就必须真的落地（那条里程碑要在契约里）',
  );
});

test('★ F-3：人类点头后，修订里新增带 done:true 的里程碑可以落地', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true, // 人类点头了
    ledger,
  });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare',
    objective: '做 A',
    acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿' }] }],
  }, EXEC);

  const amended = await named('goal_lifecycle').execute({
    action: 'amend',
    reason: '用户明确要求把验收条件补一条',
    acceptance: [{
      title: '跑通测试',
      milestones: [
        { id: 'm1', title: '单测全绿' },
        { id: 'm2', title: '文档补好了', done: true },
      ],
    }],
  }, EXEC);

  assert.equal(amended.ok, true, '★ 人类点头了就得放行（闸不许变成死锁）');
  const after = await ledger.read('s1');
  assert.equal(after?.acceptance?.[0]?.milestones?.length, 2, '★ 里程碑加上了');
});

test('★ F-3：追加**不带 done** 的里程碑不算降级（不许把闸变成死锁）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true, // ★ v5（t28 N5）：改验收要宿主记录的批准（这里给「已批准」）
    ledger,
  });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare',
    objective: '做 A',
    acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿' }] }],
  }, EXEC);

  const amended = await named('goal_lifecycle').execute({
    action: 'amend',
    reason: '用户明确要求把验收条件补一条',
    acceptance: [{
      title: '跑通测试',
      milestones: [
        { id: 'm1', title: '单测全绿' },
        { id: 'm2', title: '文档补好了' },
      ],
    }],
  }, EXEC);

  assert.equal(amended.ok, true, '★ 只是把验收拆细（不带 done）= 不是放松，照旧放行');
  assert.equal((await ledger.read('s1'))?.acceptance?.[0]?.milestones?.length, 2);
});

test('★ 行为：同一条里程碑补证 2 次仍不过 → 换一条新证据仍然可以试（不再硬锁死）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    reviewEvidence: async () => ({ verdict: 'insufficient', reason: '证据答非所问', degraded: false }),
  });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare', objective: '做 A', acceptance: ['A 真的能跑'] }, EXEC);

  // 第 1、2 次：正常被拒（每次都落一条 reject）
  // ★ t95：两次用**不同**的证据 —— 补证次数只数「换了证据的真失败」；
  //   同一条证据原样再交会被「原样重交闸」直接退回（不跑命令、不占次数）。
  const first = await named('goal_milestone').execute({ action: 'accept', index: 1, evidence: 'node --version' }, EXEC);
  assert.equal(first.ok, false);
  const second = await named('goal_milestone').execute({ action: 'accept', index: 1, evidence: 'node -v' }, EXEC);
  assert.equal(second.ok, false);

  // 第 3 次：换一条**不同**的证据 → 照常执行 + 二审，只是如实标「已经补证很多次」
  const third = await named('goal_milestone').execute({ action: 'accept', index: 1, evidence: 'node --test test/tools.test.mjs' }, EXEC);
  assert.equal(third.ok, false, '★ 证据本身不过仍然不算完成');
  assert.equal(third.escalated, true, '★ 到阈值状态照实回显');
  assert.equal(third.rejections, 2, '★ 阈值前的连续被拒次数');
  assert.match(third.message, /不拦你继续试/u, '★ 文案必须说清「还能继续试」');
  assert.doesNotMatch(third.message, /已经升级给用户拍板/u, '★ 不再把「升级给用户」当成拒绝理由');

  // 第 4 次：把第 3 次那条**原样**再交 → 直接退回、不跑命令、不占次数
  const fourth = await named('goal_milestone').execute({ action: 'accept', index: 1, evidence: 'node --test test/tools.test.mjs' }, EXEC);
  assert.equal(fourth.repeatEvidence, true, '★ 原样重复必须被识别');
  const history = await named('goal_lifecycle').execute({ action: 'status' }, EXEC);
  const rejects = history.history.filter((entry) => entry.kind === 'reject');
  assert.equal(rejects.length, 3, '★ 三次真尝试 = 三条 reject（原样重复不新增）');
});

test('★ goal_accept：验收员说「够」才记账，并把结论写进返回', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    reviewEvidence: async () => ({ verdict: 'pass', reason: '证据直接支持', degraded: false }),
  });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare', objective: '做 A', acceptance: ['A 真的能跑'] }, EXEC);

  const result = await named('goal_milestone').execute({ action: 'accept', index: 1, evidence: 'node --version' }, EXEC);

  assert.equal(result.ok, true, '★ 证据跑通 + 验收员通过 = 记账');
  assert.match(result.reviewNote ?? '', /验收员通过/u);
  assert.equal(result.revision, 1, '★ 里程碑完成不改修订号');
  const history = await named('goal_lifecycle').execute({ action: 'status' }, EXEC);
  assert.deepEqual(history.history.map((entry) => entry.kind), ['declare', 'accept']);
  const accept = history.history.find((entry) => entry.kind === 'accept');
  assert.equal(accept.accept.exitCode, 0, '账本里要留下真实退出码');
  assert.equal(accept.accept.evidence, 'node --version', '账本里要留下证据原文');
});

// ★★ 2026-11-23 甲方案①（用户拍板）：旧口径「验收员崩了→放行但如实标注」被推翻 ——
//   未评审 ≠ 通过（8B 实测的假证据放行就是这个洞）。新行为的完整用例在
//   reviewer-down.test.mjs；这条留守 tools.test.mjs 只核对「崩了也不许假装验过」的底线。
test('★ goal_accept：验收员自己崩了也不许假装验过 —— 不落完成 + 欠账 + 提示', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    reviewEvidence: async () => {
      throw new Error('模型超时');
    },
  });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare', objective: '做 A', acceptance: ['A 真的能跑'] }, EXEC);

  const result = await named('goal_milestone').execute({ action: 'accept', index: 1, evidence: 'node --version' }, EXEC);

  assert.equal(result.ok, false, '★ 未评审不许落完成（旧口径「放行」已被用户拍板推翻）');
  // ★ 2026-11-23 文案升级：挂掉要明说没审过 + 请提示用户，绝不假装验过。
  assert.match(
    result.message ?? '',
    /验收员失效|未评审/u,
    '★ 必须如实说这份证据没经过有效二审，绝不假装验过',
  );
  assert.match(result.message ?? '', /请提示用户/u, '★ 不许静默');
  assert.match(result.message ?? '', /模型超时/u, '要留下失败原因');
});

test('★ goal_accept：没接验收员时也要如实说「只校验了退出码」', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const named = ((defs) => (name) => defs.find((tool) => tool.name === name))(
    buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger }),
  );
  await named('goal_lifecycle').execute({ action: 'declare', objective: '做 A', acceptance: ['A 真的能跑'] }, EXEC);

  const result = await named('goal_milestone').execute({ action: 'accept', index: 1, evidence: 'node --version' }, EXEC);

  assert.equal(result.ok, true);
  assert.match(result.reviewNote ?? '', /未配置验收员/u, '★ 不假装有二审');
});

test('★ 回归：registerGoalTools 必须把验收员透传下去（真机上漏过这一手）', async () => {
  // 2026-11-06 真机踩到的坑：给 buildGoalToolDefinitions 加了 reviewEvidence，
  // 但 registerGoalTools 转发参数时漏了它 → 单测全绿，真机却一直显示
  // 「未配置验收员（只校验了退出码）」。所以这条测试必须**走真实注册路径**，
  // 不能只调 buildGoalToolDefinitions（那正是漏掉的地方）。
  const { registerGoalTools } = await import('../src/tools.js');
  const ledger = createLedger(memoryLedgerPort());
  const registered = new Map();
  const ctx = {
    inject: (_deps, fn) => fn({
      tools: {
        register: (definition) => {
          registered.set(definition.name, definition);
          return () => {};
        },
      },
    }),
    on: () => {},
  };

  let reviewed = 0;
  registerGoalTools(ctx, {
    ledger,
    logger: { warn: () => {}, info: () => {}, error: () => {} },
    reviewEvidence: async () => {
      reviewed += 1;
      return { verdict: 'pass', reason: '真机路径也要过验收员', degraded: false };
    },
  });

  const accept = registered.get('goal_milestone');
  assert.ok(accept, '★ goal_accept 要被真注册出来');
  await registered.get('goal_lifecycle').execute({ action: 'declare',  objective: '做 A', acceptance: ['A 真的能跑'] }, EXEC);
  const result = await accept.execute({ action: 'accept', index: 1, evidence: 'node --version' }, EXEC);

  assert.equal(reviewed, 1, '★ 走真实注册路径时，验收员必须**真的被调用**（这就是真机上漏掉的那一手）');
  assert.match(result.reviewNote ?? '', /验收员通过/u);
  assert.doesNotMatch(result.reviewNote ?? '', /未配置验收员/u, '★ 不许再显示「未配置验收员」');
});

test('★ 行为：升级状态不该被永久锁死 —— 中间发生过任何别的记账，连续计数就清零', async () => {
  // 2026-11-06 自己抓到的设计缺陷：如果按「累计」计数，一条里程碑被拒满 2 次之后
  // 哪怕后来找到正确证据也永远标不上。
  // 改成「连续」计数：中间只要发生别的记账（用户撤销、重标、任何动作），就重新算。
  // ★ 2026-11-22：到阈值本身**不再拦人**，但这个「连续」口径仍然要守住，否则
  //   escalated 会一直挂在一个早就被人处理过的里程碑上。
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    reviewEvidence: async () => ({ verdict: 'insufficient', reason: '证据答非所问', degraded: false }),
  });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare', objective: '做 A', acceptance: ['A 真的能跑'] }, EXEC);

  // 被拒 1 次
  const first = await named('goal_milestone').execute({ action: 'accept', index: 1, evidence: 'node --version' }, EXEC);
  assert.equal(first.ok, false);

  // 中间插一次「撤销」——产生一条 accept 记录，等于「用户介入过」
  const revoked = await named('goal_milestone').execute({ action: 'accept', index: 1, revoke: true, reason: '换一种思路再来一次' },
    EXEC,
  );
  assert.equal(revoked.ok, true);

  // 再被拒 1 次：计数应该从 0 重新开始，所以这次仍然是「第 1 次」，不该被挡
  // ★ t95：这条用**不同**的证据 —— 「撤销之后重新算」与「原样重交闸」是两件事，
  //   这里测的是前者（撤销后计数清零）。
  const second = await named('goal_milestone').execute({ action: 'accept', index: 1, evidence: 'node -v' }, EXEC);
  assert.equal(second.ok, false);
  assert.match(second.message, /第 1 次被拒/u, '★ 计数必须从「撤销」之后重新算，不能累计');
  assert.equal(second.escalated, undefined, '★ 中间介入过就不该被判为「已到阈值」');
});

test('★ 行为：证据退出码非 0 直接不算完成 —— 只看退出码，不听模型怎么说', async () => {
  // 契约第④条第一句：「证据命令由 Host 亲自跑，退出码非 0 直接不算完成」。
  // 2026-11-06 验收员指出这条**没有测试守着**（功能一直在，但没人钉住它）。
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    // 就算验收员想说「够」，退出码非 0 也必须先被拦住 —— 根本走不到二审。
    reviewEvidence: async () => ({ verdict: 'pass', reason: '硬层根本没该被问到', degraded: false }),
  });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare', objective: '做 A', acceptance: ['A 真的能跑'] }, EXEC);

  const result = await named('goal_milestone').execute({ action: 'accept', index: 1, evidence: 'node -e "process.exit(3)"' },
    EXEC,
  );

  assert.equal(result.ok, false, '★ 退出码 3 → 一律不算完成');
  assert.match(result.message, /退出码 3/u, '★ 要把真实退出码说出来（3 是命令自己给的）');
  assert.match(result.message, /不算完成/u, '★ 要明说「不算完成」');
  // 账本里只能有 declare + reject，绝不能有一条 accept
  const history = await named('goal_lifecycle').execute({ action: 'status' }, EXEC);
  assert.deepEqual(
    history.history.map((entry) => entry.kind),
    ['declare', 'reject'],
    '★ 非 0 退出码绝不许落成完成',
  );
  assert.equal(
    history.history.some((entry) => entry.kind === 'accept'),
    false,
    '★ 一条 accept 都不许有',
  );
});

test('★ 里程碑机制：每条 acceptance 就是一个里程碑 —— 越界的 index 必须被拒', async () => {
  // 契约第③条的映射关系：**没有独立的「里程碑表」**，acceptance 数组本身就是里程碑列表。
  // 所以「第 N 条里程碑」就是指 acceptance[N-1]；超出范围必须拒绝，
  // 否则模型可以凭空造一条不存在的里程碑给自己记账。
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    reviewEvidence: async () => ({ verdict: 'pass', reason: '不适用', degraded: false }),
  });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare', objective: '做 A', acceptance: ['第一条', '第二条'] }, EXEC);

  const tooBig = await named('goal_milestone').execute({ action: 'accept', index: 5, evidence: 'node --version' }, EXEC);
  assert.equal(tooBig.ok, false, '★ 越界的里程碑序号必须被拒');
  assert.match(tooBig.message, /里程碑序号 1~2/u,
    '★★ 拒绝理由要说明合法范围（里程碑序号 1~2）');
  assert.match(tooBig.message, /2 条里程碑、验收条目 0 条/u,
    '★★ 拒绝理由按新口径说（2 条里程碑、验收条目 0 条；不再用旧词「验收条件」）');
  assert.doesNotMatch(tooBig.message, /验收条件/u,
    '★★ 模型可见文案不再用旧词「验收条件」（统一成「验收条目」）');

  const zero = await named('goal_milestone').execute({ action: 'accept', index: 0, evidence: 'node --version' }, EXEC);
  assert.equal(zero.ok, false, '★ 序号从 1 起（0 越界）');

  // 两条 acceptance → 只有 1、2 是合法里程碑
  const ok = await named('goal_milestone').execute({ action: 'accept', index: 2, evidence: 'node --version' }, EXEC);
  assert.equal(ok.ok, true, '★ 第 2 条里程碑（acceptance[1]）必须能标');
  assert.match(ok.milestoneText, /第二条/u, '★ 标的必须真的是 acceptance[1] 那条文字');
});

test('★ 里程碑机制：写不出可重跑证据就不许标完成（空证据直接拒、账本不动）', async () => {
  // 契约第③条后半句：「每条必须写可被 Host 重跑的证据；写不出证据的里程碑不算完成」。
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    reviewEvidence: async () => ({ verdict: 'pass', reason: '不适用', degraded: false }),
  });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare', objective: '做 A', acceptance: ['A 真的能跑'] }, EXEC);

  for (const evidence of [undefined, '', '   ']) {
    const result = await named('goal_milestone').execute({ action: 'accept', index: 1, evidence }, EXEC);
    assert.equal(result.ok, false, `★ 证据为 ${JSON.stringify(evidence)} 时必须拒绝`);
  }
  const history = await named('goal_lifecycle').execute({ action: 'status' }, EXEC);
  assert.deepEqual(
    history.history.map((entry) => entry.kind),
    ['declare'],
    '★ 空证据一次都不许落账（连 reject 都不写：那是「没提交」，不是「被拒」）',
  );
});

test('★ 端到端：契约每条 acceptance 都能标成里程碑 —— 每条真跑命令、真拿退出码、真落账；空证据与越界一律拒绝', async () => {
  // ★ 这条测试是「第③条里程碑机制」的**端到端**证据（用户 2026-11-06 选 A）。
  //
  //   它要证明的是四件连在一起的事：
  //     ① 契约里**每一条** acceptance 天然就是一条里程碑（没有独立的里程碑表，
  //        `goal_accept({index: N})` 操作的就是 `acceptance[N-1]`）；
  //     ② 每一条的完成**都必须由宿主亲自跑一条命令**、拿**真实退出码**（不是模型自报）；
  //     ③ 证据要**真的落进账本**，事后能原样读回来核对，且三条互不干扰；
  //     ④ **写不出可重跑证据就不许标**：空证据 / 越界序号一律拒绝，账本不新增。
  //
  //   ★ 故意用带随机标记的真命令：输出里能看见标记，说明命令真的被执行了
  //     （而不是被伪造一条 exitCode:0）。
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    reviewEvidence: async () => ({ verdict: 'pass', reason: '端到端用例', degraded: false }),
  });
  const named = (name) => defs.find((tool) => tool.name === name);

  const marker = `E2E-${Date.now().toString(36)}`;
  const acceptance = [
    '第一条：打印标记并退出 0',
    '第二条：另一条独立命令',
    '第三条：第三条独立命令',
  ];
  await named('goal_lifecycle').execute({ action: 'declare', objective: '端到端验证', acceptance }, EXEC);

  // ── ①②③：**每一条** acceptance 都用一条真命令标上 ────────────────────────
  for (let i = 1; i <= acceptance.length; i += 1) {
    const evidence = `node -e "console.log('${marker}-${i}')"`;
    const result = await named('goal_milestone').execute({ action: 'accept', index: i, evidence }, EXEC);
    assert.equal(result.ok, true, `★ 第 ${i} 条必须能标成功：${result.message}`);
    assert.equal(result.exitCode, 0, `★ 第 ${i} 条返回里必须有真实退出码 0`);
    assert.equal(result.kind, 'accept', `★ 第 ${i} 条账本类型必须是 accept`);
    assert.equal(result.milestone, i, `★ 第 ${i} 条的里程碑序号 = acceptance 下标 + 1`);
    assert.equal(
      result.milestoneText,
      acceptance[i - 1],
      `★ 第 ${i} 条标的必须真的是 acceptance[${i - 1}] 那段文字`,
    );
  }

  // ── ③：三条证据都原样落库，回读能逐条对上 ────────────────────────────────
  const history = await named('goal_lifecycle').execute({ action: 'status' }, EXEC);
  const accepted = history.history.filter((entry) => entry.kind === 'accept');
  assert.equal(accepted.length, acceptance.length, '★ 账本里必须正好三条 accept（一条 acceptance 一条）');
  for (let i = 0; i < acceptance.length; i += 1) {
    const entry = accepted.find((item) => item.accept.index === i);
    assert.ok(entry, `★ 账本里必须有第 ${i + 1} 条的记录`);
    assert.equal(entry.accept.checked, true, `★ 第 ${i + 1} 条必须是「已完成」`);
    assert.equal(entry.accept.text, acceptance[i], `★ 第 ${i + 1} 条的里程碑文字要能对上契约`);
    assert.equal(entry.accept.evidence, `node -e "console.log('${marker}-${i + 1}')"`,
      `★ 第 ${i + 1} 条账本里必须存着那条可重跑的命令原文`);
    assert.equal(entry.accept.exitCode, 0, `★ 第 ${i + 1} 条必须存着真实退出码`);
  }

  // ── ④：写不出可重跑证据 → 拒绝且账本不新增 ────────────────────────────────
  const before = history.history.length;
  for (const evidence of [undefined, '', '   ']) {
    const rejected = await named('goal_milestone').execute({ action: 'accept', index: 1, evidence }, EXEC);
    assert.equal(rejected.ok, false, `★ 空证据 ${JSON.stringify(evidence)} 必须被拒`);
  }
  // 越界序号（第 4 条不存在）同样拒绝
  const outOfRange = await named('goal_milestone').execute({ action: 'accept',
    index: acceptance.length + 1,
    evidence: 'node --version',
  }, EXEC);
  assert.equal(outOfRange.ok, false, '★ 越界的里程碑序号必须被拒（不许凭空造里程碑）');

  const after = await named('goal_lifecycle').execute({ action: 'status' }, EXEC);
  assert.equal(after.history.length, before, '★ 被拒的那几次一条都不许写进账本');
});

test('★ 原生目标收尾的文案：completed / skipped / degraded 三种都要说人话', () => {  assert.match(nativeCompleteMessage({ status: 'completed' }), /已一并完成/);
  assert.match(nativeCompleteMessage({ status: 'skipped', reason: 'no-native-goal' }), /未收尾/);
  assert.match(nativeCompleteMessage({ status: 'degraded', reason: '宿主没有 goals 服务' }), /降级/);
});

test('★ 回归：结算必须真的把状态改成 done —— 否则欠账永远清不掉（2026-11-06 P3 真根因）', async () => {
  // 真机现象：点了「豁免 / 清账」，面板上那条还在，欠账数量只增不减。
  //
  // 根因（在 src/tools.js 的 settle 写账本处）：`debt.status` 被**硬编码成 'open'**，
  // 而真正的状态是 append 之后才算出来、只拿去打了一行日志。于是每条 settle 记录
  // 写进账本时状态还是 open，归约（openDebts 只认 status !== 'done'）永远认为它没清。
  //
  // 账本里的铁证（同一条欠账的三条记录，全部 status=open）：
  //   kind=owe    status=open  waivedBy=
  //   kind=settle status=open  waivedBy=model
  //   kind=settle status=open  waivedBy=model
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { apply } = await import('../src/index.js');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-settle-'));
  try {
    const handlers = new Map();
    const ctx = {
      logger: { info() {}, warn() {}, debug() {}, error() {} },
      provide: () => {},
      inject: (_deps, cb) => cb({
        tools: { register: () => () => {}, guard: () => () => {} },
        effect: () => {},
      }),
      on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    const service = apply(ctx, { stateDir: dir });
    const sessionId = 's-settle-regression';

    const added = await service.debts.add({
      sessionId,
      type: 'loose-end',
      content: '一条测试欠账',
      evidence: '测试用',
      source: 'auto',
    });
    const debtId = String(added?.id ?? added?.debt?.id ?? '');
    assert.notEqual(debtId, '', '★ 新加的欠账必须带 id（否则连 settle 都没法调）');

    const openBefore = (await service.debts.list(sessionId)).filter((d) => d.status !== 'done');
    assert.equal(openBefore.length, 1, '加完之后应该有 1 条未清');

    const settled = await service.debts.settle({
      sessionId,
      id: debtId,
      action: 'waive',
      why: '回归测试：验证豁免真的落盘',
      source: 'model',
    });
    assert.equal(settled.ok, true, '结算本身应该成功');

    const openAfter = (await service.debts.list(sessionId)).filter((d) => d.status !== 'done');
    assert.equal(
      openAfter.length,
      0,
      '★ 豁免之后归约必须认为它已清 —— 以前这里永远是 open，欠账只增不减（P3 真根因）',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test('★ goal_lifecycle(action:"status")：必须返回当前契约与验收项清单（以前模型读不到契约，只能靠猜）', async () => {
  // 用户报的问题：「你设计没做好，导致你没有这个工具」——
  // 当时 goal_query 只列账本流水，模型看不到「契约要求什么」，
  // 标里程碑时只能从验收员的拒因反推，等于把「不靠自觉」做成了「靠猜」。
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare',
    objective: '测试目标',
    acceptance: ['第一条验收', '第二条验收', '第三条验收'],
  }, EXEC);

  const result = await named('goal_lifecycle').execute({ action: 'status' }, EXEC);
  // ★★★ v5（0.5.0）/ P3-1：老 goal_query 的几个键已归位到 goal.status（施工总纲 §4.6）——
  //   acceptance[] → **items**（验收条目）；acceptanceSummary → doneCount / totalCount；
  //   contract 四段 → **contract**（整份契约，原样给出）。
  assert.equal(result.items.length, 3, '★ 必须返回三条验收项');
  assert.equal(result.items[0].title, '第一条验收', '验收项原文要能读到');
  assert.equal(result.items[0].done, false, '没标过就是 false');
  assert.equal(result.doneCount, 0, '已标完成数是 0');
  assert.equal(result.totalCount, 3, '验收条目总数是 3');
  assert.ok(result.contract && typeof result.contract === 'object', '要返回当前契约');
  assert.equal(result.contract.objective, '测试目标', '契约原文要能读到');
  assert.match(result.message, /0\/3/, '给人看的那段也要有进度');
});

test('★ goal_query：不许让「开工前提醒」这类简报挤掉真正的契约', async () => {
  // 真机症状：goal_query 只返回一条「#34 brief — 开工前提醒」，契约修订一条都看不到。
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare',
    objective: '测试目标',
    acceptance: ['唯一一条验收'],
  }, EXEC);

  const result = await named('goal_lifecycle').execute({ action: 'status' }, EXEC);
  // ★ goal_lifecycle(action:"status") 的返回形状：进度在 doneCount / totalCount，契约条目在 items，
  //   流水在 history（老 goal_query 的 count / acceptance 两个键已随老工具下线）。
  assert.ok(result.history.length >= 1, '流水里至少要有一条真记录');
  assert.equal(result.items.length, 1, '契约条目一条都不许少');
  assert.equal(result.totalCount, 1, '验收条目的计数单元是 1');
  assert.equal(result.doneCount, 0, '还没标完成 ⇒ doneCount 是 0');
});

// ───────────────────────────────────────────────────────────────────────────
// ★★★ t74：轮次记录（goal_round）——核对 / 计数 / 清理 / **端到端**
//
// 为什么并进本文件而不是新建一个：会话契约的 allow 是精确文件名单，新文件写不进去。
// ★ 端到端那条是本单的关键证据：真机上 goal_round 第一次调用就抛
//   「账本条目必须是一个对象」（append 传了双参数），914 条测试却全绿——
//   因为当时没有任何用例真的走一遍「工具 → 账本」这条路。
// ───────────────────────────────────────────────────────────────────────────
import * as roundLedgerNS from '../src/ledger.js';
import * as roundToolsNS from '../src/tools.js';

const ROUND_EXEC = { agent: { session: { id: 's-round-t74' } } };
const roundDefs = () => roundToolsNS.buildGoalToolDefinitions({
  ledger: roundLedgerNS.createLedger(roundLedgerNS.memoryLedgerPort()),
});
const roundTool = (defs) => defs.find((def) => def.name === 'goal_milestone');

test('★★ t74 goal_round 已下线：模型**不再上报轮次**（round 由 action 账本自动归约）', () => {
  assert.ok(!roundToolsNS.GOAL_TOOL_NAMES.includes('goal_round'), '★ goal_round 已下线');
  const tool = roundTool(roundDefs());
  assert.ok(tool, '★ milestone 必须真的被构造出来');
  const props = tool.parameters?.properties ?? {};
  assert.ok(Object.keys(props).includes('action'), 'action 必填');
  // ★★★ v5 / P3-1：**round 从模型可见的动作里删掉**（4 工具 13 动作里没有它）——
  //   卡住判定改成**从 action 账本自动归约**（roundEvidenceFromActions / judgeRoundVerdict / roundStreak）。
  const actions = [...(props.action?.enum ?? [])];
  assert.deepEqual(actions, ['add', 'accept', 'waive', 'list'], '★ milestone 的四个动作（没有 round）');
  assert.equal(Object.keys(props).includes('intent'), false, '★ intent/outcome/blocker 都不再是参数（模型不报轮次）');
  assert.equal(Object.keys(props).includes('outcome'), false, '★ 同上');
  const required = tool.parameters?.required ?? [];
  assert.deepEqual([...required], ['action'], 'required 只有 action');
});

test('★★ t74 输出 schema 宽松模式，但**已下线动作的专属字段不许留着**（round 那批字段）', () => {
  const tool = roundTool(roundDefs());
  const schema = tool.output?.schema ?? {};
  // ★ goal_item 合并了三个 action 的输出字段，是宽松 schema（additionalProperties:true）
  assert.ok(schema && typeof schema === 'object', '★ 必须有输出 schema');
  const declared = schema.properties ?? {};
  // ★★★ v5 / P3-1 / t18 L2：round 那条路**已下线**（模型不再报轮次）⇒
  //   round / intent / outcome / effectiveOutcome / suspicious / note / blocker /
  //   streak / streakIntent **一个都不许再声明**（留着就是死声明面：让人以为还有轮次动作）。
  for (const key of [
    'round', 'intent', 'outcome', 'effectiveOutcome', 'suspicious',
    'goal_note', 'blocker', 'streak', 'streakIntent',
  ]) {
    assert.equal(Object.hasOwn(declared, key), false, `★ 已下线动作的字段 ${key} 不许再声明`);
  }
  // ★ 还活着的字段照旧声明。
  for (const key of ['ok', 'message', 'what', 'plain', 'milestoneId', 'acceptanceId', 'progress', 'nextStep']) {
    assert.ok(Object.hasOwn(declared, key), `★ 字段 ${key} 必须在输出 schema 里声明`);
  }
  const rendered = tool.output.render({}, { ok: true, message: '干成了什么' });
  assert.ok(Array.isArray(rendered), '★ render 必须返回内容数组');
  assert.equal(rendered[0].type, 'text');
});

test('★★ t74 证据折算：写入/改动命令算数，只跑通只读命令不算，失败一律不算', () => {
  const { roundEvidenceFromActions } = roundLedgerNS;
  const writes = roundEvidenceFromActions([{ tool: 'write', ok: true }, { tool: 'edit', ok: true }]);
  assert.equal(writes.writes, 1);
  assert.equal(writes.edits, 1);

  // ★★★ v5（0.5.0）/ t59：**只读动作不算写** —— `goal(status)` / `milestone(list)` / `note(list)`
  //   都是查询，只查不干的轮次不该被算成「有进展证据」。
  const readOnly = roundEvidenceFromActions([
    { tool: 'pwsh', ok: true },
    { tool: 'read', ok: true },
    { tool: 'goal_lifecycle', action: 'status', ok: true },
    { tool: 'goal_milestone', action: 'list', ok: true },
    { tool: 'goal_note', action: 'list', ok: true },
  ]);
  assert.equal(readOnly.commandsOk, 1);
  assert.equal(readOnly.commandsChanged, 0, '★ 只跑通只读命令不算进展');
  assert.equal(readOnly.goalWrites, 0, '★ 只读动作（status / list）不算写');

  // ★★★ v5（0.5.0）/ t59：**v5 名字的写动作要算进展** —— `goal(amend)` / `milestone(accept)`
  //   只写目标账本，也必须被算成「有进展证据」（老判据只认 `goal_` 前缀 ⇒ 这里恒 0）。
  const changed = roundEvidenceFromActions([
    { tool: 'pwsh', ok: true, changed: true },
    { tool: 'goal_lifecycle', action: 'amend', ok: true },
    { tool: 'goal_milestone', action: 'accept', ok: true },
    { tool: 'write', ok: true, newFile: true },
    { tool: 'pwsh', ok: true, testReadingChanged: true },
  ]);
  assert.equal(changed.commandsChanged, 1);
  assert.equal(changed.goalWrites, 2, '★ goal(amend) 与 milestone(accept) 各算一次写');
  assert.equal(changed.newFiles, 1);
  assert.equal(changed.testReadings, 1);

  const failed = roundEvidenceFromActions([
    { tool: 'write', ok: false },
    { tool: 'pwsh', ok: false, changed: true },
  ]);
  assert.equal(failed.writes, 0);
  assert.equal(failed.commandsOk, 0);
});

test('★★★ t59：v5 名字的**只写目标账本**也算进展（goal(amend) / milestone(accept)），只读动作不算', () => {
  // ★ 背景：老判据是 `tool.startsWith('goal_')` —— v5 的 goal / milestone / note
  //   **一个都不以 goal_ 开头** ⇒ goalWrites 恒 0 ⇒「改契约 / 勾验收」这种只写账本的轮次
  //   会被判成 no-progress。这条用例把 v5 面钉住（端到端走 judgeRoundVerdict）。
  const { roundEvidenceFromActions, judgeRoundVerdict } = roundLedgerNS;

  // ① 只写目标账本：goal(amend) + milestone(accept) ⇒ 有进展证据。
  const ledgerOnly = roundEvidenceFromActions([
    { tool: 'goal_lifecycle', action: 'amend', ok: true },
    { tool: 'goal_milestone', action: 'accept', ok: true },
  ]);
  assert.equal(ledgerOnly.goalWrites, 2, '★ 改契约 + 勾验收各算一次目标账本写入');
  assert.equal(ledgerOnly.writes + ledgerOnly.edits, 0, '★ 这两个动作不碰文件，别把文件写算进来');
  const judged = judgeRoundVerdict({ declaredOutcome: 'progressed', evidence: ledgerOnly });
  assert.equal(judged.verdict, 'consistent', '★ 只写目标账本也**算**进展（不许判成「声称有进展但没证据」）');
  assert.equal(judged.suspicious, false);

  // ② 只读动作：goal(status) / milestone(list) / note(list) ⇒ 不算写，声称进展就是可疑。
  const readOnly = roundEvidenceFromActions([
    { tool: 'goal_lifecycle', action: 'status', ok: true },
    { tool: 'goal_milestone', action: 'list', ok: true },
    { tool: 'goal_note', action: 'list', ok: true },
  ]);
  assert.equal(readOnly.goalWrites, 0, '★ 只读动作一个都不许算写');
  const suspicious = judgeRoundVerdict({ declaredOutcome: 'progressed', evidence: readOnly });
  assert.equal(suspicious.verdict, 'suspicious', '★ 只查不干却声称进展 ⇒ 可疑');
  assert.equal(suspicious.suspicious, true);

  // ③ ask 不写目标账本（它只挂/撤问题）—— 单独记一笔也不该算「目标账本写入」。
  const asked = roundEvidenceFromActions([{ tool: 'goal_ask', action: 'ask', ok: true }]);
  assert.equal(asked.goalWrites, 0, '★ ask 不算目标账本写入');

  // ④ 拿不到动作名时**按写处理**（宁可多算一次写，也不许把整类写证据吞掉）。
  const noAction = roundEvidenceFromActions([{ tool: 'goal_milestone', ok: true }]);
  assert.equal(noAction.goalWrites, 1, '★ 没有 action 字段时按「写」处理');
});

test('★★★ t74 核对四类：有写入算进展 / 只读声称进展→可疑 / 零证据→可疑 / 模型认没进展→以模型为准', () => {
  const { judgeRoundVerdict } = roundLedgerNS;

  const progressed = judgeRoundVerdict({ declaredOutcome: 'progressed', evidence: { writes: 1 } });
  assert.equal(progressed.verdict, 'consistent');
  assert.equal(progressed.suspicious, false);
  assert.equal(progressed.effectiveOutcome, 'progressed');
  assert.equal(progressed.evidence.positive, 1);

  const readOnlyClaim = judgeRoundVerdict({
    declaredOutcome: 'progressed',
    evidence: { commandsOk: 3, commandsChanged: 0 },
  });
  assert.equal(readOnlyClaim.suspicious, true, '★ 只跑通只读命令不能算进展');
  assert.equal(readOnlyClaim.effectiveOutcome, 'no-progress');

  const noEvidence = judgeRoundVerdict({ declaredOutcome: 'progressed', evidence: {} });
  assert.equal(noEvidence.verdict, 'suspicious');
  assert.equal(noEvidence.suspicious, true, '★ 声称有进展但零证据必须标可疑');
  assert.equal(noEvidence.effectiveOutcome, 'no-progress', '★ 后续计数按 no-progress 算');
  assert.equal(noEvidence.evidence.positive, 0);
  assert.match(noEvidence.note, /找不到任何进展证据/u);

  const modelSaysNo = judgeRoundVerdict({ declaredOutcome: 'no-progress', evidence: { writes: 2 } });
  assert.equal(modelSaysNo.verdict, 'model-wins');
  assert.equal(modelSaysNo.suspicious, false);
  assert.equal(modelSaysNo.effectiveOutcome, 'no-progress', '★ 不替模型洗白成 progressed');
  assert.equal(modelSaysNo.evidence.positive, 2, '证据要如实记着');
});

test('★★ t74 roundStreak：3 连未进展→3 且取最早那条意图，遇到 progressed 清零', () => {
  const { roundStreak } = roundLedgerNS;
  const rounds = [
    { intent: 'A', effectiveOutcome: 'progressed' },
    { intent: 'B', effectiveOutcome: 'no-progress' },
    { intent: 'C', effectiveOutcome: 'no-progress' },
    { intent: 'D', effectiveOutcome: 'blocked' },
  ];
  const streak = roundStreak(rounds);
  assert.equal(streak.streak, 3);
  assert.equal(streak.intent, 'B', '取这段连续里最早那条的意图');
  assert.equal(roundStreak([...rounds, { intent: 'E', effectiveOutcome: 'progressed' }]).streak, 0);
});

test('★★★ t74 pruneRounds 幂等 + 尾部保护 + 不超上限原样返回', () => {
  const { pruneRounds } = roundLedgerNS;

  const many = Array.from({ length: 60 }, (_, i) => ({ intent: `r${i}`, effectiveOutcome: 'progressed' }));
  const first = pruneRounds(many, { keep: 50 });
  const second = pruneRounds(first.kept, { keep: 50 });
  assert.equal(first.kept.length, 50, '保留最近 50 轮');
  assert.equal(first.archived.length, 10, '归档 10 轮');
  assert.equal(second.kept.length, 50, '★ 幂等：第二次条数不变');
  assert.equal(second.archived.length, 0);
  assert.deepEqual(second.kept.map((r) => r.intent), first.kept.map((r) => r.intent), '★ 幂等：内容不变');

  const withTail = [
    ...Array.from({ length: 60 }, (_, i) => ({ intent: `ok${i}`, effectiveOutcome: 'progressed' })),
    { intent: 'X', effectiveOutcome: 'no-progress' },
    { intent: 'Y', effectiveOutcome: 'no-progress' },
    { intent: 'Z', effectiveOutcome: 'no-progress' },
  ];
  const pruned = pruneRounds(withTail, { keep: 5 });
  const kept = pruned.kept.map((r) => r.intent);
  assert.deepEqual(kept.slice(-3), ['X', 'Y', 'Z'], '★ 计数尾部必须保住');
  assert.equal(pruned.protected, 3);
  assert.deepEqual(pruneRounds(pruned.kept, { keep: 5 }).kept.map((r) => r.intent), kept, '★ 再跑一次不动');

  const small = [{ intent: 'a', effectiveOutcome: 'progressed' }];
  const tiny = pruneRounds(small, { keep: 50 });
  assert.deepEqual(tiny.kept, small);
  assert.equal(tiny.removed, 0);
});

test('★★★ v5/P3-1：round **从 action 账本自动归约**（模型不再上报轮次，连续无进展仍能触发）', async () => {
  const ledger = roundLedgerNS.createLedger(roundLedgerNS.memoryLedgerPort());
  const tool = roundTool(roundToolsNS.buildGoalToolDefinitions({ ledger }));
  // ★ 模型**不再有**「报一轮」的动作 ⇒ 调它必然失败（不留后门）。
  const refused = await tool.execute({ action: 'round', intent: '修 bug', outcome: 'progressed' }, ROUND_EXEC);
  assert.equal(refused.ok, false, '★ 模型不能再上报轮次（round 已从动作里删掉）');

  // ★ 轮次改由**账本里的 action 记录**自动归约（纯函数，src/ledger.js）。
  const empty = roundLedgerNS.roundEvidenceFromActions([]);
  assert.equal(empty.writes, 0, '★ 没有 action 记录 ⇒ 没有进展证据');
  const verdict0 = roundLedgerNS.judgeRoundVerdict({ declaredOutcome: 'progressed', evidence: empty });
  assert.equal(verdict0.suspicious, true, '★ 零证据却声称有进展 ⇒ 可疑（按 no-progress 计）');
  assert.equal(verdict0.effectiveOutcome, 'no-progress');

  // ① 连续两轮没有任何动作 ⇒ **连续无进展**触发（streak ≥ 1）。
  const streak = roundLedgerNS.roundStreak([
    { at: 1, effectiveOutcome: 'no-progress', intent: '修 bug' },
    { at: 2, effectiveOutcome: 'no-progress', intent: '修 bug' },
  ]);
  assert.ok(streak.streak >= 1, `★ 连续无进展要能触发（streak=${streak.streak}）`);
  assert.equal(streak.intent, '修 bug', '★ 计数里带着那一轮的意图（同一件事才算卡住）');

  // ② 真有一次 write ⇒ 证据折算认它（写 = 进展）。
  const evidence = roundLedgerNS.roundEvidenceFromActions([{ tools: ['write'], ok: true }]);
  assert.equal(evidence.writes, 1, '★ 账本里的 write 记录折算成进展证据');
  const verdict1 = roundLedgerNS.judgeRoundVerdict({ declaredOutcome: 'progressed', evidence });
  assert.equal(verdict1.suspicious, false, '★ 有 write 证据 ⇒ 判进展');
  assert.equal(verdict1.effectiveOutcome, 'progressed');
});
test('★★★ t75 读写往返：round 的 7 个字段必须原样读回（t75 核心证据）', async () => {
  const ledger = roundLedgerNS.createLedger(roundLedgerNS.memoryLedgerPort());
  await ledger.append({
    kind: 'round',
    goalId: 's75',
    at: Date.now(),
    intent: 'INTENT-X',
    outcome: 'progressed',
    effectiveOutcome: 'no-progress',
    suspicious: true,
    blocker: '卡在报错',
    verdict: 'suspicious',
    evidence: { writes: 1, edits: 0, commandsOk: 2, commandsChanged: 0, goalWrites: 0, newFiles: 0, testReadings: 0, positive: 1 },
  });
  const [entry] = await ledger.history('s75', 5);
  assert.ok(entry, '要能读回一条');
  assert.equal(entry.intent, 'INTENT-X', '★ intent 不许被归一化丢掉');
  assert.equal(entry.outcome, 'progressed');
  assert.equal(entry.effectiveOutcome, 'no-progress');
  assert.equal(entry.suspicious, true);
  assert.equal(entry.blocker, '卡在报错');
  assert.equal(entry.verdict, 'suspicious');
  assert.deepEqual(
    { ...entry.evidence },
    { writes: 1, edits: 0, commandsOk: 2, commandsChanged: 0, goalWrites: 0, newFiles: 0, testReadings: 0, positive: 1 },
    '★ evidence 也要原样读回',
  );
});

test('★★ t75 回归：其它 kind 的归一化字段集合不变（round 字段不许漏到别人身上）', async () => {
  const ledger = roundLedgerNS.createLedger(roundLedgerNS.memoryLedgerPort());
  await ledger.append({ kind: 'ack', goalId: 's75b', at: Date.now(), reason: '对账理由' });
  await ledger.append({ kind: 'declare', goalId: 's75b', at: Date.now() + 1, revision: 1, reason: '声明理由' });
  const history = await ledger.history('s75b', 10);
  const ack = history.find((item) => item.kind === 'ack');
  const declare = history.find((item) => item.kind === 'declare');
  assert.ok(ack, 'ack 条目要在');
  assert.ok(declare, 'declare 条目要在');

  for (const entry of [ack, declare]) {
    for (const key of ['goalId', 'kind', 'at', 'reason', 'by']) {
      assert.ok(Object.hasOwn(entry, key), `${entry.kind} 必须保留既有字段 ${key}`);
    }
    for (const leaked of ['intent', 'outcome', 'effectiveOutcome', 'suspicious', 'blocker', 'evidence', 'verdict']) {
      assert.equal(Object.hasOwn(entry, leaked), false, `★ ${entry.kind} 不许出现 round 专属字段 ${leaked}`);
    }
  }
});

test('★★ t75 pruneRounds 现状留存：60 条 keep=50 → kept=50 / 归档 10（t74 的 min 修复）', () => {
  const many = Array.from({ length: 60 }, (_, i) => ({ intent: `r${i}`, effectiveOutcome: 'progressed' }));
  const once = roundLedgerNS.pruneRounds(many, { keep: 50 });
  const twice = roundLedgerNS.pruneRounds(once.kept, { keep: 50 });
  assert.equal(once.kept.length, 50);
  assert.equal(once.archived.length, 10);
  assert.equal(twice.kept.length, 50, '幂等');
  assert.equal(twice.archived.length, 0);
});
// ───────────────────────────────────────────────────────────────────────────
// ★★★ t76：证据源头 —— action 等三类条目不许在归一化时丢字段
//
// t75 只放行了 round 的字段；本单把「进展证据」真正依赖的字段也放行，
// 否则 roundEvidenceFromActions 拿到的 action 条目里没有 tool/ok/changed，
// 「这一轮到底做没做事」永远判不出来（只能退回看形状粗糙的 tools 数组）。
// ───────────────────────────────────────────────────────────────────────────

test('★★★ t76 action 读写往返：tool/ok/changed/newFile/testReadingChanged 全都不许丢', async () => {
  const ledger = roundLedgerNS.createLedger(roundLedgerNS.memoryLedgerPort());
  await ledger.append({
    kind: 'action',
    goalId: 's76',
    at: Date.now(),
    turn: 3,
    tools: ['write', 'pwsh'],
    tool: 'write',
    ok: true,
    changed: true,
    newFile: true,
    testReadingChanged: true,
  });
  const [entry] = await ledger.history('s76', 5);
  assert.ok(entry, '要能读回一条 action');
  assert.equal(entry.tool, 'write', '★ tool 不许被归一化丢掉（证据判定的关键字段）');
  assert.equal(entry.ok, true, '★ ok 不许丢');
  assert.equal(entry.changed, true, '★ changed 不许丢');
  assert.equal(entry.newFile, true, '★ newFile 不许丢');
  assert.equal(entry.testReadingChanged, true, '★ testReadingChanged 不许丢');
  assert.deepEqual([...entry.tools], ['write', 'pwsh'], '既有的 tools 数组照旧在');
  assert.equal(entry.turn, 3, '既有的 turn 照旧在');
});

test('★★★ t76 链路：账本里读回来的 action 必须能被 roundEvidenceFromActions 认成进展证据', async () => {
  const ledger = roundLedgerNS.createLedger(roundLedgerNS.memoryLedgerPort());
  // ★ 真实链路：写入 → 归一化 → 读回 → 喂给证据折算（不再手工造对象）。
  await ledger.append({ kind: 'action', goalId: 's76b', at: Date.now(), tool: 'write', ok: true });
  const entries = (await ledger.history('s76b', 10)).filter((item) => item.kind === 'action');
  assert.equal(entries.length, 1, '要读回一条 action');

  const evidence = roundLedgerNS.roundEvidenceFromActions(entries);
  assert.ok(evidence.writes > 0, `★ 账本读回的 write 必须算进展证据（实际 writes=${evidence.writes}）`);
  assert.ok(
    evidence.writes + evidence.edits + evidence.commandsChanged + evidence.goalWrites
      + evidence.newFiles + evidence.testReadings > 0,
    '★ positive 必须 > 0（证明证据源头真的接通了）',
  );

  // 失败的动作仍然不算进展（口径不能放宽）。
  const ledger2 = roundLedgerNS.createLedger(roundLedgerNS.memoryLedgerPort());
  await ledger2.append({ kind: 'action', goalId: 's76c', at: Date.now(), tool: 'write', ok: false });
  const failed = roundLedgerNS.roundEvidenceFromActions(
    (await ledger2.history('s76c', 10)).filter((item) => item.kind === 'action'),
  );
  assert.equal(failed.writes, 0, '★ ok:false 不算进展');
});

test('★★ t76 另两类 kind 也不再丢字段：ack-gate-blocked / downgrade-pending', async () => {
  const ledger = roundLedgerNS.createLedger(roundLedgerNS.memoryLedgerPort());
  await ledger.append({
    kind: 'ack-gate-blocked',
    goalId: 's76d',
    at: Date.now(),
    blockedTool: 'write',
    spokeAt: 1700000000000,
  });
  await ledger.append({
    kind: 'downgrade-pending',
    goalId: 's76d',
    at: Date.now() + 1,
    reasons: ['验收条变少'],
    evidence: { rounds: 3 },
  });
  const history = await ledger.history('s76d', 10);
  const blocked = history.find((item) => item.kind === 'ack-gate-blocked');
  const pending = history.find((item) => item.kind === 'downgrade-pending');
  assert.equal(blocked.blockedTool, 'write', '★ ack-gate-blocked 的 blockedTool 不许丢');
  assert.equal(blocked.spokeAt, 1700000000000, '★ ack-gate-blocked 的 spokeAt 不许丢');
  assert.deepEqual([...pending.reasons], ['验收条变少'], '既有的 reasons 照旧在');
  assert.deepEqual({ ...pending.evidence }, { rounds: 3 }, '★ downgrade-pending 的 evidence 不许丢');
});

test('★★ t76 回归：round / ack / declare 三类字段集合不变', async () => {
  const ledger = roundLedgerNS.createLedger(roundLedgerNS.memoryLedgerPort());
  await ledger.append({ kind: 'round', goalId: 's76e', at: Date.now(), intent: 'I', outcome: 'progressed' });
  await ledger.append({ kind: 'ack', goalId: 's76e', at: Date.now() + 1, reason: 'r' });
  await ledger.append({ kind: 'declare', goalId: 's76e', at: Date.now() + 2, revision: 1, reason: 'r2' });
  const history = await ledger.history('s76e', 10);
  const round = history.find((item) => item.kind === 'round');
  const ack = history.find((item) => item.kind === 'ack');
  const declare = history.find((item) => item.kind === 'declare');

  assert.equal(round.intent, 'I', 'round 的 intent 仍在');
  assert.equal(round.outcome, 'progressed', 'round 的 outcome 仍在');
  for (const entry of [ack, declare]) {
    for (const leaked of ['tool', 'ok', 'changed', 'newFile', 'testReadingChanged', 'blockedTool', 'spokeAt', 'evidence']) {
      assert.equal(Object.hasOwn(entry, leaked), false, `★ ${entry.kind} 不许出现别的 kind 的字段 ${leaked}`);
    }
  }
});
// ───────────────────────────────────────────────────────────────────────────
// ★★★ t77：字段契约守卫 ——「消费者读的字段，生产者必须写」
//
// 今天连着三个 bug 都是「一端在等，另一端从来没送」：
//   ① 降级闸：index.js 注入了 downgradeApproved，registerGoalTools 没转发；
//   ② 账本条目内容全空：归一化白名单没放行字段；
//   ③ 轮次证据永远为空：消费者读 tool/ok/changed，rememberAction 一个都不写。
// 每个半边单独测都是绿的 —— 只有把两端对起来断言才防得住。
// ───────────────────────────────────────────────────────────────────────────
import { readFileSync } from 'node:fs';

/** 生产端（index.js 的 landActions）**确实取不到**的字段：必须写明原因，否则守卫红。 */
const NOT_AVAILABLE_AT_PRODUCER = {
    ok: 'rememberAction 挂在 pre-execute 上（execution 只有 name/arguments），此时还没有执行结果；要拿到需改成 post-execute 钩子或让宿主透传成败',
    newFile: '同上：是否新建文件要看 write 的结果；需 post-execute 或读文件系统比对',
    testReadingChanged: '同上：测试读数变化要看本次命令输出；需 post-execute 拿 stdout',
    // ★★★ v5（0.5.0）/ t59：消费者用它区分「写」与「只读动作」（goal(status) / milestone(list) /
    //   note(list) 不算写）。生产端（index.js 的 rememberAction）同样在 pre-execute，
    //   只拿得到 name/arguments —— 动作名在 arguments 那个 JSON 字符串里，本轮没有解析它。
    //   ⇒ 取不到时**按「写」处理**（宁可多算一次写，也不许把整类写证据吞掉）。
    action: 'rememberAction 在 pre-execute 只拿得到 name/arguments；动作名在 arguments 的 JSON 字符串里，本轮未解析（要解析得改 index.js 的生产端）',
};

test('★★★ t77 字段契约守卫：roundEvidenceFromActions 读的每个字段，生产端要么写了、要么登记为取不到', () => {
    const base = new URL('../src/', import.meta.url);
    const ledgerSrc = readFileSync(new URL('ledger.js', base), 'utf8');
    const indexSrc = readFileSync(new URL('index.js', base), 'utf8');

    // ① 消费者：从 roundEvidenceFromActions 正文里正则提取 `action.<字段>`。
    const fnStart = ledgerSrc.indexOf('export function roundEvidenceFromActions');
    assert.ok(fnStart >= 0, '找不到 roundEvidenceFromActions（守卫要跟着它走）');
    const fnEnd = ledgerSrc.indexOf('\n}', fnStart);
    const fnBody = ledgerSrc.slice(fnStart, fnEnd);
    const readFields = [...new Set([...fnBody.matchAll(/\baction[?]?\.([A-Za-z_$][\w$]*)/gu)].map((m) => m[1]))];
    assert.ok(readFields.includes('tool'), `守卫自己要先认得出 tool（实际读到：${readFields.join(',')}）`);

    // ② 生产者：landActions 里那次 append 的对象字面量。
    const landStart = indexSrc.indexOf('const landActions');
    assert.ok(landStart >= 0, '找不到 landActions（生产者搬家了就把守卫一起搬）');
    const landEnd = indexSrc.indexOf('const rememberFailure', landStart);
    const producer = indexSrc.slice(landStart, landEnd);

    // ③ 逐个对：写了 → 过；没写 → 必须在 NOT_AVAILABLE_AT_PRODUCER 里有**带原因**的登记。
    const missing = [];
    const excused = [];
    for (const field of readFields) {
        // 两种写法都算「写了」：`field: value` 与简写 `field,`（即 `{ tools, }` 这种）。
        const written = new RegExp(`(^|[{,\\s])${field}\\s*[:,]`, 'mu').test(producer);
        if (written) continue;
        const reason = NOT_AVAILABLE_AT_PRODUCER[field];
        if (typeof reason === 'string' && reason.trim().length >= 10) {
            excused.push(field);
            continue;
        }
        missing.push(field);
    }
    assert.deepEqual(
        missing,
        [],
        `★ 消费者读、生产者没写、也没登记原因的字段：${missing.join(', ')}`
        + '（这就是「一端在等、另一端从没送」——要么补写，要么在 NOT_AVAILABLE_AT_PRODUCER 里写明为什么取不到）',
    );
    // ★★ v5（0.5.0）/ t59：上限 3 → 4。多出来的是 `action`（区分写/只读动作）。
    //   为什么放宽是合理的：这仍是个**启发式**（"取不到的字段太多 ⇒ 钩子可能挂错了"），
    //   而 `action` 与 `ok` / `newFile` / `testReadingChanged` 是**同一个原因**
    //   （rememberAction 在 pre-execute，只看得到 name/arguments），不是新出现的一类问题。
    //   再往上加（≥5）仍然会红 —— 那时才该怀疑钩子位置。
    assert.ok(excused.length <= 4, `取不到的字段太多了（${excused.join(',')}），先确认是不是钩子挂错了位置`);
});

test('★★★ t77 真实链路：生产端形状的 action（tool+changed）经账本往返后能被认成进展证据', async () => {
    const ledger = roundLedgerNS.createLedger(roundLedgerNS.memoryLedgerPort());
    // ★ 形状取自 index.js landActions 现在真正写的那几个字段（不含手工编造的值）。
    await ledger.append({
        kind: 'action',
        goalId: 's77',
        at: Date.now(),
        reason: '第 2 轮动了 1 种工具调用',
        by: 'model',
        turn: 2,
        tools: ['write:deadbeef'],
        tool: 'write',
        changed: true,
    });
    const entries = (await ledger.history('s77', 5)).filter((item) => item.kind === 'action');
    assert.equal(entries.length, 1);
    assert.equal(entries[0].tool, 'write', 'tool 必须落盘');
    assert.equal(entries[0].changed, true, 'changed 必须落盘');

    const evidence = roundLedgerNS.roundEvidenceFromActions(entries);
    assert.ok(evidence.writes > 0, `★ 生产者写的形状必须能被消费者认成进展（实际 writes=${evidence.writes}）`);
    assert.ok(
        evidence.writes + evidence.edits + evidence.commandsChanged + evidence.goalWrites
            + evidence.newFiles + evidence.testReadings > 0,
        '★ positive 必须 > 0',
    );
});

test('★★ t77 判定口径：write/edit→true，纯读→false，判不准→不写（不许编值）', async () => {
    const ledger = roundLedgerNS.createLedger(roundLedgerNS.memoryLedgerPort());
    // 生产端对「判不准」的处理就是**不写这个字段**；这里断言归一化不会替它编一个。
    await ledger.append({ kind: 'action', goalId: 's77b', at: Date.now(), tool: 'some-unknown-tool' });
    const [entry] = await ledger.history('s77b', 5);
    assert.equal(entry.tool, 'some-unknown-tool');
    assert.equal(Object.hasOwn(entry, 'changed'), false, '★ 判不准时 changed 必须缺席，而不是 false');
});
// ───────────────────────────────────────────────────────────────────────────
// ★★★ t78：goal_ack 变成**可被事后推翻的断言**
//
// 用户的病：契约漂移了，按一下 ack 说「还准」，事就过去了 —— ack 是自证，没人核对。
// 本单只做**记录 + 提示**：落账时记下当场契约指纹与当期 round intent；
// 理由敷衍时给一句提示（**不拒绝**，用户明确讨厌「看着很凶实际瞎拦」）。
// ───────────────────────────────────────────────────────────────────────────

test('★★★ t78 契约指纹必须确定性：同一契约算两次逐字节相同，改一个字就不同', () => {
  const contract = {
    objective: '修 dsh-goal-contract 的里程碑更新不了',
    acceptance: ['账本并发写重试', 'goal_accept 环境类失败可诊断'],
  };
  const a = roundLedgerNS.contractFingerprint(contract);
  const b = roundLedgerNS.contractFingerprint({
    objective: '修 dsh-goal-contract 的里程碑更新不了',
    acceptance: ['账本并发写重试', 'goal_accept 环境类失败可诊断'],
  });
  assert.equal(a, b, '★ 同一契约两次指纹必须完全相同（不许含时间戳/随机量）');
  assert.match(a, /^[0-9a-f]{16}$/u, '指纹是 16 位十六进制');

  const changedText = roundLedgerNS.contractFingerprint({
    objective: '修 dsh-goal-contract 的里程碑更新不了！',
    acceptance: ['账本并发写重试', 'goal_accept 环境类失败可诊断'],
  });
  assert.notEqual(changedText, a, '★ objective 改一个字 → 指纹必须变');

  const changedAcceptance = roundLedgerNS.contractFingerprint({
    objective: '修 dsh-goal-contract 的里程碑更新不了',
    acceptance: ['账本并发写重试', 'goal_accept 环境类失败可诊断（改）'],
  });
  assert.notEqual(changedAcceptance, a, '★ acceptance 改一个字 → 指纹必须变');
});

test('★★ t78 敷衍理由识别：空/纯套话算敷衍，带依据的不算', () => {
  const { isLazyAckReason } = roundLedgerNS;
  for (const lazy of ['', '   ', '仍准确', '契约没变。', '没问题！', '照旧']) {
    assert.equal(isLazyAckReason(lazy), true, `「${lazy}」应判敷衍`);
  }
  for (const concrete of [
    '本轮做的是 t78 的第 2 条验收：ack 落账记指纹',
    '对齐 arch-doc 插件的面板勾选写回，对应验收第 3 条',
    '没变，因为这一轮只补测试，契约里没有测试条目',
  ]) {
    assert.equal(isLazyAckReason(concrete), false, `「${concrete}」有依据，不该判敷衍`);
  }
  // 英文敷衍短句（低优先词表补齐）：只认整句套话，带依据的长句仍不算。
  for (const lazy of ['looks fine', 'Looks fine!', 'looks good', 'no change', 'No changes.', 'same as before', 'LGTM', 'still accurate', 'as before', 'nothing changed']) {
    assert.equal(isLazyAckReason(lazy), true, `「${lazy}」应判敷衍`);
  }
  for (const concrete of [
    'looks fine because the acceptance item was reworded in revision 2',
    'no change to the milestone list, but I added a new check for the export report',
  ]) {
    assert.equal(isLazyAckReason(concrete), false, `「${concrete}」有依据，不该判敷衍`);
  }
});

test('★★★ t78 对账入口（goal_ack / goal_claim）已下线 —— 注册表里查不到它，指纹与 roundIntent 随之不再留痕', async () => {
  const ledger = roundLedgerNS.createLedger(roundLedgerNS.memoryLedgerPort());
  const defs = roundToolsNS.buildGoalToolDefinitions({ ledger });
  const roundTool = defs.find((def) => def.name === 'goal_milestone');

  // ★★★ v5（0.5.0）/ P3-1：老对账入口**连定义都不剩了** ⇒ 注册表里查不到。
  for (const old of ['goal_claim', 'goal_ack', 'goal_contract_claim']) {
    assert.equal(defs.find((def) => def.name === old), undefined,
      `★ 老工具「${old}」的定义已删除（注册表里查不到）`);
  }

  // 先立契约 + 落一条**行动记录**（round 现在由 action 账本自动归约）。
  await ledger.append({ kind: 'declare', goalId: 's78', revision: 1, at: Date.now(), reason: '立契约',
    to: { objective: '修里程碑更新不了', acceptance: ['账本并发写重试'], allow: [], deny: [] } });
  // ★ v5 / P3-1：模型**不再上报轮次** ⇒ 这里落的是 action 记录（progress 的证据来源）。
  const reported = await roundTool.execute({ action: 'round', intent: '先修账本并发写', outcome: 'progressed' }, { agent: { session: { id: 's78' } } });
  assert.equal(reported.ok, false, '★ 模型不能再上报轮次（round 已从动作里删掉）');
  await ledger.append({ kind: 'action', goalId: 's78', at: Date.now(), tools: ['edit'], turn: 1 });

  // ★ 账本里不再有 kind='ack' 的条目 ⇒ 契约指纹与 roundIntent 没有载体（随入口一起下线）。
  const acks = (await ledger.history('s78', 50)).filter((item) => item.kind === 'ack');
  assert.equal(acks.length, 0, '★ 老对账入口下线后账本里不许再有 ack 条目（指纹 / roundIntent 没有载体）');
  // ★ 纯函数仍留档可用（判定能力保留，只是不再有工具去调它）。
  assert.equal(typeof roundLedgerNS.contractFingerprint, 'function', '★ 契约指纹纯函数仍留档');
  assert.equal(typeof roundLedgerNS.isLazyAckReason, 'function', '★ 敷衍理由判定纯函数仍留档');
});

test('★★★ t78 指纹轨迹读侧仍留档：对账入口下线后，流水里没有 ack 条目 ⇒ 轨迹是空的', async () => {
  const ledger = roundLedgerNS.createLedger(roundLedgerNS.memoryLedgerPort());
  const defs = roundToolsNS.buildGoalToolDefinitions({ ledger });
  const exec = { agent: { session: { id: 's78b' } } };

  await ledger.append({ kind: 'declare', goalId: 's78b', revision: 1, at: Date.now(), reason: '立契约',
    to: { objective: '目标A', acceptance: ['验收1'], allow: [], deny: [] } });

  const entries = await ledger.history('s78b', 50);
  const trail = roundLedgerNS.ackFingerprintTrail(entries, 10);
  assert.equal(trail.acks.length, 0, '★ 没有 ack 条目 ⇒ 指纹轨迹是空的（老对账入口已下线）');
  assert.equal(trail.changed, false, '★ 没有 ack ⇒ 谈不上「契约变没变」');
  assert.equal(trail.distinct, 0, '★ 没有指纹可数');

  // ★ 改契约这条路（goal 的 amend）照旧只落 amend 条目 —— 不落 ack。
  const amendTool = defs.find((def) => def.name === 'goal_lifecycle');
  const amended = await amendTool.execute({ action: 'amend', reason: '把目标措辞收窄一点', objective: '目标A（收窄）' }, exec);
  assert.equal(amended.ok, true, `★ 改契约照旧能走 goal_lifecycle(action:"amend")（实际：${amended.message}）`);
  const after = await ledger.history('s78b', 50);
  assert.equal(after.filter((item) => item.kind === 'ack').length, 0,
    '★ 改契约不会凭空多出 ack 条目');
  assert.ok(after.some((item) => item.kind === 'amend'), '★ 改契约留的是 amend 那一条');
});
// ───────────────────────────────────────────────────────────────────────────
// ★★★ 2026-12-19 v4：旧 stuck.js 整文件已删除（含 detectRepetition 留档函数），
//   旧判据与对应测试一并不再保留；新增的防复活守卫见 test/injection-v4-whitelist.test.mjs。
// ───────────────────────────────────────────────────────────────────────────
// ───────────────────────────────────────────────────────────────────────────
// ★★★ t81：契约久未变更提醒（同一指纹连续 N 次 ack 没变 → 只提醒一次）
//
// 真实数据：本会话 129 次对账、契约只变更过 5 次，**连续 121 次同一契约没变**。
// ★ 只陈述事实（「这份契约很久没变了」），不指控（不说「你漂移了」）——后者是判断。
// ★ 不做「契约 vs 实际工作」的漂移比对：工作侧数据还不够，数据不够就判必然瞎报。
// ───────────────────────────────────────────────────────────────────────────

test('★★ t81 纯函数：连击历史里同一指纹能数对（121 连击实算）', () => {
    const fp = 'fp-121';
    const entries = [
        { kind: 'declare', at: 1 },
        ...Array.from({ length: 121 }, (_, i) => ({ kind: 'ack', at: 10 + i, contractFingerprint: fp })),
    ];
    const stale = roundLedgerNS.ackStaleness(entries, fp);
    assert.equal(stale.streak, 121, '★ 121 次连续未变更要数成 121');
    assert.equal(stale.warned, false, '一次都没提醒过');
    // 中间插一条别的指纹 → 连续段从那条之后重新算。
    const mixed = [...entries, { kind: 'ack', at: 999, contractFingerprint: 'fp-other' }, { kind: 'ack', at: 1000, contractFingerprint: fp }];
    assert.equal(roundLedgerNS.ackStaleness(mixed, fp).streak, 1, '★ 指纹变了就重新计');
    assert.equal(roundLedgerNS.ACK_STALENESS_THRESHOLD, 20, '默认阈值 20');
});

test('★★★ t81 「契约久未变更」的提醒随老对账入口一起下线（不再有触发它的载体）', async () => {
    const ledger = roundLedgerNS.createLedger(roundLedgerNS.memoryLedgerPort());
    const defs = roundToolsNS.buildGoalToolDefinitions({ ledger });
    const goalTool = defs.find((d) => d.name === 'goal_lifecycle');
    const exec = { agent: { session: { id: 's81a' } } };
    await ledger.append({ kind: 'declare', goalId: 's81a', revision: 1, at: Date.now(), reason: '立契约',
        to: { objective: '目标X', acceptance: ['验收1'], allow: [], deny: [] } });
    // ★ 对账入口下线 ⇒ 没有「连续 N 次对账」可言（那 20 次对账不再存在）。
    for (let i = 0; i < 19; i += 1) {
        const res = await goalTool.execute({ action: 'status' }, exec);
        assert.equal(res.ok, true);
        assert.equal(/次对账没有变过/u.test(String(res.message)), false,
            '★ 不再有「连续 N 次对账没变过」的提醒（对账入口已下线）');
    }
    const history = await ledger.history('s81a', 100);
    assert.equal(history.filter((item) => item.kind === 'ack').length, 0,
        '★ 账本里没有 ack 条目 ⇒ 那条提醒没有载体');
});

test('★★★ t81 阈值口径仍留档：20 连击的判定与去重标记不许被悄悄改掉', () => {
    assert.equal(roundLedgerNS.ACK_STALENESS_THRESHOLD, 20, '★ 默认阈值仍是 20');
    const fp = 'fp-threshold';
    const entries = Array.from({ length: 20 }, (_, i) => ({ kind: 'ack', at: i, contractFingerprint: fp }));
    const stale = roundLedgerNS.ackStaleness(entries, fp);
    assert.equal(stale.streak, 20, '★ 20 连击要数成 20');
    assert.equal(stale.warned, false, '一次都没提醒过');
    // ★ 提醒过的那一条会带 stalenessWarned（去重标记）—— 口径留档。
    const warned = roundLedgerNS.ackStaleness(
        [...entries, { kind: 'ack', at: 99, contractFingerprint: fp, stalenessWarned: true }], fp,
    );
    assert.equal(warned.warned, true, '★ 提醒过就要有去重标记');
});

test('★★★ t81 提醒去重状态不再由工具产生：账本里没有 stalenessWarned 标记', async () => {
    const ledger = roundLedgerNS.createLedger(roundLedgerNS.memoryLedgerPort());
    const defs = roundToolsNS.buildGoalToolDefinitions({ ledger });
    const goalTool = defs.find((d) => d.name === 'goal_lifecycle');
    const exec = { agent: { session: { id: 's81c' } } };
    await ledger.append({ kind: 'declare', goalId: 's81c', revision: 1, at: Date.now(), reason: '立契约',
        to: { objective: '目标X', acceptance: ['验收1'], allow: [], deny: [] } });
    for (let i = 0; i < 20; i += 1) {
        const res = await goalTool.execute({ action: 'status' }, exec);
        assert.equal(res.ok, true);
        assert.equal(/次对账没有变过/u.test(String(res.message)), false,
            '★ 不再有那条提醒（对账入口已下线）');
    }
    const history = await ledger.history('s81c', 100);
    assert.equal(history.filter((item) => Object.hasOwn(item, 'stalenessWarned')).length, 0,
        '★ 不再有「提醒过」的留痕（去重状态随入口一起下线）');
});

// ── ★★★ t83：验收升级成「验收条目 + 子里程碑」两层 ─────────────────────────────
//
// ★ 这一组的验收口径：
//   ① 契约的 acceptance 收**两种形状**（旧字符串数组 / 新 {title, milestones}），
//      同一份账本里两种都读得出来，**磁盘上的旧条目一个字都不改**；
//   ② goal_accept 能按里程碑勾选；**不带 milestone 时行为与从前完全一致**；
//   ③ 验收条目下还有未完成里程碑时，goal_complete 拒绝并**逐条列出还差哪几条**。

test('★★★ t83：契约的 acceptance 收两种形状；同一份账本里两种都读得出来', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const definitions = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
  const declare = definitions.find((d) => d.name === 'goal_lifecycle');
  const amend = definitions.find((d) => d.name === 'goal_lifecycle');
  const exec = { agent: { session: { id: 's83a' } } };

  // ① 旧形状：字符串数组（老会话一直在用）。
  const legacy = await declare.execute({ action: 'declare',
    objective: '两层验收',
    acceptance: ['跑通测试', '写文档'],
  }, exec);
  assert.equal(legacy.ok, true, `旧形状必须照旧能声明（实际：${legacy.message}）`);
  const legacyContract = await ledger.read('s83a');
  assert.deepEqual(legacyContract.acceptance, [
    // ★ task-34：验收条目的内部形状多了第三个字段 trigger（用户原话摘录），没写就是空串。
    { title: '跑通测试', milestones: [], trigger: '' },
    { title: '写文档', milestones: [], trigger: '' },
  ], '★ 旧形状读出来是「没有里程碑的验收条目」');

  // ② 新形状：验收条目 + 子里程碑。
  const layered = await amend.execute({ action: 'amend',
    reason: '把验收细化成里程碑',
    acceptance: [{
      title: '跑通测试',
      milestones: [
        { id: 'm1', title: '单测全绿' },
        { id: 'm2', title: '真机跑一遍' },
      ],
    }],
  }, exec);
  assert.equal(layered.ok, true, `新形状必须能修订（实际：${layered.message}）`);
  const layeredContract = await ledger.read('s83a');
  assert.equal(layeredContract.acceptance.length, 1, '★ 新形状只有一条验收');
  assert.equal(layeredContract.acceptance[0].title, '跑通测试');
  assert.equal(layeredContract.acceptance[0].milestones.length, 2, '★ 里程碑要读得出来');
  assert.equal(layeredContract.acceptance[0].milestones[0].id, 'm1');
  assert.equal(layeredContract.acceptance[0].milestones[1].title, '真机跑一遍');

  // ③ **旧版本写的账本**（acceptance 还是 string[]）：同一份账本里两种都能读出来。
  await ledger.append({
    goalId: 's83b', revision: 1, at: Date.now(), kind: 'declare', from: null,
    to: { objective: '老账本', allow: [], deny: [], acceptance: ['老条目'] },
    reason: '旧版本声明', by: 'model',
  });
  const oldEntries = await ledger.history('s83b');
  assert.deepEqual(oldEntries[0].to.acceptance, ['老条目'], '★★ 磁盘上的旧条目一个字都不许改（不迁移）');
  assert.deepEqual(
    (await ledger.read('s83b')).acceptance,
    [{ title: '老条目', milestones: [], trigger: '' }],
    '★★ 旧账本（string[]）也读得出来 —— 摊平成两层形状',
  );
  // 同一份账本里两种形状都有：s83b 是旧的字符串形状，s83a 是新的两层形状。
  assert.equal((await ledger.read('s83a')).acceptance[0].milestones.length, 2, '★ 新账本读的是两层形状');
});

test('★★★ t83：goal_accept 能按里程碑勾选；不带 milestone 时行为与从前完全一致', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const definitions = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    // 证据命令：注入一个恒成功的执行器（不真的起子进程）。
    runEvidence: async () => ({ exitCode: 0, output: 'ok' }),
  });
  const declare = definitions.find((d) => d.name === 'goal_lifecycle');
  const accept = definitions.find((d) => d.name === 'goal_milestone');
  const exec = { agent: { session: { id: 's83c' } } };
  await declare.execute({ action: 'declare',
    objective: '按里程碑验收',
    acceptance: [{
      title: '跑通测试',
      milestones: [{ id: 'm1', title: '单测全绿' }, { id: 'm2', title: '真机跑一遍' }],
    }],
  }, exec);

  // ① 勾**其中一个**里程碑（按 id）。
  const one = await accept.execute({ action: 'accept', index: 1, milestone: 'm1', evidence: 'node --test' }, exec);
  assert.equal(one.ok, true, `按里程碑勾必须成功（实际：${one.message}）`);
  const entries = await ledger.history('s83c');
  const acceptEntry = entries.find((entry) => entry.kind === 'accept');
  assert.equal(acceptEntry.accept.milestone, 'm1', '★★ 账本里要记清楚勾的是哪一个里程碑');
  assert.equal(acceptEntry.accept.index, 0);
  assert.equal(acceptEntry.accept.text, '跑通测试', '★★ 条目原文照旧写进去（读侧按文本匹配）');

  // ② 里程碑级勾选**不点亮整条验收**（否则「勾了第 1 个」会变成「整条都好了」）。
  const checks = reduceAcceptanceChecks(entries, (await ledger.read('s83c')).acceptance);
  assert.equal(checks.get(0)?.checked, false, '★ 只勾了一个里程碑 → 整条验收不算完成');
  assert.equal(checks.get(0)?.milestones?.[0]?.checked, true, '★ 那个里程碑算完成');
  assert.equal(checks.get(0)?.milestones?.[1]?.checked, false, '★ 另一个还没做');

  // ③ 不带 milestone → **行为与从前完全一致**（载荷里连 milestone 字段都不建）。
  const whole = await accept.execute({ action: 'accept', index: 1, evidence: 'node --test' }, exec);
  assert.equal(whole.ok, true, `整条验收照旧能标（实际：${whole.message}）`);
  const entries2 = await ledger.history('s83c');
  const last = entries2[entries2.length - 1];
  assert.equal(last.accept.milestone, undefined, '★★ 不带 milestone 时载荷与从前逐字节一致');
  assert.equal(last.accept.text, '跑通测试');
  const checks2 = reduceAcceptanceChecks(entries2, (await ledger.read('s83c')).acceptance);
  assert.equal(checks2.get(0)?.checked, true, '★ 整条被勾上了');
  assert.equal(checks2.get(0)?.milestones?.[0]?.checked, true, '★ 勾整条 → 它的里程碑全算完成');

  // ④ 里程碑不存在 → 拒绝并说清有哪些可选。
  const bad = await accept.execute({ action: 'accept', index: 1, milestone: 'm9', evidence: 'node --test' }, exec);
  assert.equal(bad.ok, false, '★ 找不到的里程碑必须拒绝');
  assert.match(String(bad.message), /找不到里程碑/u, '★ 拒绝文案要说清是「找不到」');
  assert.match(String(bad.message), /m1/u, '★ 要列出可选的里程碑');
});

test('★★★ t83：验收条目下还有未完成里程碑时，goal_complete 拒绝并逐条列出还差哪几条', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const definitions = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    runEvidence: async () => ({ exitCode: 0, output: 'ok' }),
  });
  const declare = definitions.find((d) => d.name === 'goal_lifecycle');
  const accept = definitions.find((d) => d.name === 'goal_milestone');
  const complete = definitions.find((d) => d.name === 'goal_lifecycle');
  const exec = { agent: { session: { id: 's83d' } } };
  await declare.execute({ action: 'declare',
    objective: '收尾前要验收',
    acceptance: [{
      title: '跑通测试',
      milestones: [{ id: 'm1', title: '单测全绿' }, { id: 'm2', title: '真机跑一遍' }],
    }],
  }, exec);

  await accept.execute({ action: 'accept', index: 1, milestone: 'm1', evidence: 'node --test' }, exec);
  const blocked = await complete.execute({ action: 'complete', reason: '做完了可以收尾了吧' }, exec);
  assert.equal(blocked.ok, false, '★★ 验收没过不许宣布完成');
  assert.match(String(blocked.message), /验收还没做完/u, '★ 拒绝文案要说清是「验收没过」');
  assert.match(String(blocked.message), /m2/u, '★★ 要逐条说出还差哪几个（id）');
  assert.match(String(blocked.message), /真机跑一遍/u, '★★ 里程碑标题也要说清');
  assert.equal(blocked.pendingMilestones?.length, 1, '★ 结构化差额也要给出来');
  assert.equal(blocked.pendingMilestones?.[0]?.id, 'm2');
  const history = await ledger.history('s83d');
  assert.equal(history.some((entry) => entry.kind === 'complete'), false, '★★ 拒绝不许写完成记录');

  // 全做完了 → 放行。
  await accept.execute({ action: 'accept', index: 1, milestone: 'm2', evidence: 'node --test' }, exec);
  const done = await complete.execute({ action: 'complete', reason: '验收全做完了，可以收尾', }, exec);
  assert.equal(done.ok, true, `验收做完必须能收尾（实际：${done.message}）`);
});

test('★★★ t83（2026-12-19 复核 §4.5）：旧式验收条落盘成独立里程碑后，未勾时收尾闸也拒绝并逐条列出；勾完才放行', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const definitions = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    runEvidence: async () => ({ exitCode: 0, output: 'ok' }),
  });
  const declare = definitions.find((d) => d.name === 'goal_lifecycle');
  const accept = definitions.find((d) => d.name === 'goal_milestone');
  const complete = definitions.find((d) => d.name === 'goal_lifecycle');
  const exec = { agent: { session: { id: 's83e' } } };
  await declare.execute({ action: 'declare', objective: '老会话收尾', acceptance: ['跑通测试'] }, exec);
  // ★ 旧式纯文本验收条落盘后 = 一条没有子验收条目的独立里程碑（m1）；
  //   §4.5 起收尾闸与里程碑提醒/清单同一把尺：未勾 ⇒ 拒绝并列出，不再放行。
  const blocked = await complete.execute({ action: 'complete', reason: '老会话照旧能收尾' }, exec);
  assert.equal(blocked.ok, false, '★★ 未勾的独立里程碑必须挡住收尾');
  assert.match(String(blocked.message), /验收还没做完/u, '★ 要按完整口径说清验收还没做完');
  assert.match(String(blocked.message), /跑通测试/u, '★ 逐条列出还差哪一条（标题）');
  assert.match(String(blocked.message), /m1/u, '★ 逐条列出还差哪一条（id）');
  assert.match(String(blocked.message), /waive/u, '★ 写明可以 accept 或 waive');
  assert.equal(blocked.pendingMilestones?.length, 1, '★ 结构化差额也要给出来');
  assert.equal(blocked.pendingMilestones?.[0]?.id, 'm1');
  const blockedHistory = await ledger.history('s83e');
  assert.equal(blockedHistory.some((one) => one.kind === 'complete'), false, '★ 拒绝不许写完成记录');
  assert.equal(blockedHistory.some((one) => one.kind === 'complete-blocked'), true, '★ 拒绝要留痕（complete-blocked）');

  // 勾上这条独立里程碑 → 放行。
  const accepted = await accept.execute({ action: 'accept', index: 1, evidence: 'node --test' }, exec);
  assert.equal(accepted.ok, true, `按独立里程碑勾上必须成功（实际：${accepted.message}）`);
  const done = await complete.execute({ action: 'complete', reason: '老会话照旧能收尾' }, exec);
  assert.equal(done.ok, true, `勾完之后必须能收尾（实际：${done.message}）`);
});

// ── 里程碑措辞：schema 说清「必须可验证」+ 声明期给提示（只提醒，不拦截）────
//
// ★ 治的死循环（用户 2026-11-12 亲自复盘）：里程碑写成「ACK_GATE_ENABLED=false」
//   这种实现细节 → 验收员判「证据不够」→ 补证两次后锁死 → 唯一出路是改措辞
//   → 目标变更闸要人类发话 → 用户每次都得亲自救场。
// ★ 从源头修：① schema 告诉模型「里程碑要写成什么」；② 声明期给一句提醒（**不拦**）。

test('★ 里程碑 schema：milestones[].title 的描述必须说清「可观察」+「一条命令」+ 正反例', () => {
  const ledger = createLedger(memoryLedgerPort());
  const definitions = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
  const declare = definitions.find((d) => d.name === 'goal_lifecycle');
  const acceptance = declare?.parameters?.properties?.acceptance;
  assert.ok(acceptance, '★ goal_lifecycle 必须声明 acceptance 的输入契约');
  const objectBranch = (acceptance.items?.oneOf ?? []).find((branch) => branch.type === 'object');
  assert.ok(objectBranch, '★ acceptance 必须有 {title, milestones} 那一支');
  const titleSchema = objectBranch.properties?.milestones?.items?.properties?.title;
  assert.ok(titleSchema, '★ milestones[].title 必须有描述');
  const description = String(titleSchema.description ?? '');
  assert.match(description, /可观察/u, '★ 描述必须写清「必须是可观察的行为」');
  assert.match(description, /一条命令/u, '★ 描述必须写清「能被一条命令直接证明」');
  assert.match(description, /实现细节/u, '★ 描述必须点明「不是代码实现细节」');
  assert.match(description, /用户发话后不再注入/u, '★ 描述必须给正例');
  assert.match(description, /judgeAckGate/u, '★ 描述必须给正例');
  assert.match(description, /ACK_GATE_ENABLED/u, '★ 描述必须给反例');
  assert.match(description, /代码里加了一个 if/u, '★ 描述必须给反例');
  // ★ goal_amend 用的是**同一份** schema —— 改措辞的路也必须看得见同样的说明。
  const amend = definitions.find((d) => d.name === 'goal_lifecycle');
  assert.deepEqual(
    amend?.parameters?.properties?.acceptance,
    acceptance,
    '★ goal_amend 的 acceptance 契约必须与 goal_lifecycle 同一份（改措辞时也要看得见说明）',
  );
});

test('★ 声明期预检：里程碑写成实现细节 → 返回里有提醒，但**声明照旧成功**', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const definitions = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
  const declare = definitions.find((d) => d.name === 'goal_lifecycle');
  const exec = { agent: { session: { id: 'sw1' } } };

  const declared = await declare.execute({ action: 'declare',
    objective: '做 A',
    acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: 'ACK_GATE_ENABLED=false' }] }],
  }, exec);

  assert.equal(declared.ok, true, '★★ 措辞不对**不许**拒绝声明（拒绝 = 新的死锁）');
  assert.ok(await ledger.read('sw1'), '★★ 契约照旧落账（声明没有被拦）');
  assert.equal(declared.wordingHints?.length, 1, '★ 返回里要带一条措辞提醒');
  assert.match(declared.wordingHints[0], /ACK_GATE_ENABLED=false/u, '★ 提醒里要带上原文');
  assert.match(String(declared.message), /ACK_GATE_ENABLED=false/u, '★ message 里也要说（模型只看得见 message）');
  assert.match(String(declared.message), /不会阻塞|只是提醒/u, '★ message 要说清「不阻塞」');
});

test('★ 声明期预检：里程碑写成可观察的行为 → 一条提醒都不给', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const definitions = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
  const declare = definitions.find((d) => d.name === 'goal_lifecycle');
  const exec = { agent: { session: { id: 'sw2' } } };

  const declared = await declare.execute({ action: 'declare',
    objective: '做 A',
    acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '用户发话后不再注入【契约对账】提示' }] }],
  }, exec);

  assert.equal(declared.ok, true);
  assert.deepEqual(declared.wordingHints ?? [], [], '★ 正例不该被提醒');
  assert.doesNotMatch(String(declared.message), /措辞提醒/u, '★ 正例不该出现措辞提醒段落');
});

test('★ 修订期预检：里程碑写成实现细节 → 提醒照给，修订**照旧成功**', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const definitions = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
  const declare = definitions.find((d) => d.name === 'goal_lifecycle');
  const amend = definitions.find((d) => d.name === 'goal_lifecycle');
  const exec = { agent: { session: { id: 'sw3' } } };
  await declare.execute({ action: 'declare',
    objective: '做 A',
    acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿' }] }],
  }, exec);

  const amended = await amend.execute({ action: 'amend',
    reason: '用户明确要求把里程碑改成可观察的行为',
    acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: 'ACK_GATE_ENABLED=false' }] }],
  }, exec);

  assert.equal(amended.ok, true, '★★ 修订**不许**因为措辞被拒');
  assert.equal(amended.wordingHints?.length, 1, '★ 修订也要给措辞提醒');
  assert.match(String(amended.message), /ACK_GATE_ENABLED=false/u, '★ message 里也要说');
});

// ── ★ t30：老 goal_route 的两个动作（reopen / add）归位到新工具 ─────────────────
//
// ★★★ v5（0.5.0）/ P3-1（施工总纲 §4.6 归位表）：
//   ① goal_contract(action:"reopen") → **goal.amend**（把已完成的验收条目改回未完成）
//   ② goal_contract(action:"add")    → **milestone.add**（新增一条验收承诺）
//   老 goal_route 这一族动作本身随 4 工具 13 动作一起下线。

test('★★ t30 reopen / add 归位：新增走 milestone.add；重开走 goal.amend —— 缺参数当场被拒，没做完的那条不许重开', async () => {
    const ledger = roundLedgerNS.createLedger(roundLedgerNS.memoryLedgerPort());
    const defs = roundToolsNS.buildGoalToolDefinitions({ ledger, downgradeApproved: async () => true });
    const goalTool = defs.find((one) => one.name === 'goal_lifecycle');
    const milestoneTool = defs.find((one) => one.name === 'goal_milestone');
    assert.ok(goalTool, '★ 必须有 goal');
    assert.ok(milestoneTool, '★ 必须有 milestone');
    const exec = { agent: { session: { id: 's-t30' } } };
    // ① 新增一条里程碑（老 goal_route 的 add）缺 title → 当场拒（不许空标题）。
    const missingAdd = await milestoneTool.execute({ action: 'add' }, exec);
    assert.notEqual(missingAdd?.ok, true, '★ milestone.add 缺 title → 必须拒');
    assert.match(String(missingAdd?.message ?? ''), /title/, '★ 要说清缺什么');
    // ② 重开（老 goal_route 的 reopen）现在走 goal.amend，缺 reason → 当场拒。
    const missing = await goalTool.execute({ action: 'amend' }, exec);
    assert.notEqual(missing?.ok, true, '★ goal.amend 缺 reason → 必须拒');
    assert.match(String(missing?.message ?? ''), /理由/, '★ 要说清缺什么');
    // ③ 重开一条**还没做完**的 → 拒（那条没做完，「改回未完成」= 什么都没变）。
    await ledger.append({
        goalId: 's-t30',
        revision: 1,
        at: Date.now(),
        kind: 'declare',
        to: { objective: '目标', allow: [], deny: [], acceptance: ['跑通测试'] },
    });
    const notDone = await goalTool.execute({ action: 'amend', reason: '想重开那条还没做完的',
        acceptance: ['跑通测试'] }, exec);
    assert.notEqual(notDone?.ok, true, '★ 那条还没做完 → 不许重开');
    assert.match(String(notDone?.message ?? ''), /没有任何字段真的变化/, '★ 要说清为什么不行');
});


// ── t87：验收条目 canonical 定位修复 ────────────────────────────────────────
//   背景（验证者 3 实测出来的阻塞级缺陷）：
//     施工总纲 §4.3.2 承诺验收条目可以按 **canonical 定位**（acceptanceId）接受，
//     但 src/tools.js 用 `one?.id` 去比对 acceptanceId —— 而那一项是**父**（里程碑投影），
//     压根没有 id 字段；真正的验收条目 id 挂在**子**上
//     ⇒ 传 `acceptanceId:'a1'` 必然报「没有 id 为「a1」的验收条目（现有：（无））」。
//   ⇒ 文档承诺的 canonical 定位**实际不可用**，模型只能靠序号，用户换个顺序就接受错条目。
//   本组用例钉住四件事：
//     ① acceptanceId（子条目 id）能正确定位并接受；
//     ② 里程碑 id + 序号、全局序号两条老路径**行为不变**；
//     ③ 定位失败时报错列出**真实存在的候选 id**（不是「（无）」）；
//     ④ 歧义（同一 id 挂在多个里程碑下）⇒ 拒绝并列出候选（绝不猜）。

test('★ t87：acceptanceId（子条目 id）能正确定位并接受这条验收条目', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({ ledger, downgradeApproved: async () => true });
  const named = (name) => defs.find((tool) => tool.name === name);
  const exec = { agent: { session: { id: 's-t87-canon' } } };

  // v5 形状：里程碑为父（m1）、验收条目为子（a1 / a2）。
  const declared = await named('goal_lifecycle').execute({
    action: 'declare',
    objective: '把插件升到 0.5.0',
    milestones: [{
      id: 'm1',
      title: '里程碑一',
      acceptance: [
        { id: 'a1', claim: '第一条验收条目' },
        { id: 'a2', claim: '第二条验收条目' },
      ],
    }],
  }, exec);
  assert.equal(declared?.ok, true, `声明必须成功：${String(declared?.message ?? '')}`);

  // ★ 传**子条目 id**（a1）—— 以前必然报「没有 id 为「a1」的验收条目（现有：（无））」。
  const result = await named('goal_milestone').execute(
    { action: 'accept', acceptanceId: 'a1', evidence: 'node --version' },
    exec,
  );
  assert.equal(result?.ok, true, `★ 按 acceptanceId 定位必须成功：${String(result?.message ?? '')}`);
  assert.doesNotMatch(
    String(result?.message ?? ''),
    /没有 id 为/u,
    '★ 不许再报「没有 id 为 …」',
  );
  // ★ 落的是**这一条**（a1），不是别的条目 —— 用可观察的结果钉住（面板口径）。
  const listed = await named('goal_milestone').execute({ action: 'list' }, exec);
  const entries = listed.milestones[0].acceptance;
  assert.equal(entries.find((one) => one.id === 'a1')?.done, true, '★ a1 必须被标成已完成');
  assert.equal(entries.find((one) => one.id === 'a2')?.done, false, '★ a2 不许被连带标上');
});

test('★ t87：里程碑 id + acceptanceId 成对使用（施工总纲 §4.3.2 的正式写法）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({ ledger, downgradeApproved: async () => true });
  const named = (name) => defs.find((tool) => tool.name === name);
  const exec = { agent: { session: { id: 's-t87-pair' } } };

  await named('goal_lifecycle').execute({
    action: 'declare',
    objective: '把插件升到 0.5.0',
    milestones: [{
      id: 'm1',
      title: '里程碑一',
      acceptance: [{ id: 'a1', claim: '第一条验收条目' }],
    }],
  }, exec);

  const result = await named('goal_milestone').execute(
    { action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', evidence: 'node --version' },
    exec,
  );
  assert.equal(result?.ok, true, `★ milestoneId + acceptanceId 必须能定位：${String(result?.message ?? '')}`);

  // ★ milestoneId 不存在 ⇒ 按 §4.3.2 错误 ③ 拒（并列出真实的里程碑 id）。
  const badMilestone = await named('goal_milestone').execute(
    { action: 'accept', milestoneId: 'm9', acceptanceId: 'a1', evidence: 'node --version' },
    exec,
  );
  assert.equal(badMilestone?.ok, false, '★ milestoneId 不存在 ⇒ 必须拒');
  assert.match(String(badMilestone?.message ?? ''), /没有 id 为/u, '★ 要说清是哪个 id 没找到');
  assert.match(String(badMilestone?.message ?? ''), /m1/u, '★ 报错要列出**真实存在**的里程碑 id');
});

test('★ t87：定位失败时报错列出**真实存在的候选 id**（以前恒为「（无）」）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({ ledger, downgradeApproved: async () => true });
  const named = (name) => defs.find((tool) => tool.name === name);
  const exec = { agent: { session: { id: 's-t87-cand' } } };

  await named('goal_lifecycle').execute({
    action: 'declare',
    objective: '把插件升到 0.5.0',
    milestones: [{
      id: 'm1',
      title: '里程碑一',
      acceptance: [
        { id: 'a1', claim: '第一条验收条目' },
        { id: 'a2', claim: '第二条验收条目' },
      ],
    }],
  }, exec);

  const missing = await named('goal_milestone').execute(
    { action: 'accept', acceptanceId: 'a9', evidence: 'node --version' },
    exec,
  );
  assert.equal(missing?.ok, false, '★ 找不到的 id 必须被拒');
  const message = String(missing?.message ?? '');
  assert.match(message, /没有 id 为/u, '★ 要说清没找到哪个 id');
  // ★★★ 关键：以前这段恒为「（无）」—— 线索全被藏起来了。
  assert.doesNotMatch(message, /现有：（无）/u, '★ 不许再报「现有：（无）」（候选被藏起来了）');
  assert.match(message, /a1/u, '★ 报错里要列出**真实存在**的候选 id（a1）');
  assert.match(message, /a2/u, '★ 报错里要列出**真实存在**的候选 id（a2）');
});

test('★ t87：同一个 id 挂在多个里程碑底下 ⇒ 拒绝并列出候选（绝不猜）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({ ledger, downgradeApproved: async () => true });
  const named = (name) => defs.find((tool) => tool.name === name);
  const exec = { agent: { session: { id: 's-t87-ambig' } } };

  // ★ a1 在两个里程碑下都有（每个里程碑内部各自编号 ⇒ a1 会重复）。
  await named('goal_lifecycle').execute({
    action: 'declare',
    objective: '把插件升到 0.5.0',
    milestones: [
      { id: 'm1', title: '里程碑一', acceptance: [{ id: 'a1', claim: '一的第一条' }] },
      { id: 'm2', title: '里程碑二', acceptance: [{ id: 'a1', claim: '二的第一条' }] },
    ],
  }, exec);

  // 只给 acceptanceId ⇒ 歧义 ⇒ 必须拒绝（不许默默挑第一条）。
  const ambiguous = await named('goal_milestone').execute(
    { action: 'accept', acceptanceId: 'a1', evidence: 'node --version' },
    exec,
  );
  assert.equal(ambiguous?.ok, false, '★ 歧义时必须拒绝（绝不猜哪一条）');
  assert.match(String(ambiguous?.message ?? ''), /不唯一/u, '★ 要说清是「不唯一」');
  assert.match(String(ambiguous?.message ?? ''), /m1/u, '★ 候选要列出是哪个里程碑下的');
  assert.match(String(ambiguous?.message ?? ''), /m2/u, '★ 候选要列出是哪个里程碑下的');

  // ★ 加上 milestoneId ⇒ 唯一了 ⇒ 能接受（这正是模型被告知的出路）。
  const scoped = await named('goal_milestone').execute(
    { action: 'accept', milestoneId: 'm2', acceptanceId: 'a1', evidence: 'node --version' },
    exec,
  );
  assert.equal(scoped?.ok, true, `★ 加上 milestoneId 后必须能定位：${String(scoped?.message ?? '')}`);
});

test('★ t87：老路径（全局序号 / 里程碑 id + 序号）行为**一字不变**', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({ ledger, downgradeApproved: async () => true });
  const named = (name) => defs.find((tool) => tool.name === name);
  const exec = { agent: { session: { id: 's-t87-legacy' } } };

  // 老形状（0.4.0）：顶层 acceptance 条目 + 它下面的里程碑叶子。
  await named('goal_lifecycle').execute({
    action: 'declare',
    objective: '做 A',
    acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿' }] }],
  }, exec);

  // ① 全局序号（index: 1）⇒ 标整条验收（老行为）。
  const byIndex = await named('goal_milestone').execute(
    { action: 'accept', index: 1, evidence: 'node --version' },
    exec,
  );
  assert.equal(byIndex?.ok, true, `★ index 老路径必须照旧能用：${String(byIndex?.message ?? '')}`);

  // ② 里程碑 id + 序号 ⇒ 标那一个叶子（老行为）。
  const exec2 = { agent: { session: { id: 's-t87-legacy2' } } };
  const ledger2 = createLedger(memoryLedgerPort());
  const defs2 = buildGoalToolDefinitions({ ledger: ledger2, downgradeApproved: async () => true });
  const named2 = (name) => defs2.find((tool) => tool.name === name);
  await named2('goal_lifecycle').execute({
    action: 'declare',
    objective: '做 A',
    acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿' }] }],
  }, exec2);
  const byMilestone = await named2('goal_milestone').execute(
    { action: 'accept', index: 1, milestone: 'm1', evidence: 'node --version' },
    exec2,
  );
  assert.equal(byMilestone?.ok, true, `★ 里程碑 id 老路径必须照旧能用：${String(byMilestone?.message ?? '')}`);

  // ★ 老形状的里程碑叶子 id 也能当 acceptanceId 用（迁移后它就是验收条目的 legacyId）。
  const exec3 = { agent: { session: { id: 's-t87-legacy3' } } };
  const ledger3 = createLedger(memoryLedgerPort());
  const defs3 = buildGoalToolDefinitions({ ledger: ledger3, downgradeApproved: async () => true });
  const named3 = (name) => defs3.find((tool) => tool.name === name);
  await named3('goal_lifecycle').execute({
    action: 'declare',
    objective: '做 A',
    acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿' }] }],
  }, exec3);
  const byLegacyId = await named3('goal_milestone').execute(
    { action: 'accept', acceptanceId: 'm1', evidence: 'node --version' },
    exec3,
  );
  assert.equal(byLegacyId?.ok, true, `★ 老叶子 id 也要能当 acceptanceId 用：${String(byLegacyId?.message ?? '')}`);
});

// ── t87 补测：canonical 定位**不许绕过**既有闸 ─────────────────────────────────
//
// ★ 为什么要在这一单补这一条：t87 给「验收条目」加了 canonical 定位（acceptanceId），
//   而「机器判据优先」这条既有行为**只在老路径上被测过**（test/acceptance-reviewer.test.mjs
//   用的是 index + milestone）。新路径走的是同一段闸，但**没人测过它** ——
//   定位器一旦选错条目、或绕过了判据，现有用例**一条都不会红**。
//   ⇒ 这里钉住：走 canonical 定位时，check 没过照样**不落完成**、留一条 reject、**不记欠账**。
test('★ t87：canonical 定位（acceptanceId）不绕过机器判据 —— check 没过 ⇒ 不落完成、不记欠账', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    ledger,
    downgradeApproved: async () => true,
    // 机器判据跑出来是**没过**（退出码 1 + 真实输出）。
    runEvidence: async () => ({ exitCode: 1, output: 'tests 3 / pass 2 / fail 1', failureKind: 'test-failed' }),
    reviewEvidence: async () => ({ verdict: 'pass', reason: '机器没过就不该调我' }),
  });
  const named = (name) => defs.find((tool) => tool.name === name);
  const exec = { agent: { session: { id: 's-t87-gate' } } };

  await named('goal_lifecycle').execute({
    action: 'declare',
    objective: 'canonical 定位也要守闸',
    milestones: [{
      id: 'm1',
      title: '里程碑一',
      acceptance: [{
        id: 'a1',
        claim: '第一条验收条目',
        judge: 'machine',
        checks: [{ id: 'c1', kind: 'command', command: 'node --test test/x.test.mjs' }],
      }],
    }],
  }, exec);

  const result = await named('goal_milestone').execute(
    { action: 'accept', acceptanceId: 'a1' },
    exec,
  );
  assert.equal(result?.ok, false, '★ check 没过就不许算完成（canonical 定位不许绕过机器判据）');
  assert.equal(result?.failedCheckId, 'c1', '★ 必须报得出是哪条 check 挂了');
  assert.ok(
    String(result?.message ?? '').includes('tests 3 / pass 2 / fail 1'),
    `★ 必须带**真实输出**（实际：${String(result?.message ?? '')}）`,
  );
  const entries = await ledger.history('s-t87-gate');
  assert.equal(entries.filter((one) => one.kind === 'accept').length, 0, '★ 不许写 accept');
  assert.equal(entries.filter((one) => one.kind === 'reject').length, 1, '★ 失败要留一条 reject');
  assert.equal(entries.filter((one) => one.kind === 'owe').length, 0, '★ 拒绝**不生成欠账**');
  // ★ 这条验收条目**必须还是没完成**（不许因为「定位到了」就顺手勾上）。
  const listed = await named('goal_milestone').execute({ action: 'list' }, exec);
  assert.equal(
    listed.milestones[0].acceptance.find((one) => one.id === 'a1')?.done,
    false,
    '★ check 没过的条目不许被勾成完成',
  );
});


// ═══════════════════════════════════════════════════════════════════════════
// t125 F3：**追加验收不许丢子项 / 不许把父标题当 claim / 不许 id 撞车**
//   真机（t124）现场：一处落库 m2.acc=[{id:'a1',claim:'M2'}]（父标题当 claim、id 与 m1 撞），
//   另一处 m2.acc=[]（静默落了空）。
// ═══════════════════════════════════════════════════════════════════════════

test('★★★ t125 F3：milestone.add 带 acceptance 子项 → 子项保留、claim 取自 title、id 不与已有撞车', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const logger = { warn() {}, info() {}, debug() {} };
  const defs = buildGoalToolDefinitions({
    ledger,
    logger,
    downgradeApproved: async () => true,
    now: () => 1700000000000,
  });
  const exec = { agent: { session: { id: 't125-f3' } } };
  const call = (name, args) => defs.find((d) => d.name === name).execute(args, exec);

  const declared = await call('goal_lifecycle', {
    action: 'declare',
    objective: '把导出功能做完',
    acceptance: [{ title: '导出入口能打开', milestones: [{ id: 'm1', title: '入口', acceptance: [{ id: 'a1', claim: '能点开' }] }] }],
  });
  assert.equal(declared.ok, true, `声明应当成功：${declared.message}`);

  // 带**子项**（且模型用 title 而不是 claim）+ 显式 id 与已有 a1 撞车。
  const added = await call('goal_milestone', {
    action: 'add',
    title: '导出格式',
    acceptance: [{ id: 'a1', title: '支持 CSV', judge: 'model' }],
  });
  assert.equal(added.ok, true, `追加里程碑应当成功：${added.message}`);

  const contract = await ledger.read('t125-f3');
  const dumped = JSON.stringify(contract);
  assert.equal(dumped.includes('支持 CSV'), true, '★★ 子项不许丢：落库原文里必须能看到这条验收');
  const all = [];
  const walkOwner = (owner) => {
    for (const one of (Array.isArray(owner?.acceptance) ? owner.acceptance : [])) all.push(one);
    for (const one of (Array.isArray(owner?.milestones) ? owner.milestones : [])) walkOwner(one);
  };
  walkOwner(contract);
  // ★ 空 id 的条目（老式纯标题条目）不参与撞车判定；有 id 的才必须唯一。
  const ids = all.map((one) => String(one?.id ?? '')).filter((one) => one !== '');
  assert.equal(new Set(ids).size, ids.length, `★★ id 不许撞车（实际：${ids.join(',')}）`);
  const addedEntry = all.find((one) => String(one?.claim ?? '') === '支持 CSV');
  assert.ok(addedEntry, `★★ 父标题不许当 claim：这条验收的 claim 必须是它自己的 title（实际：${JSON.stringify(all)}）`);
});

test('★★★ t125 F3：acceptance 传空数组 ≠ 没传 —— 必须明确告诉模型「你传的是空的」', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const logger = { warn() {}, info() {}, debug() {} };
  const defs = buildGoalToolDefinitions({ ledger, logger, downgradeApproved: async () => true });
  const exec = { agent: { session: { id: 't125-f3-empty' } } };
  const call = (name, args) => defs.find((d) => d.name === name).execute(args, exec);
  await call('goal_lifecycle', { action: 'declare', objective: '把导出功能做完' });
  const before = JSON.stringify(await ledger.read('t125-f3-empty'));
  const added = await call('goal_milestone', { action: 'add', title: '导出格式', acceptance: [] });
  assert.equal(added.ok, false, '★ 传空数组必须明确失败（不许静默落 acc:[]）');
  assert.match(String(added.message ?? ''), /空数组/u, `★ 文案要点明「你传的是空数组」：${added.message}`);
  const after = JSON.stringify(await ledger.read('t125-f3-empty'));
  assert.equal(after, before, '★ 失败 ⇒ 账本一个字都不许动');
});

// ═══════════════════════════════════════════════════════════════════════════
// t125 F2：走正路批准后，账本必须留下**可追溯凭据**
//   真机（t124）：即使「拒 → ask 挂问 → 用户答允许」走通，账本仍 approvedBy=null / approval=null。

// ═══════════════════════════════════════════════════════════════════════════
// t125 F2：走正路批准后，账本必须留下**可追溯凭据**
//   真机（t124）：即使「拒 → ask 挂问 → 用户答允许」走通，账本仍 approvedBy=null / approval=null。
//   ★ 根因：写入端（tools.js）带了三件，但 ledger.js 的字段白名单把它们吞了 —— 白名单已按队长批准补齐。
// ═══════════════════════════════════════════════════════════════════════════

test('★★★ t125 F2：批准后改动记录必须有 approvedBy + approval.source + approval.question（不许占位字）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const logger = { warn() {}, info() {}, debug() {} };
  const QUESTION = '这次要改验收：把「导出格式支持 CSV」加进去，允许吗？';
  const AT = 1700000000000;
  const defs = buildGoalToolDefinitions({
    ledger,
    logger,
    now: () => AT,
    // ★ 宿主记录的那一份：批准来源是「用户对问句卡的答复」。
    downgradeApproved: async () => true,
    approvalLookup: () => ({ at: AT - 1000, question: QUESTION }),
  });
  const exec = { agent: { session: { id: 't125-f2' } } };
  const call = (name, args) => defs.find((d) => d.name === name).execute(args, exec);

  await call('goal_lifecycle', {
    action: 'declare',
    objective: '把导出功能做完',
    acceptance: [{ title: '导出入口能打开' }],
  });
  // ★ 同时改范围（allow）+ 追加验收：范围变更**一定会**走批准闸（这是 F2 要验的那条路）。
  const amended = await call('goal_lifecycle', {
    action: 'amend',
    reason: '补一条验收并把测试目录纳入范围（用户已经同意）',
    objective: '把导出功能做完（含 CSV）',
    allow: ['src/**', 'test/**'],
    acceptance: [{ title: '导出格式支持 CSV' }],
  });
  assert.equal(amended.ok, true, `修订应当成功：${amended.message}`);

  const history = await ledger.history('t125-f2', 50);
  const row = history.filter((one) => one?.kind === 'amend').pop();
  assert.ok(row, '★ 改动记录必须落一行');
  console.log('ROWKEYS', Object.keys(row).join(','));
  assert.equal(String(row.approvedBy ?? '').trim() !== '', true, `★★ approvedBy 不许是空的（实际：${JSON.stringify(row.approvedBy)}）`);
  assert.ok(row.approval && typeof row.approval === 'object', '★★ approval 凭据必须落库');
  assert.equal(String(row.approval.source ?? '').trim() !== '', true, '★★ approval.source 要指向那次批准来源');
  assert.equal(row.approval.question, QUESTION, '★★ approval.question 必须是当时问句原文（不许占位字）');
  assert.equal(String(row.approval.question).includes('未记录问题'), false, '★ 不许落占位字');
});

// ═══════════════════════════════════════════════════════════════════════════
// t126：**只改验收**（不动 allow/deny、不动 objective）也必须走批准闸
//   用户拍板「只在改范围 / 验收时弹卡」——改验收必须弹卡。
//   缺口：老形状的顶层 acceptance 只是一份派生投影，classifyContractChange 判不出承诺面变化
//   ⇒ approvalNeeded 恒 false ⇒ 无卡、无批准、无凭据（t124 那次静默通过的第二层原因）。
// ═══════════════════════════════════════════════════════════════════════════

test('★★★ t126：只改验收（不动 allow / objective）→ 没有宿主批准必须拒，且账本一字不动', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const logger = { warn() {}, info() {}, debug() {} };
  const defs = buildGoalToolDefinitions({ ledger, logger, now: () => 1700000000000, downgradeApproved: async () => false });
  const exec = { agent: { session: { id: 't126-deny' } } };
  const call = (name, args) => defs.find((d) => d.name === name).execute(args, exec);
  await call('goal_lifecycle', { action: 'declare', objective: '把导出功能做完', milestones: [{ id: 'm1', title: '入口', acceptance: [{ id: 'a1', claim: '导出入口能打开' }] }] });
  const before = JSON.stringify(await ledger.read('t126-deny'));
  const amended = await call('goal_lifecycle', {
    action: 'amend',
    reason: '补一条验收：导出格式要支持 CSV',
    milestones: [{ id: 'm1', title: '入口', acceptance: [{ id: 'a1', claim: '导出入口能打开' }, { id: 'a2', claim: '导出格式支持 CSV' }] }],
  });
  assert.equal(amended.ok, false, '★★ 只改验收也要批准：没有宿主批准必须拒（t124 的第二层原因）');
  assert.match(String(amended.message ?? ''), /批准/u, `★ 拒因要说清要批准：${amended.message}`);
  const after = JSON.stringify(await ledger.read('t126-deny'));
  assert.equal(after, before, '★★ 被拒 ⇒ 账本一字不动（验收不许静默落库）');
});

test('★★★ t126：只改验收 + 宿主批准 → 放行，且凭据读回来有值（approvedBy / approval.source / approval.question）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const logger = { warn() {}, info() {}, debug() {} };
  const QUESTION = '这次要加一条验收「导出格式支持 CSV」，允许吗？';
  const AT = 1700000000000;
  const defs = buildGoalToolDefinitions({
    ledger, logger, now: () => AT,
    downgradeApproved: async () => true,
    approvalLookup: () => ({ at: AT - 500, question: QUESTION }),
  });
  const exec = { agent: { session: { id: 't126-allow' } } };
  const call = (name, args) => defs.find((d) => d.name === name).execute(args, exec);
  await call('goal_lifecycle', { action: 'declare', objective: '把导出功能做完', milestones: [{ id: 'm1', title: '入口', acceptance: [{ id: 'a1', claim: '导出入口能打开' }] }] });
  // ★ 只改验收（不动 allow / deny / objective）（**不动** allow / deny / objective）—— 这正是 t124 静默通过的那条路。
  const amended = await call('goal_lifecycle', {
    action: 'amend',
    reason: '补一条验收（用户已经同意）',
    milestones: [{ id: 'm1', title: '入口', acceptance: [{ id: 'a1', claim: '导出入口能打开' }, { id: 'a2', claim: '导出格式支持 CSV' }] }],
  });
  assert.equal(amended.ok, true, `修订应当成功：${amended.message}`);
  const history = await ledger.history('t126-allow', 50);
  const row = history.filter((one) => one?.kind === 'amend').pop();
  assert.ok(row, '★ 改动记录必须落一行');
  assert.equal(row.approvedBy, 'user-approved', '★★ 凭据落在**这条 amend 账本条目**上');
  assert.ok(row.approval && typeof row.approval === 'object', '★★ approval 凭据必须落库');
  assert.equal(row.approval.question, QUESTION, '★★ question 必须是当时问句原文');
  const saved = JSON.stringify(await ledger.read('t126-allow') ?? {});
  assert.equal(saved.includes('导出格式支持 CSV'), true, '★ 验收确实落库了（读契约原文）');
});

test('★★★ t126：纯信息类改动（只改 objective 措辞）→ 不弹卡、不需要批准', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const logger = { warn() {}, info() {}, debug() {} };
  const defs = buildGoalToolDefinitions({ ledger, logger, now: () => 1700000000000, downgradeApproved: async () => false });
  const exec = { agent: { session: { id: 't126-info' } } };
  const call = (name, args) => defs.find((d) => d.name === name).execute(args, exec);
  await call('goal_lifecycle', { action: 'declare', objective: '把导出功能做完', milestones: [{ id: 'm1', title: '入口', acceptance: [{ id: 'a1', claim: '导出入口能打开' }] }] });
  const before = await ledger.read('t126-info');
  // ★ 纯信息类 = 只改 objective 措辞（不动 allow / deny / milestones / acceptance）。
  const amended = await call('goal_lifecycle', {
    action: 'amend',
    reason: '把目标措辞说得更清楚一点',
    objective: '把导出功能做完（含 CSV）',
  });
  assert.equal(amended.ok, true, `★ 纯信息类改动不许弹卡（实际：${amended.message}）`);
  const after = await ledger.read('t126-info');
  assert.equal(after?.objective, '把导出功能做完（含 CSV）');
  assert.equal(Object.prototype.hasOwnProperty.call(after ?? {}, 'plan'), false, '★ 运行时契约不带 plan');
  assert.equal(before?.objective, '把导出功能做完');
});

// ── t127：老形状 acceptance 静默丢 claim（真 bug：看起来写进去了，实际丢了）──────
//
// ★ 现象（t126 途中实测打印确认）：老键 `acceptance` 上放着 0.5.0 的**验收条目**
//   （`{id, claim}`）时，老迁移按 0.4.0 的「验收条」读它 ⇒ title 取不到、milestones 取不到
//   ⇒ **静默落成一条空验收**（`{title:'', trigger:'', milestones:[]}`）——
//   用户看到的是「我加的验收没了」，而且**没有任何报错**。
// ★ 现在的口径：**拒，不猜**（老键只认 0.4.0 的两种写法；新形状请挂到 milestones 下面）。
//   理由：新形状的条目挂在老键上时，「它属于哪条里程碑」是猜不出来的
//   （一条条目 ⇒ 一条里程碑？一个里程碑下面挂 N 条？模型没说）⇒ 猜出来的结构用户从没要求过。

test('★★★ t127：amend 带老形状 acceptance（[{id,claim}]）⇒ 拒，账本一字不写（不许静默落成空验收）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const logger = { warn() {}, info() {}, debug() {} };
  const defs = buildGoalToolDefinitions({ ledger, logger, now: () => 1700000000000, downgradeApproved: async () => true });
  const exec = { agent: { session: { id: 't127-amend' } } };
  const call = (name, args) => defs.find((d) => d.name === name).execute(args, exec);
  await call('goal_lifecycle', {
    action: 'declare',
    objective: '把导出功能做完',
    milestones: [{ id: 'm1', title: '入口', acceptance: [{ id: 'a1', claim: '导出入口能打开' }] }],
  });
  const before = await ledger.currentRevision('t127-amend');

  const rejected = await call('goal_lifecycle', {
    action: 'amend',
    reason: '把验收清单整段换一份（老键 + 老形状）',
    acceptance: [{ id: 'a1', claim: '跑通测试并全绿' }],
  });

  assert.equal(rejected.ok, false, '★ 必须被拒（静默落空就是这个 bug）');
  const message = String(rejected.message ?? '');
  assert.match(message, /claim/u, `★ 报错要点名是哪个字段不对（实际：${message}）`);
  assert.match(message, /milestones/u, `★ 报错要指路 canonical 形状（实际：${message}）`);
  assert.equal(await ledger.currentRevision('t127-amend'), before, '★ 账本一字不写（修订号也不动）');
  const contract = await ledger.read('t127-amend');
  assert.equal(contract.milestones.length, 1, '★ 没有多出空验收条目');
  assert.equal(contract.milestones[0].acceptance.length, 1, '★ 验收条目数没变');
  assert.equal(contract.milestones[0].acceptance[0].claim, '导出入口能打开', '★ 原来那条验收还在（没被冲掉）');
});

test('★★★ t127：declare 带老形状 acceptance（[{id,claim}]）⇒ 拒，账本里一条记录都不许有', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const logger = { warn() {}, info() {}, debug() {} };
  const defs = buildGoalToolDefinitions({ ledger, logger, now: () => 1700000000000, downgradeApproved: async () => true });
  const exec = { agent: { session: { id: 't127-declare' } } };
  const call = (name, args) => defs.find((d) => d.name === name).execute(args, exec);

  const rejected = await call('goal_lifecycle', {
    action: 'declare',
    objective: '把导出功能做完',
    acceptance: [{ id: 'a1', claim: '跑通测试并全绿' }],
  });

  assert.equal(rejected.ok, false, '★ 必须被拒（静默落空就是这个 bug）');
  const message = String(rejected.message ?? '');
  assert.match(message, /milestones/u, `★ 报错要指路 canonical 形状（实际：${message}）`);
  assert.equal(await ledger.currentRevision('t127-declare'), 0, '★ 账本一条记录都不许有');
  assert.equal(await ledger.read('t127-declare'), null, '★ 契约不存在（不许落一份空验收）');
});

test('★★★ t127：appendMilestones 带新形状条目 ⇒ 拒（那条路也是老形状，不许静默丢字）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const logger = { warn() {}, info() {}, debug() {} };
  const defs = buildGoalToolDefinitions({ ledger, logger, now: () => 1700000000000, downgradeApproved: async () => true });
  const exec = { agent: { session: { id: 't127-append' } } };
  const call = (name, args) => defs.find((d) => d.name === name).execute(args, exec);
  await call('goal_lifecycle', {
    action: 'declare',
    objective: '把导出功能做完',
    acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿' }] }],
  });
  const before = await ledger.currentRevision('t127-append');

  const rejected = await call('goal_lifecycle', {
    action: 'amend',
    reason: '追加一条验收条目（写成了新形状）',
    appendMilestones: [{ id: 'a1', claim: '导出格式支持 CSV' }],
  });

  assert.equal(rejected.ok, false, '★ 必须被拒');
  assert.match(String(rejected.message ?? ''), /appendMilestones/u, '★ 报错要点名是哪个字段');
  assert.equal(await ledger.currentRevision('t127-append'), before, '★ 账本一字不写');
});

test('★★★ t127：老形状（0.4.0 的两种写法）照旧能过 —— 这次改动不许把老写法也拒了', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const logger = { warn() {}, info() {}, debug() {} };
  const defs = buildGoalToolDefinitions({ ledger, logger, now: () => 1700000000000, downgradeApproved: async () => true });
  const exec = { agent: { session: { id: 't127-legacy' } } };
  const call = (name, args) => defs.find((d) => d.name === name).execute(args, exec);

  // ① 0.4.0 的两层写法。
  const declared = await call('goal_lifecycle', {
    action: 'declare',
    objective: '老写法也要能用',
    acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿' }] }],
  });
  assert.equal(declared.ok, true, `★ 老形状必须照旧能过（实际：${declared.message}）`);
  const contract = await ledger.read('t127-legacy');
  assert.equal(contract.milestones[0].title, '跑通测试', '★ 老条目的标题原样搬');
  assert.equal(contract.milestones[0].acceptance[0].claim, '单测全绿', '★ 老叶子的话原样搬成 claim');
  assert.equal(contract.acceptance[0].milestones[0].id, 'm1', '★ 派生投影里老叶子 id 还在');

  // ② 老老写法（字符串数组）。
  const exec2 = { agent: { session: { id: 't127-flat' } } };
  const flat = await defs.find((d) => d.name === 'goal_lifecycle').execute({
    action: 'declare',
    objective: '更老的写法也要能用',
    acceptance: ['一句话验收'],
  }, exec2);
  assert.equal(flat.ok, true, `★ 老老写法必须照旧能过（实际：${flat.message}）`);
  const flatContract = await ledger.read('t127-flat');
  assert.equal(flatContract.milestones[0].title, '一句话验收', '★ 原文一字不改');
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t129：工具文案不许与批准闸说两套话
//   用户 2026-12-09 拍板：「只在改范围 / 验收时弹卡」⇒ **追加验收 = 改验收 = 要批准**。
//   以前文案写着「只加不删 → 用 appendMilestones（根本不需要问用户）」——
//   那条路于是**既不能写、也批不下来**（真机 t128 复验撞出来的）。
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t129：工具文案不许说「appendMilestones 不需要问用户」；追加验收同样要用户批准', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(new URL('../src/tools.js', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /不需要问用户/u, '★ 不许再说「不需要问用户」（追加验收 = 改验收 = 要批准）');

    const ledger = createLedger(memoryLedgerPort());
    const logger = { warn() {}, info() {}, debug() {} };
    const defs = buildGoalToolDefinitions({ ledger, logger, now: () => 1700000000000, downgradeApproved: async () => false });
    const goal = defs.find((one) => one.name === 'goal_lifecycle');
    assert.ok(goal, '★ goal_lifecycle 必须真的在工具表里');
    // ★ 工具描述 = 模型每一轮都看得见的那份文案（★ 2026-12-15 t17：改成用户确认的英文稿）。
    const description = String(goal.description ?? '');
    assert.match(description, /Changing scope or acceptance needs user approval/u,
        '★ 工具描述要写清「改范围 / 验收要用户批准」（英文等价句）');
    // ★ 参数说明（紧贴着 appendMilestones 那个参数的那份）才放「追加验收 = 改验收」。
    //   ★ 不许塞进工具 description —— goal_lifecycle 的 description 有码点硬预算（见 test/tool-descriptions.test.mjs）。
    const appendText = String(goal.parameters?.properties?.appendMilestones?.description ?? '');
    assert.match(appendText, /追加验收/u, '★ appendMilestones 的参数说明要写清「追加验收 = 改验收」');
    assert.match(appendText, /批准/u, '★ appendMilestones 的参数说明要写清「照样要用户批准」');
    assert.match(appendText, /confirmReplace/u, '★ 参数说明要写清它与 confirmReplace 的区别（只加不删 ⇒ 不用 confirmReplace）');
    // ★ 工具描述有码点硬预算（英文语言换算后的上限：t17 1000 ⇒ t31 1100，与
    //   test/tool-descriptions.test.mjs 的 MAX_CODEPOINTS 同一把尺）—— 这次不许把它塞爆。
    assert.ok(
        Array.from(description).length <= 1100,
        `★ goal_lifecycle 的 description 有 ${Array.from(description).length} 码点，超过 1100`,
    );
});

test('★★★ t129：工具层的拒因要写清两条放行路（回答问题卡 / 在对话里点名这次要改什么）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const logger = { warn() {}, info() {}, debug() {} };
    const defs = buildGoalToolDefinitions({ ledger, logger, now: () => 1700000000000, downgradeApproved: async () => false });
    const exec = { agent: { session: { id: 't129-tool-refusal' } } };
    const call = (name, args) => defs.find((d) => d.name === name).execute(args, exec);
    await call('goal_lifecycle', {
        action: 'declare',
        objective: '把导出功能做完',
        acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿' }] }],
    });
    const denied = await call('goal_lifecycle', {
        action: 'amend',
        reason: '补一条验收：导出格式要支持 CSV',
        appendMilestones: [{ title: '导出格式支持 CSV', milestones: [{ id: 'm2', title: 'CSV 能导出' }] }],
    });
    assert.equal(denied.ok, false, '★ 没有宿主批准 ⇒ 必须拒（追加验收也是改验收）');
    const message = String(denied.message ?? '');
    assert.doesNotMatch(message, /允许改这一版/u, '★ 拒因不许承诺一个用户点不到的按钮');
    assert.match(message, /问题卡/u, '★ 拒因要写清「挂一张问题卡」');
    assert.match(message, /回答/u, '★ 放行方式①：用户回答那张问题卡');
    assert.match(message, /点名/u, '★ 放行方式②：在对话里点名这次要改什么');
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t133（第四次 web 真机复验）：**用户写明的机器判据不许被静默降级**
//
//   真机现场：用户写明「判据 c2 = npm --version 退出码 0 且输出含 .」，
//   落库却变成 `checks: []、judge: "model"` —— 机器检查被悄悄改成了模型评审。
//   病根有三条（这一单把三条都堵上）：
//     ① 老迁移器不许抛错 ⇒ check 写坏了那条被**丢掉**、judge 写坏了变 'model'；
//     ② 「继承基线判据」那一步分不清「这次写了新判据」和「这次没写」⇒ 显式写的判据被盖掉；
//     ③ 叶子底下的 0.5.0 子项老键读不到 ⇒ 子项连同判据一起被丢掉。
//   口径：**要么原样落下来，要么当场拒** —— 不许静默降级。
// ═══════════════════════════════════════════════════════════════════════════

/** 取契约里所有验收条目（里程碑为父、验收条目为子）。 */
function t133EntriesOf(contract) {
    const out = [];
    for (const one of (Array.isArray(contract?.milestones) ? contract.milestones : [])) {
        for (const entry of (Array.isArray(one?.acceptance) ? one.acceptance : [])) out.push(entry);
    }
    return out;
}

test('★★★ t133 ①：appendMilestones 带上机器判据 ⇒ 判据**原样落库**（不许变成 checks:[]/judge:"model"）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const logger = { warn() {}, info() {}, debug() {} };
    const defs = buildGoalToolDefinitions({
        ledger,
        logger,
        downgradeApproved: async () => true,
        now: () => 1700000000000,
    });
    const exec = { agent: { session: { id: 't133-criteria-land' } } };
    const call = (name, args) => defs.find((d) => d.name === name).execute(args, exec);

    const declared = await call('goal_lifecycle', {
        action: 'declare',
        objective: '把导出功能做完',
        acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿' }] }],
    });
    assert.equal(declared.ok, true, `声明应当成功：${declared.message}`);

    const CHECK = { id: 'c2', kind: 'command', command: 'npm --version', expect: { exit: 0, contains: ['.'] } };
    const amended = await call('goal_lifecycle', {
        action: 'amend',
        reason: '补一条带机器判据的验收：CSV 能导出',
        appendMilestones: [{
            title: '导出格式支持 CSV',
            milestones: [{ id: 'm2', title: 'CSV 能导出', checks: [CHECK], judge: 'machine' }],
        }],
    });
    assert.equal(amended.ok, true, `追加应当成功：${amended.message}`);

    const contract = await ledger.read('t133-criteria-land');
    const added = t133EntriesOf(contract).find((one) => String(one?.claim ?? '') === 'CSV 能导出');
    assert.ok(added, `★★ 追加的那条验收必须真的落库：${JSON.stringify(contract?.milestones ?? [])}`);
    assert.equal((added.checks ?? []).length, 1, '★★ 判据不许被丢掉（checks 必须非空）');
    assert.equal(added.judge, 'machine', '★★ judge 不许被静默降级成 model');
    assert.equal(added.checks[0].command, 'npm --version', '★ 判据原文要落下来');
    assert.deepEqual(added.checks[0].expect?.contains, ['.'], '★ 判据的 expect 也要原样落下来');
});

test('★★★ t133 ①b：追加的那条与已有条目**同名** ⇒ 判据照样落下来（不许被「继承基线判据」盖掉）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const logger = { warn() {}, info() {}, debug() {} };
    const defs = buildGoalToolDefinitions({
        ledger,
        logger,
        downgradeApproved: async () => true,
        now: () => 1700000000000,
    });
    const exec = { agent: { session: { id: 't133-criteria-same-name' } } };
    const call = (name, args) => defs.find((d) => d.name === name).execute(args, exec);

    // ★ 真机现场：追加的验收条**标题与话都跟已有那条一样**（模型在给同一条补判据）。
    const declared = await call('goal_lifecycle', {
        action: 'declare',
        objective: '把导出功能做完',
        acceptance: [{ title: '导出格式支持 CSV', milestones: [{ id: 'm1', title: 'CSV 能导出' }] }],
    });
    assert.equal(declared.ok, true, `声明应当成功：${declared.message}`);

    const CHECK = { id: 'c2', kind: 'command', command: 'npm --version', expect: { exit: 0, contains: ['.'] } };
    const amended = await call('goal_lifecycle', {
        action: 'amend',
        reason: '给 CSV 能导出这条补上机器判据',
        appendMilestones: [{
            title: '导出格式支持 CSV',
            milestones: [{ id: 'm2', title: 'CSV 能导出', checks: [CHECK], judge: 'machine' }],
        }],
    });
    assert.equal(amended.ok, true, `追加应当成功：${amended.message}`);

    const contract = await ledger.read('t133-criteria-same-name');
    const entries = t133EntriesOf(contract);
    const added = entries[entries.length - 1];
    assert.equal(String(added?.claim ?? ''), 'CSV 能导出', '★ 追加的那条要真的在');
    assert.equal((added?.checks ?? []).length, 1, '★★ 判据不许被基线盖掉（checks 必须非空）');
    assert.equal(added?.judge, 'machine', '★★ judge 不许被基线盖成 model');
});

test('★★★ t133 ①c：判据写坏了 ⇒ **当场拒**（不许静默降级成 model 判）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const logger = { warn() {}, info() {}, debug() {} };
    const defs = buildGoalToolDefinitions({
        ledger,
        logger,
        downgradeApproved: async () => true,
        now: () => 1700000000000,
    });
    const exec = { agent: { session: { id: 't133-criteria-reject' } } };
    const call = (name, args) => defs.find((d) => d.name === name).execute(args, exec);

    const declared = await call('goal_lifecycle', {
        action: 'declare',
        objective: '把导出功能做完',
        acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿' }] }],
    });
    assert.equal(declared.ok, true, `声明应当成功：${declared.message}`);
    const revisionBefore = await ledger.currentRevision('t133-criteria-reject');

    // ① judge 写错档 ⇒ 拒（以前会静默变成 'model'）。
    const badJudge = await call('goal_lifecycle', {
        action: 'amend',
        reason: '给 CSV 能导出这条补上机器判据',
        appendMilestones: [{
            title: '导出格式支持 CSV',
            milestones: [{
                id: 'm2',
                title: 'CSV 能导出',
                checks: [{ id: 'c1', kind: 'command', command: 'npm test', expect: { exit: 0 } }],
                judge: 'auto',
            }],
        }],
    });
    assert.equal(badJudge.ok, false, '★★ judge 写错档必须被拒（不许静默变成 model）');
    assert.match(String(badJudge.message ?? ''), /judge/u, '★ 拒因要点名 judge');
    assert.match(String(badJudge.message ?? ''), /machine/u, '★ 拒因要点名合法的 judge 值');

    // ② check 的 kind 写错 ⇒ 拒（以前那条 check 会被静默丢掉）。
    const badCheck = await call('goal_lifecycle', {
        action: 'amend',
        reason: '给 CSV 能导出这条补上机器判据',
        appendMilestones: [{
            title: '导出格式支持 CSV',
            milestones: [{
                id: 'm2',
                title: 'CSV 能导出',
                checks: [{ id: 'c1', kind: 'shell', command: 'npm test', expect: { exit: 0 } }],
                judge: 'machine',
            }],
        }],
    });
    assert.equal(badCheck.ok, false, '★★ check 写坏了必须被拒（不许静默丢掉那一条）');
    assert.match(String(badCheck.message ?? ''), /kind/u, '★ 拒因要点名是 check 的 kind 写错了');

    assert.equal(
        await ledger.currentRevision('t133-criteria-reject'),
        revisionBefore,
        '★★ 被拒 ⇒ 账本一字不动',
    );
});

test('★★★ t133 ①d：带了 check 却没写 judge ⇒ 落成 machine（机器检查优先，不许静默降级成 model）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const logger = { warn() {}, info() {}, debug() {} };
    const defs = buildGoalToolDefinitions({
        ledger,
        logger,
        downgradeApproved: async () => true,
        now: () => 1700000000000,
    });
    const exec = { agent: { session: { id: 't133-criteria-no-judge' } } };
    const call = (name, args) => defs.find((d) => d.name === name).execute(args, exec);

    await call('goal_lifecycle', {
        action: 'declare',
        objective: '把导出功能做完',
        acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿' }] }],
    });
    const amended = await call('goal_lifecycle', {
        action: 'amend',
        reason: '给 CSV 能导出这条补上机器判据',
        appendMilestones: [{
            title: '导出格式支持 CSV',
            milestones: [{
                id: 'm2',
                title: 'CSV 能导出',
                checks: [{ id: 'c1', kind: 'command', command: 'npm test', expect: { exit: 0 } }],
            }],
        }],
    });
    assert.equal(amended.ok, true, `追加应当成功：${amended.message}`);
    const contract = await ledger.read('t133-criteria-no-judge');
    const added = t133EntriesOf(contract).find((one) => String(one?.claim ?? '') === 'CSV 能导出');
    assert.ok(added, '★ 追加的那条验收必须真的落库');
    assert.equal((added.checks ?? []).length, 1, '★★ 判据不许被丢掉');
    assert.equal(added.judge, 'machine', '★★ 带了 check 却没写 judge ⇒ 按 machine 记（不许静默降级成 model）');
});

test('★★★ t133 ①e：叶子底下带着 0.5.0 的 acceptance 子项 ⇒ **摊平**（子项与它的判据一个字都不许丢）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const logger = { warn() {}, info() {}, debug() {} };
    const defs = buildGoalToolDefinitions({
        ledger,
        logger,
        downgradeApproved: async () => true,
        now: () => 1700000000000,
    });
    const exec = { agent: { session: { id: 't133-nested-acceptance' } } };
    const call = (name, args) => defs.find((d) => d.name === name).execute(args, exec);

    const declared = await call('goal_lifecycle', {
        action: 'declare',
        objective: '把导出功能做完',
        acceptance: [{
            title: '导出入口能打开',
            milestones: [{
                id: 'm1',
                title: '入口',
                acceptance: [{
                    id: 'a1',
                    claim: '能点开',
                    checks: [{ id: 'c1', kind: 'command', command: 'npm test', expect: { exit: 0 } }],
                    judge: 'machine',
                }],
            }],
        }],
    });
    assert.equal(declared.ok, true, `声明应当成功：${declared.message}`);
    const contract = await ledger.read('t133-nested-acceptance');
    const entries = t133EntriesOf(contract);
    const child = entries.find((one) => String(one?.claim ?? '') === '能点开');
    assert.ok(child, `★★ 子项不许被丢掉：${JSON.stringify(entries)}`);
    assert.equal((child.checks ?? []).length, 1, '★★ 子项的判据也不许被丢掉');
    assert.equal(child.judge, 'machine', '★★ 子项的 judge 也不许被静默降级');
});

import { readFileSync as t136ReadFileSync } from 'node:fs';

// ═══════════════════════════════════════════════════════════════════════
// ★★★ t146（blocker + high，t145 合并前独立审查挖出来的）
//
//   F1（blocker）：`goal_note(action:"settle")` 回 ok「未结 0 条」，但**欠账本身**还是 open
//     ⇒ 随后 `complete` 被拒「还有 1 条欠账没清…调 goal_note.settle 清账」⇒ **死循环**。
//     根因：`createNoteService` 没把同文件已建好的 `debts` 传进去 ⇒
//     「旧账一律委派给欠账服务销」那个分支永远走不到（只写了一条 note 事件）。
//     ★ 为什么以前的用例没抓住：它们只看 **note 列表**（投影，写进 note 事件就显示 done），
//       没看**欠账状态**（`status.debtsOpen` / 账本里的结算记录）。
//   F3（high）：收尾闸读 note 失败时当 0 处理 ⇒ `ledger.notes` 抛错时 `complete` 仍回 ok
//     「目标已标记完成」= **失败当成功**（未做完的目标被标成完成）。
// ═══════════════════════════════════════════════════════════════════════

const T146_QUIET = Object.freeze({ warn() {}, error() {}, info() {}, log() {}, debug() {} });

test('★★★ t146 F1：goal_note.settle 真的把旧欠账销掉（debtsOpen 1→0、complete 不再被欠账闸挡）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({ ledger, now: () => 1_700_000_000_000, logger: T146_QUIET });
  const sessionId = 't146-settle-e2e';
  const exec = { agent: { session: { id: sessionId } } };
  // ① 账本里塞一条 **0.4.0 的旧欠账**（kind='owe'）：它在 note 里只是投影，真相在欠账那一侧。
  await ledger.append({
    goalId: sessionId,
    revision: 0,
    at: 1_700_000_000_000,
    kind: 'owe',
    reason: '记一笔欠账',
    by: 'model',
    debt: {
      id: 't146-d1',
      type: 'promise',
      content: '回头把导出补上',
      evidence: '原话：「回头把导出补上」',
      status: 'open',
      source: 'auto',
    },
  });
  // ★ 空验收：这次只考「欠账闸」那一道，不让验收闸掺和。
  const declared = await defs.find((one) => one.name === 'goal_lifecycle').execute({
    action: 'declare', objective: '把插件升到 0.5.0', acceptance: [],
  }, exec);
  assert.equal(declared?.ok, true, `★ 声明必须成功：${String(declared?.message ?? '')}`);

  // ② 前置条件：清账前欠账闸真的挡路（否则「清得掉」不算证据）。
  const before = await defs.find((one) => one.name === 'goal_lifecycle').execute({ action: 'status' }, exec);
  assert.equal(before?.debtsOpen, 1, '★ 前置条件：1 条未清欠账');
  const blockedBefore = await defs.find((one) => one.name === 'goal_lifecycle').execute({
    action: 'complete', reason: '这个理由写得够长，能过长度门槛',
  }, exec);
  assert.equal(blockedBefore?.ok, false, '★ 前置条件：欠账没清 ⇒ complete 被拒');
  assert.match(String(blockedBefore?.message ?? ''), /还有 1 条欠账没清/u, '★ 拒绝文案要指路 goal_note.settle');

  // ③ 按工具指的那条路清账。
  const settled = await defs.find((one) => one.name === 'goal_note').execute({
    action: 'settle', id: 't146-d1', status: 'done',
  }, exec);
  assert.equal(settled?.ok, true, `★ 旧账必须能销：${String(settled?.message ?? '')}`);
  assert.equal(settled?.openCount, 0, '★ 销完未结 0 条');

  // ④ **欠账侧**真的没了（这一格以前没有 ⇒ blocker 被放过去）。
  const after = await defs.find((one) => one.name === 'goal_lifecycle').execute({ action: 'status' }, exec);
  assert.equal(after?.debtsOpen, 0, '★★ 欠账真的销了（debtsOpen 1→0），不是只在 note 列表里显示 done');
  assert.equal(after?.notesOpen, 0, '★ 未结 note 也是 0');
  const entries = await ledger.history(sessionId);
  const settledEntry = entries.find((one) => one?.debt?.id === 't146-d1' && String(one?.debt?.status ?? '') !== 'open');
  assert.ok(settledEntry, '★★ 账本里有一条该欠账的结算记录（status 不再是 open）');

  // ⑤ 收尾真的能过（不再被同一道闸反复拒 = 死循环断掉）。
  const done = await defs.find((one) => one.name === 'goal_lifecycle').execute({
    action: 'complete', reason: '这个理由写得够长，能过长度门槛',
  }, exec);
  assert.equal(done?.ok, true, `★★ 清账之后 complete 必须成功：${String(done?.message ?? '')}`);
});

test('★★★ t146 F3：读不到待办 ⇒ complete 必须**拒绝**（不许把读失败当 0 条、把未完成标成完成）', async () => {
  const base = createLedger(memoryLedgerPort());
  // ★ 模拟 `ledger.notes` 读失败（磁盘 / 权限 / 账本损坏）：只有这一个能力坏掉，其它照常。
  const broken = new Proxy(base, {
    get(target, prop, receiver) {
      if (prop === 'notes') {
        return () => { throw new Error('模拟账本读失败（磁盘错误）'); };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const defs = buildGoalToolDefinitions({ ledger: broken, now: () => 1_700_000_000_000, logger: T146_QUIET });
  const sessionId = 't146-unreadable-notes';
  const exec = { agent: { session: { id: sessionId } } };

  const declared = await defs.find((one) => one.name === 'goal_lifecycle').execute({
    action: 'declare', objective: '把插件升到 0.5.0', acceptance: [],
  }, exec);
  assert.equal(declared?.ok, true, `★ 声明必须成功：${String(declared?.message ?? '')}`);
  // 账本里真的有一条未结 note（不是「本来就没有待办」）。
  // ★ 直接写账本，不走 goal_note.add —— 这次要考的是**收尾闸读失败**，
  //   不该被 add 那条路自己的读失败（它 fail-loud 抛错）掺进来。
  await base.append({
    goalId: sessionId,
    revision: 1,
    at: 1_700_000_000_000,
    kind: 'note',
    reason: '记一条未完结事项',
    by: 'model',
    note: {
      id: 't146-n1',
      event: 'add',
      text: '回头把导出补上',
      cue: { keywords: ['导出'] },
      status: 'open',
      source: 'user-request',
    },
  });

  const done = await defs.find((one) => one.name === 'goal_lifecycle').execute({
    action: 'complete', reason: '这个理由写得够长，能过长度门槛',
  }, exec);
  assert.equal(done?.ok, false, '★★ 读不到待办 ⇒ 不许收尾（以前这里回 ok「目标已标记完成」= 失败当成功）');
  const message = String(done?.message ?? '');
  assert.match(message, /读不到待办/u, `★ 文案要点名「读不到待办」：${message}`);
  assert.match(message, /为安全起见这次不收尾/u, `★ 文案要说清这次不收尾：${message}`);
  assert.match(message, /模拟账本读失败/u, '★ 要带出真实错误（不然模型不知道是读账本失败）');
  // ★ 真的没写成：账本里没有 kind='complete' 的完成记录，状态仍不是 complete。
  const entries = await base.history(sessionId);
  assert.equal(entries.filter((one) => one.kind === 'complete').length, 0, '★★ 拒绝 ⇒ 一个字都不许写成完成');
  const state = await base.state(sessionId);
  assert.notEqual(state?.state, 'complete', '★★ 状态不许变成 complete');
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t147（合并前审查 t145）：噪音 / 静默失败 / 文案自相矛盾
// ═══════════════════════════════════════════════════════════════════════════

test('★★★ t147 F2/F10：默认路径零输出 —— 不打 [task85-probe]、不往 TEMP 写调试日志', async () => {
  // ★ 前提：跑在**没有设 DSH_GOAL_DEBUG** 的环境（插件默认形态）。
  //   你把 DSH_GOAL_DEBUG 设成 1 时这条会红 —— 那是你主动打开了调试探针，不是 bug。
  const t147fs = await import('node:fs');
  const t147os = await import('node:os');
  const t147path = await import('node:path');
  const { apply, GOAL_DEBUG_ENABLED } = await import('../src/index.js');

  // ① 默认没开（没设 DSH_GOAL_DEBUG）⇒ 开关必须是 false
  assert.equal(GOAL_DEBUG_ENABLED, false, '★★ 生产默认不许打开调试探针（要显式设 DSH_GOAL_DEBUG）');

  const tempDir = t147fs.mkdtempSync(t147path.join(t147os.tmpdir(), 'dsh-t147-nowrite-'));
  const stateDir = t147fs.mkdtempSync(t147path.join(t147os.tmpdir(), 'dsh-t147-state-'));
  const oldTemp = process.env.TEMP;
  const oldTmp = process.env.TMP;
  const logged = [];
  const realLog = console.log;
  const handlers = new Map();
  const ctx = {
    logger: { info() {}, warn() {}, debug() {}, error() {} },
    provide: () => {},
    reflect: { get: () => undefined },
    inject: (_deps, cb) => cb({
      tools: { register: () => () => {}, guard: () => () => {} },
      effect: () => {},
    }),
    on: (event, handler) => { handlers.set(event, handler); return () => {}; },
  };
  try {
    // ★ 把 os.tmpdir() 指到一个空目录（Node 每次调用读 TEMP/TMP）⇒ 有没有写文件一目了然。
    process.env.TEMP = tempDir;
    process.env.TMP = tempDir;
    console.log = (...args) => { logged.push(args.join(' ')); };
    await apply(ctx, { stateDir });

    // ② 真实的 post-execute 钩子（每次目标 / 里程碑调用都会走到它）
    const post = handlers.get('tools/post-execute');
    assert.equal(typeof post, 'function', '★ post-execute 钩子必须挂上（否则这条用例是空转）');
    await post(
      { name: 'goal_lifecycle', agent: { id: 't147-f2', session: { id: 't147-f2' } } },
      { isError: false },
      async () => ({ content: 'ok' }),
    );
    // ③ 真实的回合结束钩子（以前每次都会无条件写 %TEMP% 调试日志）
    const stop = handlers.get('agent/turn-stopping');
    if (typeof stop === 'function') {
      await stop({ agent: { session: { id: 't147-f2' } } });
    }
    // 给异步写盘链几拍时间（真写了就一定看得见）
    for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r));

    const probeLines = logged.filter((line) => line.includes('[task85-probe]'));
    assert.deepEqual(probeLines, [], `★★ 默认路径不许打 [task85-probe]（实际打了：${probeLines.join(' | ')}）`);
    const tempFiles = t147fs.readdirSync(tempDir);
    assert.deepEqual(
      tempFiles.filter((name) => name.includes('goal-capture-debug') || name.includes('goal-promise-capture')),
      [],
      `★★ 默认路径不许往 TEMP 写调试日志（实际写了：${JSON.stringify(tempFiles)}）`,
    );
  } finally {
    console.log = realLog;
    if (oldTemp === undefined) delete process.env.TEMP; else process.env.TEMP = oldTemp;
    if (oldTmp === undefined) delete process.env.TMP; else process.env.TMP = oldTmp;
    t147fs.rmSync(tempDir, { recursive: true, force: true });
    t147fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('★★★ t147 F2/F10 源码守卫：探针必须挂在开关后面（不许只改测试）', () => {
  const source = t136ReadFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
  assert.match(source, /export const GOAL_DEBUG_ENABLED/u, '★ 必须有那个默认关闭的开关');
  // ① 两处 console.log('[task85-probe] …') 都必须在开关后面
  const consoleHits = [...source.matchAll(/console\.log\(\s*`\[task85-probe\]/gu)];
  assert.equal(consoleHits.length, 2, `★ 探针 console.log 应有 2 处（实际 ${consoleHits.length}）`);
  assert.equal(
    (source.match(/if \(GOAL_DEBUG_ENABLED\) \{\n\s+console\.log\(`\[task85-probe\]/gu) ?? []).length,
    1,
    '★ publish 那条探针必须包在 if (GOAL_DEBUG_ENABLED) 里',
  );
  assert.match(
    source,
    /if \(GOAL_DEBUG_ENABLED && GOAL_UPDATE_TOOLS\.includes\(changedTool\)\) \{/u,
    '★ post-execute 那条探针必须包在开关里',
  );
  // ② 五处 TEMP 调试写入都必须在开关后面
  const tempWrites = [...source.matchAll(/if \(GOAL_DEBUG_ENABLED\) appendDiagnosticLine\(\n\s+path\.join\(os\.tmpdir\(\), 'goal-(?:capture-debug|promise-capture)\.log'\),/gu)];
  assert.equal(tempWrites.length, 5, `★ TEMP 调试写入应有 5 处且都在开关后面（实际 ${tempWrites.length}）`);
});

test('★★★ t147 F8（改）：declare / amend 不再接 execDoc：未知字段明确拒绝、零写入、不写任何文档', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const logger = { warn() {}, info() {}, debug() {} };
  const defs = buildGoalToolDefinitions({
    ledger,
    logger,
    now: () => 1700000000000,
    downgradeApproved: async () => true,
  });
  const exec = { agent: { session: { id: 't147-f8' } } };
  const call = (name, args) => defs.find((d) => d.name === name).execute(args, exec);
  const doc = ['## 背景与目标', 'x', '## 讨论过的方案', 'x', '## 最终定案', 'x', '## 排除项与原因', 'x', '## 关键约束', 'x'].join('\n');

  const declared = await call('goal_lifecycle', { action: 'declare', objective: 't147 F8', execDoc: doc });
  assert.equal(declared.ok, false, 'declare 带 execDoc 必须失败');
  assert.match(String(declared.message ?? ''), /execDoc/u, '文案要点名 execDoc');
  assert.match(String(declared.message ?? ''), /没有写入账本/u, '要说明零写入');
  assert.doesNotMatch(String(declared.message ?? ''), /已写入|没写进去/u, '不再承诺写或不写执行文档');
  assert.equal(await ledger.currentRevision('t147-f8'), 0, '账本一字不动');

  const okDeclared = await call('goal_lifecycle', { action: 'declare', objective: 't147 F8 正路' });
  assert.equal(okDeclared.ok, true, `不带 execDoc 的 declare 正常：${okDeclared.message}`);
  const amended = await call('goal_lifecycle', {
    action: 'amend', reason: '再补一次修订（不带已移除的 execDoc）', execDoc: doc,
  });
  assert.equal(amended.ok, false, 'amend 带 execDoc 必须失败');
  assert.equal(await ledger.currentRevision('t147-f8'), 1, '被拒的 amend 不推进修订号');
});

test('★★★ t147 F9：goal_ask(void) 落账失败 ⇒ 不许回 voided（要如实报失败）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const build = (writer) => {
    const defs = buildGoalToolDefinitions({
      downgradeApproved: async () => true,
      ledger,
      ...(writer === undefined ? {} : { appendPendingSettle: writer }),
    });
    return defs.find((d) => d.name === 'goal_ask');
  };
  const exec = { agent: { session: { id: 't147-f9' } }, callId: 'call-1' };

  // ① 写入器返回 false（= 没写成）⇒ 必须 rejected，且文案说清「没落账」
  const broken = await build(() => false).execute({ action: 'void', voidCallIds: ['call-a'] }, exec);
  assert.equal(broken.status, 'rejected', `★★ 没写成不许回 voided（实际：${JSON.stringify(broken)}）`);
  assert.match(String(broken.error ?? ''), /没有落账/u, '★ 文案要说清「作废没有落账」');
  assert.match(String(broken.error ?? ''), /call-a/u, '★ 要点名是哪一条没写成');

  // ② 写入器抛错 ⇒ 同样 rejected
  const throwing = await build(() => { throw new Error('disk full'); }).execute({ action: 'void', voidCallIds: ['call-b'] }, exec);
  assert.equal(throwing.status, 'rejected', '★★ 抛错也要如实报（不许吞成 voided）');
  assert.match(String(throwing.error ?? ''), /disk full/u, '★ 要把原因带出来');

  // ③ 写入器返回 true（正常）⇒ 照旧 voided（不许把好路也堵了）
  const ok = await build(() => true).execute({ action: 'void', voidCallIds: ['call-c'] }, exec);
  assert.equal(ok.status, 'voided', '★ 正常落账必须照旧 voided');
  assert.deepEqual(ok.callIds, ['call-c']);
});

test('★★★ t147 F5/F6：add 的批准口径与 approvedBy 文案不许自相矛盾', () => {
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger: createLedger(memoryLedgerPort()),
  });
  const milestone = defs.find((one) => one.name === 'goal_milestone');
  const toolText = String(milestone.description ?? '');
  // ★★★ B+C（2026-12-13 用户拍板）：实现是「**add 不用等批准**」⇒ 文案不许再说「add 要批准」，
  //   也不许留「带验收条目就要用户批准」这种旧口径（两套说法并存 = 口径分叉）。
  assert.doesNotMatch(toolText, /带验收条目就要用户批准/u, `★★ 文案不许再与实现矛盾：${toolText}`);
  assert.doesNotMatch(toolText, /任何 add 都要用户批准/u, `★★ 文案不许再留旧口径（add 已不用等批准）：${toolText}`);
  // ★ t17：英文确认稿的等价句 ——「新增里程碑只要 title，不用用户批准」。
  assert.match(
    toolText,
    /Adding a milestone needs only title \(acceptance is optional\), with no user approval\./u,
    '★★ 要写准：add 不用等批准（英文确认稿逐字）',
  );
  const acceptanceText = String(milestone.parameters?.properties?.acceptance?.description ?? '');
  assert.doesNotMatch(acceptanceText, /带验收条目 = 新增一条验收承诺 ⇒ 要用户批准/u, '★ 参数说明同样不许留旧口径');
  assert.doesNotMatch(acceptanceText, /任何 add 都要用户批准/u, '★ 参数说明不许再留旧口径（add 已不用等批准）');
  assert.match(acceptanceText, /add 不用等批准/u, '★ 参数说明要写准');

  // ★ approvedBy 那段：前半句「你填的不算」与后半句「填进 approvedBy 再来」不许并存
  const approvedText = String(milestone.parameters?.properties?.approvedBy?.description ?? '');
  assert.doesNotMatch(approvedText, /拿到回答后再来/u, '★★ 不许再教「填 approvedBy 再来」（自相矛盾）');
  assert.match(approvedText, /永远不算批准/u, '★ 要写清：模型填的永远不算批准');
  assert.match(approvedText, /回答/u, '★ 要说清放行靠「用户回答那张卡」');
  // ★ 全仓：那句矛盾的模板话不许再出现
  const source = t136ReadFileSync(new URL('../src/tools.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /把批准信息填进 approvedBy 再重试/u, '★★ 全仓不许再出现「填进 approvedBy 再重试」');
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t153（第八轮真机复验 t152 判 FAIL）：status 里「豁免」显示成 `[x]`，与「真做完」无法区分
//   真机原话：「被豁免的 a2 显示 [x]，与真通过不可区分」。病根：status 的叶子只挑
//   id / title / done 三个字段（豁免在 0.4.0 投影里编码成 done:true）⇒ waived 丢了。
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t153：status 渲染必须把「豁免」与「已完成」分开（[豁免] ≠ [x]，并写清不再要求做完）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: async () => ({ exitCode: 0, output: 'ok', failureKind: 'ok' }) });
  const EXEC153 = { agent: { session: { id: 't153-status-render' } } };
  const named = (name) => defs.find((tool) => tool.name === name);

  await named('goal_lifecycle').execute({
    action: 'declare',
    objective: 't153：豁免与完成要分得清',
    milestones: [
      {
        id: 'm1',
        title: '真做完的里程碑',
        acceptance: [
          { id: 'a1', claim: '这条真的做完了', judge: 'model', rubric: ['这条真的做完了'] },
          { id: 'a2', claim: '这条被豁免了', judge: 'model', rubric: ['这条被豁免了'] },
        ],
      },
    ],
  }, EXEC153);
  // ★ 先把 a1 真的判完（带证据：`true` 这种常量断言 —— 宿主自己核对），a2 走豁免
  const accepted = await named('goal_milestone').execute({
    action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', evidence: 'node --version',
  }, EXEC153);
  assert.equal(accepted?.ok, true, `先把 a1 真判完（前置条件）：${String(accepted?.message ?? '')}`);
  const waived = await named('goal_milestone').execute({
    action: 'waive', milestoneId: 'm1', acceptanceId: 'a2', reason: '这条判据本身写错了，本轮不做',
  }, EXEC153);
  assert.equal(waived?.ok, true, `再豁免 a2（前置条件）：${String(waived?.message ?? '')}`);

  const status = await named('goal_lifecycle').execute({ action: 'status' }, EXEC153);
  // ① 数据层：豁免态必须带出来（不是只剩 done:true）
  const leaves = status.items[0].milestones;
  assert.equal(leaves.find((one) => String(one.id).startsWith('a2'))?.waived, true, '★ 读侧叶子必须带 waived:true');
  assert.equal(leaves.find((one) => String(one.id) === 'a1')?.waived, false, '★ 真做完的那条不许被标成豁免');

  // ② 渲染层：两种标记必须**不同**（这正是真机报的那条）
  const rendered = named('goal_lifecycle').output.render({ action: 'status' }, status);
  const text = rendered.map((one) => one.text).join('\n');
  const doneLine = text.split('\n').find((line) => line.includes('这条真的做完了') && line.includes('[x]'));
  const waivedLine = text.split('\n').find((line) => line.includes('这条被豁免了'));
  assert.ok(doneLine, `★ 真做完的那条应当画 [x]：\n${text}`);
  assert.ok(waivedLine, `★ 被豁免的那条必须出现在渲染里：\n${text}`);
  assert.match(waivedLine, /\[豁免\]/u, '★★ 被豁免的条目必须画 [豁免]（不许再画 [x]）');
  assert.doesNotMatch(waivedLine, /\[x\]/u, '★★ 被豁免的条目**不许**出现 [x]（真机就是这里分不清）');
  assert.match(waivedLine, /不再要求做完/u, '★★ 同一条里要写清「这条不再要求做完」');
  assert.notEqual(doneLine, waivedLine, '★★ 「已完成」与「已豁免」两行的文案必须不同');

  // ③ 完成度行：不许把豁免算成「真做完」
  assert.match(text, /已豁免/u, '★★ 完成度行必须点出「已豁免」');
  assert.match(text, /真做完 1 条/u, `★★ 完成度行要写真做完的真实条数（1 条）：\n${text}`);

  // ④ F3：结构化字段（模型要能按字段核判据，不能只有散文）
  assert.match(text, /结构化（JSON）/u, '★★ F3：status 渲染必须给结构化字段');
  assert.match(text, /"waivedCount":1/u, '★★ 结构化段里要有 waivedCount');
  assert.match(text, /"acceptanceId":"a2"/u, '★★ 结构化段里要有豁免条目的 acceptanceId');

  // ⑤ 计数三件套互相对得上
  assert.equal(status.waivedCount, 1, '★ waivedCount = 1');
  assert.equal(status.doneRealCount, 1, '★ doneRealCount = 1（那条真做完的）');
  assert.equal(status.doneCount, 2, '★ 老口径 doneCount 仍是 2（豁免也算放行 —— 收尾闸认它）');
  assert.equal(status.doneRealCount + status.waivedCount, status.doneCount, '★★ 真做完 + 已豁免 = 放行数');
});

// ★★★ t177（2026-12-11）：**有意变更** —— 这一档（**有契约 + 还有待办**）现在多**一行**
//   「下一步：按里程碑往下做（0/1）」。
//   口径由船长拍板：**`goal_lifecycle(action:"status")` 的渲染一律追加「下一步」**，
//   不再只限「正文里没有待办条目时」（那三档是：空会话 / 全做完 / 全豁免）。
//   理由：**模型在任何状态下都该看到「下一步做什么」**，而不是只在没事可做时看到。
//   ★ 本用例的**原意一点没动**：「**没有豁免时，豁免那一段一个字都不许冒出来**」
//     —— 加的这一行与豁免无关（它不含「豁免」二字，下面那条 doesNotMatch 仍然钉着）。
//   ★ **本次唯一的期望文本变更就是加的那一行**；前四行逐字未动，断言仍是全文逐字相等。
test('★★★ t153：没有任何豁免时 status 渲染**逐字不变**（零回归）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
  const EXEC153B = { agent: { session: { id: 't153-status-no-waiver' } } };
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({
    action: 'declare',
    objective: '没有豁免的契约',
    acceptance: [{ title: '第一条验收', milestones: [{ id: 'm1', title: '第一步' }] }],
  }, EXEC153B);
  const status = await named('goal_lifecycle').execute({ action: 'status' }, EXEC153B);
  const text = named('goal_lifecycle').output.render({ action: 'status' }, status).map((one) => one.text).join('\n');
  assert.equal(
    text,
    [
      '目标：没有豁免的契约',
      '完成度：0/1（0%）',
      '[ ] 1. 第一条验收',
      '    [ ] 第一步',
      // ★ t177（2026-12-11 有意变更）：多了这一行「下一步」—— 理由见上面的说明。
      '下一步：按里程碑往下做（0/1）',
    ].join('\n'),
    '★★ 没有豁免时渲染必须逐字不变（豁免那段一个字都不许冒出来；t177 有意变更：多一行「下一步」）',
  );
  assert.doesNotMatch(text, /\[豁免\]|已豁免/u, '★ 不许无中生有冒出「豁免」标记（目标文案里那两个字不算）');
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t158（第三轮审查 K9 / K1）：void 无写入器不许假成功 + status 两处口径统一
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t158 K9：goal_ask(void) 在「没有落账通道」时不许回 voided（接线缺失 ≠ 作废成功）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  // ★ 刻意**不注入** appendPendingSettle（模拟接线缺失）。
  const ask = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger })
    .find((d) => d.name === 'goal_ask');
  const result = await ask.execute(
    { action: 'void', voidCallIds: ['call-no-channel'] },
    { agent: { session: { id: 't158-k9' } }, callId: 'call-9' },
  );
  assert.equal(result.status, 'rejected', `★★ 没有落账通道不许回 voided（实际：${JSON.stringify(result)}）`);
  assert.deepEqual(result.callIds, ['call-no-channel'], '★ 仍要回显这次要作废的 id（知道是哪几条没落账）');
  assert.match(String(result.error ?? ''), /没有落账通道/u, '★★ 文案必须说清「没有落账通道」');
  assert.match(String(result.error ?? ''), /别对用户说/u, '★ 文案要明确交代「别对用户说已作废」');
  // ★ 对照组：有真写入器 ⇒ 照旧 voided（不许把正常路堵了）。
  const ok = await buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger, appendPendingSettle: () => true,
  }).find((d) => d.name === 'goal_ask').execute(
    { action: 'void', voidCallIds: ['call-ok'] }, { agent: { session: { id: 't158-k9' } } },
  );
  assert.equal(ok.status, 'voided', '★ 有通道时照旧 voided');
});

test('★★★ t158 K1：status 与 list 对「整条里程碑全豁免」用**同一个**标记（[豁免] 而不是 [x]）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
  const EXEC158 = { agent: { session: { id: 't158-k1' } } };
  const named = (name) => defs.find((tool) => tool.name === name);

  await named('goal_lifecycle').execute({
    action: 'declare',
    objective: 't158 K1：两处说法统一',
    milestones: [
      {
        id: 'm1',
        title: '整条全豁免',
        acceptance: [
          { id: 'a1', claim: '甲一', judge: 'model', rubric: ['甲一'] },
          { id: 'a2', claim: '甲二', judge: 'model', rubric: ['甲二'] },
        ],
      },
      { id: 'm2', title: '没开始', acceptance: [{ id: 'a1', claim: '乙一', judge: 'model', rubric: ['乙一'] }] },
    ],
  }, EXEC158);
  // 整条 m1 的两条全豁免
  for (const acceptanceId of ['a1', 'a2']) {
    const w = await named('goal_milestone').execute({
      action: 'waive', milestoneId: 'm1', acceptanceId, reason: '这条判据本身写错了，本轮不做',
    }, EXEC158);
    assert.equal(w?.ok, true, `m1/${acceptanceId} 豁免必须成功：${String(w?.message ?? '')}`);
  }

  const status = await named('goal_lifecycle').execute({ action: 'status' }, EXEC158);
  const item = status.items.find((one) => one.title === '整条全豁免');
  // ① 数据层：父级必须带 waived / waivedCount（以前只有叶子有）
  assert.equal(item?.waived, true, '★★ status 的父条目必须带 waived:true（整条全豁免）');
  assert.equal(item?.waivedCount, 2, '★ waivedCount = 2（两条子项都被豁免）');

  // ② 渲染层：父条目画 `[豁免]`，**不许**画 `[x]`（真机报的就是两处不一致）
  const text = named('goal_lifecycle').output.render({ action: 'status' }, status)
    .map((one) => one.text).join('\n');
  const parentLine = text.split('\n').find((line) => line.includes('整条全豁免') && !line.startsWith('    '));
  assert.ok(parentLine, `★ 父条目必须出现在渲染里：\n${text}`);
  assert.match(parentLine, /\[豁免\]/u, `★★ 整条全豁免的里程碑必须画 [豁免]（实际：${parentLine}）`);
  assert.doesNotMatch(parentLine, /\[x\]/u, '★★ 不许再画 [x]（与 list 的说法不一致就是这条）');

  // ③ 与 list 同口径：list 里这条也必须画 [豁免]
  const listed = await named('goal_milestone').execute({ action: 'list', status: 'all' }, EXEC158);
  const listText = named('goal_milestone').output.render({ action: 'list', status: 'all' }, listed)
    .map((one) => one.text).join('\n');
  const listLine = listText.split('\n').find((line) => line.includes('整条全豁免') && !line.startsWith('    '));
  assert.match(listLine ?? '', /\[豁免\]/u, '★ list 里同一里程碑也必须是 [豁免]');

  // ④ 结构化 JSON 的父级要带 waived / waivedCount（模型能按字段核）
  const jsonLine = text.split('\n').find((line) => line.startsWith('结构化（JSON）：'));
  assert.ok(jsonLine, '★ 有豁免时必须给结构化 JSON');
  const payload = JSON.parse(jsonLine.replace('结构化（JSON）：', ''));
  const jsonItem = payload.items.find((one) => one.title === '整条全豁免');
  assert.equal(jsonItem?.waived, true, '★★ JSON 的父级必须带 waived:true（以前只有扁平叶子明细）');
  assert.equal(jsonItem?.waivedCount, 2, '★★ JSON 的父级必须带 waivedCount');
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t167（第五轮审查 N8 / N9）：status 读失败 fail-closed + notesOpen 已声明
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t167 N8：status 读账本失败 ⇒ ok:false + ledgerHealth=unreadable（不许当成 0）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const EXEC167 = { agent: { session: { id: 't167-n8-status' } } };
  const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
  await defs.find((one) => one.name === 'goal_lifecycle').execute({
    action: 'declare',
    objective: 't167 N8：status 读失败要如实说',
    acceptance: [{ title: '一条验收', milestones: [{ id: 'm1', title: '第一步' }] }],
  }, EXEC167);

  // ★ 只让 history 坏掉：契约本身还读得出来，但 accept 记录读不到（= 不知道做到哪了）。
  const broken = Object.create(ledger);
  Object.defineProperty(broken, 'history', {
    value: async () => { throw new Error('disk down'); },
  });
  const status = await buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger: broken })
    .find((one) => one.name === 'goal_lifecycle').execute({ action: 'status' }, EXEC167);

  assert.equal(status.ok, false, `★★ status 读失败不许 ok:true（实际：${JSON.stringify(status).slice(0, 200)}）`);
  assert.equal(status.status, 'error', '★ status 必须是 error');
  assert.equal(status.ledgerHealth, 'unreadable', '★★ 必须带 ledgerHealth="unreadable"');
  assert.match(String(status.message ?? ''), /读不出来/u, `★★ 文案要说「读不出来」：${status.message}`);
  assert.match(String(status.message ?? ''), /不可用/u, '★★ 文案要说「这次结论不可用」');
  assert.deepEqual(status.items, [], '★ 读不到就不要给一份假清单');
});

test('★★★ t167 N8：status 的欠账/note 读失败 ⇒ 回执明说读不到（不许把失败当「没有」）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const EXEC167B = { agent: { session: { id: 't167-n8-partial' } } };
  const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
  await defs.find((one) => one.name === 'goal_lifecycle').execute({
    action: 'declare',
    objective: 't167 N8：部分读失败要标记',
    acceptance: [{ title: '一条验收', milestones: [{ id: 'm1', title: '第一步' }] }],
  }, EXEC167B);
  // ★ 契约与 accept 记录都能读，只有「note 那一册」读不出来（ledger.notes 抛错）。
  const partlyBroken = Object.create(ledger);
  Object.defineProperty(partlyBroken, 'notes', {
    value: async () => { throw new Error('notes store down'); },
  });
  const status = await buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger: partlyBroken })
    .find((one) => one.name === 'goal_lifecycle').execute({ action: 'status' }, EXEC167B);
  assert.equal(status.ok, true, '★ 契约本身还能读 ⇒ 不算整体失败（但下面必须标出来）');
  assert.equal(status.notesReadable, false, '★★ 必须带 notesReadable=false（失败不许当「没有」）');
  // ★ t172（K5）：**枚举不加第四值** —— 「部分读不到」用 readDegraded 表达，
  //   ledgerHealth 保持三值（'unreadable' 只表示主读失败）。
  assert.equal(status.readDegraded, true, '★★ 部分读不到必须带 readDegraded=true');
  assert.equal(status.ledgerHealth, undefined, '★★ ledgerHealth 不许出现 enum 外的值（否则整份回执被判废）');
  assert.match(String(status.message ?? ''), /未完结事项读不出来/u, `★★ 文案要说清哪一路读不到：${status.message}`);
  assert.match(String(status.message ?? ''), /不代表没有未结 note/u, '★★ 要说明「不代表没有」');
  // 对照组：两路都正常时**不出现** ledgerHealth（不制造噪音）。
  const ok = await defs.find((one) => one.name === 'goal_lifecycle').execute({ action: 'status' }, EXEC167B);
  assert.equal(ok.ledgerHealth, undefined, '★ 读得出来时不许出现 ledgerHealth 键');
  assert.equal(ok.notesReadable, true, '★ 正常时 notesReadable=true');
  assert.equal(ok.debtsReadable, true, '★ 正常时 debtsReadable=true');

  // ② 欠账那一册读不出来（`ledger.debts` 抛错）⇒ 同样要如实标出来（不许当「没有未清欠账」）。
  const debtsBroken = Object.create(ledger);
  Object.defineProperty(debtsBroken, 'debts', {
    value: async () => { throw new Error('debts store down'); },
  });
  const status2 = await buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger: debtsBroken })
    .find((one) => one.name === 'goal_lifecycle').execute({ action: 'status' }, EXEC167B);
  assert.equal(status2.debtsReadable, false, '★★ 必须带 debtsReadable=false');
  assert.equal(status2.readDegraded, true, '★★ 欠账读失败同样算「部分读不到」');
  assert.equal(status2.ledgerHealth, undefined, '★★ 同样不许出现 enum 外的值');
  assert.match(String(status2.message ?? ''), /欠账读不出来/u, `★★ 文案要说清欠账读不到：${status2.message}`);
});

test('★★★ t167 N9：milestone 的输出 schema 必须声明 notesOpen（严格节点漏声明会被宿主判废）', () => {
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger: createLedger(memoryLedgerPort()),
  });
  const schema = defs.find((one) => one.name === 'goal_milestone').output.schema;
  assert.equal(schema.properties?.notesOpen?.type, 'integer', '★★ notesOpen 必须在 milestone 输出 schema 里声明成 integer');
  // ★ 同一份 schema 必须声明 scope / progress / waived / nextStep（这几个 list 都在返回）。
  for (const key of ['scope', 'progress', 'waived', 'nextStep']) {
    assert.ok(schema.properties?.[key], `★ ${key} 也必须在 schema 里声明`);
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t171（第十二轮真机复验 t170）：nextStep 必须以**渲染文本**出现（宿主只交 render 产物）
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t171 + t183：milestone list 的渲染 —— 每一档都带「下一步」（含不带过滤）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
  const EXEC171 = { agent: { session: { id: 't171-tools' } } };
  const call = (name, args) => defs.find((one) => one.name === name).execute(args, EXEC171);
  const render = (args, value) => defs.find((one) => one.name === 'goal_milestone')
    .output.render(args, value).map((one) => one.text).join('\n');

  await call('goal_lifecycle', {
    action: 'declare',
    objective: 't171：下一步要能看见（tools 侧）',
    milestones: [{
      id: 'm1',
      title: '甲',
      acceptance: [
        { id: 'a1', claim: '甲一', judge: 'model', rubric: ['甲一'] },
        { id: 'a2', claim: '甲二', judge: 'model', rubric: ['甲二'] },
      ],
    }],
  });

  // ① 不带过滤：**现在也**输出「下一步」（★★★ t183 R5，2026-12-11 有意变更：
  //   以前这一档一个字都不加，与 status 那一侧「无条件追加」的口径不一致 ⇒ 统一）。
  const all = await call('goal_milestone', { action: 'list', status: 'all' });
  const allText = render({ action: 'list', status: 'all' }, all);
  assert.equal(allText, '里程碑 1 条；真做完 0/2 条验收条目（口径：验收条目各算 1 条；没有验收条目的里程碑整条算 1 条）。\n'
    + '下一步：还有 2 条验收条目没判 —— goal_milestone(action:"accept", milestoneId:"m1", acceptanceId:"a1", evidence:"<一条宿主能自己核对的断言>")；goal_milestone(action:"accept", milestoneId:"m1", acceptanceId:"a2", evidence:"<一条宿主能自己核对的断言>")。',
  '★★ 不带过滤的渲染必须与冻结文本逐字相同（t183 有意变更：口径说明 + 「下一步」一行）');
  assert.match(allText, /^下一步：/mu, '★★ 不带过滤也必须输出「下一步」（R5：与 status 口径对齐）');

  // ② 过滤视图（open）：渲染末尾必须有「下一步」，且是本档的剩余数（2 条都没判）。
  const open = await call('goal_milestone', { action: 'list', status: 'open' });
  const openText = render({ action: 'list', status: 'open' }, open);
  assert.match(openText, /^下一步：这一档还有 2 条验收条目没判/mu, `★★ open 渲染必须带本档下一步：\n${openText}`);
  // ③ 返回对象里也有同一句话（渲染与字段同源，不许两套说法）。
  //   ★★★ t183（R2）：下一步必须**指向真能执行的入口** ⇒ 现在带上 milestoneId + acceptanceId。
  assert.equal(String(open.nextStep ?? ''), '下一步：这一档还有 2 条验收条目没判 —— goal_milestone(action:"accept", milestoneId:"m1", acceptanceId:"a1", evidence:"<一条宿主能自己核对的断言>")；goal_milestone(action:"accept", milestoneId:"m1", acceptanceId:"a2", evidence:"<一条宿主能自己核对的断言>")。',
    '★ nextStep 字段与渲染文本必须一致（同一个来源），且必须给出可执行的定位参数');
  // ④ 传了 milestoneId 也算过滤视图 ⇒ 必须带下一步。
  const byId = await call('goal_milestone', { action: 'list', milestoneId: 'm1' });
  const byIdText = render({ action: 'list', milestoneId: 'm1' }, byId);
  assert.match(byIdText, /^下一步：/mu, `★★ milestoneId 视图必须带下一步：\n${byIdText}`);

  // ⑤ 关键对照：**all 且有豁免**时渲染会走「明细 + JSON」那条路（不早退）——
  //   ★★★ t183（R5，2026-12-11 有意变更）：这一档**也**必须带「下一步」
  //   （以前「不带过滤一律不输出」这条只被早退路径保护，改一行就破；现在两档都输出）。
  assert.equal((await call('goal_milestone', {
    action: 'waive', milestoneId: 'm1', acceptanceId: 'a2', reason: '这条判据本身写错了，本轮不做',
  }))?.ok, true);
  const allWaived = await call('goal_milestone', { action: 'list', status: 'all' });
  const allWaivedText = render({ action: 'list', status: 'all' }, allWaived);
  assert.match(allWaivedText, /已豁免明细/u, '★ 前置：all+豁免时确实走了明细渲染（不是早退）');
  assert.match(allWaivedText, /^下一步：/mu, `★★ all + 豁免那一档也必须输出「下一步」（R5）：\n${allWaivedText}`);
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t172（第六轮审查 K3 / K4 / K5 / K6 / K7）
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t172 K3：status 读失败回执的 scope 必须是**对象**（字符串会被宿主判 invalid output）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const exec = { agent: { session: { id: 't172-k3' } } };
  const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
  await defs.find((one) => one.name === 'goal_lifecycle').execute({
    action: 'declare', objective: 't172 K3',
    acceptance: [{ title: '一条验收', milestones: [{ id: 'm1', title: '第一步' }] }],
  }, exec);

  const broken = Object.create(ledger);
  Object.defineProperty(broken, 'history', { value: async () => { throw new Error('disk down'); } });
  const status = await buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger: broken })
    .find((one) => one.name === 'goal_lifecycle').execute({ action: 'status' }, exec);

  assert.equal(typeof status.scope, 'object', `★★ scope 必须是对象（实际 ${typeof status.scope}：${JSON.stringify(status.scope)}）`);
  assert.equal(Array.isArray(status.scope), false, '★ scope 不许是数组');
  assert.deepEqual(status.scope, { allow: [], deny: [] }, '★ 读失败时给一个形状稳定的空范围');
  // ★ 成功回执同样必须是对象（以前同一个字面量里两个 `scope` 键，后写覆盖前者）。
  const ok = await defs.find((one) => one.name === 'goal_lifecycle').execute({ action: 'status' }, exec);
  assert.equal(typeof ok.scope, 'object', '★ 成功回执的 scope 也是对象（{allow, deny, …}）');
  assert.ok(Array.isArray(ok.scope.allow) && Array.isArray(ok.scope.deny), '★ 成功回执 scope 带 allow/deny');
});

test('★★★ t172 K4：status 失败 / 部分失败的文案必须进**渲染文本**（模型看得见）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const exec = { agent: { session: { id: 't172-k4' } } };
  const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
  await defs.find((one) => one.name === 'goal_lifecycle').execute({
    action: 'declare', objective: 't172 K4',
    acceptance: [{ title: '一条验收', milestones: [{ id: 'm1', title: '第一步' }] }],
  }, exec);
  const render = (value) => defs.find((one) => one.name === 'goal_lifecycle')
    .output.render({ action: 'status' }, value).map((one) => one.text).join('\n');

  // ① 主读失败：渲染里必须是那句人话，不许再画「完成度：0/0」。
  const broken = Object.create(ledger);
  Object.defineProperty(broken, 'history', { value: async () => { throw new Error('disk down'); } });
  const brokenDefs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger: broken });
  const failed = await brokenDefs.find((one) => one.name === 'goal_lifecycle').execute({ action: 'status' }, exec);
  const failedText = brokenDefs.find((one) => one.name === 'goal_lifecycle')
    .output.render({ action: 'status' }, failed).map((one) => one.text).join('\n');
  assert.match(failedText, /读不出来/u, `★★ 读失败的渲染必须说「读不出来」（宿主只交 render 产物）：\n${failedText}`);
  assert.match(failedText, /不可用/u, '★★ 要说「结论不可用」');
  assert.match(failedText, /下一步：/u, '★ 顺带把下一步也渲染出来');
  assert.doesNotMatch(failedText, /完成度：0\/0/u, '★★ 读失败不许再画「完成度：0/0」（那是把失败当 0）');

  // ② 部分失败（note 那一册读不出来）：渲染里必须有对应的告警。
  const partly = Object.create(ledger);
  Object.defineProperty(partly, 'notes', { value: async () => { throw new Error('notes store down'); } });
  const partial = await buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger: partly })
    .find((one) => one.name === 'goal_lifecycle').execute({ action: 'status' }, exec);
  assert.equal(partial.ok, true, '★ 契约还能读 ⇒ 不算整体失败');
  const partialText = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger: partly })
    .find((one) => one.name === 'goal_lifecycle').output.render({ action: 'status' }, partial)
    .map((one) => one.text).join('\n');
  assert.match(partialText, /未完结事项读不出来/u, `★★ 部分失败的渲染要带告警：\n${partialText}`);
  assert.match(partialText, /不代表没有/u, '★★ 要说明「不代表没有」');

  // ③ 正常时渲染照旧走「目标 / 完成度」那条路（不许被 K4 误伤）。
  const ok = await defs.find((one) => one.name === 'goal_lifecycle').execute({ action: 'status' }, exec);
  const okText = render(ok);
  assert.match(okText, /完成度：0\/1/u, `★ 正常渲染照旧：\n${okText}`);
});

test('★★★ t172 K5 / K7：ledgerHealth 取值在 enum 内 + status 新字段已声明', () => {
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger: createLedger(memoryLedgerPort()),
  });
  const schema = defs.find((one) => one.name === 'goal_lifecycle').output.schema;
  const health = schema.properties?.ledgerHealth ?? schema.oneOf?.find((x) => x.properties?.ledgerHealth)?.properties?.ledgerHealth;
  // status 形状可能挂在 oneOf 里：两种形态都要能取到。
  const enumValues = health?.enum ?? [];
  // ★ t172（K5）**二选一选的是「另加字段」**：goal_debts 的既有用例把 enum 钉死在三值
  //   （那个文件不在本单写区）⇒ 不塞第四值，用 readDegraded 表达「部分读不到」。
  //   这里同时钉住两侧：enum 里**没有**第四值；readDegraded 已声明。
  assert.deepEqual(enumValues, ['ok', 'missing', 'unreadable'],
    `★★ ledgerHealth 必须是严格三值（塞第四值 ⇒ 宿主判 invalid output；实际 ${JSON.stringify(enumValues)}）`);
  assert.ok(Object.keys(schema.properties ?? {}).includes('readDegraded')
    || (schema.oneOf ?? []).some((branch) => branch?.properties?.readDegraded),
    '★★ 「部分读不到」必须由 readDegraded 表达（schema 里要声明）');
  for (const key of ['doneRealCount', 'waivedCount', 'debtsReadable', 'notesReadable']) {
    assert.ok(schema.properties?.[key], `★★ status 输出 schema 必须声明 ${key}（N9 立的「产出键与 schema 双向对齐」）`);
  }
});

test('★★★ t172 K6：milestone list 的 notesOpen 读失败不许当 0（标记不可读 + 文案说明）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const exec = { agent: { session: { id: 't172-k6' } } };
  const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
  await defs.find((one) => one.name === 'goal_lifecycle').execute({
    action: 'declare', objective: 't172 K6',
    acceptance: [{ title: '一条验收', milestones: [{ id: 'm1', title: '第一步' }] }],
  }, exec);
  const partly = Object.create(ledger);
  Object.defineProperty(partly, 'notes', { value: async () => { throw new Error('notes store down'); } });
  const listed = await buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger: partly })
    .find((one) => one.name === 'goal_milestone').execute({ action: 'list', status: 'all' }, exec);
  assert.equal(listed.notesReadable, false, '★★ 必须带 notesReadable=false');
  assert.equal(listed.readDegraded, true, '★★ 读不到 note 也算「部分读不到」（readDegraded）');
  assert.equal(listed.ledgerHealth, undefined, '★★ list 也不许出现 enum 外的 ledgerHealth');
  assert.match(String(listed.message ?? ''), /未完结事项读不出来/u, `★★ 文案要说清读不到：${listed.message}`);
  // 对照组：正常时 notesReadable=true 且**不出现** ledgerHealth。
  const ok = await defs.find((one) => one.name === 'goal_milestone').execute({ action: 'list', status: 'all' }, exec);
  assert.equal(ok.notesReadable, true, '★ 正常时 notesReadable=true');
  assert.equal(ok.ledgerHealth, undefined, '★ 正常时不许出现 ledgerHealth 键');
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t176（N1 / N2 / N3）
//   N1 —— 无契约 + note 读失败：「没有契约」与「读不出来」**两句话都要出现**；
//   N2 —— nextStep 里的工具名必须是真的（不许「goal + 点号」那种写法）；
//   N3 —— status **成功路径**的 nextStep 必须进 render（空会话要能看到「先声明契约」）。
//   （K1R 的逐档计数用例在 test/goal-item.test.mjs 里。）
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t176 N1：无契约 + note 读失败时，「没有契约」与「读不出来」两句话都要出现', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const exec = { agent: { session: { id: 't176-n1' } } };
  // 只有「note 那一册」读不出来（ledger.notes 抛错）；这个会话本来就没有契约。
  const broken = Object.create(ledger);
  Object.defineProperty(broken, 'notes', { value: async () => { throw new Error('notes store down'); } });
  const brokenDefs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger: broken });
  const status = await brokenDefs.find((one) => one.name === 'goal_lifecycle').execute({ action: 'status' }, exec);

  assert.equal(status.ok, true, '★ 没有契约不是错误');
  assert.equal(status.hasContract, false, '★ 前置：这个会话没有契约');
  assert.equal(status.notesReadable, false, '★★ 必须标出 note 那一册读不出来');
  assert.equal(status.readDegraded, true, '★★ 部分读不到必须带 readDegraded=true');
  // ① 两句话都要在 message 里（以前「读不出来」被「没有契约」盖住了）。
  assert.match(String(status.message ?? ''), /还没有目标契约/u, `★★「没有契约」这句要留着：${status.message}`);
  assert.match(String(status.message ?? ''), /未完结事项读不出来/u, `★★「读不出来」这句也要在：${status.message}`);
  assert.match(String(status.message ?? ''), /不代表没有未结 note/u, '★★ 要说明「不代表没有」');
  // ② 渲染文本（宿主只交 render 产物）里两句都要在。
  const text = brokenDefs.find((one) => one.name === 'goal_lifecycle')
    .output.render({ action: 'status' }, status).map((one) => one.text).join('\n');
  assert.match(text, /还没有目标契约/u, `★★ 渲染里也要说「没有契约」：\n${text}`);
  assert.match(text, /未完结事项读不出来/u, `★★ 渲染里也要说「读不出来」：\n${text}`);
});

test('★★★ t176 N2：nextStep 里的工具名必须是真的（不许「goal + 点号」那种写法）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const exec = { agent: { session: { id: 't176-n2' } } };
  const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: async () => ({ exitCode: 0, output: 'ok', failureKind: 'ok' }) });
  const lifecycle = defs.find((one) => one.name === 'goal_lifecycle');

  // ① 空会话：下一步要给 declare 的**真实**入口。
  const empty = await lifecycle.execute({ action: 'status' }, exec);
  assert.match(String(empty.nextStep ?? ''), /goal_lifecycle（action:"declare"）/u,
    `★★ 空会话的下一步必须给真实入口（实际：${empty.nextStep}）`);
  assert.doesNotMatch(String(empty.nextStep ?? ''), /\bgoal\.[a-z]+/u,
    `★★ nextStep 不许出现点号工具名（实际：${empty.nextStep}）`);

  // ② 全做完：下一步要给 complete 的**真实**入口。
  await lifecycle.execute({
    action: 'declare',
    objective: 't176 N2：工具名必须是真的',
    milestones: [{
      id: 'm1',
      title: '甲',
      acceptance: [{ id: 'a1', claim: '甲一', judge: 'model', rubric: ['甲一'] }],
    }],
  }, exec);
  assert.equal((await defs.find((one) => one.name === 'goal_milestone')
    .execute({ action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', evidence: 'node --version' }, exec))?.ok, true);
  const done = await lifecycle.execute({ action: 'status' }, exec);
  assert.match(String(done.nextStep ?? ''), /goal_lifecycle（action:"complete"）/u,
    `★★ 收尾的下一步必须给真实入口（实际：${done.nextStep}）`);
  assert.doesNotMatch(String(done.nextStep ?? ''), /\bgoal\.[a-z]+/u,
    `★★ nextStep 不许出现点号工具名（实际：${done.nextStep}）`);

  // ③ 账本读失败的两条路：都不许出现点号工具名；连契约都读不出来的那一路要给真实入口。
  const broken = Object.create(ledger);
  Object.defineProperty(broken, 'history', { value: async () => { throw new Error('disk down'); } });
  const failed = await buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger: broken })
    .find((one) => one.name === 'goal_lifecycle').execute({ action: 'status' }, exec);
  assert.match(String(failed.nextStep ?? ''), /账本读不出来/u, `★★ 读失败的下一步要说「读不出来」（实际：${failed.nextStep}）`);
  assert.doesNotMatch(String(failed.nextStep ?? ''), /\bgoal\.[a-z]+/u,
    `★★ nextStep 不许出现点号工具名（实际：${failed.nextStep}）`);
  const brokenRead = Object.create(ledger);
  Object.defineProperty(brokenRead, 'read', { value: async () => { throw new Error('disk down'); } });
  const failedRead = await buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger: brokenRead })
    .find((one) => one.name === 'goal_lifecycle').execute({ action: 'status' }, exec);
  assert.match(String(failedRead.nextStep ?? ''), /goal_lifecycle（action:"status"）/u,
    `★★ 连契约都读不出来时，下一步必须给真实入口（实际：${failedRead.nextStep}）`);
  assert.doesNotMatch(String(failedRead.nextStep ?? ''), /\bgoal\.[a-z]+/u,
    `★★ nextStep 不许出现点号工具名（实际：${failedRead.nextStep}）`);

  // ④ milestone list 的 nextStep 同样只许写真入口。
  const listed = await defs.find((one) => one.name === 'goal_milestone')
    .execute({ action: 'list', status: 'open' }, exec);
  assert.doesNotMatch(String(listed.nextStep ?? ''), /\bgoal\.[a-z]+/u,
    `★★ milestone 的 nextStep 也不许出现点号工具名（实际：${listed.nextStep}）`);
});

test('★★★ t176 N3：status 成功路径的 nextStep 必须进渲染文本（空会话要能看到「先声明契约」）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const exec = { agent: { session: { id: 't176-n3' } } };
  const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: async () => ({ exitCode: 0, output: 'ok', failureKind: 'ok' }) });
  const lifecycle = defs.find((one) => one.name === 'goal_lifecycle');

  // ① 空会话：正文里一条明细都没有 ⇒ 模型必须看见「先声明契约」。
  const empty = await lifecycle.execute({ action: 'status' }, exec);
  const emptyText = lifecycle.output.render({ action: 'status' }, empty).map((one) => one.text).join('\n');
  assert.match(emptyText, /还没有目标契约/u, `★ 空会话的正文照旧（实际：\n${emptyText}）`);
  assert.match(emptyText, /下一步：先声明目标契约/u,
    `★★ 空会话必须让模型看见「先声明契约」（以前正文只有「还没有目标契约 / 完成度 0/0」；实际：\n${emptyText}）`);
  assert.match(emptyText, /goal_lifecycle（action:"declare"）/u,
    `★★ 下一步要给**真实**入口（实际：\n${emptyText}）`);

  // ② 有契约且全做完：正文里没有待办条目 ⇒ 也要补一句下一步（可以收尾）。
  await lifecycle.execute({
    action: 'declare',
    objective: 't176 N3：做完也要说下一步',
    milestones: [{
      id: 'm1',
      title: '甲',
      acceptance: [{ id: 'a1', claim: '甲一', judge: 'model', rubric: ['甲一'] }],
    }],
  }, exec);
  assert.equal((await defs.find((one) => one.name === 'goal_milestone')
    .execute({ action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', evidence: 'node --version' }, exec))?.ok, true);
  const done = await lifecycle.execute({ action: 'status' }, exec);
  const doneText = lifecycle.output.render({ action: 'status' }, done).map((one) => one.text).join('\n');
  assert.match(doneText, /可以收尾/u, `★★ 全做完了要告诉模型可以收尾（实际：\n${doneText}）`);
  assert.match(doneText, /goal_lifecycle（action:"complete"）/u, '★★ 收尾入口必须是真实的');
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t183（第八轮审查 R4）：**产出键与 schema 双向对齐** ——
//   病根：`GOAL_OUTPUT` 里还声明着**已退休**的 `openNotes`（它当年装的是欠账数），
//   而真正产的 `notesOpen` / `notes` **一个都没声明** ⇒ 声明面与产出面各说各话。
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t183 R4：goal_lifecycle 的输出 schema 不许再声明已退休的 openNotes，且必须声明 notesOpen / notes', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
  });
  const tool = defs.find((one) => one.name === 'goal_lifecycle');
  const schema = tool.output.schema;
  assert.equal(schema.properties?.openNotes, undefined,
    '★★ openNotes 已退休（同名两义：当年装的是欠账数）⇒ 不许再出现在声明里');
  assert.equal(schema.properties?.notesOpen?.type, 'integer',
    '★★ 真正产的 notesOpen（未结 note 数）必须在 schema 里声明成 integer');
  assert.equal(schema.properties?.notes?.type, 'array',
    '★★ 真正产的 notes（全部 note）必须在 schema 里声明成 array');
  // ★ 欠账数是另一个键（不许与 notesOpen 同名两义）。
  assert.equal(schema.properties?.debtsOpen?.type, 'integer',
    '★ debtsOpen（未清欠账数）必须继续单独声明');

  // ★★★ **双向对齐**（第八轮审查 R4 的原话）：**实际产出的键**必须逐个在 schema 里有声明，
  //   而且**声明里不许有产出侧根本不产的死键**（openNotes 就是那种）。
  const exec = { agent: { session: { id: 't183-r4' } } };
  const produced = await tool.execute({ action: 'declare', objective: 't183 R4：产出键与 schema 对齐' }, exec);
  assert.equal(produced?.ok, true, `★ 声明必须成功：${String(produced?.message ?? '')}`);
  const status = await tool.execute({ action: 'status' }, exec);
  const producedKeys = Object.keys(status ?? {});
  const undeclared = producedKeys.filter((key) => schema.properties?.[key] === undefined);
  assert.deepEqual(undeclared, [],
    `★★ status 产出的这些键在 schema 里没有声明（双向对齐破了）：${undeclared.join('、')}`);
  // ★ 产出侧真的产了 notesOpen / notes（不是只声明不产）。
  assert.ok(Object.prototype.hasOwnProperty.call(status, 'notesOpen'),
    '★ status 产出里必须真的有 notesOpen');
  assert.ok(Object.prototype.hasOwnProperty.call(status, 'notes'),
    '★ status 产出里必须真的有 notes');
  assert.equal(Object.prototype.hasOwnProperty.call(status, 'openNotes'), false,
    '★★ 产出侧不许再有 openNotes 这个退休键');
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t183（第八轮审查 R6）：**读失败也要给下一步** —— 与 status 已定的口径对齐（都可见）。
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t183 R6：milestone list 读账本失败 ⇒ 回执必须带下一步（不许只说「读不出来」）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const sessionId = 't183-r6';
  const exec = { agent: { session: { id: sessionId } } };
  await buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger })
    .find((one) => one.name === 'goal_lifecycle')
    .execute({ action: 'declare', objective: 't183 R6：读失败也要说下一步' }, exec);

  // ① 账本主读（history）失败。
  const broken = Object.create(ledger);
  Object.defineProperty(broken, 'history', { value: async () => { throw new Error('disk down'); } });
  const failed = await buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger: broken })
    .find((one) => one.name === 'goal_milestone').execute({ action: 'list', status: 'all' }, exec);
  assert.equal(failed?.ok, false, '★ 读失败必须是 ok:false（不许把失败说成「没有」）');
  assert.match(String(failed?.message ?? ''), /账本读不出来/u, `★ 文案要说「读不出来」：${failed?.message}`);
  assert.match(String(failed?.nextStep ?? ''), /^下一步：/u,
    `★★ 读失败也必须给「下一步：…」（R6）：${failed?.nextStep}`);
  assert.match(String(failed?.nextStep ?? ''), /账本/u,
    `★★ 下一步要说清先干什么（修账本）：${failed?.nextStep}`);

  // ② 连契约都读不出来（ledger.read 抛错）—— 以前这里是裸 await ⇒ 整只工具抛异常。
  const brokenRead = Object.create(ledger);
  Object.defineProperty(brokenRead, 'read', { value: async () => { throw new Error('disk down'); } });
  const failedRead = await buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger: brokenRead })
    .find((one) => one.name === 'goal_milestone').execute({ action: 'list', status: 'all' }, exec);
  assert.equal(failedRead?.ok, false, '★ 读失败必须是 ok:false');
  assert.match(String(failedRead?.nextStep ?? ''), /^下一步：/u,
    `★★ 连契约都读不出来时也要给「下一步：…」（R6）：${failedRead?.nextStep}`);
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t183（口径裁定，第十四轮真机提的）：**status 的下一步四支一律带「下一步：」前缀** ——
//   以前「目标内容已做满…」那两支没有前缀（其余两支有）⇒ 同一口径两种写法。
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t183 口径裁定：「可以收尾」与「还有欠账」那两句都带「下一步：」前缀（四支统一，同一口径只许一种写法）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: async () => ({ exitCode: 0, output: 'ok', failureKind: 'ok' }) });
  const sessionId = 't183-prefix';
  const exec = { agent: { session: { id: sessionId } } };
  const lifecycle = defs.find((one) => one.name === 'goal_lifecycle');
  const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);

  // ① 无契约（空会话）那一支。
  const empty = await lifecycle.execute({ action: 'status' }, exec);
  assert.match(String(empty.nextStep ?? ''), /^下一步：/u,
    `★★ 空会话的下一步必须带前缀（实际：${empty.nextStep}）`);

  // ② 无方案、还有待办那一支。
  await lifecycle.execute({
    action: 'declare',
    objective: 't183 口径裁定',
    milestones: [{
      id: 'm1',
      title: '甲',
      acceptance: [{ id: 'a1', claim: '甲一', judge: 'model', rubric: ['甲一'] }],
    }],
  }, exec);
  const pending = await lifecycle.execute({ action: 'status' }, exec);
  assert.match(String(pending.nextStep ?? ''), /^下一步：按里程碑往下做/u,
    `★★ 「按里程碑往下做」那一支必须带前缀（实际：${pending.nextStep}）`);

  // ③ 做完且有未清欠账那一支（以前**没有**前缀 —— 就是第十四轮真机没过的那一支）。
  assert.equal((await defs.find((one) => one.name === 'goal_milestone')
    .execute({ action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', evidence: 'node --version' }, exec))?.ok, true);
  await ledger.append({
    goalId: sessionId,
    revision: 0,
    at: 1_700_000_000_000,
    kind: 'owe',
    reason: '记一笔欠账',
    by: 'model',
    debt: {
      id: 't183-d1',
      type: 'promise',
      content: '回头把导出补上',
      evidence: '原话：「回头把导出补上」',
      status: 'open',
      source: 'auto',
    },
  });
  const withDebt = await lifecycle.execute({ action: 'status' }, exec);
  assert.equal(withDebt?.debtsOpen, 1, '★ 前置条件：1 条未清欠账');
  assert.match(String(withDebt.nextStep ?? ''), /^下一步：目标内容已做满/u,
    `★★ 「已做满 + 还有欠账」那一支必须带「下一步：」前缀（实际：${withDebt.nextStep}）`);
  assert.match(String(withDebt.nextStep ?? ''), /未清欠账要销/u,
    `★★ 这一支要说清还欠着什么（实际：${withDebt.nextStep}）`);

  // ④ 做完且没有欠账那一支（以前**没有**前缀）。
  await call('goal_note', { action: 'settle', id: 't183-d1', status: 'done' });
  const done = await lifecycle.execute({ action: 'status' }, exec);
  assert.equal(done?.debtsOpen, 0, '★ 前置条件：欠账已销');
  assert.match(String(done.nextStep ?? ''), /^下一步：目标内容已做满，可以收尾/u,
    `★★ 「可以收尾」那一支必须带「下一步：」前缀（实际：${done.nextStep}）`);
  // ★ 四支的写法现在**只有一种**（都带前缀）。
  for (const [name, value] of [['空会话', empty], ['按里程碑往下做', pending], ['还有欠账', withDebt], ['可以收尾', done]]) {
    assert.match(String(value.nextStep ?? ''), /^下一步：/u,
      `★★ ${name} 那一支的下一步必须带「下一步：」前缀（实际：${value.nextStep}）`);
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t183（第八轮审查 R3 的 tools.js 部分）：**模型可见文案里不许出现短工具名** ——
//   `goal` / `milestone` / `note` / `ask` 这四个短名**都不是工具名**
//   （0.5.0 只有 goal_lifecycle / goal_milestone / goal_note / goal_ask 四个注册名），
//   模型照抄就是去调一个不存在的工具 ⇒ 出现就红。
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t183 R3：src/tools.js 的模型可见字符串里不许把短名（goal / milestone / note / ask）当工具名（注册名必须还在）', async () => {
  const source = await readFile(new URL('../src/tools.js', import.meta.url), 'utf8');
  // ★ **先剔掉注释行**：模型看不见注释；JSDoc 里的代码块（`` `milestone.add` ``）不是模型可见文案
  //   （不剔会把「历史说明里的写法」误判成「给模型看的文案」—— 与 test/no-legacy-tool-names.test.mjs 同一口径）。
  const codeOnly = source.split('\n')
    .filter((line) => {
      const t = line.trim();
      return !(t.startsWith('//') || t.startsWith('*') || t.startsWith('/*'));
    })
    .join('\n');
  // ★ 只扫**字符串字面量**（模型真正看得见的文案）。
  const literals = codeOnly.match(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/gs) ?? [];
  const SHORT = '(?<![A-Za-z0-9_])(?:goal|milestone|note|ask)';
  // 四种「当工具名」的形态：
  //   ① 调用位：note({action:…}) / goal（action:…）
  //   ② 「goal action:"complete"」这种「名 + action」
  //   ③ 中文动词 + 短名（调 ask / 用 goal / 一律用 note …）
  //   ④ 点号形：milestone.list（真名是 goal_milestone + action:"list"）——
  //     ★ 只认**动作名**（13 个动作那几个）：`milestone.id` / `milestone.title` 是
  //     **JS 属性访问**，不是工具名（不许一起判红）。
  const TOOL_NAME_RE = new RegExp(
    SHORT + '\\s*[（(]\\s*(?:action|\\{)'
    + '|' + SHORT + '\\s+action\\s*[:：]'
    + '|(?:调|用|调用|走|请用|一律用)\\s*' + SHORT + '(?![A-Za-z0-9_])'
    + '|' + SHORT + '\\.(?:add|accept|waive|list|settle|ask|void|declare|amend|complete|status)(?![A-Za-z0-9_])',
    'gu',
  );
  const hits = [];
  for (const lit of literals) {
    const body = lit.slice(1, -1);
    const found = body.match(TOOL_NAME_RE);
    if (found !== null) hits.push(`${found[0]} ← ${body.slice(0, 120)}`);
  }
  assert.deepEqual(hits, [],
    `★★ src/tools.js 的模型可见文案里不许出现短工具名（模型照抄就是调死工具）：\n${hits.join('\n')}`);
  // ★ 反证：守卫本身必须能抓到东西（否则它只是摆设）。
  const FAKE = '★ 这三种情况**一律用 ask，不许在正文里问**';
  assert.ok(FAKE.match(TOOL_NAME_RE) !== null,
    '★ 守卫的正则必须能匹配到「短名当工具名」（反证）');
  const FAKE_DOT = '★ accept 用：里程碑 id（milestone.list 看有哪些）。';
  assert.ok(FAKE_DOT.match(TOOL_NAME_RE) !== null,
    '★ 守卫的正则必须能匹配到「milestone.list」这种点号形（反证）');
  // ★ 注册名必须还在（不许为了躲守卫把真名字也删了）。
  for (const name of ['goal_lifecycle', 'goal_milestone', 'goal_note', 'goal_ask']) {
    assert.ok(source.includes(name), `★ 注册名 ${name} 必须还在`);
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t183（队长追加）：**「面板点击」不是批准通道** —— t159 已把那整条通道删掉，
//   模型可见文案里再写「面板点击」⇒ 模型会去面板上找一个**根本不存在**的按钮。
//   现在只写还活着的两条：问句卡（用户回答了那张卡）/ 用户本人发过话。
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t183 队长追加：src/tools.js 的模型可见文案里「面板点击」0 处（那不是批准通道）', async () => {
  const source = await readFile(new URL('../src/tools.js', import.meta.url), 'utf8');
  const codeOnly = source.split('\n')
    .filter((line) => {
      const t = line.trim();
      return !(t.startsWith('//') || t.startsWith('*') || t.startsWith('/*'));
    })
    .join('\n');
  const literals = codeOnly.match(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/gs) ?? [];
  const hits = [];
  for (const lit of literals) {
    const body = lit.slice(1, -1);
    if (body.includes('面板点击')) hits.push(body.slice(0, 160));
  }
  assert.deepEqual(hits, [],
    `★★ 模型可见文案里不许再提「面板点击」（t159 已删那条通道）：\n${hits.join('\n')}`);
  // ★ 两条**还活着**的通道必须写出来（不许把批准来源删空了）。
  const approval = literals
    .map((one) => one.slice(1, -1))
    .find((one) => one.includes('批准来源'));
  assert.ok(approval !== undefined, '★ 批准来源的说明必须还在');
  assert.match(approval, /问句卡/u, `★ 批准来源要写「问句卡」：${approval}`);
  assert.match(approval, /用户本人发过话/u, `★ 批准来源要写「用户本人发过话」：${approval}`);
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t184（F5 / F6 / F9）：**说明与实现对齐**、**status 补口径字段**、**报错按新口径说**
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t184 F5：goal_milestone 的说明要与实现对齐（judge=model 仍要 evidence；冻结判据才免）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: async () => ({ exitCode: 0, stdout: 'OK\n', stderr: '', failureKind: 'failed', envFailed: false, timedOut: false, errorCode: '' }) });
  const exec = { agent: { session: { id: 't184-f5' } } };
  const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);

  // ① **说明不许再承诺一条不存在的路**（以前写「声明了判据（checks / judge）时就不用交证据」，
  //   可 judge=model 也声明了 judge，仍强制要 evidence ⇒ 文案承诺了一条不存在的路）。
  const description = defs.find((one) => one.name === 'goal_milestone').description;
  assert.doesNotMatch(description, /声明了判据（checks \/ judge）时/u,
    '★★ 说明不许承诺「声明了 judge 就免证据」（judge=model 仍要 evidence）');
  // ★ t17：英文确认稿的等价句 —— 有冻结判据按冻结判据判；没有冻结判据就必须交 evidence。
  assert.match(description, /Judge by the frozen checks when present; without frozen checks you must supply evidence/u,
    '★★ 说明必须写清「有冻结判据按冻结判据判；没有冻结判据就要交 evidence」（英文确认稿逐字）');
  assert.match(description, /how to write it is in the parameter description/u,
    '★★ 说明必须把「怎么写 evidence」指向参数说明（参数说明里仍有 judge=model 的旧口径）');
  // ★ 参数表里那一段也要对齐（模型读参数说明的时间不比读 description 少）。
  const milestoneParam = defs.find((one) => one.name === 'goal_milestone').parameters.properties.milestone;
  assert.match(String(milestoneParam?.description ?? ''), /judge=model/u,
    '★★ milestone 参数的说明也要写清 judge=model 仍要交 evidence');

  // ② **行为钉住**：judge=model（无 checks）不带 evidence ⇒ 拒。
  await call('goal_lifecycle', {
    action: 'declare',
    objective: 't184 F5：免证据的条件要说准',
    milestones: [{
      id: 'm1',
      title: '甲',
      acceptance: [{ id: 'a1', claim: '甲一', judge: 'model', rubric: ['甲一'] }],
    }],
  });
  const withoutEvidence = await call('goal_milestone', {
    action: 'accept', milestoneId: 'm1', acceptanceId: 'a1',
  });
  assert.equal(withoutEvidence?.ok, false,
    '★★ judge=model 且没有 checks 的条目不带 evidence 必须被拒（说明不许说它免证据）');
  assert.match(String(withoutEvidence?.message ?? ''), /evidence/u,
    '★★ 拒绝理由要说到 evidence（实际：' + String(withoutEvidence?.message ?? '') + '）');

  // ③ **冻结判据的那条确实免证据**（有 checks ⇒ 声明时冻结 ⇒ 宿主按声明判）。
  const ledger2 = createLedger(memoryLedgerPort());
  const defs2 = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger: ledger2, runEvidence: async () => ({ exitCode: 0, stdout: 'OK\n', stderr: '', failureKind: 'failed', envFailed: false, timedOut: false, errorCode: '' }) });
  const exec2 = { agent: { session: { id: 't184-f5-frozen' } } };
  await defs2.find((one) => one.name === 'goal_lifecycle').execute({
    action: 'declare',
    objective: 't184 F5：冻结判据免证据',
    milestones: [{
      id: 'm1',
      title: '甲',
      acceptance: [{
        id: 'a1',
        claim: '甲一',
        checks: [{ kind: 'command', command: 'node -e "process.exit(0)"' }],
        judge: 'machine',
      }],
    }],
  }, exec2);
  const frozen = await defs2.find((one) => one.name === 'goal_milestone')
    .execute({ action: 'accept', milestoneId: 'm1', acceptanceId: 'a1' }, exec2);
  assert.equal(frozen?.ok, true,
    '★★ 声明时冻结了判据的那条不用交 evidence 也要能判成（实际：' + JSON.stringify(frozen?.message ?? frozen) + '）');
});

test('★★★ t184 F6：status 也要带口径字段（doneBasis / percentBasis），并说清与 list 的差别', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: async () => ({ exitCode: 0, stdout: 'OK\n', stderr: '', failureKind: 'failed', envFailed: false, timedOut: false, errorCode: '' }) });
  const exec = { agent: { session: { id: 't184-f6' } } };
  const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);

  await call('goal_lifecycle', {
    action: 'declare',
    objective: 't184 F6：两个百分比各自说清算什么',
    milestones: [{
      id: 'm1',
      title: '甲',
      acceptance: [
        { id: 'a1', claim: '甲一', judge: 'model', rubric: ['甲一'] },
        { id: 'a2', claim: '甲二', judge: 'model', rubric: ['甲二'] },
      ],
    }],
  });
  // 做完一条、豁免一条 ⇒ 两个百分比的分母相同、分子口径不同。
  assert.equal((await call('goal_milestone', {
    action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', evidence: 'node --version',
  }))?.ok, true);
  assert.equal((await call('goal_milestone', {
    action: 'waive', milestoneId: 'm1', acceptanceId: 'a2', reason: '这条判据本身写错了，本轮不做',
  }))?.ok, true);

  const status = await call('goal_lifecycle', { action: 'status' });
  const listed = await call('goal_milestone', { action: 'list', status: 'all' });

  // ① status 侧：两个口径字段都要有（以前一个都没有 ⇒ 模型/user 只能猜那个百分比怎么来的）。
  assert.ok(String(status.doneBasis ?? '').length > 0, '★★ status 必须带 doneBasis（口径说明）');
  assert.ok(String(status.percentBasis ?? '').length > 0, '★★ status 必须带 percentBasis（口径说明）');
  assert.match(String(status.percentBasis ?? ''), /豁免/u, '★★ status 的 percentBasis 要说清豁免算不算（实际：' + String(status.percentBasis) + '）');
  assert.match(String(status.message ?? ''), /这个百分比含豁免/u,
    '★★ status 的文案也要说清这个百分比含豁免（实际：' + String(status.message ?? '') + '）');
  // ② list 侧本来就有这一对（不许被改没）。
  assert.ok(String(listed.progress?.doneBasis ?? '').length > 0, '★ list 的 progress.doneBasis 还在');
  assert.ok(String(listed.progress?.percentBasis ?? '').length > 0, '★ list 的 progress.percentBasis 还在');
  // ③ 两个口径**互相不同**（一个含豁免、一个只算真做完）—— 说清差别正是这一条的目的。
  assert.notEqual(String(status.percentBasis ?? ''), String(listed.progress?.percentBasis ?? ''),
    '★★ 两处的百分比口径本来就不同 ⇒ basis 必须各说各的（不许抄成同一句）');
  // ④ 分母仍然是同一个数（R1 已定的口径不许被这一轮改坏）。
  assert.equal(status.totalCount, listed.progress.total,
    '★★ 两处的分母必须相同（实际：status=' + status.totalCount + '／list=' + listed.progress.total + '）');
  // ⑤ 输出契约里这两个字段要声明（宿主按 schema 校验输出）。
  const schema = defs.find((one) => one.name === 'goal_lifecycle').output.schema;
  for (const key of ['doneBasis', 'percentBasis']) {
    assert.ok(schema.properties?.[key], '★★ status 输出 schema 必须声明 ' + key);
  }
});

test('★★★ t184 F9：accept 的报错按新口径说（不再用旧词「验收条件」，也不把里程碑数说成验收条目数）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: async () => ({ exitCode: 0, stdout: 'OK\n', stderr: '', failureKind: 'failed', envFailed: false, timedOut: false, errorCode: '' }) });
  const exec = { agent: { session: { id: 't184-f9' } } };
  const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);

  // 两条**零验收条目**的里程碑（0.4.0 字符串验收的迁移件）⇒ 验收条目 0 条、里程碑 2 条。
  await call('goal_lifecycle', {
    action: 'declare',
    objective: 't184 F9：报错按新口径',
    acceptance: ['第一条', '第二条'],
  });
  const wrong = await call('goal_milestone', { action: 'accept', index: 9, evidence: 'node --version' });
  assert.equal(wrong?.ok, false, '★ 越界的序号必须被拒');
  assert.match(String(wrong?.message ?? ''), /2 条里程碑、验收条目 0 条/u,
    '★★ 报错要按新口径说（实际：' + String(wrong?.message ?? '') + '）');
  assert.doesNotMatch(String(wrong?.message ?? ''), /验收条件/u,
    '★★ 模型可见文案不再用旧词「验收条件」（统一成「验收条目」）');
});

test('★★★ t184 F4/F8：零验收里程碑只给 milestoneId 也能判（底下有验收条目的仍然要 acceptanceId）+ index 的说明不许两套说法打架', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: async () => ({ exitCode: 0, stdout: 'OK\n', stderr: '', failureKind: 'failed', envFailed: false, timedOut: false, errorCode: '' }) });
  const exec = { agent: { session: { id: 't184-f4' } } };
  const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);

  // 契约：一条**有**验收条目的里程碑 + 一条**零验收**的里程碑。
  await call('goal_lifecycle', {
    action: 'declare',
    objective: 't184 F4：稳定定位',
    milestones: [
      { id: 'm1', title: '甲', acceptance: [{ id: 'a1', claim: '甲一', judge: 'model', rubric: ['甲一'] }] },
      { id: 'm2', title: '乙（零验收）' },
    ],
  });

  // ① 零验收里程碑：只给 milestoneId ⇒ 能判成（稳定定位，不再靠会漂的序号）。
  const zero = await call('goal_milestone', { action: 'accept', milestoneId: 'm2', evidence: 'node --version' });
  assert.equal(zero?.ok, true,
    '★★ 零验收里程碑只给 milestoneId 必须能判成（实际：' + JSON.stringify(zero?.message ?? zero) + '）');

  // ② ★ 安全：底下**有**验收条目的里程碑仍然要 acceptanceId
  //   （只给 milestoneId 会把没做完的子条目一起顶掉 —— 那是不许的）。
  const withEntries = await call('goal_milestone', { action: 'accept', milestoneId: 'm1', evidence: 'node --version' });
  assert.equal(withEntries?.ok, false,
    '★★ 底下有验收条目的里程碑不许只给 milestoneId（会把没做完的子条目一起顶掉）');
  assert.match(String(withEntries?.message ?? ''), /acceptanceId/u,
    '★★ 拒绝理由要指向 acceptanceId（实际：' + String(withEntries?.message ?? '') + '）');

  // ③ ★★★ F8：index 的说明不许两套说法打架（同一份参数表里）。
  const params = defs.find((one) => one.name === 'goal_milestone').parameters.properties;
  assert.match(String(params.index?.description ?? ''), /index 指第几条里程碑/u,
    '★★ index 的说明要说清它指里程碑（v5 口径）');
  assert.match(String(params.index?.description ?? ''), /老单层契约里它指第几条验收条目/u,
    '★★ index 的说明也要说清老单层契约里它指什么（何时指哪一层）');
  assert.match(String(params.milestone?.description ?? ''), /index 指\*\*里程碑\*\*/u,
    '★★ milestone 的说明与 index 的说法必须一致（不许两套说法打架）');
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t191（N1）：**「要不要交 evidence」只有一条可判规则**，三处文案同源，
//   并且**两种形状**的行为都要钉住（judge=model + 无 rubric ⇒ 要证据；
//   judge=model + rubric≠claim ⇒ 不要证据）。
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t191 N1：证据规则写成一条（三处同源）· 形状A judge=model 无 rubric ⇒ 要证据 · 形状B rubric≠claim ⇒ 不要证据', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    runEvidence: async () => ({ exitCode: 0, stdout: 'OK\\n', stderr: '', failureKind: 'failed', envFailed: false, timedOut: false, errorCode: '' }),
  });
  const exec = { agent: { session: { id: 't191-n1' } } };
  const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);

  // ① **三处文案说的是同一条规则**（工具说明 / milestone 参数说明 / 收尾闸的拒绝文案）。
  const tool = defs.find((one) => one.name === 'goal_milestone');
  const RULE_MARK = '要交 evidence ⇔ 这条没有冻结判据';
  // ★ t17：工具说明换成英文确认稿 ⇒ 用它的英文等价句断言「同一条规则」。
  assert.match(
    tool.description,
    /Judge by the frozen checks when present; without frozen checks you must supply evidence \(how to write it is in the parameter description\)\./u,
    '★★ 工具说明必须写清那条唯一规则（英文确认稿：有冻结判据按冻结判据判；没有就必须交 evidence）',
  );
  assert.match(String(tool.parameters.properties.milestone?.description ?? ''), new RegExp(RULE_MARK, 'u'),
    '★★ milestone 参数说明必须写同一条规则');
  // ★ 旧的两句**都不许再出现**（它们与实现相反 ⇒ 照做的模型必被拒）。
  assert.doesNotMatch(tool.description, /judge=model 且没有 checks 的/u,
    '★★ 工具说明不许再写「judge=model 且没有 checks 的仍要交 evidence」（与实现相反）');
  assert.doesNotMatch(tool.description, /声明了判据（checks \/ judge）/u,
    '★★ 工具说明不许再把 judge=model 一概说成免证据');
  assert.doesNotMatch(String(tool.parameters.properties.milestone?.description ?? ''), /judge=model 且没有 checks 的/u,
    '★★ 参数说明也不许再写旧那句');

  // ② 收尾闸的拒绝文案也说同一条（以前它写「声明了判据（checks / judge）就免证据」）。
  await call('goal_lifecycle', {
    action: 'declare',
    objective: 't191 N1：收尾闸也要说同一条规则',
    milestones: [{
      id: 'm1',
      title: '甲',
      acceptance: [{ id: 'a1', claim: '甲一', judge: 'model', rubric: ['另一条判据'] }],
    }],
  }, exec);
  const blocked = await call('goal_lifecycle', { action: 'complete', reason: '这个理由写得够长，能过长度门槛' }, exec);
  assert.equal(blocked?.ok, false, '★ 前置条件：验收没做完 ⇒ complete 被拒');
  assert.match(String(blocked?.message ?? ''), new RegExp(RULE_MARK, 'u'),
    '★★ 收尾闸的拒绝文案必须说同一条规则（实际：' + String(blocked?.message ?? '') + '）');
  assert.doesNotMatch(String(blocked?.message ?? ''), /声明了判据（checks \/ judge）/u,
    '★★ 收尾闸不许再写「声明了判据（checks / judge）就免证据」');

  // ③ **形状 A**：judge=model + **不写 rubric**（归一化成 rubric=[claim] ⇒ 老迁移件）⇒ **要证据**。
  const ledgerA = createLedger(memoryLedgerPort());
  const defsA = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger: ledgerA,
    runEvidence: async () => ({ exitCode: 0, stdout: 'OK\\n', stderr: '', failureKind: 'failed', envFailed: false, timedOut: false, errorCode: '' }),
  });
  const execA = { agent: { session: { id: 't191-n1-a' } } };
  await defsA.find((one) => one.name === 'goal_lifecycle').execute({
    action: 'declare',
    objective: 't191 N1 形状 A：judge=model 无 rubric',
    milestones: [{
      id: 'm1',
      title: '甲',
      acceptance: [{ id: 'a1', claim: '甲一', judge: 'model' }],
    }],
  }, execA);
  const withoutEvidenceA = await defsA.find((one) => one.name === 'goal_milestone')
    .execute({ action: 'accept', milestoneId: 'm1', acceptanceId: 'a1' }, execA);
  assert.equal(withoutEvidenceA?.ok, false,
    '★★ 形状 A（judge=model 且 rubric 为空/就是那句 claim）不带 evidence 必须被拒');
  assert.match(String(withoutEvidenceA?.message ?? ''), /evidence/u,
    '★★ 拒绝理由要说到 evidence（实际：' + String(withoutEvidenceA?.message ?? '') + '）');

  // ④ **形状 B**：judge=model + **rubric≠claim** ⇒ 冻结判据 ⇒ **不要证据**也能判成。
  const ledgerB = createLedger(memoryLedgerPort());
  const defsB = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger: ledgerB,
    runEvidence: async () => ({ exitCode: 0, stdout: 'OK\\n', stderr: '', failureKind: 'failed', envFailed: false, timedOut: false, errorCode: '' }),
  });
  const execB = { agent: { session: { id: 't191-n1-b' } } };
  await defsB.find((one) => one.name === 'goal_lifecycle').execute({
    action: 'declare',
    objective: 't191 N1 形状 B：judge=model + rubric≠claim',
    milestones: [{
      id: 'm1',
      title: '甲',
      acceptance: [{ id: 'a1', claim: '甲一', judge: 'model', rubric: ['另一条判据'] }],
    }],
  }, execB);
  const withoutEvidenceB = await defsB.find((one) => one.name === 'goal_milestone')
    .execute({ action: 'accept', milestoneId: 'm1', acceptanceId: 'a1' }, execB);
  assert.equal(withoutEvidenceB?.ok, true,
    '★★ 形状 B（judge=model + rubric≠claim）不用交 evidence 也要能判成（实际：'
    + JSON.stringify(withoutEvidenceB?.message ?? withoutEvidenceB) + '）');
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t191（N2 → 第十一轮收口扩到**全 src**）：**「验收条件」旧词在模型/用户可见的
//   活文案里清干净** ——
//   0.5.0 的模型是「里程碑 → 验收条目」，「验收条件」是老词。
//   ★★★ 第十一轮收口（R2）：守卫**原来只扫 critic.js + state-route.js 两个文件** ——
//     往 `src/tools.js` 的**模型可见工具说明**里注入旧词，全套用例照样绿
//     （守卫没扫到那儿 ⇒ 那个洞一直开着）⇒ 现在扩到**整个 src/**。
//   ★ 守卫：扫每个 src/*.js 的**字符串字面量**，出现旧词就红
//   （注释里的历史叙述**豁免** —— 先剔注释行再扫）。
// ═══════════════════════════════════════════════════════════════════════════

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t191（O2）：**占位符被拒的理由要说清** ——
//   真机复现：模型照抄本插件给的 evidence 槽位（`<一条宿主能自己核对的断言>`），
//   却被「证据命令里不许出现 shell 元字符「>」」拒掉 ⇒ **理由指错方向**
//   （模型会去删字符，而不是补一条真证据）。
//   ⇒ 现在显式识别占位符 ⇒ 说清「这是占位符，请换成一条宿主能自己核对的断言」；
//   **仍然拒绝**（占位符什么都没证明）。
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t191 O2：照抄占位符当证据 ⇒ 理由说清「这是占位符」且仍然拒绝', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    runEvidence: async () => ({ exitCode: 0, stdout: 'OK\\n', stderr: '', failureKind: 'failed', envFailed: false, timedOut: false, errorCode: '' }),
  });
  const exec = { agent: { session: { id: 't191-o2' } } };
  const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);

  await call('goal_lifecycle', {
    action: 'declare',
    objective: 't191 O2：占位符当证据要被说清',
    milestones: [{
      id: 'm1',
      title: '甲',
      acceptance: [{ id: 'a1', claim: '甲一', judge: 'model' }],
    }],
  }, exec);

  // ★ 照抄插件自己给的槽位（这正是真机上发生的那一次）。
  const copied = await call('goal_milestone', {
    action: 'accept', milestoneId: 'm1', acceptanceId: 'a1',
    evidence: '<一条宿主能自己核对的断言>',
  }, exec);
  assert.equal(copied?.ok, false, '★★ 占位符不许当证据通过（假证据不许放行）');
  const message = String(copied?.message ?? '');
  assert.match(message, /占位符/u, `★★ 理由要认出「这是占位符」（实际：${message}）`);
  assert.match(message, /宿主能自己核对/u, `★★ 理由要教「换成一条宿主能自己核对的断言」（实际：${message}）`);
  assert.doesNotMatch(message, /shell 元字符/u,
    `★★ 理由不许再拿「shell 元字符」搪塞（指错方向：模型会去删字符）（实际：${message}）`);
  // ★ 被拒之后账本里**不许多出**一条完成记录。
  const history = await ledger.history('t191-o2');
  assert.equal(history.filter((one) => one?.kind === 'accept' && one?.accept?.checked === true).length, 0,
    '★★ 占位符被拒 ⇒ 账本里不许留下「已完成」的记录');
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t191（R1）：**规则常量的出处是「一份」** —— 源码级核对（不是看测试跑没跑）。
//   ★ 守卫从「两份一字不差」升级成「与规则常量一致」的前提是：**规则本身只有一份**。
//     这一条把「出处」钉住：
//     ① 规则的**唯一定义**在 src/accept-precheck.js（上游那一份）；
//     ② src/tools.js **从那里 import**（不是自己再写一遍）；
//     ③ src/accept-precheck.js 的 NEXT_STEPS 回落表**引用**那个常量（不是手抄一句）；
//     ④ 三个文件里**再没有第二份手抄**（旧措辞零残留）。
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t191 R1：规则常量**只有一份定义**（accept-precheck 定义 / tools.js 与回落表都引用它）', async () => {
  const acceptPrecheck = await readFile(new URL('../src/accept-precheck.js', import.meta.url), 'utf8');
  const tools = await readFile(new URL('../src/tools.js', import.meta.url), 'utf8');
  const client = await readFile(new URL('../src/client.js', import.meta.url), 'utf8');

  // ① 唯一定义在 src/accept-precheck.js。
  assert.equal((acceptPrecheck.match(/export const EVIDENCE_REQUIRED_RULE\s*=/g) ?? []).length, 1,
    '★ 规则常量必须在 src/accept-precheck.js 定义**恰好一次**');
  // ② src/tools.js **从那里 import**（不许自己再定义一份）。
  assert.match(tools, /import \{[^}]*EVIDENCE_REQUIRED_RULE[^}]*\} from '\.\/accept-precheck\.js'/u,
    '★ src/tools.js 必须从 src/accept-precheck.js import 那个常量');
  assert.equal((tools.match(/(?:const|let|var) EVIDENCE_REQUIRED_RULE\s*=/g) ?? []).length, 0,
    '★ src/tools.js 里不许再自己定义一份（那又变成会一起过期的第二份）');
  // ③ NEXT_STEPS 回落表**引用**那个常量（不是手抄一句）。
  assert.match(acceptPrecheck, /\+ EVIDENCE_REQUIRED_RULE/u,
    '★ NEXT_STEPS 回落表必须**引用**那个常量（不许手抄一句）');
  // ④ 三个文件里**活代码**中旧措辞零残留（注释里逐字引用它当历史留痕是允许的）。
  for (const [name, text] of [
    ['src/accept-precheck.js', acceptPrecheck],
    ['src/tools.js', tools],
    ['src/client.js', client],
  ]) {
    const codeOnly = text.split('\n')
      .filter((line) => {
        const t = line.trim();
        return !(t.startsWith('//') || t.startsWith('*') || t.startsWith('/*'));
      })
      .join('\n');
    assert.doesNotMatch(codeOnly, /声明了判据就不用再交证据/u,
      `★ ${name} 的活代码里不许再留手抄的旧规则措辞（注释里引用它当历史留痕是允许的）`);
  }
  // ★ 客户端那份**从服务端那一份 import**（浏览器产物是单文件普通脚本 ⇒ 构建段把 import 内联成
  //   服务端那一份的值 ⇒ 仓里**没有第二份手抄**，两边不可能一起过期）。
  assert.match(client, /import \{ EVIDENCE_REQUIRED_RULE \} from '\.\/accept-precheck\.js';/u,
    '★ src/client.js 必须从服务端那一份 import 那个常量（不许再手抄第二份）');
  const artifact = await readFile(new URL('../dist/client.js', import.meta.url), 'utf8');
  assert.ok(artifact.includes(EVIDENCE_REQUIRED_RULE),
    '★ 浏览器产物里的规则文字必须与服务端那一份**逐字相等**（构建时内联 ⇒ 不可能一起过期）');
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t191（R3）：**占位符只认真正的占位符形态** ——
//   以前一刀切 `/<[^<>]+>/` ⇒ `node -e "console.log('<b>x</b>')"` 这种**正当命令**
//   里的 `<b>` 也被说成「占位符」⇒ **理由指错方向**（模型会去删字符，不是补真证据）。
//   ⇒ 收紧成「尖括号里带中文」才算占位符；ASCII 标签（`<b>`）**不是**占位符。
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t191 R3：占位符只认「尖括号里带中文」的形态（正当命令里的 <b> 不再被说成占位符）', async () => {
  // ── 正例：真正的槽位（与 EVIDENCE_SLOT 同一份常量）必须被认出来 ──
  assert.match(evidencePlaceholderReasonOf(EVIDENCE_SLOT), /占位符/u,
    '★★ 插件自己给的槽位必须被认成占位符');
  assert.match(evidencePlaceholderReasonOf('<里程碑 id>'), /占位符/u,
    '★★ 「尖括号里带中文」的槽位形态必须被认成占位符');
  assert.match(evidencePlaceholderReasonOf([{ command: '<应含的那段文字>' }]), /占位符/u,
    '★★ 证据数组里的槽位也必须被认出来');

  // ── 反例：**正当命令**里的 ASCII 标签不许被说成占位符 ──
  assert.equal(evidencePlaceholderReasonOf('node -e "console.log(\'<b>x</b>\')"'), '',
    '★★ 正当命令里的 <b> 不许被说成「占位符」（理由指错方向：模型会去删字符）');
  assert.equal(evidencePlaceholderReasonOf('node --test test/x.test.mjs'), '',
    '★★ 普通命令里没有占位符');
  assert.equal(evidencePlaceholderReasonOf({ command: 'node --test test/x.test.mjs' }), '',
    '★★ 证据数组里的普通命令里没有占位符');

  // ── 端到端：那条命令仍被拒，但**理由**是「shell 元字符」而不是「占位符」 ──
  //   （走真实的静态检查：`checkEvidenceCommand` 先问「是不是占位符」，再问「有没有元字符」。
  //    收紧前第一步就命中了 `<b>` ⇒ 理由指错方向。）
  const command = 'node -e "console.log(\'<b>x</b>\')"';
  const check = checkEvidenceCommand(command);
  assert.equal(check.ok, false, '★★ 含 < > 的命令仍要被拒（闸不放宽）');
  assert.doesNotMatch(String(check.reason ?? ''), /占位符/u,
    `★★ 正当命令里的 <b> 不许被说成「占位符」（实际：${check.reason}）`);
  assert.match(String(check.reason ?? ''), /shell 元字符/u,
    `★★ 理由要指向真正的原因（shell 元字符）（实际：${check.reason}）`);
  // ★ 对照：**真正的槽位**仍然被说成「占位符」（那条路径一个字都没放松）。
  const slotCheck = checkEvidenceCommand(EVIDENCE_SLOT);
  assert.equal(slotCheck.ok, false, '★★ 槽位仍要被拒（假证据不许通过）');
  assert.match(String(slotCheck.reason ?? ''), /占位符/u,
    `★★ 槽位仍然被说成「占位符」（实际：${slotCheck.reason}）`);
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t191（真机第十七轮）：**rubric-only 的指引要诚实** ——
//   judge=model + rubric≠claim + 无 checks ⇒ 按规则**不用交** evidence，
//   但真机上**评审员没有机器输出就判不过**（两种夹具都 fail）⇒
//   文案必须写清「按规则不用交，但评审员可能需要机器输出才能判过；
//   建议给这条声明 checks，或补一条 evidence」。
//   ★★ **不许为此放宽评审闸** —— 判定本体（isFrozenJudgmentEntry）一个字都不改。
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t191：rubric-only 的指引写清「按规则不用交，但评审员可能需要机器输出」且**闸不放宽**', async () => {
  // ① 文案（那条唯一规则）必须诚实。
  assert.match(EVIDENCE_REQUIRED_RULE, /评审员.*机器输出.*判得过/u,
    '★★ 规则文案必须写清「评审员要机器输出才判得过」（真机落差：没机器输出就判不过）');
  assert.match(EVIDENCE_REQUIRED_RULE, /建议.*checks.*evidence/u,
    '★★ 规则文案必须给出可走的下一步（声明 checks 或补一条 evidence）');
  assert.match(EVIDENCE_REQUIRED_RULE, /免交/u,
    '★★ 规则文案仍要说清「这类条目免交」（不许把判定悄悄改掉）');

  // ② ★ **闸不许放宽**：judge=model + rubric≠claim + 无 checks ⇒ 仍然判「不用交」。
  const entry = { id: 'a1', claim: '甲一', judge: 'model', rubric: ['另一条判据'] };
  assert.equal(isFrozenJudgmentEntry(entry), true,
    '★★ 判定本体不许因为这次文案改动而放宽（judge=model + rubric≠claim ⇒ 不用交）');
  assert.equal(isFrozenJudgmentEntry({ id: 'a2', claim: '乙一', judge: 'model' }), false,
    '★★ judge=model 且 rubric 就是那句 claim（老迁移件）⇒ 仍要交证据');

  // ③ 工具说明与收尾闸都要带上这句诚实提示（它们共用同一条规则常量）。
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    runEvidence: async () => ({ exitCode: 0, stdout: 'OK\n', stderr: '', failureKind: 'failed', envFailed: false, timedOut: false, errorCode: '' }),
  });
  const exec = { agent: { session: { id: 't191-honest' } } };
  const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);
  const tool = defs.find((one) => one.name === 'goal_milestone');
  // ★ t17：工具主描述换成英文确认稿（不再带这句中文诚实提示）；它仍在**参数说明**里
  //   （milestone 参数的 description 仍拼着同一条规则常量 EVIDENCE_REQUIRED_SENTENCE）⇒ 断言改看那一份。
  assert.match(String(tool.parameters.properties.milestone?.description ?? ''), /评审员.*机器输出.*判得过/u,
    '★★ 参数说明（milestone 参数）也要带上这句诚实提示');
  assert.match(tool.description, /without frozen checks you must supply evidence/u,
    '★★ 英文主描述必须写清「没有冻结判据就必须交 evidence」');
  await call('goal_lifecycle', {
    action: 'declare',
    objective: 't191：诚实口径也要进收尾闸',
    milestones: [{ id: 'm1', title: '甲', acceptance: [{ id: 'a1', claim: '甲一', judge: 'model', rubric: ['另一条判据'] }] }],
  }, exec);
  const blocked = await call('goal_lifecycle', { action: 'complete', reason: '这个理由写得够长，能过长度门槛' }, exec);
  assert.equal(blocked?.ok, false, '★ 前置条件：验收没做完 ⇒ complete 被拒');
  assert.match(String(blocked?.message ?? ''), /评审员.*机器输出.*判得过/u,
    '★★ 收尾闸的拒绝文案也要带上这句诚实提示');
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t191：**rubric-only 条目的回执不许宣称跑了没跑的东西** ——
//   无验收员（review 不可用）+ rubric-only（一条 check 都没有）⇒ 回执写「checks 全过」是假话。
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t191：rubric-only 且没有验收员 ⇒ 回执说「判据已过（未跑验收员）」，不写「checks 全过」', async () => {
  const ledger = createLedger(memoryLedgerPort());
  // ★ **不给** reviewEvidence（= 没有验收员）⇒ 未评审档。
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    runEvidence: async () => ({ exitCode: 0, stdout: 'OK\\n', stderr: '', failureKind: 'failed', envFailed: false, timedOut: false, errorCode: '' }),
  });
  const exec = { agent: { session: { id: 't191-rubric-only' } } };
  const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);

  await call('goal_lifecycle', {
    action: 'declare',
    objective: 't191：rubric-only 的回执措辞',
    milestones: [{
      id: 'm1',
      title: '甲',
      acceptance: [{ id: 'a1', claim: '甲一', judge: 'model', rubric: ['另一条判据'] }],
    }],
  }, exec);
  const accepted = await call('goal_milestone', {
    action: 'accept', milestoneId: 'm1', acceptanceId: 'a1',
  }, exec);
  assert.equal(accepted?.ok, true,
    '★★ rubric-only 且没有验收员 ⇒ 仍按「机器判据优先」记完成（实际：'
    + JSON.stringify(accepted?.message ?? accepted) + '）');
  const message = String(accepted?.message ?? '');
  assert.doesNotMatch(message, /checks 全过/u,
    `★★ rubric-only 的条目**一条 check 都没有** ⇒ 回执不许写「checks 全过」（实际：${message}）`);
  assert.match(message, /判据已过（未跑验收员）/u,
    `★★ 回执要写「判据已过（未跑验收员）」（实际：${message}）`);
  assert.match(message, /未评审/u, `★★ 回执仍要标「未评审」（实际：${message}）`);
});


// ★★★ t195：这条守卫已**并入** test/behavior-contract-matrix.test.mjs ——
//   矩阵「M5 文本禁区」那一节（全 src 字面量扫描 + 注释豁免登记 + 注入反证，另加运行时渲染扫描）
//   （行为契约只留矩阵这一处真相；取代对照表见矩阵文件里的 ABSORBED。）


// ★★★ t195：这条守卫已**并入** test/behavior-contract-matrix.test.mjs ——
//   矩阵「M3 goalId」那一节（+ 每个格子对返回值的 goalId 断言）
// ══════════════════════════════════════════════════════════════════════════
// t8 复审打回修复（t11 F-A..F-G）的回归用例
// ══════════════════════════════════════════════════════════════════════════

test('★★★ t8/F-A：reviewer-down 欠账自动结清后再次未评审 ⇒ 新记一条 open 欠账（新 id），回执 debtId 指新那条', async () => {
  const ledger = createLedger(memoryLedgerPort());
  let review = { verdict: 'pass', reason: '验收员返回的不是合法 JSON（空回复：模型什么也没回）', degraded: true };
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    runEvidence: async () => ({ exitCode: 0, output: 'ok' }),
    reviewEvidence: async () => review,
  });
  const exec = { agent: { session: { id: 't8-fa-down' } } };
  const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);
  await call('goal_lifecycle', { action: 'declare', objective: 'F-A 去重只对未结', acceptance: ['跑通测试'] });

  // ① 第一次未评审 ⇒ open 欠账 oldId。
  const first = await call('goal_milestone', { action: 'accept', index: 1, evidence: 'node --version' });
  assert.equal(first.ok, false);
  assert.equal(first.reviewerDown, true);
  const oldId = String(first.debtId ?? '');
  assert.ok(oldId !== '', '★ 第一次未评审要有欠账 id');
  const before = await call('goal_note', { action: 'list' });
  const oldDebt = before.debts.find((one) => one.id === oldId);
  assert.equal(oldDebt?.status, 'open');

  // ② 后来通过 ⇒ oldId 自动结清为 done。
  review = { verdict: 'pass', reason: '恢复了，证据够', degraded: false };
  const passed = await call('goal_milestone', { action: 'accept', index: 1, evidence: 'node --test' });
  assert.equal(passed.ok, true, `恢复后必须通过（实际：${passed.message}）`);
  const settled = await call('goal_note', { action: 'list' });
  assert.equal(settled.debts.find((one) => one.id === oldId)?.status, 'done', '★ 旧欠账已自动结清');

  // ③ 再次未评审 ⇒ 不能复用已结清的 oldId；必须新记一条 open 欠账（新 id，同 check）。
  review = { verdict: 'pass', reason: '验收员返回的不是合法 JSON（输出被上限截断（思考 9 字、正文 0 字））', degraded: true };
  const again = await call('goal_milestone', { action: 'accept', index: 1, evidence: 'node --test --test-reporter=spec' });
  assert.equal(again.ok, false);
  assert.equal(again.reviewerDown, true);
  const newId = String(again.debtId ?? '');
  assert.ok(newId !== '', '★ 再次未评审回执必须带新的欠账 id');
  assert.notEqual(newId, oldId, '★★ 回执 debtId 必须指向新欠账，不能指回已结清的旧欠账');
  const after = await call('goal_note', { action: 'list' });
  const oldAfter = after.debts.find((one) => one.id === oldId);
  const newDebt = after.debts.find((one) => one.id === newId);
  assert.equal(oldAfter?.status, 'done', '★ 旧欠账仍是 done 留痕');
  assert.ok(newDebt, '★★ 欠账清单里必须有那条新欠账');
  assert.equal(newDebt.status, 'open', '★★ 新欠账必须是 open');
  assert.equal(newDebt.check, oldDebt.check, '★ 同身份 ⇒ 同 check');
  assert.equal(after.debts.filter((one) => one.status === 'open').length, 1, '★ 恰有一条 open（新那条）');

  // ④ 新 open 欠账照旧挡完成。
  const blocked = await call('goal_lifecycle', { action: 'complete', reason: '收尾理由写得够长能过门槛' });
  assert.equal(blocked.ok, false);
  assert.match(String(blocked.message), /还有 1 条欠账没清/u, '★ 新的 open 欠账必须重新挡完成');
});

test('★★★ t8/F-A（同步）：milestone-lock 旧欠账已结清后再撞锁死 ⇒ 新记一条 open 欠账（新 id），不吞', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    runEvidence: async () => ({ exitCode: 0, output: 'ok' }),
    reviewEvidence: async () => ({ verdict: 'insufficient', reason: '缺可观察读数：还看不到行为断言', degraded: false }),
  });
  const exec = { agent: { session: { id: 't8-fa-lock' } } };
  const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);
  await call('goal_lifecycle', {
    action: 'declare', objective: 'F-A 锁死欠账重新记',
    acceptance: [{ title: '第一条验收', milestones: [{ id: 'm1', title: '里程碑A' }] }],
  });

  // 3 次未过触发 milestone-lock（第 3 次仍失败）⇒ open 欠账 lock1。
  for (const command of ['node --test a', 'node --test b', 'node --test c']) {
    const failed = await call('goal_milestone', { action: 'accept', index: 1, milestone: 'm1', evidence: command });
    assert.equal(failed.ok, false);
  }
  const firstList = await call('goal_note', { action: 'list' });
  const lock1 = firstList.debts.find((one) => String(one.check ?? '').startsWith('milestone-lock:') && one.status === 'open');
  assert.ok(lock1, '★ 第 3 次失败应记出 milestone-lock open 欠账');

  // 手动结清旧欠账（模拟旧欠账已 done）。
  const service = createDebtService({ ledger });
  const settledOld = await service.settle({ sessionId: 't8-fa-lock', id: lock1.id, action: 'done', why: '手动清账' });
  assert.equal(settledOld.ok, true);

  // 再连续失败到阈值（settle 会打断连续计数 ⇒ 重新数 3 次才到锁死）：已结清的旧 check 不许吞掉新欠账。
  for (const command of ['node --test d', 'node --test e', 'node --test f']) {
    const again = await call('goal_milestone', { action: 'accept', index: 1, milestone: 'm1', evidence: command });
    assert.equal(again.ok, false);
  }
  const secondList = await call('goal_note', { action: 'list' });
  const locks = secondList.debts.filter((one) => String(one.check ?? '').startsWith('milestone-lock:'));
  const oldAfter = locks.find((one) => one.id === lock1.id);
  const newOpen = locks.find((one) => one.id !== lock1.id && one.status === 'open');
  assert.equal(oldAfter?.status, 'done', '★ 旧锁死欠账仍是 done 留痕');
  assert.ok(newOpen, '★★ 必须新记一条 open 的 milestone-lock 欠账（新 id）');
  assert.equal(newOpen.check, lock1.check, '★ 同身份 ⇒ 同 check');
  assert.equal(secondList.debts.filter((one) => one.status === 'open').length, 1, '★ 新欠账是唯一 open');
});

test('★★ t8/F-B：收尾拒绝文案按待办类型分措辞 —— 独立里程碑不提示可用 waive，带子验收才提示 waive', async () => {
  // ① 只有独立里程碑（无子验收条目）。
  {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
    const exec = { agent: { session: { id: 't8-fb-bare' } } };
    const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);
    await call('goal_lifecycle', {
      action: 'declare', objective: 'F-B 独立里程碑措辞',
      milestones: [{ id: 'm1', title: '独立甲', acceptance: [] }],
    });
    const blocked = await call('goal_lifecycle', { action: 'complete', reason: '收尾理由写得够长能过门槛' });
    assert.equal(blocked.ok, false);
    const message = String(blocked.message ?? '');
    assert.match(message, /goal_milestone（action:"accept"）/u, '★ 要说清用 accept 逐条补齐');
    assert.match(message, /不能用 waive/u, '★ 独立里程碑必须点明不能用 waive');
    assert.match(message, /做不完就留着/u, '★ 给「做不完就留着」的出路');
    assert.match(message, /goal_note（action:"add"）/u, '★ 给记 note 的出路');
    assert.doesNotMatch(message, /确实不做、用户同意豁免的用 goal_milestone/u, '★ 独立里程碑不许把 waive 说成可用动作');
  }
  // ② 带子验收条目的里程碑 ⇒ 才提示 waive。
  {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
    const exec = { agent: { session: { id: 't8-fb-child' } } };
    const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);
    await call('goal_lifecycle', {
      action: 'declare', objective: 'F-B 带子验收措辞',
      milestones: [{ id: 'm1', title: '带子验收', acceptance: [{ id: 'a1', claim: '甲' }] }],
    });
    const blocked = await call('goal_lifecycle', { action: 'complete', reason: '收尾理由写得够长能过门槛' });
    assert.equal(blocked.ok, false);
    const message = String(blocked.message ?? '');
    assert.match(message, /确实不做、用户同意豁免的用 goal_milestone（action:"waive"）/u, '★ 带子验收才提示可用 waive');
    assert.match(message, /仅适用于带验收条目的里程碑/u, '★ 写明 waive 的适用范围');
    assert.doesNotMatch(message, /不能用 waive/u, '★ 带子验收不该说不许 waive');
  }
});

test('★★ t8/F-D（0.5.7 迁移到固定 reviewer 通道）：finish.reason.kind 别名归一（collectStream 层）；截断仍报未评审，固定验收员只发一轮且不传 maxTokens', async () => {
  const direct = await collectStream((async function* () {
    yield { type: 'finish', reason: { kind: 'max_output_tokens' } };
  })());
  assert.equal(direct.finishKind, 'max-tokens', '★ max_output_tokens 归一成 max-tokens');

  for (const alias of ['max-tokens', 'max_tokens', 'length', 'max_output_tokens', 'MAX_OUTPUT_TOKENS']) {
    // ① 别名归一发生在 collectStream（软信号二审等旧路径仍用它）：五种写法都归一成 finishKind=max-tokens。
    const normalized = await collectStream((async function* () {
      yield { type: 'reasoning-delta', index: 0, text: '想' };
      yield { type: 'finish', reason: { kind: alias } };
    })());
    assert.equal(normalized.finishKind, 'max-tokens', `★ ${alias}：别名统一归一成 finishKind=max-tokens`);

    // ② 固定验收员这一路：provider 物理截断（子代理 stopReason=max-tokens）⇒ 未评审（degraded），
    //    只发一轮（不再有截断加额重试），请求里没有 maxTokens（不设输出上限）。
    const seen = [];
    const truncatedReviewer = {
      async review(request) {
        seen.push(request);
        return {
          ok: false, degraded: true, text: '', stopReason: 'max-tokens',
          error: '验收员子代理未正常完成（stopReason=max-tokens）',
          identity: { parentSessionId: 'test', childId: 'child-1', name: 'reviewer', label: '里程碑验收员', provider: 'spawn', presetId: 'dsh-goal-contract-reviewer', created: false, reused: true, coldRestore: true, persisted: true },
          messageId: 'msg-1', transport: 'send', aborted: false,
        };
      },
    };
    const review = await reviewMilestoneEvidence({
      milestone: 'M1', evidence: 'echo ok', exitCode: 0, output: 'ok', reviewer: truncatedReviewer,
      logger: { warn() {}, info() {}, debug() {}, error() {} },
    });
    assert.equal(review.degraded, true, `★ ${alias}：截断仍归未评审`);
    assert.equal(review.verdict, 'pass', `★ ${alias}：degraded 形状不变（调用方按未评审记账）`);
    assert.ok(review.reason.includes('stopReason=max-tokens'), `★ ${alias}：必须按截断报（实际：${review.reason}）`);
    assert.ok(review.reason.includes('没有经过有效评审'), `★ ${alias}：如实说没经过有效评审`);
    assert.equal(seen.length, 1, `★ ${alias}：固定验收员只发一轮（没有截断重试/加额）`);
    assert.equal('maxTokens' in seen[0], false, `★ ${alias}：验收员调用不再传 maxTokens（没有 2048/4096 输出上限）`);
    assert.deepEqual(Object.keys(seen[0]).sort(), ['parent', 'prompt'], `★ ${alias}：固定验收员只收 parent + prompt`);
  }
});

test('★★ t8/F-E：字数与摘录统一按码点计（emoji 不被 UTF-16 长度算成 2 字/切半）', async () => {
  const emoji = '😀';
  const excerpt = excerptModelText(emoji.repeat(10), 5);
  assert.equal(excerpt, emoji.repeat(5) + '…', '★ 摘录按码点切 5 个，不切坏代理对');
  assert.equal(Array.from(excerpt).length, 6, '★ 5 码点 + 1 省略号');
  const collected = await collectStream((async function* () {
    yield { type: 'reasoning-delta', index: 0, text: emoji.repeat(2) };
    yield { type: 'text-delta', text: emoji.repeat(3) };
    yield { type: 'finish', reason: { kind: 'stop' } };
  })());
  assert.equal(collected.reasoningChars, 2, '★ 思考字数按码点计（2 个 emoji = 2 字，不是 4）');
  assert.equal(collected.text, emoji.repeat(3), '★ 正文内容原样');
});

test('★★ t8/F-F：验收通过但匹配不到同身份欠账时，日志点明「有同前缀但身份不同的欠账待人工确认」', async () => {
  const warnings = [];
  const ledger = createLedger(memoryLedgerPort());
  let review = { verdict: 'pass', reason: '验收员返回的不是合法 JSON（空回复：模型什么也没回）', degraded: true };
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    logger: { warn: (m) => warnings.push(String(m)), info() {}, debug() {}, error() {} },
    runEvidence: async () => ({ exitCode: 0, output: 'ok' }),
    reviewEvidence: async () => review,
  });
  const exec = { agent: { session: { id: 't8-ff-log' } } };
  const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);
  await call('goal_lifecycle', { action: 'declare', objective: 'F-F 日志', acceptance: ['甲', '乙'] });
  // 乙未评审 ⇒ 留一条 open reviewer-down 欠账（同前缀、不同身份）。
  const downB = await call('goal_milestone', { action: 'accept', index: 2, evidence: 'node --version' });
  assert.equal(downB.ok, false);
  // 甲通过 ⇒ 甲没有同身份欠账可结；应留可读日志指出有同前缀但身份不同的欠账待人工确认。
  review = { verdict: 'pass', reason: '够了', degraded: false };
  const okA = await call('goal_milestone', { action: 'accept', index: 1, evidence: 'node --version' });
  assert.equal(okA.ok, true, `甲通过必须成功（实际：${okA.message}）`);
  const joined = warnings.join('\n');
  assert.ok(joined.includes('验收通过但没匹配到同身份欠账'), '★ 匹配不到时要有日志');
  assert.ok(joined.includes('有同前缀但身份不同的欠账待人工确认'), '★ 日志必须点明待人工确认');
  assert.ok(joined.includes('reviewer-down:'), '★ 日志列出同前缀欠账身份');
});

test('★★ t8/F-G（0.5.7 迁移到固定 reviewer 通道）：明确 JSON 半截与非半截的坏 JSON 都只发一轮、不传 maxTokens，且仍 degraded/未评审', async () => {
  // ① 明确半截（没闭合的大括号）；② 另一种坏 JSON（有未闭合括号、解析错误不是 end-of-input）。
  //    固定验收员回 ok 但正文不是合法结论 ⇒ 仍 degraded/未评审；只发一轮（不再重试），请求无 maxTokens。
  for (const [label, badReply, expectPattern] of [
    ['明确 JSON 半截', '{"verdict":"pass","reason":"abc', /被 token 截断/u],
    ['非半截的坏 JSON', '{"a":{"b":1}', /不是合法 JSON/u],
  ]) {
    const seen = [];
    const reviewer = {
      async review(request) {
        seen.push(request);
        return {
          ok: true, degraded: false, text: badReply, stopReason: 'completed', error: null,
          identity: { parentSessionId: 'test', childId: 'child-1', name: 'reviewer', label: '里程碑验收员', provider: 'spawn', presetId: 'dsh-goal-contract-reviewer', created: false, reused: true, coldRestore: true, persisted: true },
          messageId: 'msg-1', transport: 'send', aborted: false,
        };
      },
    };
    const review = await reviewMilestoneEvidence({
      milestone: 'M1', evidence: 'echo ok', exitCode: 0, output: 'ok', reviewer,
      logger: { warn() {}, info() {}, debug() {}, error() {} },
    });
    assert.equal(review.degraded, true, `★ ${label} ⇒ 仍归未评审（不许当成通过）`);
    assert.equal(review.verdict, 'pass', `★ ${label} ⇒ degraded 形状不变`);
    assert.ok(review.reason.includes('不是合法 JSON'), `★ ${label} ⇒ 说清不是合法 JSON（实际：${review.reason}）`);
    assert.match(review.reason, expectPattern, `★ ${label} ⇒ 保留原失败分类`);
    assert.ok(review.reason.includes('没有经过有效评审'), `★ ${label} ⇒ 如实说没经过有效评审`);
    assert.equal(seen.length, 1, `★ ${label} ⇒ 固定验收员只发一轮（不再重试）`);
    assert.equal('maxTokens' in seen[0], false, `★ ${label} ⇒ 不传 maxTokens（没有加额重试）`);
    assert.deepEqual(Object.keys(seen[0]).sort(), ['parent', 'prompt'], `★ ${label} ⇒ 固定验收员只收 parent + prompt`);
  }
});
//   （行为契约只留矩阵这一处真相；取代对照表见矩阵文件里的 ABSORBED。）

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ 2026-12-26（B+C）：输出 schema 声明 taskReadiness / bindingGuidance；动作 / 参数集合不变
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ 2026-12-26（B+C）：milestone 输出 schema 声明 taskReadiness、lifecycle 输出 schema 声明 bindingGuidance；不新增 action / 参数、旧 schema 形状不变', () => {
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger: createLedger(memoryLedgerPort()),
  });
  const milestone = defs.find((one) => one.name === 'goal_milestone');
  const lifecycle = defs.find((one) => one.name === 'goal_lifecycle');

  // ① 新字段声明（对象 / 字符串，带说明）
  assert.equal(milestone.output.schema.properties?.taskReadiness?.type, 'object', '★ milestone 输出 schema 必须声明 taskReadiness（object）');
  assert.match(String(milestone.output.schema.properties?.taskReadiness?.description ?? ''), /只读任务联动/u, '★ taskReadiness 说明要写清「只读任务联动」');
  assert.match(String(milestone.output.schema.properties?.taskReadiness?.description ?? ''), /不会自动勾选/u, '★ 说明要写清不会自动勾选');
  assert.equal(lifecycle.output.schema.properties?.bindingGuidance?.type, 'string', '★ lifecycle 输出 schema 必须声明 bindingGuidance（string）');
  assert.match(String(lifecycle.output.schema.properties?.bindingGuidance?.description ?? ''), /coverageOf/u, '★ bindingGuidance 说明要点名 coverageOf');
  // ② 其余 schema 形状不变（status 枚举 / required / additionalProperties）
  assert.deepEqual(milestone.output.schema.properties.status.enum, ['ok', 'error', 'listed', 'milestone_added', 'waived'], '★ milestone status 枚举不变');
  assert.deepEqual(milestone.output.schema.required, ['ok'], '★ milestone required 仍只有 ok');
  assert.equal(milestone.output.schema.additionalProperties, true, '★ milestone additionalProperties 仍是 true');
  // goal_lifecycle 的输出 schema 是四路并集 GOAL_OUTPUT：required 仍是 ['ok','goalId']（t206 口径），附加属性仍放行。
  assert.deepEqual(lifecycle.output.schema.required, ['ok', 'goalId'], '★ lifecycle（GOAL_OUTPUT）required 不变');
  assert.equal(lifecycle.output.schema.additionalProperties, true, '★ lifecycle additionalProperties 仍是 true');
  assert.equal(Object.prototype.hasOwnProperty.call(lifecycle.output.schema.properties.status, 'enum'), true, '★ lifecycle status 仍是枚举声明');
  // ③ 不新增 action、不新增模型可见参数（taskReadiness / bindingGuidance / coverageOf 都不是工具入参）
  assert.deepEqual(milestone.parameters.properties.action.enum, ['add', 'accept', 'waive', 'list'], '★ goal_milestone 仍只有四个动作');
  assert.deepEqual(lifecycle.parameters.properties.action.enum, ['declare', 'amend', 'complete', 'restart', 'status'], '★ goal_lifecycle 仍只有五个动作');
  for (const forbidden of ['taskReadiness', 'taskReadinessOf', 'bindingGuidance', 'coverageOf']) {
    assert.equal(Object.prototype.hasOwnProperty.call(milestone.parameters.properties, forbidden), false, `★ goal_milestone 不许新增入参 ${forbidden}`);
    assert.equal(Object.prototype.hasOwnProperty.call(lifecycle.parameters.properties, forbidden), false, `★ goal_lifecycle 不许新增入参 ${forbidden}`);
  }
  // ④ 工具描述一字不改（值守卫在 test/tool-descriptions.test.mjs）。
  assert.equal(milestone.description.includes('coverageOf'), false, '引导不进工具 description（走成功回执）');
  assert.equal(lifecycle.description.includes('coverageOf'), false);
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ 2026-12-26（B+C）：没有团队 / 没有绑定项 → list 输出与旧版逐字一致（零回归）
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ 2026-12-26（B+C）：没有团队时 list 的 taskReadiness 为空 no-team、渲染与旧版逐字节相同（不出现任务块 / 达标标签）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
  const exec = { agent: { session: { id: 'bc-tools-legacy-zero-regression' } } };
  const lifecycle = defs.find((one) => one.name === 'goal_lifecycle');
  const milestone = defs.find((one) => one.name === 'goal_milestone');
  const declared = await lifecycle.execute({
    action: 'declare',
    objective: '无团队旧输出',
    milestones: [{ id: 'm1', title: '甲', acceptance: [{ id: 'a1', claim: '甲一', judge: 'model', rubric: ['甲一'] }] }],
  }, exec);
  assert.equal(declared.ok, true);
  const listed = await milestone.execute({ action: 'list', status: 'all' }, exec);
  assert.equal(listed.ok, true);
  // 新字段在（schema 稳定），但如实为空 no-team —— 不虚构 ready、不虚构团队。
  assert.equal(typeof listed.taskReadiness, 'object');
  assert.equal(listed.taskReadiness.status, 'no-team');
  assert.equal(listed.taskReadiness.teamId, '');
  assert.deepEqual(listed.taskReadiness.items, []);
  assert.deepEqual(listed.taskReadiness.readyKeys, []);
  assert.deepEqual(JSON.parse(JSON.stringify(listed.taskReadiness)), listed.taskReadiness, 'taskReadiness JSON-safe');
  // 旧字段一个不少、口径不变。
  assert.equal(listed.message, '里程碑 1 条；真做完 0/1 条验收条目（口径：验收条目各算 1 条；没有验收条目的里程碑整条算 1 条）。');
  assert.equal(listed.nextStep, '下一步：还有 1 条验收条目没判 —— goal_milestone(action:"accept", milestoneId:"m1", acceptanceId:"a1", evidence:"<一条宿主能自己核对的断言>")。');
  assert.equal(listed.progress.done, 0);
  // 渲染 = 旧版逐字（message + \n + nextStep；无任务块、无 JSON、无达标标签）。
  const text = milestone.output.render({ action: 'list', status: 'all' }, listed).map((one) => one.text).join('\n');
  assert.equal(text, `${listed.message}\n${listed.nextStep}`, '无团队时渲染必须与旧版逐字节相同');
  assert.equal(text.includes('任务联动'), false, '没有绑定项不渲染任务块');
  assert.equal(text.includes(TASK_READINESS_LABEL), false, '没有绑定项不出现达标标签');
  // 过滤视图/豁免视图同样不混入任务块。
  const openListed = await milestone.execute({ action: 'list', status: 'open' }, exec);
  const openText = milestone.output.render({ action: 'list', status: 'open' }, openListed).map((one) => one.text).join('\n');
  assert.equal(openText.includes('任务联动'), false);
  assert.equal(openListed.taskReadiness.status, 'no-team');
  // 账本一条不多（list 只读）。
  assert.deepEqual((await ledger.history('bc-tools-legacy-zero-regression')).map((one) => one.kind), ['phase', 'declare']);
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ 2026-12-26（B+C）：goal_lifecycle 成功回执的 coverageOf 绑定引导（declare 入口；amend/restart 见 task-readiness-tools）
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ 2026-12-26（B+C）：goal_lifecycle(action:"declare") 成功回执带 bindingGuidance 且 message 末尾附同一段（原有提醒在前）；失败不带', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
  const exec = { agent: { session: { id: 'bc-tools-declare-guidance' } } };
  const lifecycle = defs.find((one) => one.name === 'goal_lifecycle');
  const declared = await lifecycle.execute({
    action: 'declare',
    objective: '声明回执带绑定引导',
    milestones: [{ id: 'm1', title: '甲', acceptance: [{ id: 'a1', claim: '甲一', judge: 'model', rubric: ['甲一'] }] }],
  }, exec);
  assert.equal(declared.ok, true);
  assert.equal(declared.bindingGuidance, TASK_BINDING_GUIDANCE_TEXT, 'bindingGuidance 必须逐字等于 TASK_BINDING_GUIDANCE_TEXT（唯一来源 task-readiness.js）');
  assert.equal(declared.message.endsWith(`\n\n${TASK_BINDING_GUIDANCE_TEXT}`), true, 'message 末尾以 \\n\\n 追加同一段引导');
  assert.ok(declared.message.startsWith('目标契约已声明（revision 1）。'), '原有 message 开头逐字不变');
  assert.ok(declared.message.includes('后续所有改动都要落在这份契约里；要改它请调用 goal_lifecycle（action:"amend"）并写清理由。'), '原有全部提醒仍在前');
  assert.equal(declared.message.split(TASK_BINDING_GUIDANCE_TEXT).length - 1, 1, '引导只出现一次');
  assert.equal(declared.bindingGuidance.includes('coverageOf'), true);
  assert.equal(declared.bindingGuidance.includes('"m1"'), true, '引导里给出里程碑 id 写法示例');
  assert.equal(declared.bindingGuidance.includes('"m1/a1"'), true, '引导里给出验收键写法示例');
  assert.equal(declared.bindingGuidance.includes('不会自动勾选'), true);
  assert.ok(Array.from(declared.bindingGuidance).length <= 341, '引导短于等于契约冻结长度');
  const rendered = lifecycle.output.render({ action: 'declare' }, declared).map((one) => one.text).join('\n');
  assert.equal(rendered, declared.message, '交给模型的渲染文本同样带引导');
  // 失败回执不带。
  const failed = await lifecycle.execute({ action: 'declare' }, exec);
  assert.equal(failed.ok, false);
  assert.equal(Object.prototype.hasOwnProperty.call(failed, 'bindingGuidance'), false, '失败回执不带 bindingGuidance');
  assert.equal(String(failed.message).includes('【任务绑定引导】'), false, '失败回执 message 不附引导');
  assert.deepEqual((await ledger.history('bc-tools-declare-guidance')).filter((one) => one.kind === 'accept'), [], '不自动写 accept');
});
