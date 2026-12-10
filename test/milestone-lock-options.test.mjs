/**
 * ★★ 2026-11-22 用户新口径：里程碑补证**不再硬锁死**。
 *
 * 以前：连续被拒 2 次就直接 return failure，连命令都不跑 —— 模型只能等用户拍板。
 * 用户原话：「只要主模型做完了，他自己能够选就行，不要卡死，他也不要来烦我，
 *          我这边只要有浮窗提醒我有变化就可以了」。
 *
 * 现在的契约（本用例要钉死的）：
 *   ① 到阈值**不再拦**：换一条不同的证据仍然照常执行 + 二审；
 *   ② 唯一硬拦是「同一条证据原样再交」——**不跑命令、不调二审**、不占补证次数；
 *   ③ 到阈值时返回结构化 options（A/B/C），但文案必须说清「不需要等用户拍板」；
 *   ④ 没到阈值时一个字段都不多（普通拒绝文案与从前一致）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { buildGoalToolDefinitions, MILESTONE_LOCK_OPTION_IDS } from '../src/tools.js';

const ITEM_TITLE = '根因定位';
const MS_TITLE = '根因定位结论已落档到文档';
const MS_ID = 'm1';
const SAME_EVIDENCE = 'node --test some/where.test.mjs';
/** ★ t95：另一条**不同**的证据（用来把「补证次数」数到 2 —— 同一条证据原样再交会被直接退回，不占次数）。 */
const OTHER_EVIDENCE = 'node --test some/where-other.test.mjs';

const toolOf = (defs, name) => defs.find((def) => def.name === name);

/**
 * 造一个会话：前两次证据命令失败（退出码 1）+ 二审 insufficient；
 * 测试可以把 runMode 切成 'ok'、把 verdict 切成 'pass'，模拟「换对证据后通过」。
 */
async function makeSession(sessionId) {
    const ledger = createLedger(memoryLedgerPort());
    const state = { runMode: 'fail', verdict: 'insufficient' };
    const calls = { run: 0, review: 0 };
    const defs = buildGoalToolDefinitions({
        ledger,
        runEvidence: async () => {
            calls.run += 1;
            if (state.runMode === 'ok') {
                return { exitCode: 0, stdout: 'ok', stderr: '', output: 'ok' };
            }
            return { exitCode: 1, stdout: '', stderr: 'boom', output: 'boom' };
        },
        reviewEvidence: async () => {
            calls.review += 1;
            return {
                verdict: state.verdict,
                reason: state.verdict === 'pass' ? '证据能证明结论' : '证据不够',
            };
        },
    });
    const exec = { agent: { session: { id: sessionId } } };
    const declared = await toolOf(defs, 'goal_lifecycle').execute({ action: 'declare',
        objective: '查清根因并落档',
        acceptance: [{ title: ITEM_TITLE, milestones: [{ id: MS_ID, title: MS_TITLE }] }],
    }, exec);
    assert.equal(declared.ok, true, `声明必须成功（实际：${declared.message}）`);
    return { ledger, defs, exec, state, calls, accept: toolOf(defs, 'goal_milestone') };
}

const acceptWith = (accept, exec, evidence) => accept.execute({ action: 'accept', index: 1, milestone: MS_ID, evidence }, exec);

test('★★ 两次被拒后：同一条证据原样再交 → 不跑命令、不调二审，但带结构化出路', async () => {
    const { exec, accept, calls } = await makeSession('s-lock-same');
    const first = await acceptWith(accept, exec, SAME_EVIDENCE);
    // ★ t95：第 2 次用**不同**的证据 —— 补证次数只数「换了证据的真失败」；
    //   同一条证据原样再交会被「原样重交闸」直接退回（不跑命令、不占次数）。
    const second = await acceptWith(accept, exec, OTHER_EVIDENCE);
    assert.equal(first.ok, false, '★ 第一次是被拒');
    assert.equal(second.ok, false, '★ 第二次是被拒');
    assert.equal(first.milestoneLock, undefined, '★ 没到阈值 → 不带出路字段（普通拒绝）');
    assert.equal(second.milestoneLock, undefined, '★ 没到阈值 → 不带出路字段（普通拒绝）');

    const runsBefore = calls.run;
    const reviewsBefore = calls.review;
    const third = await acceptWith(accept, exec, SAME_EVIDENCE);
    assert.equal(third.ok, false, '★ 原样重复仍然不算完成');
    assert.equal(third.repeatEvidence, true, '★★ 必须标明「原样重复」');
    assert.equal(third.escalated, true, '★★ 已经到阈值');
    assert.equal(third.rejections, 2, '★ 连续被拒次数照实回显');
    assert.equal(calls.run, runsBefore, '★★ 原样重复**不执行命令**（省一次额度）');
    assert.equal(calls.review, reviewsBefore, '★★ 原样重复**不调二审**（省一次模型调用）');
    assert.ok(third.milestoneLock, '★★ 照样带结构化出路');
    assert.deepEqual(third.milestoneLock.options.map((one) => one.id), [...MILESTONE_LOCK_OPTION_IDS],
        '★★ A/B/C 三个稳定 id 一个不少');
    assert.match(third.message, /一模一样/u, '★ 文案要说清是「同一条证据」');
    assert.match(third.message, /不需要等用户拍板/u, '★★ 文案必须说清：不需要等用户拍板');
});

test('★★ 到阈值后换一条不同证据 → 照常执行 + 二审；通过就真的标完成', async () => {
    const { exec, accept, state, calls } = await makeSession('s-lock-different');
    await acceptWith(accept, exec, SAME_EVIDENCE);
    // ★ t95：第 2 次用**不同**的证据（补证次数只数「换了证据的真失败」）。
    await acceptWith(accept, exec, OTHER_EVIDENCE);

    state.runMode = 'ok';
    state.verdict = 'pass';
    const runsBefore = calls.run;
    const third = await acceptWith(accept, exec, 'node --test other/place.test.mjs');
    assert.equal(third.ok, true, `★★ 换证据必须放行（实际：${third.message}）`);
    assert.equal(calls.run, runsBefore + 1, '★★ 换证据要真的执行命令');
    assert.equal(calls.review, 1, '★★ 换证据要真的过二审（前两次退出码非 0，本来就不该调二审）');
    assert.equal(third.escalated, true, '★ 仍然如实标注「已经补证很多次」');
    assert.equal(third.rejections, 2, '★ 到阈值前的连续被拒次数');
    assert.ok(third.milestoneLock, '★ 出路信息照样带回（但没拦人）');
});

test('★★ A/B/C 三项各自指向正确的工具与用法', async () => {
    const { exec, accept } = await makeSession('s-lock-abc');
    await acceptWith(accept, exec, SAME_EVIDENCE);
    // ★ t95：第 2 次用**不同**的证据（补证次数只数「换了证据的真失败」）。
    await acceptWith(accept, exec, OTHER_EVIDENCE);
    // 第 3 次交回**第 1 次那条**证据 ⇒ 到上限上的「原样重交」闸（出路照样带回）。
    const third = await acceptWith(accept, exec, SAME_EVIDENCE);
    const options = new Map(third.milestoneLock.options.map((one) => [one.id, one]));

    assert.equal(options.get('resupply').tool, 'goal_milestone');
    assert.match(options.get('resupply').how, /和之前不同/u, '★ A 要说清「换一条不同的证据」');
    assert.match(options.get('resupply').how, /原样再交会被直接退回/u, '★ A 要说清原样重复的下场');

    // ★ v5（0.5.0）/ P3-1：工具收口成 goal ⇒ 老名 goal_contract 全下线。
    assert.equal(options.get('reword').tool, 'goal_lifecycle');
    assert.match(options.get('reword').how, /人类确认卡/u, '★ B 要说清改契约要走人类确认卡');

    // ★ C（弃）的出路是 goal_note(action:"add") —— 钉 how（模型真正读的那句）。
    //   ⚠ src 里 drop.tool 目前写的是 'goal_lifecycle'（与 how 的 note 不一致）—— 已报队长，属 src 缺口；
    //     这里不把那个不一致钉成期望值。
    assert.match(options.get('drop').how, /goal_note（action:"add"）/u, '★ C 要说清用 note 记一条');
    assert.match(options.get('drop').how, /可审计/u, '★ C 要说明理由进账本');
});

test('★ 普通拒绝（未到阈值）的文案不带「拍板/锁死」这类死路暗示', async () => {
    const { exec, accept } = await makeSession('s-lock-plain');
    const first = await acceptWith(accept, exec, SAME_EVIDENCE);
    assert.doesNotMatch(first.message, /锁死/u, '★ 不再出现「锁死」');
    assert.doesNotMatch(first.message, /交给用户拍板/u, '★ 不再把用户拍板当成唯一出路');
    assert.match(first.message, /不会拦你继续试/u, '★ 要说清还能继续试');
});
