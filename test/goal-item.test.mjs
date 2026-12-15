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

test('goal_item：工具存在；action 必填且只有三个合法值；严格模式；输出契约必须声明 goalId', () => {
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
    // ★★★ t191（R4）：**输出契约要声明 goalId** —— 返回值每次都带它 ⇒ 产出键 ↔ schema 必须对齐
    //   （口径翻转 = 变严，不是放松）。**输入**参数里仍然不许出现 goalId。
    assert.ok(
        'goalId' in (tool.output?.schema?.properties ?? {}),
        '★★ 输出契约里必须声明 goalId（t191 R4：返回值每次都带它）',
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
    // ★ description 有 1000 码点上限（test/tool-descriptions.test.mjs；2026-12-15 t17：英文确认稿 ⇒ 700→1000 语言换算）。
    assert.ok(
        Array.from(tool.description ?? '').length <= 1000,
        `goal_item 的 description 有 ${Array.from(tool.description ?? '').length} 码点，超过 1000`,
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

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t153（第八轮真机复验 t152 判 FAIL）：`list(status:"waived")` **只回汇总、无明细**
//   真机现象：豁免 m2/a2 成功、契约里 `a2.waived=true`，但 list 只回一句
//   「里程碑 1 条（验收条目 2/2）」——**没有 id / claim / waived 字段、没有明细数组**，
//   模型原话「不是 JSON」，用户看不到自己豁免了哪一条。
//   病根：① `waived` 过滤器只认「整条里程碑**全部**条目被豁免」⇒ 部分豁免的里程碑整条消失；
//        ② 输出只有里程碑级对象，没有**扁平的条目级**豁免清单；
//        ③ 渲染只吐 `message`（结构化字段根本没交到模型手里）。
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t153：waive 之后 list(status:"waived") 必须**逐条**列出被豁免的条目（字段齐全，不是只有汇总）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
    const exec = { agent: { session: { id: 't153-waived-list' } } };
    const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);

    const declared = await call('goal_lifecycle', {
        action: 'declare',
        objective: 't153：豁免明细要看得见',
        milestones: [
            {
                id: 'm1',
                title: '导出入口',
                acceptance: [{ id: 'a1', claim: '点导出能出文件', judge: 'model', rubric: ['点导出能出文件'] }],
            },
            {
                id: 'm2',
                title: '导出格式',
                acceptance: [
                    { id: 'a1', claim: '导出支持 CSV', judge: 'model', rubric: ['导出支持 CSV'] },
                    { id: 'a2', claim: '导出支持 XLSX', judge: 'model', rubric: ['导出支持 XLSX'] },
                ],
            },
        ],
    });
    assert.equal(declared?.ok, true, `声明必须成功：${String(declared?.message ?? '')}`);

    // ★ 只豁免 m2 下的 a2（**部分豁免** —— 真机就是这种形状）
    const waived = await call('goal_milestone', {
        action: 'waive', milestoneId: 'm2', acceptanceId: 'a2', reason: 'XLSX 这条判据本身写错了，本轮不做',
    });
    assert.equal(waived?.ok, true, `豁免必须成功：${String(waived?.message ?? '')}`);
    const contract = await ledger.read('t153-waived-list');
    assert.equal(
        contract.milestones.find((one) => one.id === 'm2').acceptance.find((one) => one.id === 'a2').waived,
        true,
        '★ 前置条件：契约里那条必须 waived:true',
    );

    const listed = await call('goal_milestone', { action: 'list', status: 'waived' });
    assert.equal(listed?.ok, true, `list 必须成功：${String(listed?.message ?? '')}`);

    // ① **结构化明细数组**（真机判据：模型「拿不到明细」就是这里缺）
    assert.ok(Array.isArray(listed.waived), '★★ 必须带扁平豁免明细数组 waived[]（不是只有一句汇总）');
    assert.equal(listed.waived.length, 1, '★★ 恰好 1 条被豁免的**条目**');
    const entry = listed.waived[0];
    // ② 字段齐全（四个字段逐个断言 —— 不是「文案里出现过」）
    assert.equal(entry.milestoneId, 'm2', '★ 明细必须带 milestoneId');
    assert.equal(entry.acceptanceId, 'a2', '★ 明细必须带 acceptanceId');
    assert.equal(entry.claim, '导出支持 XLSX', '★ 明细必须带 claim（用户看得到豁免的是哪一条）');
    assert.equal(entry.waived, true, '★ 明细必须带 waived:true');
    // ③ 部分豁免的里程碑**本身**也要列出来（以前整条消失）
    assert.deepEqual(listed.milestones.map((one) => one.id), ['m2'], '★★ 部分豁免的里程碑也要列出来（以前整条消失）');
    assert.equal(listed.milestones[0].waivedCount, 1, '★ 里程碑级要带 waivedCount');

    // ④ 未豁免的条目 / 里程碑一个都不许混进来
    assert.equal(listed.waived.some((one) => one.acceptanceId === 'a1' && one.milestoneId === 'm2'), false, '★ 未豁免的条目不许出现');
    assert.deepEqual(listed.milestones.map((one) => one.id).includes('m1'), false, '★ 与豁免无关的里程碑不许出现');

    // ⑤ **渲染**里也要有（宿主只把 render 产物交给模型 —— 光有字段模型看不见）
    const rendered = defs.find((one) => one.name === 'goal_milestone').output.render({ action: 'list', status: 'waived' }, listed);
    const text = rendered.map((one) => one.text).join('\n');
    assert.match(text, /m2\/a2/u, '★★ 渲染里必须出现豁免条目（m2/a2）');
    assert.match(text, /导出支持 XLSX/u, '★★ 渲染里必须写清豁免的是哪一条（claim）');
    assert.match(text, /已豁免/u, '★ 渲染必须标明「已豁免」');
    assert.match(text, /结构化（JSON）/u, '★★ F3：渲染里必须给结构化字段（模型拿到的不能只有散文）');
    assert.match(text, /"acceptanceId":"a2"/u, '★★ 结构化段里必须有 acceptanceId');
    assert.match(text, /"waived":true/u, '★★ 结构化段里必须有 waived:true');
});

test('★★★ t153：汇总计数与明细一致 —— 不许把「豁免来的」混成「做完的」', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
    const exec = { agent: { session: { id: 't153-counts' } } };
    const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);

    await call('goal_lifecycle', {
        action: 'declare',
        objective: 't153：计数不许误导',
        milestones: [
            {
                id: 'm1',
                title: '甲',
                acceptance: [
                    { id: 'a1', claim: '甲一', judge: 'model', rubric: ['甲一'] },
                    { id: 'a2', claim: '甲二', judge: 'model', rubric: ['甲二'] },
                ],
            },
        ],
    });
    await call('goal_milestone', {
        action: 'waive', milestoneId: 'm1', acceptanceId: 'a2', reason: '这条判据本身写错了，本轮不做',
    });

    const all = await call('goal_milestone', { action: 'list', status: 'all' });
    const progress = all.progress ?? {};
    // ★ 计数三条必须互相对得上
    assert.equal(progress.total, 2, '★ 计数单元 = 2 条验收条目');
    assert.equal(progress.waived, 1, '★ 已豁免 1 条（与明细数组长度一致）');
    assert.equal(all.waived.length, progress.waived, '★★ 汇总里的豁免数必须等于明细条数');
    assert.equal(progress.doneReal, 0, '★ 真做完 0 条（那条是豁免来的，不许算成做完）');
    assert.equal(
        progress.doneReal + progress.waived,
        progress.done,
        '★★ 真做完 + 已豁免 = 老口径 done（两个新数加起来必须对得上老数）',
    );

    // ★ 汇总文案：不许出现「2/2」而不提其中一条是豁免来的
    const message = String(all.message ?? '');
    assert.match(message, /已豁免/u, '★★ 汇总行必须写出「已豁免」（不许只说 2/2）');
    assert.match(message, /真做完 0\/2/u, '★★ 汇总行要写「真做完」的真实条数');
    assert.equal(/\d+\/2/u.test(message.replace(/真做完 \d+\/2/gu, '')), false, '★ 除了「真做完 x/2」之外不许再出现 x/2 这种混算');
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t155（第二轮审查 t151）：
//   ① 零验收条目的里程碑 waive 回成功但契约没变（假成功）
//   ② 重复 waive（本来就已豁免）不许被说成「契约没能更新」
//   ③ goal_ask 作废失败时 render 仍说「问题没挂上」
//   ④ 旧 acceptance 写法的兼容条件要写在**模型看得见**的地方
// ═══════════════════════════════════════════════════════════════════════════

/** t155：起一套真工具（豁免要宿主批准 ⇒ 一律给「已批准」）。 */
function t155Tools(ledger) {
    return buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
}

test('★★★ t155 ①：零验收条目的里程碑 waive ⇒ 当场拒（契约没变就许回成功，那是假成功）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = t155Tools(ledger);
    const exec = { agent: { session: { id: 't155-zero' } } };
    const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);

    // ★ 旧写法（一句话一条）迁成「里程碑 + 零验收条目」—— z 那种里程碑没有可豁免的承诺。
    const declared = await call('goal_lifecycle', {
        action: 'declare', objective: 't155：零验收条目', acceptance: ['跑通测试'],
    });
    assert.equal(declared?.ok, true, `声明必须成功：${String(declared?.message ?? '')}`);
    const listed = await call('goal_milestone', { action: 'list' });
    const milestoneId = String(listed.milestones[0]?.id ?? '');
    assert.ok(milestoneId !== '', '★ 要有里程碑才谈得上豁免（前置）');
    assert.equal(listed.milestones[0].acceptance.length, 0, '★ 前置：这个里程碑底下确实一条验收条目都没有');
    const revisionBefore = await ledger.currentRevision('t155-zero');

    const waived = await call('goal_milestone', {
        action: 'waive', milestoneId, reason: '这条判据本身写错了，本轮不做',
    });

    assert.equal(waived?.ok, false, '★★ 没有可豁免的承诺 ⇒ 不许回成功（那是假成功）');
    assert.match(String(waived?.message ?? ''), /一条验收条目都没有/u, '★ 文案要说清「为什么没有可豁免的」');
    assert.equal(await ledger.currentRevision('t155-zero'), revisionBefore, '★★ 被拒 ⇒ 账本一个字都不许写');
    const after = await call('goal_milestone', { action: 'list', status: 'waived' });
    assert.deepEqual(after.milestones, [], '★★ 契约没变 ⇒ 它也不许出现在 waived 列表里');
});

test('★★★ t155 ②：重复 waive（本来就已豁免）⇒ 照旧成功，但不许说「契约没能更新」', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = t155Tools(ledger);
    const exec = { agent: { session: { id: 't155-again' } } };
    const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);
    await call('goal_lifecycle', {
        action: 'declare',
        objective: 't155：重复豁免',
        milestones: [{
            id: 'm1',
            title: '导出入口',
            acceptance: [{ id: 'a1', claim: '点导出能出文件', judge: 'model', rubric: ['点导出能出文件'] }],
        }],
    });
    const first = await call('goal_milestone', {
        action: 'waive', milestoneId: 'm1', acceptanceId: 'a1', reason: '这条判据本身写错了，本轮不做',
    });
    assert.equal(first?.ok, true, `第一次豁免必须成功：${String(first?.message ?? '')}`);
    const second = await call('goal_milestone', {
        action: 'waive', milestoneId: 'm1', acceptanceId: 'a1', reason: '这条判据本身写错了，本轮不做',
    });
    assert.equal(second?.ok, true, '★ 幂等：重复豁免照旧成功');
    assert.match(String(second?.message ?? ''), /之前就已经是「已豁免」/u, '★ 要说清「之前就豁免过了」');
    assert.doesNotMatch(
        String(second?.message ?? ''),
        /契约没能更新/u,
        '★★ 幂等不是失败 —— 不许再报「契约没能更新」（那是假消息）',
    );
});

test('★★★ t155 ③：goal_ask 作废失败的 render 要说「作废没落账」，不许再说「问题没挂上」', () => {
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger: createLedger(memoryLedgerPort()),
    });
    const ask = defs.find((one) => one.name === 'goal_ask');
    assert.equal(typeof ask?.output?.render, 'function', '★ goal_ask 必须有 render（宿主只把 render 产物给模型）');

    const voidFailed = ask.output.render({ action: 'void' }, {
        status: 'rejected',
        callIds: ['call-a'],
        error: '作废**没有落账**（没写结算记录就不算作废）：call-a（写入器返回 false）。',
    });
    const voidText = voidFailed.map((one) => String(one?.text ?? '')).join('\n');
    assert.match(voidText, /作废\*\*没有落账\*\*/u, `★★ 作废失败要如实说没落账（实际：${voidText}）`);
    assert.match(voidText, /call-a/u, '★ 要点名是哪一条没落账');
    assert.doesNotMatch(voidText, /问题没挂上/u, '★★ 不许把「作废失败」说成「问题没挂上」');

    const askFailed = ask.output.render({ action: 'ask' }, { status: 'rejected', error: '第 1 条问题缺 id' });
    assert.match(
        askFailed.map((one) => String(one?.text ?? '')).join('\n'),
        /问题没挂上/u,
        '★ 挂问题失败那条路照旧说「问题没挂上」（两种 rejected 不许混成一句）',
    );
});

test('★★★ t155 ④：旧 acceptance 写法的兼容条件写在模型看得见的参数说明里', () => {
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger: createLedger(memoryLedgerPort()),
    });
    const goal = defs.find((one) => one.name === 'goal_lifecycle');
    const acceptanceText = String(goal?.parameters?.properties?.acceptance?.description ?? '');
    assert.match(acceptanceText, /只对.*兼容/u, `★★ 要写清旧写法「只在读/迁移时兼容」（实际：${acceptanceText.slice(0, 200)}）`);
    assert.match(acceptanceText, /当场拒/u, '★★ 要写清旧键上放新形状会被当场拒');
    assert.doesNotMatch(acceptanceText, /两种写法都行/u, '★★ 不许再说「两种写法都行」（模型会照抄错的那条）');
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t158（第三轮审查 K2 / K6）：list 的「无豁免回归」+「三个过滤范围互斥」
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t158 K2：没有豁免时 list 的渲染**逐字**等于老文本（不许恒加明细 / JSON）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
    const exec = { agent: { session: { id: 't158-k2' } } };
    const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);

    await call('goal_lifecycle', {
        action: 'declare',
        objective: 't158 K2：无豁免要逐字回归',
        milestones: [
            {
                id: 'm1',
                title: '甲',
                acceptance: [
                    { id: 'a1', claim: '甲一', judge: 'model', rubric: ['甲一'] },
                    { id: 'a2', claim: '甲二', judge: 'model', rubric: ['甲二'] },
                ],
            },
        ],
    });
    const listed = await call('goal_milestone', { action: 'list', status: 'all' });
    const rendered = defs.find((one) => one.name === 'goal_milestone')
        .output.render({ action: 'list', status: 'all' }, listed)
        .map((one) => one.text).join('\n');
    // ★★★ t164（第四轮审查 N2）：**冻结字面量**（以前这里是 `assert.equal(rendered, message)` ——
    //   拿渲染结果跟它自己的输入 message 比，**自指**：渲染写坏了（比如把 message 原样吐出）
    //   照样绿）。现在把当前**正确输出**逐字写死；以后谁改了 message 文案或渲染，这里必须同步
    //   显式改字面量（而不是跟着实现一起漂）。
    // ★★★ t183（R1 + R5，2026-12-11 **有意变更**）：这段冻结文本**多了两块** ——
    //   ① R1：分母与 status 的「验收条目 N 条」统一 ⇒ 后面多一句口径说明；
    //   ② R5：**下一步在每一档都可见**（与 status 已定的口径对齐）⇒ 后面多一行「下一步：…」。
    //   ★ 断言仍然是**全文逐字相等**（没有改成「只匹配前缀」那种弱断言）。
    assert.equal(
        rendered,
        '里程碑 1 条；真做完 0/2 条验收条目（口径：验收条目各算 1 条；没有验收条目的里程碑整条算 1 条）。\n'
        + '下一步：还有 2 条验收条目没判 —— goal_milestone(action:"accept", milestoneId:"m1", acceptanceId:"a1", evidence:"<一条宿主能自己核对的断言>")；goal_milestone(action:"accept", milestoneId:"m1", acceptanceId:"a2", evidence:"<一条宿主能自己核对的断言>")。',
        '★★ 无豁免时渲染必须逐字等于这段冻结文本（自指断言已按 N2 改掉；t183 有意变更：加口径说明 + 加「下一步」一行）',
    );
    assert.doesNotMatch(rendered, /已豁免明细/u, '★ 无豁免不许出现「已豁免明细」段');
    assert.doesNotMatch(rendered, /结构化（JSON）/u, '★ 无豁免不许追加结构化 JSON');
    assert.doesNotMatch(rendered, /\[豁免\]/u, '★ 无豁免不许出现 `[豁免]` 标记');
    // ★ 但有豁免时仍然要附加（对照：同一张契约豁免一条后再看）。
    await call('goal_milestone', {
        action: 'waive', milestoneId: 'm1', acceptanceId: 'a2', reason: '这条判据本身写错了，本轮不做',
    });
    const afterWaive = await call('goal_milestone', { action: 'list', status: 'all' });
    const renderedAfter = defs.find((one) => one.name === 'goal_milestone')
        .output.render({ action: 'list', status: 'all' }, afterWaive)
        .map((one) => one.text).join('\n');
    assert.match(renderedAfter, /已豁免明细/u, '★ 有豁免时必须有「已豁免明细」（K2 只放开无豁免那一档）');
    assert.match(renderedAfter, /结构化（JSON）/u, '★ 有豁免时必须给结构化 JSON');
});

test('★★★ t158 K6 / t167 N7：list 的 open / done / waived 三档口径（open=还有没做完的、done=真做完的都完成），且文案与过滤范围一致', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: PASS_EVIDENCE });
    const exec = { agent: { session: { id: 't158-k6' } } };
    const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);

    await call('goal_lifecycle', {
        action: 'declare',
        objective: 't158 K6：三档互斥',
        milestones: [
            // m1：真做完（不豁免）⇒ 只该出现在 done
            { id: 'm1', title: '真做完', acceptance: [{ id: 'a1', claim: '甲一', judge: 'model', rubric: ['甲一'] }] },
            // m2：整条全豁免 ⇒ 只该出现在 waived
            { id: 'm2', title: '全豁免', acceptance: [{ id: 'a1', claim: '乙一', judge: 'model', rubric: ['乙一'] }] },
            // m3：部分豁免（a1 没做、a2 豁免）⇒ 也只该出现在 waived（t153 起「有豁免就算 waived」）
            {
                id: 'm3',
                title: '部分豁免',
                acceptance: [
                    { id: 'a1', claim: '丙一', judge: 'model', rubric: ['丙一'] },
                    { id: 'a2', claim: '丙二', judge: 'model', rubric: ['丙二'] },
                ],
            },
            // m4：什么都没做 ⇒ 只该出现在 open
            { id: 'm4', title: '没开始', acceptance: [{ id: 'a1', claim: '丁一', judge: 'model', rubric: ['丁一'] }] },
            // ★★ t167（N7 构造②）：「全部做完 + 一条豁免」⇒ 必须留在 done（也同时在 waived）
            {
                id: 'm5',
                title: '全做完但有一条豁免',
                acceptance: [
                    { id: 'a1', claim: '戊一', judge: 'model', rubric: ['戊一'] },
                    { id: 'a2', claim: '戊二', judge: 'model', rubric: ['戊二'] },
                ],
            },
        ],
    });
    // m1 真判完
    const accepted = await call('goal_milestone', { action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', evidence: 'node --version' });
    assert.equal(accepted?.ok, true, `m1 必须真判完：${String(accepted?.message ?? '')}`);
    // m5 的 a1 真判完、a2 豁免（构造②）
    const acceptedM5 = await call('goal_milestone', { action: 'accept', milestoneId: 'm5', acceptanceId: 'a1', evidence: 'node --version' });
    assert.equal(acceptedM5?.ok, true, `m5/a1 必须真判完：${String(acceptedM5?.message ?? '')}`);
    // m2 / m3 / m5 各豁免
    const w2 = await call('goal_milestone', { action: 'waive', milestoneId: 'm2', acceptanceId: 'a1', reason: '这条判据本身写错了，本轮不做' });
    assert.equal(w2?.ok, true, `m2 豁免必须成功：${String(w2?.message ?? '')}`);
    const w3 = await call('goal_milestone', { action: 'waive', milestoneId: 'm3', acceptanceId: 'a2', reason: '这条判据本身写错了，本轮不做' });
    assert.equal(w3?.ok, true, `m3 豁免必须成功：${String(w3?.message ?? '')}`);
    const w5 = await call('goal_milestone', { action: 'waive', milestoneId: 'm5', acceptanceId: 'a2', reason: '这条判据本身写错了，本轮不做' });
    assert.equal(w5?.ok, true, `m5 豁免必须成功：${String(w5?.message ?? '')}`);

    const open = await call('goal_milestone', { action: 'list', status: 'open' });
    const done = await call('goal_milestone', { action: 'list', status: 'done' });
    const waived = await call('goal_milestone', { action: 'list', status: 'waived' });
    const ids = (one) => one.milestones.map((m) => m.id);

    // ① ★★★ t167（第五轮审查 N7）：三档不再追求「互斥」——互斥正是这轮修的病根。
    //   `open` = **还有没做完的条目**（不论是否含豁免）；`done` = **真做完的条目全部完成**；
    //   `waived` = **有任何一条被豁免**。三者按设计可以重叠。
    assert.deepEqual(
        ids(open), ['m3', 'm4'],
        `★★ open 必须包含「部分豁免但仍有未做完」的 m3（未做的 a1 不许被隐藏）：${JSON.stringify(ids(open))}`,
    );
    assert.deepEqual(
        ids(done), ['m1', 'm5'],
        `★★ done 必须包含「全做完 + 一条豁免」的 m5：${JSON.stringify(ids(done))}`,
    );
    assert.deepEqual(ids(waived), ['m2', 'm3', 'm5'], `waived = 有任何一条被豁免的：${JSON.stringify(ids(waived))}`);
    // ② 重叠是**设计**（并集覆盖全部）；但两条铁律必须成立：
    //    · 「全豁免」的 m2 不许出现在 done（豁免不能顶成「做完」）；
    //    · 「还有没做完」的 m3 不许出现在 done。
    const all = await call('goal_milestone', { action: 'list', status: 'all' });
    assert.equal(new Set([...ids(open), ...ids(done), ...ids(waived)]).size, ids(all).length, '★ 三档并集 = 全部里程碑');
    assert.equal(ids(done).includes('m2'), false, '★★ 全豁免的里程碑不许进 done（豁免 ≠ 做完）');
    assert.equal(ids(done).includes('m3'), false, '★★ 还有没做完的 milestone 不许进 done');

    // ③ 文案 / 计数 / nextStep / percent 都只报**本档**的数：
    //   open：m3(2 条：1 未做 + 1 豁免) + m4(1 条) = 3 条，真做完 0、豁免 1、待判 2
    const openMsg = String(open.message ?? '');
    assert.match(openMsg, /只看还没做完的/u, `★ open 文案要标明范围：${openMsg}`);
    assert.match(openMsg, /真做完 0\/3 条验收条目/u, `★ open 的计数只算这一档：${openMsg}`);
    assert.match(openMsg, /1 条已豁免/u, `★ open 里 m3 的那条豁免也要算进来（本档内）：${openMsg}`);
    assert.match(String(open.nextStep ?? ''), /这一档还有 2 条验收条目没判/u,
        `★★ N6：open 的 nextStep 只算本档（实际：${open.nextStep}）`);
    assert.equal(open.progress.percent, 0, `★ N6：open 的 percent 用真做完算（0/3）`);

    //   done：m1(1 条真做完) + m5(2 条：1 真做完 + 1 豁免) = 3 条，真做完 2、豁免 1、待判 0
    const doneMsg = String(done.message ?? '');
    assert.match(doneMsg, /真做完 2\/3 条验收条目/u, `★ done 的计数只算这一档：${doneMsg}`);
    assert.match(String(done.nextStep ?? ''), /这一档没有待判的条目/u,
        `★★ N6：done 视图 nextStep 不许再说「还有 N 条没判」（以前全局口径会这么说；实际：${done.nextStep}）`);
    assert.equal(done.progress.percent, 67, `★★ N6：done 的 percent 用真做完算（2/3=67）`);

    //   waived：m2(1 豁免) + m3(2) + m5(2) = 5 条，真做完 1（m5.a1）、豁免 3、待判 1（m3.a1）
    const waivedMsg = String(waived.message ?? '');
    assert.match(waivedMsg, /只看有豁免的/u, `★ waived 文案要标明范围：${waivedMsg}`);
    assert.match(waivedMsg, /真做完 1\/5 条验收条目/u, `★ waived 的计数只算这一档：${waivedMsg}`);
    assert.match(waivedMsg, /3 条已豁免/u, `★ waived 里豁免数必须与这一档一致：${waivedMsg}`);
    assert.match(String(waived.nextStep ?? ''), /这一档还有 1 条验收条目没判/u,
        `★★ N6：waived 的 nextStep 只算本档（实际：${waived.nextStep}）`);
    assert.equal(waived.progress.percent, 20, `★★ N6：waived 的 percent 用真做完算（1/5=20）`);
    // ★★★ t164（K6R）：**同一个数不许说两遍**（旧句「其中 K 条验收条目已豁免」必须已删）。
    assert.equal((waivedMsg.match(/3 条已豁免/gu) ?? []).length, 1, `★★ 豁免数只许出现一次：${waivedMsg}`);
    assert.doesNotMatch(waivedMsg, /其中 \d+ 条验收条目已豁免/u, '★★ 旧那句重复计数必须删掉');
    // ④ all 仍是全局：m1(1) + m2(1) + m3(2) + m4(1) + m5(2) = 7 条计数单元，真做完 2、豁免 3
    assert.match(String(all.message ?? ''), /真做完 2\/7 条验收条目/u, `★ all 仍是全局口径：${String(all.message ?? '')}`);
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t164（第四轮审查 K6R）：过滤查询的**明细 / 结构化 JSON / progress** 必须跟着过滤范围走
//   病根：三档过滤已互斥，但 render 用的 `waived`（扁平明细）、`progress` 还是按**全局**算的
//   ⇒ 查 `status:"open"` 时也会把全局豁免明细 / 全局 progress 挂出来（混入信息）。
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t164 K6R：open / done 视图不许挂全局豁免明细，progress 只描述本档', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: PASS_EVIDENCE });
    const exec = { agent: { session: { id: 't164-k6r' } } };
    const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);
    const render = (args, value) => defs.find((one) => one.name === 'goal_milestone')
        .output.render(args, value).map((one) => one.text).join('\n');

    await call('goal_lifecycle', {
        action: 'declare',
        objective: 't164 K6R：明细跟着过滤走',
        milestones: [
            { id: 'm1', title: '真做完', acceptance: [{ id: 'a1', claim: '甲一', judge: 'model', rubric: ['甲一'] }] },
            { id: 'm2', title: '全豁免', acceptance: [{ id: 'a1', claim: '乙一', judge: 'model', rubric: ['乙一'] }] },
            { id: 'm3', title: '没开始', acceptance: [{ id: 'a1', claim: '丙一', judge: 'model', rubric: ['丙一'] }] },
        ],
    });
    assert.equal((await call('goal_milestone', { action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', evidence: 'node --version' }))?.ok, true);
    assert.equal((await call('goal_milestone', {
        action: 'waive', milestoneId: 'm2', acceptanceId: 'a1', reason: '这条判据本身写错了，本轮不做',
    }))?.ok, true);

    const all = await call('goal_milestone', { action: 'list', status: 'all' });
    const open = await call('goal_milestone', { action: 'list', status: 'open' });
    const done = await call('goal_milestone', { action: 'list', status: 'done' });

    // ① 数据层：`all` 有 1 条豁免明细；open / done 的 waived 数组必须**空**（不挂全局明细）。
    assert.equal(all.waived.length, 1, '★ all 视图带全局豁免明细（前置条件）');
    assert.deepEqual(open.waived, [], '★★ open 视图不许挂全局豁免明细（K6R）');
    assert.deepEqual(done.waived, [], '★★ done 视图也不许挂全局豁免明细（K6R）');

    // ② progress：只描述本档；all 仍是全局。
    assert.deepEqual(
        { done: open.progress.done, total: open.progress.total, waived: open.progress.waived },
        { done: 0, total: 1, waived: 0 },
        `★★ open 的 progress 只算本档（实际 ${JSON.stringify(open.progress)}）`,
    );
    assert.deepEqual(
        { done: done.progress.done, total: done.progress.total, waived: done.progress.waived },
        { done: 1, total: 1, waived: 0 },
        `★★ done 的 progress 只算本档（实际 ${JSON.stringify(done.progress)}）`,
    );
    assert.deepEqual(
        { done: all.progress.done, total: all.progress.total, waived: all.progress.waived },
        { done: 2, total: 3, waived: 1 },
        '★ all 的 progress 仍是全局',
    );
    assert.equal(open.progress.scope, '只看还没做完的', '★ progress 里带范围标签');
    assert.equal(all.progress.scope, '全部', '★ all 的标签是「全部」');

    // ③ 渲染层：open 视图带范围标签、**不含**任何豁免明细 / `[豁免]`；done 同理。
    const openText = render({ action: 'list', status: 'open' }, open);
    assert.match(openText, /范围：只看还没做完的（status=open）/u, `★★ open 渲染必须给范围标签：\n${openText}`);
    assert.doesNotMatch(openText, /已豁免明细/u, `★★ open 渲染不许出现「已豁免明细」：\n${openText}`);
    assert.doesNotMatch(openText, /\[豁免\]/u, '★★ open 渲染不许出现 `[豁免]` 标记');
    assert.doesNotMatch(openText, /乙一/u, '★★ open 渲染不许出现别的档的条目（乙一属于 waived 档）');
    const doneText = render({ action: 'list', status: 'done' }, done);
    assert.match(doneText, /范围：只看真做完的（status=done）/u, '★ done 渲染必须给范围标签');
    assert.doesNotMatch(doneText, /已豁免明细/u, '★★ done 渲染不许出现「已豁免明细」');

    // ④ 结构化 JSON：范围 + progress 都是本档的；open 的 JSON 里 waived 必须是空数组。
    const openJsonLine = openText.split('\n').find((line) => line.startsWith('结构化（JSON）：'));
    assert.ok(openJsonLine, '★ open 视图仍要给结构化 JSON（模型要能按字段核）');
    const openPayload = JSON.parse(openJsonLine.replace('结构化（JSON）：', ''));
    assert.deepEqual(openPayload.waived, [], '★★ open 的 JSON 里 waived 必须是空数组（不混全局）');
    assert.equal(openPayload.scope.status, 'open', '★ JSON 的 scope.status 必须是 open');
    assert.equal(openPayload.scope.scoped, true, '★ JSON 的 scope.scoped = true');
    assert.equal(openPayload.progress.total, 1, '★★ JSON 的 progress 只描述本档');

    // ⑤ 对照组：waived 视图仍必须给豁免明细（K6R 只让明细跟范围走，不是把它删了）。
    const waivedView = await call('goal_milestone', { action: 'list', status: 'waived' });
    assert.equal(waivedView.waived.length, 1, '★ waived 视图必须有那 1 条明细');
    const waivedText = render({ action: 'list', status: 'waived' }, waivedView);
    assert.match(waivedText, /已豁免明细 1 条（本档：只看有豁免的；不再要求做完）/u, `★★ waived 视图的明细段要标出本档：\n${waivedText}`);
    assert.match(waivedText, /乙一/u, '★ waived 视图必须列出被豁免的那条 claim');
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t167（第五轮审查 N8 / N10）：读失败 fail-closed + milestoneId 真过滤
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t167 N8：list 读账本失败 ⇒ 不许说「真做完 0/1」（fail-closed）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
    const exec = { agent: { session: { id: 't167-n8-list' } } };
    await defs.find((one) => one.name === 'goal_lifecycle').execute({
        action: 'declare',
        objective: 't167 N8：读失败要如实说',
        acceptance: [{ title: '一条验收', milestones: [{ id: 'm1', title: '第一步' }] }],
    }, exec);
    // ★ 只让 history 坏掉（契约本身还读得出来）——正是「读不到 accept 记录」那种故障。
    const broken = Object.create(ledger);
    Object.defineProperty(broken, 'history', {
        value: async () => { throw new Error('disk down'); },
    });
    const brokenDefs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger: broken });
    const listed = await brokenDefs.find((one) => one.name === 'goal_milestone')
        .execute({ action: 'list', status: 'all' }, exec);
    // ① 不许 ok:true（以前 catch 掉 state 之后照样 ok:true、并报「真做完 0/1」）。
    assert.equal(listed.ok, false, `★★ 读失败不许回 ok:true（实际：${JSON.stringify(listed).slice(0, 200)}）`);
    assert.equal(listed.status, 'error', '★ status 必须是 error');
    assert.equal(listed.ledgerHealth, 'unreadable', '★★ 要带 ledgerHealth="unreadable"（读侧按它判结论不可用）');
    assert.match(String(listed.message ?? ''), /读不出来/u, `★★ 文案要说「读不出来」：${listed.message}`);
    assert.match(String(listed.message ?? ''), /不可用/u, '★★ 文案要说「这次结论不可用」');
    assert.doesNotMatch(String(listed.message ?? ''), /真做完 0\//u, '★★ 不许把读失败渲染成「真做完 0/N」');
    assert.deepEqual(listed.milestones, [], '★ 读不到就不要给一份假清单');
});

test('★★★ t167 N10：list 的 milestoneId 必须**真过滤**（以前只校验不过滤）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
    const exec = { agent: { session: { id: 't167-n10' } } };
    const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);
    await call('goal_lifecycle', {
        action: 'declare',
        objective: 't167 N10：milestoneId 要真过滤',
        milestones: [
            { id: 'm1', title: '甲', acceptance: [{ id: 'a1', claim: '甲一', judge: 'model', rubric: ['甲一'] }] },
            { id: 'm2', title: '乙', acceptance: [{ id: 'a1', claim: '乙一', judge: 'model', rubric: ['乙一'] }] },
        ],
    });
    const onlyM2 = await call('goal_milestone', { action: 'list', status: 'all', milestoneId: 'm2' });
    assert.deepEqual(onlyM2.milestones.map((one) => one.id), ['m2'], `★★ list(m2) 只许回 m2（实际：${JSON.stringify(onlyM2.milestones.map((one) => one.id))}）`);
    // 计数/文案也只描述这一条
    assert.match(String(onlyM2.message ?? ''), /里程碑（只看里程碑 m2） 1 条/u, `★ 文案要标出 milestoneId 范围：${onlyM2.message}`);
    assert.match(String(onlyM2.message ?? ''), /真做完 0\/1 条验收条目/u, '★ 计数只算这一条里程碑');
    assert.equal(onlyM2.progress.total, 1, '★★ progress 也只算这一条');
    assert.equal(onlyM2.scope.milestoneId, 'm2', '★ scope 里要回显 milestoneId');
    // 与 status 取交集：m2 + status=open ⇒ 只有 m2；m1 + status=done ⇒ 空集（不是「忽略 status」）。
    const m2Open = await call('goal_milestone', { action: 'list', status: 'open', milestoneId: 'm2' });
    assert.deepEqual(m2Open.milestones.map((one) => one.id), ['m2'], '★ milestoneId 与 status 是交集');
    const m1Done = await call('goal_milestone', { action: 'list', status: 'done', milestoneId: 'm1' });
    assert.deepEqual(m1Done.milestones, [], '★★ 交集为空就回空集（不许忽略其中一个条件）');
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t171（第十二轮真机复验 t170）：nextStep 修好了却**渲染不输出** ⇒ 模型/用户看不见
//   宿主只把 render 产物交给模型；N6 把 nextStep 按档算对了、单测也绿，
//   但渲染器一个字都不吐「下一步」，真机上这条验收等于不存在。
//   口径：**只有过滤视图**（status != all 或带 milestoneId）才在末尾追加一行；
//   不带过滤时一律不输出（22 字基线逐字不变）。
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t171：过滤视图的「下一步」必须以**渲染文本**出现（done / waived / milestoneId 三种）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: PASS_EVIDENCE });
    const exec = { agent: { session: { id: 't171-nextstep' } } };
    const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);
    const render = (args, value) => defs.find((one) => one.name === 'goal_milestone')
        .output.render(args, value).map((one) => one.text).join('\n');

    await call('goal_lifecycle', {
        action: 'declare',
        objective: 't171：下一步要能看见',
        milestones: [
            // m1：真做完
            { id: 'm1', title: '真做完', acceptance: [{ id: 'a1', claim: '甲一', judge: 'model', rubric: ['甲一'] }] },
            // m2：部分豁免（a1 未做 + a2 豁免）⇒ open 且 waived
            {
                id: 'm2',
                title: '部分豁免',
                acceptance: [
                    { id: 'a1', claim: '乙一', judge: 'model', rubric: ['乙一'] },
                    { id: 'a2', claim: '乙二', judge: 'model', rubric: ['乙二'] },
                ],
            },
            // m3：全豁免 ⇒ 只归 waived
            { id: 'm3', title: '全豁免', acceptance: [{ id: 'a1', claim: '丙一', judge: 'model', rubric: ['丙一'] }] },
        ],
    });
    assert.equal((await call('goal_milestone', { action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', evidence: 'node --version' }))?.ok, true);
    assert.equal((await call('goal_milestone', {
        action: 'waive', milestoneId: 'm2', acceptanceId: 'a2', reason: '这条判据本身写错了，本轮不做',
    }))?.ok, true);
    assert.equal((await call('goal_milestone', {
        action: 'waive', milestoneId: 'm3', acceptanceId: 'a1', reason: '这条判据本身写错了，本轮不做',
    }))?.ok, true);

    // ① status=done：渲染里必须有「下一步」，且**不再**说「还有 N 条没判」（done 档已无可判）。
    const done = await call('goal_milestone', { action: 'list', status: 'done' });
    const doneText = render({ action: 'list', status: 'done' }, done);
    assert.match(doneText, /^下一步：/mu, `★★ done 视图的渲染必须带「下一步」（宿主只把 render 产物交给模型）：\n${doneText}`);
    assert.match(doneText, /下一步：这一档没有待判的条目/u, `★★ done 的下一步取本档 nextStep：\n${doneText}`);
    assert.doesNotMatch(doneText, /还有 \d+ 条验收条目没判/u, `★★ done 视图不许再说「还有 N 条没判」：\n${doneText}`);

    // ② status=waived：渲染里的「下一步」必须带**本档剩余数**（m2.a1 一条未做 ⇒ 1）。
    const waived = await call('goal_milestone', { action: 'list', status: 'waived' });
    const waivedText = render({ action: 'list', status: 'waived' }, waived);
    assert.match(waivedText, /^下一步：这一档还有 1 条验收条目没判/mu, `★★ waived 视图的下一步要报本档剩余数：\n${waivedText}`);

    // ③ milestoneId 视图：也必须有下一步，且只描述这一条（不许出现别的里程碑的 claim）。
    const onlyM3 = await call('goal_milestone', { action: 'list', milestoneId: 'm3' });
    const onlyM3Text = render({ action: 'list', milestoneId: 'm3' }, onlyM3);
    assert.match(onlyM3Text, /^下一步：/mu, `★★ milestoneId 视图也必须带下一步：\n${onlyM3Text}`);
    assert.match(onlyM3Text, /只看里程碑 m3/u, '★ 还是要标出范围');
    assert.doesNotMatch(onlyM3Text, /甲一|乙一|乙二/u, '★★ milestoneId 视图不许出现别的里程碑的条目');

    // ④ 对照：**不带过滤**（all + 无 milestoneId）现在**也**输出「下一步」。
    //   ★★★ t183（R5，2026-12-11 **有意变更**）：以前这一档走早退路径、一个「下一步」都不吐，
    //   而 status 那一侧早就是「无条件追加」（t177 口径）⇒ 两边口径不一致。
    //   ⇒ 现在统一：all 视图也必须让模型看见「下一步做什么」。
    const all = await call('goal_milestone', { action: 'list', status: 'all' });
    const allText = render({ action: 'list', status: 'all' }, all);
    assert.match(allText, /^下一步：/mu, `★★ all 视图也必须输出「下一步」（口径与 status 对齐）：\n${allText}`);
    // 结构化 JSON 仍然在（没被新行破坏）；「下一步」是最后一行。
    const allLines = allText.split('\n');
    assert.ok(
        allLines.some((line) => line.startsWith('结构化（JSON）：')),
        '★ all 视图仍要给结构化 JSON（没被追加的那行破坏）',
    );
    assert.match(allLines[allLines.length - 1], /^下一步：/mu, '★ all 视图最后一行是「下一步」');
});

test('★★★ t183（R1 + R5，2026-12-11 有意变更）：不带过滤时渲染 = 冻结文本（口径说明 + 「下一步」一行）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
    const exec = { agent: { session: { id: 't183-baseline' } } };
    const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);
    const render = (args, value) => defs.find((one) => one.name === 'goal_milestone')
        .output.render(args, value).map((one) => one.text).join('\n');

    await call('goal_lifecycle', {
        action: 'declare',
        objective: 't183：基线按新口径更新',
        milestones: [{
            id: 'm1',
            title: '甲',
            acceptance: [
                { id: 'a1', claim: '甲一', judge: 'model', rubric: ['甲一'] },
                { id: 'a2', claim: '甲二', judge: 'model', rubric: ['甲二'] },
            ],
        }],
    });
    const all = await call('goal_milestone', { action: 'list', status: 'all' });
    const text = render({ action: 'list', status: 'all' }, all);
    // ★ 冻结字面量（与 t164 N2 同一份基线的精神）：当前**正确输出**逐字写死。
    //   ★★★ t183 有意变更：① R1 加了口径说明；② R5 加了「下一步」一行。
    assert.equal(text, '里程碑 1 条；真做完 0/2 条验收条目（口径：验收条目各算 1 条；没有验收条目的里程碑整条算 1 条）。\n'
        + '下一步：还有 2 条验收条目没判 —— goal_milestone(action:"accept", milestoneId:"m1", acceptanceId:"a1", evidence:"<一条宿主能自己核对的断言>")；goal_milestone(action:"accept", milestoneId:"m1", acceptanceId:"a2", evidence:"<一条宿主能自己核对的断言>")。',
    '★★ 不带过滤的渲染必须与冻结文本逐字相同（t183 有意变更：口径说明 + 「下一步」一行）');
    // ★ 分母还是 2（口径说明只是**解释**它，没有把数改掉）。
    assert.match(text, /真做完 0\/2 条验收条目/u, '★★ 分母必须是 2（1 个里程碑挂 2 条验收条目）');
    assert.match(text, /^下一步：/mu, '★★ all 视图也必须带「下一步」（R5）');
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t172（第六轮审查 K1，**回归**）：零验收条目的里程碑不许被 open/done 同时隐藏
//   病根：`done` 要求 doneRealCount>0、`open` 要求 unfinishedCount>0，
//   而零验收条目的里程碑两者都是 0 ⇒ **两档都查不到**（`all` 里却还在，nextStep 还说「还有 N 条」）。
//   口径：没有验收条目 ⇒ 没有可判的承诺 ⇒ **它自己就是一个计数单元**：
//     整条被账本勾过 ⇒ done；没勾过 ⇒ open。
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t172 K1：零验收条目的里程碑（迁移件 / add 不挂验收）必须出现在 open 或 done', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
    const exec = { agent: { session: { id: 't172-k1' } } };
    const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);

    // 构造①：0.4.0 字符串验收迁移件（迁完是「一条里程碑 + 0 条验收条目」）。
    await call('goal_lifecycle', { action: 'declare', objective: 't172 K1', acceptance: ['一句话验收（0.4.0 老形状）'] });
    // 构造②：add 不挂 acceptance。
    assert.equal((await call('goal_milestone', { action: 'add', title: '不挂验收的里程碑' }))?.ok, true);

    const contract = await ledger.read('t172-k1');
    const zero = (contract.milestones ?? []).filter((one) => (one.acceptance ?? []).length === 0);
    assert.equal(zero.length, 2, `★ 前置：两条里程碑都没有验收条目（实际 ${zero.length}）`);

    // ① 两条都在 `open`（以前这里**是空的**：未做的被整体隐藏）。
    const open = await call('goal_milestone', { action: 'list', status: 'open' });
    assert.deepEqual(open.milestones.map((one) => one.id), ['m1', 'm2'],
        `★★ 零验收条目的里程碑必须在 open 里看得到（实际 ${JSON.stringify(open.milestones.map((one) => one.id))}）`);
    assert.match(String(open.message ?? ''), /真做完 0\/2 条验收条目/u, `★ 计数按「每条算一个单元」：${open.message}`);
    assert.equal(open.progress.percent, 0, '★ percent 与 message 一致（0/2）');
    assert.equal(open.milestones[0].noAcceptance, true, '★ 显式标出「这条没有验收条目」');

    // ② 账本把 m1 整条勾上（0.4.0 迁移件的 accept 记录：只带 index）⇒ 它必须出现在 `done`。
    const rev = await ledger.currentRevision('t172-k1');
    await ledger.append({
        goalId: 't172-k1',
        revision: rev + 1,
        at: Date.now(),
        kind: 'accept',
        accept: { index: 0, checked: true, text: '一句话验收（0.4.0 老形状）', evidence: 'node --version', exitCode: 0 },
    });
    const done = await call('goal_milestone', { action: 'list', status: 'done' });
    assert.deepEqual(done.milestones.map((one) => one.id), ['m1'],
        `★★ 勾过的零验收里程碑必须在 done 里查得到（以前空集；实际 ${JSON.stringify(done.milestones.map((one) => one.id))}）`);
    assert.match(String(done.message ?? ''), /真做完 1\/1 条验收条目/u, `★★ done 的计数要认这条（以前 0/1 自相矛盾）：${done.message}`);
    assert.match(String(done.nextStep ?? ''), /这一档没有待判的条目/u, '★ done 的 nextStep 与集合一致');

    // ③ open 只剩还没勾的那条（没被隐藏，也没重复出现）。
    const open2 = await call('goal_milestone', { action: 'list', status: 'open' });
    assert.deepEqual(open2.milestones.map((one) => one.id), ['m2'], '★ open 只留还没勾的 m2');
    assert.match(String(open2.message ?? ''), /真做完 0\/1 条验收条目/u, `★ open 计数与集合一致：${open2.message}`);

    // ④ `all` 仍是全局：两条都在，真做完 1/2。
    const all = await call('goal_milestone', { action: 'list', status: 'all' });
    assert.deepEqual(all.milestones.map((one) => one.id), ['m1', 'm2'], '★ all 仍是全部');
    assert.match(String(all.message ?? ''), /真做完 1\/2 条验收条目/u, `★ all 的全局计数：${all.message}`);
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t176（K1R）：零验收里程碑的**计数三处必须相等**
//   病根（第七轮审查 t174 与第十三轮真机 t175 实测到的是**同一个回执**）：
//     message 说「真做完 1/1」、percent=100，可 `progress.done` 却是 0、
//     `nextStep` 还说「还有 1 条没判」—— 同一份回执里三处口径打架。
//   口径：**一把尺** —— 「已处理」= 真做完 + 已豁免；
//     **没有验收条目的里程碑整条算一个单元**（账本勾过 = 已处理 = 1）。
//   ⇒ 恒等式（每一档都要成立）：
//     · progress.done === progress.doneReal + progress.waived
//     · progress.percent === round(doneReal / total * 100)
//     · nextStep 里的「还有 N 条没判」的 N === progress.total - progress.done
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t176 K1R：零验收里程碑勾过后，doneCount / nextStep / progress.done 三处必须相等', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
    const exec = { agent: { session: { id: 't176-k1r' } } };
    const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);
    const render = (args, value) => defs.find((one) => one.name === 'goal_milestone')
        .output.render(args, value).map((one) => one.text).join('\n');

    // 两条**零验收条目**的里程碑（0.4.0 字符串验收的迁移件 + `add` 不挂验收）。
    await call('goal_lifecycle', {
        action: 'declare',
        objective: 't176 K1R：计数三处相等',
        acceptance: ['一句话验收（0.4.0 老形状）'],
    });
    assert.equal((await call('goal_milestone', { action: 'add', title: '不挂验收的里程碑' }))?.ok, true);
    // 账本把第一条整条勾上（0.4.0 迁移件的 accept 记录：只带 index）。
    const rev = await ledger.currentRevision('t176-k1r');
    await ledger.append({
        goalId: 't176-k1r',
        revision: rev + 1,
        at: Date.now(),
        kind: 'accept',
        accept: { index: 0, checked: true, text: '一句话验收（0.4.0 老形状）', evidence: 'node --version', exitCode: 0 },
    });

    // ① `all` 视图：两个单元、一条已处理 ⇒ 1/2、50%。
    const all = await call('goal_milestone', { action: 'list', status: 'all' });
    assert.equal(all.progress.total, 2, '★ 计数单元 = 2（零验收的里程碑整条算一个）');
    assert.equal(all.progress.doneReal, 1, '★★ 真做完 1（勾过的那条零验收里程碑算 1）');
    assert.equal(all.progress.waived, 0, '★ 没有豁免');
    assert.equal(all.progress.done, 1,
        `★★ progress.done 必须认这条零验收里程碑（以前 0 ⇒ 与 message/percent 打架；实际 ${all.progress.done}）`);
    assert.equal(all.progress.done, all.progress.doneReal + all.progress.waived,
        '★★ 恒等式：done = 真做完 + 已豁免');
    assert.equal(all.progress.percent, 50, `★★ percent 与 progress 同一口径（1/2=50；实际 ${all.progress.percent}）`);
    assert.match(String(all.nextStep ?? ''), /还有 1 条验收条目没判/u,
        `★★ nextStep 的剩余数要按同一把尺（实际：${all.nextStep}）`);
    assert.doesNotMatch(String(all.nextStep ?? ''), /还有 2 条验收条目没判/u,
        `★★ nextStep 不许把已勾的那条也算成没判（实际：${all.nextStep}）`);

    // ② `done` 视图：**以前** JSON 里写的是 "done":0,"percent":100（同一份回执自相矛盾）。
    const done = await call('goal_milestone', { action: 'list', status: 'done' });
    assert.equal(done.progress.total, 1, '★ done 档只有一个单元');
    assert.equal(done.progress.done, 1,
        `★★ done 档的 progress.done 必须是 1（以前 0；实际 ${done.progress.done}）`);
    assert.equal(done.progress.done, done.progress.doneReal, '★★ done 档：done 与真做完同一把尺');
    assert.equal(done.progress.percent, 100, `★★ done 档 percent=100（实际 ${done.progress.percent}）`);
    assert.match(String(done.nextStep ?? ''), /这一档没有待判的条目/u,
        `★★ done 档的 nextStep 不许再说「还有 N 条没判」（实际：${done.nextStep}）`);
    const doneText = render({ action: 'list', status: 'done' }, done);
    const doneJsonLine = doneText.split('\n').find((line) => line.startsWith('结构化（JSON）：'));
    assert.ok(doneJsonLine, '★ done 视图仍要给结构化 JSON');
    const donePayload = JSON.parse(doneJsonLine.replace('结构化（JSON）：', ''));
    assert.equal(donePayload.progress.done, 1,
        `★★ done 视图的 JSON 里 progress.done 必须与 percent 同一口径（以前 "done":0,"percent":100；实际 ${JSON.stringify(donePayload.progress)}）`);
    assert.equal(donePayload.progress.percent, 100, '★★ done 视图 JSON 的 percent 仍是 100');

    // ③ `open` 视图：只剩没勾的那条 ⇒ 0/1、0%。
    const open = await call('goal_milestone', { action: 'list', status: 'open' });
    assert.equal(open.progress.total, 1, '★ open 档只有一个单元');
    assert.equal(open.progress.done, 0, '★ open 档没有已处理的单元');
    assert.equal(open.progress.doneReal, 0, '★ open 档真做完 0');
    assert.equal(open.progress.percent, 0, '★ open 档 percent=0');
    assert.match(String(open.nextStep ?? ''), /这一档还有 1 条验收条目没判/u,
        `★★ open 档的 nextStep 报本档剩余数（实际：${open.nextStep}）`);

    // ④ `waived` 视图：这一档没有里程碑 ⇒ 0/0。
    const waived = await call('goal_milestone', { action: 'list', status: 'waived' });
    assert.equal(waived.progress.total, 0, '★ waived 档没有单元');
    assert.equal(waived.progress.done, 0, '★ waived 档没有已处理的单元');
    assert.equal(waived.progress.percent, 0, '★ waived 档 percent=0');

    // ⑤ 三处必须相等（all + 三个过滤视图逐档核对）：
    //     nextStep 里的「还有 N 条没判」+ progress.done === progress.total
    for (const [name, view] of [['all', all], ['done', done], ['open', open], ['waived', waived]]) {
        const said = Number(/还有 (\d+) 条验收条目没判/u.exec(String(view.nextStep ?? ''))?.[1] ?? '0');
        assert.equal(said, view.progress.total - view.progress.done,
            `★★ ${name} 档：nextStep 说的剩余数 + progress.done 必须等于 progress.total`
            + `（实际 nextStep=${view.nextStep}／progress=${JSON.stringify(view.progress)}）`);
        assert.equal(view.progress.done, view.progress.doneReal + view.progress.waived,
            `★★ ${name} 档：progress.done === 真做完 + 已豁免（实际 ${JSON.stringify(view.progress)}）`);
        assert.equal(view.progress.percent, view.progress.total === 0
            ? 0
            : Math.round(view.progress.doneReal / view.progress.total * 100),
        `★★ ${name} 档：percent 与真做完同一口径（实际 ${JSON.stringify(view.progress)}）`);
    }
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t176（N2）：**nextStep 里的工具名必须是真的** —— 0.5.0 只有 4 工具 13 动作，
//   「goal + 点号 + 动作」那种写法**根本不是工具名**（真实入口是
//   `goal_lifecycle（action:"status"/"declare"/"complete"）`）⇒ 模型照抄就是去调死工具。
//   守卫：src/tools.js 里再出现这种点号写法就红（模型可见的文案与注释一起管）。
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t176 N2：src/tools.js 里不许再留「goal.<动作>」这种点号工具名', async () => {
    const source = await readFile(new URL('../src/tools.js', import.meta.url), 'utf8');
    const hits = source.match(
        /\bgoal\.(status|declare|complete|amend|accept|waive|add|settle|list|note|ask|milestone|query|lifecycle|ack)\b/gu,
    ) ?? [];
    assert.deepEqual(hits, [],
        `★★ src/tools.js 里不许再出现点号工具名（模型照抄就是调一个不存在的工具；实际：${hits.join('、')}）`);
    // ★ 真实入口的名字必须还在（不许为了躲守卫把真名字也删了）。
    assert.ok(source.includes('goal_lifecycle（action:"declare"）'), '★ 真实入口（declare）必须写在文案里');
    assert.ok(source.includes('goal_lifecycle（action:"complete"）'), '★ 真实入口（complete）必须写在文案里');
    assert.ok(source.includes('goal_lifecycle（action:"status"）'), '★ 真实入口（status）必须写在文案里');
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t183（第八轮审查 R1）：**status 与 list 的计数分母必须是同一个数** ——
//   病根：status 的「验收 N 条」数的是**里程碑数**，list 的「真做完 X/Y 条验收条目」
//   分母是**验收条目数 + 零验收里程碑数** ⇒ 同一份数据（1 个里程碑挂 2 条验收条目）
//   一处说 1、一处说 2，模型/user 没法对账。
//   口径（**一把尺**）：一条验收条目算 1 条；没有验收条目的里程碑整条算 1 条。
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t183 R1 · 构造①：1 个里程碑挂 2 条验收条目（全做完）—— status 与 list 的**分母**相同（都报 2）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: PASS_EVIDENCE });
    const exec = { agent: { session: { id: 't183-r1-a' } } };
    const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);

    await call('goal_lifecycle', {
        action: 'declare',
        objective: 't183 R1：一条里程碑挂两条验收条目',
        milestones: [{
            id: 'm1',
            title: '甲',
            acceptance: [
                { id: 'a1', claim: '甲一', judge: 'model', rubric: ['甲一'] },
                { id: 'a2', claim: '甲二', judge: 'model', rubric: ['甲二'] },
            ],
        }],
    });
    assert.equal((await call('goal_milestone', {
        action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', evidence: 'node --version',
    }))?.ok, true);
    assert.equal((await call('goal_milestone', {
        action: 'accept', milestoneId: 'm1', acceptanceId: 'a2', evidence: 'node --version',
    }))?.ok, true);

    const status = await call('goal_lifecycle', { action: 'status' });
    const listed = await call('goal_milestone', { action: 'list', status: 'all' });

    // ★ status 说的是「验收条目 2 条」（**不是**「1 条」—— 以前数的是里程碑数）。
    assert.match(String(status.message ?? ''), /验收条目 2 条/u,
        `★★ status 必须报 2 条验收条目（以前报 1 条 = 里程碑数）：${status.message}`);
    // ★ list 的分母也是 2（真做完 2/2）。
    assert.match(String(listed.message ?? ''), /真做完 2\/2 条验收条目/u,
        `★★ list 的分母必须是 2：${listed.message}`);
    // ★ 两处分母**逐字相等**（不许一处说 1、一处说 2）。
    assert.equal(status.totalCount, listed.progress.total,
        `★★ status 与 list 必须用同一个分母（status=${status.totalCount}／list=${listed.progress.total}）`);
    // ★ 口径要写清「数的是什么」。
    assert.match(String(status.message ?? ''), /口径：验收条目各算 1 条/u, '★★ status 文案要写清计数口径');
    assert.match(String(listed.message ?? ''), /口径：验收条目各算 1 条/u, '★★ list 文案要写清计数口径');
});

test('★★★ t183 R1 · 构造②：含零验收里程碑 —— 两处的**分母**都按「整条算 1 条」数成同一个数', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: PASS_EVIDENCE });
    const exec = { agent: { session: { id: 't183-r1-b' } } };
    const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);

    // 一条挂验收条目的里程碑 + 一条**零验收条目**的里程碑（`add` 不挂 acceptance）。
    await call('goal_lifecycle', {
        action: 'declare',
        objective: 't183 R1：零验收里程碑也算一个单元',
        milestones: [{
            id: 'm1',
            title: '甲',
            acceptance: [{ id: 'a1', claim: '甲一', judge: 'model', rubric: ['甲一'] }],
        }],
    });
    assert.equal((await call('goal_milestone', { action: 'add', title: '乙（不挂验收条目）' }))?.ok, true);

    const status = await call('goal_lifecycle', { action: 'status' });
    const listed = await call('goal_milestone', { action: 'list', status: 'all' });

    // ★ 1 条验收条目 + 1 条零验收里程碑 = 2 个计数单元（两处同一个数）。
    assert.equal(status.totalCount, 2, `★ status 的分母 = 2（实际 ${status.totalCount}）`);
    assert.equal(listed.progress.total, 2, `★ list 的分母 = 2（实际 ${listed.progress.total}）`);
    assert.equal(status.totalCount, listed.progress.total,
        '★★ status 与 list 的分母必须相等（同一把尺）');
    assert.match(String(status.message ?? ''), /验收条目 2 条/u,
        `★★ status 要报「验收条目 2 条」：${status.message}`);
    assert.match(String(listed.message ?? ''), /真做完 0\/2 条验收条目/u,
        `★★ list 要报「真做完 0/2 条验收条目」：${listed.message}`);
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t183（第八轮审查 R2）：**下一步必须指向「真能执行」的入口** ——
//   零验收条目的里程碑**没有 acceptanceId** ⇒ canonical 定位（milestoneId + acceptanceId）
//   用不了；而旧文案只写「goal_milestone(action:"accept")」（**不带定位参数**）
//   ⇒ 模型照抄就是调一条**必被拒**的调用。
//   ⇒ 修法（本次采用）：**② nextStep 给出真能执行的入口** ——
//     有验收条目 ⇒ milestoneId + acceptanceId；零验收条目的里程碑 ⇒ **按里程碑序号**（index）。
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t183 R2 + t184 F1/F4：零验收里程碑的 nextStep 必须给出「按 milestoneId accept」的入口，且**原样照抄**真能成', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: PASS_EVIDENCE });
    const exec = { agent: { session: { id: 't183-r2' } } };
    const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);

    await call('goal_lifecycle', {
        action: 'declare',
        objective: 't183 R2：零验收里程碑的下一步要能执行',
        milestones: [{
            id: 'm1',
            title: '甲',
            acceptance: [{ id: 'a1', claim: '甲一', judge: 'model', rubric: ['甲一'] }],
        }],
    });
    // 甲做完（它有验收条目 ⇒ 走 canonical 那条路）；乙零验收条目 ⇒ 剩下的待判单元只有它。
    assert.equal((await call('goal_milestone', {
        action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', evidence: 'node --version',
    }))?.ok, true);
    assert.equal((await call('goal_milestone', { action: 'add', title: '乙（不挂验收条目）' }))?.ok, true);

    const open = await call('goal_milestone', { action: 'list', status: 'open' });
    const nextStep = String(open.nextStep ?? '');
    // ★★★ t184（F4）：**定位用 milestoneId**（稳定，不会随 amend 漂移）——
    //   零验收里程碑没有 acceptanceId，而只给 milestoneId 现在也认（它底下没有子条目可漏）。
    assert.match(nextStep, /goal_milestone\(action:"accept", milestoneId:"m2"/u,
        `★★ 零验收里程碑的下一步必须给出「按 milestoneId accept」的入口（实际：${nextStep}）`);
    // ★ 这一档不许出现 canonical 定位（那个入口对它**无效**）。
    assert.doesNotMatch(nextStep, /acceptanceId/u,
        `★★ 零验收里程碑没有 acceptanceId ⇒ 下一步不许指向 canonical 定位（实际：${nextStep}）`);
    // ★★★ t184（F1）：**必填参数一起写出来** —— 缺 evidence 的调用照抄必被拒（第十五轮真机复现）。
    assert.match(nextStep, /evidence:"[^"]+"/u,
        `★★ 下一步的调用必须带 evidence（说能照抄就得真能照抄；实际：${nextStep}）`);
    // ★★★ t184（F7）：**序号口径不许偷换** —— 文案要说清 index 指的是「契约里第几条里程碑」。
    assert.match(nextStep, /契约里第 N 条里程碑/u,
        `★★ 下一步要写清序号的含义（实际：${nextStep}）`);

    // ★★★ 关键（F1）：**把 nextStep 里的调用原样（一个字不加）执行必须成功**。
    const params = /goal_milestone\(([^)]*)\)/u.exec(nextStep)?.[1] ?? '';
    assert.notEqual(params, '', `★ 必须能从下一步里取出调用（实际：${nextStep}）`);
    const args = { action: 'accept' };
    for (const m of params.matchAll(/(\w+):"([^"]*)"/gu)) args[m[1]] = m[2];
    // ★★★ t191（O2）：**evidence 槽位是给人填的** —— 原样照抄占位符会被拒
    //   （理由说清「这是占位符，请换成一条真证据」；见本文件那条 t191 O2 用例）。
    //   ⇒ 这里把槽位换成一条**真断言**，验的是**调用的形状**（定位参数对不对）。
    if (typeof args.evidence === 'string' && args.evidence.startsWith('<')) {
        args.evidence = 'node --test test/goal-item.test.mjs';
    }
    const accepted = await call('goal_milestone', args);
    assert.equal(accepted?.ok, true,
        `★★ 照着 nextStep 执行（槽位换成真证据）必须成功（实际：${JSON.stringify(accepted?.message ?? accepted)}）`);
    // 做完之后这一档空了（下一步改口）。
    const after = await call('goal_milestone', { action: 'list', status: 'open' });
    assert.match(String(after.nextStep ?? ''), /这一档没有待判的条目/u,
        `★★ 做完之后下一步要改口（实际：${after.nextStep}）`);
});

test('★★★ t183 R2 + t184 F1：有验收条目时，下一步也要给出 canonical 的定位参数，且**原样照抄**真能成', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: PASS_EVIDENCE });
    const exec = { agent: { session: { id: 't183-r2-b' } } };
    const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);

    await call('goal_lifecycle', {
        action: 'declare',
        objective: 't183 R2：有验收条目时给 canonical 入口',
        milestones: [{
            id: 'm1',
            title: '甲',
            acceptance: [
                { id: 'a1', claim: '甲一', judge: 'model', rubric: ['甲一'] },
                { id: 'a2', claim: '甲二', judge: 'model', rubric: ['甲二'] },
            ],
        }],
    });
    const open = await call('goal_milestone', { action: 'list', status: 'open' });
    const nextStep = String(open.nextStep ?? '');
    assert.match(nextStep, /goal_milestone\(action:"accept", milestoneId:"m1", acceptanceId:"a1", evidence:"[^"]+"\)/u,
        `★★ 下一步必须给出 canonical 的定位参数 + evidence 槽位（实际：${nextStep}）`);
    assert.match(nextStep, /goal_milestone\(action:"accept", milestoneId:"m1", acceptanceId:"a2", evidence:"[^"]+"\)/u,
        `★★ 两条都要列出来（实际：${nextStep}）`);
    // ★★★ 关键（F1）：**原样执行**（一个字不加）必须成功。
    const params = /goal_milestone\(([^)]*)\)/u.exec(nextStep)?.[1] ?? '';
    assert.notEqual(params, '', `★ 必须能从下一步里取出调用（实际：${nextStep}）`);
    const args = { action: 'accept' };
    for (const m of params.matchAll(/(\w+):"([^"]*)"/gu)) args[m[1]] = m[2];
    // ★★★ t191（O2）：**evidence 槽位是给人填的** —— 原样照抄占位符会被拒
    //   （理由说清「这是占位符，请换成一条真证据」）⇒ 这里换成一条**真断言**再执行。
    if (typeof args.evidence === 'string' && args.evidence.startsWith('<')) {
        args.evidence = 'node --test test/goal-item.test.mjs';
    }
    const accepted = await call('goal_milestone', args);
    assert.equal(accepted?.ok, true,
        `★★ 照着 nextStep 执行（槽位换成真证据）必须成功（实际：${JSON.stringify(accepted?.message ?? accepted)}）`);
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t184（F1，真机已复现）：**「下一步」给出的 accept 调用必须能原样成功**
//   病根（第十五轮真机 + 第九轮审查 F1）：nextStep 拼出来的调用**缺 evidence**
//   ⇒ 模型原样照抄必被拒（「里程碑完成必须带 evidence」）—— 说能照抄、其实照抄就撞墙。
//   ⇒ 修法：调用文案里**带上 evidence 槽位**；**声明时冻结了判据的条目不用交证据**
//     （那条的调用里就不写 evidence —— 写了反而教模型「证据永远要交」）。
//   ★ 本用例逐条**原样执行 nextStep 里的调用**（一个字不加），三种条目形状都要成。
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t184 F1：nextStep 里的 accept 调用**原样执行**必须成功（三种条目形状 × 零验收里程碑）', async () => {
    // ① 形状 A：**冻结判据**（有 checks）⇒ 不用交 evidence ⇒ 调用里没有 evidence 也能成。
    // ② 形状 B：**judge=model + rubric**（老迁移件）⇒ 仍要 evidence ⇒ 调用里必须带 evidence 槽位。
    // ③ 形状 C：**零验收里程碑**（底下没有验收条目）⇒ 只给 milestoneId + evidence。
    for (const [shape, entry, expectEvidence] of [
        ['A 冻结判据（checks）', {
            id: 'a1',
            claim: '甲一',
            checks: [{ kind: 'command', command: 'node -e "process.exit(0)"' }],
            judge: 'machine',
        }, false],
        ['B 老迁移件（judge=model + rubric）', {
            id: 'a1',
            claim: '甲一',
            judge: 'model',
            rubric: ['甲一'],
        }, true],
    ]) {
        const ledger = createLedger(memoryLedgerPort());
        const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: PASS_EVIDENCE });
        const exec = { agent: { session: { id: `t184-f1-${shape[0]}` } } };
        const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);

        await call('goal_lifecycle', {
            action: 'declare',
            objective: `t184 F1：${shape}`,
            milestones: [{ id: 'm1', title: '甲', acceptance: [entry] }],
        });
        const open = await call('goal_milestone', { action: 'list', status: 'open' });
        const nextStep = String(open.nextStep ?? '');
        assert.match(nextStep, /goal_milestone\(action:"accept", milestoneId:"m1", acceptanceId:"a1"/u,
            `★★ ${shape}：下一步必须给出 canonical 定位（实际：${nextStep}）`);
        if (expectEvidence) {
            assert.match(nextStep, /evidence:"[^"]+"/u,
                `★★ ${shape}：这条要交 evidence ⇒ 调用里必须有 evidence 槽位（实际：${nextStep}）`);
        } else {
            assert.doesNotMatch(nextStep, /evidence:/u,
                `★★ ${shape}：这条声明时冻结了判据 ⇒ 不用交 evidence（调用里不该有 evidence；实际：${nextStep}）`);
        }
        // ★★★ 原样执行（一个字不加）。
        const params = /goal_milestone\(([^)]*)\)/u.exec(nextStep)?.[1] ?? '';
        assert.notEqual(params, '', `★ ${shape}：必须能从下一步里取出调用（实际：${nextStep}）`);
        const args = { action: 'accept' };
        for (const m of params.matchAll(/(\w+):"([^"]*)"/gu)) args[m[1]] = m[2];
        // ★★★ t191（O2）：**evidence 槽位是给人填的** —— 原样照抄占位符会被拒
        //   （理由说清「这是占位符，请换成一条真证据」）⇒ 这里换成一条**真断言**再执行。
        if (typeof args.evidence === 'string' && args.evidence.startsWith('<')) {
            args.evidence = 'node --test test/goal-item.test.mjs';
        }
        const accepted = await call('goal_milestone', args);
        assert.equal(accepted?.ok, true,
            `★★ ${shape}：照着 nextStep 执行（槽位换成真证据）必须成功（实际：${JSON.stringify(accepted?.message ?? accepted)}）`);
    }

    // ④ 零验收里程碑（add 不挂验收条目）⇒ 只给 milestoneId（+ evidence）。
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: PASS_EVIDENCE });
    const exec = { agent: { session: { id: 't184-f1-zero' } } };
    const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);
    await call('goal_lifecycle', {
        action: 'declare',
        objective: 't184 F1：零验收里程碑',
        milestones: [{ id: 'm0', title: '零', acceptance: [] }],
    });
    assert.equal((await call('goal_milestone', { action: 'add', title: '乙（不挂验收条目）' }))?.ok, true);
    const open = await call('goal_milestone', { action: 'list', status: 'open' });
    const nextStep = String(open.nextStep ?? '');
    assert.match(nextStep, /goal_milestone\(action:"accept", milestoneId:"[^"]+", evidence:"[^"]+"\)/u,
        `★★ 零验收里程碑：下一步必须给出「milestoneId + evidence」的调用（实际：${nextStep}）`);
    const params = /goal_milestone\(([^)]*)\)/u.exec(nextStep)?.[1] ?? '';
    const args = { action: 'accept' };
    for (const m of params.matchAll(/(\w+):"([^"]*)"/gu)) args[m[1]] = m[2];
    // ★★★ t191（O2）：**evidence 槽位是给人填的** —— 原样照抄占位符会被拒 ⇒ 换成真断言。
    if (typeof args.evidence === 'string' && args.evidence.startsWith('<')) {
        args.evidence = 'node --test test/goal-item.test.mjs';
    }
    const accepted = await call('goal_milestone', args);
    assert.equal(accepted?.ok, true,
        `★★ 零验收里程碑：照着 nextStep 执行（槽位换成真证据）必须成功（实际：${JSON.stringify(accepted?.message ?? accepted)}）`);
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t183 R1 · 文案：status 与 list 两处都要**写清「数的是什么」** ——
//   只对上数字还不够：模型/user 看到「验收条目 2 条」得知道这个 2 是怎么数出来的
//   （一条验收条目算 1 条；没有验收条目的里程碑整条算 1 条）。
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t183 R1 文案：status 与 list 两处都写清「这个分母数的是什么」', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: PASS_EVIDENCE });
    const exec = { agent: { session: { id: 't183-r1-wen' } } };
    const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);

    await call('goal_lifecycle', {
        action: 'declare',
        objective: 't183 R1 文案：两处都要写清口径',
        milestones: [{
            id: 'm1',
            title: '甲',
            acceptance: [
                { id: 'a1', claim: '甲一', judge: 'model', rubric: ['甲一'] },
                { id: 'a2', claim: '甲二', judge: 'model', rubric: ['甲二'] },
            ],
        }],
    });
    const status = await call('goal_lifecycle', { action: 'status' });
    const listed = await call('goal_milestone', { action: 'list', status: 'all' });

    // ★ 两处的口径说明**逐字相同**（一处口径只许一种说法）。
    const statusBasis = /（口径：[^）]*）/u.exec(String(status.message ?? ''))?.[0] ?? '';
    const listBasis = /（口径：[^）]*）/u.exec(String(listed.message ?? ''))?.[0] ?? '';
    assert.notEqual(statusBasis, '', `★ status 文案里必须写口径（实际：${status.message}）`);
    assert.equal(listBasis, statusBasis,
        `★★ 两处的口径说明必须逐字相同（status=${statusBasis}／list=${listBasis}）`);
    // ★ 口径说明必须点明两件事：验收条目各算 1 条 + 零验收里程碑整条算 1 条。
    assert.match(statusBasis, /验收条目/u, `★ 口径要说明数的是验收条目（实际：${statusBasis}）`);
    assert.match(statusBasis, /没有验收条目的里程碑/u,
        `★ 口径要说明零验收条目的里程碑怎么算（实际：${statusBasis}）`);
    // ★ 渲染文本里也看得见（宿主只把 render 产物交给模型）。
    const rendered = defs.find((one) => one.name === 'goal_lifecycle')
        .output.render({ action: 'status' }, status).map((one) => one.text).join('\n');
    assert.ok(rendered.includes('完成度：'), `★ status 渲染文本要看得见（实际：\n${rendered}）`);
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t183（第八轮审查 R7）：**waived 档两个进度口径并排，必须说清各自算什么** ——
//   `progress.done`（含豁免）与 `progress.percent`（只算真做完）不是一回事，
//   不说清的话模型会把 `done` 当成「真做完了几条」。
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t183 R7：waived 档要写清 done（含豁免）与 percent（只算真做完）两个口径', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: PASS_EVIDENCE });
    const exec = { agent: { session: { id: 't183-r7' } } };
    const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);

    await call('goal_lifecycle', {
        action: 'declare',
        objective: 't183 R7：两个进度口径要说清',
        milestones: [{
            id: 'm1',
            title: '甲',
            acceptance: [
                { id: 'a1', claim: '甲一', judge: 'model', rubric: ['甲一'] },
                { id: 'a2', claim: '甲二', judge: 'model', rubric: ['甲二'] },
            ],
        }],
    });
    assert.equal((await call('goal_milestone', {
        action: 'waive', milestoneId: 'm1', acceptanceId: 'a2', reason: '这条判据本身写错了，本轮不做',
    }))?.ok, true);

    const waived = await call('goal_milestone', { action: 'list', status: 'waived' });
    // ★ 结构化输出里两个口径各有一句话（不是只给数）。
    assert.match(String(waived.progress?.doneBasis ?? ''), /真做完/u,
        `★★ progress.doneBasis 要说清 done 算什么（实际：${waived.progress?.doneBasis}）`);
    assert.match(String(waived.progress?.doneBasis ?? ''), /豁免/u,
        `★★ progress.doneBasis 要说清 done 含豁免（实际：${waived.progress?.doneBasis}）`);
    assert.match(String(waived.progress?.percentBasis ?? ''), /真做完/u,
        `★★ progress.percentBasis 要说清 percent 算什么（实际：${waived.progress?.percentBasis}）`);
    assert.match(String(waived.progress?.percentBasis ?? ''), /豁免/u,
        `★★ progress.percentBasis 要说清豁免不计入分子（实际：${waived.progress?.percentBasis}）`);
    // ★ 文案里也要说清（模型先看文案）。
    assert.match(String(waived.message ?? ''), /进度 done 含豁免、percent 只算真做完/u,
        `★★ 汇总文案要说清两个进度口径（实际：${waived.message}）`);
    // ★ 数值本身不变（done = 真做完 + 已豁免；percent 只按真做完算）。
    assert.equal(waived.progress.done, waived.progress.doneReal + waived.progress.waived,
        '★ done 恒等式不变');
    assert.equal(waived.progress.percent, 0, '★ percent 仍只算真做完（0/2）');
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t191（O2，真机复现）：**「下一步」里的 evidence 槽位是占位符** ——
//   模型照抄它 ⇒ 以前被「shell 元字符 >」拒掉（**指错方向**：它会去删字符，
//   而不是补一条真证据）⇒ 现在要**认出占位符**、说清要换成什么，**并且仍然拒绝**。
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t191 O2：把下一步里的 evidence 槽位原样交给 accept ⇒ 被拒，但理由说清「这是占位符」', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: PASS_EVIDENCE });
    const exec = { agent: { session: { id: 't191-o2-hint' } } };
    const call = (name, args) => defs.find((one) => one.name === name).execute(args, exec);

    // 形状 B（老迁移件）⇒ 下一步里**带** evidence 槽位。
    await call('goal_lifecycle', {
        action: 'declare',
        objective: 't191 O2：下一步里的槽位是占位符',
        milestones: [{
            id: 'm1',
            title: '甲',
            acceptance: [{ id: 'a1', claim: '甲一', judge: 'model', rubric: ['甲一'] }],
        }],
    });
    const open = await call('goal_milestone', { action: 'list', status: 'open' });
    const nextStep = String(open.nextStep ?? '');
    const slot = /evidence:"([^"]*)"/u.exec(nextStep)?.[1] ?? '';
    assert.notEqual(slot, '', `★ 下一步必须给出 evidence 槽位（实际：${nextStep}）`);
    assert.match(slot, /^<.+>$/u, `★ 槽位是**占位符**（尖括号包着）（实际：${slot}）`);

    // ★ 照抄槽位 ⇒ 必须被拒（占位符什么都没证明），且理由说清「占位符」。
    const params = /goal_milestone\(([^)]*)\)/u.exec(nextStep)?.[1] ?? '';
    const args = { action: 'accept' };
    for (const m of params.matchAll(/(\w+):"([^"]*)"/gu)) args[m[1]] = m[2];
    const copied = await call('goal_milestone', args);
    assert.equal(copied?.ok, false,
        `★★ 占位符不许当证据通过（实际：${JSON.stringify(copied?.message ?? copied)}）`);
    const message = String(copied?.message ?? '');
    assert.match(message, /占位符/u, `★★ 理由要认出「这是占位符」（实际：${message}）`);
    assert.match(message, /宿主能自己核对/u, `★★ 理由要教「换成一条宿主能自己核对的断言」（实际：${message}）`);
    assert.doesNotMatch(message, /shell 元字符/u,
        `★★ 理由不许再拿「shell 元字符」搪塞（指错方向）（实际：${message}）`);
    // ★ 换成一条**真**断言 ⇒ 同样的调用就能成（槽位是给人填的，不是死的）。
    const filled = await call('goal_milestone', { ...args, evidence: 'node --test test/goal-item.test.mjs' });
    assert.equal(filled?.ok, true,
        `★★ 换成一条真证据后必须能成（实际：${JSON.stringify(filled?.message ?? filled)}）`);
});
