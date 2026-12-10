/**
 * **验收替换闸**（canonical `milestones` 入口）的行为级用例。
 *
 * ★ 为什么有这份文件：
 *   任务契约的第三条 verify 命令指向 `test/acceptance-replace-guard.test.mjs`，
 *   而这个文件名在本仓**从未存在过**（git 全历史无、find 无匹配）——
 *   命令必然报「Could not find」退出 1。本文件把它补上，而且**不是空壳**：
 *   它守的是 0.5.0 引入的 **canonical 入口**（顶层 `milestones`）上的替换闸 ——
 *   既有 `test/amend-replace-guard.test.mjs` 只覆盖**老键**（`acceptance`）那条路。
 *
 * ★ 守的是什么（替换闸的两条底线）：
 *   ① **不许悄悄冲掉用户已挣到的勾**：整段替换掉一条**打过勾**的验收 ⇒ 拒绝，
 *      账本一个字都不写（要 `confirmReplace: true` + 一张**窗口内的问句卡**才放行）；
 *   ② **替换要留痕**：真的替换掉了 ⇒ 账本里落一条 `acceptance-replaced` 留痕
 *      （丢了几条 / 整段替换掉了哪几条 / 哪个勾被作废）。
 *
 * ★ 只走**工具层**（goal_lifecycle / goal_contract 的 execute）：
 *   直接测纯函数会「实现改了、行为没变」也照样绿 —— 守行为才守得住。
 *
 * ★ 账本用 `createLedger(memoryLedgerPort())`：不连真账本、不起 DSH、不碰磁盘。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

const toolOf = (defs, name) => defs.find((one) => one.name === name);

/** 每个用例一个自己的会话 id（账本互不串）。 */
const execOf = (sessionId) => ({ agent: { session: { id: sessionId } } });

/**
 * 造一个会话：工具定义 + 内存账本 + 会话上下文。
 *
 * ★ deps 用来**注入问句卡通道**（approvalLookup）：`confirmReplace: true` 不是自助开关 ——
 *   放行前必须有一张**窗口内的问句卡**，而且卡里要写清这次要作废哪几条。
 * @param {string} sessionId 会话 id。
 * @param {object} [deps] 额外注入的依赖。
 */
function session(sessionId, deps = {}) {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({
        ledger,
        downgradeApproved: async () => true,
        userSpokeAtLookup: () => Date.now(),
        ...deps,
    });
    return { ledger, defs, exec: execOf(sessionId) };
}

/** 一张覆盖「第一条验收 / 验收条目 a1」的假问句卡（原文逐条核对用）。 */
const CARD_FOR_ITEM_A_M1 = '确认作废「第一条验收」下面的里程碑 a1 吗？（这个勾会消失，且不可恢复）';
const askCardCovering = (text) => () => ({ at: Date.now(), question: String(text ?? ''), evidence: String(text ?? '') });

/** canonical 形状的两条里程碑（第 1 条已勾、第 2 条没勾）。 */
const MILESTONES = Object.freeze([
    {
        id: 'm1',
        title: '第一条验收',
        acceptance: [{ id: 'a1', claim: '里程碑甲', checks: [], judge: 'model', rubric: [] }],
    },
    {
        id: 'm2',
        title: '第二条验收',
        acceptance: [{ id: 'a1', claim: '里程碑乙', checks: [], judge: 'model', rubric: [] }],
    },
]);

/** 造一个「已用 canonical 形状声明、且第一条已勾」的会话。 */
async function declaredSession(sessionId, deps = {}) {
    const s = session(sessionId, deps);
    const declared = await toolOf(s.defs, 'goal_lifecycle').execute({
        action: 'declare',
        objective: '给 canonical 入口的替换保护补回归测试',
        milestones: MILESTONES,
    }, s.exec);
    assert.equal(declared.ok, true, `声明必须成功（实际：${declared.message}）`);
    return s;
}

/** 真勾掉第一条（账本里会多一条 accept 记录）。 */
async function acceptFirst({ defs, exec }) {
    const accepted = await toolOf(defs, 'goal_milestone').execute({
        action: 'accept', index: 1, milestone: 'a1', byUser: true,
    }, exec);
    assert.equal(accepted.ok, true, `勾选必须成功（实际：${accepted.message}）`);
}

test('★ canonical milestones：整段替换掉**打过勾**的验收 ⇒ 拒绝，账本一个字都不写', async () => {
    const s = await declaredSession('s-arg-1');
    await acceptFirst(s);
    const before = await s.ledger.currentRevision('s-arg-1');

    const rejected = await toolOf(s.defs, 'goal_lifecycle').execute({ action: 'amend',
        action: 'amend',
        reason: '把验收清单整段换一份',
        milestones: [{
            id: 'm9',
            title: '完全另一条',
            acceptance: [{ id: 'a1', claim: '完全另一句话', checks: [], judge: 'model', rubric: [] }],
        }],
    }, s.exec);

    assert.equal(rejected.ok, false, '★ 必须被拒（不许悄悄冲掉已挣到的勾）');
    assert.ok(
        String(rejected.message ?? '').includes('第一条验收'),
        `★ 要点名被冲掉的是哪一条（实际：${rejected.message}）`,
    );
    assert.equal(
        await s.ledger.currentRevision('s-arg-1'),
        before,
        '★ 拒绝时修订号不动（账本一字不写）',
    );
});

test('★ canonical milestones：带 confirmReplace 但**没有问句卡** ⇒ 仍拒绝', async () => {
    const s = await declaredSession('s-arg-2');
    await acceptFirst(s);
    const before = await s.ledger.currentRevision('s-arg-2');

    const rejected = await toolOf(s.defs, 'goal_lifecycle').execute({ action: 'amend',
        action: 'amend',
        reason: '用户同意换掉这份清单',
        confirmReplace: true,
        milestones: [{
            id: 'm9',
            title: '完全另一条',
            acceptance: [{ id: 'a1', claim: '完全另一句话', checks: [], judge: 'model', rubric: [] }],
        }],
    }, s.exec);

    assert.equal(rejected.ok, false, '★ confirmReplace 是自助开关，没有卡不许放行');
    assert.equal(
        await s.ledger.currentRevision('s-arg-2'),
        before,
        '★ 拒绝时修订号不动',
    );
});

test('★ canonical milestones：带问句卡 ⇒ 放行，并落一条 acceptance-replaced 留痕', async () => {
    const s = await declaredSession('s-arg-3', { approvalLookup: askCardCovering(CARD_FOR_ITEM_A_M1) });
    await acceptFirst(s);

    const amended = await toolOf(s.defs, 'goal_lifecycle').execute({ action: 'amend',
        action: 'amend',
        reason: '用户同意换掉这份清单',
        confirmReplace: true,
        milestones: [{
            id: 'm9',
            title: '完全另一条',
            acceptance: [{ id: 'a1', claim: '完全另一句话', checks: [], judge: 'model', rubric: [] }],
        }],
    }, s.exec);
    assert.equal(amended.ok, true, `有卡必须放行（实际：${amended.message}）`);

    const entries = await s.ledger.history('s-arg-3');
    const traces = entries.filter((one) => one.kind === 'acceptance-replaced');
    assert.equal(traces.length, 1, '★ 替换要留一条痕（事后能查清发生了什么）');
    assert.ok(
        (traces[0].lostTitles ?? []).includes('第一条验收')
        || (traces[0].droppedTitles ?? []).includes('第一条验收'),
        `★ 留痕里要点名被冲掉的那一条（实际：${JSON.stringify(traces[0])}）`,
    );
});

test('★ canonical milestones：替换**没打过勾**的验收 ⇒ 照旧放行', async () => {
    const s = await declaredSession('s-arg-4');
    await acceptFirst(s);

    const amended = await toolOf(s.defs, 'goal_lifecycle').execute({ action: 'amend',
        action: 'amend',
        reason: '把没勾的那一条换个说法',
        milestones: [
            MILESTONES[0],
            {
                id: 'm2',
                title: '第二条验收（措辞更准）',
                acceptance: [{ id: 'a1', claim: '里程碑乙', checks: [], judge: 'model', rubric: [] }],
            },
        ],
    }, s.exec);
    assert.equal(amended.ok, true, `没勾的条目换说法不该被拦（实际：${amended.message}）`);
    const contract = await s.ledger.read('s-arg-4');
    assert.equal(contract.milestones[1].title, '第二条验收（措辞更准）', '★ 真相改到了');
    assert.equal(contract.acceptance[1].title, '第二条验收（措辞更准）', '★ 派生投影跟着走');
});

test('★ canonical milestones：加一条新里程碑时，已挣到的勾不许被抹掉', async () => {
    const s = await declaredSession('s-arg-5');
    await acceptFirst(s);

    const amended = await toolOf(s.defs, 'goal_lifecycle').execute({ action: 'amend',
        action: 'amend',
        reason: '再加一条里程碑（模型改契约时最常见的那种：整份重抄一遍再补一条）',
        milestones: [
            MILESTONES[0],
            MILESTONES[1],
            {
                id: 'm3',
                title: '第三条验收',
                acceptance: [{ id: 'a1', claim: '里程碑丙', checks: [], judge: 'model', rubric: [] }],
            },
        ],
    }, s.exec);
    assert.equal(amended.ok, true, `加一条不该被拦（实际：${amended.message}）`);
    const contract = await s.ledger.read('s-arg-5');
    assert.equal(contract.milestones.length, 3, '★ 新里程碑加进来了');
    assert.equal(
        contract.milestones[0].acceptance[0].done,
        true,
        '★ 已经挣到的勾不许因为「整份重抄一遍」而丢',
    );
});

// ── t127：老键 `acceptance` 那条路（**静默丢数据**的那条）─────────────────────
//
// ★ 守的是同一件事的另一半：**整段替换**不许把用户的验收**静默换成空的**。
//   老键 `acceptance` 上放着 0.5.0 的**验收条目**（`{id, claim}`）时，
//   0.4.0 的迁移按「验收条」读它 ⇒ title 取不到、milestones 取不到 ⇒
//   **落库成 `{title:'', trigger:'', milestones:[]}`** —— 用户看到的是「我加的验收没了」，
//   而且**没有任何报错**（t126 途中实测打印确认）。
// ★ 现在的口径：**拒，不猜**（账本一字不写，并把模型指回 canonical 形状）。

test('★ t127：老键 acceptance 带新形状条目 ⇒ 拒绝，账本一字不写（不许静默换成空验收）', async () => {
  const s = await declaredSession('s-arg-6');
  await acceptFirst(s);
  const before = await s.ledger.currentRevision('s-arg-6');
  const beforeContract = await s.ledger.read('s-arg-6');

  const rejected = await toolOf(s.defs, 'goal_lifecycle').execute({
    action: 'amend',
    reason: '把验收清单整段换一份（老键 + 老形状）',
    acceptance: [{ id: 'a1', claim: '跑通测试并全绿' }],
  }, s.exec);

  assert.equal(rejected.ok, false, '★ 必须被拒（静默落空就是这个 bug）');
  assert.match(String(rejected.message ?? ''), /claim/u, '★ 要点名是哪个字段不对');
  assert.match(String(rejected.message ?? ''), /milestones/u, '★ 要指路 canonical 形状');
  assert.equal(
    await s.ledger.currentRevision('s-arg-6'),
    before,
    '★ 账本一字不写（修订号也不动）',
  );
  const afterContract = await s.ledger.read('s-arg-6');
  assert.deepEqual(afterContract.milestones, beforeContract.milestones, '★ 契约一个字节都没变');
  assert.equal(
    afterContract.milestones[0].acceptance[0].claim,
    '里程碑甲',
    '★ 原来那条验收还在（没被换成空的）',
  );
});
