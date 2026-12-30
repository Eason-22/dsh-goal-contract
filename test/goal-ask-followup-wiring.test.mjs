/**
 * 待用户决定提醒（goal-ask-followup）—— 运行层接线测试（2026-12-19 方案模块 4）。
 *
 * 钉住：
 *   · 规则层：独立注入类 `goal-ask-followup` 追加在 INJECTION_TOGGLE_CLASSES 末尾、默认开、既有类顺序不变；
 *   · 只在主会话 root 的最终回复末尾 500 字判定；不要求目标 active（无契约也工作）；
 *   · 命中后记一条待提醒（只留一条，新问句重置起点）；本 turn 已调 goal_ask(action:"ask") / 已有挂起问题 ⇒ 抑制并清旧待提醒；
 *   · 无用户回复时：提问后紧接的下一 turn 结束（turn-stopping 只置到期，下一 pre-step 才注入）
 *     或 累计模型步到 12（先到者）⇒ 下一模型步注入一次逐字 127 码点文案；
 *   · 用户先回复 / 模型提前 goal_ask / 已有 pending 问题 ⇒ 清掉不发；
 *   · 开关关闭仍写 injected:false/chars:0 审计并清待提醒（不重试）；独立开关不影响其它类；
 *   · 状态落盘 goal-ask-followup.json、跨重启续算（12 步计数不重置）；损坏/缺文件 fail-open；
 *   · 与里程碑更新提醒共用同一次最终回复读取（两个消费者都拿得到、互不吃掉）；
 *   · 审计走统一出口：class=goal-ask-followup、chars=127、reason 为固定审计原因。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { apply, USER_SPOKE_AT } from '../src/index.js';
import {
    INJECTION_TOGGLE_CLASSES,
    INJECTION_TOGGLE_DEFAULTS,
} from '../src/rules.js';
import { flushBoundedAppends } from '../src/state-route.js';
import {
    MILESTONE_REMINDER_CLASS,
    MILESTONE_REMINDER_TEXT,
} from '../src/milestone-reminder.js';
import {
    GOAL_ASK_FOLLOWUP_AUDIT_REASON,
    GOAL_ASK_FOLLOWUP_CLASS,
    GOAL_ASK_FOLLOWUP_MAX_STEPS,
    GOAL_ASK_FOLLOWUP_STATE_FILE,
    GOAL_ASK_FOLLOWUP_TAIL_CHARS,
    GOAL_ASK_FOLLOWUP_TEXT,
} from '../src/goal-ask-followup.js';
import { idleSoftText } from '../src/round-control-soft.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/goal-ask-followup-wiring.test.mjs' });

const quiet = { info() {}, warn() {}, debug() {}, error() {} };

const ROOT = 'session-gaf-root';
const MEMBER = 'session-gaf-member';

const CONTRACT = {
    objective: '待用户决定提醒接线验证',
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
    ],
};

const ASK_TEXT_ZH = '方案有两套。请确认这个方案。';
const ASK_TEXT_EN = 'Implementation is ready. Please confirm the scope.';

function agentRecord(id, header = {}) {
    return {
        id,
        session: {
            header: {
                id,
                version: 4,
                createdAt: 0,
                isSeeded: false,
                delegationDepth: 0,
                ...header,
            },
        },
    };
}

function messageTextOf(message) {
    if (Array.isArray(message?.content)) {
        return message.content.map((part) => String(part?.text ?? '')).join('');
    }
    return String(message?.content ?? '');
}

function humanMessage(id, text = '继续') {
    const message = {
        role: 'user',
        source: { kind: 'user' },
        content: [{ type: 'text', text }],
    };
    if (id !== undefined) message.id = id;
    return message;
}

function makeContext({ table, pendingList = null, goals = null, subagents = null, statuses = null } = {}) {
    const handlers = new Map();
    const registeredTools = new Map();
    const agentsService = {
        get: (id) => {
            const record = table.get(id);
            if (!record) return undefined;
            const status = statuses instanceof Map ? statuses.get(id) : undefined;
            return status === undefined ? record : { ...record, status };
        },
    };
    const services = { agents: agentsService, goals, subagents };
    const ctx = {
        logger: quiet,
        provide: () => {},
        reflect: { get: (name) => services[name] ?? undefined },
        get: (name) => services[name] ?? null,
        inject: (deps, cb) => {
            if (Array.isArray(deps) && deps.includes('sessionProjections')) {
                // 只有测试要模拟「已有挂起问题」时才提供投影句柄（stateOf 返回 pending 清单）。
                if (pendingList === null) return undefined;
                const handle = {
                    stateOf: () => ({ pending: pendingList }),
                    readerFor: () => null,
                    dispose: () => {},
                };
                return cb({
                    sessionProjections: { register: () => handle },
                    effect: () => {},
                });
            }
            return cb({
                tools: {
                    register: (definition) => {
                        if (definition && typeof definition.name === 'string') registeredTools.set(definition.name, definition);
                        return () => {};
                    },
                    guard: () => () => {},
                },
                effect: () => {},
            });
        },
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    return { ctx, handlers, registeredTools };
}

function makeApi(dir, handlers, service, table, registeredTools) {
    const append = async (entry, sid = ROOT) => service.ledger.append({ goalId: sid, at: 2000, by: 'model', ...entry });
    const api = {
        dir,
        handlers,
        service,
        table,
        tools: registeredTools,
        cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
        addMember: (id = MEMBER, parent = ROOT) => {
            table.set(id, agentRecord(id, { origin: 'subagent', parentSession: parent, delegationDepth: 1 }));
        },
        writeToggles: (toggles) => {
            fs.writeFileSync(path.join(dir, 'injection-toggles.json'), JSON.stringify(toggles), 'utf8');
        },
        stateFile: () => {
            const file = path.join(dir, GOAL_ASK_FOLLOWUP_STATE_FILE);
            return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
        },
        pendingOf: (sid = ROOT) => api.stateFile()?.sessions?.[sid]?.pending ?? null,
        declare: async (sid = ROOT) => {
            await service.ledger.append({
                goalId: sid, revision: 1, at: 1000, kind: 'declare', from: null,
                to: CONTRACT, reason: '首次声明目标契约', by: 'model',
            });
        },
        /** 喂一条助手最终回复（session/event 的 assistant/message）。 */
        reply: (text, { sid = ROOT, turn = 1, step = 1, reasoning = '' } = {}) => {
            const content = [];
            if (reasoning !== '') content.push({ type: 'reasoning', text: reasoning });
            if (text !== '') content.push({ type: 'text', text });
            handlers.get('session/event')({ id: sid }, {
                type: 'assistant/message',
                data: { turn, step, message: { content } },
            });
        },
        stopTurn: async (sid = ROOT) => handlers.get('agent/turn-stopping')({ agent: { session: { id: sid } } }),
        /** 跑一次 pre-step：默认不带用户消息（模拟自动续轮）；需要真人消息时显式传 messages。 */
        step: async (turn = 1, { sid = ROOT, messages = [] } = {}) => {
            const decision = await handlers.get('agent/pre-step')(
                { agent: { session: { id: sid } }, turn },
                async () => ({ messages }),
            );
            const allMessages = Array.isArray(decision?.messages) ? decision.messages : [];
            const systemTexts = allMessages
                .filter((message) => message?.source?.kind === 'system')
                .map((message) => messageTextOf(message));
            const followupMessages = allMessages.filter((message) => messageTextOf(message) === GOAL_ASK_FOLLOWUP_TEXT);
            return {
                decision,
                systemTexts,
                followupMessages,
                followupTexts: followupMessages.map((message) => messageTextOf(message)),
                milestoneTexts: systemTexts.filter((one) => one === MILESTONE_REMINDER_TEXT),
            };
        },
        /** 模拟一次成功的工具结果（tools/result 监听器）。 */
        toolResult: (name, args = {}, { sid = ROOT, callId = 'call-1' } = {}) => {
            handlers.get('tools/result')(
                { agent: { session: { id: sid } }, name, args, callId },
                { content: '', isError: false, value: { status: 'pending', callId } },
            );
        },
        audit: async (cls = GOAL_ASK_FOLLOWUP_CLASS) => {
            await flushBoundedAppends();
            const file = path.join(dir, 'injections.jsonl');
            if (!fs.existsSync(file)) return [];
            return fs.readFileSync(file, 'utf8').split('\n')
                .map((line) => line.trim())
                .filter((line) => line !== '')
                .map((line) => JSON.parse(line))
                .filter((row) => row.class === cls);
        },
    };
    return api;
}

function boot({
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gaf-wiring-')),
    state = null,
    rawState = null,
    toggles = null,
    pendingList = null,
    goals = null,
    subagents = null,
    statuses = null,
} = {}) {
    if (rawState !== null) {
        fs.writeFileSync(path.join(dir, GOAL_ASK_FOLLOWUP_STATE_FILE), rawState, 'utf8');
    } else if (state !== null) {
        fs.writeFileSync(path.join(dir, GOAL_ASK_FOLLOWUP_STATE_FILE), JSON.stringify(state), 'utf8');
    }
    if (toggles !== null) {
        fs.writeFileSync(path.join(dir, 'injection-toggles.json'), JSON.stringify(toggles), 'utf8');
    }
    const table = new Map([[ROOT, agentRecord(ROOT)]]);
    const { ctx, handlers, registeredTools } = makeContext({ table, pendingList, goals, subagents, statuses });
    const service = apply(ctx, { stateDir: dir });
    return makeApi(dir, handlers, service, table, registeredTools);
}

const settleMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 5));

// ── 规则层 ───────────────────────────────────────────────────────────────────

test('规则层：v4 只保留六个事件类（goal-ask-followup 在末尾）、默认开；旧 8 类与旧类名不复活', () => {
    const classes = INJECTION_TOGGLE_CLASSES;
    assert.deepEqual([...classes], [
        'subagent-interrupt', 'recall', 'closing-list',
        'milestone-reminder', 'goal-create-reminder', 'goal-ask-followup',
    ], '★ v4 六个事件类，顺序固定；goal-ask-followup 在末尾');
    assert.equal(classes.filter((one) => one === 'goal-ask-followup').length, 1, '★ 类名唯一');
    assert.equal(INJECTION_TOGGLE_DEFAULTS['goal-ask-followup'], true, '★ 默认开启');
    assert.deepEqual(Object.keys(INJECTION_TOGGLE_DEFAULTS).sort(), [...classes].sort());
    for (const gone of ['repeat-correction', 'repeat-soft', 'idle-guard', 'detector-notice', 'unhandled-message', 'task-notice', 'pending-question', 'session-status-line', 'round-control', 'goal-ask-reminder']) {
        assert.equal(classes.includes(gone), false, '★ 不得复活旧类/内部类：' + gone);
    }
    assert.equal(GOAL_ASK_FOLLOWUP_CLASS, 'goal-ask-followup');
    assert.equal(Array.from(GOAL_ASK_FOLLOWUP_TEXT).length, 127, '★ 文案逐字 127 码点');
    assert.equal(GOAL_ASK_FOLLOWUP_MAX_STEPS, 12, '★ 累计 12 模型步');
    assert.equal(GOAL_ASK_FOLLOWUP_TAIL_CHARS, 500, '★ 只判末尾 500 码点');
    // 源码级：主接线把新类走统一注入出口（类名常量 + 审计原因 + injectWithAudit）。
    const indexSource = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
    assert.ok(indexSource.includes('GOAL_ASK_FOLLOWUP_CLASS'), '★ index 引用新类名常量');
    assert.ok(indexSource.includes('GOAL_ASK_FOLLOWUP_AUDIT_REASON'), '★ index 引用固定审计原因');
    assert.ok(indexSource.includes('GOAL_ASK_FOLLOWUP_TEXT'), '★ index 引用逐字文案常量');
    assert.equal(/goal-ask-reminder/u.test(indexSource), false, '★ index 无已删旧类残留');
    const blockStart = indexSource.indexOf('待用户决定提醒（独立类 / 独立开关 / 独立状态；只在主会话 root）');
    assert.ok(blockStart > 0, '★ 能定位到待用户决定提醒 pre-step 接线块');
    const block = indexSource.slice(blockStart, blockStart + 6000);
    assert.ok(block.includes('injectWithAudit(decision'), '★ 新类走统一注入出口 injectWithAudit');
    assert.ok(block.includes('className: GOAL_ASK_FOLLOWUP_CLASS'), '★ 注入点类名正确');
    assert.ok(block.includes('reason: GOAL_ASK_FOLLOWUP_AUDIT_REASON'), '★ 注入点审计原因正确');
});

// ── 基本路径：下一 turn 结束到期 → 下一模型步注入一次 ────────────────────────

test('基本：最终回复命中（无契约也可）→ 记待提醒；紧接 T+1 turn 结束置到期；下一模型步注入一次逐字文案 + 审计 + 状态清零', async () => {
    const api = boot();
    try {
        // turn 2 pre-step（无目标契约；自动回合无用户消息）→ 累计步序 1。
        const before = await api.step(2);
        assert.equal(before.followupTexts.length, 0);
        api.reply(ASK_TEXT_ZH, { turn: 2, step: 1 });
        await api.stopTurn();
        let state = api.stateFile();
        assert.ok(state, '★ 命中后状态文件已落盘');
        assert.equal(state.version, 1);
        const pending = state.sessions[ROOT].pending;
        assert.ok(pending && typeof pending === 'object', '★ 记了一条待提醒');
        assert.equal(pending.askedTurn, 2, '★ 记录提问 turn');
        assert.equal(pending.askedStep, 1, '★ 记录提问时的累计模型步序号');
        assert.equal(pending.dueNextStep, false, '★ 同一 turn 结束不置到期');
        assert.ok(pending.armedAt > 0);
        assert.equal((await api.audit()).length, 0, '★ 判定阶段不注入、不写审计');
        // T+1（turn 3）：一开始还没到期（要等这一 turn 结束）。
        const nextTurnStart = await api.step(3);
        assert.equal(nextTurnStart.followupTexts.length, 0, '★ T+1 开始时不注入（尚未到 turn 结束）');
        assert.equal(api.pendingOf(ROOT).dueNextStep, false, '★ 仍在等 T+1 结束');
        // T+1（turn 3）结束：turn-stopping 只置 dueNextStep（不在此处注入）。
        await api.stopTurn();
        assert.equal(api.pendingOf(ROOT).dueNextStep, true, '★ T+1 结束置「下一模型步到期」');
        assert.equal((await api.audit()).length, 0, '★ turn-stopping 不直接注入/不写审计');
        // 下一模型步（turn 4 pre-step）→ 注入一次。
        const due = await api.step(4);
        assert.equal(due.followupTexts.length, 1, '★ 下一模型步注入恰好一条');
        assert.equal(due.followupTexts[0], GOAL_ASK_FOLLOWUP_TEXT, '★ 用逐字 127 码点文案');
        const injected = due.followupMessages[0];
        assert.equal(injected.source?.kind, 'system', '★ 注入消息 source.kind=system');
        assert.ok(typeof injected.id === 'string' && injected.id.length > 0, '★ 注入消息带稳定 id');
        const rows = await api.audit();
        assert.equal(rows.length, 1, '★ 一行 goal-ask-followup 审计');
        assert.deepEqual(rows[0], {
            at: rows[0].at,
            sessionId: ROOT,
            turn: 4,
            class: 'goal-ask-followup',
            chars: 127,
            reason: GOAL_ASK_FOLLOWUP_AUDIT_REASON,
            injected: true,
        });
        state = api.stateFile();
        assert.equal(state.sessions[ROOT].pending, null, '★ 到期即清待提醒');
        assert.equal(state.sessions[ROOT].triggerCount, 1, '★ 触发计数 1');
        assert.equal(state.sessions[ROOT].lastTriggeredStep, 3, '★ lastTriggeredStep 记当前步序');
        assert.ok(state.sessions[ROOT].lastTriggeredAt > 0);
        // 只发一次：之后没有新问句不再重复。
        for (const turn of [5, 6, 7]) {
            const again = await api.step(turn);
            assert.equal(again.followupTexts.length, 0, `★ turn ${turn} 不重复注入`);
        }
        assert.equal((await api.audit()).length, 1, '★ 审计仍只有一行');
    } finally {
        api.cleanup();
    }
});

test('英文命中同样走完整接线：Please confirm the scope. → 记待提醒 → 下一 turn 结束 → 下一模型步注入一次', async () => {
    const api = boot();
    try {
        await api.step(2);
        api.reply(ASK_TEXT_EN, { turn: 2, step: 1 });
        await api.stopTurn();
        assert.ok(api.pendingOf(ROOT), '★ 英文完成句命中后记待提醒');
        await api.step(3);
        await api.stopTurn();
        assert.equal(api.pendingOf(ROOT).dueNextStep, true);
        const due = await api.step(4);
        assert.equal(due.followupTexts.length, 1);
        assert.equal(due.followupTexts[0], GOAL_ASK_FOLLOWUP_TEXT);
        assert.equal((await api.audit()).length, 1);
        assert.equal(api.pendingOf(ROOT), null);
    } finally {
        api.cleanup();
    }
});

test('反例不触发：普通进度汇报 / 只有 reasoning 含问句 / 问句在末尾 500 字之外 ⇒ 不记待提醒、不注入、无审计', async () => {
    // ① 普通汇报。
    let api = boot();
    try {
        await api.step(2);
        api.reply('已完成接线，测试全部通过。', { turn: 2, step: 1 });
        await api.stopTurn();
        assert.equal(api.pendingOf(ROOT), null, '★ 普通汇报不记待提醒');
        assert.equal(api.stateFile(), null, '★ 没有命中连状态文件都不写');
        // ② 只有 reasoning 含问句（正文普通）。
        api.reply('进度如上。', { turn: 3, step: 1, reasoning: '要不要问用户？请确认这个方案。' });
        await api.stopTurn();
        assert.equal(api.pendingOf(ROOT), null, '★ reasoning 不参与判定');
        // ③ 问句在末尾 500 字之外。
        api.reply(`请你确认这个方案。${'这是后面的进度汇报。'.repeat(80)}`, { turn: 4, step: 1 });
        await api.stopTurn();
        assert.equal(api.pendingOf(ROOT), null, '★ 只判最终回复末尾 500 码点');
        for (const turn of [3, 4, 5]) {
            assert.equal((await api.step(turn)).followupTexts.length, 0);
        }
        assert.equal((await api.audit()).length, 0);
    } finally {
        api.cleanup();
    }
});

// ── 累计 12 个模型步触发（先到者） ────────────────────────────────────────────

test(`累计第 ${GOAL_ASK_FOLLOWUP_MAX_STEPS} 个模型步先到：没有下一 turn 结束也到期，在到达后的下一模型步注入一次`, async () => {
    const api = boot();
    try {
        await api.step(2); // stepSeq=1
        api.reply(ASK_TEXT_ZH, { turn: 2, step: 1 });
        await api.stopTurn(); // 记待提醒（askedStep=1, askedTurn=2），没有后续 turn-stopping
        assert.ok(api.pendingOf(ROOT));
        // 再走 11 个模型步：步差 1..11，均不到期。
        for (let i = 1; i <= 11; i += 1) {
            const stepped = await api.step(3);
            assert.equal(stepped.followupTexts.length, 0, `★ 第 ${i} 个后续模型步（步差 ${i}）不到期`);
            assert.equal((await api.audit()).length, 0);
            assert.ok(api.pendingOf(ROOT), '★ 待提醒仍在');
        }
        assert.equal(api.stateFile().sessions[ROOT].pending.askedStep, 1);
        // 第 12 个后续模型步：currentStep - askedStep = 12 ⇒ 到期并注入一次。
        const due = await api.step(3);
        assert.equal(due.followupTexts.length, 1, '★ 累计第 12 个模型步到期注入一次');
        assert.equal(due.followupTexts[0], GOAL_ASK_FOLLOWUP_TEXT);
        const rows = await api.audit();
        assert.equal(rows.length, 1);
        assert.equal(rows[0].injected, true);
        assert.equal(rows[0].chars, 127);
        assert.equal(api.pendingOf(ROOT), null, '★ 到期即清');
        assert.equal(api.stateFile().sessions[ROOT].triggerCount, 1);
        assert.equal((await api.step(3)).followupTexts.length, 0, '★ 不重复');
        assert.equal((await api.audit()).length, 1);
    } finally {
        api.cleanup();
    }
});

// ── 清除条件 ─────────────────────────────────────────────────────────────────

test('用户先回复（即使已到期 dueNextStep）⇒ 先清待提醒、不注入；下一模型步无留念', async () => {
    const api = boot();
    try {
        await api.step(2);
        api.reply(ASK_TEXT_ZH, { turn: 2, step: 1 });
        await api.stopTurn();
        await api.step(3);
        await api.stopTurn(); // dueNextStep=true
        assert.equal(api.pendingOf(ROOT).dueNextStep, true);
        // 下一 pre-step 带着真人消息 ⇒ 先清不注入（即使用户只是说「我选 A」）。
        const replied = await api.step(4, { messages: [humanMessage('u-reply', '我选方案 A，按这个做')] });
        assert.equal(replied.followupTexts.length, 0, '★ 用户先回复 ⇒ 不注入');
        assert.equal(api.pendingOf(ROOT), null, '★ 待提醒清掉');
        assert.equal((await api.audit()).length, 0, '★ 不写审计（没到期注入）');
        assert.equal(api.stateFile()?.sessions?.[ROOT]?.triggerCount ?? 0, 0, '★ 未触发');
        // 之后没有新问句 ⇒ 永不补发。
        for (const turn of [5, 6, 12]) {
            assert.equal((await api.step(turn)).followupTexts.length, 0);
        }
        assert.equal((await api.audit()).length, 0);
    } finally {
        api.cleanup();
    }
});

test('卡片回答 / 自动结算视为用户回复（USER_SPOKE_AT 在待提醒 armedAt 之后有记录）⇒ 先清待提醒、不注入', async () => {
    const api = boot();
    try {
        await api.step(2);
        api.reply(ASK_TEXT_ZH, { turn: 2, step: 1 });
        await api.stopTurn();
        const pending = api.pendingOf(ROOT);
        assert.ok(pending && pending.armedAt > 0, '★ 先挂上待提醒');
        // 模拟用户点卡片回答/自动结算：宿主作答处理器会写 USER_SPOKE_AT（与 userSpokeAt 同一张台账）。
        USER_SPOKE_AT.set(ROOT, pending.armedAt + 1000);
        const afterAnswer = await api.step(3); // pre-step 消息里没有真人正文，但台账里有答复时刻
        assert.equal(afterAnswer.followupTexts.length, 0, '★ 卡片回答/自动结算后不注入提醒');
        assert.equal(api.pendingOf(ROOT), null, '★ 待提醒被清掉');
        assert.equal((await api.audit()).length, 0);
        USER_SPOKE_AT.delete(ROOT);
        await api.stopTurn();
        assert.equal((await api.step(4)).followupTexts.length, 0, '★ 后续不补发');
    } finally {
        USER_SPOKE_AT.delete(ROOT);
        api.cleanup();
    }
});

test('本 turn 已调用 goal_ask(action:"ask") ⇒ 命中也抑制（不挂新待提醒、清旧待提醒）；不注入', async () => {
    const api = boot();
    try {
        await api.step(2); // currentTurns=2, stepSeq=1
        api.toolResult('goal_ask', { action: 'ask', questions: [{ id: 'q1', question: '选哪套？' }] });
        api.reply(ASK_TEXT_ZH, { turn: 2, step: 1 });
        await api.stopTurn();
        assert.equal(api.pendingOf(ROOT), null, '★ 已调 goal_ask ⇒ 本 turn 的问句不挂待提醒');
        await api.step(3);
        await api.stopTurn();
        assert.equal((await api.step(4)).followupTexts.length, 0, '★ 不注入');
        assert.equal((await api.audit()).length, 0);
    } finally {
        api.cleanup();
    }
});

test('待提醒挂起后模型在到期前调用 goal_ask ⇒ 清掉不发', async () => {
    const api = boot();
    try {
        await api.step(2);
        api.reply(ASK_TEXT_ZH, { turn: 2, step: 1 });
        await api.stopTurn();
        assert.ok(api.pendingOf(ROOT), '★ 先挂上待提醒');
        await api.step(3); // currentTurns=3, stepSeq=2
        api.toolResult('goal_ask', { action: 'ask', questions: [{ id: 'q1', question: '选哪套？' }] });
        const cleared = await api.step(3); // 同一 turn 下一步：goalAskCalled true ⇒ 清除
        assert.equal(cleared.followupTexts.length, 0, '★ 模型已挂卡 ⇒ 不注入');
        assert.equal(api.pendingOf(ROOT), null, '★ 待提醒清除');
        assert.equal((await api.audit()).length, 0);
        // 即使后面 turn 结束会 due，也早已没有待提醒。
        await api.stopTurn();
        assert.equal((await api.step(5)).followupTexts.length, 0);
        assert.equal((await api.audit()).length, 0);
    } finally {
        api.cleanup();
    }
});

test('当前已有 pending 挂起问题 ⇒ 命中时抑制不挂新待提醒；挂起后出现 pending ⇒ 清掉不发', async () => {
    // ① 记录时已有 pending 问题。
    const pendingA = [{ callId: 'card-old', status: 'pending', questions: [{ id: 'q1', question: '旧问题还没答' }] }];
    let api = boot({ pendingList: pendingA });
    try {
        await settleMicrotasks();
        await api.step(2);
        api.reply(ASK_TEXT_ZH, { turn: 2, step: 1 });
        await api.stopTurn();
        assert.equal(api.pendingOf(ROOT), null, '★ 已有挂起问题（pending-question 会管）⇒ 不挂新待提醒');
        await api.step(3);
        await api.stopTurn();
        assert.equal((await api.step(4)).followupTexts.length, 0, '★ 不注入');
        const auditRows = (await api.audit()).filter((row) => row.class === GOAL_ASK_FOLLOWUP_CLASS);
        assert.equal(auditRows.length, 0, '★ 无 goal-ask-followup 审计');
    } finally {
        api.cleanup();
    }
    // ② 先挂上待提醒，随后出现 pending 问题 ⇒ pre-step 复核时清掉不发。
    const pendingB = [];
    api = boot({ pendingList: pendingB });
    try {
        await settleMicrotasks();
        await api.step(2);
        api.reply(ASK_TEXT_ZH, { turn: 2, step: 1 });
        await api.stopTurn();
        assert.ok(api.pendingOf(ROOT), '★ 先挂上待提醒');
        await api.step(3);
        await api.stopTurn(); // dueNextStep=true
        pendingB.push({ callId: 'card-late', status: 'pending', questions: [{ id: 'q2', question: '后来挂起的问题' }] });
        const cleared = await api.step(4);
        assert.equal(cleared.followupTexts.length, 0, '★ 已有挂起问题 ⇒ 清掉不发');
        assert.equal(api.pendingOf(ROOT), null);
        const auditRows = (await api.audit()).filter((row) => row.class === GOAL_ASK_FOLLOWUP_CLASS);
        assert.equal(auditRows.length, 0);
    } finally {
        api.cleanup();
    }
});

// ── 独立开关 / 审计 ──────────────────────────────────────────────────────────

test('独立开关关闭：走统一出口写 injected:false/chars:0 + 开关说明，清待提醒不重试；重开不补发，新问句才再触发', async () => {
    const api = boot({ toggles: { 'goal-ask-followup': false } });
    try {
        await api.step(2);
        api.reply(ASK_TEXT_ZH, { turn: 2, step: 1 });
        await api.stopTurn();
        assert.ok(api.pendingOf(ROOT), '★ 命中仍记待提醒（等到期出口按开关处理）');
        await api.step(3);
        await api.stopTurn();
        assert.equal(api.pendingOf(ROOT).dueNextStep, true);
        const off = await api.step(4);
        assert.equal(off.followupTexts.length, 0, '★ 开关关掉不注入');
        const rows = await api.audit();
        assert.equal(rows.length, 1, '★ 关掉也写一行审计');
        assert.deepEqual(rows[0], {
            at: rows[0].at,
            sessionId: ROOT,
            turn: 4,
            class: 'goal-ask-followup',
            chars: 0,
            reason: `${GOAL_ASK_FOLLOWUP_AUDIT_REASON}；该类注入被设置页开关关掉`,
            injected: false,
        });
        assert.equal(api.pendingOf(ROOT), null, '★ 关掉时仍清掉待提醒，不重试');
        assert.equal(api.stateFile().sessions[ROOT].triggerCount, 1, '★ 到期即记触发一次（无论开关）');
        // 重新打开：旧待提醒不补发。
        api.writeToggles({});
        for (const turn of [5, 6]) {
            assert.equal((await api.step(turn)).followupTexts.length, 0, `★ 重开后 turn ${turn} 不补发`);
        }
        assert.equal((await api.audit()).length, 1);
        // 新问句命中 ⇒ 再走一轮自然触发。
        api.reply(ASK_TEXT_ZH, { turn: 7, step: 1 });
        await api.stopTurn();
        assert.ok(api.pendingOf(ROOT), '★ 新问句重新记待提醒');
        await api.step(8);
        await api.stopTurn();
        const on = await api.step(9);
        assert.equal(on.followupTexts.length, 1, '★ 重开后的新问句正常注入一次');
        assert.equal(on.followupTexts[0], GOAL_ASK_FOLLOWUP_TEXT);
        const rows2 = await api.audit();
        assert.equal(rows2.length, 2);
        assert.equal(rows2[1].injected, true);
        assert.equal(rows2[1].chars, 127);
        assert.equal(rows2[1].turn, 9);
    } finally {
        api.cleanup();
    }
});

test('独立开关：关掉 milestone-reminder 不影响 goal-ask-followup 注入；两类审计各归各的 class', async () => {
    const api = boot({ toggles: { 'milestone-reminder': false } });
    try {
        await api.step(2);
        api.reply(ASK_TEXT_ZH, { turn: 2, step: 1 });
        await api.stopTurn();
        await api.step(3);
        await api.stopTurn();
        const due = await api.step(4);
        assert.equal(due.followupTexts.length, 1, '★ 另一类开关关掉不影响本类');
        assert.equal((await api.audit(GOAL_ASK_FOLLOWUP_CLASS)).length, 1);
        assert.equal((await api.audit(MILESTONE_REMINDER_CLASS)).length, 0);
    } finally {
        api.cleanup();
    }
});

// ── 主会话边界 / 尾部窗口 ────────────────────────────────────────────────────

test('只在主会话 root 判定：子会话最终回复命中不挂待提醒、不注入；主会话照常', async () => {
    const api = boot();
    try {
        api.addMember(MEMBER, ROOT);
        await api.step(2, { sid: MEMBER });
        api.reply(ASK_TEXT_ZH, { sid: MEMBER, turn: 2, step: 1 });
        await api.stopTurn(MEMBER);
        assert.equal(api.pendingOf(MEMBER), null, '★ 子会话不挂待提醒');
        assert.equal(api.stateFile(), null, '★ 子会话不写状态文件');
        await api.step(3, { sid: MEMBER });
        await api.stopTurn(MEMBER);
        assert.equal((await api.step(4, { sid: MEMBER })).followupTexts.length, 0, '★ 子会话不注入');
        assert.equal((await api.audit()).length, 0);
        // 主会话同一套流程照常工作。
        await api.step(2);
        api.reply(ASK_TEXT_ZH, { turn: 2, step: 1 });
        await api.stopTurn();
        assert.ok(api.pendingOf(ROOT), '★ 主会话照常挂待提醒');
        await api.step(3);
        await api.stopTurn();
        assert.equal((await api.step(4)).followupTexts.length, 1, '★ 主会话照常注入');
    } finally {
        api.cleanup();
    }
});

test('末尾 500 码点窗口：长前缀后放在末尾的英文请求命中；命中被推到窗口外的中文请求不命中', async () => {
    const api = boot();
    try {
        await api.step(2);
        // 英文请求在末尾（前面是长段落）⇒ 命中。
        api.reply(`${'Long progress update. '.repeat(60)}Please confirm the scope.`, { turn: 2, step: 1 });
        await api.stopTurn();
        assert.ok(api.pendingOf(ROOT), '★ 末尾窗口内的英文请求命中');
        // 先把这条待提醒清掉（用用户回复自然清除）。
        const cleared = await api.step(3, { messages: [humanMessage('u-clear', '先这样')] });
        assert.equal(cleared.followupTexts.length, 0);
        assert.equal(api.pendingOf(ROOT), null);
        // 中文请求后跟一大段（超出末尾 500 码点）⇒ 不命中。
        api.reply(`请确认这个方案。${'后续进度说明。'.repeat(100)}`, { turn: 4, step: 1 });
        await api.stopTurn();
        assert.equal(api.pendingOf(ROOT), null, '★ 窗口外请求不命中');
        await api.step(5);
        await api.stopTurn();
        assert.equal((await api.step(6)).followupTexts.length, 0);
        assert.equal((await api.audit()).length, 0);
    } finally {
        api.cleanup();
    }
});

// ── 状态落盘 / 跨重启 / 坏状态 fail-open ─────────────────────────────────────

test('状态落盘跨重启：pending 与 askedStep 保留，累计 12 步计数不重置；损坏/缺失状态 fail-open 不崩', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gaf-restart-'));
    try {
        let api = boot({ dir });
        await api.step(2); // stepSeq=1
        api.reply(ASK_TEXT_ZH, { turn: 2, step: 1 });
        await api.stopTurn();
        assert.ok(api.pendingOf(ROOT), '★ 待提醒已落盘');
        assert.equal(api.pendingOf(ROOT).askedStep, 1);
        await api.step(3); // stepSeq=2（跨过一步，未到期）
        assert.equal((await api.audit()).length, 0);
        // ── 重新 apply（同 stateDir、新 ctx/handlers）：待提醒和步序都续算。
        api = boot({ dir });
        assert.ok(api.pendingOf(ROOT), '★★ 重启后待提醒仍在');
        assert.equal(api.pendingOf(ROOT).askedStep, 1, '★★ askedStep 跨重启保留');
        // stepSeq 已到 2；再走 10 步到 stepSeq=12（步差 11）都不应到期。
        for (let i = 1; i <= 10; i += 1) {
            const stepped = await api.step(4);
            assert.equal(stepped.followupTexts.length, 0, `★ 重启后第 ${i} 步（步差 ${i + 1}）不到期`);
        }
        // 下一步 stepSeq=13（差 12）⇒ 到期注入一次（重启没有重置计数）。
        const due = await api.step(4);
        assert.equal(due.followupTexts.length, 1, '★★ 重启后累计到第 12 个模型步照常到期一次');
        assert.equal(due.followupTexts[0], GOAL_ASK_FOLLOWUP_TEXT);
        assert.equal((await api.audit()).length, 1);
        api.cleanup();
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }

    // 损坏状态：按空状态继续（不崩、不注入），新问句仍能正常挂上并触发。
    const bad = boot({ rawState: '{not valid json' });
    try {
        await bad.step(2);
        bad.reply(ASK_TEXT_ZH, { turn: 2, step: 1 });
        await bad.stopTurn();
        assert.ok(bad.pendingOf(ROOT), '★ 损坏状态按空状态继续，新问句照常挂上');
        await bad.step(3);
        await bad.stopTurn();
        assert.equal((await bad.step(4)).followupTexts.length, 1, '★ 损坏状态不影响后续注入');
    } finally {
        bad.cleanup();
    }
});

// ── 最终回复只喂「待用户决定提醒」；旧里程碑完成句消费者已退场（0.5.8 → B+C） ─────────

test('旧完成句消费者退场后：同回合最终回复仍被待用户决定提醒完整读到并注入；里程碑更新提醒不再由完成句触发/不双发', async () => {
    const api = boot();
    try {
        await api.declare(ROOT);
        await api.step(1); // stepSeq=1：2026-12-29 改造后首回合首步不再注入就绪提醒 / 极短进度行（也不产生审计）
        const milestoneRowsAtStart = await api.audit(MILESTONE_REMINDER_CLASS);
        assert.equal(milestoneRowsAtStart.length, 0, '首步无就绪提醒 / 进度行 / 兜底审计');
        assert.equal(milestoneRowsAtStart.some((row) => String(row.reason).includes('命中可能的完成句')), false, '旧完成句审计理由不再出现');
        // 同一条最终回复：既有完成句（旧里程碑消费者已退场），又有「请确认…」（待用户决定命中）。
        api.reply('已完成：里程碑更新提醒已经接入统一注入出口。请确认下一步是否继续。', { turn: 1, step: 1 });
        await api.stopTurn();
        // 待用户决定分类仍完整读到同一份最终回复 → 挂待提醒；旧里程碑消费者不再记命中、不写审计。
        const pending = api.pendingOf(ROOT);
        assert.ok(pending && typeof pending === 'object', '★★ 待用户决定分类读到了同一份最终回复（挂上待提醒）');
        assert.equal(pending.askedTurn, 1);
        assert.equal(pending.askedStep, 1);
        assert.equal((await api.audit(GOAL_ASK_FOLLOWUP_CLASS)).length, 0, '待用户决定提醒尚未注入');
        assert.equal((await api.audit(MILESTONE_REMINDER_CLASS)).length, milestoneRowsAtStart.length, 'turn-stopping 不再产生旧里程碑更新提醒/审计');
        // 下一模型步（turn 1 下一步）：旧完成句不得触发 179 字更新提醒；待提醒尚未到期（同一 turn）仍在。
        const next = await api.step(1);
        assert.equal(next.milestoneTexts.length, 0, '★★ 旧里程碑更新提醒不再由最终回复完成句触发（不双发）');
        assert.equal(next.followupTexts.length, 0, '★ 待用户决定提醒此时未到期');
        assert.ok(api.pendingOf(ROOT), '★ 旧消费者退场不影响待用户决定状态');
        assert.equal((await api.audit(MILESTONE_REMINDER_CLASS)).length, milestoneRowsAtStart.length, '下一步也没有额外里程碑提醒审计');
        assert.equal((await api.audit(GOAL_ASK_FOLLOWUP_CLASS)).length, 0);
        // 下一 turn（turn 2）结束 ⇒ 待用户决定到期；再下一模型步注入一次。
        await api.step(2);
        await api.stopTurn();
        assert.equal(api.pendingOf(ROOT).dueNextStep, true);
        const due = await api.step(3);
        assert.equal(due.followupTexts.length, 1, '★ 待用户决定提醒到期注入一次');
        assert.equal(due.milestoneTexts.length, 0, '★ 旧里程碑提醒不出现');
        assert.equal((await api.audit(MILESTONE_REMINDER_CLASS)).length, milestoneRowsAtStart.length, '★ 里程碑类审计无旧完成句新增');
        const followRows = await api.audit(GOAL_ASK_FOLLOWUP_CLASS);
        assert.equal(followRows.length, 1, '★ 待用户决定审计 1 行，class 正确');
        assert.equal(followRows[0].injected, true);
        assert.equal(followRows[0].chars, 127);
        assert.equal(followRows[0].reason, GOAL_ASK_FOLLOWUP_AUDIT_REASON);
        assert.equal(api.pendingOf(ROOT), null);
    } finally {
        api.cleanup();
    }
});

// ── ★★ P1/P2：停等机制（纯等待用户时暂停原生目标自动续跑；用户回话后恢复） ──────────

test('★★ P2：待答问题已挂起且无子代理 ⇒ 回合收尾 disarm 一次；用户回话 ⇒ resume 当前 ref；恢复当轮不立刻二次暂停', async () => {
    const pendingList = [{ callId: 'card-p2', status: 'pending', questions: [{ id: 'q1', question: '选哪套？' }] }];
    let activation = 'armed';
    let disarmCalls = 0;
    const resumeCalls = [];
    const goals = {
        get: () => ({ id: 'goal-p2', revision: 7, phase: 'active', activation }),
        disarm: () => { disarmCalls += 1; activation = 'disarmed'; },
        resume: (agent, ref) => { resumeCalls.push({ agent, ref }); activation = 'armed'; },
    };
    const api = boot({ pendingList, goals });
    try {
        await settleMicrotasks();
        await api.step(1);
        await api.stopTurn();
        assert.equal(disarmCalls, 1, '★ 待答问题已挂起且没有子代理在跑 ⇒ 回合收尾暂停原生目标一次');
        // 自动续轮（不是用户回话）不恢复。
        await api.step(2);
        assert.equal(resumeCalls.length, 0, '★ 自动续轮不是用户回话 ⇒ 不恢复');
        await api.stopTurn();
        assert.equal(disarmCalls, 1, '★ 同一等待段只 disarm 一次（不重复调用宿主暂停）');
        // 用户回话 ⇒ 下一轮 pre-step 恢复自动续跑。
        await api.step(3, { messages: [humanMessage('u-reply', '我选方案 A，按这个做')] });
        assert.equal(resumeCalls.length, 1, '★ 用户回话后恢复原生目标一次');
        assert.deepEqual(resumeCalls[0].ref, { id: 'goal-p2', revision: 7 }, '★ resume 用当前 goal 的 {id, revision}');
        assert.equal(activation, 'armed', '★ 目标恢复为 armed（自动续跑恢复）');
        // 恢复当轮收尾不立刻再暂停（即使旧 pending 投影还在，也给这一轮把活干完的机会）。
        await api.stopTurn();
        assert.equal(disarmCalls, 1, '★ 恢复当轮不立刻二次暂停');
        // 旧问题被结算后 ⇒ 后续回合不再暂停。
        pendingList.length = 0;
        await api.step(4);
        await api.stopTurn();
        assert.equal(disarmCalls, 1, '★ 待答问题结算后不再暂停');
        const debts = await api.service.debts.list(ROOT);
        for (const gone of ['idle-interrupted', 'tool-fail-interrupted', 'loop-interrupted']) {
            assert.equal(debts.some((one) => String(one?.check ?? '') === gone), false, '★ 停等不新增旧红条：' + gone);
        }
    } finally {
        api.cleanup();
    }
});

test('★★ P2：待答问题已挂起但仍有运行中子代理 ⇒ 不误停；子代理跑完后回合收尾才暂停', async () => {
    const pendingList = [{ callId: 'card-sub', status: 'pending', questions: [{ id: 'q1', question: '选哪套？' }] }];
    const statuses = new Map([['sub-1', 'running']]);
    const subagents = {
        rootOf: () => ({ id: ROOT }),
        listDescendants: async () => [{ id: 'sub-1', kind: 'child' }],
    };
    let activation = 'armed';
    let disarmCalls = 0;
    const goals = {
        get: () => ({ id: 'goal-sub', revision: 1, phase: 'active', activation }),
        disarm: () => { disarmCalls += 1; activation = 'disarmed'; },
        resume: () => { activation = 'armed'; },
    };
    const api = boot({ pendingList, goals, subagents, statuses });
    try {
        api.addMember('sub-1', ROOT);
        await settleMicrotasks();
        await api.step(1);
        await api.stopTurn();
        assert.equal(disarmCalls, 0, '★★ 还有运行中的子代理（别的活在跑）⇒ 不得误停原生目标');
        statuses.set('sub-1', 'inactive');
        await api.step(2);
        await api.stopTurn();
        assert.equal(disarmCalls, 1, '★ 子代理跑完且只剩待答问题 ⇒ 回合收尾才暂停一次');
    } finally {
        api.cleanup();
    }
});

test('★★ P2：goal-ask-followup 命中注入 ⇒ 本回合收尾 disarm 一次；有运行中子代理时不停', async () => {
    // ① 无子代理：提醒注入后本回合收尾暂停原生目标（pre-step 不打断当前回合）。
    let activation = 'armed';
    let disarmCalls = 0;
    const goals = {
        get: () => ({ id: 'goal-fu', revision: 2, phase: 'active', activation }),
        disarm: () => { disarmCalls += 1; activation = 'disarmed'; },
        resume: () => { activation = 'armed'; },
    };
    let api = boot({ goals });
    try {
        await api.step(2);
        api.reply(ASK_TEXT_ZH, { turn: 2, step: 1 });
        await api.stopTurn();
        await api.step(3);
        await api.stopTurn();
        const due = await api.step(4);
        assert.equal(due.followupTexts.length, 1, '★ 到期注入待用户决定提醒');
        assert.equal(due.followupTexts[0], GOAL_ASK_FOLLOWUP_TEXT);
        assert.equal(disarmCalls, 0, '★ pre-step 只排停等，不在回合中途 disarm（避免打断当前回合）');
        await api.stopTurn();
        assert.equal(disarmCalls, 1, '★★ goal-ask-followup 命中后本回合收尾暂停原生目标一次');
        await api.stopTurn();
        assert.equal(disarmCalls, 1, '★ 同一等待段不重复 disarm');
    } finally {
        api.cleanup();
    }
    // ② 有运行中的子代理：提醒照常注入，但不安排暂停（不能误停）。
    let activation2 = 'armed';
    let disarmCalls2 = 0;
    const goals2 = {
        get: () => ({ id: 'goal-fu2', revision: 2, phase: 'active', activation: activation2 }),
        disarm: () => { disarmCalls2 += 1; activation2 = 'disarmed'; },
        resume: () => { activation2 = 'armed'; },
    };
    const statuses = new Map([['sub-1', 'running']]);
    const subagents = {
        rootOf: () => ({ id: ROOT }),
        listDescendants: async () => [{ id: 'sub-1', kind: 'child' }],
    };
    api = boot({ goals: goals2, subagents, statuses });
    try {
        api.addMember('sub-1', ROOT);
        await api.step(2);
        api.reply(ASK_TEXT_ZH, { turn: 2, step: 1 });
        await api.stopTurn();
        await api.step(3);
        await api.stopTurn();
        const due2 = await api.step(4);
        assert.equal(due2.followupTexts.length, 1, '★ 有子代理在跑时提醒照常注入');
        await api.stopTurn();
        assert.equal(disarmCalls2, 0, '★★ 仍有运行中子代理 ⇒ 不误停原生目标');
    } finally {
        api.cleanup();
    }
});

test('★★ P1：空转单独命中只提醒不误停；待答问题挂起后（只剩等用户）回合收尾 disarm 一次，同段不重复', async () => {
    const pendingList = [];
    let activation = 'armed';
    let disarmCalls = 0;
    const goals = {
        get: () => ({ id: 'goal-idle', revision: 4, phase: 'active', activation }),
        disarm: () => { disarmCalls += 1; activation = 'disarmed'; },
        resume: () => { activation = 'armed'; },
    };
    const api = boot({ pendingList, goals });
    try {
        await settleMicrotasks();
        const toolResult = async (turn, ok = false) => {
            await api.handlers.get('tools/result')(
                { name: 'ops_grep', args: { pattern: `x${turn}` }, agent: { id: ROOT, session: { id: ROOT } } },
                { content: ok ? `完成结果 ${turn}` : '同样的报错', isError: !ok },
            );
        };
        const stopping = async (turn) => {
            await api.handlers.get('agent/turn-stopping')({
                agent: { id: ROOT, session: { id: ROOT } },
                turn: { id: String(turn) },
                messages: [],
            });
        };
        await api.step(1, { messages: [humanMessage('u-idle-start', '帮我把周报发给张三')] });
        for (let i = 0; i < 4; i += 1) await toolResult(1);
        await stopping(1);
        let sawIdleSoft = false;
        for (let turn = 2; turn <= 7; turn += 1) {
            const decision = await api.step(turn);
            if (decision.systemTexts.includes(idleSoftText())) sawIdleSoft = true;
            for (let i = 0; i < 4; i += 1) await toolResult(turn);
            await stopping(turn);
        }
        assert.equal(sawIdleSoft, true, '★ 空转软提示已注入（新文案含 goal_ask 挂起指引）');
        assert.equal(disarmCalls, 0, '★★ 只有空转、没有待答问题/等待用户信号 ⇒ 不误停（留给模型换思路）');
        // 模型把问题挂起（只剩等用户）⇒ 下一回合收尾真正暂停原生目标。
        pendingList.push({ callId: 'card-idle', status: 'pending', questions: [{ id: 'q1', question: '选哪套？' }] });
        await api.step(8);
        await stopping(8);
        assert.equal(disarmCalls, 1, '★★ 空转/等待用户命中且无子代理在跑 ⇒ 回合收尾 disarm 一次');
        await api.step(9);
        await stopping(9);
        assert.equal(disarmCalls, 1, '★ 同一等待段只 disarm 一次');
    } finally {
        api.cleanup();
    }
});

test('★★ F2：待答问题已挂起但本轮仍在推进（有进展）⇒ 不误停；下一轮无进展才暂停', async () => {
    const pendingList = [{ callId: 'card-progress', status: 'pending', questions: [{ id: 'q1', question: '选哪套？' }] }];
    let activation = 'armed';
    let disarmCalls = 0;
    const goals = {
        get: () => ({ id: 'goal-progress', revision: 3, phase: 'active', activation }),
        disarm: () => { disarmCalls += 1; activation = 'disarmed'; },
        resume: () => { activation = 'armed'; },
    };
    const api = boot({ pendingList, goals });
    try {
        await settleMicrotasks();
        await api.step(1);
        // 本轮有成功工具调用（有推进）⇒ 还有别的活可做，不能因为挂了问题就停。
        api.toolResult('pwsh', { command: 'echo progress' }, { callId: 'c-progress' });
        await api.stopTurn();
        assert.equal(disarmCalls, 0, '★★ 待答问题已挂起但本轮仍有进展 ⇒ 不暂停（保持 goal_ask 非阻塞语义）');
        // 下一轮没有任何进展（仍是同一挂起问题）⇒ 只剩等用户，才在收尾暂停一次。
        await api.step(2);
        await api.stopTurn();
        assert.equal(disarmCalls, 1, '★★ 无进展且待答问题仍挂起 ⇒ 回合收尾暂停原生目标一次');
    } finally {
        api.cleanup();
    }
});

test('★★ F1：等你拍板分支读真实子代理数；子代理在跑⇒不误停，跑完后收尾才 disarm', async () => {
    const statuses = new Map([['sub-1', 'running']]);
    const subagents = {
        rootOf: () => ({ id: ROOT }),
        listDescendants: async () => [{ id: 'sub-1', kind: 'child' }],
    };
    let activation = 'armed';
    let disarmCalls = 0;
    const goals = {
        get: () => ({ id: 'goal-wait', revision: 5, phase: 'active', activation }),
        disarm: () => { disarmCalls += 1; activation = 'disarmed'; },
        resume: () => { activation = 'armed'; },
    };
    const api = boot({ goals, subagents, statuses });
    try {
        api.addMember('sub-1', ROOT);
        await api.service.ledger.append({
            goalId: ROOT, revision: 1, at: 1000, kind: 'declare', from: null, to: CONTRACT,
            reason: '首次声明目标契约', by: 'model',
        });
        await api.service.ledger.append({
            goalId: ROOT, revision: await api.service.ledger.currentRevision(ROOT), at: 2000,
            kind: 'pause', from: CONTRACT, to: CONTRACT, reason: '等你拍板：请选方案', by: 'reviewer', state: 'paused',
        });
        await api.step(1);
        await api.stopTurn();
        await new Promise((resolve) => setTimeout(resolve, 30));
        assert.equal(disarmCalls, 0, '★★ 等你拍板 + 运行中子代理 ⇒ 不误停原生目标');
        statuses.set('sub-1', 'inactive');
        await api.step(2);
        await api.stopTurn();
        await new Promise((resolve) => setTimeout(resolve, 30));
        assert.equal(disarmCalls, 1, '★ 等你拍板 + 子代理跑完（无别的活在跑）⇒ 回合收尾 pause 一次');
    } finally {
        api.cleanup();
    }
});

test('★★ F3：暂停标记落盘 —— 模拟 DSH 重启后（宿主 active+disarmed）用户回话仍恢复自动续跑', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gaf-pause-restart-'));
    const pendingList = [{ callId: 'card-restart', status: 'pending', questions: [{ id: 'q1', question: '选哪套？' }] }];
    let activation = 'armed';
    let disarmCalls = 0;
    const resumeRefs = [];
    const goals = {
        get: () => ({ id: 'goal-restart', revision: 9, phase: 'active', activation }),
        disarm: () => { disarmCalls += 1; activation = 'disarmed'; },
        resume: (_agent, ref) => { resumeRefs.push(ref); activation = 'armed'; },
    };
    let api = boot({ dir, pendingList, goals });
    try {
        await settleMicrotasks();
        await api.step(1);
        await api.stopTurn();
        assert.equal(disarmCalls, 1, '★ 首次进程：只剩等用户时暂停一次');
        assert.equal(fs.existsSync(path.join(dir, 'goal-pause.json')), true, '★★ 暂停标记已落盘到 <stateDir>/goal-pause.json');
        // 模拟 DSH 重启：新的 apply 实例（内存标记丢失），宿主 goals 的 activation 是进程内状态 ⇒ 仍为 disarmed，durable phase 仍 active。
        activation = 'disarmed';
        api = boot({ dir, goals });
        await api.step(2, { messages: [humanMessage('u-after-restart', '按方案 A 继续')] });
        assert.deepEqual(resumeRefs, [{ id: 'goal-restart', revision: 9 }], '★★ 重启后用户回话仍能恢复原生目标自动续跑');
        assert.equal(activation, 'armed', '★ 目标恢复为 armed');
        const saved = JSON.parse(fs.readFileSync(path.join(dir, 'goal-pause.json'), 'utf8'));
        assert.equal(Object.prototype.hasOwnProperty.call(saved.sessions, ROOT), false, '★ 恢复后清掉落盘标记');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
