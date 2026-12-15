/**
 * ★★ 2026-12-15（t10，用户拍板）：空转判定第 1 层「等待态」接上**子代理运行状态**。
 *
 * ★ 要点（用户口径）：
 *   · 「成员还在跑任务，就一直算等待、不判空转」——**看子代理是不是正在跑**，
 *     不看「任务状态」（任务可能永远完不成 ⇒ 卡死的 pending 会永远等）。
 *   · 这条**不受等待预算**（12 轮 / 30 分钟）限制 ⇒ 子代理还在跑就一直等。
 *   · 原来的「10 分钟内有派活调用 ⇒ 等待（受预算约束）」保持不动。
 *   · 读不到 / 抛错 / 超时 ⇒ **不冒充等待**（按其它层判），且不抛穿判定。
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

const NOW = 1_700_000_000_000;

// ── 内核层：runningSubagents > 0 ⇒ waiting（**不受预算限制**） ──────────────

test('★ t10 内核：还有子代理在跑 ⇒ waiting（连续 20 轮 / 过了 40 分钟也照样等）', () => {
    const state = createIdleV2State();
    // ★ 先把等待预算**用光**（连续 12 轮 / 30 分钟前就超了）。
    state.wait = { rounds: 12, startedAt: NOW - 40 * 60_000 };
    const v = detectIdleV2({ now: NOW, rounds: [], state, runningSubagents: 2 });
    assert.equal(v.verdict, 'waiting', '★ 子代理还在跑 ⇒ 一直等（预算用光了也等）');
    assert.equal(v.layer, 1);
    assert.equal(v.idle, false, '★ 等待态不判空转');
    assert.ok(String(v.reason ?? '').includes('子代理'), '★ 理由要说清是「子代理还在跑」：' + String(v.reason ?? ''));
    assert.ok(!String(v.reason ?? '').includes('等待预算已用尽'), '★ 这条不受等待预算限制');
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

// ── 读取层（index.js 的 readRunningSubagents）：认形状、不认名字 ──────────────

/** 造一个只有子代理树 + agents 两个服务的假 ctx。 */
function fakeCtx({ entries = [], statuses = {}, throws = false, noService = false } = {}) {
    const services = {};
    if (!noService) {
        services.subagents = {
            rootOf: () => ({ id: 'root-1' }),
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
function wiringCtx({ statuses = {}, entries = [] } = {}) {
    const handlers = new Map();
    const services = {
        subagents: {
            rootOf: () => ({ id: 'root-1' }),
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
// ★★ t13（G-A）：等待态**不许**注入/消耗那句固定 ask 卡提示
// ════════════════════════════════════════════════════════════════════════════
//
// ★ 病根（t12 复审）：等待态（子代理在跑 / 10 分钟内有派活调用）自己的语义是
//   「不判空转、**不提示、不拦截**」，但那条固定 ask 卡提示照样被算出来并注入，
//   还把「本段给过了」的额度**白白吃掉** ⇒ 等真正空转起来时额度已经没了 ⇒ 那句永远送不出去。

test('★ t13（G-A）：等待态 ⇒ 不注入那句 ask 卡提示、不置「给过了」、不占 hintsUsed', async () => {
    const { createDetectRuntime } = await import('../src/detect-runtime.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-wait-nocard-'));
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    const runtime = createDetectRuntime({
        stateDir: dir,
        mode: 'active',
        now: () => 1_700_000_000_000,
        logger,
        rhythm: 'r3-hint2-stop5',
        idleEnabled: true,
    });
    try {
        const rows = [];
        for (let turnNo = 1; turnNo <= 3; turnNo += 1) {
            runtime.onUserMessage({ sessionId: 's1', turn: turnNo, decision: { messages: [] } });
            // ★ 这一回合**整回合都没推进**（4 次失败的工具调用 + 没有正文）
            //   ⇒ 「连续没推进回合数」会 ≥ 2 ⇒ 旧代码在等待态也会把那句算出来并注入。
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
                askCard: String(decision?.idle?.askCardText ?? ''),
                action: String(decision?.idle?.action ?? ''),
            });
        }
        for (const row of rows) {
            assert.equal(row.verdict, 'waiting', '★ 这一回合是等待态：' + row.verdict);
            assert.equal(row.askCard, '', '★ 等待态不产那句固定提示');
            assert.equal(row.text, '', '★ 等待态不注入任何东西（不提示、不拦截）');
            assert.equal(row.action, 'continue', '★ 等待态不提示、不拦截');
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ t13（G-A，判别力）：先 waiting 若干回合 → 再真正空转 ⇒ 第2次空转那回合的提示里带 ask 卡原文', async () => {
    const { createDetectRuntime } = await import('../src/detect-runtime.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-wait-then-idle-'));
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    const runtime = createDetectRuntime({
        stateDir: dir,
        mode: 'active',
        now: () => 1_700_000_000_000,
        logger,
        rhythm: 'r3-hint2-stop5',
        idleEnabled: true,
    });
    try {
        const rows = [];
        // ① 前 3 回合：**等待态**（子代理在跑）⇒ 那句固定提示既不送、也不吃额度。
        //    ★ 这一段用**整回合都没推进**的形态（失败的工具调用）⇒ 旧代码在等待期就会送出去
        //      （正是 t12 复审 G-A 抓到的那个洞）⇒ 这条用例能判别。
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
                text: String(decision?.text ?? ''),
            });
        }
        for (const row of rows) {
            assert.equal(row.verdict, 'waiting', '★ 前 3 回合是等待态');
            assert.ok(!row.text.includes('goal_ask(action:"ask")'), '★ 等待期不许送那句：' + row.text);
        }
        // ② 之后：子代理跑完了 ⇒ 真正空转（层3：同一动作→同一观察 4 次）⇒ 第1次提示、第2次提示。
        for (let turnNo = 4; turnNo <= 5; turnNo += 1) {
            runtime.onUserMessage({ sessionId: 's1', turn: turnNo, decision: { messages: [] } });
            for (let i = 0; i < 4; i += 1) {
                runtime.onToolCall(
                    { sessionId: 's1', name: 'ops_read', args: { path: 'a.txt' } },
                    { content: '文件内容：42 行' },
                );
            }
            const decision = runtime.onTurnEnd({ sessionId: 's1', turn: { id: String(turnNo) } });
            rows.push({
                turnNo,
                verdict: String(decision?.idle?.verdict?.verdict ?? ''),
                text: String(decision?.text ?? ''),
            });
        }
        assert.equal(rows[3].verdict, 'idle', '★ 第4回合是真空转：' + rows[3].verdict);
        assert.ok(!rows[3].text.includes('goal_ask(action:"ask")'), '★ 第1次提示还不带它');
        assert.ok(
            rows[4].text.includes('goal_ask(action:"ask")'),
            '★★ 等待结束后的真正空转段，第2次提示那条里带上了 ask 卡原文：' + rows[4].text,
        );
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
        assert.equal(idleLines.at(-1).action, 'continue', '★ 等待态不提示、不拦截（动作 = continue）');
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
