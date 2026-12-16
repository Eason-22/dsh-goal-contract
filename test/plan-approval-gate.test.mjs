/**
 * **P1-1 执行方案的回归用例**（批准闸 + 方案口径 + 执行文档渲染 + 收尾）。
 *
 * ★ 这份文件钉的是**行为**（工具层的真实返回），不是纯函数：
 *   直接测纯函数会「实现改了、行为没变」也照样绿 —— 守行为才守得住。
 *
 * ★ 它同时是 **repair round 2（t8）** 与 **repair round 3（t27）** 的回归落点：
 *   ① 方案的进度按**账本派生的完成态**算（不是契约里的 done 标志）；
 *   ② **批准只有一个来源**：宿主记录的「面板点击 / 闸问过之后用户本人发过话」
 *      （downgradeApproved）—— **问句卡不算**（卡文是模型自己写的，模型自己弹一张就能自证），
 *      **模型自写的 approvedBy 也不算**；
 *   ③ **不再按「有没有方案」豁免**：任何目标的 amend 改范围 / 验收都要过批准闸
 *      （新声明故意不写 plan 也绕不过；老契约的 amend 同样适用）；
 *   ④ 执行文档缺内容 ⇒ 写盘失败（只有总纲没给兜底的节才硬失败）；
 *   ⑤ 收尾时 plan.status 置成 complete（不升版本、不写 changelog）**且重渲染执行文档**；
 *   ⑥ normalizePlan 遇到契约的键（milestones / acceptance）⇒ 点名拒绝；
 *   ⑦ 只改方案**不算空修订**，回执的「改动：」如实反映方案改动；
 *   ⑧ openNotes（未完结事项，P2 前恒 0）与 debtsOpen（未清欠账）两个口径分开；
 *   ⑨ 批准凭据（谁批的 / 什么时候 / 问的是什么）落进 changelog 与账本条目；
 *   ⑩ 范围变更的 changelog.impact 要看得见动的是哪一项；重复 declare 的 changelog.why 不许恒空。
 *
 * ★ 账本用 `createLedger(memoryLedgerPort())`：不连真账本、不起 DSH、不碰磁盘。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { buildGoalToolDefinitions, resolveHostApproval } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

const SILENT = { warn() {}, error() {}, info() {}, log() {} };

function toolOf(defs, name) {
    const found = defs.find((one) => one.name === name);
    assert.ok(found, `必须真的注册上 ${name}`);
    return found;
}

/**
 * 造一套工具（内存账本 + 固定时刻 + 执行文档探针）。
 *
 * ★ `downgradeApproved` = **宿主记录的批准**（面板的 goal-change-allow 点击，
 *   或闸问过之后用户本人发过话）—— 这是 v5 批准闸**唯一**认的来源。
 * @param {object} [options] 额外注入。
 */
function setup(options = {}) {
    const ledger = createLedger(memoryLedgerPort());
    const docs = [];
    const defs = buildGoalToolDefinitions({
        ledger,
        now: () => 1_700_000_000_000,
        logger: SILENT,
        execDocWriter: (goalId, content) => {
            docs.push({ goalId, content });
            return `/tmp/${goalId}/exec-doc.md`;
        },
        // ★★★ t32（高-1）：complete 要用户确认（没通道只申请完成、先挂着）⇒ 默认给一条会点头的通道；
        //   需要真正完成的用例调 complete 两次（第一次申请，第二次已确认）。
        confirmCompletion: async () => ({ confirmed: true, rejected: false, at: Date.now() + 60_000, quote: '确认收尾', question: '要不要现在收尾？' }),
        ...options,
    });
    return { ledger, defs, docs };
}

/**
 * 一份**完整**的方案（五节都渲染得出内容：目标 / 决策 / 范围 / 约束）。
 */
const PLAN = Object.freeze({
    objective: '把插件升到 0.5.0',
    background: '用户 2026-12-09 拍板：全做、0.5.0、严格 13 动作。',
    scope: { in: ['src/**'], out: ['面板改版'] },
    constraints: ['不改 src/index.js'],
    workItems: [{ id: 'w1', title: '验收结构改正' }],
    decisions: [{
        id: 'd1',
        decision: '里程碑为父、验收条目为子',
        why: '用户纠正：主从关系一直是反的',
        alternatives: ['保留验收条目为父'],
        status: 'accepted',
    }],
    openQuestions: [{ id: 'q1', question: '面板什么时候改', status: 'open' }],
    risks: [{ id: 'r1', risk: '旧工具名漏改', impact: '模型调错工具', mitigation: '守卫扫描' }],
});

const LEGACY_ACCEPTANCE = Object.freeze([
    { title: '跑通测试', milestones: [{ id: 'm1', title: 'node --test test/ 全绿' }] },
]);

/** 声明一个**带方案**的目标（v5 的受管承诺面）。 */
async function declareWithPlan(defs, sessionId, extra = {}) {
    const exec = { agent: { session: { id: sessionId } } };
    const declared = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare',
        objective: '把插件升到 0.5.0',
        allow: ['src/**'],
        acceptance: LEGACY_ACCEPTANCE,
        plan: PLAN,
        ...extra,
    }, exec);
    assert.equal(declared?.ok, true, `声明必须成功：${String(declared?.message ?? '')}`);
    return exec;
}

/** 一张「问的是这次要改的东西」的假问句卡（**卡文是模型自己写的 ⇒ 不算批准**）。 */
const askCardCovering = (text) => () => ({ at: Date.now(), question: String(text ?? ''), evidence: String(text ?? '') });

// ═══════════════════════════════════════════════════════════════════════════
// ② 批准只有一个来源：宿主记录（面板点击 / 闸问过之后用户本人发过话）
// ═══════════════════════════════════════════════════════════════════════════

test('★ v5：改验收但没有宿主记录的批准 ⇒ 拒绝（并教下一步）', async () => {
    const { ledger, defs } = setup();
    const exec = await declareWithPlan(defs, 's-gate-1');
    const before = await ledger.currentRevision('s-gate-1');

    const result = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend',
        action: 'amend',
        reason: '用户要求把验收标准改成另一条',
        acceptance: [{ title: '完全另一条验收', milestones: [{ id: 'm9', title: '另一条' }] }],
    }, exec);
    assert.equal(result?.ok, false, '★ 必须被拒（没有批准不许改验收）');
    const message = String(result?.message ?? '');
    assert.ok(message.includes('用户本人的批准'), `★ 要说清要的是用户批准：${message}`);
    assert.ok(message.includes('你自己传的 approvedBy 不算'), `★ 要说清模型自传的 approvedBy 不算：${message}`);
    assert.ok(message.includes('弹过问句卡也不算'), `★ 要说清弹过卡也不算：${message}`);
    assert.ok(
        message.includes('goal-change-allow') || message.includes('用户本人发过话'),
        `★ 要教它去拿宿主记录的批准（面板点击 / 用户本人发话）：${message}`,
    );
    assert.equal(await ledger.currentRevision('s-gate-1'), before, '★ 拒绝时账本一个字都不写');
});

test('★ v5：改范围（allow）同样要批准', async () => {
    const { ledger, defs } = setup();
    const exec = await declareWithPlan(defs, 's-gate-2');
    const before = await ledger.currentRevision('s-gate-2');

    const result = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend',
        action: 'amend', reason: '用户要求把允许范围收窄一点', allow: ['src/plan.js'],
    }, exec);
    assert.equal(result?.ok, false, '★ 必须被拒（改范围也要批准）');
    assert.ok(
        String(result?.message ?? '').includes('用户本人的批准'),
        `★ 要说清要的是用户批准：${String(result?.message ?? '')}`,
    );
    assert.equal(await ledger.currentRevision('s-gate-2'), before, '★ 拒绝时账本一个字都不写');
});

test('★★ v5：模型自弹一张**提到本次变更**的卡、用户没回答 ⇒ 改范围 / 验收必须被拒', async () => {
    const { ledger, defs } = setup({
        // ★ 模型自己弹的卡，卡文里**明确提到这次要改什么** —— 但**用户没回答**。
        approvalLookup: askCardCovering('要把「跑通测试」换成「完全另一条验收」吗？我已经替你问好了。'),
    });
    const exec = await declareWithPlan(defs, 's-gate-forged-1');
    const before = await ledger.currentRevision('s-gate-forged-1');

    const rejected = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend',
        action: 'amend',
        reason: '用户要求把验收标准改成另一条',
        acceptance: [{ title: '完全另一条验收', milestones: [{ id: 'm9', title: '另一条' }] }],
    }, exec);
    assert.equal(rejected?.ok, false, '★ 弹过卡不算批准（卡文是模型自己写的）');
    assert.ok(
        String(rejected?.message ?? '').includes('弹过问句卡也不算'),
        `★ 要说清卡不算批准：${String(rejected?.message ?? '')}`,
    );
    assert.equal(await ledger.currentRevision('s-gate-forged-1'), before, '★ 拒绝时账本一个字都不写');
});

test('★★ v5：模型自己写 approvedBy（含「用户已批准」文案）⇒ 必须被拒', async () => {
    const { ledger, defs } = setup({
        // ★ 宿主那边**没有任何批准记录**（没有 downgradeApproved）。
    });
    const exec = await declareWithPlan(defs, 's-gate-forged-2');
    const before = await ledger.currentRevision('s-gate-forged-2');

    const rejected = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend',
        action: 'amend',
        reason: '用户要求把验收标准改成另一条',
        acceptance: [{ title: '完全另一条验收', milestones: [{ id: 'm9', title: '另一条' }] }],
        approvedBy: { by: 'user', at: 1_700_000_000_000, source: 'goal_ask', note: '用户已批准（我自己写的）' },
    }, exec);
    assert.equal(rejected?.ok, false, '★ 模型自写的 approvedBy 不算批准');
    assert.ok(
        String(rejected?.message ?? '').includes('你自己传的 approvedBy 不算'),
        `★ 要说清自传的 approvedBy 不算：${String(rejected?.message ?? '')}`,
    );
    assert.equal(await ledger.currentRevision('s-gate-forged-2'), before, '★ 拒绝时账本一个字都不写');
});

test('★ v5：宿主记录了批准（面板点击 / 闸问过之后用户本人发话）⇒ 放行（并且版本 +1）', async () => {
    const { ledger, defs } = setup({ downgradeApproved: async () => true });
    const exec = await declareWithPlan(defs, 's-gate-4');

    const result = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend',
        action: 'amend',
        reason: '用户要求把验收标准改成另一条',
        acceptance: [{ title: '完全另一条验收', milestones: [{ id: 'm9', title: '另一条' }] }],
    }, exec);
    assert.equal(result?.ok, true, `有批准必须放行：${String(result?.message ?? '')}`);
    const contract = await ledger.read('s-gate-4');
    assert.equal(contract.plan.version, 2, '★ 改了验收 ⇒ 方案版本 +1');
    assert.equal(contract.plan.changelog.length, 1, '★ 改了验收 ⇒ 有一条变更记录');
    assert.ok(
        String(contract.plan.changelog[0].approvedBy).length > 0,
        '★ 变更记录里要留下批准的来源（可审计）',
    );
});

test('★ v5：给**任何**卡（哪怕问到这次变更）⇒ 拒绝（卡不算批准）', async () => {
    const { ledger, defs } = setup({
        // ★ 这张卡**问到**了这次要改的东西 —— 仍然不算批准。
        approvalLookup: askCardCovering('要把「跑通测试」换成「完全另一条验收」吗？'),
    });
    const exec = await declareWithPlan(defs, 's-gate-card-any');
    const before = await ledger.currentRevision('s-gate-card-any');

    const rejected = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend',
        action: 'amend',
        reason: '用户要求把验收标准改成另一条',
        acceptance: [{ title: '完全另一条验收', milestones: [{ id: 'm9', title: '另一条' }] }],
    }, exec);
    assert.equal(rejected?.ok, false, '★ 任何卡都不算批准');
    assert.equal(await ledger.currentRevision('s-gate-card-any'), before, '★ 拒绝时账本一个字都不写');
});

test('★ v5：只改措辞（里程碑标题）⇒ 不需要批准、照旧改、版本也不动', async () => {
    const { ledger, defs } = setup();
    const exec = await declareWithPlan(defs, 's-gate-6');
    const before = await ledger.read('s-gate-6');

    const result = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend',
        action: 'amend',
        reason: '把里程碑的措辞改通顺一点，判据一个字没动',
        acceptance: [{ title: '跑通测试（措辞更准）', milestones: [{ id: 'm1', title: 'node --test test/ 全绿' }] }],
    }, exec);
    assert.equal(result?.ok, true, `只改措辞不该被拦：${String(result?.message ?? '')}`);
    const after = await ledger.read('s-gate-6');
    assert.equal(after.plan.version, before.plan.version, '★ 只改措辞 ⇒ 版本不动');
    assert.equal(after.plan.changelog.length, before.plan.changelog.length, '★ 只改措辞 ⇒ 不写变更记录');
});

test('★ v5：resolveHostApproval —— 没有批准来源 ⇒ 不批准（fail-closed）；有 ⇒ 批准', async () => {
    const none = await resolveHostApproval({}, { goalId: 'g', at: 1 });
    assert.equal(none.approved, false, '★ 没有来源 ⇒ 不批准');
    const ok = await resolveHostApproval(
        { downgradeApproved: async () => true },
        { goalId: 'g', at: 1 },
    );
    assert.equal(ok.approved, true, '★ 宿主记录了批准 ⇒ 批准');
    assert.equal(ok.source, 'user-approved', '★ 批准来源要说得清');
    const refused = await resolveHostApproval(
        { downgradeApproved: async () => false },
        { goalId: 'g', at: 1 },
    );
    assert.equal(refused.approved, false, '★ 宿主说没批准 ⇒ 不批准');
});

// ═══════════════════════════════════════════════════════════════════════════
// ③ 不再按「有没有方案」豁免
// ═══════════════════════════════════════════════════════════════════════════

test('★★ v5：**没有方案**的目标改范围 / 验收 ⇒ 也要批准（新声明不写 plan 也绕不过）', async () => {
    const { ledger, defs } = setup();
    const exec = { agent: { session: { id: 's-gate-noplan' } } };
    await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare', objective: '没有方案的目标', acceptance: LEGACY_ACCEPTANCE,
    }, exec);
    const before = await ledger.currentRevision('s-gate-noplan');

    const rejected = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend',
        action: 'amend', reason: '用户要求把允许范围收窄一点', allow: ['src/plan.js'],
    }, exec);
    assert.equal(rejected?.ok, false, '★ 没有方案也绕不过批准闸');
    assert.ok(
        String(rejected?.message ?? '').includes('用户本人的批准'),
        `★ 要说清要的是用户批准：${String(rejected?.message ?? '')}`,
    );
    assert.equal(await ledger.currentRevision('s-gate-noplan'), before, '★ 拒绝时账本一个字都不写');
});

// ═══════════════════════════════════════════════════════════════════════════
// ④ 执行文档：只有总纲没给兜底的节才硬失败
// ═══════════════════════════════════════════════════════════════════════════

test('★ v5：方案**没有 decisions** ⇒ 声明成功，执行文档「讨论过的方案」用兜底文案', async () => {
    const { defs, docs } = setup();
    const exec = { agent: { session: { id: 's-doc-fallback' } } };
    const declared = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare',
        objective: '把插件升到 0.5.0',
        allow: ['src/**'],
        acceptance: LEGACY_ACCEPTANCE,
        plan: {
            // ★ 最小方案：只有 objective + workItems（没有 decisions）。
            objective: '把插件升到 0.5.0',
            scope: { in: ['src/**'], out: [] },
            workItems: [{ id: 'w1', title: '验收结构改正' }],
        },
    }, exec);
    assert.equal(declared?.ok, true, `最小方案必须能声明：${String(declared?.message ?? '')}`);
    const content = docs[docs.length - 1].content;
    assert.ok(content.includes('## 讨论过的方案'), '★ 五节标题照旧齐全');
    const body = content.split('## 讨论过的方案')[1] ?? '';
    assert.ok(
        body.includes('本轮没有备选方案讨论记录。'),
        `★ 没有 decisions 时用总纲给的兜底文案（实际：${body.slice(0, 120)}）`,
    );
});

test('★★★ v5：关键约束为空 ⇒ 执行文档写盘失败、账本也不写（点名缺哪节）', async () => {
    const { ledger, defs } = setup();
    const exec = { agent: { session: { id: 's-doc-1' } } };
    const rejected = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare',
        objective: '把插件升到 0.5.0',
        // ★ 契约也没有 allow / deny ⇒ 「关键约束」一节没内容 ⇒ 硬失败。
        acceptance: LEGACY_ACCEPTANCE,
        plan: {
            objective: '把插件升到 0.5.0',
            scope: { in: ['src/**'], out: [] },
            workItems: [{ id: 'w1', title: '验收结构改正' }],
            decisions: [{ id: 'd1', decision: '里程碑为父', why: '用户纠正' }],
        },
    }, exec);
    assert.equal(rejected?.ok, false, '★ 关键约束没内容 ⇒ 不许写');
    const message = String(rejected?.message ?? '');
    assert.ok(message.includes('关键约束'), `★ 要点名缺哪一节：${message}`);
    assert.ok(message.includes('plan.constraints'), `★ 要说清去补哪个字段：${message}`);
    assert.equal(await ledger.currentRevision('s-doc-1'), 0, '★ 账本一个字都不写');
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t217（F5）：`plan.scope` 的未知键**不许静默丢**（用户可见的数据丢失）
//
// ★ 为什么这条是本轮的头号问题：`plan.scope` 传 `{allow, deny}`（很像**契约**顶层那两个键）
//   以前是**静默变成空**的 —— declare 回 `ok:true`，读回来 `{in: [], out: []}`。
//   用户以为范围设好了，而审批闸判定也按空范围算 ⇒ **不是报错，是假装成功**。
//   契约顶层 / 里程碑 / 验收条目的未知键都是点名拒的，唯独这里丢。
//   现在照那一套办：点名拒，并在报错里给出正确形状。
// ═══════════════════════════════════════════════════════════════════════════

test('★★★ t217 F5：plan.scope 传 allow/deny ⇒ **被拒且点名**（以前静默变成空范围）', async () => {
    const { ledger, defs } = setup();
    const exec = { agent: { session: { id: 's-scope-unknown' } } };
    const rejected = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare',
        objective: '把插件升到 0.5.0',
        acceptance: LEGACY_ACCEPTANCE,
        plan: {
            objective: '把插件升到 0.5.0',
            // ★ 这就是那个会静默丢的形状（契约顶层是 allow/deny，方案 scope 是 in/out）。
            scope: { allow: ['src/**'], deny: ['docs/**'] },
            workItems: [{ id: 'w1', title: '验收结构改正' }],
        },
    }, exec);
    assert.equal(rejected?.ok, false, '★★ 未知键**必须拒**（不许回 ok:true 然后悄悄丢掉）');
    const message = String(rejected?.message ?? '');
    assert.ok(message.includes('plan.scope'), `★★ 要点名是哪个字段出的问题：${message}`);
    assert.ok(message.includes('allow') && message.includes('deny'),
        `★★ 要把**写了哪几个不认识的键**点出来（实际：${message}）`);
    assert.ok(message.includes('in') && message.includes('out'),
        `★★ 报错里要给出**正确形状**（in / out），否则模型只会再猜一次：${message}`);
    assert.equal(await ledger.currentRevision('s-scope-unknown'), 0, '★★ 被拒 ⇒ 账本一个字都不写');
});

test('★★★ t217 F5：plan.scope 传 in/out ⇒ 通过，且读回来**逐字保住**（对照组）', async () => {
    const { ledger, defs } = setup();
    const exec = { agent: { session: { id: 's-scope-ok' } } };
    const declared = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare',
        objective: '把插件升到 0.5.0',
        allow: ['src/**'],
        acceptance: LEGACY_ACCEPTANCE,
        plan: {
            objective: '把插件升到 0.5.0',
            scope: { in: ['src/**', 'test/**'], out: ['面板改版'] },
            workItems: [{ id: 'w1', title: '验收结构改正' }],
        },
    }, exec);
    assert.equal(declared?.ok, true, `正确形状必须能声明：${String(declared?.message ?? '')}`);
    const contract = await ledger.read('s-scope-ok');
    assert.deepEqual(contract?.plan?.scope, { in: ['src/**', 'test/**'], out: ['面板改版'] },
        '★★ 传 in/out ⇒ 必须原样读回（不许被归一化成空）');
});

// ═══════════════════════════════════════════════════════════════════════════
// ⑤ 收尾：plan.status 置成 complete + 重渲染执行文档（三处状态一致）
// ═══════════════════════════════════════════════════════════════════════════

test('★ v5：complete ⇒ plan.status 变成 complete，版本不变、不写 changelog，且执行文档重渲染', async () => {
    const { ledger, defs, docs } = setup({ userSpokeAtLookup: () => 1_700_000_000_000 });
    const exec = await declareWithPlan(defs, 's-done-1');
    const before = await ledger.read('s-done-1');
    assert.equal(before.plan.version, 1, '★ 起点是 1');
    assert.equal(before.plan.status, 'draft', '★ 起点是 draft');
    const renderedBefore = docs[docs.length - 1].content;
    assert.ok(renderedBefore.includes('状态：draft'), '★ 声明后的文档里状态是 draft');

    const accepted = await toolOf(defs, 'goal_milestone').execute({
        action: 'accept', index: 1, milestone: 'm1', byUser: true,
    }, exec);
    assert.equal(accepted?.ok, true, `验收要先做完：${String(accepted?.message ?? '')}`);

    await toolOf(defs, 'goal_lifecycle').execute({ action: 'complete', reason: '这次做完了，验收全过' }, exec);
    const completed = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'complete', reason: '这次做完了，验收全过',
    }, exec);
    assert.equal(completed?.ok, true, `收尾必须成功：${String(completed?.message ?? '')}`);

    // ★ 收尾那条记录（kind='complete'）的快照里，plan.status 已经是 complete。
    const entries = await ledger.history('s-done-1');
    const completeEntry = entries.filter((one) => one.kind === 'complete').pop();
    assert.ok(completeEntry, '★ 账本里要有收尾那条记录');
    assert.equal(completeEntry.to?.plan?.status, 'complete', '★ 收尾记录的快照里 plan.status 是 complete');
    assert.equal(completeEntry.to?.plan?.version, before.plan.version, '★ 收尾不升版本');
    assert.equal(
        (completeEntry.to?.plan?.changelog ?? []).length,
        before.plan.changelog.length,
        '★ 收尾不写 changelog',
    );

    // ★ 执行文档**重渲染**了：状态行不再是 draft。
    const renderedAfter = docs[docs.length - 1].content;
    assert.ok(renderedAfter.includes('状态：complete'), `★ 收尾后文档的状态行要更新（实际：${renderedAfter.slice(0, 200)}）`);
    assert.ok(!renderedAfter.includes('状态：draft'), '★ 收尾后文档不许还停在 draft');

    // ★ 文档里的状态与状态接口说的是同一件事。
    const status = await toolOf(defs, 'goal_lifecycle').execute({ action: 'status' }, exec);
    assert.equal(status?.plan?.status, 'complete', '★ goal.status 里的方案状态是 complete');
    assert.ok(
        renderedAfter.includes(`状态：${status.plan.status}`),
        '★ 文档与状态接口的状态一致（同一个派生来源）',
    );
    assert.equal(status?.planVersion, before.plan.version, '★ 收尾不升版本');
});

// ═══════════════════════════════════════════════════════════════════════════
// ⑩ 范围变更的 changelog.impact / 重复 declare 的 changelog.why
// ═══════════════════════════════════════════════════════════════════════════

test('★ v5：改 allow ⇒ changelog.impact 里看得见动的是哪一项', async () => {
    const { ledger, defs } = setup({ downgradeApproved: async () => true });
    const exec = await declareWithPlan(defs, 's-impact-1');

    const amended = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend',
        action: 'amend', reason: '用户要求把允许范围收窄一点', allow: ['src/plan.js'],
    }, exec);
    assert.equal(amended?.ok, true, `有批准必须放行：${String(amended?.message ?? '')}`);

    const contract = await ledger.read('s-impact-1');
    const entry = contract.plan.changelog[contract.plan.changelog.length - 1];
    assert.ok(String(entry?.impact ?? '').length > 0, '★ 范围变更的 impact 不许为空');
    assert.ok(
        String(entry.impact).includes('src/plan.js'),
        `★ impact 里要看得见动的那一项（实际：${String(entry.impact)}）`,
    );
});

test('★ v5：重复 declare 改范围 ⇒ changelog.why 非空（不许恒空）', async () => {
    const { ledger, defs } = setup({ downgradeApproved: async () => true });
    await declareWithPlan(defs, 's-why-1');

    const repeated = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare',
        objective: '把插件升到 0.5.0',
        allow: ['src/plan.js'],
        acceptance: LEGACY_ACCEPTANCE,
        plan: PLAN,
    }, { agent: { session: { id: 's-why-1' } } });
    assert.equal(repeated?.ok, true, `有批准必须放行：${String(repeated?.message ?? '')}`);

    const contract = await ledger.read('s-why-1');
    const entry = contract.plan.changelog[contract.plan.changelog.length - 1];
    assert.ok(String(entry?.why ?? '').trim().length > 0, '★ 重复 declare 的 changelog.why 不许恒空');
    assert.ok(
        String(entry.why).includes('重复声明'),
        `★ why 要说清是重复声明触发的变更（实际：${String(entry.why)}）`,
    );
});

// ═══════════════════════════════════════════════════════════════════════════
// ① 方案的进度按**账本派生的完成态**算
// ═══════════════════════════════════════════════════════════════════════════

test('★ v5：方案的进度按账本算（accept 一条 ⇒ planProgress.done === 1，下一步不再说「里程碑 0/1」）', async () => {
    const { defs } = setup({ userSpokeAtLookup: () => 1_700_000_000_000 });
    const exec = await declareWithPlan(defs, 's-prog-1');
    const query = toolOf(defs, 'goal_lifecycle');

    const before = await query.execute({ action: 'status' }, exec);
    assert.equal(before?.planProgress?.total, 1, '★ 里程碑总数是 1');
    assert.equal(before?.planProgress?.done, 0, '★ 还没做 ⇒ done 是 0');
    assert.ok(
        String(before?.nextStep ?? '').includes('里程碑 0/1'),
        `★ 下一步要说清进度（实际：${String(before?.nextStep ?? '')}）`,
    );

    // ★ 真勾一条（账本里多一条 accept 记录 —— 契约里的 done 标志**不变**）。
    const accepted = await toolOf(defs, 'goal_milestone').execute({
        action: 'accept', index: 1, milestone: 'm1', byUser: true,
    }, exec);
    assert.equal(accepted?.ok, true, `勾选必须成功：${String(accepted?.message ?? '')}`);

    const after = await query.execute({ action: 'status' }, exec);
    assert.equal(
        after?.planProgress?.done,
        1,
        '★ 方案进度按**账本派生的完成态**算（契约里的 done 标志常年是 false）',
    );
    assert.equal(after?.planProgress?.total, 1);
    assert.equal(after?.planProgress?.percent, 100);
    assert.ok(
        !String(after?.nextStep ?? '').includes('里程碑 0/1'),
        `★ 下一步不许还说「里程碑 0/1」（实际：${String(after?.nextStep ?? '')}）`,
    );
});

// ═══════════════════════════════════════════════════════════════════════════
// ⑥⑦⑧⑨ 其它口径
// ═══════════════════════════════════════════════════════════════════════════

test('★ v5：plan 里塞 milestones / acceptance ⇒ 点名拒绝（那是契约的字段，不是方案的）', async () => {
    for (const bad of [{ milestones: [] }, { acceptance: [] }]) {
        const { ledger, defs } = setup();
        const exec = { agent: { session: { id: 's-key-1' } } };
        const rejected = await toolOf(defs, 'goal_lifecycle').execute({
            action: 'declare',
            objective: '把插件升到 0.5.0',
            acceptance: LEGACY_ACCEPTANCE,
            plan: { ...PLAN, ...bad },
        }, exec);
        assert.equal(rejected?.ok, false, `★ plan 里塞 ${Object.keys(bad)[0]} 必须被拒`);
        const message = String(rejected?.message ?? '');
        assert.ok(
            message.includes(`「${Object.keys(bad)[0]}」`),
            `★ 要点名是哪个键（实际：${message}）`,
        );
        assert.equal(await ledger.currentRevision('s-key-1'), 0, '★ 拒绝时账本一个字都不写');
    }
});

test('★ v5：只改方案 ⇒ 不算空修订（能改进去），回执的「改动：」如实带 plan', async () => {
    const { ledger, defs } = setup();
    await declareWithPlan(defs, 's-pch-1');
    const before = await ledger.currentRevision('s-pch-1');

    const amended = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend',
        action: 'amend',
        reason: '用户要求把约束补一条',
        planPatch: { constraints: ['不改 src/index.js', '先做工具收口'] },
    }, { agent: { session: { id: 's-pch-1' } } });
    assert.equal(amended?.ok, true, `只改方案不该被当成空修订：${String(amended?.message ?? '')}`);
    assert.ok(
        String(amended?.message ?? '').includes('plan'),
        `★ 回执的「改动：」要如实反映方案改动（实际：${String(amended?.message ?? '')}）`,
    );
    assert.ok(
        (await ledger.currentRevision('s-pch-1')) > before,
        '★ 真的改了就该有修订号',
    );
});

test('★ v5：批准凭据落进 changelog 与账本条目（事后查得到「谁批的、问了什么」）', async () => {
    const { ledger, defs } = setup({ downgradeApproved: async () => true });
    const exec = await declareWithPlan(defs, 's-apv-1');
    const result = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend',
        action: 'amend',
        reason: '用户要求把验收标准改成另一条',
        acceptance: [{ title: '完全另一条验收', milestones: [{ id: 'm9', title: '另一条' }] }],
    }, exec);
    assert.equal(result?.ok, true, `有批准必须放行：${String(result?.message ?? '')}`);

    const contract = await ledger.read('s-apv-1');
    const entry = contract.plan.changelog[contract.plan.changelog.length - 1];
    assert.ok(entry, '★ 变更记录要有一条');
    assert.equal(entry.approvedBy, 'user-approved', '★ 变更记录要写明批准来源');
    assert.equal(entry.approval?.source, 'user-approved', '★ 批准凭据要带来源');
    assert.ok(Number(entry.approval?.at) > 0, '★ 批准凭据要带时刻');

    // ★ 账本条目里也要留一份 userApproved（像 0.4.0 那样）。
    const entries = await ledger.history('s-apv-1');
    const amend = entries.filter((one) => one.kind === 'amend').pop();
    assert.ok(amend?.userApproved, '★ 账本条目要留 userApproved 证据');
});

// ═══════════════════════════════════════════════════════════════════════════
// t117：改动记录的**留痕与可读性**（来自 t112 的 13 场景核验）
//
// ★ 这四条守的都是同一件事：**用户翻「改动记录」时，能不能看懂「改了什么 / 为什么改 / 谁批的」**。
//   F2 豁免根本没进记录（最贴近用户原话）｜F1「问的是什么」恒空｜F3 重复声明 why 是固定文案｜
//   F5 改判据不列具体 check 增删。
// ═══════════════════════════════════════════════════════════════════════════

/** 一份 canonical 形状的里程碑（m1/a1，带一条机器判据 c1）。 */
const T117_MILESTONES = Object.freeze([{
    id: 'm1',
    title: '导出入口',
    acceptance: [{
        id: 'a1',
        claim: '导出入口能打开',
        checks: [{ id: 'c1', kind: 'command', command: 'node --version', expect: { exit: 0 } }],
        judge: 'machine',
        rubric: [],
    }],
}]);

test('★★★ t117 F2：豁免一条验收**必须进改动记录**（changelog +1，方案版本号不 +1）', async () => {
    const { ledger, defs } = setup({
        downgradeApproved: async () => true,
        approvalLookup: askCardCovering('这条验收的判据写错了，要豁免掉吗？'),
    });
    const exec = { agent: { session: { id: 's-t117-waive' } } };
    const declared = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare', objective: '把导出功能补齐', milestones: T117_MILESTONES, plan: PLAN,
    }, exec);
    assert.equal(declared?.ok, true, `声明必须成功：${String(declared?.message ?? '')}`);
    const before = await ledger.read('s-t117-waive');
    assert.equal(before.plan.changelog.length, 0, '★ 起点没有变更记录');

    const waived = await toolOf(defs, 'goal_milestone').execute({
        action: 'waive', milestoneId: 'm1', acceptanceId: 'a1', reason: '这条判据写错了，本轮不做',
    }, exec);
    assert.equal(waived?.ok, true, `豁免必须成功：${String(waived?.message ?? '')}`);
    assert.equal(waived?.changelog, 1, '★ 工具返回值要如实说「改动记录里留了一条」');

    const after = await ledger.read('s-t117-waive');
    const added = after.plan.changelog.slice(before.plan.changelog.length);
    assert.equal(added.length, 1, '★ 豁免必须让 changelog 多一条（以前是 0 条 —— 用户看不到）');
    const entry = added[0];
    assert.match(String(entry.what), /m1\/a1/u, `★ what 要点名豁免了哪一条（实际：${entry.what}）`);
    assert.match(String(entry.what), /导出入口能打开/u, '★ what 要带上那条验收的内容（人一眼知道是哪条）');
    assert.equal(entry.why, '这条判据写错了，本轮不做', '★ why 就是豁免理由');
    assert.match(String(entry.impact), /验收/u, `★ impact 要标成验收类（实际：${entry.impact}）`);
    assert.equal(entry.approvedBy, 'user-approved', '★ 批准来源要写进去');
    assert.ok(Number(entry.at) > 0, '★ 要有时刻');
    // ★ 版本号规则**一个字不改**：豁免没有增删验收条目 / 没改判据结构 ⇒ 不 +1。
    assert.equal(after.plan.version, before.plan.version, '★ 豁免不让方案版本号 +1（既有规则）');
    // ★ 豁免本身照旧生效（别为了写记录把功能搞坏）：账本里那条 accept(checked:false) 还在。
    const checks = await ledger.history('s-t117-waive');
    assert.ok(
        checks.some((one) => one.kind === 'accept' && one.accept?.checked === false && one.accept?.exitCode === -1),
        '★ 豁免的 accept(checked:false, exitCode:-1) 记录还在',
    );
    assert.ok(checks.some((one) => one.kind === 'deviation'), '★ 偏差单还在');
});

test('★★ t117 F1：改动记录里的「问的是什么」不许是空串（有卡写原话，没卡写明原因）', async () => {
    // ① 有问句卡记录 ⇒ 写用户当时被问的那句原话。
    const withCard = setup({
        downgradeApproved: async () => true,
        approvalLookup: askCardCovering('要把允许范围从 test/** 收窄到 src/** 吗？'),
    });
    const execA = await declareWithPlan(withCard.defs, 's-t117-q1');
    // ★ 问句卡是 objective 改写那条链上的证据（仓里铁律：只改 allow 时**不查**问句卡），
    //   所以这条用例连目标一起改，才能验证「有卡就写原话」。
    const ok = await toolOf(withCard.defs, 'goal_lifecycle').execute({
        action: 'amend',
        objective: '把插件升到 0.5.0，并允许改文档',
        reason: '用户要求把允许范围扩到 docs/**',
        allow: ['src/**', 'docs/**'],
    }, execA);
    assert.equal(ok?.ok, true, `改范围必须成功：${String(ok?.message ?? '')}`);
    const contractA = await withCard.ledger.read('s-t117-q1');
    const entryA = contractA.plan.changelog.at(-1);
    assert.equal(
        entryA.approval?.question,
        '要把允许范围从 test/** 收窄到 src/** 吗？',
        '★ 要把用户当时被问的那句话写进改动记录（以前恒为空串）',
    );

    // ② 通道在、但没有问句卡 ⇒ 明确写「未记录问题（原因：…）」，绝不假装空串有意义。
    const noCard = setup({ downgradeApproved: async () => true });
    const execB = await declareWithPlan(noCard.defs, 's-t117-q2');
    const okB = await toolOf(noCard.defs, 'goal_lifecycle').execute({
        action: 'amend', reason: '用户要求把允许范围扩到 docs/**', allow: ['src/**', 'docs/**'],
    }, execB);
    assert.equal(okB?.ok, true, `改范围必须成功：${String(okB?.message ?? '')}`);
    const contractB = await noCard.ledger.read('s-t117-q2');
    const questionB = String(contractB.plan.changelog.at(-1)?.approval?.question ?? '');
    assert.notEqual(questionB, '', '★ 不许再是空串');
    assert.match(questionB, /未记录问题（原因：/u, `★ 拿不到就写明原因（实际：${questionB}）`);
});

test('★★ t117 F3：重复声明的「为什么改」不许是一句固定文案（要点名改了什么）', async () => {
    const { ledger, defs } = setup({ downgradeApproved: async () => true });
    const exec = await declareWithPlan(defs, 's-t117-declare2');
    // ★ 重复声明（declare 第二段路径）改范围 —— declare 没有 reason 参数，正是 F3 的场景。
    const again = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare',
        objective: '把插件升到 0.5.0',
        allow: ['src/**', 'docs/**'],
        acceptance: LEGACY_ACCEPTANCE,
        plan: PLAN,
    }, exec);
    assert.equal(again?.ok, true, `重复声明必须成功：${String(again?.message ?? '')}`);
    const contract = await ledger.read('s-t117-declare2');
    const entry = contract.plan.changelog.at(-1);
    assert.ok(entry, '★ 重复声明改范围要留下变更记录');
    const why = String(entry.why ?? '');
    assert.match(why, /未提供原因/u, `★ 要如实说没给原因（实际：${why}）`);
    assert.match(why, /改动明细/u, `★ 要点名这次改了哪一类（实际：${why}）`);
    assert.match(why, /范围/u, `★ 要写明是范围变了（实际：${why}）`);
    assert.match(why, /docs\/\*\*/u, `★ 要点名具体动了哪一项（实际：${why}）`);
    // ★ 老的那句「三个词全列一遍」的固定文案不许再出现（它等于什么都没说）。
    assert.equal(
        why.includes('重复声明：本次改了范围 / 验收 / 工作分解（按方案变更控制留痕，版本 +1）'),
        false,
        '★ 旧固定文案不许再出现',
    );
});

test('★★ t117 F5：改判据时 impact 里列出**具体 check 增删**（不再只说「判据变了」）', async () => {
    const { ledger, defs } = setup({ downgradeApproved: async () => true });
    const exec = { agent: { session: { id: 's-t117-checks' } } };
    const declared = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare', objective: '把导出功能补齐', milestones: T117_MILESTONES, plan: PLAN,
    }, exec);
    assert.equal(declared?.ok, true, `声明必须成功：${String(declared?.message ?? '')}`);
    const before = await ledger.read('s-t117-checks');
    // c1 → c1 + c2（加一条机器判据）。
    const nextMilestones = JSON.parse(JSON.stringify(T117_MILESTONES));
    nextMilestones[0].acceptance[0].checks.push({
        id: 'c2', kind: 'command', command: 'node --test test/', expect: { exit: 0 },
    });
    const amended = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'amend', reason: '用户要求这条验收再加一条机器判据', milestones: nextMilestones,
    }, exec);
    assert.equal(amended?.ok, true, `改判据必须成功：${String(amended?.message ?? '')}`);
    const after = await ledger.read('s-t117-checks');
    const entry = after.plan.changelog.slice(before.plan.changelog.length).at(-1);
    assert.ok(entry, '★ 改判据要留下变更记录');
    const impact = String(entry.impact ?? '');
    assert.match(impact, /判据明细/u, `★ impact 要带判据明细（实际：${impact}）`);
    assert.match(impact, /m1\/a1：c1 → c1\+c2/u, `★ 要写清 c1 → c1+c2（实际：${impact}）`);
});
