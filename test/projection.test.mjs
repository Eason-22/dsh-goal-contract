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
 *     stateVersion   = 2（task-11：状态里多了 pending 字段）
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

test('★ 投影契约：key = goalContract、stateVersion = 2、事件 type = goal-contract/state', () => {
    assert.strictEqual(definition.key, 'goalContract', '★ 投影 key 必须是 goalContract');
    assert.strictEqual(definition.key, GOAL_CONTRACT_PROJECTION_KEY, '★ key 与导出的常量一致');
    assert.strictEqual(definition.stateVersion, 2, '★ stateVersion 必须是 2（task-11：状态里多了 pending 字段）');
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

test('★ init 返回**初始状态**：还没有任何事件 ⇒ payload 为 null、待答清单为空', () => {
    const state = definition.init({ sessionId: 's1' }, 0);
    assert.deepEqual(state, { payload: null, pending: [] }, '★ 初始状态就是 {payload:null, pending:[]}');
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

// ── T18 / O8 追加：把「哪些字段进指纹」「无关事件不新建 state」这两条口径钉死 ──
//   （后续要给投影加「待答问题」字段 —— 加之前先把边界测出来，别加完才发现事件开始爆。）

test('★ T18 指纹：**只改 debts**（加一条 / 改 id / 改 severity / 改 ageText / 改条数 / 清空）⇒ 指纹**一个字节都不变**', () => {
    const base = samplePayload();
    const baseFingerprint = goalContractStateFingerprint(base);
    const variants = [
        ['加一条债', { ...base, debts: [{ id: 'd1', severity: 'high', ageText: '3 天前' }] }],
        ['改债的 id', { ...base, debts: [{ id: 'd-999', severity: 'high', ageText: '3 天前' }] }],
        ['改 severity', { ...base, debts: [{ id: 'd1', severity: 'low', ageText: '3 天前' }] }],
        ['改 ageText（随当前时刻变）', { ...base, debts: [{ id: 'd1', severity: 'high', ageText: '刚刚' }] }],
        ['债条数变了', { ...base, debts: [{ id: 'd1', severity: 'high', ageText: '3 天前' }, { id: 'd2', severity: 'low', ageText: '1 天前' }] }],
        ['债清空', { ...base, debts: [] }],
    ];
    for (const [label, payload] of variants) {
        assert.strictEqual(
            goalContractStateFingerprint(payload),
            baseFingerprint,
            `★ ${label}：debts 带按当前时刻算的派生值 ⇒ 不许进指纹（否则每次读都不一样 ⇒ 事件风暴）`,
        );
    }
});

test('★ T18 指纹：**只改 revision** ⇒ 指纹变；**只改 contract** ⇒ 指纹变（这两个是稳定字段）', () => {
    const base = samplePayload();
    const baseFingerprint = goalContractStateFingerprint(base);
    assert.notStrictEqual(
        goalContractStateFingerprint({ ...base, revision: 8 }),
        baseFingerprint,
        '★ revision 是稳定字段 ⇒ 改了必须变（否则契约推进了界面却不刷新）',
    );
    assert.notStrictEqual(
        goalContractStateFingerprint({ ...base, contract: { objective: '换一个目标', acceptance: [] } }),
        baseFingerprint,
        '★ contract 是稳定字段 ⇒ 改了必须变（契约换了界面必须跟着换）',
    );
    assert.notStrictEqual(
        goalContractStateFingerprint({ ...base, contract: { ...base.contract, acceptance: [{ title: '加一条验收' }] } }),
        baseFingerprint,
        '★ contract **内部**改动（加一条验收）也要变',
    );
});

test('★ T18 apply：state **已经带 payload** 时遇到无关事件，仍返回**同一个引用**（不是新对象）', () => {
    const payload = samplePayload();
    const state = definition.apply(definition.init({ sessionId: 's1' }, 0), {
        type: GOAL_CONTRACT_STATE_EVENT_TYPE,
        data: payload,
    });
    assert.notStrictEqual(state.payload, null, '★ 对照组：这个 state 已经带上 payload（不是那个空的初始 state）');
    for (const event of [
        { type: 'tool-call' },
        { type: 'assistant/message' },
        { type: 'turn-end' },
        { type: 'goal-contract/other' },
        { type: 'goal-contract/state ' },
    ]) {
        const next = definition.apply(state, event);
        // ★★★ strictEqual（**引用**相等）：把实现改成 `return { ...state }` 这条会红。
        assert.strictEqual(next, state, `★ 无关事件 ${JSON.stringify(event)} 必须返回**同一个引用**`);
        assert.strictEqual(next.payload, payload, '★ payload 也不许被重造一份');
    }
});

test('★ T18 投影定义：stateVersion = 2；init 产出的对象**只有 payload 与 pending 两个键**，payload 为 null', () => {
    assert.strictEqual(definition.stateVersion, 2, '★ stateVersion 必须是 2（task-11：状态里多了 pending 字段）');
    assert.strictEqual(definition.stateVersion, GOAL_CONTRACT_STATE_VERSION, '★ 与导出的常量一致');
    const state = definition.init({ sessionId: 's1' }, 0);
    assert.deepEqual(Object.keys(state), ['payload', 'pending'], '★ init 只产出 payload 与 pending 两个字段（以后要加字段，先改这里）');
    assert.strictEqual(state.payload, null, '★ 还没有任何事件 ⇒ payload 为 null');
    assert.deepEqual(state.pending, [], '★ 还没有任何提问 ⇒ 待答清单为空数组');
    assert.deepEqual(
        definition.init({ sessionId: '另一个会话' }, 99),
        { payload: null, pending: [] },
        '★ init 不看入参（换 header / 换继承事件数，初始状态都一样）',
    );
});

test('★ T18 指纹：**非对象**入参（null / undefined / 字符串 / 数字 / 布尔）⇒ 返回空串（不炸）', () => {
    for (const value of [null, undefined, 'x', 42, true]) {
        assert.strictEqual(goalContractStateFingerprint(value), '', `★ ${String(value)} ⇒ 空串（不许抛）`);
    }
});
