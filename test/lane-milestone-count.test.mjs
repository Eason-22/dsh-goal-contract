/**
 * 「里程碑计数」这一条线（2026-11-26 用户报障）：
 *   「我看里面我数起来只有 6 个，但是下面的数字又有 7 个」
 *
 * ★ 这里钉住的是**一个真相源**：面板上渲染出来的勾，和面板底下写的那个数字，
 *   必须由**同一份数据、同一套判定**算出来（`formatAcceptanceProgressView`）。
 *   修之前是两套算法 + 两份 state（面板只在挂载时取一次数、输入框上方那条每 2.5 秒轮询）
 *   ⇒ 契约一改（加一条验收），上面的树说 6、下面的数字说 7。
 *
 * ★ 本文件**不写命名辅助函数**（图谱闸按「新增函数」授权）——一律内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createGoalPanel, formatAcceptanceProgressView } from '../src/client.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 场景：4 条验收 × 共 9 个里程碑，其中 5 个已完成。
//   A 条 3 个（做完 2）· B 条 2 个（做完 1）· C 条 2 个（做完 1）· D 条 2 个（做完 1）
// ★ 刻意**没有**一条验收是「里程碑全做完」⇒ 父项一个都不打勾，
//   渲染出来的勾数 === 5 === 点位计数（①②两条断言才对得上）。
const ACCEPTANCE = [
    {
        title: 'A 条验收',
        milestones: [
            { id: 'm1', title: 'A1', done: true },
            { id: 'm2', title: 'A2', done: true },
            { id: 'm3', title: 'A3', done: false },
        ],
    },
    {
        title: 'B 条验收',
        milestones: [
            { id: 'm1', title: 'B1', done: true },
            { id: 'm2', title: 'B2', done: false },
        ],
    },
    {
        title: 'C 条验收',
        milestones: [
            { id: 'm1', title: 'C1', done: true },
            { id: 'm2', title: 'C2', done: false },
        ],
    },
    {
        title: 'D 条验收',
        milestones: [
            { id: 'm1', title: 'D1', done: true },
            { id: 'm2', title: 'D2', done: false },
        ],
    },
];

// 假 React：只记录结构（跟 test/panel.test.mjs 同一套套路）。
const FAKE_REACT = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: (initial) => {
        FAKE_REACT.hooks.push(initial);
        return [FAKE_REACT.hooks.length === 1 ? FAKE_REACT.preset : initial, () => {}];
    },
    useEffect: () => {},
    hooks: [],
    preset: null,
};

test('★ ① 面板上渲染出来的勾数 === 5（数 DOM 里的勾，不是读数据）', () => {
    FAKE_REACT.hooks = [];
    FAKE_REACT.preset = {
        contract: { objective: '把面板做完', allow: [], deny: [], acceptance: ACCEPTANCE },
        revision: 3,
        entries: [],
        critic: {},
    };
    const tree = createGoalPanel(FAKE_REACT)({ sessionId: 's1' });
    const nodes = [];
    const queue = [tree];
    while (queue.length > 0) {
        const node = queue.shift();
        if (Array.isArray(node)) { for (const item of node) queue.push(item); continue; }
        if (!node || typeof node !== 'object') continue;
        nodes.push(node);
        for (const child of node.children ?? []) queue.push(child);
    }
    const ticked = nodes.filter((one) => one.type === 'input' && one.props?.checked === true).length;
    const all = nodes.filter((one) => one.type === 'input').length;
    assert.equal(all, 4 + 9, '★ 树上一共 4 个父勾 + 9 个里程碑勾');
    assert.equal(ticked, 5, '★ 渲染出来的勾必须是 5 个（不是读数据，是数 DOM）');
});

test('★ ② 同一个场景下，底下那个计数 === 5（两条路径必须给同一个数）', () => {
    FAKE_REACT.hooks = [];
    FAKE_REACT.preset = {
        contract: { objective: '把面板做完', allow: [], deny: [], acceptance: ACCEPTANCE },
        revision: 3,
        entries: [],
        critic: {},
    };
    const tree = createGoalPanel(FAKE_REACT)({ sessionId: 's1' });
    const nodes = [];
    const queue = [tree];
    while (queue.length > 0) {
        const node = queue.shift();
        if (Array.isArray(node)) { for (const item of node) queue.push(item); continue; }
        if (!node || typeof node !== 'object') continue;
        nodes.push(node);
        for (const child of node.children ?? []) queue.push(child);
    }
    const ticked = nodes.filter((one) => one.type === 'input' && one.props?.checked === true).length;
    const point = nodes.find((one) => one.props?.['data-role'] === 'acceptance-point-progress');
    const item = nodes.find((one) => one.props?.['data-role'] === 'acceptance-progress');
    assert.ok(point, '★ 树底下要点位读数（与输入框上方那条同源）');
    assert.ok(item, '★ 树底下要有「已完成 N/M」');
    assert.equal((point.children ?? []).join(''), '5/9 点', '★ 点位读数 = 5/9');
    assert.equal((item.children ?? []).join(''), '已完成 0/4', '★ 条目读数 = 0/4（这个场景没有一条全做完）');
    // ★ 核心：DOM 里的勾数 === 底下写的点位分子。
    assert.equal(ticked, 5, '★ DOM 勾数 === 5');
    assert.equal((point.children ?? []).join('').split('/')[0], String(ticked), '★★ 勾数与计数必须同一个数');
});

test('★ ③ 对照组：一条已结案的验收 —— 树上不画、数字也不算（两边都过滤掉）', () => {
    FAKE_REACT.hooks = [];
    FAKE_REACT.preset = {
        contract: { objective: '把面板做完', allow: [], deny: [], acceptance: ACCEPTANCE },
        revision: 3,
        // D 条已结案（它不再计入「进行中」，**树上也不画它**）。
        entries: [{
            kind: 'acceptance-closed',
            at: 1,
            closedAcceptanceTitles: ['D 条验收'],
            closedReason: '随旧目标结案',
        }],
        critic: {},
    };
    const tree = createGoalPanel(FAKE_REACT)({ sessionId: 's1' });
    const nodes = [];
    const queue = [tree];
    while (queue.length > 0) {
        const node = queue.shift();
        if (Array.isArray(node)) { for (const item of node) queue.push(item); continue; }
        if (!node || typeof node !== 'object') continue;
        nodes.push(node);
        for (const child of node.children ?? []) queue.push(child);
    }
    const ticked = nodes.filter((one) => one.type === 'input' && one.props?.checked === true).length;
    const point = nodes.find((one) => one.props?.['data-role'] === 'acceptance-point-progress');
    const item = nodes.find((one) => one.props?.['data-role'] === 'acceptance-progress');
    const titles = nodes
        .filter((one) => one.props?.['data-role'] === 'acceptance-item-text')
        .map((one) => (one.children ?? []).join(''));
    // ★ 新口径（2026-12-05 用户拍板「两边都统一成过滤后」）：
    //   已结案那条**树上不画**（连它那个已勾的里程碑 D1 也不画），**数字里也不算**。
    assert.deepEqual(titles, ['A 条验收', 'B 条验收', 'C 条验收'], '★★ 已结案那条不画在树上');
    assert.equal(ticked, 4, '★★ 树上的勾只剩生效中的那些（A1/A2/B1/C1）');
    assert.ok(point, '★ 点位读数在');
    assert.ok(item, '★ 条目读数在');
    // ★ 树上有几个勾，数字里就得有几个 —— 不许「只进列表不进数字」，也不许反过来。
    assert.equal((point.children ?? []).join('').split('/')[0], String(ticked), '★★★ 树上的勾与点位分子必须是同一个数');
    // ★ 数字也剔掉已结案那条：9 个点 → 7 个（剔掉 D 的 2 个），5 个完成 → 4 个（剔掉 D1）。
    assert.equal((point.children ?? []).join(''), '4/7 点', '★★★ 点位读数剔除已结案那条');
    // ★ 条目读数同样剔除：4 条 → 3 条。
    assert.equal((item.children ?? []).join(''), '已完成 0/3', '★★★ 条目读数剔除已结案那条');
});

// ★★ 已恢复（2026-11-26）：用户报障「目标契约面板整块空白」时，这条曾临时 skip
//   （当时把面板渲染回退到 HEAD，「删目标契约块」那个改动先牺牲）。
//   现在「目标契约」卡里的标题 / 只读说明 / 「修订号」/ 行标签四段都已删干净，
//   白屏守卫（lane-panel-render-real）5 pass ⇒ 这个改动已加回来，用例转正。
test('★ ④ 「目标契约」整块删掉了（渲染结果里没有那四个字，也没有「修订号」）', () => {
    FAKE_REACT.hooks = [];
    FAKE_REACT.preset = {
        contract: { objective: '把面板做完', allow: [], deny: [], acceptance: ACCEPTANCE },
        revision: 6,
        entries: [],
        critic: {},
    };
    const tree = createGoalPanel(FAKE_REACT)({ sessionId: 's1' });
    const nodes = [];
    const queue = [tree];
    while (queue.length > 0) {
        const node = queue.shift();
        if (Array.isArray(node)) { for (const item of node) queue.push(item); continue; }
        if (!node || typeof node !== 'object') continue;
        nodes.push(node);
        for (const child of node.children ?? []) queue.push(child);
    }
    const texts = [];
    const tq = [tree];
    while (tq.length > 0) {
        const node = tq.shift();
        if (typeof node === 'string') { texts.push(node); continue; }
        if (Array.isArray(node)) { for (const item of node) tq.push(item); continue; }
        if (!node || typeof node !== 'object') continue;
        for (const child of node.children ?? []) tq.push(child);
    }
    const all = texts.join('\n');
    assert.ok(!all.includes('目标契约'), '★ 渲染结果里不许再出现「目标契约」');
    assert.ok(!all.includes('修订号'), '★ 渲染结果里不许再出现「修订号」');
    assert.ok(!all.includes('这个会话的契约边界'), '★ 那句只读说明也不许再出现');
    // ★ 目标全文仍在（面板顶栏那一处没动）—— 删的是重复渲染，不是信息。
    assert.ok(all.includes('把面板做完'), '★ 目标全文还在（顶栏那一处）');
    // ★ 「目标里程碑详情」区块直接从列表开始。
    assert.ok(nodes.some((one) => one.props?.['data-role'] === 'acceptance-list'), '★ 里程碑列表还在');
});

test('★ ⑤ 零定位守卫：浮层之外，position: 仍然只有 1 处', () => {
    const source = fs.readFileSync(path.join(REPO, 'src', 'client.js'), 'utf8');
    // ★★ t43（用户拍板选①「真浮窗」）：**受控豁免** —— 只放行「面板浮层」那一段。
    //   把 PANEL-OVERLAY:BEGIN … END 之间抠掉之后，剩下的必须仍然只有 1 处
    //   （那一处是 sticky 页签栏，历史遗留、本次不动）。
    const begin = source.indexOf('/* PANEL-OVERLAY:BEGIN */');
    const end = source.indexOf('/* PANEL-OVERLAY:END */');
    assert.ok(begin >= 0 && end > begin, '★ 浮层那一段要有 BEGIN/END 标记');
    const outside = source.slice(0, begin) + source.slice(end);
    const hits = outside.split('position:').length - 1;
    assert.equal(hits, 1, '★ 浮层之外，客户端里只允许那一处 sticky 页签栏的定位');
});

test('★ ⑧ amend 之后完成状态不丢（快照的 done 被冲掉也不许丢勾）', () => {
    // 三个里程碑都标好了（账本里的 accept 事件 = 真相）。
    const acceptEvents = [
        { kind: 'accept', at: 1, accept: { index: 0, text: 'A 条验收', milestone: 'm1', checked: true } },
        { kind: 'accept', at: 2, accept: { index: 0, text: 'A 条验收', milestone: 'm2', checked: true } },
        { kind: 'accept', at: 3, accept: { index: 0, text: 'A 条验收', milestone: 'm3', checked: true } },
    ];
    // 之后又 amend 了一次：新快照里**没有** done（模型整份重抄了一遍）。
    const afterAmend = {
        title: 'A 条验收',
        milestones: [
            { id: 'm1', title: 'A1', done: false },
            { id: 'm2', title: 'A2', done: false },
            { id: 'm3', title: 'A3', done: false },
        ],
    };
    const view = formatAcceptanceProgressView(
        { objective: '把面板做完', acceptance: [afterAmend] },
        acceptEvents,
    );
    assert.equal(view.doneMilestones, 3, '★★ amend 之后完成状态不许丢（以账本事件为准）');
    assert.equal(view.totalMilestones, 3, '★ 里程碑总数还是 3');

    FAKE_REACT.hooks = [];
    FAKE_REACT.preset = {
        contract: { objective: '把面板做完', allow: [], deny: [], acceptance: [afterAmend] },
        revision: 7,
        entries: acceptEvents,
        critic: {},
    };
    const tree = createGoalPanel(FAKE_REACT)({ sessionId: 's1' });
    const nodes = [];
    const queue = [tree];
    while (queue.length > 0) {
        const node = queue.shift();
        if (Array.isArray(node)) { for (const item of node) queue.push(item); continue; }
        if (!node || typeof node !== 'object') continue;
        nodes.push(node);
        for (const child of node.children ?? []) queue.push(child);
    }
    const ticked = nodes.filter((one) => one.type === 'input' && one.props?.checked === true).length;
    const point = nodes.find((one) => one.props?.['data-role'] === 'acceptance-point-progress');
    assert.equal(ticked, 4, '★★ 面板上仍然有 4 个勾（父项 1 个 + 子里程碑 3 个 —— 父项的勾是**从子里程碑推出来的**，不是另一份状态）');
    assert.equal((point.children ?? []).join(''), '3/3 点', '★ 计数也还是 3');
});
