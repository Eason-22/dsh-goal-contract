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
    detectDroppedAcceptance,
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

// ═══════════════════════════════════════════════════════════════════════════
// ③ task-2：替换闸的第二轮回归（task-1 改完实现后补的 5 条）
//
// ★ 这一轮要钉住的是「**整段替换**到底被不被说清」：
//   · 一条都没勾过时也必须**逐条点名**（用户 2026-11-29 真正踩到的坑）；
//   · 条目同名、但里程碑被换掉时，旧勾会被**作废** → 不带 confirmReplace 必须被拒；
//   · 纯追加 / 只改目标**不许**报「整段替换」（误报比漏报更烦）；
//   · `detectDroppedAcceptance` 纯函数本身的判据。
//
// ★ 断言只打**真返回值**：数字一律用**实测值**，不猜（每条用例的注释里写明实测到的是什么）。
// ═══════════════════════════════════════════════════════════════════════════

// ⑨ 用的第 4、5 条验收 + 额外里程碑（文件顶部已有 ITEM_A/ITEM_B/ITEM_C、MS_A/MS_B/MS_C）。
const ITEM_D = '第四条验收';
const ITEM_E = '第五条验收';
const MS_D = { id: 'm4', title: '里程碑丁' };
const MS_E = { id: 'm5', title: '里程碑戊' };
const MS_E2 = { id: 'm6', title: '里程碑己' };

/** ⑨ 用：声明 5 条验收（第 5 条带 2 个里程碑）。 */
const FIVE_ITEMS = [
    { title: ITEM_A, milestones: [MS_A] },
    { title: ITEM_B, milestones: [MS_B] },
    { title: ITEM_C, milestones: [MS_C] },
    { title: ITEM_D, milestones: [MS_D] },
    { title: ITEM_E, milestones: [MS_E, MS_E2] },
];

/** 造一个「已声明契约（自定义验收清单）」的会话。 */
async function declaredWith(sessionId, acceptance) {
    const s = session(sessionId);
    const declared = await toolOf(s.defs, 'goal_declare').execute({
        objective: '给 goal_amend 的替换保护补回归测试',
        acceptance,
    }, s.exec);
    assert.equal(declared.ok, true, `声明必须成功（实际：${declared.message}）`);
    return s;
}

test('⑨ 一条都没勾 → 整段替换成 1 条 → 放行，但必须逐条点名说清删了什么', async () => {
    const sessionId = 't2-drop-report';
    const { ledger, defs, exec } = await declaredWith(sessionId, FIVE_ITEMS);
    // ★ 刻意**不调 goal_accept** —— 一条都没勾过（用户 2026-11-29 踩到的正是这一档）。

    const amended = await toolOf(defs, 'goal_amend').execute({
        reason: '把五条验收整段换成一条新的',
        acceptance: [{ title: '新验收', milestones: [{ id: 'm1', title: '新里程碑' }] }],
    }, exec);

    // ★ 没有进度可丢 ⇒ **不许被拒**（拒了就等于「改个清单还要用户点头」）。
    assert.equal(amended.ok, true, `★★ 一条都没勾 → 不该被拒（实际：${amended.message}）`);

    // ★ 实测口径（**这个数字别改**）：新清单那条叫「新验收」，跟旧的 5 条**一条同名都没有**
    //   ⇒ 找不到了的是**全部 5 条** ⇒ 被整段替换掉的就是 **5 条**。
    //   （施工单当初写的是「4 条」，是算错了：以为 5→1 会留下 1 条同名的。
    //     实测 droppedCount=5、droppedTitles 5 条、账本留痕 droppedCount=5 —— 三处都是 5。）
    assert.ok(
        String(amended.message ?? '').includes('整段替换掉了 5 条'),
        `★★ message 必须点名「整段替换掉了 5 条」（实际：${amended.message}）`,
    );
    // ★ 光报个数不够 —— 被删掉的标题必须**逐条**出现在 message 里（至少两条，防止只报数不点名）。
    const mentioned = [ITEM_A, ITEM_B, ITEM_C, ITEM_D, ITEM_E]
        .filter((title) => String(amended.message ?? '').includes(title));
    assert.ok(
        mentioned.length >= 2,
        `★★ message 至少要点名两条被删掉的标题（实际点名：${JSON.stringify(mentioned)}）`,
    );

    // ★ 结构化字段（不许只靠 message 里那一句话）。
    assert.ok(amended.acceptanceReplaced, '★★ 返回值必须有 acceptanceReplaced');
    assert.equal(amended.acceptanceReplaced.droppedCount, 5, '★★ droppedCount 必须是 5');
    assert.ok(Array.isArray(amended.acceptanceReplaced.droppedTitles), '★★ droppedTitles 必须是数组');
    assert.equal(amended.acceptanceReplaced.droppedTitles.length, 5, '★★ droppedTitles 长度必须是 5');
    assert.equal(amended.acceptanceReplaced.lostCount, 0, '★ 一条都没勾 → lostCount 是 0（没进度可丢）');

    // ★ 留痕：账本里必须有一条 acceptance-replaced，写清替换掉了哪几条。
    const entries = await ledger.history(sessionId);
    const replaced = entries.filter((one) => one.kind === 'acceptance-replaced');
    assert.equal(replaced.length, 1, '★★ 账本里必须留一条 acceptance-replaced 留痕');
    assert.equal(replaced[0].droppedCount, 5, '★★ 留痕要写清替换掉了 5 条');
    assert.deepEqual(
        replaced[0].droppedTitles,
        [ITEM_A, ITEM_B, ITEM_C, ITEM_D, ITEM_E],
        '★★ 留痕要逐条点名被替换掉的那几条',
    );
});

test('⑩ 条目同名、里程碑 id 与标题全换（旧勾会被作废）→ 不带 confirmReplace 必须被拒', async () => {
    const sessionId = 't2-voided-reject';
    const { ledger, defs, exec } = await declaredSession(sessionId);
    await acceptFirstItem({ defs, exec });

    const entriesBefore = await ledger.history(sessionId);
    const revBefore = await ledger.currentRevision(sessionId);

    // ★ 条目标题没变（闸按标题配对 ⇒ 看不见「条目丢了」），
    //   但它下面的里程碑 id 与标题**全换了** ⇒ 迁移认不出原来那条 ⇒ 那个勾会被作废。
    const rejected = await toolOf(defs, 'goal_amend').execute({
        reason: '条目同名，但里程碑的 id 与标题全换了',
        acceptance: [
            { title: ITEM_A, milestones: [{ id: 'brand-new', title: '全新的里程碑' }] },
            { title: ITEM_B, milestones: [MS_B] },
        ],
    }, exec);

    assert.equal(rejected.ok, false, `★★ 勾会被作废 ⇒ 必须被拒（实际：${rejected.message}）`);
    assert.match(rejected.message, /【拒绝】/, '★★ 拒绝文案要抬头就说清这是拒绝');
    assert.ok(
        String(rejected.message ?? '').includes('作废'),
        `★★ 拒绝文案要说清「勾会被作废」（实际：${rejected.message}）`,
    );
    assert.ok(
        String(rejected.message ?? '').includes('里程碑甲'),
        `★★ 拒绝文案要点名被作废的那个里程碑（实际：${rejected.message}）`,
    );

    // ★ 被拒 ≠ 进度被冲掉：账本一字都没写、修订号也没推进。
    const entriesAfter = await ledger.history(sessionId);
    assert.equal(entriesAfter.length, entriesBefore.length, '★★ 被拒时账本一字没写');
    assert.equal(
        await ledger.currentRevision(sessionId),
        revBefore,
        '★★ 被拒时修订号没推进',
    );
});

test('⑩b 对照组：同一场景带 confirmReplace: true → 放行，且放行也不能静默', async () => {
    const sessionId = 't2-voided-confirm';
    const { ledger, defs, exec } = await declaredSession(sessionId);
    await acceptFirstItem({ defs, exec });

    const entriesBefore = await ledger.history(sessionId);

    const amended = await toolOf(defs, 'goal_amend').execute({
        reason: '条目同名、里程碑全换，用户已确认放行',
        acceptance: [
            { title: ITEM_A, milestones: [{ id: 'brand-new', title: '全新的里程碑' }] },
            { title: ITEM_B, milestones: [MS_B] },
        ],
        confirmReplace: true,
    }, exec);

    // ★ 对照组：用户确认了就放行（不许一直拦着）。
    assert.equal(amended.ok, true, `★★ 带 confirmReplace 必须放行（实际：${amended.message}）`);

    // ★ 放行也不许静默：作废了几个勾、是哪一条，必须说清。
    assert.equal(amended.acceptanceReplaced.voided, 1, '★★ acceptanceReplaced.voided 必须是 1');
    assert.equal(
        amended.milestoneMigration.voidedItems.length,
        1,
        '★★ milestoneMigration.voidedItems 必须点名那一条被作废的里程碑',
    );
    assert.ok(
        String(amended.milestoneMigration.voidedItems[0]).includes('里程碑甲'),
        `★★ 被作废的必须是「里程碑甲」（实际：${amended.milestoneMigration.voidedItems[0]}）`,
    );
    assert.ok(
        String(amended.milestoneMigration.voidedItems[0]).includes(MS_A.id),
        `★★ 被作废的那条要带上原里程碑 id（实际：${amended.milestoneMigration.voidedItems[0]}）`,
    );

    // ★ 这次修订本身必须留在账本里（**按 kind 判，不数条数**：留痕行的条数会随实现增减）。
    const entriesAfter = await ledger.history(sessionId);
    const kindsAfter = entriesAfter.map((one) => one.kind);
    assert.ok(
        kindsAfter.includes('amend'),
        `★★ 账本里必须有一条 amend 记录（实际 kinds：${JSON.stringify(kindsAfter)}）`,
    );
    assert.ok(
        entriesAfter.length > entriesBefore.length,
        `★★ 放行后账本必须多出记录（实际 ${entriesBefore.length} → ${entriesAfter.length}）`,
    );
});

test('⑩c 对照组：带 confirmReplace 放行 → 账本里必须多一条 acceptance-replaced 留痕', async () => {
    const sessionId = 't2-voided-confirm-trace';
    const { ledger, defs, exec } = await declaredSession(sessionId);
    await acceptFirstItem({ defs, exec });

    const amended = await toolOf(defs, 'goal_amend').execute({
        reason: '条目同名、里程碑全换，用户已确认放行',
        acceptance: [
            { title: ITEM_A, milestones: [{ id: 'brand-new', title: '全新的里程碑' }] },
            { title: ITEM_B, milestones: [MS_B] },
        ],
        confirmReplace: true,
    }, exec);
    assert.equal(amended.ok, true, `带 confirmReplace 必须放行（实际：${amended.message}）`);

    // ★★ 施工单要求的留痕：这一类（条目还在、只有里程碑的勾被作废）也必须留痕。
    const entries = await ledger.history(sessionId);
    const replaced = entries.filter((one) => one.kind === 'acceptance-replaced');
    assert.equal(
        replaced.length,
        1,
        '★★ 账本里必须多一条 acceptance-replaced 留痕'
        + `（实际 ${replaced.length} 条；账本 kinds：${JSON.stringify(entries.map((one) => one.kind))}）`
        + ' —— 这一类曾经**不留痕**（留痕条件只有「整段替换掉了条目」或「丢了已勾条目」两种）；'
        + '主代理已裁决改 src 补上 `|| migration.voided > 0`，本用例钉住的就是那个行为',
    );
});

test('⑪ 原样写回 + 末尾追加 → 不许出现「整段替换」字样，勾也得保住', async () => {
    const sessionId = 't2-append-no-false-alarm';
    const { ledger, defs, exec } = await declaredSession(sessionId);
    await acceptFirstItem({ defs, exec });

    const amended = await toolOf(defs, 'goal_amend').execute({
        reason: '原来的两条原样写回，末尾再加一条新的',
        acceptance: [
            { title: ITEM_A, milestones: [MS_A] },
            { title: ITEM_B, milestones: [MS_B] },
            { title: ITEM_C, milestones: [MS_C] },
        ],
    }, exec);

    assert.equal(amended.ok, true, `★★ 追加必须成功（实际：${amended.message}）`);
    assert.ok(
        !String(amended.message ?? '').includes('整段替换掉了'),
        `★★ 纯追加不许报「整段替换掉了」（实际：${amended.message}）`,
    );
    assert.equal(amended.acceptanceReplaced.droppedCount, 0, '★★ droppedCount 必须是 0（一条都没被替换掉）');

    // ★ 勾的状态也得保住（按条目标题对，不靠序号）。
    const entries = await ledger.history(sessionId);
    const contract = await ledger.read(sessionId);
    const state = reduceAcceptanceState(entries, contract.acceptance);
    const byTitle = new Map(state.items.map((one) => [one.title, one]));
    assert.equal(byTitle.get(ITEM_A).milestones[0].checked, true, '★★ 第 1 条的勾必须还在');
});

test('⑫ 只改 objective、不传 acceptance → 不许出现「整段替换」字样', async () => {
    const sessionId = 't2-objective-only';
    const { defs, exec } = await declaredSession(sessionId);
    await acceptFirstItem({ defs, exec });

    const amended = await toolOf(defs, 'goal_amend').execute({
        reason: '只换一个目标陈述，不碰验收清单',
        objective: '换一个目标陈述',
    }, exec);

    assert.equal(amended.ok, true, `★★ 只改目标必须成功（实际：${amended.message}）`);
    assert.ok(
        !String(amended.message ?? '').includes('整段替换掉了'),
        `★★ 没碰验收清单就不许报「整段替换掉了」（实际：${amended.message}）`,
    );
    assert.equal(amended.acceptanceReplaced.droppedCount, 0, '★★ droppedCount 必须是 0');
});

test('⑬ 纯函数：detectDroppedAcceptance —— 同名不算被替换，认不出名字的才算', () => {
    const oldArr = [
        { title: ITEM_A, milestones: [MS_A, MS_E2] },
        { title: ITEM_B, milestones: [MS_B] },
    ];

    // · 新清单里还留着同名的那条 → 只报**找不到了**的那条。
    const dropped = detectDroppedAcceptance(oldArr, [{ title: ITEM_A, milestones: [MS_A] }]);
    assert.equal(dropped.length, 1, `★★ 只该报 1 条（实际：${JSON.stringify(dropped)}）`);
    assert.equal(dropped[0].index, 2, '★★ index 是旧清单里的第几条（从 1 起）');
    assert.equal(dropped[0].title, ITEM_B, '★★ 必须点名被替换掉的那条');
    assert.equal(dropped[0].milestoneCount, 1, '★★ milestoneCount 是它下面的里程碑个数');

    // · 全都同名 → 一条都不算被替换（哪怕里程碑内容改了）。
    assert.deepEqual(
        detectDroppedAcceptance(oldArr, [
            { title: ITEM_A, milestones: [MS_A] },
            { title: ITEM_B, milestones: [{ id: 'brand-new', title: '全新的里程碑' }] },
        ]),
        [],
        '★★ 同名的条目一条都不算被替换掉',
    );

    // · 空数组 / null 不许抛错（纯函数：什么输入都不炸）。
    assert.doesNotThrow(() => detectDroppedAcceptance([], []), '★★ 空数组不许抛错');
    assert.doesNotThrow(() => detectDroppedAcceptance(null, null), '★★ null 不许抛错');
});

// ═══════════════════════════════════════════════════════════════════════════
// ④ task-7：`goal_declare` 的替换闸（重复声明也会整段替换 acceptance）
//
// ★ 为什么要有这一组：`goal_declare` 走的是**修订**路径，它把整份 acceptance 换掉。
//   以前模型只要「再声明一次」就能绕过 goal_amend 那道替换闸 —— 同一个后果
//   （已勾的里程碑被悄悄冲掉），换一条路走。现在 declare 也接同一把尺子。
//
// ★ 六条各自钉住一个行为：
//   ⑭ 丢已勾条目 → 拒绝（账本一字不写、修订号不动）
//   ⑮ 里程碑被作废 → 拒绝（条目标题没变也拦得住）
//   ⑯ 首次声明 → 放行（没有旧契约就没有「丢」可言）
//   ⑰ 一条没勾 → 放行（不新增打扰）
//   ⑱ 出口可用（带 confirmReplace:true 真能走通，不是死路）
//   ⑲ amend 侧未受影响（拒绝文案首行逐字节不变）
// ═══════════════════════════════════════════════════════════════════════════

// ⑭ / ⑱ 用：5 条验收，每条 1 个里程碑，标题互不相同。
const DECLARE_FIVE_ITEMS = [
    { title: ITEM_A, milestones: [MS_A] },
    { title: ITEM_B, milestones: [MS_B] },
    { title: ITEM_C, milestones: [MS_C] },
    { title: ITEM_D, milestones: [MS_D] },
    { title: ITEM_E, milestones: [MS_E] },
];

/** ⑭ / ⑱ 用：新清单的标题跟旧的 5 条**一条同名都没有** ⇒ 全被换掉。 */
const DECLARE_BRAND_NEW_ITEMS = [
    { title: '全新第六条验收', milestones: [{ id: 'n1', title: '全新里程碑一' }] },
    { title: '全新第七条验收', milestones: [{ id: 'n2', title: '全新里程碑二' }] },
];

test('⑭ 重复声明会丢掉已勾条目 → 必须被拒（账本一字不写、修订号不动）', async () => {
    const sessionId = 't7-declare-reject';
    const { ledger, defs, exec } = session(sessionId);

    const first = await toolOf(defs, 'goal_declare').execute({
        objective: '第一次声明的目标陈述',
        acceptance: DECLARE_FIVE_ITEMS,
    }, exec);
    assert.equal(first.ok, true, `首次声明必须成功（实际：${first.message}）`);
    await acceptFirstItem({ defs, exec });

    const entriesBefore = await ledger.history(sessionId);
    const revBefore = await ledger.currentRevision(sessionId);

    // ★ 再声明一次，清单换成**全部不同标题** ⇒ 已勾的那条（第一条验收）没了。
    const rejected = await toolOf(defs, 'goal_declare').execute({
        objective: '第一次声明的目标陈述',
        acceptance: DECLARE_BRAND_NEW_ITEMS,
    }, exec);

    assert.equal(rejected.ok, false, `★★ 丢掉已勾进度必须被拒（实际：${rejected.message}）`);
    assert.match(rejected.message, /【拒绝】/, '★★ 拒绝文案要抬头就说清这是拒绝');
    assert.ok(
        String(rejected.message ?? '').includes('goal_declare'),
        `★★ 拒绝文案要点名是哪个工具（实际：${rejected.message}）`,
    );
    assert.ok(
        String(rejected.message ?? '').includes(ITEM_A),
        `★★ 拒绝文案要点名被删掉的那条（实际：${rejected.message}）`,
    );
    assert.ok(
        String(rejected.message ?? '').includes('confirmReplace'),
        `★★ 拒绝文案要教第二条出路 confirmReplace（实际：${rejected.message}）`,
    );

    // ★ 被拒 ≠ 进度被冲掉：账本一笔都没写、修订号也没推进。
    const entriesAfter = await ledger.history(sessionId);
    assert.equal(entriesAfter.length, entriesBefore.length, '★★ 被拒时账本一字没写');
    assert.equal(
        await ledger.currentRevision(sessionId),
        revBefore,
        '★★ 被拒时修订号没推进',
    );
});

test('⑮ 重复声明：条目标题没变但里程碑全换 → 勾会被作废 → 必须被拒', async () => {
    const sessionId = 't7-declare-voided';
    const { ledger, defs, exec } = await declaredSession(sessionId);
    await acceptFirstItem({ defs, exec });

    const entriesBefore = await ledger.history(sessionId);

    // ★ 条目标题**不变**（按标题配对看不见「条目丢了」），
    //   但它下面的里程碑 id 与标题**全换了** ⇒ 那个勾会被作废。
    const rejected = await toolOf(defs, 'goal_declare').execute({
        objective: '给 goal_amend 的替换保护补回归测试',
        acceptance: [
            { title: ITEM_A, milestones: [{ id: 'brand-new', title: '全新的里程碑' }] },
            { title: ITEM_B, milestones: [MS_B] },
        ],
    }, exec);

    assert.equal(rejected.ok, false, `★★ 勾会被作废 ⇒ 必须被拒（实际：${rejected.message}）`);
    assert.ok(
        String(rejected.message ?? '').includes('作废'),
        `★★ 拒绝文案要说清「勾会被作废」（实际：${rejected.message}）`,
    );
    assert.ok(
        String(rejected.message ?? '').includes('里程碑甲'),
        `★★ 拒绝文案要点名被作废的那个里程碑（实际：${rejected.message}）`,
    );

    const entriesAfter = await ledger.history(sessionId);
    assert.equal(entriesAfter.length, entriesBefore.length, '★★ 被拒时账本一字没写');
});

test('⑯ 全新会话首次声明 → 放行（没有旧契约，就没有「丢进度」可言）', async () => {
    const sessionId = 't7-declare-first';
    const { defs, exec } = session(sessionId);

    const declared = await toolOf(defs, 'goal_declare').execute({
        objective: '全新会话的第一次声明',
        acceptance: [
            { title: ITEM_A, milestones: [MS_A] },
            { title: ITEM_B, milestones: [MS_B] },
        ],
    }, exec);

    assert.equal(declared.ok, true, `★★ 首次声明必须放行（实际：${declared.message}）`);
    assert.ok(
        !String(declared.message ?? '').includes('【拒绝】'),
        `★★ 首次声明不该出现拒绝文案（实际：${declared.message}）`,
    );
});

test('⑰ 重复声明但一条都没勾 → 放行（不新增打扰）', async () => {
    const sessionId = 't7-declare-nothing-checked';
    const { defs, exec } = await declaredSession(sessionId);
    // ★ 刻意**不调 goal_accept** —— 一条都没勾过。

    const declared = await toolOf(defs, 'goal_declare').execute({
        objective: '给 goal_amend 的替换保护补回归测试',
        acceptance: [
            { title: '全新的第八条验收', milestones: [{ id: 'n3', title: '全新里程碑三' }] },
        ],
    }, exec);

    assert.equal(declared.ok, true, `★★ 一条没勾 → 必须放行（实际：${declared.message}）`);
    assert.ok(
        !String(declared.message ?? '').includes('【拒绝】'),
        `★★ 一条没勾 → message 不该含【拒绝】（实际：${declared.message}）`,
    );
});

test('⑱ 重复声明带 confirmReplace: true → 放行（拒绝文案教的那条出路不是死路）', async () => {
    const sessionId = 't7-declare-confirm';
    const { ledger, defs, exec } = session(sessionId);

    await toolOf(defs, 'goal_declare').execute({
        objective: '第一次声明的目标陈述',
        acceptance: DECLARE_FIVE_ITEMS,
    }, exec);
    await acceptFirstItem({ defs, exec });
    const revBefore = await ledger.currentRevision(sessionId);

    const declared = await toolOf(defs, 'goal_declare').execute({
        objective: '第一次声明的目标陈述',
        acceptance: DECLARE_BRAND_NEW_ITEMS,
        confirmReplace: true,
    }, exec);

    assert.equal(declared.ok, true, `★★ 带 confirmReplace 必须放行（实际：${declared.message}）`);
    assert.equal(
        await ledger.currentRevision(sessionId),
        revBefore + 1,
        '★★ 放行后修订号必须 +1',
    );

    // ★ 契约真的换成新清单了（不是嘴上说放行、账本里还是旧的）。
    const contract = await ledger.read(sessionId);
    assert.deepEqual(
        contract.acceptance.map((one) => one.title),
        ['全新第六条验收', '全新第七条验收'],
        '★★ 契约真的变成新清单',
    );
});

test('⑲ amend 侧未受影响：拒绝文案的第一行必须逐字节不变', async () => {
    const sessionId = 't7-amend-untouched';
    const { ledger, defs, exec } = await declaredSession(sessionId);
    await acceptFirstItem({ defs, exec });

    const rejected = await toolOf(defs, 'goal_amend').execute({
        reason: '整段替换掉已勾的那条',
        acceptance: [{ title: ITEM_B, milestones: [MS_B] }],
    }, exec);

    assert.equal(rejected.ok, false, `★★ amend 侧仍必须被拒（实际：${rejected.message}）`);
    // ★ 全等，不许用 includes —— declare 侧接了同一把尺子之后，
    //   amend 侧的抬头**一个字节都不许变**（否则模型收到的指示就串了）。
    assert.equal(
        String(rejected.message ?? '').split('\n')[0],
        '【拒绝】这次 goal_amend 会把已打勾的里程碑冲掉，账本一笔都没写、目标也没变。',
        '★★ amend 侧拒绝文案的首行必须逐字节不变',
    );
});
