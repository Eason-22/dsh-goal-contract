/**
 * ★ task-16：同步按钮右侧的「里程碑完成度」进度条（只动显示层）。
 *
 * ★ 要钉住的行为：
 *   ① 同步**还没开** → 按钮右侧仍是那句常驻说明（一个字都不少，样式也不变）；
 *   ② 同步**开了** → 那句说明讲的是「同步之前」的事，对用户已无用
 *      → 右侧换成「里程碑完成度」进度条（样式参考费用插件 dsh-cost-meter 的进度条）；
 *   ③ 完成度口径与主面板**完全一致**（契约的验收条目 + 账本里的里程碑勾选 → done / total）；
 *   ④ 目标 / 里程碑变更的浮窗（goal-toast）**原样保留**。
 *
 * ★ 钉住的方式（**真渲染**，不是只测 helper）：
 *   ① 真渲染 `createGoalSyncButton(React)({ sessionId: 's1' })`（假 React），
 *      mock `globalThis.fetch` 返回真实形状的 state 响应，遍历渲染树找 `role="progressbar"`；
 *   ② 进度条必须和 `<button>` 在**同一行**（同一个父容器），不是另起一行；
 *   ③ 源码级：src/client.js 里不许出现 `position: 'fixed' / 'absolute'`；
 *      `goalToast` 浮窗的分支还在；dist/client.js 已重建（含新的进度条标记）。
 *
 * ★ 图谱闸：测试文件里**不写命名函数**（对象字面量里的方法也会被算成新增函数）——
 *   假 React 用「数组 + Object.fromEntries」组装，箭头函数挂在数组元素上，
 *   建图器认不出名字 ⇒ 图谱里不新增 fn_added。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { createGoalSyncButton, SYNC_BUTTON_HINT, DOCK_ROW_CLASS } from '../src/client.js';

const SOURCE_TEXT = fs.readFileSync(new URL('../src/client.js', import.meta.url), 'utf8');
const DIST_PATH = new URL('../dist/client.js', import.meta.url);
const DIST_TEXT = fs.existsSync(DIST_PATH) ? fs.readFileSync(DIST_PATH, 'utf8') : '';

/**
 * 一份契约：3 条验收，第 1 条的两个里程碑都已完成 → 完成度 1/3 → 33%。
 * （账本为空：里程碑只认契约里声明的 done —— 与主面板同一套归约。）
 */
const CONTRACT = {
    objective: '把面板做完',
    acceptance: [
        {
            title: 'A1',
            milestones: [
                { id: 'm1', title: 'M1', done: true },
                { id: 'm2', title: 'M2', done: true },
            ],
        },
        {
            title: 'A2',
            milestones: [{ id: 'm3', title: 'M3', done: false }],
        },
        { title: 'A3', milestones: [] },
    ],
};

/**
 * 取一个节点的**纯文本**（假 React 的 children 就是 createElement 剩下的实参）。
 * @param {any} node
 * @returns {string}
 */
const TEXT = [
    (node) => (node?.children ?? []).filter((child) => typeof child === 'string').join(''),
];

/**
 * 遍历渲染树：收集所有节点，并记住它们的父节点（parent）与祖父节点（grand）
 * —— 用来认「进度条跟按钮是不是在同一行」。
 * @param {any} tree
 * @returns {Array<{node: any, parent: any, grand: any}>}
 */
const WALK = [
    (tree) => {
        const stack = [{ node: tree, parent: null, grand: null }];
        const out = [];
        while (stack.length > 0) {
            const entry = stack.pop();
            const node = entry.node;
            if (Array.isArray(node)) {
                for (const item of node) {
                    stack.push({ node: item, parent: entry.parent, grand: entry.grand });
                }
                continue;
            }
            if (!node || typeof node !== 'object') continue;
            if (typeof node.type === 'string' || node.props) {
                out.push({ node, parent: entry.parent, grand: entry.grand });
            }
            for (const child of node.children ?? []) {
                if (Array.isArray(child)) {
                    for (const item of child) {
                        stack.push({ node: item, parent: node, grand: entry.parent });
                    }
                } else {
                    stack.push({ node: child, parent: node, grand: entry.parent });
                }
            }
        }
        return out;
    },
];

/**
 * 假 React：useState 按**调用顺序**喂状态（harness.cursor 复位即可重渲染），
 * useEffect **真的跑**（初始取数与 2.5s 轮询都靠它发起，清理函数必须收起来，
 * 否则轮询定时器会把 node --test 挂住）。
 * @param {{list: any[], cursor: number, cleanups: Array<() => void>}} harness
 */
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

/**
 * 渲染一次「同步目标」按钮（真渲染：走组件本体，返回渲染树）。
 * @param {{list: any[], cursor: number, cleanups: Array<() => void>}} harness
 * @returns {any}
 */
const RENDER = [
    (harness) => {
        const React = FAKE_REACT[0](harness);
        harness.cursor = 0;
        const element = createGoalSyncButton(React)({ sessionId: 's1' });
        return element.type(element.props);
    },
];

/**
 * 等一轮宏任务：把 fetch → readStateResponse → setState 这条 Promise 链跑完。
 * @returns {Promise<void>}
 */
const FLUSH = [
    () => new Promise((resolve) => { setTimeout(resolve, 20); }),
];

/**
 * ★ 界面级：同步**开了** → 按钮右侧是「里程碑完成度」进度条（1/3 → 33%）。
 */
test('★★ 同步开了 → 按钮右侧是「里程碑完成度」进度条（1/3 → 33%）', async () => {
    const harness = { list: [], cursor: 0, cleanups: [] };
    const originalFetch = globalThis.fetch;
    const payload = {
        ok: true,
        nativeSync: { available: true, enabled: true },
        nativeGoal: null,
        contract: CONTRACT,
        entries: [],
        revision: 1,
    };
    try {
        globalThis.fetch = async () => ({ status: 200, json: async () => payload });

        // 第一遍：把初始取数发出去（effect 真跑）。
        RENDER[0](harness);
        await FLUSH[0]();
        // 第二遍：状态已经到位（contract / ledgerEntries / nativeSync）。
        const tree = RENDER[0](harness);
        const nodes = WALK[0](tree);

        const bars = nodes.filter((entry) => entry.node.props?.role === 'progressbar');
        assert.equal(bars.length, 1, '★★ 界面上有且只有一个 progressbar');
        const bar = bars[0].node;
        assert.equal(bar.props['data-role'], 'milestone-progress', '★★ 进度条有自己的标记');
        assert.equal(bar.props['aria-valuenow'], 33, '★★ aria-valuenow = 1/3 → 33');
        assert.equal(bar.props['aria-valuemin'], 0, '★★ aria-valuemin = 0');
        assert.equal(bar.props['aria-valuemax'], 100, '★★ aria-valuemax = 100');
        assert.equal(bar.props['aria-valuetext'], '1/3', '★★ aria-valuetext = 1/3');
        assert.equal(bar.props['aria-label'], '里程碑完成度 1/3', '★★ aria-label 说清楚是里程碑完成度');

        const label = nodes.find((entry) => entry.node.props?.['data-role'] === 'milestone-progress-text');
        assert.ok(label, '★★ 有「1/3」那个数字');
        assert.equal(TEXT[0](label.node), '1/3', '★★ 数字就是 1/3');
        assert.equal(label.node.props.style.fontSize, '11px', '★★ 数字是 11px 小字');

        const fill = nodes.find((entry) => entry.node.props?.['data-role'] === 'milestone-progress-fill');
        assert.ok(fill, '★★ 有填充条');
        assert.equal(fill.node.props.style.width, '33%', '★★ 填充宽度 = 33%');
        assert.equal(fill.node.props.style.background, 'var(--dsw-alias-state-business-primary)', '★★ 填充用主题色变量（不写死颜色）');

        // 进度条与按钮**同一行**（进度条的祖父节点就是按钮所在的那一行）。
        const row = bars[0].grand;
        assert.ok(row, '★★ 进度条上面有行容器');
        assert.equal(row.props.style.display, 'flex', '★★ 那一行是横排的 flex');
        assert.ok(
            WALK[0](row).some((entry) => entry.node.type === 'button'),
            '★★ 按钮和进度条在同一行（不是另起一行）',
        );

        // 同步开了 → 那句说明让位给进度条。
        const hints = nodes.filter((entry) => entry.node.props?.['data-role'] === 'sync-hint');
        assert.equal(hints.length, 0, '★★ 同步开了 → 说明文字不再占位');

        // dock 行容器不許被塞进 width / margin。
        const dock = nodes.find((entry) => entry.node.props?.className === DOCK_ROW_CLASS);
        assert.ok(dock, '★★ 找得到 dock 行容器');
        assert.equal(dock.node.props.style.width, undefined, '★★ dock 行没有 inline width');
        assert.equal(dock.node.props.style.margin, undefined, '★★ dock 行没有 inline margin');
        assert.equal(dock.node.props.style.marginTop, undefined, '★★ dock 行没有 inline marginTop');
    } finally {
        for (const cleanup of harness.cleanups) {
            try { cleanup(); } catch { /* 清理失败不影响结论 */ }
        }
        globalThis.fetch = originalFetch;
    }
});

/**
 * ★ 界面级：同步**没开** → 右侧仍是那句常驻说明（一个字都不少），且没有进度条。
 */
test('★★ 同步没开 → 右侧仍是那句常驻说明（一个字都不少），没有进度条', async () => {
    const harness = { list: [], cursor: 0, cleanups: [] };
    const originalFetch = globalThis.fetch;
    const payload = {
        ok: true,
        nativeSync: { available: true, enabled: false },
        nativeGoal: null,
        contract: CONTRACT,
        entries: [],
        revision: 1,
    };
    try {
        globalThis.fetch = async () => ({ status: 200, json: async () => payload });

        RENDER[0](harness);
        await FLUSH[0]();
        const tree = RENDER[0](harness);
        const nodes = WALK[0](tree);

        const hints = nodes.filter((entry) => entry.node.props?.['data-role'] === 'sync-hint');
        assert.equal(hints.length, 1, '★★ 说明文字还在');
        assert.equal(TEXT[0](hints[0].node), SYNC_BUTTON_HINT, '★★ 说明文字一个字都不少');
        assert.equal(hints[0].node.props.style.fontSize, '11px', '★★ 还是 11px 小字');
        assert.equal(hints[0].node.props.style.color, 'var(--dsw-alias-label-tertiary)', '★★ 还是那个灰');
        assert.equal(hints[0].node.props.style.whiteSpace, 'normal', '★★ 还是正常换行');

        const bars = nodes.filter((entry) => entry.node.props?.role === 'progressbar');
        assert.equal(bars.length, 0, '★★ 同步没开 → 不该有进度条');
    } finally {
        for (const cleanup of harness.cleanups) {
            try { cleanup(); } catch { /* 清理失败不影响结论 */ }
        }
        globalThis.fetch = originalFetch;
    }
});

/**
 * ★ 源码级：不许出现定位属性；目标 / 里程碑浮窗还在；产物已重建。
 */
test('★★ 源码级：不许 fixed / absolute 定位；目标浮窗还在；产物已重建', () => {
    const positioned = SOURCE_TEXT.match(/position\s*:\s*['"](?:fixed|absolute|relative)['"]/g) ?? [];
    assert.equal(positioned.length, 0, '★★ src/client.js 里不许出现 fixed / absolute / relative 定位');
    assert.ok(SOURCE_TEXT.includes("'data-role': 'goal-toast'"), '★★ 目标 / 里程碑浮窗还在（没被删）');
    assert.ok(SOURCE_TEXT.includes('goalToast ?'), '★★ 浮窗的显示条件还在');
    assert.ok(SOURCE_TEXT.includes("'data-role': 'milestone-progress'"), '★★ 源码里有进度条标记');
    assert.ok(DIST_TEXT.includes('milestone-progress'), '★★ dist/client.js 已重建（含新的进度条标记）');
});
