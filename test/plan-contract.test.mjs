/**
 * v5（0.5.0）/ P1-1：**执行方案（Plan）进契约** —— 行为级用例。
 *
 * ★ 守的是什么（施工总纲 §2）：
 *   ① Plan 是**契约的一个字段**（与里程碑写在同一条账本记录里，不是第 5 个工具）；
 *   ② 字段齐：workItems / scope / constraints / decisions / openQuestions / risks /
 *      version / status / changelog；**非法 Plan 一律中文拒绝并点名是哪个字段**；
 *   ③ **版本规则**：只有范围 / 验收 / WBS 三类改动才 +1；
 *      进度回写、措辞改动、决策追加 ⇒ 版本不动、**也不写** changelog；
 *   ④ canonical 入口（顶层 `milestones`）与老入口（`acceptance`）**并存**；
 *      **真相只有 milestones 一份**，acceptance 是派生只读投影；
 *      两个都传且不一致 ⇒ **拒绝写入并点名冲突字段**。
 *
 * ★ 只走**工具层**（goal_lifecycle / goal_contract 的 execute）：
 *   直接测纯函数会「实现改了、行为没变」也照样绿 —— 守行为才守得住。
 *
 * ★ 账本用 `createLedger(memoryLedgerPort())`：不连真账本、不起 DSH、不碰磁盘。
 *   执行文档的写入器注入的是**只记账不写文件**的探针（免得测试数据写进插件仓的 data/）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

const SILENT = { warn() {}, error() {}, info() {}, log() {} };

/** 从工具定义里挑一只（挑不到当场红 —— 不许静默跳过）。 */
function toolOf(defs, name) {
    const found = defs.find((one) => one.name === name);
    assert.ok(found, `必须真的注册上 ${name}`);
    return found;
}

/** 造一套工具（内存账本 + 固定时刻 + 探针写入器）。 */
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
        ...options,
    });
    return { ledger, defs, docs };
}

/** 一份完整的方案（字段齐）。 */
const PLAN = Object.freeze({
    objective: '把插件升到 0.5.0',
    background: '用户 2026-12-09 拍板：全做、0.5.0、严格 13 动作。',
    scope: { in: ['src/**', 'test/**'], out: ['面板改版'] },
    constraints: ['不改 src/index.js'],
    workItems: [
        { id: 'w1', title: '验收结构改正', detail: '里程碑为父', dependsOn: [] },
        { id: 'w2', title: '工具收口', detail: '4 工具 13 动作', dependsOn: ['w1'] },
    ],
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

/** canonical 新形状的里程碑（里程碑为父、验收条目为子）。 */
const MILESTONES = Object.freeze([
    {
        id: 'm1',
        title: '验收结构改正',
        trigger: '用户拍板：里程碑为父。',
        workItemId: 'w1',
        acceptance: [
            {
                id: 'a1',
                claim: '契约顶层键是 milestones，每个里程碑下面挂自己的验收条目',
                checks: [{ id: 'c1', kind: 'command', command: 'node --test test/', expect: { exit: 0 } }],
                judge: 'machine',
                rubric: [],
            },
        ],
    },
]);

/** 老形状的验收（字符串数组）。 */
const LEGACY_ACCEPTANCE = Object.freeze([
    { title: '跑通测试', milestones: [{ id: 'm1', title: 'node --test test/ 全绿' }] },
]);

// ── ① 声明时把方案落进契约 ────────────────────────────────────────────────

test('★ v5：declare 带 plan ⇒ 方案落进契约（字段齐、版本 1、写在同一条记录里）', async () => {
    const { ledger, defs } = setup();
    const exec = { agent: { session: { id: 's-plan-1' } } };
    const declared = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare',
        objective: '把插件升到 0.5.0',
        acceptance: LEGACY_ACCEPTANCE,
        plan: PLAN,
    }, exec);
    assert.equal(declared?.ok, true, `声明必须成功：${String(declared?.message ?? '')}`);

    const contract = await ledger.read('s-plan-1');
    assert.ok(contract?.plan, '★ 方案必须落在契约里（契约的一个字段）');
    assert.equal(contract.plan.version, 1, '★ 首次声明的方案版本是 1');
    assert.equal(contract.plan.status, 'draft', '★ 方案状态缺省是 draft');
    assert.equal(contract.plan.objective, PLAN.objective, '★ 方案目标一字不改');
    assert.equal(contract.plan.background, PLAN.background, '★ 背景一字不改');
    assert.deepEqual(contract.plan.scope.in, PLAN.scope.in, '★ scope.in 原样');
    assert.deepEqual(contract.plan.scope.out, PLAN.scope.out, '★ scope.out 原样');
    assert.deepEqual(contract.plan.constraints, PLAN.constraints, '★ constraints 原样');
    assert.equal(contract.plan.workItems.length, 2, '★ workItems 原样');
    assert.equal(contract.plan.workItems[0].id, 'w1', '★ workItem id 原样');
    assert.deepEqual(contract.plan.workItems[1].dependsOn, ['w1'], '★ workItem 依赖原样');
    assert.equal(contract.plan.decisions.length, 1, '★ decisions 原样');
    assert.equal(contract.plan.decisions[0].decision, PLAN.decisions[0].decision, '★ 决策内容原样');
    assert.equal(contract.plan.openQuestions.length, 1, '★ openQuestions 原样');
    assert.equal(contract.plan.risks.length, 1, '★ risks 原样');
    assert.deepEqual(contract.plan.changelog, [], '★ 首次声明还没有变更记录');

    // ★ 方案与里程碑**写在同一条账本记录里**（不是两份数据、不是两个工具）。
    const entries = await ledger.history('s-plan-1');
    const declareEntry = entries.find((one) => one.kind === 'declare');
    assert.ok(declareEntry?.to?.plan, '★ 方案与里程碑同在 declare 那条记录的 to 里');
    assert.ok(Array.isArray(declareEntry?.to?.milestones), '★ 同一份记录里也有里程碑');
});

test('★ v5：非法 Plan 一律中文拒绝并点名是哪个字段（账本一个字都不写）', async () => {
    const cases = [
        [{ workItems: [{ id: 'w1' }] }, 'plan.workItems[0] 缺 title'],
        [{ workItems: 'w1' }, 'plan.workItems 必须是数组'],
        [{ status: 'done' }, 'plan.status 只能是'],
        [{ scope: 'src/**' }, 'plan.scope 必须是一个对象'],
        [{ constraints: 'x' }, 'plan.constraints 必须是字符串数组'],
        [{ decisions: [{ id: 'd1' }] }, 'plan.decisions[0] 缺 decision'],
        [{ openQuestions: [{ id: 'q1' }] }, 'plan.openQuestions[0] 缺 question'],
        [{ risks: [{ id: 'r1' }] }, 'plan.risks[0] 缺 risk'],
        [{ version: 0 }, 'plan.version 必须是'],
    ];
    for (const [bad, needle] of cases) {
        const { ledger, defs } = setup();
        const exec = { agent: { session: { id: 's-plan-bad' } } };
        const result = await toolOf(defs, 'goal_lifecycle').execute({
            action: 'declare',
            objective: '把插件升到 0.5.0',
            acceptance: LEGACY_ACCEPTANCE,
            plan: bad,
        }, exec);
        assert.equal(result?.ok, false, `★ 非法 plan 必须被拒：${JSON.stringify(bad)}`);
        assert.ok(
            String(result?.message ?? '').includes(needle),
            `★ 拒绝文案要点名「${needle}」，实际：${String(result?.message ?? '')}`,
        );
        assert.equal(await ledger.currentRevision('s-plan-bad'), 0, '★ 拒绝时账本一个字都不写');
    }
});

// ── ② 修订：片段贴到基线上 ────────────────────────────────────────────────

test('★ v5：amend 带 planPatch ⇒ 只改给的那几项，其余沿用现有方案', async () => {
    const { ledger, defs } = setup();
    const exec = { agent: { session: { id: 's-plan-2' } } };
    await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare',
        objective: '把插件升到 0.5.0',
        acceptance: LEGACY_ACCEPTANCE,
        plan: PLAN,
    }, exec);

    const amended = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend',
        action: 'amend',
        reason: '用户补充：这次先做工具收口，验收结构那条往后放',
        planPatch: { constraints: ['不改 src/index.js', '先做工具收口'] },
    }, exec);
    assert.equal(amended?.ok, true, `修订必须成功：${String(amended?.message ?? '')}`);

    const contract = await ledger.read('s-plan-2');
    assert.deepEqual(
        contract.plan.constraints,
        ['不改 src/index.js', '先做工具收口'],
        '★ planPatch 改的那一项要生效',
    );
    assert.equal(contract.plan.workItems.length, 2, '★ 没给的 workItems 沿用（不许被清空）');
    assert.equal(contract.plan.decisions.length, 1, '★ 没给的 decisions 沿用');
    assert.equal(contract.plan.objective, PLAN.objective, '★ 没给的目标沿用');
});

test('★ v5：plan 与 planPatch 同时传 ⇒ 当场拒绝（说不清要整换还是只改几项）', async () => {
    const { ledger, defs } = setup();
    const exec = { agent: { session: { id: 's-plan-3' } } };
    await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare', objective: 'x', acceptance: LEGACY_ACCEPTANCE, plan: PLAN,
    }, exec);
    const before = await ledger.currentRevision('s-plan-3');
    const result = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend',
        action: 'amend',
        reason: '同时给 plan 与 planPatch 是模型犯迷糊了',
        plan: PLAN,
        planPatch: { constraints: ['a'] },
    }, exec);
    assert.equal(result?.ok, false, '★ 必须被拒');
    assert.ok(
        String(result?.message ?? '').includes('plan 与 planPatch 只能给一个'),
        `★ 文案要点名「plan 与 planPatch 只能给一个」，实际：${String(result?.message ?? '')}`,
    );
    assert.equal(await ledger.currentRevision('s-plan-3'), before, '★ 拒绝时修订号不动');
});

// ── ③ 版本规则 ────────────────────────────────────────────────────────────

test('★ v5：版本 +1 与 changelog 只在范围 / 验收 / WBS 变更时发生', async () => {
    const { ledger, defs } = setup({ downgradeApproved: async () => true });
    const exec = { agent: { session: { id: 's-plan-ver' } } };
    await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare', objective: 'x', acceptance: LEGACY_ACCEPTANCE, plan: PLAN,
    }, exec);
    const declared = await ledger.read('s-plan-ver');
    assert.equal(declared.plan.version, 1, '★ 起点是 1');

    // ① 改范围（allow）⇒ 版本 +1 + 一条 changelog。
    const scopeAmend = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend',
        action: 'amend', reason: '用户要求把范围收窄一点', allow: ['src/**'],
    }, exec);
    assert.equal(scopeAmend?.ok, true, `改范围必须成功：${String(scopeAmend?.message ?? '')}`);
    const afterScope = await ledger.read('s-plan-ver');
    assert.equal(afterScope.plan.version, 2, '★ 改范围 ⇒ 版本 +1');
    assert.equal(afterScope.plan.changelog.length, 1, '★ 改范围 ⇒ 追加一条变更记录');
    assert.equal(afterScope.plan.changelog[0].version, 2, '★ 变更记录记的是新版本');
    assert.ok(String(afterScope.plan.changelog[0].what).includes('范围'), '★ 变更记录要说清改了什么');

    // ② 改措辞（只改里程碑标题）⇒ 版本**不动**、changelog **不加**。
    const wordingAmend = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend',
        action: 'amend',
        reason: '把里程碑的措辞改通顺一点，判据一个字没动',
        acceptance: [{ title: '跑通测试（措辞更准）', milestones: [{ id: 'm1', title: 'node --test test/ 全绿' }] }],
    }, exec);
    assert.equal(wordingAmend?.ok, true, `改措辞必须成功：${String(wordingAmend?.message ?? '')}`);
    const afterWording = await ledger.read('s-plan-ver');
    assert.equal(afterWording.plan.version, 2, '★ 只改措辞 ⇒ 版本**不动**');
    assert.equal(afterWording.plan.changelog.length, 1, '★ 只改措辞 ⇒ 不追加变更记录');

    // ③ 改 WBS（workItems）⇒ 版本 +1。
    const wbsAmend = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend',
        action: 'amend',
        reason: '把工具收口拆成两条工作项',
        planPatch: {
            workItems: [
                { id: 'w1', title: '验收结构改正', detail: '里程碑为父', dependsOn: [] },
                { id: 'w2', title: '工具收口', detail: '4 工具 13 动作', dependsOn: ['w1'] },
                { id: 'w3', title: '注入清理', detail: '每回合 0 注入', dependsOn: ['w2'] },
            ],
        },
    }, exec);
    assert.equal(wbsAmend?.ok, true, `改 WBS 必须成功：${String(wbsAmend?.message ?? '')}`);
    const afterWbs = await ledger.read('s-plan-ver');
    assert.equal(afterWbs.plan.version, 3, '★ 改 WBS ⇒ 版本 +1');
    assert.equal(afterWbs.plan.changelog.length, 2, '★ 改 WBS ⇒ 追加一条变更记录');
});

test('★ v5：里程碑完成（进度回写）不升方案版本、也不写变更记录', async () => {
    // ★ byUser 的那条路要求「用户本人真的发过话」（宿主记录的，不是模型自证）。
    const { ledger, defs } = setup({ userSpokeAtLookup: () => 1_700_000_000_000 });
    const exec = { agent: { session: { id: 's-plan-prog' } } };
    await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare', objective: 'x', acceptance: LEGACY_ACCEPTANCE, plan: PLAN,
    }, exec);
    const before = await ledger.read('s-plan-prog');
    assert.equal(before.plan.version, 1, '★ 起点是 1');

    const accepted = await toolOf(defs, 'goal_milestone').execute({
        action: 'accept', index: 1, milestone: 'm1', byUser: true,
    }, exec);
    assert.equal(accepted?.ok, true, `记完成必须成功：${String(accepted?.message ?? '')}`);

    const after = await ledger.read('s-plan-prog');
    assert.equal(after.plan.version, 1, '★ 进度回写 ⇒ 方案版本**不升**');
    assert.equal(after.plan.changelog.length, 0, '★ 进度回写 ⇒ 不写变更记录');
});

// ── ④ canonical 入口与兼容投影 ────────────────────────────────────────────

test('★ v5：declare 接受顶层 milestones（canonical 新形状）—— 真相是 milestones，acceptance 只是**派生只读投影**', async () => {
    const { ledger, defs } = setup();
    const exec = { agent: { session: { id: 's-plan-canon' } } };
    const declared = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare',
        objective: '把插件升到 0.5.0',
        milestones: MILESTONES,
        plan: PLAN,
    }, exec);
    assert.equal(declared?.ok, true, `声明必须成功：${String(declared?.message ?? '')}`);

    const contract = await ledger.read('s-plan-canon');
    assert.ok(Array.isArray(contract.milestones), '★ 真相是 milestones');
    assert.equal(contract.milestones.length, 1, '★ 里程碑条数原样');
    assert.equal(contract.milestones[0].id, 'm1', '★ 里程碑 id 原样');
    assert.equal(contract.milestones[0].workItemId, 'w1', '★ workItemId 原样（追溯）');
    assert.equal(contract.milestones[0].acceptance.length, 1, '★ 验收条目挂在里程碑下面');
    assert.equal(contract.milestones[0].acceptance[0].claim, MILESTONES[0].acceptance[0].claim, '★ claim 原样');
    assert.equal(contract.milestones[0].acceptance[0].judge, 'machine', '★ judge 原样');
    assert.equal(contract.milestones[0].acceptance[0].checks.length, 1, '★ checks 原样（判据不许丢）');
    // ★ acceptance 是**派生只读投影**（0.4.0 的形状），不是第二份真相。
    assert.ok(Array.isArray(contract.acceptance), '★ 派生投影还在（面板照旧读得懂）');
    assert.equal(contract.acceptance.length, 1, '★ 投影条数与真相一致');
    assert.equal(contract.acceptance[0].title, contract.milestones[0].title, '★ 投影的标题 = 真相的标题');
    assert.equal(contract.acceptance[0].milestones.length, 1, '★ 投影的叶子数 = 真相的验收条目数');

    // ★ 投影是**派生**的：改了真相（canonical milestones），投影跟着走 ——
    //   它不是一份能独立存在、还能反过来覆盖真相的第二份数据。
    const amended = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend',
        action: 'amend',
        reason: '把里程碑的标题改通顺一点（只改措辞，判据一个字没动）',
        milestones: [{
            id: 'm1',
            title: '验收结构改正（措辞更准）',
            trigger: MILESTONES[0].trigger,
            workItemId: 'w1',
            acceptance: MILESTONES[0].acceptance,
        }],
    }, exec);
    assert.equal(amended?.ok, true, `改措辞必须成功：${String(amended?.message ?? '')}`);
    const after = await ledger.read('s-plan-canon');
    assert.equal(after.milestones[0].title, '验收结构改正（措辞更准）', '★ 真相改了');
    assert.equal(
        after.acceptance[0].title,
        '验收结构改正（措辞更准）',
        '★ 投影跟着真相走（派生，不是第二份真相）',
    );
    assert.equal(after.milestones[0].acceptance[0].checks.length, 1, '★ 判据不许因为改措辞而丢');
});

test('★ v5：amend 接受顶层 milestones 参数（canonical 新形状）—— 改新键与改老键得到同一份真相', async () => {
    const { ledger, defs } = setup();
    const exec = { agent: { session: { id: 's-plan-canon-amend' } } };
    await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare',
        objective: '把插件升到 0.5.0',
        milestones: MILESTONES,
        plan: PLAN,
    }, exec);

    // ★ 用**新键**（顶层 milestones）修订 —— 与老键走的是同一条真相。
    const amended = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend',
        action: 'amend',
        reason: '把里程碑的标题改通顺一点（只改措辞，判据一个字没动）',
        milestones: [{
            id: 'm1',
            title: '验收结构改正（措辞更准）',
            trigger: MILESTONES[0].trigger,
            workItemId: 'w1',
            acceptance: MILESTONES[0].acceptance,
        }],
    }, exec);
    assert.equal(amended?.ok, true, `新键修订必须成功：${String(amended?.message ?? '')}`);

    const contract = await ledger.read('s-plan-canon-amend');
    assert.equal(contract.milestones.length, 1, '★ 真相（milestones）改到了');
    assert.equal(contract.milestones[0].title, '验收结构改正（措辞更准）', '★ 真相的标题是新措辞');
    assert.equal(contract.acceptance[0].title, '验收结构改正（措辞更准）', '★ 派生投影跟着真相走');
    assert.equal(
        contract.milestones[0].acceptance[0].checks.length,
        1,
        '★ 判据（checks）不许因为改措辞而丢',
    );
    assert.equal(contract.milestones[0].acceptance[0].judge, 'machine', '★ judge 也不许丢');
});

test('★ v5：amend 接受老 acceptance 输入（兼容）—— 改老键与改新键得到同一份真相', async () => {
    const { ledger, defs } = setup();
    const exec = { agent: { session: { id: 's-plan-legacy-amend' } } };
    await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare', objective: 'x', acceptance: LEGACY_ACCEPTANCE, plan: PLAN,
    }, exec);

    // ★ 用**老键**（acceptance）修订 —— 模型还按 0.4.0 的写法来也照旧能用。
    const amended = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend',
        action: 'amend',
        reason: '把验收条目的措辞改通顺一点，判据一个字没动',
        acceptance: [{
            title: '跑通测试（措辞更准）',
            milestones: [{ id: 'm1', title: 'node --test test/ 全绿' }],
        }],
    }, exec);
    assert.equal(amended?.ok, true, `老键修订必须成功：${String(amended?.message ?? '')}`);

    const contract = await ledger.read('s-plan-legacy-amend');
    assert.equal(contract.milestones.length, 1, '★ 真相（milestones）改到了');
    assert.equal(contract.milestones[0].title, '跑通测试（措辞更准）', '★ 真相的标题是新措辞');
    assert.equal(contract.acceptance[0].title, '跑通测试（措辞更准）', '★ 派生投影跟着真相走');
    assert.equal(
        contract.milestones[0].acceptance.length,
        1,
        '★ 老键的一条叶子迁成一条验收条目（1:1，进度分母不变）',
    );
});

test('★ v5：milestones 与 acceptance 同时传且不一致 ⇒ 拒绝写入并点名冲突字段', async () => {
    const { ledger, defs } = setup();
    const exec = { agent: { session: { id: 's-plan-conflict' } } };
    const result = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare',
        objective: '把插件升到 0.5.0',
        // 两份说的不是同一件事：里程碑标题不一样。
        milestones: MILESTONES,
        acceptance: [{ title: '完全另一件事', milestones: [{ id: 'm9', title: '另一条' }] }],
    }, exec);
    assert.equal(result?.ok, false, '★ 必须被拒（真相只有 milestones 一份）');
    const message = String(result?.message ?? '');
    assert.ok(message.includes('milestones[0].title'), `★ 要点名冲突字段，实际：${message}`);
    assert.ok(message.includes('不是同一件事'), `★ 要说清冲突是什么，实际：${message}`);
    assert.equal(await ledger.currentRevision('s-plan-conflict'), 0, '★ 拒绝时账本一个字都不写');
});

test('★ v5：milestones 与 acceptance 同时传且**一致** ⇒ 放行（不是冲突）', async () => {
    const { ledger, defs } = setup();
    const exec = { agent: { session: { id: 's-plan-same' } } };
    const result = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare',
        objective: '把插件升到 0.5.0',
        milestones: MILESTONES,
        // 同一件事的老写法（标题与话都一样）⇒ 不算冲突。
        acceptance: [{
            title: MILESTONES[0].title,
            milestones: [{ id: 'a1', title: MILESTONES[0].acceptance[0].claim }],
        }],
    }, exec);
    assert.equal(result?.ok, true, `一致时必须放行：${String(result?.message ?? '')}`);
    const contract = await ledger.read('s-plan-same');
    assert.equal(contract.milestones[0].acceptance[0].checks.length, 1, '★ 判据不许因为同时传了老键而丢');
});
