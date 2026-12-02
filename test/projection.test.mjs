/**
 * goalContract 投影（`src/projection.js`）的行为级用例。
 *
 * ★ 为什么要有这一份（2026-12-02，任务单 task-33）：
 *   `src/projection.js` 之前**零测试覆盖** —— 全仓没有任何用例 import 它。
 *   而它里面的 `apply` 有一条**官方硬要求**（`@deepseek-ai/dsh-session-projection` 的 README 原文）：
 *
 *     > `apply` must be synchronous and must return the same state reference for events
 *     > that do not concern the unit — an unchanged reference means zero downstream work.
 *
 *   写错了（返回 `{ ...state }` 而不是 `return state`）**下游会白算**，
 *   而且**没有任何测试会红** —— 这份文件就是来兜这个底的。
 *
 * ★ 最要紧的一条断言是「**同一引用**」：
 *   必须用 `assert.strictEqual(next, state)`，**不许**用 `deepEqual` ——
 *   `deepEqual` 只会比内容，`{ ...state }` 的内容跟 `state` 一模一样 ⇒ 断言照样绿。
 *   只有 `strictEqual`（引用相等）才能抓住「每次都新建一个 state」这个错。
 *
 * ★ 契约（定死，不许改）：
 *     会话事件 type = `goal-contract/state`
 *     投影 key       = `goalContract`
 *     stateVersion   = 1
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
    GOAL_CONTRACT_PROJECTION_KEY,
    GOAL_CONTRACT_STATE_EVENT_TYPE,
    GOAL_CONTRACT_STATE_VERSION,
    createGoalContractProjectionDefinition,
    createGoalContractStatePublisher,
    goalContractStateFingerprint,
} from '../src/projection.js';

/** 一份投影定义（纯函数产物，不碰宿主）。 */
const definition = createGoalContractProjectionDefinition();

/** 一份「完整状态」样本（形状与 buildStatePayload 的结果一致）。 */
function samplePayload(overrides = {}) {
    return {
        sessionId: 's1',
        revision: 7,
        contract: { objective: '把进度条做出来', acceptance: [] },
        entries: [{ kind: 'declare', at: 1 }],
        nativeGoal: null,
        nativeSync: null,
        goalStatus: { state: 'doing' },
        sources: ['ledger'],
        critic: null,
        ...overrides,
    };
}

/** 造一个假会话：只记下被 append 的事件。 */
function fakeSession() {
    const appended = [];
    return {
        appended,
        session: {
            append: (event) => {
                appended.push(event);
                return undefined;
            },
        },
    };
}

// ── 契约（key / stateVersion / 事件 type） ──────────────────────────────────

test('★ 投影契约：key = goalContract、stateVersion = 1、事件 type = goal-contract/state', () => {
    assert.strictEqual(definition.key, 'goalContract', '★ 投影 key 必须是 goalContract');
    assert.strictEqual(definition.key, GOAL_CONTRACT_PROJECTION_KEY, '★ key 与导出的常量一致');
    assert.strictEqual(definition.stateVersion, 1, '★ stateVersion 必须是 1');
    assert.strictEqual(definition.stateVersion, GOAL_CONTRACT_STATE_VERSION, '★ stateVersion 与导出的常量一致');
    assert.strictEqual(GOAL_CONTRACT_STATE_EVENT_TYPE, 'goal-contract/state', '★ 会话事件 type 钉死');
});

// ── 最重要的一条：apply 对无关事件必须返回**同一个引用** ─────────────────────

test('★★★ apply 对**不关心**的事件必须返回**同一个 state 引用**（官方硬要求）', () => {
    const state = definition.init({ sessionId: 's1' }, 0);
    const next = definition.apply(state, { type: 'something-else' });
    // ★★★ 这里必须是 strictEqual（**引用**相等），**不是** deepEqual：
    //     deepEqual 只比内容 —— 把实现改成 `return { ...state }` 它照样绿，
    //     而那正是这条官方硬要求要禁止的行为。
    assert.strictEqual(next, state, '★ 必须是同一个引用（不许新建 state 对象）');
});

test('★ apply 对**没 type / type 不是 goal-contract/state** 的事件都返回同一引用', () => {
    const state = definition.init({}, 0);
    const irrelevant = [
        { type: 'something-else' },
        { type: 'goal-contract/other' },
        { type: '' },
        {},
        { data: { sessionId: 's1' } },
    ];
    for (const event of irrelevant) {
        assert.strictEqual(
            definition.apply(state, event),
            state,
            `★ 无关事件 ${JSON.stringify(event)} 必须返回同一引用`,
        );
    }
});

test('★ apply 收到**不是对象**的事件（null / undefined / 字符串）也返回同一引用', () => {
    const state = definition.init({}, 0);
    for (const event of [null, undefined, 'goal-contract/state', 42]) {
        assert.strictEqual(definition.apply(state, event), state, '★ 畸形事件不许炸，也不许新建 state');
    }
});

// ── goal-contract/state 事件：返回**新**状态并带上 payload ───────────────────

test('★ apply 对 goal-contract/state 事件返回**新状态**，且 payload 就是事件的数据', () => {
    const state = definition.init({}, 0);
    const data = samplePayload();
    const next = definition.apply(state, { type: GOAL_CONTRACT_STATE_EVENT_TYPE, data });
    assert.notStrictEqual(next, state, '★ 关心的事件必须返回**新**状态（不是同一个引用）');
    assert.deepEqual(next.payload, data, '★ payload 是事件里的那份完整状态');
    assert.strictEqual(next.payload, data, '★ payload 直接就是事件数据的同一引用（不许重造一份）');
    assert.strictEqual(state.payload, null, '★ 原状态不许被就地改掉');
});

test('★ apply 对 goal-contract/state 事件但**没有 data**时 payload 为 null（不许炸）', () => {
    const state = definition.init({}, 0);
    const next = definition.apply(state, { type: GOAL_CONTRACT_STATE_EVENT_TYPE });
    assert.notStrictEqual(next, state, '★ 仍然是新状态');
    assert.strictEqual(next.payload, null, '★ 没有 data ⇒ payload 为 null');
});

// ── init / wire.view ─────────────────────────────────────────────────────────

test('★ init 返回**初始状态**：还没有任何事件 ⇒ payload 为 null', () => {
    const state = definition.init({ sessionId: 's1' }, 0);
    assert.deepEqual(state, { payload: null }, '★ 初始状态就是 {payload:null}');
    assert.strictEqual(state.payload, null);
});

test('★ wire.view 直接把 payload 交出去（客户端要什么就给它什么）', () => {
    const data = samplePayload();
    const state = definition.apply(definition.init({}, 0), {
        type: GOAL_CONTRACT_STATE_EVENT_TYPE,
        data,
    });
    assert.strictEqual(definition.wire.view(state), data, '★ 视图 = payload（同一引用）');
    assert.strictEqual(definition.wire.view(definition.init({}, 0)), null, '★ 初始状态下视图是 null');
});

// ── 指纹（去抖：状态没真变就不写事件） ──────────────────────────────────────

test('★ 指纹：同一份 payload 两次算出来**完全一样**', () => {
    const payload = samplePayload();
    assert.strictEqual(
        goalContractStateFingerprint(payload),
        goalContractStateFingerprint({ ...payload }),
        '★ 内容一样 ⇒ 指纹一样（跨对象也要一样）',
    );
    assert.strictEqual(
        goalContractStateFingerprint(payload),
        goalContractStateFingerprint(payload),
        '★ 同一对象算两次也一样',
    );
});

test('★ 指纹：改动**任一稳定字段**后指纹都变', () => {
    const base = samplePayload();
    const baseFingerprint = goalContractStateFingerprint(base);
    const changed = [
        ['sessionId', { ...base, sessionId: 's2' }],
        ['revision', { ...base, revision: 8 }],
        ['contract', { ...base, contract: { objective: '换一个目标', acceptance: [] } }],
        ['entries', { ...base, entries: [{ kind: 'declare', at: 2 }] }],
        ['nativeGoal', { ...base, nativeGoal: { objective: '原生目标' } }],
        ['nativeSync', { ...base, nativeSync: { synced: true } }],
        ['goalStatus', { ...base, goalStatus: { state: 'done' } }],
        ['sources', { ...base, sources: ['ledger', 'native'] }],
        ['critic', { ...base, critic: { state: 'ok' } }],
    ];
    for (const [field, payload] of changed) {
        assert.notStrictEqual(
            goalContractStateFingerprint(payload),
            baseFingerprint,
            `★ 改「${field}」后指纹必须变`,
        );
    }
});

test('★ 指纹：**不稳定**的字段（debts / execDoc）不进指纹（否则每次读都不一样 ⇒ 事件爆炸）', () => {
    const base = samplePayload();
    const baseFingerprint = goalContractStateFingerprint(base);
    const withDebts = { ...base, debts: [{ id: 'd1', severity: 'high', ageText: '3 天前' }] };
    const withExecDoc = { ...base, execDoc: { generatedAt: 12345 } };
    assert.strictEqual(
        goalContractStateFingerprint(withDebts),
        baseFingerprint,
        '★ debts 带 severity/ageText（按当前时刻算）⇒ 不许进指纹',
    );
    assert.strictEqual(
        goalContractStateFingerprint(withExecDoc),
        baseFingerprint,
        '★ execDoc 会随文件变 ⇒ 不许进指纹',
    );
});

// ── publisher：指纹没变就不写 ───────────────────────────────────────────────

test('★ publisher：指纹**没变**时不写事件（append 只被调 1 次），返回 {appended:false, reason:\'unchanged\'}', async () => {
    const { appended, session } = fakeSession();
    const publisher = createGoalContractStatePublisher({
        readPayload: async () => samplePayload(),
        resolveSession: () => session,
        logger: { warn() {}, debug() {}, info() {} },
        makeEventId: () => 'evt-1',
    });

    const first = await publisher.publish('s1');
    assert.strictEqual(first.appended, true, '★ 第一次发布要写');
    assert.strictEqual(appended.length, 1, '★ 第一次写了一条');
    assert.strictEqual(appended[0].type, 'goal-contract/state', '★ 写的是 goal-contract/state 事件');
    assert.deepEqual(appended[0].data, samplePayload(), '★ 事件里带的是**完整状态**（不是增量）');

    const second = await publisher.publish('s1');
    assert.strictEqual(second.appended, false, '★ 指纹没变 ⇒ 不许再写');
    assert.strictEqual(second.reason, 'unchanged', '★ 原因码是 unchanged');
    assert.strictEqual(appended.length, 1, '★ append 只被调 1 次（不许写第二条）');
});

test('★ publisher：状态**真变了** ⇒ 第 2 次才写第 2 条事件', async () => {
    const { appended, session } = fakeSession();
    let revision = 7;
    let eventId = 0;
    const publisher = createGoalContractStatePublisher({
        readPayload: async () => samplePayload({ revision }),
        resolveSession: () => session,
        logger: { warn() {}, debug() {}, info() {} },
        makeEventId: () => `evt-${(eventId += 1)}`,
    });

    await publisher.publish('s1');
    assert.strictEqual(appended.length, 1, '★ 第一次写了一条');

    revision = 8;
    const second = await publisher.publish('s1');
    assert.strictEqual(second.appended, true, '★ 状态变了 ⇒ 要写');
    assert.strictEqual(appended.length, 2, '★ 这才写第 2 条');
    assert.strictEqual(appended[1].data.revision, 8, '★ 第 2 条带的是新的完整状态');
});

test('★ publisher：不同会话各记各的指纹（不许互相顶掉）', async () => {
    const { appended, session } = fakeSession();
    const publisher = createGoalContractStatePublisher({
        readPayload: async (sessionId) => samplePayload({ sessionId }),
        resolveSession: () => session,
        logger: { warn() {}, debug() {}, info() {} },
    });

    await publisher.publish('s1');
    await publisher.publish('s2');
    assert.strictEqual(appended.length, 2, '★ 两个会话各写一条');
    await publisher.publish('s1');
    assert.strictEqual(appended.length, 2, '★ s1 的指纹还在 ⇒ 重复发布不写');
    await publisher.publish('s2');
    assert.strictEqual(appended.length, 2, '★ s2 同理');
});

test('★ publisher：forget 之后指纹被清掉 ⇒ 下次发布重新写', async () => {
    const { appended, session } = fakeSession();
    const publisher = createGoalContractStatePublisher({
        readPayload: async () => samplePayload(),
        resolveSession: () => session,
        logger: { warn() {}, debug() {}, info() {} },
    });

    await publisher.publish('s1');
    assert.strictEqual(appended.length, 1);
    await publisher.publish('s1');
    assert.strictEqual(appended.length, 1, '★ 没变 ⇒ 不写');

    publisher.forget('s1');
    await publisher.publish('s1');
    assert.strictEqual(appended.length, 2, '★ forget 之后当作「不知道上次状态」⇒ 重新写');
});

test('★ publisher：拿不到会话 id / 会话对象时**不写**（不猜会话）', async () => {
    const { appended, session } = fakeSession();
    const publisher = createGoalContractStatePublisher({
        readPayload: async () => samplePayload(),
        resolveSession: () => session,
        logger: { warn() {}, debug() {}, info() {} },
    });

    const noId = await publisher.publish('');
    assert.strictEqual(noId.appended, false, '★ 没有会话 id ⇒ 不写');
    assert.strictEqual(noId.reason, 'no-session-id');

    const noHandle = await publisher.publish('s1');
    assert.strictEqual(noHandle.appended, true, '★ 对照组：正常路径是会写的');

    const noSession = createGoalContractStatePublisher({
        readPayload: async () => samplePayload(),
        resolveSession: () => null,
        logger: { warn() {}, debug() {}, info() {} },
    });
    const missing = await noSession.publish('s1');
    assert.strictEqual(missing.appended, false, '★ 拿不到会话对象 ⇒ 不写');
    assert.strictEqual(missing.reason, 'no-session-handle');
});
