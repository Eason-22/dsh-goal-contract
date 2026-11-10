/**
 * ★★ t55：合并闸 / 占用看板 / 文案可照抄。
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
import { SETTLE_ALLOWED_KEYS } from '../src/tools.js';
import { readLocksPayload } from '../src/state-route.js';

/** 造一个能挂 handler 的假 ctx（和 lock-conflict.test.mjs 同一套写法）。 */
function makeHarness(stateDir) {
    const handlers = new Map();
    apply({
        logger: { info() {}, warn() {}, debug() {}, error() {} },
        provide: () => {},
        inject: (_deps, cb) => cb({
            tools: { register: () => () => {}, guard: () => () => {} },
            effect: () => {},
        }),
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    }, { stateDir });
    return handlers;
}

test('★★★ t55 文案：ackGateNextStep 的示例必须是**真实签名**（只有 reason）', () => {
    const text = ackGateNextStep();
    assert.match(text, /goal_ack\(\{ reason: "已理解用户这一轮的诉求，按这个口径继续" \}\)/u,
        '★ 必须给真实签名：只有 reason 一个必填参数');
    // ★ 上一版的死错：goalId / note 这两个参数在真实工具里根本不存在，照抄必然失败。
    assert.equal(/goalId/u.test(text), false, '★ 不许再出现不存在的 goalId');
    assert.equal(/\bnote:/u.test(text), false, '★ 不许再出现不存在的 note 参数');
    // ★ 自相矛盾的措辞必须删掉：这道闸会真的拒绝。
    assert.equal(/仅提示，不拦截/u.test(text), false, '★ 不许再写「仅提示、不拦截」');
    assert.equal(/照常执行/u.test(text), false, '★ 不许再写「照常执行」');
    // 对照组：别的工具签名长什么样（防止有人凭印象改）。
    assert.deepEqual(SETTLE_ALLOWED_KEYS, ['id', 'how', 'why']);
});

test('★★★ t55 合并闸：一条命令 —— goal_board_claim 同时对账 + 查看板 + 登记占用', () => {
    assert.equal(BOARD_CLAIM_TOOL_NAME, 'goal_board_claim');
    const text = boardGateNextStep({ tool: 'write' });
    assert.match(text, /goal_board_claim\(\{ repo: "<仓库绝对路径>", scope: \["<你要动的文件或目录>"\] \}\)/u,
        '★ 只能给这一条命令，且参数齐全能照抄');
    assert.match(text, /一条命令同时完成对账 \+ 看板 \+ 登记占用/u, '要说清「一条就够」');
    // ★ 只说一个动作：不许再把 goal_ack 和看板拆成两条让人做。
    assert.equal(/goal_ack\(/u.test(text), false, '★ 合并闸的提示里不许再要求另调 goal_ack');
    // ★ 对账闸本身已安全降级（`judgeAckGate` 恒返回 null），所以这里只核对「名单没被悄悄改长」；
    //   合并闸工具能否被拦由闸自身决定，不靠名单。
    assert.equal(ACK_GATE_PASS_TOOLS.includes('goal_ack'), true, 'goal_ack 必须在放行名单里');
});

test('★★ t55 多会话才拦：单会话必须完全无感', () => {
    assert.equal(BOARD_GATE_MIN_ACTIVE_SESSIONS, 2);
    assert.equal(shouldEnforceBoardGate({ activeSessions: 1 }), false, '★ 单会话不许拦');
    assert.equal(shouldEnforceBoardGate({ activeSessions: 0 }), false);
    assert.equal(shouldEnforceBoardGate({ activeSessions: 2 }), true, '多会话同时活动才启用');
    assert.equal(shouldEnforceBoardGate({}), false, '拿不到活跃数就按不拦处理（不误伤）');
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
        assert.equal(readLocksPayload().waiting.length >= 1, true, '★ 但观察记录要在（看板上看得见有人在等）');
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

        // ① 派活那一刻自动登记（不需要人再记一笔）。
        await send('agent_teams_create_task', { task_id: 't-auto-1', inScope: ['src/a.js', 'src/b.js'] });
        const afterCreate = readLocksPayload();
        assert.equal(
            afterCreate.activeHolds.some((hold) => hold.taskId === 't-auto-1'),
            true,
            '★ create_task 带 inScope 必须自动登记占用（看板上看得见）',
        );
        // ② 任务终结 → 自动清除。
        await send('agent_teams_update_task', { task_id: 't-auto-1', status: 'completed' });
        assert.equal(
            readLocksPayload().activeHolds.some((hold) => hold.taskId === 't-auto-1'),
            false,
            '★ 任务终结必须自动清除，不许残留在看板上',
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
