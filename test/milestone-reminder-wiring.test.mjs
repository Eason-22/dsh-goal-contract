/**
 * 里程碑更新提醒 —— 运行层接线测试（T-D1 集成 / T-D5 / T-D6 / T-D7 / T-D8）。
 *
 * 钉住（docs/requirements-simplify-20261217.md §2.4）：
 *   · 证据只取助手最终回复正文：reasoning / 工具输出 / 旧步骤不触发；
 *   · 活跃目标 + 未勾项命中 ⇒ 下一 pre-step 经统一出口注入逐字文案 + 审计 injected:true；
 *   · 非 active / 已勾 / 无匹配 / 泛词不注入、不写 milestone-reminder 审计；
 *   · 双冷却 24 步 + 4 turn：23 vs 24 步、3 vs 4 turn、t+1..t+3 不可、t+4 可；
 *   · 冷却中候选被消费丢弃、不排队补发；单槽新评估覆盖旧候选；
 *   · 开关关掉仍写审计 injected:false（chars:0）且不更新冷却；重新打开按上次实际注入算冷却；
 *   · 状态文件形状 / 同 stateDir 多会话独立 / 重新 apply 续算 stepSeq 与冷却 / 损坏降级；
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
    MILESTONE_REMINDER_CLASS,
    MILESTONE_REMINDER_HEADLINE,
    MILESTONE_REMINDER_STATE_FILE,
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

const REMINDER_M1 = '【里程碑更新提醒】你刚才说的事已完成，但「里程碑更新提醒」还没勾选：请核对后用 goal_milestone(action:"accept") 并附证据（milestoneId="m1", acceptanceId="a1"）；不自动勾选，也不阻断。';
const REMINDER_M2 = '【里程碑更新提醒】你刚才说的事已完成，但「面板收成两列」还没勾选：请核对后用 goal_milestone(action:"accept") 并附证据（milestoneId="m2"）；不自动勾选，也不阻断。';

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
            return { decision, texts, reminders: texts.filter((one) => one.includes(MILESTONE_REMINDER_HEADLINE)) };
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

const seedState = (sid, { stepSeq = 0, lastInjectedStep = 0, lastInjectedTurn = 0, lastInjectedAt = 0 }) => ({
    version: 1,
    sessions: { [sid]: { stepSeq, lastInjectedStep, lastInjectedTurn, lastInjectedAt } },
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

test('T-D5 端到端：明确完成句 × 未勾验收 ⇒ 下一 pre-step 注入逐字提醒 + 审计 injected:true + 不自动勾选', async () => {
    const api = boot();
    try {
        await api.declare();
        const acceptsBefore = await api.acceptCount();
        const kindsBefore = await api.ledgerKinds();
        api.reply('已完成：里程碑更新提醒已经接入统一注入出口。', { turn: 1, step: 1, reasoning: '思考：面板收成两列已完成。' });
        const stopping = await api.stopTurn();
        assert.equal(stopping, undefined, '★ turn-stopping 正常返回（不阻断）');
        const { decision, reminders, texts } = await api.step(1);
        assert.equal(reminders.length, 1, `★ 注入恰好一条里程碑提醒（实际 ${JSON.stringify(texts)}）`);
        assert.equal(reminders[0], REMINDER_M1, '★ 文案逐字符合模板（含 acceptanceId）');
        assert.ok(Array.isArray(decision?.messages) && decision.messages.length >= 2, '★ pre-step 正常返回 decision（不阻断）');
        // 注入消息是 system 来源、带稳定 id。
        const injected = decision.messages.find((m) => Array.isArray(m?.content) && String(m.content[0]?.text ?? '') === REMINDER_M1);
        assert.ok(injected, '★ 提醒消息在 decision.messages 里');
        assert.equal(injected.source?.kind, 'system');
        assert.ok(typeof injected.id === 'string' && injected.id.length > 0, '★ 注入消息带稳定 id');
        // 审计一行 injected:true。
        const rows = await api.audit();
        assert.equal(rows.length, 1, '★ 只有一行 milestone-reminder 审计');
        assert.equal(rows[0].injected, true);
        assert.equal(rows[0].sessionId, S1);
        assert.equal(rows[0].turn, 1);
        assert.equal(rows[0].chars, Array.from(REMINDER_M1).length, '★ chars = 文案码点数');
        assert.ok(String(rows[0].reason).includes('m1/a1'), '★ reason 点名命中条目');
        // 不自动勾选、不写 note/欠账。
        assert.equal(await api.acceptCount(), acceptsBefore, '★ accept 记录数不变（不自动勾选）');
        const kindsAfter = await api.ledgerKinds();
        assert.equal(kindsAfter.filter((k) => k === 'accept').length, kindsBefore.filter((k) => k === 'accept').length);
        assert.equal(kindsAfter.includes('note'), false, '★ 提醒不写 note');
        assert.equal(kindsAfter.includes('owe'), false, '★ 提醒不写欠账');
        // 状态文件更新冷却时间。
        const state = api.stateFile();
        assert.equal(state.version, 1);
        assert.equal(state.sessions[S1].stepSeq, 1);
        assert.equal(state.sessions[S1].lastInjectedStep, 1);
        assert.equal(state.sessions[S1].lastInjectedTurn, 1);
        assert.ok(state.sessions[S1].lastInjectedAt > 0);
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
    // ③ 同一条回复里 reasoning 提 m2、正文只说 m1 ⇒ 只提醒 m1，不提醒 m2。
    api = boot();
    try {
        await api.declare();
        api.reply('已完成：里程碑更新提醒已经接入统一注入出口。', { turn: 1, step: 1, reasoning: '面板已经收成两列，已完成。' });
        await api.stopTurn();
        const { reminders } = await api.step(1);
        assert.equal(reminders.length, 1);
        assert.equal(reminders[0], REMINDER_M1, '★ 只命中正文里的 m1；reasoning 里的 m2 不算');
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
        assert.equal(reminders[0], REMINDER_M1, '★ 只用最后一步正文（step 1 的面板句不作为证据）');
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

test('T-D5 无回复记录：turn-stopping 不评估并清掉旧候选（读完即删、不跨 turn 复用旧证据）', async () => {
    const api = boot();
    try {
        await api.declare();
        // 先正常生成一个候选（还没有 pre-step 消费它）。
        api.reply('已完成：里程碑更新提醒已经接入统一注入出口。', { turn: 1, step: 1 });
        await api.stopTurn();
        // 同 turn 又来一次 turn-stopping，这次没有新的最终回复记录 ⇒ 清空候选。
        await api.stopTurn();
        const { reminders } = await api.step(1);
        assert.equal(reminders.length, 0, '★ 没有记录 ⇒ 不评估，旧候选已清空');
        assert.equal((await api.audit()).length, 0);
        // 对照：重新喂回复后可以正常命中。
        api.reply('已完成：里程碑更新提醒已经接入统一注入出口。', { turn: 1, step: 3 });
        await api.stopTurn();
        assert.equal((await api.step(1)).reminders.length, 1);
    } finally {
        api.cleanup();
    }
});

// ── 双冷却边界 ───────────────────────────────────────────────────────────────

test('T-D5 边界：23 步挡 / 24 步放行（lastInjected=100, turn 差足够）', async () => {
    // currentStep=123（seed stepSeq=122），turn=20，lastInjectedStep=100,lastInjectedTurn=10 ⇒ 23 步 < 24 挡。
    let api = boot({ state: seedState(S1, { stepSeq: 122, lastInjectedStep: 100, lastInjectedTurn: 10, lastInjectedAt: 900 }) });
    try {
        await api.declare();
        api.reply('已完成：里程碑更新提醒已经接入统一注入出口。', { turn: 20, step: 1 });
        await api.stopTurn();
        const { reminders } = await api.step(20);
        assert.equal(reminders.length, 0, '★ 步差 23 < 24 ⇒ 冷却中不注入');
        assert.equal((await api.audit()).length, 0, '★ 冷却挡下不写审计行');
        assert.equal(api.stateFile().sessions[S1].stepSeq, 123, '★ 步数仍自增并落盘');
        assert.equal(api.stateFile().sessions[S1].lastInjectedStep, 100, '★ 冷却中不更新上次注入');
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
        assert.equal(reminders[0], REMINDER_M1);
        const rows = await api.audit();
        assert.equal(rows.length, 1);
        assert.equal(rows[0].injected, true);
        assert.equal(rows[0].turn, 20);
        const state = api.stateFile().sessions[S1];
        assert.equal(state.lastInjectedStep, 124);
        assert.equal(state.lastInjectedTurn, 20);
        assert.ok(state.lastInjectedAt > 900);
    } finally {
        api.cleanup();
    }
});

test('T-D5 边界：3 turn 挡 / 4 turn 放行（步差足够）', async () => {
    // currentStep=200（seed stepSeq=199），turn=13，lastInjected=(100,10) ⇒ turn 差 3 挡。
    let api = boot({ state: seedState(S1, { stepSeq: 199, lastInjectedStep: 100, lastInjectedTurn: 10, lastInjectedAt: 900 }) });
    try {
        await api.declare();
        api.reply('面板已经收成两列，已完成。', { turn: 13, step: 1 });
        await api.stopTurn();
        assert.equal((await api.step(13)).reminders.length, 0, '★ turn 差 3 < 4 ⇒ 即使步差 100 也不注入');
        assert.equal((await api.audit()).length, 0);
    } finally {
        api.cleanup();
    }
    // turn=14 ⇒ 差 4 且步差 100 ⇒ 放行。
    api = boot({ state: seedState(S1, { stepSeq: 199, lastInjectedStep: 100, lastInjectedTurn: 10, lastInjectedAt: 900 }) });
    try {
        await api.declare();
        api.reply('面板已经收成两列，已完成。', { turn: 14, step: 1 });
        await api.stopTurn();
        const { reminders } = await api.step(14);
        assert.equal(reminders.length, 1, '★ turn 差 4 且步差 100 ⇒ 放行注入');
        assert.equal(reminders[0], REMINDER_M2);
        assert.equal((await api.audit())[0].injected, true);
        assert.equal(api.stateFile().sessions[S1].lastInjectedTurn, 14);
        assert.equal(api.stateFile().sessions[S1].lastInjectedStep, 200);
    } finally {
        api.cleanup();
    }
});

test('T-D5 边界：上次注入在第 t turn ⇒ t+1/t+2/t+3 不注入（步差足够），最早 t+4 注入', async () => {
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
        }
        // t+4：步差早已 ≥24 ⇒ 放行。
        api.reply('面板已经收成两列，已完成。', { turn: 14, step: 1 });
        await api.stopTurn();
        const { reminders } = await api.step(14);
        assert.equal(reminders.length, 1, '★ t+4 且步差 ≥24 ⇒ 最早在 t+4 注入');
        assert.equal(reminders[0], REMINDER_M2);
        const rows = await api.audit();
        assert.equal(rows.length, 1);
        assert.equal(rows[0].turn, 14);
        assert.equal(rows[0].injected, true);
    } finally {
        api.cleanup();
    }
});

// ── 冷却内丢弃不补发 / 单槽覆盖 ──────────────────────────────────────────────

test('T-D6 冷却内新证据被丢弃不排队：之后推进到满足 24 步 + 4 turn 仍不补发、无第二条审计', async () => {
    // 先在 (step 100, turn 10) 实际注入一次：seed lastInjected=(50,1), stepSeq=99 ⇒ current (100,10) 不冷却。
    const api = boot({ state: seedState(S1, { stepSeq: 99, lastInjectedStep: 50, lastInjectedTurn: 1, lastInjectedAt: 500 }) });
    try {
        await api.declare();
        api.reply('已完成：里程碑更新提醒已经接入统一注入出口。', { turn: 10, step: 1 });
        await api.stopTurn();
        const first = await api.step(10);
        assert.equal(first.reminders.length, 1, '★ 第一次注入成功');
        assert.equal((await api.audit()).length, 1);
        assert.equal(api.stateFile().sessions[S1].lastInjectedStep, 100);
        assert.equal(api.stateFile().sessions[S1].lastInjectedTurn, 10);

        // 冷却中（turn 11、步差 1）来了新完成句 ⇒ 生成候选 → 下一 pre-step 消费并丢弃。
        api.reply('面板已经收成两列，已完成。', { turn: 11, step: 1 });
        await api.stopTurn();
        const cooled = await api.step(11);
        assert.equal(cooled.reminders.length, 0, '★ 冷却中不注入');
        assert.equal((await api.audit()).length, 1, '★ 冷却中不写审计行（候选直接丢弃）');

        // 之后不再有完成句，仅把步数推到 ≥24 且 turn 推到 t+4 ⇒ 仍不注入、没有第二条审计。
        let currentTurn = 11;
        for (let i = 0; i < 30; i += 1) {
            if (i % 10 === 0 && currentTurn < 15) currentTurn += 1;
            const stepped = await api.step(currentTurn);
            assert.equal(stepped.reminders.length, 0, '★ 旧证据不排队补发');
        }
        for (const turn of [12, 13, 14, 15]) {
            const stepped = await api.step(turn);
            assert.equal(stepped.reminders.length, 0, `★ turn ${turn} 没有新证据 ⇒ 不补发`);
        }
        const finalState = api.stateFile().sessions[S1];
        assert.ok(finalState.stepSeq >= 124, `★ 步数已推进到冷却期满（stepSeq=${finalState.stepSeq}）`);
        assert.equal((await api.audit()).length, 1, '★ 审计仍只有第一次注入那一行，没有补发的第二条');
        // 没有新完成句期间 accepts 仍为 0。
        assert.equal(await api.acceptCount(), 0, '★ 全程不自动勾选');
    } finally {
        api.cleanup();
    }
});

test('T-D6 单槽候选：同一 turn 多次评估只覆盖不累积；一次 pre-step 最多注入一条', async () => {
    const api = boot();
    try {
        await api.declare();
        // 第一次评估命中 m1。
        api.reply('已完成：里程碑更新提醒已经接入统一注入出口。', { turn: 1, step: 1 });
        await api.stopTurn();
        // 同 turn 第二次评估命中 m2（新评估覆盖旧候选；最终回复记录已被 turn-stopping 取走，重新喂一条）。
        api.reply('面板已经收成两列，已完成。', { turn: 1, step: 2 });
        await api.stopTurn();
        const { reminders } = await api.step(1);
        assert.equal(reminders.length, 1, '★ 只注入一条提醒（单槽不累积）');
        assert.equal(reminders[0], REMINDER_M2, '★ 注入的是最新评估的候选（面板），旧候选被覆盖');
        assert.equal((await api.audit()).length, 1);
    } finally {
        api.cleanup();
    }
});

// ── 开关关闭仍审计 ───────────────────────────────────────────────────────────

test('T-D7 开关关掉：不注入但审计 injected:false/chars:0/reason 含开关说明；不更新冷却；重开后按上次实际注入算冷却', async () => {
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
        assert.ok(String(rows[0].reason).includes('m1/a1'), '★ reason 仍点名命中项');
        let state = api.stateFile();
        assert.equal((state.sessions[S1]?.lastInjectedStep ?? 0), 0, '★ 关掉导致 injected:false 不更新冷却步');
        assert.equal((state.sessions[S1]?.lastInjectedTurn ?? 0), 0);

        // 关掉期间再次匹配（turn 2）⇒ 又一次审计 false，不注入。
        api.reply('面板已经收成两列，已完成。', { turn: 2, step: 1 });
        await api.stopTurn();
        const second = await api.step(2);
        assert.equal(second.reminders.length, 0);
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
        assert.equal(third.reminders[0], REMINDER_M2);
        rows = await api.audit();
        assert.equal(rows.length, 3);
        assert.equal(rows[2].injected, true);
        assert.equal(rows[2].turn, 3);
        assert.ok(rows[2].chars > 0);
        state = api.stateFile();
        assert.equal(state.sessions[S1].lastInjectedStep, 3);
        assert.equal(state.sessions[S1].lastInjectedTurn, 3);

        // 再次关掉，新匹配 → false 不覆盖上次实际注入的冷却；随后立即打开（同 turn 下一模型步不满足双冷却）→ 仍冷却。
        api.writeToggles({ 'milestone-reminder': false });
        api.reply('已完成：里程碑更新提醒已经接入统一注入出口。', { turn: 4, step: 1 });
        await api.stopTurn();
        assert.equal((await api.step(4)).reminders.length, 0);
        state = api.stateFile();
        assert.equal(state.sessions[S1].lastInjectedStep, 3, '★ false 不改写上次实际注入步');
        assert.equal(state.sessions[S1].lastInjectedTurn, 3, '★ false 不改写上次实际注入 turn');
        api.writeToggles({});
        api.reply('已完成：里程碑更新提醒已经接入统一注入出口。', { turn: 5, step: 1 });
        await api.stopTurn();
        assert.equal((await api.step(5)).reminders.length, 0, '★ 重新打开后按上次实际注入 (3,3) 算冷却：仍冷却中');
        assert.equal(api.stateFile().sessions[S1].lastInjectedTurn, 3);
    } finally {
        api.cleanup();
    }
});

// ── 状态文件 / 多会话隔离 / 重启续算 / 损坏降级 ───────────────────────────────

test('T-D8 状态文件形状 + 同 stateDir 两会话各自注入互不影响冷却', async () => {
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
        assert.equal(a.reminders[0], REMINDER_M1);

        // 会话 B（独立会话）：自己的 stepSeq 从 1 起，不受 A 的冷却影响。
        const b0 = await api.step(1, { sid: S2 });
        assert.equal(b0.reminders.length, 0);
        api.reply('面板已经收成两列，已完成。', { sid: S2, turn: 1, step: 1 });
        await api.stopTurn(S2);
        const b = await api.step(1, { sid: S2 });
        assert.equal(b.reminders.length, 1, '★ 会话 B 独立注入（不受 A 冷却影响）');
        assert.equal(b.reminders[0], REMINDER_M2);

        // 状态文件形状：固定白名单键、两会话各一条。
        const raw = JSON.parse(fs.readFileSync(path.join(api.dir, MILESTONE_REMINDER_STATE_FILE), 'utf8'));
        assert.deepEqual(Object.keys(raw).sort(), ['sessions', 'version']);
        assert.equal(raw.version, 1);
        assert.deepEqual(Object.keys(raw.sessions).sort(), [S1, S2].sort());
        for (const sid of [S1, S2]) {
            assert.deepEqual(Object.keys(raw.sessions[sid]).sort(), ['lastInjectedAt', 'lastInjectedStep', 'lastInjectedTurn', 'stepSeq']);
            for (const value of Object.values(raw.sessions[sid])) {
                assert.equal(typeof value, 'number');
                assert.ok(Number.isFinite(value) && value >= 0);
            }
        }
        assert.equal(raw.sessions[S1].stepSeq, 2);
        assert.equal(raw.sessions[S2].stepSeq, 2);
        assert.equal(raw.sessions[S1].lastInjectedStep, 2);
        assert.equal(raw.sessions[S2].lastInjectedStep, 2);
        assert.notEqual(raw.sessions[S1].lastInjectedAt, 0);

        // 审计两行各自 sessionId 正确。
        const rows = await api.audit();
        assert.deepEqual(rows.map((row) => row.sessionId).sort(), [S1, S2].sort());

        // A 的下一轮仍在冷却（新证据不注入），不影响 B 也不受 B 影响。
        api.reply('面板已经收成两列，已完成。', { sid: S1, turn: 2, step: 1 });
        await api.stopTurn(S1);
        assert.equal((await api.step(2, { sid: S1 })).reminders.length, 0, '★ A 仍冷却中');
        // B 也在冷却中。
        api.reply('已完成：里程碑更新提醒已经接入统一注入出口。', { sid: S2, turn: 2, step: 1 });
        await api.stopTurn(S2);
        assert.equal((await api.step(2, { sid: S2 })).reminders.length, 0, '★ B 也按自己的上次注入冷却');
        const after = api.stateFile();
        assert.equal(after.sessions[S1].lastInjectedTurn, 1);
        assert.equal(after.sessions[S2].lastInjectedTurn, 1);
    } finally {
        api.cleanup();
    }
});

test('T-D8 重新 apply：stepSeq 续算不从 0 重置；冷却时间跨重载保留；损坏状态文件降级不抛', async () => {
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
        const beforeRestart = api.stateFile();
        assert.equal(beforeRestart.sessions[S2].lastInjectedStep, 1);
        assert.equal(beforeRestart.sessions[S2].lastInjectedTurn, 1);

        // ── 重新 apply（同一 dir、全新 ctx/handlers）：stepSeq 续算，不重置。
        ({ ctx, handlers } = makectx());
        api = makeApi(dir, handlers, apply(ctx, { stateDir: dir }));
        const resumed = await api.step(4, { sid: S1 });
        assert.equal(resumed.reminders.length, 0);
        assert.equal(api.stateFile().sessions[S1].stepSeq, 4, '★★ 重新 apply 后 stepSeq 从上一次的值续算（4，不是 1）');
        assert.equal(api.stateFile().sessions[S1].lastInjectedStep, 0);

        // ── 重启后冷却仍生效：S2 在 turn 2 有新完成句，但上次注入 (1,1) 仍冷却 ⇒ 不注入。
        api.reply('面板已经收成两列，已完成。', { sid: S2, turn: 2, step: 1 });
        await api.stopTurn(S2);
        const cooled = await api.step(2, { sid: S2 });
        assert.equal(cooled.reminders.length, 0, '★ 重启不丢冷却记录（上次注入 step=1,turn=1）');
        assert.equal(api.stateFile().sessions[S2].stepSeq, 2, '★ S2 步数从 1 续算到 2');
        assert.equal(api.stateFile().sessions[S2].lastInjectedStep, 1);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }

    // ── 损坏的状态文件：降级为 {version:1,sessions:{}}，不抛、可正常评估注入。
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
        const state = api.stateFile();
        assert.equal(state.version, 1);
        assert.equal(state.sessions[S1].stepSeq, 1);
        assert.equal(state.sessions[S1].lastInjectedStep, 1);
        assert.equal(state.sessions[S1].lastInjectedTurn, 1);
    } finally {
        fs.rmSync(badDir, { recursive: true, force: true });
    }
});
