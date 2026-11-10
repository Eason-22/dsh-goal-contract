/**
 * ★★ t51：欠账评分与档位（P0 / P1 / P2）。
 *
 * 为什么要有它：欠账是「责任」不是「利息」——用户要的是**一眼看出最该先处理哪几条**。
 * 公式是用户批过的那一版，**一个字都不许自己发挥**：
 *
 *   score = base
 *         + min(ageDays, 14) * 0.5
 *         + min(sameContentCount - 1, 3) * 1.5
 *         + (check ? 2 : 0)
 *         + (status 为 open 且 evidence 为空 ? 1 : 0)
 *
 * ★ 先 import ledger：ledger ↔ debts 是循环依赖，先求值 debts 会踩 TDZ（t46 的教训）。
 */
import '../src/ledger.js';
import assert from 'node:assert/strict';
import test from 'node:test';

import {
    DEBT_TYPE_BASE,
    DEBT_TYPE_BASE_FALLBACK,
    debtPriority,
    debtScore,
} from '../src/debts.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 10, 10, 0, 0, 0);

/** 一条「干净」的欠账：没有年龄、没有 check、有证据、open —— 只剩 base。 */
const bare = (type, extra = {}) => ({
    id: `d-${type}`,
    type,
    status: 'open',
    evidence: '原话：「明天我把清单给你」',
    at: NOW,
    check: '',
    ...extra,
});

test('★ t51 base：四种类型的基础分与兜底', () => {
    assert.equal(DEBT_TYPE_BASE.owed, 5);
    assert.equal(DEBT_TYPE_BASE.promise, 4);
    assert.equal(DEBT_TYPE_BASE['loose-end'], 3);
    assert.equal(DEBT_TYPE_BASE['temp-file'], 2);
    assert.equal(DEBT_TYPE_BASE_FALLBACK, 3);
    // 同一天、有证据、无 check → 分数就是 base
    assert.equal(debtScore(bare('owed'), { now: NOW }), 5);
    assert.equal(debtScore(bare('promise'), { now: NOW }), 4);
    assert.equal(debtScore(bare('loose-end'), { now: NOW }), 3);
    assert.equal(debtScore(bare('temp-file'), { now: NOW }), 2);
    assert.equal(debtScore(bare('unknown-type'), { now: NOW }), 3, '未知类型兜底 3');
});

test('★ t51 年龄：每天 +0.5，封顶 14 天（最多 +7）', () => {
    const at = NOW - 4 * DAY;
    assert.equal(debtScore(bare('owed', { at }), { now: NOW }), 5 + 2, '4 天 → +2');
    const cappedAt = NOW - 30 * DAY;
    assert.equal(debtScore(bare('owed', { at: cappedAt }), { now: NOW }), 5 + 7, '30 天也只加 7（封顶 14 天）');
    assert.equal(debtScore(bare('owed', { at: NOW + DAY }), { now: NOW }), 5, '未来时间不加分，也不许变负');
});

test('★ t51 hits：同一内容每多一次 +1.5，封顶 3 次（最多 +4.5）', () => {
    assert.equal(debtScore(bare('owed'), { now: NOW, sameContentCount: 1 }), 5);
    assert.equal(debtScore(bare('owed'), { now: NOW, sameContentCount: 2 }), 5 + 1.5);
    assert.equal(debtScore(bare('owed'), { now: NOW, sameContentCount: 4 }), 5 + 4.5);
    assert.equal(debtScore(bare('owed'), { now: NOW, sameContentCount: 9 }), 5 + 4.5, '封顶 4.5');
    assert.equal(debtScore(bare('owed'), { now: NOW, sameContentCount: 0 }), 5, '0 次也按 1 次算，不给负分');
});

test('★ t51 check：可自动核对 +2；无证据（且 open）+1', () => {
    assert.equal(debtScore(bare('owed', { check: 'git-dirty' }), { now: NOW }), 7);
    assert.equal(debtScore(bare('owed', { evidence: '' }), { now: NOW }), 6, 'open 且没证据 → +1');
    assert.equal(
        debtScore(bare('owed', { evidence: '', status: 'done' }), { now: NOW }),
        5,
        '已完成的欠账不拿「没证据」那 1 分',
    );
    assert.equal(
        debtScore(bare('owed', { check: 'git-dirty', evidence: '' }), { now: NOW }),
        8,
        '两项加分可以叠加',
    );
});

test('★ t51 档位边界：恰好 10 → P0，恰好 5 → P1（进高一档）', () => {
    assert.equal(debtPriority(10), 'P0', '★ 恰好 10 必须是 P0');
    assert.equal(debtPriority(9.99), 'P1');
    assert.equal(debtPriority(5), 'P1', '★ 恰好 5 必须是 P1');
    assert.equal(debtPriority(4.99), 'P2');
    assert.equal(debtPriority(100), 'P0');
    assert.equal(debtPriority(0), 'P2');
    assert.equal(debtPriority(NaN), 'P2', '垃圾输入退化成 P2，不许抛');
});

test('★ t51 组合：两条真实欠账分别落在 P0 / P1', () => {    // 「欠交付 + 3 天 + 出现过 2 次」= 5 + 1.5 + 1.5 = 8 → P1
    const p1 = debtScore(bare('owed', { at: NOW - 3 * DAY }), { now: NOW, sameContentCount: 2 });
    assert.equal(p1, 8);
    assert.equal(debtPriority(p1), 'P1');
    // 「欠交付 + 14 天 + 3 次 + 可核对 + 无证据」= 5 + 7 + 3 + 2 + 1 = 18 → P0
    const p0 = debtScore(
        bare('owed', { at: NOW - 14 * DAY, check: 'git-dirty', evidence: '' }),
        { now: NOW, sameContentCount: 3 },
    );
    assert.equal(p0, 18);
    assert.equal(debtPriority(p0), 'P0');
    // 「临时文件 + 刚产生」= 2 → P2
    assert.equal(debtPriority(debtScore(bare('temp-file', { at: NOW }), { now: NOW })), 'P2');
});

test('★ t51 双实现一致：client.js 的面板评分与服务端 debtScore 逐条对齐', async () => {
    // client.js 是**独立打包**的前端模块（不 import 服务端代码），所以公式复刻了一份。
    // 这条用例逐条比两边——改一处忘了另一处，当场变红。
    const client = await import('../src/client.js');
    const cases = [
        bare('owed', { at: NOW - 4 * DAY }),
        bare('promise', { at: NOW - 1 * DAY, check: 'git-dirty' }),
        bare('loose-end', { at: NOW - 20 * DAY, evidence: '' }),
        bare('temp-file', { at: NOW, check: 'temp-doc' }),
        bare('weird-type', { at: NOW - 2 * DAY, evidence: '' }),
    ];
    for (const debt of cases) {
        const server = debtScore(debt, { now: NOW });
        const panel = client.debtScoreOf(debt, NOW);
        assert.equal(panel, server, `两侧算出来的分必须一样：${debt.type} @ ${new Date(debt.at).toISOString()}`);
        assert.equal(client.debtPriorityOf(panel), debtPriority(server), '档位也必须一样');
    }
    // 边界也要一起对齐（10 → P0、5 → P1）。
    assert.equal(client.debtPriorityOf(10), 'P0');
    assert.equal(client.debtPriorityOf(5), 'P1');
});

test('★ t51 排序：formatDebtRows 只排未结清，且同分时新债在前', async () => {
    const client = await import('../src/client.js');
    const debts = [
        { id: 'old-temp', type: 'temp-file', status: 'open', at: NOW - 30 * DAY, evidence: 'x', content: '旧的临时文件' },
        { id: 'fresh-owed', type: 'owed', status: 'open', at: NOW, evidence: 'x', content: '刚记的欠交付' },
        { id: 'mid-owed', type: 'owed', status: 'open', at: NOW - 3 * DAY, evidence: 'x', content: '三天前的欠交付' },
        { id: 'done-one', type: 'owed', status: 'done', at: NOW, evidence: 'x', content: '已完结的不进这个列表' },
    ];
    const rows = client.formatDebtRows(debts, NOW);
    // 分数：old-temp = 2 + 7（30 天封顶）= 9；mid-owed = 5 + 1.5（3 天）= 6.5；fresh-owed = 5。
    assert.deepEqual(rows.map((row) => row.id), ['old-temp', 'mid-owed', 'fresh-owed'], '★ 顺序 = 分数降序');
    assert.deepEqual(rows.map((row) => row.priority), ['P1', 'P1', 'P1'], '9 / 6.5 / 5 都落在 P1（5 进 P1）');
    assert.equal(rows.every((row) => typeof row.score === 'number'), true, '每行都要带分数');
    // 已完结的不进未结清列表（历史区各走各的函数）。
    assert.equal(rows.some((row) => row.id === 'done-one'), false);

    // 同分时：新债在前（`at` 大的先）。
    const tie = client.formatDebtRows([
        { id: 'older', type: 'owed', status: 'open', at: NOW - 2 * DAY, evidence: 'x', content: 'a' },
        { id: 'newer', type: 'owed', status: 'open', at: NOW, evidence: 'x', content: 'b' },
    ], NOW);
    // 分数不同时按分数：2 天的 = 5 + 1 = 6 > 新的 = 5 …… 同分只有在年龄也相同时才轮到 at。
    assert.deepEqual(tie.map((row) => row.id), ['older', 'newer']);
    const same = client.formatDebtRows([
        { id: 'old-same', type: 'owed', status: 'open', at: NOW - 5 * DAY, evidence: 'x', content: 'a' },
        { id: 'new-same', type: 'owed', status: 'open', at: NOW, evidence: '', content: 'b' },
    ], NOW);
    // 分数：old-same = 5 + 2.5 = 7.5；new-same = 5 + 1（无证据）= 6 → 还是分数说了算。
    assert.deepEqual(same.map((row) => row.id), ['old-same', 'new-same']);
    // 真正的同分：类型与年龄都相同、都无证据 → 只能靠 at 分先后。
    const flat = client.formatDebtRows([
        { id: 'flat-old', type: 'owed', status: 'open', at: NOW, evidence: '', content: 'a' },
        { id: 'flat-new', type: 'owed', status: 'open', at: NOW + 1000, evidence: '', content: 'b' },
    ], NOW);
    assert.deepEqual(flat.map((row) => row.id), ['flat-new', 'flat-old'], '★ 同分时新债在前');
});
