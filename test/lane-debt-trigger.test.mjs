import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildDebtCompletionReminder } from '../src/index.js';

/**
 * 「欠账提醒」的触发点（2026-11-26 用户决策）。
 *
 * ★ 改的是什么：这条提醒以前是「有未清欠账就每 3 轮贴一次」（方案 C），
 *   用户原话：「现在它每轮都冒出来很烦，应该只在『目标全部做完』那一刻汇总一次。」
 *   → 触发点改成**目标的所有里程碑都完成的那一刻**，汇总一次就收口。
 *
 * ★ 本文件是**纯函数级**用例：只验判据本身（buildDebtCompletionReminder），
 *   不碰注入通道 —— 通道那一半由 test/reminder.test.mjs 等端到端用例守着。
 *   ★ 判据四条：① 已提醒过不重复 ② 没契约不提醒 ③ 目标没做完不提醒
 *     ④ 一条欠账都没有不提醒（「还有 0 条没清」没人想看）。
 */

/** 一个「已经声明了验收」的契约（契约存在 = 有「目标做完」那一刻）。 */
const CONTRACT = {
    objective: '把欠账提醒改成只在目标做完时汇总一次',
    acceptance: ['第 1 条验收：触发点改成「全部里程碑完成时」'],
};

/** 目标全部做完（completion.completed 由 ledger.js 的 goalCompletion 给出）。 */
const COMPLETED = { completed: true, state: 'active', done: 1, total: 1 };

/** 目标还在进行中（还有没做完的里程碑）。 */
const IN_PROGRESS = { completed: false, state: 'active', done: 0, total: 1 };

/** 造 N 条未清欠账。 */
function openDebtsFixture(count) {
    return Array.from({ length: count }, (_, i) => ({
        id: `d${i + 1}`,
        type: 'promise',
        content: `欠账 ${i + 1}`,
        evidence: '原话：「欠账 1」',
        status: 'open',
    }));
}

test('① 契约有未完成里程碑 → 不提醒（任务进行中不冒）', () => {
    const out = buildDebtCompletionReminder({
        contract: CONTRACT,
        completion: IN_PROGRESS,
        debts: openDebtsFixture(3),
    });
    assert.equal(out.remind, false, '目标还没做完 → 不提醒');
    assert.equal(out.reason, 'goal-in-progress', '理由要说清是「进行中」');
    assert.equal(out.text, '', '一个字的提醒都不给');
});

test('② 全部里程碑完成 → 提醒，文案含「还有 N 条没清」（N 是真实数字）', () => {
    const out = buildDebtCompletionReminder({
        contract: CONTRACT,
        completion: COMPLETED,
        debts: openDebtsFixture(3),
    });
    assert.equal(out.remind, true, '目标做完了 → 这一刻才汇总一次');
    assert.equal(out.count, 3, '条数是真实的未清条数');
    assert.match(out.text, /【欠账提醒】/, '还是那一段欠账提醒');
    assert.match(out.text, /还有 3 条没清/, 'N 必须是真实数字，不能写死');
    assert.match(out.text, /欠账 1/, '清单本身也要在');
});

test('③ 对照组：全部完成但欠账为 0 → 不提醒（没人想看「还有 0 条没清」）', () => {
    const out = buildDebtCompletionReminder({
        contract: CONTRACT,
        completion: COMPLETED,
        debts: [],
    });
    assert.equal(out.remind, false, '一条欠账都没有 → 不提醒');
    assert.equal(out.reason, 'no-open-debts');
    assert.equal(out.text, '');
    assert.doesNotMatch(out.text, /还有 0 条没清/, '绝不能出现「还有 0 条没清」');
});

test('④ 全部完成后连续多轮 → 只提醒一次（同会话不再重复）', () => {
    // 会话态：与 src/index.js 里 debtSummaryReminded 同一个形状（进程内 Map）。
    const reminded = new Map();
    const sessionId = 's-lane-debt-trigger-4';
    const said = [];
    for (let round = 1; round <= 5; round += 1) {
        const out = buildDebtCompletionReminder({
            contract: CONTRACT,
            completion: COMPLETED,
            debts: openDebtsFixture(2),
            alreadyReminded: reminded.get(sessionId) === true,
        });
        if (out.remind) {
            said.push(out.text);
            reminded.set(sessionId, true);
        }
    }
    assert.equal(said.length, 1, '5 轮只该提醒一次');
    assert.match(said[0], /还有 2 条没清/);
});

test('⑤ 无契约 → 不提醒、不崩', () => {
    const out = buildDebtCompletionReminder({
        contract: null,
        completion: COMPLETED,
        debts: openDebtsFixture(2),
    });
    assert.equal(out.remind, false, '没有契约就没有「目标做完」那一刻');
    assert.equal(out.reason, 'no-contract');
    assert.equal(out.text, '');
    // 连参数都不给也不能崩（防御：调用方传了 undefined）。
    assert.equal(buildDebtCompletionReminder().remind, false);
    assert.equal(buildDebtCompletionReminder({}).text, '');
});
