/**
 * t5：状态载荷接线 —— `taskReadiness` 经 state-route / projection 下发。
 *
 * 冻结契约见 docs/requirements-reminder-bc-20261226.md §5.4：
 *   · `buildStatePayload({ ..., taskReadiness })`：
 *       - `taskReadiness === undefined`（未传）→ 返回对象**不含** `taskReadiness` 键（旧载荷逐字节不变）；
 *       - 传了任何其它值（对象 / null / 坏值）→ `normalizeTaskReadinessPayload(taskReadiness)`
 *         （null / 坏 → `emptyTaskReadiness('unavailable')`）；坏值不抛错、JSON-safe；
 *       - 不进 `goalContractStateFingerprint`（generatedAt 易变）。
 *   · `createStateRouteHandler({ taskReadinessOf })`：只以请求里的 `sessionId` 调它；
 *       未注入 / 返回 undefined / 抛错 → 省略字段、路由仍 200（fail-open）；
 *       返回 null → 字段存在且归一成 `unavailable` 空对象。
 *   · `registerStateRoute({ taskReadinessOf })`：收下并转发（收、转、用三处）。
 *   · `createGoalContractStatePayloadReader({ taskReadinessOf })`：与状态路由同一口径。
 *
 * ★ 本文件只读工作区里的 `.agent-teams/<teamId>/team.json`（只读夹具），从不写账本、从不写团队文件。
 * ★ 所有临时夹具落进 DSH 专用沙箱运行根，并在各自 finally 里删掉。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    buildStatePayload,
    createStateRouteHandler,
    registerStateRoute,
} from '../src/state-route.js';
import {
    createGoalContractStatePayloadReader,
    goalContractStateFingerprint,
} from '../src/projection.js';
import {
    TASK_READINESS_LABEL,
    TASK_READINESS_STATE_DIR,
    TASK_READINESS_STATUSES,
    TASK_READINESS_TEAM_FILE,
    computeTaskReadiness,
    emptyTaskReadiness,
    normalizeTaskReadinessPayload,
    readCaptainTeam,
} from '../src/task-readiness.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根：本文件所有 mkdtemp(os.tmpdir()) 夹具都落进它的 os-temp，退出时整根回收。
createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/task-readiness-state.test.mjs' });

const ROOT = 'session-root-1';
const OTHER = 'session-other-2';
const NOW = 1_700_000_000_000;
const MILESTONE_TITLE = '里程碑更新提醒接入统一注入出口';
const MILESTONE_CLAIM = '里程碑更新提醒';

const leaf = (id, claim) => ({
    id,
    claim,
    checks: [],
    judge: 'model',
    rubric: [claim],
    done: false,
    doneAt: 0,
    evidence: '',
    attempts: 0,
    waived: false,
});

const BASE_CONTRACT = {
    objective: '交付 B+C 提醒能力',
    allow: ['src/**'],
    deny: [],
    milestones: [
        { id: 'm1', title: MILESTONE_TITLE, trigger: '', acceptance: [leaf('a1', MILESTONE_CLAIM), leaf('a3', '面板显示待确认徽章')] },
        { id: 'm2', title: '面板收成两列', trigger: '', acceptance: [] },
    ],
};

const declareEntry = (sessionId = ROOT) => ({
    goalId: sessionId,
    revision: 1,
    at: 1,
    kind: 'declare',
    state: 'active',
    from: null,
    to: BASE_CONTRACT,
    reason: '首次声明',
    by: 'model',
});

/** 真账本（内存 port）：给某个会话追加一条 declare（目标 active + started）。 */
const appendDeclare = async (ledger, sessionId = ROOT) => {
    await ledger.append({
        goalId: sessionId,
        revision: 1,
        at: 1,
        kind: 'declare',
        state: 'active',
        from: null,
        to: BASE_CONTRACT,
        reason: '首次声明',
        by: 'model',
    });
};

/** 就绪团队：t1（implementation，completed，无 verdict）+ t2（review，completed，pass）都绑定到 m1/a1。 */
const READY_TEAM = {
    id: 'team-a',
    name: '测试团队',
    captainSessionId: ROOT,
    createdAt: 1000,
    tasks: [
        {
            id: 't1',
            subject: '实现状态载荷接线',
            kind: 'implementation',
            status: 'completed',
            coverageOf: ['m1/a1'],
            output: '状态路由与投影都带出 taskReadiness，单测全绿。',
        },
        {
            id: 't2',
            subject: '复审任务联动载荷',
            kind: 'review',
            status: 'completed',
            verdict: 'pass',
            coverageOf: [MILESTONE_CLAIM],
            acceptanceResults: [{ criterion: '载荷带出 ready 项', status: 'passed', evidence: 'node --test 全绿' }],
            commandsRun: [{ command: 'node --test test/task-readiness-state.test.mjs', status: 'passed', exitCode: 0 }],
            changedPaths: ['src/state-route.js'],
        },
    ],
};

/** 被阻止团队：失败 / 取消 / 质量任务 verdict 非 pass 各一条，各自绑定一个未处理目标。 */
const BLOCKED_TEAM = {
    id: 'team-b',
    name: '被阻止团队',
    captainSessionId: ROOT,
    createdAt: 1000,
    tasks: [
        { id: 't1', subject: '失败任务', kind: 'implementation', status: 'failed', coverageOf: ['m1/a1'] },
        { id: 't2', subject: '复审未通过', kind: 'review', status: 'completed', verdict: 'needs_revision', coverageOf: ['m2'] },
        { id: 't3', subject: '被取消的验证任务', kind: 'verification', status: 'cancelled', coverageOf: ['m1'] },
    ],
};

const foundRead = (team) => ({
    ok: true,
    status: 'found',
    reason: '',
    teamId: team.id,
    captainSessionId: team.captainSessionId,
    createdAt: team.createdAt,
    team,
    scanned: 1,
    skipped: 0,
    readAt: NOW,
});

/** 不走文件的纯计算（直接喂 teamRead）—— buildStatePayload 单测用。 */
const computeWith = (team, now = NOW) => computeTaskReadiness({
    contract: BASE_CONTRACT,
    entries: [declareEntry()],
    teamRead: foundRead(team),
    now,
});

const READY_READ = computeWith(READY_TEAM);
const BLOCKED_READ = computeWith(BLOCKED_TEAM);

/** 把团队写进临时工作区的 `.agent-teams/<teamId>/team.json`（只读夹具；不碰仓库）。 */
const writeTeam = (workspace, team) => {
    const dir = path.join(workspace, TASK_READINESS_STATE_DIR, team.id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, TASK_READINESS_TEAM_FILE), JSON.stringify(team), 'utf8');
};

/** 真实读盘链：读当前 captain 的团队 → computeTaskReadiness（等价于 index 将来注入的回调）。 */
const readinessReader = (ledger, workspace) => async (sessionId) => {
    const contract = await ledger.read(sessionId);
    const entries = await ledger.history(sessionId);
    const teamRead = readCaptainTeam({ workspaceRoot: workspace, sessionId, now: NOW });
    return computeTaskReadiness({ contract, entries, teamRead, now: NOW });
};

/** 发一次状态路由 GET，回 { statusCode, body, parsed }。 */
const getState = async (handler, sessionId) => {
    let body = '';
    const res = { statusCode: 0, end(payload) { body = payload; return this; } };
    await handler({ method: 'GET', url: `/api/dsh-goal-contract/state?sessionId=${encodeURIComponent(sessionId)}`, headers: {} }, res);
    return { statusCode: res.statusCode, body, parsed: (() => { try { return JSON.parse(body); } catch { return null; } })() };
};

/** JSON-safe：可 roundtrip 且逐字段相等；普通对象/数组；无 undefined、无函数。 */
const assertJsonSafe = (value, label = '') => {
    const round = JSON.parse(JSON.stringify(value));
    assert.deepEqual(round, value, `${label}: 必须 JSON-safe（roundtrip 后逐字段相等）`);
    const walk = (node, at) => {
        if (node === null || typeof node !== 'object') return;
        const proto = Object.getPrototypeOf(node);
        assert.equal(proto, Array.isArray(node) ? Array.prototype : Object.prototype, `${label}.${at}: 必须是普通对象/数组`);
        assert.equal(typeof node, 'object', `${label}.${at}: 不得是函数`);
        for (const [key, inner] of Object.entries(node)) {
            assert.notEqual(inner, undefined, `${label}.${at}.${key}: 不得为 undefined 值字段`);
            if (inner !== null && typeof inner === 'object') walk(inner, `${at}.${key}`);
            else assert.notEqual(typeof inner, 'function', `${label}.${at}.${key}: 不得是函数`);
        }
    };
    walk(value, label);
};

// ═══════════════════════════════════════════════════════════════════════════
// 1. buildStatePayload：向后兼容 + 归一化
// ═══════════════════════════════════════════════════════════════════════════

test('buildStatePayload：未传 taskReadiness → 不含该键，输出与旧版逐字节相同', () => {
    const baseArgs = { sessionId: 's1', contract: BASE_CONTRACT, revision: 2, entries: [declareEntry('s1')], now: 123 };
    const omitted = buildStatePayload(baseArgs);
    const explicitUndefined = buildStatePayload({ ...baseArgs, taskReadiness: undefined });
    assert.equal(Object.prototype.hasOwnProperty.call(omitted, 'taskReadiness'), false, '未传 → 不许有 taskReadiness 键');
    assert.equal(Object.prototype.hasOwnProperty.call(explicitUndefined, 'taskReadiness'), false, '显式 undefined 等同未传');
    assert.equal(JSON.stringify(omitted), JSON.stringify(explicitUndefined), '未传与 undefined 逐字节相同');
    assert.equal(JSON.stringify(omitted).includes('taskReadiness'), false, '序列化结果里也不许出现该键');
    assert.equal(Object.prototype.hasOwnProperty.call(buildStatePayload({ sessionId: 's1', entries: [] }), 'taskReadiness'), false);
    assert.equal(omitted.ok, true);
    assert.equal(omitted.sessionId, 's1');
    assert.equal(omitted.revision, 2);
    assertJsonSafe(omitted, 'omitted');
});

test('buildStatePayload：传合法 taskReadiness → 归一后透传（幂等）、形状按契约、指纹不变', () => {
    assert.equal(READY_READ.status, 'ready', '前置：READY_READ 必须真的是 ready');
    const baseArgs = { sessionId: 's1', contract: BASE_CONTRACT, revision: 2, entries: [declareEntry('s1')], now: 123 };
    const without = buildStatePayload(baseArgs);
    const withReady = buildStatePayload({ ...baseArgs, taskReadiness: READY_READ });
    assert.equal(Object.prototype.hasOwnProperty.call(withReady, 'taskReadiness'), true, '传了 → 必须有该键');
    assert.deepEqual(withReady.taskReadiness, READY_READ, '合法输出必须幂等透传');
    assert.deepEqual(normalizeTaskReadinessPayload(withReady.taskReadiness), withReady.taskReadiness, '再归一一次仍相等（幂等）');

    const tr = withReady.taskReadiness;
    assert.equal(tr.version, 1);
    assert.equal(tr.status, 'ready');
    assert.equal(tr.teamId, 'team-a');
    assert.equal(tr.teamName, '测试团队');
    assert.equal(tr.generatedAt, NOW);
    assert.deepEqual(tr.readyKeys, ['m1/a1']);
    assert.deepEqual(tr.summary, { items: 1, ready: 1, pending: 0, blocked: 0 });
    assert.equal(tr.degraded, false);
    assert.equal(tr.truncated, false);
    assert.equal(tr.items.length, 1);
    assert.equal(tr.items[0].targetKey, 'm1/a1');
    assert.equal(tr.items[0].state, 'ready');
    assert.equal(tr.items[0].label, TASK_READINESS_LABEL, '唯一达标标签逐字：已达标·待确认');
    assert.equal(TASK_READINESS_LABEL, '已达标·待确认');
    assert.deepEqual(tr.items[0].tasks.map((t) => [t.id, t.outcome, t.quality, t.verdict]), [
        ['t1', 'passed', false, ''],
        ['t2', 'passed', true, 'pass'],
    ]);

    // ★ 指纹**不得**因 taskReadiness 而变化（generatedAt 易变，纳入会让每次指纹都变）。
    assert.equal(
        goalContractStateFingerprint(withReady),
        goalContractStateFingerprint(without),
        'goalContractStateFingerprint 不得纳入 taskReadiness',
    );
    assert.equal(Object.prototype.hasOwnProperty.call(withReady, 'taskReadiness'), true);
    assertJsonSafe(withReady, 'withReady');
});

test('buildStatePayload：null / 坏值 → 归一成 unavailable 空对象（不抛错、不污染原型）', () => {
    const nullPayload = buildStatePayload({ sessionId: 's1', entries: [], taskReadiness: null });
    assert.equal(Object.prototype.hasOwnProperty.call(nullPayload, 'taskReadiness'), true, '传 null → 字段存在');
    assert.deepEqual(nullPayload.taskReadiness, emptyTaskReadiness('unavailable'), 'null → unavailable 空对象');
    assert.equal(nullPayload.taskReadiness.status, 'unavailable');
    assert.equal(nullPayload.taskReadiness.degraded, true);
    assert.deepEqual(nullPayload.taskReadiness.items, []);
    assert.deepEqual(nullPayload.taskReadiness.readyKeys, []);
    assertJsonSafe(nullPayload, 'nullPayload');

    const badValues = [
        'junk',
        42,
        true,
        [],
        { foo: 'bar' },
        { status: 'bogus' },
        { status: 'ready', items: 'not-an-array', readyKeys: ['m1'] },
        { version: 999, status: 'ready', items: [{ targetKey: '', state: 'ready' }] },
        JSON.parse('{"__proto__":{"polluted":true},"status":"ready","items":[]}'),
    ];
    for (const bad of badValues) {
        const payload = buildStatePayload({ sessionId: 's1', entries: [], taskReadiness: bad });
        assert.equal(Object.prototype.hasOwnProperty.call(payload, 'taskReadiness'), true, '传坏值 → 字段仍存在（归一化）');
        assert.deepEqual(payload.taskReadiness, normalizeTaskReadinessPayload(bad), '必须与归一化口径一致');
        assert.equal(payload.taskReadiness.version, 1);
        assert.equal(TASK_READINESS_STATUSES.includes(payload.taskReadiness.status), true, 'status 必须在冻结枚举内');
        assert.equal(Array.isArray(payload.taskReadiness.items), true);
        assert.equal(Array.isArray(payload.taskReadiness.readyKeys), true);
        assertJsonSafe(payload, `bad:${JSON.stringify(bad)}`);
    }
    assert.equal(({}).polluted, undefined, '原型污染输入不得污染 Object.prototype');
    assert.equal(Object.prototype.polluted, undefined);
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. createStateRouteHandler：有就绪 / 阻止 / 无团队 / 坏团队 JSON
// ═══════════════════════════════════════════════════════════════════════════

test('状态路由：注入 taskReadinessOf → GET 200 带出 ready 项、精确标签、证据线索与下一步；不写账本', async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-task-readiness-state-'));
    try {
        writeTeam(workspace, READY_TEAM);
        const ledger = createLedger(memoryLedgerPort());
        await appendDeclare(ledger);
        const historyBefore = (await ledger.history(ROOT)).length;
        const contractBefore = await ledger.read(ROOT);
        const handler = createStateRouteHandler({
            ledger,
            isKnownSession: (id) => id === ROOT,
            logger: { warn() {}, info() {}, debug() {} },
            taskReadinessOf: readinessReader(ledger, workspace),
        });

        const { statusCode, parsed, body } = await getState(handler, ROOT);
        assert.equal(statusCode, 200, '路由必须仍 200');
        assert.equal(parsed.ok, true);
        assert.equal(parsed.sessionId, ROOT);
        assert.equal(Object.prototype.hasOwnProperty.call(parsed, 'taskReadiness'), true, '回调注入了 → 载荷必须带 taskReadiness');
        const tr = parsed.taskReadiness;
        assert.equal(tr.version, 1);
        assert.equal(tr.status, 'ready');
        assert.equal(tr.teamId, 'team-a');
        assert.equal(tr.teamName, '测试团队');
        assert.equal(tr.teamCreatedAt, 1000);
        assert.equal(tr.generatedAt, NOW);
        assert.equal(tr.degraded, false);
        assert.equal(tr.truncated, false);
        assert.deepEqual(tr.readyKeys, ['m1/a1']);
        assert.deepEqual(tr.summary, { items: 1, ready: 1, pending: 0, blocked: 0 });
        assert.equal(tr.items.length, 1);
        const item = tr.items[0];
        assert.equal(item.targetKey, 'm1/a1');
        assert.equal(item.kind, 'acceptance');
        assert.equal(item.milestoneId, 'm1');
        assert.equal(item.acceptanceId, 'a1');
        assert.equal(item.title, MILESTONE_CLAIM);
        assert.equal(item.state, 'ready');
        assert.equal(item.label, '已达标·待确认', '精确达标标签');
        assert.deepEqual(item.tasks.map((one) => [one.id, one.outcome]), [['t1', 'passed'], ['t2', 'passed']]);

        // 证据线索：path / pointer / 字段 / 摘录
        assert.equal(item.evidenceHints.length, 2);
        assert.deepEqual(item.evidenceHints.map((h) => h.taskId), ['t1', 't2']);
        for (const hint of item.evidenceHints) {
            assert.equal(hint.kind, 'team-task');
            assert.equal(hint.teamId, 'team-a');
            assert.equal(hint.path, '.agent-teams/team-a/team.json');
            assert.equal(hint.pointer, `tasks[id=${hint.taskId}]`);
            assert.equal(hint.status, 'completed');
        }
        assert.deepEqual(item.evidenceHints[0].fields, ['output']);
        assert.equal(item.evidenceHints[0].outputExcerpt, '状态路由与投影都带出 taskReadiness，单测全绿。');
        assert.deepEqual(item.evidenceHints[1].fields, ['acceptanceResults', 'commandsRun', 'changedPaths']);
        assert.equal(item.evidenceHints[1].verdict, 'pass');

        // 可执行下一步：只是「照抄去 accept」的模板，路由本身绝不写 accept / 不改账本
        assert.match(item.nextStep, /goal_milestone\(action:"accept", milestoneId:"m1", acceptanceId:"a1"/u);
        assert.match(item.nextStep, /\.agent-teams\/team-a\/team\.json/u);
        assert.ok(body.includes('已达标·待确认'));
        assert.equal((await ledger.history(ROOT)).length, historyBefore, 'GET 状态不许写账本（不自动 accept）');
        assert.deepEqual(await ledger.read(ROOT), contractBefore, '契约一个字段都不许变');
        assert.equal((await ledger.history(ROOT)).some((entry) => entry?.kind === 'accept'), false, '不许出现 accept 条目');
        assertJsonSafe(parsed, 'readyPayload');
    } finally {
        fs.rmSync(workspace, { recursive: true, force: true });
    }
});

test('状态路由：阻断项（failed / cancelled / verdict 非 pass）→ 不给达标标签、不给 accept 下一步、readyKeys 为空', async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-task-readiness-state-'));
    try {
        writeTeam(workspace, BLOCKED_TEAM);
        const ledger = createLedger(memoryLedgerPort());
        await appendDeclare(ledger);
        const historyBefore = (await ledger.history(ROOT)).length;
        const handler = createStateRouteHandler({
            ledger,
            isKnownSession: (id) => id === ROOT,
            logger: { warn() {}, info() {}, debug() {} },
            taskReadinessOf: readinessReader(ledger, workspace),
        });

        const { statusCode, parsed, body } = await getState(handler, ROOT);
        assert.equal(statusCode, 200);
        assert.equal(parsed.taskReadiness.status, 'blocked');
        assert.deepEqual(parsed.taskReadiness.readyKeys, []);
        assert.deepEqual(parsed.taskReadiness.summary, { items: 3, ready: 0, pending: 0, blocked: 3 });
        assert.equal(parsed.taskReadiness.degraded, false);
        assert.equal(parsed.taskReadiness.items.length, 3);
        assert.deepEqual(parsed.taskReadiness.items.map((one) => one.targetKey), ['m1', 'm1/a1', 'm2'], 'items 按契约顺序');

        const blockedByKey = Object.fromEntries(parsed.taskReadiness.items.map((one) => [one.targetKey, one]));
        for (const key of ['m1', 'm1/a1', 'm2']) {
            const item = blockedByKey[key];
            assert.equal(item.state, 'blocked', `${key}: 必须是被阻止`);
            assert.equal(item.label, '', `${key}: 被阻止项没有达标标签`);
            assert.deepEqual(item.evidenceHints, [], `${key}: 被阻止项不给证据线索`);
            assert.equal(item.nextStep.includes('accept'), false, `${key}: 被阻止项不给 accept 下一步`);
            assert.equal(item.nextStep.includes(TASK_READINESS_LABEL), false, `${key}: 被阻止项不含达标标签`);
            assert.ok(item.nextStep.startsWith('被阻止：'), `${key}: 要说清被阻止`);
        }
        // 三条阻止原因各不同：取消 / 失败 / 质量任务 verdict 非 pass
        assert.deepEqual(
            blockedByKey.m1.tasks.map((t) => [t.id, t.outcome, t.reason, t.quality]),
            [['t3', 'blocked', 'task-cancelled', true]],
        );
        assert.deepEqual(
            blockedByKey['m1/a1'].tasks.map((t) => [t.id, t.outcome, t.reason, t.quality]),
            [['t1', 'blocked', 'task-failed', false]],
        );
        assert.deepEqual(
            blockedByKey.m2.tasks.map((t) => [t.id, t.outcome, t.reason, t.quality, t.verdict]),
            [['t2', 'blocked', 'verdict-not-pass', true, 'needs_revision']],
        );
        assert.equal(body.includes(TASK_READINESS_LABEL), false, '整份载荷里不许出现「已达标·待确认」');
        assert.equal(body.includes('action:"accept"'), false, '整份载荷里不许出现 accept 调用模板');
        assert.equal((await ledger.history(ROOT)).length, historyBefore, '被阻止也不许改账本');
        assertJsonSafe(parsed, 'blockedPayload');
    } finally {
        fs.rmSync(workspace, { recursive: true, force: true });
    }
});

test('状态路由：无团队（.agent-teams 不存在）→ no-team 空对象、items 为空、路由仍 200；坏团队 JSON → degraded 空对象', async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-task-readiness-state-'));
    try {
        const ledger = createLedger(memoryLedgerPort());
        await appendDeclare(ledger);
        const handler = createStateRouteHandler({
            ledger,
            isKnownSession: (id) => id === ROOT,
            logger: { warn() {}, info() {}, debug() {} },
            taskReadinessOf: readinessReader(ledger, workspace),
        });

        // ① 没有任何团队目录 → no-team
        const noTeam = await getState(handler, ROOT);
        assert.equal(noTeam.statusCode, 200);
        assert.equal(Object.prototype.hasOwnProperty.call(noTeam.parsed, 'taskReadiness'), true);
        assert.deepEqual(noTeam.parsed.taskReadiness, emptyTaskReadiness('no-team'));
        assert.equal(noTeam.parsed.taskReadiness.status, 'no-team');
        assert.deepEqual(noTeam.parsed.taskReadiness.items, []);
        assert.deepEqual(noTeam.parsed.taskReadiness.readyKeys, []);
        assert.equal(noTeam.parsed.taskReadiness.degraded, false);
        assert.equal(noTeam.body.includes(TASK_READINESS_LABEL), false, '无团队 → 不出现达标标签');
        assertJsonSafe(noTeam.parsed, 'noTeamPayload');

        // ② 目录在但团队文件是坏 JSON → degraded（degraded:true），仍 200、不抛
        const badDir = path.join(workspace, TASK_READINESS_STATE_DIR, 'team-bad');
        fs.mkdirSync(badDir, { recursive: true });
        fs.writeFileSync(path.join(badDir, TASK_READINESS_TEAM_FILE), '{ 这不是 json', 'utf8');
        const degraded = await getState(handler, ROOT);
        assert.equal(degraded.statusCode, 200);
        assert.deepEqual(degraded.parsed.taskReadiness, emptyTaskReadiness('degraded'));
        assert.equal(degraded.parsed.taskReadiness.status, 'degraded');
        assert.equal(degraded.parsed.taskReadiness.degraded, true);
        assert.deepEqual(degraded.parsed.taskReadiness.items, []);
        assert.equal(degraded.body.includes(TASK_READINESS_LABEL), false, '降级 → 不出现达标标签');
        assertJsonSafe(degraded.parsed, 'degradedPayload');
    } finally {
        fs.rmSync(workspace, { recursive: true, force: true });
    }
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. createStateRouteHandler：失败降级（抛错 / 拒绝 / 未注入 / undefined / null）
// ═══════════════════════════════════════════════════════════════════════════

test('状态路由：taskReadinessOf 同步抛错 / 异步拒绝 → fail-open（省略字段、其余字段照常、仍 200）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    await appendDeclare(ledger);
    const historyBefore = (await ledger.history(ROOT)).length;
    const variants = [
        ['同步抛错', () => { throw new Error('readiness exploded (sync)'); }],
        ['异步拒绝', async () => { throw new Error('readiness exploded (async)'); }],
    ];
    for (const [label, taskReadinessOf] of variants) {
        const warns = [];
        const handler = createStateRouteHandler({
            ledger,
            isKnownSession: (id) => id === ROOT,
            logger: { warn: (m) => warns.push(String(m)), debug() {}, info() {} },
            taskReadinessOf,
        });
        const { statusCode, parsed, body } = await getState(handler, ROOT);
        assert.equal(statusCode, 200, `${label}: 路由仍必须 200`);
        assert.equal(parsed.ok, true, `${label}: 其余字段照常`);
        assert.equal(parsed.sessionId, ROOT);
        assert.equal(parsed.contract?.objective, BASE_CONTRACT.objective, `${label}: 契约照常返回`);
        assert.equal(parsed.entries.length, historyBefore, `${label}: 台账照常返回`);
        assert.equal(Object.prototype.hasOwnProperty.call(parsed, 'taskReadiness'), false, `${label}: 抛错 → 省略字段`);
        assert.equal(body.includes('taskReadiness'), false, `${label}: 序列化结果里也没有该键`);
        assert.ok(warns.some((m) => m.includes('任务联动')), `${label}: 要留一行 warn（不许静默吞错）`);
        assertJsonSafe(parsed, label);
    }
    assert.equal((await ledger.history(ROOT)).length, historyBefore, '降级路径也不许改账本');
});

test('状态路由：回调未注入 / 返回 undefined → 不带字段；返回 null → 字段存在且为 unavailable 空对象', async () => {
    const ledger = createLedger(memoryLedgerPort());
    await appendDeclare(ledger);

    // 未注入（缺省 / null / 非函数）：旧行为，字段不存在
    for (const [label, deps] of [
        ['缺省', {}],
        ['null', { taskReadinessOf: null }],
        ['非函数', { taskReadinessOf: 'not-a-function' }],
    ]) {
        const handler = createStateRouteHandler({ ledger, isKnownSession: (id) => id === ROOT, ...deps });
        const { statusCode, parsed } = await getState(handler, ROOT);
        assert.equal(statusCode, 200, `${label}: 仍 200`);
        assert.equal(Object.prototype.hasOwnProperty.call(parsed, 'taskReadiness'), false, `${label}: 未注入 → 不带字段`);
        assert.equal(parsed.ok, true);
    }

    // 回调返回 undefined（同步 / 异步）：同样不带字段
    for (const [label, taskReadinessOf] of [
        ['同步 undefined', () => undefined],
        ['异步 undefined', async () => undefined],
    ]) {
        const handler = createStateRouteHandler({ ledger, isKnownSession: (id) => id === ROOT, taskReadinessOf });
        const { statusCode, parsed } = await getState(handler, ROOT);
        assert.equal(statusCode, 200, `${label}: 仍 200`);
        assert.equal(Object.prototype.hasOwnProperty.call(parsed, 'taskReadiness'), false, `${label}: 返回 undefined → 不带字段`);
    }

    // 回调返回 null（同步 / 异步）：字段存在，归一成 unavailable 空对象
    for (const [label, taskReadinessOf] of [
        ['同步 null', () => null],
        ['异步 null', async () => null],
    ]) {
        const handler = createStateRouteHandler({ ledger, isKnownSession: (id) => id === ROOT, taskReadinessOf });
        const { statusCode, parsed } = await getState(handler, ROOT);
        assert.equal(statusCode, 200, `${label}: 仍 200`);
        assert.equal(Object.prototype.hasOwnProperty.call(parsed, 'taskReadiness'), true, `${label}: 返回 null → 字段存在`);
        assert.deepEqual(parsed.taskReadiness, emptyTaskReadiness('unavailable'));
        assert.equal(parsed.taskReadiness.status, 'unavailable');
        assert.equal(parsed.taskReadiness.degraded, true);
        assert.deepEqual(parsed.taskReadiness.items, []);
        assert.equal(JSON.stringify(parsed).includes(TASK_READINESS_LABEL), false, `${label}: 不给达标标签`);
        assertJsonSafe(parsed, label);
    }
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. 会话隔离：只以请求里的 sessionId 取数、不串；未知会话不调回调
// ═══════════════════════════════════════════════════════════════════════════

test('状态路由：每个请求只按自己的 sessionId 取数；两个会话各自的 ready / blocked 互不串', async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-task-readiness-state-'));
    try {
        // 同一工作区里两个 captain 各自的团队：ROOT 的团队就绪，OTHER 的团队被阻止。
        const otherTeam = {
            id: 'team-other',
            name: '另一个会话的团队',
            captainSessionId: OTHER,
            createdAt: 1000,
            tasks: [{ id: 'o1', subject: '另一个会话的失败任务', kind: 'implementation', status: 'failed', coverageOf: ['m1/a1'] }],
        };
        writeTeam(workspace, READY_TEAM);
        writeTeam(workspace, otherTeam);

        const ledger = createLedger(memoryLedgerPort());
        await appendDeclare(ledger, ROOT);
        await appendDeclare(ledger, OTHER);
        const inner = readinessReader(ledger, workspace);
        const calls = [];
        const handler = createStateRouteHandler({
            ledger,
            isKnownSession: (id) => id === ROOT || id === OTHER,
            logger: { warn() {}, info() {}, debug() {} },
            taskReadinessOf: async (sessionId) => { calls.push(sessionId); return inner(sessionId); },
        });

        const root = await getState(handler, ROOT);
        assert.equal(root.statusCode, 200);
        assert.equal(root.parsed.sessionId, ROOT);
        assert.equal(root.parsed.taskReadiness.status, 'ready');
        assert.equal(root.parsed.taskReadiness.teamId, 'team-a');
        assert.deepEqual(root.parsed.taskReadiness.readyKeys, ['m1/a1']);
        assert.equal(root.parsed.taskReadiness.items[0].label, '已达标·待确认');
        assert.equal(root.body.includes('team-other'), false, 'ROOT 的载荷不许出现 OTHER 的团队');
        assert.equal(root.body.includes('o1'), false, 'ROOT 的载荷不许出现 OTHER 的任务');

        const other = await getState(handler, OTHER);
        assert.equal(other.statusCode, 200);
        assert.equal(other.parsed.sessionId, OTHER);
        assert.equal(other.parsed.taskReadiness.status, 'blocked');
        assert.equal(other.parsed.taskReadiness.teamId, 'team-other');
        assert.deepEqual(other.parsed.taskReadiness.readyKeys, []);
        assert.equal(other.parsed.taskReadiness.items[0].label, '');
        assert.equal(other.body.includes('team-a'), false, 'OTHER 的载荷不许出现 ROOT 的团队');
        assert.equal(other.body.includes('已达标·待确认'), false, 'OTHER 被阻止 → 不给达标标签');

        // 回调恰好按请求顺序、各收到自己的 sessionId —— 没有查别的会话。
        assert.deepEqual(calls, [ROOT, OTHER], '回调参数 = 请求的 wanted（一次一个、不查别的会话）');
        assertJsonSafe(root.parsed, 'root');
        assertJsonSafe(other.parsed, 'other');

        // 宿主不认识的会话 → 403，且**一次回调都不调**（不泄漏任何会话的数据）。
        const gateCalls = [];
        const guarded = createStateRouteHandler({
            ledger,
            isKnownSession: (id) => id === ROOT,
            logger: { warn() {}, info() {}, debug() {} },
            taskReadinessOf: async (sessionId) => { gateCalls.push(sessionId); return inner(sessionId); },
        });
        const denied = await getState(guarded, OTHER);
        assert.equal(denied.statusCode, 403);
        assert.equal(denied.parsed.ok, false);
        assert.equal(denied.parsed.error, 'session-not-current');
        assert.deepEqual(gateCalls, [], '被拒绝的会话不许触发 taskReadinessOf');
        assert.equal(denied.body.includes('team-other'), false);
        assert.equal(denied.body.includes('taskReadiness'), false);
    } finally {
        fs.rmSync(workspace, { recursive: true, force: true });
    }
});

test('registerStateRoute：收下并转发 taskReadinessOf（收、转、用三处；不转发 = 面板永远拿不到）', async () => {
    const routes = [];
    let pendingInject = null;
    const ctx = {
        inject: (_deps, callback) => { pendingInject = callback; },
        effect: () => {},
    };
    const ledger = createLedger(memoryLedgerPort());
    await appendDeclare(ledger, ROOT);
    const seen = [];
    const registered = registerStateRoute(ctx, {
        ledger,
        isKnownSession: (id) => id === ROOT,
        logger: { warn() {}, info() {}, debug() {} },
        taskReadinessOf: async (sessionId) => {
            seen.push(sessionId);
            return READY_READ;
        },
    });
    assert.equal(registered, true);
    pendingInject({
        webServer: { register: (route) => { routes.push(route); return () => {}; } },
        effect: () => {},
    });
    assert.equal(routes.length, 1, '路由挂上了');
    const res = { statusCode: 0, body: '', end(body) { this.body = body; return this; } };
    await routes[0].handler(
        { method: 'GET', url: `/api/dsh-goal-contract/state?sessionId=${ROOT}`, headers: { host: 'localhost' } },
        res,
    );
    assert.equal(res.statusCode, 200);
    assert.deepEqual(seen, [ROOT], '回调被调 1 次，且拿到的是被请求的会话 id');
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.taskReadiness.status, 'ready');
    assert.deepEqual(parsed.taskReadiness.readyKeys, ['m1/a1']);
    assert.equal(parsed.taskReadiness.items[0].label, '已达标·待确认');

    // 对照：不传 taskReadinessOf → 旧载荷（无该字段）仍 200。
    const routesOld = [];
    let pendingInjectOld = null;
    registerStateRoute(
        { inject: (_deps, callback) => { pendingInjectOld = callback; }, effect: () => {} },
        { ledger, isKnownSession: (id) => id === ROOT, logger: { warn() {}, info() {}, debug() {} } },
    );
    pendingInjectOld({ webServer: { register: (route) => { routesOld.push(route); return () => {}; } }, effect: () => {} });
    const resOld = { statusCode: 0, body: '', end(body) { this.body = body; return this; } };
    await routesOld[0].handler(
        { method: 'GET', url: `/api/dsh-goal-contract/state?sessionId=${ROOT}`, headers: { host: 'localhost' } },
        resOld,
    );
    assert.equal(resOld.statusCode, 200);
    assert.equal(Object.prototype.hasOwnProperty.call(JSON.parse(resOld.body), 'taskReadiness'), false, '未注入 → 旧载荷');
});

// ═══════════════════════════════════════════════════════════════════════════
// 5. projection reader：与状态路由同一口径，不串会话、失败降级
// ═══════════════════════════════════════════════════════════════════════════

test('projection reader：注入 taskReadinessOf → 带出同形 taskReadiness；只按传入 sessionId 取数；不写账本', async () => {
    const ledger = createLedger(memoryLedgerPort());
    await appendDeclare(ledger, ROOT);
    const historyBefore = (await ledger.history(ROOT)).length;
    const calls = [];
    const reader = createGoalContractStatePayloadReader({
        ledger,
        stateDir: '',
        logger: { warn() {}, info() {}, debug() {} },
        taskReadinessOf: async (sessionId) => {
            calls.push(sessionId);
            return sessionId === ROOT ? READY_READ : emptyTaskReadiness('no-team');
        },
    });
    const rootPayload = await reader(ROOT);
    assert.equal(rootPayload.sessionId, ROOT);
    assert.equal(Object.prototype.hasOwnProperty.call(rootPayload, 'taskReadiness'), true, 'reader 注入回调 → 必须带出字段');
    assert.deepEqual(rootPayload.taskReadiness, normalizeTaskReadinessPayload(READY_READ), '与状态路由同一归一化口径');
    assert.equal(rootPayload.taskReadiness.status, 'ready');
    assert.equal(rootPayload.taskReadiness.items[0].label, '已达标·待确认');
    assert.equal(rootPayload.taskReadiness.items[0].evidenceHints.length, 2);
    assert.equal(rootPayload.ok, true);
    assertJsonSafe(rootPayload, 'readerRoot');

    const otherPayload = await reader(OTHER);
    assert.equal(otherPayload.sessionId, OTHER);
    assert.equal(otherPayload.taskReadiness.status, 'no-team');
    assert.deepEqual(otherPayload.taskReadiness.items, []);
    assert.equal(JSON.stringify(otherPayload).includes('team-a'), false, 'OTHER 的载荷不许带出 ROOT 的团队');
    assert.deepEqual(calls, [ROOT, OTHER], 'reader 恰好各以传入的 sessionId 调一次回调');

    // 与状态路由同形：同一个回调、同一个会话，两边的 taskReadiness 逐字段相等。
    const handler = createStateRouteHandler({
        ledger,
        isKnownSession: (id) => id === ROOT,
        logger: { warn() {}, info() {}, debug() {} },
        taskReadinessOf: async () => READY_READ,
    });
    const viaRoute = await getState(handler, ROOT);
    assert.equal(viaRoute.statusCode, 200);
    assert.deepEqual(viaRoute.parsed.taskReadiness, rootPayload.taskReadiness, '状态路由与投影 reader 的 taskReadiness 同形');
    assert.equal((await ledger.history(ROOT)).length, historyBefore, 'reader / 路由都只读，不写账本');
});

test('projection reader：回调未注入 / 返回 undefined / 抛错 → 不带字段且载荷照常；返回 null → unavailable', async () => {
    const ledger = createLedger(memoryLedgerPort());
    await appendDeclare(ledger, ROOT);

    // 未注入：旧载荷（不含 taskReadiness）
    const plain = createGoalContractStatePayloadReader({ ledger, stateDir: '' });
    const plainPayload = await plain(ROOT);
    assert.equal(plainPayload.ok, true);
    assert.equal(Object.prototype.hasOwnProperty.call(plainPayload, 'taskReadiness'), false, '未注入 → 不带字段');
    assert.equal(plainPayload.contract?.objective, BASE_CONTRACT.objective);

    // 返回 undefined：不带字段
    const undefReader = createGoalContractStatePayloadReader({ ledger, stateDir: '', taskReadinessOf: async () => undefined });
    const undefPayload = await undefReader(ROOT);
    assert.equal(Object.prototype.hasOwnProperty.call(undefPayload, 'taskReadiness'), false, '返回 undefined → 不带字段');
    assert.equal(undefPayload.ok, true);

    // 抛错（同步 / 异步拒绝）：省略字段、其余照常、不抛
    for (const [label, taskReadinessOf] of [
        ['同步抛错', () => { throw new Error('projection readiness exploded'); }],
        ['异步拒绝', async () => { throw new Error('projection readiness exploded async'); }],
    ]) {
        const warns = [];
        const reader = createGoalContractStatePayloadReader({
            ledger,
            stateDir: '',
            logger: { warn: (m) => warns.push(String(m)), info() {}, debug() {} },
            taskReadinessOf,
        });
        const payload = await reader(ROOT);
        assert.equal(payload.ok, true, `${label}: 其余载荷照常`);
        assert.equal(payload.sessionId, ROOT);
        assert.equal(payload.contract?.objective, BASE_CONTRACT.objective);
        assert.equal(Object.prototype.hasOwnProperty.call(payload, 'taskReadiness'), false, `${label}: 省略字段（fail-open）`);
        assert.ok(warns.some((m) => m.includes('任务联动')), `${label}: 要留一行 warn`);
        assertJsonSafe(payload, label);
    }

    // 返回 null：字段存在，归一成 unavailable 空对象
    const nullReader = createGoalContractStatePayloadReader({ ledger, stateDir: '', taskReadinessOf: async () => null });
    const nullPayload = await nullReader(ROOT);
    assert.equal(Object.prototype.hasOwnProperty.call(nullPayload, 'taskReadiness'), true, '返回 null → 字段存在');
    assert.deepEqual(nullPayload.taskReadiness, emptyTaskReadiness('unavailable'));
    assert.equal(nullPayload.taskReadiness.status, 'unavailable');
    assert.equal(nullPayload.taskReadiness.degraded, true);
    assert.equal(JSON.stringify(nullPayload).includes('已达标·待确认'), false);
    assertJsonSafe(nullPayload, 'readerNull');

    // 坏返回值同样归一化、不抛
    const badReader = createGoalContractStatePayloadReader({ ledger, stateDir: '', taskReadinessOf: () => 'garbage' });
    const badPayload = await badReader(ROOT);
    assert.deepEqual(badPayload.taskReadiness, emptyTaskReadiness('unavailable'));
    assertJsonSafe(badPayload, 'readerBad');
});
