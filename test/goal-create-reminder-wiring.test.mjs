/**
 * 目标创建提醒（goal-create-reminder）—— 运行层接线测试（契约 T-GC1…T-GC15）。
 *
 * 钉住（docs/requirements-goal-create-reminder-20261217.md §2.1–§2.6）：
 *   · 规则层：新类唯一、默认开、末尾追加、旧 noGoal 残留清零；
 *   · 首次真实交付证据后的下一个 root pre-step 注入逐字文案 + 审计 injected:true，不自动建目标、不阻断；
 *   · 同 turn 多步 / 多证据只 1 次；首次后每个新 turn 各 1 次（不看步数、无需新证据），直到建目标；
 *   · 注入前查 root 账本：已有目标 → 不注入、不写该类审计、state 清零；
 *   · 只读调研 / run_code / 临时目录临时脚本不触发；子会话证据归 root、子会话不被注入；root 未知保守不注入；
 *   · turn 缺失时只用真人消息标识兜底，两者都无 → 不注入（不退化为每步提醒）；
 *   · 状态落盘 / 重启续算 / 损坏与原型键降级；独立开关关掉仍写 injected:false, chars:0 且不推进实际注入态；
 *   · 错误路径 fail-open；不依赖 AgentTeams 或任何第三方插件事件。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { apply } from '../src/index.js';
import * as rules from '../src/rules.js';
import { flushBoundedAppends } from '../src/state-route.js';
import {
    GOAL_CREATE_REMINDER_CLASS,
    GOAL_CREATE_REMINDER_STATE_FILE,
    GOAL_CREATE_REMINDER_TEXT,
} from '../src/goal-create-reminder.js';

const quiet = { info() {}, warn() {}, debug() {}, error() {} };

const ROOT = 'session-gc-root';
const MEMBER = 'session-gc-member';
const NESTED = 'session-gc-nested';
const REMINDER_REASON = '已出现真实交付动作且本会话仍无目标（每个新 turn 提醒一次，直到创建目标）';
const CLOSED_REASON = `${REMINDER_REASON}；该类注入被设置页开关关掉`;
const TEXT_CHARS = 181;
const WORK_FILE = path.resolve(process.cwd(), 'src', 'goal-create-reminder-wiring-probe.js');
const TMP_DIR = os.tmpdir();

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
            tools: { register: () => () => {}, guard: () => () => {} },
            effect: () => {},
        }),
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    return { ctx, handlers };
}

function makeApi(dir, handlers, service, table) {
    const statePath = () => path.join(dir, GOAL_CREATE_REMINDER_STATE_FILE);
    const api = {
        dir,
        handlers,
        service,
        table,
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
        /** 模拟一次 tools/result 成功 / 失败调用；返回回调返回值。 */
        feed: (tool, args = {}, { sid = ROOT, isError = false } = {}) => {
            const handler = handlers.get('tools/result');
            assert.equal(typeof handler, 'function', 'apply 必须注册 tools/result');
            return handler(
                { name: tool, args, agent: { session: { id: sid } } },
                { content: 'ok', isError },
            );
        },
        /** 模拟一次 pre-step；turn 传 undefined 时 payload 不带 turn 字段。 */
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
            const reminderMessages = allMessages.filter((message) => messageTextOf(message) === GOAL_CREATE_REMINDER_TEXT);
            const systemTexts = allMessages
                .filter((message) => message?.source?.kind === 'system')
                .map((message) => messageTextOf(message));
            return { decision, reminderMessages, systemTexts, reminders: reminderMessages.map((one) => messageTextOf(one)) };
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
    const { ctx, handlers } = makeContext({ agents, table: agentsTable, agentsThrows });
    const service = apply(ctx, { stateDir: dir });
    return makeApi(dir, handlers, service, agentsTable);
}

const EXPECTED_ENTRY_KEYS = ['deliverySeen', 'evidenceAt', 'lastInjectedAt', 'lastInjectedTurnKey', 'lastSuppressedTurnKey'];
const CONTRACT_KINDS = new Set(['declare', 'amend', 'accept', 'note', 'owe', 'complete']);
const contractKindsOf = (entries) => entries.map((entry) => entry.kind).filter((kind) => CONTRACT_KINDS.has(kind));

// ── T-GC1 规则层 ─────────────────────────────────────────────────────────────

test('T-GC1 规则层：goal-create-reminder 唯一、默认开、末尾紧跟 milestone-reminder；旧 noGoal 残留清零', () => {
    const classes = rules.INJECTION_TOGGLE_CLASSES;
    assert.equal(classes.filter((one) => one === 'goal-create-reminder').length, 1, '类名唯一');
    assert.equal(classes[classes.length - 1], 'goal-create-reminder', '末尾追加');
    assert.equal(classes.indexOf('goal-create-reminder'), classes.indexOf('milestone-reminder') + 1, '紧跟 milestone-reminder');
    assert.equal(classes.indexOf('milestone-reminder'), classes.indexOf('pending-question') + 1, 'milestone-reminder 仍紧跟 pending-question');
    assert.equal(rules.INJECTION_TOGGLE_DEFAULTS['goal-create-reminder'], true, '默认开启');
    assert.deepEqual(Object.keys(rules.INJECTION_TOGGLE_DEFAULTS).sort(), [...classes].sort());
    for (const one of ['repeat-correction', 'repeat-soft', 'idle-guard', 'round-control', 'subagent-interrupt', 'session-status-line', 'recall', 'closing-list', 'detector-notice', 'unhandled-message', 'task-notice', 'pending-question', 'milestone-reminder']) {
        assert.ok(classes.includes(one), `既有类 ${one} 仍在`);
        assert.equal(rules.INJECTION_TOGGLE_DEFAULTS[one], true, `既有类 ${one} 默认值仍为 true`);
    }
    assert.equal(Object.hasOwn(rules, 'noGoalReminderText'), false, 'rules.js 不再导出旧死函数');
    const rulesSource = fs.readFileSync(new URL('../src/rules.js', import.meta.url), 'utf8');
    assert.equal(/noGoalReminderText/u.test(rulesSource), false, 'rules.js 源码无旧死函数残留');
    const indexSource = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
    assert.equal(/noGoalReminderText|noGoalWork|noGoalTip/u.test(indexSource), false, 'index.js 源码无旧残留');
});

// ── T-GC2 首次端到端 ─────────────────────────────────────────────────────────

test('T-GC2 首次端到端：成功工作区 write → 下一个 root pre-step 注入逐字文案 + 审计 + 状态；不自动建目标', async () => {
    const api = boot();
    try {
        const kindsBefore = contractKindsOf(await api.history());
        assert.equal(api.feed('write', { file_path: WORK_FILE }, { isError: false }), undefined, 'tools/result 回调正常返回 undefined（不阻断）');
        const step = await api.step(1);
        assert.equal(step.reminders.length, 1, '下一个主会话模型步注入恰好一条');
        assert.equal(step.reminders[0], GOAL_CREATE_REMINDER_TEXT, '文案逐字一致');
        assert.equal(step.decision.messages.length, 2, '原有消息仍在 + 一条注入');
        assert.equal(step.decision.messages[0].id, 'u-1', '原有用户消息保留');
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
            turn: 1,
            class: GOAL_CREATE_REMINDER_CLASS,
            chars: TEXT_CHARS,
            reason: REMINDER_REASON,
            injected: true,
        });
        assert.ok(Number.isFinite(rows[0].at) && rows[0].at > 0);
        // 状态文件形状。
        const state = api.stateFile();
        assert.equal(state.version, 1);
        assert.deepEqual(Object.keys(state.sessions), [ROOT]);
        const entry = state.sessions[ROOT];
        assert.deepEqual(Object.keys(entry).sort(), EXPECTED_ENTRY_KEYS);
        assert.equal(entry.deliverySeen, true);
        assert.ok(entry.evidenceAt > 0);
        assert.equal(entry.lastInjectedTurnKey, 'turn:1');
        assert.ok(entry.lastInjectedAt > 0);
        assert.equal(entry.lastSuppressedTurnKey, '');
        // 不自动 declare / accept / amend / note / owe（既有 pre-step 的 capture-sample / card / queue 等不算契约改动）。
        const kindsAfter = contractKindsOf(await api.history());
        assert.deepEqual(kindsAfter, kindsBefore, '不自动创建目标、不改契约账本');
        assert.deepEqual(kindsAfter, []);
    } finally {
        api.cleanup();
    }
});

// ── T-GC3 同 turn 多步不重复 ─────────────────────────────────────────────────

test('T-GC3 同 turn 多步 / 再次证据不重复提醒（反证：每步都提醒的坏实现必红）', async () => {
    const api = boot();
    try {
        api.feed('write', { file_path: WORK_FILE });
        const first = await api.step(1);
        assert.equal(first.reminders.length, 1);
        assert.equal((await api.audit()).length, 1);
        for (let i = 0; i < 3; i += 1) {
            const again = await api.step(1);
            assert.equal(again.reminders.length, 0, `同一 turn 第 ${i + 2} 步不得再注入`);
            assert.equal(again.decision.messages.length, 1, '不追加任何提醒消息');
        }
        // 同一 turn 再出现一次新证据，也不得追加 / 排队。
        api.feed('edit', { file_path: path.resolve(process.cwd(), 'README.md') });
        const afterEvidence = await api.step(1);
        assert.equal(afterEvidence.reminders.length, 0);
        assert.equal((await api.audit()).length, 1, '审计仍恰 1 行');
        const state = api.stateFile();
        assert.equal(state.sessions[ROOT].lastInjectedTurnKey, 'turn:1');
        assert.equal(state.sessions[ROOT].deliverySeen, true);
    } finally {
        api.cleanup();
    }
});

// ── T-GC4 每新 turn 一次，不按步数 ───────────────────────────────────────────

test('T-GC4 首次后每个新 turn 各提醒一次直到建目标（无新证据、无步数门槛；同 turn 至多一次）', async () => {
    const api = boot();
    try {
        api.feed('write', { file_path: WORK_FILE });
        assert.equal((await api.step(1)).reminders.length, 1);
        let expectedAudit = 1;
        for (const turn of [2, 3, 4, 5, 6]) {
            // 不再产生任何新工具证据，也不传任何 step 字段；turn 只比上次大 1。
            const injected = await api.step(turn);
            assert.equal(injected.reminders.length, 1, `新 turn ${turn} 应提醒 1 次`);
            assert.equal(injected.reminders[0], GOAL_CREATE_REMINDER_TEXT);
            expectedAudit += 1;
            assert.equal((await api.audit()).length, expectedAudit);
            const sameTurnAgain = await api.step(turn);
            assert.equal(sameTurnAgain.reminders.length, 0, `turn ${turn} 内第二次不得再提醒`);
            assert.equal((await api.audit()).length, expectedAudit, '同 turn 不追加审计');
            const state = api.stateFile();
            assert.equal(state.sessions[ROOT].lastInjectedTurnKey, `turn:${turn}`);
            assert.equal(state.sessions[ROOT].deliverySeen, true, '无需新证据，deliverySeen 保持');
        }
        const rows = await api.audit();
        assert.deepEqual(rows.map((row) => row.turn), [1, 2, 3, 4, 5, 6]);
        assert.deepEqual(rows.map((row) => row.injected), [true, true, true, true, true, true]);
    } finally {
        api.cleanup();
    }
});

// ── T-GC5 已有目标停止 ───────────────────────────────────────────────────────

test('T-GC5 注入前查 root 账本：已有目标不注入、不写该类审计、state 清零', async () => {
    // (a) root 一开始就有契约 → 证据来了也不提醒（并且 state 被清零）。
    const a = boot();
    try {
        await a.declare(ROOT);
        a.feed('write', { file_path: WORK_FILE });
        assert.equal(a.stateFile().sessions[ROOT].deliverySeen, true, '证据先记上');
        const kindsBefore = contractKindsOf(await a.history());
        for (const turn of [1, 2, 3]) {
            const step = await a.step(turn);
            assert.equal(step.reminders.length, 0, `已有目标 turn ${turn} 不注入`);
        }
        assert.equal((await a.audit()).length, 0, '已有目标不写 goal-create-reminder 审计');
        assert.deepEqual(contractKindsOf(await a.history()), kindsBefore, '已有目标时契约账本不变（无新 declare/accept/note/owe）');
        assert.deepEqual(contractKindsOf(await a.history()), ['declare']);
        const entry = a.stateFile().sessions[ROOT];
        assert.equal(entry.deliverySeen, false, '已有目标后 deliverySeen 清零停止');
        assert.equal(entry.evidenceAt, 0);
        assert.equal(entry.lastInjectedTurnKey, '');
    } finally {
        a.cleanup();
    }
    // (b) 先提醒过，之后模型创建目标 → 下一 turn 停止、状态清零、不再有审计。
    const b = boot();
    try {
        b.feed('write', { file_path: WORK_FILE });
        assert.equal((await b.step(1)).reminders.length, 1);
        assert.equal((await b.audit()).length, 1);
        await b.declare(ROOT);
        assert.equal((await b.step(2)).reminders.length, 0, '建成目标后下一步即停止');
        assert.equal((await b.audit()).length, 1, '停止后不追加审计');
        const entry = b.stateFile().sessions[ROOT];
        assert.equal(entry.deliverySeen, false);
        assert.equal(entry.evidenceAt, 0);
        assert.equal(entry.lastInjectedTurnKey, 'turn:1', '停止不清上次实际注入记录');
        assert.equal((await b.step(3)).reminders.length, 0);
        assert.equal((await b.audit()).length, 1);
    } finally {
        b.cleanup();
    }
});

// ── T-GC6 纯只读不触发 ───────────────────────────────────────────────────────

test('T-GC6 纯只读调研 / run_code / 普通问答不触发；无证据会话不建状态文件', async () => {
    const api = boot();
    try {
        const readOnlyTools = [
            ['read', { file_path: WORK_FILE }],
            ['grep', { pattern: 'x', path: WORK_FILE }],
            ['glob', { pattern: '**/*.js' }],
            ['list', { path: WORK_FILE }],
            ['web_search', { query: 'x' }],
            ['web_fetch', { url: 'https://example.com' }],
            ['codekg_query', { mode: 'by_entity', target: 'x' }],
            ['cua_run_code', { code: 'fs.writeFileSync("src/a.js", "x")' }],
            ['pwsh', { command: 'Get-ChildItem' }],
            ['pwsh', { command: 'git status' }],
            ['pwsh', { command: 'Get-Content a.md' }],
            ['pwsh', { command: 'node -e "console.log(require(\'fs\').readFileSync(\'a.md\',\'utf8\'))"' }],
        ];
        for (const [tool, args] of readOnlyTools) {
            assert.equal(api.feed(tool, args, { isError: false }), undefined);
        }
        // 穿插普通助手文本（没有真实交付证据）。
        const eventHandler = api.handlers.get('session/event');
        if (typeof eventHandler === 'function') {
            eventHandler({ id: ROOT }, {
                type: 'assistant/message',
                data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: '调研结果：都看过了，先讨论一下。' }] } },
            });
        }
        for (const turn of [1, 2, 3, 4]) {
            const step = await api.step(turn);
            assert.equal(step.reminders.length, 0, `纯只读 turn ${turn} 不注入`);
        }
        assert.equal((await api.audit()).length, 0, '纯只读不写该类审计');
        assert.equal(api.stateRaw(), null, '无证据会话不建状态文件 / 不写盘');
    } finally {
        api.cleanup();
    }
});

// ── T-GC7 临时目录临时脚本不触发 ─────────────────────────────────────────────

test('T-GC7 临时目录临时脚本不触发；同一 root 改工作区文件后立即触发（对照）', async () => {
    const api = boot();
    try {
        const tmpScript = path.join(TMP_DIR, 'verify-gc-wiring.mjs');
        const tmpOut = path.join(TMP_DIR, 'gc-wiring-out.txt');
        api.feed('write', { file_path: tmpScript });
        api.feed('edit', { file_path: path.join(TMP_DIR, 'sub', 'x.txt') });
        api.feed('pwsh', { command: `node "${tmpScript}"` });
        api.feed('pwsh', { command: `Set-Content -Path "${tmpOut}" -Value x` });
        if (process.platform === 'win32') api.feed('pwsh', { command: 'node "$env:TEMP\\verify-gc-wiring.mjs"' });
        for (const turn of [1, 2, 3]) {
            const step = await api.step(turn);
            assert.equal(step.reminders.length, 0, `仅临时目录活动 turn ${turn} 不触发`);
        }
        assert.equal((await api.audit()).length, 0);
        assert.equal(api.stateRaw(), null, '临时脚本不记证据、不建状态文件');
        // 同一 root 改工作区文件 → 下一个 pre-step 立即提醒（差别只来自路径）。
        api.feed('write', { file_path: WORK_FILE });
        const triggered = await api.step(4);
        assert.equal(triggered.reminders.length, 1);
        assert.equal(triggered.reminders[0], GOAL_CREATE_REMINDER_TEXT);
        assert.equal((await api.audit()).length, 1);
        assert.equal(api.stateFile().sessions[ROOT].lastInjectedTurnKey, 'turn:4');
    } finally {
        api.cleanup();
    }
});

// ── T-GC8 子会话证据归属 root，子会话不注入 ──────────────────────────────────

test('T-GC8 子会话 / 嵌套子会话真实改动归属 root；子会话自身不被注入', async () => {
    // 直接子会话。
    const api = boot();
    try {
        api.addMember(MEMBER, ROOT);
        api.addMember(NESTED, MEMBER);
        api.feed('write', { file_path: WORK_FILE }, { sid: MEMBER });
        const state0 = api.stateFile();
        assert.deepEqual(Object.keys(state0.sessions), [ROOT], '子会话证据只记到 root，不建子会话条目');
        assert.equal(state0.sessions[ROOT].deliverySeen, true);
        for (const turn of [1, 2]) {
            assert.equal((await api.step(turn, { sid: MEMBER })).reminders.length, 0, '子会话 pre-step 不注入');
        }
        assert.equal((await api.step(1, { sid: NESTED })).reminders.length, 0, '嵌套子会话 pre-step 不注入');
        assert.equal((await api.audit()).length, 0, '子会话 pre-step 不写审计');
        const root1 = await api.step(1, { sid: ROOT });
        assert.equal(root1.reminders.length, 1, 'root 下一步被提醒');
        assert.equal(root1.reminders[0], GOAL_CREATE_REMINDER_TEXT);
        const root2 = await api.step(2, { sid: ROOT });
        assert.equal(root2.reminders.length, 1, 'root 新 turn 再提醒一次');
        const rows = await api.audit();
        assert.deepEqual(rows.map((row) => row.sessionId), [ROOT, ROOT]);
        assert.equal(api.stateFile().sessions[MEMBER], undefined);
        assert.equal(api.stateFile().sessions[NESTED], undefined);
    } finally {
        api.cleanup();
    }
    // 嵌套子会话（S2 → S → R）自身动作归属 root。
    const nested = boot();
    try {
        nested.addMember(MEMBER, ROOT);
        nested.addMember(NESTED, MEMBER);
        nested.feed('edit', { file_path: path.resolve(process.cwd(), 'README.md') }, { sid: NESTED });
        assert.deepEqual(Object.keys(nested.stateFile().sessions), [ROOT]);
        assert.equal((await nested.step(1, { sid: NESTED })).reminders.length, 0);
        assert.equal((await nested.step(1, { sid: MEMBER })).reminders.length, 0);
        assert.equal((await nested.audit()).length, 0);
        const rootStep = await nested.step(1, { sid: ROOT });
        assert.equal(rootStep.reminders.length, 1, '嵌套子会话证据让 root 下一步被提醒');
        const rows = await nested.audit();
        assert.equal(rows.length, 1);
        assert.equal(rows[0].sessionId, ROOT);
    } finally {
        nested.cleanup();
    }
});

// ── T-GC9 root 未知保守不注入 ────────────────────────────────────────────────

test('T-GC9 root 身份未知 / 归属成环 / 缺失 agents 服务时保守不注入、不写状态', async () => {
    // (a) 无 agents 服务。
    const noAgents = boot({ agents: false });
    try {
        noAgents.feed('write', { file_path: WORK_FILE });
        for (const turn of [1, 2]) {
            assert.equal((await noAgents.step(turn)).reminders.length, 0, '无 agents 服务不注入');
        }
        assert.equal((await noAgents.audit()).length, 0);
        assert.equal(noAgents.stateRaw(), null, 'root 未知不记证据状态');
    } finally {
        noAgents.cleanup();
    }
    // (b) member 但 parent 不存在 / 为空 / 成环。
    const orphan = boot({ table: new Map() });
    try {
        orphan.addMember(MEMBER, 'session-gc-nonexistent');
        orphan.feed('write', { file_path: WORK_FILE }, { sid: MEMBER });
        assert.equal((await orphan.step(1, { sid: MEMBER })).reminders.length, 0);
        assert.equal((await orphan.audit()).length, 0);
        assert.equal(orphan.stateRaw(), null, 'parent 不存在的 member 不归属、不记状态');
    } finally {
        orphan.cleanup();
    }
    const emptyParent = boot({ table: new Map() });
    try {
        emptyParent.addMember(MEMBER, '', { delegationDepth: 1 });
        emptyParent.feed('write', { file_path: WORK_FILE }, { sid: MEMBER });
        assert.equal((await emptyParent.step(1, { sid: MEMBER })).reminders.length, 0);
        assert.equal((await emptyParent.audit()).length, 0);
        assert.equal(emptyParent.stateRaw(), null, 'parent 为空的 member 不归属、不记状态');
    } finally {
        emptyParent.cleanup();
    }
    const cyclic = boot({ table: new Map() });
    try {
        const A = 'session-gc-cycle-a';
        const B = 'session-gc-cycle-b';
        cyclic.addMember(A, B);
        cyclic.addMember(B, A);
        cyclic.feed('write', { file_path: WORK_FILE }, { sid: A });
        assert.equal((await cyclic.step(1, { sid: A })).reminders.length, 0);
        assert.equal((await cyclic.audit()).length, 0);
        assert.equal(cyclic.stateRaw(), null, '成环不猜 root、不记状态');
    } finally {
        cyclic.cleanup();
    }
    // (c) 预置 state 有 root 条目，但 agents 服务查不到 root（unknown）→ 不注入、不改写状态。
    const seededEntry = {
        deliverySeen: true,
        evidenceAt: 42,
        lastInjectedTurnKey: '',
        lastInjectedAt: 0,
        lastSuppressedTurnKey: '',
    };
    const seeded = boot({ table: new Map(), state: { version: 1, sessions: { [ROOT]: seededEntry } } });
    try {
        for (const turn of [1, 2]) {
            assert.equal((await seeded.step(turn)).reminders.length, 0, 'root 未知时不注入');
        }
        assert.equal((await seeded.audit()).length, 0);
        const state = seeded.stateFile();
        assert.equal(state.sessions[ROOT].deliverySeen, true, 'root 未知时不清 state');
        assert.equal(state.sessions[ROOT].evidenceAt, 42);
    } finally {
        seeded.cleanup();
    }
    const noAgentsSeeded = boot({ agents: false, state: { version: 1, sessions: { [ROOT]: seededEntry } } });
    try {
        assert.equal((await noAgentsSeeded.step(1)).reminders.length, 0);
        assert.equal(noAgentsSeeded.stateFile().sessions[ROOT].evidenceAt, 42);
    } finally {
        noAgentsSeeded.cleanup();
    }
});

// ── T-GC10 turn 缺失兜底 ─────────────────────────────────────────────────────

test('T-GC10 turn 缺失兜底：只认真人消息标识；同一消息多步只 1 次；无真人标识则永不再提醒', async () => {
    // (a) 有 id 的真人消息。
    const a = boot();
    try {
        a.feed('write', { file_path: WORK_FILE });
        const u1 = [humanMessage('u-1')];
        const first = await a.step(undefined, { messages: u1 });
        assert.equal(first.reminders.length, 1);
        assert.equal(a.stateFile().sessions[ROOT].lastInjectedTurnKey, 'human:id:u-1');
        for (let i = 0; i < 2; i += 1) {
            assert.equal((await a.step(undefined, { messages: u1 })).reminders.length, 0, '同一真人消息多步不得重复');
        }
        assert.equal((await a.audit()).length, 1);
        const u2 = [humanMessage('u-2')];
        assert.equal((await a.step(undefined, { messages: u2 })).reminders.length, 1, '换真人消息 = 新 turn');
        assert.equal(a.stateFile().sessions[ROOT].lastInjectedTurnKey, 'human:id:u-2');
        assert.equal((await a.step(undefined, { messages: u2 })).reminders.length, 0);
        assert.equal((await a.audit()).length, 2);
    } finally {
        a.cleanup();
    }
    // (b) 只有宿主注入消息 / 空数组 → turnKey '' → 永不再提醒（绝不退化为每步提醒）。
    const b = boot();
    try {
        b.feed('write', { file_path: WORK_FILE });
        const hostOnly = [{ role: 'user', source: { kind: 'goal' }, content: [{ type: 'text', text: '自动续轮' }] }];
        for (let i = 0; i < 5; i += 1) {
            assert.equal((await b.step(undefined, { messages: hostOnly })).reminders.length, 0, '无真人消息的自动续轮不提醒');
        }
        for (let i = 0; i < 3; i += 1) {
            assert.equal((await b.step(undefined, { messages: [] })).reminders.length, 0, '空消息不提醒');
        }
        assert.equal((await b.audit()).length, 0, 'turn 键为空不写审计');
        const state = b.stateFile();
        assert.equal(state.sessions[ROOT].deliverySeen, true, '证据仍在，只是无法判定新 turn');
        assert.equal(state.sessions[ROOT].lastInjectedTurnKey, '', 'lastInjectedTurnKey 不变');
        assert.equal(state.sessions[ROOT].lastSuppressedTurnKey, '');
    } finally {
        b.cleanup();
    }
    // (c) 无 id 的真人消息 → userTurnMark 的 count:n 兜底。
    const c = boot();
    try {
        c.feed('write', { file_path: WORK_FILE });
        const m1 = [humanMessage(undefined, '开始')];
        assert.equal((await c.step(undefined, { messages: m1 })).reminders.length, 1);
        assert.equal(c.stateFile().sessions[ROOT].lastInjectedTurnKey, 'human:count:1');
        assert.equal((await c.step(undefined, { messages: m1 })).reminders.length, 0, '同一消息列表不重复');
        const m2 = [humanMessage(undefined, '开始'), humanMessage(undefined, '再加一句')];
        assert.equal((await c.step(undefined, { messages: m2 })).reminders.length, 1, '新增真人消息 = 新 turn');
        assert.equal(c.stateFile().sessions[ROOT].lastInjectedTurnKey, 'human:count:2');
        assert.equal((await c.audit()).length, 2);
    } finally {
        c.cleanup();
    }
});

// ── T-GC11 状态持久化 / 重启续算 / 损坏与原型键降级 ──────────────────────────

test('T-GC11 状态落盘 + 同 stateDir 重启续算（同 turn 不重复、新 turn 照常提醒）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gc-reminder-restart-'));
    try {
        const first = boot({ dir });
        first.feed('write', { file_path: WORK_FILE });
        assert.equal((await first.step(1)).reminders.length, 1);
        assert.equal((await first.audit()).length, 1);
        const saved = first.stateFile();
        assert.equal(saved.sessions[ROOT].deliverySeen, true);
        assert.equal(saved.sessions[ROOT].lastInjectedTurnKey, 'turn:1');
        // 同一 dir 重新 apply（新实例、无内存态）。
        const restarted = boot({ dir });
        const sameTurn = await restarted.step(1);
        assert.equal(sameTurn.reminders.length, 0, '重启后同一 turn 不重复');
        assert.equal((await restarted.audit()).length, 1, '重启后同一 turn 不追加审计');
        const nextTurn = await restarted.step(2);
        assert.equal(nextTurn.reminders.length, 1, '重启后新 turn 无需新证据照常提醒（deliverySeen 续算）');
        assert.equal(nextTurn.reminders[0], GOAL_CREATE_REMINDER_TEXT);
        assert.equal((await restarted.audit()).length, 2);
        assert.equal(restarted.stateFile().sessions[ROOT].lastInjectedTurnKey, 'turn:2');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('T-GC11 损坏状态文件降级不抛不误注入；合法 JSON 的原型键 / 坏字段被清洗', async () => {
    // 损坏文件：apply + pre-step 不抛、不误注入、不改写；之后有证据才重建合法状态。
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gc-reminder-corrupt-'));
    try {
        const api = boot({ dir, rawState: '{not json' });
        const before = await api.step(1);
        assert.equal(before.reminders.length, 0, '损坏状态 + 无证据不误注入');
        assert.equal((await api.audit()).length, 0);
        assert.equal(api.stateRaw(), '{not json', '没有证据时不改写状态文件');
        api.feed('write', { file_path: WORK_FILE });
        const after = await api.step(2);
        assert.equal(after.reminders.length, 1, '证据记入后状态重建，下一步正常提醒');
        assert.equal((await api.audit()).length, 1);
        assert.equal(api.stateFile().sessions[ROOT].lastInjectedTurnKey, 'turn:2');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
    // 合法 JSON 带原型键 / 坏字段：normalize 清洗，丢掉未知字段与原型键。
    const rawState = JSON.stringify({
        version: 1,
        extra: 'drop',
        sessions: {
            __proto__: { deliverySeen: true },
            constructor: { deliverySeen: true },
            prototype: { deliverySeen: true },
            [ROOT]: {
                deliverySeen: true,
                evidenceAt: -5,
                lastInjectedTurnKey: 123,
                lastInjectedAt: 'not-a-number',
                lastSuppressedTurnKey: ['x'],
                extraField: 'drop-me',
            },
        },
    });
    const seeded = boot({ rawState });
    try {
        const step = await seeded.step(1);
        assert.equal(step.reminders.length, 1, '清洗后 deliverySeen true + turnKey 为空串 → 正常到期');
        const state = seeded.stateFile();
        assert.deepEqual(Object.keys(state.sessions), [ROOT], '原型键被丢弃');
        assert.equal(Object.hasOwn(state.sessions, '__proto__'), false);
        assert.equal(Object.hasOwn(state.sessions, 'constructor'), false);
        assert.equal(Object.hasOwn(state.sessions, 'prototype'), false);
        const entry = state.sessions[ROOT];
        assert.deepEqual(Object.keys(entry).sort(), EXPECTED_ENTRY_KEYS, '未知字段被丢弃');
        assert.equal(entry.deliverySeen, true);
        assert.equal(entry.evidenceAt, 0, '负数归一为 0');
        assert.equal(entry.lastInjectedTurnKey, 'turn:1');
        assert.ok(entry.lastInjectedAt > 0);
        assert.equal(entry.lastSuppressedTurnKey, '');
        assert.equal(seeded.stateFile().version, 1);
    } finally {
        seeded.cleanup();
    }
});

// ── T-GC12 开关关闭仍审计、不推进实际注入态、恢复后继续 ──────────────────────

test('T-GC12 独立开关关闭：写 injected:false/chars:0、不注入、不推进实际注入态；同 turn 不重复审计；重开恢复', async () => {
    const api = boot();
    try {
        api.writeToggles({ 'goal-create-reminder': false });
        api.feed('write', { file_path: WORK_FILE });
        const stateAfterEvidence = api.stateFile();
        assert.equal(stateAfterEvidence.sessions[ROOT].deliverySeen, true, '关掉开关仍采集证据');
        const closed1 = await api.step(1);
        assert.equal(closed1.reminders.length, 0, '开关关闭不注入');
        const audit1 = await api.audit();
        assert.equal(audit1.length, 1, '仍写一行 injected:false 审计');
        assert.deepEqual(audit1[0], {
            at: audit1[0].at,
            sessionId: ROOT,
            turn: 1,
            class: GOAL_CREATE_REMINDER_CLASS,
            chars: 0,
            reason: CLOSED_REASON,
            injected: false,
        });
        let state = api.stateFile().sessions[ROOT];
        assert.equal(state.deliverySeen, true);
        assert.equal(state.lastInjectedTurnKey, '', '关掉不更新 lastInjectedTurnKey');
        assert.equal(state.lastInjectedAt, 0, '关掉不更新 lastInjectedAt');
        assert.equal(state.lastSuppressedTurnKey, 'turn:1');
        // 同一 turn 再多步不重复审计。
        for (let i = 0; i < 2; i += 1) {
            assert.equal((await api.step(1)).reminders.length, 0);
        }
        assert.equal((await api.audit()).length, 1, '每 turn 至多一次抑制审计');
        // turn 2 仍关：再一行 false。
        assert.equal((await api.step(2)).reminders.length, 0);
        const audit2 = await api.audit();
        assert.equal(audit2.length, 2);
        assert.equal(audit2[1].injected, false);
        assert.equal(audit2[1].chars, 0);
        assert.equal(audit2[1].turn, 2);
        assert.equal(audit2[1].reason, CLOSED_REASON);
        state = api.stateFile().sessions[ROOT];
        assert.equal(state.lastInjectedTurnKey, '');
        assert.equal(state.lastInjectedAt, 0);
        assert.equal(state.lastSuppressedTurnKey, 'turn:2');
        // 打开开关后 turn 3 恢复注入。
        api.writeToggles({ 'goal-create-reminder': true });
        const open3 = await api.step(3);
        assert.equal(open3.reminders.length, 1, '重新打开后新 turn 恢复注入');
        assert.equal(open3.reminders[0], GOAL_CREATE_REMINDER_TEXT);
        const audit3 = await api.audit();
        assert.equal(audit3.length, 3);
        assert.equal(audit3[2].injected, true);
        assert.equal(audit3[2].chars, TEXT_CHARS);
        assert.equal(audit3[2].turn, 3);
        assert.equal(audit3[2].reason, REMINDER_REASON);
        state = api.stateFile().sessions[ROOT];
        assert.equal(state.deliverySeen, true);
        assert.equal(state.lastInjectedTurnKey, 'turn:3');
        assert.ok(state.lastInjectedAt > 0);
        assert.equal(state.lastSuppressedTurnKey, 'turn:2', '抑制记录保持上一次值，不被覆盖');
        // 同 turn 3 不再重复。
        assert.equal((await api.step(3)).reminders.length, 0);
        assert.equal((await api.audit()).length, 3);
    } finally {
        api.cleanup();
    }
});

// ── T-GC13 错误路径 fail-open ────────────────────────────────────────────────

test('T-GC13 错误路径 fail-open：agents.get 抛错 / ledger.read 抛错 / 状态文件写失败都不阻断', async () => {
    // (a) agents.get 抛错：tools/result 不抛、不记证据；pre-step 也不抛不注入。
    const throwingTable = new Map([[ROOT, agentRecord(ROOT)]]);
    const brokenAgents = boot({ table: throwingTable, agentsThrows: () => true });
    try {
        assert.doesNotThrow(() => brokenAgents.feed('write', { file_path: WORK_FILE }));
        assert.equal(brokenAgents.feed('write', { file_path: WORK_FILE }), undefined);
        assert.equal(brokenAgents.stateRaw(), null, '归属失败不记证据状态');
        assert.equal((await brokenAgents.step(1)).reminders.length, 0);
        assert.equal((await brokenAgents.audit()).length, 0);
    } finally {
        brokenAgents.cleanup();
    }
    // (b) ledger.read 抛错：本步不注入 / 不写审计 / 不清 state；恢复后下一 turn 正常提醒。
    const ledgerDown = boot();
    try {
        ledgerDown.feed('write', { file_path: WORK_FILE });
        const ledger = ledgerDown.service.ledger;
        const originalRead = ledger.read;
        ledger.read = async () => { throw new Error('ledger read boom'); };
        try {
            const failed = await ledgerDown.step(1);
            assert.equal(failed.reminders.length, 0, '读账本失败保守不提醒');
            assert.equal((await ledgerDown.audit()).length, 0, '读账本失败不写该类审计');
            const entry = ledgerDown.stateFile().sessions[ROOT];
            assert.equal(entry.deliverySeen, true, '读账本失败不清 deliverySeen');
            assert.equal(entry.evidenceAt > 0, true);
            assert.equal(entry.lastInjectedTurnKey, '');
        } finally {
            ledger.read = originalRead;
        }
        const recovered = await ledgerDown.step(2);
        assert.equal(recovered.reminders.length, 1, '恢复读账本后下一 turn 正常提醒');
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
        assert.doesNotThrow(() => blocked.feed('write', { file_path: WORK_FILE }));
        const step = await blocked.step(1);
        assert.equal(step.reminders.length, 1, '写盘失败不影响内存态注入');
        assert.equal(step.reminders[0], GOAL_CREATE_REMINDER_TEXT);
        assert.equal((await blocked.audit()).length, 1, '注入审计照常落盘');
        assert.ok(Array.isArray(step.decision.messages) && step.decision.messages.length >= 2, 'decision 正常返回');
    } finally {
        fs.rmSync(blockedDir, { recursive: true, force: true });
    }
});

// ── T-GC14 不自动建目标 / 不阻断 / 不影响其它 ────────────────────────────────

test('T-GC14 注入不自动建目标 / 不阻断工具与 turn / 账本零改动 / 只追加一条 system 消息', async () => {
    const api = boot();
    try {
        const kindsBefore = contractKindsOf(await api.history());
        const result = api.feed('write', { file_path: WORK_FILE });
        assert.equal(result, undefined, 'tools/result 回调返回 undefined、不阻断');
        const step = await api.step(1);
        assert.equal(step.reminders.length, 1);
        assert.equal(step.decision.messages.length, 2, '原用户消息 + 恰好一条注入');
        assert.equal(step.decision.messages[0].role, 'user');
        assert.equal(messageTextOf(step.decision.messages[0]), '继续', '原消息内容未被改动');
        assert.equal(step.decision.messages[1].source?.kind, 'system');
        assert.equal(step.systemTexts.filter((text) => text === GOAL_CREATE_REMINDER_TEXT).length, 1);
        assert.deepEqual(contractKindsOf(await api.history()), kindsBefore, '契约账本无 declare/accept/note/owe 写入');
        assert.deepEqual(contractKindsOf(await api.history()), []);
        assert.equal(api.stateFile().sessions[ROOT].lastInjectedTurnKey, 'turn:1');
        // 不写 milestone-reminder 状态条目（该文件的更新只由既有里程碑步数记录负责，本模块不新增条目）。
        const milestoneFile = path.join(api.dir, 'milestone-reminder.json');
        if (fs.existsSync(milestoneFile)) {
            const milestoneState = JSON.parse(fs.readFileSync(milestoneFile, 'utf8'));
            const milestoneEntry = milestoneState.sessions?.[ROOT];
            if (milestoneEntry) {
                assert.equal(Object.hasOwn(milestoneEntry, 'lastInjectedStep'), true);
                assert.equal(Object.hasOwn(milestoneEntry, 'goalCreateReminder'), false);
            }
        }
    } finally {
        api.cleanup();
    }
});

// ── T-GC15 第三方无关 ────────────────────────────────────────────────────────

test('T-GC15 不依赖 AgentTeams / 任何第三方事件：纯 write 即可触发；agent_teams_* 成功调用不触发', async () => {
    const api = boot();
    try {
        api.feed('agent_teams_update_task', { task_id: 't1', status: 'completed' }, { sid: ROOT });
        api.feed('agent_teams_send_message', { to: 'captain', content: 'done' }, { sid: ROOT });
        assert.equal(api.stateRaw(), null, 'AgentTeams 协调工具成功调用不记交付证据');
        assert.equal((await api.step(1)).reminders.length, 0);
        assert.equal((await api.audit()).length, 0);
        // 不装任何 AgentTeams 插件 / 不发任何 AgentTeams 事件，纯工作区 write 就让提醒工作。
        api.feed('write', { file_path: WORK_FILE });
        const step = await api.step(2);
        assert.equal(step.reminders.length, 1);
        assert.equal(step.reminders[0], GOAL_CREATE_REMINDER_TEXT);
        assert.equal((await api.audit()).length, 1);
    } finally {
        api.cleanup();
    }
    const indexSource = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
    const preStart = indexSource.indexOf('// ── ★★ 2026-12-17：目标创建提醒（出现真实交付动作');
    const preEnd = indexSource.indexOf('// ── ★★ 回合末提醒', preStart);
    assert.ok(preStart >= 0 && preEnd > preStart, 'index.js 能定位到目标创建提醒 pre-step 接线块');
    const preBlock = indexSource.slice(preStart, preEnd);
    const evStart = indexSource.indexOf('// ── ★★ 2026-12-17：目标创建提醒的证据记录');
    assert.ok(evStart >= 0, 'index.js 能定位到目标创建提醒证据记录块');
    const evEnd = indexSource.indexOf('return;', evStart);
    assert.ok(evEnd > evStart);
    const evBlock = indexSource.slice(evStart, evEnd);
    assert.equal(/agent_teams|AgentTeams|agent-teams/u.test(preBlock + evBlock), false, '接线块不得按 AgentTeams / 插件名硬编码');
});
