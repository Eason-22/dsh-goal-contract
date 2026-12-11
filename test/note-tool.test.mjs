/**
 * ★★★ v5（0.5.0）/ P3-1：`note`（未完结事项：add / list / settle）的用例。
 *
 * ★ 这个文件的前身是 `goal-todo.test.mjs`（老 `goal_todo` = goal_owe + goal_settle +
 *   goal_settle_queue 三合一）。老工具随 8 个老定义一起下线 ⇒ 本文件按**新协议**重写：
 *   · `goal_todo(action:"owe")`       → `goal_note(action:"add")`（记一条未完结事项）
 *   · `goal_todo(action:"settle")`    → `goal_note(action:"settle")`（销掉那一条）
 *   · `goal_todo(action:"settleQueue")` → **下线**（归位表：note.settle 本来就按 id 销）
 *
 * ★ 两条路**全部会写账本**：记一条 / 销一条 —— 所以它**不是只读工具**，
 *   绝不能进 `src/index.js` 的 `READONLY_TOOL_NAMES` 白名单
 *   （查清单却被算成「写工具失败」，连续 6 次就打断用户会话）。
 *
 * ★ 账本用 `createLedger(memoryLedgerPort())`：不连真账本、不起 DSH、不碰磁盘。
 *   时刻一律用 `now: () => 0` 注入（不是 monkey-patch 时间）—— note 的 id 与指纹
 *   要能复算，固定时刻才能让两条路**逐字段相等**。
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
    buildGoalToolDefinitions,
    GOAL_TOOL_NAMES,
    GOAL_TOOL_NAMES_VISIBLE,
    NOTE_ACTIONS,
    NOTE_ACTION_KEYS,
} from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { READONLY_TOOL_NAMES } from '../src/index.js';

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

test('note：工具存在；action 必填且只有三个合法值；严格模式；输出契约必须声明 goalId', () => {
    const { defs } = freshDefs();
    const tool = toolOf(defs, 'goal_note');
    assert.ok(tool, 'note 必须在工具表里');
    // ★ action 必填 + 只有三个合法值（add / list / settle）。
    const actions = tool.parameters?.properties?.action?.enum ?? [];
    assert.deepEqual([...actions].sort(), ['add', 'list', 'settle'], 'note 只有三个动作');
    assert.deepEqual([...NOTE_ACTIONS].sort(), ['add', 'list', 'settle'], 'NOTE_ACTIONS 一致');
    // ★ 严格模式：多写一个字段就当场失败（宿主按 additionalProperties 判）。
    assert.equal(tool.parameters?.additionalProperties, false, '输入契约必须是严格模式');
    // ★ 每个动作各自认哪些字段（白名单外的键一律拒）。
    assert.deepEqual([...NOTE_ACTION_KEYS.add].sort(), ['cue', 'source', 'text'], 'add 的字段表');
    assert.deepEqual([...NOTE_ACTION_KEYS.settle].sort(), ['id', 'reason', 'status'], 'settle 的字段表');
    // ★★★ t191（R4）：**输出契约要声明 goalId** —— 返回值每次都带它（审计事实）⇒
    //   产出键 ↔ schema 必须对齐（口径翻转 = 变严，不是放松）。
    //   ★ **输入**参数里仍然不许出现 goalId（目标永远跟会话走，模型不能指定目标）。
    assert.equal(
        Object.prototype.hasOwnProperty.call(tool.output?.schema?.properties ?? {}, 'goalId'),
        true,
        '★★ 输出契约必须声明 goalId（t191 R4：返回值每次都带它）',
    );
    // ★ 对外可见名单：真机只暴露 note，老名字不再对外。
    assert.ok(GOAL_TOOL_NAMES_VISIBLE.includes('goal_note'), '对外名单里必须有 note');
    for (const old of ['goal_owe', 'goal_settle', 'goal_settle_queue', 'goal_todo']) {
        assert.ok(!GOAL_TOOL_NAMES_VISIBLE.includes(old), `${old} 已合并进 note，不再对外暴露`);
        assert.equal(GOAL_TOOL_NAMES.includes(old), false, `★ ${old} 已彻底下线（归位到 note）`);
    }
});

test('★ note{action:"add"}：两个独立实例、同输入 ⇒ 返回值逐字段相同', async () => {
    const args = { text: '把登录页的按钮颜色改成深蓝', cue: { paths: ['src/ui/LoginButton.tsx'] } };
    const merged = await toolOf(freshDefs().defs, 'goal_note')
        .execute({ action: 'add', ...args }, EXEC);
    const legacy = await toolOf(freshDefs().defs, 'goal_note').execute({ action: 'add', ...args }, EXEC);
    assert.deepEqual(merged, legacy, '两个独立实例调同一个入口，返回值必须逐字段相同');
    assert.equal(merged.ok, true);
    assert.equal(merged.status, 'note_added', '★ 回执状态是 note_added（总纲 §4.4.1）');
    assert.equal(merged.noteStatus, 'open');
    assert.equal(merged.openCount, 1, '刚记完就有 1 条未结');
    assert.ok(merged.noteId, '要给出那条 note 的 id');
});

test('★ note{action:"settle"} 两次调用逐字段相同（按 id 销那一条）', async () => {
    const args = { text: '把结算流程的提示文案改短一些', cue: { paths: ['src/ui/Checkout.tsx'] } };
    // ★ 两份**起点完全一样**的账本 → 各自销同一条 note → 返回值必须逐字段相同。
    const a = freshDefs();
    const b = freshDefs();
    const addedA = await toolOf(a.defs, 'goal_note').execute({ action: 'add', ...args }, EXEC);
    const addedB = await toolOf(b.defs, 'goal_note').execute({ action: 'add', ...args }, EXEC);
    assert.deepEqual(addedA, addedB, '两份账本的起点必须一样');
    assert.ok(addedA?.noteId, '记一条必须返回 id');
    const merged = await toolOf(a.defs, 'goal_note')
        .execute({ action: 'settle', id: addedA.noteId, status: 'done', reason: '已经改完了' }, EXEC);
    const legacy = await toolOf(b.defs, 'goal_note')
        .execute({ action: 'settle', id: addedB.noteId, status: 'done', reason: '已经改完了' }, EXEC);
    assert.deepEqual(merged, legacy, 'note(settle) 两次调用必须一致');
    assert.equal(merged.ok, true);
    assert.equal(merged.status, 'ok');
    assert.equal(merged.noteStatus, 'done', '销掉之后那条 note 的状态是 done');
    assert.equal(merged.noteId, addedA.noteId, '销掉的必须就是指定的那一条');
    assert.equal(merged.openCount, 0, '销掉之后未结数归零');
});

test('★ 老 settleQueue 那条路已下线：goal_note(action:"settle") 按 id 销就够了', () => {
    // ★ 归位表：goal_todo(settleQueue) → note(settle)（**少一个入口** —— note 的 settle 本来就按 id 销）。
    assert.ok(!NOTE_ACTIONS.includes('settleQueue'), '★ note 不许再暴露 settleQueue');
    assert.equal(
        NOTE_ACTION_KEYS.settle.includes('text'),
        false,
        '★ settle 只按 id + status + reason 销（不许再认正文 —— 正文是 add 那条路的字段）',
    );
});

test('★ 非法 action：明确失败 + 说清三个合法值，**不抛异常**、账本一个字节都不许变', async () => {
    for (const bad of ['nope', '', 'ADD', 'debts']) {
        const { ledger, defs } = freshDefs();
        const result = await toolOf(defs, 'goal_note')
            .execute({ action: bad, text: '不该被记下', cue: { keywords: ['不该'] } }, EXEC);
        assert.equal(result?.ok, false, `action=${JSON.stringify(bad)} 必须明确失败`);
        assert.equal(result?.status, 'error');
        for (const legal of ['add', 'list', 'settle']) {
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

test('★ 跨路字段（action="settle" 却传 text）→ 明确失败、不写账本，且文案**不点名已下线的老名字**', async () => {
    const { ledger, defs } = freshDefs();
    const result = await toolOf(defs, 'goal_note')
        .execute({ action: 'settle', id: 'n01', status: 'done', text: '不该出现的字段' }, EXEC);
    assert.equal(result?.ok, false, '跨路字段必须明确失败');
    assert.equal(result?.status, 'error');
    assert.ok(
        String(result?.message ?? '').includes('text'),
        `★ 失败文案要点名是哪个字段不被接受（收到：${result?.message}）`,
    );
    // ★★★ 本组最大的坑：给模型看的文案里点着**已经不对外暴露**的老名字 →
    //   模型照抄就撞「未知工具」。文案只许点名 note。
    for (const old of ['goal_owe', 'goal_settle', 'goal_todo']) {
        assert.ok(
            !String(result?.message ?? '').includes(old),
            `★ 失败文案不许点名已下线的老名字 ${old}（收到：${result?.message}）`,
        );
    }
    assert.ok(
        String(result?.message ?? '').includes('goal_note'),
        '★ 失败文案要点名现在真正对外的那个工具名',
    );
    assert.equal(
        (await ledger.history(SESSION, 100)).length,
        0,
        '★ 本次没有写入账本',
    );
});

test('★ note 不是只读工具：它会改账本 —— 绝不能进 READONLY_TOOL_NAMES 白名单', () => {
    assert.equal(
        READONLY_TOOL_NAMES.includes('goal_note'),
        false,
        '★ note 的 add / settle 会写账本 —— 进只读白名单会把「记一条」算成写工具失败',
    );
});
