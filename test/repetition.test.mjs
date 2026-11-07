import assert from 'node:assert/strict';
import { test } from 'node:test';

import { detectRepetition } from '../src/stuck.js';

/**
 * 「同一动作反复重试」判据（契约第⑩条第二种判据，2026-11-07 用户批准）。
 *
 * ★ 下面第一组用例是**真实账本数据**：会话 `b498a98a` 在 2026-11-07 13:00–13:21
 *   确实「返工 3 次」—— `agent_teams_claim_task` 用**完全相同的参数**调了 3 次，
 *   而工具一次都没报错。用户就是这个现象提出「轮次控制没拦住」。
 *
 *   ★ 这条数据同时暴露出判据必须有两个条件：
 *     - turn=24 一轮干了 **148 种**工具（真在推进），不是卡住
 *     - turn=25 **只有 claim_task 一件事**，那才是真卡住
 *   → 所以判据是「签名 ≥3 次 **且** 至少一轮只有它」。
 */

/** 真实账本数据（照抄会话 b498a98a 的 5 条 action 记录，tools 截断到关键部分）。 */
const REAL = [
    { turn: 23, tools: ['agent_teams_claim_task:41d7a983', 'glob:3e9c3ce3'] },
    {
        turn: 24,
        tools: [
            'agent_teams_send_message:dc42a0f3',
            'agent_teams_update_task:7e35e57d',
            'agent_teams_update_task:964575ac',
            'agent_teams_update_task:bf20a2fc',
            'glob:50183b2c',
            'glob:a1098468',
            'grep:1340dcfe',
            'grep:2b831397',
            // …真实是 148 种，这里保留 8 种足够验证「不是 thin」
        ],
    },
    { turn: 25, tools: ['agent_teams_claim_task:41d7a983'] },
    {
        turn: 26,
        tools: [
            'agent_teams_claim_task:41d7a983',
            'agent_teams_send_message:ca1590e3',
            'agent_teams_update_task:2863c2d9',
            'glob:f17b92f8',
            'read:2634c956',
        ],
    },
    { turn: 27, tools: ['agent_teams_claim_task:b56149ec', 'read:57f66be5'] },
];

test('★ 真实样本：同一个 claim_task 调 3 次、且 turn 25 只有它 → 命中', () => {
    const verdict = detectRepetition(REAL);
    assert.equal(verdict.hit, true, '这组真实数据必须命中（它是用户实测的返工 3 次）');
    assert.equal(verdict.signature, 'agent_teams_claim_task:41d7a983');
    assert.equal(verdict.count, 3, '签名出现 3 轮');
    assert.deepEqual(verdict.thinTurns, [25], '★ 只有 turn 25 是「只有这一个动作」的那一轮');
});

test('★ 反例：148 种工具那一轮不许被当成「卡住」', () => {
    // turn 24 那一轮干了大量不同的活 —— 那是正常推进，不是卡住。
    const busy = [
        { turn: 1, tools: ['agent_teams_claim_task:x'] },
        { turn: 2, tools: Array.from({ length: 148 }, (_, i) => `tool_${i}:h${i}`) },
        { turn: 3, tools: ['agent_teams_claim_task:x'] },
    ];
    const verdict = detectRepetition(busy);
    // 签名 x 只出现 2 次 → 不够 3 次
    assert.equal(verdict.hit, false, '★ 只重复 2 次不算（阈值 3）');
});

test('★ 反例：重复 3 次但每轮都同时干别的 → 不算', () => {
    const alwaysBusy = [
        { turn: 1, tools: ['agent_teams_claim_task:x', 'read:a'] },
        { turn: 2, tools: ['agent_teams_claim_task:x', 'read:b'] },
        { turn: 3, tools: ['agent_teams_claim_task:x', 'read:c'] },
    ];
    const verdict = detectRepetition(alwaysBusy);
    assert.equal(
        verdict.hit,
        false,
        '★ 每轮都还干了别的事 → 没有「只有这一个动作」的那一轮 → 不算卡住',
    );
});

test('★ 反例：签名重复 3 次 + 只有它，但阈值调到 4 时不命中', () => {
    const verdict = detectRepetition(REAL, { threshold: 4 });
    assert.equal(verdict.hit, false, '阈值 4 时 3 次不够');
});

test('★ 空数据 / 脏数据不抛错（fail-open）', () => {
    assert.equal(detectRepetition([]).hit, false);
    assert.equal(detectRepetition(null).hit, false);
    assert.equal(detectRepetition([{ turn: 1 }, { turn: 2, tools: null }]).hit, false);
    assert.equal(detectRepetition([{ turn: 1, tools: [] }, { turn: 2, tools: ['a:b'] }]).hit, false);
});

test('★ 窗口限制：只看最近 N 条（默认 10），老的不算', () => {
    // 前 3 条各含同一个签名，后 10 条不含 → 窗口只留后 10 条 → 不命中
    const old = [
        { turn: 1, tools: ['claim:x'] },
        { turn: 2, tools: ['claim:x'] },
        { turn: 3, tools: ['claim:x'] },
    ];
    const fresh = Array.from({ length: 10 }, (_, i) => ({ turn: 10 + i, tools: [`read:${i}`] }));
    assert.equal(detectRepetition([...old, ...fresh]).hit, false, '★ 窗口外的旧记录不算');
    // 窗口开大就又能命中
    assert.equal(detectRepetition([...old, ...fresh], { window: 13 }).hit, true);
});
