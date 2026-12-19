/**
 * t21 补记 pre-step 路径耗时实测（回应 reviewer low L2：补记 pre-step 新增最多 3s 延迟）。
 *
 * 用法：node probe-latency.mjs <插件根目录>
 * ★ 走插件真实的 apply() → agent/pre-step 接线（含 t17 的 readRunningSubagentsForSentinel）。
 * ★ 每种情形重复 N 次，报 min / median / max（毫秒）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.argv[2];
const imp = (rel) => import(pathToFileURL(path.join(root, rel)).href);
const { apply } = await imp('src/index.js');
const idleGuard = await imp('src/idle-guard.js');

const RHYTHM = 'r3-hint2-stop5';
idleGuard.setIdleEnabled(true);
idleGuard.setIdleRhythmProfile(RHYTHM);

const humanMessage = (text) => ({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] });
const sessionOf = (id) => ({ agent: { id, session: { id } } });

function mountHost({ entries = [], statuses = {}, rootId = 'root-1', throws = false, noService = false, delayMs = 0 } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't21-lat-'));
    const handlers = new Map();
    const calls = { rootOf: 0, listDescendants: 0, agentsGet: 0 };
    const services = {};
    if (!noService) {
        services.subagents = {
            rootOf: () => { calls.rootOf += 1; return { id: rootId }; },
            listDescendants: async () => {
                calls.listDescendants += 1;
                if (delayMs > 0) {
                    await new Promise((resolve) => { setTimeout(resolve, delayMs); });
                }
                if (throws) throw new Error('listDescendants 挂了');
                return entries;
            },
        };
        services.agents = { get: (id) => { calls.agentsGet += 1; return statuses[id] ? { id, status: statuses[id] } : null; } };
    }
    const ctx = {
        logger: { debug() {}, info() {}, warn() {}, error() {} },
        provide: () => {},
        inject: (_deps, cb) => cb({ tools: { register: () => () => {}, guard: () => () => {} }, effect: () => {} }),
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
        reflect: { get: (name) => services[name] ?? null },
        get: (name) => services[name] ?? null,
    };
    apply(ctx, { stateDir: dir });
    return { handlers, calls, dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

async function preStep(host, sessionId, turn, quote) {
    return host.handlers.get('agent/pre-step')({ ...sessionOf(sessionId), turn, messages: [], step: 1 }, async () => ({ messages: [humanMessage(quote)] }));
}

/** 开一个被打断的上一轮（不发 turn-stopping）⇒ 下一条用户消息会走补记。 */
async function openInterrupted(host, sessionId) {
    await preStep(host, sessionId, 1, '先做这个任务');
    const onResult = host.handlers.get('tools/result');
    const execution = { name: 'ops_read', args: { path: 'a.txt' }, agent: { id: sessionId, session: { id: sessionId } } };
    for (let i = 0; i < 4; i += 1) onResult(execution, { content: '文件内容：42 行', isError: false });
}

const stats = (arr) => {
    const s = [...arr].sort((a, b) => a - b);
    return {
        n: s.length,
        min: s[0],
        median: s[Math.floor(s.length / 2)],
        max: s[s.length - 1],
        all: s,
    };
};

const report = { root, cases: [] };
const REC = 5;

/** L1：普通 pre-step（没有 pending ⇒ 不读子代理）—— 懒读取的对照。 */
{
    const host = mountHost({ entries: [{ id: 'sub-1', kind: 'child' }], statuses: { 'sub-1': 'running' } });
    try {
        const times = [];
        for (let i = 0; i < REC; i += 1) {
            const t0 = Date.now();
            await preStep(host, 'root-1', i + 1, `第 ${i + 1} 条消息`);
            times.push(Date.now() - t0);
        }
        report.cases.push({ name: 'L1-普通pre-step(无pending,不读子代理)', ms: stats(times), listDescendantsCalls: host.calls.listDescendants });
    } finally { host.cleanup(); }
}

/** L2：补记 pre-step，宿主子代理服务正常快返。 */
{
    const times = [];
    for (let i = 0; i < REC; i += 1) {
        const host = mountHost({ entries: [{ id: 'sub-1', kind: 'child' }], statuses: { 'sub-1': 'running' } });
        try {
            await openInterrupted(host, 'root-1');
            const t0 = Date.now();
            await preStep(host, 'root-1', 2, '算了先做别的');
            times.push(Date.now() - t0);
        } finally { host.cleanup(); }
    }
    report.cases.push({ name: 'L2-补记pre-step(宿主服务正常快返)', ms: stats(times) });
}

/** L3：补记 pre-step，宿主子代理服务挂起 5s ⇒ 应在 ~3s 超时上限放行（fail-open）。 */
{
    const times = [];
    const audits = [];
    for (let i = 0; i < 2; i += 1) {
        const host = mountHost({ entries: [{ id: 'sub-1', kind: 'child' }], statuses: { 'sub-1': 'running' }, delayMs: 5000 });
        try {
            await openInterrupted(host, 'root-1');
            const t0 = Date.now();
            await preStep(host, 'root-1', 2, '算了先做别的');
            times.push(Date.now() - t0);
            const { flushBoundedAppends } = await imp('src/state-route.js');
            await flushBoundedAppends(); await flushBoundedAppends();
            const file = path.join(host.dir, 'sentinel', 'audit.jsonl');
            if (fs.existsSync(file)) {
                const rows = fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l));
                const idle = rows.filter((l) => l.kind === 'idle').at(-1);
                if (idle) audits.push({ verdict: idle.verdict, layer: idle.layer, action: idle.action, interrupted: idle.interrupted });
            }
        } finally { host.cleanup(); }
    }
    report.cases.push({ name: 'L3-补记pre-step(宿主服务挂起5s⇒3s超时上限)', ms: stats(times), auditAfterTimeout: audits });
}

/** L4：补记 pre-step，宿主没有 subagents 服务（服务缺失）。 */
{
    const times = [];
    for (let i = 0; i < REC; i += 1) {
        const host = mountHost({ noService: true });
        try {
            await openInterrupted(host, 'root-1');
            const t0 = Date.now();
            await preStep(host, 'root-1', 2, '算了先做别的');
            times.push(Date.now() - t0);
        } finally { host.cleanup(); }
    }
    report.cases.push({ name: 'L4-补记pre-step(宿主无subagents服务)', ms: stats(times) });
}

/** L5：补记 pre-step，宿主服务抛错。 */
{
    const times = [];
    for (let i = 0; i < REC; i += 1) {
        const host = mountHost({ entries: [{ id: 'sub-1', kind: 'child' }], statuses: { 'sub-1': 'running' }, throws: true });
        try {
            await openInterrupted(host, 'root-1');
            const t0 = Date.now();
            await preStep(host, 'root-1', 2, '算了先做别的');
            times.push(Date.now() - t0);
        } finally { host.cleanup(); }
    }
    report.cases.push({ name: 'L5-补记pre-step(宿主服务抛错)', ms: stats(times) });
}

/** L6：正常收尾（agent/turn-stopping）路径耗时（对照：一直就有读取）。 */
{
    const times = [];
    for (let i = 0; i < REC; i += 1) {
        const host = mountHost({ entries: [{ id: 'sub-1', kind: 'child' }], statuses: { 'sub-1': 'running' } });
        try {
            await openInterrupted(host, 'root-1');
            const t0 = Date.now();
            await host.handlers.get('agent/turn-stopping')({ ...sessionOf('root-1'), turn: { id: 'turn-1' } });
            times.push(Date.now() - t0);
        } finally { host.cleanup(); }
    }
    report.cases.push({ name: 'L6-正常收尾turn-stopping(对照)', ms: stats(times) });
}

console.log(JSON.stringify(report, null, 2));
