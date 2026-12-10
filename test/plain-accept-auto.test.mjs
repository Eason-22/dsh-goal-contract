/**
 * ★★ B层★★-2（2026-11-22）：纯文字验收条目**自动包可勾子项**。
 *
 * ★ 要钉住的真问题（复盘文档「案例 3」）：
 *   「一句话式」的验收条目（不带自己的里程碑）以前**没有可指认的地址** ——
 *   goal_accept 只认带编号的子里程碑，面板上永远是空框。
 *   现在给它一个**按标题派生的稳定 id**（auto-<16 位十六进制>）：
 *   读侧看得见它、goal_accept 认它、老形状一个字不变。
 *
 * ★ 五面覆盖（每一面都对应任务书的一条期望行为）：
 *   ① 纯文字条目的自动子项 **id 稳定**（同标题两次解析必得同一个 id）；
 *   ② **goal_accept 按自动 id 勾选成功**（且落盘载荷与「不带 milestone」逐字节一致）；
 *   ③ **改标题后 id 变化**（可预期：标题是身份，不是序号）+ 旧 id 不许继承旧 ✅；
 *   ④ **老形状条目行为一字不变**（全文等值断言 —— 参照 B层★★-1 的③面口径）；
 *   ⑤ **老账本 / 旧调用无新字段也不炸**（严格兼容）。
 *
 * ★ 为什么这些断言要**打真实返回值**、不打源码字样：
 *   「源码里有 autoItem 这几个字」不等于「运行时真的返回了自动子项」。
 *   本文件全程调**真的工具**、拿**真的返回值**断言。
 *
 * ★ 面板那一面（client.js 的浏览器副本）用**真的导出函数**断言 id 派生口径一致，
 *   不去猜渲染细节 —— 渲染细节归 panel.test.mjs 管。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    autoAcceptanceItemOf,
    buildGoalToolDefinitions,
    deriveAcceptanceItemId,
} from '../src/tools.js';
import {
    autoAcceptanceItemOf as clientAutoAcceptanceItemOf,
    deriveAcceptanceItemId as clientDeriveAcceptanceItemId,
} from '../src/client.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

/** 找到某个工具定义。 */
const toolOf = (defs, name) => defs.find((def) => def.name === name);

/** 每个用例一个自己的会话 id —— goalId 就是会话 id，账本互不串。 */
const execOf = (sessionId) => ({ agent: { session: { id: sessionId } } });

/**
 * 造一个会话：工具定义 + 账本 + 会话上下文。
 *
 * @param {string} sessionId 会话 id。
 * @param {object} [deps] 额外注入项（如问句卡通道 approvalLookup）。
 * @returns {{ledger: any, defs: any[], exec: any}}
 */
function session(sessionId, deps = {}) {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({
        ledger,
        downgradeApproved: async () => true,
        // 「用户当面确认」通道：只有用户真的刚说过话才允许 byUser —— 这里模拟「刚说过」。
        userSpokeAtLookup: () => Date.now(),
        ...deps,
    });
    return { ledger, defs, exec: execOf(sessionId) };
}

/**
 * 造一张「用户真的被问过了」的假问句卡（ask_user_question 的证据）。
 *
 * ★ task-10：`confirmReplace` 不再是自助开关 —— 放行前必须有这张卡，
 *   而且卡里要写清这次要作废哪几条（系统按原文逐条核对）。
 */
function askCardCovering(text) {
    const evidence = String(text ?? '');
    return () => ({ at: Date.now(), question: evidence, evidence });
}

// ─────────────────────────────────────────────────────────────────────────────
// ① id 稳定性
// ─────────────────────────────────────────────────────────────────────────────
test('★ ① 纯文字条目的自动子项 id 稳定：同标题两次解析必得同一个 id', () => {
    const first = deriveAcceptanceItemId('一句话验收');
    const second = deriveAcceptanceItemId('一句话验收');
    assert.equal(first, second, '★ 同标题两次解析必须得到同一个 id（可复算）');
    assert.ok(first.startsWith('auto-'), '★ id 必须带 auto- 前缀（一眼看得出是自动子项）');
    assert.match(first, /^auto-[0-9a-f]{16}$/, '★ id 形状固定：auto- + 16 位十六进制');

    // 浏览器副本（client.js）必须**同口径** —— 否则面板与服务端算出两个 id。
    assert.equal(
        clientDeriveAcceptanceItemId('一句话验收'),
        first,
        '★★ 两份副本的 id 派生必须逐字一致（面板与服务端算出同一个 id）',
    );

    // 自动子项只给**没有自己里程碑**的条目。
    const plain = autoAcceptanceItemOf({ title: '一句话验收', milestones: [] });
    assert.equal(plain.id, first, '★ 自动子项的 id 就是标题派生的那个 id');
    assert.equal(plain.title, '一句话验收', '★ 自动子项带上标题（模型看得懂自己在指认谁）');
});

test('★ ③ 改标题后 id 变化（标题是身份，不是序号）', () => {
    const before = deriveAcceptanceItemId('原来的验收');
    const after = deriveAcceptanceItemId('改过的验收');
    assert.notEqual(before, after, '★ 标题真变了 → id 必须跟着变（旧的 ✅ 不许继承过来）');
    assert.equal(deriveAcceptanceItemId('原来的验收'), before, '★ 同一标题的 id 仍稳定');
});

test('★ ④ 老形状（带自己里程碑的条目）一律不给自动子项', () => {
    assert.equal(
        autoAcceptanceItemOf({ title: '甲', milestones: [{ id: 'm1', title: '单测全绿' }] }),
        null,
        '★ 有自己里程碑的条目必须给 null（老形状行为一字不变）',
    );
    assert.equal(
        clientAutoAcceptanceItemOf({ title: '甲', milestones: [{ id: 'm1', title: '单测全绿' }] }),
        null,
        '★★ 浏览器副本同一口径',
    );
    assert.equal(autoAcceptanceItemOf({ title: '', milestones: [] }), null, '★ 空标题给 null');
});

// ─────────────────────────────────────────────────────────────────────────────
// ② goal_accept 按自动 id 勾选成功
// ─────────────────────────────────────────────────────────────────────────────
test('★ ② goal_accept 按自动 id 勾选成功，且落盘载荷与「不带 milestone」逐字节一致', async () => {
    const { ledger, defs, exec } = session('s161-a');

    const declare = await toolOf(defs, 'goal_lifecycle').execute({ action: 'declare',
        objective: '目标',
        acceptance: ['一句话验收'],
    }, exec);
    assert.equal(declare.ok, true, `declare 失败：${JSON.stringify(declare)}`);

    // 读侧看得见自动子项（模型据此知道有个 id 可用）。
    const history = await toolOf(defs, 'goal_lifecycle').execute({ action: 'status' }, exec);
    assert.equal(history.items.length, 1);
    assert.equal(
        history.items[0].autoItem?.id,
        deriveAcceptanceItemId('一句话验收'),
        '★ goal_query 必须把自动子项露给模型',
    );

    // 按这个 id 勾选 → 成功。
    const accept = await toolOf(defs, 'goal_milestone').execute({ action: 'accept',
        index: 1,
        milestone: deriveAcceptanceItemId('一句话验收'),
        byUser: true,
    }, exec);
    assert.equal(accept.ok, true, `按自动 id 勾选失败：${JSON.stringify(accept)}`);
    assert.equal(accept.milestone, 1, '★ 标的是第 1 条验收本身');

    // ★ 落盘载荷：命中自动子项时**不建** milestone / milestoneText 字段
    //   （与「不带 milestone」时逐字节一致 → 老账本 / 老调用方零感知）。
    const entries = await ledger.history('s161-a');
    const acceptEntry = entries.filter((one) => one.kind === 'accept').at(-1);
    assert.equal(acceptEntry.accept.index, 0, '★ 标的是第 1 条验收（0 起）');
    assert.equal(acceptEntry.accept.milestone, undefined, '★ 落盘载荷不许有 milestone 字段');
    assert.equal(acceptEntry.accept.milestoneText, undefined, '★ 落盘载荷不许有 milestoneText 字段');

    // 勾上了。
    const after = await toolOf(defs, 'goal_lifecycle').execute({ action: 'status' }, exec);
    assert.equal(after.items[0].done, true, '★ 这一条验收要显示为已勾');
    assert.equal(after.items[0].milestones.length, 0, '★ 账本里不许凭空多出里程碑');
});

// ─────────────────────────────────────────────────────────────────────────────
// ③ 改标题后旧 id 不许继承旧 ✅（迁移兜底）
// ─────────────────────────────────────────────────────────────────────────────
test('★ ③ 改标题后：id 变了，旧 id 勾不上，旧 ✅ 也不许继承给新标题', async () => {
    const { defs, exec } = session('s161-b', {
        // ★ task-10：放行需要一张写清「要作废哪一条、哪个里程碑 id」的问句卡
        //   （否则 confirmReplace 仍是自助开关 —— 模型自己填个参数就能抹掉用户的勾）。
        approvalLookup: askCardCovering(
            `确认作废「原来的验收」下面的里程碑 ${deriveAcceptanceItemId('原来的验收')} 吗？`
            + '（这条验收的标题要改成「改过的验收」）',
        ),
    });

    await toolOf(defs, 'goal_lifecycle').execute({ action: 'declare',
        objective: '目标',
        acceptance: ['原来的验收'],
    }, exec);
    const oldId = deriveAcceptanceItemId('原来的验收');
    const accept = await toolOf(defs, 'goal_milestone').execute({ action: 'accept',
        index: 1,
        milestone: oldId,
        byUser: true,
    }, exec);
    assert.equal(accept.ok, true, `按旧 id 勾选失败：${JSON.stringify(accept)}`);

    // ★★★ 新闸口径（t14 / t15）：**改标题会让旧 ✅ 勾不上 ⇒ 这就是「丢进度」⇒ 必须拦**。
    //   以前这条只断言「勾不上了」，但那次 amend 照旧成功 —— 悄悄丢掉已勾的进度也算成功。
    //   现在口径改成：**不带 confirmReplace 一律拒**（丢进度不许悄悄发生）。
    const rejected = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend', action: 'amend',
        acceptance: ['改过的验收'],
        reason: '把验收标题改掉，验证自动子项 id 跟着变',
        plainReason: '改标题',
    }, exec);
    assert.equal(rejected.ok, false, `★★ 丢掉已勾进度必须被拦（实际：${JSON.stringify(rejected)}）`);
    assert.match(rejected.message, /【拒绝】/, '★★ 拒绝文案要抬头就说清这是拒绝');
    assert.match(rejected.message, /原来的验收/, '★★ 拒绝文案要点名被作废那条的标题');
    assert.match(rejected.message, /confirmReplace/, '★★ 拒绝文案要教模型第二条出路');

    // 被拒 ≠ 进度被冲掉：账本一笔都没写，旧 ✅ 还在，标题也还没改。
    const kept = await toolOf(defs, 'goal_lifecycle').execute({ action: 'status' }, exec);
    assert.equal(kept.items[0].done, true, '★★ 被拒时旧 ✅ 必须还在（账本没写）');
    assert.equal(kept.items[0].autoItem?.id, oldId, '★★ 被拒时标题没变（id 还是旧的）');

    // ★ 第二条出路：带 confirmReplace: true → 放行，才真的把标题改掉。
    const amend = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend', action: 'amend',
        acceptance: ['改过的验收'],
        reason: '把验收标题改掉，验证自动子项 id 跟着变（用户已确认要改）',
        plainReason: '改标题',
        confirmReplace: true,
    }, exec);
    assert.equal(amend.ok, true, `带 confirmReplace 必须放行：${JSON.stringify(amend)}`);

    const newId = deriveAcceptanceItemId('改过的验收');
    assert.notEqual(newId, oldId, '★ 改标题 → id 必变');

    // 旧 id 现在勾不上（它已经不属于任何条目了）。
    const stale = await toolOf(defs, 'goal_milestone').execute({ action: 'accept',
        index: 1,
        milestone: oldId,
        byUser: true,
    }, exec);
    assert.equal(stale.ok, false, '★ 旧 id 勾不上（不许再指认改过的条目）');
    assert.ok(
        String(stale.message ?? '').includes(newId),
        `★ 拒绝文案要给出当前的自动子项 id（引导优先）：${stale.message}`,
    );

    // ★ 旧 ✅ 不许继承给新标题（文本即身份 —— 与 P0-3a 同一条口径）。
    const after = await toolOf(defs, 'goal_lifecycle').execute({ action: 'status' }, exec);
    assert.equal(after.items[0].done, false, '★ 标题真变了 → 旧 ✅ 不许继承');
    assert.equal(after.items[0].autoItem?.id, newId, '★ 读侧露的是新 id');
});

// ─────────────────────────────────────────────────────────────────────────────
// ④ 老形状条目行为一字不变（全文等值断言）
// ─────────────────────────────────────────────────────────────────────────────
test('★ ④ 老形状条目行为一字不变：契约形状 + 读侧视图 + 勾选载荷（全文等值）', async () => {
    const { ledger, defs, exec } = session('s161-c');

    await toolOf(defs, 'goal_lifecycle').execute({ action: 'declare',
        objective: '目标',
        acceptance: [
            { title: '带里程碑的验收', milestones: [{ id: 'm1', title: '单测全绿' }] },
        ],
    }, exec);

    // ① 落盘契约**全文等值**（没有自动子项混进来）。
    const stored = await ledger.read('s161-c');
    assert.deepEqual(
        stored.acceptance,
        [
            {
                title: '带里程碑的验收',
                milestones: [{ id: 'm1', title: '单测全绿', evidence: '', done: false, doneAt: 0 }],
                trigger: '',
            },
        ],
        '★★ 老形状的落盘契约必须逐字不变（自动子项绝不进契约）',
    );

    // ② 读侧视图：老形状条目**没有** autoItem 字段。
    const history = await toolOf(defs, 'goal_lifecycle').execute({ action: 'status' }, exec);
    assert.equal(history.items.length, 1);
    assert.equal(history.items[0].autoItem, undefined, '★ 老形状条目不许有 autoItem 字段');
    assert.deepEqual(
        history.items[0].milestones.map((one) => ({ id: one.id, title: one.title, done: one.done })),
        // ★★★ v5（0.5.0）/ P3-1：goal.status 的里程碑条目键是 **done**（老 goal_query 的
        //   acceptance[].milestones[].checked 随老工具下线）；id 与标题一字不变。
        [{ id: 'm1', title: '单测全绿', done: false }],
        '★ 老形状的里程碑清单不变',
    );

    // ③ 按自己的里程碑 id 勾子里程碑（老路照旧），载荷**带**里程碑字段。
    const accept = await toolOf(defs, 'goal_milestone').execute({ action: 'accept',
        index: 1,
        milestone: 'm1',
        byUser: true,
    }, exec);
    assert.equal(accept.ok, true, `老形状按里程碑 id 勾选失败：${JSON.stringify(accept)}`);
    assert.equal(accept.milestone, 1, '★ 标的是第 1 条验收');
    // ★ 回执里的 milestone / milestoneText 指的是**条目**（第几条 / 这条验收的标题）——
    //   子里程碑的 id 与标题在**账本载荷**里（下面两条断言钉住）。
    assert.equal(accept.milestoneText, '带里程碑的验收', '★ 回执里的 milestoneText 是条目标题（老行为不变）');

    const entries = await ledger.history('s161-c');
    const acceptEntry = entries.filter((one) => one.kind === 'accept').at(-1);
    assert.equal(acceptEntry.accept.milestone, 'm1', '★ 老形状的落盘载荷照旧带里程碑 id');
    assert.equal(acceptEntry.accept.milestoneText, '单测全绿', '★ 老形状的落盘载荷照旧带里程碑标题');

    const after = await toolOf(defs, 'goal_lifecycle').execute({ action: 'status' }, exec);
    assert.equal(after.items[0].milestones[0].done, true, '★ 老形状的里程碑被勾上');
    assert.equal(after.items[0].checked, false, '★ 勾子里程碑不等于勾整条（老语义不变：checked 只看整条被显式勾过）');
});

// ─────────────────────────────────────────────────────────────────────────────
// ⑤ 老账本 / 旧调用无新字段也不炸
// ─────────────────────────────────────────────────────────────────────────────
test('★ ⑤ 老账本（没有 accept 记录的纯文字条目）读得出来、也不炸', async () => {
    const { defs, exec } = session('s161-d');

    await toolOf(defs, 'goal_lifecycle').execute({ action: 'declare',
        objective: '目标',
        acceptance: ['一句话验收'],
    }, exec);

    // 一条 accept 记录都没有（老会话刚声明、还没勾过任何东西）。
    const history = await toolOf(defs, 'goal_lifecycle').execute({ action: 'status' }, exec);
    assert.equal(history.items.length, 1, '★ 老账本读得出验收条目');
    assert.equal(history.items[0].done, false, '★ 没勾过就是没勾过');
    assert.equal(history.items[0].milestones.length, 0, '★ 老账本里不许凭空多出里程碑');
    assert.equal(
        history.items[0].autoItem?.id,
        deriveAcceptanceItemId('一句话验收'),
        '★ 老账本也照样露自动子项（模型照样能按 id 指认）',
    );
});

test('★ ⑤ 旧调用方：不带 milestone 参数勾一条纯文字验收 —— 载荷与从前逐字节一致', async () => {
    const { ledger, defs, exec } = session('s161-e');

    await toolOf(defs, 'goal_lifecycle').execute({ action: 'declare',
        objective: '目标',
        acceptance: ['一句话验收'],
    }, exec);

    // 旧调用方：只给 index（不给 milestone）。
    const accept = await toolOf(defs, 'goal_milestone').execute({ action: 'accept', index: 1, byUser: true }, exec);
    assert.equal(accept.ok, true, `不带 milestone 勾选失败：${JSON.stringify(accept)}`);

    const entries = await ledger.history('s161-e');
    const acceptEntry = entries.filter((one) => one.kind === 'accept').at(-1);
    assert.equal(acceptEntry.accept.milestone, undefined, '★ 旧调用方的载荷不许多出 milestone 字段');
    assert.equal(acceptEntry.accept.milestoneText, undefined, '★ 旧调用方的载荷不许多出 milestoneText 字段');

    const after = await toolOf(defs, 'goal_lifecycle').execute({ action: 'status' }, exec);
    assert.equal(after.items[0].done, true, '★ 旧调用方照样能勾上整条验收');
});
