/**
 * 投影的**可见水位闸**与**回包裁剪**（T1）。
 *
 * ★ 为什么要有这一份：
 *   面板原来靠 `turn/end` **无条件** bump `refreshSeq` ⇒ **每轮都刷一遍面板**
 *   （真机：绝大多数轮次面板上一个字都没变 ⇒ 白刷、白重取 5MB 状态）。
 *   ⇒ 现在改成「**面板可见数据真的变了才刷新**」：
 *     判据 = `lastVisibleAtOf(sessionId) > state.visibleAt`；
 *     没变 ⇒ **原样返回同一个 state 引用**（官方硬要求：零下游开销）。
 *
 * ★ 最要紧的断言用 `assert.strictEqual(next, state)`（**引用**相等）——
 *   `deepEqual` 只会比内容，`{ ...state }` 的内容跟 `state` 一模一样 ⇒ 照样绿。
 *
 * ★ 另外钉住两件事：
 *   ① stateVersion 3 → 4（状态形状变了：多 `sessionId` / `visibleAt`）——
 *      **老检查点行不许把插件搞炸**（版本不符由宿主重折，不许抛错）。
 *   ② 状态回包只发**最近 200 条**（`entryTotal` / `entriesTruncated` 一起给），
 *      但**派生字段（rounds / card / queue / waived / blocks）按全量算**。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
    GOAL_CONTRACT_STATE_VERSION,
    createGoalContractProjectionDefinition,
    createGoalContractStatePayloadReader,
} from '../src/projection.js';
import { PANEL_ENTRY_LIMIT } from '../src/ledger.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/projection-visible-watermark.test.mjs' });

// ── ① init：sessionId + visibleAt ───────────────────────────────────────────

test('★ T1 投影 init：写出 sessionId 与 visibleAt:0', () => {
    const definition = createGoalContractProjectionDefinition();
    const state = definition.init({ id: 's1' }, 0);
    assert.strictEqual(state.sessionId, 's1', '★ init 要记住这个会话是谁（可见水位按会话问账本）');
    assert.strictEqual(state.visibleAt, 0, '★ 初始水位是 0（还没刷过任何可见数据）');
    assert.strictEqual(state.refreshSeq, 0, '★ 初始刷新信号是 0');
    assert.strictEqual(state.payload, null, '★ 还没有任何事件 ⇒ payload 为 null');
    assert.deepEqual(state.pending, [], '★ 待答清单为空');
    assert.deepEqual(state.goalCallIds, [], '★ 配对表为空');

    const noHeader = definition.init({}, 0);
    assert.strictEqual(noHeader.sessionId, '', '★ header 里没有 id ⇒ 空串（不许抛）');
    assert.strictEqual(noHeader.visibleAt, 0, '★ visibleAt 仍然是 0');
});

// ── ② turn/end：没变 ⇒ 同一个引用；变了 ⇒ 才刷新 ───────────────────────────

test('★ T1 turn/end：**可见数据没变** ⇒ 原样返回**同一个 state 引用**（不刷新）', () => {
    // ★★ t12：要验「没变」必须给一个**读得到**的水位，且它与 state.visibleAt 相等。
    //   （旧写法 `lastVisibleAtOf: () => 0` 在新口径下算「读不到」⇒ 那是 W1/W2 的 fail-open 分支，
    //    见下面那条用例 —— 别再用 0 冒充「没变化」。）
    const definition = createGoalContractProjectionDefinition({ lastVisibleAtOf: () => 5000 });
    const before = { ...definition.init({ id: 's1' }, 0), visibleAt: 5000 };
    const after = definition.apply(before, { type: 'turn/end', data: { turn: 1 } });
    assert.strictEqual(after, before, '★★ 必须返回同一个引用（零下游开销）');
    assert.strictEqual(after.refreshSeq, 0, '★ 刷新信号不许被推');
    assert.strictEqual(after.visibleAt, 5000, '★ 水位不许动');
});

test('★★★ W1/W2（t12 修正）：水位读不到（**无 sessionId** / reader **抛错**）⇒ turn/end 必须 bump', () => {
    // ★ 修的病：旧实现把「读不到」当 0 ⇒ `0 > visibleAt` 恒假 ⇒ **永不刷新**，
    //   与注释写的 fail-open 正好相反。探针实测：老 ver=3 状态没有 sessionId 时，
    //   真实水位 6000 却 sameRef=true、refreshSeq 不涨 ⇒ 面板自动刷新**静默停掉**。
    // ① 老状态：没有 sessionId（ver=3 检查点形状）。
    const legacyDefinition = createGoalContractProjectionDefinition({ lastVisibleAtOf: () => 6000 });
    const legacy = { payload: null, pending: [], refreshSeq: 3, goalCallIds: [] };
    const afterLegacy = legacyDefinition.apply(legacy, { type: 'turn/end', data: {} });
    assert.notStrictEqual(afterLegacy, legacy, '★★ 无 sessionId ⇒ 不许返回同一个引用（那等于静默停刷）');
    assert.strictEqual(afterLegacy.refreshSeq, 4, '★★ 无 sessionId ⇒ 必须 bump 刷新信号');
    assert.strictEqual(afterLegacy.visibleAt, 0, '★★ 水位归零（下一次真读数能触发刷新）');

    // ② reader 抛错（账本还没建好）。
    const throwingDefinition = createGoalContractProjectionDefinition({
        lastVisibleAtOf: () => { throw new Error('账本还没建好'); },
    });
    const before = throwingDefinition.init({ id: 's1' }, 0);
    const afterThrow = throwingDefinition.apply(before, { type: 'turn/end', data: {} });
    assert.notStrictEqual(afterThrow, before, '★★ reader 抛错 ⇒ 不许返回同一个引用');
    assert.strictEqual(afterThrow.refreshSeq, 1, '★★ reader 抛错 ⇒ 必须 bump（多刷一次是安全方向）');
    assert.strictEqual(afterThrow.visibleAt, 0, '★ 水位归零');

    // ③ 水位倒退（换会话 / 账本被重写）也当「变了」—— 否则新读数永远不大于旧水位。
    const def3 = createGoalContractProjectionDefinition({ lastVisibleAtOf: () => 4000 });
    const drifted = { ...def3.init({ id: 's1' }, 0), visibleAt: 6000, refreshSeq: 2 };
    const afterDrift = def3.apply(drifted, { type: 'turn/end', data: {} });
    assert.strictEqual(afterDrift.refreshSeq, 3, '★★ 水位倒退 ⇒ 也要刷（否则面板再也不刷）');
    assert.strictEqual(afterDrift.visibleAt, 4000, '★ 水位跟到新读数');
});

test('★ T1 turn/end：**可见数据变了** ⇒ refreshSeq +1 且 visibleAt 推到新水位', () => {
    const definition = createGoalContractProjectionDefinition({ lastVisibleAtOf: () => 5000 });
    const before = definition.init({ id: 's1' }, 0);
    const after = definition.apply(before, { type: 'turn/end', data: { turn: 1 } });
    assert.notStrictEqual(after, before, '★ 必须返回新状态');
    assert.strictEqual(after.refreshSeq, before.refreshSeq + 1, '★★ 可见数据变了 ⇒ 刷新信号 +1');
    assert.strictEqual(after.visibleAt, 5000, '★★ 水位要推到新的可见时刻');
    assert.strictEqual(after.sessionId, 's1', '★ 会话 id 不许丢');
});

test('★ T1 turn/end：同一个水位**不重复刷**（第二次还是同一个引用）', () => {
    const definition = createGoalContractProjectionDefinition({ lastVisibleAtOf: () => 5000 });
    const first = definition.apply(definition.init({ id: 's1' }, 0), { type: 'turn/end', data: {} });
    assert.strictEqual(first.refreshSeq, 1, '★ 第一轮刷了一次');
    const second = definition.apply(first, { type: 'turn/end', data: {} });
    assert.strictEqual(second, first, '★★ 水位没动 ⇒ 第二个引用（不重复刷）');
    assert.strictEqual(second.refreshSeq, 1, '★ 刷新信号不许继续涨');
});

test('★ T1 turn/end：水位按**会话 id**问账本（问的必须是 state.sessionId）', () => {
    const asked = [];
    const definition = createGoalContractProjectionDefinition({
        lastVisibleAtOf: (sessionId) => {
            asked.push(sessionId);
            return 9000;
        },
    });
    definition.apply(definition.init({ id: 'session-abc' }, 0), { type: 'turn/end', data: {} });
    assert.deepEqual(asked, ['session-abc'], '★ 必须拿这个会话的 id 去问可见水位');
});

test('★ T1 turn/end：取水位**抛错** ⇒ 不崩、**多刷一次**（fail-open）', () => {
    // ★★ t12（W2）：口径反过来了 —— 读不到水位要**多刷一次**，不是「不刷」。
    //   （「静默不刷」= 面板自动刷新停掉，比多付一次构建糟得多。）
    const definition = createGoalContractProjectionDefinition({
        lastVisibleAtOf: () => { throw new Error('账本还没建好'); },
    });
    const before = definition.init({ id: 's1' }, 0);
    const after = definition.apply(before, { type: 'turn/end', data: {} });
    assert.notStrictEqual(after, before, '★★ 取不到水位 ⇒ 必须换新引用（fail-open）');
    assert.strictEqual(after.refreshSeq, 1, '★★ 取不到水位 ⇒ 照样 bump（不许静默停刷）');
});

test('★ T1 turn/end：老状态（没有 sessionId / visibleAt 的 ver=3 检查点）⇒ 不炸', () => {
    const definition = createGoalContractProjectionDefinition({ lastVisibleAtOf: () => 7777 });
    // ★ ver=3 的检查点行形状（没有 sessionId / visibleAt）——宿主按版本不符重折，
    //   但插件这一侧拿到这种状态时**不许抛**。
    const legacy = { payload: null, pending: [], refreshSeq: 3, goalCallIds: [] };
    const after = definition.apply(legacy, { type: 'turn/end', data: {} });
    assert.strictEqual(after.refreshSeq, 4, '★ 老状态没有 sessionId ⇒ 读不到水位 ⇒ 照样刷（W1）');
    // ★★ t12（W1）：没有 sessionId 时**问不了账本**，真实水位 7777 读不到 ⇒ 水位归零
    //   （不是「推到 7777」—— 那是旧实现按 0 比较之后的错误预期）。
    assert.strictEqual(after.visibleAt, 0, '★ 读不到水位 ⇒ visibleAt 归零（下一次真读数能触发刷新）');
});

// ── ③ stateVersion 3 → 4 ───────────────────────────────────────────────────

test('★ T1 stateVersion = 4（状态形状变了：多 sessionId / visibleAt）', () => {
    const definition = createGoalContractProjectionDefinition();
    assert.strictEqual(definition.stateVersion, 4, '★ stateVersion 必须是 4');
    assert.strictEqual(definition.stateVersion, GOAL_CONTRACT_STATE_VERSION, '★ 与导出的常量一致');
});

test('★ T1 stateSchema：老检查点行（ver=3 形状）**解析得过**（不许抛）', () => {
    const definition = createGoalContractProjectionDefinition();
    const legacyRow = { payload: null, pending: [], refreshSeq: 3, goalCallIds: [] };
    let parsed = null;
    assert.doesNotThrow(() => { parsed = definition.stateSchema.parse(legacyRow); }, '★ 老检查点行不许把插件搞炸');
    assert.ok(parsed && typeof parsed === 'object', '★ 解析结果仍是对象');
    assert.strictEqual(parsed.refreshSeq, 3, '★ 老行里的 refreshSeq 得留得住');
});

test('★ T1 stateSchema：新形状（带 sessionId / visibleAt）**两个字段都留得住**', () => {
    const definition = createGoalContractProjectionDefinition();
    const row = { payload: null, pending: [], refreshSeq: 1, goalCallIds: [], sessionId: 's1', visibleAt: 42 };
    const parsed = definition.stateSchema.parse(row);
    assert.strictEqual(parsed.sessionId, 's1', '★ sessionId 不能被 schema 吃掉');
    assert.strictEqual(parsed.visibleAt, 42, '★ visibleAt 不能被 schema 吃掉');
});

// ── ④ 状态回包裁剪（entries 只发最近 200 条，派生按全量） ────────────────────

/** 造一个只够 readGoalContractState 用的假账本。 */
function fakeLedger(entries) {
    return {
        async read() { return { objective: '目标一', allow: [], deny: [], acceptance: [] }; },
        async history() { return [...entries]; },
        async currentRevision() { return 1; },
        async debts() { return []; },
    };
}

test('★ T1 状态回包：entries 只发最近 200 条，并带 entryTotal / entriesTruncated', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dsh-goal-projection-'));
    try {
        const entries = Array.from({ length: 250 }, (_, i) => ({
            kind: 'round',
            at: 1000 + i,
            intent: `第 ${i} 轮`,
            outcome: 'ok',
        }));
        const reader = createGoalContractStatePayloadReader({
            ledger: fakeLedger(entries),
            stateDir: dir,
        });
        const payload = await reader('s1');
        assert.strictEqual(payload.entries.length, PANEL_ENTRY_LIMIT, '★★ 只发最近 200 条');
        assert.strictEqual(payload.entryTotal, 250, '★ 全量条数要给出来（面板据此显示「共 250 条」）');
        assert.strictEqual(payload.entriesTruncated, true, '★ 要标明「裁过了」');
        // ★ 末尾是**最新**那条（账本是 append-only）。
        assert.strictEqual(payload.entries[payload.entries.length - 1].at, 1249, '★ 留的是最近那批');
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('★ T1 状态回包：派生字段（rounds 等）**按全量 entries 算**（不许跟着裁）', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dsh-goal-projection-'));
    try {
        const entries = Array.from({ length: 250 }, (_, i) => ({
            kind: 'round',
            at: 1000 + i,
            intent: `第 ${i} 轮`,
            outcome: 'ok',
        }));
        const reader = createGoalContractStatePayloadReader({
            ledger: fakeLedger(entries),
            stateDir: dir,
        });
        const payload = await reader('s1');
        assert.strictEqual(payload.entries.length, PANEL_ENTRY_LIMIT, '★ 回包只发 200 条');
        assert.strictEqual(payload.rounds.total, 250, '★★ 轮次总数按**全量**算（250 轮，不能少算）');
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('★ T1 状态回包：没超过上限时 ⇒ 原样给全量，entriesTruncated = false', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dsh-goal-projection-'));
    try {
        const entries = Array.from({ length: 3 }, (_, i) => ({ kind: 'declare', at: 1000 + i }));
        const reader = createGoalContractStatePayloadReader({
            ledger: fakeLedger(entries),
            stateDir: dir,
        });
        const payload = await reader('s1');
        assert.strictEqual(payload.entries.length, 3, '★ 没超上限 ⇒ 一条不少');
        assert.strictEqual(payload.entryTotal, 3, '★ 全量条数一致');
        assert.strictEqual(payload.entriesTruncated, false, '★ 没裁过');
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
