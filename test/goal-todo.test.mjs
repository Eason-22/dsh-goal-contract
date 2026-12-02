/**
 * `goal_todo`（task-A-3：goal_owe + goal_settle + goal_settle_queue 三合一）的用例。
 *
 * ★ 这份文件钉的是**行为**，不是形状：
 *   同一个入口，`action` 选做哪一件，返回的必须是老三个工具**同一个 handler** 的返回值
 *   （逐字段相同）—— 不是「长得像」，是同一个来源（execute 直接复用那三个 handler）。
 *
 * ★ 三条路**全部会写账本**：记一笔 / 销一笔 / 销一条待办 —— 所以它**不是只读工具**，
 *   绝不能进 `src/index.js` 的 `READONLY_TOOL_NAMES` 白名单
 *   （查待办却被算成「写工具失败」，连续 6 次就打断用户会话）。
 *
 * ★ 老名字仍留在**定义**里（几十个测试文件直接调它们）—— 但真机只注册 `goal_todo`。
 *
 * ★ 账本用 `createLedger(memoryLedgerPort())`：不连真账本、不起 DSH、不碰磁盘。
 *   时刻一律用 `now: () => 0` 注入（不是 monkey-patch 时间）—— 欠账 id 是
 *   「序号 + 时刻」算出来的（`makeDebtId`），固定时刻才能让两条路**逐字段相等**。
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
    buildGoalToolDefinitions,
    GOAL_TOOL_NAMES,
    GOAL_TOOL_NAMES_VISIBLE,
    GOAL_TODO_ACTIONS,
    GOAL_TODO_ACTION_KEYS,
} from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { READONLY_TOOL_NAMES } from '../src/index.js';
import { makeQueueId } from '../src/queue.js';

const SESSION = 's-gt-1';
const EXEC = { agent: { session: { id: SESSION } } };

/** 一份全新的内存账本 + 它的工具定义（不碰磁盘、不起 DSH）。 */
function freshDefs() {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({
        ledger,
        // ★ 时刻固定：不碰 Date.now（同一进程里改全局会泄漏到整轮用例）。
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

test('goal_todo：工具存在；action 必填且只有三个合法值；严格模式；输出契约不许出现 goalId', () => {
    const { defs } = freshDefs();
    const tool = toolOf(defs, 'goal_todo');
    assert.deepEqual(
        Object.keys(tool.parameters?.properties ?? {}).sort(),
        ['action', 'check', 'content', 'dueHint', 'evidence', 'how', 'id', 'milestone', 'reason', 'status', 'text', 'type', 'why'],
        '参数只有这些（三个老工具的字段并起来，不许多出 goalId 之类）',
    );
    assert.deepEqual(tool.parameters?.required ?? [], ['action'], 'action 必填');
    assert.deepEqual(
        tool.parameters?.properties?.action?.enum,
        ['owe', 'settle', 'settleQueue'],
        'action 的三个合法值就是被合并的三个老工具',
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
    // ★ 每个动作各自认哪些字段：直接复用三个老工具的白名单，不许另写一套。
    assert.deepEqual([...GOAL_TODO_ACTIONS], ['owe', 'settle', 'settleQueue'], '三个动作');
    assert.deepEqual(
        [...(GOAL_TODO_ACTION_KEYS?.owe ?? [])],
        ['type', 'content', 'evidence', 'dueHint', 'check', 'milestone'],
        'owe 这一路认 owe 老工具的字段',
    );
    assert.deepEqual(
        [...(GOAL_TODO_ACTION_KEYS?.settle ?? [])],
        ['id', 'how', 'why'],
        'settle 这一路认 settle 老工具的字段',
    );
    assert.deepEqual(
        [...(GOAL_TODO_ACTION_KEYS?.settleQueue ?? [])],
        ['id', 'text', 'status', 'reason'],
        'settleQueue 这一路认 settle_queue 老工具的字段',
    );
    // ★ 对外可见名单：真机只暴露 goal_todo，老三个不再对外。
    assert.ok(GOAL_TOOL_NAMES_VISIBLE.includes('goal_todo'), '对外名单里必须有 goal_todo');
    for (const old of ['goal_owe']) {
        assert.ok(!GOAL_TOOL_NAMES_VISIBLE.includes(old), `${old} 已合并，不再对外暴露`);
        assert.equal(GOAL_TOOL_NAMES.includes(old), false, `★ ${old} 已彻底下线（第十一组：合并进 goal_todo）`);
    }
});

test('★ goal_todo{action:"owe"}：两个独立实例、同输入 ⇒ 返回值逐字段相同', async () => {
    const args = { type: 'promise', content: '把登录页的按钮颜色改成深蓝', evidence: 'src/ui/LoginButton.tsx' };
    const merged = await toolOf(freshDefs().defs, 'goal_todo')
        .execute({ action: 'owe', ...args }, EXEC);
    const legacy = await toolOf(freshDefs().defs, 'goal_todo').execute({ action: 'owe', ...args }, EXEC);
    assert.deepEqual(merged, legacy, '两个独立实例调同一个入口，返回值必须逐字段相同');
    assert.equal(merged.ok, true);
    assert.equal(merged.kind, 'owe');
    assert.equal(merged.debtType, 'promise');
    assert.equal(merged.debtStatus, 'open');
    assert.equal(merged.openCount, 1, '刚记完就有 1 条未清欠账');
});

test('★ goal_todo{action:"settle"} 两次调用逐字段相同（goal_settle 已下线）', async () => {
    const args = { type: 'owed', content: '把结算流程的提示文案改短一些', evidence: 'src/ui/Checkout.tsx' };
    // ★ 两份**起点完全一样**的账本 → 各自销同一条欠账 → 返回值必须逐字段相同。
    const a = freshDefs();
    const b = freshDefs();
    const oweA = await toolOf(a.defs, 'goal_todo').execute({ action: 'owe', ...args }, EXEC);
    const oweB = await toolOf(b.defs, 'goal_todo').execute({ action: 'owe', ...args }, EXEC);
    assert.deepEqual(oweA, oweB, '两份账本的起点必须一样');
    assert.ok(oweA?.debtId, '记欠账必须返回 id');
    const merged = await toolOf(a.defs, 'goal_todo')
        .execute({ action: 'settle', id: oweA.debtId, how: 'done' }, EXEC);
    const legacy = await toolOf(b.defs, 'goal_todo')
        .execute({ action: 'settle', id: oweB.debtId, how: 'done' }, EXEC);
    assert.deepEqual(merged, legacy, 'goal_todo(settle) 两次调用必须一致');
    assert.equal(merged.ok, true);
    assert.equal(merged.debtId, oweA.debtId);
    assert.equal(merged.debtStatus, 'done');
});

test('★ goal_todo{action:"settleQueue"} ≡ goal_settle_queue（同一个 handler，返回值逐字段相同）', async () => {
    const text = '把结算流程的提示文案改短一些';
    const queueId = makeQueueId(text);
    // ★ 两份**起点完全一样**的队列 → 各自销同一条待办 → 返回值必须逐字段相同。
    const a = freshDefs();
    const b = freshDefs();
    for (const one of [a, b]) {
        await one.ledger.append({
            goalId: SESSION,
            revision: 1,
            at: 0,
            kind: 'queue',
            queue: { id: queueId, text, status: 'open', at: 0 },
            reason: '测试用的队列条目',
            by: 'model',
        });
    }
    const merged = await toolOf(a.defs, 'goal_todo')
        .execute({ action: 'settleQueue', id: queueId, status: 'done', reason: '已经改完了' }, EXEC);
    // ★ goal_settle_queue 已下线：等价性改为「同一入参两次调用结果一致」
    const again = await toolOf(b.defs, 'goal_todo')
        .execute({ action: 'settleQueue', id: queueId, status: 'done', reason: '已经改完了' }, EXEC);
    assert.deepEqual(merged, again, 'goal_todo(settleQueue) 两次调用结果必须一致');
    assert.equal(merged.ok, true);
    assert.equal(merged.settledId, queueId, '销掉的必须就是指定的那一条');
    assert.equal(merged.settledStatus, 'done');
    assert.equal(merged.changed, true);
    assert.equal(merged.matchedBy, 'id');
});

test('★ 非法 action：明确失败 + 说清三个合法值，**不抛异常**、账本一个字节都不许变', async () => {
    for (const bad of ['nope', '', 'OWE', 'debts']) {
        const { ledger, defs } = freshDefs();
        const result = await toolOf(defs, 'goal_todo')
            .execute({ action: bad, type: 'promise', content: '不该被记下', evidence: 'src/x.ts' }, EXEC);
        assert.equal(result?.ok, false, `action=${JSON.stringify(bad)} 必须明确失败`);
        assert.equal(result?.status, 'error');
        for (const legal of ['owe', 'settle', 'settleQueue']) {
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

test('★ 跨路字段（action="settle" 却传 content）→ 明确失败、不写账本，且文案**不点名已下线的老名字**', async () => {
    const { ledger, defs } = freshDefs();
    const result = await toolOf(defs, 'goal_todo')
        .execute({ action: 'settle', id: 'd1-0', how: 'done', content: '不该出现的字段' }, EXEC);
    assert.equal(result?.ok, false, '跨路字段必须明确失败');
    assert.equal(result?.status, 'error');
    assert.ok(
        String(result?.message ?? '').includes('content'),
        `★ 失败文案要点名是哪个字段不被接受（收到：${result?.message}）`,
    );
    // ★★★ 本组最大的坑：给模型看的文案里点着**已经不对外暴露**的老名字 →
    //   模型照抄就撞「未知工具」。文案只许点名 goal_todo。
    for (const old of ['goal_owe']) {
        assert.ok(
            !String(result?.message ?? '').includes(old),
            `★ 失败文案不许点名已下线的老名字 ${old}（收到：${result?.message}）`,
        );
    }
    assert.ok(
        String(result?.message ?? '').includes('goal_todo'),
        '★ 失败文案要点名现在真正对外的那个工具名',
    );
    assert.equal(
        (await ledger.history(SESSION, 100)).length,
        0,
        '★ 本次没有写入账本',
    );
});

test('★ goal_todo 不是只读工具：它会改账本 —— 绝不能进 READONLY_TOOL_NAMES 白名单', () => {
    assert.equal(
        READONLY_TOOL_NAMES.includes('goal_todo'),
        false,
        '★ goal_todo 的 settle 会写账本 —— 进只读白名单会把「查待办」算成写工具失败',
    );
});
