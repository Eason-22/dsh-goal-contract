/**
 * ★★ task-23：**直接销账**的独立入口 `goal_settle_queue`（不必绕道 goal_route）。
 *
 * ★ 为什么要有这个入口：销账原本只有 goal_route 一个入口 ——
 *   模型觉得某件事处理完了、直接干活忘了路由，那条待办就**永远 open**
 *   （用户报的「旧事重提」的深层原因之一）。
 *   这里多开一个口：模型能直接把某条待办销成 done / dropped。
 *
 * ★ 账本用 `createLedger(memoryLedgerPort())`：不连真账本、不起 DSH、不碰磁盘。
 *
 * ★★ **本文件不改任何全局**（Date.now / 环境变量 / globalThis 都不碰）：
 *   这个仓把所有用例装进**同一进程**跑，改了会泄漏到整轮，把毫不相干的用例弄红。
 *   时刻一律用 `now: () => 0` 注入 + 固定 `at: 0`（不是 monkey-patch 时间）。
 *
 * ★ 本文件**不写命名辅助函数**（与 test/queue-fallback-similarity.test.mjs 同口径：
 *   图谱闸把测试里的辅助函数也算成「新增函数」），一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { makeQueueId, reduceQueueEntries } from '../src/queue.js';

test('★★ ① 按 id 销账成功：账本里那一条变 done，且**只有那一条**变', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({
        ledger,
        // ★ 时刻固定：不碰 Date.now（同一进程里改全局会泄漏到整轮用例）。
        now: () => 0,
    });
    const tool = defs.find((one) => one.name === 'goal_todo');
    assert.ok(tool, '★ 必须有 goal_todo 这个工具');
    const exec = { agent: { session: { id: 's-sq-1' } } };

    for (const text of ['把登录页的按钮颜色改成深蓝', '把结算流程的提示文案改短一些']) {
        await ledger.append({
            goalId: 's-sq-1',
            revision: 1,
            at: 0,
            kind: 'queue',
            queue: { id: makeQueueId(text), text, status: 'open', at: 0 },
            reason: '测试用的队列条目',
            by: 'model',
        });
    }

    const before = (await ledger.history('s-sq-1', 500)).length;
    const result = await tool.execute(
        { action: 'settleQueue', id: makeQueueId('把结算流程的提示文案改短一些'), status: 'done', reason: '已经改完了' },
        exec,
    );
    assert.equal(result?.ok, true, '★ 按 id 销账必须成功');
    assert.equal(
        result?.settledId,
        makeQueueId('把结算流程的提示文案改短一些'),
        '★★ 销掉的必须就是指定的那一条',
    );
    assert.equal(result?.settledStatus, 'done', '★★ 目标状态必须是 done');
    assert.equal(result?.changed, true, '★★ 状态确实改了');
    assert.equal(result?.matchedBy, 'id', '★★ 要标明是按 id 精确挑中的');
    assert.equal(result?.similarity, undefined, '★ 按 id 挑时不带相似度');

    const history = await ledger.history('s-sq-1', 500);
    assert.equal(history.length, before + 1, '★★ 账本只许多一条（改状态是 append-only）');
    const written = history.at(-1);
    assert.equal(written?.kind, 'queue', '★★ 新增的那条必须是 kind=queue');
    assert.equal(
        written?.queue?.id,
        makeQueueId('把结算流程的提示文案改短一些'),
        '★★ 改的是指定的那一条',
    );
    assert.equal(written?.queue?.status, 'done', '★★ 那一条的状态要真的变成 done');
    assert.equal(written?.by, 'model', '★★ 留痕要写清「谁销的」');
    assert.ok(
        String(written?.reason ?? '').includes('已经改完了'),
        '★★ reason 里要留痕「为什么销」',
    );

    // ★★ 只有那一条变：另一条还开着（不许顺手把别的也销了）。
    const stillOpen = reduceQueueEntries(history).map((one) => String(one?.id ?? ''));
    assert.equal(stillOpen.length, 1, '★★ 只销了一条，另一条还开着');
    assert.ok(
        stillOpen.includes(makeQueueId('把登录页的按钮颜色改成深蓝')),
        '★★ 没被指定的那条不许被误销',
    );
    console.log(`★ 销掉的条目：${written?.queue?.text}（status=${written?.queue?.status}）`);
});

test('★★ ② 按文字片段销账：三条 open 里挑中**对的那条**（不是第一条也不是最后一条）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ ledger, now: () => 0 });
    const tool = defs.find((one) => one.name === 'goal_todo');
    assert.ok(tool, '★ 必须有 goal_todo 这个工具');
    const exec = { agent: { session: { id: 's-sq-2' } } };

    // 三条 open 待办：登录页 / 结算流程 / 设置页（中间那条才是这次要销的）。
    for (const text of [
        '把登录页的按钮颜色改成深蓝',
        '把结算流程的提示文案改短一点',
        '把设置页的字号放大两号',
    ]) {
        await ledger.append({
            goalId: 's-sq-2',
            revision: 1,
            at: 0,
            kind: 'queue',
            queue: { id: makeQueueId(text), text, status: 'open', at: 0 },
            reason: '测试用的队列条目',
            by: 'model',
        });
    }
    assert.equal(
        reduceQueueEntries(await ledger.history('s-sq-2', 500)).length,
        3,
        '★ 造完历史就该有 3 条 open',
    );

    // ★ 与中间那条只差一个字 → 按 id 匹配不上 → 走「按文字挑最像的」。
    const result = await tool.execute(
        { action: 'settleQueue', text: '把结算流程的提示文案改短一些', status: 'dropped', reason: '这条路走不通，不做了' },
        exec,
    );
    assert.equal(result?.ok, true, '★ 按文字销账必须成功');
    assert.equal(result?.matchedBy, 'text', '★★ 要标明是按文字挑的');
    assert.equal(
        result?.settledId,
        makeQueueId('把结算流程的提示文案改短一点'),
        '★★★ 必须挑中中间那条（不是第一条、也不是最后一条）',
    );
    assert.equal(result?.settledStatus, 'dropped', '★★ 目标状态必须是 dropped');
    assert.ok(
        Number(result?.similarity ?? 0) > 0.9,
        '★★ 要报出相似度分数（证明是按文字挑的，不是瞎挑的）',
    );

    const history = await ledger.history('s-sq-2', 500);
    const written = history.filter((one) => one?.kind === 'queue').at(-1);
    assert.equal(
        written?.queue?.id,
        makeQueueId('把结算流程的提示文案改短一点'),
        '★★★ 账本里改的必须是中间那条',
    );
    assert.equal(written?.queue?.status, 'dropped', '★★ 那一条要真的销掉');
    assert.ok(
        String(written?.reason ?? '').includes('这条路走不通'),
        '★★ reason 里要留痕「为什么销」',
    );
    // ★★ 另外两条不许被误销。
    const stillOpen = reduceQueueEntries(history).map((one) => String(one?.id ?? ''));
    assert.equal(stillOpen.length, 2, '★★ 另外两条还挂在队列里（没被误销）');
    assert.ok(stillOpen.includes(makeQueueId('把登录页的按钮颜色改成深蓝')));
    assert.ok(stillOpen.includes(makeQueueId('把设置页的字号放大两号')));
    console.log(
        `★ 按文字挑中的是：${result?.settledText}`
        + `（相似度 ${Number(result?.similarity ?? 0).toFixed(3)} · 候选 3 条）`,
    );
});

test('★★★ ③ 按文字挑不中：明确失败 + **账本一条都不写**', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ ledger, now: () => 0 });
    const tool = defs.find((one) => one.name === 'goal_todo');
    assert.ok(tool, '★ 必须有 goal_todo 这个工具');
    const exec = { agent: { session: { id: 's-sq-3' } } };

    for (const text of ['把登录页的按钮颜色改成深蓝', '把设置页的字号放大两号']) {
        await ledger.append({
            goalId: 's-sq-3',
            revision: 1,
            at: 0,
            kind: 'queue',
            queue: { id: makeQueueId(text), text, status: 'open', at: 0 },
            reason: '测试用的队列条目',
            by: 'model',
        });
    }

    const before = (await ledger.history('s-sq-3', 500)).length;
    const result = await tool.execute(
        { action: 'settleQueue', text: '今天天气不错', status: 'done', reason: '想销一条' },
        exec,
    );
    assert.equal(result?.ok, false, '★★★ 挑不中必须失败（不许静默）');
    assert.equal(result?.status, 'error', '★★★ 状态必须是 error');
    assert.match(String(result?.message ?? ''), /没有找到/u, '★★★ 失败信息要说清「没找到」');
    assert.match(String(result?.message ?? ''), /没有写入账本/u, '★★★ 失败信息要说清「账本没写」');
    // ★★ 要说清「现在有几条 open、分别是什么」—— 调用方据此改口。
    assert.equal(result?.openCount, 2, '★★ 要报出当前有几条 open');
    assert.equal(result?.open?.length, 2, '★★ 要把当前 open 的条目列出来');
    assert.match(String(result?.open?.[0]?.text ?? ''), /把登录页的按钮颜色改成深蓝/u, '★★ 要列出条目的文字');
    assert.ok(
        String(result?.open?.[0]?.id ?? '').startsWith('q-'),
        '★★ 列表里要带 id（调用方据此改用 id 精确指定）',
    );

    // ★★★ 最关键的一条：**账本一条都不许写**。
    const after = await ledger.history('s-sq-3', 500);
    assert.equal(after.length, before, '★★★ 账本一条都不许写（调用前后条目数必须一样）');
    assert.equal(reduceQueueEntries(after).length, 2, '★★★ 两条 open 都还在（没被误销）');
    console.log(`★ 调用前条目数=${before} 调用后条目数=${after.length}（一条都没写）`);
});

test('★★★ ④ 按 id 找不到：明确失败 + **账本一条都不写**（不许退回「猜一条」）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ ledger, now: () => 0 });
    const tool = defs.find((one) => one.name === 'goal_todo');
    assert.ok(tool, '★ 必须有 goal_todo 这个工具');
    const exec = { agent: { session: { id: 's-sq-4' } } };

    await ledger.append({
        goalId: 's-sq-4',
        revision: 1,
        at: 0,
        kind: 'queue',
        queue: { id: makeQueueId('把登录页的按钮颜色改成深蓝'), text: '把登录页的按钮颜色改成深蓝', status: 'open', at: 0 },
        reason: '测试用的队列条目',
        by: 'model',
    });

    const before = (await ledger.history('s-sq-4', 500)).length;
    const result = await tool.execute(
        { action: 'settleQueue', id: 'q-doesnotexist', status: 'done', reason: '想销一条' },
        exec,
    );
    assert.equal(result?.ok, false, '★★★ id 找不到必须失败');
    assert.match(String(result?.message ?? ''), /没有 id=q-doesnotexist 的条目/u, '★★★ 要说清是哪条 id 没找到');
    assert.equal(result?.openCount, 1, '★★ 要报出当前有几条 open');
    assert.equal(result?.open?.length, 1, '★★ 要把当前 open 的条目列出来');

    const after = await ledger.history('s-sq-4', 500);
    assert.equal(after.length, before, '★★★ 账本一条都不许写（调用前后条目数必须一样）');
    assert.equal(reduceQueueEntries(after).length, 1, '★★★ 那条 open 还在（没被误销）');
    console.log(`★ 调用前条目数=${before} 调用后条目数=${after.length}（一条都没写）`);
});

test('★★ ⑤ 参数校验：status 不在白名单 / reason 为空 / 没给要销哪条 / 多余字段 → 都失败且不写账本', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ ledger, now: () => 0 });
    const tool = defs.find((one) => one.name === 'goal_todo');
    assert.ok(tool, '★ 必须有 goal_todo 这个工具');
    const exec = { agent: { session: { id: 's-sq-5' } } };

    await ledger.append({
        goalId: 's-sq-5',
        revision: 1,
        at: 0,
        kind: 'queue',
        queue: { id: makeQueueId('甲'), text: '甲', status: 'open', at: 0 },
        reason: '测试用的队列条目',
        by: 'model',
    });
    const before = (await ledger.history('s-sq-5', 500)).length;

    // ① status 不在白名单里（noted / open 都不许从这里销）。
    const badStatus = await tool.execute(
        { action: 'settleQueue', text: '甲', status: 'noted', reason: '想销一条' },
        exec,
    );
    assert.equal(badStatus?.ok, false, '★★ status 不在白名单必须失败');
    assert.match(String(badStatus?.message ?? ''), /status 只许是/u, '★★ 要说清 status 的取值范围');

    // ② reason 为空（没有理由的销账说不清）。
    const noReason = await tool.execute({ action: 'settleQueue', text: '甲', status: 'done', reason: '' }, exec);
    assert.equal(noReason?.ok, false, '★★ reason 为空必须失败');
    assert.match(String(noReason?.message ?? ''), /必须写 reason/u, '★★ 要说清 reason 必填');

    // ③ 既没给 id 也没给 text（不知道要销哪条）。
    const noTarget = await tool.execute({ action: 'settleQueue', status: 'done', reason: '想销一条' }, exec);
    assert.equal(noTarget?.ok, false, '★★ 不知道销哪条必须失败');
    assert.match(String(noTarget?.message ?? ''), /要销哪条/u, '★★ 要说清要给 id 或 text');

    // ④ 多余字段（白名单外的字段一律拒 —— 不许当没看见）。
    const extra = await tool.execute(
        { action: 'settleQueue', text: '甲', status: 'done', reason: '想销一条', hack: 'x' },
        exec,
    );
    assert.equal(extra?.ok, false, '★★ 多余字段必须失败');
    assert.match(String(extra?.message ?? ''), /不接受这些字段/u, '★★ 要点名是哪些字段不被接受');

    const afterList = await ledger.history('s-sq-5', 500);
    assert.equal(afterList.length, before, '★★★ 四种非法调用后账本一条都不许写');
    assert.equal(reduceQueueEntries(afterList).length, 1, '★★★ 那条 open 还在');
    console.log(`★ 四种非法调用：调用前条目数=${before} 调用后条目数=${afterList.length}（一条都没写）`);
});

test('★★ ⑥ 回归保护：goal_route 的既有销账路径**一个字都没变**（skip 仍按原样结账）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({
        ledger,
        now: () => 0,
        routeState: {
            // ★ 与队列里那条逐字相同 → 按 id 匹配得上 → 走老路径（不走兜底）。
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
    const routeTool = defs.find((one) => one.name === 'goal_contract');
    assert.ok(routeTool, '★ 必须有 goal_route');
    const exec = { agent: { session: { id: 's-sq-6' } } };

    await ledger.append({
        goalId: 's-sq-6',
        revision: 1,
        at: 0,
        kind: 'queue',
        queue: { id: makeQueueId('甲'), text: '甲', status: 'open', at: 0 },
        reason: '测试用的队列条目',
        by: 'model',
    });

    const skipped = await routeTool.execute({ action: 'skip', reason: '这次不需要' }, exec);
    assert.equal(skipped?.ok, true, '★ skip 必须成功（带理由）');

    const history = await ledger.history('s-sq-6', 500);
    const settled = history.filter((one) => one?.kind === 'queue').at(-1);
    const reason = String(settled?.reason ?? '');
    assert.equal(settled?.queue?.id, makeQueueId('甲'), '★★ 老路径仍按 id 销那一条');
    assert.equal(settled?.queue?.status, 'dropped', '★★ 老路径仍把状态改成 dropped');
    assert.match(reason, /目标路由 skip/u, '★★ 老路径的 reason 文案一个字都没变');
    assert.ok(
        !reason.includes('直接销账'),
        '★★ 老路径不许混进新工具的文案（新入口是另一条路径）',
    );
    assert.equal(reduceQueueEntries(history).length, 0, '★★ 老路径仍把队列清空');
    console.log(`★ goal_route 老路径的 reason：${reason}`);
});
