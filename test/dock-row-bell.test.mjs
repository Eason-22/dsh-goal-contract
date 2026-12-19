/**
 * 「一行三段（同步按钮 ｜ 进度条 ｜ 铃铛）＋ 右侧抽屉」这版新界面的验收测试。
 *
 * ★ 这一份只钉**界面契约**，不碰实现（task-139）：
 *   ① 一行三段在**同一个容器**里，铃铛是**最后一个**（最右）；
 *   ② ★★★ 组件身份稳定 —— 连续渲染两次，三个子组件的 `type` 必须是**同一个函数对象**。
 *      这条是防 2026-12-06 那次真机事故的闸：
 *      `createGoalDockRowEntry` 以前在渲染函数里每次都调工厂 ⇒ 每渲染一次就造出
 *      **新的组件函数** ⇒ React 认为子组件的「类型」变了 ⇒ 每次渲染都卸载再重挂载
 *      ⇒ 挂载 effect 反复跑（订阅投影 + POST 取数）⇒ 渲染进程被拖垮（宿主几乎动不了）。
 *      现在改成「首次渲染建一次并缓存」⇒ 组件身份稳定 ⇒ 不会重挂载。
 *      ★ 变异自检：把 `createGoalDockRowEntry` 改回「每次渲染都调工厂」⇒ 本条必须变红。
 *   ③ 铃铛三态：有待答 ⇒ `data-state="pending"`（黄色态样式）+ 角标显示数字；
 *      0 条 ⇒ `data-state="empty"`、**铃铛仍在**、**不显示数字**；
 *   ④ 铃铛可点区域 ≥ 44×44（可触达尺寸）；
 *   ⑤ 抽屉高度上限走宿主变量 `var(--dsh-conversation-viewport-height)`（不许写死 '320px'）；
 *   ⑥ 点「提交」只发**当前选中的那一条**（`callId` 是选中的那条，`answers` 条数 = 那条的小题数），
 *      抽屉里其它待答提问**不受影响**；
 *   ⑦ 「提交」按钮**左边**有那句 `PENDING_SUBMIT_HINT` 说明文字（DOM 顺序在按钮之前）。
 *   ⑪ ★★★ task-147 ①：抽屉**宽度跟随主会话文字宽度**（`--dsh-chat-content-width`）——
 *      不许写死 420px、左右留边（上限 100% = 那一行 ⇒ 不铺满会话区）。
 *   ⑫ ★★★ task-147 ②：抽屉**高度上限不是整个视口高** —— 在抽屉自己身上把
 *      `--dsh-conversation-viewport-height` 重定义成「视口高 − 输入框那一块」
 *      （= 从那一行往上还剩的可见空间）⇒ 顶部标题与右上角 × 始终看得见。
 *
 * ★ 假 React 的用法照抄 test/panel-pending.test.mjs：钩子按顺序喂状态、
 *   setter 的调用记下来好断言；读 src/client.js 的导出也照它那份
 *   （`import { ... } from '../src/client.js'`，需要隔离模块级状态时用
 *   `import('../src/client.js?fresh=…')` 取一份独立实例）。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
    GOAL_ASK_ANSWER_OP,
    PENDING_BELL_HIT_SIZE,
    PENDING_LIST_MAX_HEIGHT,
    PENDING_SUBMIT_HINT,
    STATE_ROUTE_PATH,
    createGoalDockRowEntry,
    createGoalProgressEntry,
    createPendingQuestionsEntry,
} from '../src/client.js';

// ── 样本数据 ────────────────────────────────────────────────────────────────

/** 一条待答提问（形状 = 投影摘要里的 pending 数组元素）。 */
const ENTRY_ONE = {
    callId: 'call-1',
    status: 'pending',
    title: '关于提问顺序',
    questions: [
        {
            id: 'q1',
            question: '这条清单要不要按「先做能自动化的」排序？',
            options: [{ label: '按能自动化的排' }, { label: '按你问的顺序排' }],
            multi_select: false,
        },
        {
            id: 'q2',
            question: '提交之后要不要顺手把旧的待答清单清掉？',
            options: [{ label: '清掉' }, { label: '留着' }],
            multi_select: true,
        },
    ],
};

/** 一个待答提问的视图（顶层多 pendingCount / pending 两个键）。 */
const PENDING_VIEW = {
    sessionId: 's1',
    pendingCount: 1,
    pending: [ENTRY_ONE],
};

/** 抽屉里**第一条**待答提问（两道小题）。 */
const ENTRY_A = {
    callId: 'call-a',
    status: 'pending',
    title: '第一条提问',
    questions: [
        { id: 'a1', question: '第一条里的第一题？', options: [{ label: '甲' }], multi_select: false },
        { id: 'a2', question: '第一条里的第二题？', options: [{ label: '乙' }], multi_select: false },
    ],
};

/** 抽屉里**第二条**待答提问（三道小题 —— 故意跟第一条题数不同，好认出发的是哪一条）。 */
const ENTRY_B = {
    callId: 'call-b',
    status: 'pending',
    title: '第二条提问',
    questions: [
        { id: 'b1', question: '第二条里的第一题？', options: [{ label: '丁' }], multi_select: false },
        { id: 'b2', question: '第二条里的第二题？', options: [{ label: '戊' }], multi_select: false },
        { id: 'b3', question: '第二条里的第三题？', options: [{ label: '庚' }], multi_select: false },
    ],
};

// ── 假 React（照抄 test/panel-pending.test.mjs 的写法） ────────────────────────

/**
 * 造一个假 React：状态按钩子顺序喂进去，setter 的调用记在 setters 里。
 *
 * @param {any[]} [states] 钩子顺序的状态（view / open / drafts / errors / sent / busy）。
 */
function fakeReact(states = []) {
    const setters = [];
    const effects = [];
    let index = 0;
    return {
        setters,
        effects,
        react: {
            createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
            useState: (initial) => {
                const i = index++;
                const value = i < states.length && states[i] !== undefined ? states[i] : initial;
                const setter = (next) => {
                    setters.push({ index: i, value: typeof next === 'function' ? next(value) : next });
                };
                return [value, setter];
            },
            useEffect: (fn) => { effects.push(fn); },
            useRef: (initial) => ({ current: initial }),
        },
    };
}

/** 把渲染树摊平：节点（含 props）与文字叶子。`nodes` 是**文档顺序**（前序）。 */
function flatten(tree) {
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
        // ★ 倒着压栈 ⇒ 弹出来就是**文档顺序**。
        const children = node.children ?? [];
        for (let i = children.length - 1; i >= 0; i -= 1) stack.push(children[i]);
    }
    return { nodes, texts };
}

/**
 * 渲染「待答问题（铃铛）」组件。
 *
 * @param {any[]} states 钩子顺序的状态（view / open / drafts / errors / sent / busy）。
 * @param {any} props 组件 props。
 * @param {Function} [createEntry] 建组件的函数（默认本文件顶部 import 的那个）。
 */
function renderBell(states, props = { sessionId: 's1' }, createEntry = createPendingQuestionsEntry) {
    const { react, setters } = fakeReact(states);
    const element = createEntry(react)(props);
    const tree = element.type(element.props);
    return { tree, setters, ...flatten(tree) };
}

/** 渲染「一行三段」容器（只渲染容器本身；子组件在假 React 里只是元素，不展开）。 */
function renderDockRow(props = { sessionId: 's1' }, createRow = createGoalDockRowEntry) {
    const { react } = fakeReact([]);
    const Row = createRow(react);
    const tree = Row(props);
    return { tree, ...flatten(tree) };
}

/** 取一份**独立**的模块实例（`pendingSelection` 是模块级的，用独立实例免得互相污染）。 */
async function freshModule(tag) {
    return import(`../src/client.js?fresh=dock-bell-${tag}`);
}

// ── 样式表小工具（task-143：把样式表里的规则**读出来**再断言，不靠字符串瞎比） ──

/**
 * 取样式表里某条选择器的声明块（`selector{...}` 里 `{` 与 `}` 之间那截）。
 *
 * @param {string} css 整张样式表。
 * @param {string} selector 选择器（逐字）。
 * @returns {string|null} 声明块；找不到 ⇒ null。
 */
function cssRule(css, selector) {
    const text = String(css ?? '');
    const start = text.indexOf(`${selector}{`);
    if (start < 0) return null;
    const from = start + selector.length + 1;
    const end = text.indexOf('}', from);
    if (end < 0) return null;
    return text.slice(from, end);
}

/**
 * 从声明块里取某个属性的值。
 *
 * @param {string|null} block 声明块。
 * @param {string} prop 属性名。
 * @returns {string|null} 值（去空白）；没有这条属性 ⇒ null。
 */
function cssValue(block, prop) {
    const text = String(block ?? '');
    const match = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`).exec(text);
    return match ? match[1].trim() : null;
}

// ── ① 一行三段结构 ──────────────────────────────────────────────────────────

test('★ ① 一行三段：同步按钮 / 进度条 / 铃铛在同一个容器里，铃铛是最后一个（最右）', () => {
    const { tree } = renderDockRow();
    assert.ok(tree, '★ 那一行渲染出来了');
    assert.equal(tree.props['data-role'], 'goal-dock-row', '★ 容器就是那一行');
    assert.ok(
        String(tree.props.className).includes('gb-dock-row-v2'),
        '★ 容器带「一行三段」那个样式类（gb-dock-row-v2）',
    );

    const segments = Array.isArray(tree.children) ? tree.children : [];
    assert.equal(segments.length, 3, '★ 三个子块在**同一个容器**里');
    assert.deepEqual(
        segments.map((seg) => seg?.props?.['data-role']),
        ['goal-dock-row-sync', 'goal-dock-row-progress', 'goal-dock-row-bell'],
        '★ 顺序：同步按钮 ｜ 进度条 ｜ 铃铛',
    );
    // ★ 铃铛是**最后一个**（最右）。
    assert.equal(segments[2].props['data-role'], 'goal-dock-row-bell', '★ 铃铛在最右');

    // ★ 每一段里放的是**组件**（不是文本、不是三个各自挂槽位的条目）。
    for (const [index, seg] of segments.entries()) {
        assert.ok(seg && seg.props, `★ 第 ${index + 1} 段是元素`);
        assert.equal(seg.children.length, 1, `★ 第 ${index + 1} 段里一个组件`);
        assert.equal(typeof seg.children[0].type, 'function', `★ 第 ${index + 1} 段里是组件`);
    }
    const types = segments.map((seg) => seg.children[0].type);
    assert.notEqual(types[0], types[1], '★ 同步按钮与进度条不是同一个组件');
    assert.notEqual(types[1], types[2], '★ 进度条与铃铛不是同一个组件');
    assert.match(String(types[0].name), /SyncButton/, '★ 第一段是同步按钮');
    assert.match(String(types[1].name), /DockEntry|Progress/, '★ 第二段是进度条');
    assert.match(String(types[2].name), /PendingQuestions/, '★ 第三段是铃铛（待答问题）');
});

// ── ② 组件身份稳定（防「拖垮宿主」那道闸） ────────────────────────────────────

test('★ ② 组件身份稳定：连续渲染两次，三个子组件的 type 必须是同一个函数对象（防拖垮宿主）', async () => {
    const mod = await freshModule('identity');
    const { react } = fakeReact([]);
    const Row = mod.createGoalDockRowEntry(react);
    const props = { sessionId: 's1' };

    const first = Row(props);
    const second = Row(props);
    // ★ props 变了也必须是**同一批**组件（否则宿主照样会重挂载）。
    const third = Row({ sessionId: 's-other' });

    const typesOf = (tree) => (Array.isArray(tree.children) ? tree.children : [])
        .map((seg) => seg?.children?.[0]?.type);
    const t1 = typesOf(first);
    const t2 = typesOf(second);
    const t3 = typesOf(third);
    assert.equal(t1.length, 3, '★ 三个子组件');
    assert.equal(t2.length, 3, '★ 三个子组件');
    assert.equal(t3.length, 3, '★ 三个子组件');

    for (let i = 0; i < 3; i += 1) {
        assert.equal(typeof t1[i], 'function', `★ 第 ${i + 1} 个子组件是组件函数`);
        assert.equal(t1[i], t2[i], `★ 第 ${i + 1} 个子组件：两次渲染是**同一个函数对象**`);
        assert.equal(t1[i], t3[i], `★ 第 ${i + 1} 个子组件：props 变了也还是**同一个函数对象**`);
    }
    // ★ 三个子组件彼此**不同**（免得「稳定」稳定成同一个）。
    assert.notEqual(t1[0], t1[1], '★ 三个子组件彼此不同');
    assert.notEqual(t1[1], t1[2], '★ 三个子组件彼此不同');
});

// ── ③ 铃铛三态 ──────────────────────────────────────────────────────────────

test('★ ③ 铃铛三态：有待答 ⇒ data-state="pending"（黄色）+ 角标数字；0 条 ⇒ data-state="empty"、铃铛仍在、不显示数字', async () => {
    const mod = await freshModule('bell-states');

    // ── 有待答问题 ──
    const one = renderBell(
        [{ sessionId: 's1', view: PENDING_VIEW }, false, {}, {}, {}, ''],
        { sessionId: 's1' },
        mod.createPendingQuestionsEntry,
    );
    const bell = one.nodes.find((node) => node.props?.['data-role'] === 'pending-bell');
    assert.ok(bell, '★ 有铃铛');
    assert.equal(bell.props['data-state'], 'pending', '★ 有待答问题 ⇒ pending 态');
    assert.equal(bell.props['data-count'], '1', '★ 角标数字对得上');
    const pill = one.nodes.find((node) => node.props?.['data-role'] === 'pending-bell-pill');
    assert.ok(pill, '★ 有那个小药丸');
    assert.equal(pill.props['data-state'], 'pending', '★ 药丸也是 pending 态');
    assert.equal(
        pill.props.style.color,
        'var(--dsw-alias-state-warn-primary)',
        '★ 黄色态样式（宿主语义色，不许硬编码颜色）',
    );
    const badges = one.nodes.filter((node) => node.props?.['data-role'] === 'pending-bell-badge');
    assert.equal(badges.length, 1, '★ 一个角标');
    assert.equal(String(badges[0].children[0]), '1', '★ 角标显示数字');

    // ── 0 条 ──
    const none = renderBell(
        [{ sessionId: 's1', view: { sessionId: 's1', revision: 3 } }, false, {}, {}, {}, ''],
        { sessionId: 's1' },
        mod.createPendingQuestionsEntry,
    );
    const emptyBell = none.nodes.find((node) => node.props?.['data-role'] === 'pending-bell');
    assert.ok(emptyBell, '★ 0 条时铃铛**仍在**（不消失）');
    assert.equal(emptyBell.props['data-state'], 'empty', '★ 0 条 ⇒ empty 态');
    assert.equal(emptyBell.props['data-count'], '0', '★ 0 条');
    assert.equal(
        none.nodes.filter((node) => node.props?.['data-role'] === 'pending-bell-badge').length,
        0,
        '★ 0 条**不显示数字**',
    );
    const emptyPill = none.nodes.find((node) => node.props?.['data-role'] === 'pending-bell-pill');
    assert.ok(emptyPill, '★ 药丸仍在');
    assert.equal(emptyPill.props['data-state'], 'empty', '★ 药丸也是 empty 态');
    assert.equal(
        emptyPill.props.style.color,
        'var(--dsw-alias-label-tertiary)',
        '★ 灰色态样式',
    );
});

// ── ④ 铃铛可点区域 ≥ 44×44 ─────────────────────────────────────────────────

test('★ ④ 铃铛可点区域 ≥ 44×44（可触达尺寸）', async () => {
    const mod = await freshModule('bell-hit-size');
    assert.ok(mod.PENDING_BELL_HIT_SIZE >= 44, '★ 常量不小于 44');
    const { nodes } = renderBell(
        [{ sessionId: 's1', view: PENDING_VIEW }, false, {}, {}, {}, ''],
        { sessionId: 's1' },
        mod.createPendingQuestionsEntry,
    );
    const bell = nodes.find((node) => node.props?.['data-role'] === 'pending-bell');
    assert.ok(bell, '★ 有铃铛');
    assert.equal(
        bell.props.style.minWidth,
        `${mod.PENDING_BELL_HIT_SIZE}px`,
        '★ 热区宽度跟着常量走',
    );
    assert.equal(
        bell.props.style.minHeight,
        `${mod.PENDING_BELL_HIT_SIZE}px`,
        '★ 热区高度跟着常量走',
    );
    assert.ok(
        parseInt(String(bell.props.style.minWidth), 10) >= 44,
        '★ 宽 ≥ 44px',
    );
    assert.ok(
        parseInt(String(bell.props.style.minHeight), 10) >= 44,
        '★ 高 ≥ 44px',
    );
});

// ── ⑤ 抽屉高度上限 ─────────────────────────────────────────────────────────

test('★ ⑤ 抽屉高度上限走宿主变量 var(--dsh-conversation-viewport-height)（不许写死 320px）', async () => {
    const mod = await freshModule('drawer-height');
    assert.equal(
        mod.PENDING_LIST_MAX_HEIGHT,
        'var(--dsh-conversation-viewport-height)',
        '★ 高度上限用宿主的会话视口高度变量',
    );
    assert.notEqual(mod.PENDING_LIST_MAX_HEIGHT, '320px', '★ 不许写死 320px');
    const { nodes } = renderBell(
        [{ sessionId: 's1', view: PENDING_VIEW }, true, {}, {}, {}, ''],
        { sessionId: 's1' },
        mod.createPendingQuestionsEntry,
    );
    const drawer = nodes.find((node) => node.props?.['data-role'] === 'pending-drawer');
    assert.ok(drawer, '★ 点开了 ⇒ 抽屉渲染出来了');
    assert.equal(
        drawer.props.style.maxHeight,
        mod.PENDING_LIST_MAX_HEIGHT,
        '★ 抽屉那儿的 maxHeight 也是那个变量',
    );
});

// ── ⑥ 提交只发当前那一条 ───────────────────────────────────────────────────

test('★ ⑥ 提交只发当前选中的那一条：callId 是选中的那条、answers 条数 = 那条的小题数，其它待答提问不受影响', async () => {
    const mod = await freshModule('submit-current');
    const calls = [];
    const original = globalThis.fetch;
    globalThis.fetch = (url, init) => {
        calls.push({ url, init });
        return Promise.resolve({ status: 200, json: () => Promise.resolve({ ok: true }) });
    };
    try {
        const view = { pendingCount: 2, pending: [ENTRY_A, ENTRY_B] };
        const drafts = {
            'call-b': {
                b1: { selected: ['丁'], custom: '' },
                b2: { selected: ['戊'] },
                b3: { selected: ['庚'], custom: '补充一句' },
            },
        };

        // ── 第一拍：还没选 ⇒ 默认第一条 ──
        const first = renderBell(
            [{ sessionId: 's1', view }, true, drafts, {}, {}, ''],
            { sessionId: 's1' },
            mod.createPendingQuestionsEntry,
        );
        const firstButton = first.nodes.find((node) => node.props?.['data-role'] === 'pending-submit');
        assert.ok(firstButton, '★ 有提交按钮');
        assert.equal(firstButton.props['data-call-id'], 'call-a', '★ 默认针对第一条');

        // ── 在左目录里点第二条 ⇒ 选中它 ──
        const item = first.nodes.find((node) => node.props?.['data-role'] === 'pending-drawer-item'
            && node.props?.['data-call-id'] === 'call-b');
        assert.ok(item, '★ 目录里有第二条');
        item.props.onClick();

        // ── 第二拍：选中的是第二条 ──
        const second = renderBell(
            [{ sessionId: 's1', view }, true, drafts, {}, {}, ''],
            { sessionId: 's1' },
            mod.createPendingQuestionsEntry,
        );
        const button = second.nodes.find((node) => node.props?.['data-role'] === 'pending-submit');
        assert.ok(button, '★ 有提交按钮');
        assert.equal(button.props['data-call-id'], 'call-b', '★ 提交按钮针对**当前选中的那一条**');

        button.props.onClick();
        await new Promise((resolve) => setTimeout(resolve, 0));

        assert.equal(calls.length, 1, '★ 只发了一次请求');
        assert.equal(calls[0].url, mod.STATE_ROUTE_PATH, '★ 走状态路由的相对路径');
        assert.equal(calls[0].init.method, 'POST');
        const body = JSON.parse(calls[0].init.body);
        assert.equal(body.op, mod.GOAL_ASK_ANSWER_OP);
        assert.equal(body.op, 'goal-ask-answer');
        assert.equal(body.sessionId, 's1');
        assert.equal(body.callId, 'call-b', '★ 请求里的 callId 是**当前选中的那一条**');
        assert.equal(body.answers.length, 3, '★ answers 条数 = 那条提问的小题数（不是两条加起来）');
        assert.deepEqual(body.answers.map((one) => one.id), ['b1', 'b2', 'b3']);
        assert.deepEqual(body.answers[0], { id: 'b1', selected: ['丁'] });
        assert.deepEqual(body.answers[1], { id: 'b2', selected: ['戊'] });
        assert.deepEqual(body.answers[2], { id: 'b3', selected: ['庚'], custom: '补充一句' });
        assert.equal(
            body.answers.some((one) => one.id === 'a1' || one.id === 'a2'),
            false,
            '★ 另一条提问的小题不许混进来',
        );

        // ── 抽屉里其它待答提问不受影响 ──
        const third = renderBell(
            [{ sessionId: 's1', view }, true, drafts, {}, { 'call-b': {} }, ''],
            { sessionId: 's1' },
            mod.createPendingQuestionsEntry,
        );
        const items = third.nodes.filter((node) => node.props?.['data-role'] === 'pending-drawer-item');
        assert.equal(items.length, 1, '★ 刚提交过的那条从目录里消失');
        assert.equal(items[0].props['data-call-id'], 'call-a', '★ 另一条待答提问**仍在**（不受影响）');
    } finally {
        globalThis.fetch = original;
    }
});

// ── ⑦ 提交按钮左边那句说明 ─────────────────────────────────────────────────

test('★ ⑦ 提交按钮左边有那句说明文字：PENDING_SUBMIT_HINT 出现在提交按钮**之前**（DOM 顺序）', async () => {
    const mod = await freshModule('submit-hint');
    assert.ok(
        mod.PENDING_SUBMIT_HINT.includes('当前'),
        '★ 那句话要说清「只是提交当前这一条」（用户 2026-12-06 原话）',
    );
    const { nodes, texts } = renderBell(
        [{ sessionId: 's1', view: PENDING_VIEW }, true, {}, {}, {}, ''],
        { sessionId: 's1' },
        mod.createPendingQuestionsEntry,
    );
    const foot = nodes.find((node) => node.props?.['data-role'] === 'pending-drawer-foot');
    assert.ok(foot, '★ 抽屉底部那一行');
    const kids = Array.isArray(foot.children) ? foot.children : [];
    assert.equal(kids.length, 2, '★ 底栏两样东西：说明 + 提交按钮');
    assert.equal(kids[0].props['data-role'], 'pending-submit-hint', '★ 说明在**前**');
    assert.equal(kids[1].props['data-role'], 'pending-submit', '★ 提交按钮在**后**');
    assert.equal(String(kids[0].children[0]), mod.PENDING_SUBMIT_HINT, '★ 说明文字逐字一致');
    // ★ DOM 顺序：说明节点排在提交按钮节点之前。
    const hintIndex = nodes.indexOf(kids[0]);
    const buttonIndex = nodes.indexOf(kids[1]);
    assert.ok(hintIndex >= 0, '★ 说明节点在树里');
    assert.ok(buttonIndex > hintIndex, '★ DOM 顺序：说明在提交按钮之前');
    assert.ok(texts.includes(mod.PENDING_SUBMIT_HINT), '★ 那句话出现在界面文字里');
});

// ── ⑧ ① 抽屉打开时那一行的三列宽度**不被抽屉改变**（task-143） ─────────────────

test('★ ⑧ ① 抽屉打开时三列的宽度约束不被抽屉改变：抽屉跨全部列、坐在 0px 行、且不参与三列的尺寸计算', async () => {
    const mod = await freshModule('drawer-layout');
    const css = mod.GOAL_CONTRACT_CSS;

    // ── ① 铃铛那一段是 display:contents ──
    //   ⇒ 铃铛按钮与抽屉**直接**成为那一行三列网格的子项（以前抽屉落进那个普通 block 壳里，
    //     于是它那 420px 变成第三列的 max-content 宽度 ⇒ 网格重排成 "236px 0px 420px"）。
    const { tree } = renderDockRow({ sessionId: 's1' }, mod.createGoalDockRowEntry);
    const segments = Array.isArray(tree.children) ? tree.children : [];
    const bellSegment = segments[2];
    assert.ok(bellSegment, '★ 有铃铛那一段');
    assert.equal(bellSegment.props['data-role'], 'goal-dock-row-bell');
    assert.equal(
        bellSegment.props.style?.display,
        'contents',
        '★★ 铃铛那一段是 display:contents（否则抽屉落进第三列里、把那一行挤变形）',
    );

    // ── ② 网格：三列固定 + 第三行 0px（抽屉坐在那一行 ⇒ 不占行高）──
    const grid = cssRule(css, '.gb-dock-row-v2');
    assert.ok(grid, '★ 有那一行的网格规则');
    assert.equal(
        cssValue(grid, 'grid-template-columns'),
        'minmax(0,auto) minmax(0,1fr) auto',
        '★★ 三列定义（三段各自占一列）',
    );
    assert.equal(
        cssValue(grid, 'grid-template-rows'),
        'auto auto 0px',
        '★★ 第三行是 0px（抽屉那一行不占行高 ⇒ 那一行不会被撑高）',
    );

    // ── ③ 抽屉：跨全部三列 + 坐在第三行 + contain:inline-size ──
    const drawer = cssRule(css, '.gb-dock-row-v2 [data-role="pending-drawer"]');
    assert.ok(drawer, '★ 有抽屉那条规则');
    assert.equal(cssValue(drawer, 'grid-column'), '1 / -1', '★★ 抽屉跨全部三列（不占任何一列）');
    assert.equal(cssValue(drawer, 'grid-row'), '3', '★★ 抽屉坐在第三行（0px 那行）');
    assert.equal(
        cssValue(drawer, 'contain'),
        'inline-size',
        '★★ contain:inline-size ⇒ 抽屉那 420px **不参与三列的尺寸计算**（进度条那列不会被挤成 0）',
    );
    assert.equal(cssValue(drawer, 'justify-self'), 'end', '★ 抽屉靠右（覆盖式，盖在右缘）');
    assert.equal(cssValue(drawer, 'align-self'), 'end', '★ 抽屉贴底（覆盖式）');

    // ── ④ 铃铛按钮自己落在第三列（第三列是 auto ⇒ 宽度只由铃铛决定，与抽屉无关）──
    const bell = cssRule(css, '.gb-dock-row-v2 [data-role="pending-bell"]');
    assert.ok(bell, '★ 有铃铛那条规则');
    assert.equal(cssValue(bell, 'grid-column'), '3', '★★ 铃铛在第三列');
    assert.equal(cssValue(bell, 'grid-row'), '1', '★★ 铃铛在第一行');

    // ── ⑤ 仍然不许浮动 / portal / 固定定位（用户明确否过）──
    assert.doesNotMatch(
        css,
        /position\s*:\s*(fixed|absolute|relative)/,
        '★★ 不许 fixed / absolute / relative 定位',
    );
});

// ── ⑨ ② 进度条段有可见宽度（不是 0）（task-143） ───────────────────────────────

test('★ ⑨ ② 进度条段有可见宽度（不是 0）：条形有下限且不许被压扁，那一段也有下限', async () => {
    const mod = await freshModule('progress-width');
    const css = mod.GOAL_CONTRACT_CSS;

    // ── ① 中间那一段（进度条）不许被挤成 0 宽 ──
    const segment = cssRule(css, '.gb-dock-row-v2 [data-role="goal-dock-row-progress"]');
    assert.ok(segment, '★ 有进度条那一段的规则');
    const segmentMin = cssValue(segment, 'min-width');
    assert.ok(segmentMin, '★ 那一段有 min-width 下限');
    assert.ok(parseFloat(segmentMin) > 0, `★★ 那一段的 min-width 是正的（实际 ${segmentMin}）`);

    // ── ② 条形本身：min-width 下限 + flex-shrink:0 ──
    //   （真机：那一列被挤成 0 宽时，条形作为 flex 项被压成 0，而 nowrap 的文字还在 ⇒
    //     用户「只剩那些数字，条形不见了」。）
    const bar = cssRule(css, '.gb-goal-progress-bar');
    assert.ok(bar, '★ 有条形那条规则');
    const barMin = cssValue(bar, 'min-width');
    assert.ok(barMin, '★ 条形有 min-width 下限');
    assert.ok(parseFloat(barMin) > 0, `★★ 条形的 min-width 是正的（实际 ${barMin}）`);
    const barSize = cssValue(bar, 'inline-size');
    assert.ok(barSize, '★ 条形有 inline-size');
    assert.ok(parseFloat(barSize) > 0, `★★ 条形的 inline-size 是正的（实际 ${barSize}）`);
    const flex = cssValue(bar, 'flex');
    assert.ok(flex, '★ 条形有 flex');
    assert.equal(parseInt(flex, 10), 0, '★★ flex-shrink 是 0（条形不许被压扁）');
    assert.ok(parseFloat(cssValue(bar, 'block-size')) > 0, '★ 条形有正的高度（看得见）');

    // ── ③ 条形与文字是**两个兄弟节点**（进度那段是 inline-flex：条形 + 文字）──
    const progress = cssRule(css, '.gb-goal-progress');
    assert.ok(progress, '★ 有进度那段规则');
    assert.equal(cssValue(progress, 'display'), 'inline-flex', '★ 那一段是 inline-flex（条形 + 文字并排）');
    assert.equal(
        cssValue(cssRule(css, '.gb-goal-progress-text'), 'white-space'),
        'nowrap',
        '★ 文字不换行（条形与文字同时可见）',
    );
});

// ── ⑩ ③ 待答清空后铃铛回到收起态（task-143） ─────────────────────────────────

test('★ ⑩ ③ 待答清空后铃铛回到收起态：open 被复位成 false ⇒ aria-expanded="false"、aria-label 回到收起那一侧、抽屉不再渲染', async () => {
    const mod = await freshModule('bell-reset');
    const original = globalThis.fetch;
    globalThis.fetch = () => Promise.resolve({ status: 200, json: () => Promise.resolve({ ok: true }) });
    try {
        // ── 第一拍：抽屉开着、有一条待答 ──
        const first = renderBell(
            [{ sessionId: 's1', view: PENDING_VIEW }, true, {}, {}, {}, ''],
            { sessionId: 's1' },
            mod.createPendingQuestionsEntry,
        );
        const bell = first.nodes.find((node) => node.props?.['data-role'] === 'pending-bell');
        assert.ok(bell, '★ 有铃铛');
        assert.equal(bell.props['aria-expanded'], 'true', '★ 抽屉开着');
        assert.equal(bell.props['aria-label'], '关闭提问窗口', '★ 展开态文案');
        assert.ok(
            first.nodes.some((node) => node.props?.['data-role'] === 'pending-drawer'),
            '★ 抽屉渲染出来了',
        );

        // ── 点「提交」（当前那一条 = call-1）⇒ 服务端答成功 ──
        const submit = first.nodes.find((node) => node.props?.['data-role'] === 'pending-submit');
        assert.ok(submit, '★ 有提交按钮');
        submit.props.onClick();
        await new Promise((resolve) => setTimeout(resolve, 0));

        // ★★★ 提交掉**最后一条** ⇒ open 那个状态槽被**复位成 false**。
        //   （钩子顺序：state / open / drafts / errors / sent / busy ⇒ open 是第 2 个。）
        const openSetter = first.setters.find((one) => one.index === 1);
        assert.ok(openSetter, '★ open 那个状态槽被写过了');
        assert.equal(openSetter.value, false, '★★ 提交掉最后一条 ⇒ open 复位成 false（抽屉收起）');
        // 本地「已提交」也记上了（那条从清单里消失）。
        const sentSetter = first.setters.find((one) => one.index === 4);
        assert.ok(sentSetter, '★ sent 那个状态槽被写过了');
        assert.ok(Object.hasOwn(sentSetter.value, 'call-1'), '★ 那条记成「已提交」');

        // ── 第二拍：按复位后的状态再渲染（模拟 React 重渲染）──
        const second = renderBell(
            [{ sessionId: 's1', view: PENDING_VIEW }, false, {}, {}, { 'call-1': {} }, ''],
            { sessionId: 's1' },
            mod.createPendingQuestionsEntry,
        );
        const bell2 = second.nodes.find((node) => node.props?.['data-role'] === 'pending-bell');
        assert.ok(bell2, '★ 铃铛仍在');
        assert.equal(bell2.props['aria-expanded'], 'false', '★★ 铃铛回到收起态');
        assert.notEqual(bell2.props['aria-label'], '关闭提问窗口', '★★ aria-label 回到收起那一侧');
        assert.equal(
            bell2.props['aria-label'],
            mod.formatPendingEntryLabel(0, { open: false }),
            '★★ aria-label = 收起态那一句（0 条 ⇒ 已全部回答）',
        );
        assert.equal(
            second.nodes.filter((node) => node.props?.['data-role'] === 'pending-drawer').length,
            0,
            '★★ 抽屉不再渲染',
        );
        assert.equal(bell2.props['data-count'], '0', '★ 计数是 0');
        assert.equal(bell2.props['data-state'], 'empty', '★ 灰色态');
    } finally {
        globalThis.fetch = original;
    }
});

// ── ⑪ ① 抽屉宽度跟随主会话文字宽度（task-147） ─────────────────────────────────

test('★ ⑪ ① 抽屉宽度跟随主会话文字宽度：不写死 420px、左右留边、不铺满会话区', async () => {
    const mod = await freshModule('drawer-width');
    const css = mod.GOAL_CONTRACT_CSS;

    // ── ① 宽度常量：走宿主的主会话文字列宽变量（--dsh-chat-content-width）──
    //   ★ 用户原话：「宽度可以拉宽…跟主会话文字的宽度一样且随之变化！」
    assert.notEqual(mod.PENDING_DRAWER_WIDTH, '420px', '★★ 不许再写死 420px');
    assert.match(
        mod.PENDING_DRAWER_WIDTH,
        /var\(--dsh-chat-content-width/,
        '★★ 宽度走宿主的主会话文字列宽变量 --dsh-chat-content-width（随主会话宽度变化）',
    );
    assert.doesNotMatch(mod.PENDING_DRAWER_WIDTH, /\d+px/, '★★ 宽度里不许出现写死的像素');

    // ── ② 抽屉节点上：宽度 = 那个变量；上限 100%（= 那一行 = 主会话文字列 ⇒ 左右留边）──
    const { nodes } = renderBell(
        [{ sessionId: 's1', view: PENDING_VIEW }, true, {}, {}, {}, ''],
        { sessionId: 's1' },
        mod.createPendingQuestionsEntry,
    );
    const drawer = nodes.find((node) => node.props?.['data-role'] === 'pending-drawer');
    assert.ok(drawer, '★ 点开了 ⇒ 抽屉渲染出来了');
    assert.equal(drawer.props.style.width, mod.PENDING_DRAWER_WIDTH, '★ 抽屉的宽度就是那个变量');
    assert.equal(
        drawer.props.style.maxWidth,
        '100%',
        '★★ 宽度上限 100%（不许比那一行更宽 ⇒ 左右留边、不铺满整个会话区）',
    );

    // ── ③ 样式表里是同一套（也不许出现写死的宽度）──
    const rule = cssRule(css, '.gb-dock-row-v2 [data-role="pending-drawer"]');
    assert.ok(rule, '★ 有抽屉那条规则');
    assert.match(cssValue(rule, 'width'), /var\(--dsh-chat-content-width/, '★ 样式表里的宽度也走同一个变量');
    assert.doesNotMatch(cssValue(rule, 'width'), /\d+px/, '★ 样式表里的宽度不许写死像素');
    assert.equal(cssValue(rule, 'max-width'), '100%', '★★ 样式表里也不许比那一行宽');
    assert.equal(cssValue(rule, 'justify-self'), 'end', '★ 靠右（与主会话文字的右边缘对齐）');

    // ── ④ 仍然是 Grid 覆盖式（宽度变了也不许改成浮动/固定定位）──
    assert.equal(cssValue(rule, 'grid-column'), '1 / -1', '★ 仍跨全部三列');
    assert.equal(cssValue(rule, 'contain'), 'inline-size', '★ contain:inline-size 仍在（宽度不参与三列尺寸计算）');
    assert.doesNotMatch(
        css,
        /position\s*:\s*(fixed|absolute|relative)/,
        '★★ 不许 fixed / absolute / relative 定位（用户明确否过浮动/portal）',
    );
});

// ── ⑫ ② 抽屉高度不顶出可见区（task-147） ───────────────────────────────────────

test('★ ⑫ ② 抽屉高度上限不是整个视口高：按「那一行还剩多少可见空间」算 ⇒ 顶部与右上角 × 始终看得见', async () => {
    const mod = await freshModule('drawer-height-limit');
    const css = mod.GOAL_CONTRACT_CSS;
    const rule = cssRule(css, '.gb-dock-row-v2 [data-role="pending-drawer"]');
    assert.ok(rule, '★ 有抽屉那条规则');

    // ── ① 抽屉贴着那一条 dock 行的底**往上**长 ⇒ 上限要按「往上还剩多少可见空间」算 ──
    assert.equal(cssValue(rule, 'align-self'), 'end', '★ 抽屉贴底往上长（覆盖式，不撑破主会话窗口）');

    // ── ② 那一行把「会话视口高」原样记下来（另起一个名字 ⇒ 不会自己绕自己）──
    //   宿主把这个变量写在会话滚动区上（dsh-client-ui-conversation 的 seatResizeRef：
    //   scroller.style.setProperty("--dsh-conversation-viewport-height", …)），那一行是它的后代。
    const row = cssRule(css, '.gb-dock-row-v2');
    assert.ok(row, '★ 有那一行的规则');
    const space = cssValue(row, '--gb-drawer-space');
    assert.ok(space, '★★ 那一行上记了会话视口高那一项');
    assert.match(space, /var\(--dsh-conversation-viewport-height/, '★ 它就是宿主的会话视口高');

    // ── ③ 抽屉自己身上把这个变量重定义成「还剩多少可见空间」——
    //   算式：会话视口高 − 输入框那一块（宿主给的 --dsh-composer-height）。
    //   ★ 为什么这样就够：输入框那一块（composerSeat）是**粘在可视区底部**的，
    //   抽屉又从它里面往上长 ⇒ 上限取「视口高 − 输入框那一块」时，
    //   抽屉的顶边最多刚好到可视区顶边 ⇒ 顶部标题与右上角 × 始终看得见。
    //   ★ 算式写在**内联 style** 里（不在注入样式表里）：test/panel.test.mjs 钉死了
    //     「整张样式表里恰好两处 calc()」⇒ 不许多出第三处。
    const { nodes } = renderBell(
        [{ sessionId: 's1', view: PENDING_VIEW }, true, {}, {}, {}, ''],
        { sessionId: 's1' },
        mod.createPendingQuestionsEntry,
    );
    const drawer = nodes.find((node) => node.props?.['data-role'] === 'pending-drawer');
    assert.ok(drawer, '★ 点开了 ⇒ 抽屉渲染出来了');
    const shadow = drawer.props.style['--dsh-conversation-viewport-height'];
    assert.ok(shadow, '★★ 抽屉自己身上重定义了 --dsh-conversation-viewport-height');
    assert.match(shadow, /^calc\(/, '★★ 是算出来的（不许写死数字）');
    assert.match(shadow, /var\(--gb-drawer-space\)/, '★★ 算式里用会话视口高那一项');
    assert.match(shadow, /var\(--dsh-composer-height/, '★★ 还要减掉输入框那一块（--dsh-composer-height）');

    // ── ④ 内联那个 maxHeight 仍走宿主变量（在抽屉身上它已经＝真正还剩的空间）──
    assert.equal(
        drawer.props.style.maxHeight,
        'var(--dsh-conversation-viewport-height)',
        '★ 内联的高度上限走宿主变量（在抽屉身上它已被重定义成「还剩多少可见空间」）',
    );
    assert.doesNotMatch(drawer.props.style.maxHeight, /\d+px/, '★★ 不许写死像素高度');

    // ── ⑤ 内容超出时在**抽屉内部**滚动（不撑破主会话窗口）──
    assert.equal(drawer.props.style.overflow, 'hidden', '★ 抽屉自己不滚（溢出由内部两栏滚）');
    assert.equal(drawer.props.style.flexDirection, 'column', '★ 头/体/脚竖排（体那一段 flex 伸缩）');
    const detail = nodes.find((node) => node.props?.['data-role'] === 'pending-drawer-detail');
    assert.ok(detail, '★ 有详情区');
    assert.equal(detail.props.style.overflowY, 'auto', '★ 详情区超出就在抽屉内部滚');
});

// ── ⑫ task-160：桌面端那一行「闪一下就没」＋ 条形宽度跟随式 ────────────────────
//
// ★ 用户 2026-12-06 原话：「进度条问题你看下能不能抄作业……看起来其实不是颜色的问题，
//   因为点数是在进度条右侧的，现在点数到最左侧了，也就是意味着进度条没有了。」
//   后来补充的真机证据：**另一个会话里那条条形是在的**（左右各有一串数字、条形在中间），
//   而**本会话**里它「刚刚也在场了一瞬间，然后就闪没了」。
//   ⇒ 病根不是「条形不占位」，是**整段进度被卸载**（条形 + 右侧那串「N/M 已完成」一起没了）。
//   ⇒ 机制修法：**取数那条路不许「整份替换」**（逐字段判空 ⇒ 没有就不盖，
//     跟投影那条路同一个口径）⇒ 已经拿到的那份不会被一次取数抖动清空 ⇒ 不闪没。
//
// ★ 画法抄作业（费用插件 dsh-cost-meter，lib/client.peak.js:3）：
//   cm-peak-progress-track（外层 div，role=progressbar）+ cm-peak-progress-fill（内层 span，width: N%）。
//   ★ **本仓自己已经有同款画法**：同步按钮那条（src/client.js 的 milestone-progress，
//     注释原文「进度条样式参考费用插件 dsh-cost-meter 的进度条」）——那是**桌面端已验证可见**的。

/** 一个有 2 条验收（共 3 个里程碑、1 个已勾）的契约。 */
const PROGRESS_CONTRACT = {
    objective: '把桌面端那一行修好',
    acceptance: [
        { title: 'A1', milestones: [{ id: 'm1', title: 'M1', done: true }] },
        {
            title: 'A2',
            milestones: [
                { id: 'm2', title: 'M2', done: false },
                { id: 'm3', title: 'M3', done: false },
            ],
        },
    ],
};

/**
 * 渲染「进度条」组件（钩子状态可预设；挂载 effect **不自动跑**）。
 *
 * @param {any[]} states 钩子顺序的状态（这里只有一个：那份 state）。
 * @param {any} props 组件 props。
 * @param {Function} [createEntry] 建组件的函数。
 * @param {any} [ctx] 插件上下文（要拿投影脸时给）。
 */
function renderProgress(states, props = { sessionId: 's1' }, createEntry = createGoalProgressEntry, ctx = null) {
    const { react, setters, effects } = fakeReact(states);
    const element = createEntry(react, ctx)(props);
    const tree = element.type(element.props);
    return { tree, setters, effects, ...flatten(tree) };
}

/** 让挂着的 promise 链跑完（取数是异步的）。 */
async function flushAsync() {
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    await new Promise((resolve) => { setTimeout(resolve, 0); });
}

test('★ ⑫ ① 同一会话取到数 ⇒ 条形与右侧文字都渲染（条形带 role=progressbar 与 aria 数值）', async () => {
    const mod = await freshModule('progress-render');
    const state = { sessionId: 's1', contract: PROGRESS_CONTRACT, nativeGoal: null, entries: [] };
    const view = renderProgress([state], { sessionId: 's1' }, mod.createGoalProgressEntry);

    // ── ① 条形：有 role=progressbar + 三个 aria 数值 ──
    const bars = view.nodes.filter((node) => node.props?.['data-role'] === 'goal-progress-bar');
    assert.equal(bars.length, 1, '★ 有一条条形');
    assert.equal(bars[0].props.role, 'progressbar', '★ 条形带 role=progressbar');
    assert.equal(bars[0].props['aria-valuenow'], 1, '★ aria-valuenow = 已完成数');
    assert.equal(bars[0].props['aria-valuemin'], 0, '★ aria-valuemin = 0');
    assert.equal(bars[0].props['aria-valuemax'], 3, '★ aria-valuemax = 总数');
    assert.equal(bars[0].props['aria-label'], '1/3 已完成', '★ aria-label 是那句读数');

    // ── ① 右侧那串读数也在 ──
    const texts = view.nodes.filter((node) => node.props?.['data-role'] === 'goal-progress-text');
    assert.equal(texts.length, 1, '★ 有一条读数文字');
    assert.equal(texts[0].children.join(''), '1/3 已完成', '★ 读数逐字是「1/3 已完成」');

    // ── ★ 文字是条形的**兄弟节点**（在它**右边**）──
    const segment = view.nodes.find((node) => node.props?.['data-role'] === 'goal-progress');
    assert.ok(segment, '★ 进度那一段在');
    assert.deepEqual(
        (segment.children ?? []).map((child) => child?.props?.['data-role']),
        ['goal-progress-bar', 'goal-progress-text'],
        '★ 条形与文字是兄弟节点，且**条形在前、文字在它右边**',
    );
});

test('★ ⑫ ② 取数抖动不许把已经画出来的进度擦掉（刷新信号 → 重取回空 ⇒ 保持上一次）', async () => {
    const mod = await freshModule('progress-keep');
    // ── 假投影脸：宿主推视图（refreshSeq = 刷新信号）──
    let current = { contract: PROGRESS_CONTRACT, nativeGoal: null, entries: [], refreshSeq: 1 };
    let listener = null;
    const face = {
        getSnapshot: () => current,
        subscribe: (cb) => { listener = cb; return () => { listener = null; }; },
    };
    const ctx = {
        get: (name) => (name === 'sessions'
            ? { binding: () => ({ session: { projections: { faceOf: () => face } } }) }
            : undefined),
    };
    // ── 假 fetch：重取回来的那一拍**没有契约**（暂时取不到 / 回空）──
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = () => {
        fetchCalls += 1;
        return Promise.resolve({
            status: 200,
            json: () => Promise.resolve({
                ok: true,
                data: { contract: null, nativeGoal: null, entries: [] },
            }),
        });
    };
    try {
        const mounted = renderProgress([null], { sessionId: 's1' }, mod.createGoalProgressEntry, ctx);
        for (const effect of mounted.effects) effect();
        await flushAsync();

        // ── 投影把契约推过来 ⇒ 这一拍画得出来 ──
        const afterView = mounted.setters[mounted.setters.length - 1];
        assert.ok(afterView, '★ 投影推过来之后有状态');
        assert.ok(afterView.value.contract, '★★ 契约到手了');
        const withBar = renderProgress([afterView.value], { sessionId: 's1' }, mod.createGoalProgressEntry, ctx);
        assert.ok(
            withBar.nodes.some((node) => node.props?.['data-role'] === 'goal-progress-bar'),
            '★ 条形画出来了',
        );

        // ── 刷新信号来了（refreshSeq 变了）⇒ 重取一次；那一拍**取不到契约** ──
        const callsBefore = fetchCalls;
        current = { contract: null, nativeGoal: null, entries: [], refreshSeq: 2 };
        listener(current);
        await flushAsync();
        assert.ok(fetchCalls > callsBefore, '★ 刷新信号确实触发了一次重取');

        // ── ★★★ 重取回空 ⇒ **已经拿到的那份不许被清空**（不然用户看到「闪一下就没」）──
        const afterRefetch = mounted.setters[mounted.setters.length - 1];
        assert.ok(
            afterRefetch.value.contract,
            '★★★ 重取回空之后契约还在（没有被清成 null）',
        );
        const stillThere = renderProgress([afterRefetch.value], { sessionId: 's1' }, mod.createGoalProgressEntry, ctx);
        assert.ok(
            stillThere.nodes.some((node) => node.props?.['data-role'] === 'goal-progress-bar'),
            '★★★ 条形还在（没闪没）',
        );
        assert.ok(
            stillThere.nodes.some((node) => node.props?.['data-role'] === 'goal-progress-text'),
            '★★★ 右侧那串读数还在（没闪没）',
        );
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test('★ ⑫ ③ 收到**别的会话**的 state ⇒ 不渲染（这条是设计，不改）', async () => {
    const mod = await freshModule('progress-other-session');
    const state = { sessionId: 's2', contract: PROGRESS_CONTRACT, nativeGoal: null, entries: [] };
    const view = renderProgress([state], { sessionId: 's1' }, mod.createGoalProgressEntry);
    assert.equal(view.tree, null, '★ 别的会话的数据 ⇒ 这一拍不渲染（宁可空着）');
});

test('★ ⑫ ④ 条形宽度是跟随式的（不写死 120px），左右两侧的元素都留着', async () => {
    const mod = await freshModule('progress-fluid');
    const css = mod.GOAL_CONTRACT_CSS;

    // ── ① 条形：宽度走百分比（跟随中间那一列），不许再写死 120px ──
    const bar = cssRule(css, '.gb-goal-progress-bar');
    assert.ok(bar, '★ 有条形那条规则');
    const barSize = cssValue(bar, 'inline-size');
    assert.ok(barSize, '★ 条形有 inline-size');
    assert.ok(
        barSize.endsWith('%'),
        `★★ 条形的宽度是**百分比**（跟随那一列），不是写死的 px（实际 ${barSize}）`,
    );
    assert.doesNotMatch(bar, /120px/, '★★ 条形不许再写死 120px');

    // ── ② 那一段铺满中间那一列；右边那段文字不收缩 ⇒ 条形铺满、文字在它右边 ──
    const segment = cssRule(css, '.gb-goal-progress');
    assert.ok(segment, '★ 有进度那段规则');
    assert.equal(cssValue(segment, 'inline-size'), '100%', '★ 那一段铺满中间那一列');
    assert.equal(
        cssValue(cssRule(css, '.gb-goal-progress-text'), 'flex'),
        'none',
        '★ 右侧那段文字不收缩（条形铺满、文字在它右边）',
    );

    // ── ③ 左右两侧的元素都还在（同步按钮 ｜ 进度条 ｜ 铃铛）──
    const row = renderDockRow({ sessionId: 's1' }, mod.createGoalDockRowEntry);
    const roles = row.nodes.map((node) => node.props?.['data-role']).filter(Boolean);
    assert.ok(roles.includes('goal-dock-row-sync'), '★ 左边那一段（同步按钮）还在');
    assert.ok(roles.includes('goal-dock-row-progress'), '★ 中间那一段（进度条）还在');
    assert.ok(roles.includes('goal-dock-row-bell'), '★ 右边那一段（铃铛）还在');

    // ── ④ 整张样式表不许有 fixed / absolute / relative（用户明确否过）──
    assert.doesNotMatch(
        css,
        /position\s*:\s*(fixed|absolute|relative)/,
        '★★ 不许 fixed / absolute / relative 定位',
    );
});

// ── ⑬ 告警条不在「进度条」那一格里（D-20261214-7572） ─────────────────────────
//
// ★ 用户报障：输入框上方的「强制打断告警条」被压成右侧一条竖缝（一个字一行）、
//   正文被挤到看不见、右侧「知道了」点不到；切会话再切回来几秒后复现。
// ★ 病根：告警条被渲染进了「同步按钮 ｜ 进度条 ｜ 铃铛」那行三列网格的**第 2 列**
//   （createGoalDockEntry 把它当 Middle 放进 data-role=goal-dock-row-progress 的格子里）。
// ★ 修法：告警条搬去「引导卡同一格」（data-role=goal-dock-stack）⇒ 独占一整行、满宽。
// ★ 本条钉死**结构**（不是钉文案、不是钉显示条件）：
//   ① 「进度条」那一格只剩进度条 + 铃铛提示，**没有**告警条；
//   ② 告警条在 goal-dock-stack 那一格里（且那一格在铃铛那一段里）。

/** 一条未处理的打断记录（模拟「本会话刚被强制打断」）。 */
const BANNER_ENTRY = {
    kind: 'owe',
    goalId: 'sess-main',
    at: 100,
    // ★ 2026-12-19 v4：唯一硬打断是文本重复；旧 idle-interrupted 不再被红条识别。
    debt: { id: 'd1', check: 'text-repeat-interrupted', content: '主代理这条被打断', status: 'open' },
};

/**
 * 渲染**整行**（把组件定点展开），并把「告警条落在哪一格」找出来。
 *
 * ★ 用**有状态**的假 React + 假 fetch ⇒ 告警条**真的渲染出来**
 *   （data-role=interrupt-banner）⇒ 才能断言它落在哪一格。
 * ★ 只**定点**展开（不整棵树展开）：铃铛那个组件太重，整树展开会自我递归 ⇒ 爆内存。
 *
 * @param {any} mod 模块实例（要独立的一份就用 import('../src/client.js?fresh=…')）。
 * @returns {Promise<object>} 各格的展开结果。
 */
async function renderRowDeep(mod) {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (url) => {
        const body = String(url).includes('debts')
            ? { ok: true, debts: [] }
            : { ok: true, entries: [BANNER_ENTRY] };
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
    };
    const slots = [];
    const effects = [];
    let cursor = 0;
    let render = () => {};
    const react = {
        createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
        useState: (initial) => {
            const index = cursor++;
            if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
            const set = (next) => {
                slots[index] = typeof next === 'function' ? next(slots[index]) : next;
                render();
            };
            return [slots[index], set];
        },
        useEffect: (fn) => { effects.push(fn); },
        useRef: () => ({ current: null }),
    };
    /** 组件调用**一层**（不递归）。 */
    const call = (el) => {
        if (!el || typeof el !== 'object' || typeof el.type !== 'function') return el;
        try {
            return el.type(el.props ?? {});
        } catch {
            return null;
        }
    };
    const asArray = (node) => (Array.isArray(node) ? node : [node]);

    const Row = mod.createGoalDockRowEntry(react);
    let shot = null;
    render = () => {
        cursor = 0;
        const rowEl = Row({ sessionId: 'sess-main' });
        const segments = asArray(rowEl.children);
        const progressSeg = segments.find((s) => s?.props?.['data-role'] === 'goal-dock-row-progress');
        const bellSeg = segments.find((s) => s?.props?.['data-role'] === 'goal-dock-row-bell');
        // ① 进度条那一格：展开它里面那个组件（Middle）
        const middleOut = asArray(call(progressSeg?.children?.[0]));
        // ② 铃铛那一格：展开那一列（铃铛 + 告警条/引导卡那一格），再各展开一层
        const colOut = asArray(call(bellSeg?.children?.[0]));
        const colRendered = colOut.map((el) => call(el));
        const stackDiv = colRendered.find((node) => node?.props?.['data-role'] === 'goal-dock-stack');
        // ③ 那一格里的告警条：展开它 ⇒ 真的 DOM
        const stackChildren = asArray(stackDiv?.children);
        const bannerEl = stackChildren.find((el) => typeof el?.type === 'function');
        const bannerRendered = call(call(bannerEl));
        shot = {
            progressSeg,
            bellSeg,
            middleOut,
            middleComponents: middleOut.map((el) => (typeof el?.type === 'function' ? el.type.name : '')),
            colOut,
            colRendered,
            stackDiv,
            stackChildren,
            bannerRendered,
        };
    };
    try {
        render();
        for (const fn of effects) fn();
        await new Promise((resolve) => { setTimeout(resolve, 10); });
        return shot;
    } finally {
        globalThis.fetch = originalFetch;
    }
}

/**
 * 在**一份新的**假 React 里渲染若干组件，返回它们渲染出来的所有 data-role。
 *
 * ★ 为什么另起一份：那一格里的组件各有各的钩子 ⇒ 跟整行共用一份钩子槽会串位。
 * ★ 为什么这么判：告警条**只有真的渲染出来**才有 data-role=interrupt-banner ⇒
 *   「这一格里一个 interrupt-banner 都没有」是真的查过 DOM，不是看组件名字猜的。
 *
 * @param {any[]} elements 要渲染的元素（每个 {type, props}）。
 * @returns {string[]} 渲染出来的所有 data-role。
 */
function renderRolesInFreshHarness(elements) {
    const react = {
        createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
        useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
        useEffect: () => {},
        useRef: () => ({ current: null }),
    };
    const roles = [];
    const walk = (node) => {
        if (Array.isArray(node)) {
            for (const one of node) walk(one);
            return;
        }
        if (!node || typeof node !== 'object') return;
        if (typeof node.type === 'function') {
            let out;
            try {
                out = node.type(node.props ?? {});
            } catch {
                return;
            }
            walk(out);
            return;
        }
        const role = node.props?.['data-role'];
        if (role) roles.push(role);
        for (const one of node.children ?? []) walk(one);
    };
    for (const el of elements) {
        if (!el || typeof el !== 'object' || typeof el.type !== 'function') continue;
        walk(el);
    }
    return roles;
}

test('★ ⑬ 告警条不在「进度条」那一格里：那一格只剩进度 + 铃铛提示；告警条在 goal-dock-stack 里', async () => {
    const mod = await freshModule('banner-placement');
    const shot = await renderRowDeep(mod);

    // ── ① 「进度条」那一格：只有进度条 + 铃铛提示，**没有**告警条 ──
    assert.equal(
        shot.middleOut.length,
        2,
        '★★ 那一格里**只允许**两个（进度条 + 铃铛提示）——多一个就说明告警条又回来了',
    );
    assert.equal(
        shot.middleComponents.some((name) => /InterruptBanner/i.test(String(name))),
        false,
        '★★ 告警条组件**不许**再被挂进「进度条」那一格（长文本会把那一格撑成竖缝、正文被挤没）',
    );
    assert.ok(
        shot.middleComponents.some((name) => /Progress/i.test(String(name))),
        '★ 进度条还在那一格里',
    );
    assert.ok(
        shot.middleComponents.some((name) => /BellHint/i.test(String(name))),
        '★ 铃铛提示还在那一格里',
    );
    // ── ② 再查**真的 DOM**：那一格渲染出来的东西里**一个 interrupt-banner 都没有** ──
    const middleRoles = renderRolesInFreshHarness(shot.middleOut);
    assert.equal(
        middleRoles.includes('interrupt-banner'),
        false,
        '★★ 那一格渲染出来的 DOM 里没有告警条（查的是真 DOM，不是猜组件名）',
    );

    // ── ③ 告警条在 goal-dock-stack 那一格里（且那一格在铃铛那一段里）──
    assert.ok(shot.stackDiv, '★★ 有 goal-dock-stack 那一格（告警条与引导卡共用的那一格）');
    assert.equal(shot.stackDiv.props['data-role'], 'goal-dock-stack', '★ 那一格就是它');
    assert.equal(
        shot.bannerRendered?.props?.['data-role'],
        'interrupt-banner',
        '★★ 告警条渲染在 goal-dock-stack 里面（独占一行、满宽）',
    );
    assert.ok(
        shot.colRendered.some((node) => node === shot.stackDiv),
        '★ 那一格挂在铃铛那一段里（那一段是 display:contents ⇒ 它是那一行网格的直接子项）',
    );
});

test('★ ⑬② 样式：goal-dock-stack 跨全部三列、坐在第二行（独占一行）；引导卡自己不再写 grid 定位', async () => {
    const mod = await freshModule('stack-css');
    const css = mod.GOAL_CONTRACT_CSS;

    // ── ① 那一格：跨全部三列 + 坐在第二行（那一行本来就是空的）──
    const stack = cssRule(css, '.gb-dock-row-v2 [data-role="goal-dock-stack"]');
    assert.ok(stack, '★ 有 goal-dock-stack 那条规则');
    assert.equal(cssValue(stack, 'grid-column'), '1 / -1', '★★ 跨全部三列（不占任何一列）');
    assert.equal(cssValue(stack, 'grid-row'), '2', '★★ 坐在第二行（独占一整行）');
    assert.equal(cssValue(stack, 'display'), 'flex', '★ 里面上下叠');
    assert.equal(cssValue(stack, 'flex-direction'), 'column', '★ 上下叠');
    assert.equal(cssValue(stack, 'min-width'), '0', '★★ min-width:0（长文本不许把三列撑宽）');
    assert.equal(
        cssValue(stack, 'gap'),
        '8px',
        '★★ 那一格的 gap:8px（告警条与引导卡之间的那 8px 间距就由它提供）',
    );

    // ── ② 引导卡自己**不再写 grid 定位**（占行是外层那一格的活）──
    const card = cssRule(css, '.gb-dock-row-v2 [data-role="onboarding-card"]');
    assert.ok(card, '★ 有引导卡那条规则');
    assert.equal(cssValue(card, 'grid-column'), null, '★★ 引导卡自己不再写 grid-column');
    assert.equal(cssValue(card, 'grid-row'), null, '★★ 引导卡自己不再写 grid-row');
    assert.equal(
        cssValue(card, 'width'),
        '100%',
        '★★ 引导卡满宽（外层是 flex 列 ⇒ 默认 align-items:stretch ⇒ 交叉轴本来就拉满；这条是显式兜底）',
    );
    assert.equal(
        cssValue(card, 'margin'),
        '0',
        '★★ 引导卡自带 margin:0（间距统一交给外层那一格的 gap:8px，否则叠成 16px、底下还多 8px 死空间）',
    );
    // ★ 告警条也不许自带 margin（否则它与引导卡之间的 8px 会叠成 16px）。
    const banner = cssRule(css, '.gb-interrupt-banner');
    assert.ok(banner, '★ 有告警条那条规则');
    assert.equal(
        cssValue(banner, 'margin'),
        '0',
        '★★ 告警条 margin:0（间距由外层那一格的 gap:8px 提供）',
    );

    // ── ③ 三列定义与第三行（抽屉那行 0px）一个字没动 ──
    const grid = cssRule(css, '.gb-dock-row-v2');
    assert.equal(
        cssValue(grid, 'grid-template-columns'),
        'minmax(0,auto) minmax(0,1fr) auto',
        '★★ 三列定义没动',
    );
    assert.equal(cssValue(grid, 'grid-template-rows'), 'auto auto 0px', '★★ 三行定义没动');

    // ── ④ 零定位（用户明确否过浮动 / portal / 固定定位）──
    assert.doesNotMatch(
        css,
        /position\s*:\s*(fixed|absolute|sticky)/,
        '★★ 不许 fixed / absolute / sticky 定位',
    );
});
