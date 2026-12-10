/**
 * ★★ 2026-11-22（用户新口径）：里程碑补证到阈值时**记一条欠账，但不锁死**。
 *
 * 以前：到阈值直接拦死，欠账写着「待人类改措辞或放弃」。
 * 现在：欠账只负责「让面板看得见」；模型换一条不同证据仍然可以继续。
 *
 * 三条硬约束：
 *   ① 到阈值 → 账本里**恰好一条** owed 欠账（goal_debts 看得见、内容/证据说得清）；
 *   ② **幂等**：同一里程碑反复撞阈值 → 只记一条（不刷屏）；
 *   ③ 这条欠账**不许把补证计数打断**（否则模型能靠它白拿补证机会）；
 *      也不许把「锁死」写进文案（用户明确说不要卡死）。
 *
 * ★ 为什么用例里要把时钟往前拨 40 分钟：
 *   账本自己还有一层「欠账写入前去重」（同类型 + 归一化内容相同 + 30 分钟内 → 不新增）。
 *   拨过 30 分钟窗口 → 账本那层挡不住 → **只剩本单的 check 键查重在守** → 用例才真的在测本单。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { buildGoalToolDefinitions } from '../src/tools.js';

const ITEM_TITLE = '根因定位';
const MS_TITLE = '根因定位结论已落档到文档';
const MS_ID = 'm1';
const SAME_EVIDENCE = 'node --test some/where.test.mjs';
const PAST_LEDGER_DEDUPE_WINDOW_MS = 40 * 60 * 1000;

const toolOf = (defs, name) => defs.find((def) => def.name === name);

/** 造一个会话：证据命令永远失败（退出码 1），二审永远 insufficient。 */
async function lockedSession(sessionId) {
    const ledger = createLedger(memoryLedgerPort());
    const clock = { t: Date.now() };
    const defs = buildGoalToolDefinitions({
        ledger,
        now: () => clock.t,
        runEvidence: async () => ({ exitCode: 1, stdout: '', stderr: 'boom', output: 'boom' }),
        reviewEvidence: async () => ({ verdict: 'insufficient', reason: '证据不够' }),
    });
    const exec = { agent: { session: { id: sessionId } } };
    const declared = await toolOf(defs, 'goal_lifecycle').execute({ action: 'declare',
        objective: '查清根因并落档',
        acceptance: [{ title: ITEM_TITLE, milestones: [{ id: MS_ID, title: MS_TITLE }] }],
    }, exec);
    assert.equal(declared.ok, true, `声明必须成功（实际：${declared.message}）`);
    return {
        ledger,
        defs,
        exec,
        clock,
        accept: toolOf(defs, 'goal_milestone'),
        // ★★★ v5（0.5.0）/ P3-1：欠账读侧归位到 **goal_note(action:"list")** 的 `debts` 字段
        //   （老 goal_debts / goal_query(what:"debts") 随老工具下线）。
        debts: toolOf(defs, 'goal_note'),
    };
}

/**
 * 连续被拒 N 次（每次都**换**一条证据）。
 *
 * ★ t95：补证次数只数「换了证据的真失败」—— 同一条证据原样再交会被「原样重交闸」
 *   直接退回（不跑命令、不写 reject、不占次数）。所以要数到 N 次，就得交 N 条**不同**的证据。
 *   第 1 次仍用传进来的那条（后面的用例常拿它当「原样重交」的对象）。
 */
async function rejectTimes(accept, exec, times, evidence = SAME_EVIDENCE) {
    const out = [];
    for (let i = 0; i < times; i += 1) {
        const one = i === 0 ? evidence : `${evidence}#${i + 1}`;
        out.push(await accept.execute({ action: 'accept', index: 1, milestone: MS_ID, evidence: one }, exec));
    }
    return out;
}

const lockDebtsOf = (result) => (result.debts ?? []).filter((one) => String(one?.check ?? '').startsWith('milestone-lock:'));

// ═══════════════════════════════════════════════════════════════════════════
// ① 到阈值 → 恰好一条 owed 欠账（且文案不再说「锁死」）
// ═══════════════════════════════════════════════════════════════════════════

test('★★ 补证到阈值 → 自动记一条 owed 欠账，goal_debts 看得见', async () => {
    const { exec, accept, debts } = await lockedSession('s-lock-debt-1');
    await rejectTimes(accept, exec, 2);
    const third = await accept.execute({ action: 'accept', index: 1, milestone: MS_ID, evidence: SAME_EVIDENCE }, exec);
    assert.equal(third.ok, false, '★ 原样重复仍然不算完成');
    assert.equal(third.repeatEvidence, true, '★ 这次是「原样重复」被退回');

    const listed = await debts.execute({ action: 'list' }, exec);
    const lockDebts = lockDebtsOf(listed);
    assert.equal(lockDebts.length, 1, '★★ 到阈值 → 恰好一条欠账');
    const debt = lockDebts[0];
    assert.equal(debt.kind, 'owed', '★★ 欠账类型必须是 owed（欠交付）');
    assert.equal(debt.status, 'open', '★ 它是未清的（留意即可）');
    assert.match(debt.content, /连续补证 2 次未通过/u, '★★ 内容要说清补证次数');
    assert.match(debt.content, /不会锁死/u, '★★ 内容必须说清「不会锁死」');
    assert.doesNotMatch(debt.content, /锁死，待人类/u, '★★ 不许再写「待人类拍板」');
    assert.match(debt.content, new RegExp(MS_TITLE), '★★ 内容要点名是哪条里程碑');
    assert.ok(debt.evidence.length > 0, '★★ 证据必填');
    assert.match(debt.evidence, /reject/u, '★★ 证据要指回账本里的 reject 记录');
    assert.ok(debt.id !== '', '★ 必须带 id（清账要用它）');
});

test('★★ 欠账的 check 是有界的幂等键（不超 64 字符、不带原始标题）', async () => {
    const { exec, accept, debts } = await lockedSession('s-lock-debt-key');
    await rejectTimes(accept, exec, 2);
    await accept.execute({ action: 'accept', index: 1, milestone: MS_ID, evidence: SAME_EVIDENCE }, exec);
    const listed = await debts.execute({ action: 'list' }, exec);
    const debt = lockDebtsOf(listed)[0];
    assert.ok(debt.check.length <= 64, `★ check 不能超账本上限（实际 ${debt.check.length}）`);
    assert.match(debt.check, /^milestone-lock:[0-9a-f]{8}$/u, '★★ check = 前缀 + 8 位身份哈希');
});

// ═══════════════════════════════════════════════════════════════════════════
// ② 幂等：反复撞阈值 → 只记一条
// ═══════════════════════════════════════════════════════════════════════════

test('★★ 幂等：反复撞阈值 → 只记一条欠账（不刷屏）', async () => {
    const { exec, accept, debts, clock } = await lockedSession('s-lock-debt-idem');
    await rejectTimes(accept, exec, 2);
    await accept.execute({ action: 'accept', index: 1, milestone: MS_ID, evidence: SAME_EVIDENCE }, exec);
    const first = await debts.execute({ action: 'list' }, exec);
    assert.equal(lockDebtsOf(first).length, 1, '★ 第一次到阈值记一条');

    // 拨过账本那层 30 分钟去重窗口 —— 只剩本单的 check 键查重在守。
    clock.t += PAST_LEDGER_DEDUPE_WINDOW_MS;
    for (let i = 0; i < 3; i += 1) {
        await accept.execute({ action: 'accept', index: 1, milestone: MS_ID, evidence: SAME_EVIDENCE }, exec);
    }
    const later = await debts.execute({ action: 'list' }, exec);
    assert.equal(lockDebtsOf(later).length, 1, '★★ 反复撞阈值 → 仍然只有一条');
});

// ═══════════════════════════════════════════════════════════════════════════
// ③ 欠账不打断补证计数（换证据照旧 escalated，且计数仍是 2）
// ═══════════════════════════════════════════════════════════════════════════

test('★★ 记了欠账 ≠ 有人介入过：换一条证据时计数照旧是 2，不从头开始', async () => {
    const { exec, accept } = await lockedSession('s-lock-debt-count');
    await rejectTimes(accept, exec, 2);
    await accept.execute({ action: 'accept', index: 1, milestone: MS_ID, evidence: SAME_EVIDENCE }, exec);

    const different = await accept.execute({ action: 'accept',
        index: 1,
        milestone: MS_ID,
        evidence: 'node --test a/brand/new.test.mjs',
    }, exec);
    assert.equal(different.ok, false, '★ 不同证据也失败（命令永远失败）');
    assert.equal(different.escalated, true, '★★ 到阈值状态照旧');
    assert.equal(different.rejections, 2, '★★ 计数没被「记欠账」打断归零');
    assert.equal(different.repeatEvidence, undefined, '★ 不同证据不是「原样重复」');
});
