/**
 * 里程碑契约的承诺面与批准闸（从已删除的 plan-contract / plan-approval-gate 迁移的非方案用例）。
 *
 * ★ 守的是行为（走 goal_lifecycle / goal_milestone 的真实 execute）：
 *   ① declare 接受顶层 milestones（canonical 新形状），acceptance 只是派生只读投影；
 *   ② amend 接受顶层 milestones 与老 acceptance；两份同时传必须一致，否则点名冲突字段；
 *   ③ 改 allow / deny 或验收承诺面（含 claim / checks / judge / rubric）必须过宿主批准闸；
 *      模型自填 approvedBy / 自弹问句卡都不算批准；只改措辞不需要批准；
 *   ④ 运行时契约不带 plan / execDoc / workItemId；
 *   ⑤ 批准后契约真的落库，批准凭据落在账本条目上。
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

function setup(options = {}) {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({
        ledger,
        now: () => 1_700_000_000_000,
        logger: SILENT,
        ...options,
    });
    return { ledger, defs };
}

/** canonical 新形状的里程碑（里程碑为父、验收条目为子）。 */
const MILESTONES = Object.freeze([
    {
        id: 'm1',
        title: '验收结构改正',
        trigger: '用户拍板：里程碑为父。',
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

/** 老形状的验收（验收条目含叶子里程碑）。 */
const LEGACY_ACCEPTANCE = Object.freeze([
    { title: '跑通测试', milestones: [{ id: 'm1', title: 'node --test test/ 全绿' }] },
]);

/** 一张「问的正是这次变更」的假问句卡（卡文是模型自己写的 ⇒ 不算批准）。 */
const askCardCovering = (text) => () => ({ at: Date.now(), question: String(text ?? ''), evidence: String(text ?? '') });

/** 声明一个带 allow 与老式验收的基线契约（不含任何方案字段）。 */
async function declareBase(defs, sessionId, extra = {}) {
    const exec = { agent: { session: { id: sessionId } } };
    const declared = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare',
        objective: '把插件升到 0.5.0',
        allow: ['src/**'],
        acceptance: LEGACY_ACCEPTANCE,
        ...extra,
    }, exec);
    assert.equal(declared?.ok, true, `声明必须成功：${String(declared?.message ?? '')}`);
    return exec;
}

// ── ① canonical 入口与兼容投影 ─────────────────────────────────────────────

test('★ declare 接受顶层 milestones（canonical 新形状）—— 真相是 milestones，acceptance 只是派生只读投影', async () => {
    const { ledger, defs } = setup();
    const exec = { agent: { session: { id: 'ms-canon' } } };
    const declared = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare',
        objective: '把插件升到 0.5.0',
        milestones: MILESTONES,
    }, exec);
    assert.equal(declared?.ok, true, `声明必须成功：${String(declared?.message ?? '')}`);

    const contract = await ledger.read('ms-canon');
    assert.ok(Array.isArray(contract.milestones), '★ 真相是 milestones');
    assert.equal(contract.milestones.length, 1, '★ 里程碑条数原样');
    assert.equal(contract.milestones[0].id, 'm1', '★ 里程碑 id 原样');
    assert.equal(Object.prototype.hasOwnProperty.call(contract.milestones[0], 'workItemId'), false, '★ 里程碑不再带 workItemId');
    assert.equal(Object.prototype.hasOwnProperty.call(contract, 'plan'), false, '★ 运行时契约不带 plan');
    assert.equal(Object.prototype.hasOwnProperty.call(contract, 'execDoc'), false, '★ 运行时契约不带 execDoc');
    assert.equal(contract.milestones[0].acceptance.length, 1, '★ 验收条目挂在里程碑下面');
    assert.equal(contract.milestones[0].acceptance[0].claim, MILESTONES[0].acceptance[0].claim, '★ claim 原样');
    assert.equal(contract.milestones[0].acceptance[0].judge, 'machine', '★ judge 原样');
    assert.equal(contract.milestones[0].acceptance[0].checks.length, 1, '★ checks 原样（判据不许丢）');
    // ★ acceptance 是派生只读投影（0.4.0 形状），不是第二份真相。
    assert.ok(Array.isArray(contract.acceptance), '★ 派生投影还在');
    assert.equal(contract.acceptance.length, 1, '★ 投影条数与真相一致');
    assert.equal(contract.acceptance[0].title, contract.milestones[0].title, '★ 投影的标题 = 真相的标题');
    assert.equal(contract.acceptance[0].milestones.length, 1, '★ 投影的叶子数 = 真相的验收条目数');

    // ★ 投影是派生的：改真相（canonical milestones 的措辞），投影跟着走。
    const amended = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'amend',
        reason: '把里程碑的标题改通顺一点（只改措辞，判据一个字没动）',
        milestones: [{
            id: 'm1',
            title: '验收结构改正（措辞更准）',
            trigger: MILESTONES[0].trigger,
            acceptance: MILESTONES[0].acceptance,
        }],
    }, exec);
    assert.equal(amended?.ok, true, `改措辞必须成功：${String(amended?.message ?? '')}`);
    const after = await ledger.read('ms-canon');
    assert.equal(after.milestones[0].title, '验收结构改正（措辞更准）', '★ 真相改了');
    assert.equal(after.acceptance[0].title, '验收结构改正（措辞更准）', '★ 投影跟着真相走');
    assert.equal(after.milestones[0].acceptance[0].checks.length, 1, '★ 判据不许因为改措辞而丢');
});

test('★ amend 接受顶层 milestones 参数 —— 改新键与改老键得到同一份真相，判据不丢', async () => {
    const { ledger, defs } = setup();
    const exec = { agent: { session: { id: 'ms-canon-amend' } } };
    await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare',
        objective: '把插件升到 0.5.0',
        milestones: MILESTONES,
    }, exec);

    const amended = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'amend',
        reason: '把里程碑的标题改通顺一点（只改措辞，判据一个字没动）',
        milestones: [{
            id: 'm1',
            title: '验收结构改正（措辞更准）',
            trigger: MILESTONES[0].trigger,
            acceptance: MILESTONES[0].acceptance,
        }],
    }, exec);
    assert.equal(amended?.ok, true, `新键修订必须成功：${String(amended?.message ?? '')}`);

    const contract = await ledger.read('ms-canon-amend');
    assert.equal(contract.milestones.length, 1, '★ 真相（milestones）改到了');
    assert.equal(contract.milestones[0].title, '验收结构改正（措辞更准）', '★ 真相的标题是新措辞');
    assert.equal(contract.acceptance[0].title, '验收结构改正（措辞更准）', '★ 派生投影跟着真相走');
    assert.equal(contract.milestones[0].acceptance[0].checks.length, 1, '★ 判据（checks）不许丢');
    assert.equal(contract.milestones[0].acceptance[0].judge, 'machine', '★ judge 也不许丢');
});

test('★ amend 接受老 acceptance 输入（兼容）—— 改老键与改新键得到同一份真相', async () => {
    const { ledger, defs } = setup();
    const exec = { agent: { session: { id: 'ms-legacy-amend' } } };
    await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare', objective: 'x', acceptance: LEGACY_ACCEPTANCE,
    }, exec);

    const amended = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'amend',
        reason: '把验收条目的措辞改通顺一点，判据一个字没动',
        acceptance: [{
            title: '跑通测试（措辞更准）',
            milestones: [{ id: 'm1', title: 'node --test test/ 全绿' }],
        }],
    }, exec);
    assert.equal(amended?.ok, true, `老键修订必须成功：${String(amended?.message ?? '')}`);

    const contract = await ledger.read('ms-legacy-amend');
    assert.equal(contract.milestones.length, 1, '★ 真相（milestones）改到了');
    assert.equal(contract.milestones[0].title, '跑通测试（措辞更准）', '★ 真相的标题是新措辞');
    assert.equal(contract.acceptance[0].title, '跑通测试（措辞更准）', '★ 派生投影跟着真相走');
    assert.equal(
        contract.milestones[0].acceptance.length,
        1,
        '★ 老键的一条叶子迁成一条验收条目（1:1，进度分母不变）',
    );
});

test('★ milestones 与 acceptance 同时传且不一致 ⇒ 拒绝写入并点名冲突字段', async () => {
    const { ledger, defs } = setup();
    const exec = { agent: { session: { id: 'ms-conflict' } } };
    const result = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare',
        objective: '把插件升到 0.5.0',
        milestones: MILESTONES,
        acceptance: [{ title: '完全另一件事', milestones: [{ id: 'm9', title: '另一条' }] }],
    }, exec);
    assert.equal(result?.ok, false, '★ 必须被拒（真相只有 milestones 一份）');
    const message = String(result?.message ?? '');
    assert.ok(message.includes('milestones[0].title'), `★ 要点名冲突字段，实际：${message}`);
    assert.ok(message.includes('不是同一件事'), `★ 要说清冲突是什么，实际：${message}`);
    assert.equal(await ledger.currentRevision('ms-conflict'), 0, '★ 拒绝时账本一个字都不写');
});

test('★ milestones 与 acceptance 同时传且一致 ⇒ 放行（不是冲突）', async () => {
    const { ledger, defs } = setup();
    const exec = { agent: { session: { id: 'ms-same' } } };
    const result = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare',
        objective: '把插件升到 0.5.0',
        milestones: MILESTONES,
        acceptance: [{
            title: MILESTONES[0].title,
            milestones: [{ id: 'a1', title: MILESTONES[0].acceptance[0].claim }],
        }],
    }, exec);
    assert.equal(result?.ok, true, `一致时必须放行：${String(result?.message ?? '')}`);
    const contract = await ledger.read('ms-same');
    assert.equal(contract.milestones[0].acceptance[0].checks.length, 1, '★ 判据不许因为同时传了老键而丢');
});

// ── ② 批准闸：只认宿主记录 ──────────────────────────────────────────────────

test('★ 改验收但没有宿主记录的批准 ⇒ 拒绝（并教下一步）', async () => {
    const { ledger, defs } = setup();
    const exec = await declareBase(defs, 'ms-gate-1');
    const before = await ledger.currentRevision('ms-gate-1');

    const result = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'amend',
        reason: '用户要求把验收标准改成另一条',
        acceptance: [{ title: '完全另一条验收', milestones: [{ id: 'm9', title: '另一条' }] }],
    }, exec);
    assert.equal(result?.ok, false, '★ 必须被拒（没有批准不许改验收）');
    const message = String(result?.message ?? '');
    assert.ok(message.includes('用户本人的批准'), `★ 要说清要的是用户批准：${message}`);
    assert.ok(message.includes('你自己传的 approvedBy 不算'), `★ 要说清模型自传的 approvedBy 不算：${message}`);
    assert.ok(message.includes('弹过问句卡也不算'), `★ 要说清弹过卡也不算：${message}`);
    assert.equal(await ledger.currentRevision('ms-gate-1'), before, '★ 拒绝时账本一个字都不写');
});

test('★ 改范围（allow）同样要批准', async () => {
    const { ledger, defs } = setup();
    const exec = await declareBase(defs, 'ms-gate-2');
    const before = await ledger.currentRevision('ms-gate-2');

    const result = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'amend', reason: '用户要求把允许范围收窄一点', allow: ['src/tools.js'],
    }, exec);
    assert.equal(result?.ok, false, '★ 必须被拒（改范围也要批准）');
    assert.ok(
        String(result?.message ?? '').includes('用户本人的批准'),
        `★ 要说清要的是用户批准：${String(result?.message ?? '')}`,
    );
    assert.equal(await ledger.currentRevision('ms-gate-2'), before, '★ 拒绝时账本一个字都不写');
});

test('★★ 模型自弹一张提到本次变更的卡、用户没回答 ⇒ 改范围 / 验收必须被拒', async () => {
    const { ledger, defs } = setup({
        approvalLookup: askCardCovering('要把「跑通测试」换成「完全另一条验收」吗？我已经替你问好了。'),
    });
    const exec = await declareBase(defs, 'ms-gate-forged-1');
    const before = await ledger.currentRevision('ms-gate-forged-1');

    const rejected = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'amend',
        reason: '用户要求把验收标准改成另一条',
        acceptance: [{ title: '完全另一条验收', milestones: [{ id: 'm9', title: '另一条' }] }],
    }, exec);
    assert.equal(rejected?.ok, false, '★ 弹过卡不算批准（卡文是模型自己写的）');
    assert.ok(
        String(rejected?.message ?? '').includes('弹过问句卡也不算'),
        `★ 要说清卡不算批准：${String(rejected?.message ?? '')}`,
    );
    assert.equal(await ledger.currentRevision('ms-gate-forged-1'), before, '★ 拒绝时账本一个字都不写');
});

test('★★ 模型自己写 approvedBy（含「用户已批准」文案）⇒ 必须被拒', async () => {
    const { ledger, defs } = setup();
    const exec = await declareBase(defs, 'ms-gate-forged-2');
    const before = await ledger.currentRevision('ms-gate-forged-2');

    const rejected = await toolOf(defs, 'goal_lifecycle').execute({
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
    assert.equal(await ledger.currentRevision('ms-gate-forged-2'), before, '★ 拒绝时账本一个字都不写');
});

test('★ 宿主记录了批准 ⇒ 放行、契约落库，批准凭据写进账本条目', async () => {
    const { ledger, defs } = setup({ downgradeApproved: async () => true });
    const exec = await declareBase(defs, 'ms-gate-4');

    const result = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'amend',
        reason: '用户要求把验收标准改成另一条',
        acceptance: [{ title: '完全另一条验收', milestones: [{ id: 'm9', title: '另一条' }] }],
    }, exec);
    assert.equal(result?.ok, true, `有批准必须放行：${String(result?.message ?? '')}`);
    const contract = await ledger.read('ms-gate-4');
    assert.equal(contract.acceptance[0].title, '完全另一条验收', '★ 批准后的新验收真的落库');
    assert.equal(Object.prototype.hasOwnProperty.call(contract, 'plan'), false, '★ 契约不带 plan');

    const entries = await ledger.history('ms-gate-4');
    const amend = entries.filter((one) => one.kind === 'amend').pop();
    assert.ok(amend?.approvedBy, '★ 账本条目要记 approvedBy');
    assert.equal(amend.approvedBy, 'user-approved', '★ 批准来源要写清');
    assert.equal(amend.approval?.source, 'user-approved', '★ 批准凭据要带来源');
    assert.ok(Number(amend.approval?.at) > 0, '★ 批准凭据要带时刻');
    assert.ok(amend?.userApproved, '★ 账本条目要留 userApproved 证据');
});

test('★ 改验收承诺面（claim）同样要批准；批准后新 claim 落库', async () => {
    const { ledger, defs } = setup({ downgradeApproved: async () => true });
    const exec = { agent: { session: { id: 'ms-gate-claim' } } };
    const declared = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare', objective: '把导出功能做完', milestones: MILESTONES,
    }, exec);
    assert.equal(declared?.ok, true, declared?.message);
    const changed = [{
        ...MILESTONES[0],
        acceptance: [{ ...MILESTONES[0].acceptance[0], claim: '契约顶层键是 milestones，并且新旧形状一致投影' }],
    }];
    // 没有宿主批准回调的独立实例：单改 claim 必须被拒。
    const strict = setup();
    const execStrict = { agent: { session: { id: 'ms-gate-claim-strict' } } };
    await toolOf(strict.defs, 'goal_lifecycle').execute({
        action: 'declare', objective: '把导出功能做完', milestones: MILESTONES,
    }, execStrict);
    const refused = await toolOf(strict.defs, 'goal_lifecycle').execute({
        action: 'amend', reason: '改一下这条验收的承诺面说法', milestones: changed,
    }, execStrict);
    assert.equal(refused?.ok, false, '★ 单改 claim 也要批准（不许绕过批准闸）');
    assert.ok(String(refused?.message ?? '').includes('改了验收'), `★ 原因要点明改了验收：${String(refused?.message ?? '')}`);
    assert.equal(await strict.ledger.currentRevision('ms-gate-claim-strict'), 1, '★ 拒绝时账本不推进');

    const approved = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'amend', reason: '改一下这条验收的承诺面说法', milestones: changed,
    }, exec);
    assert.equal(approved?.ok, true, `批准后必须放行：${String(approved?.message ?? '')}`);
    const after = await ledger.read('ms-gate-claim');
    assert.equal(after.milestones[0].acceptance[0].claim, changed[0].acceptance[0].claim);
    const amendEntry = (await ledger.history('ms-gate-claim')).filter((one) => one.kind === 'amend').pop();
    assert.equal(amendEntry?.approvedBy, 'user-approved', '★ 批准凭据落进账本');
});

test('★ 给任何卡（哪怕问到这次变更）⇒ 拒绝（卡不算批准）', async () => {
    const { ledger, defs } = setup({
        approvalLookup: askCardCovering('要把「跑通测试」换成「完全另一条验收」吗？'),
    });
    const exec = await declareBase(defs, 'ms-gate-card-any');
    const before = await ledger.currentRevision('ms-gate-card-any');

    const rejected = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'amend',
        reason: '用户要求把验收标准改成另一条',
        acceptance: [{ title: '完全另一条验收', milestones: [{ id: 'm9', title: '另一条' }] }],
    }, exec);
    assert.equal(rejected?.ok, false, '★ 任何卡都不算批准');
    assert.equal(await ledger.currentRevision('ms-gate-card-any'), before, '★ 拒绝时账本一个字都不写');
});

test('★ 只改措辞（里程碑标题）⇒ 不需要批准、照旧改', async () => {
    const { ledger, defs } = setup();
    const exec = await declareBase(defs, 'ms-gate-6');
    const before = await ledger.read('ms-gate-6');

    const result = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'amend',
        reason: '把里程碑的措辞改通顺一点，判据一个字没动',
        acceptance: [{ title: '跑通测试（措辞更准）', milestones: [{ id: 'm1', title: 'node --test test/ 全绿' }] }],
    }, exec);
    assert.equal(result?.ok, true, `只改措辞不该被拦：${String(result?.message ?? '')}`);
    const after = await ledger.read('ms-gate-6');
    assert.equal(after.acceptance[0].title, '跑通测试（措辞更准）', '★ 措辞改到了');
    assert.ok(Array.isArray(before.acceptance), '★ 基线可读');
});

test('★ resolveHostApproval —— 没有批准来源 ⇒ 不批准（fail-closed）；有 ⇒ 批准', async () => {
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

test('★★ 改范围 / 验收 ⇒ 也要批准（没有方案字段的普通目标同样绕不过）', async () => {
    const { ledger, defs } = setup();
    const exec = { agent: { session: { id: 'ms-gate-noplan' } } };
    await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare', objective: '普通目标', acceptance: LEGACY_ACCEPTANCE,
    }, exec);
    const before = await ledger.currentRevision('ms-gate-noplan');

    const rejected = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'amend', reason: '用户要求把允许范围收窄一点', allow: ['src/tools.js'],
    }, exec);
    assert.equal(rejected?.ok, false, '★ 同样绕不过批准闸');
    assert.ok(
        String(rejected?.message ?? '').includes('用户本人的批准'),
        `★ 要说清要的是用户批准：${String(rejected?.message ?? '')}`,
    );
    assert.equal(await ledger.currentRevision('ms-gate-noplan'), before, '★ 拒绝时账本一个字都不写');
});
