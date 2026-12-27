/**
 * t6：任务联动 taskReadinessOf 回调 —— 接线 / 有界等待 / 短 TTL 缓存 / 会话隔离（t12 F1+F2）。
 *
 * 钉住：
 *   · createTaskReadinessCache：TTL 内不重复 compute（读盘次数读数）、TTL 后必刷新且不回退旧值、
 *     不同会话互不串、并发单飞、超时返回 undefined 不挂住（且不留未处理 rejection）、
 *     失败返回 undefined、null 原样、invalidate/clear、缓存容量上限；
 *   · apply 注入：tools（goal_milestone list）与 state 路由两条路拿到真实团队驱动的 taskReadiness；
 *     同一会话 TTL 内重复 GET 不重复读账本/团队；TTL 过期后重新读取并反映团队变化；ROOT/OTHER 会话隔离；
 *     tool/call/session 事件失效缓存；坏团队/无工作区 fail-open；全程不改 .agent-teams、不写 accept。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    TASK_READINESS_AWAIT_TIMEOUT_MS,
    TASK_READINESS_CACHE_MAX_SESSIONS,
    TASK_READINESS_CACHE_TTL_MS,
    apply,
    createTaskReadinessCache,
} from '../src/index.js';
import { flushBoundedAppends } from '../src/state-route.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/task-readiness-wiring.test.mjs' });

console.log = () => {};
console.warn = () => {};
const quiet = { info() {}, warn() {}, debug() {}, error() {} };
const ROOT = 'session-task-readiness-root';
const OTHER = 'session-task-readiness-other';

const leaf = (id, claim, extra = {}) => ({ id, claim, checks: [], judge: 'model', rubric: [claim], done: false, doneAt: 0, evidence: '', attempts: 0, waived: false, ...extra });
const CONTRACT = {
    objective: '交付任务联动就绪提醒',
    allow: [],
    deny: [],
    milestones: [
        { id: 'm1', title: '里程碑一', trigger: '', acceptance: [leaf('a1', '验收一')] },
        { id: 'm2', title: '里程碑二', trigger: '', acceptance: [] },
        { id: 'm3', title: '里程碑三', trigger: '', acceptance: [] },
    ],
};
const makeTask = (id, coverageOf, extra = {}) => ({ id, subject: `任务 ${id}`, kind: 'implementation', status: 'completed', coverageOf, ...extra });
const makeTeam = (id, captain, tasks, createdAt = 1000) => ({ id, name: `团队 ${id}`, captainSessionId: captain, createdAt, tasks });

const writeTeam = (ws, teamId, team) => {
    const dir = path.join(ws, '.agent-teams', teamId);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'team.json'), JSON.stringify(team), 'utf8');
};

const boot = ({ wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-tr-wiring-ws-')), stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-tr-wiring-state-')) } = {}) => {
    const handlers = new Map();
    const definitions = [];
    let routeHandler = null;
    const workspaces = { [ROOT]: path.join(wsRoot, 'root'), [OTHER]: path.join(wsRoot, 'other') };
    fs.mkdirSync(workspaces[ROOT], { recursive: true });
    fs.mkdirSync(workspaces[OTHER], { recursive: true });
    const agents = {
        get: (id) => (workspaces[id] ? { id, session: { id, header: { cwd: workspaces[id] } } } : undefined),
    };
    const ctx = {
        logger: quiet,
        provide: () => {},
        get: (name) => (name === 'agents' ? agents : null),
        reflect: { get: () => undefined },
        inject: (_deps, cb) => cb({
            tools: {
                register: (definition) => {
                    definitions.push(definition);
                    return () => {};
                },
                guard: () => () => {},
            },
            webServer: {
                register: (arg) => {
                    if (arg && typeof arg === 'object' && typeof arg.handler === 'function') routeHandler = arg.handler;
                    else if (typeof arg === 'function') routeHandler = arg;
                    return () => {};
                },
            },
            effect: () => {},
        }),
        on: (event, handler) => {
            const list = handlers.get(event) ?? [];
            list.push(handler);
            handlers.set(event, list);
            return () => {};
        },
    };
    const service = apply(ctx, { stateDir });
    const tool = (name) => definitions.find((one) => one.name === name);
    const getTool = async (name, args, sid = ROOT) => {
        const def = tool(name);
        assert.ok(def, `tool ${name} 应已注册`);
        return def.execute(args, { agent: { session: { id: sid } } });
    };
    const getState = async (sid = ROOT) => {
        assert.ok(typeof routeHandler === 'function', 'state route handler 应已注册');
        let body = '';
        const res = { statusCode: 0, end(payload) { body = payload; return this; } };
        await routeHandler({ method: 'GET', url: `/api/dsh-goal-contract/state?sessionId=${encodeURIComponent(sid)}`, headers: {} }, res);
        return { statusCode: res.statusCode, body, parsed: (() => { try { return JSON.parse(body); } catch { return null; } })() };
    };
    const declare = async (sid = ROOT) => service.ledger.append({ goalId: sid, revision: 1, at: 1000, kind: 'declare', from: null, to: CONTRACT, reason: '首次声明', by: 'model' });
    const emit = (session, event) => {
        for (const handler of (handlers.get('session/event') ?? [])) handler(session, event);
    };
    const cleanup = () => {
        fs.rmSync(wsRoot, { recursive: true, force: true });
        fs.rmSync(stateDir, { recursive: true, force: true });
    };
    return { wsRoot, workspaces, stateDir, handlers, definitions, service, getTool, getState, declare, emit, cleanup };
};

// ── createTaskReadinessCache 纯单元 ──────────────────────────────────────────

test('T6-C1 常量与 TTL 缓存：TTL 内不重复 compute、TTL 后刷新、会话隔离、invalidate', async () => {
    assert.equal(TASK_READINESS_CACHE_TTL_MS, 2000);
    assert.equal(TASK_READINESS_AWAIT_TIMEOUT_MS, 800);
    assert.equal(TASK_READINESS_CACHE_MAX_SESSIONS, 100);
    let clock = 10_000;
    const calls = [];
    const logs = [];
    const cache = createTaskReadinessCache({
        now: () => clock,
        logger: { warn: (m) => logs.push(String(m)) },
        compute: async (id) => {
            calls.push(id);
            return { status: 'ready', teamId: `team-${id}`, marker: `${id}-${calls.length}` };
        },
    });
    const a1 = await cache.read('A');
    const a2 = await cache.read('A');
    assert.equal(a1.marker, 'A-1');
    assert.equal(a2, a1, 'TTL 内同一会话复用同一份结果');
    assert.equal(calls.length, 1, 'TTL 内不重复 compute（读盘次数 1）');
    assert.deepEqual(cache.stats(), { computeCalls: 1, cacheSize: 1, inflight: 0 });
    // 会话隔离
    const b1 = await cache.read('B');
    assert.equal(b1.marker, 'B-2');
    assert.deepEqual(calls, ['A', 'B']);
    assert.equal((await cache.read(' B ')).marker, 'B-2', 'id 去首尾空白且不串会话');
    // TTL 边界：还差 1ms 仍命中；到点即刷新
    clock += TASK_READINESS_CACHE_TTL_MS - 1;
    assert.equal((await cache.read('A')).marker, 'A-1');
    assert.equal(calls.length, 2);
    clock += 1;
    const a3 = await cache.read('A');
    assert.equal(a3.marker, 'A-3', 'TTL 到期后必须重新 compute，不能回退旧值');
    assert.deepEqual(calls, ['A', 'B', 'A']);
    // 空/非字符串 id 不调用 compute
    assert.equal(await cache.read(''), undefined);
    assert.equal(await cache.read(null), undefined);
    assert.equal(calls.length, 3);
    // invalidate 单会话 / 全部（先把 B 刷新到当前 TTL，避免它自然过期干扰断言）
    const bFresh = await cache.read('B');
    assert.equal(bFresh.marker, 'B-4');
    cache.invalidate('A');
    const a4 = await cache.read('A');
    assert.equal(a4.marker, 'A-5');
    assert.equal((await cache.read('B')).marker, 'B-4', 'invalidate A 不影响 B');
    cache.invalidate();
    assert.equal((await cache.read('B')).marker, 'B-6');
    cache.clear();
    assert.deepEqual(cache.stats(), { computeCalls: 6, cacheSize: 0, inflight: 0 });
    assert.deepEqual(logs, [], '正常路径无 warn');
});

test('T6-C2 并发单飞 + 超时降级：compute 只调一次；超时返回 undefined 并 warn；迟到成功写缓存；无未处理 rejection', async () => {
    let clock = 0;
    const logs = [];
    let calls = 0;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const cache = createTaskReadinessCache({
        now: () => clock,
        timeoutMs: 40,
        ttlMs: 1000,
        logger: { warn: (m) => logs.push(String(m)) },
        compute: async (id) => {
            calls += 1;
            await gate;
            return { status: 'ready', teamId: `late-${id}`, calls };
        },
    });
    // 并发两次：同一个在途 promise（单飞）
    const p1 = cache.read('S');
    const p2 = cache.read('S');
    const t0 = Date.now();
    const [r1, r2] = await Promise.all([p1, p2]);
    const elapsed = Date.now() - t0;
    assert.equal(r1, undefined, '超时 → undefined（调用方省略字段）');
    assert.equal(r2, undefined);
    assert.equal(calls, 1, '并发只调用一次 compute');
    assert.equal(elapsed >= 35 && elapsed < 1000, true, `有界等待（实际 ${elapsed}ms）`);
    assert.equal(logs.some((m) => m.includes('超时') && m.includes('40ms')), true, '超时记 warn');
    assert.equal(cache.stats().inflight, 1, '迟到的在途 promise 仍在（被内部接住）');
    // 迟到成功：不产生未处理 rejection；结果进入缓存供下一次使用
    release();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(cache.stats().inflight, 0);
    assert.equal(cache.stats().cacheSize, 1);
    const after = await cache.read('S');
    assert.equal(after.teamId, 'late-S');
    assert.equal(calls, 1, '迟到结果已缓存，TTL 内不再 compute');
    // 超时后不缓存 undefined；TTL 过期后再次超时 → 不返回旧值
    clock += 1001;
    let release2;
    const gate2 = new Promise((resolve) => { release2 = resolve; });
    const cache2 = createTaskReadinessCache({
        now: () => clock,
        timeoutMs: 20,
        ttlMs: 100,
        logger: { warn: () => {} },
        compute: async () => gate2,
    });
    const first = cache2.read('X');
    const out = await first;
    assert.equal(out, undefined);
    release2({ status: 'ready', marker: 'late' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    // 旧缓存过期 + 刷新失败（reject）→ 返回 undefined，不回退旧值
    let calls3 = 0;
    let fail = false;
    const cache3 = createTaskReadinessCache({
        now: () => clock,
        timeoutMs: 50,
        ttlMs: 100,
        logger: { warn: () => {} },
        compute: async () => {
            calls3 += 1;
            if (fail) throw new Error('ledger read failed');
            return { marker: `v${calls3}` };
        },
    });
    assert.equal((await cache3.read('Y')).marker, 'v1');
    fail = true;
    clock += 101;
    const failed = await cache3.read('Y');
    assert.equal(failed, undefined, 'TTL 过期刷新失败 → undefined（不回退旧值亮错）');
    assert.equal(calls3, 2, '过期后确实重新 compute');
    fail = false;
    const recovered = await cache3.read('Y');
    assert.equal(recovered.marker, 'v3', '下一次恢复后现读最新');
    assert.equal(calls3, 3);
});

test('T6-C2b invalidate 失效在途：旧在途结果不得回写缓存/不得误清新在途；失效后的下一次 read 立刻重新 compute', async () => {
    let clock = 0;
    let calls = 0;
    const releases = [];
    const cache = createTaskReadinessCache({
        now: () => clock,
        ttlMs: 1000,
        timeoutMs: 500,
        logger: { warn: () => {} },
        compute: (id) => new Promise((resolve) => {
            calls += 1;
            const n = calls;
            releases.push(() => resolve({ id, calls: n, status: 'ready' }));
        }),
    });
    const firstRead = cache.read('S');
    assert.equal(calls, 1);
    cache.invalidate('S'); // 旧在途（calls=1）作废
    const secondRead = cache.read('S');
    assert.equal(calls, 2, 'invalidate 后下一次 read 立刻重新 compute（不加入旧在途）');
    // 旧在途先返回：调用方拿到它自己的结果，但不得写缓存、不得清掉新在途
    releases[0]();
    assert.equal((await firstRead).calls, 1);
    assert.equal(cache.stats().cacheSize, 0, '已失效的旧在途结果不得回写缓存');
    assert.equal(cache.stats().inflight, 1, '旧在途的 finally 不得误清新的在途');
    // 新在途返回并缓存
    releases[1]();
    assert.equal((await secondRead).calls, 2);
    assert.equal(cache.stats().cacheSize, 1);
    assert.equal((await cache.read('S')).calls, 2, '新在途结果已缓存，TTL 内复用');
    // 全局 invalidate 同样让在途作废
    clock += 1001;
    const thirdRead = cache.read('S');
    assert.equal(calls, 3);
    cache.invalidate();
    releases[2]();
    assert.equal((await thirdRead).calls, 3);
    assert.equal(cache.stats().cacheSize, 0, '全局 invalidate 后旧在途不回写');
});

test('T6-C3 compute 同步抛错 / reject / undefined / null / 容量上限：全部 fail-open 不抛', async () => {
    const logs = [];
    let mode = 'reject';
    const cache = createTaskReadinessCache({
        ttlMs: 1000,
        timeoutMs: 100,
        maxSessions: 2,
        now: () => 500,
        logger: { warn: (m) => logs.push(String(m)) },
        compute: (id) => {
            if (mode === 'reject') return Promise.reject(new Error('boom'));
            if (mode === 'throw') throw new Error('sync-boom');
            if (mode === 'undefined') return undefined;
            if (mode === 'null') return null;
            return { id };
        },
    });
    assert.equal(await cache.read('A'), undefined);
    assert.equal(logs.some((m) => m.includes('任务联动就绪读取失败')), true);
    mode = 'throw';
    assert.equal(await cache.read('A'), undefined, '同步抛错也按 undefined');
    // 失败不缓存：每次都会重试
    mode = 'undefined';
    assert.equal(await cache.read('A'), undefined);
    assert.equal(cache.stats().cacheSize, 0, 'undefined 不缓存');
    mode = 'null';
    assert.equal(await cache.read('A'), null, 'null 原样返回（路由落 unavailable）');
    assert.equal(cache.stats().cacheSize, 1);
    // 容量上限淘汰最旧
    mode = 'ok';
    await cache.read('B');
    await cache.read('C');
    assert.equal(cache.stats().cacheSize, 2, 'maxSessions=2');
    assert.equal((await cache.read('A')).id, 'A', 'A 已被淘汰 → 重新 compute 成功');
    assert.equal(cache.stats().cacheSize, 2);
    // 缺 compute → undefined
    const none = createTaskReadinessCache({});
    assert.equal(await none.read('A'), undefined);
});

// ── apply 注入集成 ───────────────────────────────────────────────────────────

test('T6-C4 apply 注入：goal_milestone list 与 state GET 两条路都拿到真实团队驱动的 taskReadiness；TTL 内不重读账本，到期刷新；会话隔离', async () => {
    const booted = boot();
    const originalNow = Date.now;
    let fakeNow = 1_700_000_000_000;
    Date.now = () => fakeNow;
    try {
        const { workspaces, service } = booted;
        writeTeam(workspaces[ROOT], 'team-root', makeTeam('team-root', ROOT, [makeTask('t1', ['m2'])]));
        writeTeam(workspaces[OTHER], 'team-other', makeTeam('team-other', OTHER, [makeTask('tx', ['m3'])]));
        await booted.declare(ROOT);
        await booted.declare(OTHER);
        // 统计回调真正读团队文件的次数（每次缓存未命中的 compute 会 readCaptainTeam 读一次 team.json）
        let teamReads = 0;
        const originalReadFileSync = fs.readFileSync;
        fs.readFileSync = function patchedReadFileSync(file, ...args) {
            if (typeof file === 'string' && file.replaceAll('\\', '/').endsWith('/team.json')) teamReads += 1;
            return originalReadFileSync.call(fs, file, ...args);
        };
        try {
            // ① tools：goal_milestone list 走注入的 taskReadinessOf → 真实团队
            const listed = await booted.getTool('goal_milestone', { action: 'list', status: 'all' }, ROOT);
            assert.equal(listed.ok, true);
            assert.equal(listed.taskReadiness.teamId, 'team-root');
            assert.equal(listed.taskReadiness.status, 'ready');
            assert.equal(JSON.stringify(listed.taskReadiness.items.map((one) => [one.targetKey, one.state])), JSON.stringify([['m2', 'ready']]));
            assert.equal(String(listed.taskReadiness.items[0].label), '已达标·待确认');
            assert.equal(teamReads, 1, '首次回调读 1 次 team.json');
            // ② state GET：同一会话 TTL 内用缓存 → 不再读 team.json（读盘次数读数保持 1）
            const got1 = await booted.getState(ROOT);
            assert.equal(got1.statusCode, 200);
            assert.equal(got1.parsed?.taskReadiness?.teamId, 'team-root');
            assert.equal(got1.parsed.taskReadiness.items[0].label, '已达标·待确认');
            assert.equal(teamReads, 1, 'TTL 内首次 GET 命中缓存，不重复读团队');
            const got2 = await booted.getState(ROOT);
            assert.equal(got2.parsed.taskReadiness.items[0].targetKey, 'm2');
            assert.equal(teamReads, 1, '再次 GET 仍命中缓存（读盘次数仍 1）');
            // ③ 会话隔离：OTHER 用另一份团队（自己的工作区），不串 ROOT
            const otherListed = await booted.getTool('goal_milestone', { action: 'list', status: 'all' }, OTHER);
            assert.equal(otherListed.taskReadiness.teamId, 'team-other');
            assert.equal(JSON.stringify(otherListed.taskReadiness.items.map((one) => one.targetKey)), JSON.stringify(['m3']));
            assert.equal(teamReads, 2, 'OTHER 会话单独读自己的团队（+1）');
            const otherGot = await booted.getState(OTHER);
            assert.equal(otherGot.parsed?.taskReadiness?.teamId, 'team-other');
            assert.equal(JSON.stringify(otherGot.parsed.taskReadiness.items.map((one) => one.targetKey)), JSON.stringify(['m3']));
            assert.equal(JSON.stringify(otherGot.parsed.taskReadiness).includes('team-root'), false);
            assert.equal(teamReads, 2, 'OTHER GET 命中自己的缓存');
            // ④ TTL 到期后刷新：团队变化被读到；过期前仍是旧缓存（短 TTL 可解释）
            writeTeam(workspaces[ROOT], 'team-root', makeTeam('team-root', ROOT, [makeTask('t1', ['m2']), makeTask('t2', ['m3'], { status: 'failed' })]));
            const cachedStill = await booted.getState(ROOT);
            assert.equal(teamReads, 2, '未到期仍走缓存');
            assert.equal(cachedStill.parsed.taskReadiness.items.some((one) => one.targetKey === 'm3'), false, '未到期前看不到新任务（短 TTL）');
            fakeNow += TASK_READINESS_CACHE_TTL_MS + 1;
            const refreshed = await booted.getState(ROOT);
            assert.equal(teamReads, 3, 'TTL 到期后重新读团队（读盘次数 +1）');
            assert.equal(refreshed.parsed.taskReadiness.teamId, 'team-root');
            assert.equal(refreshed.parsed.taskReadiness.items.some((one) => one.targetKey === 'm3' && one.state === 'blocked'), true, 'TTL 到期刷新到新状态（m3 被阻止）');
            // ⑤ 工具调用事件失效缓存：team 恢复 → tool/call 事件后立即 GET 即见新状态，无需等 TTL
            writeTeam(workspaces[ROOT], 'team-root', makeTeam('team-root', ROOT, [makeTask('t1', ['m2']), makeTask('t2', ['m3'])]));
            booted.emit({ id: ROOT }, { type: 'tool/call', data: { callId: 'c1', name: 'agent_teams_update_task', arguments: {} } });
            const afterEvent = await booted.getState(ROOT);
            assert.equal(teamReads, 4, 'tool/call 事件失效该会话缓存 → 现读（读盘次数 +1）');
            assert.equal(afterEvent.parsed.taskReadiness.items.some((one) => one.targetKey === 'm3' && one.state === 'ready'), true);
            await flushBoundedAppends();
        } finally {
            fs.readFileSync = originalReadFileSync;
        }
    } finally {
        Date.now = originalNow;
        booted.cleanup();
    }
});

test('T6-C5 apply 回调坏数据 fail-open：坏团队/无工作区仍 200 + 旧字段；不改 .agent-teams、不自动写 accept', async () => {
    const booted = boot();
    try {
        const { workspaces, service } = booted;
        await booted.declare(ROOT);
        // 坏团队 JSON → taskReadiness degraded 空对象，路由仍 200
        fs.mkdirSync(path.join(workspaces[ROOT], '.agent-teams', 'team-root'), { recursive: true });
        fs.writeFileSync(path.join(workspaces[ROOT], '.agent-teams', 'team-root', 'team.json'), '{bad', 'utf8');
        const bad = await booted.getState(ROOT);
        assert.equal(bad.statusCode, 200);
        assert.equal(bad.parsed?.taskReadiness?.status, 'degraded');
        assert.deepEqual(bad.parsed.taskReadiness.items, []);
        assert.equal(bad.parsed.contract?.objective, '交付任务联动就绪提醒');
        // 无团队 → no-team
        fs.rmSync(path.join(workspaces[ROOT], '.agent-teams'), { recursive: true, force: true });
        booted.emit({ id: ROOT }, { type: 'tool/result', data: { callId: 'c1' } });
        const none = await booted.getState(ROOT);
        assert.equal(none.statusCode, 200);
        assert.equal(none.parsed?.taskReadiness?.status, 'no-team');
        assert.deepEqual(none.parsed.taskReadiness.items, []);
        // .agent-teams 不存在时插件不得创建它；账本无 accept
        assert.equal(fs.existsSync(path.join(workspaces[ROOT], '.agent-teams')), false, '读路径不得创建 .agent-teams');
        const history = await service.ledger.history(ROOT);
        assert.equal(history.some((entry) => entry.kind === 'accept'), false, '不自动写 accept');
        // 工具 list 也照常返回
        const listed = await booted.getTool('goal_milestone', { action: 'list', status: 'all' }, ROOT);
        assert.equal(listed.ok, true);
        assert.equal(listed.taskReadiness.status, 'no-team');
    } finally {
        booted.cleanup();
    }
});
