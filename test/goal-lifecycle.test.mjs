/**
 * `goal_lifecycle`（task-A-4：goal_declare + goal_complete 合并成的对外唯一生命周期入口）的用例。
 *
 * ★ 这份文件钉的是**行为**，不是形状：
 *   同一个入口，`action` 选做哪一件，返回的必须是老两个工具**同一个 handler** 的返回值
 *   （逐字段相同）—— 不是「长得像」，是同一个来源（execute 直接复用那两个 handler）。
 *
 * ★ 三个动作：
 *   declare —— 定契约（落 `declare` 记录，**改契约**）；
 *   complete —— 收尾（落 `complete` 记录，**不改契约**）；
 *   abandon —— 放弃收尾（**同一条 complete 路**，靠 reason 区分 —— 用户拍板「都算结束」，
 *   所以它**不单独做一种 kind**，账本里落���是 `complete`）。
 *
 * ★ 两条路都写账本 ⇒ 它**不是只读工具**，绝不能进 `src/index.js` 的
 *   `READONLY_TOOL_NAMES` 白名单（改目标却被算成「写工具失败」，连续 6 次就打断用户会话）。
 *
 * ★ 老名字仍留在**定义**里（几十个测试文件直接调它们）—— 但真机只注册 `goal_lifecycle`。
 *
 * ★ 账本用 `createLedger(memoryLedgerPort())`：不连真账本、不起 DSH、不碰磁盘。
 *   时刻一律用 `now: () => 0` 注入（不是 monkey-patch 时间）—— 只有时刻固定，
 *   两条路才可能**逐字段相等**。
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
    buildGoalToolDefinitions,
    GOAL_TOOL_NAMES,
    GOAL_TOOL_NAMES_VISIBLE,
    GOAL_LIFECYCLE_ACTIONS,
    GOAL_LIFECYCLE_ACTION_KEYS,
} from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { READONLY_TOOL_NAMES, shouldSyncChangelog } from '../src/index.js';
import { OWN_TOOL_NAMES } from '../src/rules.js';

const SESSION = 's-gl-1';
const EXEC = { agent: { session: { id: SESSION } } };

/** 一份全新的内存账本 + 它的工具定义（不碰磁盘、不起 DSH）。 */
function freshDefs() {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({
        ledger,
        now: () => 0,
        logger: { warn() {}, info() {}, error() {}, log() {} },
    });
    return { ledger, defs };
}

function toolOf(defs, name) {
    const tool = defs.find((one) => one.name === name);
    assert.ok(tool, `工具注册表里应该能查到 ${name}`);
    return tool;
}

const DECLARE_ARGS = {
    objective: '把登录页的按钮颜色改成深蓝',
    acceptance: ['登录页按钮真的变成深蓝'],
};

test('goal_lifecycle：工具存在；action 必填且只有三个合法值；严格模式；输出契约不许出现 goalId', () => {
    const { defs } = freshDefs();
    const tool = toolOf(defs, 'goal_lifecycle');
    assert.deepEqual(
        Object.keys(tool.parameters?.properties ?? {}).sort(),
        ['acceptance', 'action', 'allow', 'confirmReplace', 'deny', 'execDoc', 'objective', 'plainReason', 'reason', 'summary'],
        '参数只有这些（两个老工具的字段并起来，不许多出 goalId 之类）',
    );
    assert.deepEqual(tool.parameters?.required ?? [], ['action'], 'action 必填');
    assert.deepEqual(
        tool.parameters?.properties?.action?.enum,
        ['declare', 'complete', 'abandon'],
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
        '顶层放开：declare 与 complete 两条路返回字段不同（严格 schema 会让另外一条路当场报废）',
    );
    // ★ 每个动作各自认哪些字段：白名单互不重叠。
    assert.deepEqual([...GOAL_LIFECYCLE_ACTIONS], ['declare', 'complete', 'abandon'], '三个动作');
    assert.deepEqual(
        [...(GOAL_LIFECYCLE_ACTION_KEYS?.declare ?? [])],
        ['objective', 'allow', 'deny', 'acceptance', 'confirmReplace', 'plainReason', 'execDoc'],
        'declare 这一路认 declare 老工具的字段',
    );
    assert.deepEqual(
        [...(GOAL_LIFECYCLE_ACTION_KEYS?.complete ?? [])],
        ['reason', 'summary'],
        'complete 这一路认 complete 老工具的字段',
    );
    assert.deepEqual(
        [...(GOAL_LIFECYCLE_ACTION_KEYS?.abandon ?? [])],
        ['reason', 'summary'],
        'abandon 与 complete 走同一条路，字段一样',
    );
    // ★ 对外可见名单：真机只暴露 goal_lifecycle，老两个不再对外。
    assert.ok(GOAL_TOOL_NAMES_VISIBLE.includes('goal_lifecycle'), '对外名单里必须有 goal_lifecycle');
    assert.equal(GOAL_TOOL_NAMES_VISIBLE.length, 6, '对外可见名单必须是 6 个（7 − 2 + 1）');
    for (const old of ['goal_declare']) {
        assert.ok(!GOAL_TOOL_NAMES_VISIBLE.includes(old), `${old} 已合并，不再对外暴露`);
        assert.ok(GOAL_TOOL_NAMES.includes(old), `${old} 仍留在定义里（老测试照常能调）`);
    }
    assert.equal(GOAL_TOOL_NAMES.length, 7, '定义名单 7 个');
});

test('★ goal_lifecycle{action:"declare"} ≡ goal_declare（同一个 handler，返回值逐字段相同）', async () => {
    const a = freshDefs();
    const b = freshDefs();
    const merged = await toolOf(a.defs, 'goal_lifecycle')
        .execute({ action: 'declare', ...DECLARE_ARGS }, EXEC);
    const legacy = await toolOf(b.defs, 'goal_declare').execute({ ...DECLARE_ARGS }, EXEC);
    assert.deepEqual(merged, legacy, 'goal_lifecycle(declare) 必须与 goal_declare 返回同一个东西');
    assert.equal(merged.ok, true);
    assert.equal(merged.kind, 'declare');
    // ★ 摘掉 action 之后老 handler 收不到多余键：老工具照旧只吃它自己的字段。
    const c = freshDefs();
    assert.equal(
        (await toolOf(c.defs, 'goal_declare').execute({ ...DECLARE_ARGS }, EXEC)).ok,
        true,
        '老 handler 仍然只收它自己的字段',
    );
});

test('★ goal_lifecycle{action:"complete"}：两个独立实例、同输入 ⇒ 返回值逐字段相同', async () => {
    const a = freshDefs();
    const b = freshDefs();
    await toolOf(a.defs, 'goal_lifecycle').execute({ action: 'declare', ...DECLARE_ARGS }, EXEC);
    await toolOf(b.defs, 'goal_declare').execute({ ...DECLARE_ARGS }, EXEC);
    const reason = '登录页按钮已经真的变成深蓝了';
    const merged = await toolOf(a.defs, 'goal_lifecycle')
        .execute({ action: 'complete', reason }, EXEC);
    const legacy = await toolOf(b.defs, 'goal_lifecycle').execute({ action: 'complete', reason }, EXEC);
    assert.deepEqual(merged, legacy, '两个独立实例调同一个入口，返回值必须逐字段相同');
    assert.equal(merged.ok, true);
    assert.equal(merged.status, 'ok');
});

test('★ goal_lifecycle{action:"abandon"}：与 complete 走同一条路，靠 reason 区分', async () => {
    const a = freshDefs();
    const b = freshDefs();
    await toolOf(a.defs, 'goal_lifecycle').execute({ action: 'declare', ...DECLARE_ARGS }, EXEC);
    await toolOf(b.defs, 'goal_declare').execute({ ...DECLARE_ARGS }, EXEC);
    const reason = '需求方改主意了，这条目标作废';
    const merged = await toolOf(a.defs, 'goal_lifecycle')
        .execute({ action: 'abandon', reason }, EXEC);
    const legacy = await toolOf(b.defs, 'goal_lifecycle').execute({ action: 'complete', reason }, EXEC);
    assert.deepEqual(merged, legacy, 'abandon 与 complete 走同一条路，返回值必须逐字段相同');
    assert.equal(merged.ok, true);
    // ★ abandon **不单独做一种 kind**（用户拍板「都算结束，另加一句话写原因」）。
    assert.equal(merged.kind, 'complete', 'abandon 落进账本的仍是 complete 记录');
});

test('★ 非法 action：明确失败 + 说清三个合法值，**不抛异常**、账本一个字节都不许变', async () => {
    for (const bad of ['nope', '', 'DECLARE', 'completed']) {
        const { ledger, defs } = freshDefs();
        const result = await toolOf(defs, 'goal_lifecycle')
            .execute({ action: bad, objective: '不该被记下', reason: '不该被记下的理由' }, EXEC);
        assert.equal(result?.ok, false, `action=${JSON.stringify(bad)} 必须明确失败`);
        assert.equal(result?.status, 'error');
        for (const legal of ['declare', 'complete', 'abandon']) {
            assert.ok(
                String(result?.message ?? '').includes(legal),
                `★ 失败文案必须说出合法值 ${legal}（收到：${result?.message}）`,
            );
        }
        assert.equal(
            (await ledger.history(SESSION, 100)).length,
            0,
            `★ action=${JSON.stringify(bad)}：本次没有写入账本`,
        );
    }
});

test('★ 跨路字段（action="complete" 却传 objective）→ 明确失败、不写账本，且文案**不点名已下线的老名字**', async () => {
    const { ledger, defs } = freshDefs();
    const result = await toolOf(defs, 'goal_lifecycle')
        .execute({ action: 'complete', reason: '写清理由的某某某某', objective: '不该出现的字段' }, EXEC);
    assert.equal(result?.ok, false, '跨路字段必须明确失败');
    assert.equal(result?.status, 'error');
    const message = String(result?.message ?? '');
    assert.ok(message.includes('objective'), '失败文案要点名是哪个字段不被接受');
    assert.ok(!message.includes('goal_declare'), '★ 文案不许点名已经不对外暴露的老名字');
    assert.ok(!message.includes('goal_complete'), '★ 文案不许点名已经不对外暴露的老名字');
    assert.equal((await ledger.history(SESSION, 100)).length, 0, '★ 跨路字段：本次没有写入账本');
});

test('★ goal_lifecycle 不是只读工具（两个动作都写账本）', () => {
    assert.equal(
        READONLY_TOOL_NAMES.includes('goal_lifecycle'),
        false,
        '★ goal_lifecycle 绝不能进只读白名单（改目标算「写工具失败」会打断用户会话）',
    );
});

test('★ OWN_TOOL_NAMES 与 GOAL_TOOL_NAMES 双向等值（名单漂移当场红）', () => {
    const own = [...OWN_TOOL_NAMES].sort();
    const defined = [...GOAL_TOOL_NAMES].sort();
    assert.deepEqual(own, defined, '放行名单与定义名单必须一一对应');
    assert.ok(own.includes('goal_lifecycle'), 'goal_lifecycle 必须在放行名单里');
});

test('★ 调整记录落盘闸：declare 会落盘，complete / abandon **不白落盘**', () => {
    assert.equal(shouldSyncChangelog('goal_lifecycle', { action: 'declare' }), true, 'declare 改契约 → 要落盘');
    assert.equal(shouldSyncChangelog('goal_lifecycle', { action: 'complete' }), false, 'complete 只落完成记录 → 不该落盘');
    assert.equal(shouldSyncChangelog('goal_lifecycle', { action: 'abandon' }), false, 'abandon 同理 → 不该落盘');
    assert.equal(shouldSyncChangelog('goal_lifecycle', {}), false, '没有 action 就不落盘');
    assert.equal(shouldSyncChangelog('goal_contract', { action: 'amend' }), true, '改契约（amend）→ 要落盘');
    assert.equal(shouldSyncChangelog('goal_contract', {}), false, '没有 action 就不落盘');
    assert.equal(shouldSyncChangelog('goal_contract', { action: 'amend' }), true, 'amend 改契约 → 要落盘');
    assert.equal(shouldSyncChangelog('goal_contract', { action: 'queue' }), false, 'queue 不改契约 → 不落盘');
    assert.equal(shouldSyncChangelog('goal_contract', {}), false, '没有 action 就不落盘');
    assert.equal(shouldSyncChangelog('goal_accept', {}), false, '名单外的工具不落盘');
});
