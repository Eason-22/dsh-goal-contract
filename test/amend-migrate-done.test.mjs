/**
 * B层★★★-1：`goal_amend` 修订契约时按**稳定里程碑 id**迁移已勾选状态。
 *
 * ★ 要钉住的真 bug（用户 2026-11-22 拍板按方案 B 执行）：
 *   为修措辞动了验收清单（goal_amend），整组里程碑的「已完成」标记被冲掉
 *   （面板 6/6 掉到 0/6，靠用户提醒才补回）。
 *   根因：修订契约时 acceptance 数组**整段替换**，已勾选状态没有按稳定编号跟着迁移。
 *
 * ★ 身份口径（**里程碑 id 才是稳定身份**：序号会随插入位移、标题会被改写）：
 *   ① 同 id → 迁移；② id 对不上 → 按标题兜底；③ 两者都对不上 → 勾选作废并**明示**。
 *
 * ★ 为什么读侧「文本即身份」的口径挡不住这个坑：
 *   账本里的 accept 记录带的是**标它那一刻的条目标题**。
 *   模型改契约时经常顺手把**条目标题**也重写一遍 → 记录对不上新标题 → 勾选被丢掉。
 *   所以修法落在**写侧**：修订时把完成态按 id 迁移到新清单里。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    createLedger,
    memoryLedgerPort,
    migrateAcceptanceMilestones,
    reduceAcceptanceState,
} from '../src/ledger.js';
import { buildGoalToolDefinitions } from '../src/tools.js';

const ITEM_OLD = '跑通测试';
const ITEM_NEW = '跑通全部测试';
const MS_OLD = { id: 'm1', title: '单测全绿' };

/** 造一条「某个里程碑已完成」的账本记录（形状与 goal_accept / 面板写回一致）。 */
function acceptEntry(text, milestone, milestoneText, checked = true) {
    return {
        kind: 'accept',
        at: 1_700_000_000_000,
        from: null,
        to: null,
        reason: '里程碑已完成（证据退出码 0）：node --test',
        by: 'model',
        accept: {
            index: 0,
            checked,
            text,
            milestone,
            milestoneText,
            evidence: 'node --test',
            exitCode: 0,
        },
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// ① 纯函数层：迁移口径（migrateAcceptanceMilestones）
// ═══════════════════════════════════════════════════════════════════════════

test('★★ 同 id → done / doneAt 原样迁移（契约声明的 done）', () => {
    const before = [{ title: ITEM_OLD, milestones: [{ id: 'm1', title: '单测全绿', done: true, doneAt: 1_700_000_000_000 }] }];
    const after = [{ title: ITEM_OLD, milestones: [{ id: 'm1', title: '单测全绿' }] }];
    const result = migrateAcceptanceMilestones(before, after);
    assert.equal(result.kept, 1, '★ 迁移了一个勾');
    assert.equal(result.voided, 0, '★ 没有作废');
    assert.equal(result.acceptance[0].milestones[0].done, true, '★★ done 必须保住');
    assert.equal(result.acceptance[0].milestones[0].doneAt, 1_700_000_000_000, '★★ doneAt 必须原样保留');
});

test('★★ v5：id 不变、措辞改了 ⇒ 那是**故意重开**（不搬那个勾，但要如实报出）', () => {
    const before = [{ title: ITEM_OLD, milestones: [{ id: 'm1', title: '单测全绿', done: true }] }];
    const after = [{ title: ITEM_OLD, milestones: [{ id: 'm1', title: '单元测试全部通过' }] }];
    const result = migrateAcceptanceMilestones(before, after);
    // ★ v5（0.5.0）/ P3-1（t34）：**措辞变了 = 故意重开**（老 goal_route(action:"reopen")
    //   已下线 ⇒ 「重开某条」= 用 amend 改那条的措辞）。
    //   ⇒ ① 那个勾**不搬过去**（重开完还是「做完」就没意义了）；② 但必须**报出来**。
    assert.equal(result.kept, 0, '★★ 措辞改了 ⇒ 那个勾不搬过去');
    assert.equal(result.acceptance[0].milestones[0].done, false, '★★ 重开完回到「没做完」');
    assert.equal(result.reopened, 1, '★★ 必须在回执里说清「这是重开」');
    assert.match(result.reopenedItems[0], /单元测试全部通过/, '★ 要说清是哪一条被重开了');
    assert.equal(result.voided, 0, '★ 重开不是「作废」（不是误伤，不许报成作废）');
});

test('★★ id 换了、标题没换 → 勾选仍在（标题兜底）', () => {
    const before = [{ title: ITEM_OLD, milestones: [{ id: 'm1', title: '单测全绿', done: true }] }];
    const after = [{ title: ITEM_OLD, milestones: [{ id: 'm7', title: '单测全绿' }] }];
    const result = migrateAcceptanceMilestones(before, after);
    assert.equal(result.kept, 1);
    assert.equal(result.acceptance[0].milestones[0].done, true, '★★ 标题没换 → 兜底认人');
});

test('★★ id 与标题都换了 → 勾选作废，并**报出**作废了几条', () => {
    const before = [{ title: ITEM_OLD, milestones: [{ id: 'm1', title: '单测全绿', done: true }] }];
    const after = [{ title: ITEM_NEW, milestones: [{ id: 'm7', title: '全部测试通过' }] }];
    const result = migrateAcceptanceMilestones(before, after);
    assert.equal(result.kept, 0, '★ 认不出来就不许瞎认');
    assert.equal(result.voided, 1, '★★ 有一个勾被作废（必须报出来，不许静默丢）');
    assert.equal(result.voidedItems.length, 1);
    assert.match(result.voidedItems[0], /单测全绿/, '★ 作废项要说清是哪一条');
    assert.equal(result.acceptance[0].milestones[0].done, undefined, '★ 新条目不许被凭空勾上');
});

test('★★ 账本里勾过的那条也能迁移（契约里 done 是 false —— 真机的常态）', () => {
    // ★ v5（0.5.0）：**父级措辞不变**才有「迁移」这一说（改了措辞 = 故意重开，见上一条）。
    //   这一条钉的是另一个口径：**账本里的完成态**说了算（契约里声明的 done 只是初始状态）。
    const before = [{ title: ITEM_OLD, milestones: [{ id: 'm1', title: '单测全绿', done: false }] }];
    const after = [{ title: ITEM_OLD, milestones: [{ id: 'm1', title: '单测全绿' }] }];
    const entries = [acceptEntry(ITEM_OLD, 'm1', '单测全绿', true)];
    const result = migrateAcceptanceMilestones(before, after, { entries });
    assert.equal(result.kept, 1, '★★ 账本里的完成态也要迁移');
    assert.equal(result.acceptance[0].milestones[0].done, true);
});

test('★★ 账本里撤销过的那条**不迁**（别把取消勾选又勾回来）', () => {
    const before = [{ title: ITEM_OLD, milestones: [{ id: 'm1', title: '单测全绿', done: false }] }];
    const after = [{ title: ITEM_NEW, milestones: [{ id: 'm1', title: '单测全绿' }] }];
    const entries = [acceptEntry(ITEM_OLD, 'm1', '单测全绿', true), acceptEntry(ITEM_OLD, 'm1', '单测全绿', false)];
    const result = migrateAcceptanceMilestones(before, after, { entries });
    assert.equal(result.kept, 0, '★★ 撤销过的里程碑不许被迁成已完成');
    assert.equal(result.acceptance[0].milestones[0].done, undefined);
});

test('★ 新条目自己写了 done:true → 尊重它（不覆盖）', () => {
    const before = [{ title: ITEM_OLD, milestones: [{ id: 'm1', title: '单测全绿', done: true }] }];
    const after = [{ title: ITEM_OLD, milestones: [{ id: 'm9', title: '新写的里程碑', done: true }] }];
    const result = migrateAcceptanceMilestones(before, after);
    assert.equal(result.acceptance[0].milestones[0].done, true);
    assert.equal(result.acceptance[0].milestones[0].doneAt, undefined, '★ 没迁移过的不许凭空带上完成时刻');
});

test('★ 坏输入不炸（null / 空数组 / 脏形状）', () => {
    assert.doesNotThrow(() => migrateAcceptanceMilestones(null, null));
    assert.doesNotThrow(() => migrateAcceptanceMilestones([], []));
    const r = migrateAcceptanceMilestones([{ title: 'x', milestones: [{ id: 'm1', title: 't', done: true }] }], ['纯字符串条目']);
    assert.equal(r.kept, 0);
    assert.equal(r.acceptance.length, 1);
});

// ═══════════════════════════════════════════════════════════════════════════
// ② 工具层：goal_lifecycle → 勾一条 → goal_amend 换验收清单（真机现场）
// ═══════════════════════════════════════════════════════════════════════════

const toolOf = (defs, name) => defs.find((def) => def.name === name);

/**
 * 造一张「用户真的被问过了」的假问句卡（ask_user_question 的证据）。
 *
 * ★ task-10：`confirmReplace` 不再是自助开关 —— 放行前必须有这张卡，
 *   而且卡里要写清这次要作废哪几条（系统按原文逐条核对）。
 */
function askCardCovering(text) {
    const evidence = String(text ?? '');
    return () => ({ at: Date.now(), question: evidence, evidence });
}

/** 一张覆盖「跑通测试 / 里程碑 m1」的卡（这次要把那条验收整个换掉）。 */
const CARD_FOR_ITEM_OLD_M1 = '确认作废「跑通测试」下面的里程碑 m1 吗？（这条验收要整条换成「跑通全部测试」）';

/** 造一个「已声明契约 + 某条里程碑已勾」的会话。 */
async function declaredSession(sessionId, deps = {}) {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ ledger, downgradeApproved: async () => true, ...deps });
    const exec = { agent: { session: { id: sessionId } } };
    const declared = await toolOf(defs, 'goal_lifecycle').execute({ action: 'declare',
        objective: '修 goal_amend 把已勾选的里程碑冲掉这个缺陷',
        acceptance: [{ title: ITEM_OLD, milestones: [MS_OLD] }],
    }, exec);
    assert.equal(declared.ok, true, `声明必须成功（实际：${declared.message}）`);
    const contract = await ledger.read(sessionId);
    await ledger.append({
        goalId: sessionId,
        revision: await ledger.currentRevision(sessionId),
        at: Date.now(),
        kind: 'accept',
        from: contract,
        to: contract,
        reason: '里程碑 1 已完成（证据退出码 0）：node --test',
        by: 'model',
        accept: {
            index: 0,
            checked: true,
            text: ITEM_OLD,
            milestone: MS_OLD.id,
            milestoneText: MS_OLD.title,
            evidence: 'node --test',
            exitCode: 0,
        },
    });
    return { ledger, defs, exec };
}

/** 读出「当前契约 + 账本」算出来的完成度（面板看到的那两个数）。 */
async function progress(ledger, sessionId) {
    const contract = await ledger.read(sessionId);
    const entries = await ledger.history(sessionId);
    return reduceAcceptanceState(entries, contract.acceptance);
}

test('★★ v5 真机现场：改措辞（连条目标题一起重写）= **故意重开** ⇒ 勾选回到「没做完」，且不算「作废」', async () => {
    const sessionId = 's-migrate-title';
    const { ledger, defs, exec } = await declaredSession(sessionId);
    const before = await progress(ledger, sessionId);
    assert.equal(before.milestoneDone, 1, '★ 修订前那一条是勾上的');

    const amended = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend',
        reason: '给这条验收换个更准确的措辞，里程碑 id 不变',
        acceptance: [{ title: ITEM_NEW, milestones: [{ id: MS_OLD.id, title: MS_OLD.title }] }],
    }, exec);
    assert.equal(amended.ok, true, `修订必须成功（实际：${amended.message}）`);
    // ★ v5（0.5.0）/ P3-1（t34）：**改措辞 = 故意重开** ⇒ 那个勾**不搬过去**，
    //   但也**不算「作废」**（不是误伤，不拦这次修订）。
    assert.equal(amended.milestoneMigration.kept, 0, '★★ 措辞改了 ⇒ 那个勾不搬过去');
    assert.equal(amended.milestoneMigration.voided, 0, '★ 重开不是「作废」');

    const after = await progress(ledger, sessionId);
    assert.equal(after.milestoneDone, 0, '★★ 重开完那条回到「没做完」');
});

test('★★ 真机现场：里程碑 id 换了、标题没换 → 勾选仍在（标题兜底）', async () => {
    const sessionId = 's-migrate-id';
    const { ledger, defs, exec } = await declaredSession(sessionId);
    const amended = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend', action: 'amend',
        reason: '里程碑 id 重新编号，标题不变',
        acceptance: [{ title: ITEM_OLD, milestones: [{ id: 'm7', title: MS_OLD.title }] }],
    }, exec);
    assert.equal(amended.ok, true, amended.message);
    assert.equal(amended.milestoneMigration.kept, 1, '★★ 标题没换 → 兜底认人');
    const after = await progress(ledger, sessionId);
    assert.equal(after.milestoneDone, 1, '★★ 勾选不许丢');
});

test('★★ 真机现场：id 与标题都换了 → 勾选作废，而且**必须说出来**', async () => {
    const sessionId = 's-migrate-void';
    // ★ task-10：放行需要一张写清「要作废哪几条」的问句卡（否则 confirmReplace 仍是自助开关）。
    const { ledger, defs, exec } = await declaredSession(sessionId, {
        approvalLookup: askCardCovering(CARD_FOR_ITEM_OLD_M1),
    });

    // ★★★ 新闸口径（t14 / t15 / t18）：**丢了已勾进度必须拦**。
    //   id 与标题都换了 ⇒ 认不出是同一条 ⇒ 这个勾**已经作废** ⇒ 这就是「丢进度」。
    //   以前这条只要求「在附言里警告一下」，等于允许悄悄丢掉已挣到的勾 ——
    //   那正是 6/6 掉 0/6 那个坑的温床。现在口径改成：**不带 confirmReplace 一律拒**。
    const rejected = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend', action: 'amend',
        reason: '这条验收整个换掉了',
        acceptance: [{ title: ITEM_NEW, milestones: [{ id: 'm7', title: '全部测试通过' }] }],
    }, exec);
    assert.equal(rejected.ok, false, `★★ 丢掉已勾进度必须被拦（实际：${rejected.message}）`);
    assert.match(rejected.message, /【拒绝】/, '★★ 拒绝文案要抬头就说清这是拒绝');
    assert.match(rejected.message, new RegExp(ITEM_OLD), '★★ 拒绝文案要点名被作废那条的标题');
    assert.match(rejected.message, /confirmReplace/, '★★ 拒绝文案要教模型第二条出路');

    // 被拒 ≠ 进度被冲掉：账本一笔都没写，那个勾还在。
    const stillThere = await progress(ledger, sessionId);
    assert.equal(stillThere.milestoneDone, 1, '★★ 被拒时账本一字没写（勾还在）');

    // ★ 第二条出路：带 confirmReplace: true → 放行（等于自己下命令删掉这条进度）。
    const amended = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend', action: 'amend',
        reason: '这条验收整个换掉了（用户已确认要删掉旧勾）',
        acceptance: [{ title: ITEM_NEW, milestones: [{ id: 'm7', title: '全部测试通过' }] }],
        confirmReplace: true,
    }, exec);
    assert.equal(amended.ok, true, `带 confirmReplace 必须放行（实际：${amended.message}）`);
    assert.equal(amended.milestoneMigration.kept, 0);
    assert.equal(amended.milestoneMigration.voided, 1, '★★ 有一个勾被作废');
    assert.match(amended.message, /作废/, '★★ 返回值必须明示「作废 N 个勾」');

    // ★★ 放行了也不许白删：账本里必须留一条 acceptance-replaced，并点名被冲掉的那一条。
    const entries = await ledger.history(sessionId);
    const replaced = entries.filter((one) => one.kind === 'acceptance-replaced');
    assert.equal(replaced.length, 1, '★★ 账本里必须留一条 acceptance-replaced 留痕');
    assert.equal(replaced[0].lostCount, 1, '★★ 留痕要写清冲掉了 1 条');
    assert.deepEqual(replaced[0].lostTitles, [ITEM_OLD], '★★ 留痕要点名被冲掉的那一条');

    const after = await progress(ledger, sessionId);
    assert.equal(after.milestoneDone, 0, '★ 认不出来的勾就是丢了（作废，不是假装还在）');
});

test('★★ 只改 objective（没碰 acceptance）→ 不许动任何勾', async () => {
    const sessionId = 's-migrate-objective';
    const { ledger, defs, exec } = await declaredSession(sessionId);
    const amended = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend', action: 'amend',
        reason: '目标陈述写得更具体了一点',
        objective: '修 goal_amend 把已勾选的里程碑冲掉这个缺陷（并补上回归测试）',
    }, exec);
    assert.equal(amended.ok, true, amended.message);
    assert.equal(amended.milestoneMigration.kept, 0, '★ 没改验收清单就不该有迁移');
    assert.equal(amended.milestoneMigration.voided, 0, '★ 也没资格作废别人的勾');
    const after = await progress(ledger, sessionId);
    assert.equal(after.milestoneDone, 1, '★ 勾选必须原样还在');
});
