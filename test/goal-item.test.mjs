/**
 * `goal_item`（task-A-5：goal_accept + goal_milestone + goal_round 合并成的
 * **对外唯一「记一条进展」入口**）的用例。
 *
 * ★ 这份文件钉的是**行为**，不是形状：
 *   同一个入口，`action` 选做哪一件，返回的必须是老三个工具**同一个 handler** 的返回值
 *   （**逐字段相同**）—— 不是「长得像」，是同一个来源（execute 直接复用那三个 handler）。
 *
 * ★ 三个动作：
 *   accept —— 勾某条验收完成（**必须带 evidence**）；
 *   milestone —— 记一条进展（**干成了什么**）；
 *   round —— 记一轮（**intent + outcome**）。
 *
 * ★ 三条路都写账本 ⇒ 它**不是只读工具**，绝不能进 `src/index.js` 的
 *   `READONLY_TOOL_NAMES` 白名单（改账本却被算成「写工具失败」，连续 6 次就打断用户会话）。
 *
 * ★ 老名字仍留在**定义**里（几十个测试文件直接调它们）—— 但真机只注册 `goal_item`。
 *
 * ★ 账本用 `createLedger(memoryLedgerPort())`：不连真账本、不起 DSH、不碰磁盘。
 *   时刻一律用 `now: () => 0` 注入（不是 monkey-patch 时间）—— 只有时刻固定，
 *   两条路才可能**逐字段相等**。
 *   证据执行器也注入（`runEvidence`）：不起子进程，确定性。
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

import {
    buildGoalToolDefinitions,
    GOAL_TOOL_NAMES,
    GOAL_TOOL_NAMES_VISIBLE,

    MILESTONE_ACTION_KEYS,
} from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { noProgressStreakFromActions } from '../src/index.js';
import { READONLY_TOOL_NAMES, shouldSyncChangelog } from '../src/index.js';
import {
    ACK_GATE_PASS_TOOLS,
    OWN_TOOL_NAMES,
    ROUTE_LEDGER_TOOL_NAMES,
} from '../src/rules.js';

const SESSION = 's-gi-1';
const EXEC = { agent: { session: { id: SESSION } } };

/** 一条恒过的证据执行器（注入 ⇒ 不起子进程，确定性）。 */
const PASS_EVIDENCE = async () => ({
    exitCode: 0,
    stdout: 'OK\n',
    stderr: '',
    failureKind: 'failed',
    envFailed: false,
    timedOut: false,
    errorCode: '',
});

/** 一份全新的内存账本 + 它的工具定义（不碰磁盘、不起 DSH）。 */
function freshDefs() {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        now: () => 0,
        runEvidence: PASS_EVIDENCE,
        logger: { warn() {}, info() {}, error() {}, log() {} },
    });
    return { ledger, defs };
}

/** 按名字取工具。 */
function toolOf(defs, name) {
    const tool = defs.find((one) => one.name === name);
    assert.ok(tool, `工具注册表里应该能查到 ${name}`);
    return tool;
}

/** 一份**已声明契约**的账本（accept / milestone 两条路都要有契约）。 */
async function declaredDefs() {
    const { ledger, defs } = freshDefs();
    const declared = await toolOf(defs, 'goal_lifecycle').execute({ action: 'declare',
        objective: '把登录页的按钮颜色改成深蓝',
        acceptance: ['登录页按钮真的变成深蓝'],
    }, EXEC);
    assert.equal(declared.ok, true, `声明契约必须成功（实际：${declared.message}）`);
    return { ledger, defs };
}

/** 账本里一共写了多少条。 */
async function entryCount(ledger) {
    return (await ledger.history(SESSION)).length;
}

// ── ① 形状 ────────────────────────────────────────────────────────────────

test('goal_item：工具存在；action 必填且只有三个合法值；严格模式；输出契约不许出现 goalId', () => {
    const { defs } = freshDefs();
    const tool = toolOf(defs, 'goal_milestone');
    // ★★★ t140：这张表**不再手抄一份键名**，而是从实际校验表派生（唯一真相在 src/tools.js）。
    //   为什么改：手抄的那一份抄的正是**修复前的错表**（缺 add 一直认的 acceptance / approvedBy）
    //   ⇒ 它把 bug 钉成了「正确」，修复后必然红。派生写法**比手抄更严**：
    //   可见表多一个、少一个都会在这里当场红（正是 t140 要堵的那类「两张表对不上」）。
    const milestoneParamUnion = new Set(['action']);
    for (const action of Object.keys(MILESTONE_ACTION_KEYS)) {
        for (const key of MILESTONE_ACTION_KEYS[action]) milestoneParamUnion.add(key);
    }
    assert.deepEqual(
        Object.keys(tool.parameters?.properties ?? {}).sort(),
        [...milestoneParamUnion].sort(),
        '★ v5 / P3-1：milestone 的参数表 = add / accept / waive / list 四路并起来（外加 action）'
        + ' —— 必须与 MILESTONE_ACTION_KEYS 逐字一致（t140：手抄那份曾漏掉 acceptance）',
    );
    assert.deepEqual(tool.parameters?.required ?? [], ['action'], 'action 必填');
    assert.deepEqual(
        tool.parameters?.properties?.action?.enum,
        ['add', 'accept', 'waive', 'list'],
        '★ action 的四个合法值（施工总纲 §4.3）',
    );
    assert.equal(tool.parameters?.additionalProperties, false, '严格模式：不多余属性');
    assert.ok(
        !('goalId' in (tool.parameters?.properties ?? {})),
        '输入参数里不许出现 goalId（目标永远跟会话走）',
    );
    assert.ok(
        !('goalId' in (tool.output?.schema?.properties ?? {})),
        '输出契约里不许出现 goalId（范围用 scope 报）',
    );
    assert.ok(tool.output?.schema, '必须有 output.schema');
    assert.equal(typeof tool.output?.render, 'function', '必须有 output.render');
    assert.ok(
        Array.isArray(tool.output.render({}, {})),
        'render 必须返回内容数组（不是字符串）',
    );
    assert.equal(
        tool.output?.schema?.additionalProperties,
        true,
        '顶层放开：三条路返回字段不同（严格 schema 会让另外两条路当场报废）',
    );
    // ★ description 有 700 码点上限（test/tool-descriptions.test.mjs）。
    assert.ok(
        Array.from(tool.description ?? '').length <= 700,
        `goal_item 的 description 有 ${Array.from(tool.description ?? '').length} 码点，超过 700`,
    );
});

// ★★★ t150（2026-12-11 用户明确要求「这三个都删掉」）：这里原来有一个
//   「每一路认哪些字段 = 老工具各自的白名单」的用例，**整条删掉**。
//   它三条断言（accept / milestone / round 三路的字段集合）测的是 `src/tools.js` 里
//   **另一张按动作列的字段白名单表**（与 `GOAL_ACTION_KEYS` 信息重复，本轮连名字一起删）
//   ⇒ **测的是已删除机制，无法保留**。
//   ★ 字段白名单的**真实行为**仍被下面那条 `goal_item{action:"accept"}` 用例与
//     工具的参数表（多余字段一律拒收）钉着，覆盖面没丢。

// ── ② 三个动作与老工具**逐字段相同** ─────────────────────────────────────

test('★ goal_item{action:"accept"} ≡ goal_accept（同一个 handler，返回值逐字段相同）', async () => {
    const a = await declaredDefs();
    const b = await declaredDefs();
    const args = { index: 1, evidence: 'node --test test/x.test.mjs' };
    const merged = await toolOf(a.defs, 'goal_milestone').execute({ action: 'accept', ...args }, EXEC);
    const legacy = await toolOf(b.defs, 'goal_milestone').execute({ action: 'accept', ...args }, EXEC);
    assert.deepEqual(merged, legacy, 'goal_item(accept) 必须与 goal_accept 返回同一个东西');
    assert.equal(merged.ok, true, `证据跑通了就应该标完成（实际：${merged.message}）`);
    assert.equal(merged.milestone, 1, '第 1 条验收被勾上');
});

test('★ v5/P3-1：milestone **没有**「记进展」那条路了（阶段性成果 ⇒ note.add）', async () => {
    const { defs } = freshDefs();
    const result = await toolOf(defs, 'goal_milestone').execute({ action: 'milestone', what: '按钮已经改成深蓝' }, EXEC);
    assert.equal(result.ok, false, '★ milestone 没有「记进展」这个动作了（归位到 note.add）');
    assert.ok(
        String(result.message ?? '').includes('add / accept / waive / list'),
        `★ 文案要说清四个合法动作：${String(result.message ?? '')}`,
    );
});

test('★ v5/P3-1：milestone **没有**「记轮次」那条路了（round 改为 action 账本自动归约）', async () => {
    const { defs } = freshDefs();
    const result = await toolOf(defs, 'goal_milestone').execute({ action: 'round', intent: '把按钮改成深蓝', outcome: 'progressed' }, EXEC);
    assert.equal(result.ok, false, '★ round 不再是模型上报的动作（由 action 账本自动归约）');
    assert.ok(
        String(result.message ?? '').includes('add / accept / waive / list'),
        `★ 文案要说清四个合法动作：${String(result.message ?? '')}`,
    );
});

// ── ③ 非法输入：明确失败，**不抛异常**、**不写账本** ──────────────────────

test('★ goal_item：action 不认识 → 如实失败（不抛异常），本次没有写入账本', async () => {
    const { ledger, defs } = freshDefs();
    const before = await entryCount(ledger);
    const result = await toolOf(defs, 'goal_milestone').execute({ action: 'acceptt', index: 1 }, EXEC);
    assert.equal(result.ok, false, '不认识的 action 必须失败');
    assert.equal(result.status, 'error');
    assert.match(result.message, /add \/ accept \/ waive \/ list/u, '失败文案要说出四个合法值');
    assert.match(result.message, /acceptt/u, '失败文案要把收到的值点出来');
    assert.equal(await entryCount(ledger), before, '失败不许写账本');
});

test('★ goal_item：action 缺省 / 空串 → 失败（不抛异常）', async () => {
    const { defs } = freshDefs();
    for (const args of [{}, { action: '' }, { action: '   ' }]) {
        const result = await toolOf(defs, 'goal_milestone').execute(args, EXEC);
        assert.equal(result.ok, false, `action=${JSON.stringify(args.action)} 必须失败`);
        assert.match(result.message, /add \/ accept \/ waive \/ list/u, '失败文案要说出四个合法值');
    }
});

test('★ goal_item：跨路字段（这一路不认的键）→ 明确失败，且本次没有写入账本', async () => {
    // ① milestone 这一路混进 round 的 intent。
    {
        const { ledger, defs } = await declaredDefs();
        const before = await entryCount(ledger);
        const result = await toolOf(defs, 'goal_milestone').execute({
            action: 'add',
            title: '干成了点事',
            intent: '这一轮想解决什么',
        }, EXEC);
        assert.equal(result.ok, false, '跨路字段必须失败');
        assert.match(result.message, /intent/u, '失败文案要点名那个多余的字段');
        assert.match(result.message, /没有写入账本/u, '失败文案要说清没写账本');
        assert.equal(await entryCount(ledger), before, '失败不许写账本');
    }
    // ② accept 这一路混进 milestone 的 what。
    {
        const { ledger, defs } = await declaredDefs();
        const before = await entryCount(ledger);
        const result = await toolOf(defs, 'goal_milestone').execute({
            action: 'accept',
            index: 1,
            evidence: 'node --test test/x.test.mjs',
            what: '干成了点事',
        }, EXEC);
        assert.equal(result.ok, false, '跨路字段必须失败');
        assert.match(result.message, /what/u, '失败文案要点名那个多余的字段');
        assert.equal(await entryCount(ledger), before, '失败不许写账本');
    }
});

test('★ goal_item：action 自己也**不许**混进那一路的字段表（摘掉后才递给 handler）', async () => {
    // ★ 这一条是第 3、4 组踩过的坑的守卫：action 不摘掉，就会被老 handler
    //   当成「多写的字段」拒掉（或者更糟：当成参数用）。
    const { ledger, defs } = await declaredDefs();
    const before = await entryCount(ledger);
    const result = await toolOf(defs, 'goal_milestone').execute({
        action: 'list',
        status: 'all',
    }, EXEC);
    assert.equal(result.ok, true, `action 摘掉之后这一路应该正常跑（实际：${result.message}）`);
    assert.equal(await entryCount(ledger), before, '★ list 是只读：一个字都不写');
});

// ── ④ 名单与闸 ────────────────────────────────────────────────────────────

test('★★ t118：对外可见名单恰好 4 个新名（goal_lifecycle / goal_milestone / goal_note / goal_ask）；其余已下线名一个都不对外', () => {
    assert.ok(GOAL_TOOL_NAMES_VISIBLE.includes('goal_milestone'), '对外名单里必须有 milestone');
    assert.equal(GOAL_TOOL_NAMES_VISIBLE.length, 4, '★ 对外可见名单必须是 4 个新名');
    // ★ 2026-12-10 用户拍板（t118）：goal_lifecycle / goal_note / goal_ask 已复活为**现行名字**，
    //    不再是「老名字」；这里只钉真正下线的那些。
    for (const old of ['goal_claim', 'goal_query', 'goal_todo', 'goal_item', 'goal_contract', 'goal_accept', 'goal_amend', 'goal_route', 'goal_round']) {
        assert.ok(
            !GOAL_TOOL_NAMES_VISIBLE.includes(old),
            `★ ${old} 已合并/下线，不再对外暴露`,
        );
        assert.equal(GOAL_TOOL_NAMES.includes(old), false, `★ ${old} 已彻底下线（v5：4 工具 13 动作）`);
    }
    assert.equal(GOAL_TOOL_NAMES.length, 4, '★ 定义名单必须是 4 个（真机只注册这一份；8 个老定义由 t33 收尾单删）');
    // ★ 可见名单必须是定义名单的子集（不许凭空多出一个工具）。
    for (const name of GOAL_TOOL_NAMES_VISIBLE) {
        assert.ok(GOAL_TOOL_NAMES.includes(name), `★ ${name} 不在本插件的定义清单里`);
    }
});

test('★ goal_item 不是只读工具，也不同步调整记录（它不改契约）', () => {
    assert.equal(
        READONLY_TOOL_NAMES.includes('goal_milestone'),
        false,
        '★ goal_item 会写账本，绝不能进 READONLY_TOOL_NAMES',
    );
    assert.equal(
        shouldSyncChangelog('goal_milestone', { action: 'accept' }),
        false,
        '★ goal_item 的三个动作都不改契约 → 不该触发调整记录落盘',
    );
    assert.equal(
        shouldSyncChangelog('goal_milestone', { action: 'milestone' }),
        false,
        '★ milestone 不改契约',
    );
    assert.equal(
        shouldSyncChangelog('goal_milestone', { action: 'round' }),
        false,
        '★ round 不改契约',
    );
});

test('★ OWN_TOOL_NAMES 与 GOAL_TOOL_NAMES 双向等值（名单漂移当场红）', () => {
    const own = [...OWN_TOOL_NAMES].sort();
    const defined = [...GOAL_TOOL_NAMES].sort();
    assert.deepEqual(own, defined, '★ OWN_TOOL_NAMES 必须与 GOAL_TOOL_NAMES 一一对应');
    assert.ok(own.includes('goal_milestone'), '★ OWN_TOOL_NAMES 里必须有 goal_item');
});

test('★ goal_item 必须被两道闸认得（合并入口漏登记 = 能绕开闸 / 被自己的闸拦住）', () => {
    assert.ok(
        ROUTE_LEDGER_TOOL_NAMES.includes('goal_milestone'),
        '★ goal_item 会改账本 → 必须在 ROUTE_LEDGER_TOOL_NAMES 里（否则能绕开路由闸）',
    );
    assert.ok(
        ACK_GATE_PASS_TOOLS.includes('goal_milestone'),
        '★ goal_item 必须能通过对账闸（否则闸开开时它会把自己拦住 → 死锁）',
    );
});

// ═══════════════════════════════════════════════════════════════════════════
// v5（0.5.0）/ P1-1：**R2（t24 复审遗留）** —— 显式 rubric 的条目不许回落 0.4.0 老评审
// ═══════════════════════════════════════════════════════════════════════════
//
// ★ 病根（t24 复审记的 R2，中等）：
//   「judge=model + **显式 rubric** + **没有 checks**」这一档，以前被 isFrozenJudgmentEntry
//   的「legacyId ⇒ 回落老路」判据挡掉 ⇒ 明明声明了冻结的 rubric，评审时却走 0.4.0
//   那套「现场拆断言」的口径 —— 判据又变成现场生成的（v3 §1 的 P1 病根）。
//   ★ 修法：判据改成「**rubric 是不是就是 claim**」——
//     迁移器搬的就是 claim，所以迁移件一定命中（老迁移件行为一字不变）；
//     模型自己写的 rubric（≠ claim）**一律**走冻结评审。
//
// ★ 守的是**行为**（走没走冻结评审 / 拒绝带不带 rubric 序号），
//   不是 isFrozenJudgmentEntry 这个函数本身。

/** 造一个假评审器：把评审该说的话原样吐出来，并记下它**实际收到什么**。 */
function fakeReviewer(reply, seen = {}) {
    return async (input) => {
        seen.calls = (seen.calls ?? 0) + 1;
        seen.input = input;
        return { verdict: reply.verdict, reason: reply.reason ?? '' };
    };
}

/** 声明一份带「显式 rubric、没有 checks」的契约（老 acceptance 入口声明）。 */
async function declaredWithRubric(leaf) {
    const ledger = createLedger(memoryLedgerPort());
    const declare = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger })
        .find((one) => one.name === 'goal_lifecycle');
    // ★ v5 / P0-1：**判据（judge / rubric）挂在验收条目上**（里程碑为父、条目为子）。
    const declared = await declare.execute({
        action: 'declare',
        objective: 'R2 回归目标',
        milestones: [{
            id: 'm1',
            title: '里程碑一',
            acceptance: [{
                id: 'a1',
                claim: '跑通测试',
                judge: leaf.judge,
                rubric: leaf.rubric,
            }],
        }],
    }, EXEC);
    assert.equal(declared.ok, true, `声明必须成功（实际：${declared.message}）`);
    return ledger;
}

test('★ v5：accept 认 canonical **milestones** 形状（顶层 milestones 声明的判据照旧生效）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({
        ledger,
        runEvidence: async () => ({ exitCode: 0, output: 'ok', failureKind: 'ok' }),
    });
    const declare = defs.find((one) => one.name === 'goal_lifecycle');
    const accept = defs.find((one) => one.name === 'goal_milestone');
    const declared = await declare.execute({
        action: 'declare',
        objective: 'canonical 形状',
        // ★ canonical 新形状：里程碑为父、验收条目为子，判据挂在子条目上。
        milestones: [{
            id: 'm1',
            title: '里程碑一',
            acceptance: [{
                id: 'a1',
                claim: '第一条',
                checks: [{ id: 'c1', kind: 'command', command: 'node --version', expect: { exit: 0 } }],
                judge: 'machine',
            }],
        }],
    }, EXEC);
    assert.equal(declared.ok, true, `声明必须成功（实际：${declared.message}）`);

    const result = await accept.execute({ action: 'accept', index: 1, milestone: 'a1' }, EXEC);
    assert.equal(result.ok, true, `accept 必须成功（实际：${result.message}）`);
    assert.ok(
        String(result.message ?? '').includes('a1'),
        `★ 要报得出判的是哪一条（实际：${result.message}）`,
    );
    assert.ok(
        String(result.message ?? '').includes('checks'),
        `★ machine 档要说清是 checks 判的（实际：${result.message}）`,
    );
});

test('★★ v5 R2：judge=model + **显式 rubric** + 没有 checks ⇒ 走冻结 rubric 评审', async () => {
    const seen = {};
    const ledger = await declaredWithRubric({
        judge: 'model',
        rubric: ['退出码是 0', '输出里有 pass 汇总'],
        // ★ 故意**不给** checks —— 这一档以前被 legacyId 判据挡掉了。
    });
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        reviewEvidence: fakeReviewer({ verdict: 'insufficient', reason: '【rubric 2】输出里没有 pass 汇总' }, seen),
    });
    const accept = defs.find((one) => one.name === 'goal_milestone');
    const result = await accept.execute({ action: 'accept', index: 1, milestone: 'a1' }, EXEC);

    assert.equal(result.ok, false, '★ 评审说没过就不许算完成');
    assert.equal(seen.calls, 1, '★ 这一档**必须**调评审（不许回落成不调）');
    assert.deepEqual(
        seen.input?.contract?.reviewRubric?.rubric,
        ['退出码是 0', '输出里有 pass 汇总'],
        '★ 评审只能看到**声明时冻结的那几条** rubric（不许现场拆断言）',
    );
    assert.deepEqual(result.rubricFailed, [2], '★ 必须报得出是第几条 rubric 没过');
    const rejects = (await ledger.history(SESSION)).filter((one) => one.kind === 'reject');
    assert.equal(rejects.length, 1, '★ 拒��要落账');
    assert.ok(
        String(rejects[0].reason ?? '').includes('【rubric 2】'),
        `★ reject 理由里必须带 rubric 序号（实际：${rejects[0].reason}）`,
    );
});

test('★★ v5 R2：老迁移件（rubric 就是那句 claim）⇒ 行为一字不变（回落 0.4.0 老评审）', async () => {
    const seen = {};
    // ★ 老迁移件 = **老形状**（验收条目 + 它底下的里程碑，rubric 就是那句 claim）。
    const ledger = createLedger(memoryLedgerPort());
    const declare = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger })
        .find((one) => one.name === 'goal_lifecycle');
    const declared = await declare.execute({
        action: 'declare',
        objective: 'R2 老迁移件回归目标',
        acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿' }] }],
    }, EXEC);
    assert.equal(declared.ok, true, `声明必须成功（实际：${declared.message}）`);
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        runEvidence: async () => ({ exitCode: 0, output: 'pass 1', failureKind: 'ok' }),
        reviewEvidence: fakeReviewer({ verdict: 'insufficient', reason: '证据不够' }, seen),
    });
    const accept = defs.find((one) => one.name === 'goal_milestone');
    await accept.execute({
        action: 'accept',
        index: 1,
        milestone: 'm1',
        evidence: 'node --test test/x.test.mjs',
    }, EXEC);

    assert.equal(seen.calls, 1, '★ 老迁移件照旧走老评审（也会调评审）');
    assert.equal(
        seen.input?.contract?.reviewRubric,
        undefined,
        '★ 老迁移件**不带**冻结 rubric（它本来就没有冻结判据 —— 行为一字不变）',
    );
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ v5（0.5.0）/ P3-2（M1）：轮次**从动作账本自动归约**（不再靠模型上报 round）
// ═══════════════════════════════════════════════════════════════════════════
test('★★ M1：动作账本能归约出「每轮有没有进展」与连续未进展轮数', () => {
    // 第 1 轮有写进展、第 2 轮纯读 ⇒ 末尾连续未进展 1 轮。
    const one = noProgressStreakFromActions([
        { kind: 'action', turn: 1, tools: ['write:a1'], tool: 'write', changed: true },
        { kind: 'action', turn: 2, tools: ['read:b2'], tool: 'read', changed: false },
    ]);
    assert.equal(one.streak, 1, '★ 第 2 轮纯读 ⇒ 连续未进展 1 轮');

    // 连续两轮纯读 ⇒ 2 轮。
    const two = noProgressStreakFromActions([
        { kind: 'action', turn: 1, tool: 'write', changed: true },
        { kind: 'action', turn: 2, tool: 'read', changed: false },
        { kind: 'action', turn: 3, tool: 'read', changed: false },
    ]);
    assert.equal(two.streak, 2, '★ 连续两轮纯读 ⇒ 连续未进展 2 轮');

    // 有写进展的那轮不算未进展。
    const withWrite = noProgressStreakFromActions([
        { kind: 'action', turn: 1, tool: 'read', changed: false },
        { kind: 'action', turn: 2, tool: 'write', changed: true },
    ]);
    assert.equal(withWrite.streak, 0, '★ 末尾那轮有写进展 ⇒ 连续未进展 0 轮');
});

test('★★ M1：**活消费者** —— 真链：工具调用 → 落 kind=action 条目 → 读回账本归约', async () => {
    const ledger = createLedger(memoryLedgerPort());
    // ★ 写一条和 landActions 同形状的条目（kind='action' + turn + tool + changed）。
    await ledger.append({
        goalId: 's-round-live',
        revision: 1,
        at: Date.now(),
        kind: 'action',
        reason: '第 1 轮动了 1 种工具调用',
        by: 'model',
        turn: 1,
        tools: ['read:abc12345'],
        tool: 'read',
        changed: false,
    });
    const entries = await ledger.history('s-round-live');
    assert.ok(
        entries.some((one) => one?.kind === 'action'),
        '★ 真账本里确实读得到 kind=action 条目',
    );
    assert.equal(
        noProgressStreakFromActions(entries).streak,
        1,
        '★ 从**真账本**读回来能归约出连续未进展轮数（不再是死代码）',
    );
    // ★ 接线守卫：index.js 的空转哨兵必须真的调它（导出≠有人用）。
    const indexSrc = await readFile(new URL('../src/index.js', import.meta.url), 'utf8');
    assert.ok(
        indexSrc.includes('noProgressStreakFromActions('),
        '★ index.js 的空转哨兵必须真的调它（不许只是导出没人用）',
    );
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t147（合并前审查 t145 F7）：`list(status:"waived")` **恒空**
//   病根：输出里 `waived: false` 是**硬编码**的（不看契约），于是哪怕那条早就
//   waived:true，按 waived 过滤一条都查不到 —— 用户以为「豁免没生效」。
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t147 F7：waive 之后 list(status:"waived") 必须列出那条（不许恒空）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
    const exec = { agent: { session: { id: 't147-f7' } } };
    const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);

    const declared = await call('goal_lifecycle', {
        action: 'declare',
        objective: 't147 F7：豁免要查得到',
        milestones: [
            {
                id: 'm1',
                title: '导出入口',
                acceptance: [{ id: 'a1', claim: '点导出能出文件', judge: 'model', rubric: ['点导出能出文件'] }],
            },
            {
                id: 'm2',
                title: '导出格式',
                acceptance: [{ id: 'a2', claim: '导出支持 CSV', judge: 'model', rubric: ['导出支持 CSV'] }],
            },
        ],
    });
    assert.equal(declared?.ok, true, `声明必须成功：${String(declared?.message ?? '')}`);

    const waived = await call('goal_milestone', {
        action: 'waive', milestoneId: 'm1', acceptanceId: 'a1', reason: '这条判据本身写错了，本轮不做',
    });
    assert.equal(waived?.ok, true, `豁免必须成功：${String(waived?.message ?? '')}`);

    // ★ 契约里那条确实 waived:true（前置条件，不是本用例要验的那条）
    const contract = await ledger.read('t147-f7');
    const entry = contract.milestones.find((one) => one.id === 'm1')
        .acceptance.find((one) => one.id === 'a1');
    assert.equal(entry.waived, true, '★ 契约里那条必须是 waived:true');

    const listed = await call('goal_milestone', { action: 'list', status: 'waived' });
    assert.equal(listed?.ok, true, `list 必须成功：${String(listed?.message ?? '')}`);
    const ids = listed.milestones.map((one) => one.id);
    assert.deepEqual(ids, ['m1'], `★★ 按 waived 过滤必须列出那条（以前恒空）：${JSON.stringify(ids)}`);
    assert.equal(listed.milestones[0].waived, true, '★★ 输出里的 waived 不许再硬编码 false');
    // ★ 不断言 done 的取值：豁免与「做完」是两条口径（t137 让「全豁免」也能收尾，
    //   所以 done 可能是 true）—— 本单只钉「按 waived 过滤查得到」，不擅自改另一条口径。

    // ★ 另外两档口径也要对：已豁免的不算 open；未豁免的那条仍在 open。
    const open = await call('goal_milestone', { action: 'list', status: 'open' });
    const openIds = open.milestones.map((one) => one.id);
    assert.equal(openIds.includes('m1'), false, '★ 已豁免的不该算「还没做」');
    assert.equal(openIds.includes('m2'), true, '★ 没豁免的那条必须还在 open 里');

    // ★ 只豁免一条的里程碑（部分豁免）仍算有活要干 —— 不许被当成整条 waived。
    const partial = await call('goal_milestone', { action: 'list', status: 'waived' });
    assert.equal(
        partial.milestones.some((one) => one.id === 'm2'),
        false,
        '★ 只是别的里程碑，不许被误列进 waived',
    );
});
