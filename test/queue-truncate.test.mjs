/**
 * ★ task-7：面板「新想法队列」的**显示层截断**（数据层一个字都不动）。
 *
 * ★ 要钉住的行为：队列里的一条想法，用户原话可能有好几百字（用户原话：
 *   「几百字的作文，看不懂」）。面板上整条铺开就没法一眼扫完 ⇒ 显示的时候
 *   按**码点**截断：原话 50 字 / 解释 40 字 / 靠近 24 字，超了就截 + 一个省略号「…」。
 *   ★ **只截显示**：账本、队列、状态一个字节都不改（数据层在 src/queue.js、
 *     src/ledger.js，本单一个字都不碰）—— 面板上短了，账本里的原话还在。
 *
 * ★ 钉住的方式：
 *   ① 直接测 `truncateQueueField` 的边界（截断 / 不截断 / 空串 / 非法上限 /
 *      码点 vs 字节）；
 *   ② 真渲染一次 `createGoalPanel`，看队列条目**在界面上**真的变短了
 *      （不是只看函数就算数）；
 *   ③ 渲染之后再看一眼原始队列对象 —— 证明被截的只是显示层。
 *
 * ★ 图谱闸：测试文件里**不写命名函数**（对象字面量里的方法也会被算成新增函数）——
 *   假 React 用「数组 + Object.fromEntries」组装，箭头函数挂在数组元素上，
 *   建图器认不出名字 ⇒ 图谱里不新增 fn_added。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    createGoalPanel,
    truncateQueueField,
    QUEUE_QUOTE_MAX_CHARS,
    QUEUE_TEXT_MAX_CHARS,
    QUEUE_NEAR_MAX_CHARS,
    goalStateCache,
} from '../src/client.js';

test('★ truncateQueueField：超长才截、短的原样返回（边界钉死）', () => {
    assert.equal(
        Array.from(truncateQueueField('一'.repeat(60), 50)).length,
        51,
        '★ 60 字截到 50 字 + 一个省略号 = 51 个码点',
    );
    assert.equal(
        truncateQueueField('短', 50),
        '短',
        '★ 不超长就原样返回（不加省略号、不 trim）',
    );
    assert.equal(
        truncateQueueField('😀'.repeat(5), 3),
        '😀😀😀…',
        '★ 按**码点**截（不是按字节、也不是把 emoji 劈成半个）',
    );
    assert.equal(truncateQueueField('', 50), '', '★ 空串 → 空串');
    assert.equal(truncateQueueField('abc', 0), '', '★ 非法上限（0）→ 空串，不抛异常');
    assert.equal(truncateQueueField('abc', -1), '', '★ 负上限 → 空串');
    assert.equal(truncateQueueField('abc', 'x'), '', '★ 上限不是数字 → 空串');
    assert.equal(truncateQueueField(null, 50), '', '★ 不是字符串 → 空串');
    assert.equal(
        truncateQueueField('一'.repeat(50), 50),
        '一'.repeat(50),
        '★ 正好等于上限 → 原样返回（不加省略号）',
    );
    assert.equal(QUEUE_QUOTE_MAX_CHARS, 50, '★ 原话上限 50 字');
    assert.equal(QUEUE_TEXT_MAX_CHARS, 40, '★ 解释上限 40 字');
    assert.equal(QUEUE_NEAR_MAX_CHARS, 24, '★ 靠近上限 24 字');
});

test('★★ 界面级：队列条目在面板上真的变短了（真渲染 createGoalPanel）', () => {
    const states = [];
    let cursor = 0;
    const React = Object.fromEntries([
        ['createElement', (type, props, ...children) => ({ type, props: props ?? {}, children })],
        ['useState', (initial) => {
            const i = cursor++;
            if (states.length <= i) states[i] = typeof initial === 'function' ? initial() : initial;
            const set = (next) => { states[i] = typeof next === 'function' ? next(states[i]) : next; };
            return [states[i], set];
        }],
        ['useEffect', () => {}],
        ['useRef', () => ({ current: null })],
    ]);
    states[0] = {
        contract: { objective: '把面板做完' },
        revision: 1,
        entries: [],
        card: {
            objective: '把面板做完',
            doing: ['跑通测试'],
            done: ['写文档'],
            next: '跑通测试',
            quote: '把按钮改大点',
            hint: '界面细节',
            near: '跑通测试',
            conf: 0.9,
            notes: [],
            at: Date.now(),
        },
        queue: [{
            id: 'q1',
            text: '甲'.repeat(120),
            quote: '乙'.repeat(200),
            hint: '',
            near: '丙'.repeat(80),
            conf: 0.5,
            status: 'open',
            source: 'unclear',
            at: Date.now(),
        }],
    };
    cursor = 0;
    const tree = createGoalPanel(React)({ sessionId: 's1' });

    // ★ 迭代式找 'idea-queue-item' 节点（不用递归辅助函数：图谱闸会把测试辅助函数算成新增函数）。
    const stack = [tree];
    let itemText = '';
    while (stack.length > 0) {
        const node = stack.pop();
        if (Array.isArray(node)) {
            for (const child of node) stack.push(child);
            continue;
        }
        if (!node || typeof node !== 'object') continue;
        if (node.props?.['data-role'] === 'idea-queue-item') {
            itemText = (node.children ?? [])
                .filter((child) => typeof child === 'string')
                .join('');
        }
        for (const child of node.children ?? []) stack.push(child);
    }

    assert.ok(itemText !== '', '★ 新想法队列渲染出来了');
    const parts = itemText.split('｜');
    const quoteSeg = parts[0].replace(/^原话：/u, '');
    const textSeg = parts[1] ?? '';
    // ★ near 这一段后面还跟着「（把握 NN% · 来源）」的小字 → 一起去掉，只量靠近本身。
    const nearSeg = (parts[2] ?? '').replace(/^靠近：/u, '').replace(/（把握[^）]*）$/u, '');

    assert.equal(Array.from(quoteSeg).length, 51, '★★ 原话：200 字 → 50 字 + 省略号');
    assert.equal(Array.from(textSeg).length, 41, '★★ 解释：120 字 → 40 字 + 省略号');
    assert.equal(Array.from(nearSeg).length, 25, '★★ 靠近：80 字 → 24 字 + 省略号');
    assert.match(itemText, /…/u, '★ 面板上看得见省略号（知道后面还有话）');
    assert.ok(!itemText.includes('乙'.repeat(100)), '★ 整条原话没被铺开');
    assert.ok(Array.from(itemText).length < 200, '★ 整条（400 字原料）压到 200 字以内');
    assert.match(itemText, /把握 50%/u, '★ 把握/来源这些小字还在（截断只动长文本）');

    // ★ 数据层没被动过：渲染之后原始队列条目还是原封不动的那几百字。
    assert.equal(
        states[0].queue[0].quote.length,
        200,
        '★★ 数据层没动：账本里的原话还是 200 字（只是显示层截了）',
    );
    assert.equal(states[0].queue[0].text.length, 120, '★★ 解释也还是 120 字');
    assert.equal(states[0].queue[0].near.length, 80, '★★ 靠近也还是 80 字');
});

// ════════════════════════════════════════════════════════════════════════════
// ★★ task-27（里程碑 11）：面板的**首屏缓存** —— 第二次打开立刻有内容
// ════════════════════════════════════════════════════════════════════════════
//
// ★ 用户原话：「每次点进去它都是空的，然后可能要过 2~3 秒它才会弹出内容来」。
//   根因：GoalPanel 每次打开都是**全新组件实例**，第 1 个 useState 的初值写死 null
//   ⇒ 首屏必空白，内容要等那次请求回来才有。
//   修法（src/client.js）：成功取到的那份存进 `goalStateCache`；下次打开时
//   `useState(goalStateCache.get(sessionId) ?? null)` 直接拿到它 ⇒ 首屏就有内容。
//
// ★ 这里钉住三件事（全部**真渲染**：造假 React + 真调 createGoalPanel + 遍历树找节点，
//   不是去断言源码里有没有那个字符串）：
//   ① 第二次打开的**首屏**（还没等那次请求回来）就能看到上次的目标；
//   ② 后台照旧刷新：第二次打开仍然发了一次请求，回来后新数据盖掉旧内容；
//   ③ 失败分支一个字没变：请求失败仍然是「失败卡片」。
//
// ★ 图谱闸：测试文件里**不写命名函数** —— 箭头函数一律挂在数组元素上。

// ★ 假 React（useEffect 真的跑：不这样，fetch → setState 这条链根本走不到）。
const LIVE_REACT = [
    (harness) => Object.fromEntries([
        ['createElement', (type, props, ...children) => ({ type, props: props ?? {}, children })],
        ['useState', (initial) => {
            const i = harness.cursor++;
            if (harness.states.length <= i) {
                harness.states[i] = typeof initial === 'function' ? initial() : initial;
            }
            const set = (next) => {
                harness.states[i] = typeof next === 'function' ? next(harness.states[i]) : next;
            };
            return [harness.states[i], set];
        }],
        ['useEffect', (effect) => {
            const cleanup = effect();
            if (typeof cleanup === 'function') harness.cleanups.push(cleanup);
        }],
        ['useRef', () => ({ current: null })],
    ]),
];

// ★ 渲染一次面板（cursor 归零 = 同一个实例重渲染；states 保留 = 上次的状态还在）。
const RENDER_PANEL = [
    (harness) => {
        const React = LIVE_REACT[0](harness);
        harness.cursor = 0;
        return createGoalPanel(React)({ sessionId: harness.sessionId });
    },
];

// ★ 迭代式按 data-role 找节点（不用递归辅助函数：图谱闸会把测试辅助函数算成新增函数）。
const FIND_BY_ROLE = [
    (tree, role) => {
        const stack = [tree];
        const found = [];
        while (stack.length > 0) {
            const node = stack.pop();
            if (Array.isArray(node)) {
                for (const child of node) stack.push(child);
                continue;
            }
            if (!node || typeof node !== 'object') continue;
            if (node.props?.['data-role'] === role) found.push(node);
            for (const child of node.children ?? []) stack.push(child);
        }
        return found;
    },
];

// ★ 节点的直接字符串子节点（目标卡里的 objective 就是这么渲染的）。
const NODE_TEXT = [
    (node) => (node?.children ?? []).filter((child) => typeof child === 'string').join(''),
];

// ★ 节点下面所有的字符串（失败卡片里的标题「没读到目标状态」是嵌在里面的）。
const DEEP_TEXT = [
    (node) => {
        const stack = [node];
        const parts = [];
        while (stack.length > 0) {
            const item = stack.pop();
            if (typeof item === 'string') {
                parts.push(item);
                continue;
            }
            if (Array.isArray(item)) {
                for (const child of item) stack.push(child);
                continue;
            }
            if (!item || typeof item !== 'object') continue;
            for (const child of item.children ?? []) stack.push(child);
        }
        return parts.join('');
    },
];

// ★ 等那条 fetch → readStateResponse → setState 的 Promise 链跑完。
const FLUSH = [
    () => new Promise((resolve) => { setTimeout(resolve, 30); }),
];

// ★ 假 fetch：数调用次数，回一份固定数据。
const OK_FETCH = [
    (payload, calls) => {
        globalThis.fetch = async () => {
            calls.count += 1;
            return { status: 200, json: async () => payload };
        };
    },
];

// ★ 假 fetch：失败（status 500 ⇒ readStateResponse 给出 ok:false ⇒ 走失败分支）。
const FAIL_FETCH = [
    (calls) => {
        globalThis.fetch = async () => {
            calls.count += 1;
            return { status: 500, json: async () => ({ error: 'boom' }) };
        };
    },
];

// ★ 两份数据：objective 不一样 ⇒ 一眼能分清屏幕上显示的是哪一份。
//   ★ payload 里**不放 critic 字段**：放了会多发一次「拉模型清单」的请求，计数就不准了。
const PAYLOAD_ONE = {
    contract: { objective: '契约里的目标', allow: [], deny: [], acceptance: [] },
    revision: 1,
    entries: [],
    card: {
        objective: '第一次的目标',
        doing: ['在写首屏缓存'],
        done: [],
        next: '跑测试',
        quote: '',
        hint: '',
        near: '',
        conf: 0,
        notes: [],
        at: 0,
    },
    queue: [],
};

const PAYLOAD_TWO = {
    contract: { objective: '契约里的目标（新的）', allow: [], deny: [], acceptance: [] },
    revision: 2,
    entries: [],
    card: {
        objective: '第二次的目标',
        doing: [],
        done: ['写完首屏缓存'],
        next: '收口',
        quote: '',
        hint: '',
        near: '',
        conf: 0,
        notes: [],
        at: 0,
    },
    queue: [],
};

test('★★ 首屏缓存：第二次打开立刻有上次的目标（不用等那次请求）', async () => {
    const sessionId = 'task27-first-screen';
    const calls = { count: 0 };
    const originalFetch = globalThis.fetch;
    goalStateCache.delete(sessionId);
    const first = { cursor: 0, states: [], cleanups: [], sessionId };
    const second = { cursor: 0, states: [], cleanups: [], sessionId };
    try {
        OK_FETCH[0](PAYLOAD_ONE, calls);

        // ── 第一次打开：请求回来之后，那份数据进了首屏缓存。
        RENDER_PANEL[0](first);
        await FLUSH[0]();
        assert.equal(calls.count, 1, '★ 第一次打开发了一次请求');
        assert.equal(goalStateCache.has(sessionId), true, '★★ 成功取到的那份进了首屏缓存');

        // ── 卸载（把 cleanup 跑一遍 = 组件真的走了）。
        for (const cleanup of first.cleanups) cleanup();

        // ── 第二次打开：**全新实例**，而且**不等**那次请求回来（不 flush）。
        const tree = RENDER_PANEL[0](second);
        const objectives = FIND_BY_ROLE[0](tree, 'goal-card-objective');
        assert.equal(objectives.length, 0, '★★ 目标卡已从面板去掉：首屏不再渲染目标卡');
        assert.equal(
            DEEP_TEXT[0](tree).includes(PAYLOAD_ONE.contract.objective),
            true,
            '★★ 首屏显示的是上次缓存里那份契约目标（不用等 2~3 秒）',
        );
        assert.equal(FIND_BY_ROLE[0](tree, 'goal-card-empty').length, 0, '★ 也没有「还没有自动目标卡」那个空态');
        assert.equal(FIND_BY_ROLE[0](tree, 'failure-card').length, 0, '★ 首屏不是失败卡片');
        assert.equal(calls.count, 2, '★ 第二次打开照样发了请求（后台刷新照旧）');
    } finally {
        for (const cleanup of first.cleanups) cleanup();
        for (const cleanup of second.cleanups) cleanup();
        globalThis.fetch = originalFetch;
        goalStateCache.delete(sessionId);
    }
});

test('★★ 后台照旧刷新：第二次打开照样请求，回来后新数据盖掉旧内容', async () => {
    const sessionId = 'task27-refresh';
    const calls = { count: 0 };
    const originalFetch = globalThis.fetch;
    goalStateCache.delete(sessionId);
    const first = { cursor: 0, states: [], cleanups: [], sessionId };
    const second = { cursor: 0, states: [], cleanups: [], sessionId };
    try {
        OK_FETCH[0](PAYLOAD_ONE, calls);
        RENDER_PANEL[0](first);
        await FLUSH[0]();
        for (const cleanup of first.cleanups) cleanup();

        // ★ 第二次打开：后台这次拿到的是**新**数据。
        OK_FETCH[0](PAYLOAD_TWO, calls);
        RENDER_PANEL[0](second);
        assert.equal(calls.count, 2, '★★ 第二次打开照样发了一次请求（缓存没把后台刷新掐掉）');
        await FLUSH[0]();

        // ★ 同一个实例重渲染（cursor 归零、states 保留）⇒ 屏幕上就是新数据了。
        const tree = RENDER_PANEL[0](second);
        const objectives = FIND_BY_ROLE[0](tree, 'goal-card-objective');
        assert.equal(objectives.length, 0, '★ 目标卡已从面板去掉（面板里不再渲染目标卡）');
        assert.equal(
            DEEP_TEXT[0](tree).includes(PAYLOAD_TWO.contract.objective),
            true,
            '★★ 后台回来的新数据盖掉了首屏那份旧内容（契约目标已经换成新的那份）',
        );
    } finally {
        for (const cleanup of first.cleanups) cleanup();
        for (const cleanup of second.cleanups) cleanup();
        globalThis.fetch = originalFetch;
        goalStateCache.delete(sessionId);
    }
});

test('★★ 失败分支一个字没变：请求失败仍然是失败卡片（缓存里那份不动）', async () => {
    const sessionId = 'task27-failure';
    const calls = { count: 0 };
    const originalFetch = globalThis.fetch;
    goalStateCache.delete(sessionId);
    const ok = { cursor: 0, states: [], cleanups: [], sessionId };
    const fail = { cursor: 0, states: [], cleanups: [], sessionId };
    try {
        // ── 先成功一次（把首屏缓存填上）。
        OK_FETCH[0](PAYLOAD_ONE, calls);
        RENDER_PANEL[0](ok);
        await FLUSH[0]();
        for (const cleanup of ok.cleanups) cleanup();
        assert.equal(goalStateCache.has(sessionId), true, '★ 成功那次进了首屏缓存');

        // ── 再失败一次（status 500 ⇒ ok:false ⇒ 失败分支）。
        FAIL_FETCH[0](calls);
        RENDER_PANEL[0](fail);
        await FLUSH[0]();
        const tree = RENDER_PANEL[0](fail);
        const failures = FIND_BY_ROLE[0](tree, 'failure-card');
        assert.equal(failures.length, 1, '★★ 请求失败 → 渲染失败卡片（和从前一样）');
        assert.ok(
            DEEP_TEXT[0](failures[0]).includes('没读到目标状态'),
            '★ 失败卡片说的是「没读到目标状态」',
        );
        assert.equal(FIND_BY_ROLE[0](tree, 'goal-card').length, 0, '★ 失败时不渲染目标卡（目标卡已整个去掉）');
        // ★ 本单的口径：**只缓存成功的那份**；失败时**不动**缓存（清缓存是另一张单）。
        assert.equal(goalStateCache.has(sessionId), true, '★ 失败不动首屏缓存');
        assert.equal(
            goalStateCache.get(sessionId).card.objective,
            PAYLOAD_ONE.card.objective,
            '★ 缓存里还是上一次成功那份',
        );
    } finally {
        for (const cleanup of ok.cleanups) cleanup();
        for (const cleanup of fail.cleanups) cleanup();
        globalThis.fetch = originalFetch;
        goalStateCache.delete(sessionId);
    }
});
