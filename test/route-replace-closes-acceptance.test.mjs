/**
 * ★★★ v5（0.5.0）/ P3-1：**整段替换验收的那道闸**（老 goal_route(action:"replace") → goal_lifecycle(action:"amend")）。
 *
 * ★ 前身：`route-replace-closes-acceptance.test.mjs`（老路由动作 replace 的闸）。
 *   v5 归位表：replace 动作**下线**，整段替换验收/目标现在走
 *   **goal_lifecycle(action:"amend")**（带新的 acceptance / objective）。
 *
 * ★ 闸的口径**随入口换了，但「不许悄悄丢进度」这条底线没变**：
 *   · 整段替换（把旧验收换成新的）会**冲掉已打勾的里程碑** ⇒ 当场拒、账本一笔不写；
 *   · 确实要删 ⇒ 再调一次并带 `confirmReplace: true`（且这一步要用户本人确认）；
 *   · 只加不删 ⇒ 用 `appendMilestones`（**不受这道闸影响**）。
 *
 * ★ 0.4.0 的老闸文案是「旧验收**没做完** → 拒」；v5 的闸是「整段替换会**冲掉已打勾的** → 拒」——
 *   两条闸都在守同一件事（不许悄悄把做过的进度抹掉），措辞与判据各按自己那一路的口径。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

const REASON = '用户明确要求把目标整段换掉';

function makeTools(ledger) {
    return buildGoalToolDefinitions({
        ledger,
        // ★★★ v5 / P1-1：**改验收要用户批准**（闸只认宿主记录的那一份）⇒
        //   这里注入「宿主记着用户点头了」，让用例只测**替换闸**那一条。
        downgradeApproved: async () => true,
    });
}

/** 造一份契约（旧的「一条验收 = 一个字符串」形状）。 */
async function declare(ledger, goalId, acceptance) {
    await ledger.append({
        goalId,
        revision: 1,
        at: Date.now(),
        kind: 'declare',
        to: { objective: '旧目标全文', allow: [], deny: [], acceptance },
    });
}

/** 勾掉第 index 条验收（0 基）。 */
async function accept(ledger, goalId, index, text) {
    await ledger.append({
        goalId,
        revision: 1,
        at: Date.now(),
        kind: 'accept',
        by: 'model',
        accept: { index, checked: true, text, evidence: 'node --test', exitCode: 0 },
    });
}

test('★★ task-20：整段替换会冲掉已打勾的里程碑 → 当场拒，账本逐条相等（一条都不许写）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const tool = makeTools(ledger).find((one) => one.name === 'goal_lifecycle');
    assert.ok(tool, '★ 必须有 goal');
    const exec = { agent: { session: { id: 's-r20-1' } } };
    await declare(ledger, 's-r20-1', ['条 A', '条 B']);
    // 只勾了「条 A」——「条 B」还没做。
    await accept(ledger, 's-r20-1', 0, '条 A');
    const before = await ledger.history('s-r20-1');

    const rejected = await tool.execute({ action: 'amend', objective: '新目标全文', acceptance: [], reason: REASON }, exec);

    // ── 被拒 ──
    assert.notEqual(rejected?.ok, true, '★★ 冲掉已打勾的里程碑 → 必须拒（不许悄悄把进度抹掉）');
    assert.equal(rejected?.status, 'error', '★ 被拒时要回 error 状态');
    const message = String(rejected?.message ?? '');
    assert.match(message, /条 A/u, '★★ 要点名是哪一条会被冲掉');
    assert.match(message, /1 条/u, '★ 要说清会丢几条');
    // ── 两条出路（逐条写清怎么做）──
    assert.match(message, /appendMilestones/u, '★ 出路①要说清「只加不删」怎么做');
    assert.match(message, /confirmReplace/u, '★ 出路②要说清「确实要删」怎么做');

    // ★★★ 账本一笔都不写：**逐条相等**（不只是条目数相同）。
    const after = await ledger.history('s-r20-1');
    assert.equal(after.length, before.length, '★★ 被拒的调用不许写账本（条目数必须完全相同）');
    assert.deepEqual(after, before, '★★ 被拒的调用不许写账本（账本必须逐条相等，一个字节都不许变）');
    assert.equal(
        after.filter((one) => one?.kind === 'amend').length,
        0,
        '★ 不许写 amend（目标确实没换）',
    );
    // 目标还是原来那段。
    const contract = await ledger.read('s-r20-1');
    assert.equal(contract?.objective, '旧目标全文', '★★ 目标必须还是原来那段（没被换掉）');
});

test('★★ task-20：旧验收**没有打勾**的 → 整段替换放行（没什么可丢的）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const tool = makeTools(ledger).find((one) => one.name === 'goal_lifecycle');
    const exec = { agent: { session: { id: 's-r20-2' } } };
    await declare(ledger, 's-r20-2', ['条 A', '条 B']);

    const replaced = await tool.execute({ action: 'amend', objective: '新目标全文', acceptance: [], reason: REASON }, exec);
    assert.equal(replaced?.ok, true, `★ 放行（实际：${replaced?.message}）`);
    const contract = await ledger.read('s-r20-2');
    assert.equal(contract?.objective, '新目标全文', '★ 目标换成新的了');
    assert.deepEqual(contract?.acceptance ?? [], [], '★ 旧验收被整段换掉了');
});

test('★★ task-20：旧验收为空 → 放行，且不写结案记录（没东西可结）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const tool = makeTools(ledger).find((one) => one.name === 'goal_lifecycle');
    const exec = { agent: { session: { id: 's-r20-3' } } };
    await declare(ledger, 's-r20-3', []);

    const replaced = await tool.execute({ action: 'amend', objective: '新目标全文', acceptance: [], reason: REASON }, exec);
    assert.equal(replaced?.ok, true, `★ 放行（实际：${replaced?.message}）`);
    const entries = await ledger.history('s-r20-3');
    assert.equal(
        entries.filter((one) => one?.kind === 'acceptance-closed').length,
        0,
        '★ 不许写结案记录（没东西可结）',
    );
});

test('★★ task-20：appendMilestones 不受这道闸影响：只加不删 → 已有的一条不动', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const tool = makeTools(ledger).find((one) => one.name === 'goal_lifecycle');
    const exec = { agent: { session: { id: 's-r20-4' } } };
    await declare(ledger, 's-r20-4', ['条 A', '条 B']);
    await accept(ledger, 's-r20-4', 0, '条 A');

    const appended = await tool.execute({
        action: 'amend',
        reason: REASON,
        appendMilestones: [{ title: '条 C' }],
    }, exec);
    assert.equal(appended?.ok, true, `★ 只加不删 → 放行（实际：${appended?.message}）`);
    const contract = await ledger.read('s-r20-4');
    const items = Array.isArray(contract?.acceptance) ? contract.acceptance : [];
    assert.equal(items.length, 3, '★ 追加一条，不许动已有的');
});
