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
 *     投影 key       = `goalContract`
 *     stateVersion   = 3（task-1：状态里多了 refreshSeq 与 goalCallIds 两个字段）
 *
 * ★★ 2026-12-06（用户拍板）：**本插件不再往会话日志写任何自定义事件**。
 *   宿主读会话日志的硬规则是「事件类型不在宿主已知清单里、且没有 `ignorable:true`
 *   ⇒ 整份日志拒绝解释（会话下次打不开）」；而普通 `session.append(type, data)`
 *   **写不出** `ignorable`（宿主只给 `appendPluginRecord` 那一路打标记，
 *   且宿主文档明写「仓库外插件不许调它」）⇒ 写一条就把会话写坏。
 *   ⇒ 发布器**不写事件**（返回 `{appended:false, reason:'session-event-write-disabled'}`）。
 *   ⇒ 面板刷新改由投影里的**刷新信号** `refreshSeq` 触发（宿主已知事件一命中就 +1）。
 *
 * ★ 历史事件**仍然能折叠**（老日志兼容）：`goal-contract/state`、
 *   `goal-contract/pending-settle` 这两条自定义类型事件在旧会话日志里还在，
 *   投影必须认它们（否则老会话的待答清单会空掉）。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
    GOAL_ASK_TOOL_NAME,
    GOAL_CONTRACT_PROJECTION_KEY,
    GOAL_CONTRACT_STATE_EVENT_TYPE,
    GOAL_CONTRACT_STATE_VERSION,
    GOAL_PENDING_SETTLE_EVENT_TYPE,
    PUBLISH_ERROR_LOG_NAME,
    createGoalContractProjectionDefinition,
    createGoalContractStatePayloadReader,
    createGoalContractStatePublisher,
    goalContractStateFingerprint,
    writePublishDiagnostic,
} from '../src/projection.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/projection.test.mjs' });

/**
 * 等诊断行落盘（异步写的**唯一等待点**）。
 *
 * ★★ t76：发布失败诊断走 `appendBoundedLine`（**异步** + 单文件 10MB × 保留 3 份轮转）——
 *   「这一行被接受」**不等于**「已经落盘」。凡是「写完马上读同一个文件」的地方，
 *   读之前必须先 await 这一句，否则读到的是 0 行。
 *   ★ 为什么先 `await import(...)`：写入口模块是**动态** import 的
 *   （静态 import 会成环 ⇒ 模块加载当场炸），第一次写的时候它可能**还在加载** ——
 *   先等它加载完，再 flush，才真的等到了那一行。
 *
 * @returns {Promise<void>}
 */
async function flushDiagnosticWrites() {
    const { flushBoundedAppends } = await import('../src/' + 'state-route.js');
    await flushBoundedAppends();
    // ★ 再冲一次：写是在 import 之后的微任务里登记的，第一冲可能还没赶上。
    await flushBoundedAppends();
}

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

/**
 * 造一个假会话：**照着宿主 `dsh-session` 的真实契约**做（2026-12-05，task-85）。
 *
 * ★ 宿主 `Session.append(type, data, ...opts)` 的真实行为（对着
 *   `@deepseek-ai/dsh-session` 的实现核过）：
 *   · type 是字符串 ⇒ 写一条并**返回那条事件**（`{type, seq, time, data}`）；
 *   · type 不是字符串 ⇒ 被当成「批量追加的入参数组」，`inputs.length` 是 undefined
 *     ⇒ `Array.from({ length: undefined })` 得到**空数组**
 *     ⇒ **一条都不写、也不抛错**，返回的是空数组。
 *   · `session.seq` = 日志长度（写一条就 +1）。
 *   ⇒ 假会话必须照这个来，否则测的就不是宿主真实行为。
 *
 * @param {{land?: boolean, advanceSeq?: boolean}} options
 *   `land: false` ⇒ 模拟「形状不对 ⇒ 空写」（返回空数组、什么都不写）。
 *   `advanceSeq: false` ⇒ 模拟「返回了事件但会话序号没前进」。
 * @returns {{appended: object[], calls: any[][], session: any}}
 */
function fakeSession({ land = true, advanceSeq = true } = {}) {
    const appended = [];
    const calls = [];
    let seq = 0;
    const session = {
        get seq() {
            return seq;
        },
        append: (...args) => {
            calls.push(args);
            const [type, data] = args;
            if (!land) {
                // ★ 宿主「形状不对」时的行为：一条都不写、不报错、返回空数组。
                return [];
            }
            appended.push({ type, data });
            const event = { type, seq, time: 1000 + seq, data };
            if (advanceSeq) seq += 1;
            return event;
        },
    };
    return { appended, calls, session };
}

// ── 契约（key / stateVersion / 事件 type） ──────────────────────────────────

test('★ 投影契约：key = goalContract、stateVersion = 4、历史事件 type 仍认', () => {
    assert.strictEqual(definition.key, 'goalContract', '★ 投影 key 必须是 goalContract');
    assert.strictEqual(definition.key, GOAL_CONTRACT_PROJECTION_KEY, '★ key 与导出的常量一致');
    assert.strictEqual(definition.stateVersion, 4, '★ stateVersion 必须是 4（T1：状态里多了 sessionId 与 visibleAt）');
    assert.strictEqual(definition.stateVersion, GOAL_CONTRACT_STATE_VERSION, '★ stateVersion 与导出的常量一致');
    assert.strictEqual(GOAL_CONTRACT_STATE_EVENT_TYPE, 'goal-contract/state', '★ 历史事件 type 钉死（老日志还要能折叠）');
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

test('★ init 返回**初始状态**：还没有任何事件 ⇒ payload 为 null、待答清单为空、刷新信号为 0', () => {
    const state = definition.init({ sessionId: 's1' }, 0);
    assert.deepEqual(
        state,
        {
            payload: null,
            pending: [],
            refreshSeq: 0,
            goalCallIds: [],
            // ★ T1：会话 id（可见水位按会话问账本）+ 已刷到的可见水位（还没刷过 ⇒ 0）。
            sessionId: 's1',
            visibleAt: 0,
        },
        '★ 初始状态 = {payload:null, pending:[], refreshSeq:0, goalCallIds:[], sessionId, visibleAt:0}',
    );
    assert.strictEqual(state.payload, null);
    assert.strictEqual(state.refreshSeq, 0, '★ 还没有任何事件 ⇒ 刷新信号是 0');
    assert.deepEqual(state.goalCallIds, [], '★ 还没有任何 goal 工具调用 ⇒ 配对表是空的');
    assert.strictEqual(state.sessionId, 's1', '★ init 要记住这个会话是谁');
    assert.strictEqual(state.visibleAt, 0, '★ 还没刷过任何可见数据 ⇒ 水位是 0');
});

test('★ wire.view **恒为对象**（不再是 payload 同一引用）且带上 refreshSeq', () => {
    const data = samplePayload();
    const state = definition.apply(definition.init({}, 0), {
        type: GOAL_CONTRACT_STATE_EVENT_TYPE,
        data,
    });
    const view = definition.wire.view(state);
    // ★ 视图**恒为对象**（task-1：视图多挂一个 refreshSeq 当面板的刷新信号）。
    assert.ok(view !== null && typeof view === 'object' && !Array.isArray(view), '★ 视图必须是对象');
    assert.notStrictEqual(view, data, '★ 视图不再与 payload 共用同一引用（要挂 refreshSeq）');
    assert.strictEqual(view.revision, data.revision, '★ payload 的字段原样带过去（顶层字段一个字不改）');
    assert.strictEqual(view.contract, data.contract, '★ contract 原样');
    assert.deepEqual(view.entries, data.entries, '★ entries 原样');
    assert.strictEqual(view.refreshSeq, 0, '★ 视图带 refreshSeq（还没刷新过 ⇒ 0）');

    // ★ 初始状态（没有任何事件）下的视图也必须是对象（不是 null）。
    const empty = definition.wire.view(definition.init({}, 0));
    assert.ok(empty !== null && typeof empty === 'object', '★ 初始状态下视图也必须是对象');
    assert.strictEqual(empty.refreshSeq, 0, '★ 初始视图的 refreshSeq 是 0');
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

// ── publisher：**不再往会话日志写任何自定义事件**（2026-12-06 新口径） ─────────
//
// ★★★ 为什么口径整个翻过来了（背景已核实，这里不重新论证）：
//   宿主读会话日志的硬规则是「事件类型不在宿主已知清单里、且没有 `ignorable:true`
//   ⇒ **整份日志拒绝解释**（会话下次打不开）」；普通 `session.append(type, data)`
//   **写不出** `ignorable`（宿主只给 `appendPluginRecord` 那一路打标记，
//   且宿主文档明写「仓库外插件不许调它」）⇒ 写一条就把这个会话写坏。
//   ⇒ 发布器**一个字都不许往会话里写**（连 `goal-contract/state` 也不行）。
//   ⇒ 面板刷新改由投影里的**刷新信号** `refreshSeq` 触发（宿主已知事件一命中就 +1）。
//
// ★ 这组用例钉死的**行为**（不是实现细节）：
//   ① `publish()` 永远返回 `{appended:false, reason:'session-event-write-disabled'}`；
//   ② `session.append` **一次都不许被调**（调用次数必须是 0）；
//   ③ `readPayload` **一次都不许被调**（压根不读状态 ⇒ 更不可能写出去）；
//   ④ 拿不到会话 id 时仍然是 `no-session-id`（这一条在早退**之前**判）。

test('★★★ publisher：**不再写会话事件**（返回 session-event-write-disabled，且一次 append 都没有）', async () => {
    const { appended, calls, session } = fakeSession();
    let payloadReads = 0;
    const publisher = createGoalContractStatePublisher({
        readPayload: async () => {
            payloadReads += 1;
            return samplePayload();
        },
        resolveSession: () => session,
        logger: { warn() {}, debug() {}, info() {} },
    });

    const result = await publisher.publish('s1');
    assert.strictEqual(result.appended, false, '★★ 绝不许再写会话事件');
    assert.strictEqual(result.reason, 'session-event-write-disabled', '★ 原因码是 session-event-write-disabled');
    assert.strictEqual(calls.length, 0, '★★ session.append 一次都不许被调（写一条就把会话写坏）');
    assert.strictEqual(appended.length, 0, '★★ 一条事件都不许写出去');
    assert.strictEqual(payloadReads, 0, '★ 连状态都不读（读了也送不出去）');
});

test('★★★ publisher：**反复发布也永远不写**（不许「偶尔写一条」）', async () => {
    const { appended, calls, session } = fakeSession();
    const publisher = createGoalContractStatePublisher({
        readPayload: async () => samplePayload(),
        resolveSession: () => session,
        logger: { warn() {}, debug() {}, info() {} },
    });

    for (let i = 0; i < 5; i += 1) {
        const result = await publisher.publish('s1');
        assert.strictEqual(result.appended, false, `★ 第 ${i + 1} 次发布也不许写`);
        assert.strictEqual(result.reason, 'session-event-write-disabled', `★ 第 ${i + 1} 次原因码一致`);
    }
    assert.strictEqual(calls.length, 0, '★★ 5 次发布 ⇒ append 一次都没被调');
    assert.strictEqual(appended.length, 0, '★★ 一条都没写');
});

test('★ publisher：拿不到会话 id 时**仍然是 no-session-id**（这一条在早退之前判）', async () => {
    const { appended, calls, session } = fakeSession();
    const publisher = createGoalContractStatePublisher({
        readPayload: async () => samplePayload(),
        resolveSession: () => session,
        logger: { warn() {}, debug() {}, info() {} },
    });

    const noId = await publisher.publish('');
    assert.strictEqual(noId.appended, false, '★ 没有会话 id ⇒ 不写');
    assert.strictEqual(noId.reason, 'no-session-id', '★ 原因码是 no-session-id（不是 session-event-write-disabled）');
    assert.strictEqual(calls.length, 0, '★ append 一次都没被调');

    const blankId = await publisher.publish('   ');
    assert.strictEqual(blankId.reason, 'no-session-id', '★ 空白 id 也算没有会话 id');
});

test('★ publisher：拿不到会话对象时**也不写**（不猜会话；早退在取会话之前）', async () => {
    const { appended, calls } = fakeSession();
    let resolved = 0;
    const publisher = createGoalContractStatePublisher({
        readPayload: async () => samplePayload(),
        resolveSession: () => {
            resolved += 1;
            return null;
        },
        logger: { warn() {}, debug() {}, info() {} },
    });

    const missing = await publisher.publish('s1');
    assert.strictEqual(missing.appended, false, '★ 拿不到会话对象 ⇒ 不写');
    assert.strictEqual(missing.reason, 'session-event-write-disabled', '★ 原因码是 session-event-write-disabled');
    assert.strictEqual(calls.length, 0, '★ append 一次都没被调');
    assert.strictEqual(appended.length, 0, '★ 一条都没写');
});

test('★ publisher：forget 之后**仍然不写**（早退之后没有指纹可清，也不许写）', async () => {
    const { appended, calls, session } = fakeSession();
    const publisher = createGoalContractStatePublisher({
        readPayload: async () => samplePayload(),
        resolveSession: () => session,
        logger: { warn() {}, debug() {}, info() {} },
    });

    await publisher.publish('s1');
    publisher.forget('s1');
    const after = await publisher.publish('s1');
    assert.strictEqual(after.appended, false, '★ forget 之后也不许写');
    assert.strictEqual(after.reason, 'session-event-write-disabled', '★ 原因码一致');
    assert.strictEqual(calls.length, 0, '★★ append 一次都没被调');
    assert.strictEqual(appended.length, 0, '★★ 一条都没写');
});

test('★ publisher：**任何会话 id 都不写**（不许「猜会话」——自造一个也不行）', async () => {
    const { calls, session } = fakeSession();
    const publisher = createGoalContractStatePublisher({
        readPayload: async () => samplePayload(),
        resolveSession: () => session,
        logger: { warn() {}, debug() {}, info() {} },
    });

    for (const id of ['s1', 's2', '会话-中文-id', 'x'.repeat(200)]) {
        const result = await publisher.publish(id);
        assert.strictEqual(result.appended, false, `★ 会话 ${id} 也不许写`);
        assert.strictEqual(result.reason, 'session-event-write-disabled', `★ 会话 ${id} 的原因码一致`);
    }
    assert.strictEqual(calls.length, 0, '★★ 4 个会话 ⇒ append 一次都没被调');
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

test('★ T18 投影定义：stateVersion = 4；init 产出 payload/pending/refreshSeq/goalCallIds/sessionId/visibleAt 六个键', () => {
    assert.strictEqual(definition.stateVersion, 4, '★ stateVersion 必须是 4（T1：状态里多了 sessionId 与 visibleAt）');
    assert.strictEqual(definition.stateVersion, GOAL_CONTRACT_STATE_VERSION, '★ 与导出的常量一致');
    const state = definition.init({ sessionId: 's1' }, 0);
    assert.deepEqual(
        Object.keys(state),
        ['payload', 'pending', 'refreshSeq', 'goalCallIds', 'sessionId', 'visibleAt'],
        '★ init 只产出这六个字段（以后要加字段，先改这里）',
    );
    assert.strictEqual(state.payload, null, '★ 还没有任何事件 ⇒ payload 为 null');
    assert.deepEqual(state.pending, [], '★ 还没有任何提问 ⇒ 待答清单为空数组');
    assert.strictEqual(state.refreshSeq, 0, '★ 还没有任何事件 ⇒ 刷新信号是 0');
    assert.deepEqual(state.goalCallIds, [], '★ 还没有任何 goal 工具调用 ⇒ 配对表是空的');
    assert.strictEqual(state.sessionId, 's1', '★ init 要记住这个会话是谁（可见水位按会话问账本）');
    assert.strictEqual(state.visibleAt, 0, '★ 还没刷过任何可见数据 ⇒ 水位是 0');
    assert.deepEqual(
        definition.init({ sessionId: '另一个会话' }, 99),
        {
            payload: null,
            pending: [],
            refreshSeq: 0,
            goalCallIds: [],
            sessionId: '另一个会话',
            visibleAt: 0,
        },
        '★ init 只看 header 里的会话 id（换继承事件数，初始状态都一样）',
    );
});

test('★ T18 指纹：**非对象**入参（null / undefined / 字符串 / 数字 / 布尔）⇒ 返回空串（不炸）', () => {
    for (const value of [null, undefined, 'x', 42, true]) {
        assert.strictEqual(goalContractStateFingerprint(value), '', `★ ${String(value)} ⇒ 空串（不许抛）`);
    }
});

// ── ★★ 刷新信号 refreshSeq（task-1 新增）：宿主已知事件 ⇒ 面板重新取数 ──────
//
// ★ 为什么要有它：面板原来靠插件自己写的 `goal-contract/state` 会话事件拿到
//   `{revision, contract, entries}`；那条事件**已经停写**（自定义事件类型不在
//   宿主已知清单里 ⇒ 整份会话日志拒绝解释 ⇒ 会话打不开）。
//   ⇒ 改成靠**宿主已知事件**发信号：这些事件一命中，`refreshSeq` 就 +1；
//     面板看见数字变了 ⇒ 走**现有那条**状态路由重新取一次数（不轮询）。
//
// ★ 口径（钉死，不许改）：
//   ① 只有这 6 个**写账本**工具的 tool/result 才 +1：
//      goal_lifecycle / goal_contract / goal_item / goal_todo / goal_ask / goal_claim；
//   ② `goal_query`（只读查询）**不** +1；
//   ③ `goal/change`（宿主原生目标变更）**+1**；
//   ④ `turn/end`（每轮结束兜底）**+1**；
//   ⑤ 用户答复提问（`user/message` + 本插件的来源标记）**+1**；
//   ⑥ PTC 子调用（`tool/ptc-dispatch` / `tool/ptc-dispatch-start`）**+1**；
//   ⑦ 其余事件 ⇒ **同一个 state 引用**（官方硬要求：零下游开销）。

/** 4 个「改了目标状态」的写账本工具（名字钉死，少一个都不行）。 */
const WRITE_LEDGER_TOOLS = [
    'goal_lifecycle',
    'goal_milestone',
    'goal_note',
    'goal_ask',
];

/** 造一条「goal 工具被调用」的事件（`tool/call`）。 */
function toolCallEvent(name, callId) {
    return { type: 'tool/call', data: { name, callId, arguments: '{}' } };
}

/**
 * 造一条「goal 工具跑完了」的事件（`tool/result`）。
 *
 * ★ 宿主 `tool/result` 的 data 里**没有工具名**（只有 `{turn, step, message, error?, meta?}`），
 *   工具名只在**配对的那条** `tool/call` 上 ⇒ 投影靠 callId 配对
 *   （宿主自己就是这么配的：`message.source.callId` 必须等于 `message.toolCallId`）。
 */
function toolResultEvent(callId) {
    return {
        type: 'tool/result',
        data: {
            turn: 1,
            step: 1,
            message: {
                role: 'tool',
                source: { kind: 'tool', callId },
                content: [],
            },
        },
    };
}

/** 造一条「发起提问」的会话事件（工具名 = 本插件自己的 `goal_ask`）。 */
function askEvent(callId, questions) {
    return {
        type: 'tool/call',
        data: {
            name: GOAL_ASK_TOOL_NAME,
            callId,
            arguments: JSON.stringify({ questions }),
        },
    };
}

/** 从初始状态折叠一批事件。 */
function fold(events) {
    let state = definition.init({ sessionId: 's1' }, 0);
    for (const event of events) state = definition.apply(state, event);
    return state;
}

test('★ refreshSeq：4 个**写账本**工具的 tool/result ⇒ 刷新信号 +1', () => {
    for (const name of WRITE_LEDGER_TOOLS) {
        const called = definition.apply(definition.init({}, 0), toolCallEvent(name, 'c-' + name));
        const after = definition.apply(called, toolResultEvent('c-' + name));
        assert.strictEqual(
            after.refreshSeq,
            called.refreshSeq + 1,
            `★ ${name} 的 tool/result 必须让刷新信号 +1（它改了目标状态）`,
        );
        assert.notStrictEqual(after, called, `★ ${name} 的 tool/result 必须返回新状态`);
    }
});

test('★ refreshSeq：`goal_query`（只读）⇒ **不** +1（连 state 引用都不许变）', () => {
    const called = definition.apply(definition.init({}, 0), toolCallEvent('goal_query', 'c-query'));
    assert.strictEqual(called.refreshSeq, 0, '★ 只读查询不刷新');
    const after = definition.apply(called, toolResultEvent('c-query'));
    assert.strictEqual(after.refreshSeq, 0, '★★ 不在清单里的工具不许触发刷新');
    assert.strictEqual(after, called, '★★ 连 state 引用都不许变（零下游开销）');
});

test('★ refreshSeq：`goal/change`（宿主原生目标变更）⇒ +1', () => {
    const before = definition.init({}, 0);
    const after = definition.apply(before, { type: 'goal/change', data: { objective: '换目标' } });
    assert.strictEqual(after.refreshSeq, 1, '★ 宿主目标变了 ⇒ 该刷新');
    assert.notStrictEqual(after, before, '★ 必须返回新状态');
});

test('★ refreshSeq：`turn/end`（每轮结束兜底）⇒ **面板可见数据真的变了才 +1**（T1）', () => {
    // ① 可见数据**没变** ⇒ 不刷新（连引用都不许变）。
    //   ★★ t12（W1/W2）：水位**读得到**且与 `state.visibleAt` 相等才算「没变」；
    //     读不到（无 sessionId / reader 抛错 / 返回 0）现在是**多刷一次**（见
    //     test/projection-visible-watermark.test.mjs 的 W1/W2 用例）。
    const quiet = createGoalContractProjectionDefinition({ lastVisibleAtOf: () => 6000 });
    const before = { ...quiet.init({ sessionId: 's1' }, 0), visibleAt: 6000 };
    const unchanged = quiet.apply(before, { type: 'turn/end', data: { turn: 3 } });
    assert.strictEqual(unchanged, before, '★★ 可见数据没变 ⇒ 必须返回同一个引用（零下游开销）');
    assert.strictEqual(unchanged.refreshSeq, 0, '★ 可见数据没变 ⇒ 不许刷新');
    assert.strictEqual(unchanged.visibleAt, 6000, '★ 水位不许动');

    // ② 可见数据**变了** ⇒ 刷新 +1，且水位推到新的可见时刻。
    const changed = createGoalContractProjectionDefinition({ lastVisibleAtOf: () => 4321 });
    const before2 = changed.init({ sessionId: 's1' }, 0);
    const after = changed.apply(before2, { type: 'turn/end', data: { turn: 3 } });
    assert.strictEqual(after.refreshSeq, 1, '★ 可见数据变了 ⇒ 该刷新');
    assert.notStrictEqual(after, before2, '★ 必须返回新状态');
    assert.strictEqual(after.visibleAt, 4321, '★ 水位要推到新的可见时刻');
});

test('★ refreshSeq：用户答复提问 ⇒ +1', () => {
    const before = fold([
        askEvent('call-1', [{ id: 'q1', question: '做哪一件？' }]),
    ]);
    const after = definition.apply(before, {
        type: 'user/message',
        data: {
            source: { kind: 'goal-question-reply', callId: 'call-1', outcome: 'answered' },
            content: [{ type: 'text', text: '先做 A' }],
        },
    });
    assert.strictEqual(after.refreshSeq, before.refreshSeq + 1, '★ 用户答复了 ⇒ 该刷新');
    assert.strictEqual(after.pending[0].status, 'answered', '★ 顺便那条也变已答');
});

test('★ refreshSeq：PTC 子调用（dispatch-start / dispatch）⇒ +1', () => {
    const before = definition.init({}, 0);
    const start = definition.apply(before, {
        type: 'tool/ptc-dispatch-start',
        data: { name: 'goal_milestone', subCallId: 'sub-1', arguments: '{}' },
    });
    assert.strictEqual(start.refreshSeq, before.refreshSeq + 1, '★ PTC 子调用发起 ⇒ 该刷新');

    const dispatch = definition.apply(start, {
        type: 'tool/ptc-dispatch',
        data: { name: 'goal_milestone', subCallId: 'sub-1', content: [] },
    });
    assert.strictEqual(dispatch.refreshSeq, start.refreshSeq + 1, '★ PTC 子调用返回 ⇒ 该刷新');
});

test('★ refreshSeq：**无关事件** ⇒ 同一个 state 引用（刷新信号也不许动）', () => {
    const state = fold([askEvent('call-1', [{ id: 'q1', question: '做哪一件？' }])]);
    for (const event of [
        { type: 'assistant/message' },
        { type: 'step/start' },
        { type: 'turn-end' },
        { type: 'something-else' },
        { type: 'tool/call', data: { name: 'goal_query', callId: 'q-1', arguments: '{}' } },
        { type: 'user/message', data: { source: { kind: 'user-question-reply', callId: 'call-1' }, content: [] } },
    ]) {
        const next = definition.apply(state, event);
        assert.strictEqual(next, state, `★ 无关事件 ${JSON.stringify(event)} 必须返回同一个引用`);
        assert.strictEqual(next.refreshSeq, state.refreshSeq, '★ 刷新信号不许被无关事件推动');
    }
});

test('★★ 历史事件仍能被折叠（老日志兼容）：`goal-contract/state` 更新 payload', () => {
    const data = samplePayload();
    const state = fold([
        askEvent('call-1', [{ id: 'q1', question: '做哪一件？' }]),
        { type: GOAL_CONTRACT_STATE_EVENT_TYPE, data },
    ]);
    assert.strictEqual(state.payload, data, '★★ 老日志里的 goal-contract/state 事件仍要能折叠（payload 要更新）');
    assert.strictEqual(state.pending.length, 1, '★ 不许把待答清单冲掉');
});

test('★★ 历史事件仍能被折叠（老日志兼容）：`goal-contract/pending-settle` 把那条标成已答', () => {
    const state = fold([
        askEvent('call-1', [{ id: 'q1', question: '做哪一件？' }]),
        {
            type: GOAL_PENDING_SETTLE_EVENT_TYPE,
            data: { callId: 'call-1', status: 'answered', answer: '先做 A' },
        },
    ]);
    assert.strictEqual(state.pending.length, 1, '★ 还是一条');
    assert.strictEqual(state.pending[0].status, 'answered', '★★ 老日志里的 pending-settle 事件仍要能折叠');
    assert.strictEqual(state.pending[0].answer, '先做 A', '★ 答案原样');
});

test('★ refreshSeq：视图里的刷新信号**跟着状态变**（面板靠它判断要不要重新取数）', () => {
    const before = definition.wire.view(definition.init({}, 0));
    assert.strictEqual(before.refreshSeq, 0, '★ 初始视图的刷新信号是 0');

    // ★ 用 `goal/change`（宿主原生目标变更 ⇒ 无条件刷新）来推刷新信号。
    //   （`turn/end` 现在按「可见数据有没有变」来刷 —— 见上面那条用例。）
    const after = definition.wire.view(definition.apply(definition.init({}, 0), { type: 'goal/change', data: {} }));
    assert.strictEqual(after.refreshSeq, 1, '★ 视图里的刷新信号必须跟着状态走');
    assert.notStrictEqual(after, before, '★ 刷新信号变了 ⇒ 视图引用必须变（宿主才会把新视图推下去）');
});

// ── task-95：诊断落盘这件事现在归「谁失败谁落盘」（发布器已不写会话事件） ──
//
// ★ 真机证据（2026-12-05）：托管 web 实例里 `ctx.logger.warn` **一行都不落盘** ——
//   supervisor 日志与 apply-error.log 里都是 0 条 ⇒「状态永远推不出去」这件事
//   **静默失败**，没人看得到真因。
// ★ 2026-12-06 之后：发布器**压根不往会话写事件**了 ⇒ 它那几条失败分支
//   （读状态失败 / 取不到会话 / append 抛错 / 没落地）**整条都走不到**。
//   ⇒ 这一组用例改成钉**新口径**：发布器早退 ⇒ 不读状态、不 append、不写诊断文件；
//   而「诊断落盘」这个能力本身由 `writePublishDiagnostic` 继续保证
//   （src/index.js 里还有别的调用点在用）。

/** 造一个临时状态目录（用例完自己删）。 */
function tempStateDir() {
    return mkdtempSync(path.join(tmpdir(), 'dsh-goal-contract-t95-'));
}

test('★★★ task-95：**发布器早退** ⇒ 不读状态、不 append、也不写诊断文件', async () => {
    const dir = tempStateDir();
    try {
        const { calls, session } = fakeSession();
        let payloadReads = 0;
        const publisher = createGoalContractStatePublisher({
            readPayload: async () => {
                payloadReads += 1;
                throw new TypeError("Cannot read properties of null (reading 'read')");
            },
            resolveSession: () => session,
            diagnosticDir: dir,
            logger: { warn() {}, debug() {}, info() {} },
        });

        const result = await publisher.publish('sess-t95');
        assert.strictEqual(result.appended, false, '★ 不许推事件');
        assert.strictEqual(result.reason, 'session-event-write-disabled', '★ 原因码是 session-event-write-disabled');
        assert.strictEqual(payloadReads, 0, '★★ 压根不读状态（读了也送不出去）');
        assert.strictEqual(calls.length, 0, '★★ append 一次都没被调');
        assert.ok(
            !existsSync(path.join(dir, PUBLISH_ERROR_LOG_NAME)),
            '★ 没有失败 ⇒ 不许写诊断文件（没失败就不许刷屏）',
        );
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ task-95：诊断落盘能力**仍然在**（writePublishDiagnostic 把异常原文写进磁盘）', async () => {
    const dir = tempStateDir();
    try {
        const ok = writePublishDiagnostic(dir, {
            stage: 'publish-read',
            error: new TypeError("Cannot read properties of null (reading 'read')"),
            detail: '[dsh-goal-contract] 读状态失败 sessionId=sess-t95',
        });
        assert.strictEqual(ok, true, '★ 写成功要回报 true');

        // ★★ t76：诊断是**异步**写的 ⇒ 读之前必须先等它落盘（否则读到的是 0 行）。
        await flushDiagnosticWrites();
        const file = path.join(dir, PUBLISH_ERROR_LOG_NAME);
        assert.ok(existsSync(file), '★★ 诊断文件必须落盘（不然真机上就是静默失败）');
        const text = readFileSync(file, 'utf8');
        assert.match(text, /stage=publish-read/, '★ 日志里要标出这是哪一步炸的');
        assert.match(text, /TypeError/, '★★ 异常原文里的**错误名**必须能读到');
        assert.match(
            text,
            /Cannot read properties of null \(reading 'read'\)/,
            '★★ 异常原文里的 **message** 必须能读到（这才叫「带原文」）',
        );
        assert.match(text, /\bat\b/, '★ **堆栈**也要落盘（只有 message 时定位不到是哪一行）');
        assert.match(text, /sess-t95/, '★ 要记下是哪个会话出的问题');
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ task-95：诊断落盘**自己失败时也不抛**（写不进去就返回 false）', () => {
    // ★ 状态目录给成一个**不存在的路径的父级是文件** ⇒ 写不进去。
    const dir = tempStateDir();
    try {
        const blocker = path.join(dir, 'blocker');
        writeFileSync(blocker, 'not a directory', 'utf8');
        const ok = writePublishDiagnostic(path.join(blocker, 'nested'), {
            stage: 'publish-read',
            error: new Error('炸了'),
        });
        assert.strictEqual(ok, false, '★ 写不进去就返回 false');
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ task-95：账本没建好时，读状态给出**说人话的**错误（不是裸 TypeError）', async () => {
    const reader = createGoalContractStatePayloadReader({ ledger: null, stateDir: '' });
    await assert.rejects(
        async () => await reader('sess-t95'),
        (error) => {
            assert.ok(error instanceof Error, '★ 必须是一个 Error');
            assert.match(error.message, /账本/, '★ 错误原文要说清是「账本」没建好');
            assert.match(
                error.message,
                /read/,
                '★ 要点出是哪个方法不可用（不然还是看不出「账本没回填」）',
            );
            return true;
        },
        '★ 账本为 null 时必须抛出一条**可诊断**的错误',
    );
});

test('★★ t5：reader 的 taskReadinessOf 可空 —— 未注入/抛错不带字段、返回 null 归一为 unavailable（载荷其余照常）', async () => {
    const { createLedger, memoryLedgerPort } = await import('../src/ledger.js');
    const ledger = createLedger(memoryLedgerPort());
    // ① 未注入：旧载荷（不含 taskReadiness），其余照常。
    const plain = createGoalContractStatePayloadReader({ ledger, stateDir: '' });
    const oldPayload = await plain('sess-t5');
    assert.strictEqual(oldPayload.ok, true);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(oldPayload, 'taskReadiness'), false, '未注入 ⇒ 不带字段');
    // ② 回调抛错：省略字段、不抛穿、其余照常。
    const failing = createGoalContractStatePayloadReader({
        ledger,
        stateDir: '',
        logger: { warn() {}, info() {}, debug() {} },
        taskReadinessOf: async () => { throw new Error('readiness exploded'); },
    });
    const failedPayload = await failing('sess-t5');
    assert.strictEqual(failedPayload.ok, true, '回调抛错不许把读状态打挂');
    assert.strictEqual(failedPayload.sessionId, 'sess-t5');
    assert.strictEqual(Object.prototype.hasOwnProperty.call(failedPayload, 'taskReadiness'), false, '抛错 ⇒ 省略字段');
    // ③ 返回 null：字段存在，归一成 unavailable 空对象。
    const nullReader = createGoalContractStatePayloadReader({ ledger, stateDir: '', taskReadinessOf: async () => null });
    const nullPayload = await nullReader('sess-t5');
    assert.strictEqual(Object.prototype.hasOwnProperty.call(nullPayload, 'taskReadiness'), true, '返回 null ⇒ 字段存在');
    assert.strictEqual(nullPayload.taskReadiness.status, 'unavailable');
    assert.strictEqual(nullPayload.taskReadiness.degraded, true);
    assert.deepEqual(nullPayload.taskReadiness.items, []);
});
