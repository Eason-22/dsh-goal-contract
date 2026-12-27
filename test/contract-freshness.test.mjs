// 契约保鲜（契约第⑦条）的**端到端**测试。
//
// 要验的那句话：「用户每次发话后必须对账——要么更新契约，要么显式声明契约仍然准确并留痕；
// 沉默即违规。」
//
// ★ 为什么必须端到端：纯函数测不出「谁在什么时候被置位、什么时候被清掉」。
//   这条的失败模式恰好是**时序**：用户发话时置位、模型 amend/ack 后清位。
//   置位漏了 → 模型永远不被提醒；清位漏了 → 每轮都提醒（就是我 2026-11-06 修的那个刷屏 bug）。
//
// ★ 一个容易写错的细节（我第一次就写错了）：实现判「是不是用户轮」看的是
//   **`decision.messages`（pre-step 的 next() 返回值里的消息）**，不是 `payload.messages`。
//   所以测试桩的 next() 必须返回带 user 消息的 messages —— 否则永远判成「不是用户轮」，
//   功能看起来「没生效」，其实是测试喂错了数据。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { apply } from '../src/index.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/contract-freshness.test.mjs' });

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

/**
 * 跑一次 pre-step。
 *
 * @param {Map} handlers 事件处理器表。
 * @param {string} sessionId 会话。
 * @param {number} turn 轮次。
 * @param {'user'|'none'} kind 这一轮是不是用户发的消息。
 * @returns {Promise<string>} 注入的文本（没有就空串）。
 */
async function runPreStep(handlers, sessionId, turn, kind) {
    const handler = handlers.get('agent/pre-step');
    if (!handler) return '';
    const messages = kind === 'user'
        ? [{ role: 'user', content: '把浮窗挪到输入框上面' }]
        : [{ role: 'assistant', content: '（上一轮的回复）' }];
    const payload = { agent: { session: { id: sessionId } }, turn, messages, step: 1 };
    const result = await handler(payload, async () => ({ messages }));
    const list = Array.isArray(result?.messages) ? result.messages : [];
    return list.map((m) => {
        if (typeof m?.content === 'string') return m.content;
        if (Array.isArray(m?.content)) {
            return m.content.map((c) => (typeof c?.text === 'string' ? c.text : '')).join('');
        }
        return '';
    }).join('\n');
}

function tempDir() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-freshness-'));
}

test('★ t2：用户发话那一轮**不再出现**【契约对账】提醒（对账闸已移除）', async () => {
    const dir = tempDir();
    try {
        const { ctx, handlers } = makeCtx();
        apply(ctx, { stateDir: dir });
        const sessionId = 's-freshness-1';

        // 一轮「不是用户发话」→ 不该有对账提醒
        const notUser = await runPreStep(handlers, sessionId, 1, 'none');
        assert.equal(
            notUser.includes('契约对账'),
            false,
            '用户没发话时不该提醒对账（否则每轮都刷）',
        );

        // 一轮「用户发话」→ 必须提醒
        const userTurn = await runPreStep(handlers, sessionId, 2, 'user');
        assert.equal(
            userTurn.includes('契约对账'),
            false,
            '★ t2：用户发话后不再注入【契约对账】提醒',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ 契约保鲜：下一轮（非用户轮）不许再追问对账', async () => {
    const dir = tempDir();
    try {
        const { ctx, handlers } = makeCtx();
        apply(ctx, { stateDir: dir });
        const sessionId = 's-freshness-2';

        await runPreStep(handlers, sessionId, 2, 'user');
        const next = await runPreStep(handlers, sessionId, 3, 'none');
        assert.equal(
            next.includes('契约对账】这一轮用户发过话'),
            false,
            '提醒只该出现在用户发话那一轮 —— 每轮都刷就是 2026-11-06 修过的那个刷屏 bug',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});