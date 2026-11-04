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

import {
  NO_CONTRACT_MESSAGE,
  NO_PROGRESS_ROUNDS,
  RULE_COMMAND_DENIED,
  RULE_NO_CONTRACT,
  RULE_NO_PROGRESS,
  RULE_PATH_DENIED,
  RULE_PATH_NOT_ALLOWED,
  actionFromExecution,
  evaluateAction,
  evaluateNoContract,
  formatDenial,
  formatNoContractDenial,
  isMutatingAction,
  normalizePath,
  pathMatches,
} from '../src/rules.js';
import { apply } from '../src/index.js';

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
    action: { kind: 'write', path: 'docs/readme.md', tool: 'write_file' },
  });
  assert.equal(verdict.verdict, 'hard');
  assert.equal(verdict.rule, RULE_PATH_NOT_ALLOWED);
  assert.match(verdict.detail, /docs\/readme\.md/);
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
  assert.match(text, /goal_amend/);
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

test('守卫接线：hard 命中 → 返回中文拒绝文本；放行 → undefined', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-board-guard-'));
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
    const service = apply(ctx, { stateDir: tmp });
    assert.equal(typeof guard, 'function', '守卫必须挂到 ctx.tools.guard 上');

    const exec = { agent: { session: { id: 's1' } } };
    const declare = registered.find((definition) => definition.name === 'goal_declare');
    assert.ok(declare, '四个工具要注册上');
    const declared = await declare.execute({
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
    assert.equal(typeof noContractDenial, 'string', '没有契约时改东西要被拦下');
    assert.match(noContractDenial, /no-contract/);
    assert.match(noContractDenial, /goal_declare/);

    // 只读动作永远放行（读一读不需要先立规矩）
    assert.equal(guard({
      name: 'read_file',
      args: { path: 'src/other.js' },
      agent: { session: { id: 's2' } },
    }), undefined);

    // goal_declare 自己永远放行（不然就没法声明契约）
    assert.equal(guard({
      name: 'goal_declare',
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
  assert.match(write.detail, /goal_declare/);

  assert.equal(evaluateNoContract({ action: { kind: 'command', command: 'npm test', tool: 'pwsh' } }).verdict, 'hard');
  assert.equal(evaluateNoContract({ action: { kind: 'dispatch', tool: 'agent_teams_send_message' } }).verdict, 'hard');
  assert.equal(evaluateNoContract({ action: { kind: 'manage', tool: 'plugin_manager' } }).verdict, 'hard');

  const read = evaluateNoContract({ action: { kind: 'read', path: 'src/a.js', tool: 'read' } });
  assert.equal(read.verdict, 'ok', '只读动作永远放行');
  assert.equal(evaluateNoContract({ action: { kind: 'other', tool: 'web_search' } }).verdict, 'ok');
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

test('硬闸：拒绝文案点名 goal_declare，并说清是哪条规则', () => {
  const text = formatNoContractDenial({ kind: 'write', path: 'src/a.js', tool: 'write_file' });
  assert.match(text, /no-contract/);
  assert.match(text, /goal_declare/);
  assert.match(text, /src\/a\.js/);
});

test('硬闸：config.requireContract === false → 不做无契约拦截（只读照常放行）', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-board-nogate-'));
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
    apply(ctx, { stateDir: tmp, requireContract: false });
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
    'goal_history',
  ]) {
    assert.equal(isMutatingAction(actionFromExecution({ name: tool, args: {} })), false, `${tool} 必须放行`);
  }
});

test('★ 回归：goal_declare 之后紧接着的写动作必须放行（快照同步更新，不靠异步刷新）', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-board-sync-'));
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
    apply(ctx, { stateDir: tmp });
    const declareTool = registered.find((definition) => definition.name === 'goal_declare');
    assert.ok(declareTool, '四个工具要注册上');

    // ① 没声明契约时：写文件与跑命令都被拦
    const blockedWrite = guard({
      name: 'write',
      args: { file_path: 'src/a.js', content: 'x' },
      agent: { session: { id: 's1' } },
    });
    assert.equal(typeof blockedWrite, 'string', '无契约时 write 必须被拦');
    assert.match(blockedWrite, /no-contract/);
    const blockedCommand = guard({
      name: 'pwsh',
      args: { command: 'ls' },
      agent: { session: { id: 's1' } },
    });
    assert.equal(typeof blockedCommand, 'string', '无契约时 pwsh 必须被拦');
    assert.match(blockedCommand, /no-contract/);

    // ② 声明契约（工具写入的 key 与守卫查的 key 必须是同一个）
    const declared = await declareTool.execute({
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
