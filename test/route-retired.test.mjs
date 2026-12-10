/**
 * ★★★ v5（0.5.0）/ P3-1：**待处理路由的老工具动作已下线**（本文件替掉 4 个老文件）。
 *
 * ★ 前身：`settle-queue-tool.test.mjs` / `queue-fallback-similarity.test.mjs` /
 *   `queue-settle-fallback.test.mjs` / `queue-settle-noted.test.mjs` ——
 *   它们测的是老 `goal_route` / `goal_todo` 的**路由动作**
 *   （append / queue / skip / replace / reopen / settleQueue）**与老销账入口**。
 *
 * ★ v5 归位表（施工总纲 §4.6）：
 *   · `append`  → `goal_lifecycle(action:"amend")`（改目标）
 *   · `queue` / `skip` → `goal_note(action:"add")`（记成未完结事项）
 *   · `reopen`  → `goal_lifecycle(action:"amend")`（改那条的措辞）
 *   · `add`     → `goal_milestone(action:"add")`（新增一条里程碑）
 *   · `replace` → **下线**（没有等价动作）
 *   · `settleQueue` → **下线**（note 的 settle 本来就按 id 销）
 *
 *   ⇒ 路由动作**不再由模型调**；模型调了 goal.amend / note.add / milestone.add 之后，
 *   **运行时**就地清除待处理路由（接线在 src/index.js，行为用例在 test/goal-change-gate.test.mjs）。
 *
 * ★ **队列数据结构本身还在**（src/queue.js：待处理路由的账本与归约）——
 *   它的读侧覆盖在 `test/lane-queue-visible.test.mjs` / `test/queue-open-only.test.mjs` /
 *   `test/collectors.test.mjs`（那三个文件仍在跑，本轮不动）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { buildGoalToolDefinitions, GOAL_TOOL_NAMES_VISIBLE } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { makeQueueId, reduceQueueEntries } from '../src/queue.js';

const EXEC = { agent: { session: { id: 's-route-retired' } } };

/** 老路由动作清单（全部下线）。 */
const RETIRED_ROUTE_ACTIONS = Object.freeze([
    'append', 'queue', 'skip', 'replace', 'reopen', 'settleQueue',
]);

test('★ 老路由动作在 4 个工具里一个都不许再暴露', () => {
    const defs = buildGoalToolDefinitions({ ledger: createLedger(memoryLedgerPort()) });
    for (const tool of defs) {
        const actions = tool.parameters?.properties?.action?.enum ?? [];
        for (const retired of RETIRED_ROUTE_ACTIONS) {
            assert.ok(
                !actions.includes(retired),
                `★ ${tool.name} 不许再暴露 action:"${retired}"（已随 8 个老工具定义一起下线）`,
            );
        }
    }
});

test('★ 老路由动作调过去 ⇒ 当场明确失败（不抛异常、不写账本）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ ledger });
    for (const tool of defs) {
        for (const retired of RETIRED_ROUTE_ACTIONS) {
            const result = await tool.execute({ action: retired, reason: '这条路已经下线了' }, EXEC);
            assert.equal(result?.ok, false, `★ ${tool.name}(action:"${retired}") 必须明确失败`);
            assert.equal(result?.status, 'error');
        }
    }
    assert.equal((await ledger.history('s-route-retired', 100)).length, 0, '★ 本次没有写入账本');
});

test('★ 对外工具面仍然只有 4 个新名（老名字一个都不许回来）', () => {
    assert.deepEqual([...GOAL_TOOL_NAMES_VISIBLE].sort(), ['goal_ask', 'goal_lifecycle', 'goal_milestone', 'goal_note']);
});

test('★ 队列数据结构本身还在：一条 queue 条目从 open 走到 done（读侧不变）', () => {
    const id = makeQueueId('把结算流程的提示文案改短一些');
    const entries = [
        { at: 100, kind: 'queue', queue: { id, text: '把结算流程的提示文案改短一些', status: 'open', at: 100 } },
    ];
    const open = reduceQueueEntries(entries);
    assert.equal(open.length, 1, '★ open 那一条要看得见');
    assert.equal(open[0].id, id);
    const after = reduceQueueEntries([
        ...entries,
        {
            at: 200,
            kind: 'queue',
            // ★ 结算那条**也要带正文**（归约时正文为空的那条会被丢掉 —— 那正是「读侧不变」的含义）。
            queue: { id, text: '把结算流程的提示文案改短一些', status: 'done', at: 200 },
        },
    ]);
    assert.equal(after.length, 0, '★ 销掉之后 open 清单里不该再有它');
});
