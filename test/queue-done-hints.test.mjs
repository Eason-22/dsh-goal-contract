/**
 * #85 补充：收尾时把「后来已经做过了」的那批**另列一区**（★ **只标注，绝不销账**）。
 *
 * 口径：
 *   ① 判定只用**两种确定性信号**（没有相似度阈值、没有猜、没有模型参与）：
 *      · **信号 A · near-done**：这条挂上的那条验收**已经做完了**（复用 `doneNearItem`）；
 *      · **信号 B · title-match**：原文与**已完成**的验收条 / **已勾选**的里程碑标题**互相包含**；
 *   ② 两个信号都命中时**取信号 A**（near 是当时模型自己指的落点，比文字包含更直接）；
 *   ③ 任一条 idea **只落进一个桶**（要么 pending，要么 doneHints，不会两边都有）；
 *   ④ ★ **只标注**：队列条目的状态一个字都不许被改（**不写 done / dropped**）。
 *
 * ⚠ 本文件**不写命名辅助函数**（口径同 ideas-on-complete.test.mjs）——一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { annotateDoneIdeas } from '../src/queue-done.js';
import { QUEUE_ALLOWED_FIELDS } from '../src/queue.js';

test('★ #85 补充 信号 A：near 命中一条**已勾选**的验收条 → 进 doneHints（reason=near-done）', () => {
    const items = [
        { index: 1, title: '登录能跑通', checked: true, milestones: [] },
    ];
    const ideas = [
        { id: 'q-1', text: '顺手把登录也修了', near: '登录能跑通', status: 'open' },
    ];
    const result = annotateDoneIdeas(ideas, items);
    assert.equal(result.doneHints.length, 1, '命中的那条进 doneHints');
    assert.equal(result.doneHints[0].hint?.reason, 'near-done', 'reason = near-done');
    assert.equal(result.doneHints[0].hint?.matched, '登录能跑通', 'matched = 命中那条的标题');
    assert.equal(result.pending.length, 0, '不再留在「现在逐项裁决」那批里');
    // ★ 只标注、不销账：入参条目**原样**（status 还是 open，没被写成 done / dropped）。
    assert.equal(ideas[0].status, 'open', '★ 队列条目状态一个字都没改（只标注，不销账）');
    assert.equal(ideas[0].hint, undefined, '★ 标注写在副本上，不许写回原条目');
});

test('★ #85 补充 信号 A：near 命中一条**未勾选**的验收条 → 留在 pending', () => {
    const items = [
        { index: 1, title: '登录能跑通', checked: false, milestones: [] },
    ];
    const ideas = [
        { id: 'q-2', text: '顺手把登录也修了', near: '登录能跑通', status: 'open' },
    ];
    const result = annotateDoneIdeas(ideas, items);
    assert.equal(result.doneHints.length, 0, '那条验收还没做完 → 不算已做过');
    assert.equal(result.pending.length, 1, '留在 pending（还要逐项裁决）');
    assert.equal(result.pending[0].id, 'q-2', 'pending 是原样条目');
});

test('★ #85 补充 信号 B：text 是某条**已勾选里程碑** title 的子串 → 进 doneHints（reason=title-match）', () => {
    const items = [
        {
            index: 1,
            title: '订单流程能用',
            checked: false,
            // ★ 两个里程碑、只勾了一个 → 这条**整条不算已完成**（口径与面板一致），
            //   于是能命中的只有「已勾选的里程碑标题」这一条路。
            milestones: [
                { id: 'm-1', title: '下单接口联调通过', checked: true },
                { id: 'm-2', title: '退款流程走通', checked: false },
            ],
        },
    ];
    const ideas = [
        { id: 'q-3', text: '下单接口联调', near: '', status: 'open' },
    ];
    const result = annotateDoneIdeas(ideas, items);
    assert.equal(result.doneHints.length, 1, '原文与已勾选里程碑标题互相包含 → 进 doneHints');
    assert.equal(result.doneHints[0].hint?.reason, 'title-match', 'reason = title-match');
    assert.equal(result.doneHints[0].hint?.matched, '下单接口联调通过', 'matched = 那条里程碑的标题');
    assert.equal(result.pending.length, 0, '不再留在 pending');
});

test('★ #85 补充 兜底：text 太短（1 个字）或与任何已完成条目无关 → 留在 pending', () => {
    const items = [
        { index: 1, title: '登录能跑通', checked: true, milestones: [] },
    ];
    const ideas = [
        { id: 'q-4a', text: '好', near: '', status: 'open' },
        { id: 'q-4b', text: '把埋点接到新的看板', near: '', status: 'open' },
    ];
    const result = annotateDoneIdeas(ideas, items);
    assert.equal(result.doneHints.length, 0, '两个都不算已做过');
    assert.equal(result.pending.length, 2, '都留在 pending');
    assert.deepEqual(result.pending.map((one) => one.id), ['q-4a', 'q-4b'], 'pending 顺序与入参一致');
});

test('★ #85 补充 两个信号同时命中：只出现一次，且 reason 取 near-done', () => {
    const items = [
        { index: 1, title: '登录能跑通', checked: true, milestones: [] },
    ];
    const ideas = [
        // ★ 原文与标题互含（信号 B 会命中），near 又指的就是这条（信号 A 也会命中）。
        { id: 'q-5', text: '登录能跑通', near: '登录能跑通', status: 'open' },
    ];
    const result = annotateDoneIdeas(ideas, items);
    assert.equal(result.doneHints.length, 1, '★ 只出现一次（一条 idea 只落进一个桶）');
    assert.equal(result.doneHints[0].hint?.reason, 'near-done', '两个信号都命中时取信号 A');
    assert.equal(result.doneHints[0].hint?.matched, '登录能跑通', 'matched = 命中那条的标题');
    assert.equal(result.pending.length, 0, '不进 pending');
});

test('★ #85 补充 信号 B：text 与一条**整条已完成**（checked:true、无里程碑）的验收条 title 互含 → 进 doneHints（reason=title-match）', () => {
    const items = [
        // ★ 整条勾上、**没有里程碑** —— 只有「已完成验收条（整条）title」这一支能命中它
        //   （「已勾选里程碑 title」那一支在这里没有候选可命中）。
        { index: 1, title: '导出报表', checked: true, milestones: [] },
    ];
    const ideas = [
        // ★ near **必须空** —— 否则走的是信号 A（near-done），就测不到信号 B 的这一支了。
        { id: 'q-6', text: '导出报表', near: '', status: 'open' },
    ];
    const result = annotateDoneIdeas(ideas, items);
    assert.equal(result.doneHints.length, 1, '原文与「整条已完成」的验收条 title 互含 → 进 doneHints');
    assert.equal(result.doneHints[0].hint?.reason, 'title-match', 'reason = title-match（走的不是信号 A）');
    assert.equal(result.doneHints[0].hint?.matched, '导出报表', 'matched = 那条验收条的标题');
    assert.equal(result.pending.length, 0, '不再留在 pending');
});

// ── T18 / O8 追加：把「只标注、绝不销账」这条红线**逐条**钉死 ──────────────────
//   （判定逻辑以后还要长；先把「不许销账」「不许碰白名单」变成会红的断言。）

test('★ T18 信号 A：命中 near-done 时，条目的 status **仍是 open / noted**（绝不变成 done / dropped）', () => {
    const items = [
        { index: 1, title: '登录能跑通', checked: true, milestones: [] },
    ];
    const ideas = [
        { id: 'q-t18-a1', text: '顺手把登录也修了', near: '登录能跑通', status: 'open' },
        { id: 'q-t18-a2', text: '顺手把登录也修了', near: '登录能跑通', status: 'noted' },
    ];
    const result = annotateDoneIdeas(ideas, items);
    assert.equal(result.doneHints.length, 2, '★ 两条都命中 near-done');
    for (const one of result.doneHints) {
        assert.equal(one.hint?.reason, 'near-done', '★ reason = near-done');
        assert.ok(['open', 'noted'].includes(one.status), `★ status 仍是 open/noted（实为 ${one.status}）`);
        assert.notEqual(one.status, 'done', '★ 绝不许写成 done（那是替用户销账）');
        assert.notEqual(one.status, 'dropped', '★ 绝不许写成 dropped');
    }
    // ★ 入参条目也一个字都没改（标注写在副本上）。
    assert.deepEqual(ideas.map((one) => one.status), ['open', 'noted'], '★ 入参条目状态原样');
    assert.deepEqual(ideas.map((one) => one.hint), [undefined, undefined], '★ 标注不许写回原条目');
});

test('★ T18 信号 B：命中 title-match 时，条目的 status **仍是 open / noted**（绝不变成 done / dropped）', () => {
    const items = [
        { index: 1, title: '导出报表', checked: true, milestones: [] },
    ];
    const ideas = [
        { id: 'q-t18-b1', text: '导出报表', near: '', status: 'open' },
        { id: 'q-t18-b2', text: '导出报表', near: '', status: 'noted' },
    ];
    const result = annotateDoneIdeas(ideas, items);
    assert.equal(result.doneHints.length, 2, '★ 两条都命中 title-match');
    for (const one of result.doneHints) {
        assert.equal(one.hint?.reason, 'title-match', '★ reason = title-match');
        assert.ok(['open', 'noted'].includes(one.status), `★ status 仍是 open/noted（实为 ${one.status}）`);
        assert.notEqual(one.status, 'done', '★ 绝不许写成 done（那是替用户销账）');
        assert.notEqual(one.status, 'dropped', '★ 绝不许写成 dropped');
    }
    assert.deepEqual(ideas.map((one) => one.status), ['open', 'noted'], '★ 入参条目状态原样');
    assert.deepEqual(ideas.map((one) => one.hint), [undefined, undefined], '★ 标注不许写回原条目');
});

test('★ T18 两个信号都命中：reason 取 near-done，且 matched 是 **near 指的那条**（不是文字命中那条）', () => {
    const items = [
        { index: 1, title: '把导出报表补上', checked: true, milestones: [] },
        { index: 2, title: '登录能跑通', checked: true, milestones: [] },
    ];
    const ideas = [
        // ★ 文字与第 1 条互含（信号 B 会命中「把导出报表补上」），
        //   near 指的却是第 2 条（信号 A 命中「登录能跑通」）—— 两个信号命中的是**不同的条目**。
        { id: 'q-t18-c1', text: '导出报表', near: '登录能跑通', status: 'open' },
    ];
    const result = annotateDoneIdeas(ideas, items);
    assert.equal(result.doneHints.length, 1, '★ 只出现一次（一条 idea 只落进一个桶）');
    assert.equal(result.pending.length, 0, '★ 不进 pending');
    assert.equal(result.doneHints[0].hint?.reason, 'near-done', '★ 两个信号都命中时取信号 A');
    assert.equal(result.doneHints[0].hint?.matched, '登录能跑通', '★ matched = near 指的那条（不是文字命中那条）');
    assert.ok(['open', 'noted'].includes(result.doneHints[0].status), '★ status 没被销账');
});

test('★ T18 标注后的条目**没有多出白名单外**的字段（逐键核对 QUEUE_ALLOWED_FIELDS）', () => {
    assert.ok(Object.isFrozen(QUEUE_ALLOWED_FIELDS), '★ 白名单是冻结的（运行时不可能被偷偷加字段）');
    const items = [
        { index: 1, title: '导出报表', checked: true, milestones: [] },
    ];
    // ★ 入参条目把白名单里的字段**都给全** —— 标注之后仍然不许多出任何一个白名单外的键。
    const entry = {
        id: 'q-t18-d1',
        text: '导出报表',
        quote: '顺手把导出也修了',
        hint: '',
        near: '',
        conf: 0.8,
        status: 'open',
        source: 'chat',
        at: 1700000000000,
    };
    const result = annotateDoneIdeas([entry], items);
    assert.equal(result.doneHints.length, 1, '★ 命中 title-match');
    const annotated = result.doneHints[0];
    const extra = Object.keys(annotated).filter((key) => !QUEUE_ALLOWED_FIELDS.includes(key));
    assert.deepEqual(extra, [], `★ 标注后的条目不许有白名单外的字段（实为 ${JSON.stringify(extra)}）`);
    // ★ 标注只在副本上**改写白名单里的 hint**，其余键一个不多一个不少。
    assert.deepEqual(
        Object.keys(annotated).sort(),
        [...Object.keys(entry)].sort(),
        '★ 标注后的键集合 = 入参键集合（hint 本来就在白名单里）',
    );
    assert.deepEqual(annotated.hint, { reason: 'title-match', matched: '导出报表' }, '★ hint 只带 reason 与 matched');
    assert.equal(entry.hint, '', '★ 入参条目的 hint 原样（标注写在副本上）');
});

test('★ T18 标注**只发生在副本上**：入参数组一字未改；没命中的那条留在 pending 且是原条目本身', () => {
    const items = [
        { index: 1, title: '登录能跑通', checked: true, milestones: [] },
    ];
    const ideas = [
        { id: 'q-t18-e1', text: '顺手把登录也修了', near: '登录能跑通', status: 'open' },
        { id: 'q-t18-e2', text: '把埋点接到新的看板', near: '', status: 'noted' },
    ];
    const before = JSON.stringify(ideas);
    const result = annotateDoneIdeas(ideas, items);
    assert.equal(JSON.stringify(ideas), before, '★ 入参数组一字未改（只标注，不销账）');
    // ★ 落在 doneHints 的是**副本**（不是原对象本身）；没命中的那条是**原条目本身**。
    assert.notEqual(result.doneHints[0], ideas[0], '★ doneHints 里是副本，不是原条目');
    assert.equal(result.pending[0], ideas[1], '★ 没命中的那条留在 pending，且是原条目本身');
    assert.ok(['open', 'noted'].includes(result.doneHints[0].status), '★ 副本上的 status 也没被销账');
});
