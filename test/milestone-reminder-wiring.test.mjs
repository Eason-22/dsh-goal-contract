/**
 * 里程碑更新提醒 / 未过提醒 —— 运行层接线测试。
 *
 * 钉住（2026-12-19 复核方案 §4.1 / §4.2 / §4.4 / §6）：
 *   · 证据只取助手最终回复正文：reasoning / 工具输出 / 旧步骤不触发；
 *   · 活跃目标 + 未勾项命中 ⇒ 下一 pre-step 经统一出口注入逐字文案 B + 审计 injected:true；
 *   · 文案不点名条目、不拼 milestoneId；
 *   · 非 active / 已勾 / 无匹配 / 泛词不注入、不写 milestone-reminder 审计；
 *   · 双冷却 24 步 + 4 turn：23 vs 24 步、3 vs 4 turn、t+1..t+3 不可、t+4 可；
 *   · 冷却中命中不再丢：待发落盘、冷却只延后、到期注入一次并清零；
 *   · 待发跨重启保留；目标失格清掉；开关关掉走 injected:false 审计并清掉；
 *   · 旧 v1 状态可读且默认无待发；状态文件 v2 形状 / 多会话独立 / 损坏降级；
 *   · 未过提醒：新 reject / 验收相关 owe（reviewer-down: / milestone-lock:）之后的下一个模型步
 *     注入一次逐字文案；无新未过事件不重复；旧账本不补提醒；共用 class 与开关；不按冷却卡；
 *   · 不自动勾选、不阻断、不写 note/欠账。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { apply } from '../src/index.js';
import {
    INJECTION_TOGGLE_CLASSES,
    INJECTION_TOGGLE_DEFAULTS,
    buildSessionStatusLine,
} from '../src/rules.js';
import { flushBoundedAppends } from '../src/state-route.js';
import {
    MILESTONE_FAILED_REMINDER_HEADLINE,
    MILESTONE_FAILED_REMINDER_TEXT,
    MILESTONE_REMINDER_CLASS,
    MILESTONE_REMINDER_HEADLINE,
    MILESTONE_REMINDER_STATE_FILE,
    MILESTONE_REMINDER_TEXT,
} from '../src/milestone-reminder.js';

console.log = () => {};
console.warn = () => {};

const quiet = { info() {}, warn() {}, debug() {}, error() {} };

const CONTRACT = {
    objective: '按新方案改造目标契约',
    allow: ['src/**'],
    deny: [],
    milestones: [
        {
            id: 'm1',
            title: '里程碑更新提醒接入统一注入出口',
            trigger: '',
            acceptance: [
                { id: 'a1', claim: '里程碑更新提醒', checks: [], judge: 'model', rubric: [], done: false, doneAt: 0, evidence: '', attempts: 0, waived: false },
            ],
        },
        {
            id: 'm2',
            title: '面板收成两列',
            trigger: '',
            acceptance: [],
        },
    ],
};

const S1 = 'session-milestone-reminder-a';
const S2 = 'session-milestone-reminder-b';

const REMINDER_TEXT = MILESTONE_REMINDER_TEXT;
const FAILED_TEXT = MILESTONE_FAILED_REMINDER_TEXT;
const OLD_HARD_ASSERTION = '你刚才说的事' + '已完成';
const OLD_ID_LABEL = 'milestoneId' + '="';

const makectx = () => {
    const handlers = new Map();
    const ctx = {
        logger: quiet,
        provide: () => {},
        reflect: { get: () => undefined },
        inject: (_deps, cb) => cb({
            tools: { register: () => () => {}, guard: () => () => {} },
            effect: () => {},
        }),
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    return { ctx, handlers };
};

const boot = ({ dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ms-reminder-')), state = null } = {}) => {
    if (state !== null) {
        fs.writeFileSync(path.join(dir, MILESTONE_REMINDER_STATE_FILE), JSON.stringify(state), 'utf8');
    }
    const { ctx, handlers } = makectx();
    const service = apply(ctx, { stateDir: dir });
    return makeApi(dir, handlers, service);
};

const rejectEntry = (at = 5000, overrides = {}) => ({
    kind: 'reject',
    revision: 1,
    at,
    from: CONTRACT,
    to: CONTRACT,
    reason: '验收员说证据不够：证据不充分',
    by: 'model',
    accept: {
        index: 0,
        checked: false,
        text: '里程碑更新提醒接入统一注入出口',
        acceptance: 'a1',
        acceptanceText: '里程碑更新提醒',
        milestone: 'a1',
        milestoneText: '里程碑更新提醒',
        evidence: 'node --test（exit 1）',
        exitCode: 1,
    },
    ...overrides,
});

const oweEntry = (check, { at = 6000, id = 'd1-test', type = 'owed', content = '验收员未评审：这条不算完成，欠一次人工复核' } = {}) => ({
    kind: 'owe',
    revision: 1,
    at,
    reason: content,
    by: 'auto',
    debt: {
        id,
        type,
        content,
        evidence: 'goal_milestone（action:"accept"）返回 reviewerDown=true',
        dueHint: '',
        source: 'auto',
        check,
        milestone: '',
    },
});

const makeApi = (dir, handlers, service) => {
    const api = {
        dir,
        handlers,
        service,
        writeToggles: (toggles) => {
            fs.writeFileSync(path.join(dir, 'injection-toggles.json'), JSON.stringify(toggles), 'utf8');
        },
        cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
        stateFile: () => {
            const file = path.join(dir, MILESTONE_REMINDER_STATE_FILE);
            return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
        },
        declare: async (sid = S1, extra = []) => {
            await service.ledger.append({
                goalId: sid, revision: 1, at: 1000, kind: 'declare', from: null,
                to: CONTRACT, reason: '首次声明目标契约', by: 'model',
            });
            for (const entry of extra) await service.ledger.append({ goalId: sid, revision: 1, at: 2000, ...entry });
        },
        append: async (sid = S1, entry = {}) => service.ledger.append({ goalId: sid, revision: 1, ...entry }),
        /** 喂一条助手最终回复（session/event 的 assistant/message）。 */
        reply: (text, { sid = S1, turn = 1, step = 1, reasoning = '' } = {}) => {
            const content = [];
            if (reasoning !== '') content.push({ type: 'reasoning', text: reasoning });
            if (text !== '') content.push({ type: 'text', text });
            handlers.get('session/event')({ id: sid }, {
                type: 'assistant/message',
                data: { turn, step, message: { content } },
            });
        },
        /** 喂一条非 assistant/message 事件（例如工具输出）。 */
        otherEvent: (type, text, { sid = S1 } = {}) => {
            handlers.get('session/event')({ id: sid }, {
                type, data: { turn: 1, step: 1, message: { content: [{ type: 'text', text }] } },
            });
        },
        stopTurn: async (sid = S1) => handlers.get('agent/turn-stopping')({ agent: { session: { id: sid } } }),
        /** 跑一次 pre-step，返回 decision 与其中的系统注入正文。 */
        step: async (turn = 1, { sid = S1, text = '继续' } = {}) => {
            const decision = await handlers.get('agent/pre-step')(
                { agent: { session: { id: sid } }, turn },
                async () => ({
                    messages: [{
                        role: 'user', id: `u-${turn}`, source: { kind: 'user' },
                        content: [{ type: 'text', text }],
                    }],
                }),
            );
            const texts = (Array.isArray(decision?.messages) ? decision.messages : [])
                .filter((message) => message?.source?.kind === 'system')
                .map((message) => (Array.isArray(message?.content)
                    ? message.content.map((part) => String(part?.text ?? '')).join('')
                    : String(message?.content ?? '')));
            return {
                decision,
                texts,
                reminders: texts.filter((one) => one.includes(MILESTONE_REMINDER_HEADLINE)),
                failedReminders: texts.filter((one) => one.includes(MILESTONE_FAILED_REMINDER_HEADLINE)),
            };
        },
        audit: async (cls = MILESTONE_REMINDER_CLASS) => {
            await flushBoundedAppends();
            const file = path.join(dir, 'injections.jsonl');
            if (!fs.existsSync(file)) return [];
            return fs.readFileSync(file, 'utf8').split('\n').map((line) => line.trim())
                .filter((line) => line !== '').map((line) => JSON.parse(line))
                .filter((row) => row.class === cls);
        },
        acceptCount: async (sid = S1) => (await service.ledger.history(sid)).filter((entry) => entry.kind === 'accept').length,
        ledgerKinds: async (sid = S1) => (await service.ledger.history(sid)).map((entry) => entry.kind),
    };
    return api;
};

const seedState = (sid, {
    stepSeq = 0,
    lastInjectedStep = 0,
    lastInjectedTurn = 0,
    lastInjectedAt = 0,
    pendingReminder = null,
    pendingFailedReminder = false,
    acceptanceFailedWatermark = -1,
} = {}) => ({
    version: 2,
    sessions: {
        [sid]: {
            stepSeq,
            lastInjectedStep,
            lastInjectedTurn,
            lastInjectedAt,
            pendingReminder,
            pendingFailedReminder,
            acceptanceFailedWatermark,
        },
    },
});

// ── 开关表 / 默认值 / 状态行（规则层） ───────────────────────────────────────

test('T-D7 规则层：新类 milestone-reminder 唯一、默认开启、排在 pending-question 之后；状态行无方案版本', () => {
    assert.equal(INJECTION_TOGGLE_CLASSES.filter((one) => one === 'milestone-reminder').length, 1, '★ 类名唯一');
    assert.equal(INJECTION_TOGGLE_CLASSES[INJECTION_TOGGLE_CLASSES.length - 1], 'goal-create-reminder', '★ 末尾追加的是目标创建提醒');
    assert.equal(INJECTION_TOGGLE_CLASSES.indexOf('milestone-reminder'), INJECTION_TOGGLE_CLASSES.indexOf('pending-question') + 1, '★ milestone-reminder 仍紧跟 pending-question（其后是 goal-create-reminder）');
    assert.equal(INJECTION_TOGGLE_DEFAULTS['milestone-reminder'], true, '★ 默认开启');
    for (const one of ['repeat-correction', 'repeat-soft', 'idle-guard', 'round-control', 'subagent-interrupt', 'session-status-line', 'recall', 'closing-list', 'detector-notice', 'unhandled-message', 'task-notice', 'pending-question']) {
        assert.ok(INJECTION_TOGGLE_CLASSES.includes(one), `★ 既有类 ${one} 仍在`);
        assert.equal(INJECTION_TOGGLE_DEFAULTS[one], true, `★ 既有类 ${one} 默认值不变`);
    }
    const line = buildSessionStatusLine({ objective: '目标', done: 1, total: 2, notesOpen: 1, nextStep: '下一步', planVersion: 9 });
    assert.equal(line.includes('方案'), false, '★ 状态行不再带方案版本');
    assert.equal(line.includes('v9'), false);
});

// ── 端到端正向：默认开启、最终回复、统一出口、审计、不自动勾选、不阻断 ────────

test('T-D5 端到端：明确完成句 × 未勾验收 ⇒ 下一 pre-step 注入逐字文案 B + 审计 injected:true + 不自动勾选', async () => {
    const api = boot();
    try {
        await api.declare();
        const acceptsBefore = await api.acceptCount();
        const kindsBefore = await api.ledgerKinds();
        api.reply('已完成：里程碑更新提醒已经接入统一注入出口。', { turn: 1, step: 1, reasoning: '思考：面板收成两列已完成。' });
        const stopping = await api.stopTurn();
        assert.equal(stopping, undefined, '★ turn-stopping 正常返回（不阻断）');
        const { decision, reminders, failedReminders, texts } = await api.step(1);
        assert.equal(reminders.length, 1, `★ 注入恰好一条里程碑提醒（实际 ${JSON.stringify(texts)}）`);
        assert.equal(reminders[0], REMINDER_TEXT, '★ 文案逐字等于文案 B');
        assert.equal(reminders[0].includes(OLD_HARD_ASSERTION), false, '★ 不再出现旧硬断言');
        assert.equal(reminders[0].includes(OLD_ID_LABEL), false, '★ 不拼 milestoneId');
        assert.equal(reminders[0].includes('里程碑更新提醒接入统一注入出口'), false, '★ 不点名条目');
        assert.equal(failedReminders.length, 0);
        assert.ok(Array.isArray(decision?.messages) && decision.messages.length >= 2, '★ pre-step 正常返回 decision（不阻断）');
        // 注入消息是 system 来源、带稳定 id。
        const injected = decision.messages.find((m) => Array.isArray(m?.content) && String(m.content[0]?.text ?? '') === REMINDER_TEXT);
        assert.ok(injected, '★ 提醒消息在 decision.messages 里');
        assert.equal(injected.source?.kind, 'system');
        assert.ok(typeof injected.id === 'string' && injected.id.length > 0, '★ 注入消息带稳定 id');
        // 审计一行 injected:true。
        const rows = await api.audit();
        assert.equal(rows.length, 1, '★ 只有一行 milestone-reminder 审计');
        assert.equal(rows[0].injected, true);
        assert.equal(rows[0].sessionId, S1);
        assert.equal(rows[0].turn, 1);
        assert.equal(rows[0].chars, Array.from(REMINDER_TEXT).length, '★ chars = 文案码点数');
        assert.ok(String(rows[0].reason).includes('命中可能的完成句'), '★ 审计理由说明命中');
        assert.ok(String(rows[0].reason).includes('m1/a1'), '★ 审计理由带未勾项');
        // 不自动勾选、不写 note/欠账。
        assert.equal(await api.acceptCount(), acceptsBefore, '★ accept 记录数不变（不自动勾选）');
        const kindsAfter = await api.ledgerKinds();
        assert.equal(kindsAfter.filter((k) => k === 'accept').length, kindsBefore.filter((k) => k === 'accept').length);
        assert.equal(kindsAfter.includes('note'), false, '★ 提醒不写 note');
        assert.equal(kindsAfter.includes('owe'), false, '★ 提醒不写欠账');
        // 状态文件更新冷却时间并清掉待发。
        const state = api.stateFile();
        assert.equal(state.version, 2);
        assert.equal(state.sessions[S1].stepSeq, 1);
        assert.equal(state.sessions[S1].lastInjectedStep, 1);
        assert.equal(state.sessions[S1].lastInjectedTurn, 1);
        assert.ok(state.sessions[S1].lastInjectedAt > 0);
        assert.equal(state.sessions[S1].pendingReminder, null, '★ 发完清掉待发');
        assert.equal(state.sessions[S1].pendingFailedReminder, false);
        assert.equal(state.sessions[S1].acceptanceFailedWatermark, 0, '★ 首步记下未过水位（无旧未过事件）');
        // 下一步没有新命中也不再注入。
        const next = await api.step(2);
        assert.equal(next.reminders.length, 0, '★ 待发已清，下一步不重复注入');
        assert.equal((await api.audit()).length, 1);
    } finally {
        api.cleanup();
    }
});

test('T-D5 证据来源：reasoning 块与工具输出不触发；正文里的完成句才触发且只匹配正文', async () => {
    // ① 只有 reasoning 含完成句，正文是普通话 ⇒ 不触发。
    let api = boot();
    try {
        await api.declare();
        api.reply('好的，结果在上面。', { turn: 1, step: 1, reasoning: '面板收成两列已完成。里程碑更新提醒已经接入统一注入出口。' });
        await api.stopTurn();
        const { reminders, texts } = await api.step(1);
        assert.equal(reminders.length, 0, `★ reasoning 里的完成句不许触发：${JSON.stringify(texts)}`);
        assert.equal((await api.audit()).length, 0, '★ 无命中不写 milestone-reminder 审计');
        assert.equal(api.stateFile().sessions[S1].pendingReminder, null, '★ 未命中不留待发');
    } finally {
        api.cleanup();
    }
    // ② 非 assistant/message 事件（工具输出）带完成句 ⇒ 不触发。
    api = boot();
    try {
        await api.declare();
        api.otherEvent('tool/result', '面板收成两列已完成。', { sid: S1 });
        api.otherEvent('assistant/tool-result', '里程碑更新提醒已经接入统一注入出口。', { sid: S1 });
        await api.stopTurn();
        const { reminders } = await api.step(1);
        assert.equal(reminders.length, 0, '★ 工具输出不当作最终回复证据');
        assert.equal((await api.audit()).length, 0);
    } finally {
        api.cleanup();
    }
    // ③ 同一条回复里 reasoning 提 m2、正文只说 m1 ⇒ 仍只按正文判定（有命中，发文案 B，不点名）。
    api = boot();
    try {
        await api.declare();
        api.reply('已完成：里程碑更新提醒已经接入统一注入出口。', { turn: 1, step: 1, reasoning: '面板已经收成两列，已完成。' });
        await api.stopTurn();
        const { reminders } = await api.step(1);
        assert.equal(reminders.length, 1);
        assert.equal(reminders[0], REMINDER_TEXT);
    } finally {
        api.cleanup();
    }
    // ④ 同 turn 多步：只保留最后一步正文（step 变化替换旧记录）。
    api = boot();
    try {
        await api.declare();
        api.reply('面板已经收成两列，已完成。', { turn: 1, step: 1 });
        api.reply('已完成：里程碑更新提醒已经接入统一注入出口。', { turn: 1, step: 2 });
        await api.stopTurn();
        const { reminders } = await api.step(1);
        assert.equal(reminders.length, 1);
        assert.equal(reminders[0], REMINDER_TEXT, '★ 只用最终一步正文触发');
    } finally {
        api.cleanup();
    }
    // ⑤ 同 turn 前一步的正文在下一步到来时被替换（旧步骤不残留）。
    api = boot();
    try {
        await api.declare();
        api.reply('面板已经收成两列，已完成。', { turn: 1, step: 1 });
        api.reply('这一步没有完成任何事项。', { turn: 1, step: 2 });
        await api.stopTurn();
        const { reminders } = await api.step(1);
        assert.equal(reminders.length, 0, '★ step 2 已替换 step 1 的记录（旧步骤证据不残留）');
    } finally {
        api.cleanup();
    }
});

test('T-D1 集成：无完成句 / 只有泛词 / 只提已勾项 / 非 active 目标 ⇒ 不注入且无 milestone-reminder 审计', async () => {
    // ① 回复是普通汇报（无完成句）⇒ 不评估。
    let api = boot();
    try {
        await api.declare();
        api.reply('里程碑更新提醒接入统一注入出口还在做。', { turn: 1, step: 1 });
        await api.stopTurn();
        assert.equal((await api.step(1)).reminders.length, 0);
        assert.equal((await api.audit()).length, 0);
    } finally {
        api.cleanup();
    }
    // ② 只有泛词「测试已全绿。」⇒ 无线索共享，不提醒。
    api = boot();
    try {
        await api.declare();
        api.reply('测试已全绿。', { turn: 1, step: 1 });
        await api.stopTurn();
        assert.equal((await api.step(1)).reminders.length, 0);
        assert.equal((await api.audit()).length, 0);
    } finally {
        api.cleanup();
    }
    // ③ m2 已勾，回复只提面板 ⇒ 不提醒已勾项，未勾 m1 无线索。
    api = boot();
    try {
        await api.declare(S1, [{
            kind: 'accept', revision: 1, from: CONTRACT, to: CONTRACT, reason: '勾选', by: 'model',
            accept: { index: 0, text: '面板收成两列', checked: true, evidence: 'e', exitCode: 0 },
        }]);
        api.reply('面板已经收成两列，已完成。', { turn: 1, step: 1 });
        await api.stopTurn();
        assert.equal((await api.step(1)).reminders.length, 0, '★ 已勾项不提醒');
        assert.equal((await api.audit()).length, 0);
    } finally {
        api.cleanup();
    }
    // ④ 非 active：paused / complete / complete-requested pending / waiting-human。
    const inactive = [
        ['paused', { kind: 'pause', state: 'paused', reason: '先停一下' }],
        ['complete', { kind: 'complete', state: 'complete', reason: '目标完成' }],
        ['completion-requested', { kind: 'complete-requested', request: { status: 'pending' }, reason: '申请完成' }],
        ['waiting-human', { kind: 'pause', state: 'paused', reason: '等你拍板：界面只能人来定' }],
    ];
    for (const [label, entry] of inactive) {
        api = boot();
        try {
            await api.declare(S1, [entry]);
            api.reply('已完成：里程碑更新提醒已经接入统一注入出口。', { turn: 1, step: 1 });
            await api.stopTurn();
            const { reminders, texts } = await api.step(1);
            assert.equal(reminders.length, 0, `★ ${label} 目标不提醒：${JSON.stringify(texts)}`);
            assert.equal((await api.audit()).length, 0, `★ ${label} 不写 milestone-reminder 审计`);
        } finally {
            api.cleanup();
        }
    }
});

test('T-D5 无回复记录：turn-stopping 不评估，但不清已有落盘待发（待发不因无记录回合被吞）', async () => {
    const api = boot();
    try {
        await api.declare();
        // 先正常命中并落盘待发（还没有 pre-step 消费它）。
        api.reply('已完成：里程碑更新提醒已经接入统一注入出口。', { turn: 1, step: 1 });
        await api.stopTurn();
        const pending = api.stateFile().sessions[S1].pendingReminder;
        assert.ok(pending && typeof pending === 'object', '★ 命中后待发落盘');
        assert.equal(pending.step, 0);
        assert.equal(pending.turn, 1);
        assert.ok(pending.at > 0);
        // 同 turn 又来一次 turn-stopping，这次没有新的最终回复记录 ⇒ 不评估，但待发保留。
        await api.stopTurn();
        assert.deepEqual(api.stateFile().sessions[S1].pendingReminder, pending, '★ 无回复记录的回合不清待发');
        const first = await api.step(1);
        assert.equal(first.reminders.length, 1, '★ 下一次 pre-step 仍把待发发出去');
        assert.equal(first.reminders[0], REMINDER_TEXT);
        assert.equal(api.stateFile().sessions[S1].pendingReminder, null, '★ 发完清掉');
        const again = await api.step(1);
        assert.equal(again.reminders.length, 0, '★ 发过一次后不重复');
        // 对照：重新喂回复后可以正常命中；此刻距上次注入仍冷却 ⇒ 新命中重新落盘待发（不丢）。
        api.reply('已完成：里程碑更新提醒已经接入统一注入出口。', { turn: 2, step: 1 });
        await api.stopTurn();
        const newPending = api.stateFile().sessions[S1].pendingReminder;
        assert.ok(newPending && typeof newPending === 'object', '★ 新命中重新置待发');
        assert.equal(newPending.turn, 2);
        const second = await api.step(2);
        assert.equal(second.reminders.length, 0, '★ 冷却中不立即注入');
        assert.deepEqual(api.stateFile().sessions[S1].pendingReminder, newPending, '★ 待发保留等冷却期满');
    } finally {
        api.cleanup();
    }
});

// ── 双冷却边界 ───────────────────────────────────────────────────────────────

test('T-D5 边界：23 步挡（待发保留）/ 24 步放行（发一次并清零）', async () => {
    // currentStep=123（seed stepSeq=122），turn=20，lastInjectedStep=100,lastInjectedTurn=10 ⇒ 23 步 < 24 挡。
    let api = boot({ state: seedState(S1, { stepSeq: 122, lastInjectedStep: 100, lastInjectedTurn: 10, lastInjectedAt: 900 }) });
    try {
        await api.declare();
        api.reply('已完成：里程碑更新提醒已经接入统一注入出口。', { turn: 20, step: 1 });
        await api.stopTurn();
        const { reminders } = await api.step(20);
        assert.equal(reminders.length, 0, '★ 步差 23 < 24 ⇒ 冷却中不注入');
        assert.equal((await api.audit()).length, 0, '★ 冷却挡下不写审计行');
        const state = api.stateFile().sessions[S1];
        assert.equal(state.stepSeq, 123, '★ 步数仍自增并落盘');
        assert.equal(state.lastInjectedStep, 100, '★ 冷却中不更新上次注入');
        assert.ok(state.pendingReminder && typeof state.pendingReminder === 'object', '★ 冷却中待发仍保留（不再取走即删）');
        // 再推进 1 步：stepSeq=124, turn 仍 20 ⇒ 冷却满足 ⇒ 注入一次并清零。
        const ready = await api.step(20);
        assert.equal(ready.reminders.length, 1, '★ 步差 24 且 turn 差 10 ⇒ 放行注入');
        assert.equal(ready.reminders[0], REMINDER_TEXT);
        const rows = await api.audit();
        assert.equal(rows.length, 1);
        assert.equal(rows[0].injected, true);
        assert.equal(rows[0].turn, 20);
        const after = api.stateFile().sessions[S1];
        assert.equal(after.lastInjectedStep, 124);
        assert.equal(after.lastInjectedTurn, 20);
        assert.ok(after.lastInjectedAt > 900);
        assert.equal(after.pendingReminder, null, '★ 发完清零');
    } finally {
        api.cleanup();
    }
    // currentStep=124（seed stepSeq=123），turn=20 ⇒ 24 步且 turn 差 10 ⇒ 放行。
    api = boot({ state: seedState(S1, { stepSeq: 123, lastInjectedStep: 100, lastInjectedTurn: 10, lastInjectedAt: 900 }) });
    try {
        await api.declare();
        api.reply('已完成：里程碑更新提醒已经接入统一注入出口。', { turn: 20, step: 1 });
        await api.stopTurn();
        const { reminders } = await api.step(20);
        assert.equal(reminders.length, 1, '★ 步差 24 且 turn 差 10 ⇒ 放行注入');
        assert.equal(reminders[0], REMINDER_TEXT);
        assert.equal(api.stateFile().sessions[S1].pendingReminder, null);
    } finally {
        api.cleanup();
    }
});

test('T-D5 边界：3 turn 挡（待发保留）/ 4 turn 放行（步差足够）', async () => {
    // currentStep=200（seed stepSeq=199），turn=13，lastInjected=(100,10) ⇒ turn 差 3 挡。
    let api = boot({ state: seedState(S1, { stepSeq: 199, lastInjectedStep: 100, lastInjectedTurn: 10, lastInjectedAt: 900 }) });
    try {
        await api.declare();
        api.reply('面板已经收成两列，已完成。', { turn: 13, step: 1 });
        await api.stopTurn();
        assert.equal((await api.step(13)).reminders.length, 0, '★ turn 差 3 < 4 ⇒ 即使步差 100 也不注入');
        assert.equal((await api.audit()).length, 0);
        assert.ok(api.stateFile().sessions[S1].pendingReminder, '★ 待发保留');
        // 下一步 turn=14 ⇒ 差 4 且步差足够 ⇒ 放行。
        const ready = await api.step(14);
        assert.equal(ready.reminders.length, 1, '★ turn 差 4 且步差足够 ⇒ 放行注入');
        assert.equal(ready.reminders[0], REMINDER_TEXT);
        assert.equal(api.stateFile().sessions[S1].pendingReminder, null);
    } finally {
        api.cleanup();
    }
    // 独立验证 turn=14 直接放行。
    api = boot({ state: seedState(S1, { stepSeq: 199, lastInjectedStep: 100, lastInjectedTurn: 10, lastInjectedAt: 900 }) });
    try {
        await api.declare();
        api.reply('面板已经收成两列，已完成。', { turn: 14, step: 1 });
        await api.stopTurn();
        const { reminders } = await api.step(14);
        assert.equal(reminders.length, 1, '★ turn 差 4 且步差 100 ⇒ 放行注入');
        assert.equal(reminders[0], REMINDER_TEXT);
        assert.equal((await api.audit())[0].injected, true);
        assert.equal(api.stateFile().sessions[S1].lastInjectedTurn, 14);
        assert.equal(api.stateFile().sessions[S1].lastInjectedStep, 200);
    } finally {
        api.cleanup();
    }
});

test('T-D5 边界：上次注入在第 t turn ⇒ t+1/t+2/t+3 不注入（步差足够、待发保留），最早 t+4 注入一次', async () => {
    // lastInjectedTurn=10, lastInjectedStep=1；seed stepSeq=99 ⇒ 步差从 100 起远超 24。
    const api = boot({ state: seedState(S1, { stepSeq: 99, lastInjectedStep: 1, lastInjectedTurn: 10, lastInjectedAt: 900 }) });
    try {
        await api.declare();
        for (const turn of [11, 12, 13]) {
            api.reply('面板已经收成两列，已完成。', { turn, step: 1 });
            await api.stopTurn();
            const { reminders } = await api.step(turn);
            assert.equal(reminders.length, 0, `★ t+${turn - 10} 不注入（turn 差 ${turn - 10} < 4）`);
            assert.equal((await api.audit()).length, 0, `★ t+${turn - 10} 无审计行`);
            assert.ok(api.stateFile().sessions[S1].pendingReminder, `★ t+${turn - 10} 待发仍保留`);
        }
        // t+4：步差早已 ≥24 ⇒ 放行（无需新的完成句，待发到期就发）。
        const { reminders } = await api.step(14);
        assert.equal(reminders.length, 1, '★ t+4 且步差 ≥24 ⇒ 最早在 t+4 注入');
        assert.equal(reminders[0], REMINDER_TEXT);
        const rows = await api.audit();
        assert.equal(rows.length, 1);
        assert.equal(rows[0].turn, 14);
        assert.equal(rows[0].injected, true);
        assert.equal(api.stateFile().sessions[S1].pendingReminder, null);
        // t+5 没有新命中 ⇒ 不再重复。
        assert.equal((await api.step(15)).reminders.length, 0);
        assert.equal((await api.audit()).length, 1);
    } finally {
        api.cleanup();
    }
});

// ── 冷却中命中不再丢：待发保留到冷却期满发一次 ────────────────────────────────

test('T-D6 冷却中命中不丢：待发保留、冷却只延后、到期注入一次并清零、无第二条审计', async () => {
    // 先在 (step 100, turn 10) 实际注入一次：seed lastInjected=(50,1), stepSeq=99 ⇒ current (100,10) 不冷却。
    const api = boot({ state: seedState(S1, { stepSeq: 99, lastInjectedStep: 50, lastInjectedTurn: 1, lastInjectedAt: 500 }) });
    try {
        await api.declare();
        api.reply('已完成：里程碑更新提醒已经接入统一注入出口。', { turn: 10, step: 1 });
        await api.stopTurn();
        const first = await api.step(10);
        assert.equal(first.reminders.length, 1, '★ 第一次注入成功');
        assert.equal(first.reminders[0], REMINDER_TEXT);
        assert.equal((await api.audit()).length, 1);
        assert.equal(api.stateFile().sessions[S1].lastInjectedStep, 100);
        assert.equal(api.stateFile().sessions[S1].lastInjectedTurn, 10);
        assert.equal(api.stateFile().sessions[S1].pendingReminder, null);

        // 冷却中（turn 11、步差 1）来了新完成句 ⇒ 落盘待发，不注入、不写审计、不丢。
        api.reply('面板已经收成两列，已完成。', { turn: 11, step: 1 });
        await api.stopTurn();
        const cooled = await api.step(11);
        assert.equal(cooled.reminders.length, 0, '★ 冷却中不注入');
        assert.equal((await api.audit()).length, 1, '★ 冷却中不写审计行');
        let state = api.stateFile().sessions[S1];
        assert.equal(state.stepSeq, 101);
        assert.ok(state.pendingReminder && typeof state.pendingReminder === 'object', '★ 冷却中待发落盘保留');
        assert.equal(state.lastInjectedStep, 100, '★ 冷却中不更新上次注入');
        assert.deepEqual(state.pendingReminder, { at: state.pendingReminder.at, step: 100, turn: 11 }, '★ 待发记录首次命中时的轮次/步数');

        // 不再有新完成句，仅把步数推进到 ≥124 且 turn 推到 14：在此之前保留待发，不提前发。
        for (let i = 0; i < 22; i += 1) {
            const turn = i < 3 ? 11 : 14;
            const stepped = await api.step(turn);
            assert.equal(stepped.reminders.length, 0, `★ 第 ${i + 1} 次推进仍在冷却（stepSeq=${api.stateFile().sessions[S1].stepSeq} turn=${turn}）`);
            assert.equal((await api.audit()).length, 1, '★ 未到冷却不写审计');
            assert.ok(api.stateFile().sessions[S1].pendingReminder, '★ 待发一直在，不丢');
        }
        state = api.stateFile().sessions[S1];
        assert.equal(state.stepSeq, 123, `★ 已推进到 123 步（实际 ${state.stepSeq}）`);
        // 再推进 1 步：stepSeq=124、turn=14 ⇒ 步差 24 AND turn 差 4 ⇒ 到期发一次并清零。
        const ready = await api.step(14);
        assert.equal(ready.reminders.length, 1, '★ 冷却期满：待发注入一次');
        assert.equal(ready.reminders[0], REMINDER_TEXT, '★ 用当前待发文案（不点名）');
        const rows = await api.audit();
        assert.equal(rows.length, 2, '★ 审计多出到期注入的一行');
        assert.equal(rows[1].injected, true);
        assert.equal(rows[1].turn, 14);
        state = api.stateFile().sessions[S1];
        assert.equal(state.stepSeq, 124);
        assert.equal(state.lastInjectedStep, 124);
        assert.equal(state.lastInjectedTurn, 14);
        assert.equal(state.pendingReminder, null, '★ 发完才清');
        // 之后没有新命中 ⇒ 不再补发、无第三条审计。
        for (const turn of [15, 16, 17]) {
            const stepped = await api.step(turn);
            assert.equal(stepped.reminders.length, 0, `★ turn ${turn} 没有新命中 ⇒ 不重复注入`);
        }
        assert.equal((await api.audit()).length, 2, '★ 审计仍只有两次注入');
        assert.equal(await api.acceptCount(), 0, '★ 全程不自动勾选');
    } finally {
        api.cleanup();
    }
});

test('T-D6 同一会话最多一条待发：多次命中只保留首次命中标记、一次 pre-step 最多注入一条', async () => {
    const api = boot();
    try {
        await api.declare();
        // 第一次评估命中 m1。
        api.reply('已完成：里程碑更新提醒已经接入统一注入出口。', { turn: 1, step: 1 });
        await api.stopTurn();
        const firstPending = api.stateFile().sessions[S1].pendingReminder;
        assert.ok(firstPending && typeof firstPending === 'object');
        // 同 turn 第二次评估命中 m2：待发已存在 ⇒ 不覆盖首次命中标记、不叠队列。
        api.reply('面板已经收成两列，已完成。', { turn: 1, step: 2 });
        await api.stopTurn();
        assert.deepEqual(api.stateFile().sessions[S1].pendingReminder, firstPending, '★ 待发只留一条、保留首次命中标记');
        const { reminders } = await api.step(1);
        assert.equal(reminders.length, 1, '★ 只注入一条提醒（不叠队列）');
        assert.equal(reminders[0], REMINDER_TEXT);
        assert.equal((await api.audit()).length, 1);
        assert.equal(api.stateFile().sessions[S1].pendingReminder, null);
    } finally {
        api.cleanup();
    }
});

// ── 开关关闭仍审计 ───────────────────────────────────────────────────────────

test('T-D7 开关关掉：不注入但审计 injected:false/chars:0/reason 含开关说明并清待发；不更新冷却；重开后按上次实际注入算冷却', async () => {
    const api = boot();
    try {
        api.writeToggles({ 'milestone-reminder': false });
        await api.declare();
        // 第 1 次匹配。
        api.reply('已完成：里程碑更新提醒已经接入统一注入出口。', { turn: 1, step: 1 });
        await api.stopTurn();
        const first = await api.step(1);
        assert.equal(first.reminders.length, 0, '★ 关掉后不注入提醒');
        let rows = await api.audit();
        assert.equal(rows.length, 1, '★ 关掉也要留一行审计');
        assert.equal(rows[0].injected, false);
        assert.equal(rows[0].chars, 0);
        assert.equal(rows[0].class, 'milestone-reminder');
        assert.equal(rows[0].sessionId, S1);
        assert.equal(rows[0].turn, 1);
        assert.ok(String(rows[0].reason).includes('该类注入被设置页开关关掉'), '★ reason 末尾含开关说明');
        assert.ok(String(rows[0].reason).includes('命中可能的完成句'), '★ reason 说明命中');
        let state = api.stateFile();
        assert.equal((state.sessions[S1]?.lastInjectedStep ?? 0), 0, '★ 关掉导致 injected:false 不更新冷却步');
        assert.equal((state.sessions[S1]?.lastInjectedTurn ?? 0), 0);
        assert.equal(state.sessions[S1].pendingReminder, null, '★ 开关关掉走完出口后清掉待发（不攒着以后突然发）');

        // 关掉期间再次匹配（turn 2）⇒ 又一次审计 false，不注入，再次清待发。
        api.reply('面板已经收成两列，已完成。', { turn: 2, step: 1 });
        await api.stopTurn();
        assert.ok(api.stateFile().sessions[S1].pendingReminder, '★ 新命中重新置待发');
        const second = await api.step(2);
        assert.equal(second.reminders.length, 0);
        assert.equal(api.stateFile().sessions[S1].pendingReminder, null, '★ 关掉时清掉待发');
        rows = await api.audit();
        assert.equal(rows.length, 2, '★ 关掉期间多次匹配可多次审计 false');
        assert.equal(rows.every((row) => row.injected === false && row.chars === 0), true);
        assert.equal(rows[1].reason.includes('m2'), true);

        // 重新打开 ⇒ 按上次实际注入（从未注入）算冷却 ⇒ 立即可注入。
        api.writeToggles({ 'milestone-reminder': true });
        api.reply('面板已经收成两列，已完成。', { turn: 3, step: 1 });
        await api.stopTurn();
        const third = await api.step(3);
        assert.equal(third.reminders.length, 1, '★ 重新打开后（从未实际注入）有匹配即注入');
        assert.equal(third.reminders[0], REMINDER_TEXT);
        rows = await api.audit();
        assert.equal(rows.length, 3);
        assert.equal(rows[2].injected, true);
        assert.equal(rows[2].turn, 3);
        assert.ok(rows[2].chars > 0);
        state = api.stateFile();
        assert.equal(state.sessions[S1].lastInjectedStep, 3);
        assert.equal(state.sessions[S1].lastInjectedTurn, 3);
        assert.equal(state.sessions[S1].pendingReminder, null);

        // 再次关掉，新匹配 → 冷却中先保留待发、不写审计、不覆盖上次实际注入的冷却；
        // 随后立即打开（同 turn 下一模型步仍不满足双冷却）→ 仍冷却、待发继续保留。
        api.writeToggles({ 'milestone-reminder': false });
        api.reply('已完成：里程碑更新提醒已经接入统一注入出口。', { turn: 4, step: 1 });
        await api.stopTurn();
        assert.equal((await api.step(4)).reminders.length, 0);
        state = api.stateFile();
        assert.equal(state.sessions[S1].lastInjectedStep, 3, '★ false 不改写上次实际注入步');
        assert.equal(state.sessions[S1].lastInjectedTurn, 3, '★ false 不改写上次实际注入 turn');
        assert.ok(state.sessions[S1].pendingReminder, '★ 冷却中命中保留待发（还没走到注入出口）');
        assert.equal((await api.audit()).length, 3, '★ 冷却中不写审计（哪怕开关关着）');
        api.writeToggles({});
        const stillCooling = await api.step(5);
        assert.equal(stillCooling.reminders.length, 0, '★ 重新打开后按上次实际注入 (3,3) 算冷却：仍冷却中');
        assert.equal(api.stateFile().sessions[S1].lastInjectedTurn, 3);
        assert.deepEqual(api.stateFile().sessions[S1].pendingReminder, state.sessions[S1].pendingReminder, '★ 待发在冷却中保留');
    } finally {
        api.cleanup();
    }
});

// ── 状态文件 / 多会话隔离 / 重启续算 / 旧 v1 / 损坏降级 ────────────────────────

test('T-D8 状态文件形状 v2 + 同 stateDir 两会话各自注入互不影响冷却', async () => {
    const api = boot();
    try {
        await api.declare(S1);
        await api.declare(S2);
        // 会话 A：pre-step（步 1）→ 捕获 → pre-step（步 2）注入。
        await api.step(1, { sid: S1 });
        api.reply('已完成：里程碑更新提醒已经接入统一注入出口。', { sid: S1, turn: 1, step: 1 });
        await api.stopTurn(S1);
        const a = await api.step(1, { sid: S1 });
        assert.equal(a.reminders.length, 1, '★ 会话 A 注入');
        assert.equal(a.reminders[0], REMINDER_TEXT);

        // 会话 B（独立会话）：自己的 stepSeq 从 1 起，不受 A 的冷却影响。
        const b0 = await api.step(1, { sid: S2 });
        assert.equal(b0.reminders.length, 0);
        api.reply('面板已经收成两列，已完成。', { sid: S2, turn: 1, step: 1 });
        await api.stopTurn(S2);
        const b = await api.step(1, { sid: S2 });
        assert.equal(b.reminders.length, 1, '★ 会话 B 独立注入（不受 A 冷却影响）');
        assert.equal(b.reminders[0], REMINDER_TEXT);

        // 状态文件形状：固定白名单键、两会话各一条。
        const raw = JSON.parse(fs.readFileSync(path.join(api.dir, MILESTONE_REMINDER_STATE_FILE), 'utf8'));
        assert.deepEqual(Object.keys(raw).sort(), ['sessions', 'version']);
        assert.equal(raw.version, 2);
        assert.deepEqual(Object.keys(raw.sessions).sort(), [S1, S2].sort());
        for (const sid of [S1, S2]) {
            assert.deepEqual(
                Object.keys(raw.sessions[sid]).sort(),
                ['acceptanceFailedWatermark', 'lastInjectedAt', 'lastInjectedStep', 'lastInjectedTurn', 'pendingFailedReminder', 'pendingReminder', 'stepSeq'],
            );
            for (const key of ['acceptanceFailedWatermark', 'lastInjectedAt', 'lastInjectedStep', 'lastInjectedTurn', 'stepSeq']) {
                const value = raw.sessions[sid][key];
                assert.equal(typeof value, 'number', `★ ${key} 是数字`);
                assert.ok(Number.isFinite(value) && value >= 0, `★ ${key} 非负有限`);
            }
            assert.equal(raw.sessions[sid].pendingReminder, null);
            assert.equal(raw.sessions[sid].pendingFailedReminder, false);
        }
        assert.equal(raw.sessions[S1].stepSeq, 2);
        assert.equal(raw.sessions[S2].stepSeq, 2);
        assert.equal(raw.sessions[S1].lastInjectedStep, 2);
        assert.equal(raw.sessions[S2].lastInjectedStep, 2);
        assert.notEqual(raw.sessions[S1].lastInjectedAt, 0);

        // 审计两行各自 sessionId 正确。
        const rows = await api.audit();
        assert.deepEqual(rows.map((row) => row.sessionId).sort(), [S1, S2].sort());

        // A 的下一轮仍在冷却（新证据保留待发、不注入），不影响 B 也不受 B 影响。
        api.reply('面板已经收成两列，已完成。', { sid: S1, turn: 2, step: 1 });
        await api.stopTurn(S1);
        assert.equal((await api.step(2, { sid: S1 })).reminders.length, 0, '★ A 仍冷却中');
        assert.ok(api.stateFile().sessions[S1].pendingReminder, '★ A 的冷却中命中落盘待发');
        // B 也在冷却中。
        api.reply('已完成：里程碑更新提醒已经接入统一注入出口。', { sid: S2, turn: 2, step: 1 });
        await api.stopTurn(S2);
        assert.equal((await api.step(2, { sid: S2 })).reminders.length, 0, '★ B 也按自己的上次注入冷却');
        const after = api.stateFile();
        assert.equal(after.sessions[S1].lastInjectedTurn, 1);
        assert.equal(after.sessions[S2].lastInjectedTurn, 1);
        assert.ok(after.sessions[S1].pendingReminder);
        assert.ok(after.sessions[S2].pendingReminder);
    } finally {
        api.cleanup();
    }
});

test('T-D8 重新 apply：stepSeq 续算、冷却保留、待发跨重启保留并在到期后注入一次；损坏状态降级不抛', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ms-reminder-restart-'));
    try {
        // ── 第一次挂载：A 会话做 3 次 pre-step（无候选）⇒ stepSeq=3；B 会话实际注入一次。
        let { ctx, handlers } = makectx();
        let api = makeApi(dir, handlers, apply(ctx, { stateDir: dir }));
        await api.declare(S1);
        await api.declare(S2);
        await api.step(1, { sid: S1 });
        await api.step(2, { sid: S1 });
        await api.step(3, { sid: S1 });
        assert.equal(api.stateFile().sessions[S1].stepSeq, 3);
        api.reply('已完成：里程碑更新提醒已经接入统一注入出口。', { sid: S2, turn: 1, step: 1 });
        await api.stopTurn(S2);
        assert.equal((await api.step(1, { sid: S2 })).reminders.length, 1);
        let beforeRestart = api.stateFile();
        assert.equal(beforeRestart.sessions[S2].lastInjectedStep, 1);
        assert.equal(beforeRestart.sessions[S2].lastInjectedTurn, 1);

        // ── 重新 apply（同一 dir、全新 ctx/handlers）：stepSeq 续算，不重置。
        ({ ctx, handlers } = makectx());
        api = makeApi(dir, handlers, apply(ctx, { stateDir: dir }));
        const resumed = await api.step(4, { sid: S1 });
        assert.equal(resumed.reminders.length, 0);
        assert.equal(api.stateFile().sessions[S1].stepSeq, 4, '★★ 重新 apply 后 stepSeq 从上一次的值续算（4，不是 1）');
        assert.equal(api.stateFile().sessions[S1].lastInjectedStep, 0);

        // ── 重启后冷却仍生效：S2 在 turn 2 有新完成句，但上次注入 (1,1) 仍冷却 ⇒ 不注入、待发落盘。
        api.reply('面板已经收成两列，已完成。', { sid: S2, turn: 2, step: 1 });
        await api.stopTurn(S2);
        const cooled = await api.step(2, { sid: S2 });
        assert.equal(cooled.reminders.length, 0, '★ 重启不丢冷却记录（上次注入 step=1,turn=1）');
        assert.equal(api.stateFile().sessions[S2].stepSeq, 2, '★ S2 步数从 1 续算到 2');
        assert.equal(api.stateFile().sessions[S2].lastInjectedStep, 1);
        assert.ok(api.stateFile().sessions[S2].pendingReminder, '★ 冷却中命中落盘待发');

        // ── 再次重启：待发标记仍在（跨重启保留）。
        beforeRestart = api.stateFile();
        ({ ctx, handlers } = makectx());
        api = makeApi(dir, handlers, apply(ctx, { stateDir: dir }));
        const afterSecondBoot = api.stateFile();
        assert.deepEqual(afterSecondBoot.sessions[S2].pendingReminder, beforeRestart.sessions[S2].pendingReminder, '★★ 重启后待发还在');
        // 推进步数/轮次到冷却期满：lastInjected=(1,1)，current 需 step≥25 且 turn≥5。
        for (let stepSeq = 3; stepSeq <= 24; stepSeq += 1) {
            const stepped = await api.step(5, { sid: S2 });
            assert.equal(stepped.reminders.length, 0, `★ 重启后冷却中（stepSeq=${stepSeq}）不注入`);
            assert.ok(api.stateFile().sessions[S2].pendingReminder, '★ 待发跨步保留');
        }
        const ready = await api.step(5, { sid: S2 });
        assert.equal(ready.reminders.length, 1, '★★ 重启后待发到期注入一次');
        assert.equal(ready.reminders[0], REMINDER_TEXT);
        const finalState = api.stateFile().sessions[S2];
        assert.equal(finalState.stepSeq, 25);
        assert.equal(finalState.lastInjectedStep, 25);
        assert.equal(finalState.lastInjectedTurn, 5);
        assert.equal(finalState.pendingReminder, null, '★ 到期发一次后清零');
        const rows = await api.audit();
        assert.equal(rows.length, 2, '★ 审计：重启前一次 + 重启后到期一次');
        assert.equal(rows[1].sessionId, S2);
        assert.equal(rows[1].turn, 5);
        assert.equal(rows[1].injected, true);
        // 不再重复。
        assert.equal((await api.step(6, { sid: S2 })).reminders.length, 0);
        assert.equal((await api.audit()).length, 2);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }

    // ── 损坏的状态文件：降级为空状态（v2），不抛、可正常评估注入。
    const badDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ms-reminder-corrupt-'));
    try {
        fs.writeFileSync(path.join(badDir, MILESTONE_REMINDER_STATE_FILE), '{not valid json', 'utf8');
        const { ctx, handlers } = makectx();
        const api = makeApi(badDir, handlers, apply(ctx, { stateDir: badDir }));
        await api.declare(S1);
        api.reply('面板已经收成两列，已完成。', { turn: 1, step: 1 });
        await api.stopTurn();
        const { reminders } = await api.step(1);
        assert.equal(reminders.length, 1, '★ 损坏状态降级后仍可正常评估与注入（从 step 1 重新开始）');
        assert.equal(reminders[0], REMINDER_TEXT);
        const state = api.stateFile();
        assert.equal(state.version, 2);
        assert.equal(state.sessions[S1].stepSeq, 1);
        assert.equal(state.sessions[S1].lastInjectedStep, 1);
        assert.equal(state.sessions[S1].lastInjectedTurn, 1);
        assert.equal(state.sessions[S1].pendingReminder, null);
    } finally {
        fs.rmSync(badDir, { recursive: true, force: true });
    }
});

test('T-D8 旧 v1 状态可读：老字段保留、新字段默认无待发、不因升级补提醒', async () => {
    const api = boot({
        state: {
            version: 1,
            sessions: { [S1]: { stepSeq: 122, lastInjectedStep: 100, lastInjectedTurn: 10, lastInjectedAt: 900 } },
        },
    });
    try {
        await api.declare();
        // 第 1 步没有命中：不应因升级而冒出待发/大额提醒。
        const first = await api.step(20);
        assert.equal(first.reminders.length, 0);
        assert.equal(first.failedReminders.length, 0);
        assert.equal((await api.audit()).length, 0);
        let state = api.stateFile();
        assert.equal(state.version, 2, '★ 写回时升到 v2');
        assert.equal(state.sessions[S1].stepSeq, 123, '★ 老 stepSeq 续算');
        assert.equal(state.sessions[S1].lastInjectedStep, 100, '★ 老冷却步保留');
        assert.equal(state.sessions[S1].lastInjectedTurn, 10, '★ 老冷却 turn 保留');
        assert.equal(state.sessions[S1].lastInjectedAt, 900, '★ 老注入时刻保留');
        assert.equal(state.sessions[S1].pendingReminder, null, '★ 新字段默认没有待发');
        assert.equal(state.sessions[S1].pendingFailedReminder, false);
        assert.equal(state.sessions[S1].acceptanceFailedWatermark, 0, '★ 首步记下旧账水位');
        // 之后命中：按老冷却 (100,10) 算，step 124 / turn 20 ⇒ 放行一次。
        api.reply('已完成：里程碑更新提醒已经接入统一注入出口。', { turn: 20, step: 1 });
        await api.stopTurn();
        const ready = await api.step(20);
        assert.equal(ready.reminders.length, 1, '★ 旧 v1 冷却记录仍生效并正常注入一次');
        assert.equal(ready.reminders[0], REMINDER_TEXT);
        state = api.stateFile();
        assert.equal(state.sessions[S1].lastInjectedStep, 124);
        assert.equal(state.sessions[S1].pendingReminder, null);
    } finally {
        api.cleanup();
    }
});

// ── 待发失格清理 ─────────────────────────────────────────────────────────────

test('待发失格清理：目标 paused / complete / 待确认完成 / 等拍板 / 全部勾完 ⇒ 清掉待发、不注入、无审计', async () => {
    const acceptM1A1 = {
        kind: 'accept', revision: 1, at: 3100, from: CONTRACT, to: CONTRACT, reason: '勾 a1', by: 'model',
        accept: {
            index: 0, checked: true, text: '里程碑更新提醒接入统一注入出口',
            acceptance: 'a1', acceptanceText: '里程碑更新提醒', milestone: 'a1', milestoneText: '里程碑更新提醒',
            evidence: 'e', exitCode: 0,
        },
    };
    const acceptM2 = {
        kind: 'accept', revision: 1, at: 3200, from: CONTRACT, to: CONTRACT, reason: '勾 m2', by: 'model',
        accept: { index: 0, checked: true, text: '面板收成两列', evidence: 'e', exitCode: 0 },
    };
    const cases = [
        ['paused', [{ kind: 'pause', state: 'paused', reason: '先停一下' }]],
        ['complete', [{ kind: 'complete', state: 'complete', reason: '目标完成' }]],
        ['completion-requested', [{ kind: 'complete-requested', request: { status: 'pending' }, reason: '申请完成' }]],
        ['waiting-human', [{ kind: 'pause', state: 'paused', reason: '等你拍板：界面只能人来定' }]],
        ['all-done', [acceptM1A1, acceptM2]],
    ];
    for (const [label, entries] of cases) {
        const api = boot();
        try {
            await api.declare();
            api.reply('已完成：里程碑更新提醒已经接入统一注入出口。', { turn: 1, step: 1 });
            await api.stopTurn();
            assert.ok(api.stateFile().sessions[S1].pendingReminder, `★ ${label}：先有待发落盘`);
            for (const entry of entries) {
                await api.append(S1, { revision: 1, at: 3000, ...entry });
            }
            const { reminders, failedReminders, texts } = await api.step(1);
            assert.equal(reminders.length, 0, `★ ${label}：目标失格 ⇒ 不补发旧提醒：${JSON.stringify(texts)}`);
            assert.equal(failedReminders.length, 0);
            assert.equal((await api.audit()).length, 0, `★ ${label}：失格清理不写注入审计`);
            assert.equal(api.stateFile().sessions[S1].pendingReminder, null, `★ ${label}：失格后待发清掉`);
            // 之后即便目标恢复/新命中，也不会把旧待发补出来；只有新命中才重新置待发。
            const next = await api.step(2);
            assert.equal(next.reminders.length, 0, `★ ${label}：旧待发不复活`);
        } finally {
            api.cleanup();
        }
    }
});

// ── 未过提醒（一次性、水位、旧账本不补） ─────────────────────────────────────

test('未过提醒：新 reject 后下一个模型步注入一次逐字文案（共用 class milestone-reminder，不按冷却卡），无新事件不重复', async () => {
    // 种下冷却中的状态：里程碑提醒会因冷却被挡，但未过提醒不受冷却限制。
    const api = boot({ state: seedState(S1, { stepSeq: 99, lastInjectedStep: 99, lastInjectedTurn: 10, lastInjectedAt: 900 }) });
    try {
        await api.declare();
        const bootStep = await api.step(11);
        assert.equal(bootStep.reminders.length, 0);
        assert.equal(bootStep.failedReminders.length, 0);
        let state = api.stateFile().sessions[S1];
        assert.equal(state.acceptanceFailedWatermark, 0, '★ 首次遇到旧账本先记水位（当前 0 条）');
        assert.equal(state.pendingFailedReminder, false);

        // 追加一条验收被拒（reject）。
        await api.append(S1, rejectEntry(5000));
        const kindsBefore = await api.ledgerKinds();
        const acceptsBefore = await api.acceptCount();
        // 下一个模型步（turn 12）：即使里程碑提醒冷却中，未过提醒也注入一次。
        const afterReject = await api.step(12);
        assert.equal(afterReject.failedReminders.length, 1, '★ 新 reject 后的下一个模型步有 1 次未过提醒');
        assert.equal(afterReject.failedReminders[0], FAILED_TEXT, '★ 未过提醒文案逐字');
        assert.equal(afterReject.failedReminders[0].includes('你刚才的验收没有通过（被拒或未评审）'), true);
        assert.equal(afterReject.reminders.length, 0, '★ 里程碑更新提醒仍按自己的冷却被挡');
        const rows = await api.audit();
        assert.equal(rows.length, 1, '★ 未过提醒写一行注入审计');
        assert.equal(rows[0].class, 'milestone-reminder', '★ 共用 class "milestone-reminder"');
        assert.equal(rows[0].injected, true);
        assert.equal(rows[0].turn, 12);
        assert.equal(rows[0].chars, Array.from(FAILED_TEXT).length);
        assert.ok(String(rows[0].reason).includes('验收未过提醒'));
        state = api.stateFile().sessions[S1];
        assert.equal(state.acceptanceFailedWatermark, 1, '★ 水位推进到 1');
        assert.equal(state.pendingFailedReminder, false, '★ 注入后清掉未过待提醒');
        assert.equal(state.lastInjectedStep, 99, '★ 未过提醒不更新里程碑更新提醒的冷却步');
        assert.equal(state.lastInjectedTurn, 10, '★ 未过提醒不更新里程碑更新提醒的冷却 turn');
        // 不自动勾选、不改账本里与验收有关的条目（除了我们自己追加的 reject）。
        assert.equal(await api.acceptCount(), acceptsBefore, '★ 不自动勾选');
        const significantKinds = (kinds) => kinds.filter((k) => ['declare', 'amend', 'accept', 'reject', 'owe', 'note', 'settle'].includes(k));
        assert.deepEqual(significantKinds(await api.ledgerKinds()), significantKinds(kindsBefore), '★ 未过提醒本身不写验收相关账本');

        // 没有新未过事件的下一个模型步：不再提。
        const quietStep = await api.step(13);
        assert.equal(quietStep.failedReminders.length, 0, '★ 无新未过事件不重复');
        assert.equal((await api.audit()).length, 1, '★ 不写第二条审计');

        // 再出现一次新的未过事件（另一条 reject）⇒ 重新提醒一次。
        await api.append(S1, rejectEntry(5100));
        const secondReject = await api.step(14);
        assert.equal(secondReject.failedReminders.length, 1, '★ 新的未过事件重新提醒一次');
        assert.equal(secondReject.failedReminders[0], FAILED_TEXT);
        state = api.stateFile().sessions[S1];
        assert.equal(state.acceptanceFailedWatermark, 2);
        assert.equal(state.pendingFailedReminder, false);
        assert.equal((await api.step(15)).failedReminders.length, 0, '★ 之后再次安静');
        assert.equal((await api.audit()).length, 2);
    } finally {
        api.cleanup();
    }
});

test('未过提醒：验收相关 owe（reviewer-down: / milestone-lock:）触发一次；无关欠账 / 非验收条目不算未过事件', async () => {
    const api = boot();
    try {
        await api.declare();
        await api.step(1);
        assert.equal(api.stateFile().sessions[S1].acceptanceFailedWatermark, 0);

        // ① 验收员未评审欠账（reviewer-down:）⇒ 触发一次。
        await api.append(S1, oweEntry('reviewer-down:abcd1234', { at: 6100, id: 'd-reviewer-1', content: '验收员未评审：里程碑《里程碑更新提醒接入统一注入出口》的证据没经过有效二审（这条不算完成，欠一次人工复核）' }));
        const oweStep = await api.step(2);
        assert.equal(oweStep.failedReminders.length, 1, '★ reviewer-down: owe 之后的下一个模型步有 1 次未过提醒');
        assert.equal(oweStep.failedReminders[0], FAILED_TEXT);
        assert.equal(api.stateFile().sessions[S1].acceptanceFailedWatermark, 1);
        assert.equal((await api.step(3)).failedReminders.length, 0, '★ 不重复');

        // ② 连续补证未过欠账（milestone-lock:）⇒ 也触发一次。
        await api.append(S1, oweEntry('milestone-lock:beef0001', { at: 6200, id: 'd-lock-1', content: '里程碑《里程碑更新提醒接入统一注入出口》已连续补证 2 次未通过（不会锁死，留意即可）' }));
        const lockStep = await api.step(4);
        assert.equal(lockStep.failedReminders.length, 1, '★ milestone-lock: owe 之后的下一个模型步有 1 次未过提醒');
        assert.equal(lockStep.failedReminders[0], FAILED_TEXT);
        assert.equal(api.stateFile().sessions[S1].acceptanceFailedWatermark, 2);

        // ③ 无关欠账 / 其它账本条目不算未过事件：不触发、水位不动。
        await api.append(S1, oweEntry('manual-other:1', { at: 6300, id: 'd-other-1', content: '用户记的别的欠账：改一下文档措辞' }));
        await api.append(S1, oweEntry('temp-file', { at: 6400, id: 'd-temp-1', content: '临时文件欠账：用完的脚本还没删' }));
        await api.append(S1, { kind: 'note', at: 6500, note: { id: 'n1', event: 'add', text: '记一条不相干的事', status: 'open' } });
        // reject 形状但缺验收载荷（不是验收被拒）也不算。
        await api.append(S1, { kind: 'reject', at: 6600, reason: '不是验收被拒', by: 'model' });
        const unrelated = await api.step(5);
        assert.equal(unrelated.failedReminders.length, 0, '★ 无关欠账 / note / 非验收 reject 不触发未过提醒');
        assert.equal(api.stateFile().sessions[S1].acceptanceFailedWatermark, 2, '★ 水位不动');
        const rows = await api.audit();
        assert.equal(rows.filter((row) => String(row.reason).includes('验收未过提醒')).length, 2, '★ 只有两次未过提醒审计');
        // ④ 确认是 reject 与验收相关 owe 触发：再追加一条 reviewer-down owe（不同内容避免去重）⇒ 重新提醒。
        await api.append(S1, oweEntry('reviewer-down:ffff0002', { at: 6700, id: 'd-reviewer-2', content: '验收员未评审：验收《面板收成两列》的证据没经过有效二审（这条不算完成，欠一次人工复核）' }));
        const again = await api.step(6);
        assert.equal(again.failedReminders.length, 1, '★ 新的验收相关 owe 再次提醒一次');
        assert.equal(api.stateFile().sessions[S1].acceptanceFailedWatermark, 3);
    } finally {
        api.cleanup();
    }
});

test('未过提醒：旧账本（升级前已有 reject / 验收相关 owe）不补提醒；首见先记水位，升级后的新事件才提醒', async () => {
    // ① 没有状态文件的新会话，但账本里已经存在旧的 reject + reviewer-down owe。
    let api = boot();
    try {
        await api.declare(S1, [
            rejectEntry(4000),
            oweEntry('reviewer-down:old00001', { at: 4100, id: 'd-old-1', content: '验收员未评审：旧账里的未评审欠账' }),
        ]);
        const first = await api.step(1);
        assert.equal(first.failedReminders.length, 0, '★ 旧账本不补提醒');
        assert.equal((await api.audit()).length, 0);
        let state = api.stateFile().sessions[S1];
        assert.equal(state.acceptanceFailedWatermark, 2, '★ 第一次跑先把水位记到旧账当前值');
        assert.equal(state.pendingFailedReminder, false);
        const second = await api.step(2);
        assert.equal(second.failedReminders.length, 0, '★ 没有新事件仍不提醒');
        // 升级后的新事件：提醒一次。
        await api.append(S1, rejectEntry(4200));
        const third = await api.step(3);
        assert.equal(third.failedReminders.length, 1, '★ 升级后的新 reject 正常提醒');
        assert.equal(third.failedReminders[0], FAILED_TEXT);
        assert.equal(api.stateFile().sessions[S1].acceptanceFailedWatermark, 3);
        assert.equal((await api.step(4)).failedReminders.length, 0);
    } finally {
        api.cleanup();
    }

    // ② 旧 v1 状态 + 旧账本：同样不翻旧账，新事件才提醒。
    const v1Dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ms-reminder-v1-'));
    try {
        fs.writeFileSync(path.join(v1Dir, MILESTONE_REMINDER_STATE_FILE), JSON.stringify({
            version: 1,
            sessions: { [S1]: { stepSeq: 9, lastInjectedStep: 5, lastInjectedTurn: 2, lastInjectedAt: 123 } },
        }), 'utf8');
        const { ctx, handlers } = makectx();
        const api2 = makeApi(v1Dir, handlers, apply(ctx, { stateDir: v1Dir }));
        await api2.declare(S1, [
            rejectEntry(4000),
            oweEntry('milestone-lock:old00002', { at: 4100, id: 'd-old-2', content: '里程碑《旧里程碑》已连续补证 2 次未通过（不会锁死，留意即可）' }),
        ]);
        const firstStep = await api2.step(3);
        assert.equal(firstStep.failedReminders.length, 0, '★★ 旧 v1 状态 + 旧账本：首步不补旧未过提醒');
        assert.equal(firstStep.reminders.length, 0, '★ 旧冷却 (5,2) 仍生效（当前 10,3：步差 5 <24）');
        const v1State = api2.stateFile();
        assert.equal(v1State.version, 2);
        assert.equal(v1State.sessions[S1].acceptanceFailedWatermark, 2, '★ 水位记到旧账当前值');
        assert.equal(v1State.sessions[S1].pendingReminder, null, '★ 旧 v1 默认无待发');
        // 新事件 ⇒ 提醒一次。
        await api2.append(S1, oweEntry('reviewer-down:new00003', { at: 4300, id: 'd-new-3', content: '验收员未评审：升级后新出现的未评审' }));
        const secondStep = await api2.step(4);
        assert.equal(secondStep.failedReminders.length, 1, '★ 升级后的新未过事件正常提醒');
        assert.equal(secondStep.failedReminders[0], FAILED_TEXT);
        assert.equal(api2.stateFile().sessions[S1].acceptanceFailedWatermark, 3);
    } finally {
        fs.rmSync(v1Dir, { recursive: true, force: true });
    }
});

test('未过提醒：与里程碑提醒共用同一个开关；关掉写 injected:false 审计并清掉待提醒，重开后有新事件才再提醒', async () => {
    const api = boot();
    try {
        api.writeToggles({ 'milestone-reminder': false });
        await api.declare();
        await api.step(1);
        await api.append(S1, rejectEntry(5000));
        const offStep = await api.step(2);
        assert.equal(offStep.failedReminders.length, 0, '★ 开关关掉不注入未过提醒');
        let state = api.stateFile().sessions[S1];
        assert.equal(state.pendingFailedReminder, false, '★ 关掉走完出口后清掉未过待提醒');
        assert.equal(state.acceptanceFailedWatermark, 1, '★ 水位仍推进，不会重开后再补旧事件');
        let rows = await api.audit();
        assert.equal(rows.length, 1, '★ 关掉也写一行审计');
        assert.equal(rows[0].class, 'milestone-reminder', '★ 共用 class');
        assert.equal(rows[0].injected, false);
        assert.equal(rows[0].chars, 0);
        assert.ok(String(rows[0].reason).includes('该类注入被设置页开关关掉'));
        assert.ok(String(rows[0].reason).includes('验收未过提醒'));
        assert.equal((await api.step(3)).failedReminders.length, 0, '★ 不补发被关掉的那次');

        // 重新打开：旧事件不补，只有新的未过事件才提醒。
        api.writeToggles({ 'milestone-reminder': true });
        assert.equal((await api.step(4)).failedReminders.length, 0, '★ 重开后旧事件不补提醒');
        await api.append(S1, oweEntry('reviewer-down:switch0001', { at: 5200, id: 'd-switch-1', content: '验收员未评审：重开之后的新未评审' }));
        const onStep = await api.step(5);
        assert.equal(onStep.failedReminders.length, 1, '★ 重开后新事件正常提醒一次');
        assert.equal(onStep.failedReminders[0], FAILED_TEXT);
        rows = await api.audit();
        assert.equal(rows.length, 2);
        assert.equal(rows[1].injected, true);
        state = api.stateFile().sessions[S1];
        assert.equal(state.pendingFailedReminder, false);
    } finally {
        api.cleanup();
    }
});
