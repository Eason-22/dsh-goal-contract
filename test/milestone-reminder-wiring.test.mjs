/**
 * 里程碑提醒（B+C / 2026-12-26）—— 运行层 index.js 接线测试。
 *
 * 钉住（契约 docs/requirements-reminder-bc-20261226.md §3 / §5.6 / §6）：
 *   · 旧「最终回复完成句」运行路径退场：发完成句不再触发旧 179 字更新提醒、不写旧冷却命中/待发；
 *   · 任务/验证事件就绪提醒：团队任务全部通过 → 下一模型步注入「已达标·待确认」点名提醒（含任务/证据线索），只提醒一次，
 *     任务签名变化/新目标就绪才是新事件；冷却中事件留在 readyPending 不丢；
 *   · 父节点口径：m1 级绑定只写「节点 m1 绑定任务已通过（已达标·待确认）…仍未勾」，不称整个里程碑达标；
 *     进度行 readyCount 不计带未勾子项的父节点、不标记子项；
 *   · 每回合首步最多一行极短进度（≤120 码点）；同回合后续步/新回合状态未变不重发；状态变化后才发新行；
 *   · 陈旧兜底：未勾清单无变化且无提醒注入满 16 个模型步 → 带未勾清单提醒一次，之后按 16 步节流；清单变化重置；
 *   · 总开关关闭：到点仍写 injected:false、chars:0、reason 带关闭说明；不注入、不更新 lastInjected、重开不补发旧事件；
 *   · 一次性未过提醒：逐字文案/水位/不按冷却/不更新 lastInjected/共用开关 全部保留；
 *   · 状态 v3：旧 v2/v1 可读并迁移，pendingReminder 被丢弃，损坏状态降级不抛。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { apply } from '../src/index.js';
import { INJECTION_TOGGLE_CLASSES, INJECTION_TOGGLE_DEFAULTS } from '../src/rules.js';
import * as rules from '../src/rules.js';
import { flushBoundedAppends } from '../src/state-route.js';
import {
    MILESTONE_FAILED_REMINDER_HEADLINE,
    MILESTONE_FAILED_REMINDER_TEXT,
    MILESTONE_NUDGE_MIN_STEPS,
    MILESTONE_PROGRESS_LINE_HEADLINE,
    MILESTONE_PROGRESS_LINE_MAX_CODEPOINTS,
    MILESTONE_REMINDER_CLASS,
    MILESTONE_REMINDER_STATE_FILE,
    MILESTONE_REMINDER_STATE_VERSION,
    MILESTONE_REMINDER_TEXT,
    MILESTONE_STALE_MIN_STEPS,
    MILESTONE_STALE_REMINDER_HEADLINE,
} from '../src/milestone-reminder.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/milestone-reminder-wiring.test.mjs' });

console.log = () => {};
console.warn = () => {};
const quiet = { info() {}, warn() {}, debug() {}, error() {} };

const READY_HEADLINE = '【已达标·待确认】';
const S1 = 'session-milestone-reminder-a';
const S2 = 'session-milestone-reminder-b';

const leaf = (id, claim, extra = {}) => ({
    id, claim, checks: [], judge: 'model', rubric: [claim], done: false, doneAt: 0, evidence: '', attempts: 0, waived: false, ...extra,
});
const CONTRACT = {
    objective: '按新方案改造目标契约',
    allow: ['src/**'],
    deny: [],
    milestones: [
        { id: 'm1', title: '里程碑更新提醒接入统一注入出口', trigger: '', acceptance: [leaf('a1', '里程碑更新提醒'), leaf('a2', '已豁免的条目', { waived: true })] },
        { id: 'm2', title: '面板收成两列', trigger: '', acceptance: [] },
        { id: 'm3', title: '回归验证', trigger: '', acceptance: [] },
    ],
};
const PENDING_KEYS = ['m1/a1', 'm2', 'm3'];

const makeTask = (id, coverageOf, extra = {}) => ({
    id, subject: `任务 ${id}`, kind: 'implementation', status: 'completed', coverageOf, ...extra,
});
const makeTeam = (tasks, { id = 'team-a', captain = S1, createdAt = 1000 } = {}) => ({
    id, name: '测试团队', captainSessionId: captain, createdAt, tasks,
});

const makectx = () => {
    const handlers = new Map();
    const ctx = {
        logger: quiet,
        provide: () => {},
        reflect: { get: () => undefined },
        inject: (_deps, cb) => cb({ tools: { register: () => () => {}, guard: () => () => {} }, effect: () => {} }),
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    return { ctx, handlers };
};

const boot = ({ state = null, rawState = null, workspace = null } = {}) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ms-reminder-'));
    const ws = workspace ?? fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ms-reminder-ws-'));
    if (rawState !== null) fs.writeFileSync(path.join(dir, MILESTONE_REMINDER_STATE_FILE), rawState, 'utf8');
    else if (state !== null) fs.writeFileSync(path.join(dir, MILESTONE_REMINDER_STATE_FILE), JSON.stringify(state), 'utf8');
    const { ctx, handlers } = makectx();
    const service = apply(ctx, { stateDir: dir });
    return makeApi(dir, ws, handlers, service);
};

const writeTeam = (api, teamId, team) => {
    const dir = path.join(api.ws, '.agent-teams', teamId);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'team.json'), JSON.stringify(team), 'utf8');
};

const makeApi = (dir, ws, handlers, service) => {
    const api = {
        dir, ws, handlers, service,
        writeToggles: (toggles) => fs.writeFileSync(path.join(dir, 'injection-toggles.json'), JSON.stringify(toggles), 'utf8'),
        stateFile: () => {
            const file = path.join(dir, MILESTONE_REMINDER_STATE_FILE);
            return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
        },
        declare: async (sid = S1, contract = CONTRACT) => service.ledger.append({
            goalId: sid, revision: 1, at: 1000, kind: 'declare', from: null, to: contract, reason: '首次声明目标契约', by: 'model',
        }),
        append: async (sid, entry) => service.ledger.append({ goalId: sid, revision: 1, at: 3000, from: CONTRACT, to: CONTRACT, reason: '测试条目', by: 'model', ...entry }),
        /** 喂一条助手最终回复（session/event 的 assistant/message）。 */
        reply: (text, { sid = S1, turn = 1, step = 1, reasoning = '' } = {}) => {
            const content = [];
            if (reasoning !== '') content.push({ type: 'reasoning', text: reasoning });
            if (text !== '') content.push({ type: 'text', text });
            handlers.get('session/event')({ id: sid }, { type: 'assistant/message', data: { turn, step, message: { content } } });
        },
        emitEvent: (session, event) => handlers.get('session/event')(session, event),
        stopTurn: async (sid = S1) => handlers.get('agent/turn-stopping')({ agent: { session: { id: sid } } }),
        /** 跑一次 pre-step（带会话工作区 root 以便读团队）；返回 decision、全部系统注入文本与分类。 */
        step: async (turn = 1, { sid = S1, text = '继续', cwd = ws } = {}) => {
            const payload = { agent: { session: { id: sid, header: { cwd } } }, turn };
            const decision = await handlers.get('agent/pre-step')(payload, async () => ({
                messages: [{ role: 'user', id: `u-${turn}-${Math.random()}`, source: { kind: 'user' }, content: [{ type: 'text', text }] }],
            }));
            const texts = (Array.isArray(decision?.messages) ? decision.messages : [])
                .filter((message) => message?.source?.kind === 'system')
                .map((message) => (Array.isArray(message?.content)
                    ? message.content.map((part) => String(part?.text ?? '')).join('')
                    : String(message?.content ?? '')));
            return {
                decision,
                texts,
                readyReminders: texts.filter((one) => one.startsWith(READY_HEADLINE)),
                progressLines: texts.filter((one) => one.startsWith(MILESTONE_PROGRESS_LINE_HEADLINE)),
                staleReminders: texts.filter((one) => one.startsWith(MILESTONE_STALE_REMINDER_HEADLINE)),
                oldReminders: texts.filter((one) => one === MILESTONE_REMINDER_TEXT),
                failedReminders: texts.filter((one) => one.startsWith(MILESTONE_FAILED_REMINDER_HEADLINE)),
            };
        },
        audit: async () => {
            await flushBoundedAppends();
            const file = path.join(dir, 'injections.jsonl');
            if (!fs.existsSync(file)) return [];
            return fs.readFileSync(file, 'utf8').split('\n').map((line) => line.trim()).filter((line) => line !== '')
                .map((line) => JSON.parse(line)).filter((row) => row.class === MILESTONE_REMINDER_CLASS);
        },
        /** 仅返回「就绪 / 陈旧 / 进度」新类审计（排除未过提醒）。 */
        newAudit: async () => (await api.audit()).filter((row) => !String(row.reason).startsWith('验收未过提醒')),
        acceptCount: async (sid = S1) => (await service.ledger.history(sid)).filter((entry) => entry.kind === 'accept').length,
        ledgerKinds: async (sid = S1) => (await service.ledger.history(sid)).map((entry) => entry.kind),
        cleanup: () => {
            fs.rmSync(dir, { recursive: true, force: true });
            fs.rmSync(ws, { recursive: true, force: true });
        },
    };
    return api;
};

const acceptStandalone = (id, title, index) => ({
    kind: 'accept', at: 3000,
    accept: { index, text: title, checked: true, evidence: 'e', exitCode: 0 },
});

// ── 规则层 ───────────────────────────────────────────────────────────────────

test('T6-R1 规则层（v4 六类）：milestone-reminder 唯一、默认开启、排第三；状态行注入已退场', () => {
    assert.deepEqual([...INJECTION_TOGGLE_CLASSES], ['subagent-interrupt', 'recall', 'closing-list', 'milestone-reminder', 'goal-create-reminder', 'goal-ask-followup']);
    assert.equal(INJECTION_TOGGLE_DEFAULTS['milestone-reminder'], true);
    assert.equal(Object.hasOwn(rules, 'buildSessionStatusLine'), false);
});

test('T6-R2 常量：新阈值/上限/状态 v3', () => {
    assert.equal(MILESTONE_REMINDER_STATE_VERSION, 3);
    assert.equal(MILESTONE_NUDGE_MIN_STEPS, 4);
    assert.equal(MILESTONE_STALE_MIN_STEPS, 16);
    assert.equal(MILESTONE_PROGRESS_LINE_MAX_CODEPOINTS, 120);
    assert.equal(MILESTONE_PROGRESS_LINE_HEADLINE, '【目标进度】');
    assert.equal(MILESTONE_STALE_REMINDER_HEADLINE, '【里程碑更新提醒·兜底】');
});

// ── 旧完成句路径退场 ─────────────────────────────────────────────────────────

test('T6-L1 旧完成句退场：最终回复「全部完成了。」不再触发旧更新提醒/旧冷却/旧待发；turn-stopping 不阻断', async () => {
    const api = boot();
    try {
        await api.declare();
        const before = await api.acceptCount();
        api.reply('全部完成了。测试已全绿。', { turn: 1, step: 1, reasoning: '面板收成两列已完成。' });
        const stopping = await api.stopTurn();
        assert.equal(stopping, undefined, 'turn-stopping 正常返回');
        const first = await api.step(1);
        assert.equal(first.oldReminders.length, 0, '旧 179 字更新提醒不得出现');
        assert.equal(first.readyReminders.length, 0, '无任务事件 → 无就绪提醒');
        assert.equal(first.staleReminders.length, 0, '未到陈旧阈值 → 无兜底');
        assert.equal(first.failedReminders.length, 0);
        assert.equal(first.progressLines.length, 1, '首回合首步只有进度行（与旧完成句无关）');
        assert.equal(first.progressLines[0].startsWith('【目标进度】未勾 3 项'), true);
        assert.equal(Array.from(first.progressLines[0]).length <= 120, true);
        const rows = await api.audit();
        assert.equal(rows.length, 1);
        assert.equal(rows[0].injected, true);
        assert.equal(String(rows[0].reason).startsWith('目标进度行（未勾 3 项；状态变化）'), true);
        assert.equal(String(rows[0].text).includes('检测到可能有工作事项已经完成了'), false, '旧泛提醒文案不再出现');
        assert.equal(rows.some((row) => String(row.reason).includes('命中可能的完成句')), false);
        assert.equal(await api.acceptCount(), before, '不自动勾选');
        const state = api.stateFile();
        assert.equal(state.version, 3);
        assert.equal(Object.hasOwn(state.sessions[S1], 'pendingReminder'), false);
        assert.equal(state.sessions[S1].lastInjectedStep, 0, '进度行不更新 lastInjectedStep');
        assert.notEqual(state.sessions[S1].lastProgressFingerprint, '');
        assert.equal(state.sessions[S1].lastProgressTurn, 1);
        // 再发一次完成句 + 下一步：仍没有任何更新类提醒
        api.reply('已完成：都做完了。', { turn: 1, step: 2 });
        await api.stopTurn();
        const second = await api.step(1);
        assert.equal(second.texts.filter((one) => one.startsWith('【')).length, 0, '旧完成句不再触发任何提醒');
        assert.equal((await api.audit()).length, 1);
    } finally {
        api.cleanup();
    }
});

test('T6-L2 源码退场：src/index.js 不再引用旧完成句/旧冷却/旧命中/旧文案（只允许注释提及历史）', () => {
    const source = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
    // 去掉注释后再查：活代码 0 命中
    const codeOnly = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    for (const word of ['extractCompletionSentences', 'milestoneReminderCoolingDown', 'milestoneReminderText', 'milestonePendingHits', 'MILESTONE_REMINDER_TEXT']) {
        assert.equal(codeOnly.includes(word), false, `src/index.js 活代码不得再出现 ${word}`);
    }
});

// ── 就绪提醒（任务/验证事件） ────────────────────────────────────────────────

test('T6-R3 就绪事件：子项 m2 任务 completed → 下一步注入点名提醒 + 进度行，只提醒一次，不自动 accept', async () => {
    const api = boot();
    try {
        await api.declare();
        writeTeam(api, 'team-a', makeTeam([makeTask('t1', ['m2'], { output: '测试全绿 2316/2316', acceptanceResults: [{ criterion: 'c', status: 'passed' }] })]));
        const acceptsBefore = await api.acceptCount();
        const kindsBefore = await api.ledgerKinds();
        const out = await api.step(1, { turn: 1 });
        assert.equal(out.readyReminders.length, 1);
        assert.equal(out.progressLines.length, 1);
        const ready = out.readyReminders[0];
        assert.equal(ready.startsWith('【已达标·待确认】'), true);
        assert.equal(ready.includes('已达标·待确认'), true);
        assert.equal(ready.includes('· m2 面板收成两列 — 已达标·待确认（任务 t1 completed）'), true);
        assert.equal(ready.includes('不会自动勾选'), true);
        assert.equal(ready.includes('goal_milestone(action:"list")'), true);
        assert.equal(ready.includes('当前目标仍有 3 项未勾项仍未勾'), true, '未勾 N 仍是 3（m1/a1、m2、m3；就绪未勾项仍是未勾）');
        assert.equal(Array.from(ready).length <= 600, true);
        // 进度行：readyCount 只数本身是未勾项的 ready（m2 是无子项独立里程碑）→ 1 项；下一项 m1/a1
        const prog = out.progressLines[0];
        assert.equal(prog.startsWith('【目标进度】未勾 3 项'), true);
        assert.equal(prog.includes('已达标·待确认 1 项'), true);
        assert.equal(prog.includes('m1/a1'), true);
        assert.equal(Array.from(prog).length <= 120, true);
        // 注入消息为 system 来源、带稳定 id、decision 正常返回
        const injected = out.decision.messages.find((m) => String(m?.content?.[0]?.text ?? '') === ready);
        assert.ok(injected && injected.source?.kind === 'system' && typeof injected.id === 'string' && injected.id.length > 0);
        // 审计：readiness 先于 progress；均 class=milestone-reminder/injected:true
        const rows = await api.audit();
        assert.equal(rows.length, 2);
        assert.equal(rows[0].class, MILESTONE_REMINDER_CLASS);
        assert.equal(rows[0].injected, true);
        assert.equal(rows[0].chars, Array.from(ready).length);
        assert.equal(rows[0].turn, 1);
        assert.equal(String(rows[0].reason).startsWith('任务/验证事件达标·待确认（未勾 m2；团队 team-a；任务 t1）'), true);
        assert.equal(rows[1].injected, true);
        assert.equal(String(rows[1].reason).startsWith('目标进度行（未勾 3 项；状态变化）'), true);
        // 不写账本 accept/note/owe
        assert.equal(await api.acceptCount(), acceptsBefore);
        const kindsAfter = await api.ledgerKinds();
        assert.equal(kindsAfter.includes('note'), false);
        assert.equal(kindsAfter.includes('owe'), false);
        assert.equal(kindsAfter.includes('accept'), kindsBefore.includes('accept'), '不新增 accept 记录');
        assert.equal(kindsAfter.filter((k) => k === 'accept').length, acceptsBefore);
        // 状态：就绪已提醒、冷却锚点是就绪注入步；进度单独记不占 lastInjected
        const state = api.stateFile();
        assert.equal(state.version, 3);
        assert.deepEqual(state.sessions[S1].readyNotified.map((one) => one.key), ['m2']);
        assert.deepEqual(state.sessions[S1].readyPending, []);
        assert.equal(state.sessions[S1].lastInjectedStep, 1);
        assert.equal(state.sessions[S1].lastInjectedTurn, 1);
        assert.equal(state.sessions[S1].lastProgressTurn, 1);
        // 下一步同回合同状态：不重复提醒、不重复进度
        const again = await api.step(1, { turn: 1 });
        assert.equal(again.texts.filter((one) => one.startsWith('【')).length, 0);
        assert.equal((await api.audit()).length, 2);
    } finally {
        api.cleanup();
    }
});

test('T6-R4 父节点口径：m1 级绑定只写节点绑定通过（已达标·待确认），保留未勾子项/未勾 N；不称整个里程碑达标、不引导整条 accept；进度行不计父节点', async () => {
    const api = boot();
    try {
        await api.declare();
        writeTeam(api, 'team-a', makeTeam([makeTask('t1', ['m1'])]));
        const out = await api.step(1, { turn: 1 });
        assert.equal(out.readyReminders.length, 1);
        const ready = out.readyReminders[0];
        assert.equal(ready.startsWith('【已达标·待确认】'), true);
        assert.equal(ready.includes('节点 m1 绑定任务已通过（已达标·待确认）'), true);
        assert.equal(ready.includes('仅指该节点'), true);
        assert.equal(ready.includes('其下未勾验收子项 m1/a1 仍未勾'), true);
        assert.equal(ready.includes('里程碑更新提醒接入统一注入出口'), false, '父节点行不展开整条里程碑标题');
        assert.equal(ready.includes('goal_milestone(action:"accept", milestoneId:"m1"'), false, '不得引导 accept 整条父里程碑');
        assert.equal(ready.includes('当前目标仍有 3 项未勾项仍未勾'), true);
        assert.equal(ready.includes('不会自动勾选'), true);
        assert.equal(Array.from(ready).length <= 600, true);
        // 进度行 readyCount 不计父节点、不标记子项 → 无「已达标·待确认 N 项」段，下一项仍 m1/a1 且不带就绪标记
        const prog = out.progressLines[0];
        assert.equal(prog.startsWith('【目标进度】未勾 3 项'), true);
        assert.equal(prog.includes('已达标·待确认'), false, '父节点不计入进度行 readyCount');
        assert.equal(prog.includes('下一项：m1/a1'), true);
        assert.equal(prog.includes('（已达标·待确认）'), false, '绝不把 m1/a1 标成就绪');
        assert.equal(Array.from(prog).length <= 120, true);
        const rows = await api.audit();
        assert.equal(rows.length, 2);
        assert.equal(String(rows[0].reason).startsWith('任务/验证事件达标·待确认（未勾 m1；团队 team-a；任务 t1）'), true);
        assert.equal(rows[0].chars, Array.from(ready).length, '审计 chars = 父节点节点口径正文码点数');
        assert.equal(rows[1].chars, Array.from(prog).length);
        assert.equal(String(rows[1].reason).startsWith('目标进度行（未勾 3 项；状态变化）'), true);
        // 再查 canonical 的 readyKeys 仍含父节点（planner 提醒/指纹用），但账本未勾任何项
        const state = api.stateFile();
        assert.deepEqual(state.sessions[S1].readyNotified.map((one) => one.key), ['m1']);
        assert.equal(await api.acceptCount(), 0);
    } finally {
        api.cleanup();
    }
});

test('T6-R5 状态化冷却不丢事件：首个就绪提醒后冷却内新签名/新目标留在 readyPending，冷却满 4 步仍成立才提醒；同一签名只一次', async () => {
    const api = boot();
    try {
        await api.declare();
        writeTeam(api, 'team-a', makeTeam([makeTask('t1', ['m2'])]));
        const s1 = await api.step(1, { turn: 1 });
        assert.equal(s1.readyReminders.length, 1);
        assert.equal(s1.readyReminders[0].includes('m2'), true);
        assert.equal(s1.readyReminders[0].includes('m3'), false);
        assert.equal((await api.audit()).length, 2); // readiness + progress

        // 任务 t2 追加到 m2（签名 t1 → t1,t2）+ 新目标 m3 就绪 → 都落在冷却窗口内（距上次就绪注入 1 步）
        writeTeam(api, 'team-a', makeTeam([
            makeTask('t1', ['m2']),
            makeTask('t2', ['m2']),
            makeTask('t3', ['m3']),
        ]));
        // step2..step4：currentStep 2/3/4，距上次注入 1/2/3 < 4 → 不注入，但事件必须在状态里
        for (const turn of [1, 1, 1]) {
            const out = await api.step(turn, { turn: 1 });
            assert.equal(out.readyReminders.length, 0, '冷却中不重复提醒');
        }
        let state = api.stateFile();
        assert.deepEqual(state.sessions[S1].readyPending.map((one) => one.key).sort(), ['m2', 'm3'], '冷却内事件留在 readyPending 不丢');
        assert.deepEqual(state.sessions[S1].readyPending.find((one) => one.key === 'm2').taskIds, 't1,t2', '同 key 任务签名变化记为新事件');
        assert.equal((await api.audit()).length, 2, '冷却中不写就绪审计');
        // step5：距 step1 注入满 4 步 → 一次提醒冷却期内攒下的两个事件
        const s5 = await api.step(1, { turn: 1 });
        assert.equal(s5.readyReminders.length, 1);
        const ready5 = s5.readyReminders[0];
        assert.equal(ready5.includes('m2'), true);
        assert.equal(ready5.includes('m3'), true);
        assert.equal(ready5.includes('t1、t2'), true);
        assert.equal(ready5.includes('t3'), true);
        state = api.stateFile();
        assert.deepEqual(state.sessions[S1].readyPending, []);
        assert.deepEqual(state.sessions[S1].readyNotified.map((one) => one.key).sort(), ['m2', 'm3']);
        const rows = await api.audit();
        assert.equal(rows.length, 3, '第二次就绪提醒新增一行审计');
        assert.equal(String(rows[2].reason).includes('未勾 m2、m3'), true);
        assert.equal(String(rows[2].reason).includes('团队 team-a'), true);
        // 后续同状态：同一任务签名不再提醒
        for (let i = 0; i < 3; i += 1) {
            const same = await api.step(1, { turn: 1 });
            assert.equal(same.readyReminders.length, 0, '同一就绪态只提醒一次');
        }
        assert.equal((await api.audit()).length, 3);
        assert.equal(await api.acceptCount(), 0, '全程不自动 accept');
    } finally {
        api.cleanup();
    }
});

test('T6-R6 就绪只提醒一次 + 变化后再提：已通过后新任务签名/再次就绪是新事件；目标被勾后不再提醒', async () => {
    const api = boot();
    try {
        await api.declare();
        writeTeam(api, 'team-a', makeTeam([makeTask('t1', ['m2'])]));
        await api.step(1, { turn: 1 });
        // 逐步推进 4 步到冷却满足：期间同签名不重复
        for (let i = 0; i < 4; i += 1) {
            const out = await api.step(1, { turn: 1 });
            assert.equal(out.readyReminders.length, 0, '同签名冷却满也不重复');
        }
        let state = api.stateFile();
        assert.equal(state.sessions[S1].lastInjectedStep, 1);
        assert.deepEqual(state.sessions[S1].readyNotified.map((one) => one.key), ['m2']);
        // 新任务 t2 也绑定 m2 并通过 → 签名变化 → 新就绪事件；当前步已到 6（距 1 ≥4 冷却满足）→ 立即提醒一次
        writeTeam(api, 'team-a', makeTeam([makeTask('t1', ['m2']), makeTask('t2', ['m2'])]));
        const changed = await api.step(1, { turn: 1 });
        assert.equal(changed.readyReminders.length, 1);
        assert.equal(changed.readyReminders[0].includes('t1、t2'), true);
        state = api.stateFile();
        assert.equal(state.sessions[S1].lastInjectedStep, 6);
        // 模型真的把 m2 勾掉（既有 accept 账本记录）→ 下一模型步就绪集清掉，不再提醒 m2
        await api.append(S1, acceptStandalone('m2', '面板收成两列', 1));
        const afterAccept = await api.step(1, { turn: 1 });
        assert.equal(afterAccept.readyReminders.length, 0);
        state = api.stateFile();
        assert.equal(state.sessions[S1].readyNotified.some((one) => one.key === 'm2'), false, '已处理目标从就绪跟踪中移除');
        assert.equal(state.sessions[S1].readyPending.some((one) => one.key === 'm2'), false);
        // 账本里只有模型/测试自己写的那条 accept
        assert.equal(await api.acceptCount(), 1);
    } finally {
        api.cleanup();
    }
});

test('T6-R7 就绪事件 + 进度行同一步：进度行只占自己的 lastProgress*；下一回合状态未变不重发进度；状态变化后新回合首步才发新行', async () => {
    const api = boot();
    try {
        await api.declare();
        writeTeam(api, 'team-a', makeTeam([makeTask('t1', ['m3'])]));
        const t1 = await api.step(1, { turn: 1 });
        assert.equal(t1.readyReminders.length, 1);
        assert.equal(t1.progressLines.length, 1);
        assert.equal(t1.progressLines[0].includes('已达标·待确认 1 项'), true);
        let state = api.stateFile();
        assert.equal(state.sessions[S1].lastProgressTurn, 1);
        assert.equal(state.sessions[S1].lastInjectedStep, 1, '就绪注入更新 lastInjectedStep');
        // 同回合下一步：不重发进度
        const t1b = await api.step(1, { turn: 1 });
        assert.equal(t1b.progressLines.length, 0);
        // 新回合首步、状态没变：指纹相同 → 不重发
        const t2 = await api.step(2, { turn: 2 });
        assert.equal(t2.progressLines.length, 0);
        // 回合 2 中途清单变化（模型 accept m2）——本回合已过首步？lastProgressTurn=1, currentTurn=2 → allowProgress true
        // 这里直接看下一 pre-step（同 turn=2）是否更新：新指纹变化且在回合 2 首步之后仍允许（lastProgressTurn 仍为 1）→ 发一行新进度。
        await api.append(S1, acceptStandalone('m2', '面板收成两列', 1));
        const t2b = await api.step(2, { turn: 2 });
        assert.equal(t2b.progressLines.length, 1, '状态变化后发新进度行');
        assert.equal(t2b.progressLines[0].startsWith('【目标进度】未勾 2 项'), true);
        assert.equal(t2b.progressLines[0].includes('已达标·待确认 1 项'), true);
        state = api.stateFile();
        assert.equal(state.sessions[S1].lastProgressTurn, 2);
        assert.equal(state.sessions[S1].lastInjectedStep, 1, '进度行没有占用 lastInjectedStep');
        // 同回合第三步状态没变：不再发
        const t2c = await api.step(2, { turn: 2 });
        assert.equal(t2c.progressLines.length, 0);
        // 下一步新回合（turn3）状态仍没变：不重发
        const t3 = await api.step(3, { turn: 3 });
        assert.equal(t3.progressLines.length, 0);
        // 审计：2 行 readiness/progress 首轮 + 1 行 progress 变化
        const rows = await api.audit();
        assert.equal(rows.filter((row) => String(row.reason).startsWith('目标进度行')).length, 2);
    } finally {
        api.cleanup();
    }
});

// ── 陈旧兜底 ─────────────────────────────────────────────────────────────────

test('T6-S1 陈旧兜底：清单不变且无提醒注入满 16 步 → 带未勾清单提醒一次；之后按 16 步节流；清单变化重置计时', async () => {
    const api = boot();
    try {
        await api.declare();
        // 无团队 → 无就绪；首步只有进度行
        const first = await api.step(1, { turn: 1 });
        assert.equal(first.progressLines.length, 1);
        assert.equal(first.staleReminders.length, 0);
        for (let stepNo = 2; stepNo <= 16; stepNo += 1) {
            const out = await api.step(1, { turn: 1 });
            assert.equal(out.texts.filter((one) => one.startsWith('【')).length, 0, `step ${stepNo} 不应有提醒`);
        }
        assert.equal((await api.audit()).length, 1);
        // 第 17 个模型步（距首次 eligible 第 1 步满 16）→ 陈旧兜底
        const staleOut = await api.step(1, { turn: 1 });
        assert.equal(staleOut.staleReminders.length, 1);
        const stale = staleOut.staleReminders[0];
        assert.equal(stale.startsWith('【里程碑更新提醒·兜底】'), true);
        assert.equal(stale.includes('已连续 16 个模型步没有验收更新'), true);
        assert.equal(stale.includes('goal_milestone(action:"list")'), true);
        assert.equal(stale.includes('m1/a1 里程碑更新提醒'), true);
        assert.equal(stale.includes('m2 面板收成两列'), true);
        assert.equal(stale.includes('m3 回归验证'), true);
        assert.equal(stale.includes('goal_milestone(action:"accept"'), true);
        assert.equal(stale.includes('已自动记为完成'), false);
        assert.equal(Array.from(stale).length <= 800, true);
        let state = api.stateFile();
        assert.equal(state.sessions[S1].lastStaleAttemptStep, 17);
        assert.equal(state.sessions[S1].lastInjectedStep, 17);
        let rows = await api.audit();
        assert.equal(rows.length, 2);
        assert.equal(String(rows[1].reason).startsWith('陈旧兜底：已连续 16 个模型步没有验收更新且仍有未勾项（未勾 m1/a1、m2、m3）'), true);
        assert.equal(rows[1].injected, true);
        // 紧接下一步：不够 16 步 → 不再陈旧
        const after = await api.step(1, { turn: 1 });
        assert.equal(after.staleReminders.length, 0);
        // 清单变化（模型 accept m2）→ lastPendingChangeStep 重置到当前步（第 19 步），陈旧重新计时
        await api.append(S1, acceptStandalone('m2', '面板收成两列', 1));
        const changed = await api.step(1, { turn: 1 });
        assert.equal(changed.staleReminders.length, 0);
        assert.equal(changed.progressLines.length, 0, '同回合（turn=1）已发过进度行 → 本回合不再发');
        state = api.stateFile();
        assert.equal(state.sessions[S1].lastPendingChangeStep, 19);
        for (let i = 0; i < 15; i += 1) {
            const out = await api.step(1, { turn: 1 });
            assert.equal(out.staleReminders.length, 0, `重置后第 ${i + 1} 步不应陈旧`);
        }
        const stale2 = await api.step(1, { turn: 1 });
        assert.equal(stale2.staleReminders.length, 1, '重置后满 16 步再次兜底');
        assert.equal(stale2.staleReminders[0].includes('已连续 16 个模型步没有验收更新'), true);
        assert.equal(stale2.staleReminders[0].includes('m2 面板收成两列'), false, '已勾的 m2 不再列未勾清单');
        rows = await api.audit();
        assert.equal(rows.filter((row) => String(row.reason).startsWith('陈旧兜底')).length, 2);
        assert.equal(await api.acceptCount(), 1, '只有测试自己写的那条 accept');
    } finally {
        api.cleanup();
    }
});

// ── 总开关与统一审计 ─────────────────────────────────────────────────────────

test('T6-W1 总开关关闭：到点仍写 injected:false/chars:0/reason 带关闭说明；不注入、不更新 lastInjected、不补发；新事件/状态变化仍审计', async () => {
    const api = boot();
    try {
        await api.declare();
        api.writeToggles({ [MILESTONE_REMINDER_CLASS]: false });
        writeTeam(api, 'team-a', makeTeam([makeTask('t1', ['m2'])]));
        const out = await api.step(1, { turn: 1 });
        assert.equal(out.texts.filter((one) => one.startsWith('【')).length, 0, '开关关闭不注入任何 system 文本');
        let rows = await api.audit();
        assert.equal(rows.length, 2, 'readiness + progress 到点都写审计');
        for (const row of rows) {
            assert.equal(row.injected, false);
            assert.equal(row.chars, 0);
            assert.equal(String(row.reason).includes('该类注入被设置页开关关掉'), true);
        }
        assert.equal(String(rows[0].reason).startsWith('任务/验证事件达标·待确认'), true);
        assert.equal(String(rows[1].reason).startsWith('目标进度行'), true);
        let state = api.stateFile();
        assert.equal(state.sessions[S1].lastInjectedStep, 0, '关闭不更新 lastInjectedStep');
        assert.equal(state.sessions[S1].lastProgressTurn, 1, '关闭也记当前进度指纹/回合（仅抑制，不每步刷审计）');
        assert.notEqual(state.sessions[S1].lastProgressFingerprint, '');
        assert.deepEqual(state.sessions[S1].readyNotified.map((one) => one.key), ['m2'], '事件被抑制一次，不重试/不补发');
        // 同状态下一步：不再有动作/审计
        const quiet = await api.step(1, { turn: 1 });
        assert.equal(quiet.texts.filter((one) => one.startsWith('【')).length, 0);
        assert.equal((await api.audit()).length, 2);
        // 新任务签名（新事件）+ 换回合 → 仍关闭：写 injected:false，不注入
        writeTeam(api, 'team-a', makeTeam([makeTask('t1', ['m2']), makeTask('t2', ['m2'])]));
        const newEvent = await api.step(2, { turn: 2 });
        assert.equal(newEvent.texts.filter((one) => one.startsWith('【')).length, 0);
        rows = await api.audit();
        assert.equal(rows.length, 4);
        assert.equal(rows.slice(2).every((row) => row.injected === false && row.chars === 0 && String(row.reason).includes('该类注入被设置页开关关掉')), true);
        state = api.stateFile();
        assert.equal(state.sessions[S1].lastInjectedStep, 0);
        assert.deepEqual(state.sessions[S1].readyNotified.map((one) => one.key), ['m2']);
        // 重开开关：旧事件/旧状态不补发
        api.writeToggles({ [MILESTONE_REMINDER_CLASS]: true });
        const reopened = await api.step(2, { turn: 2 });
        assert.equal(reopened.texts.filter((one) => one.startsWith('【')).length, 0, '重开不补发');
        assert.equal((await api.audit()).length, 4);
        // 重开后新目标 m3 就绪（新事件）→ 才再提醒
        writeTeam(api, 'team-a', makeTeam([makeTask('t1', ['m2']), makeTask('t2', ['m2']), makeTask('t3', ['m3'])]));
        const fresh = await api.step(2, { turn: 2 });
        assert.equal(fresh.readyReminders.length, 1);
        assert.equal(fresh.readyReminders[0].includes('m3'), true);
        rows = await api.audit();
        assert.equal(rows.length, 5);
        assert.equal(rows[4].injected, true);
        assert.equal(String(rows[4].reason).includes('未勾 m3'), true);
    } finally {
        api.cleanup();
    }
});

test('T6-W2 开关关闭时的陈旧兜底：写 injected:false 并记 attempt；重开不补发、满下一窗口才再尝试', async () => {
    const api = boot();
    try {
        await api.declare();
        const first = await api.step(1, { turn: 1 });
        assert.equal(first.progressLines.length, 1);
        // 关掉开关后等到第 17 步：陈旧到点 → injected:false
        api.writeToggles({ [MILESTONE_REMINDER_CLASS]: false });
        for (let stepNo = 2; stepNo <= 16; stepNo += 1) await api.step(1, { turn: 1 });
        const suppressed = await api.step(1, { turn: 1 });
        assert.equal(suppressed.texts.filter((one) => one.startsWith('【')).length, 0);
        let rows = await api.audit();
        assert.equal(rows.length, 2);
        assert.equal(rows[1].injected, false);
        assert.equal(rows[1].chars, 0);
        assert.equal(String(rows[1].reason).startsWith('陈旧兜底：已连续 16 个模型步没有验收更新'), true);
        assert.equal(String(rows[1].reason).includes('该类注入被设置页开关关掉'), true);
        let state = api.stateFile();
        assert.equal(state.sessions[S1].lastStaleAttemptStep, 17);
        assert.equal(state.sessions[S1].lastInjectedStep, 0, '关闭不更新 lastInjectedStep');
        // 重开：下一步不补发；满 16 步后才再陈旧
        api.writeToggles({ [MILESTONE_REMINDER_CLASS]: true });
        for (let i = 0; i < 15; i += 1) {
            const out = await api.step(1, { turn: 1 });
            assert.equal(out.staleReminders.length, 0, `重开后第 ${i + 1} 步不补发/未到点`);
        }
        const again = await api.step(1, { turn: 1 });
        assert.equal(again.staleReminders.length, 1, '下一个 16 步窗口到点才再发（第 33 步）');
        rows = await api.audit();
        assert.equal(rows.length, 3);
        assert.equal(rows[2].injected, true);
        state = api.stateFile();
        assert.equal(state.sessions[S1].lastStaleAttemptStep, 33);
        assert.equal(state.sessions[S1].lastInjectedStep, 33);
    } finally {
        api.cleanup();
    }
});

// ── 一次性未过提醒（保留） ───────────────────────────────────────────────────

const rejectEntry = (at = 5000) => ({
    kind: 'reject', at, from: CONTRACT, to: CONTRACT, reason: '验收员说证据不够：证据不充分', by: 'model',
    accept: { index: 0, checked: false, text: '里程碑更新提醒接入统一注入出口', acceptance: 'a1', acceptanceText: '里程碑更新提醒', milestone: 'a1', milestoneText: '里程碑更新提醒', evidence: 'node --test（exit 1）', exitCode: 1 },
});
const oweEntry = (check, { at = 6000, id = 'd1-test', type = 'owed' } = {}) => ({
    kind: 'owe', at, reason: '验收员未评审', by: 'auto',
    debt: { id, type, content: `验收员未评审：这条不算完成，欠一次人工复核（${id}）`, evidence: `goal_milestone accept reviewerDown=true（${id}）`, dueHint: '', source: 'auto', check, milestone: '' },
});

test('T6-F1 未过提醒逐字/一次性不变：新 reject 后下一模型步注入一次；不按冷却卡、不更新 lastInjected*、无新事件不重复', async () => {
    const api = boot();
    try {
        await api.declare();
        // 首步：无团队 → 只发进度行；水位首见记为 0
        const first = await api.step(1, { turn: 1 });
        assert.equal(first.progressLines.length, 1);
        let state = api.stateFile();
        assert.equal(state.sessions[S1].acceptanceFailedWatermark, 0);
        assert.equal(state.sessions[S1].pendingFailedReminder, false);
        // 新 reject → 下一步注入一次逐字未过提醒
        await api.append(S1, rejectEntry());
        const rejected = await api.step(1, { turn: 1 });
        assert.equal(rejected.failedReminders.length, 1);
        assert.equal(rejected.failedReminders[0], MILESTONE_FAILED_REMINDER_TEXT);
        assert.equal(rejected.failedReminders[0].startsWith('【里程碑未过提醒】'), true);
        assert.equal(rejected.readyReminders.length, 0);
        assert.equal(rejected.progressLines.length, 0);
        const rows = await api.audit();
        assert.equal(rows.length, 2);
        assert.equal(String(rows[1].reason).startsWith('验收未过提醒：'), true);
        assert.equal(rows[1].injected, true);
        assert.equal(rows[1].chars, Array.from(MILESTONE_FAILED_REMINDER_TEXT).length);
        state = api.stateFile();
        assert.equal(state.sessions[S1].pendingFailedReminder, false);
        assert.equal(state.sessions[S1].acceptanceFailedWatermark, 1);
        assert.equal(state.sessions[S1].lastInjectedStep, 0, '未过提醒不更新更新提醒冷却');
        assert.equal(state.sessions[S1].lastInjectedTurn, 0);
        // 无新事件：下一步不再注入
        const quiet = await api.step(1, { turn: 1 });
        assert.equal(quiet.failedReminders.length, 0);
        assert.equal((await api.audit()).length, 2);
        // 验收相关 owe（reviewer-down: / milestone-lock:）也算新未过事件；无关 owe 不算
        await api.append(S1, oweEntry('temp-file:docs/x.md', { id: 'd-other', at: 6500 }));
        assert.equal((await api.step(1, { turn: 1 })).failedReminders.length, 0);
        await api.append(S1, oweEntry('reviewer-down:milestone', { id: 'd-review', at: 7000 }));
        const owed = await api.step(1, { turn: 1 });
        assert.equal(owed.failedReminders.length, 1);
        assert.equal(owed.failedReminders[0], MILESTONE_FAILED_REMINDER_TEXT);
        state = api.stateFile();
        assert.equal(state.sessions[S1].acceptanceFailedWatermark, 2);
        assert.equal(state.sessions[S1].lastInjectedStep, 0);
    } finally {
        api.cleanup();
    }
});

test('T6-F2 旧账本首见不翻旧账补未过提醒；未过提醒与更新提醒共用开关，关闭写 injected:false 并清待提醒', async () => {
    const api = boot();
    try {
        await api.declare();
        await api.append(S1, rejectEntry()); // 升级前/首见前已有的 reject
        const first = await api.step(1, { turn: 1 });
        assert.equal(first.failedReminders.length, 0, '旧账本首见只记水位、不翻旧账');
        assert.equal(first.progressLines.length, 1);
        let state = api.stateFile();
        assert.equal(state.sessions[S1].acceptanceFailedWatermark, 1);
        // 新 reject + 开关关闭 → 写 injected:false、清待提醒、不注入
        api.writeToggles({ [MILESTONE_REMINDER_CLASS]: false });
        await api.append(S1, rejectEntry(6000));
        const suppressed = await api.step(1, { turn: 1 });
        assert.equal(suppressed.failedReminders.length, 0);
        let rows = await api.audit();
        assert.equal(rows.length, 2);
        assert.equal(rows[1].injected, false);
        assert.equal(rows[1].chars, 0);
        assert.equal(String(rows[1].reason).startsWith('验收未过提醒：'), true);
        assert.equal(String(rows[1].reason).includes('该类注入被设置页开关关掉'), true);
        state = api.stateFile();
        assert.equal(state.sessions[S1].pendingFailedReminder, false);
        assert.equal(state.sessions[S1].acceptanceFailedWatermark, 2);
        // 重开：旧事件已清，不补发；新 reject 才再提醒
        api.writeToggles({ [MILESTONE_REMINDER_CLASS]: true });
        const reopened = await api.step(1, { turn: 1 });
        assert.equal(reopened.failedReminders.length, 0);
        await api.append(S1, rejectEntry(7000));
        const fresh = await api.step(1, { turn: 1 });
        assert.equal(fresh.failedReminders.length, 1);
        rows = await api.audit();
        assert.equal(rows.length, 3);
        assert.equal(rows[2].injected, true);
    } finally {
        api.cleanup();
    }
});

test('T6-F3 未过提醒与就绪/进度同一步各自独立审计，共用同一 class 与开关；不自动勾选', async () => {
    const api = boot();
    try {
        await api.declare();
        // 第 1 步：无团队、无 reject → 只发进度行并初始化未过水位为 0
        const first = await api.step(1, { turn: 1 });
        assert.equal(first.progressLines.length, 1);
        assert.equal(first.failedReminders.length, 0);
        // 之后才出现 reject 事件 + 团队就绪（同一模型步里既有未过提醒，又有新就绪/进度变化）
        await api.append(S1, rejectEntry());
        writeTeam(api, 'team-a', makeTeam([makeTask('t1', ['m2'])]));
        const out = await api.step(2, { turn: 2 });
        assert.equal(out.readyReminders.length, 1);
        assert.equal(out.progressLines.length, 1);
        assert.equal(out.failedReminders.length, 1);
        const rows = await api.audit();
        assert.equal(rows.length, 4);
        assert.equal(rows.every((row) => row.class === MILESTONE_REMINDER_CLASS && row.injected === true), true);
        assert.equal(String(rows[1].reason).startsWith('任务/验证事件达标'), true);
        assert.equal(String(rows[2].reason).startsWith('目标进度行'), true);
        assert.equal(String(rows[3].reason).startsWith('验收未过提醒'), true);
        assert.equal(rows[2].turn, 2);
        assert.equal(out.failedReminders[0], MILESTONE_FAILED_REMINDER_TEXT);
        assert.equal(await api.acceptCount(), 0);
    } finally {
        api.cleanup();
    }
});

// ── 状态 v3 兼容 / 降级 ──────────────────────────────────────────────────────

test('T6-ST1 旧 v2 状态可读：保留 stepSeq/旧冷却/未过字段，归一化为 v3，丢弃 pendingReminder，不补发旧命中', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ms-reminder-'));
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ms-reminder-ws-'));
    fs.writeFileSync(path.join(dir, MILESTONE_REMINDER_STATE_FILE), JSON.stringify({
        version: 2,
        sessions: {
            [S1]: {
                stepSeq: 122, lastInjectedStep: 100, lastInjectedTurn: 10, lastInjectedAt: 900,
                pendingReminder: { at: 7, step: 44, turn: 9 },
                pendingFailedReminder: false, acceptanceFailedWatermark: 0,
            },
        },
    }), 'utf8');
    const { ctx, handlers } = makectx();
    const service = apply(ctx, { stateDir: dir });
    const api = makeApi(dir, ws, handlers, service);
    try {
        await api.declare();
        const out = await api.step(20, { turn: 20 });
        assert.equal(out.readyReminders.length, 0);
        assert.equal(out.staleReminders.length, 0, '旧 v2 有旧冷却 lastInjectedStep=100；本周目不满足 16 步陈旧');
        assert.equal(out.progressLines.length, 1, '首次 eligible 发进度行');
        const state = api.stateFile();
        assert.equal(state.version, 3);
        const sess = state.sessions[S1];
        assert.equal(sess.stepSeq, 123, 'stepSeq 续算');
        assert.equal(sess.lastInjectedStep, 100, '旧冷却字段保留，不因升级重置');
        assert.equal(sess.lastInjectedTurn, 10);
        assert.equal(sess.lastInjectedAt, 900);
        assert.equal(sess.acceptanceFailedWatermark, 0);
        assert.equal(Object.hasOwn(sess, 'pendingReminder'), false, '旧待发字段被丢弃');
        assert.deepEqual(sess.readyPending, []);
        assert.deepEqual(sess.readyNotified, []);
        assert.equal(sess.lastProgressTurn, 20);
        assert.equal(typeof sess.lastProgressFingerprint, 'string');
        assert.equal(sess.lastProgressFingerprint.length > 0, true);
        // 旧 pendingReminder 不产生任何旧文案注入
        assert.equal(out.oldReminders.length, 0);
        assert.equal((await api.audit()).every((row) => String(row.reason).startsWith('目标进度行')), true);
    } finally {
        api.cleanup();
    }
});

test('T6-ST2 旧 v1 / 损坏状态降级不抛：v1 可读默认新字段；坏 JSON 按空状态继续并写回 v3', async () => {
    // v1
    let api = boot({ state: { version: 1, sessions: { [S1]: { stepSeq: 7, lastInjectedStep: 0, lastInjectedTurn: 0, lastInjectedAt: 0 } } } });
    try {
        await api.declare();
        const out = await api.step(1, { turn: 1 });
        assert.equal(out.progressLines.length, 1);
        const state = api.stateFile();
        assert.equal(state.version, 3);
        assert.equal(state.sessions[S1].stepSeq, 8);
        assert.equal(state.sessions[S1].pendingFailedReminder, false);
        assert.equal(state.sessions[S1].acceptanceFailedWatermark, 0);
        assert.deepEqual(state.sessions[S1].readyPending, []);
        assert.deepEqual(state.sessions[S1].readyNotified, []);
    } finally {
        api.cleanup();
    }
    // 损坏状态文件
    api = boot({ rawState: '{"version":3,"sessions":{' });
    try {
        await api.declare();
        const out = await api.step(1, { turn: 1 });
        assert.equal(out.progressLines.length, 1, '损坏状态按空继续，不抛');
        const state = api.stateFile();
        assert.equal(state.version, 3);
        assert.equal(state.sessions[S1].stepSeq, 1);
    } finally {
        api.cleanup();
    }
});

test('T6-ST3 多会话隔离：同 stateDir 的 S1/S2 团队与就绪/进度状态互不串', async () => {
    const api = boot();
    try {
        await api.declare(S1);
        await api.declare(S2);
        writeTeam(api, 'team-a', makeTeam([makeTask('t1', ['m2'])], { id: 'team-a', captain: S1 }));
        writeTeam(api, 'team-b', makeTeam([makeTask('tx', ['m3'])], { id: 'team-b', captain: S2 }));
        const a = await api.step(1, { sid: S1, turn: 1 });
        const b = await api.step(1, { sid: S2, turn: 1 });
        assert.equal(a.readyReminders.length, 1);
        assert.equal(a.readyReminders[0].includes('m2'), true);
        assert.equal(a.readyReminders[0].includes('m3'), false);
        assert.equal(a.readyReminders[0].includes('team-b'), false);
        assert.equal(b.readyReminders.length, 1);
        assert.equal(b.readyReminders[0].includes('m3'), true);
        assert.equal(b.readyReminders[0].includes('m2'), false);
        assert.equal(b.readyReminders[0].includes('team-a'), false);
        const state = api.stateFile();
        assert.deepEqual(state.sessions[S1].readyNotified.map((one) => one.key), ['m2']);
        assert.deepEqual(state.sessions[S2].readyNotified.map((one) => one.key), ['m3']);
        assert.equal(state.sessions[S1].lastInjectedStep, 1);
        assert.equal(state.sessions[S2].lastInjectedStep, 1);
        const rows = await api.audit();
        assert.equal(rows.filter((row) => row.sessionId === S1).length, 2);
        assert.equal(rows.filter((row) => row.sessionId === S2).length, 2);
    } finally {
        api.cleanup();
    }
});

test('T6-ST4 坏团队/无团队/非 active fail-open：不抛、不写注入、不自动勾选；坏 JSON 团队不产生就绪', async () => {
    const api = boot();
    try {
        await api.declare();
        // 坏 JSON 团队文件
        fs.mkdirSync(path.join(api.ws, '.agent-teams', 'team-a'), { recursive: true });
        fs.writeFileSync(path.join(api.ws, '.agent-teams', 'team-a', 'team.json'), '{bad json', 'utf8');
        const out = await api.step(1, { turn: 1 });
        assert.equal(out.readyReminders.length, 0);
        assert.equal(out.progressLines.length, 1, '进度行照常（降级为现行行为，不回退完成句）');
        assert.equal(out.staleReminders.length, 0);
        assert.equal(out.oldReminders.length, 0);
        // 非 active（paused）：不提醒、无新审计
        await api.append(S1, { kind: 'pause', state: 'paused', at: 4000, reason: '用户暂停' });
        const before = (await api.audit()).length;
        const paused = await api.step(1, { turn: 1 });
        assert.equal(paused.texts.filter((one) => one.startsWith('【')).length, 0);
        assert.equal((await api.audit()).length, before);
        assert.equal(await api.acceptCount(), 0);
    } finally {
        api.cleanup();
    }
});
