/**
 * T43 陪伴逻辑（用户 2026-12-05 拍板的四条）。
 *
 * ★ 测的是这四条各自的可观察行为（不碰宿主、全是纯函数 + 假 llm）：
 *   ① 提问后 1 轮没回（**只算自动续跑轮**）⇒ 判用户离开了 ⇒ 注入「用户可能离开了」提醒；
 *   ② 用户在场时挂起的问题 ⇒ **立刻作废**（不再占着待答清单的读数）；
 *   ③ 正文答复怎么认：A 用抽取模型判 ⇒ **正文答复被认出**（直接标已答，不需要模型调工具）；
 *      B 兜底：判不出来 ⇒ **一条都不撤**（fail-open），只注入提示让模型自己撤；
 *   ④ 回来就撤：卡片答（既有通道）或正文答（A 那条通道）都撤掉那条已答问题。
 *
 * ★ 本文件**不写命名辅助函数**（图谱闸按「新增函数」授权，测试里的辅助函数
 *   也会被算成未授权的 fn_added）—— 一律用内联表达式与常量。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
    GOAL_ASK_TOOL_NAME,
    GOAL_PENDING_SETTLE_EVENT_TYPE,
    PENDING_JUDGE_SYSTEM_PROMPT,
    PENDING_STATUS_ANSWERED,
    PENDING_STATUS_VOIDED,
    buildPendingJudgePrompt,
    createGoalContractProjectionDefinition,
    parsePendingJudgeVerdict,
} from '../src/projection.js';
import { formatPendingQuestionsView } from '../src/client.js';
import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { handlePendingCompanion } from '../src/index.js';

/** 一条挂起中的提问（形状 = 投影状态里的 pending 元素）。 */
const PENDING_ENTRY = {
    callId: 'call-1',
    status: 'pending',
    questions: [
        {
            id: 'q1',
            question: '这条清单要不要按「先做能自动化的」排序？',
            detail: '答了会发生什么：排序规则会写进「目标追踪」页签的说明里。',
        },
    ],
};

/** 用户在正文里说的话。 */
const USER_TEXT = '按能自动化的排，旧的清掉。';

test('T43-① 用户在场时挂的问题被作废（结算事件 ⇒ 那条不再占待答清单的读数）', () => {
    const definition = createGoalContractProjectionDefinition();
    let state = definition.init({}, 0);
    // ① 先发起提问（tool/call）⇒ 清单里多一条 status:'pending'。
    state = definition.apply(state, {
        type: 'tool/call',
        data: {
            name: GOAL_ASK_TOOL_NAME,
            callId: 'call-1',
            arguments: JSON.stringify({ questions: PENDING_ENTRY.questions }),
        },
    });
    assert.equal(state.pending.length, 1, '★ 发起提问后清单里有一条');
    assert.equal(state.pending[0].status, 'pending', '★ 那条一开始是 pending');
    assert.equal(formatPendingQuestionsView(definition.wire.view(state)).count, 1, '★ 面板读数是「还有 1 个问题」');

    // ② 用户在场 ⇒ 系统结算事件（status:'voided'）⇒ 那条作废。
    state = definition.apply(state, {
        type: GOAL_PENDING_SETTLE_EVENT_TYPE,
        data: { callId: 'call-1', status: PENDING_STATUS_VOIDED, answer: null },
    });
    assert.equal(state.pending.length, 1, '★ 作废**不是删掉**（留痕：面板上还能回看）');
    assert.equal(state.pending[0].status, 'voided', '★ 那条被作废了');
    assert.equal(
        formatPendingQuestionsView(definition.wire.view(state)).count,
        0,
        '★ 作废了就**不该再算「还在等用户」**（面板读数归零）',
    );

    // ③ fail-open：结算一个清单里没有的调用 id ⇒ 原样返回（绝不凭空造一条）。
    const before = state;
    const after = definition.apply(state, {
        type: GOAL_PENDING_SETTLE_EVENT_TYPE,
        data: { callId: 'call-不存在', status: PENDING_STATUS_VOIDED, answer: null },
    });
    assert.strictEqual(after, before, '★ 匹配不到就返回**同一个引用**（零下游开销）');
});

test('T43-② 正文答复被认出（抽取模型判「是回答这条」⇒ 直接标已答 + 存下答复）', () => {
    // ① 判定提示词里必须有：原问题 + 用户的原话（判据要看得见）。
    const prompt = buildPendingJudgePrompt({ pending: [PENDING_ENTRY], userText: USER_TEXT });
    assert.ok(prompt.includes('这条清单要不要按「先做能自动化的」排序？'), '★ 提示词里要有原问题原文');
    assert.ok(prompt.includes('call-1'), '★ 提示词里要有调用 id（答案靠它对回问题）');
    assert.ok(prompt.includes(USER_TEXT), '★ 提示词里要有用户这一轮的原话');
    assert.ok(
        PENDING_JUDGE_SYSTEM_PROMPT.includes('answered')
        && PENDING_JUDGE_SYSTEM_PROMPT.includes('not_answered')
        && PENDING_JUDGE_SYSTEM_PROMPT.includes('unclear'),
        '★ 系统提示里要把三个判据名写死（answered / not_answered / unclear）',
    );

    // ② 解析抽取模型的判定（模型回的是 JSON，前后可能带别的话）。
    const parsed = parsePendingJudgeVerdict(
        '好的：{"answers":[{"callId":"call-1","verdict":"answered"}]}',
        ['call-1'],
    );
    assert.equal(parsed.ok, true, '★ 判定解析得出来');
    assert.equal(parsed.verdicts.length, 1, '★ 一条判定');
    assert.equal(parsed.verdicts[0].callId, 'call-1', '★ 调用 id 对得上');
    assert.equal(parsed.verdicts[0].verdict, 'answered', '★ 判出来是「这句话回答了这条」');

    // ③ 模型编出来的调用 id **不认**（fail-open：不拿它去撤任何一条）。
    const forged = parsePendingJudgeVerdict(
        '{"answers":[{"callId":"call-编的","verdict":"answered"}]}',
        ['call-1'],
    );
    assert.equal(forged.ok, false, '★ 编出来的调用 id 一条都不认');

    // ④ 判定 ⇒ 结算事件（status:'answered' + 答复原文）⇒ 投影标已答。
    const definition = createGoalContractProjectionDefinition();
    let state = definition.init({}, 0);
    state = definition.apply(state, {
        type: 'tool/call',
        data: {
            name: GOAL_ASK_TOOL_NAME,
            callId: 'call-1',
            arguments: JSON.stringify({ questions: PENDING_ENTRY.questions }),
        },
    });
    state = definition.apply(state, {
        type: GOAL_PENDING_SETTLE_EVENT_TYPE,
        data: { callId: 'call-1', status: PENDING_STATUS_ANSWERED, answer: USER_TEXT },
    });
    assert.equal(state.pending[0].status, 'answered', '★ 正文答复被认出 ⇒ 那条标已答');
    assert.equal(state.pending[0].answer, USER_TEXT, '★ 答复原文存下来了');
    assert.equal(
        formatPendingQuestionsView(definition.wire.view(state)).count,
        0,
        '★ 已答的**不算「还在等用户」**（卡片答与正文答两条路同一个口径）',
    );
});

test('T43-③ A 路：抽取模型判「是回答这条」⇒ 真的标已答，并告诉模型别再问', async () => {
    const settled = [];
    const result = await handlePendingCompanion({
        sessionId: 's-companion-answered',
        decision: {
            messages: [
                {
                    id: 'm1',
                    role: 'user',
                    source: { kind: 'user' },
                    content: [{ type: 'text', text: USER_TEXT }],
                },
            ],
        },
        humanTurn: true,
        turnId: 'turn-1',
        readPending: () => [PENDING_ENTRY],
        getLlm: () => ({
            stream: () => (async function* () {
                yield { type: 'text-delta', text: '{"answers":[{"callId":"call-1","verdict":"answered"}]}' };
                yield { type: 'finish' };
            })(),
        }),
        routeConfig: { provider: 'siliconflow', model: 'Qwen/Qwen3-8B' },
        appendSettle: (callId, status, answer) => {
            settled.push({ callId, status, answer });
            return true;
        },
    });
    assert.equal(result.reason, 'answered-notice', '★ 走的是 A 路（判出来直接标已答）');
    assert.equal(settled.length, 1, '★ 结算了一条');
    assert.equal(settled[0].callId, 'call-1', '★ 结算的是那条挂起的问题');
    assert.equal(settled[0].status, PENDING_STATUS_ANSWERED, '★ 状态是「已答」');
    assert.equal(settled[0].answer, USER_TEXT, '★ 答复原文一起结算过去了');
    const injected = result.decision.messages[result.decision.messages.length - 1];
    assert.equal(injected.source.kind, 'system', '★ 注入的是系统消息（不是伪造的用户消息）');
    assert.ok(
        injected.content[0].text.includes('这条清单要不要按「先做能自动化的」排序？'),
        '★ 注入里要带原问题（模型要能对得上号）',
    );
    assert.ok(injected.content[0].text.includes(USER_TEXT), '★ 注入里要带用户原话');
});

test('T43-④ B 路（fail-open）：抽取模型判不出来 ⇒ **一条都不撤**，只注入提示让模型自己撤', async () => {
    const settled = [];
    const result = await handlePendingCompanion({
        sessionId: 's-companion-failopen',
        decision: {
            messages: [
                {
                    id: 'm1',
                    role: 'user',
                    source: { kind: 'user' },
                    content: [{ type: 'text', text: USER_TEXT }],
                },
            ],
        },
        humanTurn: true,
        turnId: 'turn-1',
        readPending: () => [PENDING_ENTRY],
        // ★ 模型回的不是 JSON ⇒ 判不出来。
        getLlm: () => ({
            stream: () => (async function* () {
                yield { type: 'text-delta', text: '我看不出来。' };
                yield { type: 'finish' };
            })(),
        }),
        routeConfig: { provider: 'siliconflow', model: 'Qwen/Qwen3-8B' },
        appendSettle: (callId, status, answer) => {
            settled.push({ callId, status, answer });
            return true;
        },
    });
    assert.equal(result.reason, 'unclear-notice', '★ 走的是 B 路（注入提示兜底）');
    assert.equal(settled.length, 0, '★ ★ 判不出来 ⇒ **一条都不撤**（绝不误撤）');
    const injected = result.decision.messages[result.decision.messages.length - 1];
    assert.ok(
        injected.content[0].text.includes('voidCallIds'),
        '★ B 路提示要告诉模型怎么自己撤（goal_ask 的 voidCallIds）',
    );
    assert.ok(injected.content[0].text.includes(USER_TEXT), '★ B 路提示要带用户原话');
    assert.ok(
        injected.content[0].text.includes('这条清单要不要按「先做能自动化的」排序？'),
        '★ B 路提示要带原问题',
    );
});

test('T43-⑤ ① 提问后 1 轮没回（**只算自动续跑轮**）⇒ 判用户离开了 ⇒ 注入提醒', async () => {
    // ① 提问那一轮（人类回合）：只记状态，不注入「用户可能离开了」。
    const first = await handlePendingCompanion({
        sessionId: 's-companion-absence',
        decision: {
            messages: [
                {
                    id: 'm1',
                    role: 'user',
                    source: { kind: 'system' },
                    content: [{ type: 'text', text: '<goal_round 1>' }],
                },
            ],
        },
        humanTurn: true,
        turnId: 'turn-1',
        readPending: () => [PENDING_ENTRY],
        getLlm: () => null,
        routeConfig: {},
        appendSettle: () => true,
    });
    assert.equal(first.reason, 'no-user-text', '★ 提问那一轮还没人回话');
    assert.equal(first.decision.messages.length, 1, '★ 提问那一轮一个字都不注入');

    // ② 下一轮是**自动续跑轮**（宿主注入的 <goal_round>）⇒ 1 轮没回 ⇒ 判用户离开了。
    const second = await handlePendingCompanion({
        sessionId: 's-companion-absence',
        decision: {
            messages: [
                {
                    id: 'm2',
                    role: 'user',
                    source: { kind: 'system' },
                    content: [{ type: 'text', text: '<goal_round 2>' }],
                },
            ],
        },
        humanTurn: false,
        turnId: 'turn-2',
        readPending: () => [PENDING_ENTRY],
        getLlm: () => null,
        routeConfig: {},
        appendSettle: () => true,
    });
    assert.equal(second.reason, 'absence-notice', '★ 1 轮没回（自动续跑轮）⇒ 判用户离开了');
    const injected = second.decision.messages[second.decision.messages.length - 1];
    assert.ok(injected.content[0].text.includes('用户可能已经离开了'), '★ 注入「用户可能离开了」');
    assert.ok(
        injected.content[0].text.includes('这条清单要不要按「先做能自动化的」排序？'),
        '★ 提醒里要带原问题（模型知道在等哪一条）',
    );

    // ③ 同一批挂起问题**只提醒一次**（不刷屏）。
    const third = await handlePendingCompanion({
        sessionId: 's-companion-absence',
        decision: {
            messages: [
                {
                    id: 'm3',
                    role: 'user',
                    source: { kind: 'system' },
                    content: [{ type: 'text', text: '<goal_round 3>' }],
                },
            ],
        },
        humanTurn: false,
        turnId: 'turn-3',
        readPending: () => [PENDING_ENTRY],
        getLlm: () => null,
        routeConfig: {},
        appendSettle: () => true,
    });
    assert.equal(third.reason, 'not-human-turn', '★ 提醒过了就不再提醒');
    assert.equal(third.decision.messages.length, 1, '★ 第三轮一个字都不注入');
});

test('T43-⑥ 模型自己撤：goal_ask 的 voidCallIds ⇒ 那条挂起的问题被作废', () => {
    const ask = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger: createLedger(memoryLedgerPort()),
    }).find((definition) => definition.name === 'goal_ask');

    // ① 工具这一路：只给 voidCallIds、不给 questions ⇒ 返回 voided。
    const voided = ask.execute(
        { voidCallIds: ['call-1'] },
        { agent: { session: { id: 's1' } }, callId: 'call-2' },
    );
    assert.equal(voided.status, 'voided', '★ 作废那一路的状态是 voided');
    assert.deepEqual(voided.callIds, ['call-1'], '★ 作废的是指定的调用 id');
    assert.equal(voided.callId, undefined, '★ 作废那一路不带 callId（没挂新问题）');

    // ② 投影这一路：工具调用参数里带 voidCallIds ⇒ 那条被作废（没挂新的那条）。
    const definition = createGoalContractProjectionDefinition();
    let state = definition.init({}, 0);
    state = definition.apply(state, {
        type: 'tool/call',
        data: {
            name: GOAL_ASK_TOOL_NAME,
            callId: 'call-1',
            arguments: JSON.stringify({ questions: PENDING_ENTRY.questions }),
        },
    });
    assert.equal(state.pending.length, 1, '★ 先有一条挂起的');
    state = definition.apply(state, {
        type: 'tool/call',
        data: {
            name: GOAL_ASK_TOOL_NAME,
            callId: 'call-2',
            arguments: JSON.stringify({ voidCallIds: ['call-1'] }),
        },
    });
    assert.equal(state.pending.length, 1, '★ 撤旧的那次**不许**顺带挂一条新的');
    assert.equal(state.pending[0].callId, 'call-1', '★ 清单里还是那一条');
    assert.equal(state.pending[0].status, PENDING_STATUS_VOIDED, '★ 它被作废了');
    assert.equal(
        formatPendingQuestionsView(definition.wire.view(state)).count,
        0,
        '★ 作废了 ⇒ 面板读数归零',
    );
});
