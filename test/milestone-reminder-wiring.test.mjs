/**
 * 里程碑提醒（2026-12-29 改造）—— 运行层 index.js 接线测试。
 *
 * 锚住（docs/requirements-reminder-bc-20261226.md 已被本次改造取代；文档由 t2 同步）：
 *   · 就绪提醒【已达标·待确认】与极短进度行【目标进度】不再向对话注入、不再产生审计；状态里旧字段丢弃；
 *   · 陈旧兜底：首次/清单变化后 24 步且 3 轮；距上次实际注入/关闭尝试 24 步且 3 轮；符号与文案不变；
 *   · 目标收尾确认提醒：全部勾选/豁免且目标未真正完成 → 下一模型步立即一次；之后 24 步且 3 轮；同轮不重复；
 *     complete-requested 等用户确认期间仍按节奏提醒；真正 complete 即停；新增未完成项暂停并回到陈旧兜底，
 *     再次全部勾完按首次事件立即重新触发；逐字文案；共用总开关与 milestone-reminder 审计类；
 *   · 总开关关闭：到点写 injected:false/chars:0/reason 带关闭说明；不注入、不更新 lastInjected、不补发；
 *   · 一次性未过提醒：逐字文案/水位/不按冷却/不更新 lastInjected/共用开关全部保留；
 *   · 旧完成句不再触发旧文案；状态 v1/v2/v3 可读并归一化为 v4；全程不自动 accept。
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
    MILESTONE_CLOSURE_MIN_STEPS,
    MILESTONE_CLOSURE_MIN_TURNS,
    MILESTONE_CLOSURE_REMINDER_HEADLINE,
    MILESTONE_CLOSURE_REMINDER_TEXT,
    MILESTONE_FAILED_REMINDER_HEADLINE,
    MILESTONE_FAILED_REMINDER_TEXT,
    MILESTONE_REMINDER_CLASS,
    MILESTONE_REMINDER_STATE_FILE,
    MILESTONE_REMINDER_STATE_VERSION,
    MILESTONE_REMINDER_TEXT,
    MILESTONE_STALE_MIN_STEPS,
    MILESTONE_STALE_MIN_TURNS,
    MILESTONE_STALE_REMINDER_HEADLINE,
} from '../src/milestone-reminder.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/milestone-reminder-wiring.test.mjs' });

console.log = () => {};
console.warn = () => {};
const quiet = { info() {}, warn() {}, debug() {}, error() {} };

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
const NEXT_CONTRACT = {
    ...CONTRACT,
    milestones: [...CONTRACT.milestones, { id: 'm4', title: '补充一项', trigger: '', acceptance: [] }],
};

const makeTeam = (tasks, { id = 'team-a', captain = S1, createdAt = 1000 } = {}) => ({
    id, name: '测试团队', captainSessionId: captain, createdAt, tasks,
});
const makeTask = (id, coverageOf, extra = {}) => ({
    id, subject: `任务 ${id}`, kind: 'implementation', status: 'completed', coverageOf, ...extra,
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
        append: async (sid, entry, contract = CONTRACT) => service.ledger.append({ goalId: sid, revision: 1, at: 3000, from: contract, to: contract, reason: '测试条目', by: 'model', ...entry }),
        reply: (text, { sid = S1, turn = 1, step = 1, reasoning = '' } = {}) => {
            const content = [];
            if (reasoning !== '') content.push({ type: 'reasoning', text: reasoning });
            if (text !== '') content.push({ type: 'text', text });
            handlers.get('session/event')({ id: sid }, { type: 'assistant/message', data: { turn, step, message: { content } } });
        },
        stopTurn: async (sid = S1) => handlers.get('agent/turn-stopping')({ agent: { session: { id: sid } } }),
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
                progressLines: texts.filter((one) => one.startsWith('【目标进度】')),
                readyReminders: texts.filter((one) => one.startsWith('【已达标·待确认】')),
                staleReminders: texts.filter((one) => one.startsWith(MILESTONE_STALE_REMINDER_HEADLINE)),
                closureReminders: texts.filter((one) => one.startsWith(MILESTONE_CLOSURE_REMINDER_HEADLINE)),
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
        acceptCount: async (sid = S1) => (await service.ledger.history(sid)).filter((entry) => entry.kind === 'accept').length,
        cleanup: () => {
            fs.rmSync(dir, { recursive: true, force: true });
            fs.rmSync(ws, { recursive: true, force: true });
        },
    };
    return api;
};

const ACCEPT_A1 = {
    kind: 'accept', at: 3000,
    accept: { index: 0, text: '里程碑更新提醒接入统一注入出口', acceptance: 'a1', acceptanceText: '里程碑更新提醒', milestone: 'a1', milestoneText: '里程碑更新提醒', checked: true, evidence: 'e', exitCode: 0 },
};
const ACCEPT_M2 = { kind: 'accept', at: 3100, accept: { index: 1, text: '面板收成两列', checked: true, evidence: 'e', exitCode: 0 } };
const ACCEPT_M3 = { kind: 'accept', at: 3200, accept: { index: 2, text: '回归验证', checked: true, evidence: 'e', exitCode: 0 } };
const ACCEPT_M4 = { kind: 'accept', at: 3300, accept: { index: 3, text: '补充一项', checked: true, evidence: 'e', exitCode: 0 } };
const acceptAll = async (api) => {
    await api.append(S1, ACCEPT_A1);
    await api.append(S1, ACCEPT_M2);
    await api.append(S1, ACCEPT_M3);
};

// ── 规则层 / 旧注入退场 ──────────────────────────────────────────────────────

test('T7-R1 规则层（v4 六类）与常量：milestone-reminder 唯一、默认开启；新节奏 24/3；状态 v4', () => {
    assert.deepEqual([...INJECTION_TOGGLE_CLASSES], ['subagent-interrupt', 'recall', 'closing-list', 'milestone-reminder', 'goal-create-reminder', 'goal-ask-followup']);
    assert.equal(INJECTION_TOGGLE_DEFAULTS['milestone-reminder'], true);
    assert.equal(Object.hasOwn(rules, 'buildSessionStatusLine'), false);
    assert.equal(MILESTONE_REMINDER_STATE_VERSION, 4);
    assert.equal(MILESTONE_STALE_MIN_STEPS, 24);
    assert.equal(MILESTONE_STALE_MIN_TURNS, 3);
    assert.equal(MILESTONE_CLOSURE_MIN_STEPS, 24);
    assert.equal(MILESTONE_CLOSURE_MIN_TURNS, 3);
    assert.equal(MILESTONE_STALE_REMINDER_HEADLINE, '【里程碑更新提醒·兜底】');
});

test('T7-R2 就绪提醒 / 进度行不再注入也不再审计：任务全部通过、首回合、旧完成句都没有任何里程碑类注入；不自动 accept', async () => {
    const api = boot();
    try {
        await api.declare();
        writeTeam(api, 'team-a', makeTeam([makeTask('t1', ['m2'], { output: '测试全绿 2316/2316' })]));
        const acceptsBefore = await api.acceptCount();
        const first = await api.step(1);
        assert.equal(first.texts.filter((one) => one.startsWith('【')).length, 0, '首步不注入就绪提醒 / 进度行 / 兜底');
        assert.equal(first.readyReminders.length, 0);
        assert.equal(first.progressLines.length, 0);
        assert.equal(first.closureReminders.length, 0);
        assert.equal((await api.audit()).length, 0, '首步无任何注入审计');
        const state = api.stateFile();
        assert.equal(state.version, 4);
        for (const field of ['readyPending', 'readyNotified', 'lastProgressFingerprint', 'lastProgressTurn', 'lastProgressAt', 'pendingReminder']) {
            assert.equal(Object.hasOwn(state.sessions[S1], field), false, `旧字段 ${field} 不落盘`);
        }
        assert.equal(state.sessions[S1].lastPendingChangeStep, 1);
        assert.equal(state.sessions[S1].lastPendingChangeTurn, 1);
        // 下一回合 / 任务事件继续存在：仍无就绪提醒或进度行。
        const second = await api.step(2);
        assert.equal(second.texts.filter((one) => one.startsWith('【')).length, 0);
        assert.equal((await api.audit()).length, 0);
        // 旧完成句最终回复 + turn-stopping 不再触发任何旧提醒。
        api.reply('全部完成了。测试已全绿。', { turn: 2, step: 1, reasoning: '面板收成两列已完成。' });
        assert.equal(await api.stopTurn(), undefined);
        const third = await api.step(3);
        assert.equal(third.oldReminders.length, 0);
        assert.equal(third.progressLines.length, 0);
        assert.equal(third.texts.filter((one) => one.startsWith('【')).length, 0);
        assert.equal((await api.audit()).length, 0);
        assert.equal((await api.audit()).some((row) => String(row.reason).includes('命中可能的完成句')), false);
        assert.equal(await api.acceptCount(), acceptsBefore, '不自动 accept');
    } finally {
        api.cleanup();
    }
});

test('T7-R3 源码退场：src/index.js 活代码不引用旧完成句/旧就绪/旧进度/旧状态字段', () => {
    const source = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
    const codeOnly = source.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/(^|[^:])\/\/.*$/gmu, '$1');
    for (const word of [
        'extractCompletionSentences', 'milestoneReminderCoolingDown', 'milestoneReminderText', 'milestonePendingHits',
        'MILESTONE_REMINDER_TEXT', 'readyPending', 'readyNotified', 'lastProgress', 'buildTaskReadinessNotice',
        '目标进度行',
    ]) {
        assert.equal(codeOnly.includes(word), false, `src/index.js 活代码不得再出现 ${word}`);
    }
});

// ── 陈旧兜底 ─────────────────────────────────────────────────────────────────

test('T7-S1 陈旧兜底：首次起算满 24 步且 3 轮才发；之后的复提醒同样步/轮双条件；清单变化重置计时；文案不变', async () => {
    const api = boot();
    try {
        await api.declare();
        const first = await api.step(1, { turn: 1 });
        assert.equal(first.texts.filter((one) => one.startsWith('【')).length, 0);
        let state = api.stateFile();
        assert.equal(state.sessions[S1].lastPendingChangeStep, 1);
        assert.equal(state.sessions[S1].lastPendingChangeTurn, 1);
        // 同一轮里走 23 步：不到 24 步且轮次也不够。
        for (let stepNo = 2; stepNo <= 24; stepNo += 1) {
            const out = await api.step(1);
            assert.equal(out.staleReminders.length, 0, `step ${stepNo} 不应有兜底`);
        }
        // 第 25 步但仍是第 1 轮：步数满 24、轮次不足 → 不发。
        const sameTurn = await api.step(1);
        assert.equal(sameTurn.staleReminders.length, 0, '★ 24 步但轮次不足不发');
        // 第 26 步 turn 4（轮差 3）→ 发（已连续 25 步没有验收更新）。
        const due = await api.step(4);
        assert.equal(due.staleReminders.length, 1);
        const stale = due.staleReminders[0];
        assert.equal(stale.startsWith('【里程碑更新提醒·兜底】已连续 25 个模型步没有验收更新且仍有未勾项（共 3 项）。'), true);
        assert.equal(stale.includes('goal_milestone(action:"list")'), true);
        assert.equal(stale.includes('m1/a1 里程碑更新提醒'), true);
        assert.equal(stale.includes('m2 面板收成两列'), true);
        assert.equal(stale.includes('m3 回归验证'), true);
        assert.equal(stale.includes('已自动记为完成'), false);
        assert.equal(Array.from(stale).length <= 800, true);
        state = api.stateFile();
        assert.equal(state.sessions[S1].lastStaleAttemptStep, 26);
        assert.equal(state.sessions[S1].lastStaleAttemptTurn, 4);
        assert.equal(state.sessions[S1].lastInjectedStep, 26);
        assert.equal(state.sessions[S1].lastInjectedTurn, 4);
        let rows = await api.audit();
        assert.equal(rows.length, 1);
        assert.equal(rows[0].injected, true);
        assert.equal(rows[0].class, MILESTONE_REMINDER_CLASS);
        assert.equal(String(rows[0].reason).startsWith('陈旧兜底：已连续 25 个模型步没有验收更新且仍有未勾项（未勾 m1/a1、m2、m3）'), true);
        // 紧接下一步不够 → 不再兜底。
        assert.equal((await api.step(5)).staleReminders.length, 0);

        // 清单变化（勾掉 m2）→ 步/轮基线重置到当前步/轮，不立即发。
        await api.append(S1, ACCEPT_M2);
        const changedStep = await api.step(5);
        assert.equal(changedStep.staleReminders.length, 0);
        state = api.stateFile();
        const changeStepSeq = state.sessions[S1].lastPendingChangeStep;
        assert.equal(state.sessions[S1].lastPendingChangeTurn, 5);
        assert.equal(changeStepSeq, state.sessions[S1].stepSeq);
        // 从清单变化起走 22 步（总步差 <24）：不发。
        for (let i = 0; i < 22; i += 1) {
            const out = await api.step(8);
            assert.equal(out.staleReminders.length, 0, `变化后第 ${i + 1} 步不应兜底`);
        }
        // 第 23 步：步差 23 <24 → 不发。
        assert.equal((await api.step(8)).staleReminders.length, 0);
        // 第 24 步：步差 24 且轮差 3 → 发，且不再列已勾的 m2。
        const second = await api.step(8);
        assert.equal(second.staleReminders.length, 1, '清单变化后满 24 步且 3 轮再次兜底');
        assert.equal(second.staleReminders[0].includes('已连续 24 个模型步没有验收更新'), true);
        assert.equal(second.staleReminders[0].includes('m2 面板收成两列'), false, '已勾的 m2 不再列未勾清单');
        rows = await api.audit();
        assert.equal(rows.length, 2);
        assert.equal(await api.acceptCount(), 1, '只有测试自己写的那条 accept');
    } finally {
        api.cleanup();
    }
});

test('T7-S2 开关关闭时的陈旧兜底：写 injected:false/chars:0 并记 attempt；不更新 lastInjected；重开不补发，满下一窗口（24 步且 3 轮）才再发', async () => {
    const api = boot();
    try {
        await api.declare();
        const first = await api.step(1, { turn: 1 });
        assert.equal(first.texts.filter((one) => one.startsWith('【')).length, 0);
        api.writeToggles({ [MILESTONE_REMINDER_CLASS]: false });
        for (let stepNo = 2; stepNo <= 24; stepNo += 1) await api.step(4);
        const suppressed = await api.step(4); // step 25：baseline step1 → 步差 24、轮差 3，到期但被关闭抑制
        assert.equal(suppressed.texts.filter((one) => one.startsWith('【')).length, 0, '开关关闭不注入');
        let rows = await api.audit();
        assert.equal(rows.length, 1);
        assert.equal(rows[0].injected, false);
        assert.equal(rows[0].chars, 0);
        assert.equal(String(rows[0].reason).startsWith('陈旧兜底：已连续 24 个模型步没有验收更新'), true);
        assert.equal(String(rows[0].reason).includes('该类注入被设置页开关关掉'), true);
        let state = api.stateFile();
        assert.equal(state.sessions[S1].lastStaleAttemptStep, 25);
        assert.equal(state.sessions[S1].lastStaleAttemptTurn, 4);
        assert.equal(state.sessions[S1].lastInjectedStep, 0, '关闭不更新 lastInjectedStep');
        assert.equal(state.sessions[S1].lastInjectedTurn, 0);
        // 下一步仍关闭：不每步刷审计。
        const nextSuppressed = await api.step(5);
        assert.equal(nextSuppressed.texts.filter((one) => one.startsWith('【')).length, 0);
        assert.equal((await api.audit()).length, 1);
        // 重开：不补发；24 步但只 2 轮 → 还不发；满 24 步且 3 轮 → 再发。
        api.writeToggles({ [MILESTONE_REMINDER_CLASS]: true });
        assert.equal((await api.step(5)).staleReminders.length, 0, '重开不补发');
        for (let i = 0; i < 21; i += 1) {
            const out = await api.step(7);
            assert.equal(out.staleReminders.length, 0, `重开后第 ${i + 1} 步未到下一窗口`);
        }
        // 循环走到 step 48（距尝试 step25 步差 23）→ 全程未发；下一步 step 49 步差 24、轮差 3 → 再发。
        const again = await api.step(7);
        assert.equal(again.staleReminders.length, 1, '满 24 步且 3 轮后下一窗口才再发');
        rows = await api.audit();
        assert.equal(rows.length, 2);
        assert.equal(rows[1].injected, true);
        state = api.stateFile();
        assert.equal(state.sessions[S1].lastInjectedStep, state.sessions[S1].stepSeq);
        assert.equal(state.sessions[S1].lastInjectedTurn, 7);
    } finally {
        api.cleanup();
    }
});

// ── 目标收尾确认提醒 ─────────────────────────────────────────────────────────

test('T7-C1 全部勾选后的下一个模型步立即提醒一次；同轮不重复；之后 24 步且 3 轮再提醒；complete-requested 仍提醒；真正 complete 即停', async () => {
    const api = boot();
    try {
        await api.declare();
        const before = await api.step(1, { turn: 1 });
        assert.equal(before.closureReminders.length, 0, '还有未勾项时不发收尾确认');
        await acceptAll(api);
        // 全部勾选后的下一个模型步（step 2, turn 2）立即提醒。
        const first = await api.step(2, { turn: 2 });
        assert.equal(first.closureReminders.length, 1);
        assert.equal(first.closureReminders[0], MILESTONE_CLOSURE_REMINDER_TEXT, '★ 逐字文案');
        assert.equal(first.closureReminders[0].includes('不要自行把目标标成完成。'), true);
        assert.equal(first.staleReminders.length, 0);
        // 注入消息为 system 来源、带稳定 id。
        const injected = first.decision.messages.find((m) => String(m?.content?.[0]?.text ?? '') === MILESTONE_CLOSURE_REMINDER_TEXT);
        assert.ok(injected && injected.source?.kind === 'system' && typeof injected.id === 'string' && injected.id.length > 0);
        let rows = await api.audit();
        assert.equal(rows.length, 1);
        assert.equal(rows[0].class, MILESTONE_REMINDER_CLASS);
        assert.equal(rows[0].injected, true);
        assert.equal(rows[0].chars, Array.from(MILESTONE_CLOSURE_REMINDER_TEXT).length);
        assert.equal(String(rows[0].reason).includes('全部里程碑已完成·待用户确认是否收尾'), true);
        let state = api.stateFile();
        assert.equal(state.sessions[S1].closureEpisodeActive, true);
        assert.equal(state.sessions[S1].lastInjectedStep, 2);
        assert.equal(state.sessions[S1].lastInjectedTurn, 2);
        // 同轮下一步：不重复。
        const sameTurn = await api.step(2);
        assert.equal(sameTurn.closureReminders.length, 0);
        assert.equal((await api.audit()).length, 1);
        // 已提交完成申请、等用户确认：仍算未完成。
        await api.append(S1, { kind: 'complete-requested', at: 8000, by: 'model', reason: '申请完成', request: { status: 'pending', reason: '申请完成', summary: '都做完了，请确认' } });
        // 走 22 步到 step 25（步差 23）→ 不发；再下一步 step 26 turn 5：步差 24、轮差 3 → 发。
        for (let i = 0; i < 22; i += 1) {
            const out = await api.step(5);
            assert.equal(out.closureReminders.length, 0, `第 ${i + 1} 步不重复`);
        }
        const second = await api.step(5); // step 26
        assert.equal(second.closureReminders.length, 1, '★ 步差 24 且轮差 3 再提醒');
        assert.equal(second.closureReminders[0], MILESTONE_CLOSURE_REMINDER_TEXT);
        rows = await api.audit();
        assert.equal(rows.length, 2);
        assert.equal(rows[1].injected, true);
        state = api.stateFile();
        assert.equal(state.sessions[S1].lastInjectedStep, 26);
        assert.equal(state.sessions[S1].lastInjectedTurn, 5);

        // 真正标记完成（complete）→ 立即停止，并清收尾事件状态。
        await api.append(S1, { kind: 'complete', state: 'complete', at: 9000, reason: '用户确认完成', by: 'user' });
        const done = await api.step(8);
        assert.equal(done.closureReminders.length, 0, '真正完成即停');
        state = api.stateFile();
        assert.equal(state.sessions[S1].closureEpisodeActive, false);
        for (let i = 0; i < 24; i += 1) {
            const out = await api.step(12);
            assert.equal(out.closureReminders.length, 0, '完成后永不提醒');
        }
        assert.equal((await api.audit()).length, 2, '完成后不再新增审计');
        assert.equal(await api.acceptCount(), 3, '只有测试自己写的三条 accept');
    } finally {
        api.cleanup();
    }
});

test('T7-C2 收尾确认的轮次约束：步数满 24 但轮次差 2 不发；轮次差 3 才发', async () => {
    const api = boot();
    try {
        await api.declare();
        await acceptAll(api);
        const first = await api.step(3, { turn: 3 });
        assert.equal(first.closureReminders.length, 1);
        let state = api.stateFile();
        assert.equal(state.sessions[S1].lastInjectedStep, 1);
        assert.equal(state.sessions[S1].lastInjectedTurn, 3);
        // 同轮走 23 步到 step 24（步差 23、轮次不足）→ 不发。
        for (let stepNo = 2; stepNo <= 24; stepNo += 1) {
            const out = await api.step(6);
            assert.equal(out.closureReminders.length, 0);
        }
        // step 25：步差 24、轮次差 3（6-3）→ 发。
        const second = await api.step(6);
        assert.equal(second.closureReminders.length, 1);
        // 之后步差 24 但轮次差只有 1：只走步不换轮，24 步后不发。
        for (let i = 1; i <= 24; i += 1) {
            const out = await api.step(7);
            assert.equal(out.closureReminders.length, 0, `同轮第 ${i} 步不重复`);
        }
        // 再换轮到 turn 9（较 lastInjectedTurn=6 差 3）→ 发。
        const third = await api.step(9);
        assert.equal(third.closureReminders.length, 1, '轮次差 3 才再发');
        state = api.stateFile();
        assert.equal(state.sessions[S1].lastInjectedTurn, 9);
        assert.equal((await api.audit()).length, 3);
    } finally {
        api.cleanup();
    }
});

test('T7-C3 开关关闭时的收尾确认：写 injected:false/chars:0 并记尝试；事件不重试；不更新 lastInjected；重开不补发，满 24 步且 3 轮再发', async () => {
    const api = boot();
    try {
        await api.declare();
        await acceptAll(api);
        api.writeToggles({ [MILESTONE_REMINDER_CLASS]: false });
        const suppressed = await api.step(1, { turn: 1 });
        assert.equal(suppressed.texts.filter((one) => one.startsWith('【')).length, 0, '开关关闭不注入收尾确认');
        let rows = await api.audit();
        assert.equal(rows.length, 1);
        assert.equal(rows[0].injected, false);
        assert.equal(rows[0].chars, 0);
        assert.equal(String(rows[0].reason).includes('全部里程碑已完成·待用户确认是否收尾'), true);
        assert.equal(String(rows[0].reason).includes('该类注入被设置页开关关掉'), true);
        let state = api.stateFile();
        assert.equal(state.sessions[S1].closureEpisodeActive, true, '事件被抑制一次，不重试');
        assert.equal(state.sessions[S1].lastClosureAttemptStep, 1);
        assert.equal(state.sessions[S1].lastClosureAttemptTurn, 1);
        assert.equal(state.sessions[S1].lastInjectedStep, 0, '关闭不更新 lastInjectedStep');
        assert.equal(state.sessions[S1].lastInjectedTurn, 0);
        // 下一步仍关闭：不刷审计。
        assert.equal((await api.step(2)).texts.filter((one) => one.startsWith('【')).length, 0);
        assert.equal((await api.audit()).length, 1);
        // 重开：不补发。
        api.writeToggles({ [MILESTONE_REMINDER_CLASS]: true });
        assert.equal((await api.step(3)).closureReminders.length, 0, '重开不补发');
        assert.equal((await api.audit()).length, 1);
        // 从尝试（step1 turn1）起满 24 步且 3 轮：先走到 step 24（步差 23）→ 不发。
        for (let stepNo = 4; stepNo <= 24; stepNo += 1) {
            const out = await api.step(4);
            assert.equal(out.closureReminders.length, 0, `step ${stepNo} 未到下一窗口`);
        }
        const due = await api.step(4); // step 25：步差 24、轮差 3
        assert.equal(due.closureReminders.length, 1, '满 24 步且 3 轮后重新提醒');
        assert.equal(due.closureReminders[0], MILESTONE_CLOSURE_REMINDER_TEXT);
        rows = await api.audit();
        assert.equal(rows.length, 2);
        assert.equal(rows[1].injected, true);
        state = api.stateFile();
        assert.equal(state.sessions[S1].lastInjectedStep, 25);
        assert.equal(state.sessions[S1].lastInjectedTurn, 4);
    } finally {
        api.cleanup();
    }
});

test('T7-C4 中途新增未完成里程碑：收尾确认暂停并回到陈旧兜底；再次全部勾完按首次事件立即重新触发', async () => {
    const api = boot();
    try {
        await api.declare();
        await acceptAll(api);
        const first = await api.step(1, { turn: 1 });
        assert.equal(first.closureReminders.length, 1);
        let state = api.stateFile();
        assert.equal(state.sessions[S1].closureEpisodeActive, true);
        // 新增一个未完成里程碑 m4（amend）。
        await api.service.ledger.append({
            goalId: S1, revision: 2, at: 5000, kind: 'amend', from: CONTRACT, to: NEXT_CONTRACT, reason: '新增里程碑', by: 'model',
        });
        const afterAdd = await api.step(2, { turn: 2 });
        assert.equal(afterAdd.closureReminders.length, 0, '又有未勾项 → 收尾确认暂停');
        assert.equal(afterAdd.staleReminders.length, 0, '陈旧兜底重新计时');
        state = api.stateFile();
        assert.equal(state.sessions[S1].closureEpisodeActive, false);
        assert.equal(state.sessions[S1].lastClosureAttemptStep, 0);
        assert.equal(state.sessions[S1].lastPendingChangeStep, state.sessions[S1].stepSeq);
        assert.equal(state.sessions[S1].lastPendingChangeTurn, 2);
        // 从新增变化起满 24 步且 3 轮 → 回到陈旧兜底，列出 m4。
        for (let i = 0; i < 23; i += 1) {
            const out = await api.step(5);
            assert.equal(out.staleReminders.length, 0, `新增后第 ${i + 1} 步不到 24 步`);
            assert.equal(out.closureReminders.length, 0);
        }
        const stale = await api.step(5);
        assert.equal(stale.staleReminders.length, 1, '新增后满 24 步且 3 轮 → 陈旧兜底');
        assert.equal(stale.staleReminders[0].includes('· m4 补充一项'), true);
        assert.equal(stale.closureReminders.length, 0);
        // 模型把 m4 勾掉 → 再次全部勾完 → 下一个模型步立即重新触发收尾确认（不看上次注入是否满 24 步/3 轮）。
        await api.append(S1, ACCEPT_M4, NEXT_CONTRACT);
        const again = await api.step(8, { turn: 8 });
        assert.equal(again.closureReminders.length, 1, '★ 再次全部勾完按首次事件重新触发');
        assert.equal(again.closureReminders[0], MILESTONE_CLOSURE_REMINDER_TEXT);
        state = api.stateFile();
        assert.equal(state.sessions[S1].closureEpisodeActive, true);
        const rows = await api.audit();
        assert.equal(rows.length, 3, '收尾1 + 陈旧兜底1 + 再次收尾1');
        assert.equal(String(rows[1].reason).startsWith('陈旧兜底：'), true);
        assert.equal(String(rows[2].reason).includes('全部里程碑已完成·待用户确认是否收尾'), true);
    } finally {
        api.cleanup();
    }
});

// ── 一次性未过提醒（保留） ───────────────────────────────────────────────────

const rejectEntry = (at = 5000) => ({
    kind: 'reject', at, from: CONTRACT, to: CONTRACT, reason: '验收员说证据不够：证据不充分', by: 'model',
    accept: { index: 0, checked: false, text: '里程碑更新提醒接入统一注入出口', acceptance: 'a1', acceptanceText: '里程碑更新提醒', milestone: 'a1', milestoneText: '里程碑更新提醒', evidence: 'node --test（exit 1）', exitCode: 1 },
});

test('T7-F1 未过提醒逐字/一次性不变：新 reject 后下一模型步注入一次；不按冷却卡、不更新 lastInjected*、无新事件不重复', async () => {
    const api = boot();
    try {
        await api.declare();
        const first = await api.step(1, { turn: 1 });
        assert.equal(first.texts.filter((one) => one.startsWith('【')).length, 0, '首步无进度行 / 就绪提醒');
        assert.equal((await api.audit()).length, 0);
        let state = api.stateFile();
        assert.equal(state.sessions[S1].acceptanceFailedWatermark, 0);
        assert.equal(state.sessions[S1].pendingFailedReminder, false);
        await api.append(S1, rejectEntry());
        const rejected = await api.step(2, { turn: 2 });
        assert.equal(rejected.failedReminders.length, 1);
        assert.equal(rejected.failedReminders[0], MILESTONE_FAILED_REMINDER_TEXT);
        assert.equal(rejected.failedReminders[0].startsWith('【里程碑未过提醒】'), true);
        assert.equal(rejected.closureReminders.length, 0);
        assert.equal(rejected.staleReminders.length, 0);
        const rows = await api.audit();
        assert.equal(rows.length, 1);
        assert.equal(String(rows[0].reason).startsWith('验收未过提醒：'), true);
        assert.equal(rows[0].injected, true);
        assert.equal(rows[0].chars, Array.from(MILESTONE_FAILED_REMINDER_TEXT).length);
        state = api.stateFile();
        assert.equal(state.sessions[S1].pendingFailedReminder, false);
        assert.equal(state.sessions[S1].acceptanceFailedWatermark, 1);
        assert.equal(state.sessions[S1].lastInjectedStep, 0, '未过提醒不更新更新提醒冷却');
        assert.equal(state.sessions[S1].lastInjectedTurn, 0);
        const quietStep = await api.step(2);
        assert.equal(quietStep.failedReminders.length, 0);
        assert.equal((await api.audit()).length, 1);
    } finally {
        api.cleanup();
    }
});

test('T7-F2 旧账本首见不翻旧账补未过提醒；未过提醒与里程碑提醒共用开关，关闭写 injected:false 并清待提醒', async () => {
    const api = boot();
    try {
        await api.declare();
        await api.append(S1, rejectEntry());
        const first = await api.step(1, { turn: 1 });
        assert.equal(first.failedReminders.length, 0, '旧账本首见只记水位、不翻旧账');
        assert.equal((await api.audit()).length, 0);
        let state = api.stateFile();
        assert.equal(state.sessions[S1].acceptanceFailedWatermark, 1);
        api.writeToggles({ [MILESTONE_REMINDER_CLASS]: false });
        await api.append(S1, rejectEntry(6000));
        const suppressed = await api.step(2, { turn: 2 });
        assert.equal(suppressed.failedReminders.length, 0);
        let rows = await api.audit();
        assert.equal(rows.length, 1);
        assert.equal(rows[0].injected, false);
        assert.equal(rows[0].chars, 0);
        assert.equal(String(rows[0].reason).startsWith('验收未过提醒：'), true);
        assert.equal(String(rows[0].reason).includes('该类注入被设置页开关关掉'), true);
        state = api.stateFile();
        assert.equal(state.sessions[S1].pendingFailedReminder, false);
        assert.equal(state.sessions[S1].acceptanceFailedWatermark, 2);
        api.writeToggles({ [MILESTONE_REMINDER_CLASS]: true });
        const reopened = await api.step(3, { turn: 3 });
        assert.equal(reopened.failedReminders.length, 0);
        await api.append(S1, rejectEntry(7000));
        const fresh = await api.step(4, { turn: 4 });
        assert.equal(fresh.failedReminders.length, 1);
        rows = await api.audit();
        assert.equal(rows.length, 2);
        assert.equal(rows[1].injected, true);
    } finally {
        api.cleanup();
    }
});

// ── 状态兼容 / 降级 ──────────────────────────────────────────────────────────

test('T7-ST1 旧 v3 状态可读：归一化为 v4，丢弃 readyPending/readyNotified/lastProgress* 与 pendingReminder，不补发旧事件', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ms-reminder-'));
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ms-reminder-ws-'));
    fs.writeFileSync(path.join(dir, MILESTONE_REMINDER_STATE_FILE), JSON.stringify({
        version: 3,
        sessions: {
            [S1]: {
                stepSeq: 122, lastInjectedStep: 100, lastInjectedTurn: 10, lastInjectedAt: 900,
                pendingReminder: { at: 7, step: 44, turn: 9 },
                pendingFailedReminder: false, acceptanceFailedWatermark: 0,
                lastProgressFingerprint: 'fp1:old', lastProgressTurn: 120, lastProgressAt: 899,
                lastPendingSignature: 'ps1:3:old', lastPendingChangeStep: 100,
                lastStaleAttemptStep: 100,
                readyPending: [{ key: 'm2', taskIds: 't1', sinceStep: 90 }],
                readyNotified: [{ key: 'm3', taskIds: 't2', at: 95 }],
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
        assert.equal(out.progressLines.length, 0);
        assert.equal(out.staleReminders.length, 0, '旧 lastInjected=100 / 旧签名不导致立即兜底或补发');
        assert.equal(out.closureReminders.length, 0);
        assert.equal((await api.audit()).length, 0);
        const state = api.stateFile();
        assert.equal(state.version, 4);
        const sess = state.sessions[S1];
        assert.equal(sess.stepSeq, 123, 'stepSeq 续算');
        assert.equal(sess.lastInjectedStep, 100, '旧冷却字段保留，不因升级重置');
        assert.equal(sess.lastInjectedTurn, 10);
        assert.equal(sess.lastInjectedAt, 900);
        assert.equal(sess.acceptanceFailedWatermark, 0);
        for (const field of ['pendingReminder', 'readyPending', 'readyNotified', 'lastProgressFingerprint', 'lastProgressTurn', 'lastProgressAt']) {
            assert.equal(Object.hasOwn(sess, field), false, `旧字段 ${field} 被丢弃`);
        }
        assert.equal(sess.lastPendingChangeStep, 123, '旧签名在新版本首次观测时重置计时');
        assert.equal(sess.lastPendingChangeTurn, 20);
        assert.equal(sess.closureEpisodeActive, false);
        assert.equal(sess.lastStaleAttemptTurn, 0);
    } finally {
        api.cleanup();
    }
});

test('T7-ST2 旧 v1 / 损坏状态降级不抛：v1 可读默认新字段；坏 JSON 按空状态继续并写回 v4', async () => {
    let api = boot({ state: { version: 1, sessions: { [S1]: { stepSeq: 7, lastInjectedStep: 0, lastInjectedTurn: 0, lastInjectedAt: 0 } } } });
    try {
        await api.declare();
        const out = await api.step(1, { turn: 1 });
        assert.equal(out.texts.filter((one) => one.startsWith('【')).length, 0);
        const state = api.stateFile();
        assert.equal(state.version, 4);
        assert.equal(state.sessions[S1].stepSeq, 8);
        assert.equal(state.sessions[S1].pendingFailedReminder, false);
        assert.equal(state.sessions[S1].acceptanceFailedWatermark, 0);
        assert.equal(state.sessions[S1].lastPendingChangeStep, 8);
        assert.equal(state.sessions[S1].lastPendingChangeTurn, 1);
        assert.equal(state.sessions[S1].closureEpisodeActive, false);
    } finally {
        api.cleanup();
    }
    api = boot({ rawState: '{"version":4,"sessions":{' });
    try {
        await api.declare();
        const out = await api.step(1, { turn: 1 });
        assert.equal(out.texts.filter((one) => one.startsWith('【')).length, 0, '损坏状态按空继续，不抛');
        const state = api.stateFile();
        assert.equal(state.version, 4);
        assert.equal(state.sessions[S1].stepSeq, 1);
    } finally {
        api.cleanup();
    }
});

test('T7-ST3 多会话隔离：收尾确认与陈旧兜底各自按会话状态计时，互不串状态', async () => {
    const api = boot();
    try {
        await api.declare(S1);
        await api.declare(S2);
        await api.append(S1, ACCEPT_A1);
        await api.append(S1, ACCEPT_M2);
        await api.append(S1, ACCEPT_M3);
        // S1 全部勾完，S2 仍有未勾项。
        const stepS1 = await api.step(1, { sid: S1, turn: 1 });
        const stepS2 = await api.step(1, { sid: S2, turn: 1 });
        assert.equal(stepS1.closureReminders.length, 1, 'S1 收尾确认');
        assert.equal(stepS2.closureReminders.length, 0, 'S2 仍有未勾项不提醒收尾');
        assert.equal(stepS2.staleReminders.length, 0);
        const state = api.stateFile();
        assert.equal(state.sessions[S1].closureEpisodeActive, true);
        assert.equal(state.sessions[S2].closureEpisodeActive, false);
        assert.equal(state.sessions[S2].lastPendingChangeStep, 1);
        assert.equal(state.sessions[S2].lastPendingSignature !== '', true);
        const rows = await api.audit();
        assert.equal(rows.filter((row) => row.sessionId === S1).length, 1);
        assert.equal(rows.filter((row) => row.sessionId === S2).length, 0);
    } finally {
        api.cleanup();
    }
});
