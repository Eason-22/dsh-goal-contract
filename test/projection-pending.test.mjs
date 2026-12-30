/**
 * goalContract 投影的「待答问题（pending）」派生（`src/projection.js`）。
 *
 * ★ 这份文件测的是**从会话事件直接派生**的那条链（不新增任何存储）：
 *     ① 发起提问（`tool/call`，工具名 = 本插件自己的 `goal_ask`）
 *        ⇒ 状态里多一条 `{callId, questions, status:'pending'}`；
 *     ② 用户答复（`user/message`，`source.kind` = 本插件自己的 `goal-question-reply`）
 *        ⇒ 那条变 `status:'answered'` 并存下答案；
 *     ③ 其余一切事件 ⇒ **原样返回同一个 state 引用**（官方硬要求：零下游开销）。
 *
 * ★ 为什么工具名/来源标记是「本插件自己的」那一份：
 *     官方 `ask_user_question` / `user-question-reply` 走的是官方提问服务，
 *     **不是**本插件的待答问题 ⇒ 投影**只认自己那一份**，绝不碰官方那张卡。
 *     （服务端注册 `goal_ask` 的地方：src/index.js；客户端同名的卡片：src/client.js。）
 *
 * ★ 最要紧的两条断言仍然是 **strictEqual（引用相等）**：
 *     `deepEqual` 只会比内容 —— 把实现改成 `return { ...state }` 它照样绿，
 *     而那正是官方硬要求要禁止的行为。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
    GOAL_ASK_TOOL_NAME,
    GOAL_CONTRACT_STATE_EVENT_TYPE,
    GOAL_CONTRACT_STATE_VERSION,
    GOAL_QUESTION_REPLY_KIND,
    createGoalContractProjectionDefinition,
    goalContractStateFingerprint,
    pendingEntriesFromSessionEvents,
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

/** 造一条「发起提问」的会话事件（参数是宿主记下来的 **JSON 字符串**）。 */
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

/** 造一条「用户答复」的会话事件。 */
function replyEvent(callId, text) {
    return {
        type: 'user/message',
        data: {
            source: { kind: GOAL_QUESTION_REPLY_KIND, callId, outcome: 'answered' },
            content: [{ type: 'text', text }],
        },
    };
}

/** 造一条「PTC 子调用**发起**」的会话事件（id 用 `subCallId`）。 */
function ptcStartEvent(subCallId, questions) {
    return {
        type: 'tool/ptc-dispatch-start',
        data: {
            name: GOAL_ASK_TOOL_NAME,
            subCallId,
            arguments: JSON.stringify({ questions }),
        },
    };
}

/** 造一条「PTC 子调用**返回**」的会话事件。 */
function ptcDispatchEvent(subCallId, questions) {
    return {
        type: 'tool/ptc-dispatch',
        data: {
            name: GOAL_ASK_TOOL_NAME,
            subCallId,
            content: [{ type: 'text', text: JSON.stringify({ status: 'pending', callId: subCallId }) }],
            ...(questions ? { arguments: JSON.stringify({ questions }) } : {}),
        },
    };
}

/** 把一批事件从初始状态折叠一遍（模拟宿主重放事件日志）。 */
function fold(events) {
    let state = definition.init({ sessionId: 's1' }, 0);
    for (const event of events) state = definition.apply(state, event);
    return state;
}

// ── ① 问一次 ⇒ 1 条待答问题，questions 原样 ─────────────────────────────────

test('★ pending：问一次（tool/call goal_ask）⇒ 1 条待答问题，questions **原样**', () => {
    const questions = [
        { id: 'q1', question: '这一轮先做哪一件？', header: '开工口径' },
        { id: 'q2', question: '要不要先补测试？' },
    ];
    const state = fold([askEvent('call-1', questions)]);
    assert.strictEqual(state.pending.length, 1, '★ 问一次 ⇒ 清单里正好 1 条');
    const [entry] = state.pending;
    assert.strictEqual(entry.callId, 'call-1', '★ 按 callId 记');
    assert.strictEqual(entry.status, 'pending', '★ 新提的问题是 pending');
    assert.deepEqual(entry.questions, questions, '★ questions **原样**（不重塑、不丢字段）');
});

test('★ pending：同一批问题再问一次（同一个 callId）⇒ 还是 1 条（不重复记）', () => {
    const questions = [{ id: 'q1', question: '这一轮先做哪一件？' }];
    const state = fold([askEvent('call-1', questions), askEvent('call-1', questions)]);
    assert.strictEqual(state.pending.length, 1, '★ 同一个 callId 不许记两条');
    assert.strictEqual(state.pending[0].status, 'pending', '★ 仍然是 pending');
});

// ── ② 答一次 ⇒ 变 answered，答案原样 ────────────────────────────────────────

test('★ pending：答一次（user/message goal-question-reply）⇒ 那条变 answered，答案**原样**', () => {
    const questions = [{ id: 'q1', question: '这一轮先做哪一件？' }];
    const state = fold([askEvent('call-1', questions), replyEvent('call-1', '先做 A')]);
    assert.strictEqual(state.pending.length, 1, '★ 答复不新增条目');
    const [entry] = state.pending;
    assert.strictEqual(entry.callId, 'call-1', '★ 还是那一条');
    assert.strictEqual(entry.status, 'answered', '★ 状态变 answered');
    assert.strictEqual(entry.answer, '先做 A', '★ 答案**原样**（不摘要、不翻译）');
    assert.deepEqual(entry.questions, questions, '★ questions 不受答复影响');
});

test('★ pending：答复里**读不出正文** ⇒ answer 为 null，但**仍然算已答**', () => {
    const questions = [{ id: 'q1', question: '这一轮先做哪一件？' }];
    const state = fold([
        askEvent('call-1', questions),
        {
            type: 'user/message',
            data: {
                source: { kind: GOAL_QUESTION_REPLY_KIND, callId: 'call-1', outcome: 'answered' },
                content: [],
            },
        },
    ]);
    assert.strictEqual(state.pending.length, 1, '★ 还是 1 条');
    assert.strictEqual(state.pending[0].status, 'answered', '★ 答复到了就算已答（哪怕正文读不出来）');
    assert.strictEqual(state.pending[0].answer, null, '★ 读不出正文 ⇒ answer 记 null');
});

// ── ③ 无关事件 ⇒ 同一个引用（官方硬要求） ──────────────────────────────────

test('★ pending：**无关事件**一律返回**同一个 state 引用**（===，不是新建对象）', () => {
    const state = fold([askEvent('call-1', [{ id: 'q1', question: '做哪一件？' }])]);
    const irrelevant = [
        { type: 'assistant/message' },
        { type: 'turn-end' },
        { type: 'something-else' },
        // ★ 官方那只提问工具：不认（本插件的待答问题不是它）。
        { type: 'tool/call', data: { name: 'ask_user_question', callId: 'call-x', arguments: '{"questions":[]}' } },
        // ★ 官方那套来源标记：不认。
        {
            type: 'user/message',
            data: { source: { kind: 'user-question-reply', callId: 'call-1' }, content: [{ type: 'text', text: 'A' }] },
        },
        // ★ PTC 子调用但**是别的工具**：不认。
        { type: 'tool/ptc-dispatch-start', data: { name: '别的工具', subCallId: 'x', arguments: '{"questions":[{"id":"q","question":"x"}]}' } },
        { type: 'tool/ptc-dispatch', data: { name: '别的工具', subCallId: 'x', content: [] } },
        // ★ 没有 callId ⇒ 记不下来。
        { type: 'tool/call', data: { name: GOAL_ASK_TOOL_NAME, arguments: '{"questions":[{"id":"q","question":"x"}]}' } },
    ];
    for (const event of irrelevant) {
        const next = definition.apply(state, event);
        // ★★★ strictEqual（**引用**相等）：把实现改成 `return { ...state }` 这条会红。
        assert.strictEqual(next, state, `★ 无关事件 ${JSON.stringify(event)} 必须返回同一个引用`);
    }
    assert.strictEqual(state.pending.length, 1, '★ 上面那一堆事件一条都不许记进清单');
});

test('★ pending：参数解析不出来 ⇒ **待答清单一条都不许记**（但调用 id 会进配对表）', () => {
    // ★ 2026-12-06（task-1）：`tool/call` 里的 goal 工具调用会先把 callId 记进
    //   **配对表**（`tool/result` 本身没有工具名 ⇒ 只能靠 callId 配对），
    //   所以状态引用**会变**；但**待答清单一条都不许多**。
    const state = fold([askEvent('call-1', [{ id: 'q1', question: '做哪一件？' }])]);
    const after = definition.apply(state, {
        type: 'tool/call',
        data: { name: GOAL_ASK_TOOL_NAME, callId: 'call-2', arguments: '这不是 JSON' },
    });
    assert.strictEqual(after.pending.length, 1, '★ 解析不出来 ⇒ 不许多记一条待答问题');
    assert.strictEqual(after.pending[0].callId, 'call-1', '★ 还是原来那一条');
    assert.strictEqual(after.refreshSeq, state.refreshSeq, '★ 解析不出来 ⇒ 不刷新（还没跑完）');
    assert.ok(Array.isArray(after.goalCallIds), '★ 配对表是数组');
    assert.ok(after.goalCallIds.includes('call-2'), '★ 这次调用的 callId 记进配对表（给 tool/result 配对用）');
});

test('★ pending：**工具返回**（tool/result）≠ 用户答复 ⇒ 待答清单**一条都不许动**', () => {
    // ★ 2026-12-06（task-1）：`tool/result` 现在是**刷新信号**（goal 工具跑完了 ⇒ 该刷新），
    //   但它**不是**用户答复 ⇒ 待答清单必须原样保留。
    const state = fold([askEvent('call-1', [{ id: 'q1', question: '做哪一件？' }])]);
    const after = definition.apply(state, {
        type: 'tool/result',
        data: { message: { toolCallId: 'call-1', content: [{ type: 'text', text: '{"status":"pending","callId":"call-1"}' }] } },
    });
    assert.strictEqual(after.pending.length, 1, '★ 还是一条（不许因为工具返回就撤掉）');
    assert.strictEqual(after.pending[0].callId, 'call-1', '★ 还是那一条');
    assert.strictEqual(after.pending[0].status, 'pending', '★★ 仍然算待答（工具返回 ≠ 用户答复）');
    assert.strictEqual(after.refreshSeq, state.refreshSeq + 1, '★ 工具返回 ⇒ 刷新信号 +1（面板要重新取数）');
});

test('★ pending：答复的 callId 对不上任何一条 ⇒ 清单**一条都不许动**（但刷新信号要动）', () => {
    // ★ 用户答复了（哪怕认不出是哪一条）⇒ 面板要重新取数 ⇒ 刷新信号 +1；
    //   但**待答清单不许凭空改**（不许把不相干的一条撤掉）。
    const state = fold([askEvent('call-1', [{ id: 'q1', question: '做哪一件？' }])]);
    const after = definition.apply(state, {
        type: 'user/message',
        data: { source: { kind: GOAL_QUESTION_REPLY_KIND, callId: '别的-call' }, content: [] },
    });
    assert.strictEqual(after.pending.length, 1, '★ 还是一条');
    assert.strictEqual(after.pending[0].callId, 'call-1', '★ 还是那一条（不许被不相干的答复撤掉）');
    assert.strictEqual(after.pending[0].status, 'pending', '★ 仍然算待答');
    assert.strictEqual(after.refreshSeq, state.refreshSeq + 1, '★ 用户答复了 ⇒ 刷新信号 +1');
});

// ── ④ 同一批事件重新 fold ⇒ 同样结果（重启语义） ───────────────────────────

test('★ pending：同一批事件**重新 fold** ⇒ 结果完全一样（重启后重放事件日志）', () => {
    const questions = [{ id: 'q1', question: '这一轮先做哪一件？', header: '开工口径' }];
    const events = [
        askEvent('call-1', questions),
        { type: 'goal-contract/state', data: samplePayload() },
        replyEvent('call-1', '先做 A'),
        askEvent('call-2', [{ id: 'q2', question: '还有别的吗？' }]),
    ];
    const first = fold(events);
    const second = fold(events);
    assert.deepEqual(second.pending, first.pending, '★ 同一批事件 ⇒ 同一份待答清单');
    assert.deepEqual(second, first, '★ 整个状态都一样');
    assert.strictEqual(first.pending.length, 2, '★ 两条：一条已答、一条还挂着');
    assert.strictEqual(first.pending[0].status, 'answered', '★ 第一条已答');
    assert.strictEqual(first.pending[1].status, 'pending', '★ 第二条还挂着');
});

test('★ pending：`goal-contract/state` 事件**保留**已有的 pending（不许被冲掉）', () => {
    const state = fold([
        askEvent('call-1', [{ id: 'q1', question: '做哪一件？' }]),
        { type: GOAL_CONTRACT_STATE_EVENT_TYPE, data: samplePayload() },
    ]);
    assert.strictEqual(state.pending.length, 1, '★ 完整状态事件不许把待答清单冲掉');
    assert.strictEqual(state.pending[0].callId, 'call-1', '★ 那条还在');
    assert.ok(state.payload, '★ payload 也照旧更新了');
});

// ── ⑤ stateVersion ─────────────────────────────────────────────────────────

test('★ pending：stateVersion = 4（状态里多了 pending / refreshSeq / goalCallIds / sessionId / visibleAt ⇒ 检查点要失效重来）', () => {
    assert.strictEqual(definition.stateVersion, 4, '★ stateVersion 必须是 4（T1：多了 sessionId 与 visibleAt）');
    assert.strictEqual(definition.stateVersion, GOAL_CONTRACT_STATE_VERSION, '★ 与导出的常量一致');
    assert.strictEqual(GOAL_CONTRACT_STATE_EVENT_TYPE, 'goal-contract/state', '★ 历史事件 type 不变（老日志还要能折叠）');
});

// ── ⑥ 指纹**不含** pending ────────────────────────────────────────────────

test('★ pending：**指纹不含 pending**（改 pending 不改指纹 ⇒ 不会触发写事件风暴）', () => {
    const payload = samplePayload();
    const base = goalContractStateFingerprint(payload);
    const withPending = goalContractStateFingerprint({
        ...payload,
        pending: [{ callId: 'call-1', questions: [{ id: 'q1', question: '做哪一件？' }], status: 'pending' }],
    });
    assert.strictEqual(
        withPending,
        base,
        '★ pending 是**事件驱动**的，不进指纹（进了就每读一次写一条事件 ⇒ 事件风暴）',
    );
    // ★ 两个只差 pending 的状态 ⇒ 算出来的 payload 指纹也一样。
    const asked = fold([askEvent('call-1', [{ id: 'q1', question: '做哪一件？' }])]);
    const idle = definition.init({ sessionId: 's1' }, 0);
    assert.strictEqual(
        goalContractStateFingerprint(asked.payload),
        goalContractStateFingerprint(idle.payload),
        '★ 只差 pending 的两个状态 ⇒ 指纹一样',
    );
});

// ── ⑦ wire 视图：稳定摘要 + payload 一个字不改 ─────────────────────────────

test('★ pending：wire 视图带**稳定摘要**（pendingCount + callId/status/标题/**完整题目**），payload 字段**一字不改**', () => {
    const payload = samplePayload();
    const questions = [{ id: 'q1', question: '这一轮先做哪一件？', header: '开工口径' }];
    let state = definition.init({ sessionId: 's1' }, 0);
    state = definition.apply(state, { type: GOAL_CONTRACT_STATE_EVENT_TYPE, data: payload });
    state = definition.apply(state, askEvent('call-1', questions));

    const view = definition.wire.view(state);
    assert.strictEqual(view.pendingCount, 1, '★ 视图里有待答条数');
    assert.deepEqual(
        view.pending,
        [{ callId: 'call-1', status: 'pending', title: '这一轮先做哪一件？', questions }],
        '★ 每条有 callId / status / 标题 + **完整题目**（答题界面靠它画题）',
    );
    assert.deepEqual(
        Object.keys(view.pending[0]).sort(),
        ['callId', 'questions', 'status', 'title'],
        '★ 摘要里**不许**有派生时间（每次读都一样 ⇒ 客户端才不会一直重渲染）',
    );
    // ★ payload 原有字段一个不少、一个不变。
    assert.strictEqual(view.sessionId, payload.sessionId, '★ payload 字段原样');
    assert.strictEqual(view.revision, payload.revision, '★ payload 字段原样');
    assert.strictEqual(view.contract, payload.contract, '★ payload 字段原样');
    assert.deepEqual(view.entries, payload.entries, '★ payload 字段原样');
    // ★ 视图引用稳定：同一个状态读两次 ⇒ 同一个对象（宿主按引用判「变没变」）。
    assert.strictEqual(definition.wire.view(state), view, '★ 同一个状态 ⇒ 视图是同一个引用');
});

// ── ⑧ PTC 子调用也算提问（客户端认 PTC，投影也得认） ───────────────────────

test('★ pending：PTC 子调用**发起**（tool/ptc-dispatch-start）⇒ 用 subCallId 记一条待答问题', () => {
    const questions = [{ id: 'q1', question: '经 PTC 问的这一件？', header: 'PTC' }];
    const state = fold([ptcStartEvent('sub-1', questions)]);
    assert.strictEqual(state.pending.length, 1, '★ PTC 提问也算一条待答问题');
    assert.strictEqual(state.pending[0].callId, 'sub-1', '★ id 用 subCallId（客户端那边也是这个 id）');
    assert.strictEqual(state.pending[0].status, 'pending', '★ 新提的问题是 pending');
    assert.deepEqual(state.pending[0].questions, questions, '★ questions 原样');
});

test('★ pending：PTC 子调用**返回**（tool/ptc-dispatch）⇒ 那条**仍然算 pending**（用户还没答复）', () => {
    const questions = [{ id: 'q1', question: '经 PTC 问的这一件？' }];
    let state = fold([ptcStartEvent('sub-1', questions)]);
    const before = state;
    const after = definition.apply(state, ptcDispatchEvent('sub-1', questions));
    // ★ 2026-12-06（task-1）：PTC 子调用**是宿主已知事件** ⇒ 它是**刷新信号**
    //   （面板要重新取数），所以状态引用**会变**；
    //   但**待答清单一条都不许变**（用户还没答复 ⇒ 那条仍然挂着）。
    assert.notStrictEqual(after, before, '★ PTC 子调用返回 ⇒ 刷新信号 +1 ⇒ 状态引用会变');
    assert.strictEqual(after.refreshSeq, before.refreshSeq + 1, '★ 刷新信号 +1');
    assert.strictEqual(after.pending[0].status, 'pending', '★ ★★★ 仍然算待答（空转哨兵要看得见它）');
    assert.strictEqual(after.pending.length, 1, '★ 不许多记一条');
    assert.strictEqual(after.pending[0].callId, 'sub-1', '★ 还是那一条');
});

test('★ pending：PTC 子调用**只有 dispatch 没有 start** ⇒ 用 dispatch 里的参数补记一条', () => {
    const questions = [{ id: 'q1', question: '恢复后补记的这一件？' }];
    const state = fold([ptcDispatchEvent('sub-9', questions)]);
    assert.strictEqual(state.pending.length, 1, '★ 没见到 start（检查点恢复后只重放了 dispatch）⇒ 也要补记');
    assert.strictEqual(state.pending[0].callId, 'sub-9', '★ id 用 subCallId');
    assert.strictEqual(state.pending[0].status, 'pending', '★ 补记的那条也是待答');
    assert.deepEqual(state.pending[0].questions, questions, '★ questions 原样');
});

test('★ pending：PTC 提的问题也能被答复（callId = subCallId）⇒ 变 answered', () => {
    const questions = [{ id: 'q1', question: '经 PTC 问的这一件？' }];
    const state = fold([
        ptcStartEvent('sub-1', questions),
        ptcDispatchEvent('sub-1', questions),
        replyEvent('sub-1', '先做 B'),
    ]);
    assert.strictEqual(state.pending.length, 1, '★ 还是 1 条');
    assert.strictEqual(state.pending[0].status, 'answered', '★ 用户答复了 ⇒ answered');
    assert.strictEqual(state.pending[0].answer, '先做 B', '★ 答案原样');
});

// ── ⑨ 摘要带**完整题目**（答题界面要画题：原文 / 说明 / 选项 / 是否多选） ──────

test('★ 摘要：questions 与写入时**逐字段相同**（含 detail 与 options[].description）', () => {
    const questions = [
        {
            id: 'q1',
            question: '这一轮先做哪一件？',
            detail: '按收益从高到低挑一件',
            header: '开工口径',
            multiSelect: false,
            options: [
                { label: '先做摘要', description: '改动最小、风险最低' },
                { label: '先做测试', description: '补齐验收用例' },
            ],
        },
        { id: 'q2', question: '要不要先补测试？', detail: '不补也能上线' },
    ];
    const state = fold([askEvent('call-1', questions)]);
    const summary = definition.wire.view(state).pending[0];
    assert.deepEqual(summary.questions, questions, '★ 摘要里的题目**逐字段相同**（原样副本）');
    const [first, second] = summary.questions;
    assert.strictEqual(first.id, 'q1', '★ id 原样');
    assert.strictEqual(first.detail, '按收益从高到低挑一件', '★ detail 原样');
    assert.strictEqual(first.header, '开工口径', '★ header 原样');
    assert.strictEqual(first.multiSelect, false, '★ multiSelect 原样（连 false 都不许丢）');
    assert.strictEqual(first.options.length, 2, '★ 选项一个不少');
    assert.strictEqual(first.options[0].label, '先做摘要', '★ options[].label 原样');
    assert.strictEqual(first.options[0].description, '改动最小、风险最低', '★ options[].description 原样');
    assert.strictEqual(first.options[1].label, '先做测试', '★ options[].label 原样');
    assert.strictEqual(second.detail, '不补也能上线', '★ 第二题的 detail 原样');
    assert.strictEqual(second.options, undefined, '★ 第二题本来就没有 options');
});

test('★ 摘要：原题**没有 detail / options** ⇒ 摘要里也不凭空多出这两个键', () => {
    const questions = [{ id: 'q1', question: '做哪一件？' }];
    const state = fold([askEvent('call-1', questions)]);
    const summary = definition.wire.view(state).pending[0];
    assert.deepEqual(
        Object.keys(summary.questions[0]).sort(),
        ['id', 'question'],
        '★ 只有原题本来就有的两个键',
    );
    assert.strictEqual('detail' in summary.questions[0], false, '★ 不许凭空补 detail');
    assert.strictEqual('options' in summary.questions[0], false, '★ 不许凭空补 options');
    assert.strictEqual('header' in summary.questions[0], false, '★ 不许凭空补 header');
    assert.strictEqual('multiSelect' in summary.questions[0], false, '★ 不许凭空补 multiSelect');
});

test('★ 摘要：已答（answered）的那条**仍然带 questions**', () => {
    const questions = [{ id: 'q1', question: '做哪一件？', detail: '说明一句' }];
    const state = fold([askEvent('call-1', questions), replyEvent('call-1', '先做 A')]);
    const summary = definition.wire.view(state).pending[0];
    assert.strictEqual(summary.status, 'answered', '★ 那条已答');
    assert.deepEqual(summary.questions, questions, '★ 已答的题目**照样给全**（答题界面还要回看原题）');
});

test('★ 摘要：**没有任何时间字段**（派生时间一律不许进摘要）', () => {
    const questions = [{ id: 'q1', question: '做哪一件？' }];
    const state = fold([askEvent('call-1', questions)]);
    const summary = definition.wire.view(state).pending[0];
    const banned = [
        'at', 'age', 'ageText', 'ageMs', 'createdAt', 'updatedAt',
        'timestamp', 'time', 'elapsed', 'duration', 'since', 'lastSeenAt',
    ];
    for (const key of Object.keys(summary)) {
        assert.strictEqual(banned.includes(key), false, `★ 摘要里不许有派生时间字段：${key}`);
    }
    for (const key of Object.keys(summary.questions[0])) {
        assert.strictEqual(banned.includes(key), false, `★ 题目里不许有派生时间字段：${key}`);
    }
    // ★ 摘要里允许的键**就这四个**（多一个就是有人塞了时间进来）。
    assert.deepEqual(
        Object.keys(summary).sort(),
        ['callId', 'questions', 'status', 'title'],
        '★ 摘要只有四个键',
    );
});

// ── ⑩ P6：从持久化会话事件重放待答问题（重启后会话未加载时的冷读） ──────────

test('★ P6 pending：持久化事件重放（含 session/end-seed、旧时间戳）⇒ 仍算出那条 pending，不因重启/时间消失', () => {
    const questions = [{ id: 'q1', question: '重启后还挂着的那一件？', header: 'P6' }];
    const events = [
        { type: 'session/end-seed', seq: 0, time: 1, data: { seeded: true } },
        { ...askEvent('call-old', questions), seq: 1, time: 1000 },
        { type: 'tool/result', seq: 2, time: 1001, data: { message: { toolCallId: 'call-old', content: [{ type: 'text', text: '{"status":"pending","callId":"call-old"}' }] } } },
        { type: 'session/end-seed', seq: 3, time: 1003, data: {} },
    ];
    const pending = pendingEntriesFromSessionEvents(events, 's1');
    assert.strictEqual(pending.length, 1, '★ 重放后仍有一条待答问题（重启不清、时间不过期）');
    assert.strictEqual(pending[0].callId, 'call-old');
    assert.strictEqual(pending[0].status, 'pending');
    assert.deepEqual(pending[0].questions, questions, '★ 题目原样');
});

test('★ P6 pending：持久化事件里 answered / voided 结算后才不再是 pending', () => {
    const questions = [{ id: 'q1', question: '结算前挂着吗？' }];
    const answered = pendingEntriesFromSessionEvents([
        { ...askEvent('call-a', questions), time: 1 },
        { ...replyEvent('call-a', '先做 A'), time: 2 },
    ], 's1');
    assert.strictEqual(answered.length, 1);
    assert.strictEqual(answered[0].status, 'answered', '★ 用户答复 ⇒ answered');
    assert.strictEqual(answered[0].answer, '先做 A');
    const voided = pendingEntriesFromSessionEvents([
        { ...askEvent('call-v', questions), time: 1 },
        {
            type: 'tool/call',
            time: 2,
            data: { name: GOAL_ASK_TOOL_NAME, callId: 'call-void', arguments: JSON.stringify({ action: 'void', voidCallIds: ['call-v'] }) },
        },
    ], 's1');
    assert.strictEqual(voided.length, 1);
    assert.strictEqual(voided[0].status, 'voided', '★ 模型显式作废 ⇒ voided');
    assert.strictEqual(voided.filter((one) => one.status === 'pending').length, 0, '★ 没有还挂着的');
});

test('★ P6 pending：事件读不到 / 形状不对 / 坏参数 ⇒ 空数组（fail-open，绝不抛）', () => {
    assert.deepEqual(pendingEntriesFromSessionEvents(null, 's1'), []);
    assert.deepEqual(pendingEntriesFromSessionEvents(undefined, 's1'), []);
    assert.deepEqual(pendingEntriesFromSessionEvents('不是事件数组', 's1'), []);
    assert.deepEqual(pendingEntriesFromSessionEvents([null, 42, 'x', { type: 'tool/call', data: null }], 's1'), []);
    assert.deepEqual(pendingEntriesFromSessionEvents([
        { type: 'tool/call', data: { name: GOAL_ASK_TOOL_NAME, callId: 'call-bad', arguments: '这不是 JSON' } },
    ], 's1'), [], '★ 参数解析不出来 ⇒ 不记坏数据');
});
