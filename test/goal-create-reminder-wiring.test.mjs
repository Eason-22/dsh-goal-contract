/**
 * 目标创建提醒（goal-create-reminder）—— 运行层接线测试（2026-12-17 rev2 口径）。
 *
 * 修订后的口径：
 *   · 规则层：新类唯一、默认开、末尾紧跟 milestone-reminder；旧 noGoal 残留清零；
 *   · 只在主会话（root）、本会话没有「正在推进的目标」、且宿主 turn 为正偶数（第 2、4、6…轮）时注入一次；
 *     同一回合多步绝不重复；奇数轮永不注入；
 *   · 不再看是否动过手 / 交付证据 / 工具调用 / 步数：一次工具调用都没有的 turn 2 也照常提醒；
 *   · 「正在推进」= 建过目标 + active + 不在等你拍板 + 无待确认完成申请；只有它压住提醒、不写该类审计；
 *     已暂停 / 已完成 / 等你确认完成 / 等你拍板的旧目标仍照常提醒；amend 回 active 且无待确认申请后重新压住提醒；
 *   · 先提醒后 declare 也停止；
 *   · 只提醒主会话：子会话 / 嵌套子会话的 pre-step 不注入、不留状态；root 未知保守不注入；
 *   · turn 缺失 / 非整数 / 非正数 → 不注入（不猜奇偶，不再用真人消息标识兜底）；
 *   · 状态落盘 / 重启续算 / 损坏与旧字段降级；独立开关关掉仍写 injected:false, chars:0 且不推进实际注入态；
 *   · 错误路径 fail-open；不依赖 AgentTeams 或任何第三方插件事件。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { apply, USER_SPOKE_AT } from '../src/index.js';
import * as rules from '../src/rules.js';
import { flushBoundedAppends } from '../src/state-route.js';
import {
    GOAL_CREATE_REMINDER_CLASS,
    GOAL_CREATE_REMINDER_STATE_FILE,
    GOAL_CREATE_REMINDER_TEXT,
} from '../src/goal-create-reminder.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/goal-create-reminder-wiring.test.mjs' });

const quiet = { info() {}, warn() {}, debug() {}, error() {} };

const ROOT = 'session-gc-root';
const MEMBER = 'session-gc-member';
const NESTED = 'session-gc-nested';
const REMINDER_REASON = '双数轮且本会话没有正在推进的目标（同回合至多提醒一次，直到创建目标）';
const CLOSED_REASON = `${REMINDER_REASON}；该类注入被设置页开关关掉`;
const TEXT_CHARS = 210;

const CONTRACT = {
    objective: '完成目标创建提醒接线',
    allow: ['src/**'],
    deny: [],
    milestones: [
        {
            id: 'm1',
            title: '目标创建提醒接线通过',
            trigger: '',
            acceptance: [
                { id: 'a1', claim: '目标创建提醒接线', checks: [], judge: 'model', rubric: [], done: false, doneAt: 0, evidence: '', attempts: 0, waived: false },
            ],
        },
    ],
};

// 2026-12-19 方案 §2.2《目标已完成·后续提醒》逐字文案（独立字面量，不从源码常量取值）。
const COMPLETED_TEXT = '【目标已完成·后续提醒】这个目标已经完成。请先看用户想做什么：如果用户要继续原来的目标，用 goal_lifecycle(action:"restart") 恢复；如果用户要给这个目标新增里程碑，用 goal_milestone(action:"add")；如果用户要改目标或验收，先用 goal_ask 跟用户确认，再用 goal_lifecycle(action:"amend") 修改。已经有目标契约时，不要再调 goal_lifecycle(action:"declare") 当作新建目标；没有要继续的事，就忽略本条。';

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

function makeContext({ agents = true, table, agentsThrows = null } = {}) {
    const handlers = new Map();
    const registeredTools = new Map();
    const agentsService = {
        get: (id) => {
            if (typeof agentsThrows === 'function' && agentsThrows() === true) throw new Error('agents service unavailable');
            return table.get(id);
        },
    };
    const ctx = {
        logger: quiet,
        provide: () => {},
        reflect: {
            get: (name) => (name === 'agents' && agents === true ? agentsService : undefined),
        },
        inject: (_deps, cb) => cb({
            tools: {
                register: (definition) => {
                    if (definition && typeof definition.name === 'string') registeredTools.set(definition.name, definition);
                    return () => {};
                },
                guard: () => () => {},
            },
            effect: () => {},
        }),
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    return { ctx, handlers, registeredTools };
}

function makeApi(dir, handlers, service, table, registeredTools = new Map()) {
    const statePath = () => path.join(dir, GOAL_CREATE_REMINDER_STATE_FILE);
    const append = async (entry, sid = ROOT) => service.ledger.append({ goalId: sid, at: 2000, by: 'model', ...entry });
    const api = {
        dir,
        handlers,
        service,
        table,
        tools: registeredTools,
        cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
        addRoot: (id = ROOT) => { table.set(id, agentRecord(id)); },
        addMember: (id, parent, header = {}) => {
            table.set(id, agentRecord(id, {
                origin: 'subagent',
                parentSession: parent,
                delegationDepth: 1,
                ...header,
            }));
        },
        writeToggles: (toggles) => {
            fs.writeFileSync(path.join(dir, 'injection-toggles.json'), JSON.stringify(toggles), 'utf8');
        },
        stateRaw: () => {
            const file = statePath();
            return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
        },
        stateFile: () => {
            const file = statePath();
            return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
        },
        /** 模拟一次 pre-step（不调用任何工具）；turn 传 undefined 时 payload 不带 turn 字段。 */
        step: async (turn, { sid = ROOT, messages } = {}) => {
            const handler = handlers.get('agent/pre-step');
            assert.equal(typeof handler, 'function', 'apply 必须注册 agent/pre-step');
            const payload = { agent: { session: { id: sid } } };
            if (turn !== undefined) payload.turn = turn;
            const decided = messages === undefined
                ? [humanMessage(`u-${turn === undefined ? 'x' : String(turn)}`)]
                : messages;
            const decision = await handler(payload, async () => ({ messages: decided }));
            const allMessages = Array.isArray(decision?.messages) ? decision.messages : [];
            const reminderMessages = allMessages.filter((message) => {
                const text = messageTextOf(message);
                return text === GOAL_CREATE_REMINDER_TEXT || text === COMPLETED_TEXT;
            });
            const systemTexts = allMessages
                .filter((message) => message?.source?.kind === 'system')
                .map((message) => messageTextOf(message));
            return {
                decision,
                reminderMessages,
                systemTexts,
                reminders: reminderMessages.map((one) => messageTextOf(one)),
                completedReminders: reminderMessages.filter((one) => messageTextOf(one) === COMPLETED_TEXT),
                oldCreateReminders: reminderMessages.filter((one) => messageTextOf(one) === GOAL_CREATE_REMINDER_TEXT),
            };
        },
        /** 直接向账本追加 lifecycle/状态条目（restart / complete / pause 等）。 */
        lifecycle: async (kind, extra = {}, sid = ROOT) => {
            await service.ledger.append({
                goalId: sid,
                revision: 2,
                at: 3000,
                kind,
                from: CONTRACT,
                to: CONTRACT,
                reason: `测试 ${kind}`,
                by: 'model',
                ...extra,
            });
        },
        /** 追加一条里程碑（goal_milestone(action:"add") 的账本效果 = amend 回 active 且多一条 m2）。 */
        addMilestone: async (sid = ROOT, at = 3300) => {
            const next = {
                ...CONTRACT,
                milestones: [
                    ...CONTRACT.milestones,
                    { id: 'm2', title: '新增的里程碑', trigger: '', acceptance: [] },
                ],
            };
            await service.ledger.append({
                goalId: sid,
                revision: 3,
                at,
                kind: 'amend',
                from: CONTRACT,
                to: next,
                reason: '新增里程碑',
                by: 'model',
            });
        },
        declare: async (sid = ROOT) => {
            await service.ledger.append({
                goalId: sid,
                revision: 1,
                at: 1000,
                kind: 'declare',
                from: null,
                to: CONTRACT,
                reason: '首次声明目标契约',
                by: 'model',
            });
        },
        history: async (sid = ROOT) => service.ledger.history(sid),
        append,
        amend: async (sid = ROOT, revision = 2) => append({
            revision,
            at: 2000 + revision,
            kind: 'amend',
            from: CONTRACT,
            to: { ...CONTRACT, objective: `完成目标创建提醒接线（修订 ${revision}）` },
            reason: '恢复旧目标并调整验收口径',
        }, sid),
        audit: async (cls = GOAL_CREATE_REMINDER_CLASS) => {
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
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gc-reminder-')),
    state = null,
    rawState = null,
    agents = true,
    table = null,
    agentsThrows = null,
    toggles = null,
} = {}) {
    if (rawState !== null) {
        fs.writeFileSync(path.join(dir, GOAL_CREATE_REMINDER_STATE_FILE), rawState, 'utf8');
    } else if (state !== null) {
        fs.writeFileSync(path.join(dir, GOAL_CREATE_REMINDER_STATE_FILE), JSON.stringify(state), 'utf8');
    }
    if (toggles !== null) {
        fs.writeFileSync(path.join(dir, 'injection-toggles.json'), JSON.stringify(toggles), 'utf8');
    }
    const agentsTable = table ?? new Map();
    if (table === null && agents === true) agentsTable.set(ROOT, agentRecord(ROOT));
    const { ctx, handlers, registeredTools } = makeContext({ agents, table: agentsTable, agentsThrows });
    const service = apply(ctx, { stateDir: dir });
    return makeApi(dir, handlers, service, agentsTable, registeredTools);
}

const EXPECTED_ENTRY_KEYS = ['completedAt', 'completedFreezeStartTurn', 'lastInjectedAt', 'lastInjectedTurnKey', 'lastSuppressedTurnKey'];
const CONTRACT_KINDS = new Set(['declare', 'amend', 'accept', 'note', 'owe', 'complete']);
const contractKindsOf = (entries) => entries.map((entry) => entry.kind).filter((kind) => CONTRACT_KINDS.has(kind));

// ── 规则层 ───────────────────────────────────────────────────────────────────

test('T-GC1 规则层（v4 六类）：goal-create-reminder 唯一、默认开、紧跟 milestone-reminder（其后是 goal-ask-followup）；旧 noGoal 残留清零', () => {
    const classes = rules.INJECTION_TOGGLE_CLASSES;
    assert.deepEqual([...classes], [
        'subagent-interrupt', 'recall', 'closing-list',
        'milestone-reminder', 'goal-create-reminder', 'goal-ask-followup',
    ], 'v4 只保留六个事件类，goal-create-reminder 紧跟 milestone-reminder、其后是 goal-ask-followup');
    assert.equal(classes.filter((one) => one === 'goal-create-reminder').length, 1, '类名唯一');
    assert.equal(classes.indexOf('goal-create-reminder'), classes.indexOf('milestone-reminder') + 1, '紧跟 milestone-reminder');
    assert.equal(classes.indexOf('goal-ask-followup'), classes.indexOf('goal-create-reminder') + 1, 'goal-ask-followup 紧随其后');
    for (const one of classes) {
        assert.equal(rules.INJECTION_TOGGLE_DEFAULTS[one], true, '既有事件类 ' + one + ' 默认值仍为 true');
    }
    assert.deepEqual(Object.keys(rules.INJECTION_TOGGLE_DEFAULTS).sort(), [...classes].sort());
    for (const gone of ['repeat-correction', 'repeat-soft', 'idle-guard', 'round-control', 'session-status-line', 'detector-notice', 'unhandled-message', 'task-notice', 'pending-question']) {
        assert.equal(classes.includes(gone), false, 'v4 已删旧类/内部类不得复活：' + gone);
    }
    assert.equal(Object.hasOwn(rules, 'noGoalReminderText'), false, 'rules.js 不再导出旧死函数');
    const rulesSource = fs.readFileSync(new URL('../src/rules.js', import.meta.url), 'utf8');
    assert.equal(/noGoalReminderText/u.test(rulesSource), false, 'rules.js 源码无旧死函数残留');
    const indexSource = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
    assert.equal(/noGoalReminderText|noGoalWork|noGoalTip/u.test(indexSource), false, 'index.js 源码无旧残留');
});

// ── 双数轮首次端到端 ─────────────────────────────────────────────────────────

test('T-GC2 双数轮无目标 → 该 turn 注入逐字新文案 + 审计 + 3 键状态；不自动建目标、不需要任何工具调用', async () => {
    const api = boot();
    try {
        const kindsBefore = contractKindsOf(await api.history());
        const step = await api.step(2);
        assert.equal(step.reminders.length, 1, 'turn 2 无目标 → 注入恰好一条（没有任何工具调用也照样提醒）');
        assert.equal(step.reminders[0], GOAL_CREATE_REMINDER_TEXT, '文案逐字一致');
        assert.equal(Array.from(GOAL_CREATE_REMINDER_TEXT).length, TEXT_CHARS, '新文案 210 码点');
        assert.equal(step.decision.messages.length, 2, '原有消息仍在 + 一条注入');
        assert.equal(step.decision.messages[0].id, 'u-2', '原有用户消息保留');
        assert.equal(step.decision.messages[0].role, 'user');
        const injected = step.reminderMessages[0];
        assert.equal(injected.source?.kind, 'system', '注入消息 source.kind=system');
        assert.ok(typeof injected.id === 'string' && injected.id.length > 0, '注入消息带稳定 id');
        // 审计恰一行 injected:true。
        const rows = await api.audit();
        assert.equal(rows.length, 1);
        assert.deepEqual(rows[0], {
            at: rows[0].at,
            sessionId: ROOT,
            turn: 2,
            class: GOAL_CREATE_REMINDER_CLASS,
            chars: TEXT_CHARS,
            reason: REMINDER_REASON,
            injected: true,
        });
        assert.ok(Number.isFinite(rows[0].at) && rows[0].at > 0);
        // 状态文件形状：只有 3 键，旧交付证据字段不存在。
        const state = api.stateFile();
        assert.equal(state.version, 1);
        assert.deepEqual(Object.keys(state.sessions), [ROOT]);
        const entry = state.sessions[ROOT];
        assert.deepEqual(Object.keys(entry).sort(), EXPECTED_ENTRY_KEYS);
        assert.equal(entry.lastInjectedTurnKey, 'turn:2');
        assert.ok(entry.lastInjectedAt > 0);
        assert.equal(entry.lastSuppressedTurnKey, '');
        assert.equal(Object.hasOwn(entry, 'deliverySeen'), false);
        assert.equal(Object.hasOwn(entry, 'evidenceAt'), false);
        // 不自动 declare / accept / amend / note / owe。
        const kindsAfter = contractKindsOf(await api.history());
        assert.deepEqual(kindsAfter, kindsBefore, '不自动创建目标、不改契约账本');
        assert.deepEqual(kindsAfter, []);
    } finally {
        api.cleanup();
    }
});

// ── 同 turn 多步不重复 ───────────────────────────────────────────────────────

test('T-GC3 同 turn 多步不重复提醒：turn 2 第一步注一次，之后同 turn 多步 0 次、审计仍 1 行', async () => {
    const api = boot();
    try {
        const first = await api.step(2);
        assert.equal(first.reminders.length, 1);
        assert.equal((await api.audit()).length, 1);
        for (let i = 0; i < 3; i += 1) {
            const again = await api.step(2);
            assert.equal(again.reminders.length, 0, `同一 turn 第 ${i + 2} 步不得再注入`);
            assert.equal(again.decision.messages.length, 1, '不追加任何提醒消息');
        }
        assert.equal((await api.audit()).length, 1, '审计仍恰 1 行');
        const state = api.stateFile();
        assert.equal(state.sessions[ROOT].lastInjectedTurnKey, 'turn:2');
        assert.equal(Object.hasOwn(state.sessions[ROOT], 'deliverySeen'), false);
    } finally {
        api.cleanup();
    }
});

// ── 奇数轮不注入、偶数轮每轮一次，直到建目标 ─────────────────────────────────

test('T-GC4 奇数轮永不注入；双数轮（2、4、6…）每轮各一次直到建目标；已有目标后偶数轮也不注入', async () => {
    const api = boot();
    try {
        // 奇数轮：不注入、不写审计、不建状态文件。
        for (const odd of [1, 3, 5]) {
            const step = await api.step(odd);
            assert.equal(step.reminders.length, 0, `turn ${odd} 是奇数轮，不得提醒`);
            assert.equal(step.decision.messages.length, 1, '奇数轮不追加任何消息');
        }
        assert.equal(api.stateRaw(), null, '奇数轮不建状态文件');
        assert.equal((await api.audit()).length, 0, '奇数轮不写审计');

        // 偶数轮逐次提醒（2 → 4 → 6）。
        for (const [idx, even] of [2, 4, 6].entries()) {
            const step = await api.step(even);
            assert.equal(step.reminders.length, 1, `turn ${even} 应提醒一次`);
            assert.equal(step.reminders[0], GOAL_CREATE_REMINDER_TEXT);
            assert.equal((await api.audit()).length, idx + 1, `审计累计 ${idx + 1} 行`);
            assert.equal(api.stateFile().sessions[ROOT].lastInjectedTurnKey, `turn:${even}`);
            // 同一偶数轮再跑多步：不重复。
            assert.equal((await api.step(even)).reminders.length, 0, `turn ${even} 同轮第二步不重复`);
        }
        assert.equal((await api.audit()).length, 3);
        assert.equal(api.stateFile().sessions[ROOT].lastInjectedTurnKey, 'turn:6');

        // 建了目标 → 后续偶数轮都不再注入、不再写该类审计、状态不推进。
        await api.declare();
        for (const even of [8, 10]) {
            const step = await api.step(even);
            assert.equal(step.reminders.length, 0, `已有目标的 turn ${even} 不得提醒`);
        }
        assert.equal((await api.audit()).length, 3, '已有目标不写该类审计');
        assert.equal(api.stateFile().sessions[ROOT].lastInjectedTurnKey, 'turn:6', '已有目标不推进注入状态');
    } finally {
        api.cleanup();
    }
});

// ── 已有目标 ─────────────────────────────────────────────────────────────────

test('T-GC5 已有 active 目标不注入、不写该类审计、不建状态；先提醒后 declare 也立即停止', async () => {
    const pre = boot();
    try {
        await pre.declare();
        const step = await pre.step(2);
        assert.equal(step.reminders.length, 0, '开局已有目标：turn 2 也不提醒');
        assert.equal((await pre.audit()).length, 0, '不写该类审计');
        assert.equal(pre.stateRaw(), null, '不建状态文件');
    } finally {
        pre.cleanup();
    }

    const later = boot();
    try {
        assert.equal((await later.step(2)).reminders.length, 1, '先无目标 turn 2 提醒一次');
        await later.declare();
        assert.equal((await later.step(4)).reminders.length, 0, 'declare 后 turn 4 不再提醒');
        assert.equal((await later.step(6)).reminders.length, 0, 'declare 后 turn 6 也不再提醒');
        assert.equal((await later.audit()).length, 1, '只有之前那一行审计');
        assert.equal(later.stateFile().sessions[ROOT].lastInjectedTurnKey, 'turn:2', '状态保持上一次实际注入的 turn');
    } finally {
        later.cleanup();
    }
});

// ── 旧目标已停下（非「正在推进」）仍照常提醒 ─────────────────────────────────

test('T-GC13 旧目标 paused / complete-requested pending / 等你拍板 → turn 2、4 仍各提醒一次（旧目标创建文案）；奇数轮与同 turn 第二步不提醒', async () => {
    // ★ complete 分支 2026-12-19 起另走《目标已完成·后续提醒》+ 2-turn 冻结（见 T-GC16..T-GC21）；这里只钉其它非推进状态的旧时机不变。
    const inactive = [
        ['paused', { kind: 'pause', at: 2000, state: 'paused', reason: '先停一下' }],
        ['complete-requested pending', {
            kind: 'complete-requested',
            at: 2000,
            reason: '申请完成',
            request: { status: 'pending', reason: '申请完成', summary: '收尾', at: 2000, by: 'model' },
        }],
        ['waiting-human', { kind: 'pause', at: 2000, state: 'paused', reason: '等你拍板：界面只能人来定' }],
    ];
    for (const [label, entry] of inactive) {
        const api = boot();
        try {
            await api.declare();
            await api.append(entry);
            // 前置确认：账本非空，旧契约仍在（不是「账本为空」那条路径）。
            const historyBefore = await api.history();
            assert.ok(historyBefore.length >= 2, `${label}：账本应有 declare + 状态条目`);
            assert.equal(typeof (await api.service.ledger.read(ROOT))?.objective, 'string', `${label}：账本里仍有旧契约`);
            const kindsBefore = contractKindsOf(await api.history());

            // 奇数轮仍不提醒、不写审计、不建状态（已有旧目标也一样）。
            for (const odd of [1, 3]) {
                const oddStep = await api.step(odd);
                assert.equal(oddStep.reminders.length, 0, `${label}：turn ${odd} 是奇数轮，不得提醒目标创建提醒`);
                assert.equal(oddStep.systemTexts.includes(GOAL_CREATE_REMINDER_TEXT), false, `${label}：奇数轮不出现目标创建提醒文案`);
            }
            assert.equal(api.stateRaw(), null, `${label}：奇数轮不建状态文件`);
            assert.equal((await api.audit()).length, 0, `${label}：奇数轮不写审计`);

            // turn 2 仍提醒一次；同 turn 第二步不重复。
            const first = await api.step(2);
            assert.equal(first.reminders.length, 1, `${label}：旧目标不推进时 turn 2 应照常提醒一次`);
            assert.equal(first.reminders[0], GOAL_CREATE_REMINDER_TEXT, `${label}：文案逐字一致`);
            assert.equal(first.decision.messages.length, 2, `${label}：原有消息仍在 + 一条注入`);
            assert.equal((await api.step(2)).reminders.length, 0, `${label}：同一 turn 第二步不重复提醒`);

            // turn 4 再提醒一次。
            const next = await api.step(4);
            assert.equal(next.reminders.length, 1, `${label}：turn 4 应再提醒一次`);
            assert.equal(next.reminders[0], GOAL_CREATE_REMINDER_TEXT);
            assert.equal((await api.audit()).length, 2, `${label}：两次实际注入各一行审计`);
            assert.equal(api.stateFile().sessions[ROOT].lastInjectedTurnKey, 'turn:4');
            assert.deepEqual(contractKindsOf(await api.history()), kindsBefore, `${label}：不自动改契约账本`);
        } finally {
            api.cleanup();
        }
    }
});

test('T-GC14 amend 回 active 且无待确认完成申请 → 不提醒、不写审计、状态不推进（paused / complete-requested pending 两条路径 + 首个双数轮；complete → amend 见 T-GC20）', async () => {
    const paths = [
        ['paused → amend', { kind: 'pause', at: 2000, state: 'paused', reason: '先停一下' }],
        ['complete-requested pending → amend', {
            kind: 'complete-requested',
            at: 2000,
            reason: '申请完成',
            request: { status: 'pending', reason: '申请完成', summary: '收尾', at: 2000, by: 'model' },
        }],
    ];
    for (const [label, before] of paths) {
        // ① 先垫一次提醒：旧目标停下 → turn 2 提醒；amend 回 active 后 turn 4/6 不再提醒。
        const api = boot();
        try {
            await api.declare();
            await api.append(before);
            assert.equal((await api.step(2)).reminders.length, 1, `${label}：amend 前旧目标不推进，turn 2 照常提醒`);
            await api.amend();
            const after = await api.step(4);
            assert.equal(after.reminders.length, 0, `${label}：amend 回 active 且无 pending → turn 4 不提醒`);
            assert.equal(after.systemTexts.includes(GOAL_CREATE_REMINDER_TEXT), false, `${label}：不出现目标创建提醒文案`);
            assert.equal((await api.step(6)).reminders.length, 0, `${label}：后续 turn 6 仍不提醒`);
            assert.equal((await api.audit()).length, 1, `${label}：amend 后不再写该类审计`);
            assert.equal(api.stateFile().sessions[ROOT].lastInjectedTurnKey, 'turn:2', `${label}：状态保持上一次实际注入的 turn`);
        } finally {
            api.cleanup();
        }

        // ② 开局就是「旧目标停下 → amend 回 active」：从没提醒过的会话，首个双数轮也不提醒、不写审计、不建状态。
        const fresh = boot();
        try {
            await fresh.declare();
            await fresh.append(before);
            await fresh.amend();
            for (const even of [2, 4]) {
                const step = await fresh.step(even);
                assert.equal(step.reminders.length, 0, `${label}：amend 后已有 active 目标，turn ${even} 不得提醒`);
                assert.equal(step.systemTexts.includes(GOAL_CREATE_REMINDER_TEXT), false);
            }
            assert.equal((await fresh.audit()).length, 0, `${label}：不写该类审计`);
            assert.equal(fresh.stateRaw(), null, `${label}：不建状态文件`);
        } finally {
            fresh.cleanup();
        }
    }
});

// ── 只提醒主会话 ─────────────────────────────────────────────────────────────

test('T-GC6 子会话 / 嵌套子会话 pre-step 不注入、不留状态；主会话 turn 2 照常注入', async () => {
    const api = boot();
    try {
        api.addMember(MEMBER, ROOT);
        api.addMember(NESTED, MEMBER, { delegationDepth: 2 });
        const asMember = await api.step(2, { sid: MEMBER });
        assert.equal(asMember.reminders.length, 0, '子会话自身不被注入');
        const asNested = await api.step(2, { sid: NESTED });
        assert.equal(asNested.reminders.length, 0, '嵌套子会话自身不被注入');
        assert.equal(api.stateRaw(), null, '子会话不建提醒状态');
        assert.equal((await api.audit()).length, 0);

        const asRoot = await api.step(2, { sid: ROOT });
        assert.equal(asRoot.reminders.length, 1, '主会话 turn 2 照常提醒');
        const rows = await api.audit();
        assert.equal(rows.length, 1);
        assert.equal(rows[0].sessionId, ROOT);
    } finally {
        api.cleanup();
    }
});

test('T-GC7 root 身份未知（agents 服务缺失）→ 保守不注入、不写审计、不建状态', async () => {
    const api = boot({ agents: false });
    try {
        const step = await api.step(2);
        assert.equal(step.reminders.length, 0);
        assert.equal((await api.audit()).length, 0);
        assert.equal(api.stateRaw(), null);
    } finally {
        api.cleanup();
    }
});

// ── turn 缺失 / 非法：不猜奇偶 ───────────────────────────────────────────────

test('T-GC8 turn 缺失 / 非整数 / 非正数 → 不注入（不再用真人消息标识兜底）；数字串 "2" 仍认作 turn 2', async () => {
    const api = boot();
    try {
        for (const badTurn of [undefined, null, 0, -2, 1.5, 'abc', '', '2.5', true]) {
            const step = await api.step(badTurn);
            assert.equal(step.reminders.length, 0, `turn=${String(badTurn)} 猜不出正偶数 → 不注入`);
        }
        assert.equal((await api.audit()).length, 0);
        assert.equal(api.stateRaw(), null);
    } finally {
        api.cleanup();
    }
    const numericString = boot();
    try {
        assert.equal((await numericString.step('2')).reminders.length, 1, '纯数字串 "2" 归一回 turn:2');
    } finally {
        numericString.cleanup();
    }
});

// ── 独立开关关闭 ─────────────────────────────────────────────────────────────

test('T-GC9 独立开关关闭：双数轮写 injected:false/chars:0、不注入、不推进实际注入态；同 turn 不重复审计；重开后的下一个双数轮恢复', async () => {
    const api = boot();
    try {
        api.writeToggles({ 'goal-create-reminder': false });
        const closed1 = await api.step(2);
        assert.equal(closed1.reminders.length, 0, '开关关闭不注入');
        const audit1 = await api.audit();
        assert.equal(audit1.length, 1, '双数轮仍写一行 injected:false 审计');
        assert.deepEqual(audit1[0], {
            at: audit1[0].at,
            sessionId: ROOT,
            turn: 2,
            class: GOAL_CREATE_REMINDER_CLASS,
            chars: 0,
            reason: CLOSED_REASON,
            injected: false,
        });
        let state = api.stateFile().sessions[ROOT];
        assert.deepEqual(Object.keys(state).sort(), EXPECTED_ENTRY_KEYS);
        assert.equal(state.lastInjectedTurnKey, '', '关掉不更新 lastInjectedTurnKey');
        assert.equal(state.lastInjectedAt, 0, '关掉不更新 lastInjectedAt');
        assert.equal(state.lastSuppressedTurnKey, 'turn:2');

        // 同一 turn 再多步不重复审计。
        for (let i = 0; i < 2; i += 1) {
            assert.equal((await api.step(2)).reminders.length, 0);
        }
        assert.equal((await api.audit()).length, 1, '每 turn 至多一次抑制审计');
        // 奇数轮不评估：不新增审计、不改 lastSuppressedTurnKey。
        assert.equal((await api.step(3)).reminders.length, 0);
        assert.equal((await api.audit()).length, 1, '奇数轮不写抑制审计');
        assert.equal(api.stateFile().sessions[ROOT].lastSuppressedTurnKey, 'turn:2');

        // 下一个双数轮 turn 4 仍关：再一行 false。
        assert.equal((await api.step(4)).reminders.length, 0);
        const audit2 = await api.audit();
        assert.equal(audit2.length, 2);
        assert.equal(audit2[1].injected, false);
        assert.equal(audit2[1].chars, 0);
        assert.equal(audit2[1].turn, 4);
        assert.equal(audit2[1].reason, CLOSED_REASON);
        state = api.stateFile().sessions[ROOT];
        assert.equal(state.lastInjectedTurnKey, '');
        assert.equal(state.lastInjectedAt, 0);
        assert.equal(state.lastSuppressedTurnKey, 'turn:4');

        // 同一 turn 4 内重新打开：已抑制过，本 turn 不补发。
        api.writeToggles({ 'goal-create-reminder': true });
        assert.equal((await api.step(4)).reminders.length, 0, '同一 turn 已评估过抑制，不补发');
        // 下一个双数轮 turn 6 恢复注入。
        const open6 = await api.step(6);
        assert.equal(open6.reminders.length, 1, '重新打开后的下一个双数轮恢复注入');
        assert.equal(open6.reminders[0], GOAL_CREATE_REMINDER_TEXT);
        const audit3 = await api.audit();
        assert.equal(audit3.length, 3);
        assert.equal(audit3[2].injected, true);
        assert.equal(audit3[2].chars, TEXT_CHARS);
        assert.equal(audit3[2].turn, 6);
        assert.equal(audit3[2].reason, REMINDER_REASON);
        state = api.stateFile().sessions[ROOT];
        assert.equal(state.lastInjectedTurnKey, 'turn:6');
        assert.ok(state.lastInjectedAt > 0);
        assert.equal(state.lastSuppressedTurnKey, 'turn:4', '抑制记录保持上一次值，不被覆盖');
        // 同 turn 6 不再重复。
        assert.equal((await api.step(6)).reminders.length, 0);
        assert.equal((await api.audit()).length, 3);
    } finally {
        api.cleanup();
    }
});

// ── 状态落盘 / 重启续算 / 损坏与旧字段降级 ───────────────────────────────────

test('T-GC10 状态落盘 + 同 stateDir 重启续算（同 turn 不重复、下个双数轮照常）；损坏状态降级；旧版字段被清洗', async () => {
    const first = boot();
    let dir = first.dir;
    try {
        assert.equal((await first.step(2)).reminders.length, 1);
        const restarted = boot({ dir });
        try {
            assert.equal((await restarted.step(2)).reminders.length, 0, '重启后同一 turn 2 不重复提醒');
            const next = await restarted.step(4);
            assert.equal(next.reminders.length, 1, '重启后下一个双数轮 turn 4 照常提醒');
            assert.equal(restarted.stateFile().sessions[ROOT].lastInjectedTurnKey, 'turn:4');
        } finally {
            restarted.cleanup();
        }
    } finally {
        // restarted.cleanup 已删除共享目录；确保即使异常也清理。
        if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
    }

    // 损坏 JSON → 按空状态继续，不抛、turn 2 正常注入。
    const corrupted = boot({ rawState: '{not json' });
    try {
        const step = await corrupted.step(2);
        assert.equal(step.reminders.length, 1, '损坏状态按空状态继续，正常提醒');
        assert.equal(corrupted.stateFile().sessions[ROOT].lastInjectedTurnKey, 'turn:2');
    } finally {
        corrupted.cleanup();
    }

    // 旧版状态（带 deliverySeen / evidenceAt）：同 turn 的 lastInjectedTurnKey 仍生效；写回后旧字段被清掉。
    const legacy = boot({
        state: {
            version: 1,
            sessions: {
                [ROOT]: {
                    deliverySeen: true,
                    evidenceAt: 123,
                    lastInjectedTurnKey: 'turn:2',
                    lastInjectedAt: 5,
                    lastSuppressedTurnKey: '',
                },
            },
        },
    });
    try {
        assert.equal((await legacy.step(2)).reminders.length, 0, '旧状态里 lastInjectedTurnKey=turn:2 仍去重');
        const next = await legacy.step(4);
        assert.equal(next.reminders.length, 1, '下个双数轮 turn 4 正常提醒');
        const entry = legacy.stateFile().sessions[ROOT];
        assert.deepEqual(Object.keys(entry).sort(), EXPECTED_ENTRY_KEYS);
        assert.equal(Object.hasOwn(entry, 'deliverySeen'), false, '写回后旧字段 deliverySeen 被清掉');
        assert.equal(Object.hasOwn(entry, 'evidenceAt'), false, '写回后旧字段 evidenceAt 被清掉');
    } finally {
        legacy.cleanup();
    }
});

// ── 错误路径 fail-open ───────────────────────────────────────────────────────

test('T-GC11 错误路径 fail-open：agents 抛错 / ledger.read 抛错 / 状态文件写失败都不阻断', async () => {
    // (a) agents.get 抛错 → describeSession 得 unknown，保守不注入、不抛。
    const throwingTable = new Map([[ROOT, agentRecord(ROOT)]]);
    const brokenAgents = boot({ table: throwingTable, agentsThrows: () => true });
    try {
        const step = await brokenAgents.step(2);
        assert.equal(step.reminders.length, 0);
        assert.equal((await brokenAgents.audit()).length, 0);
        assert.equal(brokenAgents.stateRaw(), null);
    } finally {
        brokenAgents.cleanup();
    }

    // (b) ledger.read 抛错 → 本步不注入 / 不写审计 / 不建状态；恢复后同一 turn 2 可正常提醒。
    const ledgerDown = boot();
    try {
        const ledger = ledgerDown.service.ledger;
        const originalRead = ledger.read;
        ledger.read = async () => { throw new Error('ledger read boom'); };
        try {
            const failed = await ledgerDown.step(2);
            assert.equal(failed.reminders.length, 0, '读账本失败保守不提醒');
            assert.equal((await ledgerDown.audit()).length, 0, '读账本失败不写该类审计');
            assert.equal(ledgerDown.stateRaw(), null, '读账本失败不建状态');
        } finally {
            ledger.read = originalRead;
        }
        const recovered = await ledgerDown.step(2);
        assert.equal(recovered.reminders.length, 1, '恢复读账本后同一 turn 2 正常提醒');
        assert.equal(recovered.reminders[0], GOAL_CREATE_REMINDER_TEXT);
        const rows = await ledgerDown.audit();
        assert.equal(rows.length, 1);
        assert.equal(rows[0].turn, 2);
        assert.equal(rows[0].injected, true);
    } finally {
        ledgerDown.cleanup();
    }

    // (c) 状态文件写入失败（目标路径是目录）：不阻断注入与 decision 返回。
    const blockedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gc-reminder-blocked-'));
    try {
        fs.mkdirSync(path.join(blockedDir, GOAL_CREATE_REMINDER_STATE_FILE));
        const blocked = boot({ dir: blockedDir });
        const step = await blocked.step(2);
        assert.equal(step.reminders.length, 1, '写盘失败不影响内存态注入');
        assert.equal(step.reminders[0], GOAL_CREATE_REMINDER_TEXT);
        assert.equal((await blocked.audit()).length, 1, '注入审计照常落盘');
        assert.ok(Array.isArray(step.decision.messages) && step.decision.messages.length >= 2, 'decision 正常返回');
    } finally {
        fs.rmSync(blockedDir, { recursive: true, force: true });
    }
});

// ── 旧目标存在时读 / 算失败：保守不提醒，恢复后同一 turn 照常 ─────────────────

test('T-GC15 旧目标存在时 ledger.read / ledger.history 抛错或状态计算抛错 → 保守不提醒（不写审计 / 不建状态 / 不阻断本轮）；恢复后同一双数轮正常提醒', async () => {
    // (a) ledger.read 抛错（契约非空、旧目标已暂停：正常情况下会提醒）。
    const readDown = boot();
    try {
        await readDown.declare();
        await readDown.append({ kind: 'pause', at: 2000, state: 'paused', reason: '先停一下' });
        const ledger = readDown.service.ledger;
        const originalRead = ledger.read;
        ledger.read = async () => { throw new Error('ledger read boom'); };
        try {
            const failed = await readDown.step(2);
            assert.equal(failed.reminders.length, 0, '读契约失败保守不提醒');
            assert.ok(failed.decision.messages.length >= 1, '不阻断本轮，decision 正常返回');
            assert.equal((await readDown.audit()).length, 0, '读契约失败不写该类审计');
            assert.equal(readDown.stateRaw(), null, '读契约失败不建状态');
        } finally {
            ledger.read = originalRead;
        }
        const recovered = await readDown.step(2);
        assert.equal(recovered.reminders.length, 1, '恢复读契约后同一 turn 2 正常提醒');
        assert.equal(recovered.reminders[0], GOAL_CREATE_REMINDER_TEXT);
        assert.equal(readDown.stateFile().sessions[ROOT].lastInjectedTurnKey, 'turn:2');
    } finally {
        readDown.cleanup();
    }

    // (b) ledger.history 抛错（账本非空才会读它）。
    const historyDown = boot();
    try {
        await historyDown.declare();
        await historyDown.append({ kind: 'pause', at: 2000, state: 'paused', reason: '先停一下' });
        const ledger = historyDown.service.ledger;
        const originalHistory = ledger.history;
        ledger.history = async () => { throw new Error('ledger history boom'); };
        try {
            const failed = await historyDown.step(2);
            assert.equal(failed.reminders.length, 0, '读历史失败保守不提醒');
            assert.ok(failed.decision.messages.length >= 1, '不阻断本轮，decision 正常返回');
            assert.equal((await historyDown.audit()).length, 0, '读历史失败不写该类审计');
            assert.equal(historyDown.stateRaw(), null, '读历史失败不建状态');
        } finally {
            ledger.history = originalHistory;
        }
        const recovered = await historyDown.step(2);
        assert.equal(recovered.reminders.length, 1, '恢复读历史后同一 turn 2 正常提醒（上次未写状态）');
        assert.equal(recovered.reminders[0], GOAL_CREATE_REMINDER_TEXT);
        const rows = await historyDown.audit();
        assert.equal(rows.length, 1);
        assert.equal(rows[0].injected, true);
        assert.equal(rows[0].turn, 2);
        assert.equal(historyDown.stateFile().sessions[ROOT].lastInjectedTurnKey, 'turn:2');
    } finally {
        historyDown.cleanup();
    }

    // (c) 目标状态计算抛错（历史条目访问 kind 抛错）→ 保守不提醒；恢复后同一 turn 照常。
    const computeDown = boot();
    try {
        await computeDown.declare();
        await computeDown.append({ kind: 'pause', at: 2000, state: 'paused', reason: '先停一下' });
        const ledger = computeDown.service.ledger;
        const originalHistory = ledger.history;
        ledger.history = async () => [Object.defineProperty({}, 'kind', {
            enumerable: true,
            get() { throw new Error('history entry boom'); },
        })];
        try {
            const failed = await computeDown.step(2);
            assert.equal(failed.reminders.length, 0, '状态计算抛错保守不提醒');
            assert.ok(failed.decision.messages.length >= 1, '不阻断本轮，decision 正常返回');
            assert.equal((await computeDown.audit()).length, 0, '状态计算抛错不写该类审计');
            assert.equal(computeDown.stateRaw(), null, '状态计算抛错不建状态');
        } finally {
            ledger.history = originalHistory;
        }
        const recovered = await computeDown.step(2);
        assert.equal(recovered.reminders.length, 1, '恢复计算后同一 turn 2 正常提醒');
        assert.equal(recovered.reminders[0], GOAL_CREATE_REMINDER_TEXT);
        assert.equal((await computeDown.audit()).length, 1);
        assert.equal(computeDown.stateFile().sessions[ROOT].lastInjectedTurnKey, 'turn:2');
    } finally {
        computeDown.cleanup();
    }
});

// ── 不自动建目标 / 源码旧机制清除 ────────────────────────────────────────────

test('T-GC12 注入只提醒不代做；旧 deliveries 证据接线已删；不依赖 AgentTeams / 第三方事件', async () => {
    const api = boot();
    try {
        const kindsBefore = contractKindsOf(await api.history());
        const step = await api.step(2);
        assert.equal(step.reminders.length, 1);
        assert.equal(step.decision.messages.length, 2, '原用户消息 + 恰好一条注入');
        assert.equal(step.decision.messages[0].role, 'user');
        assert.equal(messageTextOf(step.decision.messages[0]), '继续', '原消息内容未被改动');
        assert.equal(step.decision.messages[1].source?.kind, 'system');
        assert.deepEqual(contractKindsOf(await api.history()), kindsBefore, '契约账本无 declare/accept/note/owe 写入');
        assert.deepEqual(contractKindsOf(await api.history()), []);
    } finally {
        api.cleanup();
    }

    const indexSource = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
    assert.equal(/isGoalCreateDeliveryEvidence|deliverySeen|evidenceAt|goalCreateReminderRootOf|lookupGoalCreateReminderSession/u.test(indexSource), false, 'index.js 旧交付证据 / 归属 root 机制零残留');
    assert.equal(/\bisGoalCreateDeliveryEvidence\b/u.test(indexSource), false);
    const preStart = indexSource.indexOf('// ── ★★ 2026-12-17（rev2）：目标创建提醒');
    const preEnd = indexSource.indexOf('// ── ★★ 回合末提醒', preStart);
    assert.ok(preStart >= 0 && preEnd > preStart, 'index.js 能定位到目标创建提醒 pre-step 接线块');
    const preBlock = indexSource.slice(preStart, preEnd);
    const preCode = preBlock.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/^\s*\/\/.*$/gmu, '');
    assert.equal(/deliverySeen|evidenceAt|交付证据|动过手|isGoalCreateDeliveryEvidence/u.test(preCode), false, 'pre-step 接线代码不引用交付证据（注释里的口径说明除外）');
    assert.ok(preCode.includes('goalCreateReminderTurnKey({ turn: payload?.turn })'), 'turn 键来自宿主 payload.turn');
    assert.ok(preCode.includes('advancingGoalExists: false'), '到期判定显式声明没有正在推进的目标');
    assert.equal(/agent_teams|AgentTeams|agent-teams/u.test(preCode), false, '接线块不得按 AgentTeams / 插件名硬编码');
    assert.equal(/tools\/result/u.test(preCode), false);
});

// ── 2026-12-19 方案模块 1：目标完成后创建提醒冻结 2 个 turn + 已完成分支新文案 ─────────

test('T-GC16 完成冻结边界：T=3/4/5 ⇒ T 回合余下步与 T+1、T+2 静默，T+3 起第一个偶数轮才发《目标已完成·后续提醒》逐字文案', async () => {
    const cases = [
        [3, 6],
        [4, 8],
        [5, 8],
    ];
    for (const [completeTurn, expectedTurn] of cases) {
        const api = boot();
        try {
            await api.declare();
            await api.append({ kind: 'complete', at: 2000, state: 'complete', reason: '目标完成' });
            // 首次看到 complete 的回合当作 T（旧状态无起点兜底）。从 T 起逐轮走到首次可提醒的偶数轮。
            for (let turn = completeTurn; turn <= expectedTurn; turn += 1) {
                const step = await api.step(turn);
                if (turn < expectedTurn) {
                    assert.equal(step.reminders.length, 0, `T=${completeTurn}：turn ${turn} 在冻结期或非偶数轮，不得提醒（实际 ${JSON.stringify(step.reminders)}）`);
                    assert.equal((await api.audit()).length, 0, `T=${completeTurn}：turn ${turn} 不写该类审计`);
                } else {
                    assert.equal(step.completedReminders.length, 1, `T=${completeTurn}：第 ${expectedTurn} 回合应发已完成提醒`);
                    const completedText = messageTextOf(step.completedReminders[0]);
                    assert.equal(completedText, COMPLETED_TEXT, '已完成分支逐字等于《目标已完成·后续提醒》');
                    assert.equal(step.oldCreateReminders.length, 0, '已完成分支不得再用旧《目标创建提醒》文案');
                    assert.equal(step.systemTexts.includes(GOAL_CREATE_REMINDER_TEXT), false, '系统注入里不得出现旧目标创建文案');
                    assert.equal(completedText.startsWith('【目标已完成·后续提醒】'), true);
                    assert.equal(completedText.includes('goal_lifecycle(action:"restart")'), true, '指导用 restart 继续原目标');
                    assert.equal(completedText.includes('goal_milestone(action:"add")'), true, '指导用 goal_milestone(action:"add") 新增里程碑');
                    assert.equal(completedText.includes('goal_lifecycle(action:"amend")'), true, '指导用 amend 改目标/验收');
                    assert.equal(completedText.includes('不要再调 goal_lifecycle(action:"declare") 当作新建目标'), true, '明确不要把 declare 当新建目标');
                    assert.equal(completedText.includes('如果你和用户已经确认了实施方案'), false, '不得出现旧创建文案措辞');
                    assert.notEqual(COMPLETED_TEXT, GOAL_CREATE_REMINDER_TEXT);
                }
            }
            const entry = api.stateFile().sessions[ROOT];
            assert.deepEqual(Object.keys(entry).sort(), EXPECTED_ENTRY_KEYS);
            assert.equal(entry.completedFreezeStartTurn, completeTurn, `T=${completeTurn}：完成起点已落盘`);
            assert.equal(entry.completedAt, 2000, '完成记录 at 已落盘');
            assert.equal(entry.lastInjectedTurnKey, `turn:${expectedTurn}`);
            assert.ok(entry.lastInjectedAt > 0);
            // 同一偶数轮多步不重复提醒。
            assert.equal((await api.step(expectedTurn)).reminders.length, 0, '同一偶数轮第二步不重复');
            const rows = await api.audit();
            assert.equal(rows.length, 1);
            assert.deepEqual(rows[0], {
                at: rows[0].at,
                sessionId: ROOT,
                turn: expectedTurn,
                class: GOAL_CREATE_REMINDER_CLASS,
                chars: Array.from(COMPLETED_TEXT).length,
                reason: REMINDER_REASON,
                injected: true,
            });
        } finally {
            api.cleanup();
        }
    }
});

test('T-GC17 旧状态没有完成起点字段：不崩，按首次看到 complete 的回合重新冻结 2 个 turn（不因升级立刻打扰）', async () => {
    const api = boot({
        state: {
            version: 1,
            sessions: {
                [ROOT]: {
                    lastInjectedTurnKey: 'turn:2',
                    lastInjectedAt: 5,
                    lastSuppressedTurnKey: '',
                },
            },
        },
    });
    try {
        await api.declare();
        await api.append({ kind: 'complete', at: 2000, state: 'complete', reason: '旧目标已完成' });
        // 首次看到 complete 是 turn 4 ⇒ T=4 ⇒ T+3=7 奇数 ⇒ 第 8 回合才提醒。
        const first = await api.step(4);
        assert.equal(first.reminders.length, 0, '升级后首次看到已完成：T 回合不得立刻打扰');
        const entry = api.stateFile().sessions[ROOT];
        assert.deepEqual(Object.keys(entry).sort(), EXPECTED_ENTRY_KEYS);
        assert.equal(entry.completedFreezeStartTurn, 4, '首次看到完成的回合当作 T 写入起点');
        assert.equal(entry.completedAt, 2000);
        assert.equal(entry.lastInjectedTurnKey, 'turn:2', '旧注入记录保留');
        assert.equal((await api.step(6)).reminders.length, 0, 'T+2（偶数）仍在冻结期');
        assert.equal((await api.audit()).length, 0);
        const due = await api.step(8);
        assert.equal(due.completedReminders.length, 1, 'T+3 起第一个偶数轮（第 8 回合）才提醒');
        assert.equal(messageTextOf(due.completedReminders[0]), COMPLETED_TEXT);
        assert.equal(api.stateFile().sessions[ROOT].lastInjectedTurnKey, 'turn:8');
    } finally {
        api.cleanup();
    }
});

test('T-GC18 restart / 追加里程碑 / amend 拉回进行中 ⇒ 清冻结不再提醒；再次完成重新起算（新冻结 2 turn）', async () => {
    const cases = [
        ['restart', async (api) => { await api.lifecycle('restart', { at: 2100 }); }],
        ['追加里程碑', async (api) => { await api.addMilestone(ROOT, 2200); }],
        ['amend', async (api) => { await api.amend(ROOT, 2); }],
    ];
    for (const [label, change] of cases) {
        const api = boot();
        try {
            await api.declare();
            await api.append({ kind: 'complete', at: 2000, state: 'complete', reason: '目标完成' });
            assert.equal((await api.step(4)).reminders.length, 0, `${label}：完成回合冻结`);
            assert.equal(api.stateFile().sessions[ROOT].completedFreezeStartTurn, 4, `${label}：冻结起点已记`);
            await change(api);
            assert.equal((await api.step(5)).reminders.length, 0, `${label}：拉回进行中不提醒`);
            let entry = api.stateFile().sessions[ROOT];
            assert.equal(entry.completedFreezeStartTurn, 0, `${label}：清冻结起点`);
            assert.equal(entry.completedAt, 0, `${label}：清完成记录 at`);
            for (const turn of [6, 8]) {
                assert.equal((await api.step(turn)).reminders.length, 0, `${label}：进行中 turn ${turn} 不提醒`);
            }
            assert.equal((await api.audit()).length, 0, `${label}：全程无提醒审计`);
            // 再次完成（新的 complete 记录 at=5000）⇒ 重新起算；首次看到的是 turn 9（T=9）⇒ T+3=12 偶数提醒。
            await api.append({ kind: 'complete', at: 5000, state: 'complete', reason: '再次完成' });
            assert.equal((await api.step(9)).reminders.length, 0, `${label}：再次完成回合不得立刻提醒`);
            entry = api.stateFile().sessions[ROOT];
            assert.equal(entry.completedFreezeStartTurn, 9, `${label}：再次完成从当前回合重新起算`);
            assert.equal(entry.completedAt, 5000);
            assert.equal((await api.step(10)).reminders.length, 0, `${label}：再次完成后 T+1（偶数）仍冻结`);
            assert.equal((await api.step(11)).reminders.length, 0, `${label}：T+2 仍冻结`);
            const again = await api.step(12);
            assert.equal(again.completedReminders.length, 1, `${label}：再次完成后 T+3（第 12 回合）提醒一次`);
            assert.equal(messageTextOf(again.completedReminders[0]), COMPLETED_TEXT);
            assert.equal((await api.audit()).length, 1);
            assert.equal(api.stateFile().sessions[ROOT].lastInjectedTurnKey, 'turn:12');
        } finally {
            api.cleanup();
        }
    }
});

test('T-GC19 完成记录变化（同一完成状态又写入新的 complete at）⇒ 重置冻结起点；旧起点不再生效', async () => {
    const api = boot();
    try {
        await api.declare();
        await api.append({ kind: 'complete', at: 2000, state: 'complete', reason: '第一次完成' });
        assert.equal((await api.step(4)).reminders.length, 0);
        assert.equal(api.stateFile().sessions[ROOT].completedFreezeStartTurn, 4);
        // 完成记录 at 变了 ⇒ 视为再次完成，在首次看到新记录的 turn 5 重置起点（T=5）。
        await api.append({ kind: 'complete', at: 5000, state: 'complete', reason: '第二次完成' });
        assert.equal((await api.step(5)).reminders.length, 0, '重置回合（奇数）不提醒');
        let entry = api.stateFile().sessions[ROOT];
        assert.equal(entry.completedFreezeStartTurn, 5, '完成记录变化后起点重置为当前回合');
        assert.equal(entry.completedAt, 5000);
        assert.equal((await api.step(6)).reminders.length, 0, 'T+1（偶数）冻结');
        assert.equal((await api.step(7)).reminders.length, 0, 'T+2 冻结');
        const due = await api.step(8);
        assert.equal(due.completedReminders.length, 1, 'T=5 ⇒ T+3=8 偶数，首次提醒');
        assert.equal(messageTextOf(due.completedReminders[0]), COMPLETED_TEXT);
        entry = api.stateFile().sessions[ROOT];
        assert.equal(entry.lastInjectedTurnKey, 'turn:8');
        assert.equal((await api.audit()).length, 1);
    } finally {
        api.cleanup();
    }
});

test('T-GC20 complete → amend 拉回 active：完成冻结清除、不再提醒；从没提醒过的会话 amend 后也不写状态/审计', async () => {
    const api = boot();
    try {
        await api.declare();
        await api.append({ kind: 'complete', at: 2000, state: 'complete', reason: '目标完成' });
        assert.equal((await api.step(2)).reminders.length, 0, 'complete 首次看到在 turn 2：冻结，不立即提醒（旧口径已废）');
        assert.equal(api.stateFile().sessions[ROOT].completedFreezeStartTurn, 2);
        assert.equal((await api.step(4)).reminders.length, 0, 'T+2（偶数）仍冻结');
        await api.amend();
        assert.equal((await api.step(6)).reminders.length, 0, 'amend 回 active 后 turn 6 不提醒');
        const entry = api.stateFile().sessions[ROOT];
        assert.equal(entry.completedFreezeStartTurn, 0, 'amend 后冻结起点清零');
        assert.equal(entry.completedAt, 0);
        assert.equal(entry.lastInjectedTurnKey, '', '从未实际注入');
        assert.equal((await api.audit()).length, 0);
    } finally {
        api.cleanup();
    }
    const fresh = boot();
    try {
        await fresh.declare();
        await fresh.append({ kind: 'complete', at: 2000, state: 'complete', reason: '目标完成' });
        await fresh.amend();
        for (const even of [2, 4]) {
            const step = await fresh.step(even);
            assert.equal(step.reminders.length, 0, `amend 后已有 active 目标，turn ${even} 不得提醒`);
            assert.equal(step.systemTexts.includes(GOAL_CREATE_REMINDER_TEXT), false);
        }
        assert.equal((await fresh.audit()).length, 0);
        assert.equal(fresh.stateRaw(), null, '从没提醒/没见过 complete 的会话 amend 后不建状态文件');
    } finally {
        fresh.cleanup();
    }
});

test('T-GC21 已完成分支独立开关关闭：可提醒的偶数轮写 injected:false/chars:0 并记本 turn 已评估；不推进实际注入态；重开后下一个偶数轮发已完成文案', async () => {
    const api = boot();
    try {
        await api.declare();
        await api.append({ kind: 'complete', at: 2000, state: 'complete', reason: '目标完成' });
        assert.equal((await api.step(3)).reminders.length, 0, 'T=3 冻结');
        assert.equal((await api.step(4)).reminders.length, 0, 'T+1（偶数）冻结');
        api.writeToggles({ 'goal-create-reminder': false });
        const closed = await api.step(6);
        assert.equal(closed.reminders.length, 0, '开关关闭不注入');
        const rows = await api.audit();
        assert.equal(rows.length, 1, '可提醒的偶数轮仍写一行抑制审计');
        assert.deepEqual(rows[0], {
            at: rows[0].at,
            sessionId: ROOT,
            turn: 6,
            class: GOAL_CREATE_REMINDER_CLASS,
            chars: 0,
            reason: CLOSED_REASON,
            injected: false,
        });
        let entry = api.stateFile().sessions[ROOT];
        assert.equal(entry.completedFreezeStartTurn, 3, '冻结起点保留');
        assert.equal(entry.lastInjectedTurnKey, '', '关掉不更新实际注入态');
        assert.equal(entry.lastInjectedAt, 0);
        assert.equal(entry.lastSuppressedTurnKey, 'turn:6', '记本 turn 已评估');
        assert.equal((await api.step(6)).reminders.length, 0);
        assert.equal((await api.audit()).length, 1, '同一 turn 不重复审计');
        api.writeToggles({ 'goal-create-reminder': true });
        const reopened = await api.step(8);
        assert.equal(reopened.completedReminders.length, 1, '重开后下一个偶数轮发已完成提醒');
        assert.equal(messageTextOf(reopened.completedReminders[0]), COMPLETED_TEXT);
        const rowsAfter = await api.audit();
        assert.equal(rowsAfter.length, 2);
        assert.equal(rowsAfter[1].injected, true);
        assert.equal(rowsAfter[1].chars, Array.from(COMPLETED_TEXT).length);
        assert.equal(rowsAfter[1].turn, 8);
        entry = api.stateFile().sessions[ROOT];
        assert.equal(entry.lastInjectedTurnKey, 'turn:8');
        assert.ok(entry.lastInjectedAt > 0);
        assert.equal(entry.lastSuppressedTurnKey, 'turn:6', '上次抑制记录保持');
    } finally {
        api.cleanup();
    }
});

test('T-GC22 优先在 goal_lifecycle(action:"complete") 成功写入 complete 时记起点（T=工具写入的回合，即使 pre-step 还没看到 complete）', async () => {
    const api = boot();
    try {
        await api.declare();
        // 先把唯一验收条目标成完成（账本直接记录 checked）⇒ complete 收尾闸放行。
        await api.append({
            kind: 'accept',
            revision: 1,
            at: 1500,
            from: CONTRACT,
            to: CONTRACT,
            reason: '验收通过',
            accept: {
                index: 0,
                checked: true,
                text: '目标创建提醒接线通过',
                acceptance: 'a1',
                acceptanceText: '目标创建提醒接线',
                milestone: 'a1',
                milestoneText: '目标创建提醒接线',
                evidence: 'node --test（exit 0）',
                exitCode: 0,
            },
        });
        // turn 4 的 pre-step（此刻目标仍 active ⇒ 不提醒）后，在同一个 turn 4 里调工具申请完成。
        assert.equal((await api.step(4)).reminders.length, 0, '进行中的目标不提醒');
        const lifecycle = api.tools.get('goal_lifecycle');
        assert.ok(lifecycle && typeof lifecycle.execute === 'function', 'goal_lifecycle 工具已注册');
        const exec = { agent: { session: { id: ROOT } }, callId: 'call-complete-1' };
        // 第一次 complete：还没挂过确认申请 ⇒ 只写申请、目标仍 active（不会写成 complete）。
        const first = await lifecycle.execute({ action: 'complete', reason: '目标已经全部做完并通过验收' }, exec);
        assert.notEqual(first?.state, 'complete', '未确认前不写成 complete');
        let history = await api.history();
        assert.equal(history.some((one) => one.kind === 'complete'), false, '第一次 complete 不写 complete 记录');
        assert.equal(api.stateRaw(), null, '没有写成 complete ⇒ 不提前写冻结起点');
        // 用户当面确认（pre-step 记下「用户本轮说过确认收尾」+ 时间），再调 complete ⇒ 真正写成 complete。
        // 确认发生在 turn 5（奇数轮，不掺入目标创建提醒），于是工具成功写入 complete 的回合 T=5。
        // 模拟真实回合边界：turn 4 已结束（userSpokeAt 在 turn-stopping 清掉），turn 5 用户才发话。
        USER_SPOKE_AT.delete(ROOT);
        await new Promise((resolve) => setTimeout(resolve, 8));
        const approval = await api.step(5, { messages: [humanMessage('u-approval', '确认收尾')] });
        assert.equal(approval.reminders.length, 0, '确认回合（奇数）不提醒');
        const second = await lifecycle.execute({ action: 'complete', reason: '目标已经全部做完并通过验收' }, { agent: { session: { id: ROOT } }, callId: 'call-complete-2' });
        assert.equal(second?.state, 'complete', `确认后 complete 应真的写成 complete（实际：${JSON.stringify(second)}）`);
        history = await api.history();
        const completeEntry = history.filter((one) => one.kind === 'complete').pop();
        assert.ok(completeEntry && typeof completeEntry.at === 'number', '账本里有 complete 记录');
        // ★ 优先路径：complete 成功写入的那一刻就记下起点（turn 5），不必等 pre-step 首次看到 complete。
        let entry = api.stateFile().sessions[ROOT];
        assert.equal(entry.completedFreezeStartTurn, 5, '优先在 complete 写入时记起点 T=5');
        assert.equal(entry.completedAt, completeEntry.at, '记录完成记录 at 用于识别再次完成');
        assert.equal(entry.lastInjectedTurnKey, '', '写入完成时不注入');
        // 后续冻结：T=5 ⇒ turn 6（偶数 T+1）不许提醒；turn 7（T+2）不许；turn 8（T+3 偶数）才提醒。
        assert.equal((await api.step(6)).reminders.length, 0, 'T+1（偶数）仍冻结');
        assert.equal((await api.step(7)).reminders.length, 0, 'T+2 仍冻结');
        const due = await api.step(8);
        assert.equal(due.completedReminders.length, 1, '第 8 回合（T+3 偶数）发已完成提醒');
        assert.equal(messageTextOf(due.completedReminders[0]), COMPLETED_TEXT);
        entry = api.stateFile().sessions[ROOT];
        assert.equal(entry.lastInjectedTurnKey, 'turn:8');
        const rows = await api.audit();
        assert.equal(rows.length, 1);
        assert.equal(rows[0].turn, 8);
        assert.equal(rows[0].injected, true);
        assert.equal(rows[0].chars, Array.from(COMPLETED_TEXT).length);
    } finally {
        api.cleanup();
    }
});
