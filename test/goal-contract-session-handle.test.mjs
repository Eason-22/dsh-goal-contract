/**
 * task-95：取会话句柄（resolveGoalContractSessionHandle）的行为级用例。
 *
 * ★ 为什么要有这一份（真机事故，2026-12-05）：
 *   状态发布器原来这样取会话：\`const agentsService = ctx?.agents;\`
 *   —— **直接读 \`ctx.agents\` 在 Cordis 4 里会抛**
 *   （「cannot get property "agents" without inject」，
 *     本仓 src/ledger.js:2206 的注释写着同款坑），
 *   而那一行的外层 catch 把异常**静默吞掉** ⇒ 返回 null
 *   ⇒ 发布器永远拿不到会话对象 ⇒ 状态事件一条都写不进会话日志
 *   ⇒ 真机日志里只剩 \`{"appended":false,"reason":"no-session-handle"}\`。
 *
 * ★ 正确姿势：走 **reflect 层**（\`ctx.reflect.get(name, false)\`），
 *   再退回 \`ctx.get('agents')\`（与本仓 resolveAgentsService 同一口径）。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { resolveGoalContractSessionHandle } from '../src/index.js';

/** 一个带 append 的假会话句柄（照着宿主 Session 的真实契约做）。 */
function fakeSessionHandle() {
    return {
        append: () => ({ type: 'goal-contract/state', seq: 1, time: 1, data: {} }),
    };
}

/** 造一个「agents 服务」（get 按 id 返回 agent）。 */
function agentsServiceOf(agentById) {
    return {
        get: (id) => agentById[id] ?? null,
    };
}

test('★★★ task-95：agents 服务在 **reflect 层** ⇒ 能取到带 append 的会话句柄', () => {
    const session = fakeSessionHandle();
    const ctx = {
        reflect: {
            get: (name, strict) => {
                assert.strictEqual(name, 'agents', '★ 必须按名字取 agents 服务');
                assert.strictEqual(strict, false, '★ 必须用 strict=false（取不到就 undefined，不抛）');
                return agentsServiceOf({ 'session-abc': { session } });
            },
        },
    };
    const handle = resolveGoalContractSessionHandle(ctx, 'session-abc');
    assert.ok(handle, '★ 必须取到会话句柄');
    assert.strictEqual(handle, session, '★ 取到的就是那个带 append 的会话对象');
    assert.strictEqual(typeof handle.append, 'function', '★ 句柄必须带 append（发布器要写事件）');
});

test('★★★ task-95：**直接读 ctx.agents 会抛**（Cordis 4 真机形状）⇒ 照样能取到会话句柄', () => {
    // ★ 真机形状：没声明 inject 的服务，按属性取会抛。
    const session = fakeSessionHandle();
    const ctx = {
        get agents() {
            throw new Error('cannot get property "agents" without inject');
        },
        reflect: {
            get: (name) => (name === 'agents' ? agentsServiceOf({ 'session-abc': { session } }) : undefined),
        },
    };
    // ★ 旧写法（ctx?.agents）在这里会抛 ⇒ 外层 catch 吞掉 ⇒ null。
    //   新写法必须**绕开**这个属性访问。
    let directAccessThrew = false;
    try {
        void ctx.agents;
    } catch {
        directAccessThrew = true;
    }
    assert.strictEqual(directAccessThrew, true, '★ 对照组：这个 ctx 上直接读 ctx.agents 确实会抛');

    const handle = resolveGoalContractSessionHandle(ctx, 'session-abc');
    assert.ok(handle, '★★ 绕开抛异常的属性访问后，必须照样取到会话句柄');
    assert.strictEqual(handle, session, '★ 取到的就是那个带 append 的会话对象');
});

test('★★ task-95：reflect 层没有 ⇒ 退回 **ctx.get(\'agents\')** 入口', () => {
    const session = fakeSessionHandle();
    const ctx = {
        reflect: { get: () => undefined },
        get: (name) => (name === 'agents' ? agentsServiceOf({ 'session-abc': { session } }) : null),
    };
    const handle = resolveGoalContractSessionHandle(ctx, 'session-abc');
    assert.ok(handle, '★ 第二个入口也要能用');
    assert.strictEqual(handle, session, '★ 取到的就是那个带 append 的会话对象');
});

test('★★ task-95：agent 自己就带 append（没有 .session 子对象）⇒ 也认', () => {
    const agent = fakeSessionHandle();
    const ctx = {
        reflect: { get: (name) => (name === 'agents' ? agentsServiceOf({ 'session-abc': agent }) : undefined) },
    };
    const handle = resolveGoalContractSessionHandle(ctx, 'session-abc');
    assert.strictEqual(handle, agent, '★ agent 本身带 append 时直接用它');
});

test('★★ task-95：取不到（没有 agents 服务 / 没有这个 id / 没有 append）⇒ 返回 null（**不抛穿**）', () => {
    const noService = resolveGoalContractSessionHandle({ reflect: { get: () => undefined } }, 'session-abc');
    assert.strictEqual(noService, null, '★ 没有 agents 服务 ⇒ null');

    const noSuchId = resolveGoalContractSessionHandle({
        reflect: { get: (name) => (name === 'agents' ? agentsServiceOf({}) : undefined) },
    }, 'session-abc');
    assert.strictEqual(noSuchId, null, '★ 没有这个会话 ⇒ null');

    const noAppend = resolveGoalContractSessionHandle({
        reflect: { get: (name) => (name === 'agents' ? agentsServiceOf({ 'session-abc': { session: { nope: 1 } } }) : undefined) },
    }, 'session-abc');
    assert.strictEqual(noAppend, null, '★ 会话对象没有 append ⇒ null（不许拿它去写事件）');

    const emptyId = resolveGoalContractSessionHandle({
        reflect: { get: (name) => (name === 'agents' ? agentsServiceOf({}) : undefined) },
    }, '');
    assert.strictEqual(emptyId, null, '★ 空会话 id ⇒ null');
});

test('★★ task-95：取会话时**任何异常都不许抛穿**（降级成 null）', () => {
    const ctx = {
        reflect: {
            get: () => { throw new Error('reflect 炸了'); },
        },
        get: () => { throw new Error('ctx.get 炸了'); },
    };
    const handle = resolveGoalContractSessionHandle(ctx, 'session-abc');
    assert.strictEqual(handle, null, '★ 降级成 null，绝不把异常抛给发布器');
});
