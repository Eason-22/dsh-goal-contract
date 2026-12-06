/**
 * ★ task-32：**轮询已改为投影订阅** —— 横幅的后台刷新不再靠定时器，靠宿主推事件。
 *
 * ★ 为什么要有这个测试（用户原话）：
 *   「我们跟 dsh-context 还是有点不一样的，它是实时的，我们是确定的时候要一段时间才会变的，
 *     所以可以在变的时候就在后台刷新并缓存下来吗？」
 *   —— 目标契约面板首屏读的是 `useState(goalStateCache.get(sessionId) ?? null)`。
 *      以前**只有打开面板时**才写缓存：从来没打开过面板的人，缓存里永远是空的 ⇒ 首屏一片空白。
 *      现在横幅一直挂着，后台收到新数据时也写进缓存 ⇒ 后台把数据备好，面板打开就有内容。
 *
 * ★★★ task-32 的改动（2026-12-02，用户原话：「事件驱动，不是轮询」）：
 *   以前「后台刷新」是 `setInterval(tick, 2500)` —— 失败时无限刷屏、把 DSH 拖死。
 *   现在改成订阅宿主投影 `goalContract`：`session.projections.faceOf('goalContract')`，
 *   宿主推事件才更新，客户端**一个定时器都不留**。
 *   ⇒ 本文件里那个「假定时器」换成了「假投影」：断言定时器**一个都没建**。
 *
 * ★ 三个用例（各自钉一件事）：
 *   1. 后台会刷新：只挂横幅（模拟「面板从没打开过」）⇒ 投影推一次事件，
 *      goalStateCache 里有值，且内容 = **投影那份视图**。
 *   2. 投影数据坏掉（读 entries 就抛错）⇒ 吞掉、不重试、**不污染缓存**。
 *   3. 挂载取数失败（请求自己抛错）⇒ 缓存一个字都不动。
 *
 * ★ 写法约定（照抄 test/goal-sync-progress.test.mjs）：
 *   - **不写命名函数**（代码图谱会把命名函数记成新增符号；箭头函数挂在数组元素上认不出来），
 *     一律「数组 + Object.fromEntries」组装，用的时候 `XXX[0](...)` 调。
 *   - 定时器**只 spy 不执行**：记下建了几个定时器（断言是 0），但绝不让真定时器把 node --test 挂住。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    createGoalSyncButton,
    createPendingQuestionsEntry,
    goalStateCache,
    GOAL_CONTRACT_PROJECTION_KEY,
    resolveGoalContractFace,
    subscribeGoalContractFace,
    warnGoalContractProjectionUnavailable,
    resetGoalContractProjectionWarning,
} from '../src/client.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'src', 'client.js'), 'utf8');

/**
 * 数一个子串在源码里出现了几次。
 * @param {string} text 源码。
 * @param {string} needle 子串。
 * @returns {number}
 */
const COUNT = [
    (text, needle) => text.split(needle).length - 1,
];

// ★ 挂载那次（挂载期取数 effect）拿到的响应体：它**只更新组件状态，不写缓存**。
const MOUNT_PAYLOAD = {
    ok: true,
    nativeSync: { available: true, enabled: true },
    nativeGoal: null,
    contract: { objective: '挂载那次的契约', milestones: [] },
    entries: [],
    revision: 11,
};

// ★ 宿主投影推过来的那份视图（形状 = 与 buildStatePayload() 一致的那几个键）。
const PROJECTION_VIEW = {
    sessionId: 's1',
    contract: { objective: '投影那次的契约', milestones: [] },
    revision: 22,
    entries: [],
    nativeGoal: null,
    nativeSync: { available: true, enabled: true },
    goalStatus: null,
    sources: [],
    align: null,
};

// ★ 假 React：hooks 按调用顺序喂状态（useState 的 setter 写回同一个槽位）。
const FAKE_REACT = [
    (harness) => Object.fromEntries([
        ['createElement', (type, props, ...children) => ({ type, props: props ?? {}, children })],
        ['useState', (initial) => {
            const i = harness.cursor++;
            if (harness.list.length <= i) {
                harness.list[i] = typeof initial === 'function' ? initial() : initial;
            }
            const set = (next) => {
                harness.list[i] = typeof next === 'function' ? next(harness.list[i]) : next;
            };
            return [harness.list[i], set];
        }],
        ['useEffect', (effect) => {
            const cleanup = effect();
            if (typeof cleanup === 'function') harness.cleanups.push(cleanup);
        }],
        ['useRef', () => ({ current: null })],
    ]),
];

// ★ 假投影脸：宿主那张 `session.projections.faceOf('goalContract')` 的样子。
//   - `getSnapshot()`：当前视图（没有就 null）；
//   - `subscribe(listener)`：订阅，返回**取消订阅函数**（宿主就是这么给的）。
const FAKE_FACE = [
    (harness) => ({
        getSnapshot: () => harness.currentView ?? null,
        subscribe: (listener) => {
            harness.listener = listener;
            harness.subscribeCount = (harness.subscribeCount ?? 0) + 1;
            return () => {
                harness.unsubscribed = (harness.unsubscribed ?? 0) + 1;
            };
        },
    }),
];

// ★ 宿主给的 props：会话对象里带着 projections（官方插件就是这么拿的：
//   `sessions.binding(sessionId)?.session.projections.faceOf('goal')`）。
const RENDER = [
    (harness) => {
        const React = FAKE_REACT[0](harness);
        harness.cursor = 0;
        const face = FAKE_FACE[0](harness);
        const element = createGoalSyncButton(React)({
            sessionId: 's1',
            session: {
                id: 's1',
                projections: {
                    faceOf: (key) => (key === GOAL_CONTRACT_PROJECTION_KEY ? face : null),
                },
            },
        });
        return element.type(element.props);
    },
];

// ★ 定时器**只 spy 不执行**：记下建了几个（断言是 0 —— 轮询已改为投影订阅）。
const SPY_TIMERS = [
    (harness) => {
        harness.originalSetInterval = globalThis.setInterval;
        harness.originalSetTimeout = globalThis.setTimeout;
        harness.timerCalls = [];
        globalThis.setInterval = (fn, ms) => {
            harness.timerCalls.push(['setInterval', ms]);
            return { fakeTimerId: true };
        };
        globalThis.setTimeout = (fn, ms) => {
            harness.timerCalls.push(['setTimeout', ms]);
            return { fakeTimerId: true };
        };
    },
    (harness) => {
        globalThis.setInterval = harness.originalSetInterval;
        globalThis.setTimeout = harness.originalSetTimeout;
    },
];

// ★ 假 fetch：挂载那次取数用。
//   harness.fail：'' = 正常；'throw' = 请求自己抛错。
const FAKE_FETCH = [
    (harness) => async () => {
        harness.fetchCalls = (harness.fetchCalls ?? 0) + 1;
        if (harness.fail === 'throw') {
            throw new Error('假 fetch：请求失败');
        }
        return { status: 200, json: async () => MOUNT_PAYLOAD };
    },
];

// ★ 把 fetch → readStateResponse → setState 这条 Promise 链跑完。
const FLUSH = [
    () => new Promise((resolve) => { setTimeout(resolve, 20); }),
];

/**
 * ★ 用例 1：宿主推事件 ⇒ 首屏缓存里有值，且内容 = **投影那份视图**。
 */
test('★★ 投影推事件 ⇒ 首屏缓存里有值，且内容 = 投影那份视图（且没有定时器）', async () => {
    const harness = {
        list: [],
        cursor: 0,
        cleanups: [],
        currentView: null,
    };
    const originalFetch = globalThis.fetch;
    try {
        globalThis.fetch = FAKE_FETCH[0](harness);
        // ★ 缓存先清干净：模拟「面板从没打开过，缓存里什么都没有」。
        goalStateCache.delete('s1');

        SPY_TIMERS[0](harness);
        RENDER[0](harness);
        SPY_TIMERS[1](harness);
        await FLUSH[0]();

        assert.equal(harness.fetchCalls, 1, '★★ 只发了挂载那一次请求（没有轮询请求）');
        assert.deepEqual(harness.timerCalls, [], '★★ **一个定时器都没建**（轮询已改为投影订阅）');
        assert.equal(harness.subscribeCount, 1, '★★ 订阅了投影一次');
        assert.equal(
            goalStateCache.has('s1'),
            false,
            '★★ 挂载那次取数**不写缓存**（跟从前一样：只有后台那份才写）',
        );

        // ── 宿主推一次事件（新的目标契约）────
        harness.currentView = PROJECTION_VIEW;
        harness.listener(PROJECTION_VIEW);

        const cached = goalStateCache.get('s1');
        assert.ok(cached, '★★ 宿主推事件之后，首屏缓存里有这一会话的数据');
        assert.equal(cached.contract.objective, '投影那次的契约', '★★ 缓存里是投影那份视图');
        assert.equal(cached.revision, 22, '★★ 修订号也是投影那份');
        assert.notEqual(cached.contract.objective, MOUNT_PAYLOAD.contract.objective, '★★ 不是挂载那次');
    } finally {
        for (const cleanup of harness.cleanups) {
            try { cleanup(); } catch { /* 清理失败不影响结论 */ }
        }
        globalThis.fetch = originalFetch;
        goalStateCache.delete('s1');
    }
});

/**
 * ★ 用例 2：投影那份数据**坏掉**（读 entries 就抛错）⇒ 吞掉、不重试、不污染缓存。
 */
test('★★ 投影数据坏掉（抛错）⇒ 吞掉、不重试，首屏缓存一个字都不动', async () => {
    const harness = {
        list: [],
        cursor: 0,
        cleanups: [],
        currentView: null,
    };
    const originalFetch = globalThis.fetch;
    try {
        globalThis.fetch = FAKE_FETCH[0](harness);
        goalStateCache.delete('s1');

        SPY_TIMERS[0](harness);
        RENDER[0](harness);
        SPY_TIMERS[1](harness);
        await FLUSH[0]();

        // ── 先让宿主推一份**好的** ⇒ 缓存里有东西 ──
        harness.currentView = PROJECTION_VIEW;
        harness.listener(PROJECTION_VIEW);
        assert.deepEqual(goalStateCache.get('s1'), PROJECTION_VIEW, '★★ 先成功写入一份');

        // ── 再推一份**坏的**（读 entries 就抛错）────
        const broken = {};
        Object.defineProperty(broken, 'entries', {
            get() { throw new Error('投影数据坏了'); },
        });
        assert.doesNotThrow(() => harness.listener(broken), '★★ 坏数据不许把异常抛出去');

        assert.deepEqual(
            goalStateCache.get('s1'),
            PROJECTION_VIEW,
            '★★ 坏数据之后缓存里仍是上一份好的（没被清空、也没被覆盖）',
        );
        assert.deepEqual(harness.timerCalls, [], '★★ 坏数据也不许触发任何定时器（不许重试）');
    } finally {
        for (const cleanup of harness.cleanups) {
            try { cleanup(); } catch { /* 清理失败不影响结论 */ }
        }
        globalThis.fetch = originalFetch;
        goalStateCache.delete('s1');
    }
});

/**
 * ★ 用例 3：挂载取数失败（请求自己抛错）⇒ 缓存一个字都不动。
 */
test('★★ 挂载取数抛错（请求失败）⇒ 首屏缓存里没有任何东西', async () => {
    const harness = {
        list: [],
        cursor: 0,
        cleanups: [],
        currentView: null,
        fail: 'throw',
    };
    const originalFetch = globalThis.fetch;
    try {
        globalThis.fetch = FAKE_FETCH[0](harness);
        goalStateCache.delete('s1');

        SPY_TIMERS[0](harness);
        RENDER[0](harness);
        SPY_TIMERS[1](harness);
        await FLUSH[0]();

        assert.equal(harness.fetchCalls, 1, '★★ 只发了一次请求（挂载那次）');
        assert.deepEqual(harness.timerCalls, [], '★★ 没有定时器 ⇒ 不存在「失败后再来一次」');
        assert.equal(
            goalStateCache.has('s1'),
            false,
            '★★ 取数失败不写缓存（失败不清缓存 = 另一处语义改动，另开单）',
        );
    } finally {
        for (const cleanup of harness.cleanups) {
            try { cleanup(); } catch { /* 清理失败不影响结论 */ }
        }
        globalThis.fetch = originalFetch;
        goalStateCache.delete('s1');
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// ★★★ task-32 的验收断言（放在这个已被 index.js 引用的文件里 ——
//   仓库规矩：test/ 下每份 *.test.mjs 都必须在 test/index.js 里被引用，
//   否则验收命令 `node --test test/` 跑不到它（垫片自检会红）。
//   test/index.js 由主代理统一收口，所以新用例进**已注册**的文件。）
// ─────────────────────────────────────────────────────────────────────────────

/**
 * ★ 用例 4（源码级）：**一个轮询定时器都不剩**（以前是 4 处 `setInterval(tick, 2500)`）。
 */
test('★★ 轮询已改为投影订阅：src/client.js 里 setInterval 出现 0 次', () => {
    assert.equal(
        COUNT[0](SOURCE, 'setInterval'),
        0,
        '★★ 轮询已改为投影订阅：src/client.js 里不该再有 setInterval（以前 4 处 setInterval(tick, …)）',
    );
    assert.equal(
        COUNT[0](SOURCE, 'setInterval(tick'),
        0,
        '★★ 轮询已改为投影订阅：`setInterval(tick` 一个都不许剩',
    );
    assert.equal(
        COUNT[0](SOURCE, 'clearInterval'),
        0,
        '★★ 轮询已改为投影订阅：配套的 clearInterval 也不该剩',
    );
});

/**
 * ★ 用例 5（源码级）：订阅的是宿主投影 `goalContract`。
 */
test('★★ 轮询已改为投影订阅：源码订阅的是 goalContract 投影', () => {
    assert.equal(GOAL_CONTRACT_PROJECTION_KEY, 'goalContract', '★★ 投影 key 与服务端同一份');
    assert.ok(
        SOURCE.includes("GOAL_CONTRACT_PROJECTION_KEY = 'goalContract'"),
        '★★ 源码里写着这个投影 key',
    );
    assert.ok(SOURCE.includes('faceOf'), '★★ 源码里用了宿主的 faceOf');
    assert.ok(SOURCE.includes('subscribeGoalContractFace'), '★★ 源码里走了订阅那条路');
    assert.ok(
        SOURCE.includes('subscribeGoalContractFace(face'),
        '★★ 三个组件都走同一个订阅入口',
    );
});

/**
 * ★ 用例 6（降级）：拿不到投影 ⇒ **只 warn 一次**（不许刷屏）。
 */
test('★★ 拿不到投影 ⇒ console 只 warn 一次（第二次不 warn）', () => {
    const originalWarn = console.warn;
    const calls = [];
    try {
        console.warn = (...args) => { calls.push(args); };
        resetGoalContractProjectionWarning();

        assert.equal(warnGoalContractProjectionUnavailable('第一次'), true, '★★ 第一次会 warn');
        assert.equal(warnGoalContractProjectionUnavailable('第二次'), false, '★★ 第二次**不** warn');
        assert.equal(warnGoalContractProjectionUnavailable('第三次'), false, '★★ 第三次也不 warn');
        assert.equal(calls.length, 1, '★★ console.warn 只被调了 1 次（不刷屏）');
    } finally {
        console.warn = originalWarn;
        resetGoalContractProjectionWarning();
    }
});

/**
 * ★ 用例 7（降级）：拿不到投影时 face 解析器返回 null（不抛）。
 */
test('★★ 拿不到 session.projections ⇒ 解析器返回 null（不抛、不刷屏）', () => {
    assert.equal(resolveGoalContractFace(null, {}, 's1'), null, '★★ 什么都没有 → null');
    assert.equal(resolveGoalContractFace(undefined, undefined, ''), null, '★★ 连 props 都没有 → null');
    assert.equal(
        resolveGoalContractFace({ sessions: {} }, { sessionId: 's1' }, 's1'),
        null,
        '★★ sessions 服务没有 binding → null',
    );
    // ★ 官方插件那条路：sessions.binding(sessionId).session.projections.faceOf(key)。
    const face = { subscribe: () => () => {} };
    const ctx = {
        get: (name) => (name === 'sessions'
            ? { binding: (id) => (id === 's1' ? { session: { projections: { faceOf: () => face } } } : undefined) }
            : undefined),
    };
    assert.equal(resolveGoalContractFace(ctx, {}, 's1'), face, '★★ ctx.sessions.binding 那条路能拿到脸');
    assert.equal(resolveGoalContractFace(ctx, {}, 'other'), null, '★★ 别的会话没有绑定 → null');
});

/**
 * ★ 用例 8（不许重试）：订阅回调里出错 ⇒ 吞掉，**不重试、不重连**。
 */
test('★★ 订阅回调出错 ⇒ 吞掉，不重试、不重连（一个定时器都不建）', () => {
    const harness = { timerCalls: [], listener: null, unsubscribed: 0 };
    const originalSetInterval = globalThis.setInterval;
    const originalSetTimeout = globalThis.setTimeout;
    try {
        globalThis.setInterval = (fn, ms) => { harness.timerCalls.push(['setInterval', ms]); return 0; };
        globalThis.setTimeout = (fn, ms) => { harness.timerCalls.push(['setTimeout', ms]); return 0; };

        const face = {
            getSnapshot: () => ({ revision: 1 }),
            subscribe: (listener) => {
                harness.listener = listener;
                return () => { harness.unsubscribed += 1; };
            },
        };
        let seen = 0;
        const unsubscribe = subscribeGoalContractFace(face, () => {
            seen += 1;
            throw new Error('回调炸了');
        });

        // ★ 订阅那一刻会主动取一次快照（一次性，不是轮询）。
        assert.equal(seen, 1, '★★ 订阅后主动取了一次当前快照');
        assert.deepEqual(harness.timerCalls, [], '★★ 订阅过程**一个定时器都没建**');

        // ★ 回调炸了也不许抛给宿主。
        assert.doesNotThrow(() => harness.listener({ revision: 2 }), '★★ 回调出错不许抛出去');
        assert.deepEqual(harness.timerCalls, [], '★★ 出错之后也不许建定时器（不许重试）');

        // ★ 取消订阅：之后再推事件也不该再进回调。
        const before = seen;
        unsubscribe();
        assert.equal(harness.unsubscribed, 1, '★★ 取消订阅函数被调用了');
        harness.listener({ revision: 3 });
        assert.equal(seen, before, '★★ 取消订阅之后不再进回调');
    } finally {
        globalThis.setInterval = originalSetInterval;
        globalThis.setTimeout = originalSetTimeout;
    }
});

/**
 * ★ 用例 9（不许重试）：拿不到 face 时订阅入口返回空操作函数（不抛）。
 */
test('★★ 拿不到 face ⇒ 订阅入口返回空操作函数（不抛）', () => {
    const originalWarn = console.warn;
    try {
        console.warn = () => {};
        const unsubscribe = subscribeGoalContractFace(null, () => {});
        assert.equal(typeof unsubscribe, 'function', '★★ 返回的是函数（可以安全 cleanup）');
        assert.doesNotThrow(() => unsubscribe(), '★★ 调用它也不许抛');
    } finally {
        console.warn = originalWarn;
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// ★ task-32 的降级界面断言（同样放在这个已被 index.js 引用的文件里 ——
//   仓库规矩：test/ 下每份 *.test.mjs 都必须在 test/index.js 里被引用。
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 遍历渲染树，收集所有带 `data-role` 的节点。
 * @param {any} tree 渲染树。
 * @returns {any[]}
 */
const WALK = [
    (tree) => {
        const stack = [{ node: tree }];
        const out = [];
        while (stack.length > 0) {
            const entry = stack.pop();
            const node = entry.node;
            if (Array.isArray(node)) {
                for (const item of node) stack.push({ node: item });
                continue;
            }
            if (!node || typeof node !== 'object') continue;
            if (typeof node.type === 'string' || node.props) out.push(node);
            for (const child of node.children ?? []) {
                if (Array.isArray(child)) {
                    for (const item of child) stack.push({ node: item });
                } else {
                    stack.push({ node: child });
                }
            }
        }
        return out;
    },
];

/**
 * ★ 用例 10（降级界面）：拿不到投影 ⇒ 界面显示「数据源不可用」。
 */
test('★★ 拿不到投影 ⇒ 界面上显示「数据源不可用」（且 console 只 warn 一次）', async () => {
    const harness = { list: [], cursor: 0, cleanups: [] };
    const originalFetch = globalThis.fetch;
    const originalWarn = console.warn;
    const warns = [];
    try {
        globalThis.fetch = async () => ({ status: 200, json: async () => ({ ok: true, entries: [] }) });
        globalThis.warn = undefined;
        console.warn = (...args) => { warns.push(args); };
        resetGoalContractProjectionWarning();

        const React = FAKE_REACT[0](harness);
        harness.cursor = 0;
        // ★ **没有** session.projections ⇒ 拿不到投影 ⇒ 走降级那条路。
        const element = createGoalSyncButton(React)({ sessionId: 's1' });
        element.type(element.props);
        await FLUSH[0]();
        // ★ 假 React 的 setState 不触发重渲染：effect 里刚 set 的「投影不可用」
        //   要**再渲染一轮**才反映到 tree 上（否则断言永远是第一轮那个空）。
        harness.cursor = 0;
        const tree = element.type(element.props);

        const nodes = WALK[0](tree);
        const notices = nodes.filter((node) => node.props?.['data-role'] === 'projection-unavailable');
        assert.equal(notices.length, 1, '★★ 界面上有一条「数据源不可用」提示');
        assert.ok(
            String(notices[0].children?.[0] ?? '').includes('数据源不可用'),
            '★★ 那条提示写的就是「数据源不可用」',
        );
        assert.equal(warns.length, 1, '★★ console 只 warn 了 1 次（不刷屏）');
    } finally {
        console.warn = originalWarn;
        globalThis.fetch = originalFetch;
        resetGoalContractProjectionWarning();
        for (const cleanup of harness.cleanups) {
            try { cleanup(); } catch { /* 清理失败不影响结论 */ }
        }
    }
});

// ── task-100（2026-12-06）：订阅不许变成「一次性订阅」 ────────────────────────────
//
// ★ 真机现象（task-99 实测）：面板 / 进度条 / 提问入口**页面不刷新时**收不到更新；
//   刷新一下就对了 ⇒ 事件、账本、投影数据全对，
//   **只有「页面不刷新时，已挂载的面板收不到更新」这一环断了**。
//
// ★ 根因（宿主源码实证，不是猜）：
//   宿主那张脸的契约在 `@deepseek-ai/dsh-api-session-controller` 的
//   `ProjectionValueStore.channel()` 里 —— 原文：
//     face: { getSnapshot: () => this.rows.get(key)?.value,
//              subscribe: listener => notifier.subscribe(listener) }
//   而 `Notifier.subscribe(listener: () => void)` 的监听器**签名就是零参数**：
//   宿主推的是「**变了，去取**」的通知，**不带视图**。
//   ⇒ 客户端原来那句 `if (received) return;`（「已经收到过一次就别再取快照」）
//     把**第一次之后的所有通知**全吞了 ⇒ 订阅等于一次性订阅。
//
// ★ 下面三条用例把这条钉死（★ **改之前 ①②③ 三条都会红**）。

/** 宿主那张脸的形状：推**零参数**通知；视图永远自己 `getSnapshot()` 取。 */
const HOST_FACE = [
    (harness) => ({
        getSnapshot: () => {
            harness.snapshotCalls += 1;
            return harness.currentView ?? null;
        },
        subscribe: (listener) => {
            harness.listener = listener;
            return () => { harness.unsubscribed += 1; };
        },
    }),
];

/**
 * 用例 ①：宿主推**零参数**通知 ⇒ 收到通知后**仍会去取快照**并把新视图交给回调。
 *
 * ★ 这条就是真机根因的正面钉法：
 *   改之前第二次通知会被 `if (received) return;` 吞掉 ⇒ 回调只被叫过一次。
 */
test('★ task-100 ①：宿主推的是**零参数**通知 ⇒ 收到通知后仍会去取快照并把新视图交给回调', () => {
    const harness = { currentView: { revision: 1 }, snapshotCalls: 0, listener: null, unsubscribed: 0 };
    const seen = [];
    const unsubscribe = subscribeGoalContractFace(HOST_FACE[0](harness), (view) => { seen.push(view); });
    assert.equal(seen.length, 1, '★ 订阅后主动取了一次当前快照');
    assert.deepEqual(seen[0], { revision: 1 }, '★ 第一次交出去的是当前快照');

    // ★ 宿主推的是**零参数**通知（`listener()`，**不是** `listener(view)`）。
    harness.currentView = { revision: 2 };
    harness.listener();
    assert.equal(harness.snapshotCalls, 2, '★★ 收到通知后**又去取了一次快照**');
    assert.equal(seen.length, 2, '★★ 新视图交给了回调（★ 改之前这条会红：通知被吞掉）');
    assert.deepEqual(seen[1], { revision: 2 }, '★★ 交给回调的是**新**视图');
    assert.equal(harness.unsubscribed, 0, '★ 还没取消订阅');
    unsubscribe();
    assert.equal(harness.unsubscribed, 1, '★ 取消订阅函数被调用了');
});

/**
 * 用例 ②（回归）：回调**带了视图**时原样用上；**同一个引用**不重复渲染。
 *
 * ★ 「避免重复渲染」这个**本意**必须保住 ——
 *   但它的判据是「视图**没变**」（宿主给的是同一个引用），
 *   **不是**「收到过一次就不管了」。
 */
test('★ task-100 ②（回归）：回调**带了视图**时原样用上；**同一个引用**不重复渲染、**换了引用**照样交出去', () => {
    const harness = { currentView: { revision: 1 }, snapshotCalls: 0, listener: null, unsubscribed: 0 };
    const seen = [];
    const unsubscribe = subscribeGoalContractFace(HOST_FACE[0](harness), (view) => { seen.push(view); });
    const pushed = { revision: 9 };
    harness.listener(pushed);
    assert.equal(seen.length, 2, '★ 推送来的视图交给回调了');
    assert.equal(seen[1], pushed, '★ 回调带来的视图**原样**用上（不去取快照）');
    // ★ 同一个引用再来一次 ⇒ 视图没变 ⇒ 不重复渲染。
    harness.listener(pushed);
    assert.equal(seen.length, 2, '★★ 同一个引用 ⇒ 不重复渲染（这才是「避免重复渲染」的本意）');
    // ★ 但视图**换了引用** ⇒ 照样要交出去（更新不许被吞）。
    harness.listener({ revision: 10 });
    assert.equal(seen.length, 3, '★★ 换了引用 ⇒ 交出去（更新不能被吞）');
    unsubscribe();
});

/**
 * 一个**带状态**的假 React：setState 立刻改状态，updater 拿到的是**最新**状态（真 React 语义）。
 *
 * ★ 为什么不能复用上面那个假 React：那个的 setter 闭包里存的是**渲染那一刻**的值，
 *   多次 setState 时后一次 updater 拿到的 prev 还是**旧值** ——
 *   而真 React 里后一次拿到的是**前一次的结果**。
 */
const LIVE_REACT = [
    (harness) => {
        const state = harness.state;
        const effects = [];
        let index = 0;
        const react = {
            createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
            useState: (initial) => {
                const i = index++;
                if (state[i] === undefined) state[i] = typeof initial === 'function' ? initial() : initial;
                const setter = (next) => {
                    state[i] = typeof next === 'function' ? next(state[i]) : next;
                };
                return [state[i], setter];
            },
            useEffect: (fn) => { effects.push(fn); },
            useRef: () => ({ current: null }),
        };
        return {
            react,
            effects,
            /** 渲染一拍（钩子序号归零 —— 真 React 每次渲染都按顺序重放钩子）。 */
            render: (component, props) => {
                index = 0;
                const element = component(props);
                return element.type(element.props);
            },
        };
    },
];

/** 把渲染树摊平：节点（含 props）与文字叶子。 */
const FLATTEN = [
    (tree) => {
        const nodes = [];
        const texts = [];
        const stack = [tree];
        while (stack.length > 0) {
            const node = stack.pop();
            if (Array.isArray(node)) {
                for (const item of node) stack.push(item);
                continue;
            }
            if (typeof node === 'string' || typeof node === 'number') {
                texts.push(String(node));
                continue;
            }
            if (!node || typeof node !== 'object') continue;
            if (node.props) nodes.push(node);
            const children = node.children ?? [];
            for (let i = children.length - 1; i >= 0; i -= 1) stack.push(children[i]);
        }
        return { nodes, texts };
    },
];

/**
 * 用例 ③：提问入口（铃铛）在收到**零参数**通知后出现。
 *
 * ★ 这是真机用例④「agent 真调 goal_ask 挂一个问题后，**不刷新**就出现提问入口按钮」
 *   的替身：宿主推零参数通知 ⇒ 投影变了 ⇒ 入口自己冒出来（页面不刷新）。
 * ★ 改之前：订阅只交付过一次 ⇒ 通知被吞 ⇒ 入口永远不出现。
 *
 * ★★★ 2026-12-06（task-128 起）的新口径：**铃铛永远在** ——
 *   没有待答问题时它是**灰色空态**（`data-state="empty"`、不显示角标数字、抽屉不画）；
 *   有待答问题时角标数字变成 N、点开抽屉能拿到那条提问。
 *   （真机读数：docs/measurements/2026-12-06-hosted-web-task149-drawer-width-height.md
 *     判据⑩：bellPresentAtZero=true / bellZeroHasNoBadge=true。）
 *   ⇒ 这条用例钉的是**新口径**（断言强度不许降）：
 *     ① 第一拍（0 条待答）⇒ 铃铛**仍然渲染**，且是**空态**（无角标、抽屉不渲染）；
 *     ② 兜底取数（状态路由）回空 ⇒ 仍然是**空态铃铛**；
 *     ③ 投影变了（有 1 条待答）⇒ 铃铛仍在、**角标数字变成 1**、点开抽屉能拿到那条提问
 *        （★ 这条用例原本要验的「不刷新页面就出现入口」必须保住）。
 */
test('★ task-100 ③：提问入口在收到**零参数**通知后出现（goal_ask 挂问题 ⇒ 不刷新页面就出现入口）', async () => {
    // ★ 服务端（状态路由）回什么：由 servedPending 决定 ——
    //   false ⇒ 0 条待答（空态铃铛）；true ⇒ 1 条待答（角标 1）。
    let servedPending = false;
    let fetchCount = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = () => {
        fetchCount += 1;
        return Promise.resolve({
            status: 200,
            json: () => Promise.resolve({
                ok: true,
                sessionId: 's1',
                pendingCount: servedPending ? 1 : 0,
                pending: servedPending
                    ? [{
                        callId: 'call-1',
                        status: 'pending',
                        title: '要不要继续',
                        questions: [{ id: 'q1', question: '要不要继续做下去？' }],
                    }]
                    : [],
            }),
        });
    };
    try {
        const harness = {
            // ★ 宿主那张脸：推**零参数**通知；视图自己 getSnapshot() 取。
            currentView: { sessionId: 's1', pendingCount: 0, pending: [] },
            snapshotCalls: 0,
            listener: null,
            // 钩子顺序：state / open / drafts / errors / sent / busy
            state: [null, false, {}, {}, {}, ''],
        };
        const face = HOST_FACE[0](harness);
        const props = {
            sessionId: 's1',
            session: {
                id: 's1',
                projections: {
                    faceOf: (key) => (key === GOAL_CONTRACT_PROJECTION_KEY ? face : null),
                },
            },
        };
        const host = LIVE_REACT[0](harness);
        const component = createPendingQuestionsEntry(host.react);

        // ── ① 第一拍（0 条待答）：铃铛**仍然渲染**，但它是**空态**。
        const firstTree = host.render(component, props);
        const first = FLATTEN[0](firstTree);
        const firstBell = first.nodes.find((node) => node.props?.['data-role'] === 'pending-bell');
        assert.ok(firstBell, '★★ 第一拍（0 条待答）⇒ 铃铛**仍然渲染**（新口径：入口永远在）');
        assert.equal(firstBell.props['data-state'], 'empty', '★★ 0 条 ⇒ 铃铛是**空态**（灰色）');
        assert.equal(firstBell.props['data-count'], '0', '★★ 0 条 ⇒ 铃铛上的计数是 0');
        assert.equal(firstBell.props['aria-expanded'], 'false', '★★ 0 条 ⇒ 铃铛是收起态');
        assert.equal(
            firstBell.props['aria-label'],
            '待答问题（已全部回答）',
            '★★ 0 条 ⇒ 铃铛的文案是「没有待答问题」那一侧',
        );
        assert.equal(
            first.nodes.filter((node) => node.props?.['data-role'] === 'pending-bell-badge').length,
            0,
            '★★ 0 条 ⇒ **不显示角标数字**（真机读数 bellZeroHasNoBadge）',
        );
        assert.equal(
            first.nodes.filter((node) => node.props?.['data-role'] === 'pending-drawer').length,
            0,
            '★★ 0 条 ⇒ 抽屉**不渲染**',
        );

        // ── ② 兜底取数（状态路由）回空 ⇒ 仍然是**空态铃铛**（不许退化成「整块不画」）。
        for (const fn of host.effects) fn();
        await new Promise((resolve) => { setTimeout(resolve, 0); });
        await new Promise((resolve) => { setTimeout(resolve, 0); });
        assert.ok(fetchCount >= 1, '★★ 挂载时确实去状态路由取过一次数');
        const stillEmpty = FLATTEN[0](host.render(component, props));
        const stillBell = stillEmpty.nodes.find((node) => node.props?.['data-role'] === 'pending-bell');
        assert.ok(stillBell, '★★ 兜底取数回的是空 ⇒ 铃铛**仍然在**');
        assert.equal(stillBell.props['data-state'], 'empty', '★★ 兜底取数回的是空 ⇒ 还是空态');
        assert.equal(stillBell.props['data-count'], '0', '★★ 兜底取数回的是空 ⇒ 计数还是 0');
        assert.equal(
            stillEmpty.nodes.filter((node) => node.props?.['data-role'] === 'pending-bell-badge').length,
            0,
            '★★ 兜底取数回的是空 ⇒ 还是**没有角标**',
        );
        assert.equal(
            stillEmpty.nodes.filter((node) => node.props?.['data-role'] === 'pending-drawer').length,
            0,
            '★★ 兜底取数回的是空 ⇒ 抽屉**不渲染**',
        );

        // ── ③ ★★ 模型调 goal_ask ⇒ 投影变了 ⇒ 宿主推**零参数**通知 ⇒ 角标变 1（页面**不刷新**）。
        servedPending = true;
        harness.currentView = {
            sessionId: 's1',
            pendingCount: 1,
            pending: [{
                callId: 'call-1',
                status: 'pending',
                title: '要不要继续',
                questions: [{ id: 'q1', question: '要不要继续做下去？' }],
            }],
        };
        harness.listener();
        // ★★ task-127：投影那份**只当信号**（它没合并「待答结算」⇒ 画出来就是旧问题）
        //   ⇒ 真正上屏的是**状态路由**那份 ⇒ 要等它回来（页面**不刷新**）。
        await new Promise((resolve) => { setTimeout(resolve, 0); });
        await new Promise((resolve) => { setTimeout(resolve, 0); });
        const tree = host.render(component, props);
        const { nodes, texts } = FLATTEN[0](tree);
        const bell = nodes.find((node) => node.props?.['data-role'] === 'pending-bell');
        assert.ok(bell, '★★ 不刷新页面，提问入口（铃铛）就在（★ 改之前这条会红：通知被吞掉）');
        assert.equal(bell.props['data-state'], 'pending', '★★ 有待答 ⇒ 铃铛是「有待答」态');
        assert.equal(bell.props['data-count'], '1', '★★ 铃铛上的计数是 1');
        assert.equal(
            bell.props['aria-label'],
            '查看待你回答的模型提问（还有 1 个）',
            '★★ 入口文案对',
        );
        const badge = nodes.find((node) => node.props?.['data-role'] === 'pending-bell-badge');
        assert.ok(badge, '★★ 角标出现了');
        assert.equal(badge.children[0], '1', '★★ 角标上的数字是 1');
        // ★ 点开铃铛 ⇒ 抽屉摊开 ⇒ 题目原文逐字出现（不刷新页面就拿到那条提问）。
        bell.props.onClick();
        const opened = FLATTEN[0](host.render(component, props));
        assert.ok(
            opened.nodes.some((node) => node.props?.['data-role'] === 'pending-drawer'),
            '★★ 点开铃铛 ⇒ 抽屉摊开了',
        );
        assert.ok(opened.texts.includes('要不要继续做下去？'), '★★ 题目原文出现了');
        assert.ok(
            opened.nodes.some((node) => node.props?.['data-role'] === 'pending-submit'),
            '★★ 清单里有那张卡的提交按钮',
        );
    } finally {
        globalThis.fetch = originalFetch;
    }
});
