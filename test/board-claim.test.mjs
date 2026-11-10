/**
 * ★★ t55 / t56：合并闸（占用看板）+ 文案可照抄 + 写锁改观察。
 *
 * 用户原话（口径来源）：
 *   ①「锁的方案可以不用了，就用这套主代理干活/派活前先看占用面板吧，然后每次干活/派活也要在
 *      占用面板记一笔，干完还得记得清掉。」
 *   ②「能不能优化下？里面有什么自动化的空间吗？」
 *   ③「最好合并 goal_ack…我经常看到 goal_ack 反复试了几次才搞对。」
 *
 * 本文件的验收重点：**提示里的命令必须真能照抄成功**（上一版写的是 `goal_ack({goalId, note})`，
 * 那个签名根本不存在 —— 这就是「试几次才搞对」的直接原因）。
 */
import '../src/ledger.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { apply } from '../src/index.js';
import {
    ACK_GATE_PASS_TOOLS,
    BOARD_CLAIM_TOOL_NAME,
    BOARD_GATE_MIN_ACTIVE_SESSIONS,
    ackGateNextStep,
    boardGateNextStep,
    shouldEnforceBoardGate,
} from '../src/rules.js';
import {
    SETTLE_ALLOWED_KEYS,
    buildGoalToolDefinitions,
    readBoardClaims,
    registerBoardClaim,
    releaseBoardClaim,
} from '../src/tools.js';
import { readLocksPayload } from '../src/state-route.js';

/** 造一个能挂 handler 的假 ctx（和 lock-conflict.test.mjs 同一套写法）。
 *  ★ t56：顺便把 `tools.register` 收到的定义收集起来 —— 这是「工具表里真实可调」的证据来源。
 */
function makeHarness(stateDir) {
    const handlers = new Map();
    const registered = [];
    apply({
        logger: { info() {}, warn() {}, debug() {}, error() {} },
        provide: () => {},
        inject: (_deps, cb) => cb({
            tools: {
                register: (definition) => { registered.push(definition); return () => {}; },
                guard: () => () => {},
            },
            effect: () => {},
        }),
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    }, { stateDir });
    // ★ 让老调用点（handlers.get(...)）继续能用，同时把注册到的定义挂在同一个对象上。
    handlers.registered = registered;
    return handlers;
}

test('★★★ t55 文案：ackGateNextStep 的示例必须是**真实签名**（只有 reason）', () => {
    const text = ackGateNextStep();
    assert.match(text, /goal_ack\(\{ reason: "已理解用户这一轮的诉求，按这个口径继续" \}\)/u,
        '★ 必须给真实签名：只有 reason 一个必填参数');
    assert.equal(/goalId/u.test(text), false, '★ 不许再出现不存在的 goalId');
    assert.equal(/\bnote:/u.test(text), false, '★ 不许再出现不存在的 note 参数');
    assert.equal(/仅提示，不拦截/u.test(text), false, '★ 不许再写「仅提示、不拦截」');
    assert.equal(/照常执行/u.test(text), false, '★ 不许再写「照常执行」');
    assert.deepEqual(SETTLE_ALLOWED_KEYS, ['id', 'how', 'why'], '（对照组：别的工具签名长什么样）');
});

test('★★★ t55/t56 合并闸文案：一条命令，参数齐全，能照抄成功', () => {
    assert.equal(BOARD_CLAIM_TOOL_NAME, 'goal_board_claim');
    const text = boardGateNextStep({ tool: 'write' });
    assert.match(text, /goal_board_claim\(\{ repo: "<仓库绝对路径>", scope: \["<你要动的文件或目录>"\] \}\)/u,
        '★ 只能给这一条命令，且参数齐全能照抄');
    assert.match(text, /一条命令同时完成对账 \+ 看板 \+ 登记占用/u, '要说清「一条就够」');
    assert.equal(/goal_ack\(/u.test(text), false, '★ 合并闸的提示里不许再要求另调 goal_ack');
    assert.equal(ACK_GATE_PASS_TOOLS.includes('goal_ack'), true, 'goal_ack 必须在放行名单里');
});

test('★★ t55 多会话才拦：单会话必须完全无感', () => {
    assert.equal(BOARD_GATE_MIN_ACTIVE_SESSIONS, 2);
    assert.equal(shouldEnforceBoardGate({ activeSessions: 1 }), false, '★ 单会话不许拦');
    assert.equal(shouldEnforceBoardGate({ activeSessions: 0 }), false);
    assert.equal(shouldEnforceBoardGate({ activeSessions: 2 }), true, '多会话同时活动才启用');
    assert.equal(shouldEnforceBoardGate({}), false, '拿不到活跃数就按不拦处理（不误伤）');
});

test('★★★ t56 真实 handler：goal_board_claim 一次调用返回 acked + board + claimed', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-board-tool-'));
    try {
        // ★ 走**真实注册路径**：`apply()` 会把工具定义交给 `ctx.tools.register`，
        //   我把它收集下来直接调 —— 这就是「工具表里真实可调」的证据。
        const { registered } = makeHarness(dir);
        const tool = registered.find((item) => item.name === 'goal_board_claim');
        assert.ok(tool, '★ goal_board_claim 必须被真的注册（否则提示里的命令抄了就报未知工具）');
        // ★ inputSchema 与实现逐字段一致：repo 必填 string、scope 必填 string[]、note 可选 string。
        assert.deepEqual(Object.keys(tool.parameters.properties).sort(), ['note', 'repo', 'scope']);
        assert.deepEqual([...tool.parameters.required].sort(), ['repo', 'scope']);
        assert.equal(tool.parameters.properties.repo.type, 'string');
        assert.equal(tool.parameters.properties.scope.type, 'array');
        assert.equal(tool.parameters.properties.scope.items.type, 'string');
        assert.equal(tool.parameters.properties.note.type, 'string');
        // ★ output 契约必须是 {schema, render}（裸 schema 会让工具静默消失）。
        assert.ok(tool.output && tool.output.schema && typeof tool.output.render === 'function');

        // ★ 按拒绝文案里那条命令**原样**调用一次。
        const result = await tool.execute({ repo: dir, scope: ['src/a.js'] }, { sessionId: 'sess-t56' });
        assert.equal(result.ok, true);
        assert.equal(result.acked, true, '★ 一次调用必须同时完成对账');
        assert.equal(Array.isArray(result.board.occupations), true, '★ 要返回看板');
        assert.equal(result.board.occupations.some((row) => row.sessionId === 'sess-t56'), true, '登记要出现在看板上');
        assert.deepEqual(result.claimed, { repo: dir, scope: ['src/a.js'] }, '★ 要返回登记内容');
        // ★ 调用之后，本会话本轮写调用必须放行。
        const pre = makeHarness(dir).get('tools/pre-execute');
        assert.equal(await pre({
            name: 'write', args: { file_path: path.join(dir, 'after.txt') }, agent: { session: { id: 'sess-t56' } },
        }, async () => undefined), undefined, '★ claim 过之后必须放行');
        releaseBoardClaim('sess-t56');
    } finally {
        releaseBoardClaim('sess-t56');
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t56 看板闸：多会话且未 claim 时拦一次，文案里的命令抄完就放行', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-board-gate-'));
    try {
        const handlers = makeHarness(dir);
        const pre = handlers.get('tools/pre-execute');
        const write = (id) => pre(
            { name: 'write', args: { file_path: path.join(dir, 'x.txt') }, agent: { session: { id } } },
            async () => undefined,
        );

        assert.equal(await write('sess-gate-1'), undefined, '★ activeSessions=1 时必须放行');
        // 让「别的会话」先认领这个占用（走看板登记这条线），再让本会话去写同一文件。
        registerBoardClaim('sess-gate-1', dir, ['x.txt']);
        const denied = await write('sess-gate-2');
        assert.equal(denied?.kind, 'deny', '★ 多会话 + 未 claim 要拦');
        assert.match(denied.reason,
            /goal_board_claim\(\{ repo: "<仓库绝对路径>", scope: \["<你要动的文件或目录>"\] \}\)/u,
            '★ 文案里那条命令必须原样可抄');
        assert.match(denied.reason, /一条命令同时完成对账 \+ 看板 \+ 登记占用/u);

        registerBoardClaim('sess-gate-2', dir, ['x.txt']);
        assert.equal(await write('sess-gate-2'), undefined, '★ claim 之后必须放行');
    } finally {
        releaseBoardClaim('sess-gate-1');
        releaseBoardClaim('sess-gate-2');
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ t55 写锁改观察：跨会话写同一文件返回 undefined（只记账，不拒绝）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-board-claim-'));
    try {
        const handlers = makeHarness(dir);
        const pre = handlers.get('tools/pre-execute');
        const target = path.join(dir, 'shared.txt');
        const call = (id) => pre(
            { name: 'write', args: { file_path: target }, agent: { session: { id } } },
            async () => undefined,
        );

        await call('sess-claim-A');
        assert.equal(await call('sess-claim-B'), undefined, '★★ t55：不再 deny（写锁拒绝行为已移除）');
        assert.equal(readLocksPayload().waiting.length >= 1, true, '★ 但观察记录要在');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ t55 自动登记 / 自动清除：create_task 带 inScope 时登记，任务终结即清除', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-board-auto-'));
    try {
        const handlers = makeHarness(dir);
        const pre = handlers.get('tools/pre-execute');
        const send = (name, args, id = 'sess-auto') => pre(
            { name, args, agent: { session: { id, cwd: dir } } },
            async () => undefined,
        );

        await send('agent_teams_create_task', { task_id: 't-auto-1', inScope: ['src/a.js', 'src/b.js'] });
        assert.equal(
            readLocksPayload().activeHolds.some((hold) => hold.taskId === 't-auto-1'),
            true,
            '★ create_task 带 inScope 必须自动登记占用',
        );
        await send('agent_teams_update_task', { task_id: 't-auto-1', status: 'completed' });
        assert.equal(
            readLocksPayload().activeHolds.some((hold) => hold.taskId === 't-auto-1'),
            false,
            '★ 任务终结必须自动清除',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ t55 单会话不拦：只有本会话活动时，写调用一律放行', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-board-single-'));
    try {
        const handlers = makeHarness(dir);
        const pre = handlers.get('tools/pre-execute');
        const write = () => pre({
            name: 'write',
            args: { file_path: path.join(dir, 'a.txt') },
            agent: { session: { id: 'sess-alone' } },
        }, async () => undefined);
        assert.equal(await write(), undefined, '★ 单会话：第一次写放行');
        assert.equal(await write(), undefined, '★ 单会话：同文件再写也放行（必须完全无感）');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
