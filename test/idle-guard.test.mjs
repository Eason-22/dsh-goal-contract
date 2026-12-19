/**
 * idle-guard（2026-12-19 v4 起）：只保留「暂停原生目标」这一项产品能力。
 * 旧空转提示语 / 先提示后停策略 / 节奏档位 / 开关读写全部退场（见 injection-v4-whitelist / soft-core）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { disarmNativeGoal } from '../src/idle-guard.js';

const quiet = { debug() {}, warn() {}, info() {}, error() {} };

test('★ 暂停原生目标：照抄 autorestart 的 goals.disarm(agent)，成功即 disarmed', async () => {
    let calledWith = null;
    const goals = { disarm(agent) { calledWith = agent; return undefined; } };
    const agent = { session: { id: 's1' } };
    const r = await disarmNativeGoal({ goals, agent, logger: quiet });
    assert.deepEqual(r, { disarmed: true, reason: 'disarmed' });
    assert.equal(calledWith, agent, '必须把 agent 原样传进去');
});

test('★ 暂停原生目标：返回 Promise 也要等它（新版本是异步的）', async () => {
    const goals = { disarm() { return Promise.resolve(); } };
    const r = await disarmNativeGoal({ goals, agent: {}, logger: quiet });
    assert.equal(r.disarmed, true);
});

test('★ 暂停原生目标：没有 goals / 没有 disarm → 不算数，也不抛错', async () => {
    for (const goals of [null, undefined, {}, { disarm: 'not-a-function' }]) {
        const r = await disarmNativeGoal({ goals, agent: {}, logger: quiet });
        assert.equal(r.disarmed, false);
        assert.equal(r.reason, 'disarm-unavailable');
    }
});

test('★ 暂停原生目标：disarm 抛错 / reject → 返回失败，绝不把异常抛出去', async () => {
    const throwing = { disarm() { throw new Error('boom'); } };
    const r1 = await disarmNativeGoal({ goals: throwing, agent: {}, logger: quiet });
    assert.equal(r1.disarmed, false);
    assert.equal(r1.reason, 'disarm-failed');

    const rejecting = { disarm() { return Promise.reject(new Error('async boom')); } };
    const r2 = await disarmNativeGoal({ goals: rejecting, agent: {}, logger: quiet });
    assert.equal(r2.disarmed, false);
    assert.equal(r2.reason, 'disarm-failed');
});
