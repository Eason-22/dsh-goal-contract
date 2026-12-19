/**
 * t21 验证探针（② 档：真实插件入口回放）。
 *
 * 用法：node probe-idle-backfill.mjs <插件根目录>
 *   <插件根目录> = 被验证的那一版（fixed = worktree 0.5.5 / baseline = 主检出 0.5.4）
 *
 * ★ 走的是插件**自己的 apply()**：
 *   · agent/pre-step（宿主形状：decision 回调回一条真人消息）
 *   · tools/result（宿主形状的工具结果）
 *   · agent/turn-stopping（正常收尾）
 *   · 宿主形状的 subagents / agents 两个服务（rootOf / listDescendants / agents.get）
 * ★ 读数取自**插件自己写的审计文件** <stateDir>/sentinel/audit.jsonl（不是只看函数返回值）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.argv[2];
const imp = (rel) => import(pathToFileURL(path.join(root, rel)).href);

const { apply } = await imp('src/index.js');
const idleGuard = await imp('src/idle-guard.js');

const report = { root, cases: [] };
const rec = (name, data) => report.cases.push({ name, ...data });

const RHYTHM = 'r3-hint2-stop5';
const beforeEnabled = idleGuard.getIdleEnabled();
const beforeRhythm = idleGuard.getIdleRhythmProfile();
idleGuard.setIdleEnabled(true);
idleGuard.setIdleRhythmProfile(RHYTHM);

const humanMessage = (text) => ({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] });
const sessionOf = (id) => ({ agent: { id, session: { id } } });
const textsOf = (d) => (d?.messages ?? []).map((m) => String(m?.content?.[0]?.text ?? ''));
const idleHintsOf = (t) => t.filter((x) => x.startsWith('【空转提醒】'));
const unhandledOf = (t) => t.filter((x) => x.startsWith('【未处理的消息】'));

function mountHost({ entries = [], statuses = {}, rootId = 'root-1', throws = false, noService = false } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't21-probe-'));
    const handlers = new Map();
    const calls = { rootOf: 0, listDescendants: 0, agentsGet: 0 };
    const services = {};
    if (!noService) {
        services.subagents = {
            rootOf: () => { calls.rootOf += 1; return { id: rootId }; },
            listDescendants: async () => {
                calls.listDescendants += 1;
                if (throws) throw new Error('listDescendants 挂了');
                return entries;
            },
        };
        services.agents = {
            get: (id) => { calls.agentsGet += 1; return statuses[id] ? { id, status: statuses[id] } : null; },
        };
    }
    const ctx = {
        logger: { debug() {}, info() {}, warn() {}, error() {} },
        provide: () => {},
        inject: (_deps, cb) => cb({
            tools: { register: () => () => {}, guard: () => () => {} },
            effect: () => {},
        }),
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
        reflect: { get: (name) => services[name] ?? null },
        get: (name) => services[name] ?? null,
    };
    apply(ctx, { stateDir: dir });
    return { ctx, handlers, calls, dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

async function readAudit(dir) {
    const { flushBoundedAppends } = await imp('src/state-route.js');
    await flushBoundedAppends();
    await flushBoundedAppends();
    const file = path.join(dir, 'sentinel', 'audit.jsonl');
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l));
}
const lastIdle = (a) => a.filter((l) => l.kind === 'idle').at(-1);
const lastMessage = (a) => a.filter((l) => l.kind === 'message').at(-1);

async function preStep(host, sessionId, turn, quote) {
    const pre = host.handlers.get('agent/pre-step');
    return pre({ ...sessionOf(sessionId), turn, messages: [], step: 1 }, async () => ({ messages: [humanMessage(quote)] }));
}

/** 开一个「上一轮被打断」的回合：用户发话 → 4 次同样的工具调用 → 不发 turn-stopping。 */
async function openInterruptedTurn(host, sessionId, { calls = 4 } = {}) {
    await preStep(host, sessionId, 1, '先做这个任务');
    const onResult = host.handlers.get('tools/result');
    const execution = { name: 'ops_read', args: { path: 'a.txt' }, agent: { id: sessionId, session: { id: sessionId } } };
    for (let i = 0; i < calls; i += 1) onResult(execution, { content: '文件内容：42 行', isError: false });
}

// ── a. 核心：补记 + running>0 ⇒ 第1层等待、不注入空转提醒 ───────────────────
{
    const host = mountHost({ entries: [{ id: 'sub-1', kind: 'child' }], statuses: { 'sub-1': 'running' } });
    try {
        const sid = 'root-1';
        await openInterruptedTurn(host, sid);
        const decision = await preStep(host, sid, 2, '算了先做别的');
        const texts = textsOf(decision);
        const idle = lastIdle(await readAudit(host.dir));
        rec('a-补记+running>0', {
            injectedIdleHints: idleHintsOf(texts).length,
            injectedUnhandled: unhandledOf(texts).length,
            audit: idle && { interrupted: idle.interrupted, verdict: idle.verdict, layer: idle.layer, action: idle.action, evidence: idle.evidence, reason: idle.reason },
            serviceCalls: host.calls,
        });
    } finally { host.cleanup(); }
}

// ── b. 对照：补记 + running=0 ⇒ 仍照常命中空转提示 ───────────────────────────
{
    const host = mountHost({ entries: [{ id: 'sub-1', kind: 'child' }], statuses: { 'sub-1': 'inactive' } });
    try {
        const sid = 'root-1';
        await openInterruptedTurn(host, sid);
        const decision = await preStep(host, sid, 2, '算了先做别的');
        const texts = textsOf(decision);
        const idle = lastIdle(await readAudit(host.dir));
        rec('b-补记+running=0', {
            injectedIdleHints: idleHintsOf(texts).length,
            audit: idle && { interrupted: idle.interrupted, verdict: idle.verdict, layer: idle.layer, action: idle.action, evidence: idle.evidence },
            serviceCalls: host.calls,
        });
    } finally { host.cleanup(); }
}

// ── c. 对照：补记时读取抛错 ⇒ fail-open 不冒充等待 ──────────────────────────
{
    const host = mountHost({ entries: [{ id: 'sub-1', kind: 'child' }], statuses: { 'sub-1': 'running' }, throws: true });
    try {
        const sid = 'root-1';
        await openInterruptedTurn(host, sid);
        const decision = await preStep(host, sid, 2, '算了先做别的');
        const texts = textsOf(decision);
        const idle = lastIdle(await readAudit(host.dir));
        rec('c-补记+读取抛错', {
            injectedIdleHints: idleHintsOf(texts).length,
            audit: idle && { interrupted: idle.interrupted, verdict: idle.verdict, layer: idle.layer, action: idle.action },
            serviceCalls: host.calls,
        });
    } finally { host.cleanup(); }
}

// ── d. 正常收尾 + running>0 ⇒ 仍等待 ───────────────────────────────────────
{
    const host = mountHost({ entries: [{ id: 'sub-1', kind: 'child' }], statuses: { 'sub-1': 'running' } });
    try {
        const sid = 'root-1';
        await openInterruptedTurn(host, sid);
        await host.handlers.get('agent/turn-stopping')({ ...sessionOf(sid), turn: { id: 'turn-1' } });
        const idle = lastIdle(await readAudit(host.dir));
        rec('d-正常收尾+running>0', {
            audit: idle && { interrupted: idle.interrupted ?? false, verdict: idle.verdict, layer: idle.layer, action: idle.action, evidence: idle.evidence },
            serviceCalls: host.calls,
        });
    } finally { host.cleanup(); }
}

// ── e. 非树根成员 ⇒ 不采用该来源（补记照常判空转）─────────────────────────
{
    const host = mountHost({ rootId: 'root-1', entries: [{ id: 'member-1', kind: 'child' }, { id: 'sibling-1', kind: 'child' }], statuses: { 'member-1': 'running', 'sibling-1': 'running' } });
    try {
        const sid = 'member-1';
        await openInterruptedTurn(host, sid);
        const decision = await preStep(host, sid, 2, '算了先做别的');
        const texts = textsOf(decision);
        const idle = lastIdle(await readAudit(host.dir));
        rec('e-非树根成员', {
            injectedIdleHints: idleHintsOf(texts).length,
            audit: idle && { interrupted: idle.interrupted, verdict: idle.verdict, layer: idle.layer, action: idle.action },
            serviceCalls: host.calls,
        });
    } finally { host.cleanup(); }
}

// ── f. 补记回合的合法「未处理的消息」提醒不被等待态吞掉 ────────────────────
{
    const host = mountHost({ entries: [{ id: 'sub-1', kind: 'child' }], statuses: { 'sub-1': 'running' } });
    try {
        const sid = 'root-1';
        await preStep(host, sid, 1, '帮我把周报发给张三');   // 上一轮只发话没干活
        const decision = await preStep(host, sid, 2, '算了，先做别的');
        const texts = textsOf(decision);
        const audit = await readAudit(host.dir);
        const message = lastMessage(audit);
        const idle = lastIdle(audit);
        rec('f-合法消息提醒不被吞', {
            injectedIdleHints: idleHintsOf(texts).length,
            injectedUnhandled: unhandledOf(texts).length,
            unhandledText: unhandledOf(texts)[0]?.slice(0, 120) ?? '',
            messageAudit: message && { verdict: message.verdict, action: message.action, interrupted: message.interrupted },
            idleAudit: idle && { verdict: idle.verdict, layer: idle.layer, action: idle.action },
        });
    } finally { host.cleanup(); }
}

idleGuard.setIdleEnabled(beforeEnabled);
idleGuard.setIdleRhythmProfile(beforeRhythm.id);
console.log(JSON.stringify(report, null, 2));
