/**
 * 面板的「刷新信号」`refreshSeq`（`src/client.js`，2026-12-06 新口径）。
 *
 * ★★★ 为什么要有它（背景已核实，这里不重新论证）：
 *   插件**不再往会话日志写自定义事件**（宿主规则：事件类型不在宿主已知清单里
 *   ⇒ 整份日志拒绝解释 ⇒ 会话打不开）⇒ 投影那份 `{revision, contract, entries}`
 *   在新会话里**恒为空**（payload 为 null）⇒ 面板**拿不到数据**。
 *   ⇒ 面板改成：**看见宿主投影里的「刷新信号」变了 ⇒ 走现有那条状态路由重新取一次数**。
 *
 * ★ 这份用例钉住的行为：
 *   ① `readRefreshSeq` 只从视图里读那个数字，读不到就是 `null`（老投影没有这个字段）；
 *   ② `shouldRefetchOnRefreshSeq` 是**唯一判定**：变了才要重新取数；
 *   ③ `createRefreshSignalWatcher`：第一次只记基线（挂载时已经取过一次数了）；
 *      没变不取；变了才取（回调**只调一次**）；
 *   ④ **不许任何定时器 / 轮询**（事件驱动，不是轮询）——用桩把
 *      `setInterval` / `setTimeout` 计数，跑完必须是 0；
 *   ⑤ 视图里没有 contract / entries 时**不许抛错**（那是取数那份的事）。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
    createPendingQuestionsEntry,
    createRefreshSignalWatcher,
    readRefreshSeq,
    shouldRefetchOnRefreshSeq,
    subscribeGoalContractFace,
    STATE_ROUTE_PATH,
} from '../src/client.js';

// ── ① readRefreshSeq ───────────────────────────────────────────────────────

test('★ readRefreshSeq：视图里有数字 ⇒ 读出来；没有 / 不是数字 ⇒ null', () => {
    assert.strictEqual(readRefreshSeq({ refreshSeq: 0 }), 0, '★ 0 也是有效值（没刷新过）');
    assert.strictEqual(readRefreshSeq({ refreshSeq: 7 }), 7, '★ 读出来');
    assert.strictEqual(readRefreshSeq({}), null, '★ 老投影没有这个字段 ⇒ null');
    assert.strictEqual(readRefreshSeq({ refreshSeq: '7' }), null, '★ 不是数字 ⇒ null');
    assert.strictEqual(readRefreshSeq({ refreshSeq: Number.NaN }), null, '★ NaN ⇒ null');
    assert.strictEqual(readRefreshSeq(null), null, '★ 不是对象 ⇒ null');
    assert.strictEqual(readRefreshSeq(undefined), null, '★ undefined ⇒ null');
    assert.strictEqual(readRefreshSeq('refreshSeq'), null, '★ 字符串 ⇒ null');
});

// ── ② shouldRefetchOnRefreshSeq ───────────────────────────────────────────

test('★ shouldRefetchOnRefreshSeq：**变了**才要重新取数', () => {
    assert.strictEqual(shouldRefetchOnRefreshSeq(1, 2), true, '★ 变了 ⇒ 要取');
    assert.strictEqual(shouldRefetchOnRefreshSeq(2, 1), true, '★ 变了（往回退）⇒ 也要取');
    assert.strictEqual(shouldRefetchOnRefreshSeq(1, 1), false, '★ 没变 ⇒ 不取');
    assert.strictEqual(shouldRefetchOnRefreshSeq(0, 0), false, '★ 都是 0 ⇒ 不取');
});

test('★ shouldRefetchOnRefreshSeq：没有基线 / 没有信号 ⇒ **不判**（不取）', () => {
    assert.strictEqual(shouldRefetchOnRefreshSeq(null, 1), false, '★ 没有基线 ⇒ 不判（第一次只记基线）');
    assert.strictEqual(shouldRefetchOnRefreshSeq(undefined, 1), false, '★ 没有基线 ⇒ 不判');
    assert.strictEqual(shouldRefetchOnRefreshSeq(1, null), false, '★ 老投影没有这个字段 ⇒ 不判');
    assert.strictEqual(shouldRefetchOnRefreshSeq(1, undefined), false, '★ 没有信号 ⇒ 不判');
});

// ── ③ createRefreshSignalWatcher ───────────────────────────────────────────

test('★★★ createRefreshSignalWatcher：第一次只记基线（**不取数**）', () => {
    let calls = 0;
    const watch = createRefreshSignalWatcher(() => { calls += 1; });
    assert.strictEqual(watch({ refreshSeq: 3 }), false, '★ 第一次只记基线');
    assert.strictEqual(calls, 0, '★★ 第一次不许回调（挂载时已经取过一次数了）');
});

test('★★★ createRefreshSignalWatcher：没变 ⇒ 不取；变了 ⇒ 取（回调只调一次）', () => {
    let calls = 0;
    const watch = createRefreshSignalWatcher(() => { calls += 1; });

    watch({ refreshSeq: 1 });
    assert.strictEqual(watch({ refreshSeq: 1 }), false, '★ 没变 ⇒ 不取');
    assert.strictEqual(calls, 0, '★★ 没变 ⇒ 不许回调');

    assert.strictEqual(watch({ refreshSeq: 2 }), true, '★ 变了 ⇒ 要取');
    assert.strictEqual(calls, 1, '★★ 回调只调一次');

    assert.strictEqual(watch({ refreshSeq: 2 }), false, '★ 又没变 ⇒ 不取');
    assert.strictEqual(calls, 1, '★★ 不许重复回调');
});

test('★ createRefreshSignalWatcher：视图里没有 refreshSeq ⇒ **不判、不回调**', () => {
    let calls = 0;
    const watch = createRefreshSignalWatcher(() => { calls += 1; });
    assert.strictEqual(watch({ contract: null, entries: [] }), false, '★ 老投影没有这个字段 ⇒ 不判');
    assert.strictEqual(watch(null), false, '★ 不是对象 ⇒ 不判');
    assert.strictEqual(calls, 0, '★★ 不许回调');
});

test('★ createRefreshSignalWatcher：回调出错 ⇒ **吞掉**（不重试、不炸）', () => {
    let calls = 0;
    const watch = createRefreshSignalWatcher(() => {
        calls += 1;
        throw new Error('回调炸了');
    });
    watch({ refreshSeq: 1 });
    assert.doesNotThrow(() => watch({ refreshSeq: 2 }), '★★ 回调出错不许炸出来');
    assert.strictEqual(calls, 1, '★ 回调被调过（只调一次，不重试）');
});

test('★ createRefreshSignalWatcher：**每个订阅一份**（组件之间不会互相吃掉信号）', () => {
    let a = 0;
    let b = 0;
    const watchA = createRefreshSignalWatcher(() => { a += 1; });
    const watchB = createRefreshSignalWatcher(() => { b += 1; });

    watchA({ refreshSeq: 1 });
    assert.strictEqual(watchB({ refreshSeq: 1 }), false, '★ B 第一次只记基线');
    assert.strictEqual(watchA({ refreshSeq: 2 }), true, '★ A 变了 ⇒ A 要取');
    assert.strictEqual(a, 1, '★ A 回调了一次');
    assert.strictEqual(b, 0, '★★ B 没收过 A 的信号（各看各的）');
});

// ── ④ 不许轮询 ────────────────────────────────────────────────────────────

test('★★★ 刷新信号这条链**不建任何定时器**（事件驱动，不是轮询）', () => {
    const realSetInterval = globalThis.setInterval;
    const realSetTimeout = globalThis.setTimeout;
    let intervals = 0;
    let timeouts = 0;
    globalThis.setInterval = (...args) => { intervals += 1; return realSetInterval(...args); };
    globalThis.setTimeout = (...args) => { timeouts += 1; return realSetTimeout(...args); };
    try {
        let calls = 0;
        const watch = createRefreshSignalWatcher(() => { calls += 1; });
        for (let i = 0; i < 5; i += 1) watch({ refreshSeq: i });
        assert.strictEqual(calls, 4, '★ 信号变了就回调（第一次只记基线）');
        assert.strictEqual(intervals, 0, '★★ 一个定时器都不许建（不许轮询）');
        assert.strictEqual(timeouts, 0, '★★ 一个定时器都不许建（不许轮询）');
    } finally {
        globalThis.setInterval = realSetInterval;
        globalThis.setTimeout = realSetTimeout;
    }
});

// ── ⑤ 订阅那一层：信号变了才回调「重新取数」 ───────────────────────────────

/** 造一个假投影脸（宿主那张脸：getSnapshot + subscribe，监听器是零参数）。 */
function fakeFace(initialView) {
    let current = initialView;
    const listeners = [];
    return {
        getSnapshot: () => current,
        subscribe: (listener) => {
            listeners.push(listener);
            return () => {
                const at = listeners.indexOf(listener);
                if (at >= 0) listeners.splice(at, 1);
            };
        },
        set: (view) => { current = view; },
        notify: () => { for (const one of [...listeners]) one(); },
    };
}

test('★★★ subscribeGoalContractFace：refreshSeq 变了 ⇒ 回调「重新取数」', () => {
    const face = fakeFace({ refreshSeq: 1 });
    const views = [];
    let refreshes = 0;
    subscribeGoalContractFace(face, (view) => { views.push(view); }, () => { refreshes += 1; });

    face.notify();
    assert.strictEqual(refreshes, 0, '★ 第一次只记基线（挂载时已经取过一次数了）');
    assert.strictEqual(views.length, 1, '★ 视图要交给调用方');

    // ★ 同一个引用再推一次 ⇒ 视图真没变 ⇒ 既不重渲染，也不重新取数。
    face.notify();
    assert.strictEqual(refreshes, 0, '★★ 视图没变 ⇒ 不重新取数');
    assert.strictEqual(views.length, 1, '★ 视图没变 ⇒ 不重复渲染');

    face.set({ refreshSeq: 2 });
    face.notify();
    assert.strictEqual(refreshes, 1, '★★★ refreshSeq 变了 ⇒ 必须重新取一次数');
    assert.strictEqual(views.length, 2, '★ 新视图也交给调用方');
});

test('★ subscribeGoalContractFace：视图里**没有 contract / entries** ⇒ 不抛错', () => {
    const face = fakeFace({ refreshSeq: 1 });
    const views = [];
    let refreshes = 0;
    assert.doesNotThrow(() => {
        subscribeGoalContractFace(face, (view) => { views.push(view); }, () => { refreshes += 1; });
        face.notify();
        face.set({ refreshSeq: 2 });
        face.notify();
    }, '★★ 视图里没有 contract / entries 时不许炸');
    assert.strictEqual(views.length, 2, '★ 视图照样交给调用方');
    assert.strictEqual(refreshes, 1, '★ 刷新信号照样驱动重新取数');
});

test('★ subscribeGoalContractFace：拿不到投影脸 ⇒ **不抛**（返回空操作函数）', () => {
    assert.doesNotThrow(() => {
        const cancel = subscribeGoalContractFace(null, () => {});
        assert.strictEqual(typeof cancel, 'function', '★ 仍然给回一个取消订阅函数');
        cancel();
    }, '★★ 没有脸时不许炸');
});

// ── ⑥ 「待你回答的提问」入口（task-6）：刷新信号 ⇒ 重新取数 ──────────────────
//
// ★ 背景：task-3 给面板的 4 个入口接了刷新信号，唯独**这个入口**没接 ⇒
//   用户答复提问后 `refreshSeq` 变了，待答清单却停在旧状态（已答的还显示成待答）。
// ★ 这里钉住的行为（逐条）：
//   ① refreshSeq **变了** ⇒ 这个入口**重新取数**，走**现有那条**状态路由；
//   ② refreshSeq **没变** ⇒ **不取数**；
//   ③ 视图里**没有**待答相关字段 ⇒ **不抛错**、**不把界面打成空**；
//   ④ **全程不建任何定时器**（事件驱动，不是轮询）。

/** 一条待答提问（形状 = 状态路由载荷里 `pending` 数组元素）。 */
const PENDING_ENTRY = {
    callId: 'call-1',
    status: 'pending',
    title: '关于提问顺序',
    questions: [{ id: 'q1', question: '要不要按「先做能自动化的」排序？', options: [{ label: '按能自动化的排' }] }],
};

/**
 * 造一个假 React（**像真 React 那样累积状态**：setter 的 updater 拿到的是**最新**那份）。
 *
 * ★ 为什么这里要累积：本用例要验「视图缺字段时不许把界面打成空」——
 *   那条守卫是 `return prev`（保留手上那份）⇒ 假 React 若不累积，prev 永远是初始值
 *   （null）⇒ 「保留」与「清空」看起来一模一样 ⇒ 这条用例就验不出东西。
 *
 * @param {any[]} states 钩子顺序的状态（view / open / drafts / errors / sent / busy）。
 */
function pendingReact(states) {
    const setters = [];
    const effects = [];
    const values = states.slice();
    let index = 0;
    return {
        setters,
        effects,
        runEffects: () => {
            const cleanups = [];
            for (const fn of effects) {
                const cleanup = fn();
                if (typeof cleanup === 'function') cleanups.push(cleanup);
            }
            return cleanups;
        },
        react: {
            createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
            useState: (initial) => {
                const i = index++;
                if (i >= values.length) values[i] = initial;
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

/** 把渲染树摊平：节点（含 props）。 */
function pendingNodes(tree) {
    const nodes = [];
    const stack = [tree];
    while (stack.length > 0) {
        const node = stack.pop();
        if (Array.isArray(node)) {
            for (const item of node) stack.push(item);
            continue;
        }
        if (!node || typeof node !== 'object') continue;
        if (node.props) nodes.push(node);
        const children = node.children ?? [];
        for (let i = children.length - 1; i >= 0; i -= 1) stack.push(children[i]);
    }
    return nodes;
}

/**
 * 挂载「待你回答的提问」入口（走真实组件），并把状态路由的请求记下来。
 *
 * @param {any} face 假投影脸。
 * @param {any} payload 状态路由回的那份载荷。
 * @returns {Promise<{host: any, face: any, fetches: string[], state: () => any}>}
 */
async function mountPendingEntry(face, payload) {
    const fetches = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (url) => {
        fetches.push(String(url));
        return Promise.resolve({ status: 200, json: () => Promise.resolve(payload) });
    };
    try {
        const host = pendingReact([null, false, {}, {}, {}, '']);
        const props = {
            sessionId: 's1',
            session: { id: 's1', projections: { faceOf: () => face } },
        };
        const element = createPendingQuestionsEntry(host.react)(props);
        element.type(element.props);
        host.runEffects();
        await new Promise((resolve) => setImmediate(resolve));
        return {
            host,
            fetches,
            state: () => {
                const writes = host.setters.filter((one) => one.index === 0);
                return writes.length > 0 ? writes[writes.length - 1].value : null;
            },
        };
    } finally {
        globalThis.fetch = realFetch;
    }
}

test('★★★ 「待你回答的提问」入口：refreshSeq **变了** ⇒ 重新取数（走现有那条状态路由）', async () => {
    const face = fakeFace({ refreshSeq: 1, revision: 3 });
    const pending = { callId: 'call-1', status: 'pending', title: '关于提问顺序', questions: [] };
    const mounted = await mountPendingEntry(face, { ok: true, pendingCount: 1, pending: [pending] });
    assert.strictEqual(mounted.fetches.length, 1, '★ 挂载时取一次数');
    assert.strictEqual(mounted.fetches[0], STATE_ROUTE_PATH, '★ 取数走的就是状态路由');
    assert.strictEqual(mounted.state()?.view?.pending?.[0]?.status, 'pending', '★ 状态里那条还在待答');

    // 服务端那边：那条提问已经被结算成「已答」（结算合并在状态路由那份里）。
    const settled = { ok: true, pendingCount: 1, pending: [{ ...pending, status: 'answered' }] };
    const realFetch = globalThis.fetch;
    globalThis.fetch = (url) => {
        mounted.fetches.push(String(url));
        return Promise.resolve({ status: 200, json: () => Promise.resolve(settled) });
    };
    try {
        face.set({ refreshSeq: 2, revision: 4 });
        face.notify();
        await new Promise((resolve) => setImmediate(resolve));
    } finally {
        globalThis.fetch = realFetch;
    }
    assert.strictEqual(mounted.fetches.length, 2, '★★★ refreshSeq 变了 ⇒ 这个入口重新取了一次数');
    assert.strictEqual(mounted.fetches[1], STATE_ROUTE_PATH, '★ 重新取数走的还是那条状态路由（没新开第二条路）');
    assert.strictEqual(mounted.state()?.view?.pending?.[0]?.status, 'answered', '★★ 拿到的是「已答」那份（待答清单不再停在旧状态）');
});

test('★★ 「待你回答的提问」入口：refreshSeq **没变** ⇒ **不取数**', async () => {
    const face = fakeFace({ refreshSeq: 1, revision: 3 });
    const pending = { callId: 'call-1', status: 'pending', title: '关于提问顺序', questions: [] };
    const mounted = await mountPendingEntry(face, { ok: true, pendingCount: 1, pending: [pending] });
    assert.strictEqual(mounted.fetches.length, 1, '★ 挂载时取一次数');

    // 新引用、refreshSeq 没变 ⇒ 不许再取。
    const realFetch = globalThis.fetch;
    globalThis.fetch = (url) => {
        mounted.fetches.push(String(url));
        return Promise.resolve({ status: 200, json: () => Promise.resolve({ ok: true }) });
    };
    try {
        face.set({ refreshSeq: 1, revision: 4 });
        face.notify();
        await new Promise((resolve) => setImmediate(resolve));
    } finally {
        globalThis.fetch = realFetch;
    }
    assert.strictEqual(mounted.fetches.length, 1, '★★ refreshSeq 没变 ⇒ 不许取数');
});

test('★★ 「待你回答的提问」入口：视图里**没有**待答相关字段 ⇒ 不抛错、**不把界面打成空**', async () => {
    const face = fakeFace({ refreshSeq: 1, revision: 3 });
    const pending = { callId: 'call-1', status: 'pending', title: '关于提问顺序', questions: [] };
    const mounted = await mountPendingEntry(face, { ok: true, pendingCount: 1, pending: [pending] });
    const before = mounted.state();
    assert.notEqual(before, null, '★ 先有了一份带待答信息的视图');

    // 这一份视图（状态路由那份）**没有** pending / pendingCount ⇒ 说不了待答的事。
    const realFetch = globalThis.fetch;
    globalThis.fetch = (url) => {
        mounted.fetches.push(String(url));
        return Promise.resolve({ status: 200, json: () => Promise.resolve({ ok: true, revision: 9 }) });
    };
    let threw = null;
    try {
        face.set({ refreshSeq: 2, revision: 9 });
        face.notify();
        await new Promise((resolve) => setImmediate(resolve));
    } catch (error) {
        threw = error;
    } finally {
        globalThis.fetch = realFetch;
    }
    assert.strictEqual(threw, null, '★★ 视图缺待答字段时不许抛错');
    assert.strictEqual(mounted.fetches.length, 2, '★ 刷新信号照样触发取数');
    assert.notEqual(mounted.state(), null, '★★ 不许把界面打成空（状态还在）');
    assert.strictEqual(mounted.state()?.view?.pending?.[0]?.status, 'pending', '★★ 手上那份保留着（没被空数据盖掉）');
});

test('★★★ 「待你回答的提问」入口这条链**不建任何定时器**（事件驱动，不是轮询）', async () => {
    const realSetInterval = globalThis.setInterval;
    const realSetTimeout = globalThis.setTimeout;
    let intervals = 0;
    let timeouts = 0;
    globalThis.setInterval = (...args) => { intervals += 1; return realSetInterval(...args); };
    globalThis.setTimeout = (...args) => { timeouts += 1; return realSetTimeout(...args); };
    try {
        const face = fakeFace({ refreshSeq: 1, revision: 3 });
        const pending = { callId: 'call-1', status: 'pending', title: '关于提问顺序', questions: [] };
        const mounted = await mountPendingEntry(face, { ok: true, pendingCount: 1, pending: [pending] });
        // ★ 刷新那几次的取数也要被记下来（mountPendingEntry 收尾时把 fetch 还回去了）。
        const realFetch = globalThis.fetch;
        globalThis.fetch = (url) => {
            mounted.fetches.push(String(url));
            return Promise.resolve({ status: 200, json: () => Promise.resolve({ ok: true, pendingCount: 1, pending: [pending] }) });
        };
        try {
            for (const seq of [2, 3, 4]) {
                face.set({ refreshSeq: seq, revision: seq });
                face.notify();
                await new Promise((resolve) => setImmediate(resolve));
            }
        } finally {
            globalThis.fetch = realFetch;
        }
        assert.strictEqual(mounted.fetches.length, 4, '★ 变了三次 ⇒ 多取三次');
        assert.strictEqual(intervals, 0, '★★ 一个 setInterval 都不许建（不许轮询）');
        assert.strictEqual(timeouts, 0, '★★ 一个 setTimeout 都不许建（不许轮询）');
    } finally {
        globalThis.setInterval = realSetInterval;
        globalThis.setTimeout = realSetTimeout;
    }
});
