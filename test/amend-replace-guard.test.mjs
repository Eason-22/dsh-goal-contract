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
 *   ② 端到端层（真调 `goal_lifecycle` / `goal_accept` / `goal_amend`，**真走账本**）；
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

/**
 * 造一个会话：工具定义 + 账本 + 会话上下文。
 *
 * ★ deps 用来**注入问句卡通道**（approvalLookup）—— task-10 起，
 *   `confirmReplace: true` 不再是自助开关：放行前必须有一张**窗口内的问句卡**，
 *   而且卡里要写清这次到底要作废哪几条（拿不到卡 = 一律拒绝）。
 *   不传 deps = 宿主没接线（那条路也必须拒绝，见 ㉔）。
 */
function session(sessionId, deps = {}) {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({
        ledger,
        downgradeApproved: async () => true,
        // 「用户当面确认」通道：只有用户真的刚说过话才允许 byUser —— 这里模拟「刚说过」。
        userSpokeAtLookup: () => Date.now(),
        ...deps,
    });
    return { ledger, defs, exec: execOf(sessionId) };
}

/**
 * 造一张「用户真的被问过了」的假问句卡（ask_user_question 的证据）。
 *
 * ★ 系统的判据是**按卡里的原文逐条核对**：被冲掉的条目标题 + 被作废里程碑的 id
 *   必须都出现在文本里，缺一个就拒（防「弹张无关的卡蒙混过关」）。
 * ★ `at: Date.now()` = 就在窗口内（USER_APPROVAL_WINDOW_MS 30 分钟）。
 *
 * @param {string} text 卡的原文（问题文本）。
 * @returns {() => {at: number, question: string, evidence: string}}
 */
function askCardCovering(text) {
    const evidence = String(text ?? '');
    return () => ({ at: Date.now(), question: evidence, evidence });
}

/** 一张覆盖「第 1 条验收 / 里程碑 m1」的卡（被作废的是第一条下面那个 m1）。 */
const CARD_FOR_ITEM_A_M1 = '确认作废「第一条验收」下面的里程碑 m1 吗？（这个勾会消失，且不可恢复）';

/**
 * 造一个「已声明契约（2 条验收）」的会话。
 * 第 1 条带里程碑 m1，第 2 条带里程碑 m2 —— 两条的 id / 标题都不同，
 * 免得「里程碑被原样带走」那条豁免把用例变成空壳。
 */
async function declaredSession(sessionId, deps = {}) {
    const s = session(sessionId, deps);
    const declared = await toolOf(s.defs, 'goal_lifecycle').execute({ action: 'declare',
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
    const accepted = await toolOf(defs, 'goal_milestone').execute({ action: 'accept',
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
// ② 端到端层：真走账本（goal_lifecycle → goal_accept → goal_amend）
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
    const rejected = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend', action: 'amend',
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
    // ★ task-10：`confirmReplace` 现在只是「我已经问过用户了」，**真正的证据是那张问句卡** ——
    //   所以这条用例必须注入一张写清了「要作废哪几条」的卡，否则它表达的就不是
    //   「用户真的同意了 → 放行」，而是「模型自己填个参数就能抹掉用户的进度」。
    const { ledger, defs, exec } = await declaredSession(sessionId, {
        approvalLookup: askCardCovering(CARD_FOR_ITEM_A_M1),
    });
    await acceptFirstItem({ defs, exec });

    const revBefore = await ledger.currentRevision(sessionId);
    const amended = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend', action: 'amend',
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

    const amended = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend', action: 'amend',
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

    const rejected = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend', action: 'amend',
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
    // ★ task-10：放行需要一张写清「要作废哪几条」的问句卡（见 ⑤ 的注释）。
    const { ledger, defs, exec } = await declaredSession(sessionId, {
        approvalLookup: askCardCovering(CARD_FOR_ITEM_A_M1),
    });
    await acceptFirstItem({ defs, exec });

    const amended = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend', action: 'amend',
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
async function declaredWith(sessionId, acceptance, deps = {}) {
    const s = session(sessionId, deps);
    const declared = await toolOf(s.defs, 'goal_lifecycle').execute({ action: 'declare',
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

    const amended = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend', action: 'amend',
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
    const rejected = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend', action: 'amend',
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
    // ★ task-10：放行需要一张写清「要作废哪几条」的问句卡（见 ⑤ 的注释）。
    const { ledger, defs, exec } = await declaredSession(sessionId, {
        approvalLookup: askCardCovering(CARD_FOR_ITEM_A_M1),
    });
    await acceptFirstItem({ defs, exec });

    const entriesBefore = await ledger.history(sessionId);

    const amended = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend', action: 'amend',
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
    // ★ task-10：放行需要一张写清「要作废哪几条」的问句卡（见 ⑤ 的注释）。
    const { ledger, defs, exec } = await declaredSession(sessionId, {
        approvalLookup: askCardCovering(CARD_FOR_ITEM_A_M1),
    });
    await acceptFirstItem({ defs, exec });

    const amended = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend', action: 'amend',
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

    const amended = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend', action: 'amend',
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

    const amended = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend', action: 'amend',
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
// ④ task-7：`goal_lifecycle` 的替换闸（重复声明也会整段替换 acceptance）
//
// ★ 为什么要有这一组：`goal_lifecycle` 走的是**修订**路径，它把整份 acceptance 换掉。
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

    const first = await toolOf(defs, 'goal_lifecycle').execute({ action: 'declare',
        objective: '第一次声明的目标陈述',
        acceptance: DECLARE_FIVE_ITEMS,
    }, exec);
    assert.equal(first.ok, true, `首次声明必须成功（实际：${first.message}）`);
    await acceptFirstItem({ defs, exec });

    const entriesBefore = await ledger.history(sessionId);
    const revBefore = await ledger.currentRevision(sessionId);

    // ★ 再声明一次，清单换成**全部不同标题** ⇒ 已勾的那条（第一条验收）没了。
    const rejected = await toolOf(defs, 'goal_lifecycle').execute({ action: 'declare',
        objective: '第一次声明的目标陈述',
        acceptance: DECLARE_BRAND_NEW_ITEMS,
    }, exec);

    assert.equal(rejected.ok, false, `★★ 丢掉已勾进度必须被拒（实际：${rejected.message}）`);
    assert.match(rejected.message, /【拒绝】/, '★★ 拒绝文案要抬头就说清这是拒绝');
    assert.ok(
        String(rejected.message ?? '').includes('goal_lifecycle'),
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
    const rejected = await toolOf(defs, 'goal_lifecycle').execute({ action: 'declare',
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

    const declared = await toolOf(defs, 'goal_lifecycle').execute({ action: 'declare',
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

    const declared = await toolOf(defs, 'goal_lifecycle').execute({ action: 'declare',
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
    // ★ task-10：declare 侧接的是同一把尺子 —— 放行同样要有一张写清「要作废哪几条」的问句卡。
    const { ledger, defs, exec } = session(sessionId, {
        approvalLookup: askCardCovering(CARD_FOR_ITEM_A_M1),
    });

    await toolOf(defs, 'goal_lifecycle').execute({ action: 'declare',
        objective: '第一次声明的目标陈述',
        acceptance: DECLARE_FIVE_ITEMS,
    }, exec);
    await acceptFirstItem({ defs, exec });
    const revBefore = await ledger.currentRevision(sessionId);

    const declared = await toolOf(defs, 'goal_lifecycle').execute({ action: 'declare',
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

    const rejected = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend', action: 'amend',
        reason: '整段替换掉已勾的那条',
        acceptance: [{ title: ITEM_B, milestones: [MS_B] }],
    }, exec);

    assert.equal(rejected.ok, false, `★★ amend 侧仍必须被拒（实际：${rejected.message}）`);
    // ★ 全等，不许用 includes —— declare 侧接了同一把尺子之后，
    //   amend 侧的抬头**一个字节都不许变**（否则模型收到的指示就串了）。
    // ★★ v5（0.5.0）/ P3-2：工具名从 `goal_contract` 收敛成 `goal`（4 工具 13 动作）
    //   ⇒ 抬头里的名字跟着换；**其余每一个字节仍然逐字钉死**（这行的用意是防漂移，
    //   不是防改名 —— 改名是 P3-2 的既定改动，已经在别处钉过）。
    assert.equal(
        String(rejected.message ?? '').split('\n')[0],
        '【拒绝】这次 goal_lifecycle（action:"amend"） 会把已打勾的里程碑冲掉，账本一笔都没写、目标也没变。',
        '★★ amend 侧拒绝文案的首行必须逐字节不变（除 P3-2 的工具名）',
    );
});

// ═══════════════════════════════════════════════════════════════════════════
// ⑤ task-10：`confirmReplace` 的新语义 —— **必须有 ask 卡证据才放行**
//
// ★ 为什么要有这一组（task-9 把 confirmReplace 从「自助开关」改成「证据闸」）：
//   `confirmReplace` 是**模型自己**填的参数。以前它等于「我自己下命令删掉用户挣到的勾」——
//   真机上 16 个已勾里程碑就是这么没的（生产账本 session-7cd08de3 第 178/179 行）。
//   现在它只表示「我已经问过用户了」，真正的证据是**那张问句卡**（ask_user_question），
//   而且卡里必须写清这次到底要作废哪几条（系统按卡里的原文**逐条核对**）。
//
// ★ 五条各自钉住一个走向：
//   ⑳ 无卡 + 有损失 + 带 confirmReplace → 拒绝（并教模型去弹卡）
//   ㉑ 有卡但卡里没写清要作废什么 → 拒绝（防「弹张无关的卡蒙混过关」）
//   ㉒ 有卡且写清了 → 放行，账本留痕
//   ㉓ 无损失时不阻塞（回归保护：改措辞不该去问用户）
//   ㉔ 通道没接线 → 拒绝（fail-closed：不接线不能变成放行）
// ═══════════════════════════════════════════════════════════════════════════

test('⑳ 无问句卡 + 有损失 + 带 confirmReplace → 必须被拒（并教模型去弹卡）', async () => {
    const sessionId = 't10-no-ask-card';
    // ★ 通道**接好了**，但窗口内查不到卡（返回 null）——
    //   这正是「模型没问用户，自己填了个 confirmReplace 就想抹掉用户的进度」。
    const { ledger, defs, exec } = await declaredSession(sessionId, {
        approvalLookup: () => null,
    });
    await acceptFirstItem({ defs, exec });

    const entriesBefore = await ledger.history(sessionId);
    const revBefore = await ledger.currentRevision(sessionId);

    const rejected = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend', action: 'amend',
        reason: '用户已确认要删掉这条已勾的验收',
        acceptance: [{ title: ITEM_B, milestones: [MS_B] }],
        confirmReplace: true,
    }, exec);

    assert.equal(rejected.ok, false, `★★ 没有问句卡 ⇒ 必须被拒（实际：${rejected.message}）`);
    assert.match(rejected.message, /【拒绝】/, '★★ 拒绝文案要抬头就说清这是拒绝');
    // ★ 拒绝文案同时是**教模型怎么做**：唯一的出路是先弹 ask_user_question。
    assert.ok(
        String(rejected.message ?? '').includes('ask_user_question'),
        `★★ 拒绝文案要教模型去弹问句卡（实际：${rejected.message}）`,
    );
    // ★ 文案必须点名**这次真要作废的是哪一条**（模型才知道该把什么写进卡里）。
    assert.ok(
        String(rejected.message ?? '').includes(ITEM_A),
        `★★ 拒绝文案要点名被作废的条目（实际：${rejected.message}）`,
    );
    assert.ok(
        String(rejected.message ?? '').includes(MS_A.id),
        `★★ 拒绝文案要带上被作废里程碑的 id（实际：${rejected.message}）`,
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

test('㉑ 有问句卡但卡里没写清要作废什么 → 必须被拒（弹张无关的卡蒙混过关不行）', async () => {
    const sessionId = 't10-card-not-covering';
    const { ledger, defs, exec } = await declaredSession(sessionId, {
        // ★ 卡是有的，但原文跟这次要作废的东西**毫无关系**。
        approvalLookup: askCardCovering('你要不要继续？'),
    });
    await acceptFirstItem({ defs, exec });

    const entriesBefore = await ledger.history(sessionId);
    const revBefore = await ledger.currentRevision(sessionId);

    const rejected = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend', action: 'amend',
        reason: '用户已确认要删掉这条已勾的验收',
        acceptance: [{ title: ITEM_B, milestones: [MS_B] }],
        confirmReplace: true,
    }, exec);

    assert.equal(rejected.ok, false, `★★ 卡没写清要作废什么 ⇒ 必须被拒（实际：${rejected.message}）`);
    assert.match(rejected.message, /【拒绝】/, '★★ 拒绝文案要抬头就说清这是拒绝');
    // ★ 拒绝文案要点名**这次要作废的是什么**（模型才知道下一张卡该写什么）。
    assert.ok(
        String(rejected.message ?? '').includes(ITEM_A),
        `★★ 拒绝文案要点名被作废的条目（实际：${rejected.message}）`,
    );
    assert.ok(
        String(rejected.message ?? '').includes(MS_A.id),
        `★★ 拒绝文案要带上被作废里程碑的 id（实际：${rejected.message}）`,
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

test('㉒ 有问句卡且卡里写清了要作废什么 → 放行，账本恰好多一条 acceptance-replaced', async () => {
    const sessionId = 't10-card-covering';
    const { ledger, defs, exec } = await declaredSession(sessionId, {
        approvalLookup: askCardCovering(CARD_FOR_ITEM_A_M1),
    });
    await acceptFirstItem({ defs, exec });

    const replacedBefore = (await ledger.history(sessionId))
        .filter((one) => one.kind === 'acceptance-replaced');
    assert.equal(replacedBefore.length, 0, '★ 改之前账本里一条 acceptance-replaced 都没有');

    const amended = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend', action: 'amend',
        reason: '用户已经在问句卡里同意了，删掉这条已勾的验收',
        acceptance: [{ title: ITEM_B, milestones: [MS_B] }],
        confirmReplace: true,
    }, exec);

    assert.equal(amended.ok, true, `★★ 卡写清了 ⇒ 必须放行（实际：${amended.message}）`);

    const replaced = (await ledger.history(sessionId))
        .filter((one) => one.kind === 'acceptance-replaced');
    assert.equal(
        replaced.length,
        1,
        `★★ 账本里必须恰好多一条 acceptance-replaced（实际 ${replaced.length} 条）`,
    );
    assert.ok(
        Number(replaced[0].voided) > 0,
        `★★ 那条留痕要写清作废了几个勾（实际：${replaced[0].voided}）`,
    );
});

test('㉓ 没有已勾里程碑时整段替换 → 不阻塞（回归保护：没损失就不该去问用户）', async () => {
    const sessionId = 't10-no-loss-not-blocked';
    // ★ 刻意**不调 goal_accept** —— 一条都没勾过 ⇒ 这次替换**没有进度可丢**。
    const { ledger, defs, exec } = await declaredWith(sessionId, FIVE_ITEMS);
    const revBefore = await ledger.currentRevision(sessionId);

    const amended = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend', action: 'amend',
        reason: '把五条验收整段换掉（一条都没勾过，没有进度可丢）',
        acceptance: [{ title: '新验收', milestones: [{ id: 'm1', title: '新里程碑' }] }],
        // ★ 刻意**不带** confirmReplace —— 没有损失时那道闸根本不该触发。
    }, exec);

    assert.equal(amended.ok, true, `★★ 没有已勾里程碑 ⇒ 不该被拦（实际：${amended.message}）`);
    assert.ok(
        !String(amended.message ?? '').includes('ask_user_question'),
        `★★ 没有损失 ⇒ 不该出现「去弹问句卡」的指示（实际：${amended.message}）`,
    );
    assert.ok(
        await ledger.currentRevision(sessionId) > revBefore,
        '★★ 修订号必须推进（这次没被拦）',
    );
});

test('㉔ 问句卡通道没接线 + 有损失 + 带 confirmReplace → 必须被拒（fail-closed）', async () => {
    const sessionId = 't10-no-card-channel';
    // ★ 刻意**完全不传** approvalLookup —— 宿主没接线（approvalLookup 不是函数）。
    //   这一条钉的是：**不接线不能变成放行**。
    //   拿不到卡证据 = 没有证据 = 拒绝（fail-closed），不是「那就放行吧」。
    const { ledger, defs, exec } = await declaredSession(sessionId);
    await acceptFirstItem({ defs, exec });

    const entriesBefore = await ledger.history(sessionId);
    const revBefore = await ledger.currentRevision(sessionId);

    const rejected = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend', action: 'amend',
        reason: '用户已确认要删掉这条已勾的验收',
        acceptance: [{ title: ITEM_B, milestones: [MS_B] }],
        confirmReplace: true,
    }, exec);

    assert.equal(
        rejected.ok,
        false,
        `★★ 通道没接线 ⇒ 必须被拒（fail-closed，实际：${rejected.message}）`,
    );
    // ★ 拒绝文案同时是**教模型怎么做**：唯一能走通的路仍然是弹一张问句卡。
    assert.ok(
        String(rejected.message ?? '').includes('ask_user_question'),
        `★★ 拒绝文案要教模型去弹问句卡（实际：${rejected.message}）`,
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


// ─────────────────────────────────────────────────────────────────────────────
// ㉕ 2026-12-01 补的回归：拒绝文案里的「例如」必须用**本次真实**的里程碑 id。
//
// ★ 真 bug（换一个会话就会中招）：示例里把 id 写死成 `m1`、条目标题在「没删条目」时
//   印出字面占位符「（条目标题）」。模型照抄示例 → 卡里 id 是错的 → 系统按真实 id 核对
//   → 再拒 → 再照抄，死循环。示例错了比没有示例更坏。
test("㉕ 拒绝文案的示例用本次真实里程碑 id（不写死 m1、不留字面占位符）", async () => {
  const { missingAskCardRejectionMessage } = await import("../src/tools.js");
  const msg = missingAskCardRejectionMessage([], ["某条目 / 某里程碑（id: rel9）"], "goal_amend", "no-card");
  assert.ok(msg.includes("rel9"), "示例里必须出现本次真实 id rel9");
  assert.ok(!msg.includes("里程碑 m1"), "不许写死 m1");
  assert.ok(!msg.includes("（条目标题）"), "不许留字面占位符");
});
