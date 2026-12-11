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
    buildPendingAbsenceNotice,
    buildPendingJudgePrompt,
    createGoalContractProjectionDefinition,
    parsePendingJudgeVerdict,
} from '../src/projection.js';
import {
    ABSENCE_WORDING_MIN_ROUNDS,
    GOAL_ASK_EVERY_TURN_REMINDER,
    GOAL_ASK_EVERY_TURN_REMINDER_PRESENT,
    goalAskEveryTurnReminderFor,
} from '../src/rules.js';
import { formatPendingQuestionsView } from '../src/client.js';
import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import {
    handlePendingCompanion,
    pendingAbsenceRoundsAfter,
    pendingAbsenceRoundsOf,
} from '../src/index.js';

/** 一条挂起中的提问（形状 = 投影状态里的 pending 元素）。 */
const PENDING_ENTRY = {
    callId: 'call-1',
    status: 'pending',
    questions: [
        {
            id: 'q1',
            question: '这条清单要不要按「先做能自动化的」排序？',
            detail: '答了会发生什么：排序规则会写进「目标契约」页签的说明里。',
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
    // ★★ task-165：注入**时机一个字没变**（1 轮没回就照发，那是 T43 陪伴逻辑的判据，
    //   只有用户本人能改）—— 只有**标题那句话**换了措辞。
    assert.equal(
        second.decision.messages.length,
        2,
        '★ 1 轮没回 ⇒ 这条注入照发（追加了一条消息，没被推迟到 2 轮）',
    );
    const injected = second.decision.messages[second.decision.messages.length - 1];
    assert.ok(
        injected.content[0].text.includes('【这些提问还没等到回答】'),
        '★ 1 轮没回 ⇒ 标题用「【这些提问还没等到回答】」那版（还没到 2 轮门槛）',
    );
    assert.ok(
        !/用户可能已经离开了|用户不在场|用户可能不在场/.test(injected.content[0].text),
        '★ 1 轮没回 ⇒ 整段不许断言「用户不在场」',
    );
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

test('T43-⑥ 模型自己撤：goal_ask(action:"void") 的 voidCallIds ⇒ 那条挂起的问题被作废', async () => {
    const ask = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger: createLedger(memoryLedgerPort()),
        // ★★★ t158（第三轮审查 K9）：**作废必须有落账通道** ——
        //   以前「没注入写入器也回 voided」是假成功（一条结算记录都没写），
        //   K9 起那种情况会如实回 rejected。本用例测的是「作废这一路能走通」，
        //   所以补一个**最小真实写入器**（返回 true = 写成了），断言一个字没改。
        appendPendingSettle: () => true,
    }).find((definition) => definition.name === 'goal_ask');

    // ① 工具这一路：只给 voidCallIds、不给 questions ⇒ 返回 voided。
    // ★ v5（0.5.0）/ P3-1：老 goal_ask 拆成 ask(ask) / ask(void) 两个动作 ⇒ 作废要走 action:"void"。
    const voided = await ask.execute(
        { action: 'void', voidCallIds: ['call-1'] },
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

// ═══════════════════════════════════════════════════════════════════════════
// task-161（用户 2026-12-06 拍板）：「用户不在场」这句话的门槛
//   原话：「我不在场的判断似乎不准确，最好了问了 2 轮我都没回答才说我不在场。」
//   ⇒ 只有挂起的问题**已经连续 2 轮没有等到用户回答**时，才允许说「用户不在场」。
// ═══════════════════════════════════════════════════════════════════════════

test('task-161-① 「用户不在场」只有连续 2 轮没人回答才说（0/1 轮 ⇒ 用不假设缺席那版）', () => {
    assert.equal(ABSENCE_WORDING_MIN_ROUNDS, 2, '★ 门槛就是连续 2 轮');

    // ① 0 轮 / 1 轮 ⇒ 不假设缺席那版。
    assert.equal(goalAskEveryTurnReminderFor(0), GOAL_ASK_EVERY_TURN_REMINDER_PRESENT, '★ 0 轮 ⇒ 不假设缺席');
    assert.equal(goalAskEveryTurnReminderFor(1), GOAL_ASK_EVERY_TURN_REMINDER_PRESENT, '★ 1 轮 ⇒ 不假设缺席');
    // ② 连续 ≥2 轮 ⇒ 才允许说「用户不在场」。
    assert.equal(goalAskEveryTurnReminderFor(2), GOAL_ASK_EVERY_TURN_REMINDER, '★ 2 轮 ⇒ 允许说用户不在场');
    assert.equal(goalAskEveryTurnReminderFor(3), GOAL_ASK_EVERY_TURN_REMINDER, '★ 3 轮 ⇒ 允许说用户不在场');

    // ③ 不假设缺席那版**不许**出现「用户可能不在场 / 用户不在场」这种断言式说法。
    assert.ok(
        !GOAL_ASK_EVERY_TURN_REMINDER_PRESENT.includes('用户可能不在场'),
        '★ 不假设缺席那版不许说「用户可能不在场」',
    );
    assert.ok(
        !GOAL_ASK_EVERY_TURN_REMINDER_PRESENT.includes('用户不在场'),
        '★ 不假设缺席那版不许说「用户不在场」',
    );

    // ④ 判据一条没动：三条判据 + 末尾那句例外都还在（只换了「为什么」那半句）。
    assert.ok(GOAL_ASK_EVERY_TURN_REMINDER_PRESENT.includes('① 用户要在两个以上选项里选一个'), '★ 判据①还在');
    assert.ok(GOAL_ASK_EVERY_TURN_REMINDER_PRESENT.includes('② 要不要做不可逆或对外的事'), '★ 判据②还在');
    assert.ok(GOAL_ASK_EVERY_TURN_REMINDER_PRESENT.includes('③ 方案要用户拍板才能开工'), '★ 判据③还在');
    assert.ok(
        GOAL_ASK_EVERY_TURN_REMINDER_PRESENT.includes('答案必须立刻到手才能往下走的那种，直接在正文里问'),
        '★ 末尾那句例外还在',
    );
    assert.ok(
        GOAL_ASK_EVERY_TURN_REMINDER_PRESENT.includes('用 goal_ask 挂起来')
        && GOAL_ASK_EVERY_TURN_REMINDER_PRESENT.includes('用户回来再答'),
        '★ 说了「挂起来 … 用户回来再答」（收益口径，不假设缺席）',
    );

    // ⑤ 在场那版仍然允许说「用户不在场」；两版的码点预算都没破（每回合都念）。
    assert.ok(GOAL_ASK_EVERY_TURN_REMINDER.includes('用户可能不在场'), '★ 在场那版仍说「用户可能不在场」');
    assert.ok(Array.from(GOAL_ASK_EVERY_TURN_REMINDER_PRESENT).length <= 200, '★ 不假设缺席那版 ≤ 200 码点');
    assert.ok(Array.from(GOAL_ASK_EVERY_TURN_REMINDER).length <= 200, '★ 在场那版 ≤ 200 码点');
});

test('task-161-② 待答清单注入的结尾两行按同一口径分两种措辞', () => {
    const entries = [{
        callId: 'call-1',
        status: 'pending',
        questions: [{ id: 'q1', question: '这条清单要不要按「先做能自动化的」排序？' }],
    }];
    const oneRound = buildPendingAbsenceNotice({ entries, rounds: 1 }).split('\n');
    const twoRounds = buildPendingAbsenceNotice({ entries, rounds: 2 }).split('\n');

    // ① 只等了 1 轮 ⇒ 结尾两行**不许**断言「用户不在场」。
    assert.ok(
        !/用户不在场|用户可能不在场/.test(oneRound.slice(-2).join('\n')),
        '★ 1 轮 ⇒ 结尾两行不许断言用户不在场',
    );
    assert.ok(
        oneRound.slice(-2).join('\n').includes('需要用户拍板就用 goal_ask'),
        '★ 1 轮 ⇒ 结尾两行用不假设缺席的说法',
    );
    assert.ok(
        oneRound.slice(-2).join('\n').includes('他答了再往下走'),
        '★ 1 轮 ⇒ 第二行不假设他会离开',
    );

    // ② 连续 2 轮 ⇒ 用现在那句「用户不在场时…」。
    assert.ok(twoRounds.slice(-2).join('\n').includes('用户不在场时'), '★ 2 轮 ⇒ 结尾两行用「用户不在场时…」');
    assert.ok(twoRounds.slice(-2).join('\n').includes('等他回来'), '★ 2 轮 ⇒ 第二行按「等他回来」那版');
});

test('task-161-③ 计数规则：真人回合归零、换轮才 +1、同一轮不变', () => {
    assert.equal(pendingAbsenceRoundsAfter(null, { humanTurn: false, turnId: 't1' }), 0, '★ 没有状态 ⇒ 0 轮');
    assert.equal(
        pendingAbsenceRoundsAfter({ askTurnId: 't0', autoRounds: 5 }, { humanTurn: true, turnId: 't9' }),
        0,
        '★ 真人刚发话 ⇒ 0 轮（用户在场，绝不能说他离开了）',
    );
    assert.equal(
        pendingAbsenceRoundsAfter({ askTurnId: '', autoRounds: 0 }, { humanTurn: false, turnId: 't1' }),
        0,
        '★ 这批挂起的问题刚出现 ⇒ 0 轮',
    );
    assert.equal(
        pendingAbsenceRoundsAfter({ askTurnId: 't1', autoRounds: 3 }, { humanTurn: false, turnId: 't1' }),
        3,
        '★ 同一轮重复算 ⇒ 不变（不许同一个 pre-step 反复 +1）',
    );
    assert.equal(
        pendingAbsenceRoundsAfter({ askTurnId: 't1', autoRounds: 0 }, { humanTurn: false, turnId: 't2' }),
        1,
        '★ 换轮（自动续跑轮）⇒ +1',
    );
    assert.equal(
        pendingAbsenceRoundsAfter({ askTurnId: 't2', autoRounds: 1 }, { humanTurn: false, turnId: 't3' }),
        2,
        '★ 再换一轮 ⇒ 2 轮（到门槛了）',
    );
});

test('task-161-④ 短唤起读到的就是「含本轮」的轮数；真人回合永远是 0', async () => {
    const sid = 's-task-161-wording';

    // ① 第一轮（自动续跑轮）：第一次看见这批挂起的问题 ⇒ 0 轮。
    await handlePendingCompanion({
        sessionId: sid,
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
        humanTurn: false,
        turnId: 't1',
        readPending: () => [PENDING_ENTRY],
        getLlm: () => null,
        routeConfig: {},
        appendSettle: () => true,
    });

    // ② 第二轮：短唤起那一处（pre-step 里**早于**陪伴逻辑）读到的轮数 = 1 ⇒ 仍不假设缺席。
    assert.equal(
        pendingAbsenceRoundsOf(sid, { humanTurn: false, turnId: 't2' }),
        1,
        '★ 第二轮：连续 1 轮没人回',
    );
    assert.equal(
        goalAskEveryTurnReminderFor(pendingAbsenceRoundsOf(sid, { humanTurn: false, turnId: 't2' })),
        GOAL_ASK_EVERY_TURN_REMINDER_PRESENT,
        '★ 1 轮 ⇒ 短唤起用不假设缺席那版',
    );
    await handlePendingCompanion({
        sessionId: sid,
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
        turnId: 't2',
        readPending: () => [PENDING_ENTRY],
        getLlm: () => null,
        routeConfig: {},
        appendSettle: () => true,
    });

    // ③ 第三轮：连续 2 轮没人回 ⇒ 这才允许说「用户不在场」。
    assert.equal(
        pendingAbsenceRoundsOf(sid, { humanTurn: false, turnId: 't3' }),
        2,
        '★ 第三轮：连续 2 轮没人回（含本轮）',
    );
    assert.equal(
        goalAskEveryTurnReminderFor(pendingAbsenceRoundsOf(sid, { humanTurn: false, turnId: 't3' })),
        GOAL_ASK_EVERY_TURN_REMINDER,
        '★ 2 轮 ⇒ 短唤起才用「用户不在场」那版',
    );
    await handlePendingCompanion({
        sessionId: sid,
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
        turnId: 't3',
        readPending: () => [PENDING_ENTRY],
        getLlm: () => null,
        routeConfig: {},
        appendSettle: () => true,
    });

    // ④ 真人回合 ⇒ 归零 ⇒ 短唤起**绝不说**「用户不在场」。
    assert.equal(
        pendingAbsenceRoundsOf(sid, { humanTurn: true, turnId: 't4' }),
        0,
        '★ 真人刚发话 ⇒ 归零',
    );
    assert.equal(
        goalAskEveryTurnReminderFor(pendingAbsenceRoundsOf(sid, { humanTurn: true, turnId: 't4' })),
        GOAL_ASK_EVERY_TURN_REMINDER_PRESENT,
        '★ 真人回合 ⇒ 短唤起绝不说「用户不在场」',
    );
});

// ═══════════════════════════════════════════════════════════════════════════
// task-165：待答清单注入的**标题行**也收进 task-161 那道门槛
//   用户口径：「最好了问了 2 轮我都没回答才说我不在场」——
//   1 轮时标题说「可能已经离开」仍然是一句「用户不在场」的断言 ⇒ 标题也分两种措辞。
//   ★ **只改措辞，不改注入时机**：1 轮没回时这条注入照发（T43 陪伴逻辑的判据，只有用户本人能改）。
// ═══════════════════════════════════════════════════════════════════════════

test('task-165-① 标题行按同一门槛分两种措辞：<2 轮不假设缺席，≥2 轮原文一字不动', () => {
    const entries = [{
        callId: 'call-1',
        status: 'pending',
        questions: [{ id: 'q1', question: '这条清单要不要按「先做能自动化的」排序？' }],
    }];

    // ① <2 轮（0 轮 / 1 轮）⇒ 标题换成不假设缺席那版。
    assert.equal(
        buildPendingAbsenceNotice({ entries, rounds: 0 }).split('\n')[0],
        '【这些提问还没等到回答】你已经问了 1 轮，user 还没有回话（待答清单里还有这些）：',
        '★ 0 轮 ⇒ 标题用不假设缺席那版',
    );
    assert.equal(
        buildPendingAbsenceNotice({ entries, rounds: 1 }).split('\n')[0],
        '【这些提问还没等到回答】你已经问了 1 轮，user 还没有回话（待答清单里还有这些）：',
        '★ 1 轮 ⇒ 标题用不假设缺席那版',
    );

    // ② <2 轮时**整段**都不许出现「不在场」「可能已经离开」这类断言。
    assert.ok(
        !/用户可能已经离开了|用户不在场|用户可能不在场/.test(
            buildPendingAbsenceNotice({ entries, rounds: 1 }),
        ),
        '★ 1 轮 ⇒ 整段不许断言「用户不在场」',
    );

    // ③ ≥2 轮 ⇒ 标题**原文一字不动**。
    assert.equal(
        buildPendingAbsenceNotice({ entries, rounds: 2 }).split('\n')[0],
        '【用户可能已经离开了】你已经问了 2 轮，user 还没有回话（待答清单里还有这些）：',
        '★ 2 轮 ⇒ 标题原文一字不动',
    );
    assert.equal(
        buildPendingAbsenceNotice({ entries, rounds: 3 }).split('\n')[0],
        '【用户可能已经离开了】你已经问了 3 轮，user 还没有回话（待答清单里还有这些）：',
        '★ 3 轮 ⇒ 标题原文一字不动',
    );

    // ④ 门槛与结尾两行**共用同一个常量**（不许另造第二个门槛）。
    assert.equal(ABSENCE_WORDING_MIN_ROUNDS, 2, '★ 门槛就是连续 2 轮');
    assert.equal(
        buildPendingAbsenceNotice({ entries, rounds: ABSENCE_WORDING_MIN_ROUNDS }).split('\n')[0],
        '【用户可能已经离开了】你已经问了 2 轮，user 还没有回话（待答清单里还有这些）：',
        '★ 门槛那一轮 ⇒ 标题原文一字不动',
    );
    assert.equal(
        buildPendingAbsenceNotice({ entries, rounds: ABSENCE_WORDING_MIN_ROUNDS - 1 }).split('\n')[0],
        '【这些提问还没等到回答】你已经问了 1 轮，user 还没有回话（待答清单里还有这些）：',
        '★ 门槛前一轮 ⇒ 标题换成不假设缺席那版',
    );
});
