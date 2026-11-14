/**
 * 自动续轮上限 `maxGoalRounds` 变成**配置项**（默认 256）的用例（2026-11-06）。
 *
 * ★ 为什么单开一个文件：这一项的验收是「**填什么值 → 原生目标拿到什么**」，
 *   两头都要钉住 —— 解析口径（tools.js 的 resolveMaxGoalRounds）与
 *   真实同步链路（createNativeGoalSync → goals.create/edit 的请求体）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_MAX_GOAL_ROUNDS,
  createNativeGoalSync,
  resolveMaxGoalRounds,
} from '../src/tools.js';
import { Config } from '../src/index.js';

/**
 * 假 goals 服务（记下每次调用的请求体）。
 * @param {object} [initial] 初始目标状态。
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
  };
}

/**
 * 假 agents 服务（宿主真实形状：只有 get/list，**没有 roots**）。
 *
 * ★ 只有 rootIds 里的会话是主会话：它们的会话头没有 origin / parentSession；
 *   其余会话带头 `origin: 'subagent'` → 子代理会话。
 */
function fakeAgents(rootIds = ['s1']) {
  const roots = new Set(rootIds.map((id) => String(id)));
  return {
    get: (id) => {
      const key = String(id);
      const header = { id: key, version: 4, createdAt: 0, isSeeded: false, delegationDepth: 0 };
      if (!roots.has(key)) {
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

test('★ 配置项：默认值是 256（不填就用它）', () => {
  assert.equal(DEFAULT_MAX_GOAL_ROUNDS, 256);
  const result = resolveMaxGoalRounds(undefined);
  assert.equal(result.rounds, 256);
  assert.equal(result.known, true);
  assert.equal(result.warning, null, '合法值不该有告警');
});

test('★ 配置项：正整数就按它来（5、64、1024）', () => {
  for (const value of [5, 64, 1024]) {
    const result = resolveMaxGoalRounds(value);
    assert.equal(result.rounds, value);
    assert.equal(result.known, true);
    assert.equal(result.warning, null);
  }
});

test('★ 配置项：0 与 null 表示「不限制」（rounds = null）', () => {
  for (const value of [0, null]) {
    const result = resolveMaxGoalRounds(value);
    assert.equal(result.rounds, null, `${JSON.stringify(value)} → 不限制`);
    assert.equal(result.known, true);
    assert.equal(result.warning, null);
  }
});

test('★ 配置项：非法值回落到 256，且**日志里写明回落原因**', () => {
  const cases = [
    [-1, '负数'],
    [1.5, '不是整数'],
    [Number.NaN, '不是数字'],
    ['abc', '不是数字'],
    [{}, '不是数字'],
  ];
  for (const [value, label] of cases) {
    const warnings = [];
    const result = resolveMaxGoalRounds(value, { logger: { warn: (message) => warnings.push(message) } });
    assert.equal(result.rounds, 256, `${label} → 回落到 256`);
    assert.equal(result.known, false, `${label} → 标记成「不是合法值」`);
    assert.equal(typeof result.warning, 'string');
    assert.ok(result.warning.includes('256'), '告警里要写明回落到 256');
    assert.equal(warnings.length, 1, `${label} → 要 warn 一条`);
    assert.ok(warnings[0].includes('maxGoalRounds'), '告警里要点名这个配置项');
    assert.ok(warnings[0].includes('回落'), '告警里要写明是「回落」');
  }
});

test('★ 配置项：数字字符串也认（YAML 里写成 "5" 不该白填）', () => {
  const result = resolveMaxGoalRounds('5');
  assert.equal(result.rounds, 5);
  assert.equal(result.warning, null);
});

test('★ 真实链路：默认不配置 → 新建的原生目标就是 256 轮', async () => {
  const goals = fakeGoals();
  const sync = createNativeGoalSync({ goals, agents: fakeAgents(), enabled: true });
  const result = await sync.sync({ objective: '看板目标', exec: EXEC });
  assert.equal(result.status, 'created');
  const createCall = goals.calls.find((call) => call[0] === 'create');
  assert.equal(createCall[2].maxGoalRounds, 256, '默认就该是 256 轮');
});

test('★ 真实链路：配置成 5 → 新建的原生目标就是 5 轮', async () => {
  const goals = fakeGoals();
  const sync = createNativeGoalSync({ goals, agents: fakeAgents(), enabled: true, maxGoalRounds: 5 });
  await sync.sync({ objective: '看板目标', exec: EXEC });
  const createCall = goals.calls.find((call) => call[0] === 'create');
  assert.equal(createCall[2].maxGoalRounds, 5);
});

test('★ 真实链路：配置成 0 / null → **不传** maxGoalRounds（不限制轮数）', async () => {
  for (const value of [0, null]) {
    const goals = fakeGoals();
    const sync = createNativeGoalSync({ goals, agents: fakeAgents(), enabled: true, maxGoalRounds: value });
    await sync.sync({ objective: '看板目标', exec: EXEC });
    const createCall = goals.calls.find((call) => call[0] === 'create');
    assert.equal('maxGoalRounds' in createCall[2], false, `${value} → 不传这个字段`);
  }
});

test('★ 真实链路：改目标（edit）时也带着轮数上限（amend 走的就是这条）', async () => {
  const active = fakeGoals({
    id: 'goal-1',
    revision: 3,
    objective: '旧目标',
    phase: 'active',
    roundsStarted: 1,
    activation: 'armed',
    maxGoalRounds: 256,
  });
  const sync = createNativeGoalSync({ goals: active, agents: fakeAgents(), enabled: true, maxGoalRounds: 5 });
  const result = await sync.sync({ objective: '新目标', exec: EXEC });
  assert.equal(result.status, 'edited');
  const editCall = active.calls.find((call) => call[0] === 'edit');
  assert.equal(editCall[3].maxGoalRounds, 5, 'edit 的请求体也要带轮数上限');
  assert.equal(editCall[3].objective, '新目标');
});

test('★ 插件配置 schema 里声明了这个配置项（宿主设置页能看见）', () => {
  // ★ Config 是 schemastery 的对象 schema（一个函数），声明的字段在 `dict` 里。
  const dict = Config?.dict ?? {};
  assert.ok('maxGoalRounds' in dict, '配置 schema 里要有 maxGoalRounds');
  const leaf = dict.maxGoalRounds;
  assert.equal(leaf.type, 'number', '类型是整数');
  assert.equal(leaf.meta?.default, 256, '默认值是 256');
  assert.equal(leaf.meta?.volatile, true, '可写叶子（宿主设置页能改）');
  assert.ok(
    typeof leaf.meta?.description === 'string' && leaf.meta.description.includes('256'),
    '描述里写明默认值',
  );
});
