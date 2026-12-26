import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { apply } from '../src/index.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/action-trace.test.mjs' });

/**
 * 动作轨迹采集（2026-11-07 用户拍板「先采数据」）。
 *
 * ★ 背景：用户实测发现「同一个问题修了三四轮也没被轮次控制拦住」。
 *   查下来是因为原判据只看工具报错，而那个会话工具几乎没失败。
 *   调研了 LoopFuse / AgentLoopGuard / LoopBrake / loop-gate / AgentDiff 五个方案，
 *   判据全是「(工具, 参数) 签名重复」，而账本里根本没这个数据。
 *
 * ★ 这一版**只采集不判断**。这条测试证明三件事：
 *   ① 工具调用会被记成 `工具名:指纹`（不记原文）；
 *   ② 每轮结束写一条 `kind: 'action'` 进账本（**落盘**，重启不丢）；
 *   ③ 同一轮不会重复写（按 turn 去重）。
 */

function makeCtx() {
    const handlers = new Map();
    const ctx = {
        logger: { info() {}, warn() {}, debug() {}, error() {} },
        provide: () => {},
        inject: (_deps, cb) => cb({
            tools: { register: () => () => {}, guard: () => () => {} },
            effect: () => {},
        }),
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    return { ctx, handlers };
}

/** 造一次「工具执行」的 execution 对象（pre-execute 收到的形状）。 */
function exec(sessionId, name, args) {
    return { agent: { session: { id: sessionId } }, name, arguments: args };
}

function prePayload(sessionId, turn) {
    return { agent: { session: { id: sessionId } }, turn, messages: [], step: 1 };
}

function readLedger(dir) {
    // ★ S2b：宿主没有 storage-domain 时账本退化成**分片**后端 ——
    //   账本落在 <dir>/ledger/<goalId>.jsonl（一行一条 entry）；
    //   老的整本 <dir>/ledger.json 只在被显式指定时才会出现，这里两种都能读。
    const shardDir = path.join(dir, 'ledger');
    if (fs.existsSync(shardDir)) {
        const out = {};
        for (const name of fs.readdirSync(shardDir)) {
            if (!name.endsWith('.jsonl')) continue;
            let goalId = name.slice(0, -'.jsonl'.length);
            try { goalId = decodeURIComponent(goalId); } catch { /* 保留原名 */ }
            out[goalId] = fs.readFileSync(path.join(shardDir, name), 'utf8')
                .split('\n')
                .filter((line) => line.trim() !== '')
                .map((line) => JSON.parse(line));
        }
        return out;
    }
    const file = path.join(dir, 'ledger.json');
    if (!fs.existsSync(file)) return {};
    return JSON.parse(fs.readFileSync(file, 'utf8'));
}

test('★ 动作轨迹：工具调用会按「工具名:指纹」落进账本（kind=action）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-action-'));
    try {
        const { ctx, handlers } = makeCtx();
        apply(ctx, { stateDir: dir });
        const sessionId = 's-action-e2e';
        const pre = handlers.get('tools/pre-execute');
        const step = handlers.get('agent/pre-step');
        const decision = { messages: [] };

        // 第 1 轮：改了 a.js、跑了一条命令
        await pre(exec(sessionId, 'write', { file_path: 'src/a.js', content: 'x' }), async () => ({ kind: 'allow' }));
        await pre(exec(sessionId, 'pwsh', { command: 'node --test test/a.test.mjs' }), async () => ({ kind: 'allow' }));
        await step(prePayload(sessionId, 1), async () => decision);

        // 第 2 轮：改了 b.js（不同的文件、不同的命令）
        await pre(exec(sessionId, 'write', { file_path: 'src/b.js', content: 'y' }), async () => ({ kind: 'allow' }));
        await pre(exec(sessionId, 'pwsh', { command: 'node --test test/b.test.mjs' }), async () => ({ kind: 'allow' }));
        await step(prePayload(sessionId, 2), async () => decision);

        const ledger = readLedger(dir);
        const actions = (ledger[sessionId] ?? []).filter((e) => e.kind === 'action');
        assert.equal(actions.length, 2, '★ 每轮一条 action 记录');

        // ① 记的是「工具名:指纹」，不是原文
        const first = actions[0];
        assert.equal(first.turn, 1);
        assert.ok(Array.isArray(first.tools) && first.tools.length === 2, '★ 第 1 轮两种工具');
        for (const t of first.tools) {
            assert.match(t, /^(write|pwsh):[0-9a-f]{8}$/u, '★ 格式必须是「工具名:8位指纹」');
        }
        // ② 不许把参数原文写进账本
        const dumped = JSON.stringify(ledger[sessionId]);
        assert.ok(!dumped.includes('src/a.js'), '★ 路径原文不许进账本（只留指纹）');
        assert.ok(!dumped.includes('node --test'), '★ 命令原文不许进账本');

        // ③ 同一轮重复 pre-step 不会重复写
        await step(prePayload(sessionId, 1), async () => decision);
        const again = readLedger(dir)[sessionId].filter((e) => e.kind === 'action');
        assert.equal(again.length, 2, '★ 同一轮只写一条');

        // ④ 第 2 轮的签名与第 1 轮不同（不同文件、不同命令）
        assert.notDeepEqual(actions[0].tools, actions[1].tools, '★ 不同动作要有不同指纹');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
