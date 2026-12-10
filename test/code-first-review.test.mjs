/**
 * ★★ 2026-11-23 甲方案（用户拍板）：**审法默认「只用代码核对」**。
 *
 * 用户原话：「默认值是关闭二审只用代码来审！」「能不能跟发版要求的证据一样，列齐证据就可以了？」
 * 根因：二审要调大模型、要等几十秒，曾经把别的会话卡住；而关掉二审以后旧代码返回 degraded，
 * 于是每条里程碑都被记成「验收员未评审」欠账、还不算完成 —— 关掉比开着更麻烦。
 *
 * 三条硬约束（本文件逐条钉住）：
 *   ① 关掉时**纯机器可核的证据**（命令退出码 0）直接通过：不记欠账、不写「未评审」；
 *   ② 关掉时**语义断言**必须被退回 —— 机器不代过「这样就算对」，并教它换机器可核的证据；
 *   ③ 对照：验收员**真的挂了**（degraded）时，仍按老规矩「不算完成 + 记欠账」，
 *      不许把「用户主动关掉」和「模型失效」混成同一件事。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { buildGoalToolDefinitions } from '../src/tools.js';

const ITEM_TITLE = '根因定位';
const MS_TITLE = '根因定位结论已落档到文档';
const MS_ID = 'm1';
const OK_COMMAND = 'node --test some/where.test.mjs';

const toolOf = (defs, name) => defs.find((def) => def.name === name);

/** 造一个会话：证据命令永远成功（退出码 0），验收员返回调用方指定的结论。 */
async function sessionWithReviewer(sessionId, review) {
    const ledger = createLedger(memoryLedgerPort());
    const clock = { t: Date.now() };
    const defs = buildGoalToolDefinitions({
        ledger,
        now: () => clock.t,
        runEvidence: async () => ({ exitCode: 0, stdout: 'ok', stderr: '', output: 'ok' }),
        reviewEvidence: async () => review,
    });
    const exec = { agent: { session: { id: sessionId } } };
    const declared = await toolOf(defs, 'goal_lifecycle').execute({ action: 'declare',
        objective: '查清根因并落档',
        acceptance: [{ title: ITEM_TITLE, milestones: [{ id: MS_ID, title: MS_TITLE }] }],
    }, exec);
    assert.equal(declared.ok, true, `声明必须成功（实际：${declared.message}）`);
    return {
        ledger,
        exec,
        accept: toolOf(defs, 'goal_milestone'),
        // ★★ v5（0.5.0）/ P3-1：**欠账读侧归位到 `goal_note(action:"list")`**
        //   （老 `goal_query(what:"debts")` 的那一册投影还在，键名仍是 `debts`）。
        //   以前这里拿的是 `goal` 工具 + `action:"list"` —— 那个动作在 4 工具 13 动作之后
        //   已经不存在了 ⇒ 读回 undefined ⇒ 「验收员挂了」那条欠账永远查不到（假绿/假红都会出现）。
        debts: toolOf(defs, 'goal_note'),
    };
}

/** 账本里所有 owed 欠账（含 reviewer-down 那条）。 */
async function openDebts(debts, exec) {
    const out = await debts.execute({ action: 'list' }, exec);
    return (out.debts ?? []).filter((one) => one?.status === 'open');
}

const DISABLED = { verdict: 'disabled', reason: '审法设为「只用代码核对」：这次没有调用任何模型' };

// ═══════════════════════════════════════════════════════════════════════════
// ① 关掉时，纯命令证据直接通过（不记欠账、不写「未评审」）
// ═══════════════════════════════════════════════════════════════════════════

test('① 审法=只用代码核对：命令证据退出码 0 → 里程碑通过，且不记「未评审」欠账', async () => {
    const { exec, accept, debts } = await sessionWithReviewer('s-code-first-pass', DISABLED);

    const result = await accept.execute({ action: 'accept', index: 1, milestone: MS_ID, evidence: OK_COMMAND }, exec);

    assert.equal(result.ok, true, `应当通过（实际：${result.message}）`);
    assert.match(String(result.reviewNote ?? ''), /只用代码核对/, '返回里要说明「只用代码核对」，不许假装二审过了');
    assert.doesNotMatch(String(result.reviewNote ?? ''), /未评审/, '关掉二审不等于未评审');
    assert.notEqual(result.reviewerDown, true, '不许标成「验收员挂了」');

    const open = await openDebts(debts, exec);
    const reviewerDown = open.filter((one) => String(one?.check ?? '').startsWith('reviewer-down:'));
    assert.equal(reviewerDown.length, 0, '关掉二审时不许再记「未评审」欠账（这正是用户抱怨的那一半）');
});

// ═══════════════════════════════════════════════════════════════════════════
// ② 关掉时，语义断言必须被退回（机器不代过）
// ═══════════════════════════════════════════════════════════════════════════

test('② 审法=只用代码核对：语义断言被退回，并教它换成机器可核的证据', async () => {
    const { exec, accept, debts } = await sessionWithReviewer('s-code-first-semantic', DISABLED);

    const result = await accept.execute({ action: 'accept',
        index: 1,
        milestone: MS_ID,
        evidence: [{ kind: 'semantic', claim: '这条结论是对的' }],
    }, exec);

    assert.equal(result.ok, false, '语义断言不许被机器放行');
    assert.match(String(result.message ?? ''), /语义断言只能由验收员判/, '退回文案要说清「只有验收员能判语义」');
    assert.match(String(result.message ?? ''), /换/, '退回文案要教它怎么改（换机器可核的证据）');

    const open = await openDebts(debts, exec);
    const reviewerDown = open.filter((one) => String(one?.check ?? '').startsWith('reviewer-down:'));
    assert.equal(reviewerDown.length, 0, '退回语义断言不该记成「验收员挂了」的欠账');
});

// ═══════════════════════════════════════════════════════════════════════════
// ③ 对照：验收员真的挂了（degraded）→ 老规矩不变（不算完成 + 记欠账）
// ═══════════════════════════════════════════════════════════════════════════

test('③ 对照：验收员失效（degraded）仍按未评审处理 —— 不算完成且记一条欠账', async () => {
    const { exec, accept, debts } = await sessionWithReviewer('s-code-first-degraded', {
        verdict: 'pass',
        reason: '验收员调用出错：timeout',
        degraded: true,
        error: true,
    });

    const result = await accept.execute({ action: 'accept', index: 1, milestone: MS_ID, evidence: OK_COMMAND }, exec);

    assert.equal(result.ok, false, '模型失效时这条里程碑不许落完成');
    assert.equal(result.reviewerDown, true, '要如实标成 reviewerDown');
    assert.match(String(result.reviewNote ?? ''), /失效|未评审/, '要写清是没经过有效二审');

    const open = await openDebts(debts, exec);
    const reviewerDown = open.filter((one) => String(one?.check ?? '').startsWith('reviewer-down:'));
    assert.equal(reviewerDown.length, 1, '模型失效要记一条欠账（与「用户主动关掉」区分开）');
});
