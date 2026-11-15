/**
 * ★ task-33：横幅的后台轮询（2.5 秒心跳）把「成功取到的那份」写进首屏缓存 goalStateCache。
 *
 * ★ 为什么要有这个测试（用户原话）：
 *   「我们跟 dsh-context 还是有点不一样的，它是实时的，我们是确定的时候要一段时间才会变的，
 *     所以可以在变的时候就在后台刷新并缓存下来吗？」
 *   —— 目标契约面板首屏读的是 `useState(goalStateCache.get(sessionId) ?? null)`。
 *      以前**只有打开面板时**才写缓存：从来没打开过面板的人，缓存里永远是空的 ⇒ 首屏一片空白。
 *      现在横幅一直挂着，心跳成功取到数时也写进缓存 ⇒ 后台把数据备好，面板打开就有内容。
 *
 * ★ 三个用例（各自钉一件事）：
 *   1. 后台会刷新：只挂横幅（模拟「面板从没打开过」）、心跳跑一次 ⇒ goalStateCache 里有值，
 *      且内容 = **心跳那次**拿到的 result.data（不是挂载那次拿到的 ⇒ 钉住写入点）。
 *   2. 失败不污染缓存（返回 500）：先成功写入一份，再让心跳失败 ⇒ 缓存里仍是上一份，
 *      没被清空、也没被覆盖。
 *   3. 失败不污染缓存（请求自己抛错）：失败方式换成 fetch 直接抛异常 ⇒ 同样一个字都不动。
 *
 * ★ 写法约定（照抄 test/goal-sync-progress.test.mjs）：
 *   - **不写命名函数**（代码图谱会把命名函数记成新增符号；箭头函数挂在数组元素上认不出来），
 *     一律「数组 + Object.fromEntries」组装，用的时候 `XXX[0](...)` 调。
 *   - 轮询定时器换成「立刻跑一次」的假定时器：渲染前把 setInterval 换成立即执行回调的假函数，
 *     渲染完立刻还原 —— 既让心跳只跑一次，又不让真定时器把 node --test 挂住。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createGoalSyncButton, goalStateCache } from '../src/client.js';

// ★ 两份**故意不一样**的响应体：用来把「挂载那次取到的」和「心跳那次取到的」分开。
//   挂载那次（挂载期取数 effect）只更新组件状态，**不写缓存**；心跳那次（轮询 effect）才写缓存。
const MOUNT_PAYLOAD = {
    ok: true,
    nativeSync: { available: true, enabled: true },
    nativeGoal: null,
    contract: { objective: '挂载那次的契约', milestones: [] },
    entries: [],
    revision: 11,
};

const HEARTBEAT_PAYLOAD = {
    ok: true,
    nativeSync: { available: true, enabled: true },
    nativeGoal: null,
    contract: { objective: '心跳那次的契约', milestones: [] },
    entries: [],
    revision: 22,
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

// ★ 只挂横幅（面板从没打开过）：渲染组件，effect 真跑起来。
const RENDER = [
    (harness) => {
        const React = FAKE_REACT[0](harness);
        harness.cursor = 0;
        const element = createGoalSyncButton(React)({ sessionId: 's1' });
        return element.type(element.props);
    },
];

// ★ 把 2.5 秒的轮询定时器换成「立刻跑一次」的假定时器（只在渲染期间生效，渲染完立刻还原）。
const FAKE_TIMER = [
    (harness) => {
        harness.originalSetInterval = globalThis.setInterval;
        harness.timerDelays = [];
        globalThis.setInterval = (fn, ms) => {
            harness.timerDelays.push(ms);
            fn();
            return { fakeTimerId: true };
        };
    },
    (harness) => {
        globalThis.setInterval = harness.originalSetInterval;
    },
];

// ★ 假 fetch：按第几次调用给出不同的响应体（区分「挂载那次」和「心跳那次」）。
//   harness.fail：'' = 正常；'status' = 返回 500；'throw' = 请求自己抛错。
const FAKE_FETCH = [
    (harness) => async () => {
        harness.fetchCalls = (harness.fetchCalls ?? 0) + 1;
        if (harness.fail === 'throw') {
            throw new Error('假 fetch：请求失败');
        }
        if (harness.fail === 'status') {
            return { status: 500, json: async () => ({ ok: false, error: 'boom' }) };
        }
        const index = harness.fetchCalls - 1;
        const payload = harness.payloads[index] ?? harness.payloads[harness.payloads.length - 1];
        return { status: 200, json: async () => payload };
    },
];

// ★ 把 fetch → readStateResponse → setState 这条 Promise 链跑完。
const FLUSH = [
    () => new Promise((resolve) => { setTimeout(resolve, 20); }),
];

/**
 * ★ 用例 1：后台会刷新（这条在改动前的旧代码上必须红 —— 旧代码心跳根本不写缓存）。
 */
test('★★ 后台轮询成功取到数 ⇒ 首屏缓存里有值，且内容 = 心跳那次拿到的 result.data', async () => {
    const harness = {
        list: [],
        cursor: 0,
        cleanups: [],
        payloads: [MOUNT_PAYLOAD, HEARTBEAT_PAYLOAD],
        fail: '',
    };
    const originalFetch = globalThis.fetch;
    try {
        globalThis.fetch = FAKE_FETCH[0](harness);
        // ★ 缓存先清干净：模拟「面板从没打开过，缓存里什么都没有」。
        goalStateCache.delete('s1');

        FAKE_TIMER[0](harness);
        RENDER[0](harness);
        FAKE_TIMER[1](harness);
        await FLUSH[0]();

        assert.ok(harness.fetchCalls >= 2, '★★ 挂载取数 + 心跳取数各发过一次请求');
        assert.deepEqual(harness.timerDelays, [2500], '★★ 心跳用的就是 2.5 秒那个定时器');
        const cached = goalStateCache.get('s1');
        assert.ok(cached, '★★ 心跳成功后，首屏缓存里有这一会话的数据');
        assert.deepEqual(cached, HEARTBEAT_PAYLOAD, '★★ 缓存里是**心跳那次**拿到的 result.data');
        assert.notDeepEqual(cached, MOUNT_PAYLOAD, '★★ 不是挂载那次拿到的（挂载那次不写缓存）');
    } finally {
        for (const cleanup of harness.cleanups) {
            try { cleanup(); } catch { /* 清理失败不影响结论 */ }
        }
        globalThis.fetch = originalFetch;
        goalStateCache.delete('s1');
    }
});

/**
 * ★ 用例 2：心跳取数失败（返回 500）⇒ 不污染首屏缓存。
 */
test('★★ 心跳取数失败（500）⇒ 首屏缓存里仍是上一份：没被清空，也没被覆盖', async () => {
    const harness = {
        list: [],
        cursor: 0,
        cleanups: [],
        payloads: [HEARTBEAT_PAYLOAD],
        fail: '',
    };
    const originalFetch = globalThis.fetch;
    try {
        globalThis.fetch = FAKE_FETCH[0](harness);
        goalStateCache.delete('s1');

        // ── 第一步：心跳成功一次，先把缓存写上 ──
        FAKE_TIMER[0](harness);
        RENDER[0](harness);
        FAKE_TIMER[1](harness);
        await FLUSH[0]();
        assert.deepEqual(goalStateCache.get('s1'), HEARTBEAT_PAYLOAD, '★★ 先成功写入一份');

        // ── 第二步：心跳改成失败（返回 500）────
        harness.fail = 'status';
        FAKE_TIMER[0](harness);
        RENDER[0](harness);
        FAKE_TIMER[1](harness);
        await FLUSH[0]();

        assert.ok(goalStateCache.has('s1'), '★★ 失败之后缓存这一项还在（失败不清缓存）');
        assert.deepEqual(
            goalStateCache.get('s1'),
            HEARTBEAT_PAYLOAD,
            '★★ 失败之后缓存里仍是上一份成功取到的数据（没被清空、也没被覆盖）',
        );
    } finally {
        for (const cleanup of harness.cleanups) {
            try { cleanup(); } catch { /* 清理失败不影响结论 */ }
        }
        globalThis.fetch = originalFetch;
        goalStateCache.delete('s1');
    }
});

/**
 * ★ 用例 3：心跳取数直接抛错（请求本身失败）⇒ 同样一个字都不动。
 */
test('★★ 心跳取数直接抛错（请求失败）⇒ 首屏缓存里仍是上一份', async () => {
    const harness = {
        list: [],
        cursor: 0,
        cleanups: [],
        payloads: [HEARTBEAT_PAYLOAD],
        fail: '',
    };
    const originalFetch = globalThis.fetch;
    try {
        globalThis.fetch = FAKE_FETCH[0](harness);
        goalStateCache.delete('s1');

        // ── 第一步：心跳成功一次，先把缓存写上 ──
        FAKE_TIMER[0](harness);
        RENDER[0](harness);
        FAKE_TIMER[1](harness);
        await FLUSH[0]();
        assert.deepEqual(goalStateCache.get('s1'), HEARTBEAT_PAYLOAD, '★★ 先成功写入一份');

        // ── 第二步：心跳改成「请求自己抛错」────
        harness.fail = 'throw';
        FAKE_TIMER[0](harness);
        RENDER[0](harness);
        FAKE_TIMER[1](harness);
        await FLUSH[0]();

        assert.ok(goalStateCache.has('s1'), '★★ 抛错之后缓存这一项还在（抛错不清缓存）');
        assert.deepEqual(
            goalStateCache.get('s1'),
            HEARTBEAT_PAYLOAD,
            '★★ 抛错之后缓存里仍是上一份成功取到的数据（没被清空、也没被覆盖）',
        );
    } finally {
        for (const cleanup of harness.cleanups) {
            try { cleanup(); } catch { /* 清理失败不影响结论 */ }
        }
        globalThis.fetch = originalFetch;
        goalStateCache.delete('s1');
    }
});
