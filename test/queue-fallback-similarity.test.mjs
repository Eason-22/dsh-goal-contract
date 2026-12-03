/**
 * ★ task-22：兜底结算改成**按文字相似度挑最像的那一条**（不再无条件取最后一条）。
 *
 * ★ 为什么走真工具入口（goal_route）：
 *   `settleQueueStatus` 在 `src/tools.js` 的工厂函数内部（不是导出），
 *   唯一的调用点是 `goal_route` 的执行体 ——
 *   texts = [quote, userText]，由 routeState.pending 提供 → 本文件控制它。
 *   走真入口比「照抄一遍内部逻辑」更真：它同时验证了路由动作与队列状态的联动。
 *
 * ★ 账本用 `createLedger(memoryLedgerPort())`：不连真账本、不起 DSH、不碰磁盘。
 *
 * ★★ **本文件不改任何全局**（Date.now / 环境变量 / globalThis 都不碰）：
 *   这个仓把所有用例装进**同一进程**跑，改了会泄漏到整轮，把毫不相干的用例弄红。
 *   时刻一律用 `now: () => 0` 注入 + 固定 `at: 0`（不是 monkey-patch 时间）。
 *
 * ★ 本文件**不写命名辅助函数**（与 test/queue-settle-fallback.test.mjs 同口径：
 *   图谱闸把测试里的辅助函数也算成「新增函数」），一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    buildGoalToolDefinitions,
    pickMostSimilarQueueEntry,
    textSimilarity,
    SIMILARITY_MIN,
} from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { makeQueueId, reduceQueueEntries } from '../src/queue.js';

test('★★ ① 三条 open 待办，texts 只像中间那条 → 挑中间那条（不是最后一条）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({
        ledger,
        // ★ 时刻固定：不碰 Date.now（同一进程里改全局会泄漏到整轮用例）。
        now: () => 0,
        routeState: {
            // ★ 与队列里中间那条**只差一个字** → 按 id 匹配不上 → 走兜底。
            pending: () => ({
                quote: '把结算流程的提示文案改短一些',
                hint: '把结算流程的提示文案改短一些',
                near: '',
                conf: 0.9,
                userText: '结算流程的提示文案改短一些',
            }),
            settled: () => null,
            resolve: () => {},
        },
    });
    const tool = defs.find((one) => one.name === 'goal_contract');
    assert.ok(tool, '★ 必须有 goal_route');
    const exec = { agent: { session: { id: 's-qs-1' } } };

    // 三条 open 待办：登录页 / 结算流程 / 设置页（中间那条才是这次要销的）。
    for (const text of [
        '把登录页的按钮颜色改成深蓝',
        '把结算流程的提示文案改短一点',
        '把设置页的字号放大两号',
    ]) {
        await ledger.append({
            goalId: 's-qs-1',
            revision: 1,
            at: 0,
            kind: 'queue',
            queue: { id: makeQueueId(text), text, status: 'open', at: 0 },
            reason: '测试用的队列条目',
            by: 'model',
        });
    }
    assert.equal(reduceQueueEntries(await ledger.history('s-qs-1', 500)).length, 3, '★ 造完历史就该有 3 条 open');

    const skipped = await tool.execute({ action: 'skip', reason: '这次不需要' }, exec);
    assert.equal(skipped?.ok, true, '★ skip 必须成功（带理由）');

    const history = await ledger.history('s-qs-1', 500);
    const settled = history.filter((one) => one?.kind === 'queue').at(-1);
    const reason = String(settled?.reason ?? '');
    // ★★★ 本单最关键的一条：**选中的是中间那条，不是最后那条**。
    assert.equal(
        settled?.queue?.id,
        makeQueueId('把结算流程的提示文案改短一点'),
        '★★ 必须选中中间那条（按文字相似度），不能是最后那条',
    );
    assert.equal(settled?.queue?.status, 'dropped', '★★ 选中的那条要真的销掉（skip → dropped）');
    assert.ok(
        reason.includes('把结算流程的提示文案改短一点'),
        '★★ reason 里要写清选的是哪条（文字前 30 字）',
    );
    assert.ok(
        !reason.includes('把登录页的按钮颜色改成深蓝') && !reason.includes('把设置页的字号放大两号'),
        '★★ reason 里不许出现另外两条（证明没挑错）',
    );
    assert.match(reason, /相似度=0\.923/u, '★★ reason 里要写清相似度分数');
    assert.match(reason, /候选=3 条/u, '★★ reason 里要写清比了几条');
    const stillOpen = reduceQueueEntries(history).map((one) => String(one?.id ?? ''));
    assert.equal(stillOpen.length, 2, '★★ 另外两条还挂在队列里（没被误销）');
    assert.ok(stillOpen.includes(makeQueueId('把登录页的按钮颜色改成深蓝')));
    assert.ok(stillOpen.includes(makeQueueId('把设置页的字号放大两号')));
    console.log(`★ 选中的是：${settled?.queue?.text}（相似度 0.923 · 候选 3 条）`);
    console.log(`★ 账本 reason：${reason}`);
});

test('★★ ② 三条 open 待办，texts 完全不像任何一条 → **不结算**（task-4：低相似度不许乱配）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({
        ledger,
        now: () => 0,
        routeState: {
            pending: () => ({
                quote: '今天天气不错',
                hint: '今天天气不错',
                near: '',
                conf: 0.9,
                userText: '顺便问个好',
            }),
            settled: () => null,
            resolve: () => {},
        },
    });
    const tool = defs.find((one) => one.name === 'goal_contract');
    assert.ok(tool, '★ 必须有 goal_route');
    const exec = { agent: { session: { id: 's-qs-2' } } };

    for (const text of [
        '把登录页的按钮颜色改成深蓝',
        '把结算流程的提示文案改短一点',
        '把设置页的字号放大两号',
    ]) {
        await ledger.append({
            goalId: 's-qs-2',
            revision: 1,
            at: 0,
            kind: 'queue',
            queue: { id: makeQueueId(text), text, status: 'open', at: 0 },
            reason: '测试用的队列条目',
            by: 'model',
        });
    }

    const skipped = await tool.execute({ action: 'skip', reason: '这次不需要' }, exec);
    assert.equal(skipped?.ok, true, '★ skip 必须成功（带理由）');

    // ★★ task-4：配不上时**不许退回「最后一条 open」硬配**（那是乱记一笔账）。
    //   而且必须**如实告诉模型**「这次队列没结算」——不然模型以为那条待办已经销掉了。
    assert.match(
        String(skipped?.message ?? ''),
        /队列这次没有结算/u,
        '★★ 必须告诉模型「这次队列没结算」（不然模型以为待办已经销掉了）',
    );
    assert.match(
        String(skipped?.message ?? ''),
        /没有一条未完结条目像到阈值/u,
        '★★ 说明里要说清「为什么没配上」（相似度不够，不是出错了）',
    );

    const history = await ledger.history('s-qs-2', 500);
    const queueEntries = history.filter((one) => one?.kind === 'queue');
    const failed = queueEntries.filter((one) => String(one?.reason ?? '').includes('兜底也失败'));
    assert.equal(failed.length, 1, '★★ 配不上时账本必须留一条失败记录（不许静默）');
    assert.match(
        String(failed[0]?.reason ?? ''),
        /没有一条未完结条目像到阈值 0[.]5 以上/u,
        '★★ 失败留痕里要说清「低于阈值，没配上」',
    );
    // ★★★ 三条**一条都不许动**（低相似度硬配 = 关错别人的待办）。
    assert.equal(
        queueEntries.filter((one) => String(one?.queue?.status ?? '') === 'dropped').length,
        0,
        '★★★ 一条都不许销掉（配不上就不许硬配）',
    );
    assert.equal(reduceQueueEntries(history).length, 3, '★★★ 三条都还在队列里（都还是 open）');
    console.log(`★ 账本 reason：${String(failed[0]?.reason ?? '')}`);
});

test('★★ ③ 只有一条 open → 挑它（回归保护：单条候选不许挑错）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({
        ledger,
        now: () => 0,
        routeState: {
            pending: () => ({
                // ★ 与队列里那条**只差一个字** → 按 id 匹配不上 → 走兜底（相似度 0.923）。
                //   （task-4：兜底也必须过阈值 —— 这里够阈值，所以照样配上。）
                quote: '把结算流程的提示文案改短一些',
                hint: '把结算流程的提示文案改短一些',
                near: '',
                conf: 0.9,
                userText: '把结算流程的提示文案改短一些',
            }),
            settled: () => null,
            resolve: () => {},
        },
    });
    const tool = defs.find((one) => one.name === 'goal_contract');
    assert.ok(tool, '★ 必须有 goal_route');
    const exec = { agent: { session: { id: 's-qs-3' } } };

    await ledger.append({
        goalId: 's-qs-3',
        revision: 1,
        at: 0,
        kind: 'queue',
        queue: {
            id: makeQueueId('把结算流程的提示文案改短一点'),
            text: '把结算流程的提示文案改短一点',
            status: 'open',
            at: 0,
        },
        reason: '测试用的队列条目',
        by: 'model',
    });

    const skipped = await tool.execute({ action: 'skip', reason: '这次不需要' }, exec);
    assert.equal(skipped?.ok, true, '★ skip 必须成功（带理由）');

    const history = await ledger.history('s-qs-3', 500);
    const settled = history.filter((one) => one?.kind === 'queue').at(-1);
    const reason = String(settled?.reason ?? '');
    assert.equal(
        settled?.queue?.id,
        makeQueueId('把结算流程的提示文案改短一点'),
        '★★ 只有一条 open → 必须挑它',
    );
    assert.equal(settled?.queue?.status, 'dropped', '★★ 那条要真的销掉');
    assert.match(reason, /相似度=0[.]923/u, '★★ reason 里要写清相似度');
    assert.match(reason, /候选=1 条/u, '★★ reason 里要写清只有 1 条候选');
    assert.equal(reduceQueueEntries(history).length, 0, '★★ 队列里不该再有 open 条目');
});

test('★★ ④ 一条 open 都没有 → 行为与改动前一样：失败留痕，不许静默', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({
        ledger,
        now: () => 0,
        routeState: {
            pending: () => ({
                quote: '某句话',
                hint: '某句话',
                near: '',
                conf: 0.9,
                userText: '某句话',
            }),
            settled: () => null,
            resolve: () => {},
        },
    });
    const tool = defs.find((one) => one.name === 'goal_contract');
    assert.ok(tool, '★ 必须有 goal_route');
    const exec = { agent: { session: { id: 's-qs-4' } } };

    // 历史里只有一条**早就 dropped** 的条目 → 一条 open 都没有。
    await ledger.append({
        goalId: 's-qs-4',
        revision: 1,
        at: 0,
        kind: 'queue',
        queue: { id: makeQueueId('乙'), text: '乙', status: 'dropped', at: 0 },
        reason: '测试用的队列条目（早就 dropped 了）',
        by: 'model',
    });

    const skipped = await tool.execute({ action: 'skip', reason: '这次不需要' }, exec);
    assert.equal(skipped?.ok, true, '★ 结算失败不许让整个路由失败（skip 仍然要成功）');

    const history = await ledger.history('s-qs-4', 500);
    const queueEntries = history.filter((one) => one?.kind === 'queue');
    const failed = queueEntries.filter((one) => String(one?.reason ?? '').includes('兜底也失败'));
    assert.equal(failed.length, 1, '★★ 一条 open 都没有时，账本必须新增一条 kind:queue 的失败记录');
    assert.match(String(failed[0]?.reason ?? ''), /兜底也失败/u, '★★ 那条失败记录的 reason 必须含「兜底也失败」');
    assert.equal(
        queueEntries.filter((one) => String(one?.queue?.status ?? '') === 'dropped').length,
        2,
        '★ 失败留痕是在最近那条旁边再写一条，状态不被改动',
    );
    assert.equal(reduceQueueEntries(history).length, 0, '★★ 队列里没有 open 条目');
});

test('★★ ⑤ 按 id 精确匹配得上 → 不许走兜底（回归保护：老路径一个字没动）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({
        ledger,
        now: () => 0,
        routeState: {
            // ★ 与队列里那条逐字相同 → 按 id 匹配得上 → 压根不该进兜底分支。
            pending: () => ({
                quote: '甲',
                hint: '甲',
                near: '',
                conf: 0.9,
                userText: '甲',
            }),
            settled: () => null,
            resolve: () => {},
        },
    });
    const tool = defs.find((one) => one.name === 'goal_contract');
    assert.ok(tool, '★ 必须有 goal_route');
    const exec = { agent: { session: { id: 's-qs-5' } } };

    await ledger.append({
        goalId: 's-qs-5',
        revision: 1,
        at: 0,
        kind: 'queue',
        queue: { id: makeQueueId('甲'), text: '甲', status: 'open', at: 0 },
        reason: '测试用的队列条目',
        by: 'model',
    });

    const skipped = await tool.execute({ action: 'skip', reason: '这次不需要' }, exec);
    assert.equal(skipped?.ok, true, '★ skip 必须成功（带理由）');

    const history = await ledger.history('s-qs-5', 500);
    const settled = history.filter((one) => one?.kind === 'queue').at(-1);
    const reason = String(settled?.reason ?? '');
    assert.equal(settled?.queue?.id, makeQueueId('甲'), '★★ 匹配得上就销那一条');
    assert.equal(settled?.queue?.status, 'dropped', '★★ 状态要真的改');
    assert.ok(
        !reason.includes('兜底结算'),
        '★★ 按 id 匹配上了就不该走兜底（reason 里不许出现「兜底结算」）',
    );
});

test('★★ ⑥ 相似度算法本身（纯函数）：像的分数高、不像的是 0、全不像时返回 null', () => {
    assert.equal(textSimilarity('甲', '甲'), 1, '★★ 同一段文字相似度必须是 1');
    assert.equal(textSimilarity('甲', '乙'), 0, '★★ 单字完全不像时必须是 0');
    assert.equal(textSimilarity('把结算流程的提示文案改短一点', '把结算流程的提示文案改短一些'), 24 / 26);
    assert.equal(
        textSimilarity('把登录页的按钮颜色改成深蓝', '把结算流程的提示文案改短一些'),
        0,
        '★★ 毫不相干的两句必须是 0',
    );
    const picked = pickMostSimilarQueueEntry(
        [
            { id: 'a', text: '把登录页的按钮颜色改成深蓝' },
            { id: 'b', text: '把结算流程的提示文案改短一点' },
            { id: 'c', text: '把设置页的字号放大两号' },
        ],
        ['把结算流程的提示文案改短一些'],
    );
    assert.equal(picked?.entry?.id, 'b', '★★ 纯函数也要挑中间那条');
    assert.equal(picked?.candidates, 3, '★★ 候选条数要如实报出来');
    assert.equal(
        pickMostSimilarQueueEntry([{ id: 'x', text: '把登录页的按钮颜色改成深蓝' }], ['今天天气不错']),
        null,
        '★★ 全都不像时返回 null（调用方按「配不上」处理，不许硬配）',
    );
});

test('★★★ ⑦ task-4：完全不像的两句话 → 返回 null（配不上就是配不上）', () => {
    // ★ 「把日志级别改成 debug」与「修复飞书卡片回调」毫无共同片段（相似度 0）。
    assert.equal(
        textSimilarity('把日志级别改成 debug', '修复飞书卡片回调'),
        0,
        '★ 用例前提：这两句的相似度必须是 0',
    );
    assert.equal(
        pickMostSimilarQueueEntry(
            [{ id: 'a', text: '把日志级别改成 debug' }],
            ['修复飞书卡片回调'],
        ),
        null,
        '★★★ 完全不像 → 必须返回 null（不许配上）',
    );
});

test('★★★ ⑧ task-4：高度相似的两句 → 配上（阈值不许把真像的一对也拦掉）', () => {
    const picked = pickMostSimilarQueueEntry(
        [{ id: 'a', text: '修复飞书卡片回调按钮没反应' }],
        ['修复飞书卡片回调按钮点击无反应'],
    );
    assert.ok(picked, '★★★ 高度相似 → 必须配上');
    assert.equal(picked?.entry?.id, 'a', '★★★ 配上的就是那条');
    assert.ok(
        Number(picked?.score ?? 0) >= SIMILARITY_MIN,
        `★★★ 分数必须够阈值（实际 ${picked?.score}，阈值 ${SIMILARITY_MIN}）`,
    );
    assert.equal(picked?.minScore, SIMILARITY_MIN, '★★★ 返回值要带 minScore（便于排查）');
});

test('★★★ ⑨ task-4：分数刚好低于阈值 → 返回 null（**有相似度也不许配**）', () => {
    // ★ 「修复飞书卡片回调按钮没反应」与「飞书卡片回调返回 500」相似度 0.4545 ——
    //   大于 0（老口径 `score <= 0` 会配上！）但小于阈值 0.5 → **必须配不上**。
    const score = textSimilarity('修复飞书卡片回调按钮没反应', '飞书卡片回调返回 500');
    assert.ok(score > 0, '★ 用例前提：这两句**有**相似度（老口径会配上）');
    assert.ok(score < SIMILARITY_MIN, '★ 用例前提：分数刚好低于阈值');
    assert.equal(
        pickMostSimilarQueueEntry(
            [{ id: 'a', text: '修复飞书卡片回调按钮没反应' }],
            ['飞书卡片回调返回 500'],
        ),
        null,
        '★★★ 低于阈值 → 必须返回 null（不许配）',
    );
});
