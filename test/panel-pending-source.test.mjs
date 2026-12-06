/**
 * task-127：浮窗的**取数口径统一**（状态路由）+ 投影的**子调用也认作废**。
 *
 * ★ 用户报的现象（原话）：「我之前说的要把已经答完的待回答的问题从那个代答的浮窗那里去掉，
 *   以及说我已经答过的被你撤销的也要从浮窗里面撤掉，这个还没有实现」
 *   ⇒ 现象：刷新浮窗时**先闪一遍**已经答过/作废掉的旧问题。
 *
 * ★ 根因（两半）：
 *   ① 浮窗取数有**两条口径不一致**的路：快照（投影状态）vs 状态路由（**合并了结算记录**）。
 *      投影状态**不认**「用户在正文里回答」与「作废」⇒ 拿它当数据 ⇒ 首屏闪一遍旧问题。
 *   ② `src/projection.js` 只在 `tool/call` 分支读 `voidCallIds`，
 *      **PTC 子调用分支 `tool/ptc-dispatch-start` 完全不读**
 *      ⇒ 子代理发起的作废在投影里永远不消失。
 *
 * ★ 这份用例钉住的行为（逐条）：
 *   ① `loadPendingQuestionsView` **只**以状态路由那份为准（快照**绝不**当数据源返回）；
 *   ② 浮窗**不直接上屏**投影视图推来的那份（它没合并结算 ⇒ 画出来就是旧问题）；
 *   ③ 投影的 PTC 子调用分支**也**读 `voidCallIds` ⇒ 那条真的变 `voided`。
 *
 * ★★ task-141（2026-12-06）：**界面结构变了**（task-128：铃铛 + 右侧覆盖式抽屉），
 *   「怎么观察」跟着新结构走，**保护的行为一条不许降**：
 *   · 老口径：入口是那个「查看待你回答的模型提问（还有 N 个）」按钮，
 *     **没有待答问题时整块不渲染** ⇒ 靠「入口在不在 / 整块渲不渲染」判断。
 *   · 新口径：**铃铛永远在**（用户拍板：没题时灰、不消失）⇒ 「入口在不在」恒真、
 *     「整块渲不渲染」也恒真 ⇒ 只能改看**抽屉里那张卡画没画**：
 *       · 「不该画的那张旧卡不许画」⇒ 抽屉里**没有**那张 `pending-questions-card`；
 *       · 「该画的那张卡照画」　　⇒ 抽屉里**有**那张 `pending-questions-card`。
 *   ★ 所以 `mountEntry` 渲染**两遍**：抽屉收起（看铃铛状态）+ 抽屉打开（看抽屉里的卡）。
 *   ★ 铃铛那几条断言**不是**替代品 —— 它们是**新口径自己的契约**（永远在 / 灰 / 不显示数字）。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
    createPendingQuestionsEntry,
    loadPendingQuestionsView,
    pendingListKeyOf,
} from '../src/client.js';
import {
    GOAL_ASK_TOOL_NAME,
    createGoalContractProjectionDefinition,
} from '../src/projection.js';

// ── 小工具 ───────────────────────────────────────────────────────────────────

/** 一条待答提问（形状 = 状态路由载荷 / 投影摘要里 `pending` 数组元素）。 */
const ENTRY = {
    callId: 'call-1',
    status: 'pending',
    title: '关于提问顺序',
    questions: [{ id: 'q1', question: '要不要按「先做能自动化的」排序？' }],
};

/**
 * 假 React（**像真 React 那样累积状态**：setter 的 updater 拿到的是**最新**那份）。
 * @param {any[]} states 钩子顺序的状态（view / open / drafts / errors / sent / busy）。
 */
function fakeReact(states) {
    const setters = [];
    const effects = [];
    const values = states.slice();
    let index = 0;
    return {
        setters,
        effects,
        values,
        runEffects: () => {
            for (const fn of effects) fn();
        },
        react: {
            createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
            useState: (initial) => {
                const i = index++;
                if (values[i] === undefined) values[i] = initial;
                const setter = (next) => {
                    const value = typeof next === 'function' ? next(values[i]) : next;
                    values[i] = value;
                    setters.push({ index: i, value });
                };
                return [values[i], setter];
            },
            useEffect: (fn) => { effects.push(fn); },
        },
    };
}

/** 把渲染树摊平：节点（含 props）与文字叶子。 */
function flatten(tree) {
    const nodes = [];
    const texts = [];
    const stack = [tree];
    while (stack.length > 0) {
        const node = stack.pop();
        if (typeof node === 'string' || typeof node === 'number') {
            texts.push(String(node));
            continue;
        }
        if (Array.isArray(node)) {
            for (const item of node) stack.push(item);
            continue;
        }
        if (!node || typeof node !== 'object') continue;
        if (node.props) nodes.push(node);
        const children = node.children ?? [];
        for (let i = children.length - 1; i >= 0; i -= 1) stack.push(children[i]);
    }
    return { nodes, texts };
}

/** 造一个 props，把假 face 交给组件（走 props.session.projections.faceOf）。 */
function propsWithFace(face, sessionId = 's1') {
    return {
        sessionId,
        session: { projections: { faceOf: () => face } },
    };
}

/**
 * 挂载「待答问题」入口（task-128 起 = 铃铛 + 右侧抽屉），等状态路由那份回来。
 *
 * ★★ task-141：入口（铃铛）**永远在** ⇒ 「画没画出来」不能看入口，
 *   只能看**抽屉里那张卡**。所以这里渲染**两遍**：
 *   · `closed` = 抽屉收起（open=false）⇒ 看**铃铛自己**的状态（灰/黄、角标数字、入口文案）；
 *   · `open`   = 抽屉打开（open=true）  ⇒ 看**抽屉里那张待答卡**画没画。
 *
 * @param {any} face 假投影脸。
 * @param {any} payload 状态路由回的那份载荷。
 * @returns {Promise<{firstTree: any, fetches: number, closed: any, open: any}>}
 */
async function mountEntry(face, payload) {
    let fetches = 0;
    const original = globalThis.fetch;
    globalThis.fetch = () => {
        fetches += 1;
        return Promise.resolve({ status: 200, json: () => Promise.resolve(payload) });
    };
    try {
        const props = propsWithFace(face);
        const host = fakeReact([null, false, {}, {}, {}, '']);
        const component = createPendingQuestionsEntry(host.react);
        const element = component(props);
        const firstTree = element.type(element.props);
        host.runEffects();
        await new Promise((resolve) => setTimeout(resolve, 0));
        // ★ 第二拍：把取回来的状态喂回去再渲染（模拟 React 的重渲染）。
        const renderWith = (open) => {
            const second = fakeReact([host.values[0], open, {}, {}, {}, '']);
            const component2 = createPendingQuestionsEntry(second.react);
            const element2 = component2(props);
            const tree = element2.type(element2.props);
            return { tree, ...flatten(tree) };
        };
        const closed = renderWith(false);
        const open = renderWith(true);
        return { firstTree, fetches, closed, open };
    } finally {
        globalThis.fetch = original;
    }
}

// ── ① 取数口径：状态路由是唯一权威 ───────────────────────────────────────────

test('★ task-127 ①a：快照里有已答/已作废条目、状态路由里没有 ⇒ 取数给 **null**（快照那份**不**当数据源）', async () => {
    const snapshot = {
        pendingCount: 2,
        pending: [
            { ...ENTRY, callId: 'call-1', status: 'answered' },
            { ...ENTRY, callId: 'call-2', status: 'voided' },
        ],
    };
    const face = { getSnapshot: () => snapshot, subscribe: () => () => {} };
    const original = globalThis.fetch;
    globalThis.fetch = () => Promise.resolve({
        status: 200,
        json: () => Promise.resolve({ ok: true, sessionId: 's1', pendingCount: 0, pending: [] }),
    });
    try {
        const view = await loadPendingQuestionsView('s1', face);
        assert.equal(view, null, '★★ 状态路由说不了待答的事 ⇒ 取数给 null（快照那份**不**返回）');
    } finally {
        globalThis.fetch = original;
    }
});

test('★ task-127 ①b：快照与状态路由都有 ⇒ 取到的**必须**是状态路由那份（快照那份不许出现）', async () => {
    const snapshot = { pendingCount: 1, pending: [{ ...ENTRY, callId: 'snap-1' }] };
    const face = { getSnapshot: () => snapshot, subscribe: () => () => {} };
    const original = globalThis.fetch;
    globalThis.fetch = () => Promise.resolve({
        status: 200,
        json: () => Promise.resolve({
            ok: true,
            sessionId: 's1',
            pendingCount: 1,
            pending: [{ ...ENTRY, callId: 'route-1' }],
        }),
    });
    try {
        const view = await loadPendingQuestionsView('s1', face);
        assert.ok(view, '★ 取到了（状态路由答了）');
        assert.equal(view.pending.length, 1, '★ 就一条');
        assert.equal(view.pending[0].callId, 'route-1', '★★ 是**状态路由**那份（快照那条不许出现）');
        assert.equal(view.pending.some((one) => one.callId === 'snap-1'), false, '★★ 快照那条一条都不许混进来');
    } finally {
        globalThis.fetch = original;
    }
});

test('★ task-127 ①c：pendingListKeyOf：只认 callId + status；没条目 ⇒ 空串', () => {
    assert.equal(pendingListKeyOf({ pending: [{ callId: 'a', status: 'pending' }] }), 'a:pending', '★ 一条');
    assert.equal(
        pendingListKeyOf({ pending: [{ callId: 'a', status: 'pending' }, { callId: 'b', status: 'voided' }] }),
        'a:pending|b:voided',
        '★ 两条按顺序拼',
    );
    assert.equal(pendingListKeyOf({ pending: [] }), '', '★ 没有条目 ⇒ 空串');
    assert.equal(pendingListKeyOf(null), '', '★ 不是对象 ⇒ 空串');
    assert.equal(pendingListKeyOf({}), '', '★ 没有 pending 键 ⇒ 空串');
});

// ── ② 浮窗不直接上屏投影视图推来的那份 ───────────────────────────────────────

test('★ task-127 ②a：投影推来的那份说「待答」、状态路由说「已答」⇒ 抽屉里**不画**那张卡（不闪旧问题）', async () => {
    // ★ 投影那份：那条问题**还是**「待答」（投影不认正文答复 ⇒ 这就是旧问题的来源）。
    const projectionView = { pendingCount: 1, pending: [{ ...ENTRY, status: 'pending' }] };
    let subscriber = null;
    const face = {
        getSnapshot: () => projectionView,
        subscribe: (cb) => { subscriber = cb; return () => {}; },
    };
    // ★ 状态路由那份：**已答**（结算合并在里面了）。
    const payload = {
        ok: true,
        sessionId: 's1',
        pendingCount: 1,
        pending: [{ ...ENTRY, status: 'answered' }],
    };
    // ★★ task-141：抽屉**打开着**渲染 —— 新口径下入口（铃铛）永远在 ⇒
    //   「画没画」只能看**抽屉里那张卡**。
    const { fetches, open } = await mountEntry(face, payload);
    assert.equal(fetches, 1, '★ 挂载时取一次数');
    // ★★★ 行为保留（task-141）：**已答/已作废的那张旧卡不许画出来**。
    assert.equal(
        open.nodes.filter((node) => node.props?.['data-role'] === 'pending-questions-card').length,
        0,
        '★★ 状态路由说已答 ⇒ 那张旧卡不许画（不许闪一遍旧问题）',
    );
    assert.equal(
        open.nodes.filter((node) => node.props?.['data-role'] === 'pending-drawer-item').length,
        0,
        '★★ 抽屉目录里也不许有那条已答的提问',
    );
    assert.equal(
        open.texts.includes(ENTRY.questions[0].question),
        false,
        '★★ 那条旧问题的原文一个字都不许上屏',
    );
    // ★ 口径更新（task-128）：入口（铃铛）**永远在**，没题时是灰的、不显示数字。
    const bell = open.nodes.find((node) => node.props?.['data-role'] === 'pending-bell');
    assert.ok(bell, '★ 铃铛仍在（永远在，不消失）');
    assert.equal(bell.props['aria-expanded'], 'true', '★ 抽屉确实是打开着的（上面几条不是空转）');
    assert.equal(bell.props['data-state'], 'empty', '★ 0 条 ⇒ 灰色态');
    assert.equal(bell.props['data-count'], '0', '★ 计数是 0');
    assert.equal(
        open.nodes.filter((node) => node.props?.['data-role'] === 'pending-bell-badge').length,
        0,
        '★ 0 条不显示数字',
    );
});

test('★ task-127 ②b（回归）：状态路由说还在等 ⇒ 那张卡照画（抽屉里还能答）', async () => {
    const projectionView = { pendingCount: 1, pending: [{ ...ENTRY, status: 'pending' }] };
    const face = { getSnapshot: () => projectionView, subscribe: () => () => {} };
    const payload = {
        ok: true,
        sessionId: 's1',
        pendingCount: 1,
        pending: [{ ...ENTRY, status: 'pending' }],
    };
    const { fetches, closed, open } = await mountEntry(face, payload);
    assert.equal(fetches, 1, '★ 挂载时取一次数');
    assert.ok(open.tree, '★ 渲染出来了');
    // ★★★ 行为保留（task-141）：该画的那张卡**画出来了**（新口径下看抽屉里那张卡）。
    const cards = open.nodes.filter((node) => node.props?.['data-role'] === 'pending-questions-card');
    assert.equal(cards.length, 1, '★★ 那张待答的卡画出来了');
    assert.equal(cards[0].props['data-call-id'], 'call-1', '★★ 就是那一次提问');
    assert.equal(cards[0].props['data-status'], 'pending', '★★ 状态是待答');
    assert.equal(open.texts.includes(ENTRY.questions[0].question), true, '★★ 问题原文上屏了（一字不改）');
    // ★ 抽屉目录里也有那一条（点得开、答得了）。
    const items = open.nodes.filter((node) => node.props?.['data-role'] === 'pending-drawer-item');
    assert.equal(items.length, 1, '★ 抽屉目录里一条');
    assert.equal(items[0].props['data-call-id'], 'call-1', '★ 目录那条就是它');
    // ★ 入口（铃铛）**永远在**：有待答 ⇒ 黄色态 + 角标数字。
    const bell = open.nodes.find((node) => node.props?.['data-role'] === 'pending-bell');
    assert.ok(bell, '★ 铃铛在');
    assert.equal(bell.props['data-state'], 'pending', '★ 有待答 ⇒ pending 态');
    assert.equal(bell.props['data-count'], '1', '★ 计数是 1');
    const badge = open.nodes.find((node) => node.props?.['data-role'] === 'pending-bell-badge');
    assert.ok(badge, '★ 有角标');
    assert.equal(String(badge.children[0]), '1', '★ 角标显示数字');
    // ★ 收起态的入口文案（老口径那句「查看待你回答的模型提问（还有 N 个）」没丢）。
    const closedBell = closed.nodes.find((node) => node.props?.['data-role'] === 'pending-bell');
    assert.ok(closedBell, '★ 收起时铃铛也在');
    assert.equal(closedBell.props['aria-label'], '查看待你回答的模型提问（还有 1 个）', '★ 入口文案对');
    assert.equal(closedBell.props['data-count'], '1', '★ 收起时计数也是 1');
});

test('★ task-127 ②c：订阅推来的那份**变了** ⇒ 重新走状态路由取一次（投影只当信号）', async () => {
    const projectionView = { pendingCount: 0, pending: [] };
    let subscriber = null;
    const face = {
        getSnapshot: () => projectionView,
        subscribe: (cb) => { subscriber = cb; return () => {}; },
    };
    let fetches = 0;
    const original = globalThis.fetch;
    globalThis.fetch = () => {
        fetches += 1;
        return Promise.resolve({
            status: 200,
            json: () => Promise.resolve({
                ok: true,
                sessionId: 's1',
                pendingCount: fetches === 1 ? 0 : 1,
                pending: fetches === 1 ? [] : [{ ...ENTRY }],
            }),
        });
    };
    try {
        const props = propsWithFace(face);
        const host = fakeReact([null, false, {}, {}, {}, '']);
        const component = createPendingQuestionsEntry(host.react);
        const element = component(props);
        element.type(element.props);
        host.runEffects();
        await new Promise((resolve) => setTimeout(resolve, 0));
        assert.equal(fetches, 1, '★ 挂载时取一次数');
        // ★ 投影那份的待答清单**变了** ⇒ 重新取一次。
        // ★★ task-141（加强）：投影推来的那份**故意跟状态路由那份不是同一次提问** ⇒
        //   上屏的是哪一份，一眼就能看出来（投影那份**只当信号**，不许直接上屏）。
        subscriber({ pendingCount: 1, pending: [{ ...ENTRY, callId: 'call-from-projection' }] });
        await new Promise((resolve) => setTimeout(resolve, 0));
        assert.equal(fetches, 2, '★★ 投影那份变了 ⇒ 又走了一次状态路由');
        const second = fakeReact([host.values[0], true, {}, {}, {}, '']);
        const component2 = createPendingQuestionsEntry(second.react);
        const element2 = component2(props);
        const tree = element2.type(element2.props);
        const { nodes } = flatten(tree);
        // ★★★ 行为保留（task-141）：上屏的是**状态路由那份**（抽屉里那张卡）。
        const cards = nodes.filter((node) => node.props?.['data-role'] === 'pending-questions-card');
        assert.equal(cards.length, 1, '★★ 重新取回来之后那张卡画出来了');
        assert.equal(cards[0].props['data-call-id'], 'call-1', '★★ 是**状态路由**那份（投影那份不许直接上屏）');
        assert.equal(
            cards[0].props['data-call-id'] === 'call-from-projection',
            false,
            '★★ 投影推来的那份一个字都不许上屏',
        );
        // ★ 入口永远在 ⇒ 看铃铛自己的状态（新口径）。
        const bell = nodes.find((node) => node.props?.['data-role'] === 'pending-bell');
        assert.ok(bell, '★ 铃铛在');
        assert.equal(bell.props['data-state'], 'pending', '★ 有待答 ⇒ pending 态');
        assert.equal(bell.props['data-count'], '1', '★ 计数是 1');
    } finally {
        globalThis.fetch = original;
    }
});

// ── ③ 投影的 PTC 子调用分支也认作废 ─────────────────────────────────────────

test('★ task-127 ③a：PTC 子调用（子代理）发起的作废 ⇒ 投影里那条真的变 voided', () => {
    const definition = createGoalContractProjectionDefinition();
    let state = definition.init({ sessionId: 's1' }, 0);
    // ★ 主代理先挂了一条问题。
    state = definition.apply(state, {
        type: 'tool/call',
        data: {
            name: GOAL_ASK_TOOL_NAME,
            callId: 'call-1',
            arguments: JSON.stringify({ questions: [{ id: 'q1', question: '第一问' }] }),
        },
    });
    assert.equal(state.pending.length, 1, '★ 挂了一条');
    assert.equal(state.pending[0].status, 'pending', '★ 还是待答');
    // ★★ 子代理走 PTC 子调用发起了作废（以前这条分支**不读** voidCallIds ⇒ 撤不掉）。
    state = definition.apply(state, {
        type: 'tool/ptc-dispatch-start',
        data: {
            name: GOAL_ASK_TOOL_NAME,
            subCallId: 'sub-1',
            arguments: JSON.stringify({ voidCallIds: ['call-1'] }),
        },
    });
    assert.equal(state.pending.length, 1, '★ 没有凭空多出一条');
    assert.equal(state.pending[0].status, 'voided', '★★ 子代理发起的作废 ⇒ 那条真的变成 voided');
});

test('★ task-127 ③b：PTC 子调用**既问又撤** ⇒ 新记一条 + 旧那条被撤', () => {
    const definition = createGoalContractProjectionDefinition();
    let state = definition.init({ sessionId: 's1' }, 0);
    state = definition.apply(state, {
        type: 'tool/call',
        data: {
            name: GOAL_ASK_TOOL_NAME,
            callId: 'call-1',
            arguments: JSON.stringify({ questions: [{ id: 'q1', question: '第一问' }] }),
        },
    });
    state = definition.apply(state, {
        type: 'tool/ptc-dispatch-start',
        data: {
            name: GOAL_ASK_TOOL_NAME,
            subCallId: 'sub-2',
            arguments: JSON.stringify({
                questions: [{ id: 'q2', question: '第二问' }],
                voidCallIds: ['call-1'],
            }),
        },
    });
    assert.equal(state.pending.length, 2, '★ 两条');
    const old = state.pending.find((one) => one.callId === 'call-1');
    const fresh = state.pending.find((one) => one.callId === 'sub-2');
    assert.equal(old.status, 'voided', '★★ 旧那条被撤了');
    assert.equal(fresh.status, 'pending', '★★ 新那条照常待答');
});
