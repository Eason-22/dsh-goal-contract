/**
 * T4/t12（性能清亮 + t8 审查修复）：客户端**按会话的取数仓库** + 验收完成度（B1）。
 *
 * ★ 背景（为什么要这一份）：
 *   「输入框上方横幅」「提问铃铛」「进度条」「打断红条」「目标面板」
 *   **各自**订阅**同一个**刷新信号、**各自**发一条 `POST api/dsh-goal-contract/state`
 *   ⇒ 同一个信号一次刷新要付**两遍**全量构建（回包 5MB 起步）。
 *   ⇒ 现在都走 `getGoalState`（模块级的取数仓库）：**在途去重 + 订阅通知**。
 *
 * ★★ 这份用例钉住的行为（逐条，t12 收口后的口径）：
 *   ① **在途去重**：同一个触发源 / 同一个 `refreshSeq` 同时取 ⇒ 只发**一条**请求；
 *   ② **挂载不共享**（§14：一个决定一条路）：挂载时那次取数**每次重新发**，
 *      缓存复用分支**已删**（旧用例断言「第二次不发请求」—— 那是死分支的谎言）；
 *   ③ **失败可重试** + **W4a**：带键请求失败后**用同一个键**重试必须**再发一条**；
 *   ④ **W4b**：两个 `sessionId` 同一个 `refreshSeq`/`trigger` 并发 ⇒ 发**两条**且数据不串；
 *   ⑤ **B1**：`entriesTruncated` 时**用服务端按全量算的 `acceptanceProgress`** ——
 *      `>200 条历史 + 早期 accept` 必须读到 **12/12**（不是 11/12）；
 *   ⑥ **W6**：视图覆盖 `entries` 时**同步** `entryTotal` / `entriesTruncated`；
 *   ⑦ **截断提示**说清 N 是**回包窗口**；撞服务端硬上限时文案与按钮都变；
 *   ⑧ **端到端**：假 face 挂载横幅 + 进度条，同一个刷新信号只发一条请求；
 *   ⑨ **源码守卫**：状态路由的**读**请求只允许出现在仓库里（显式允许清单）。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    GOAL_FULL_ENTRIES_TRIGGER,
    GOAL_STATE_MAX_SESSIONS,
    PANEL_ENTRY_HARD_LIMIT,
    PANEL_ENTRY_TAIL,
    STATE_ROUTE_PATH,
    buildStateRequestInit,
    checkClientArtifact,
    createGoalProgressEntry,
    createGoalSyncButton,
    formatAcceptanceCounts,
    formatContractCompletion,
    formatContractProgress,
    formatLedgerTruncationNotice,
    getGoalState,
    normalizeClientEntryLimit,
    readAcceptanceProgress,
    readCachedAcceptanceProgress,
    readCachedGoalState,
    readCachedGoalStateIsFull,
    subscribeGoalContractFace,
    subscribeGoalState,
} from '../src/client.js';
import { buildAcceptanceProgress, buildStatePayload, PANEL_ENTRY_MAX_LIMIT } from '../src/state-route.js';
import { PANEL_ENTRY_LIMIT, reduceAcceptanceState } from '../src/ledger.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/client-fetch-dedupe.test.mjs' });

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * 装一个假 fetch（**记次数 + 记请求体**），跑完还原。
 *
 * @param {(url: any, init: any, callIndex: number) => any} handler 每次调用的处理。
 * @returns {{calls: () => number, bodies: () => any[], urls: () => string[]}} 读数。
 */
function withFakeFetch(handler) {
    const original = globalThis.fetch;
    const bodies = [];
    const urls = [];
    let count = 0;
    globalThis.fetch = (url, init) => {
        count += 1;
        urls.push(String(url));
        bodies.push(typeof init?.body === 'string' ? JSON.parse(init.body) : null);
        return Promise.resolve(handler(url, init, count));
    };
    return {
        calls: () => count,
        bodies: () => bodies,
        urls: () => urls,
        restore: () => { globalThis.fetch = original; },
    };
}

/** 一个成功的状态路由回包。 */
const okPayload = (extra = {}) => ({ status: 200, json: async () => ({ ok: true, entries: [], ...extra }) });

/** 假投影脸（宿主那张脸：getSnapshot + subscribe，监听器是零参数）。 */
function fakeFace(initialView) {
    let current = initialView;
    const listeners = [];
    return {
        getSnapshot: () => current,
        subscribe: (listener) => {
            listeners.push(listener);
            return () => {};
        },
        set: (view) => { current = view; },
        notify: () => { for (const listener of [...listeners]) listener(); },
        listeners,
    };
}

/** 假 React（**像真 React 那样累积状态**；effect 真跑并收好清理函数）。 */
function fakeReact(states) {
    const effects = [];
    const cleanups = [];
    const values = states.slice();
    let index = 0;
    return {
        values,
        cleanups,
        react: {
            createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
            useState: (initial) => {
                const i = index++;
                if (values[i] === undefined) values[i] = typeof initial === 'function' ? initial() : initial;
                const setter = (next) => {
                    values[i] = typeof next === 'function' ? next(values[i]) : next;
                };
                return [values[i], setter];
            },
            useEffect: (fn) => { effects.push(fn); },
            useRef: () => ({ current: null }),
        },
        runEffects: () => {
            for (const fn of effects) {
                const cleanup = fn();
                if (typeof cleanup === 'function') cleanups.push(cleanup);
            }
        },
    };
}

/** 把渲染树摊平成节点列表。 */
function flatten(tree) {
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
        for (const child of node.children ?? []) {
            if (Array.isArray(child)) {
                for (const item of child) stack.push(item);
            } else {
                stack.push(child);
            }
        }
    }
    return nodes;
}

/** 等一轮宏任务（把 fetch → readStateResponse → setState 这条链跑完）。 */
const flush = () => new Promise((resolve) => { setTimeout(resolve, 20); });

// ── ① 在途去重 ───────────────────────────────────────────────────────────────

test('★★ 在途去重：同一个触发源同时取两次 ⇒ 只发一条请求（后来的人拿同一个 Promise）', async () => {
    const fake = withFakeFetch(() => okPayload());
    try {
        const trigger = { refreshSeq: 7 };
        const [first, second] = await Promise.all([
            getGoalState('s-dedupe-1', { refreshSeq: 7, trigger }),
            getGoalState('s-dedupe-1', { refreshSeq: 7, trigger }),
        ]);
        assert.equal(fake.calls(), 1, '★★ 同一个刷新信号 ⇒ 只发一条请求');
        assert.equal(first.ok, true, '★ 取到了');
        assert.equal(second, first, '★★ 两个调用拿到的是**同一个**结果（同一个 Promise）');
    } finally {
        fake.restore();
    }
});

test('★★★ 同一个刷新信号：两个订阅者（横幅 / 铃铛各一份）⇒ 只发一条请求', async () => {
    const fake = withFakeFetch(() => okPayload());
    try {
        const face = fakeFace({ refreshSeq: 1 });
        const seen = [];
        // ★ 两个组件各订阅一次（横幅 / 铃铛）—— 它们对**同一个信号**的取数方式一模一样。
        const onSignal = (seq, view) => {
            seen.push([seq, view]);
            getGoalState('s-signal-1', { refreshSeq: seq, trigger: view });
        };
        subscribeGoalContractFace(face, () => {}, onSignal);
        subscribeGoalContractFace(face, () => {}, onSignal);
        assert.equal(fake.calls(), 0, '★ 第一次只是记基线（挂载时取过数了）');

        // ★ 刷新信号来了（`refreshSeq` 变了）⇒ 两个订阅者**同时**重新取数。
        face.set({ refreshSeq: 2 });
        face.notify();
        await flush();

        assert.equal(seen.length, 2, '★ 两个订阅者都收到了这个信号');
        assert.equal(seen[0][1], seen[1][1], '★★ 两个订阅者拿到的是**同一份视图**（触发源一致）');
        assert.equal(fake.calls(), 1, '★★★ 同一个刷新信号 ⇒ 只发一条请求（不是两遍全量构建）');
    } finally {
        fake.restore();
    }
});

// ── ② 挂载不共享（§14：缓存复用分支已删，口径写进注释） ──────────────────────

test('★★ 挂载不共享：两次「无触发源」的取数 ⇒ **发两条**（缓存复用分支已删）', async () => {
    const fake = withFakeFetch(() => okPayload());
    try {
        // ★ t12（§14）：所有调用点都带触发源或 `fresh` ⇒ 旧的那条「复用缓存」分支
        //   **一行都执行不到**（死代码）。这里钉住「口径 = 挂载不共享」：
        //   挂载时那次取数（没有触发源 / 没有刷新信号）每次**真的发**一条。
        const first = await getGoalState('s-mount-1');
        const second = await getGoalState('s-mount-1');
        assert.equal(fake.calls(), 2, '★★ 挂载取数不共享 ⇒ 两条请求（不是复用一条）');
        assert.notEqual(first, second, '★ 两次拿到的是两条独立的结果');
        // ★ 但**缓存里存的是最新那一份**（首屏缓存 / 提示文案读它）。
        assert.equal(readCachedGoalState('s-mount-1'), second, '★ 缓存=最近一条请求的结果');
    } finally {
        fake.restore();
    }
});

// ── ③ 失败可重试 + W4a（带键失败后同键重试必须再发一条） ────────────────────

test('★★ 失败可重试：第一次失败 ⇒ 清在途标记、保留旧数据；下一次调用照常再发一条', async () => {
    const fake = withFakeFetch((_url, _init, index) => (index === 2
        ? { status: 500, json: async () => ({ error: 'boom' }) }
        : okPayload({ entries: [{ kind: 'declare' }] })));
    try {
        const first = await getGoalState('s-retry-1');
        assert.equal(first.ok, true, '★ 第一次成功');
        const cached = readCachedGoalState('s-retry-1');
        assert.ok(cached, '★ 缓存里有那一份');

        const second = await getGoalState('s-retry-1');
        assert.equal(second.ok, false, '★ 第二次失败');
        assert.equal(fake.calls(), 2, '★★ 失败确实发出去了');
        assert.equal(readCachedGoalState('s-retry-1'), cached, '★★ 失败**保留旧数据**（没被抹掉）');

        // ★ 失败之后**还能再试**（在途标记清干净了 ⇒ 下一次照常发请求）。
        const third = await getGoalState('s-retry-1');
        assert.equal(fake.calls(), 3, '★★★ 失败后下一次调用**又发了一条**（可重试）');
        assert.equal(third.ok, true, '★ 这次成功了');
    } finally {
        fake.restore();
    }
});

test('★★★ W4a：**带键**请求失败后用**同一个键**重试 ⇒ 必须再发一条（在途标记清干净了）', async () => {
    // ★ 修的病：去重键登记之后要是没在失败时清掉，同一个键会**永远**复用那条
    //   rejected 的 Promise ⇒ 那个刷新信号之后再也不取数（静默停摆）。
    const fake = withFakeFetch((_url, _init, index) => (index === 1
        ? { status: 500, json: async () => ({ error: 'boom' }) }
        : okPayload({ entries: [{ kind: 'declare' }] })));
    try {
        const trigger = { refreshSeq: 9 };
        const first = await getGoalState('s-keyretry-1', { refreshSeq: 9, trigger });
        assert.equal(first.ok, false, '★ 第一条失败了');
        assert.equal(fake.calls(), 1, '★ 只发了一条');

        // ★ 同一个触发源 + 同一个 refreshSeq（**完全相同的键**）再取一次。
        const second = await getGoalState('s-keyretry-1', { refreshSeq: 9, trigger });
        assert.equal(fake.calls(), 2, '★★★ 同键重试**必须再发一条**（不许复用那条失败的 Promise）');
        assert.equal(second.ok, true, '★ 这次成功了');
        assert.equal(readCachedGoalState('s-keyretry-1')?.ok, true, '★ 成功那份进了缓存');
    } finally {
        fake.restore();
    }
});

// ── ④ W4b：跨会话不串 ───────────────────────────────────────────────────────

test('★★★ W4b：两个 sessionId 用同一个 refreshSeq/trigger 并发 ⇒ 发**两条**且数据不串', async () => {
    const fake = withFakeFetch((_url, init) => {
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
        // ★ 服务端按会话回**不同的数据**（串了立刻看得出来）。
        return okPayload({
            sessionId: body.sessionId,
            entries: [{ kind: 'declare', marker: body.sessionId }],
        });
    });
    try {
        const trigger = { refreshSeq: 3 };
        const [left, right] = await Promise.all([
            getGoalState('s-a-1', { refreshSeq: 3, trigger }),
            getGoalState('s-b-1', { refreshSeq: 3, trigger }),
        ]);
        assert.equal(fake.calls(), 2, '★★★ 不同会话 ⇒ **两条**请求（去重键必须按会话隔离）');
        assert.equal(left.data.sessionId, 's-a-1', '★ A 拿到的是 A 的数据');
        assert.equal(right.data.sessionId, 's-b-1', '★ B 拿到的是 B 的数据');
        assert.equal(left.data.entries[0].marker, 's-a-1', '★★ 条目没有串到别的会话');
        assert.equal(right.data.entries[0].marker, 's-b-1', '★★ 条目没有串到别的会话');
        assert.equal(readCachedGoalState('s-a-1').data.sessionId, 's-a-1', '★ 缓存也按会话隔离');
        assert.equal(readCachedGoalState('s-b-1').data.sessionId, 's-b-1', '★ 缓存也按会话隔离');
    } finally {
        fake.restore();
    }
});

// ── ⑤ B1：验收完成度必须按**全量** entries 算（12/12 不许翻成 11/12） ─────────

/** 12 条验收、每条 1 个子里程碑（对应「12/12」）。 */
const CONTRACT_12 = {
    objective: '十二条验收',
    acceptance: Array.from({ length: 12 }, (_one, index) => ({
        title: `A${index + 1}`,
        milestones: [{ id: `m${index + 1}`, title: `M${index + 1}`, done: false }],
    })),
};

/** 全量 entries：前 12 条是**早期**的 accept（勾满 12 条），后面 250 条是过程记录。 */
const FULL_ENTRIES_12 = [
    ...CONTRACT_12.acceptance.map((item) => ({
        kind: 'accept',
        accept: { text: item.title, checked: true },
        at: 1,
    })),
    ...Array.from({ length: 250 }, (_one, index) => ({ kind: 'ack', at: 1000 + index })),
];

/** 回包被裁之后的那一份（**早期 accept 全被裁掉**，只剩最近 200 条过程记录）。 */
const TRUNCATED_ENTRIES = FULL_ENTRIES_12.slice(-200);

test('★★★ B1 反证：**没有** acceptanceProgress 时，截断 entries 会把 12/12 算成 0/12（这就是要修的病）', () => {
    const counts = formatAcceptanceCounts(CONTRACT_12, TRUNCATED_ENTRIES, null);
    assert.equal(counts.totalItems, 12, '★ 分母来自契约（12 条）');
    assert.equal(counts.doneItems, 0, '★★ 早期的 accept 被裁掉 ⇒ 本地归约一条也没勾上（0/12）');
    const progress = formatContractProgress(CONTRACT_12, null, TRUNCATED_ENTRIES, null);
    assert.equal(progress.done, 0, '★★ 进度条同样被裁成 0');
});

test('★★★ B1 正证：有 acceptanceProgress ⇒ 截断下横幅 / 进度条都读到 **12/12**', () => {
    // ★ 服务端按**全量**算出来的那一份（下面那个用例直接调服务端函数验证它真是 12/12）。
    const serverProgress = buildAcceptanceProgress(FULL_ENTRIES_12, CONTRACT_12);
    assert.equal(serverProgress.doneItems, 12, '★★ 服务端按全量算：条目 12');
    assert.equal(serverProgress.totalItems, 12, '★★ 条目分母 12');
    assert.equal(serverProgress.doneMilestones, 12, '★★ 点位 12');
    assert.equal(serverProgress.totalMilestones, 12, '★★ 点位分母 12');
    // ★★ t14（B2）：逐条勾选态也随回包下发（面板树不用再靠 entries）。
    assert.equal(serverProgress.rows.length, 12, '★★ 12 条逐条勾选态');
    assert.ok(serverProgress.rows.every((one) => one.checked === true), '★★ 12 条全勾上');

    // ① 横幅四读数。
    const counts = formatAcceptanceCounts(CONTRACT_12, TRUNCATED_ENTRIES, serverProgress);
    assert.equal(counts.doneItems, 12, '★★★ 横幅条目级 = 12/12（不是 0 或 11）');
    assert.equal(counts.totalItems, 12, '★ 分母 12');
    assert.equal(counts.doneMilestones, 12, '★★★ 横幅点级 = 12/12');
    assert.equal(counts.totalMilestones, 12, '★ 点位分母 12');

    // ② 横幅的「契约做完了没有」（completed）。
    const completion = formatContractCompletion(CONTRACT_12, TRUNCATED_ENTRIES, serverProgress);
    assert.equal(completion.completed, true, '★★★ 横幅 completed = true（12/12 全做完）');
    assert.equal(completion.done, 12, '★ 12/12');

    // ③ 进度条（composer.dock 那条）。
    const progress = formatContractProgress(CONTRACT_12, null, TRUNCATED_ENTRIES, serverProgress);
    assert.equal(progress.done, 12, '★★★ 进度条 = 12/12');
    assert.equal(progress.total, 12, '★ 分母 12');
    assert.equal(progress.percent, 100, '★ 100%');
    assert.equal(progress.text, '12/12 已完成', '★ 读数逐字');

    // ④ **三处一致**（同一份数据、同一把尺）。
    assert.equal(counts.doneItems, completion.done, '★★ 面板四读数 / 横幅 completed 一致');
    assert.equal(counts.doneMilestones, progress.done, '★★ 面板读数 / 进度条一致');
});

test('★★ B1 服务端：buildStatePayload 的 acceptanceProgress **按全量**算（裁剪不影响它）', () => {
    const payload = buildStatePayload({
        sessionId: 's-b1',
        contract: CONTRACT_12,
        revision: 1,
        entries: FULL_ENTRIES_12,
        visibleEntries: TRUNCATED_ENTRIES,
        entryTotal: FULL_ENTRIES_12.length,
        entriesTruncated: true,
        debts: [],
        now: 1,
    });
    assert.equal(payload.entries.length, 200, '★ 回包的 entries 确实被裁成 200 条');
    assert.equal(payload.entriesTruncated, true, '★ 标了「裁过」');
    assert.equal(payload.acceptanceProgress.doneItems, 12, '★★★ 回包里的问责完成度按全量算（条目 12）');
    assert.equal(payload.acceptanceProgress.totalItems, 12, '★★ 条目分母 12');
    assert.equal(payload.acceptanceProgress.doneMilestones, 12, '★★ 点位 12');
    assert.equal(payload.acceptanceProgress.totalMilestones, 12, '★★ 点位分母 12');
    assert.equal(payload.acceptanceProgress.rows.length, 12, '★★ B2：12 条逐条勾选态也在回包里');

    // ★ 与 ledger 那把尺**同一个数**（不许另写一套口径）。
    const acc = reduceAcceptanceState(FULL_ENTRIES_12, CONTRACT_12.acceptance);
    assert.equal(payload.acceptanceProgress.doneItems, acc.done, '★ 与服务端 reducer 同一个数（条目）');
    assert.equal(payload.acceptanceProgress.totalItems, acc.total, '★ 与服务端 reducer 同一个数（条目分母）');
    assert.equal(payload.acceptanceProgress.doneMilestones, acc.milestoneDone, '★ 与服务端 reducer 同一个数（点位）');
    assert.equal(payload.acceptanceProgress.totalMilestones, acc.milestoneTotal, '★ 与服务端 reducer 同一个数（点位分母）');
});

test('★★ B1 兼容：老服务端没有 acceptanceProgress ⇒ 退回本地归约（不报错、不空屏）', () => {
    assert.equal(readAcceptanceProgress(undefined), null, '★ 字段缺失 ⇒ null');
    assert.equal(readAcceptanceProgress(null), null, '★ null ⇒ null');
    assert.equal(readAcceptanceProgress({ doneItems: 1 }), null, '★ 形状不全 ⇒ null（不许半份当真）');
    // ★ 退回本地归约：全量 entries 在手上时照样算得对（12/12）。
    const counts = formatAcceptanceCounts(CONTRACT_12, FULL_ENTRIES_12, null);
    assert.equal(counts.doneItems, 12, '★ 老服务端 + 全量 entries ⇒ 本地归约 12/12');
});

// ── ⑥ 截断提示（口径 = 回包窗口） ─────────────────────────────────────────────

test('★★ 截断提示：N 是**回包窗口**（不是台账可见行数），并且说清总数', () => {
    const entries = new Array(200).fill({ kind: 'declare' });
    assert.equal(
        formatLedgerTruncationNotice({ entriesTruncated: true, entryTotal: 1256, entries }, { shown: 200 }),
        '回包里只有最近 200 条（会话共 1256 条）',
        '★★ 文案把 N 的口径说清楚（回包窗口）',
    );
    assert.equal(
        formatLedgerTruncationNotice({ entriesTruncated: true, entryTotal: 1256, entries }),
        '回包里只有最近 200 条（会话共 1256 条）',
        '★ 不给 shown ⇒ 按回包里的 entries 条数算',
    );
    // ★ 撞服务端硬上限（已经是全量还裁）⇒ 文案改成「到上限了」。
    assert.equal(
        formatLedgerTruncationNotice(
            { entriesTruncated: true, entryTotal: 9000, entries: new Array(5000).fill({}) },
            { shown: 5000, isFull: true },
        ),
        '已到服务端上限：只带回 5000 条（会话共 9000 条）',
        '★★ 全量还被裁 ⇒ 明说「到服务端上限」（点了也没有更多）',
    );
});

test('★★ 兼容：老服务端（没有 `entriesTruncated` / `entryTotal`）⇒ 不显示提示', () => {
    assert.equal(formatLedgerTruncationNotice({ entries: [{ kind: 'declare' }] }), '', '★ 没有这个字段 ⇒ 空串');
    assert.equal(formatLedgerTruncationNotice({ entriesTruncated: false, entryTotal: 10 }), '', '★ 没裁过 ⇒ 空串');
    assert.equal(formatLedgerTruncationNotice(null), '', '★ 不是对象 ⇒ 空串');
    assert.equal(formatLedgerTruncationNotice({ entriesTruncated: true, entries: [] }), '', '★ 总数不合法 ⇒ 空串');
});

// ── ⑦ 「加载全部」 ───────────────────────────────────────────────────────────

test('★★ 「加载全部」：请求体带 `{ sessionId, entryLimit: 0 }`；默认请求**不带**这个键', async () => {
    const fake = withFakeFetch(() => okPayload({ entriesTruncated: false, entryTotal: 3 }));
    try {
        await getGoalState('s-all-1', { entryLimit: 0, trigger: GOAL_FULL_ENTRIES_TRIGGER });
        assert.equal(fake.urls()[0], STATE_ROUTE_PATH, '★ 走的还是那条状态路由');
        assert.equal(fake.bodies()[0].sessionId, 's-all-1', '★ 请求体带会话 id');
        assert.equal(fake.bodies()[0].entryLimit, 0, '★★ 「加载全部」= `entryLimit: 0`');

        // ★ 默认请求（不给 entryLimit）⇒ **不带这个键**（老服务端收到的请求体与从前一样）。
        await getGoalState('s-default-1');
        assert.equal('entryLimit' in fake.bodies()[1], false, '★★ 默认请求不许带这个键');
    } finally {
        fake.restore();
    }
});

test('★ `entryLimit` 归一：非法值**不带这个键**（不许悄悄变成「全量」）', () => {
    assert.equal(normalizeClientEntryLimit(undefined), undefined, '★ 不给 ⇒ 不带');
    assert.equal(normalizeClientEntryLimit(null), undefined, '★ null ⇒ 不带');
    assert.equal(normalizeClientEntryLimit(0), 0, '★ 0 = 全量');
    assert.equal(normalizeClientEntryLimit(50), 50, '★ 正整数照用');
    assert.equal(normalizeClientEntryLimit(-1), undefined, '★ 负数 ⇒ 不带');
    assert.equal(normalizeClientEntryLimit(1.5), undefined, '★ 小数 ⇒ 不带');
    assert.equal(normalizeClientEntryLimit('全量'), undefined, '★ 非数字 ⇒ 不带');
    assert.equal('entryLimit' in buildStateRequestInit('s1'), false, '★ 默认请求体里没有这个键');
    assert.equal(buildStateRequestInit('s1', 0).body.includes('"entryLimit":0'), true, '★ 显式给了才带');
});

test('★ 全量那份**不长期驻留**：换成别的会话的全量后，旧那份瘦回 200 条', async () => {
    const bigEntries = Array.from({ length: 400 }, (_one, index) => ({ kind: 'ack', at: index }));
    const fake = withFakeFetch(() => okPayload({
        entries: bigEntries,
        entryTotal: 400,
        entriesTruncated: false,
    }));
    try {
        await getGoalState('s-full-a', { entryLimit: 0, trigger: GOAL_FULL_ENTRIES_TRIGGER });
        assert.equal(readCachedGoalState('s-full-a').data.entries.length, 400, '★ A 拿到全量 400 条');
        assert.equal(readCachedGoalStateIsFull('s-full-a'), true, '★ A 标成「全量」');

        // ★ 另一个会话也要全量 ⇒ A 那份不该继续占着 400 条（客户端是常驻脚本）。
        await getGoalState('s-full-b', { entryLimit: 0, trigger: GOAL_FULL_ENTRIES_TRIGGER });
        assert.equal(readCachedGoalState('s-full-b').data.entries.length, 400, '★ B 拿到全量');
        assert.equal(readCachedGoalStateIsFull('s-full-b'), true, '★ B 标成「全量」');
        assert.equal(readCachedGoalState('s-full-a').data.entries.length, PANEL_ENTRY_TAIL,
            '★★ 旧那份瘦回 200 条（全量只留最近 1 个会话）');
        assert.equal(readCachedGoalStateIsFull('s-full-a'), false, '★★ 旧那份不再标「全量」');
        assert.equal(PANEL_ENTRY_TAIL, PANEL_ENTRY_LIMIT, '★★ 瘦身条数 = 服务端回包窗口（同一个数）');
    } finally {
        fake.restore();
    }
});

test('★ 硬上限常量与服务端**同一个数**（漂了当场红）', () => {
    assert.equal(PANEL_ENTRY_HARD_LIMIT, PANEL_ENTRY_MAX_LIMIT,
        '★★ 客户端的硬上限必须等于服务端 PANEL_ENTRY_MAX_LIMIT');
    assert.ok(GOAL_STATE_MAX_SESSIONS > 0, '★ 缓存会话上限是个正数');
});

// ── ⑧ 订阅通知 ───────────────────────────────────────────────────────────────

test('★★ 订阅：数据更新时通知；取消订阅后不再通知', async () => {
    const fake = withFakeFetch(() => okPayload());
    try {
        const seen = [];
        const off = subscribeGoalState('s-sub-1', (result) => { seen.push(result); });
        await getGoalState('s-sub-1');
        assert.equal(seen.length, 1, '★ 取到数据 ⇒ 通知了订阅者');
        assert.equal(seen[0].ok, true, '★ 通知的是这一份结果');

        off();
        await getGoalState('s-sub-1', { trigger: { again: true } });
        assert.equal(seen.length, 1, '★★ 取消订阅后不再通知');
    } finally {
        fake.restore();
    }
});

test('★ B1：横幅从仓库读得到 acceptanceProgress（不多挂 hook）', async () => {
    const fake = withFakeFetch(() => okPayload({
        acceptanceProgress: { doneItems: 3, totalItems: 4, doneMilestones: 5, totalMilestones: 6 },
    }));
    try {
        await getGoalState('s-ap-1');
        const cachedAp = readCachedAcceptanceProgress('s-ap-1');
        assert.equal(cachedAp.doneItems, 3, '★★ 仓库里那份能读到（横幅靠它，不加新 hook）');
        assert.equal(cachedAp.totalItems, 4, '★ 条目分母');
        assert.equal(cachedAp.doneMilestones, 5, '★ 点位');
        assert.equal(cachedAp.totalMilestones, 6, '★ 点位分母');
        assert.equal(cachedAp.rows, null, '★ 没给 rows 字段 ⇒ null（老服务端，退回本地归约）');
        assert.equal(cachedAp.hasRows, false, '★ W10c：字段缺失与空数组必须区分开');
        // ★★ W10c：新服务端在「契约里没有验收条」时会发 `rows: []` —— 这是**权威答复**，
        //   不是「老服务端没有这个字段」，不能被当成要补拉全量的理由。
        const emptyRows = readAcceptanceProgress({
            doneItems: 0, totalItems: 0, doneMilestones: 0, totalMilestones: 0, rows: [],
        });
        assert.equal(emptyRows.hasRows, true, '★★ rows: [] 也是权威答复（hasRows=true）');
        assert.deepEqual(emptyRows.rows, [], '★★ 空数组原样（不是 null）');
        assert.equal(readCachedAcceptanceProgress('s-none-1'), null, '★ 没有那份 ⇒ null（退回本地归约）');
    } finally {
        fake.restore();
    }
});

// ── ⑨ 端到端：假 face 挂载横幅 + 进度条，同一个信号只发一条请求 ─────────────

test('★★★ 端到端：横幅 + 进度条同时挂载，同一个刷新信号 ⇒ 只发**一条**请求', async () => {
    const fake = withFakeFetch(() => okPayload({
        contract: CONTRACT_12,
        nativeSync: { available: true, enabled: true },
        entries: TRUNCATED_ENTRIES,
        acceptanceProgress: { doneItems: 12, totalItems: 12, doneMilestones: 12, totalMilestones: 12 },
    }));
    const face = fakeFace({ refreshSeq: 1 });
    const props = { sessionId: 's-e2e-1', session: { id: 's-e2e-1', projections: { faceOf: () => face } } };
    try {
        // ★ 横幅先挂（它会把会话 id 记进 rememberGoalSessionId，进度条那边才解析得到）。
        const bannerHost = fakeReact([]);
        const bannerEl = createGoalSyncButton(bannerHost.react)(props);
        bannerEl.type(bannerEl.props);
        bannerHost.runEffects();
        await flush();
        const afterMount = fake.calls();
        assert.equal(afterMount, 1, '★ 挂载时横幅取一次数');

        // ★ 进度条再挂（它读的是同一个会话 ⇒ 也是挂载取数）。
        const progressHost = fakeReact([]);
        const progressEl = createGoalProgressEntry(progressHost.react)(props);
        progressEl.type(progressEl.props);
        progressHost.runEffects();
        await flush();
        const afterProgressMount = fake.calls();
        assert.ok(afterProgressMount >= afterMount, '★ 进度条挂载也取了一次（挂载不共享）');

        // ★★ 关键：**同一个刷新信号**来了 ⇒ 两个组件各调一次 getGoalState，
        //   但触发源是**同一份视图** ⇒ 只发**一条**请求。
        const before = fake.calls();
        face.set({ refreshSeq: 2, contract: CONTRACT_12 });
        face.notify();
        await flush();
        assert.equal(fake.calls() - before, 1,
            `★★★ 同一个刷新信号 ⇒ 只发一条请求（实际多发了 ${fake.calls() - before} 条）`);

        for (const cleanup of bannerHost.cleanups) { try { cleanup(); } catch { /* 收尾 */ } }
        for (const cleanup of progressHost.cleanups) { try { cleanup(); } catch { /* 收尾 */ } }
    } finally {
        fake.restore();
    }
});

// ── ⑩ W6：视图覆盖 entries 时同步 entryTotal / entriesTruncated ─────────────

test('★★★ W6：投影视图带 entries + 计数 ⇒ 进度条那份状态三个字段**一起换**', async () => {
    const fake = withFakeFetch(() => okPayload({
        contract: CONTRACT_12,
        nativeSync: { available: true, enabled: true },
        entries: TRUNCATED_ENTRIES,
        entryTotal: 262,
        entriesTruncated: true,
        acceptanceProgress: { doneItems: 12, totalItems: 12, doneMilestones: 12, totalMilestones: 12 },
    }));
    const face = fakeFace({ refreshSeq: 1, contract: CONTRACT_12 });
    const props = { sessionId: 's-w6-1', session: { id: 's-w6-1', projections: { faceOf: () => face } } };
    try {
        const host = fakeReact([]);
        const el = createGoalProgressEntry(host.react)(props);
        el.type(el.props);
        host.runEffects();
        await flush();
        // ★ 进度条那份状态里：entries 来自取数（200 条），计数也是取数那份（262 / true）。
        assert.equal(host.values[0]?.entries?.length, 200, '★ entries 是回包窗口那 200 条');
        assert.equal(host.values[0]?.entryTotal, 262, '★★ entryTotal 跟着一起是 262');
        assert.equal(host.values[0]?.entriesTruncated, true, '★★ entriesTruncated 跟着一起是 true');

        // ★★ 投影推来一份**只带 entries、不带计数**的视图（refreshSeq 不变 ⇒ 不会触发重取）
        //   ⇒ entries 换掉时计数必须**保持与 entries 同一份口径**（不许「新窗口 + 旧计数」）。
        face.set({ refreshSeq: 1, entries: [{ kind: 'declare' }] });
        face.notify();
        await flush();
        assert.equal(host.values[0]?.entries?.length, 1, '★ entries 换成投影那份 1 条');
        assert.equal(host.values[0]?.entryTotal, 262, '★ 没给新计数 ⇒ 保留上一份（不编造）');
        assert.equal(typeof host.values[0]?.entriesTruncated, 'boolean', '★ 计数仍是布尔（不是 undefined）');

        for (const cleanup of host.cleanups) { try { cleanup(); } catch { /* 收尾 */ } }
    } finally {
        fake.restore();
    }
});

// ── ⑪ 面板：entriesTruncated 时**请求全量**（不拿裁断的 entries 归约） ───────

test('★★★ B1：面板挂载遇到 entriesTruncated ⇒ 再发一条 `entryLimit: 0` 请求全量', async () => {
    // ★ t14：这条走的是**老服务端**分支（`acceptanceProgress` 里**没有 rows**）——
    //   树没法用服务端勾选态 ⇒ 只能补取全量。新服务端有 rows 时**不补取**（下面那一条）。
    const fake = withFakeFetch((_url, init) => {
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
        // ★ 第一次（默认窗口）→ 裁过；第二次（entryLimit:0）→ 全量。
        if (body.entryLimit === 0) {
            return okPayload({
                contract: CONTRACT_12,
                entries: FULL_ENTRIES_12,
                entryTotal: FULL_ENTRIES_12.length,
                entriesTruncated: false,
                acceptanceProgress: { doneItems: 12, totalItems: 12, doneMilestones: 12, totalMilestones: 12 },
            });
        }
        return okPayload({
            contract: CONTRACT_12,
            entries: TRUNCATED_ENTRIES,
            entryTotal: FULL_ENTRIES_12.length,
            entriesTruncated: true,
            acceptanceProgress: { doneItems: 12, totalItems: 12, doneMilestones: 12, totalMilestones: 12 },
        });
    });
    try {
        const { createGoalPanel } = await import('../src/client.js');
        const host = fakeReact([]);
        // ★ `createGoalPanel(React)(props)` **直接返回渲染树**（外层是兜底包装，不是组件）。
        createGoalPanel(host.react)({ sessionId: 's-panel-full-1' });
        host.runEffects();
        await flush();
        await flush();

        assert.equal(fake.calls(), 2, '★★★ 面板被裁 ⇒ 又发了一条（取全量）');
        const bodies = fake.bodies();
        assert.equal('entryLimit' in bodies[0], false, '★ 第一条是默认窗口（不带 entryLimit）');
        assert.equal(bodies[1].entryLimit, 0, '★★ 第二条明说 `entryLimit: 0`（全量）');
        assert.equal(host.values[0]?.entries?.length, FULL_ENTRIES_12.length,
            '★★ 面板最后拿的是**全量** entries（不是那 200 条）');
        for (const cleanup of host.cleanups) { try { cleanup(); } catch { /* 收尾 */ } }
    } finally {
        fake.restore();
    }
});

// ── ⑫ 源码守卫：状态路由的读请求**只允许**出现在仓库里 ──────────────────────

test('★★★ 源码守卫：state 路由的**读**请求只允许出现在**仓库**里（显式允许清单）', () => {
    const source = fs.readFileSync(path.join(ROOT, 'src', 'client.js'), 'utf8');
    const lines = source.split('\n');
    // ★ 显式允许清单：**只有这一行**允许直接 `fetch(STATE_ROUTE_PATH, buildStateRequestInit(...))`。
    //   （`buildStateRequestInit` 是**读**的请求构造器；写请求用别的构造器 / 内联 body，
    //    那些不在本条守卫的范围内。）
    const ALLOWED = [
        'response = fetch(STATE_ROUTE_PATH, buildStateRequestInit(sessionId, entryLimit));',
    ];
    const offenders = [];
    lines.forEach((line, index) => {
        if (!/fetch\(STATE_ROUTE_PATH,\s*buildStateRequestInit\(/.test(line)) return;
        const trimmed = line.trim();
        if (ALLOWED.includes(trimmed)) return;
        offenders.push(`${index + 1}: ${trimmed}`);
    });
    assert.deepEqual(offenders, [],
        `★★ 状态路由的读请求只允许出现在仓库里（越界点：\n${offenders.join('\n')}）`);
    assert.equal((source.match(/fetch\(STATE_ROUTE_PATH,\s*buildStateRequestInit\(/g) ?? []).length, 1,
        '★★ 全仓只有**一处**这样的读请求');
    // ★ 所有组件都走仓库（不是各自发请求）。
    assert.ok((source.match(/getGoalState\(/g) ?? []).length >= 6, '★ 取数统一走 getGoalState');
});

test('★★ 改动记录浮窗接住了筛选 + 裁剪提示 + 「加载全部」入口（源码守卫；主视图不再直接渲染）', () => {
    const source = fs.readFileSync(path.join(ROOT, 'src', 'client.js'), 'utf8');
    assert.match(source, /formatLedgerTruncationNotice\(/, '★ 浮窗要调裁剪提示那个函数');
    // ★ 这些块都在 v5ChangesBody（data-role: goal-page-changes）区间里，不在仪表盘主视图里。
    const modalStart = source.indexOf("'data-role': 'goal-page-changes'");
    const modalEnd = source.indexOf('const v5RecallBody', modalStart);
    assert.ok(modalStart > 0 && modalEnd > modalStart, '★ 源码里能找到改动记录浮窗内容区');
    const modalSource = source.slice(modalStart, modalEnd);
    assert.match(modalSource, /'data-role': 'ledger-filter-chips'/, '★★ 三档筛选组在改动记录浮窗内');
    assert.match(modalSource, /'data-role': 'ledger-truncation'/, '★★ 裁剪提示在改动记录浮窗内（自己的标记，可取证）');
    assert.match(modalSource, /'data-role': 'ledger-load-all'/, '★★ 「加载全部」入口在改动记录浮窗内');
    assert.match(modalSource, /'data-role': 'panel-changes-body'/, '★ 变更列表在浮窗内');
    assert.match(source, /entryLimit: 0,/, '★ 「加载全部」走的是 `entryLimit: 0`');
    // ★★ 撞硬上限时**不给**「加载全部」（点了也没有更多 —— 那是骗人）。
    assert.match(modalSource, /ledgerIsAtHardLimit/, '★★ 硬上限要有判据');
    // ★ 仪表盘主视图（dashboard 定义里）不再直接挂这三块。
    const dashStart = source.indexOf('const dashboard = h(');
    const dashEnd = source.indexOf("'data-role': 'goal-page-main'", dashStart);
    const dashSource = source.slice(dashStart, dashEnd > dashStart ? dashEnd : dashStart + 20000);
    assert.equal(dashSource.includes("'data-role': 'ledger-filter-chips'"), false, '★★ 主视图不再渲染筛选组');
    assert.equal(dashSource.includes("'data-role': 'ledger-truncation'"), false, '★★ 主视图不再渲染裁剪提示');
    assert.equal(dashSource.includes("'data-role': 'ledger-load-all'"), false, '★★ 主视图不再渲染加载全部');
});

// ── ⑭ W1/W2：水位读不到 ⇒ turn/end 必须 bump（fail-open，不许静默停刷） ──────

test('★★★ W1/W2：`sessionId` 为空 或 `lastVisibleAtOf` 抛错 ⇒ turn/end **必须 bump**', async () => {
    const { createGoalContractProjectionDefinition } = await import('../src/projection.js');
    // ① 老 ver=3 状态（没有 sessionId）⇒ 问不了账本 ⇒ 读不到水位。
    //   ★ 修的病：旧实现把「读不到」当 0 ⇒ `0 > visibleAt` 恒假 ⇒ **永不刷新**，
    //     与注释写的 fail-open 正好相反（真机探针：真实水位 6000 却 sameRef=true）。
    const legacyDef = createGoalContractProjectionDefinition({ lastVisibleAtOf: () => 6000 });
    const legacy = { payload: null, pending: [], refreshSeq: 3, goalCallIds: [] };
    const afterLegacy = legacyDef.apply(legacy, { type: 'turn/end', data: {} });
    assert.notStrictEqual(afterLegacy, legacy, '★★ 无 sessionId ⇒ 不许返回同一个引用');
    assert.equal(afterLegacy.refreshSeq, 4, '★★ 无 sessionId ⇒ 必须 bump 刷新信号');
    assert.equal(afterLegacy.visibleAt, 0, '★★ 水位归零（下一次真读数能触发刷新）');

    // ② reader 抛错（账本还没建好）。
    const throwingDef = createGoalContractProjectionDefinition({
        lastVisibleAtOf: () => { throw new Error('账本还没建好'); },
    });
    const before = throwingDef.init({ id: 's1' }, 0);
    const afterThrow = throwingDef.apply(before, { type: 'turn/end', data: {} });
    assert.notStrictEqual(afterThrow, before, '★★ reader 抛错 ⇒ 不许返回同一个引用');
    assert.equal(afterThrow.refreshSeq, 1, '★★ reader 抛错 ⇒ 必须 bump（多刷一次是安全方向）');

    // ③ 反过来：水位**读得到且没变** ⇒ 仍然是同一个引用（零下游开销这条不许丢）。
    const quietDef = createGoalContractProjectionDefinition({ lastVisibleAtOf: () => 5000 });
    const quiet = { ...quietDef.init({ id: 's1' }, 0), visibleAt: 5000 };
    assert.strictEqual(quietDef.apply(quiet, { type: 'turn/end', data: {} }), quiet,
        '★★ 读得到且没变 ⇒ 同一个引用（fail-open 不许把「没变」也变成「每次都刷」）');
});

// ── ⑮ 收口：verify 命令里的三条都要绿 ────────────────────────────────────────

test('★★★ `--check` 用 buildClientArtifact **现编一份**与 dist 全文比对（只读、不写盘）', async () => {
    const sourcePath = path.join(ROOT, 'src', 'client.js');
    const outPath = path.join(ROOT, 'dist', 'client.js');
    const before = fs.statSync(outPath).mtimeMs;

    const ok = await checkClientArtifact({ sourcePath, outPath });
    assert.equal(ok.ok, true, `★ 当前产物应当是同步的（${ok.reason ?? ''}）`);
    assert.equal(fs.statSync(outPath).mtimeMs, before, '★★ 校验**不写盘**（mtime 不变）');

    // ★ 变异：在临时副本里把产物改一个字（首行哈希**不动**）⇒ 必须判不同步。
    const os = await import('node:os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-client-check-'));
    try {
        fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
        fs.mkdirSync(path.join(dir, 'dist'), { recursive: true });
        const sourceText = fs.readFileSync(sourcePath, 'utf8');
        fs.writeFileSync(path.join(dir, 'src', 'client.js'), sourceText, 'utf8');
        const artifact = fs.readFileSync(outPath, 'utf8');
        // ★ 只改正文里的一个字（首行的 `source-sha256:` 原样保留 ⇒ 旧实现会**误判同步**）。
        const mutated = artifact.replace('dsh-goal-contract 客户端产物', 'dsh-goal-contract 客户端产物 ');
        assert.notEqual(mutated, artifact, '★ 变异必须真的改到一处');
        fs.writeFileSync(path.join(dir, 'dist', 'client.js'), mutated, 'utf8');

        const bad = await checkClientArtifact({
            sourcePath: path.join(dir, 'src', 'client.js'),
            outPath: path.join(dir, 'dist', 'client.js'),
        });
        assert.equal(bad.ok, false, '★★★ 产物被改一个字（哈希没变）也必须判「不同步」');
        assert.match(bad.reason ?? '', /不同步/, '★ 原因说清是「内容不同步」');
        assert.match(bad.reason ?? '', /第 \d+ 行/, '★ 报出第一处差异的行号（好排查）');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ═══════════════ t14（t13 复审）：B2 / B3 / B4 / W6b / W8b ═══════════════════

/** 12 条逐条勾选态（**全勾上**）—— 服务端按全量 entries 算出来的那份。 */
const ROWS_12_CHECKED = CONTRACT_12.acceptance.map((_item, index) => ({
    index,
    checked: true,
    closed: false,
    children: [{ index: 0, checked: true }],
}));

// ── B2：树用服务端逐条勾选态（数字与树不许再各说各话） ──────────────────────

test('★★★ B2：截断 entries + 服务端 rows ⇒ 计数 **12/12** 且**树勾选 12**', () => {
    // ★ 真回归（t13 blocker）：只修合计数字时，树仍拿截断 entries 归约 ⇒
    //   「上面写 12/12、树上勾选 0」。这条用例就是钉这个。
    const serverProgress = {
        doneItems: 12,
        totalItems: 12,
        doneMilestones: 12,
        totalMilestones: 12,
        rows: ROWS_12_CHECKED,
    };
    const counts = formatAcceptanceCounts(CONTRACT_12, TRUNCATED_ENTRIES, serverProgress);
    assert.equal(counts.doneItems, 12, '★★ 计数 12/12');
    assert.equal(counts.rows.length, 12, '★ 树有 12 行');
    assert.equal(counts.rows.filter((row) => row.checked === true).length, 12,
        '★★★ **树勾选 12**（不是 0 —— 这就是 B2 要修的）');
    // ★ 子项（里程碑）也跟着服务端那份勾上。
    assert.equal(
        counts.rows.reduce((sum, row) => sum + row.children.filter((one) => one.auto !== true && one.checked).length, 0),
        12,
        '★★ 子项勾选也是 12（树与数字同一份数据）',
    );
    // ★ 反证：同一份输入**不给 rows** ⇒ 树勾选是 0（数字却仍是 12）——两把尺的旧病。
    const broken = formatAcceptanceCounts(CONTRACT_12, TRUNCATED_ENTRIES, { ...serverProgress, rows: [] });
    assert.equal(broken.doneItems, 12, '★ 计数还是 12（服务端给的）');
    assert.equal(broken.rows.filter((row) => row.checked === true).length, 0,
        '★★ 没有 rows ⇒ 树勾 0（这就是 t13 报的那个病，现在靠 rows 治）');
});

test('★★★ B2b：服务端 rows.explicit 传到树上（写回翻转用显式态，不用聚合态）', () => {
    // ★ t15 复审 blocker：父项「里程碑全做完」时聚合态是勾、显式态是没勾；
    //   写回翻转若用聚合态，会把「本来就该勾上」写成取消；用截断 entries 的 found
    //   则对早期 accept 永远写 true（取消不掉）。这里钉「explicit 一路传到树上」。
    const rows = CONTRACT_12.acceptance.map((_item, index) => ({
        index,
        checked: true,
        explicit: false,
        closed: false,
        children: [{ index: 0, checked: true }],
    }));
    const counts = formatAcceptanceCounts(CONTRACT_12, TRUNCATED_ENTRIES, {
        doneItems: 12,
        totalItems: 12,
        doneMilestones: 12,
        totalMilestones: 12,
        rows,
    });
    assert.equal(counts.rows.every((row) => row.checked === true), true, '★ 树上父项显示勾上（聚合态）');
    assert.equal(counts.rows.every((row) => row.explicit === false), true,
        '★★ 但每行都带着显式态 false（写回时翻成 true）');
    // ★ 老服务端没有 explicit ⇒ 行上不该凭空长出一个 false 字段（退回本地口径）。
    const oldServer = formatAcceptanceCounts(CONTRACT_12, TRUNCATED_ENTRIES, {
        doneItems: 12, totalItems: 12, doneMilestones: 12, totalMilestones: 12,
        rows: ROWS_12_CHECKED,
    });
    assert.equal(oldServer.rows.every((row) => row.explicit === undefined), true,
        '★ 老服务端没有 explicit ⇒ 保持 undefined（不伪造）');
});

test('★★★ B2b：树的写回翻转读服务端显式态（旧写法「found?.checked」不许残留）', () => {
    const source = fs.readFileSync(path.join(ROOT, 'src', 'client.js'), 'utf8');
    assert.match(source, /progressRow\.explicit/, '★ 写回用服务端 explicit（聚合态不参与翻转）');
    assert.doesNotMatch(source, /toggleAcceptance\(row\.index, row\.title, found\?\.checked !== true\)/,
        '★ 旧写法删干净（早期 accept 被裁时永远取消不掉）');
});

test('★★★ B2：新服务端带 rows ⇒ 面板**不再**为一个合计数字补取全量', async () => {
    const fake = withFakeFetch(() => okPayload({
        contract: CONTRACT_12,
        entries: TRUNCATED_ENTRIES,
        entryTotal: FULL_ENTRIES_12.length,
        entriesTruncated: true,
        acceptanceProgress: {
            doneItems: 12,
            totalItems: 12,
            doneMilestones: 12,
            totalMilestones: 12,
            rows: ROWS_12_CHECKED,
        },
    }));
    try {
        const { createGoalPanel } = await import('../src/client.js');
        const host = fakeReact([]);
        createGoalPanel(host.react)({ sessionId: 's-panel-rows-1' });
        host.runEffects();
        await flush();
        await flush();
        assert.equal(fake.calls(), 1, '★★★ 有 rows ⇒ 只发挂载那一条（不再拉 5MB 全量）');
        assert.equal('entryTotal' in fake.bodies()[0], false, '★ 唯一那条就是默认窗口');
        for (const cleanup of host.cleanups) { try { cleanup(); } catch { /* 收尾 */ } }
    } finally {
        fake.restore();
    }
});

test('★★★ B2：面板 mount 后收到一次刷新信号（截断回包）⇒ 树勾选数 === 计数', async () => {
    const payload = () => ({
        contract: CONTRACT_12,
        entries: TRUNCATED_ENTRIES,
        entryTotal: FULL_ENTRIES_12.length,
        entriesTruncated: true,
        acceptanceProgress: {
            doneItems: 12,
            totalItems: 12,
            doneMilestones: 12,
            totalMilestones: 12,
            rows: ROWS_12_CHECKED,
        },
    });
    const fake = withFakeFetch(() => okPayload(payload()));
    const face = fakeFace({ refreshSeq: 1, contract: CONTRACT_12 });
    const props = {
        sessionId: 's-panel-refresh-1',
        session: { id: 's-panel-refresh-1', projections: { faceOf: () => face } },
    };
    try {
        const { createGoalPanel } = await import('../src/client.js');
        const host = fakeReact([]);
        const tree = createGoalPanel(host.react)(props);
        host.runEffects();
        await flush();
        await flush();

        const countChecked = (node) => {
            const nodes = flatten(node);
            return nodes.filter((one) => one.props?.['data-role'] === 'acceptance-check'
                && one.props?.checked === true).length;
        };
        const firstTree = createGoalPanel(host.react)(props);
        assert.equal(countChecked(firstTree), 12, '★★★ 首屏树上勾选 12');

        // ★ 一次刷新信号（回包仍是截断的）⇒ 重取一次，树与计数必须仍然一致。
        face.set({ refreshSeq: 2, contract: CONTRACT_12 });
        face.notify();
        await flush();
        await flush();
        const counts = formatAcceptanceCounts(
            host.values[0]?.contract,
            host.values[0]?.entries,
            host.values[0]?.acceptanceProgress,
        );
        const afterTree = createGoalPanel(host.react)(props);
        assert.equal(countChecked(afterTree), 12, '★★★ 刷新后树上仍是 12');
        assert.equal(counts.doneItems, 12, '★★ 刷新后计数仍是 12');
        assert.equal(countChecked(afterTree), counts.doneItems, '★★★ **树勾选数 === 计数**（B2 的验收判据）');
        for (const cleanup of host.cleanups) { try { cleanup(); } catch { /* 收尾 */ } }
    } finally {
        fake.restore();
    }
});

// ── B3：未知 vs 已知 0（重启后不许每轮都刷） ────────────────────────────────

test('★★★ B3：reader 稳定返回 **0** ⇒ 第一次 bump（与旧水位不同）、第二次同一引用', async () => {
    const { createGoalContractProjectionDefinition } = await import('../src/projection.js');
    const definition = createGoalContractProjectionDefinition({
        lastVisibleAtOf: (sessionId) => (sessionId === '' ? null : 0),
    });
    // ★ 重启场景：检查点恢复的 visibleAt 是**非 0**（上次记下的水位），而内存水位表是空的
    //   ⇒ reader 返回 0。旧实现把 0 当「读不到」⇒ 每轮都 bump。
    const restored = { ...definition.init({ id: 's1' }, 0), visibleAt: 6000, refreshSeq: 1 };
    const first = definition.apply(restored, { type: 'turn/end', data: {} });
    assert.equal(first.refreshSeq, 2, '★★ 0 与旧水位不同 ⇒ 第一次补刷一次');
    assert.equal(first.visibleAt, 0, '★ 水位跟到 0');
    const second = definition.apply(first, { type: 'turn/end', data: {} });
    assert.strictEqual(second, first, '★★★ 第二次（0 === 0）⇒ 同一个引用（**不许每轮都刷**）');

    // ★ 之后写了一条可见条目（reader 给 > 0）⇒ 再刷一次，然后静默。
    const withVisible = createGoalContractProjectionDefinition({ lastVisibleAtOf: () => 4321 });
    const afterWrite = withVisible.apply(second, { type: 'turn/end', data: {} });
    assert.equal(afterWrite.refreshSeq, 3, '★★ 第一次可见写入 ⇒ 再刷一次');
    assert.strictEqual(withVisible.apply(afterWrite, { type: 'turn/end', data: {} }), afterWrite,
        '★★ 之后静默（4321 === 4321）');
});

test('★★ B3：reader 返回 **null**（无法判断）⇒ 仍然 fail-open bump', async () => {
    const { createGoalContractProjectionDefinition } = await import('../src/projection.js');
    const definition = createGoalContractProjectionDefinition({ lastVisibleAtOf: () => null });
    const before = { ...definition.init({ id: 's1' }, 0), visibleAt: 6000, refreshSeq: 0 };
    const after = definition.apply(before, { type: 'turn/end', data: {} });
    assert.equal(after.refreshSeq, 1, '★★ null = 未知 ⇒ 多刷一次');
});

// ── B4：进度条与面板同源（混合契约不许丢条） ────────────────────────────────

test('★★★ B4：混合契约（1 带里程碑 + 1 纯文字）⇒ 进度条与面板都 **1/2**', () => {
    const mixed = {
        objective: '混合形状',
        acceptance: [
            { title: '带里程碑的那条', milestones: [{ id: 'm1', title: 'M1', done: true }] },
            { title: '纯文字那条', milestones: [] },
        ],
    };
    // ★ 服务端按全量算的那份（纯函数，直接调）。
    const serverProgress = buildAcceptanceProgress([], mixed);
    assert.equal(serverProgress.totalItems, 2, '★★ 纯文字条也计入分母（不许丢条）');
    assert.equal(serverProgress.doneItems, 1, '★ 只做完 1 条');
    const counts = formatAcceptanceCounts(mixed, [], serverProgress);
    const progress = formatContractProgress(mixed, null, [], serverProgress);
    assert.equal(counts.doneItems, 1, '★ 面板条目级 1');
    assert.equal(counts.totalItems, 2, '★ 面板条目分母 2');
    assert.equal(progress.done, 1, '★★★ 进度条 1（与面板同源，不再按点级算成 0/1）');
    assert.equal(progress.total, 2, '★★★ 进度条分母 2');
    assert.equal(progress.text, '1/2 已完成', '★ 进度条读数逐字');
    // ★ 同一个数：进度条 (done,total) === 面板 (doneItems,totalItems)。
    assert.equal(progress.done, counts.doneItems, '★★ 进度条 done === 面板 doneItems');
    assert.equal(progress.total, counts.totalItems, '★★ 进度条 total === 面板 totalItems');
});

// ── W6b：面板 applyView 同一口径同步三个字段 ────────────────────────────────

test('★★★ W6b：面板 applyView 覆盖 entries 时同步 entryTotal / entriesTruncated / acceptanceProgress', async () => {
    const fake = withFakeFetch(() => okPayload({
        contract: CONTRACT_12,
        entries: TRUNCATED_ENTRIES,
        entryTotal: FULL_ENTRIES_12.length,
        entriesTruncated: true,
        acceptanceProgress: {
            doneItems: 12,
            totalItems: 12,
            doneMilestones: 12,
            totalMilestones: 12,
            rows: ROWS_12_CHECKED,
        },
    }));
    const face = fakeFace({ refreshSeq: 1, contract: CONTRACT_12 });
    const props = {
        sessionId: 's-panel-w6b-1',
        session: { id: 's-panel-w6b-1', projections: { faceOf: () => face } },
    };
    try {
        const { createGoalPanel } = await import('../src/client.js');
        const host = fakeReact([]);
        createGoalPanel(host.react)(props);
        host.runEffects();
        await flush();
        await flush();
        assert.equal(host.values[0]?.entryTotal, FULL_ENTRIES_12.length, '★ 挂载后 entryTotal 在');

        // ★ 投影推来一份（refreshSeq 不变 ⇒ 不触发重取）只带 entries + 计数 + 完成度。
        face.set({
            refreshSeq: 1,
            entries: [{ kind: 'declare' }],
            entryTotal: 7,
            entriesTruncated: true,
            acceptanceProgress: { doneItems: 2, totalItems: 3, doneMilestones: 2, totalMilestones: 3 },
        });
        face.notify();
        await flush();
        assert.equal(host.values[0]?.entries?.length, 1, '★ entries 换成视图那份');
        assert.equal(host.values[0]?.entryTotal, 7, '★★ entryTotal 一起换（W6b）');
        assert.equal(host.values[0]?.entriesTruncated, true, '★★ entriesTruncated 一起换');
        assert.equal(host.values[0]?.acceptanceProgress?.doneItems, 2, '★★ acceptanceProgress 一起换');

        // ★ 视图**不带**计数的那一份 ⇒ 保留（不许编造）。
        face.set({ refreshSeq: 1, entries: [{ kind: 'ack' }] });
        face.notify();
        await flush();
        assert.equal(host.values[0]?.entryTotal, 7, '★ 没带 ⇒ 保留上一个值');
        assert.equal(host.values[0]?.acceptanceProgress?.totalItems, 3, '★ 完成度也保留');
        for (const cleanup of host.cleanups) { try { cleanup(); } catch { /* 收尾 */ } }
    } finally {
        fake.restore();
    }
});

// ── W8b：死字段处理 + 瘦身真的生效 ─────────────────────────────────────────

test('★★ W8b：`record.data` 死字段已删；瘦身作用在**唯一被读的** `result` 上', async () => {
    const bigEntries = Array.from({ length: 400 }, (_one, index) => ({ kind: 'ack', at: index }));
    const fake = withFakeFetch(() => okPayload({
        entries: bigEntries,
        entryTotal: 400,
        entriesTruncated: false,
    }));
    try {
        await getGoalState('s-full-x', { entryLimit: 0, trigger: GOAL_FULL_ENTRIES_TRIGGER });
        await getGoalState('s-full-y', { entryLimit: 0, trigger: GOAL_FULL_ENTRIES_TRIGGER });
        const cached = readCachedGoalState('s-full-x');
        assert.equal(cached.data.entries.length, PANEL_ENTRY_TAIL,
            '★★ 旧会话那份**真的**瘦到 200 条（不是只裁一个没人读的影子字段）');
        // ★ 瘦身是**浅拷贝**：原来那个 400 条数组没被就地改（调用方可能还拿着它）。
        assert.equal(bigEntries.length, 400, '★ 不就地改原数组');
    } finally {
        fake.restore();
    }
    // ★ 源码守卫：死字段不该再被赋值（删干净，别留个影子）。
    const source = fs.readFileSync(path.join(ROOT, 'src', 'client.js'), 'utf8');
    assert.doesNotMatch(source, /data: result\.data \?\? null,/, '★★ record 的 `data` 字段已删');
    assert.doesNotMatch(source, /data: prev\?\.data \?\? null,/, '★★ 失败分支的死字段也删了');
    assert.doesNotMatch(source, /trimResultEntries\(other\.data\)/, '★★ 不再裁那个没人读的影子字段');
});

// ── 口径说明（t14 item 7）：面板打开 ≈ 全量 ────────────────────────────────

test('★★ 口径：新服务端下**面板打开不需要全量**（树用 rows）；老服务端才降级补取', () => {
    const source = fs.readFileSync(path.join(ROOT, 'src', 'client.js'), 'utf8');
    // ★ 补取全量的判据集中在 `maybeFetchFullForTree`，并且**有 rows 字段就早退**。
    assert.match(source, /const maybeFetchFullForTree = \(result\) => \{/, '★ 判据集中在一个函数里');
    // ★★ W10c：判据是「字段在不在」（hasRows），不是「数组空不空」——
    //   `rows: []` 是新服务端对「契约里没有验收条」的权威答复，不能触发 5MB 补取。
    assert.match(source, /progress\?\.hasRows === true\) return;/, '★★ 有 rows 字段（含空数组）⇒ 不补取');
    assert.doesNotMatch(source, /progress\.rows\.length > 0\) return;/, '★★ 不许再用「数组非空」当老服务端判据');
    // ★ 源码里要写清「面板打开 ≈ 全量」这个口径（老服务端才有的代价）。
    assert.match(source, /老服务端/, '★ 注释里写清这是**老服务端**的降级路径');
});

// ═══════════════ t21：点验收勾后不即时更新（要刷新页面才变） ═══════════════════

test('★★★ t21：点一个验收勾 ⇒ 面板读数与勾选**立刻**变（不必刷新页面），且**只发一条**写后请求', async () => {
    const sessionId = 's-t21-toggle-1';
    // ★ 服务端那口「真相」：哪些行被勾上了（写成功就变）。
    const checked = new Set();
    const rowsOf = () => CONTRACT_12.acceptance.map((_item, index) => ({
        index,
        checked: checked.has(index),
        explicit: checked.has(index),
        closed: false,
        children: [{ index: 0, checked: checked.has(index) }],
    }));
    const payload = () => ({
        revision: 3,
        contract: CONTRACT_12,
        entries: TRUNCATED_ENTRIES,
        entryTotal: FULL_ENTRIES_12.length,
        entriesTruncated: true,
        acceptanceProgress: {
            doneItems: checked.size,
            totalItems: 12,
            doneMilestones: checked.size,
            totalMilestones: 12,
            rows: rowsOf(),
        },
    });
    let reads = 0;
    let writes = 0;
    const fake = withFakeFetch((url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}'));
        if (body?.op === 'acceptance') {
            writes += 1;
            const index = Number(body.index);
            if (body.checked === true) checked.add(index); else checked.delete(index);
            return {
                // ★ 写路径判的是 `response.ok`（不是 status）⇒ 回包对象必须带 ok。
                ok: true,
                status: 200,
                json: async () => ({
                    ok: true,
                    entry: {
                        kind: 'accept',
                        accept: { text: body.text, checked: body.checked === true },
                        at: 1,
                    },
                }),
            };
        }
        reads += 1;
        return okPayload(payload());
    });
    const face = fakeFace({ refreshSeq: 1, contract: CONTRACT_12 });
    const props = {
        sessionId,
        session: { id: sessionId, projections: { faceOf: () => face } },
    };
    const countChecked = (node) => flatten(node).filter((one) => one.props?.['data-role'] === 'acceptance-check'
        && one.props?.checked === true).length;
    try {
        const { createGoalPanel } = await import('../src/client.js');
        const host = fakeReact([]);
        createGoalPanel(host.react)(props);
        host.runEffects();
        await flush();
        await flush();
        assert.equal(reads, 1, '★★ 挂载那一条取数');
        assert.equal(writes, 0, '★ 还没写');

        // ★ 树上找**还没勾**的那一行（第一行），点它（= 用户点那个勾）。
        const before = createGoalPanel(host.react)(props);
        assert.equal(countChecked(before), 0, '★ 点之前树上 0 个勾');
        const pick = flatten(before).find((one) => one.props?.['data-role'] === 'acceptance-check'
            && one.props?.checked !== true);
        assert.ok(pick, '★ 树上有没勾的验收行');
        pick.props.onChange();

        // ★ 等「写 → 写后重取 → setState」跑完。
        await flush();
        await flush();
        await flush();

        assert.equal(writes, 1, '★★★ 只写了一次');
        assert.equal(reads, 2, '★★★ 写后**只发一条**读请求（不是 0 条、不是 2 条）');

        // ★ 面板读数与勾选**立刻**变了（**没有**第二个刷新信号、**没有**刷新页面）。
        //   取数仓库那份 = 面板下一次渲染看到的那份（横幅 / 进度条 / 面板树共用它）。
        const cached = readCachedGoalState(sessionId);
        assert.equal(cached?.data?.acceptanceProgress?.doneItems, 1,
            '★★★ 取数仓库里那份**立刻**是 1/12（服务端按全量算的那份真相）');
        // ★ 面板自己的状态槽也被更新了（真 React 里 setState 触发的那次重渲染）。
        const liveSlots = host.values.filter((one) => one?.acceptanceProgress?.doneItems === 1);
        assert.ok(liveSlots.length >= 1, '★★★ 面板状态**立刻**换成了 1/12 那一份');
        const counts = formatAcceptanceCounts(
            cached?.data?.contract,
            cached?.data?.entries,
            cached?.data?.acceptanceProgress,
        );
        assert.equal(counts.doneItems, 1, '★★★ 面板读数**立刻**变成 1/12（用服务端那份真相）');
        assert.equal(counts.totalItems, 12, '★ 分母还是 12');
        const after = createGoalPanel(host.react)(props);
        assert.equal(countChecked(after), 1, '★★★ 树上**立刻**勾上 1 个（不用刷新页面）');
        assert.equal(countChecked(after), counts.doneItems, '★★ 树勾选数 === 读数（同一把尺）');
    } finally {
        fake.restore();
    }
});
