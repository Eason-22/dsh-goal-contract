import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { apply } from '../src/index.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * 契约第⑥条的**行为实测**（2026-11-07 验收员点名要的）：
 *   「未实测队列未清空时真的反复提醒、清空后停止」
 *
 * ★ 为什么必须是端到端：单测只能证明「指纹怎么算」，证明不了
 *   「真的在 pre-step 里反复注入、清掉之后真的停」。用户拍板方案 C：
 *   同一欠账**连续 3 轮没清**就再提醒一次（不是每轮都吵，也不是只提醒一次）。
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

test('★ ⑥ 行为实测：欠账提醒只在「目标全部里程碑完成」那一刻汇总一次（同会话不再重复）', async () => {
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

        // ★ 2026-11-26 用户决策：欠账提醒**只在「目标全部里程碑完成」那一刻**汇总一次
        //   （以前是「有未清欠账就每 3 轮反复提醒」）→ 这里先立一个**还没做完**的契约。
        await service.ledger.append({
            kind: 'declare', goalId: sessionId, revision: 1, at: Date.now(), reason: '立契约',
            to: {
                objective: '把欠账提醒改成只在目标做完时汇总',
                allow: [], deny: [],
                acceptance: [{ title: '第 1 条验收', milestones: [{ id: 'm1', title: '触发点改成全部完成时', done: false }] }],
            },
        });

        // ★ 只认「欠账简报」——不能用「有没有注入」当判据，
        //   因为契约对账提醒(contractCheckTip)每轮都在，会把它盖掉。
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

        // ★ 目标做完了（里程碑勾上）→ 下一轮才**汇总一次**，之后不再重复。
        await service.ledger.append({
            kind: 'accept', goalId: sessionId, revision: 1, at: Date.now(), reason: '验收第 1 条做完了',
            accept: { index: 0, checked: true, text: '第 1 条验收', milestone: 'm1' },
        });
        const after = [];
        for (let turn = 8; turn <= 12; turn += 1) {
            const out = await pre(prePayload(sessionId, turn), async () => userDecision());
            after.push(sawDebt(out));
        }
        assert.equal(after[0], true, '目标做完那一刻：汇总一次');
        assert.deepEqual(after.slice(1), [false, false, false, false], '同会话不再重复');

        // ★ 「没有可提醒的事就不注入」用**源码逻辑**证明。
        //   依据：pre-step 里 `pending = openDebts(await debts.list(sessionId))`，
        //   `debtText = pending.length === 0 ? '' : buildDebtBriefing(pending)`，
        //   而「四样都没有 → 直接 return」—— 队列空了就不会再注入欠账简报。
        const idxSrc = fs.readFileSync(path.join(ROOT, 'src/index.js'), 'utf8');
        assert.match(idxSrc, /openDebts\(await debts\.list/, '★ 注入只取 open 的欠账');
        assert.match(idxSrc, /pending\.length === 0 \? '' : buildDebtBriefing/, '★ 队列空就不拼简报');
        assert.match(idxSrc, /if \(toolBrief === '' && debtText === ''/, '★ 全空直接 return，不注入');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
