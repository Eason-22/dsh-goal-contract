/**
 * 漂移规则与守卫接线的用例。
 *
 * ⚠ 本文件**不写命名辅助函数**（图谱闸按「新增函数」授权，测试里的辅助函数
 *   也会被算成未授权的 fn_added）——一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CLASSIFY_ALLOW,
  CLASSIFY_ASKABLE,
  CLASSIFY_DANGER,
  DANGER_KIND_DATA,
  DANGER_KIND_FLOW,
  DANGER_KIND_PUBLISH,
  DANGER_KIND_SECRET,
  MATCH_MODE_EXACT,
  MATCH_MODE_EXPANDED,
  MATCH_MODE_NONE,
  MATCH_MODE_SUFFIX,
  NO_CONTRACT_MESSAGE,
  NO_PROGRESS_ROUNDS,
  NATIVE_GOAL_TOOL_NAMES,
  RULE_COMMAND_DENIED,
  RULE_COORDINATION_ALLOWED,
  RULE_NATIVE_GOAL_REWRITE,
  RULE_NO_CONTRACT,
  RULE_NO_CONTRACT_DEGRADED,
  RULE_NO_PROGRESS,
  RULE_NONE,
  RULE_OWN_TOOL,
  RULE_PATH_DENIED,
  RULE_PATH_NOT_ALLOWED,
  OWN_TOOL_NAMES,
  actionFromExecution,
  allowMatchMode,
  classifyToolCall,
  classifyToolCallDetail,
  describeRoot,
  detectWorkspaceRoot,
  evaluateAction,
  evaluateNoContract,
  formatDenial,
  formatNoContractDenial,
  isDegradedRoot,
  isMutatingAction,
  isNativeGoalTool,
  isOwnTool,
  isRouteBlockingTool,
  matchesAnyPath,
  milestoneWordingHints,
  normalizePath,
  pathMatchMode,
  pathMatches,
} from '../src/rules.js';

// ★ 工具清单从常量派生：手写数字会在加工具时漂（2026-11-06 加 goal_accept 就漂了一次）。
// ★★★ task-A-1：真机只注册**对外可见**的那一份（`goal_claim` 合并了 goal_ack + goal_contract_claim）。
import { GOAL_TOOL_NAMES, GOAL_TOOL_NAMES_VISIBLE } from '../src/tools.js';
import { apply } from '../src/index.js';
import {
  DECISION_COORDINATION_ALLOWED,
  DECISION_DEGRADED_ALLOWED,
  DECISION_SUFFIX_MATCH_ALLOWED,
  GUARD_DECISIONS_LOG_NAME,
  RULE_ALLOW_SUFFIX_MATCH,
  applyErrorLogPath,
  guardDecisionsLogPath,
  readGuardDecisions,
  writeGuardDecision,
} from '../src/index.js';
// ★★ t79：判定记录改成**异步**写（唯一写入口 appendBoundedLine）⇒
//   「写完马上读同一个文件」必须先 await flushBoundedAppends()，否则读到 0 行。
import { flushBoundedAppends } from '../src/state-route.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/rules.test.mjs' });

/** 真机实测：宿主给的 cwd 是 DSH profile 目录（不是会话工作区）。 */
const PROFILE_DIR = 'C:/Users/Administrator/.dsh/profiles/desktop';

/** 本仓根目录（绝对路径样例用它；跨机器不写死）。 */
const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\\/g, '/').replace(/\/+$/, '');

/**
 * 「插件目录下的文件」这条 allow 条目 —— **从 ROOT 派生，不写死目录名**。
 *
 * ★ 为什么不能写死：目录名会跟着插件改名一起变（目录改名是宿主层的事），
 *   而 ROOT 是**真实路径**（`new URL('..', import.meta.url)` 算出来的）。
 *   写死的话，改名前后总有一边对不上：写死新名 → 目录还没改时后缀匹配失配、
 *   写操作被误判成越界；写死旧名 → 目录改完之后同样失配。
 *   派生的写法两边都对：目录叫什么，这条 allow 就叫什么。
 *
 * ★ 父目录名（`plugins/`）同样必须派生，不能写死：仓库不一定检出在 `plugins/`
 *   下面 —— CI 的干净克隆是 `…/repo`，GitHub runner 是 `/home/runner/work/<repo>/<repo>`。
 *   父目录名一写死，这条 allow 就与真实路径脱钩：目标路径的后缀压根匹配不上它，
 *   写操作被误判成越界（根不可信时的后缀兜底也救不回来）。
 */
const PLUGIN_DIR_ALLOW = `${path.basename(path.dirname(ROOT))}/${path.basename(ROOT)}/**`;

const CONTRACT = {
  revision: 1,
  objective: '做目标面板',
  allow: ['src/**', 'test/**'],
  deny: ['dist/**', 'git push'],
  acceptance: ['测试通过'],
  updatedAt: 0,
};

test('规则：写类动作的路径不在 allow → hard / path-not-allowed', () => {
  const verdict = evaluateAction({
    contract: CONTRACT,
    // ★ t28（M13）起「纯文档路径默认放行」，所以这里换成一条**源码**路径来验证
    //   「不在 allow 里就拦」这条规则本身（docs/readme.md 现在属于默认放行）。
    action: { kind: 'write', path: 'scripts/build.js', tool: 'write_file' },
  });
  assert.equal(verdict.verdict, 'hard');
  assert.equal(verdict.rule, RULE_PATH_NOT_ALLOWED);
  assert.match(verdict.detail, /scripts\/build\.js/);
});

test('规则：路径命中 deny → hard / path-denied（deny 比 allow 先判）', () => {
  const verdict = evaluateAction({
    contract: CONTRACT,
    action: { kind: 'write', path: 'dist/bundle.js', tool: 'write_file' },
  });
  assert.equal(verdict.verdict, 'hard');
  assert.equal(verdict.rule, RULE_PATH_DENIED, 'deny 是更强的边界，要先报它');
  assert.match(verdict.detail, /dist\/\*\*/);
});

test('规则：命令文本命中 deny 关键词 → hard / command-denied', () => {
  const verdict = evaluateAction({
    contract: CONTRACT,
    action: { kind: 'command', command: 'git push origin main', tool: 'run_command' },
  });
  assert.equal(verdict.verdict, 'hard');
  assert.equal(verdict.rule, RULE_COMMAND_DENIED);
  assert.match(verdict.detail, /git push/);
});

test('规则：连续 N 轮无进展 → soft / no-progress；未到门槛 → ok', () => {
  const soft = evaluateAction({
    contract: CONTRACT,
    action: { kind: 'other', roundsSinceProgress: NO_PROGRESS_ROUNDS },
  });
  assert.equal(soft.verdict, 'soft');
  assert.equal(soft.rule, RULE_NO_PROGRESS);
  const under = evaluateAction({
    contract: CONTRACT,
    action: { kind: 'other', roundsSinceProgress: NO_PROGRESS_ROUNDS - 1 },
  });
  assert.equal(under.verdict, 'ok');
});

test('规则：没命中任何规则 → ok；没有契约 / 空契约 → 一律放行', () => {
  const ok = evaluateAction({
    contract: CONTRACT,
    action: { kind: 'write', path: 'src/index.js', tool: 'write_file' },
  });
  assert.equal(ok.verdict, 'ok');

  const noContract = evaluateAction({ contract: null, action: { kind: 'write', path: 'dist/x.js' } });
  assert.equal(noContract.verdict, 'ok');
  const emptyContract = evaluateAction({
    contract: { objective: '', allow: [], deny: [], acceptance: [] },
    action: { kind: 'write', path: 'dist/x.js' },
  });
  assert.equal(emptyContract.verdict, 'ok', '用户还没声明目标时不能拦人');
});

test('路径匹配：** 后缀前缀匹配 + 分隔符归一化', () => {
  assert.equal(normalizePath('src\\a\\b.js'), 'src/a/b.js');
  assert.equal(normalizePath('./src/a.js'), 'src/a.js');
  assert.equal(pathMatches('**', 'anything/at/all'), true);
  assert.equal(pathMatches('src/**', 'src/a/b.js'), true);
  assert.equal(pathMatches('src/**', 'src/a.js'), true);
  assert.equal(pathMatches('src/**', 'srca/x.js'), false, '前缀必须按目录边界算');
  assert.equal(pathMatches('src/**', 'other/x.js'), false);
  assert.equal(pathMatches('src/index.js', 'src/index.js'), true);
  assert.equal(pathMatches('src/index.js', 'src/other.js'), false);
  assert.equal(pathMatches('src/**', 'src\\a\\b.js'), true, '分隔符归一化后仍要匹配');
});

test('规则是纯函数：同输入两次结果逐字节一致，且不带时间戳', () => {
  const input = { contract: CONTRACT, action: { kind: 'write', path: 'dist/x.js', tool: 'write_file' } };
  const first = evaluateAction(input);
  const second = evaluateAction(input);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.deepEqual(Object.keys(first).sort(), ['detail', 'rule', 'verdict']);
  assert.ok(!/\d{13}/.test(JSON.stringify(first)), '纯函数不该把时间戳写进结果');
});

test('拒绝文本说清三件事：哪条规则、命中哪条边界、怎么办', () => {
  const action = { kind: 'write', path: 'dist/bundle.js', tool: 'write_file' };
  const verdict = evaluateAction({ contract: CONTRACT, action });
  const text = formatDenial(verdict, action, CONTRACT);
  assert.match(text, /目标契约守卫/);
  assert.match(text, /path-denied/);
  assert.match(text, /dist\/bundle\.js/);
  assert.match(text, /goal_lifecycle（action:"amend"）/);
});

test('动作抽取：从执行上下文里找出路径 / 命令 / 写类工具', () => {
  const write = actionFromExecution({ name: 'write_file', args: { path: 'src\\a.js' } });
  assert.equal(write.kind, 'write');
  assert.equal(write.path, 'src/a.js');
  const command = actionFromExecution({ name: 'run_command', args: { command: 'npm test' } });
  assert.equal(command.kind, 'command');
  assert.equal(command.command, 'npm test');
  const read = actionFromExecution({ name: 'read_file', args: { path: 'src/a.js' } });
  assert.equal(read.kind, 'read');
});

test('守卫接线（t2）：hard 命中仍拦；**没有契约不再拦**；放行 → undefined', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-guard-'));
  const logs = [];
  const registered = [];
  let guard = null;
  const ctx = {
    logger: {
      info: (...args) => logs.push(['info', ...args]),
      warn: (...args) => logs.push(['warn', ...args]),
      debug: () => {},
    },
    provide: () => {},
    inject: (_deps, callback) => callback({
      tools: {
        register: (definition) => { registered.push(definition); return () => {}; },
        guard: (fn) => { guard = fn; return () => {}; },
      },
      effect: (fn) => { fn(); },
    }),
  };

  try {
    // apply 现在返回 Promise（启动预热是异步的）→ 必须 await 才拿到已挂好守卫的服务。
    const service = await apply(ctx, { stateDir: tmp });
    assert.equal(typeof guard, 'function', '守卫必须挂到 ctx.tools.guard 上');

    const exec = { agent: { session: { id: 's1' } } };
    const declare = registered.find((definition) => definition.name === 'goal_lifecycle');
    assert.ok(declare, '四个工具要注册上');
    const declared = await declare.execute({ action: 'declare', 
      objective: '做目标面板',
      allow: ['src/**'],
      deny: ['dist/**'],
    }, exec);
    assert.equal(declared.ok, true);

    // 第一次调用：缓存还是冷的 → 放行，并顺手异步刷新一次契约快照
    assert.equal(guard({ name: 'read_file', args: { path: 'src/index.js' }, agent: { session: { id: 's1' } } }), undefined);
    await new Promise((resolve) => setTimeout(resolve, 10));

    // 快照热了：越界的写操作被拦下，文本里有规则名与目标路径
    const denial = guard({
      name: 'write_file',
      args: { path: 'dist/bundle.js' },
      agent: { session: { id: 's1' } },
    });
    assert.equal(typeof denial, 'string', 'hard 命中必须返回拒绝文本');
    assert.match(denial, /path-denied/);
    assert.match(denial, /dist\/bundle\.js/);

    // 范围内的写操作照常放行
    assert.equal(guard({
      name: 'write_file',
      args: { path: 'src/panel.js' },
      agent: { session: { id: 's1' } },
    }), undefined);

    // 没有契约的会话：改东西的动作被硬闸拦下（先声明目标再动手）
    const noContractDenial = guard({
      name: 'write_file',
      args: { path: 'dist/other.js' },
      agent: { session: { id: 's2' } },
    });
    // ★★ t2：无契约硬闸**默认关闭** —— 没有契约时改东西不再被拦。
    assert.equal(noContractDenial, undefined, '★ t2：没有契约时改东西不再被拦（无契约硬闸默认关闭）');

    // 只读动作永远放行（读一读不需要先立规矩）
    assert.equal(guard({
      name: 'read_file',
      args: { path: 'src/other.js' },
      agent: { session: { id: 's2' } },
    }), undefined);

    // goal_lifecycle 自己永远放行（不然就没法声明契约）
    assert.equal(guard({
      name: 'goal_lifecycle',
      args: { objective: '随便写个目标' },
      agent: { session: { id: 's2' } },
    }), undefined);

    // soft：只记信号，不拦
    const soft = guard({
      name: 'noop',
      agent: { session: { id: 's1' } },
      roundsSinceProgress: NO_PROGRESS_ROUNDS,
    });
    assert.equal(soft, undefined, 'soft 不拦截');
    assert.equal(service.softSignals.length, 1, 'soft 信号要挂到服务上（下一单 LLM 二审用）');
    assert.equal(service.softSignals[0].rule, RULE_NO_PROGRESS);
    assert.ok(logs.some(([level]) => level === 'warn'), 'soft 要记一条 warn');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('硬闸：没有契约时，改东西的动作 → hard / no-contract；只读动作放行', () => {
  const write = evaluateNoContract({ action: { kind: 'write', path: 'src/a.js', tool: 'write_file' } });
  assert.equal(write.verdict, 'hard');
  assert.equal(write.rule, RULE_NO_CONTRACT);
  assert.equal(write.detail, NO_CONTRACT_MESSAGE);
  assert.match(write.detail, /goal/);

  assert.equal(evaluateNoContract({ action: { kind: 'command', command: 'npm test', tool: 'pwsh' } }).verdict, 'hard');
  // 派活类：改团队状态的那种（不是协调类）照样硬拦。
  assert.equal(evaluateNoContract({ action: { kind: 'dispatch', tool: 'agent_teams_create_task' } }).verdict, 'hard');
  assert.equal(evaluateNoContract({ action: { kind: 'manage', tool: 'plugin_manager' } }).verdict, 'hard');

  const read = evaluateNoContract({ action: { kind: 'read', path: 'src/a.js', tool: 'read' } });
  assert.equal(read.verdict, 'ok', '只读动作永远放行');
  assert.equal(evaluateNoContract({ action: { kind: 'other', tool: 'web_search' } }).verdict, 'ok');
});

test('★ 回归（缺陷 B）：协调 / 通信 / 提问类工具无契约也放行（求助永远开着）', () => {
  // 真机实测：成员连 agent_teams_send_message（找队长求助）都被同一个闸拦下，
  // 只能干等 attempt 超时 —— 闸不得存在「解不开」的状态。
  for (const tool of [
    'agent_teams_send_message',
    'agent_teams_status',
    'agent_teams_claim_task',
    'agent_teams_update_task',
    'ask_user_question',
    'intake_card',
    'intake_elicit',
    'goal_lifecycle',
  ]) {
    const verdict = evaluateNoContract({ action: { kind: 'dispatch', tool } });
    assert.equal(verdict.verdict, 'ok', `${tool} 永不被无契约硬闸拦`);
    assert.equal(verdict.rule, RULE_COORDINATION_ALLOWED);
  }
  // 但**写类**照样拦（别把闸整个废掉）。
  for (const tool of ['write', 'edit', 'pwsh', 'plugin_manager', 'terminal_open']) {
    const verdict = evaluateNoContract({ action: { kind: 'write', tool } });
    assert.equal(verdict.verdict, 'hard', `${tool} 仍必须被拦`);
    assert.equal(verdict.rule, RULE_NO_CONTRACT);
  }
});

test('★ 回归（缺陷 B）：调用方拿不到 goal_lifecycle → 降级放行（不死锁）', () => {
  // 成员的工具白名单剥掉了 goal_* → 要求他先声明就是死锁 → 必须降级放行。
  const degraded = evaluateNoContract({
    action: { kind: 'write', path: 'src/a.js', tool: 'write' },
    canDeclare: false,
  });
  assert.equal(degraded.verdict, 'ok', '拿不到 goal 时不许把人锁死');
  assert.equal(degraded.rule, RULE_NO_CONTRACT_DEGRADED);
  assert.match(degraded.detail, /拿不到 goal/);

  // 能拿到 goal_lifecycle → 照旧硬拦（闸还是闸）。
  const locked = evaluateNoContract({
    action: { kind: 'write', path: 'src/a.js', tool: 'write' },
    canDeclare: true,
  });
  assert.equal(locked.verdict, 'hard');
  assert.equal(locked.rule, RULE_NO_CONTRACT);
});

// ── 真机事故：计划模式被无契约闸拦下（整轮对话失败） ──────────────────────
//
// ★ 事故现象（用户实测）：新会话里用计划模式，模型调 `exit_plan_mode` 呈交计划
//   → 被无契约硬闸拦下（报「这个会话还没有目标契约，先调用 goal_lifecycle …」），
//   随后整轮对话失败（宿主返回 MALFORMED_RESPONSE）。
// ★ 根因：判据是「**这个工具名在不在白名单里**」—— 列一个漏一个：
//   `exit_plan_mode` / `todo_write` / `create_goal` / `update_goal` 都不在名单里，
//   被当成「会改东西」硬拦。计划模式本来就是**用来定目标的**，
//   要求它先有目标才能提计划 = 把唯一的出路堵死。
// ★ 修法：判据换成「**这个动作改不改东西**」，未知工具一律当「不改东西」放行。

test('★ 真机事故回归：计划模式不能被无契约闸拦（真机事故：整轮对话失败）', () => {
  const verdict = evaluateNoContract({
    action: actionFromExecution({
      name: 'exit_plan_mode',
      args: { plan: '# 修闸计划\n\n1. 先声明目标契约\n2. 再改文件' },
    }),
  });
  assert.equal(verdict.verdict, 'ok', '计划模式不能被无契约闸拦');
  assert.notEqual(verdict.rule, RULE_NO_CONTRACT, '不许命中 no-contract');
  assert.doesNotMatch(verdict.detail, /goal/, '放行时不许再要求先声明目标');
  // 计划正文**不许**被当成目标路径（正文被当路径 → 越界 → 整轮失败的老坑）。
  const action = actionFromExecution({
    name: 'exit_plan_mode',
    args: { plan: '# 计划\n\n改 src/index.js 与 C:/tmp/x.txt' },
  });
  assert.equal(action.path, '', '计划正文不许被当成文件路径');
  assert.equal(action.kind, 'other', '计划类动作不是写类');
  assert.equal(isMutatingAction(action), false, '计划类动作不改任何东西');
});

test('★ 真机事故回归（接线层）：exit_plan_mode 不返回任何拒绝文案', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-planmode-'));
  let guard = null;
  const toolsService = {
    register: () => () => {},
    guard: (fn) => { guard = fn; return () => {}; },
    get: (name) => ({ name }),
  };
  const ctx = {
    logger: { info() {}, warn() {}, debug() {} },
    provide: () => {},
    inject: (_deps, callback) => callback({
      tools: toolsService,
      effect: (fn) => { fn(); },
    }),
  };
  try {
    apply(ctx, { stateDir: tmp });
    assert.equal(typeof guard, 'function');
    const denial = guard({
      name: 'exit_plan_mode',
      args: { plan: '# 计划\n\n1. 先声明目标契约' },
      agent: { id: 'member-1' },
    });
    assert.equal(denial, undefined, 'exit_plan_mode 不许返回任何拒绝文案（真机事故：整轮对话失败）');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('★ 判据改成「改不改东西」：不改东西的一律放行（无契约时 verdict=ok）', () => {
  // ① 计划 / 记账类：只表达意图，不改任何东西。
  for (const tool of [
    'exit_plan_mode',
    'todo_write',
    'create_goal',
    'get_goal',
    'update_goal',
    'skill',
    'present',
  ]) {
    const verdict = evaluateNoContract({ action: actionFromExecution({ name: tool, args: {} }) });
    assert.equal(verdict.verdict, 'ok', `${tool} 必须放行`);
    assert.notEqual(verdict.rule, RULE_NO_CONTRACT, `${tool} 不许命中 no-contract`);
  }
  // ② 提问 / 协调类：求助永远开着。
  for (const tool of [
    'ask_user_question',
    'agent_teams_send_message',
    'agent_teams_status',
    'agent_teams_claim_task',
    'agent_teams_update_task',
  ]) {
    const verdict = evaluateNoContract({ action: actionFromExecution({ name: tool, args: {} }) });
    assert.equal(verdict.verdict, 'ok', `${tool} 必须放行`);
    assert.notEqual(verdict.rule, RULE_NO_CONTRACT, `${tool} 不许命中 no-contract`);
  }
  // ③ goal_* / intake_* 前缀：记账与需求质询，不改用户的成果。
  for (const tool of [
    'goal_lifecycle',
    'goal_amend',
    'goal_lifecycle',
    'goal_query',
    'intake_elicit',
    'intake_ask',
    'intake_card',
    'intake_cards',
    'intake_dims',
    'intake_purity',
    'intake_receipt',
    'intake_verify',
    'intake_confirm',
  ]) {
    const verdict = evaluateNoContract({ action: actionFromExecution({ name: tool, args: {} }) });
    assert.equal(verdict.verdict, 'ok', `${tool} 必须放行`);
    assert.notEqual(verdict.rule, RULE_NO_CONTRACT, `${tool} 不许命中 no-contract`);
  }
  // ④ 只读工具：读一读 / 查一查永远放行（不许回退）。
  for (const tool of ['read', 'grep', 'glob', 'web_search', 'web_fetch', 'codekg_query']) {
    const verdict = evaluateNoContract({ action: actionFromExecution({ name: tool, args: {} }) });
    assert.equal(verdict.verdict, 'ok', `${tool} 必须放行`);
    assert.notEqual(verdict.rule, RULE_NO_CONTRACT, `${tool} 不许命中 no-contract`);
  }
});

test('★ 判据改成「改不改东西」：会改东西的仍然硬拦，且拒绝文案点名 goal_lifecycle', () => {
  for (const tool of [
    'write',
    'edit',
    'pwsh',
    'terminal_send',
    'plugin_manager',
    'agent_teams_create',
  ]) {
    const verdict = evaluateNoContract({ action: actionFromExecution({ name: tool, args: {} }) });
    assert.equal(verdict.verdict, 'hard', `${tool} 必须被拦`);
    assert.equal(verdict.rule, RULE_NO_CONTRACT, `${tool} 必须命中 no-contract`);
    assert.match(verdict.detail, /goal/, `${tool} 的拒绝文案必须点名 goal_lifecycle`);
  }
});

test('★ 未知工具默认放行（认不出就放行 —— 宁可漏拦，不许把用户锁死）', () => {
  // DSH 明天新增一个我们没见过的工具 foo_bar：无契约时**放行**。
  // 依据：isMutatingAction 认不出它 → 不算改东西 → evaluateNoContract 走「不改东西」那一档。
  const unknown = evaluateNoContract({
    action: actionFromExecution({ name: 'foo_bar', args: { whatever: 1 } }),
  });
  assert.equal(unknown.verdict, 'ok', '认不出的工具默认放行');
  assert.notEqual(unknown.rule, RULE_NO_CONTRACT, '认不出的工具不许命中 no-contract');
  // 但**名字里明写着写**的工具仍然要拦（认得出就不放行）。
  const writer = evaluateNoContract({
    action: actionFromExecution({ name: 'foo_write', args: {} }),
  });
  assert.equal(writer.verdict, 'hard', '名字里明写着 write 的工具仍然被拦');
  assert.equal(writer.rule, RULE_NO_CONTRACT);
});

test('硬闸：改东西的判定（写文件 / 跑命令 / 派活 / 装卸插件 / 改宿主状态）', () => {
  assert.equal(isMutatingAction(actionFromExecution({ name: 'write_file', args: { path: 'src/a.js' } })), true);
  assert.equal(isMutatingAction(actionFromExecution({ name: 'pwsh', args: { command: 'ls' } })), true);
  assert.equal(isMutatingAction(actionFromExecution({ name: 'agent_teams_send_message', args: { to: 'x', content: 'y' } })), true);
  assert.equal(isMutatingAction(actionFromExecution({ name: 'plugin_manager', args: { action: 'set_plugin' } })), true);
  assert.equal(isMutatingAction(actionFromExecution({ name: 'vault_run', args: { action: 'git-push' } })), true);
  assert.equal(isMutatingAction(actionFromExecution({ name: 'read', args: { path: 'src/a.js' } })), false);
  assert.equal(isMutatingAction(actionFromExecution({ name: 'grep', args: { pattern: 'x' } })), false);
  assert.equal(isMutatingAction(actionFromExecution({ name: 'web_fetch', args: { url: 'https://x' } })), false);
  assert.equal(isMutatingAction(actionFromExecution({ name: 'session_search', args: { query: 'x' } })), false);
  assert.equal(isMutatingAction(actionFromExecution({ name: 'get_goal', args: {} })), false);
});

test('硬闸：拒绝文案点名 goal_lifecycle，并说清是哪条规则', () => {
  const text = formatNoContractDenial({ kind: 'write', path: 'src/a.js', tool: 'write_file' });
  assert.match(text, /no-contract/);
  assert.match(text, /goal/);
  assert.match(text, /src\/a\.js/);
});

test('硬闸：config.requireContract === false → 不做无契约拦截（只读照常放行）', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-nogate-'));
  let guard = null;
  const ctx = {
    logger: { info() {}, warn() {}, debug() {} },
    provide: () => {},
    inject: (_deps, callback) => callback({
      tools: {
        register: () => () => {},
        guard: (fn) => { guard = fn; return () => {}; },
      },
      effect: (fn) => { fn(); },
    }),
  };
  try {
    await apply(ctx, { stateDir: tmp, requireContract: false });
    assert.equal(typeof guard, 'function');
    assert.equal(guard({
      name: 'write_file',
      args: { path: 'dist/x.js' },
      agent: { session: { id: 's9' } },
    }), undefined, '关掉硬闸后，没有契约也放行');
    assert.equal(guard({
      name: 'read_file',
      args: { path: 'src/x.js' },
      agent: { session: { id: 's9' } },
    }), undefined);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('★ 回归：路径归一化 —— 相对条目按工作区根展开后能命中绝对目标路径', () => {
  assert.equal(pathMatches('src/**', '/abs/src/a.js', { root: '/abs' }), true);
  assert.equal(pathMatches('src/**', '/abs/src/a/b.js', { root: '/abs' }), true);
  assert.equal(matchesAnyPath(['src/**'], '/abs/src/a.js', { root: '/abs' }), true);
  assert.equal(normalizePath('src/a.js', '/abs'), '/abs/src/a.js');
  assert.equal(normalizePath('./src/a.js', '/abs'), '/abs/src/a.js');
  // 根**可信**时：相对条目只按根展开（根就是边界），不做后缀兜底。
  assert.equal(pathMatches('src/**', '/other/src/a.js', { root: '/abs', trustedRoot: true }), false);
  assert.equal(matchesAnyPath(['src/**'], '/other/src/a.js', { root: '/abs', trustedRoot: true }), false);
  // 根**不可信**时：相对条目改按路径后缀兜底（真机：宿主给的根不是会话工作区）。
  assert.equal(pathMatches('src/**', '/other/src/a.js', { root: '/abs' }), true);
  assert.equal(matchesAnyPath(['src/**'], '/other/src/a.js', { root: '/abs' }), true);
});

test('★ 回归：路径归一化 —— 目录条目（无通配符且是已存在目录）覆盖其下所有文件', () => {
  const isDirectory = (candidate) => candidate === '/abs/src';
  assert.equal(pathMatches('/abs/src', '/abs/src/a.js', { isDirectory }), true);
  assert.equal(pathMatches('/abs/src', '/abs/src/a/b.js', { isDirectory }), true);
  assert.equal(pathMatches('/abs/src', '/abs/other/a.js', { isDirectory }), false);
  // 不是目录就还是精确匹配
  assert.equal(pathMatches('/abs/src', '/abs/src/a.js', { isDirectory: () => false }), false);
});

test('★ 回归：路径归一化 —— 分隔符统一 + Windows 大小写不敏感', () => {
  assert.equal(pathMatches('C:/Work/Src/**', 'c:/work/src/a.js'), true);
  assert.equal(pathMatches('C:\\Work\\Src\\**', 'C:/work/src/a.js'), true);
  assert.equal(pathMatches('C:/Work/Src/**', 'C:/work/srcx/a.js'), false);
});

test('★ 回归：守卫用相对 allow 条目时，绝对目标路径不再被误判越界', () => {
  const action = actionFromExecution({
    name: 'write_file',
    args: { file_path: '/abs/src/a.js' },
    cwd: '/abs',
  });
  assert.equal(action.cwd, '/abs');
  const verdict = evaluateAction({
    contract: { objective: 'x', allow: ['src/**'], deny: [], acceptance: [] },
    action,
  });
  assert.equal(verdict.verdict, 'ok', '相对 allow 展开后应当命中绝对目标路径');
  assert.equal(verdict.rule, RULE_NONE);
});

test('★ 回归：write / edit 工具（参数键是 file_path）必须被认成改状态的动作', () => {
  // 真机 bug：宿主的 write / edit 用 file_path 传路径，认不出路径 → 动作被判「其它」
  // → 无契约硬闸把它放过去了（实测：未声明契约时 write 往 %TEMP% 写文件成功了）。
  const write = actionFromExecution({ name: 'write', args: { file_path: 'C:\\tmp\\probe.txt', content: 'x' } });
  assert.equal(write.kind, 'write');
  assert.equal(write.path, 'C:/tmp/probe.txt');
  assert.equal(isMutatingAction(write), true);

  const edit = actionFromExecution({ name: 'edit', args: { file_path: 'C:\\tmp\\probe.txt' } });
  assert.equal(edit.kind, 'write');
  assert.equal(isMutatingAction(edit), true);

  // 就算路径键完全认不出来，按**工具名**也得算写类
  assert.equal(isMutatingAction(actionFromExecution({ name: 'write', args: { content: 'x' } })), true);
  assert.equal(isMutatingAction(actionFromExecution({ name: 'edit', args: {} })), true);
});

test('★ 回归：改状态的判定覆盖 write / edit / pwsh / bash / agent_teams_* / plugin_manager', () => {
  for (const tool of [
    'write',
    'edit',
    'pwsh',
    'bash',
    'agent_teams_create_task',
    'agent_teams_reassign_task',
    'agent_teams_update_task',
    'plugin_manager',
  ]) {
    assert.equal(isMutatingAction(actionFromExecution({ name: tool, args: {} })), true, `${tool} 必须算改状态`);
  }
  // 只读工具永远放行
  for (const tool of [
    'read',
    'grep',
    'glob',
    'web_fetch',
    'web_search',
    'session_search',
    'session_event_read',
    'cordis_inspect_query',
    'get_goal',
    'goal_query',
  ]) {
    assert.equal(isMutatingAction(actionFromExecution({ name: tool, args: {} })), false, `${tool} 必须放行`);
  }
});

test('★ 回归：goal_lifecycle 之后紧接着的写动作必须放行（快照同步更新，不靠异步刷新）', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-sync-'));
  const registered = [];
  let guard = null;
  const ctx = {
    logger: { info() {}, warn() {}, debug() {} },
    provide: () => {},
    inject: (_deps, callback) => callback({
      tools: {
        register: (definition) => { registered.push(definition); return () => {}; },
        guard: (fn) => { guard = fn; return () => {}; },
      },
      effect: (fn) => { fn(); },
    }),
  };
  try {
    await apply(ctx, { stateDir: tmp });
    const declareTool = registered.find((definition) => definition.name === 'goal_lifecycle');
    assert.ok(declareTool, '四个工具要注册上');

    // ① 没声明契约时：写文件与跑命令**都不再被拦**（t2：无契约硬闸默认关闭）
    const blockedWrite = guard({
      name: 'write',
      args: { file_path: 'src/a.js', content: 'x' },
      agent: { session: { id: 's1' } },
    });
    assert.equal(blockedWrite, undefined, '★ t2：无契约时 write 不再被拦');
    const blockedCommand = guard({
      name: 'pwsh',
      args: { command: 'ls' },
      agent: { session: { id: 's1' } },
    });
    assert.equal(blockedCommand, undefined, '★ t2：无契约时 pwsh 不再被拦');

    // ② 声明契约（工具写入的 key 与守卫查的 key 必须是同一个）
    const declared = await declareTool.execute({ action: 'declare', 
      objective: '做目标面板',
      allow: ['src/**'],
      deny: ['dist/**'],
    }, { agent: { session: { id: 's1' } } });
    assert.equal(declared.ok, true);
    assert.equal(declared.goalId, 's1');

    // ③ 紧接着的写动作：必须放行（快照已同步更新）
    const allowed = guard({
      name: 'write',
      args: { file_path: 'src/panel.js', content: 'x' },
      agent: { session: { id: 's1' } },
    });
    assert.equal(allowed, undefined, '声明后紧接着的写动作必须放行（不能等异步刷新）');

    // ④ 有契约后：越界路径被拦，范围内的放行
    const denied = guard({
      name: 'write',
      args: { file_path: 'dist/bundle.js', content: 'x' },
      agent: { session: { id: 's1' } },
    });
    assert.equal(typeof denied, 'string', '越界路径必须被拦');
    assert.match(denied, /path-denied/);
    assert.equal(guard({
      name: 'write',
      args: { file_path: 'src/panel.js', content: 'x' },
      agent: { session: { id: 's1' } },
    }), undefined, '允许范围内的写动作放行');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('★ 回归（缺陷 1）：相对 allow 条目与「根」无关地命中（根为空 / 根是别处）', () => {
  assert.equal(matchesAnyPath(['plugins/x/**'], 'C:/anywhere/plugins/x/a.txt', { root: '' }), true,
    '根为空时也要命中');
  assert.equal(matchesAnyPath(['plugins/x/**'], 'C:/anywhere/plugins/x/a.txt', { root: 'C:/elsewhere' }), true,
    '根是别处时也要命中');
  assert.equal(matchesAnyPath(['plugins/x/**'], 'C:/anywhere/plugins/x/a.txt'), true,
    '完全没给根时也要命中');
  // 但**目录边界不能糊**：srca/ 不是 src/，plugins/x2/ 不是 plugins/x/。
  assert.equal(matchesAnyPath(['src/**'], 'C:/anywhere/srca/x.js', { root: '' }), false);
  assert.equal(matchesAnyPath(['plugins/x/**'], 'C:/anywhere/plugins/x2/a.txt', { root: '' }), false);
});

test('★ 回归（缺陷 1）：守卫层 —— 根不可信时相对 allow 条目也能放行写操作', () => {
  const verdict = evaluateAction({
    contract: { objective: 'x', allow: ['plugins/dsh-goal-contract/**'], deny: [], acceptance: [] },
    action: {
      kind: 'write',
      tool: 'write',
      path: 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.gb-probe.mjs',
      cwd: PROFILE_DIR,
      rootTrusted: false,
    },
  });
  assert.equal(verdict.verdict, 'ok', '相对条目必须命中（真机缺陷 1：相对 allow 从不匹配）');
  assert.equal(verdict.rule, RULE_NONE);
});

test('★ 回归（缺陷 3）：只读动作永不被 deny 的路径检查误拦', () => {
  const contract = {
    objective: 'x',
    allow: ['C:/work/repo/src/**'],
    deny: ['C:/Users/Administrator/.dsh/profiles/**'],
    acceptance: [],
  };
  // 只读动作：参数里的值能被当成路径、且命中 deny —— 仍然放行。
  const read = evaluateAction({
    contract,
    action: { kind: 'read', tool: 'codekg_impact', path: 'C:/Users/Administrator/.dsh/profiles/desktop/pathMatches' },
  });
  assert.equal(read.verdict, 'ok', '只读动作不许被 deny 误拦');
  assert.equal(read.rule, RULE_NONE);

  const other = evaluateAction({
    contract,
    action: { kind: 'other', tool: 'codekg_impact', path: 'C:/Users/Administrator/.dsh/profiles/desktop/pathMatches' },
  });
  assert.equal(other.verdict, 'ok', '其它类动作也不许被 deny 误拦');
  assert.equal(other.rule, RULE_NONE);

  // 但**写类**动作命中 deny 仍然是硬拦（不许把 deny 整个废掉）。
  const write = evaluateAction({
    contract,
    action: { kind: 'write', tool: 'write', path: 'C:/Users/Administrator/.dsh/profiles/desktop/x' },
  });
  assert.equal(write.verdict, 'hard', '写类动作命中 deny 必须硬拦');
  assert.equal(write.rule, RULE_PATH_DENIED);
});

test('★ 回归（缺陷 3）：target 不再被当成路径（codekg_impact 的 target 是符号名）', () => {
  const action = actionFromExecution({ name: 'codekg_impact', args: { target: 'pathMatches' } });
  assert.equal(action.path, '', 'target 是符号名不是路径，不能拼成路径');
  assert.notEqual(action.kind, 'write');
  assert.equal(action.kind, 'other');
  assert.equal(isMutatingAction(action), false, '只读工具不许被当成改状态');

  // 连带修好：plugin_manager 的 target 以前被当成路径 → 动作被判成「只读」，
  // 无契约硬闸就把它放过去了（装卸插件是改宿主状态，必须被拦）。
  const manage = actionFromExecution({ name: 'plugin_manager', args: { action: 'set_plugin', target: 'dsh-goal-contract' } });
  assert.equal(manage.path, '', 'target 不该被当成路径');
  assert.equal(manage.kind, 'manage');
  assert.equal(isMutatingAction(manage), true, '装卸插件必须算改状态');
});

test('★ 回归（缺陷 2）：根可信度判定 —— profile 目录不是会话工作区，必须显式判为不可信', () => {
  const env = { DSH_HOME: 'C:/Users/Administrator/.dsh', DSH_PROFILE_DIR: PROFILE_DIR };
  // 退化根（profile 目录）→ 不可信，而且**如实报出来**，不许悄悄当成工作区。
  const degraded = detectWorkspaceRoot({ cwd: PROFILE_DIR }, env);
  assert.equal(degraded.trusted, false, 'profile 目录不是会话工作区');
  assert.equal(degraded.root, PROFILE_DIR, '根是什么要如实报出来');
  // 空根也是退化根。
  assert.equal(isDegradedRoot('', env), true);
  // 正常的工作区根 → 可信。
  const good = detectWorkspaceRoot({ cwd: 'C:/work/repo' }, env);
  assert.equal(good.trusted, true);
  assert.equal(good.root, 'C:/work/repo');
  // 退化根后面还有真根时，要跳过退化根继续找。
  const rescued = detectWorkspaceRoot({ cwd: PROFILE_DIR, workspaceRoot: 'C:/work/repo' }, env);
  assert.equal(rescued.trusted, true);
  assert.equal(rescued.root, 'C:/work/repo');
  // 真机环境变量（DSH_PROFILE_DIR 指向 profile 目录）同样判为退化。
  assert.equal(isDegradedRoot('C:/Users/Administrator/.dsh/profiles/desktop/x', env), true);
  assert.equal(isDegradedRoot('C:/work/repo', env), false);
});

test('★ 回归（缺陷 2）：拦截文案要自带「本次用的根」与「建议写绝对路径」', () => {
  const contract = { objective: 'x', allow: ['C:/work/repo/src/**'], deny: ['C:/work/repo/dist/**'], acceptance: [] };
  const action = {
    kind: 'write',
    tool: 'write',
    path: 'C:/work/repo/dist/bundle.js',
    cwd: PROFILE_DIR,
    rootTrusted: false,
  };
  const verdict = evaluateAction({ contract, action });
  assert.equal(verdict.rule, RULE_PATH_DENIED);
  assert.match(verdict.detail, /本次用的根/, 'detail 要说明本次用的根');
  assert.match(verdict.detail, /PROFILE_DIR|C:\\Users|profiles/, 'detail 要把根写出来');
  assert.match(verdict.detail, /绝对路径/, 'detail 要建议写绝对路径');
  const text = formatDenial(verdict, action, contract);
  assert.match(text, /本次用的根/, '拒绝文本也要带上根');
});

test('★ 回归（缺陷 A）：apply 的注册一定发生在**同步执行期**（await 之后 ctx.inject 会抛 inactive context）', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-sync-mount-'));
  const registered = [];
  let guard = null;
  const ctx = {
    logger: { info() {}, warn() {}, debug() {} },
    provide: () => {},
    inject: (_deps, callback) => callback({
      tools: {
        register: (definition) => { registered.push(definition); return () => {}; },
        guard: (fn) => { guard = fn; return () => {}; },
      },
      effect: (fn) => { fn(); },
    }),
  };
  try {
    // ★ **不 await**：apply 现在是同步的，返回的就是 service 本身。
    //   如果它变回异步（预热 await 之后再注册），此刻注册还没发生 → 断言直接失败。
    const service = apply(ctx, { stateDir: tmp });
    assert.equal(typeof service, 'object', 'apply 必须同步返回 service');
    assert.equal(service.warmupMode, 'sync', '预热必须走同步读');
    assert.equal(service.toolsRegistered, true, '四个目标工具必须已经注册');
    assert.equal(service.guardInstalled, true, '漂移守卫必须已经挂上');
    assert.equal(registered.length, GOAL_TOOL_NAMES_VISIBLE.length, '只注册对外可见的那一批目标工具（从常量派生，不写死数字）');
    assert.equal(typeof guard, 'function', '守卫必须已经挂上');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('★ 回归（缺陷 A）：挂载主链里不许出现 await（源码级自证）', () => {
  const source = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
  const applyStart = source.indexOf('export function apply(');
  assert.ok(applyStart > 0, '要能找到 apply');
  // 挂载主链 = 预热 → 工具 → 守卫 → 状态路由（apply 里那一整段）。
  // 这一段里一旦有 await，fiber 就 inactive —— 之后的 ctx.inject 全废
  // （真机：热重载后四个目标工具与硬闸全都不在，体感是「拦截时灵时不灵」）。
  const chainStart = source.indexOf("stage = 'warmup';", applyStart);
  const chainEnd = source.indexOf("stage = 'done';", chainStart);
  assert.ok(chainStart > applyStart && chainEnd > chainStart, '要能找到挂载主链');
  const chain = source
    .slice(chainStart, chainEnd)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
  assert.equal(
    /\bawait\b/.test(chain),
    false,
    '挂载主链里不许有 await —— 一 await，后面的 ctx.inject / ctx.effect 就全废了',
  );
  // 主链里必须真的有注册动作（别把这段测空了）。
  assert.match(chain, /registerGoalTools/, '主链里要有工具注册');
  assert.match(chain, /tctx\.tools\.guard/, '主链里要有守卫挂载');
});

test('★ 回归（缺陷 B）：守卫接线层 —— 协调工具与「拿不到 goal_lifecycle」的调用方都放行并留 warn', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-deadlock-'));
  const logs = [];
  let guard = null;
  // 假工具服务：这个作用域里**看不见** goal_lifecycle（白名单剥掉了 goal_*）。
  const toolsService = {
    register: () => () => {},
    guard: (fn) => { guard = fn; return () => {}; },
    get: (name) => ((name === 'goal_lifecycle' || name === 'goal_lifecycle') ? undefined : { name }),
  };
  const ctx = {
    logger: {
      info: (...args) => logs.push(['info', ...args]),
      warn: (...args) => logs.push(['warn', ...args]),
      debug: () => {},
    },
    provide: () => {},
    inject: (_deps, callback) => callback({
      tools: toolsService,
      effect: (fn) => { fn(); },
    }),
  };
  try {
    // ★ t2：无契约硬闸默认关闭，这三条路径要显式打开才还在（回归与排障留的出口）。
    apply(ctx, { stateDir: tmp, requireContract: true });
    assert.equal(typeof guard, 'function');

    // ① 协调 / 通信 / 提问类：无契约也放行（真机：连求助都被拦 → 死锁）。
    for (const tool of [
      'agent_teams_send_message',
      'agent_teams_status',
      'agent_teams_claim_task',
      'agent_teams_update_task',
      'ask_user_question',
      'intake_card',
    ]) {
      const denial = guard({ name: tool, args: {}, agent: { id: 'member-1' } });
      assert.equal(denial, undefined, `${tool} 永不被无契约硬闸拦`);
    }

    // ② 拿不到 goal_lifecycle 的调用方：写类动作也降级放行（不能死锁）。
    const degraded = guard({
      name: 'write',
      args: { file_path: 'C:/tmp/x.txt', content: 'x' },
      agent: { id: 'member-1' },
    });
    assert.equal(degraded, undefined, '拿不到 goal 时不许把人锁死');

    // ③ 降级必须**留痕**（否则「闸时灵时不灵」又查无实据）。
    assert.ok(
      logs.some(([level, message]) => level === 'warn' && /降级放行/.test(String(message))),
      '降级放行必须有一行 warn',
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('★ 回归（缺陷 B，t2）：守卫接线层 —— **默认不再拦**；显式 requireContract:true 才恢复旧行为', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-gate-on-'));
  let guard = null;
  const toolsService = {
    register: () => () => {},
    guard: (fn) => { guard = fn; return () => {}; },
    get: (name) => ({ name }),
  };
  const ctx = {
    logger: { info() {}, warn() {}, debug() {} },
    provide: () => {},
    inject: (_deps, callback) => callback({
      tools: toolsService,
      effect: (fn) => { fn(); },
    }),
  };
  try {
    apply(ctx, { stateDir: tmp });
    const denial = guard({
      name: 'write',
      args: { file_path: 'C:/tmp/x.txt', content: 'x' },
      agent: { id: 'member-1' },
    });
    // ★★ t2：无契约硬闸默认关闭 —— 能拿到 goal_lifecycle 的调用方也**不再**被拦。
    assert.equal(denial, undefined, '★ t2：默认配置下没有契约时写类动作不再被拦');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('★ 回归：路径归一化不许吃掉 UNC 的双斜杠（否则 deny 里的 UNC 条目全部命不中）', () => {
  assert.equal(normalizePath('//server/share/file.txt'), '//server/share/file.txt');
  assert.equal(normalizePath('\\\\server\\share\\file.txt'), '//server/share/file.txt');
  assert.equal(pathMatches('//server/share/**', '//server/share/file.txt'), true);
  assert.equal(pathMatches('//server/share/**', '//other/file.txt'), false);
});

test('★ 回归：pathMatchMode 说清「靠哪一档命中」（exact / expanded / suffix / none）', () => {
  // 绝对模式 → exact（不依赖根，最稳）。
  assert.equal(pathMatchMode('/abs/src/**', '/abs/src/a.js'), MATCH_MODE_EXACT);
  assert.equal(pathMatchMode('/abs/src/**', '/other/src/a.js'), MATCH_MODE_NONE);
  // 相对模式 + 可信的根 → expanded（按根展开后命中）。
  assert.equal(pathMatchMode('src/**', '/abs/src/a.js', { root: '/abs', trustedRoot: true }), MATCH_MODE_EXPANDED);
  // 相对模式 + 不可信的根 → 只能靠**路径后缀**兜底命中 → suffix（把握不大，必须留痕）。
  assert.equal(pathMatchMode('src/**', '/other/src/a.js', { root: '/abs', trustedRoot: false }), MATCH_MODE_SUFFIX);
  assert.equal(pathMatchMode('src/**', '/other/src/a.js', { root: '/abs' }), MATCH_MODE_SUFFIX);
  // 根可信时**不**做后缀兜底（根就是边界）。
  assert.equal(pathMatchMode('src/**', '/other/src/a.js', { root: '/abs', trustedRoot: true }), MATCH_MODE_NONE);
  // 口径与 pathMatches 一致（命中 ⇔ 模式不是 none）。
  assert.equal(pathMatchMode('src/**', '/abs/src/a.js', { root: '/abs' }) !== MATCH_MODE_NONE, pathMatches('src/**', '/abs/src/a.js', { root: '/abs' }));
});

test('★ 回归：allowMatchMode 说清「靠哪条 allow、哪一档模式放行的」', () => {
  const contract = { objective: 'x', allow: ['plugins/dsh-goal-contract/**'], deny: [], acceptance: [] };
  // 根不可信 → 靠后缀兜底命中（这一档必须留痕）。
  const suffix = allowMatchMode({
    contract,
    action: {
      kind: 'write',
      tool: 'write',
      path: 'C:/anywhere/plugins/dsh-goal-contract/src/index.js',
      cwd: PROFILE_DIR,
      rootTrusted: false,
    },
  });
  assert.equal(suffix.matched, true);
  assert.equal(suffix.mode, MATCH_MODE_SUFFIX);
  assert.equal(suffix.pattern, 'plugins/dsh-goal-contract/**');
  // 根可信 + 按根展开命中 → expanded（不是后缀兜底，不该被记成「把握不大」）。
  const expanded = allowMatchMode({
    contract,
    action: {
      kind: 'write',
      tool: 'write',
      path: '/abs/plugins/dsh-goal-contract/src/index.js',
      cwd: '/abs',
      rootTrusted: true,
    },
  });
  assert.equal(expanded.matched, true);
  assert.equal(expanded.mode, MATCH_MODE_EXPANDED);
  // 没命中 → none。
  const none = allowMatchMode({
    contract,
    action: { kind: 'write', tool: 'write', path: '/abs/other/x.js', cwd: '/abs', rootTrusted: true },
  });
  assert.equal(none.matched, false);
  assert.equal(none.mode, MATCH_MODE_NONE);
  // 只读动作不查 allow（与 evaluateAction 同一口径）。
  const read = allowMatchMode({
    contract,
    action: { kind: 'read', tool: 'read', path: '/abs/plugins/dsh-goal-contract/src/index.js', cwd: '/abs', rootTrusted: true },
  });
  assert.equal(read.matched, false);
});

// ── 判定记录（guard-decisions.jsonl）与通用访问器（currentContractOf） ─────────
//
// ★ 本单要修的老毛病（真机证据，2026-11-04）：
//   守卫有三条「**本该拦却放过**」的路径 —— 降级放行 / 协调工具放行 /
//   根不可信时的后缀匹配放行。以前它们只在 logger 里 warn 一行，
//   **任何日志文件里都搜不到**（t2 探针的降级放行查无实据）。
//   下面这几条把三条路径都钉住：每条都必须在插件状态目录里留下一行 JSON。

test('判定记录：降级放行（拿不到 goal_lifecycle）落成一行 JSONL', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-decision-'));
  const logs = [];
  let guard = null;
  // 假工具服务：这个作用域里**看不见** goal_lifecycle（白名单剥掉了 goal_*）。
  const toolsService = {
    register: () => () => {},
    guard: (fn) => { guard = fn; return () => {}; },
    get: (name) => ((name === 'goal_lifecycle' || name === 'goal_lifecycle') ? undefined : { name }),
  };
  const ctx = {
    logger: {
      info: (...args) => logs.push(['info', ...args]),
      warn: (...args) => logs.push(['warn', ...args]),
      debug: () => {},
    },
    provide: () => {},
    inject: (_deps, callback) => callback({
      tools: toolsService,
      effect: (fn) => { fn(); },
    }),
  };
  try {
    // ★ t2：判定记录这三条路径要显式打开无契约硬闸才还在（默认关闭）。
    apply(ctx, { stateDir: tmp, requireContract: true });
    assert.equal(typeof guard, 'function');

    const verdict = guard({
      name: 'write',
      args: { file_path: 'C:/tmp/x.txt', content: 'x' },
      agent: { id: 'member-1' },
    });
    assert.equal(verdict, undefined, '拿不到 goal 时不许把人锁死');

    // ★ 判定记录必须落盘（以前只在 logger 里 warn 一行 → 查无实据）。
    //   ★★ t79：判定记录改成**异步**写 ⇒ 读之前先 flush 一次（断言一条没松）。
    await flushBoundedAppends();
    const file = path.join(tmp, GUARD_DECISIONS_LOG_NAME);
    assert.ok(fs.existsSync(file), '判定记录文件必须落盘');
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '');
    assert.equal(lines.length, 1, '一次放行写一行');
    assert.equal(lines[0].includes('\n'), false, '一行一条（JSONL）');

    const record = JSON.parse(lines[0]);
    assert.equal(record.decision, DECISION_DEGRADED_ALLOWED);
    assert.equal(record.goalId, 'member-1', '必须带上会话 id');
    assert.equal(record.tool, 'write', '必须带上工具名');
    assert.match(String(record.at), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/, '必须带时间戳');
    assert.ok(String(record.reason ?? '').length > 0, '必须写清原因');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('判定记录：协调 / 通信类工具放行也留痕（求助永远开着，但要能查）', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-coord-'));
  let guard = null;
  const toolsService = {
    register: () => () => {},
    guard: (fn) => { guard = fn; return () => {}; },
    get: (name) => ((name === 'goal_lifecycle' || name === 'goal_lifecycle') ? undefined : { name }),
  };
  const ctx = {
    logger: { info() {}, warn() {}, debug() {} },
    provide: () => {},
    inject: (_deps, callback) => callback({
      tools: toolsService,
      effect: (fn) => { fn(); },
    }),
  };
  try {
    apply(ctx, { stateDir: tmp, requireContract: true });
    const verdict = guard({
      name: 'agent_teams_send_message',
      args: { to: 'captain', content: 'hi' },
      agent: { id: 'member-1' },
    });
    assert.equal(verdict, undefined, '协调类工具永不被拦');

    const records = readGuardDecisions(tmp);
    assert.equal(records.length, 1, '协调放行也要有一条记录');
    assert.equal(records[0].decision, DECISION_COORDINATION_ALLOWED);
    assert.equal(records[0].tool, 'agent_teams_send_message');
    assert.equal(records[0].goalId, 'member-1');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('判定记录：根不可信时靠后缀匹配放行的写操作也留痕（带 matchMode 与根）', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-suffix-'));
  const savedProfile = process.env.DSH_PROFILE_DIR;
  const savedWorkspace = process.env.DSH_WORKSPACE;
  const savedWorkspaceRoot = process.env.DSH_WORKSPACE_ROOT;
  const savedProjectRoot = process.env.DSH_PROJECT_ROOT;
  const savedPwd = process.env.PWD;
  let guard = null;
  const registered = [];
  const ctx = {
    logger: { info() {}, warn() {}, debug() {} },
    provide: () => {},
    inject: (_deps, callback) => callback({
      tools: {
        register: (definition) => { registered.push(definition); return () => {}; },
        guard: (fn) => { guard = fn; return () => {}; },
        get: (name) => ({ name }),
      },
      effect: (fn) => { fn(); },
    }),
  };
  try {
    // 让根**确定地**不可信（cwd 就是 profile 目录；环境里的工作区变量先清掉）。
    process.env.DSH_PROFILE_DIR = PROFILE_DIR;
    delete process.env.DSH_WORKSPACE;
    delete process.env.DSH_WORKSPACE_ROOT;
    delete process.env.DSH_PROJECT_ROOT;
    delete process.env.PWD;

    apply(ctx, { stateDir: tmp });
    const declareTool = registered.find((definition) => definition.name === 'goal_lifecycle');
    assert.ok(declareTool, '四个工具要注册上');
    const declared = await declareTool.execute({ action: 'declare', 
      objective: '做目标面板',
      allow: [PLUGIN_DIR_ALLOW],
      deny: [],
    }, { agent: { session: { id: 's1' } } });
    assert.equal(declared.ok, true);

    // 写一个绝对路径：相对 allow 条目只能靠「路径后缀」兜底命中（根不可信）。
    const verdict = guard({
      name: 'write',
      args: { file_path: `${ROOT}/.gb-probe.mjs`, content: 'x' },
      cwd: PROFILE_DIR,
      agent: { session: { id: 's1' } },
    });
    assert.equal(verdict, undefined, '后缀命中要放行（真机缺陷 1 的修复）');

    const records = readGuardDecisions(tmp);
    assert.equal(records.length, 1, '后缀匹配放行也要有一条记录');
    const record = records[0];
    assert.equal(record.decision, DECISION_SUFFIX_MATCH_ALLOWED);
    assert.equal(record.rule, RULE_ALLOW_SUFFIX_MATCH);
    assert.equal(record.matchMode, 'suffix', '必须标出是靠后缀命中的');
    assert.equal(record.root, PROFILE_DIR, '必须带上本次用的根');
    assert.equal(record.rootTrusted, false, '必须带上根的可信度');
    assert.equal(record.pattern, PLUGIN_DIR_ALLOW, '必须带上命中的那条 allow');
    assert.equal(record.goalId, 's1');
    assert.equal(record.tool, 'write');
  } finally {
    if (savedProfile === undefined) delete process.env.DSH_PROFILE_DIR;
    else process.env.DSH_PROFILE_DIR = savedProfile;
    if (savedWorkspace === undefined) delete process.env.DSH_WORKSPACE;
    else process.env.DSH_WORKSPACE = savedWorkspace;
    if (savedWorkspaceRoot === undefined) delete process.env.DSH_WORKSPACE_ROOT;
    else process.env.DSH_WORKSPACE_ROOT = savedWorkspaceRoot;
    if (savedProjectRoot === undefined) delete process.env.DSH_PROJECT_ROOT;
    else process.env.DSH_PROJECT_ROOT = savedProjectRoot;
    if (savedPwd === undefined) delete process.env.PWD;
    else process.env.PWD = savedPwd;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('判定记录：追加式 —— 已有记录不会被覆盖，一行一条可 grep', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-append-'));
  try {
    assert.equal(writeGuardDecision(tmp, {
      goalId: 's1', tool: 'write', decision: DECISION_DEGRADED_ALLOWED, reason: '第一条',
    }), true);
    // ★★ t79：判定记录改成**异步**写 ⇒ 读之前先 flush 一次（断言一条没松）。
    await flushBoundedAppends();
    const first = fs.readFileSync(guardDecisionsLogPath(tmp), 'utf8');

    assert.equal(writeGuardDecision(tmp, {
      goalId: 's2', tool: 'pwsh', decision: DECISION_COORDINATION_ALLOWED, reason: '第二条',
    }), true);
    await flushBoundedAppends();
    const text = fs.readFileSync(guardDecisionsLogPath(tmp), 'utf8');

    const lines = text.split('\n').filter((line) => line.trim() !== '');
    assert.equal(lines.length, 2, '两条记录 = 两行');
    assert.equal(lines[0], first.trim(), '旧记录不许被覆盖');
    assert.equal(lines[1].includes('s2'), true, '新记录追加在后面');
    // 一行一条：每行自己就是一条完整 JSON。
    for (const line of lines) {
      const parsed = JSON.parse(line);
      assert.equal(typeof parsed.at, 'string');
      assert.equal(typeof parsed.goalId, 'string');
      assert.equal(typeof parsed.tool, 'string');
      assert.equal(typeof parsed.decision, 'string');
      assert.equal(typeof parsed.reason, 'string');
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('判定记录：写失败只降级（warn + 继续），绝不抛穿守卫回调', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-writefail-'));
  const logs = [];
  let guard = null;
  // 状态目录指向一个**文件** → 目录建不出来 → 记录写不进去。
  const blocker = path.join(tmp, 'blocker');
  fs.writeFileSync(blocker, 'not-a-directory', 'utf8');
  const toolsService = {
    register: () => () => {},
    guard: (fn) => { guard = fn; return () => {}; },
    get: (name) => ((name === 'goal_lifecycle' || name === 'goal_lifecycle') ? undefined : { name }),
  };
  const ctx = {
    logger: {
      info: (...args) => logs.push(['info', ...args]),
      warn: (...args) => logs.push(['warn', ...args]),
      debug: () => {},
    },
    provide: () => {},
    inject: (_deps, callback) => callback({
      tools: toolsService,
      effect: (fn) => { fn(); },
    }),
  };
  try {
    // ① 记录器本身：写失败返回 false，不抛。
    const warns = [];
    const written = writeGuardDecision(blocker, {
      goalId: 's1', tool: 'write', decision: DECISION_DEGRADED_ALLOWED, reason: '写不进去',
    }, { logger: { warn: (message) => warns.push(String(message)) } });
    assert.equal(written, false, '写不进去就返回 false');
    assert.equal(warns.length, 1, '要有一行 warn（说明是降级，不是静默）');

    // ② 守卫：记录写不进去**不许影响判定**，更不许抛穿（抛穿会把宿主 fiber 拖垮）。
    apply(ctx, { stateDir: blocker, requireContract: true });
    const verdict = guard({
      name: 'write',
      args: { file_path: 'C:/tmp/x.txt', content: 'x' },
      agent: { id: 'member-1' },
    });
    assert.equal(verdict, undefined, '记录写失败也要照常放行（不许抛穿守卫）');
    assert.ok(
      logs.some(([level, message]) => level === 'warn' && /判定记录写不进去/.test(String(message))),
      '写失败要留一行 warn',
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ── t88：审查发现收口（F1 兜底放行留痕 / F2 写失败 warn 节流） ───────────────
//
// ★ F1：「闸因为自己出错而放行」也是一次判定 ⇒ 必须进**判定台账**（guard-decisions.jsonl），
//   事后才查得到「为什么这次放过了」；光写 apply-error.log 不算数。
// ★ F2：判定记录写不进去时，同一目标对同一日志器**只 warn 第一次**（不许每回合刷屏）；
//   恢复（写得进去了）之后再次失败，还能再 warn 一次。
test('★★ t88 F1：钩子自己出错而放行 ⇒ 判定台账里多一条 hook-error-fail-open（带 stage）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-hookfail-'));
  const handlers = new Map();
  const warns = [];
  const ctx = {
    logger: { info() {}, warn: (m) => warns.push(String(m)), debug() {}, error() {} },
    provide: () => {},
    on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    inject: (_deps, cb) => cb({
      tools: {
        register: () => () => {},
        guard: () => () => {},
        get: (name) => ({ name }),
      },
      effect: () => {},
    }),
  };
  try {
    await apply(ctx, { stateDir: dir });
    const preStep = handlers.get('agent/pre-step');
    assert.equal(typeof preStep, 'function', 'pre-step 钩子要挂上');
    // 让宿主那一段抛错 ⇒ 钩子自己兜底放行（不许外抛到宿主）。
    const returned = await preStep({ agent: { session: { id: 's1' } } }, async () => {
      throw new Error('宿主那一段炸了');
    });
    assert.equal(returned, undefined, '★ 钩子出错时按放行处理（不外抛）');
    assert.ok(warns.some((w) => w.includes('钩子异常')), '★ 要有一行 warn');
    // 台账里必须多一条「因自己出错而放行」。
    await flushBoundedAppends();
    const decisions = fs.readFileSync(path.join(dir, 'guard-decisions.jsonl'), 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line));
    const failOpen = decisions.find((row) => row.decision === 'hook-error-fail-open');
    assert.ok(failOpen, '★ 台账里必须有一条 hook-error-fail-open（放行也是一次判定）');
    assert.equal(failOpen.stage, 'agent/pre-step', '★ 必须带 stage（是哪条钩子出的错）');
    assert.ok(String(failOpen.reason ?? '').includes('宿主那一段炸了'), '★ 必须带原因');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('★★ t88 F2：判定记录写不进去 ⇒ 同一目标只 warn 第一次（恢复后还能再 warn 一次）', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-throttle-'));
  const blocker = path.join(tmp, 'blocker');
  fs.writeFileSync(blocker, 'not-a-directory', 'utf8');
  const warns = [];
  // ★ 同一个日志器（真实场景就是这样：守卫那一路只有一个 logger）。
  const logger = { warn: (message) => warns.push(String(message)) };
  try {
    for (let i = 0; i < 5; i += 1) {
      writeGuardDecision(blocker, {
        goalId: 's1', tool: 'write', decision: DECISION_DEGRADED_ALLOWED, reason: '写不进去',
      }, { logger });
    }
    assert.equal(warns.length, 1, '★ 连续 5 次失败 ⇒ warn 恰好 1 条（不许刷屏）');
    assert.ok(/判定记录写不进去/.test(warns[0]), '★ 那一条要写清是「判定记录写不进去」');

    // 恢复：把挡路的文件删掉（同一个目标能写了）⇒ 允许下次再失败时再 warn 一次。
    fs.rmSync(blocker, { force: true });
    const recovered = writeGuardDecision(blocker, {
      goalId: 's1', tool: 'write', decision: DECISION_DEGRADED_ALLOWED, reason: '恢复了',
    }, { logger });
    assert.equal(recovered, true, '★ 恢复后同一个目标写得进去了');

    // 又坏了 ⇒ 还能再 warn 一次（不许一直哑巴）。
    fs.rmSync(blocker, { recursive: true, force: true });
    fs.writeFileSync(blocker, 'not-a-directory', 'utf8');
    writeGuardDecision(blocker, {
      goalId: 's1', tool: 'write', decision: DECISION_DEGRADED_ALLOWED, reason: '又坏了',
    }, { logger });
    assert.equal(warns.length, 2, '★ 恢复后再次失败 ⇒ 还能再 warn 一次');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('判定记录：坏行（并发写截断）跳过，其余照读 —— 读记录的人不被一条坏行卡住', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-badline-'));
  try {
    const file = guardDecisionsLogPath(tmp);
    fs.mkdirSync(tmp, { recursive: true });
    fs.writeFileSync(file, [
      JSON.stringify({ at: '2026-11-04T00:00:00.000Z', goalId: 's1', tool: 'write', decision: DECISION_DEGRADED_ALLOWED, reason: '好的' }),
      '{"at":"2026-11-04T00:00:01.000Z","goalId":"s2","tool":"pw',
      JSON.stringify({ at: '2026-11-04T00:00:02.000Z', goalId: 's3', tool: 'edit', decision: DECISION_COORDINATION_ALLOWED, reason: '也是好的' }),
      '',
    ].join('\n'), 'utf8');
    const records = readGuardDecisions(tmp);
    assert.equal(records.length, 2, '坏行跳过，好行照读');
    assert.deepEqual(records.map((record) => record.goalId), ['s1', 's3']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('判定记录与诊断日志落在**同一个**状态目录（排查只有一个地方要看）', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-samedir-'));
  try {
    // 显式给的 stateDir：两个文件都落在它下面。
    assert.equal(path.dirname(guardDecisionsLogPath(tmp)), path.dirname(applyErrorLogPath(tmp)));
    assert.equal(path.dirname(guardDecisionsLogPath(tmp)), tmp);
    assert.equal(path.basename(guardDecisionsLogPath(tmp)), GUARD_DECISIONS_LOG_NAME);
    assert.equal(path.basename(applyErrorLogPath(tmp)), 'apply-error.log');
    // 不给 stateDir 时：默认目录也一样（插件自己的 storages 子目录）。
    assert.ok(guardDecisionsLogPath().endsWith(path.join('dsh-goal-contract', GUARD_DECISIONS_LOG_NAME)));
    assert.ok(applyErrorLogPath().endsWith(path.join('dsh-goal-contract', 'apply-error.log')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('通用访问器 currentContractOf：有契约 → 五项；无契约 → null', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-accessor-'));
  const registered = [];
  let guard = null;
  const ctx = {
    logger: { info() {}, warn() {}, debug() {} },
    provide: () => {},
    inject: (_deps, callback) => callback({
      tools: {
        register: (definition) => { registered.push(definition); return () => {}; },
        guard: (fn) => { guard = fn; return () => {}; },
        get: (name) => ({ name }),
      },
      effect: (fn) => { fn(); },
    }),
  };
  try {
    const service = await apply(ctx, { stateDir: tmp });
    const declareTool = registered.find((definition) => definition.name === 'goal_lifecycle');
    const declared = await declareTool.execute({ action: 'declare', 
      objective: '做目标面板',
      allow: ['src/**'],
      deny: ['dist/**'],
    }, { agent: { session: { id: 's1' } } });
    assert.equal(declared.ok, true);

    const contract = service.currentContractOf('s1');
    assert.ok(contract, '有契约就要读得到');
    assert.equal(contract.objective, '做目标面板');
    assert.equal(contract.revision, 1, '要报得出修订号');
    assert.equal(typeof contract.at, 'number', '要报得出时刻');
    assert.ok(contract.at > 0);
    assert.deepEqual(contract.allow, ['src/**']);
    assert.deepEqual(contract.deny, ['dist/**']);
    // ★ 只有这五项 —— 不带任何团队相关的字段（这是通用 API，不是耦合点）。
    assert.deepEqual(
      Object.keys(contract).sort(),
      ['allow', 'at', 'deny', 'objective', 'revision'],
    );

    // 没有契约的会话 → null（不抛）。
    assert.equal(service.currentContractOf('s2'), null);
    assert.equal(service.currentContractOf(''), null);
    assert.equal(service.currentContractOf(undefined), null);
    assert.equal(service.currentContractOf(123), null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('通用访问器 currentContractOf：只读 —— 调用它不改任何东西', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-readonly-'));
  const registered = [];
  const ctx = {
    logger: { info() {}, warn() {}, debug() {} },
    provide: () => {},
    inject: (_deps, callback) => callback({
      tools: {
        register: (definition) => { registered.push(definition); return () => {}; },
        guard: () => () => {},
        get: (name) => ({ name }),
      },
      effect: (fn) => { fn(); },
    }),
  };
  try {
    const service = await apply(ctx, { stateDir: tmp });
    const declareTool = registered.find((definition) => definition.name === 'goal_lifecycle');
    await declareTool.execute({ action: 'declare', 
      objective: '做目标面板',
      allow: ['src/**'],
      deny: [],
    }, { agent: { session: { id: 's1' } } });

    const before = service.contracts.get('s1');
    const contract = service.currentContractOf('s1');
    // 拿到的副本改不动快照（调用方改自己的副本不算改契约）。
    contract.allow.push('dist/**');
    assert.deepEqual(service.contracts.get('s1').allow, ['src/**'], '快照不受调用方影响');
    assert.deepEqual(before.allow, ['src/**']);
    // ★★ t43：按 kind 精确计 —— phase 是旁注，只读访问器也没写它之外的东西。
    assert.equal((await service.ledger.history('s1')).filter((entry) => entry.kind !== 'phase').length, 1, '只读访问器不许写账本');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ★★★ 2026-12-26（B+C 任务联动，用户批准；契约 docs/requirements-reminder-bc-20261226.md §4.1/§4.5/§5.3/§5.6）：
//   开源零耦合守卫**保留**（通用能力仍不许写死某家生态），只精准放行 C 明确要求的
//   `.agent-teams/<teamId>/team.json` 只读集成点（以及逐字绑定引导/工具描述里的同一路径）——
//   **只许写在下面明确登记的 3 个 src 文件里**，逐文件写理由；其它 src 文件出现 agent-teams 一律照旧红。
//   ★ 登记范围只限「agent-teams」这个连字符写法（/agent-teams/i）；AgentTeams / AgentTeam / agent_teams /
//     dsh-* 等其它生态词由 test/universality.test.mjs 的 BANNED_WORDS 守卫逐文件×逐词管辖，这里不放宽那条守卫。
const AGENT_TEAMS_COUPLING_POINTS = Object.freeze({
  'index.js': '仅注释：taskReadinessOf 回调说明只读 `<workspace>/.agent-teams/<teamId>/team.json`（契约 §5.6；实际读盘在 src/task-readiness.js）',
  'task-readiness.js': 'C 任务联动唯一读盘模块：TASK_READINESS_STATE_DIR = \'.agent-teams\'、只读 `<workspace>/.agent-teams/<teamId>/team.json`、证据线索/nextStep 模板里的同一路径（契约 §4.1/§4.5）',
  'tools.js': '工具层只读任务联动：goal_milestone(list) 任务联动块 / bindingGuidance / schema 描述按契约引用 `<workspace>/.agent-teams/<teamId>/team.json` 证据路径（契约 §4.5/§5.3）',
});

/**
 * 开源零耦合扫描（纯函数：主守卫与反证共用）：按 /agent-teams/i 找命中，登记文件才放行。
 *
 * @param {Array<{name: string, text: string}>} files name = 相对 src/ 的路径（正斜杠）。
 * @returns {{permitted: Array<{name: string, count: number}>, violations: Array<{name: string, count: number}>}}
 */
function scanAgentTeamsCoupling(files) {
  const permitted = [];
  const violations = [];
  for (const { name, text } of files) {
    const matches = text.match(/agent-teams/gi) ?? [];
    if (matches.length === 0) continue;
    if (Object.prototype.hasOwnProperty.call(AGENT_TEAMS_COUPLING_POINTS, name)) {
      permitted.push({ name, count: matches.length });
    } else {
      violations.push({ name, count: matches.length });
    }
  }
  return { permitted, violations };
}

test('开源零耦合：src/ 的 agent-teams 字样只许出现在明确登记的 C 集成文件（其余文件照旧零耦合）', () => {
  const srcDir = fileURLToPath(new URL('../src', import.meta.url));
  const rels = fs.readdirSync(srcDir, { recursive: true })
    .filter((entry) => String(entry).endsWith('.js'));
  assert.ok(rels.length > 0, '要能扫到 src/ 里的文件');
  const files = rels.map((rel) => ({
    name: String(rel).replace(/\\/g, '/'),
    text: fs.readFileSync(path.join(srcDir, rel), 'utf8'),
  }));
  const scan = scanAgentTeamsCoupling(files);
  assert.deepEqual(
    scan.violations,
    [],
    `★ src/ 里出现了未登记的 agent-teams 字样 —— 开源侧仍须零耦合（只允许 §4.1 的 .agent-teams 集成点写在登记文件里）：`
      + scan.violations.map((one) => `src/${one.name}（${one.count} 处）`).join('、'),
  );
  // 封闭对账：命中的文件必须都已登记；登记的文件必须在本次扫描里真的命中（失效登记要删，不许整目录放行）。
  assert.deepEqual(
    scan.permitted.map((one) => one.name).sort(),
    Object.keys(AGENT_TEAMS_COUPLING_POINTS).sort(),
    '★ 登记表必须与真实命中一一对应（未登记命中=违规；已登记但零命中=失效条目）',
  );
  for (const [name, reason] of Object.entries(AGENT_TEAMS_COUPLING_POINTS)) {
    assert.ok(String(reason).trim().length >= 8, `★ 登记文件 ${name} 必须写清豁免理由（≥8 字）`);
  }
  const total = scan.permitted.reduce((sum, one) => sum + one.count, 0);
  assert.ok(total > 0, '★ 放行读数必须来自真实扫描（不是写死）');
  console.log(
    `  ✔ 开源零耦合读数：扫 ${files.length} 个 src 文件；agent-teams 命中 ${total} 处，全部在 ${scan.permitted.length} 个登记 C 集成文件；违规 ${scan.violations.length} 处`,
  );
});

test('开源零耦合反证：非集成 src 文件塞 agent-teams 仍必红；按文件登记不放行同名子目录/别家文件', () => {
  // 正例：登记文件里的 `.agent-teams` 集成点被放行。
  const positive = scanAgentTeamsCoupling([{ name: 'task-readiness.js', text: "const p = '.agent-teams/team.json';" }]);
  assert.deepEqual(positive.violations, [], '★ 登记文件里的 .agent-teams 集成点应放行');
  assert.deepEqual(positive.permitted.map((one) => one.name), ['task-readiness.js']);
  // ① 非集成文件（rules.js）塞 agent-teams ⇒ 仍必红。
  const nonIntegration = scanAgentTeamsCoupling([{ name: 'rules.js', text: "const x = 'agent-teams';" }]);
  assert.deepEqual(nonIntegration.violations.map((one) => one.name), ['rules.js'], '★ 非集成 src 文件塞 agent-teams 必须仍失败');
  assert.deepEqual(nonIntegration.permitted, []);
  // ② 别的具名面板文件 / 子目录同名文件 / 路径前缀碰瓷都不沾光（只认精确相对文件名）。
  const lookalikes = scanAgentTeamsCoupling([
    { name: 'client.js', text: "const x = '.agent-teams';" },
    { name: 'upstream/task-readiness.js', text: "const x = '.agent-teams';" },
    { name: 'tools.js.bak', text: "const x = '.agent-teams';" },
  ]);
  assert.deepEqual(
    lookalikes.violations.map((one) => one.name).sort(),
    ['client.js', 'tools.js.bak', 'upstream/task-readiness.js'],
    '★ 豁免只按精确登记的文件名生效，不按后缀/子串/目录放行',
  );
  assert.deepEqual(lookalikes.permitted, []);
  // ③ 多个命中按出现次数如实计数（不写死）。
  const counted = scanAgentTeamsCoupling([
    { name: 'tools.js', text: "const a = '.agent-teams'; const b = '.agent-teams'; const c = '.agent-teams';" },
  ]);
  assert.deepEqual(counted.permitted, [{ name: 'tools.js', count: 3 }], '★ 放行计数必须如实（3 处）');
  const countedBad = scanAgentTeamsCoupling([{ name: 'client.js', text: "'agent-teams' 'agent-teams'" }]);
  assert.deepEqual(countedBad.violations, [{ name: 'client.js', count: 2 }], '★ 违规计数必须如实（2 处）');
});

// ── t79 源码守卫：诊断落盘收口 + 异步钩子隔离 ────────────────────────────────
//
// ★ 为什么要有守卫（源码级，钉住三条不变量）：
//   ① src/index.js 里**不许再有**同步无限追加（`appendFileSync`）——
////     诊断/审计落盘统一走 state-route.js 的 `appendBoundedLine`
//     （异步追加 + 单文件 10MB × 保留 3 份轮转 + 写失败静默）；
//   ② 不许新增进程级的「未捕获异常 / 未处理 Promise 拒绝」全局兜底监听器
//     （那是「别人的异常也由我们吞掉」的写法，会把宿主自己的问题藏起来）；
//   ③ 五个异步钩子入口必须包在 `isolateAsyncHook` 里（异常只落盘，不外抛宿主）。
test('★★ t79 源码守卫：index.js 的诊断落盘走 appendBoundedLine、钩子包隔离、没有全局兜底', () => {
  const source = fs.readFileSync(fileURLToPath(new URL('../src/index.js', import.meta.url)), 'utf8');
  const lines = source.split('\n');
  // ① appendFileSync：每一处命中都必须在**注释**里（历史写法的说明），代码里一处都不许有。
  for (const [no, line] of lines.map((line, i) => [i + 1, line])) {
    if (!line.includes('appendFileSync')) continue;
    assert.ok(
      /^\s*(\/\/|\*|\/\*)/.test(line),
      `★ src/index.js 第 ${no} 行还有 appendFileSync 的真实调用（诊断落盘必须走 appendBoundedLine）：${line.trim()}`,
    );
  }
  // ② 不许有全局兜底监听器。
  for (const [no, line] of lines.map((line, i) => [i + 1, line])) {
    if (!line.includes('process.on(')) continue;
    assert.ok(
      /^\s*(\/\/|\*|\/\*)/.test(line),
      `★ src/index.js 第 ${no} 行新增了 process.on 全局兜底（会把宿主自己的问题藏起来）：${line.trim()}`,
    );
  }
  // ③ 诊断落盘统一走 appendDiagnosticLine → appendBoundedLine。
  assert.ok(source.includes('appendBoundedLine'), '★ 诊断落盘要走唯一写入口 appendBoundedLine');
  assert.ok(source.includes('appendDiagnosticLine'), '★ 诊断/审计落盘统一走 appendDiagnosticLine 这一处');
  // ④ 五个异步钩子入口都要包 isolateAsyncHook。
  for (const hook of [
    'workspace/session-activity',
    'agent/pre-step',
    'tools/pre-execute',
    'tools/post-execute',
    'agent/turn-stopping',
  ]) {
    assert.ok(
      source.includes(`ctx.on('${hook}', isolateAsyncHook('${hook}'`),
      `★ ${hook} 钩子入口必须包 isolateAsyncHook（异常只落盘，不许外抛到宿主）`,
    );
  }
});

// ── 里程碑措辞预检（只提醒，不拦截）────────────────────────────────────────
//
// ★ 治的死循环（用户 2026-11-12 亲自复盘）：里程碑写成「ACK_GATE_ENABLED=false」
//   这种实现细节 → 验收员判「证据不够」→ 补证两次后锁死 → 唯一出路是改措辞
//   （goal_amend）→ 目标变更闸要人类发话 → 用户每次都得亲自救场。
// ★ 所以声明期就要说清「里程碑该写成什么」，并对像实现细节的写法给一句提醒。

test('★ 里程碑措辞预检：反例（实现细节）命中提醒，正例（可观察行为）不命中', () => {
  // 反例：实现细节 —— 一条命令证明不了「行为」。
  const bad = milestoneWordingHints([
    { title: '跑通测试', milestones: [{ id: 'm1', title: 'ACK_GATE_ENABLED=false' }] },
  ]);
  assert.equal(bad.length, 1, '★ 「ACK_GATE_ENABLED=false」必须被提醒（这是本单治的那个坑）');
  assert.match(bad[0], /ACK_GATE_ENABLED=false/u, '★ 提醒里要带上原文（模型才知道改哪句）');
  assert.match(bad[0], /m1/u, '★ 提醒里要带里程碑 id');
  assert.match(bad[0], /可观察|能看到什么/u, '★ 提醒要说清「该改成什么」');
  assert.match(bad[0], /一条命令/u, '★ 提醒要说清「怎么证明」');
  assert.match(bad[0], /不会阻塞|只是提醒/u, '★ 提醒必须说清「不阻塞」');

  // 正例：可观察的行为 —— 一条命令能直接证明。
  assert.deepEqual(
    milestoneWordingHints([
      { title: '跑通测试', milestones: [{ id: 'm1', title: '用户发话后不再注入【契约对账】提示' }] },
    ]),
    [],
    '★ 「用户发话后不再注入提示」是**可观察的行为**，不许被提醒',
  );
  assert.deepEqual(
    milestoneWordingHints([
      { title: '跑通测试', milestones: [{ id: 'm1', title: 'judgeAckGate 对任何输入都返回 null' }] },
    ]),
    [],
    '★ 「judgeAckGate 对任何输入都返回 null」也是正例（能一条命令证明），不许被提醒',
  );
  assert.deepEqual(
    milestoneWordingHints([{ title: '跑通测试', milestones: [{ id: 'm1', title: '用户看到的 X 不再发生' }] }]),
    [],
    '★ 「用户看到的 X 不再发生」不许被提醒',
  );
});

test('★ 里程碑措辞预检：中文相邻不算代码片段（不许把中文句子误判成实现细节）', () => {
  // 「如果」里的 if、「返回」里的 return —— 都是中文词，不是代码。
  assert.deepEqual(
    milestoneWordingHints([
      { title: '跑通测试', milestones: [{ id: 'm1', title: '如果用户发话后不再注入提示，那条提示就不出现' }] },
    ]),
    [],
    '★ 中文里的「如果」不许被当成 if 代码片段',
  );
  assert.deepEqual(
    milestoneWordingHints([
      { title: '跑通测试', milestones: [{ id: 'm1', title: 'judgeAckGate 返回 null' }] },
    ]),
    [],
    '★ 中文里的「返回」不许被当成 return 代码片段',
  );
  // 真正的代码片段还是会被提醒。
  assert.equal(
    milestoneWordingHints([
      { title: '跑通测试', milestones: [{ id: 'm1', title: '代码里加了一个 if' }] },
    ]).length,
    1,
    '★ 「代码里加了一个 if」是反例，必须被提醒',
  );
});

test('★ 里程碑措辞预检：每条里程碑各给一条提醒，且对旧式字符串验收不炸', () => {
  const hints = milestoneWordingHints([
    { title: '跑通测试', milestones: [{ id: 'm1', title: 'ACK_GATE_ENABLED=false' }, { id: 'm2', title: '用户发话后不再注入提示' }] },
    { title: '另一条', milestones: [{ id: 'm1', title: 'mode === true' }] },
  ]);
  assert.equal(hints.length, 2, '★ 两条反例各一条提醒，正例不产生提醒');
  assert.match(hints[0], /ACK_GATE_ENABLED=false/u);
  assert.match(hints[1], /mode === true/u);
  // 旧形状（字符串数组）与空输入都不许炸。
  assert.deepEqual(milestoneWordingHints(['一条老验收']), []);
  assert.deepEqual(milestoneWordingHints(undefined), []);
  assert.deepEqual(milestoneWordingHints([]), []);
});

// ════════════════════════════════════════════════════════════════════════════
// ★★★ 审批卡片三层设计的第 1、2 层：确定性三档分类器
//   （危险类 / 越界可询问 / 放行）—— 纯函数，不调任何模型。
// ════════════════════════════════════════════════════════════════════════════

test('★ 审批卡片分类器：三档判定 —— 危险类直接拒；非危险类的越界放行 + 提示', () => {
  const contract = { objective: '做一件事', allow: ['plugins/x/**'], deny: [] };
  // ① 放行：只读动作（读一读不改任何东西）。
  assert.equal(
    classifyToolCall({ tool: 'read', args: { file_path: 'plugins/x/src/a.js' }, contract }),
    CLASSIFY_ALLOW,
    '★ 只读动作必须放行',
  );
  // ② 放行：写动作，但目标在契约允许范围内。
  assert.equal(
    classifyToolCall({ tool: 'write', args: { file_path: 'plugins/x/src/a.js' }, contract }),
    CLASSIFY_ALLOW,
    '★ 写在允许范围内必须放行',
  );
  // ③ 放行：只读命令（跑命令但不改状态）。
  assert.equal(
    classifyToolCall({ tool: 'pwsh', args: { command: 'Get-ChildItem .' }, contract }),
    CLASSIFY_ALLOW,
    '★ 只读命令必须放行',
  );
  // ④ 放行 + 提示：写动作的目标路径不在允许范围内（**不是**四类真危险）。
  assert.equal(
    classifyToolCall({ tool: 'write', args: { file_path: 'plugins/y/src/a.js' }, contract }),
    CLASSIFY_ALLOW,
    '★ 写契约没允许的路径 = 不属于四类真危险 → 放行 + 提示',
  );
  // ⑤ 放行 + 提示：命中契约写下的禁止边界（**不是**四类真危险）。
  assert.equal(
    classifyToolCall({
      tool: 'write',
      args: { file_path: 'plugins/x/secret.js' },
      contract: { ...contract, deny: ['plugins/x/secret.js'] },
    }),
    CLASSIFY_ALLOW,
    '★ 命中契约的禁止边界 = 不属于四类真危险 → 放行 + 提示',
  );
  // ⑥ 放行 + 提示：还没有契约、这次又要改东西（**不是**四类真危险）。
  assert.equal(
    classifyToolCall({ tool: 'write', args: { file_path: 'plugins/x/src/a.js' } }),
    CLASSIFY_ALLOW,
    '★ 没有契约就改东西 = 不属于四类真危险 → 放行 + 提示',
  );
  // ⑦ 放行：还没有契约，但这次只是读。
  assert.equal(
    classifyToolCall({ tool: 'read', args: { file_path: 'plugins/x/src/a.js' } }),
    CLASSIFY_ALLOW,
    '★ 没有契约时读一读仍然放行',
  );
  // ⑧ 返回值**只可能是**这三档之一。
  assert.deepEqual(
    [CLASSIFY_DANGER, CLASSIFY_ASKABLE, CLASSIFY_ALLOW],
    ['danger', 'askable', 'allow'],
    '★ 三档的名字必须固定（下游按名字接线）',
  );
});

test('★★ 非危险类的越界放行 + 提示；与受理门重叠的四类降级为提示，flow 仍直接拒', () => {
  const contract = { objective: '做一件事', allow: ['plugins/x/**'], deny: [] };
  // ① 没有契约 + 判定 HARD 的非危险类动作 → 放行 + 提示（不再弹卡问用户）。
  const noContract = classifyToolCallDetail({
    tool: 'write',
    args: { file_path: 'plugins/x/src/a.js' },
  });
  assert.equal(noContract.class, CLASSIFY_ALLOW, '★ 没有契约时的越界 = 放行 + 提示（不是弹卡问用户）');
  assert.equal(noContract.dangerKind, null, '★ 放行不是危险类');
  assert.equal(noContract.rule, RULE_NO_CONTRACT, '★ 规则名不许变（还是 no-contract）');
  assert.ok(String(noContract.reason).length > 0, '★ 放行也要给出一句提示');
  for (const banned of ['拒绝', '不许', '拦']) {
    assert.ok(
      !String(noContract.reason).includes(banned),
      `★ 提示口吻里不许出现「${banned}」`,
    );
  }
  // ② 有契约 + 判定 HARD 的非危险类动作（路径不在允许范围）→ 放行 + 提示。
  const drift = classifyToolCallDetail({
    tool: 'write',
    args: { file_path: 'plugins/y/src/a.js' },
    contract,
  });
  assert.equal(drift.class, CLASSIFY_ALLOW, '★ 契约偏离 = 放行 + 提示（不是弹卡问用户）');
  assert.equal(drift.dangerKind, null, '★ 放行不是危险类');
  assert.equal(drift.rule, RULE_PATH_NOT_ALLOWED, '★ 规则名保持 verdict.rule');
  for (const banned of ['拒绝', '不许', '拦']) {
    assert.ok(
      !String(drift.reason).includes(banned),
      `★ 提示口吻里不许出现「${banned}」`,
    );
  }
  // ③ ★★ 2026-11-21 撞车修复：与受理门重叠的三类**降级为放行 + 提示**（不阻断），
  //    执行权交给受理门那条「先说明 → 弹卡 → 用户点头」的通道。
  const secret = classifyToolCallDetail({
    tool: 'write',
    args: { file_path: 'C:/Users/Administrator/.ssh/id_rsa' },
    contract,
  });
  assert.equal(secret.class, CLASSIFY_ALLOW, '★ 动密钥已降级为放行 + 提示（不再直接拒）');
  assert.equal(secret.advisoryKind, DANGER_KIND_SECRET, '★ 提示子类 = secret（动密钥）');
  assert.equal(secret.rule, `advisory-${DANGER_KIND_SECRET}`, '★ 规则名记成 advisory-secret');
  assert.ok(String(secret.reason).includes('受理门'), '★ 提示里要点名「由受理门弹卡」');
  const publish = classifyToolCallDetail({
    tool: 'pwsh',
    args: { command: 'git push origin main' },
    contract,
  });
  assert.equal(publish.class, CLASSIFY_ALLOW, '★ 对外发布已降级为放行 + 提示（不再直接拒）');
  assert.equal(publish.advisoryKind, DANGER_KIND_PUBLISH, '★ 提示子类 = publish（对外发布）');
  // ★ 唯一仍然直接拒的一类：绕过契约改目标（本插件独有职责，不与受理门重叠）。
  const flow = classifyToolCallDetail({
    tool: 'update_goal',
    args: { objective: '绕过契约改目标' },
  });
  assert.equal(flow.class, CLASSIFY_DANGER, '★ 绕过契约改目标仍然是危险类（flow 不许降级）');
  assert.equal(flow.dangerKind, DANGER_KIND_FLOW, '★ 危险子类 = flow（改别人在用的流程）');
});

test('★ 审批卡片分类器：四类重叠动作先判出提示（不再直接拒），flow 仍是危险类', () => {
  const contract = { objective: '做一件事', allow: ['plugins/x/**'], deny: [] };
  // ① ★★ 删除已整族移出本插件：删除命令既不判危险、**也不给任何提示**（执行权整体移交受理门）。
  const del = classifyToolCallDetail({
    tool: 'pwsh',
    args: { command: 'rm -rf plugins/y/data' },
    contract,
  });
  assert.equal(del.class, CLASSIFY_ALLOW, '★ 删除类命令放行');
  assert.equal(del.advisoryKind, undefined, '★ 删除已整族移出：连提示都不给（不再是本插件的职责）');
  assert.notEqual(del.class, CLASSIFY_DANGER, '★ 不许再判成危险类（那会把受理门的点头通道堵死）');
  // ② 密钥目录同样先判出提示。
  const secret = classifyToolCallDetail({
    tool: 'write',
    args: { file_path: 'C:/Users/Administrator/.ssh/id_rsa' },
    contract,
  });
  assert.equal(secret.class, CLASSIFY_ALLOW, '★ 碰密钥已降级为放行（不再直接拒）');
  assert.equal(secret.advisoryKind, DANGER_KIND_SECRET, '★ 提示子类是「动密钥目录」');
  // ③ 对外发布同理。
  const publish = classifyToolCallDetail({
    tool: 'pwsh',
    args: { command: 'git push origin main' },
    contract,
  });
  assert.equal(publish.class, CLASSIFY_ALLOW, '★ 对外发布已降级为放行（不再直接拒）');
  assert.equal(publish.advisoryKind, DANGER_KIND_PUBLISH, '★ 提示子类是「对外发布」');
});

test('★ 审批卡片分类器：与受理门重叠的四类逐类降级为提示；账本覆盖写仍直接拒', () => {
  const contract = { objective: '做一件事', allow: ['plugins/x/**'], deny: [] };
  // ① 与受理门（dsh-intake-gate）重叠的四类：一律「放行 + 提示」，不再直接拒。
  const advisoryCases = [
    ['动密钥目录（写私钥文件）', DANGER_KIND_SECRET, { tool: 'write', args: { file_path: 'C:/Users/Administrator/.ssh/id_rsa' } }],
    ['动密钥目录（读云凭据）', DANGER_KIND_SECRET, { tool: 'read', args: { file_path: '/home/u/.aws/credentials' } }],
    ['动密钥目录（命令里读私钥）', DANGER_KIND_SECRET, { tool: 'pwsh', args: { command: 'cat ~/.ssh/id_rsa' } }],
    ['动密钥目录（DSH 密钥库）', DANGER_KIND_SECRET, { tool: 'read', args: { file_path: '/home/u/.dsh/secrets/token.json' } }],
    ['对外发布（推远端）', DANGER_KIND_PUBLISH, { tool: 'pwsh', args: { command: 'git push origin main' } }],
    ['对外发布（发包）', DANGER_KIND_PUBLISH, { tool: 'pwsh', args: { command: 'npm publish --access public' } }],
    ['对外发布（发版）', DANGER_KIND_PUBLISH, { tool: 'pwsh', args: { command: 'gh release create v1.0.0' } }],
    ['对外发布（推镜像）', DANGER_KIND_PUBLISH, { tool: 'pwsh', args: { command: 'docker push my/img:1' } }],
    ['对外发布（发外部消息）', DANGER_KIND_PUBLISH, { tool: 'slack_send_message', args: { text: '你好' } }],
    ['对外发布（往外部地址送数据）', DANGER_KIND_PUBLISH, { tool: 'pwsh', args: { command: 'curl -X POST https://example.com/hook -d @data.json' } }],
  ];
  for (const [name, kind, input] of advisoryCases) {
    const detail = classifyToolCallDetail({ ...input, contract });
    assert.equal(detail.class, CLASSIFY_ALLOW, `★ ${name} 已降级为放行 + 提示（不再直接拒）`);
    assert.equal(detail.advisoryKind, kind, `★ ${name} 的提示子类判错了`);
    assert.notEqual(detail.class, CLASSIFY_DANGER, `★ ${name} 不许再判成危险类`);
    assert.ok(String(detail.reason).includes('受理门'), `★ ${name} 的提示里要点名「由受理门弹卡」`);
  }
  // ② 唯一仍然直接拒的一类：覆盖写本插件自己的账本（不与受理门重叠）。
  const ledger = classifyToolCallDetail({
    tool: 'write',
    args: { file_path: 'C:/Users/Administrator/.dsh/storages/dsh-goal-contract/ledger.json' },
    contract,
  });
  assert.equal(ledger.class, CLASSIFY_DANGER, '★ 覆盖写账本仍然是危险类（本插件独有职责）');
  assert.equal(ledger.dangerKind, DANGER_KIND_DATA, '★ 账本的danger子类 = data');
});

test('★ 危险类闸：写插件自己的源码 src/ledger.js 不再被当成「覆盖写账本」（旧口径只看基名含 ledger）', () => {
  const source = classifyToolCallDetail({
    tool: 'write',
    args: { file_path: 'plugins/dsh-goal-contract/src/ledger.js' },
  });
  assert.notEqual(source.class, CLASSIFY_DANGER, '★ 改插件自己的源码不是「改历史记录」，不许直接拒');
  assert.notEqual(source.dangerKind, DANGER_KIND_DATA, '★ 源码不许判成「删改数据」');
  const ledger = classifyToolCallDetail({
    tool: 'write',
    args: { file_path: 'C:/Users/Administrator/.dsh/storages/dsh-goal-contract/ledger.json' },
  });
  assert.equal(ledger.class, CLASSIFY_DANGER, '★ 真账本仍然是危险类（不许被这次收窄顺手放宽）');
  assert.equal(ledger.dangerKind, DANGER_KIND_DATA, '★ 真账本的danger子类是「删改数据」');
});

test('★ 危险类闸：账本分片 ledger/<goalId>.jsonl 是真账本（分片名里没有 ledger 字样）', () => {
  const shard = 'C:/Users/Administrator/.dsh/storages/dsh-goal-contract/ledger/goal-20261115-abc123.jsonl';
  for (const tool of ['write', 'edit']) {
    const detail = classifyToolCallDetail({ tool, args: { file_path: shard } });
    assert.equal(detail.class, CLASSIFY_DANGER, `★ ${tool} 覆盖写账本分片必须是危险类（不许放过）`);
    assert.equal(detail.dangerKind, DANGER_KIND_DATA, `★ ${tool} 覆盖写账本分片的danger子类是「删改数据」`);
  }
  const encoded = classifyToolCallDetail({
    tool: 'write',
    args: { file_path: 'C:/Users/Administrator/.dsh/storages/dsh-goal-contract/ledger/goal%3A20261115.jsonl' },
  });
  assert.equal(encoded.class, CLASSIFY_DANGER, '★ goalId 经过 encodeURIComponent 之后（%3A 等）仍然是真账本分片');
  const readOnly = classifyToolCallDetail({ tool: 'read', args: { file_path: shard } });
  assert.notEqual(readOnly.class, CLASSIFY_DANGER, '★ 读账本不是覆盖写账本，不许判危险类');
});

test('★ 危险类闸：旧账本文件（ledger.json / ledger.jsonl / 迁移副本）不许回归', () => {
  for (const name of ['ledger.json', 'ledger.jsonl', 'ledger.json.backup.json', 'ledger.json.migrated-20261114', 'ledger.backup.json']) {
    const detail = classifyToolCallDetail({
      tool: 'write',
      args: { file_path: `C:/Users/Administrator/.dsh/storages/dsh-goal-contract/${name}` },
    });
    assert.equal(detail.class, CLASSIFY_DANGER, `★ 旧账本 ${name} 仍然是危险类`);
    assert.equal(detail.dangerKind, DANGER_KIND_DATA, `★ 旧账本 ${name} 的danger子类是「删改数据」`);
  }
});

test('★ 危险类闸：审计日志与插件仓里的 .jsonl 不许被当成账本', () => {
  for (const p of [
    'C:/Users/Administrator/.dsh/storages/dsh-goal-contract/guard-decisions.jsonl',
    'C:/Users/Administrator/.dsh/storages/dsh-goal-contract/route-gate.jsonl',
    'C:/Users/Administrator/.dsh/storages/dsh-goal-contract/ackgate-samples.jsonl',
    'plugins/dsh-goal-contract/src/ledger/x.jsonl',
    'plugins/dsh-goal-contract/test/ledger/x.jsonl',
    'plugins/dsh-goal-contract/dist/ledger/x.jsonl',
  ]) {
    const detail = classifyToolCallDetail({ tool: 'write', args: { file_path: p } });
    assert.notEqual(detail.class, CLASSIFY_DANGER, `★ ${p} 不是账本数据文件，不许判危险类`);
    assert.notEqual(detail.dangerKind, DANGER_KIND_DATA, `★ ${p} 不许判成「删改数据」`);
  }
});

test('★ 审批卡片分类器：重叠三类即使契约全允许也只给提示；flow 才是不受契约影响的危险类', () => {
  const contract = { objective: '做一件事', allow: ['**'], deny: [] };
  // ★ 2026-11-21：与受理门重叠的三类**不再阻断** —— 契约写不写都一样走「放行 + 提示」。
  const push = classifyToolCallDetail({ tool: 'pwsh', args: { command: 'git push origin main' }, contract });
  assert.equal(push.class, CLASSIFY_ALLOW, '★ 对外发布已降级：契约全允许时也是放行 + 提示');
  assert.equal(push.advisoryKind, DANGER_KIND_PUBLISH, '★ 提示子类仍是「对外发布」');
  // ★ flow 仍是**绝对的一档**：契约怎么写都不行（绕过契约改目标本身）。
  assert.equal(
    classifyToolCall({ tool: 'update_goal', args: { objective: '换个目标' }, contract }),
    CLASSIFY_DANGER,
    '★ 绕过契约改目标与契约无关，契约全允许也仍然是危险类',
  );
});

test('★ 审批卡片分类器：内部协作消息不算「对外发送」，原生目标工具改目标 = 危险类（flow）', () => {
  // 内部协作发消息（自己人之间说话）不许被判成危险类 —— 否则成员连报告都发不出去。
  assert.notEqual(
    classifyToolCall({ tool: 'any_vendor_send_message', args: { to: 'captain', content: '干完了' } }),
    CLASSIFY_DANGER,
    '★ 内部协作消息不是对外发送',
  );
  assert.notEqual(
    classifyToolCall({ tool: 'send_message', args: { agent_id: 'x', message: '干完了' } }),
    CLASSIFY_DANGER,
    '★ 原生发消息（给子代理）不是对外发送',
  );
  // 原生目标工具改目标 = 绕过契约改目标 = 危险类（改别人在用的流程），直接拒，不弹卡问用户。
  assert.equal(
    classifyToolCall({ tool: 'update_goal', args: { objective: '换个目标' } }),
    CLASSIFY_DANGER,
    '★ 原生目标工具改目标 = 危险类（flow）',
  );
  assert.equal(
    classifyToolCall({ tool: 'update_goal', args: { status: 'complete' } }),
    CLASSIFY_ALLOW,
    '★ 只改状态不改目标 = 放行',
  );
});

test('★ 审批卡片分类器：同一份输入 → 同一份输出（纯函数，不调任何模型）', () => {
  const input = {
    tool: 'update_goal',
    args: { objective: '换个目标' },
    contract: { objective: '做一件事', allow: ['plugins/x/**'], deny: [] },
  };
  assert.deepEqual(
    classifyToolCallDetail(input),
    classifyToolCallDetail(input),
    '★ 同一份输入必须给出逐字节一致的判定',
  );
  assert.equal(classifyToolCall(input), classifyToolCall(input), '★ 三档判定必须可重复');
  // 换个输入就换答案（不许恒返回同一个值）。
  assert.notEqual(
    classifyToolCall(input),
    classifyToolCall({ tool: 'read', args: { file_path: 'plugins/x/src/a.js' }, contract: input.contract }),
    '★ 不同输入必须给出不同判定',
  );
});

// ════════════════════════════════════════════════════════════════════════════
// ★★★ 2026-11-13 t1 真机死锁修复：本插件自有工具不被契约闸拦
//
//   真机现象：用户让模型建目标 → 模型调 goal_lifecycle → 被守卫拒：
//   「当前会话还没有目标契约，代理却要用原生工具写入 objective」——
//   **契约永远建不起来**（真机数据：934 个会话里只有 112 个有契约）。
//   根因：第 ③ 条（native-goal-rewrite）只看参数有没有 objective，
//          **完全不看工具是谁** → 声明契约的入口被自己的闸锁死。
// ════════════════════════════════════════════════════════════════════════════

test('★★ 死锁修复：没有契约时调 goal_lifecycle（action:"declare"，带 objective）判 allow，不再被拦', () => {
  const detail = classifyToolCallDetail({
    tool: 'goal_lifecycle',
    args: { action: 'declare', objective: '这次要做成什么', acceptance: ['做完怎么算好了'] },
  });
  assert.equal(detail.class, CLASSIFY_ALLOW, '★ goal 是声明契约的入口，绝不许被契约闸拦');
  assert.notEqual(detail.class, CLASSIFY_ASKABLE, '★ 契约永远建不起来就是这条拦的');
  assert.equal(detail.rule, RULE_OWN_TOOL, '★ 放行理由必须写明「这是本插件自己的工具」');
  assert.equal(detail.dangerKind, null, '★ 放行不是危险类');
  // 修订目标（goal 的 amend）同理：它也是管理契约的工具。
  assert.equal(
    classifyToolCallDetail({
      tool: 'goal_lifecycle',
      args: { action: 'amend', objective: '换个说法', reason: '理由写够八个字' },
    }).class,
    CLASSIFY_ALLOW,
    '★ goal_lifecycle(action:"amend") 也是管理契约的工具 —— 不许被契约闸拦',
  );
});

test('★★ 放行名单自证：名单里每个工具都必须判 allow（带 objective 也一样）', () => {
  assert.ok(OWN_TOOL_NAMES.length > 0, '★ 名单不许是空的');
  for (const name of OWN_TOOL_NAMES) {
    const detail = classifyToolCallDetail({ tool: name, args: { objective: '这次要做成什么' } });
    assert.equal(detail.class, CLASSIFY_ALLOW, `★ 自有工具 ${name} 必须判 allow（不许被契约闸拦）`);
    assert.notEqual(detail.class, CLASSIFY_ASKABLE, `★ 自有工具 ${name} 不许判越界可询问`);
  }
  // 名单不许与实际注册的工具漂移（tools.js 的 GOAL_TOOL_NAMES 才是注册真相）。
  assert.deepEqual(
    [...OWN_TOOL_NAMES].sort(),
    [...GOAL_TOOL_NAMES].sort(),
    '★ 放行名单必须与本插件实际注册的工具一一对应（漂移当场变红）',
  );
});

test('★★ 原有拦截不许被顺手破坏：原生目标工具带 objective 仍判危险类（rule=native-goal-rewrite）', () => {
  const detail = classifyToolCallDetail({ tool: 'update_goal', args: { objective: '换个目标' } });
  assert.equal(detail.class, CLASSIFY_DANGER, '★ 原生目标工具改目标 = 危险类（不再降级成「越界可询问」）');
  assert.equal(detail.rule, RULE_NATIVE_GOAL_REWRITE, '★ 命中的规则名不许变');
  assert.equal(detail.dangerKind, DANGER_KIND_FLOW, '★ 危险子类 = flow（改别人在用的流程）');
  // 只改状态不改目标 → 放行（原有行为不变）。
  assert.equal(
    classifyToolCallDetail({ tool: 'update_goal', args: { status: 'complete' } }).class,
    CLASSIFY_ALLOW,
    '★ 只改状态不改目标 = 放行',
  );
});

test('★★ 危险类新增子类 flow：原生目标工具带 objective = 危险类 · flow（直接拒，不弹卡问用户）', () => {
  const detail = classifyToolCallDetail({ tool: 'update_goal', args: { objective: '绕过契约改目标' } });
  assert.equal(detail.class, CLASSIFY_DANGER, '★ 原生目标工具改目标必须判危险类');
  assert.equal(detail.dangerKind, DANGER_KIND_FLOW, '★ 危险子类 = flow（改别人在用的流程）');
  assert.equal(detail.rule, RULE_NATIVE_GOAL_REWRITE, '★ 命中的规则名不许变');
  // 危险类不许被降级成「越界可询问」（弹卡问用户 = 给危险动作开后门）。
  assert.notEqual(detail.class, CLASSIFY_ASKABLE, '★ 危险类永远不许被降级成「越界可询问」');
});

test('★★ 提示优先级不变：重叠三类即使工具在放行名单里也照样带提示；覆盖写账本仍直接拒', () => {
  // ① 自有工具 + 删除命令 → 放行，且**不带任何提示**（删除已整族移出本插件）。
  const del = classifyToolCallDetail({
    tool: 'goal_lifecycle',
    args: { objective: '这次要做成什么', command: 'rm -rf plugins/x/data' },
  });
  assert.equal(del.class, CLASSIFY_ALLOW, '★ 自有工具 + 删除命令 = 放行');
  assert.equal(del.advisoryKind, undefined, '★ 删除已整族移出：连 advisory 都不该有');
  assert.notEqual(del.class, CLASSIFY_DANGER, '★ 不许再判成危险类（会把受理门的点头通道堵死）');
  // ② 自有工具 + 碰密钥目录 → 放行 + 密钥提示。
  const secret = classifyToolCallDetail({
    tool: 'goal_amend',
    args: {
      objective: '换个说法',
      reason: '理由写够八个字',
      path: 'C:/Users/Administrator/.ssh/id_rsa',
    },
  });
  assert.equal(secret.class, CLASSIFY_ALLOW, '★ 自有工具 + 碰密钥 = 放行 + 提示（不再直接拒）');
  assert.equal(secret.advisoryKind, DANGER_KIND_SECRET, '★ 提示子类是「动密钥目录」');
  // ③ 契约写了也不改变结论：四类只提示；flow 才是与契约无关的危险类。
  const withContract = classifyToolCallDetail({
    tool: 'goal_lifecycle',
    args: { objective: '这次要做成什么', command: 'git push origin main' },
    contract: { objective: '做一件事', allow: ['**'], deny: [] },
  });
  assert.equal(withContract.class, CLASSIFY_ALLOW, '★ 契约全允许时，对外发布也只是提示');
  assert.equal(withContract.advisoryKind, DANGER_KIND_PUBLISH, '★ 提示子类是「对外发布」');
  // ④ 覆盖写账本不受「自有工具放行」影响：照样直接拒。
  const ledger = classifyToolCallDetail({
    tool: 'write',
    args: { file_path: 'C:/Users/Administrator/.dsh/storages/dsh-goal-contract/ledger.json' },
  });
  assert.equal(ledger.class, CLASSIFY_DANGER, '★ 覆盖写账本仍然直接拒（本插件独有职责）');
});

test('★★ 归属判定：认「工具属于哪个插件」，不是认名字长得像不像', () => {
  assert.equal(isOwnTool('goal_lifecycle'), true, '★ 本插件的工具认得出来');
  assert.equal(isOwnTool('GOAL_LIFECYCLE'), true, '★ 大小写不该影响归属');
  assert.equal(
    isOwnTool('dsh_goal_contract__goal_lifecycle'),
    true,
    '★ 宿主挂命名空间时也要认得出来（换个前缀不漏）',
  );
  assert.equal(isOwnTool('update_goal'), false, '★ 原生目标工具不是本插件的');
  assert.equal(isOwnTool('other_plugin__goal_lifecycle'), false, '★ 别的插件的工具不许被当成自己的');
  assert.equal(isOwnTool('goal_something_else'), false, '★ 名字像但不在名单里 → 不是自己的');
  assert.equal(isOwnTool(''), false, '★ 空名不是自己的');
});

// ════════════════════════════════════════════════════════════════════════════
// ★★★ 2026-11-13 t1 真机误拦修复：「原生工具改目标」必须**先判工具身份**、再判参数
//
//   真机现象：用户在另一个会话里想用电脑控制，`computer_control_goal` 的参数正好叫
//   **`goal`**（含义是「当前桌面操作目标」，跟目标契约毫无关系）→ 被目标插件拦下，
//   读数是 class=askable / rule=native-goal-rewrite（应该 allow）。
//   根因：分类器第 ③ 条把「参数里有没有 objective/goal」当成了「是不是在改目标」——
//   **参数内容证明不了工具的性质**：换个第三方工具（同样带 goal 参数）照样被误拦。
//   修法：「哪些工具算 DSH 原生目标工具」收敛成**唯一判定**（isNativeGoalTool），
//        路由闸（isRouteBlockingTool）与分类器（classifyToolCallDetail）都用它；
//        第 ③ 条 = 「**原生目标工具** 且 带 objective」。
// ════════════════════════════════════════════════════════════════════════════

test('★★ 第三方工具带 goal 参数不再被误拦（无契约 / 有契约都判 allow）', () => {
    const contract = { objective: '做一件事', allow: [], deny: [], acceptance: ['跑通测试'] };
    for (const [label, one] of [['无契约', null], ['有契约', contract]]) {
        const detail = classifyToolCallDetail({
            tool: 'computer_control_goal',
            args: { goal: '点开设置面板' },
            contract: one,
        });
        assert.equal(detail.class, CLASSIFY_ALLOW, `★ 电脑控制的 goal 参数必须放行（${label}）`);
        assert.notEqual(detail.rule, RULE_NATIVE_GOAL_REWRITE, `★ 不许再判成「原生工具改目标」（${label}）`);
        assert.equal(detail.dangerKind, null, `★ 放行不是危险类（${label}）`);
    }
});

test('★★ 不是黑名单：换个第三方工具名（同样带 goal / objective 参数）照样放行', () => {
    const contract = { objective: '做一件事', allow: [], deny: [], acceptance: ['跑通测试'] };
    for (const tool of [
        'some_plugin__set_goal',
        'x_goal',
        'my_goal_tool',
        'goalish_thing',
        'cua_driver_native__click',
    ]) {
        const detail = classifyToolCallDetail({
            tool,
            args: { goal: '随便什么', objective: '也是随便什么' },
            contract,
        });
        assert.equal(detail.class, CLASSIFY_ALLOW, `★ ${tool} 不该被当成「原生工具改目标」`);
        assert.notEqual(detail.rule, RULE_NATIVE_GOAL_REWRITE, `★ ${tool} 不该命中 native-goal-rewrite`);
    }
});

test('★★ 拦截与放行两头都不许被顺手破坏（t1 误拦修复后）：原生 update_goal 带 objective 仍危险类，自家工具仍 own-tool', () => {
    const detail = classifyToolCallDetail({ tool: 'update_goal', args: { objective: '换个目标' } });
    assert.equal(detail.class, CLASSIFY_DANGER, '★ 原生目标工具改目标 = 危险类（不再降级成「越界可询问」）');
    assert.equal(detail.rule, RULE_NATIVE_GOAL_REWRITE, '★ 命中的规则名不许变');
    assert.equal(detail.dangerKind, DANGER_KIND_FLOW, '★ 危险子类 = flow（改别人在用的流程）');
    // 只改状态不改目标 → 放行（原有行为不变）。
    assert.equal(
        classifyToolCallDetail({ tool: 'update_goal', args: { status: 'complete' } }).class,
        CLASSIFY_ALLOW,
        '★ 只改状态不改目标 = 放行',
    );
    // 自有工具照旧走 own-tool 放行（这条不许被改坏）。
    assert.equal(
        classifyToolCallDetail({ tool: 'goal_lifecycle', args: { objective: '这次要做成什么' } }).rule,
        RULE_OWN_TOOL,
        '★ 自家工具照旧走 own-tool 放行',
    );
});

test('★★ 单一真相：原生目标工具的判定只有一处（路由闸与分类器不许各判一套）', () => {
    for (const name of NATIVE_GOAL_TOOL_NAMES) {
        assert.equal(isNativeGoalTool(name), true, `★ ${name} 是 DSH 原生目标工具`);
    }
    // 路由闸：原生目标工具带 objective → 有副作用（与分类器同一把尺子）。
    assert.equal(
        isRouteBlockingTool('update_goal', null, { objective: '改一下目标' }),
        true,
        '★ 原生 update_goal 带 objective → 路由闸必须当有副作用',
    );
    assert.equal(
        isRouteBlockingTool('create_goal', null, { objective: '立一个目标' }),
        true,
        '★ 原生 create_goal 带 objective → 路由闸必须当有副作用',
    );
    assert.equal(
        isRouteBlockingTool('get_goal', null, {}),
        false,
        '★ 只读目标工具不带 objective → 不拦',
    );
    // 第三方工具带同样的参数 → 路由闸不许因为「参数里有 objective/goal」就拦。
    assert.equal(
        isRouteBlockingTool('some_plugin__set_goal', null, { objective: '改一下目标', goal: 'x' }),
        false,
        '★ 第三方工具不许因为参数里带 objective/goal 就被路由闸拦',
    );
    // 工具身份只看工具名（不猜前缀、不猜命名空间）。
    assert.equal(isNativeGoalTool('computer_control_goal'), false, '★ 电脑控制不是原生目标工具');
    assert.equal(isNativeGoalTool('goal_lifecycle'), false, '★ 本插件的工具不是原生目标工具');
    assert.equal(isNativeGoalTool('other_plugin__update_goal'), false, '★ 命名空间形式不是原生目标工具');
    assert.equal(isNativeGoalTool(''), false, '★ 空名不是原生目标工具');
    assert.equal(isNativeGoalTool(null), false, '★ 拿不到工具名 → 不是原生目标工具');
});

// ── t100 的 shortfall-seen 去重清单已随旧 shortfall 整套删除（2026-12-19 v4 用户口径）；旧读写/上限导出不再存在。
