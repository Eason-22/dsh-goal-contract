/**
 * ★★ 2026-12-15（t10，用户拍板）：空转判定第 1 层「等待态」接上**子代理运行状态**。
 *
 * ★ 要点（用户口径）：
 *   · 「成员还在跑任务，就一直算等待、不判空转」——**看子代理是不是正在跑**，
 *     不看「任务状态」（任务可能永远完不成 ⇒ 卡死的 pending 会永远等）。
 *   · ★★ 2026-12-16（t28，用户纠正）：**这是等待态的唯一来源**。原来「一段时间内有过
 *     派活类工具调用 ⇒ 等待」那条猜的规则整条删掉（会让人白等）；配套的轮数/时长预算也删掉。
 *     现在：有 running 就一直等；没有 running 当轮即回其它层判定；不再看工具调用记录 / 团队任务状态。
 *   · 读不到 / 抛错 / 超时 ⇒ **不冒充等待**（返回 null ⇒ 按其它层判），且不抛穿判定。
 *
 * ★ 口径来源 = 宿主提供的**子代理树 + 实时 running 状态**（不认任何生态名）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { detectIdleV2, createIdleV2State } from '../src/idle-v2.js';
import { readRunningSubagents } from '../src/index.js';
import { idleSoftText } from '../src/round-control-soft.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/idle-subagent-waiting.test.mjs' });

const NOW = 1_700_000_000_000;

// ── 内核层：runningSubagents > 0 ⇒ waiting（没有时间窗、没有预算） ─────────────

test('★ t10/t28 内核：还有子代理在跑 ⇒ waiting（连续 20 轮 / 过了 40 分钟也照样等）', () => {
    const state = createIdleV2State();
    // ★ 旧状态对象里即使残留 wait 字段也不再有任何作用（等待预算已删，字段被忽略）。
    state.wait = { rounds: 12, startedAt: NOW - 40 * 60_000 };
    const v = detectIdleV2({ now: NOW, rounds: [], state, runningSubagents: 2 });
    assert.equal(v.verdict, 'waiting', '★ 子代理还在跑 ⇒ 一直等（没有时间窗 / 预算）');
    assert.equal(v.layer, 1);
    assert.equal(v.idle, false, '★ 等待态不判空转');
    assert.deepEqual(v.evidence, ['还有 2 个子代理正在跑'], '★ 等待证据只来自宿主运行态');
    assert.ok(String(v.reason ?? '').includes('子代理'), '★ 理由要说清是「子代理还在跑」：' + String(v.reason ?? ''));
    assert.ok(!/预算|用尽|分钟/.test(String(v.reason ?? '')), '★ 不再有预算 / 时间窗那套说法');
});

test('★ t10 内核：没有子代理在跑 ⇒ 不判等待（回到其它层）', () => {
    const v = detectIdleV2({
        now: NOW,
        rounds: [],
        milestones: [{ id: 'm1', title: '还没做完', done: false }],
        runningSubagents: 0,
    });
    assert.equal(v.verdict, 'not-idle', '★ 没有子代理在跑 ⇒ 不算等待');
});

test('★ t28 内核：只认 runningSubagents —— 工具调用记录里刚有派活类调用、旧来源 teamCalls / teamTasks 也传了，但没有 running ⇒ 不等待', () => {
    const v = detectIdleV2({
        now: NOW,
        rounds: [{
            turn: 1,
            at: NOW - 1_000,
            calls: [{ name: 'agent_teams_create_task', args: '{"x":1}', callId: 'w1' }],
            results: [{ callId: 'w1', text: 'ok' }],
        }],
        teamCalls: [{ name: 'agent_teams_create_task', at: NOW }],
        teamTasks: [{ id: 't1', status: 'in_progress' }],
        runningSubagents: 0,
    });
    assert.notEqual(v.verdict, 'waiting', '★★ 没有子代理在跑 ⇒ 绝不 waiting（旧逻辑这里会 waiting）');
    assert.notEqual(v.layer, 1);
});

test('★ t28 内核：子代理已 idle / completed（宿主读回 running=0）⇒ 不等待', async () => {
    const { readRunningSubagents } = await import('../src/index.js');
    for (const status of ['idle', 'completed', 'inactive']) {
        const ctx = fakeCtx({
            entries: [{ id: 'sub-1', kind: 'child' }],
            statuses: { 'sub-1': status },
        });
        const info = await readRunningSubagents({ ctx, agent: { id: 'root-1' } });
        assert.equal(info.running, 0, `★ 子代理状态 ${status} ⇒ 不算 running：${JSON.stringify(info)}`);
        const v = detectIdleV2({
            now: NOW,
            rounds: [],
            milestones: [{ id: 'm1', title: '还没做完', done: false }],
            runningSubagents: info.running,
        });
        assert.equal(v.verdict, 'not-idle', `★ 子代理 ${status} ⇒ 不判等待`);
    }
});

// ── 读取层（index.js 的 readRunningSubagents）：认形状、不认名字 ──────────────

/** 造一个只有子代理树 + agents 两个服务的假 ctx。 */
function fakeCtx({ entries = [], statuses = {}, throws = false, noService = false, rootId = 'root-1' } = {}) {
    const services = {};
    if (!noService) {
        services.subagents = {
            rootOf: () => ({ id: rootId }),
            listDescendants: async () => {
                if (throws) throw new Error('listDescendants 挂了');
                return entries;
            },
        };
        services.agents = {
            get: (id) => (statuses[id] ? { id, status: statuses[id] } : null),
        };
    }
    return {
        reflect: { get: (name) => services[name] ?? null },
        get: (name) => services[name] ?? null,
    };
}

test('★ t10 读取：有一个后代在跑 ⇒ running=1（其余 inactive 不算）', async () => {
    const ctx = fakeCtx({
        entries: [{ id: 'sub-1', kind: 'child' }, { id: 'sub-2', kind: 'child' }],
        statuses: { 'sub-1': 'running', 'sub-2': 'inactive' },
    });
    const info = await readRunningSubagents({ ctx, agent: { id: 'root-1' } });
    assert.equal(info.running, 1, '★ 只有 running 的那个算：' + JSON.stringify(info));
    assert.equal(info.reason, '', '★ 读到了就不该有失败原因');
});

test('★ t10 读取：全部 inactive ⇒ running=0（不冒充等待、也不报错）', async () => {
    const ctx = fakeCtx({
        entries: [{ id: 'sub-1', kind: 'child' }],
        statuses: { 'sub-1': 'inactive' },
    });
    const info = await readRunningSubagents({ ctx, agent: { id: 'root-1' } });
    assert.equal(info.running, 0, '★ 没人跑 ⇒ 0');
});

test('★ t10 读取：diagnostic 行（读不到的分支）跳过，不当成在跑', async () => {
    const ctx = fakeCtx({
        entries: [{ kind: 'diagnostic', id: 'sub-x', reason: 'unsupported' }],
        statuses: { 'sub-x': 'running' },
    });
    const info = await readRunningSubagents({ ctx, agent: { id: 'root-1' } });
    assert.equal(info.running, 0, '★ diagnostic 行不算在跑：' + JSON.stringify(info));
});

test('★ t10 读取：没有子代理服务 / 列表抛错 / 没有活 agent ⇒ running=null（不冒充等待、不抛）', async () => {
    const noService = await readRunningSubagents({ ctx: fakeCtx({ noService: true }), agent: { id: 'root-1' } });
    assert.equal(noService.running, null, '★ 没有服务 ⇒ null（调用方据此按「不算等待」处理）');
    assert.ok(noService.reason !== '', '★ 要写清原因');

    const thrown = await readRunningSubagents({
        ctx: fakeCtx({ throws: true }),
        agent: { id: 'root-1' },
    });
    assert.equal(thrown.running, null, '★ 抛错 ⇒ null');
    assert.ok(thrown.reason !== '', '★ 抛错也要写清原因');

    const noAgent = await readRunningSubagents({ ctx: fakeCtx(), agent: null });
    assert.equal(noAgent.running, null, '★ 没有活 agent ⇒ null');
});


test('★ t13（G-D）：宿主把**树根**也列出来 ⇒ 显式排除（主会话自己在跑不算「有子代理在跑」）', async () => {
    const ctx = fakeCtx({
        entries: [{ id: 'root-1', kind: 'child' }, { id: 'sub-1', kind: 'child' }],
        statuses: { 'root-1': 'running', 'sub-1': 'inactive' },
    });
    const info = await readRunningSubagents({ ctx, agent: { id: 'root-1' } });
    assert.equal(info.running, 0, '★ 树根被排除 ⇒ 没人跑（实测：' + JSON.stringify(info) + '）');
});

// ── 真实接线：经 index.js 的 turn-stopping 入口（provider 异步被 await） ──────

/** 造一个只够挂插件的假 ctx（带子代理树 + agents 两个服务）。 */
function wiringCtx({ statuses = {}, entries = [], rootId = 'root-1' } = {}) {
    const handlers = new Map();
    const services = {
        subagents: {
            rootOf: () => ({ id: rootId }),
            listDescendants: async () => entries,
        },
        agents: {
            get: (id) => (statuses[id] ? { id, status: statuses[id] } : null),
        },
    };
    const ctx = {
        logger: { info() {}, warn() {}, debug() {}, error() {} },
        provide: () => {},
        inject: (_deps, cb) => cb({
            tools: { register: () => () => {}, guard: () => () => {} },
            effect: () => {},
        }),
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
        reflect: { get: (name) => services[name] ?? null },
        get: (name) => services[name] ?? null,
    };
    return { ctx, handlers };
}

/** 读运行层的审计文件（kind=idle 那一行）。 */
function readIdleAudit(stateDir) {
    const file = path.join(stateDir, 'sentinel', 'audit.jsonl');
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line));
}


// ════════════════════════════════════════════════════════════════════════════
// ★★ 等待态：不判空转、不提示、不拦截（goal_ask 卡提示已移出空转，2026-12-19 方案模块 3.3）
// ════════════════════════════════════════════════════════════════════════════

test('★ t13（G-A）：等待态 ⇒ 不注入任何空转提示、不耗策略状态、不产出旧 ask 卡字段', async () => {
    const { createDetectRuntime } = await import('../src/detect-runtime.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-wait-nocard-'));
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    const runtime = createDetectRuntime({
        stateDir: dir,
        now: () => 1_700_000_000_000,
        logger,
        rhythm: 'r3-hint2-stop5',
        idleEnabled: true,
    });
    try {
        const rows = [];
        for (let turnNo = 1; turnNo <= 3; turnNo += 1) {
            runtime.onUserMessage({ sessionId: 's1', turn: turnNo, decision: { messages: [] } });
            // ★ 这一回合**整回合都没推进**（4 次失败的工具调用 + 没有正文）⇒ 即使燃烧率高，
            //   等待态也由层1 豁免。
            for (let i = 0; i < 4; i += 1) {
                runtime.onToolCall(
                    { sessionId: 's1', name: 'ops_grep', args: { pattern: 'x' } },
                    { content: '同样的报错', isError: true },
                );
            }
            // ★ 这一回合处在**等待态**（子代理在跑）⇒ 内核第 1 层判 waiting。
            const decision = runtime.onTurnEnd(
                { sessionId: 's1', turn: { id: String(turnNo) } },
                { runningSubagents: 1 },
            );
            rows.push({
                verdict: String(decision?.idle?.verdict?.verdict ?? ''),
                text: String(decision?.text ?? ''),
                hasAskCard: Object.prototype.hasOwnProperty.call(decision?.idle ?? {}, 'askCardText'),
                action: String(decision?.idle?.action ?? ''),
            });
        }
        for (const row of rows) {
            assert.equal(row.verdict, 'waiting', '★ 这一回合是等待态：' + row.verdict);
            assert.equal(row.hasAskCard, false, '★ 不再有旧 ask 卡提示字段');
            assert.equal(row.text, '', '★ 等待态不注入任何东西（不提示、不拦截）');
            assert.equal(row.action, 'continue', '★ 等待态不提示、不拦截');
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ t13（G-A，判别力）：先 waiting 若干回合 → 再真正空转 ⇒ 等待期不耗空转提示额度，提示按 detectFrom 从第3次判空转才给', async () => {
    const { createDetectRuntime } = await import('../src/detect-runtime.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-wait-then-idle-'));
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    const runtime = createDetectRuntime({
        stateDir: dir,
        now: () => 1_700_000_000_000,
        logger,
        rhythm: 'r3-hint2-stop5',
        idleEnabled: true,
    });
    try {
        const rows = [];
        // ① 前 3 回合：**等待态**（子代理在跑）⇒ 不提示、不拦截、不消耗空转提示额度。
        //    ★ 这一段用**整回合都没推进**的形态（失败的工具调用）⇒ 等待期也积攒无推进轮。
        for (let turnNo = 1; turnNo <= 3; turnNo += 1) {
            runtime.onUserMessage({ sessionId: 's1', turn: turnNo, decision: { messages: [] } });
            for (let i = 0; i < 4; i += 1) {
                runtime.onToolCall(
                    { sessionId: 's1', name: 'ops_grep', args: { pattern: 'x' } },
                    { content: '同样的报错', isError: true },
                );
            }
            const decision = runtime.onTurnEnd(
                { sessionId: 's1', turn: { id: String(turnNo) } },
                { runningSubagents: 1 },
            );
            rows.push({
                turnNo,
                verdict: String(decision?.idle?.verdict?.verdict ?? ''),
                action: String(decision?.idle?.action ?? ''),
                text: String(decision?.text ?? ''),
            });
        }
        for (const row of rows) {
            assert.equal(row.verdict, 'waiting', '★ 前 3 回合是等待态');
            assert.equal(row.action, 'continue', '★ 等待态不提示、不拦截');
            assert.equal(row.text, '', '★ 等待期不注入任何东西：' + row.text);
        }
        // ② 之后：子代理跑完了 ⇒ 层4 多窗口燃烧率为 1 ⇒ 真正空转；
        //    默认档 detectFrom=3 ⇒ 第 1、2 次判空转只 continue，第 3 次提示①、第 4 次提示②、第 5 次 stop。
        for (let turnNo = 4; turnNo <= 8; turnNo += 1) {
            runtime.onUserMessage({ sessionId: 's1', turn: turnNo, decision: { messages: [] } });
            for (let i = 0; i < 4; i += 1) {
                runtime.onToolCall(
                    { sessionId: 's1', name: 'ops_grep', args: { pattern: 'x' } },
                    { content: '同样的报错', isError: true },
                );
            }
            const decision = runtime.onTurnEnd({ sessionId: 's1', turn: { id: String(turnNo) } });
            rows.push({
                turnNo,
                verdict: String(decision?.idle?.verdict?.verdict ?? ''),
                layer: Number(decision?.idle?.verdict?.layer ?? -1),
                action: String(decision?.idle?.action ?? ''),
                text: String(decision?.text ?? ''),
                stop: decision?.idle?.stop === true,
            });
        }
        assert.deepEqual(rows.slice(3).map((r) => r.verdict), ['idle', 'idle', 'idle', 'idle', 'idle'], '★ 第4..8回合是真空转（层4）');
        assert.deepEqual(rows.slice(3).map((r) => r.layer), [4, 4, 4, 4, 4], '★★ 真空转由层4 判出（旧层3 已删）');
        assert.deepEqual(rows.slice(3).map((r) => r.action), ['remind', 'continue', 'continue', 'continue', 'continue'], '★★ v4：同一连续 idle 段只在第一回合 remind 一次，后续 continue（不再升级/停轮）');
        assert.equal(rows[3].text, idleSoftText(), '★ 第一次判空转送 v4 空转软提示原文：' + rows[3].text);
        assert.ok(rows.slice(4).every((r) => r.text === ''), '★ 同段后续回合不再重复提醒');
        assert.ok(rows.slice(3).every((r) => r.stop === false), '★ 空转永不停轮（没有 stop）');
        assert.equal(rows[3].text, idleSoftText(), '★★ 空转软提示已改写：区分换思路与用 goal_ask 挂起并停手等回复');
        assert.ok(rows[3].text.includes('goal_ask(action:"ask")'), '★★ 指导挂起问题的句子在空转软提示里（不是旧 ask 卡字段）');
        assert.ok(rows.slice(4).every((r) => r.text === ''), '★★ 同段后续回合不再重复注入任何提示');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});


// ════════════════════════════════════════════════════════════════════════════
// ★★ t16（真机发现 H）：**只有树根会话**才采用「子代理 running ⇒ 等待」
// ════════════════════════════════════════════════════════════════════════════
//
// ★ 病根：rootOf(agent) 对**成员会话**也返回**整个团队的树根**（主会话），
//   而 listDescendants(root.id) 会把**该成员的兄弟以及它自己**都列出来；
//   成员执行回合时**它自己**的 status 也是 'running' ⇒ 成员会话每次收尾都看到
//   「还有 N 个子代理正在跑」⇒ **永远 waiting** ⇒ 它自己的空转判定被完全压制
//   （真机读数：新成员会话 turn 1 判 waiting，第 1 次提示没给出去）。

test('★ t16（H）：非根会话（成员 / 子代理）⇒ 不采用「子代理在跑 ⇒ 等待」这条', async () => {
    // ★ 假 ctx：rootOf 返回**别的**根（主会话），后代列表里含**自己**（running）与**兄弟**（running）。
    const ctx = fakeCtx({
        rootId: 'root-1',
        entries: [{ id: 'member-1', kind: 'child' }, { id: 'sibling-1', kind: 'child' }],
        statuses: { 'member-1': 'running', 'sibling-1': 'running' },
    });
    const info = await readRunningSubagents({ ctx, agent: { id: 'member-1' }, sessionId: 'member-1' });
    assert.equal(info.running, null, '★ 非根会话不采用这个来源（不判等待）：' + JSON.stringify(info));
    assert.ok(info.reason !== '', '★ 要写清原因');
    assert.ok(info.reason.includes('根'), '★ 原因要说清「不是树根」：' + info.reason);
});

test('★ t16（H）：树根会话仍然采用（有 running 后代 ⇒ running>0）', async () => {
    const ctx = fakeCtx({
        rootId: 'root-1',
        entries: [{ id: 'sub-1', kind: 'child' }],
        statuses: { 'sub-1': 'running' },
    });
    const info = await readRunningSubagents({ ctx, agent: { id: 'root-1' }, sessionId: 'root-1' });
    assert.equal(info.running, 1, '★ 树根会话照旧采用：' + JSON.stringify(info));
    assert.equal(info.reason, '', '★ 读到了就不该有失败原因');
});

test('★ t16（H）：树根会话的后代全 inactive ⇒ running=0（恢复判定）', async () => {
    const ctx = fakeCtx({
        rootId: 'root-1',
        entries: [{ id: 'sub-1', kind: 'child' }],
        statuses: { 'sub-1': 'inactive' },
    });
    const info = await readRunningSubagents({ ctx, agent: { id: 'root-1' }, sessionId: 'root-1' });
    assert.equal(info.running, 0, '★ 没人跑 ⇒ 0（恢复判定）：' + JSON.stringify(info));
});

test('★ t16（H）：agent 对象没暴露 id 时用**会话 id**兜底（根会话仍被认出来）', async () => {
    const ctx = fakeCtx({
        rootId: 'root-1',
        entries: [{ id: 'sub-1', kind: 'child' }],
        statuses: { 'sub-1': 'running' },
    });
    // ★ agent 对象没有 id（只有 session）⇒ 靠 sessionId 兜底判定「是不是根」。
    const info = await readRunningSubagents({ ctx, agent: {}, sessionId: 'root-1' });
    assert.equal(info.running, 1, '★ 根会话被认出来：' + JSON.stringify(info));
});

test('★ t16（H，判别力）：非根会话（自己 + 兄弟都在跑）⇒ **不判 waiting**，该判空转时正常判 idle', async () => {
    const { createDetectRuntime } = await import('../src/detect-runtime.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-member-turn-'));
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    const runtime = createDetectRuntime({
        stateDir: dir,
        now: () => 1_700_000_000_000,
        logger,
        rhythm: 'r3-hint2-stop5',
        idleEnabled: true,
    });
    try {
        const rows = [];
        // ★ 2026-12-19：旧层3 已删，改用「每回合 4 次失败调用」攒无推进轮 ⇒ 第 2 回合长窗 8 轮填满、
        //   由层4 判空转；默认档 detectFrom=3 ⇒ 第 4 回合（第 3 次连续判空转）给第一次提示。
        for (let turnNo = 1; turnNo <= 4; turnNo += 1) {
            runtime.onUserMessage({ sessionId: 'member-1', turn: turnNo, decision: { messages: [] } });
            for (let i = 0; i < 4; i += 1) {
                runtime.onToolCall(
                    { sessionId: 'member-1', name: 'ops_grep', args: { pattern: 'x' } },
                    { content: '同样的报错', isError: true },
                );
            }
            // ★ 这一回合**成员会话自己 + 兄弟**都在跑 ⇒ 真机上这里会判 waiting（把空转判定整个压掉）。
            //   ★ 这个数**经 readRunningSubagents 算**（不写死）⇒ 走的就是「仅树根才采用」那道门：
            //   修好之后非根会话拿到 null ⇒ 照原样走层4 ⇒ 正常判 idle、照常给提示；
            //   旧代码（没有那道门）这里会拿到 2 ⇒ 判 waiting ⇒ 这条用例必红。
            const memberCtx = fakeCtx({
                rootId: 'root-1',
                entries: [{ id: 'member-1', kind: 'child' }, { id: 'sibling-1', kind: 'child' }],
                statuses: { 'member-1': 'running', 'sibling-1': 'running' },
            });
            const memberInfo = await readRunningSubagents({
                ctx: memberCtx,
                agent: { id: 'member-1' },
                sessionId: 'member-1',
            });
            const decision = runtime.onTurnEnd(
                { sessionId: 'member-1', turn: { id: String(turnNo) } },
                { runningSubagents: memberInfo.running },
            );
            rows.push({
                verdict: String(decision?.idle?.verdict?.verdict ?? ''),
                layer: Number(decision?.idle?.verdict?.layer ?? -1),
                action: String(decision?.idle?.action ?? ''),
                text: String(decision?.text ?? ''),
            });
        }
        assert.ok(rows.every((r) => r.verdict !== 'waiting'), '★★ 成员会话不被自己/兄弟的 running 压成 waiting：' + JSON.stringify(rows));
        assert.equal(rows[3].verdict, 'idle', '★ 成员会话照常判空转：' + rows[3].verdict);
        assert.equal(rows[3].layer, 4, '★ 由层4 判出（旧层3 已删）');
        const reminded = rows.filter((r) => r.action === 'remind');
        assert.equal(reminded.length, 1, '★ v4 这一连续空转段只产一次软提醒：' + JSON.stringify(rows));
        assert.equal(reminded[0].text, idleSoftText(), '★ 送出的就是 v4 空转软提示原文');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ t10 真实接线：经 turn-stopping ⇒ 子代理在跑时判「等待」，不提示不拦截', async () => {
    const { apply } = await import('../src/index.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-subagent-wiring-'));
    try {
        const { ctx, handlers } = wiringCtx({
            entries: [{ id: 'sub-1', kind: 'child' }],
            statuses: { 'sub-1': 'running' },
        });
        apply(ctx, { stateDir: dir });
        const turnStopping = handlers.get('agent/turn-stopping');
        const pre = handlers.get('agent/pre-step');
        assert.equal(typeof turnStopping, 'function', '★ turn-stopping 必须注册');
        assert.equal(typeof pre, 'function', '★ pre-step 必须注册');
        const sid = 'root-1';
        // ★ 先走一次 pre-step（**开一个回合**）⇒ 采集层才有这一回合可判。
        await pre(
            { agent: { session: { id: sid } }, turn: 1, messages: [], step: 1 },
            async () => ({ messages: [{ role: 'user', content: [{ type: 'text', text: '继续' }] }] }),
        );
        const payload = {
            agent: { id: sid, session: { id: sid } },
            turn: { id: 'turn-1' },
            messages: [],
        };
        await turnStopping(payload);
        await new Promise((resolve) => setTimeout(resolve, 300));
        const idleLines = readIdleAudit(dir).filter((line) => line.kind === 'idle');
        assert.ok(idleLines.length > 0, '★ 要有 idle 那一行审计');
        assert.equal(idleLines.at(-1).verdict, 'waiting', '★ 子代理在跑 ⇒ 判等待');
        assert.equal(idleLines.at(-1).action, 'none', '★ 等待态不产出提醒（v4 审计动作 = none，不再有 continue/hint/stop）');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});


test('★ t16（H，真实接线）：**成员会话**（rootOf 返回主会话）⇒ 不判 waiting、不被兄弟的 running 压制', async () => {
    const { apply } = await import('../src/index.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-member-wiring-'));
    try {
        const { ctx, handlers } = wiringCtx({
            rootId: 'root-1',
            entries: [{ id: 'member-1', kind: 'child' }, { id: 'sibling-1', kind: 'child' }],
            statuses: { 'member-1': 'running', 'sibling-1': 'running' },
        });
        apply(ctx, { stateDir: dir });
        const turnStopping = handlers.get('agent/turn-stopping');
        const pre = handlers.get('agent/pre-step');
        const sid = 'member-1';
        await pre(
            { agent: { session: { id: sid } }, turn: 1, messages: [], step: 1 },
            async () => ({ messages: [{ role: 'user', content: [{ type: 'text', text: '继续' }] }] }),
        );
        await turnStopping({
            agent: { id: sid, session: { id: sid } },
            turn: { id: 'turn-1' },
            messages: [],
        });
        await new Promise((resolve) => setTimeout(resolve, 300));
        const idleLines = readIdleAudit(dir).filter((line) => line.kind === 'idle');
        assert.ok(idleLines.length > 0, '★ 要有 idle 那一行审计');
        assert.notEqual(idleLines.at(-1).verdict, 'waiting', '★ 成员会话不判等待（不被自己/兄弟的 running 压制）');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ════════════════════════════════════════════════════════════════════════════
// ★★ t28（用户纠正，判别力）：派活工具刚调用、但宿主接口没人 running
//    ⇒ 不算等待、当轮即可判空转（改回旧逻辑必红）
// ════════════════════════════════════════════════════════════════════════════

test('★★ t28 判别力（运行层）：这轮刚调了派活类工具，但宿主运行态 runningSubagents=0 ⇒ 不 waiting，当轮就判空转并给提示', async () => {
    const { createDetectRuntime } = await import('../src/detect-runtime.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-t28-no-window-'));
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    const runtime = createDetectRuntime({
        stateDir: dir,
        now: () => 1_700_000_000_000,
        logger,
        rhythm: 'r3-hint2-stop5',
        idleEnabled: true,
    });
    try {
        const rows = [];
        for (let turnNo = 1; turnNo <= 4; turnNo += 1) {
            runtime.onUserMessage({ sessionId: 's1', turn: turnNo, decision: { messages: [] } });
            // ★ 每一轮都调「团队派活类」工具（同名同参同结果）—— 旧逻辑：最近窗口内有派活调用
            //   ⇒ 层1 waiting ⇒ 不判空转、不给提示；t28：等待只认宿主运行态，这里 runningSubagents=0 ⇒ 不等待。
            runtime.onToolCall(
                { sessionId: 's1', name: 'agent_teams_create_task', args: { title: '派活' } },
                { content: '已创建任务 t1' },
            );
            // ★ 同时有 4 次失败的同一非派活动作（无推进轮）⇒ 攒够长窗 8 轮后由层4 多窗口燃烧率判空转。
            //   （旧层3 的同错/同观察证据已删除，这里只靠层4。）
            for (let i = 0; i < 4; i += 1) {
                runtime.onToolCall(
                    { sessionId: 's1', name: 'ops_read', args: { path: 'a.txt' } },
                    { content: '同样的报错', isError: true },
                );
            }
            const decision = runtime.onTurnEnd(
                { sessionId: 's1', turn: { id: String(turnNo) } },
                { runningSubagents: 0 },
            );
            rows.push({
                turnNo,
                verdict: String(decision?.idle?.verdict?.verdict ?? ''),
                layer: Number(decision?.idle?.verdict?.layer ?? 0),
                action: String(decision?.idle?.action ?? ''),
                text: String(decision?.text ?? ''),
                stop: decision?.idle?.stop === true,
            });
        }
        const last = rows[rows.length - 1];
        assert.equal(last.verdict, 'idle', '★★ 派活后没有子代理在跑 ⇒ 不 waiting，当轮即可判空转：' + JSON.stringify(rows));
        assert.equal(last.layer, 4, '★★ 走的是层4（多窗口燃烧率），不是等待态层1 / 旧层3');
        const reminded = rows.filter((r) => r.action === 'remind');
        assert.equal(reminded.length, 1, '★★ v4：这一连续空转段只提醒一次：' + JSON.stringify(rows));
        assert.equal(reminded[0].text, idleSoftText(), '★★ 提醒就是 v4 空转软提示原文：' + reminded[0].text);
        assert.ok(rows.every((r) => r.stop !== true), '★★ 空转永不停轮');
        assert.ok(rows.every((r) => r.verdict !== 'waiting' && r.layer !== 1), '★★ 四轮里没有一轮是等待态');
        // ★★ t32 / F2（t30 复审）：审计是**异步**落盘的 —— 必须先 flush，再断言真的读到了审计行且不含旧措辞。
        await runtime.flushAudit();
        const idleLines = readIdleAudit(dir).filter((line) => line.kind === 'idle');
        assert.ok(idleLines.length >= 4, '★★ 审计必须真的读得到（先 flush 再断言，避免空断言）：' + idleLines.length);
        const raw = JSON.stringify(idleLines);
        assert.ok(raw.includes('燃烧率'), '★★ 审计里确实有层4 的证据（证明读到的是这一次判定的行）');
        assert.ok(!raw.includes('同一动作→同一观察'), '★★ 审计 evidence 不许再出现旧层3 证据');
        assert.ok(!raw.includes('派活类调用'), '★★ 审计 evidence 不许再出现「最近 N 分钟内有团队派活类调用」');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ t32 / F3（t30 复审；2026-12-19 更新）：反复用同一个派活类工具（同名同参同结果）⇒ 每轮都算推进、不判空转（不许误报）', async () => {
    const { createDetectRuntime } = await import('../src/detect-runtime.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-t32-f3-'));
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    const runtime = createDetectRuntime({
        stateDir: dir,
        now: () => 1_700_000_000_000,
        logger,
        rhythm: 'r3-hint2-stop5',
        idleEnabled: true,
    });
    try {
        const rows = [];
        for (let turnNo = 1; turnNo <= 5; turnNo += 1) {
            runtime.onUserMessage({ sessionId: 's1', turn: turnNo, decision: { messages: [] } });
            // ★ 只有派活类工具：同名同参同结果，每轮都调（派活 = 推进 ⇒ 燃烧率 0 ⇒ 不判空转）。
            runtime.onToolCall(
                { sessionId: 's1', name: 'agent_teams_create_task', args: { title: '派活' } },
                { content: '已创建任务 t1' },
            );
            const decision = runtime.onTurnEnd(
                { sessionId: 's1', turn: { id: String(turnNo) } },
                { runningSubagents: 0 },
            );
            rows.push({
                verdict: String(decision?.idle?.verdict?.verdict ?? ''),
                layer: Number(decision?.idle?.verdict?.layer ?? 0),
                burnRate: Number(decision?.idle?.verdict?.burnRate ?? 0),
                text: String(decision?.text ?? ''),
            });
        }
        for (const row of rows) {
            assert.notEqual(row.verdict, 'waiting', '★ 没人 running ⇒ 不等待');
            assert.notEqual(row.verdict, 'idle', '★★ 重复派活每轮都算推进 ⇒ 不判空转：' + JSON.stringify(rows));
            assert.equal(row.burnRate, 0, '★ 燃烧率 0（派活算推进）');
            assert.equal(row.text, '', '★ 也不许产出任何空转提示');
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ t28 真实接线：宿主接口报 running ⇒ 判等待（不提示不拦截），审计证据只说「还有 N 个子代理正在跑」', async () => {
    const { apply } = await import('../src/index.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-t28-running-evidence-'));
    try {
        const { ctx, handlers } = wiringCtx({
            entries: [{ id: 'sub-1', kind: 'child' }, { id: 'sub-2', kind: 'child' }],
            statuses: { 'sub-1': 'running', 'sub-2': 'completed' },
        });
        apply(ctx, { stateDir: dir });
        const turnStopping = handlers.get('agent/turn-stopping');
        const pre = handlers.get('agent/pre-step');
        const sid = 'root-1';
        // ★ 真正让它 waiting 的是宿主运行态：sub-1 running、sub-2 completed（completed 不算 running）。
        await pre(
            { agent: { session: { id: sid } }, turn: 1, messages: [], step: 1 },
            async () => ({ messages: [{ role: 'user', content: [{ type: 'text', text: '继续' }] }] }),
        );
        await turnStopping({
            agent: { id: sid, session: { id: sid } },
            turn: { id: 'turn-1' },
            messages: [],
        });
        await new Promise((resolve) => setTimeout(resolve, 300));
        const idleLines = readIdleAudit(dir).filter((line) => line.kind === 'idle');
        assert.ok(idleLines.length > 0, '★ 要有 idle 那一行审计');
        const lastIdle = idleLines.at(-1);
        assert.equal(lastIdle.verdict, 'waiting', '★★ 宿主接口报有子代理 running ⇒ 判等待');
        assert.equal(lastIdle.action, 'none', '★ 等待态不产出提醒（v4 审计动作 = none）');
        assert.deepEqual(lastIdle.evidence, ['还有 1 个子代理正在跑'], '★★ 等待证据只来自宿主运行态（只数 running 的）');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ t10 真实接线：没有子代理在跑 ⇒ 不判等待（回到正常判定）', async () => {
    const { apply } = await import('../src/index.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-subagent-wiring2-'));
    try {
        const { ctx, handlers } = wiringCtx({
            entries: [{ id: 'sub-1', kind: 'child' }],
            statuses: { 'sub-1': 'inactive' },
        });
        apply(ctx, { stateDir: dir });
        const turnStopping = handlers.get('agent/turn-stopping');
        const pre = handlers.get('agent/pre-step');
        const sid = 'root-1';
        await pre(
            { agent: { session: { id: sid } }, turn: 1, messages: [], step: 1 },
            async () => ({ messages: [{ role: 'user', content: [{ type: 'text', text: '继续' }] }] }),
        );
        await turnStopping({
            agent: { id: sid, session: { id: sid } },
            turn: { id: 'turn-1' },
            messages: [],
        });
        await new Promise((resolve) => setTimeout(resolve, 300));
        const idleLines = readIdleAudit(dir).filter((line) => line.kind === 'idle');
        assert.ok(idleLines.length > 0, '★ 要有 idle 那一行审计');
        assert.notEqual(idleLines.at(-1).verdict, 'waiting', '★ 没人跑 ⇒ 不该判等待');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
