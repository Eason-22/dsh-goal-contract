import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { apply } from '../src/index.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/reminder.test.mjs' });

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * 欠账汇总的**行为实测**（2026-12-10 / v5 P3-3 改口径）。
 *
 * ★★ v5（0.5.0）/ P3-3：欠账汇总**不再每轮注入**了 ——
 *   施工总纲 §5.1 #15「欠账汇总」⇒ **并入收尾清单**（一次，≤300 字）。
 *   ⇒ 本文件原来守的那条「目标做完那一刻汇总一次」已经不成立：
 *      **任何一轮都不许再把欠账贴进上下文**；欠账只在收尾清单里给一次。
 *
 * ★ 仍然保留的实测（防止有人把它接回去）：
 *   ① 目标没做完 ⇒ 7 轮都不提醒；
 *   ② 目标做完了 ⇒ 依然**不提醒**（只在收尾清单里给一次）；
 *   ③ 源码级：每轮注入通道里的 debtText 恒为空 + 收尾清单那条路才带欠账。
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

function prePayload(sessionId, turn) {
    return { agent: { session: { id: sessionId } }, turn, messages: [], step: 1 };
}

function userDecision() {
    return { messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '继续' }] }] };
}

test('★ ⑥ 行为实测：欠账**任何时候都不再每轮注入**（v5 P3-3：并入收尾清单，一次）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-remind-'));
    try {
        const { ctx, handlers } = makeCtx();
        const service = apply(ctx, { stateDir: dir });
        const sessionId = 's-remind-e2e';
        const pre = handlers.get('agent/pre-step');
        assert.ok(typeof pre === 'function', 'pre-step 必须注册');

        // 造一条未清欠账（模拟「抓到了一个承诺」）
        await service.debts.add({
            sessionId,
            type: 'promise',
            content: '明天我把清单发你',
            evidence: '原话：「明天我把清单发你」',
            source: 'auto',
        });
        const seed = await service.debts.list(sessionId);
        assert.equal(seed.length, 1, '欠账要真的进队列');

        // 立一份契约（目标做没做完都要看）。
        await service.ledger.append({
            kind: 'declare', goalId: sessionId, revision: 1, at: Date.now(), reason: '立契约',
            to: {
                objective: '把欠账提醒改成只在目标做完时汇总',
                allow: [], deny: [],
                acceptance: [{ title: '第 1 条验收', milestones: [{ id: 'm1', title: '触发点改成全部完成时', done: false }] }],
            },
        });

        // ★ 只认「欠账原文」——不能用「有没有注入」当判据（状态行也会注入）。
        const sawDebt = (out) => {
            const extra = Array.isArray(out?.messages) ? out.messages.slice(1) : [];
            const text = extra.map((m) => (Array.isArray(m?.content) ? m.content : [])
                .map((c) => String(c?.text ?? '')).join('')).join('\n');
            return text.includes('明天我把清单发你');
        };
        const injected = [];
        for (let turn = 1; turn <= 7; turn += 1) {
            const out = await pre(prePayload(sessionId, turn), async () => userDecision());
            injected.push(sawDebt(out));
        }

        // ★ 目标还没做完 → **每一轮都不提醒**（这条提醒不再每轮冒）。
        assert.deepEqual(
            injected,
            [false, false, false, false, false, false, false],
            '目标没做完 → 7 轮都不该提醒',
        );

        // ★ 目标做完了（里程碑勾上）→ 依然**不提醒**（欠账只在收尾清单里给一次）。
        await service.ledger.append({
            kind: 'accept', goalId: sessionId, revision: 1, at: Date.now(), reason: '验收第 1 条做完了',
            accept: { index: 0, checked: true, text: '第 1 条验收', milestone: 'm1' },
        });
        const after = [];
        for (let turn = 8; turn <= 12; turn += 1) {
            const out = await pre(prePayload(sessionId, turn), async () => userDecision());
            after.push(sawDebt(out));
        }
        assert.deepEqual(
            after,
            [false, false, false, false, false],
            '★★ 欠账任何时候都不许再每轮注入（并入收尾清单）',
        );

        // ★ 口径（源码级）：每轮注入通道里的 debtText 恒为空；
        //   带欠账的那条路是**收尾清单**（closing-list）。
        const idxSrc = fs.readFileSync(path.join(ROOT, 'src/index.js'), 'utf8');
        assert.equal(idxSrc.includes("const debtText = ''"), false, '★ 旧欠账简报占位变量已随通道一起删除（并入收尾清单）');
        assert.match(idxSrc, /buildClosingList\(\{/, '★ 收尾清单那条路才带欠账');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
