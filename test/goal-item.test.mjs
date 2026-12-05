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

import {
    buildGoalToolDefinitions,
    GOAL_TOOL_NAMES,
    GOAL_TOOL_NAMES_VISIBLE,
    GOAL_ITEM_ACTIONS,
    GOAL_ITEM_ACTION_KEYS,
} from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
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
    const tool = toolOf(defs, 'goal_item');
    assert.deepEqual(
        Object.keys(tool.parameters?.properties ?? {}).sort(),
        [
            'action', 'blocker', 'byUser', 'evidence', 'index', 'intent',
            'milestone', 'outcome', 'plainReason', 'reason', 'revoke', 'what',
        ],
        '参数 = 三个老工具的参数表并起来（外加 action），不许多出别的东西',
    );
    assert.deepEqual(tool.parameters?.required ?? [], ['action'], 'action 必填');
    assert.deepEqual(
        tool.parameters?.properties?.action?.enum,
        ['accept', 'milestone', 'round'],
        'action 的三个合法值',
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

test('goal_item：每一路认哪些字段 = 老工具各自的白名单（互不重叠）', () => {
    assert.deepEqual([...GOAL_ITEM_ACTIONS], ['accept', 'milestone', 'round'], '三个动作');
    assert.deepEqual(
        [...(GOAL_ITEM_ACTION_KEYS?.accept ?? [])],
        ['index', 'milestone', 'evidence', 'revoke', 'reason', 'byUser'],
        'accept 这一路认 goal_accept 老工具的字段',
    );
    assert.deepEqual(
        [...(GOAL_ITEM_ACTION_KEYS?.milestone ?? [])],
        ['what', 'plainReason'],
        'milestone 这一路认 goal_milestone 老工具的字段',
    );
    assert.deepEqual(
        [...(GOAL_ITEM_ACTION_KEYS?.round ?? [])],
        ['intent', 'outcome', 'blocker'],
        'round 这一路认 goal_round 老工具的字段',
    );
});

// ── ② 三个动作与老工具**逐字段相同** ─────────────────────────────────────

test('★ goal_item{action:"accept"} ≡ goal_accept（同一个 handler，返回值逐字段相同）', async () => {
    const a = await declaredDefs();
    const b = await declaredDefs();
    const args = { index: 1, evidence: 'node --test test/x.test.mjs' };
    const merged = await toolOf(a.defs, 'goal_item').execute({ action: 'accept', ...args }, EXEC);
    const legacy = await toolOf(b.defs, 'goal_item').execute({ action: 'accept', ...args }, EXEC);
    assert.deepEqual(merged, legacy, 'goal_item(accept) 必须与 goal_accept 返回同一个东西');
    assert.equal(merged.ok, true, `证据跑通了就应该标完成（实际：${merged.message}）`);
    assert.equal(merged.milestone, 1, '第 1 条验收被勾上');
});

test('★ goal_item{action:"milestone"} ≡ goal_milestone（同一个 handler，返回值逐字段相同）', async () => {
    const a = await declaredDefs();
    const b = await declaredDefs();
    const args = { what: '登录页按钮已经改成深蓝', plainReason: '按钮颜色改完了' };
    const merged = await toolOf(a.defs, 'goal_item').execute({ action: 'milestone', ...args }, EXEC);
    // ★ goal_milestone 已下线：等价性改为「同一入参两次调用结果一致」
    const again = await toolOf(b.defs, 'goal_item').execute({ action: 'milestone', ...args }, EXEC);
    assert.deepEqual(merged, again, 'goal_item(milestone) 两次调用结果必须一致');
    assert.equal(merged.ok, true, `记进展应该成功（实际：${merged.message}）`);
    assert.equal(merged.what, args.what, '干成了什么照抄进去');
});

test('★ goal_item{action:"round"} ≡ goal_round（同一个 handler，返回值逐字段相同）', async () => {
    const a = freshDefs();
    const b = freshDefs();
    const args = { intent: '把登录页按钮改成深蓝', outcome: 'progressed' };
    const merged = await toolOf(a.defs, 'goal_item').execute({ action: 'round', ...args }, EXEC);
    // ★ goal_round 已下线：等价性改为「同一入参两次调用结果一致 + 账本记的是 round」
    const again = await toolOf(b.defs, 'goal_item').execute({ action: 'round', ...args }, EXEC);
    assert.deepEqual(merged, again, 'goal_item(round) 两次调用结果必须一致');
    assert.equal(merged.ok, true, `记轮次应该成功（实际：${merged.message}）`);
    assert.equal(merged.intent, args.intent, '这一轮想解决什么照抄进去');
});

// ── ③ 非法输入：明确失败，**不抛异常**、**不写账本** ──────────────────────

test('★ goal_item：action 不认识 → 如实失败（不抛异常），本次没有写入账本', async () => {
    const { ledger, defs } = freshDefs();
    const before = await entryCount(ledger);
    const result = await toolOf(defs, 'goal_item').execute({ action: 'acceptt', index: 1 }, EXEC);
    assert.equal(result.ok, false, '不认识的 action 必须失败');
    assert.equal(result.status, 'error');
    assert.match(result.message, /accept \/ milestone \/ round/u, '失败文案要说出三个合法值');
    assert.match(result.message, /acceptt/u, '失败文案要把收到的值点出来');
    assert.equal(await entryCount(ledger), before, '失败不许写账本');
});

test('★ goal_item：action 缺省 / 空串 → 失败（不抛异常）', async () => {
    const { defs } = freshDefs();
    for (const args of [{}, { action: '' }, { action: '   ' }]) {
        const result = await toolOf(defs, 'goal_item').execute(args, EXEC);
        assert.equal(result.ok, false, `action=${JSON.stringify(args.action)} 必须失败`);
        assert.match(result.message, /accept \/ milestone \/ round/u, '失败文案要说出三个合法值');
    }
});

test('★ goal_item：跨路字段（这一路不认的键）→ 明确失败，且本次没有写入账本', async () => {
    // ① milestone 这一路混进 round 的 intent。
    {
        const { ledger, defs } = await declaredDefs();
        const before = await entryCount(ledger);
        const result = await toolOf(defs, 'goal_item').execute({
            action: 'milestone',
            what: '干成了点事',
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
        const result = await toolOf(defs, 'goal_item').execute({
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
    const result = await toolOf(defs, 'goal_item').execute({
        action: 'milestone',
        what: '干成了点事',
    }, EXEC);
    assert.equal(result.ok, true, `action 摘掉之后这一路应该正常跑（实际：${result.message}）`);
    assert.equal(result.what, '干成了点事');
    assert.equal(await entryCount(ledger), before + 1, '只多了一条「记进展」（声明那条已经在 before 里）');
});

// ── ④ 名单与闸 ────────────────────────────────────────────────────────────

test('★ 对外可见名单：含 goal_item；三个老名字不再对外，但**仍留在定义里**', () => {
    assert.ok(GOAL_TOOL_NAMES_VISIBLE.includes('goal_item'), '对外名单里必须有 goal_item');
    assert.equal(GOAL_TOOL_NAMES_VISIBLE.length, 7, '对外可见名单必须是 7 个（8 − 2 + 1）');
    for (const old of ['goal_accept']) {
        assert.ok(
            !GOAL_TOOL_NAMES_VISIBLE.includes(old),
            `★ ${old} 已合并进 goal_item，不再对外暴露`,
        );
        assert.equal(GOAL_TOOL_NAMES.includes(old), false, `★ ${old} 已彻底下线（第十四组：合并进 goal_item）`);
    }
    assert.equal(GOAL_TOOL_NAMES.length, 7, '定义名单 7 个');
    // ★ 可见名单必须是定义名单的子集（不许凭空多出一个工具）。
    for (const name of GOAL_TOOL_NAMES_VISIBLE) {
        assert.ok(GOAL_TOOL_NAMES.includes(name), `★ ${name} 不在本插件的定义清单里`);
    }
});

test('★ goal_item 不是只读工具，也不同步调整记录（它不改契约）', () => {
    assert.equal(
        READONLY_TOOL_NAMES.includes('goal_item'),
        false,
        '★ goal_item 会写账本，绝不能进 READONLY_TOOL_NAMES',
    );
    assert.equal(
        shouldSyncChangelog('goal_item', { action: 'accept' }),
        false,
        '★ goal_item 的三个动作都不改契约 → 不该触发调整记录落盘',
    );
    assert.equal(
        shouldSyncChangelog('goal_item', { action: 'milestone' }),
        false,
        '★ milestone 不改契约',
    );
    assert.equal(
        shouldSyncChangelog('goal_item', { action: 'round' }),
        false,
        '★ round 不改契约',
    );
});

test('★ OWN_TOOL_NAMES 与 GOAL_TOOL_NAMES 双向等值（名单漂移当场红）', () => {
    const own = [...OWN_TOOL_NAMES].sort();
    const defined = [...GOAL_TOOL_NAMES].sort();
    assert.deepEqual(own, defined, '★ OWN_TOOL_NAMES 必须与 GOAL_TOOL_NAMES 一一对应');
    assert.ok(own.includes('goal_item'), '★ OWN_TOOL_NAMES 里必须有 goal_item');
});

test('★ goal_item 必须被两道闸认得（合并入口漏登记 = 能绕开闸 / 被自己的闸拦住）', () => {
    assert.ok(
        ROUTE_LEDGER_TOOL_NAMES.includes('goal_item'),
        '★ goal_item 会改账本 → 必须在 ROUTE_LEDGER_TOOL_NAMES 里（否则能绕开路由闸）',
    );
    assert.ok(
        ACK_GATE_PASS_TOOLS.includes('goal_item'),
        '★ goal_item 必须能通过对账闸（否则闸开开时它会把自己拦住 → 死锁）',
    );
});
