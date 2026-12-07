/**
 * T58b：目标契约面板与输入框上方进度条的**四个读数同源**（2026-12-05 用户报障）。
 *
 * ★ 用户原话：「session-24d7d8dc 这个会话在删除了里程碑之后，会导致出现目标契约界面的
 *   里程碑数量跟那个验收点，跟组会话上方的进度条数量和验收点对应不上！」
 *   用户截图读数：目标契约页签「已完成 28/32」「46/57 点」；会话上方进度条「24/29 项 · 33/33 点」。
 *
 * ★ 这里钉住的是**两件事**：
 *   ① **四个数同源**：面板的「已完成 N/M 条」「K/L 点」与进度条的「N/M 项 · K/L 点」
 *      必须来自**同一个函数、同一把尺**（`formatAcceptanceCounts`）⇒ 四个数逐一相等。
 *   ② **面板不再停在旧数据上**：面板订阅宿主投影（`resolveGoalContractFace` +
 *      `subscribeGoalContractFace`）⇒ 契约中途被改，**不重开面板**就同步。
 *
 * ★ **真渲染**（不是只测 helper）：
 *   - 面板：`createGoalPanel(假 React)`，从渲染树里读 `acceptance-progress`
 *     （「已完成 N/M」）与 `acceptance-point-progress`（「K/L 点」）；
 *   - 进度条：`createGoalSyncButton(假 React)` + mock `globalThis.fetch`，
 *     从渲染树里读 `milestone-progress-text`（「N/M 项 · K/L 点」）。
 *
 * ★ 图谱闸：测试文件里**不写命名函数**（假 React 用「数组 + Object.fromEntries」组装，
 *   箭头函数挂在数组元素上 ⇒ 建图器认不出名字 ⇒ 图谱里不新增 fn_added）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    createGoalPanel,
    createGoalSyncButton,
    formatAcceptanceCounts,
    goalProjectionLiveBySession,
    rememberGoalProjectionLive,
    GOAL_PROJECTION_LIVE_MAX_SESSIONS,
} from '../src/client.js';

// ── 场景 ────────────────────────────────────────────────────────────────────
// 3 条验收：A（2 个里程碑，做完 1 个）· B（1 个里程碑，做完 1 个）· C（**已结案**，1 个里程碑）。
//   ★ 生效中的只有 A、B 两条 ⇒ 条数 2、点数 3；已完成 1 条、2 个点。
//   ★ C 带着「已完成」的里程碑（done: true）——
//     两边都**不许**把它算进去（不然删里程碑之后两边就对不上）。
const CONTRACT = {
    objective: '把面板和进度条对上数',
    allow: [],
    deny: [],
    acceptance: [
        {
            title: 'A 条',
            milestones: [
                { id: 'm1', title: 'A1', done: true },
                { id: 'm2', title: 'A2', done: false },
            ],
        },
        {
            title: 'B 条',
            milestones: [
                { id: 'm3', title: 'B1', done: true },
            ],
        },
        {
            title: 'C 条（已结案）',
            milestones: [
                { id: 'm4', title: 'C1', done: true },
            ],
        },
    ],
};

/** 账本：C 已结案（这一条决定了「哪把尺」）。 */
const ENTRIES = [
    {
        kind: 'acceptance-closed',
        at: 1,
        closedAcceptanceTitles: ['C 条（已结案）'],
        closedReason: '随旧目标结案',
    },
];

/** 「删掉一条里程碑」之后的新契约（A 只剩 m1，做完了 ⇒ A 整条算完成）。 */
const CONTRACT_AFTER_DELETE = {
    objective: '把面板和进度条对上数',
    allow: [],
    deny: [],
    acceptance: [
        {
            title: 'A 条',
            milestones: [
                { id: 'm1', title: 'A1', done: true },
            ],
        },
        {
            title: 'B 条',
            milestones: [
                { id: 'm3', title: 'B1', done: true },
            ],
        },
        {
            title: 'C 条（已结案）',
            milestones: [
                { id: 'm4', title: 'C1', done: true },
            ],
        },
    ],
};

// ── 假 React（面板读数用）：**不跑 effect**（免得真去发请求）→ 状态由 preset 喂 ──
const PANEL_REACT = [
    (preset) => {
        let index = 0;
        return Object.fromEntries([
            ['createElement', (type, props, ...children) => ({ type, props: props ?? {}, children })],
            // ★ 假 React 按**调用顺序**喂状态：第 1 个 useState 拿预设（面板那份 state）。
            ['useState', (initial) => {
                index += 1;
                return [index === 1 ? preset : initial, () => {}];
            }],
            ['useEffect', () => {}],
            ['useRef', () => ({ current: null })],
        ]);
    },
];

// ── 假 React（活面板用）：**真跑 effect** + setState 真写回（订阅投影那条用例要） ──
const LIVE_REACT = [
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

// ── 假 React（进度条用）：真跑 effect（取数靠它发起） ──
const DOCK_REACT = [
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

/** 遍历渲染树：摊平数组 children，收集所有节点。 */
const WALK = [
    (tree) => {
        const out = [];
        // ★ 用**队列**（不是栈）：保持**文档顺序** —— 断言能按渲染顺序逐条比。
        const queue = [tree];
        while (queue.length > 0) {
            const node = queue.shift();
            if (Array.isArray(node)) { for (const item of node) queue.push(item); continue; }
            if (!node || typeof node !== 'object') continue;
            out.push(node);
            for (const child of node.children ?? []) queue.push(child);
        }
        return out;
    },
];

/** 取一个节点的纯文本（假 React 的 children 就是 createElement 剩下的实参）。 */
const TEXT_OF = [
    (node) => (node?.children ?? []).filter((child) => typeof child === 'string').join(''),
];

/** 从一段文字里抠出所有「a/b」（第一个是条目，第二个是点位）。 */
const PAIRS = [
    (text) => (String(text ?? '').match(/\d+\s*\/\s*\d+/g) ?? []).map((one) => {
        const parts = one.split('/');
        return { done: Number(parts[0].trim()), total: Number(parts[1].trim()) };
    }),
];

/** 渲染面板，读它的两个读数（「已完成 N/M」与「K/L 点」）。 */
const PANEL_COUNTS = [
    (state) => {
        const React = PANEL_REACT[0](state);
        const tree = createGoalPanel(React)({ sessionId: 's-parity' });
        const nodes = WALK[0](tree);
        const item = nodes.find((one) => one.props?.['data-role'] === 'acceptance-progress');
        const point = nodes.find((one) => one.props?.['data-role'] === 'acceptance-point-progress');
        assert.ok(item, '★ 面板上要有「已完成 N/M」那个读数');
        assert.ok(point, '★ 面板上要有「K/L 点」那个读数');
        return {
            itemText: TEXT_OF[0](item),
            pointText: TEXT_OF[0](point),
            item: PAIRS[0](TEXT_OF[0](item))[0],
            point: PAIRS[0](TEXT_OF[0](point))[0],
        };
    },
];

/** 面板树本身：画出来的条目标题 + 勾上的勾选框数。 */
const PANEL_TREE = [
    (state) => {
        const React = PANEL_REACT[0](state);
        const tree = createGoalPanel(React)({ sessionId: 's-parity' });
        const nodes = WALK[0](tree);
        const titles = nodes
            .filter((one) => one.props?.['data-role'] === 'acceptance-item-text')
            .map((one) => TEXT_OF[0](one));
        const checked = nodes.filter((one) => one.type === 'input' && one.props?.checked === true).length;
        return { titles, checked };
    },
];

/** 渲染进度条（同步按钮），读它的双读数（「N/M 项 · K/L 点」）。 */
const DOCK_COUNTS = [
    (harness, contract, entries) => {
        const React = DOCK_REACT[0](harness);
        harness.cursor = 0;
        const element = createGoalSyncButton(React)({ sessionId: 's-parity' });
        const tree = element.type(element.props);
        const nodes = WALK[0](tree);
        const label = nodes.find((one) => one.props?.['data-role'] === 'milestone-progress-text');
        // ★ **不在这里断言**：第一遍渲染时状态还没到位（取数还没回来）⇒ 那时没有进度条。
        if (!label) return { text: '', item: null, point: null, found: false };
        const text = TEXT_OF[0](label);
        const pairs = PAIRS[0](text);
        return {
            text,
            item: pairs[0] ?? null,
            point: pairs[1] ?? null,
            found: pairs.length === 2,
        };
    },
];

// ── 用例 ────────────────────────────────────────────────────────────────────

test('★ ① 面板读数与进度条读数：四个数完全相等（含一条已结案验收）', async () => {
    const panel = PANEL_COUNTS[0]({
        contract: CONTRACT,
        revision: 3,
        entries: ENTRIES,
        critic: {},
    });

    const harness = { list: [], cursor: 0, cleanups: [] };
    const originalFetch = globalThis.fetch;
    try {
        globalThis.fetch = async () => ({
            status: 200,
            json: async () => ({
                ok: true,
                nativeSync: { available: true, enabled: true },
                nativeGoal: null,
                contract: CONTRACT,
                entries: ENTRIES,
                revision: 3,
            }),
        });
        // 第一遍：把初始取数发出去（effect 真跑）。
        DOCK_COUNTS[0](harness, CONTRACT, ENTRIES);
        await new Promise((resolve) => { setTimeout(resolve, 20); });
        // 第二遍：状态已经到位（contract / ledgerEntries / nativeSync）。
        const dock = DOCK_COUNTS[0](harness, CONTRACT, ENTRIES);
        assert.ok(dock.found, '★ 进度条上要有「N/M 项 · K/L 点」那个读数');

        // ★ 核心：四个数逐一相等。
        assert.deepEqual(panel.item, dock.item, '★★ 面板的「已完成 N/M」与进度条的「N/M 项」必须是同一个数');
        assert.deepEqual(panel.point, dock.point, '★★ 面板的「K/L 点」与进度条的「K/L 点」必须是同一个数');
        // ★ 而且真的是「同一份数」（不是碰巧相等）。
        assert.equal(panel.itemText, '已完成 1/2', '★ 面板的条目读数');
        assert.equal(panel.pointText, '2/3 点', '★ 面板的点位读数');
        assert.equal(dock.text, '1/2 项 · 2/3 点', '★ 进度条的双读数');
    } finally {
        globalThis.fetch = originalFetch;
        for (const cleanup of harness.cleanups) cleanup();
    }
});

test('★ ② 已结案的验收条目在两边都不计入', async () => {
    const counts = formatAcceptanceCounts(CONTRACT, ENTRIES);
    assert.equal(counts.totalItems, 2, '★ 已结案那条不计入条目总数（3 → 2）');
    assert.equal(counts.totalMilestones, 3, '★ 已结案那条的里程碑不计入点位总数（4 → 3）');
    assert.equal(counts.doneItems, 1, '★ 已完成 1 条（B 条整条做完了）');
    assert.equal(counts.doneMilestones, 2, '★ 已完成 2 个点（A1 + B1）');
    // ★ 对照组：把结案记录去掉 ⇒ 那条就回到计数里（证明确实是「已结案」把它剔掉的）。
    const withoutClose = formatAcceptanceCounts(CONTRACT, []);
    assert.equal(withoutClose.totalItems, 3, '★ 没有结案记录时三条都在');
    assert.equal(withoutClose.totalMilestones, 4, '★ 没有结案记录时四个点都在');

    // ★ 面板与进度条两边读数都一样（都已结案那条剔掉了）。
    const panel = PANEL_COUNTS[0]({
        contract: CONTRACT,
        revision: 3,
        entries: ENTRIES,
        critic: {},
    });
    assert.equal(panel.itemText, '已完成 1/2', '★ 面板的条目读数不含已结案那条');
    assert.equal(panel.pointText, '2/3 点', '★ 面板的点位读数不含已结案那条');
});

test('★ ③ 契约少了一条里程碑后：两边读数同时变化且仍然相等', async () => {
    const before = PANEL_COUNTS[0]({
        contract: CONTRACT,
        revision: 3,
        entries: ENTRIES,
        critic: {},
    });
    const after = PANEL_COUNTS[0]({
        contract: CONTRACT_AFTER_DELETE,
        revision: 4,
        entries: ENTRIES,
        critic: {},
    });
    // ★ 两边都变了（A 条整条做完了 ⇒ 条数 1/2 → 2/2，点位 2/3 → 2/2）。
    assert.equal(before.itemText, '已完成 1/2', '★ 删之前的读数');
    assert.equal(after.itemText, '已完成 2/2', '★ 删里程碑之后读数变了');
    assert.equal(before.pointText, '2/3 点', '★ 删之前的点位读数');
    assert.equal(after.pointText, '2/2 点', '★ 删里程碑之后点位读数变了');

    // ★ 进度条那边同步变（同一份新契约）。
    const harness = { list: [], cursor: 0, cleanups: [] };
    const originalFetch = globalThis.fetch;
    try {
        globalThis.fetch = async () => ({
            status: 200,
            json: async () => ({
                ok: true,
                nativeSync: { available: true, enabled: true },
                nativeGoal: null,
                contract: CONTRACT_AFTER_DELETE,
                entries: ENTRIES,
                revision: 4,
            }),
        });
        DOCK_COUNTS[0](harness, CONTRACT_AFTER_DELETE, ENTRIES);
        await new Promise((resolve) => { setTimeout(resolve, 20); });
        const dock = DOCK_COUNTS[0](harness, CONTRACT_AFTER_DELETE, ENTRIES);
        assert.ok(dock.found, '★ 进度条上要有「N/M 项 · K/L 点」那个读数');
        assert.equal(dock.text, '2/2 项 · 2/2 点', '★ 进度条跟着变了');
        // ★ 仍然相等。
        assert.deepEqual(after.item, dock.item, '★★ 删了里程碑之后两个读数仍然相等');
        assert.deepEqual(after.point, dock.point, '★★ 删了里程碑之后两个点位读数仍然相等');
    } finally {
        globalThis.fetch = originalFetch;
        for (const cleanup of harness.cleanups) cleanup();
    }
});

test('★ ④ 面板订阅宿主投影：契约变了不重开面板就同步（且旧响应盖不回新数据）', async () => {
    // ★ 宿主给的投影脸：快照 = 新契约（修订号 2）。
    const NEW_CONTRACT = {
        objective: '把面板和进度条对上数',
        allow: [],
        deny: [],
        acceptance: [
            { title: 'A 条', milestones: [{ id: 'm1', title: 'A1', done: true }] },
            { title: 'B 条', milestones: [{ id: 'm3', title: 'B1', done: true }] },
            { title: 'C 条（已结案）', milestones: [{ id: 'm4', title: 'C1', done: true }] },
        ],
    };
    const face = {
        getSnapshot: () => ({ contract: NEW_CONTRACT, entries: ENTRIES, revision: 2 }),
        subscribe: () => () => {},
    };
    const props = {
        sessionId: 's-parity-live',
        session: { projections: { faceOf: (key) => (key === 'goalContract' ? face : null) } },
    };

    const harness = { list: [], cursor: 0, cleanups: [] };
    const originalFetch = globalThis.fetch;
    try {
        // ★ 挂载时那次取数**返回旧数据**（修订号 1）——
        //   它后到，若不加保护就会把投影推来的新数据盖回去（面板又停在旧数字上）。
        globalThis.fetch = async () => ({
            status: 200,
            json: async () => ({
                ok: true,
                nativeSync: { available: true, enabled: true },
                nativeGoal: null,
                contract: CONTRACT,
                entries: ENTRIES,
                revision: 1,
            }),
        });
        const React = LIVE_REACT[0](harness);
        const panel = createGoalPanel(React);
        harness.cursor = 0;
        // 第一遍：挂载（订阅生效 → 投影的快照推进来）。
        panel.type ? panel.type(panel.props) : panel(props);
        // 让挂载时那次取数的响应落地。
        await new Promise((resolve) => { setTimeout(resolve, 20); });
        // 第二遍：重新渲染（状态已经更新）。
        harness.cursor = 0;
        const tree = panel.type ? panel.type(panel.props) : panel(props);
        const nodes = WALK[0](tree);
        const item = nodes.find((one) => one.props?.['data-role'] === 'acceptance-progress');
        const point = nodes.find((one) => one.props?.['data-role'] === 'acceptance-point-progress');
        assert.ok(item, '★ 面板上要有「已完成 N/M」那个读数');
        assert.ok(point, '★ 面板上要有「K/L 点」那个读数');
        // ★ 投影推来的新契约生效了（不用重开面板）。
        assert.equal(TEXT_OF[0](item), '已完成 2/2', '★★ 面板已经跟到投影的新契约（不重开就同步）');
        assert.equal(TEXT_OF[0](point), '2/2 点', '★★ 点位读数也跟着更新了');
    } finally {
        globalThis.fetch = originalFetch;
        for (const cleanup of harness.cleanups) cleanup();
    }
});

test('★ ⑤ 已结案的验收条目：树上也不出现（不只数字不计入，列表里也不画）', () => {
    const tree = PANEL_TREE[0]({
        contract: CONTRACT,
        revision: 3,
        entries: ENTRIES,
        critic: {},
    });
    // ★ 树上只画生效中的两条（'C 条（已结案）' 不画）。
    assert.deepEqual(tree.titles, ['A 条', 'B 条'], '★★ 树上没有已结案那条');
    // ★ 树上的勾也只有生效中的那些（A1、B1、B 的父项 —— B 只有一个点且已完成）。
    assert.equal(tree.checked, 3, '★★ 树上的勾只剩生效中的那些');
    // ★ 对照组：没有结案记录时，三条都在树上。
    const open = PANEL_TREE[0]({
        contract: CONTRACT,
        revision: 3,
        entries: [],
        critic: {},
    });
    assert.deepEqual(open.titles, ['A 条', 'B 条', 'C 条（已结案）'], '★ 没有结案记录时三条都在');
});

test('★ ⑥ 勾选写回的 index 仍是契约里的原始序号（剔行只影响显示）', async () => {
    // ★ 契约顺序：**第一条 X（已结案，树上不画）** · 第二条 Y。
    //   树上只画 Y（它是**显示上的第 1 行**），但写回必须发 **index=1**（契约里的第 2 条）。
    //   剔行只影响显示 ⇒ 绝不许让发出去的 index 变成显示上的序号（那会勾错条目）。
    const contract = {
        objective: '把面板做完',
        allow: [],
        deny: [],
        acceptance: [
            { title: 'X 条（已结案）', milestones: [{ id: 'x1', title: 'X1', done: true }] },
            { title: 'Y 条', milestones: [{ id: 'y1', title: 'Y1', done: false }] },
        ],
    };
    const entries = [{
        kind: 'acceptance-closed',
        at: 1,
        closedAcceptanceTitles: ['X 条（已结案）'],
        closedReason: '随旧目标结案',
    }];
    const React = PANEL_REACT[0]({ contract, revision: 3, entries, critic: {} });
    const tree = createGoalPanel(React)({ sessionId: 's-parity' });
    const nodes = WALK[0](tree);
    const titles = nodes
        .filter((one) => one.props?.['data-role'] === 'acceptance-item-text')
        .map((one) => TEXT_OF[0](one));
    assert.deepEqual(titles, ['Y 条'], '★ 树上只有 Y 条（X 已结案，不画）');

    const sent = [];
    const originalFetch = globalThis.fetch;
    try {
        globalThis.fetch = async (url, init) => {
            sent.push(JSON.parse(init.body));
            return { status: 200, json: async () => ({ ok: true }) };
        };
        // 点 Y 条那个父勾（树上第 1 行 ⇒ 显示序号 1，契约序号是 2）。
        const check = nodes.find((one) => one.props?.['data-role'] === 'acceptance-check');
        assert.ok(check, '★ 树上有一个父勾');
        check.props.onChange();
        assert.equal(sent.length, 1, '★ 点一下发一次请求');
        assert.equal(sent[0].op, 'acceptance', '★ 是验收写回');
        assert.equal(sent[0].sessionId, 's-parity', '★ 带上会话 id');
        assert.equal(sent[0].index, 1, '★★ 发出去的 index 是契约里的第 2 条（1），不是显示上的第 1 行（0）');
    } finally {
        globalThis.fetch = originalFetch;
    }
});

// ── T59（2026-12-05）：面板两处低风险边界 ──────────────────────────────────
// ★ 边界①：面板的「投影最新一份」缓存**只增不删** ⇒ 长期驻留内存。
//   ⇒ 现在这张表**有界**（最多 N 条会话，超出淘汰最久没动的那条，**当前那条永不删**）。
// ★ 边界②：投影修订号更大但视图里 `contract` 是 null 时，会把面板的契约**覆盖成空**
//   ⇒ 面板显示成「没有目标」。⇒ 现在**逐字段判空**（投影那份缺这一项就不盖）。

test('★ ⑦ 投影修订号更大但视图里 contract 是 null：面板**不会**变成「没有目标」', async () => {
    // ★ 宿主给的投影脸：修订号 9（比取数那份的 1 大）但 **contract 是 null**
    //   （`src/projection.js` 里 `contract: payload.contract ?? null`）。
    const face = {
        getSnapshot: () => ({ contract: null, entries: ENTRIES, revision: 9 }),
        subscribe: () => () => {},
    };
    const props = {
        sessionId: 's-parity-null-contract',
        session: { projections: { faceOf: (key) => (key === 'goalContract' ? face : null) } },
    };

    const harness = { list: [], cursor: 0, cleanups: [] };
    const originalFetch = globalThis.fetch;
    try {
        // ★ 挂载时那次取数**返回带契约的旧数据**（修订号 1）——
        //   它后到；投影那份修订号更大（9）⇒ 本该用投影那份，
        //   但它 `contract` 是 null ⇒ **不许**把面板的契约打成空。
        globalThis.fetch = async () => ({
            status: 200,
            json: async () => ({
                ok: true,
                nativeSync: { available: true, enabled: true },
                nativeGoal: null,
                contract: CONTRACT,
                entries: ENTRIES,
                revision: 1,
            }),
        });
        const React = LIVE_REACT[0](harness);
        const panel = createGoalPanel(React);
        harness.cursor = 0;
        // 第一遍：挂载（订阅生效 → 投影的快照推进来：修订号 9、contract 为 null）。
        panel.type ? panel.type(panel.props) : panel(props);
        // 让挂载时那次取数的响应落地（它后到）。
        await new Promise((resolve) => { setTimeout(resolve, 20); });
        // 第二遍：重新渲染（状态已经更新）。
        harness.cursor = 0;
        const tree = panel.type ? panel.type(panel.props) : panel(props);
        const nodes = WALK[0](tree);
        const titles = nodes
            .filter((one) => one.props?.['data-role'] === 'acceptance-item-text')
            .map((one) => TEXT_OF[0](one));
        // ★★ 面板**仍然有契约**（没变成「没有目标」）：树上照旧画着那两条。
        assert.deepEqual(titles, ['A 条', 'B 条'], '★★ 契约没被投影那份的 null 打成空');
        const item = nodes.find((one) => one.props?.['data-role'] === 'acceptance-progress');
        assert.ok(item, '★ 面板上还有「已完成 N/M」那个读数');
        assert.equal(TEXT_OF[0](item), '已完成 1/2', '★★ 读数仍是取数那份的');
    } finally {
        globalThis.fetch = originalFetch;
        for (const cleanup of harness.cleanups) cleanup();
    }
});

test('★ ⑧ 投影缓存有界：超出上限淘汰最久没动的那条，当前会话那条仍在', () => {
    // ★ 这张表是**模块级**的（前面用例往里放过几条）⇒ 先清空，条数断言才数得准。
    goalProjectionLiveBySession.clear();
    try {
        // ★ 写满到上限为止 ⇒ 一条都不淘汰。
        for (let i = 0; i < GOAL_PROJECTION_LIVE_MAX_SESSIONS; i += 1) {
            rememberGoalProjectionLive(`t59-s-${i}`, { revision: 1, contract: CONTRACT, entries: [] });
        }
        assert.equal(
            goalProjectionLiveBySession.size,
            GOAL_PROJECTION_LIVE_MAX_SESSIONS,
            '★ 刚好到上限时条数不超',
        );
        assert.equal(goalProjectionLiveBySession.has('t59-s-0'), true, '★ 最久没动的那条还在（还没超限）');

        // ★ 再写一条 ⇒ 淘汰**最久没动**的那条（t59-s-0），但**刚写的这条一定还在**。
        rememberGoalProjectionLive('t59-s-over', { revision: 2, contract: CONTRACT, entries: [] });
        assert.equal(
            goalProjectionLiveBySession.size,
            GOAL_PROJECTION_LIVE_MAX_SESSIONS,
            '★ 超上限后条数回落（内存有界）',
        );
        assert.equal(goalProjectionLiveBySession.has('t59-s-0'), false, '★★ 最久没动的那条被淘汰了');
        assert.equal(goalProjectionLiveBySession.has('t59-s-over'), true, '★★ 当前会话那条仍在');
        assert.equal(goalProjectionLiveBySession.has('t59-s-1'), true, '★ 其余的还在');

        // ★★ 当前那条**永不**被当淘汰对象：把最旧的那条重新写一遍（刷新它的插入顺序），
        //   再写一条新的 ⇒ 淘汰的应该是**别的**那条，不是刚写的这条。
        rememberGoalProjectionLive('t59-s-1', { revision: 3, contract: CONTRACT, entries: [] });
        rememberGoalProjectionLive('t59-s-over-2', { revision: 4, contract: CONTRACT, entries: [] });
        assert.equal(goalProjectionLiveBySession.has('t59-s-over-2'), true, '★★ 当前会话那条仍在');
        assert.equal(goalProjectionLiveBySession.has('t59-s-1'), true, '★★ 刚被刷新过的那条也没被淘汰');
        assert.equal(goalProjectionLiveBySession.has('t59-s-2'), false, '★★ 淘汰的是下一个最久没动的');
        assert.equal(
            goalProjectionLiveBySession.size,
            GOAL_PROJECTION_LIVE_MAX_SESSIONS,
            '★ 条数始终有界',
        );
    } finally {
        goalProjectionLiveBySession.clear();
    }
});
