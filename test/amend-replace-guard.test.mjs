/**
 * task-17：给 `goal_amend` 的「替换保护」补 8 条单元测试。
 *
 * ★ 要钉住的东西（2026-11-29 验收员实测出来的真 bug）：
 *   `goal_amend` 整段替换验收清单时，如果清单里没写到的条目**已经打过勾**，
 *   那个勾就被悄悄冲掉了（面板 6/6 掉 0/6）。
 *   以前的判据只读契约里的 `done` —— 而真实链路里 `goal_accept` **只往账本写
 *   一条 `kind:'accept'`**，契约的 `done` 永远是 false ⇒ 这道闸从来没拦过任何东西。
 *   现在判据改成「**从账本推已勾**」，并且：
 *     · 丢了已勾的条目 → **不带 `confirmReplace` 一律拒**（账本一字不写）；
 *     · 带 `confirmReplace: true` → 放行，但账本必须留一条 `acceptance-replaced`
 *       留痕，写清「冲掉了哪几条」（`lostTitles` 必须是**数组**）。
 *   另有一条安全路：`appendMilestones` = **只加不删**（已有的一条不动）。
 *
 * ★ 本文件分三层：
 *   ① 纯函数层（`detectLostAcceptance`）—— 判据本身对不对；
 *   ② 端到端层（真调 `goal_declare` / `goal_accept` / `goal_amend`，**真走账本**）；
 *   ③ 留痕层（账本里那条 `acceptance-replaced` 的形状）。
 *
 * ★ 断言只打**真返回值**，不打源码字样 —— 「源码里有 confirmReplace」不等于
 *   「运行时真的拦得住」。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    buildGoalToolDefinitions,
    detectLostAcceptance,
} from '../src/tools.js';
import { createLedger, memoryLedgerPort, reduceAcceptanceState } from '../src/ledger.js';

// ── 夹具：两条验收（第 1 条带里程碑 m1，第 2 条带里程碑 m2） ──────────────────
const ITEM_A = '第一条验收';
const ITEM_B = '第二条验收';
const ITEM_C = '第三条验收';
const MS_A = { id: 'm1', title: '里程碑甲' };
const MS_B = { id: 'm2', title: '里程碑乙' };
const MS_C = { id: 'm3', title: '里程碑丙' };

const toolOf = (defs, name) => defs.find((def) => def.name === name);

/** 每个用例一个自己的会话 id —— goalId 就是会话 id，账本互不串。 */
const execOf = (sessionId) => ({ agent: { session: { id: sessionId } } });

/** 造一个会话：工具定义 + 账本 + 会话上下文。 */
function session(sessionId) {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({
        ledger,
        downgradeApproved: async () => true,
        // 「用户当面确认」通道：只有用户真的刚说过话才允许 byUser —— 这里模拟「刚说过」。
        userSpokeAtLookup: () => Date.now(),
    });
    return { ledger, defs, exec: execOf(sessionId) };
}

/**
 * 造一个「已声明契约（2 条验收）」的会话。
 * 第 1 条带里程碑 m1，第 2 条带里程碑 m2 —— 两条的 id / 标题都不同，
 * 免得「里程碑被原样带走」那条豁免把用例变成空壳。
 */
async function declaredSession(sessionId) {
    const s = session(sessionId);
    const declared = await toolOf(s.defs, 'goal_declare').execute({
        objective: '给 goal_amend 的替换保护补回归测试',
        acceptance: [
            { title: ITEM_A, milestones: [MS_A] },
            { title: ITEM_B, milestones: [MS_B] },
        ],
    }, s.exec);
    assert.equal(declared.ok, true, `声明必须成功（实际：${declared.message}）`);
    return s;
}

/** 真走 `goal_accept` 勾掉第 1 条验收的里程碑 m1（账本里会多一条 accept 记录）。 */
async function acceptFirstItem({ defs, exec }) {
    const accepted = await toolOf(defs, 'goal_accept').execute({
        index: 1,
        milestone: MS_A.id,
        byUser: true,
    }, exec);
    assert.equal(accepted.ok, true, `勾选必须成功（实际：${accepted.message}）`);
    return accepted;
}

// ═══════════════════════════════════════════════════════════════════════════
// ① 纯函数层：detectLostAcceptance（判据本身）
// ═══════════════════════════════════════════════════════════════════════════

test('① 纯函数：旧清单里「已勾过」的那条不在新清单里 → lost 必须点名它', () => {
    const oldArr = [
        { title: ITEM_A, milestones: [MS_A] },
        { title: ITEM_B, milestones: [MS_B] },
    ];
    const newArr = [
        { title: ITEM_B, milestones: [MS_B] },
    ];

    const lost = detectLostAcceptance(oldArr, newArr, new Set([ITEM_A]));

    assert.equal(lost.length, 1, '★★ 只有「勾过且不在新清单里」的那一条算丢');
    assert.equal(lost[0].title, ITEM_A, '★★ lost 里必须点名被勾那条的标题');
    assert.equal(lost[0].index, 1, '★ index 是旧清单里的第几条（从 1 起）');
});

test('② 纯函数：同名还在 → lost 为空（哪怕里程碑内容改了）', () => {
    const oldArr = [
        { title: ITEM_A, milestones: [MS_A] },
        { title: ITEM_B, milestones: [MS_B] },
    ];
    const newArr = [
        { title: ITEM_A, milestones: [{ id: 'm1', title: '里程碑甲（改了措辞）' }] },
        { title: ITEM_B, milestones: [{ id: 'm9', title: '里程碑乙（换了 id）' }] },
    ];

    const lost = detectLostAcceptance(oldArr, newArr, new Set([ITEM_A, ITEM_B]));

    assert.equal(lost.length, 0, `★★ 同名即同一条：一条都不该算丢（实际：${JSON.stringify(lost)}）`);
});

test('③ 纯函数：没勾过的那条被删掉 → 不算丢（没进度可丢）', () => {
    const oldArr = [
        { title: ITEM_A, milestones: [MS_A] },
        { title: ITEM_B, milestones: [MS_B] },
    ];
    const newArr = [
        { title: ITEM_A, milestones: [MS_A] },
    ];

    const lost = detectLostAcceptance(oldArr, newArr, new Set());
    assert.equal(lost.length, 0, `★★ 没勾过的删掉不算丢（实际：${JSON.stringify(lost)}）`);

    // ★ 对照组：同一组输入，只把「已勾集合」改成含 ITEM_B → 必须算出丢。
    //   （没有这一条，上面那句「lost 为空」可能是判据根本没跑的空壳。）
    const control = detectLostAcceptance(oldArr, newArr, new Set([ITEM_B]));
    assert.equal(control.length, 1, '★ 对照组：同样删掉 ITEM_B，但它勾过了 → 必须算丢');
    assert.equal(control[0].title, ITEM_B, '★ 对照组也要点名是丢的哪一条');
});

// ═══════════════════════════════════════════════════════════════════════════
// ② 端到端层：真走账本（goal_declare → goal_accept → goal_amend）
// ═══════════════════════════════════════════════════════════════════════════

test('④ 端到端：勾过 → 整段替换（不含那条）→ 必须被拒（真走账本）', async () => {
    const sessionId = 't17-replace-reject';
    const { ledger, defs, exec } = await declaredSession(sessionId);
    await acceptFirstItem({ defs, exec });

    // ★ 勾选真的落在账本上（不是契约里的 done —— 真实链路里契约的 done 永远是 false）。
    const entriesBefore = await ledger.history(sessionId);
    assert.equal(
        entriesBefore.filter((one) => one.kind === 'accept').length,
        1,
        '★ 账本里确实有一条 accept 记录（判据从账本推已勾的前提）',
    );
    const revBefore = await ledger.currentRevision(sessionId);

    // ★ 整段替换：新清单里只有第 2 条，第 1 条（已勾）没了。
    const rejected = await toolOf(defs, 'goal_amend').execute({
        reason: '把验收清单整段换掉，故意丢掉已经勾过的第一条',
        acceptance: [{ title: ITEM_B, milestones: [MS_B] }],
    }, exec);

    assert.equal(rejected.ok, false, `★★ 丢掉已勾进度必须被拒（实际：${rejected.message}）`);
    assert.match(rejected.message, /【拒绝】/, '★★ 拒绝文案要抬头就说清这是拒绝');
    assert.ok(
        String(rejected.message ?? '').includes(ITEM_A),
        `★★ 拒绝文案要点名被勾那条的标题（实际：${rejected.message}）`,
    );
    assert.match(rejected.message, /confirmReplace/, '★★ 拒绝文案要教模型第二条出路');

    // 被拒 ≠ 进度被冲掉：账本一笔都没写，修订号也没推进。
    const entriesAfter = await ledger.history(sessionId);
    assert.equal(entriesAfter.length, entriesBefore.length, '★★ 被拒时账本一字没写');
    assert.equal(
        await ledger.currentRevision(sessionId),
        revBefore,
        '★★ 被拒时修订号没推进',
    );
});

test('⑤ 端到端：同一场景带 confirmReplace: true → 放行，且修订号推进了', async () => {
    const sessionId = 't17-replace-confirm';
    const { ledger, defs, exec } = await declaredSession(sessionId);
    await acceptFirstItem({ defs, exec });

    const revBefore = await ledger.currentRevision(sessionId);
    const amended = await toolOf(defs, 'goal_amend').execute({
        reason: '用户已确认要删掉这条已勾的验收，允许丢掉旧勾',
        acceptance: [{ title: ITEM_B, milestones: [MS_B] }],
        confirmReplace: true,
    }, exec);
    assert.equal(amended.ok, true, `带 confirmReplace 必须放行（实际：${amended.message}）`);

    const entries = await ledger.history(sessionId);
    const amendEntry = entries.filter((one) => one.kind === 'amend').at(-1);
    assert.ok(amendEntry, '★★ 账本里必须有一条 amend 记录');
    assert.equal(amendEntry.revision, revBefore + 1, '★★ 修订号必须推进 1');
    assert.ok(
        (await ledger.currentRevision(sessionId)) > revBefore,
        '★★ 当前修订号必须比修订前大',
    );

    const contract = await ledger.read(sessionId);
    assert.equal(contract.acceptance.length, 1, '★ 清单真的被换掉了');
    assert.equal(contract.acceptance[0].title, ITEM_B, '★ 新清单只剩第二条');
});

test('⑥ appendMilestones 只加不删：前两条原样保留（连勾的状态一起）', async () => {
    const sessionId = 't17-append-only';
    const { ledger, defs, exec } = await declaredSession(sessionId);
    await acceptFirstItem({ defs, exec });

    const amended = await toolOf(defs, 'goal_amend').execute({
        reason: '只往末尾追加一条新验收，已有的一条一个字都不动',
        appendMilestones: [{ title: ITEM_C, milestones: [MS_C] }],
    }, exec);
    assert.equal(amended.ok, true, `追加必须成功（实际：${amended.message}）`);

    const contract = await ledger.read(sessionId);
    assert.equal(contract.acceptance.length, 3, '★★ 追加后是 3 条');
    assert.deepEqual(
        contract.acceptance.map((one) => one.title),
        [ITEM_A, ITEM_B, ITEM_C],
        '★★ 前两条原样保留，新的一条在末尾',
    );

    // ★ 勾的状态也得保住（按条目标题对，不靠序号）。
    const entries = await ledger.history(sessionId);
    const state = reduceAcceptanceState(entries, contract.acceptance);
    const byTitle = new Map(state.items.map((one) => [one.title, one]));
    assert.equal(byTitle.get(ITEM_A).milestones[0].checked, true, '★★ 第 1 条的勾必须还在');
    assert.equal(byTitle.get(ITEM_B).milestones[0].checked, false, '★ 第 2 条本来没勾过');
    assert.equal(byTitle.get(ITEM_C).milestones[0].checked, false, '★ 新追加的那条不许凭空是勾的');
});

test('⑦ appendMilestones 与 acceptance 同传 → 被拒（两条路不能一起走）', async () => {
    const sessionId = 't17-two-roads';
    const { ledger, defs, exec } = await declaredSession(sessionId);
    const revBefore = await ledger.currentRevision(sessionId);

    const rejected = await toolOf(defs, 'goal_amend').execute({
        reason: '同时传了整段替换和只追加两条路，应该被拒',
        acceptance: [{ title: ITEM_B, milestones: [MS_B] }],
        appendMilestones: [{ title: ITEM_C, milestones: [MS_C] }],
    }, exec);

    assert.equal(rejected.ok, false, '★★ 同传两条路必须被拒');
    assert.ok(
        String(rejected.message ?? '').includes('两条路不能一起走'),
        `★★ 拒绝文案要写清「两条路不能一起走」（实际：${rejected.message}）`,
    );
    assert.equal(
        await ledger.currentRevision(sessionId),
        revBefore,
        '★★ 被拒时修订号没推进（账本一字没写）',
    );
});

test('⑧ 账本真能记下「冲掉了哪几条」：kind=acceptance-replaced，lostTitles 是数组', async () => {
    const sessionId = 't17-ledger-trace';
    const { ledger, defs, exec } = await declaredSession(sessionId);
    await acceptFirstItem({ defs, exec });

    const amended = await toolOf(defs, 'goal_amend').execute({
        reason: '用户已确认要删掉这条已勾的验收，允许丢掉旧勾',
        acceptance: [{ title: ITEM_B, milestones: [MS_B] }],
        confirmReplace: true,
    }, exec);
    assert.equal(amended.ok, true, `带 confirmReplace 必须放行（实际：${amended.message}）`);

    const entries = await ledger.history(sessionId);
    const replaced = entries.filter((one) => one.kind === 'acceptance-replaced');
    assert.equal(replaced.length, 1, '★★ 账本里必须留一条 acceptance-replaced 留痕');
    assert.equal(replaced[0].lostCount, 1, '★★ 留痕要写清冲掉了 1 条');
    assert.ok(
        Array.isArray(replaced[0].lostTitles),
        '★★ lostTitles 必须是数组（不是 {0:...} 这种被摊平的对象形状）',
    );
    assert.deepEqual(replaced[0].lostTitles, [ITEM_A], '★★ lostTitles 要点名被冲掉的那一条');
});
