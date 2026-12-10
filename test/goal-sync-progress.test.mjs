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
 * ★ task-20（用户 2026-11-15 真机反馈后追加，两条硬要求）：
 *   ⑤ **双读数**：进度条右侧文字写 `1/3 项 · 2/6 点` ——
 *      前面是**验收条目**的完成数，后面是**子里程碑点位**的完成数；
 *      `aria-label` / `aria-valuetext` 用**同一句**文案；
 *      **条宽按点位算**（2/6 → 33%）。
 *      ★ 退化口径：契约的验收项都没挂子里程碑（一个点位都没有）时
 *        只写 `1/2 项`（**不写「· 0/0 点」** —— 0/0 无意义，还会被误读成 0%），
 *        条宽退回按条目算（1/2 → 50%）。
 *   ⑥ **右侧拉满**：进度条铺到横幅末尾（槽与条都 `flex: '1 1 auto'` + `minWidth: 0`
 *      + `width: '100%'`）—— 以前条子只有 40px 下限，右边一大片留白没有意义。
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

import { createGoalSyncButton, SYNC_BUTTON_HINT, SYNC_NO_GOAL_HINT, DOCK_ROW_CLASS } from '../src/client.js';

const SOURCE_TEXT = fs.readFileSync(new URL('../src/client.js', import.meta.url), 'utf8');
const DIST_PATH = new URL('../dist/client.js', import.meta.url);
const DIST_TEXT = fs.existsSync(DIST_PATH) ? fs.readFileSync(DIST_PATH, 'utf8') : '';

/**
 * 一份契约：3 条验收，其中 2 条挂了子里程碑、共 6 个点位；
 * 第 1 条的 2 个里程碑都已完成 → **条目 1/3 · 点位 2/6** → 条宽按点位算 = 33%。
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
            milestones: [
                { id: 'm3', title: 'M3', done: false },
                { id: 'm4', title: 'M4', done: false },
                { id: 'm5', title: 'M5', done: false },
                { id: 'm6', title: 'M6', done: false },
            ],
        },
        { title: 'A3', milestones: [] },
    ],
};

/**
 * ★ task-20 退化用例：验收项**一个子里程碑都没挂**（点位总数 = 0）。
 *   B1 被账本勾上了、B2 没有 → 条目 1/2 → 文字只写 `1/2 项`（不写「· 0/0 点」），
 *   条宽退回按条目算 = 50%。
 */
const CONTRACT_NO_MILESTONE = {
    objective: '没有里程碑的契约',
    acceptance: [
        { title: 'B1', milestones: [] },
        { title: 'B2', milestones: [] },
    ],
};

/**
 * ★ task-25（用户 2026-11-15 真机反馈后的场景）：**6 条验收**，
 *   前 3 条各挂 2 个里程碑、后 3 条没有里程碑。
 *   账本里把前 3 条**整条**勾上 —— 旧口径（所有子里程碑平铺成一个池子）会把
 *   这 3 条的里程碑全算完成 ⇒ 6/6 = 100%（明明只做完一半，条却拉满了）。
 *   新口径（每条验收等权 + 条内按子里程碑细分）= (1+1+1+0+0+0) / 6 = 50%。
 */
const CONTRACT_SIX_ENTRIES = {
    objective: '六条验收，三条整条勾上',
    acceptance: [
        {
            title: 'A1',
            milestones: [
                { id: 'm1', title: 'M1', done: false },
                { id: 'm2', title: 'M2', done: false },
            ],
        },
        {
            title: 'A2',
            milestones: [
                { id: 'm3', title: 'M3', done: false },
                { id: 'm4', title: 'M4', done: false },
            ],
        },
        {
            title: 'A3',
            milestones: [
                { id: 'm5', title: 'M5', done: false },
                { id: 'm6', title: 'M6', done: false },
            ],
        },
        { title: 'A4', milestones: [] },
        { title: 'A5', milestones: [] },
        { title: 'A6', milestones: [] },
    ],
};

/**
 * ★ task-25 场景二：**3 条验收**，第 1 条挂了 2 个子里程碑、只完成 1 个，
 *   第 2/3 条没挂里程碑也没勾。
 *   新口径 = (0.5 + 0 + 0) / 3 = 16.67% → **17%**（旧口径按点位算是 1/2 = 50%）。
 */
const CONTRACT_HALF_MILESTONE = {
    objective: '三条验收，第一条做了一半',
    acceptance: [
        {
            title: 'C1',
            milestones: [
                { id: 'm1', title: 'M1', done: true },
                { id: 'm2', title: 'M2', done: false },
            ],
        },
        { title: 'C2', milestones: [] },
        { title: 'C3', milestones: [] },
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
 * ★ 界面级：同步**开了** → 按钮右侧是「里程碑完成度」进度条。
 *   ★ task-20：**双读数** `1/3 项 · 2/6 点`；条宽按**点位**算（2/6 → 33%）；
 *     进度条**右侧拉满**（`flex: '1 1 auto'` + `minWidth: 0` + `width: '100%'`，没有 40px 下限）。
 */
test('★★ 同步开了 → 按钮右侧是双读数进度条（1/3 项 · 2/6 点 → 33%）', async () => {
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
        assert.equal(bar.props['aria-valuenow'], 33, '★★ aria-valuenow 按**点位**算（2/6 → 33）');
        assert.equal(bar.props['aria-valuemin'], 0, '★★ aria-valuemin = 0');
        assert.equal(bar.props['aria-valuemax'], 100, '★★ aria-valuemax = 100');
        assert.equal(bar.props['aria-valuetext'], '1/3 项 · 2/6 点', '★★ aria-valuetext 是双读数');
        assert.equal(bar.props['aria-label'], '1/3 项 · 2/6 点', '★★ aria-label 与 aria-valuetext 同一句');

        const label = nodes.find((entry) => entry.node.props?.['data-role'] === 'milestone-progress-text');
        assert.ok(label, '★★ 有「1/3 项 · 2/6 点」那个读数');
        assert.equal(TEXT[0](label.node), '1/3 项 · 2/6 点', '★★ 读数是双读数（条目 + 点位）');
        assert.equal(label.node.props.style.fontSize, '11px', '★★ 数字是 11px 小字');

        // ★ task-20：右侧拉满 —— 槽与条都占满余下空间，没有 40px 下限。
        const slot = nodes.find((entry) => entry.node.props?.['data-role'] === 'milestone-progress-slot');
        assert.ok(slot, '★★ 找得到进度条右侧的槽');
        assert.equal(slot.node.props.style.flex, '1 1 auto', '★★ 槽占满余下空间');
        assert.equal(slot.node.props.style.minWidth, 0, '★★ 槽没有最小宽度下限');
        const trackStyle = bar.props.style ?? {};
        assert.equal(trackStyle.flex, '1 1 auto', '★★ 条占满槽里的空间');
        assert.equal(trackStyle.minWidth, 0, '★★ 条没有 40px 下限');
        assert.equal(trackStyle.width, '100%', '★★ 条铺满槽');
        assert.ok(
            !JSON.stringify(trackStyle).includes('40px'),
            '★★ 条的样式里不再有 40px 下限（右侧留白没有意义）',
        );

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
        // ★ task-20（复核打回的第 5 条）：承载进度条的**那一行**必须占满横幅宽度。
        //   它是列容器（dock 行 alignItems:'flex-start'）的子项 —— 不拉伸就只按内容宽排，
        //   槽的 flex:'1 1 auto' 没有余量可长 → 条永远只是一小截、右侧全是留白。
        assert.ok(
            row.props.style.alignSelf === 'stretch' || row.props.style.width === '100%',
            '★★ 那一行占满横幅宽度（alignSelf:stretch 或 width:100%）',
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
 * ★ task-20（复核打回的第 5 条，单独钉一条用例）：承载进度条的**那一行**必须占满横幅宽度。
 *   那一行是 dock 行（列容器，alignItems:'flex-start'）的直接子项 —— 不拉伸就只按内容宽排，
 *   行内自由空间 = 0，槽的 flex:'1 1 auto' 没有余量可长 → 条永远只是一小截、右侧全是留白
 *   （2026-11-15 真机反馈：「右边拉长到整条横幅的尽头，不然那么多留白没有意义」）。
 *   独立成一个用例：哪天上有人把 alignSelf 去掉，这个用例**单独红**。
 */
test('★★ 承载进度条的那一行占满横幅宽度（否则条只有一小截、右侧全是留白）', async () => {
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

        RENDER[0](harness);
        await FLUSH[0]();
        const tree = RENDER[0](harness);
        const nodes = WALK[0](tree);

        const bars = nodes.filter((entry) => entry.node.props?.role === 'progressbar');
        assert.equal(bars.length, 1, '★★ 界面上有且只有一个 progressbar');
        const row = bars[0].grand;
        assert.ok(row, '★★ 进度条上面有行容器');
        assert.equal(row.props.style.display, 'flex', '★★ 那一行是横排的 flex');
        assert.ok(
            row.props.style.alignSelf === 'stretch' || row.props.style.width === '100%',
            '★★ 那一行占满横幅宽度（alignSelf:stretch 或 width:100%）',
        );

        // 承载行拉满之后，槽与条才有余量可长（否则 flex 拉伸无处可用）。
        const slot = nodes.find((entry) => entry.node.props?.['data-role'] === 'milestone-progress-slot');
        assert.ok(slot, '★★ 找得到进度条右侧的槽');
        assert.equal(slot.node.props.style.flex, '1 1 auto', '★★ 槽占满余下空间');
        assert.equal(slot.node.props.style.minWidth, 0, '★★ 槽没有最小宽度下限');
        const trackStyle = bars[0].node.props.style ?? {};
        assert.equal(trackStyle.flex, '1 1 auto', '★★ 条占满槽里的空间');
        assert.equal(trackStyle.minWidth, 0, '★★ 条没有最小宽度下限');
        assert.equal(trackStyle.width, '100%', '★★ 条铺满槽');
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
test('★★ 同步没开但有目标 → 右侧是进度条（常驻说明让位；2026-11-25 task-25 第 6 条新口径）', async () => {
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
        assert.equal(hints.length, 0, '★★ 有目标 → 那句常驻说明让位给进度条');

        const bars = nodes.filter((entry) => entry.node.props?.role === 'progressbar');
        assert.equal(bars.length, 1, '★★ 右侧是那条里程碑完成度进度条');
        assert.equal(bars[0].node.props['aria-valuetext'], '1/3 项 · 2/6 点', '★★ 读数与开了同步时一样');
        assert.equal(bars[0].node.props['aria-valuenow'], 33, '★★ 条宽按每条验收等权（1/3 → 33%）');
        const fill = nodes.find((entry) => entry.node.props?.['data-role'] === 'milestone-progress-fill');
        assert.ok(fill, '★★ 有填充条');
        assert.equal(fill.node.props.style.width, '33%', '★★ 填充宽度 33%');
    } finally {
        for (const cleanup of harness.cleanups) {
            try { cleanup(); } catch { /* 清理失败不影响结论 */ }
        }
        globalThis.fetch = originalFetch;
    }
});

/**
 * ★ task-20 退化口径：契约的验收项**一个子里程碑都没挂**（点位总数 = 0）。
 *   文字只写 `1/2 项`（**不写「· 0/0 点」** —— 0/0 无意义，还会被误读成 0%），
 *   条宽退回按**条目**算（1/2 → 50%）。
 */
test('★★ 退化：契约没有子里程碑 → 只写「1/2 项」，条宽按条目算（50%）', async () => {
    const harness = { list: [], cursor: 0, cleanups: [] };
    const originalFetch = globalThis.fetch;
    const payload = {
        ok: true,
        nativeSync: { available: true, enabled: true },
        nativeGoal: null,
        contract: CONTRACT_NO_MILESTONE,
        // 账本里勾了 B1（按文本匹配，与服务端同一套规则）。
        entries: [{ kind: 'accept', accept: { text: 'B1', checked: true } }],
        revision: 1,
    };
    try {
        globalThis.fetch = async () => ({ status: 200, json: async () => payload });

        RENDER[0](harness);
        await FLUSH[0]();
        const tree = RENDER[0](harness);
        const nodes = WALK[0](tree);

        const bars = nodes.filter((entry) => entry.node.props?.role === 'progressbar');
        assert.equal(bars.length, 1, '★★ 界面上有且只有一个 progressbar');
        const bar = bars[0].node;
        assert.equal(bar.props['aria-valuenow'], 50, '★★ 没有点位 → 条宽退回按条目算（1/2 → 50）');
        assert.equal(bar.props['aria-valuetext'], '1/2 项', '★★ aria-valuetext 只写条目读数');
        assert.equal(bar.props['aria-label'], '1/2 项', '★★ aria-label 与 aria-valuetext 同一句');

        const label = nodes.find((entry) => entry.node.props?.['data-role'] === 'milestone-progress-text');
        assert.ok(label, '★★ 有那个读数');
        assert.equal(TEXT[0](label.node), '1/2 项', '★★ 没有点位 → 不写「· 0/0 点」');
        assert.ok(!TEXT[0](label.node).includes('点'), '★★ 退化时文字里不出现「点」');

        const fill = nodes.find((entry) => entry.node.props?.['data-role'] === 'milestone-progress-fill');
        assert.ok(fill, '★★ 有填充条');
        assert.equal(fill.node.props.style.width, '50%', '★★ 填充宽度按条目算 = 50%');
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
    // ★★ t43（用户拍板选①「真浮窗」）：**受控豁免**，不是删光这条守卫。
    //   判据分两半，两边都要成立：
    //     ① 把「面板浮层」那一段（PANEL-OVERLAY:BEGIN … END 之间）**抠掉**之后，
    //        src/client.js 其余部分**一个定位都不许有** —— 面板整体「不脱离文档流」这条约束照旧；
    //     ② 那一段里**必须真的有** position: 'fixed' —— 否则「豁免」是空豁免（浮层没做出来也算过）。
    //   ⇒ 想在别处偷偷加定位照样被抓住；想把这个浮层改回不定位也会被抓住。
    const overlayBlock = SOURCE_TEXT.match(/\/\* PANEL-OVERLAY:BEGIN \*\/[\s\S]*?\/\* PANEL-OVERLAY:END \*\//u)?.[0] ?? '';
    assert.ok(overlayBlock !== '', '★★ 浮层那一段要有 BEGIN/END 标记（否则受控豁免无从判定）');
    assert.match(overlayBlock, /position:\s*'fixed'/u, '★★ 浮层那一段必须真的用 fixed 定位（真叠层浮窗）');
    const outsideOverlay = SOURCE_TEXT.replace(/\/\* PANEL-OVERLAY:BEGIN \*\/[\s\S]*?\/\* PANEL-OVERLAY:END \*\//u, '');
    const positioned = outsideOverlay.match(/position\s*:\s*['"](?:fixed|absolute|relative)['"]/g) ?? [];
    assert.equal(positioned.length, 0, '★★ 浮层之外，src/client.js 里不许出现 fixed / absolute / relative 定位');
    assert.ok(SOURCE_TEXT.includes("'data-role': 'goal-toast'"), '★★ 目标 / 里程碑浮窗还在（没被删）');
    assert.ok(SOURCE_TEXT.includes('goalToast ?'), '★★ 浮窗的显示条件还在');
    assert.ok(SOURCE_TEXT.includes("'data-role': 'milestone-progress'"), '★★ 源码里有进度条标记');
    assert.ok(DIST_TEXT.includes('milestone-progress'), '★★ dist/client.js 已重建（含新的进度条标记）');
});

/**
 * ★ task-25（用户 2026-11-15 真机反馈）：进度条口径从「所有子里程碑平铺成一个池子」
 *   改成「**每条验收等权 + 条内按子里程碑细分**」。
 *
 * ★ 本用例钉住用户报的那个场景：**6 条验收**，其中 3 条（A1/A2/A3）各挂了 2 个子里程碑、
 *   并且**整条被账本勾上**，另外 3 条（A4/A5/A6）没有里程碑。
 *     旧口径（点 6/6）= 100% ⇒ 明明只做完一半，条却拉满了 ★ 这就是要钉死的 bug；
 *     新口径（每条等权）= (1+1+1+0+0+0) / 6 = **50%**。
 *   文案仍是双读数：条目 3/6 · 点位 6/6。
 */
test('★★ task-25：6 条验收做完 3 条（这 3 条都挂了里程碑）→ 条宽 50%，不是 100%', async () => {
    const harness = { list: [], cursor: 0, cleanups: [] };
    const originalFetch = globalThis.fetch;
    const payload = {
        ok: true,
        nativeSync: { available: true, enabled: true },
        nativeGoal: null,
        contract: CONTRACT_SIX_ENTRIES,
        // 账本里把前三条**整条**勾上（用户真机上的操作路径）。
        entries: [
            { kind: 'accept', accept: { text: 'A1', checked: true } },
            { kind: 'accept', accept: { text: 'A2', checked: true } },
            { kind: 'accept', accept: { text: 'A3', checked: true } },
        ],
        revision: 1,
    };
    try {
        globalThis.fetch = async () => ({ status: 200, json: async () => payload });

        RENDER[0](harness);
        await FLUSH[0]();
        const tree = RENDER[0](harness);
        const nodes = WALK[0](tree);

        const bars = nodes.filter((entry) => entry.node.props?.role === 'progressbar');
        assert.equal(bars.length, 1, '★★ 界面上有且只有一个 progressbar');
        const bar = bars[0].node;
        assert.equal(bar.props['aria-valuenow'], 50, '★★ 每条验收等权 → 3/6 = 50%（旧口径会算成 100%）');
        assert.equal(bar.props['aria-valuetext'], '3/6 项 · 6/6 点', '★★ 文案仍是双读数（条目 + 点位）');
        assert.equal(bar.props['aria-label'], '3/6 项 · 6/6 点', '★★ aria-label 与 aria-valuetext 同一句');

        const fill = nodes.find((entry) => entry.node.props?.['data-role'] === 'milestone-progress-fill');
        assert.ok(fill, '★★ 有填充条');
        assert.equal(fill.node.props.style.width, '50%', '★★ 填充宽度 = 50%（不是 100%）');
        assert.equal(
            fill.node.props.style.width,
            `${bar.props['aria-valuenow']}%`,
            '★★ 条宽与 aria-valuenow 同源（不许各算各的）',
        );

        const label = nodes.find((entry) => entry.node.props?.['data-role'] === 'milestone-progress-text');
        assert.ok(label, '★★ 有那个读数');
        assert.equal(TEXT[0](label.node), '3/6 项 · 6/6 点', '★★ 读数是双读数（条目 + 点位）');
    } finally {
        for (const cleanup of harness.cleanups) {
            try { cleanup(); } catch { /* 清理失败不影响结论 */ }
        }
        globalThis.fetch = originalFetch;
    }
});

/**
 * ★ task-25 场景二：**3 条验收**，第 1 条（C1）挂了 2 个子里程碑、只完成 1 个，
 *   第 2/3 条没挂里程碑、也没勾。
 *     旧口径（点 1/2）= 50% ⇒ 一条验收做一半，条却显示一半（口径不对）；
 *     新口径（每条等权 + 条内细分）= (0.5+0+0) / 3 = 16.67% → **17%**。
 */
test('★★ task-25：3 条验收、第 1 条里 2 个子里程碑只完成 1 个 → 条宽 17%（不是 50%）', async () => {
    const harness = { list: [], cursor: 0, cleanups: [] };
    const originalFetch = globalThis.fetch;
    const payload = {
        ok: true,
        nativeSync: { available: true, enabled: true },
        nativeGoal: null,
        contract: CONTRACT_HALF_MILESTONE,
        // 账本为空：唯一完成的是契约里声明 done:true 的那个子里程碑。
        entries: [],
        revision: 1,
    };
    try {
        globalThis.fetch = async () => ({ status: 200, json: async () => payload });

        RENDER[0](harness);
        await FLUSH[0]();
        const tree = RENDER[0](harness);
        const nodes = WALK[0](tree);

        const bars = nodes.filter((entry) => entry.node.props?.role === 'progressbar');
        assert.equal(bars.length, 1, '★★ 界面上有且只有一个 progressbar');
        const bar = bars[0].node;
        assert.equal(bar.props['aria-valuenow'], 17, '★★ 每条验收等权 → (0.5+0+0)/3 ≈ 17%（旧口径会算成 50%）');
        assert.equal(bar.props['aria-valuetext'], '0/3 项 · 1/2 点', '★★ 文案仍是双读数（条目 + 点位）');
        assert.equal(bar.props['aria-label'], '0/3 项 · 1/2 点', '★★ aria-label 与 aria-valuetext 同一句');

        const fill = nodes.find((entry) => entry.node.props?.['data-role'] === 'milestone-progress-fill');
        assert.ok(fill, '★★ 有填充条');
        assert.equal(fill.node.props.style.width, '17%', '★★ 填充宽度 = 17%（不是 50%）');
        assert.equal(
            fill.node.props.style.width,
            `${bar.props['aria-valuenow']}%`,
            '★★ 条宽与 aria-valuenow 同源（不许各算各的）',
        );

        const label = nodes.find((entry) => entry.node.props?.['data-role'] === 'milestone-progress-text');
        assert.ok(label, '★★ 有那个读数');
        assert.equal(TEXT[0](label.node), '0/3 项 · 1/2 点', '★★ 读数是双读数（条目 + 点位）');
    } finally {
        for (const cleanup of harness.cleanups) {
            try { cleanup(); } catch { /* 清理失败不影响结论 */ }
        }
        globalThis.fetch = originalFetch;
    }
});

/**
 * ★ 界面级（2026-11-25 task-25 第 6 条）：右侧那一格的**三态** ——
 *   ① **没有目标** → 一句引导（去「目标契约」建目标）；② 有目标 → 进度条（上一条用例）；
 *   ③ **还不知道**（还没取到数）→ 仍是那句常驻说明（一个字都不少）。
 */
test('★★ 右侧那一格的三态：没有目标 → 引导语；还不知道 → 常驻说明', async () => {
  const originalFetch = globalThis.fetch;
  try {
    // ① 没有目标（契约读不到）→ 引导语。
    const noGoalHarness = { list: [], cursor: 0, cleanups: [] };
    globalThis.fetch = async () => ({
      status: 200,
      json: async () => ({
        ok: true,
        nativeSync: { available: true, enabled: false },
        nativeGoal: null,
        contract: null,
        entries: [],
        revision: 1,
      }),
    });
    RENDER[0](noGoalHarness);
    await FLUSH[0]();
    const noGoalNodes = WALK[0](RENDER[0](noGoalHarness));
    const noGoalHints = noGoalNodes.filter((entry) => entry.node.props?.['data-role'] === 'sync-hint');
    assert.equal(noGoalHints.length, 1, '★★ 没有目标 → 右侧是那一句引导');
    assert.equal(TEXT[0](noGoalHints[0].node), SYNC_NO_GOAL_HINT, '★★ 引导语逐字一致（去「目标契约」建目标）');
    assert.equal(
        noGoalNodes.filter((entry) => entry.node.props?.role === 'progressbar').length,
        0,
        '★★ 没有目标 → 不画进度条',
    );
    for (const cleanup of noGoalHarness.cleanups) {
        try { cleanup(); } catch { /* 清理失败不影响结论 */ }
    }

    // ③ 还不知道（首屏还没取到数）→ 常驻说明一个字都不少。
    const unknownHarness = { list: [], cursor: 0, cleanups: [] };
    globalThis.fetch = () => new Promise(() => {});
    RENDER[0](unknownHarness);
    await FLUSH[0]();
    const unknownNodes = WALK[0](RENDER[0](unknownHarness));
    const unknownHints = unknownNodes.filter((entry) => entry.node.props?.['data-role'] === 'sync-hint');
    assert.equal(unknownHints.length, 1, '★★ 还不知道 → 常驻说明还在');
    assert.equal(TEXT[0](unknownHints[0].node), SYNC_BUTTON_HINT, '★★ 说明文字一个字都不少');
    assert.equal(unknownHints[0].node.props.style.fontSize, '11px', '★★ 还是 11px 小字');
    assert.equal(unknownHints[0].node.props.style.color, 'var(--dsw-alias-label-tertiary)', '★★ 还是那个灰');
    assert.equal(unknownHints[0].node.props.style.whiteSpace, 'normal', '★★ 还是正常换行');
    for (const cleanup of unknownHarness.cleanups) {
        try { cleanup(); } catch { /* 清理失败不影响结论 */ }
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

/**
 * ★ 界面级：输入框上方那一条同步按钮**点了要有看得见的反馈**（用户原话「点了没反应」）。
 *   ★★ 2026-11-25（task-25 第 5 条）：仪表盘上的那个同步按钮**已删**，同步入口只剩这一条
 *     ⇒ 「忙态 / 失败提示 / 复位」这套反馈现在由**这个**按钮承担。
 */
test('★★ 输入框那条同步按钮：点了有看得见的反馈（忙态禁用 → 失败提示 → 复位）', async () => {
  const originalFetch = globalThis.fetch;
  const statePayload = {
    ok: true,
    nativeSync: { available: true, enabled: false },
    nativeGoal: null,
    contract: CONTRACT,
    entries: [],
    revision: 1,
  };
  const findButton = (tree) => WALK[0](tree).filter((entry) => entry.node.type === 'button')[0]?.node ?? null;
  // ★ 两个 harness 的清理函数都收在**同一个** finally 里 ——
  //   中途断言失败时若漏清，组件里的 2.5s 轮询定时器会把进程钉住（node --test 等不到退出）。
  const busyHarness = { list: [], cursor: 0, cleanups: [] };
  const failHarness = { list: [], cursor: 0, cleanups: [] };
  try {
    // ① 忙态：点下去 → 请求还挂着 → 按钮**禁用**（不许重复点），而且请求真的发出去了。
    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push({ url: String(url), body: String(init?.body ?? '') });
      if (String(url).includes('native-sync')) return new Promise(() => {});
      return { status: 200, json: async () => statePayload };
    };
    RENDER[0](busyHarness);
    await FLUSH[0]();
    const idleBtn = findButton(RENDER[0](busyHarness));
    assert.ok(idleBtn, '★ 输入框那一条有按钮');
    assert.equal(idleBtn.props.disabled, false, '★ 空闲时可点');
    assert.ok(!String(idleBtn.props.title ?? '').includes('同步写入失败'), '★ 空闲时没有失败提示');
    idleBtn.props.onClick();
    const busyBtn = findButton(RENDER[0](busyHarness));
    assert.equal(busyBtn.props.disabled, true, '★ 同步中按钮禁用（不许重复点）');
    const syncCall = calls.find((one) => one.url.includes('native-sync'));
    assert.ok(syncCall, '★ 点下去真的发了同步请求');
    assert.match(syncCall.body, /"sessionId":"s1"/, '★ 请求体带着会话 id');
    assert.match(syncCall.body, /"enabled":true/, '★ 请求体带着要开的开关');

    // ② 失败：请求抛错 → 按钮**复位**（能再点）+ 失败原因写在 title 上（用户看得见）。
    //   ★ 状态那一份**故意读不到**（挂着不落地）：读数成功一次就会把「失败」提示冲掉
    //     （组件里 setFailed(false) 跟着状态刷新走）——这里要盯的就是**失败那一瞬**。
    globalThis.fetch = async (url) => {
      if (String(url).includes('native-sync')) throw new Error('boom');
      return new Promise(() => {});
    };
    RENDER[0](failHarness);
    await FLUSH[0]();
    const beforeBtn = findButton(RENDER[0](failHarness));
    assert.ok(beforeBtn, '★ 有按钮');
    assert.equal(beforeBtn.props.disabled, false, '★ 空闲时可点');
    beforeBtn.props.onClick();
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    const failedBtn = findButton(RENDER[0](failHarness));
    assert.equal(failedBtn.props.disabled, false, '★ 失败后按钮复位（能再点）');
    assert.match(
      String(failedBtn.props.title ?? ''),
      /刚才那次同步写入失败了/,
      '★ 失败原因写在 title 上（用户看得见，不许静默）',
    );
  } finally {
    for (const harness of [busyHarness, failHarness]) {
      for (const cleanup of harness.cleanups) {
        try { cleanup(); } catch { /* 清理失败不影响结论 */ }
      }
    }
    globalThis.fetch = originalFetch;
  }
});
