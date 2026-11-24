/**
 * task-19：**验收结案**（kind=`acceptance-closed`）——底座那一半。
 *
 * 要修的真 bug（用户 2026-11-24 拍板）：
 *   `goal_route` 的 `replace` 只换目标陈述（objective），**不碰验收条目（acceptance）** ——
 *   换完目标后，旧目标的验收原样留着标「进行中」，账本里**没有任何一条记录说明它们怎么了**：
 *   目标和验收对不上，但没人知道。
 *   修法（方案 A）：旧验收**全勾完** → 自动结案归档；**没勾完** → 拒绝这次 replace。
 *
 * ★ 这一单只做**底座**：让「验收结案」这件事能被账本表达、能被读出来。
 *   写侧（goal_route 的 replace 前置检查）是下一张单，本单**不碰 tools.js**。
 *
 * 四条硬规矩：
 *  ① **不许给 acceptance 加字段** —— 状态一律从账本事件算出来（加字段就是第二份真相）；
 *  ② **没结案时，reduceAcceptanceState 的输出必须与改动前逐字节一致**（回归保护，最重要）；
 *  ③ 已结案的条目**不再计入「进行中」**（分母 total 与分子 done 都只算有效条目）；
 *  ④ 载荷必须**能进账本也能读回来**（freezeEntry 的字段清单是写死的 —— 不加分支就丢内容）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    ACCEPTANCE_CLOSED_REASONS,
    LEDGER_ACCEPTANCE_CLOSED_KINDS,
    LEDGER_ALL_KINDS,
    acceptanceClosedPayloadOf,
    createLedger,
    memoryLedgerPort,
    normalizeAcceptanceClosedPayload,
    reduceAcceptanceClosed,
    reduceAcceptanceState,
} from '../src/ledger.js';

const GOAL = 's-acceptance-closed';

// ── 测试夹具：一条「带里程碑的验收」+ 一条「纯文本验收」 ──────────────────────
const ACCEPTANCE = [
    { title: '条 A', milestones: [{ id: 'm1', title: 'A-1' }, { id: 'm2', title: 'A-2' }] },
    { title: '条 B' },
];

// 账本里只有一条 accept 记录：勾了「条 A」下面的里程碑 m1（带证据）。
const ENTRIES = [
    {
        kind: 'accept',
        at: 1000,
        by: 'model',
        accept: { index: 0, checked: true, text: '条 A', milestone: 'm1', evidence: 'node --test', exitCode: 0 },
    },
];

// ★ 手写期望值 —— 「改动前」reduceAcceptanceState 的输出长这样（逐字段、逐字节都对得上）。
//   期望值是**手写的**，不是从实现里跑出来的 —— 这样它才是真的回归保护。
const EXPECTED_NO_CLOSE = {
    items: [
        {
            index: 1,
            title: '条 A',
            checked: false,
            milestones: [
                { id: 'm1', title: 'A-1', checked: true, evidence: 'node --test', exitCode: 0 },
                { id: 'm2', title: 'A-2', checked: false, evidence: '', exitCode: -1 },
            ],
        },
        {
            index: 2,
            title: '条 B',
            checked: false,
            milestones: [],
        },
    ],
    done: 0,
    total: 2,
    milestoneDone: 1,
    milestoneTotal: 2,
};

// ── ① 回归保护：没有结案事件时，输出与手工构造的期望值逐字段相同 ─────────────
test('★★ 回归保护：没有结案事件时，reduceAcceptanceState 的输出与改动前逐字节一致', () => {
    const state = reduceAcceptanceState(ENTRIES, ACCEPTANCE);

    // 逐字段相同。
    assert.deepEqual(state, EXPECTED_NO_CLOSE, '★ 没结案时输出必须与手工构造的期望值逐字段相同');
    // 逐字节相同（连字段顺序都一样 —— 证明「没有就不建字段」的口径没破）。
    assert.equal(
        JSON.stringify(state),
        JSON.stringify(EXPECTED_NO_CLOSE),
        '★ 没结案时输出必须与期望值逐字节一致（JSON 序列化后完全相同）',
    );
    // 「没有就不建字段」：没结案的条目**连 closed 字段都没有**（不是 closed:false）。
    assert.equal('closed' in state.items[0], false, '★ 没结案的条目不该带 closed 字段');
    assert.equal('closedCount' in state, false, '★ 没结案时不该带 closedCount 字段');
    // 反证：放一条**别的 kind** 的条目（带了同样的字段）也不该被当成结案。
    const noise = reduceAcceptanceState([
        ...ENTRIES,
        { kind: 'milestone', at: 1100, closedAcceptanceTitles: ['条 A'], closedReason: 'goal-replaced' },
    ], ACCEPTANCE);
    assert.equal(JSON.stringify(noise), JSON.stringify(EXPECTED_NO_CLOSE), '★ 别的 kind 不许被当成结案');
});

// ── ② 结案后：被结案的那几条不再计入「进行中」 ───────────────────────────────
test('★★ 结案后：被结案的那几条不再计入「进行中」，且能分辨「已完成」与「已结案」', () => {
    const state = reduceAcceptanceState([
        ...ENTRIES,
        {
            kind: 'acceptance-closed',
            at: 2000,
            reason: '旧目标已换，这几条验收随之结案归档',
            closed: { closedAcceptanceTitles: ['条 A'], reason: 'goal-replaced', at: 2000 },
        },
    ], ACCEPTANCE);

    // 「条 A」已结案 → 状态是「已结案」，不是「进行中」。
    const closed = state.items.find((one) => one.title === '条 A');
    assert.equal(closed.closed, true, '★ 被结案的条目必须带 closed 标记');
    assert.equal(closed.closedReason, 'goal-replaced', '★ 必须能读出结案原因');
    assert.equal(closed.closedAt, 2000, '★ 必须能读出结案时刻');
    // 它的里程碑原样保留（归档要看得见当时的样子）。
    assert.equal(closed.milestones.length, 2, '★ 已结案的条目仍要看得见它当时的里程碑');
    assert.equal(closed.milestones[0].checked, true, '★ 已结案的条目，它的里程碑勾选态原样保留');

    // ★ 不再计入「进行中」：分母与分子都只算有效条目。
    assert.equal(state.total, 1, '★ 已结案的那条不再计入 total（分母）');
    assert.equal(state.done, 0, '★ 已结案的那条不再计入 done（分子）');
    assert.equal(state.total - state.done, 1, '★ 「进行中」= total - done，已结案的不算在里面');
    assert.equal(state.closedCount, 1, '★ 要能一眼看出结案了几条');
    assert.equal(state.milestoneTotal, 0, '★ 已结案条目的里程碑不再计入里程碑总数');
    assert.equal(state.milestoneDone, 0, '★ 已结案条目的里程碑不再计入已完成里程碑数');

    // 未结案的那条**不受影响**。
    const open = state.items.find((one) => one.title === '条 B');
    assert.equal('closed' in open, false, '★ 未结案的条目不该带 closed 字段');
    assert.equal(open.checked, false, '★ 未结案的条目状态不变');
});

// ── ③ 只结案一部分：未结案的仍算进行中 ──────────────────────────────────────
test('★★ 只结案一部分：未结案的那几条仍算「进行中」，结案的那几条不算', () => {
    const three = ['条 A', '条 B', '条 C'];
    const state = reduceAcceptanceState([
        ...ENTRIES,
        {
            kind: 'acceptance-closed',
            at: 3000,
            closed: { closedAcceptanceTitles: ['条 A'], reason: 'goal-completed', at: 3000 },
        },
    ], three);

    assert.equal(state.total, 2, '★ 只结案一条 → 有效条目还剩两条');
    assert.equal(state.done, 0, '★ 未结案的两条都还没做');
    assert.equal(state.total - state.done, 2, '★ 未结案的两条仍算「进行中」');
    assert.equal(state.closedCount, 1, '★ 结案一条');
    assert.equal(state.items.find((one) => one.title === '条 A').closed, true, '★ 条 A 已结案');
    assert.equal(state.items.find((one) => one.title === '条 B').closed, undefined, '★ 条 B 没结案');
    assert.equal(state.items.find((one) => one.title === '条 C').closed, undefined, '★ 条 C 没结案');
});

// ── ④ 事件能进账本、也能读回来（载荷不许在 freezeEntry 里丢掉） ────────────────
test('★★ 结案事件能进账本也能读回来：载荷没丢、kind 在白名单里', async () => {
    // ★ kind 必须在白名单里 —— 不然 append 会被账本拒掉（工具输出 schema 也从它派生）。
    assert.ok(LEDGER_ALL_KINDS.includes('acceptance-closed'), '★ acceptance-closed 必须在 LEDGER_ALL_KINDS 里');
    assert.deepEqual([...LEDGER_ACCEPTANCE_CLOSED_KINDS], ['acceptance-closed'], '★ 结案 kind 家族只有一个成员');
    assert.ok(isLedgerKindLike('acceptance-closed'), '★ isLedgerKind 要认这个 kind');

    const ledger = createLedger(memoryLedgerPort());
    const appended = await ledger.append({
        goalId: GOAL,
        revision: 1,
        at: 4000,
        kind: 'acceptance-closed',
        reason: '旧目标已换，这两条验收随之结案归档',
        by: 'model',
        closed: { closedAcceptanceTitles: ['条 A', '条 B'], reason: 'goal-replaced', at: 4000 },
    });

    // 载荷没被 freezeEntry 丢掉（这是老坑：字段清单写死 → 写进去读不回来）。
    assert.ok(appended.closed, '★ 账本条目必须带着 closed 载荷');
    assert.deepEqual([...appended.closed.closedAcceptanceTitles], ['条 A', '条 B'], '★ 标题列表原样落账');
    assert.equal(appended.closed.reason, 'goal-replaced', '★ 结案原因原样落账');

    // 读回来还能算出结案态（抗重启：状态从账本算，不靠内存）。
    const history = await ledger.history(GOAL);
    const state = reduceAcceptanceState(history, ACCEPTANCE);
    assert.equal(state.closedCount, 2, '★ 从账本读回来仍能算出结案了几条');
    assert.equal(state.total, 0, '★ 两条全结案 → 没有有效条目了');
    assert.equal(state.items.find((one) => one.title === '条 A').closed, true, '★ 条 A 已结案');

    // 归约出来的那张表与直接读条目是同一件事（唯一真相）。
    const closedMap = reduceAcceptanceClosed(history);
    assert.equal(closedMap.size, 2, '★ 归约出两条结案记录');
    assert.equal(closedMap.get('条 A').reason, 'goal-replaced', '★ 结案原因能读出来');
    assert.equal(closedMap.get('条 A').at, 4000, '★ 结案时刻能读出来');
});

// ── ⑤ 载荷归一化：白名单外的原因归 explicit；没说要结案哪几条 → 整条丢掉 ─────
test('★★ 载荷归一化：形状不对就不建字段，白名单外的原因归「explicit」', () => {
    assert.equal(normalizeAcceptanceClosedPayload(null), null, '★ 没有载荷 → null');
    assert.equal(normalizeAcceptanceClosedPayload({}), null, '★ 没说结案哪几条 → null');
    assert.equal(normalizeAcceptanceClosedPayload({ closedAcceptanceTitles: [] }), null, '★ 空列表 → null');
    assert.equal(normalizeAcceptanceClosedPayload({ closedAcceptanceTitles: '条 A' }), null, '★ 不是数组 → null');

    const ok = normalizeAcceptanceClosedPayload({ closedAcceptanceTitles: [' 条 A ', ''], reason: 'goal-replaced', at: 7 });
    assert.deepEqual([...ok.closedAcceptanceTitles], ['条 A'], '★ 标题要 trim，空的丢掉');
    assert.equal(ok.reason, 'goal-replaced', '★ 白名单内的原因原样保留');
    assert.equal(ok.at, 7, '★ 时刻原样保留');

    const odd = normalizeAcceptanceClosedPayload({ closedAcceptanceTitles: ['条 A'], reason: '瞎写的' });
    assert.equal(odd.reason, 'explicit', '★ 白名单外的原因归 explicit（不许编一个不存在的原因）');
    assert.deepEqual([...ACCEPTANCE_CLOSED_REASONS], ['goal-replaced', 'goal-completed', 'explicit'], '★ 原因白名单是这三个');

    // 顶层字段入口（兼容写法）与嵌套载荷归一化成**同一个**形状。
    const flat = acceptanceClosedPayloadOf({
        kind: 'acceptance-closed',
        at: 9,
        closedAcceptanceTitles: ['条 B'],
        closedReason: 'goal-completed',
    });
    assert.deepEqual([...flat.closedAcceptanceTitles], ['条 B'], '★ 顶层入口也要认');
    assert.equal(flat.reason, 'goal-completed', '★ 顶层入口的原因也要认');
});

// 局部小工具：isLedgerKind 的薄封装（避免为了一个断言多引一个符号）。
function isLedgerKindLike(kind) {
    return LEDGER_ALL_KINDS.includes(kind);
}
