/**
 * task-177：首次引导卡**从「目标追踪」面板搬到输入框上方那一行**（用户拍板）。
 *
 * ★★ task-178：用户又拍板「卡片上不做任何跳转，只留一个『我知道了』」——
 *   下面 ③ ④ 两条**改成了「不许再有跳转」**（旧的那两套带路动作已删干净）。
 *
 * 覆盖五件事：
 *   ① **位置**：面板里不再渲染它、dock 行里渲染它（且那一行仍是三段、三段宽度没动）；
 *   ② **那一个按钮写「已看过」**，点过之后不再出现；
 *   ③ **不做任何跳转**：卡片上没有路径提示、没有带路动作；
 *   ④ **源码里搜不到**那套跳转逻辑（模块级桥接 / 路径提示 / 高亮）；
 *   ⑤ **不挡干活 + 零定位**：没有 autoFocus / preventDefault / fixed|absolute|sticky，
 *      也没有新增任何插槽注册。
 *
 * ★ 假 React 的用法照抄 test/client-onboarding-hints.test.mjs：
 *   状态按钩子顺序喂进去，setter 记下来好断言。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    GOAL_CONTRACT_CSS,
    ONBOARDING_ACK_LABEL,
    ONBOARDING_BODY,
    ONBOARDING_ROUTE_PATH,
    ONBOARDING_TITLE,
    STATE_ROUTE_PATH,
    createGoalDockRowEntry,
    createGoalPanel,
    createOnboardingDockEntry,
    isOnboardingSeenLocally,
    registerGoalContract,
    resetOnboardingSeenLocally,
} from '../src/client.js';

/* ── 假 React（状态按钩子顺序喂；setter 会重渲染） ─────────────────────────── */

const makeReact = (preset = []) => {
    let cursor = 0;
    // ★ 预设的状态按钩子顺序喂进去（slots[0] = 第一个 useState 的值）。
    const slots = preset.slice();
    const effects = [];
    let render = () => {};
    const react = {
        Fragment: Symbol.for('react.fragment'),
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
    return {
        react,
        effects,
        reset: () => { cursor = 0; },
        setRender: (fn) => { render = fn; },
    };
};

/** 摊平一棵假 React 树（节点 + 文字）。 */
const flattenTree = (node, out = { nodes: [], texts: [] }) => {
    if (Array.isArray(node)) {
        for (const one of node) flattenTree(one, out);
        return out;
    }
    if (typeof node === 'string' || typeof node === 'number') {
        out.texts.push(String(node));
        return out;
    }
    if (!node || typeof node !== 'object') return out;
    out.nodes.push(node);
    for (const child of node.children ?? []) flattenTree(child, out);
    return out;
};

/** 把「函数型组件」也真的调用一遍（假 React 不会自动渲染子组件）。 */
const deepRender = (node) => {
    if (Array.isArray(node)) return node.map((one) => deepRender(one));
    if (!node || typeof node !== 'object') return node;
    if (typeof node.type === 'function') return deepRender(node.type(node.props ?? {}));
    return {
        type: node.type,
        props: node.props ?? {},
        children: (node.children ?? []).map((one) => deepRender(one)),
    };
};

/* ══════════════════════════════════════════════════════════════════════════
 * ① 位置：面板里不再渲染它、dock 行里渲染它
 * ══════════════════════════════════════════════════════════════════════════ */

test('★ 引导卡搬到输入框上方那一行：面板里不再渲染它、dock 行里渲染它', () => {
    resetOnboardingSeenLocally();

    // ── ① 面板：载荷里明说「该弹」⇒ 面板里**不许**再出现这张卡 ──
    const panelSlot = [{
        contract: null,
        revision: 1,
        entries: [],
        critic: { enabled: false },
        onboarding: { shouldShow: true, seen: false, seenAt: 0 },
    }];
    const panelHarness = makeReact(panelSlot);
    const Panel = createGoalPanel(panelHarness.react);
    const panelTree = flattenTree(Panel({ sessionId: 's1' }));
    assert.equal(
        panelTree.nodes.some((one) => one.props?.['data-role'] === 'onboarding-card'),
        false,
        '★ 面板里不再渲染引导卡（用户拍板：只放输入框上方那一行）',
    );

    // ── ② dock 行：第三段（display:contents）里挂着引导入口 ⇒ 渲染出那张卡 ──
    const dockHarness = makeReact([{ shouldShow: true, seen: false, seenAt: 0 }, null]);
    const Row = createGoalDockRowEntry(dockHarness.react);
    const rowTree = Row({ sessionId: 's1' });
    assert.equal(rowTree.props['data-role'], 'goal-dock-row', '★ 那一行的容器没变');
    const segments = Array.isArray(rowTree.children) ? rowTree.children : [];
    assert.deepEqual(
        segments.map((one) => one.props?.['data-role']),
        ['goal-dock-row-sync', 'goal-dock-row-progress', 'goal-dock-row-bell'],
        '★ 三段还是三段（同步按钮 ｜ 进度条 ｜ 铃铛）—— 引导卡没挤进这三段里',
    );
    const bellSegment = segments[2];
    assert.equal(
        bellSegment.props.style?.display,
        'contents',
        '★ 铃铛那一段仍是 display:contents（它的子节点直接进那一行的网格）',
    );
    const column = bellSegment.children[0];
    assert.equal(typeof column.type, 'function', '★ 那一段里是一个组件');
    const columnOut = column.type(column.props);
    const columnKids = Array.isArray(columnOut.children) ? columnOut.children : [];
    // ★★ D-20261214-7572：告警条与引导卡现在共**同一格**（data-role=goal-dock-stack）⇒
    //   那一格是那一行网格里**独占一行**（跨全部三列、坐第二行）的那一块。
    const stackElement = columnKids.find(
        (one) => typeof one.type === 'function' && one.type.name === 'DockStack',
    );
    assert.ok(stackElement, '★ 那一段里挂着「告警条 + 引导卡」那一格（独占一行的那块）');
    dockHarness.reset();
    const stackOut = stackElement.type(stackElement.props);
    const stackKids = Array.isArray(stackOut.children) ? stackOut.children : [];
    const entryElement = stackKids.find(
        (one) => typeof one.type === 'function' && one.type.name === 'OnboardingDockEntry',
    );
    assert.ok(entryElement, '★ 那一格里有引导入口（与告警条共用的那一格）');
    dockHarness.reset();
    const entryOut = entryElement.type(entryElement.props);
    const entryKids = Array.isArray(entryOut.children) ? entryOut.children : [];
    const cardElement = entryKids[0];
    const cardOut = cardElement.type(cardElement.props);
    const cardFlat = flattenTree(cardOut);
    assert.ok(
        cardFlat.nodes.some((one) => one.props?.['data-role'] === 'onboarding-card'),
        '★ dock 行里渲染出引导卡',
    );
    assert.ok(cardFlat.texts.join('\n').includes(ONBOARDING_TITLE), '★ 标题在');
    assert.ok(cardFlat.texts.join('\n').includes(ONBOARDING_BODY), '★ 正文在');
    assert.ok(
        cardFlat.texts.join('\n').includes('用的是你的主模型') && cardFlat.texts.join('\n').includes('又慢又贵'),
        '★ 正文要说清「抽取模型用的是你的主模型、又慢又贵」',
    );
    resetOnboardingSeenLocally();
});

test('★ 引导卡在 dock 行里**独占一行**（跨全部三列、坐第二行），不挤进那三段里', () => {
    const css = GOAL_CONTRACT_CSS;
    // ★★ D-20261214-7572：占行的那一格现在是 **goal-dock-stack**（告警条与引导卡共用它）
    //   ⇒ 引导卡**自己**不再写 grid 定位（它只是那一格里的一个普通块、满宽）。
    const stackStart = css.indexOf('.gb-dock-row-v2 [data-role="goal-dock-stack"]{');
    assert.ok(stackStart >= 0, '★ 样式表里有 goal-dock-stack 那条规则（它得自己占一行）');
    const stackBlock = css.slice(stackStart, css.indexOf('}', stackStart));
    assert.match(stackBlock, /grid-column:\s*1 \/ -1/, '★ 那一格跨全部三列（不占任何一列）');
    assert.match(stackBlock, /grid-row:\s*2/, '★ 那一格坐在第二行（那一行本来就是空的）');

    // ── 引导卡自己：不再写 grid 定位（那是**网格项**的写法，搬到 flex 子项上就是死代码），
    //    但**满宽**：外层是 flex 列 ⇒ flex 容器默认 align-items:stretch ⇒ 交叉轴本来就拉满，
    //    width:100% 是显式兜底。──
    const cardStart = css.indexOf('.gb-dock-row-v2 [data-role="onboarding-card"]{');
    assert.ok(cardStart >= 0, '★ 样式表里有引导卡那条规则');
    const cardBlock = css.slice(cardStart, css.indexOf('}', cardStart));
    assert.doesNotMatch(cardBlock, /grid-column/, '★★ 引导卡自己不再写 grid 定位（占行是外层那一格的活）');
    assert.doesNotMatch(cardBlock, /grid-row/, '★★ 引导卡自己不再写 grid 定位');
    assert.match(cardBlock, /width:\s*100%/, '★★ 引导卡满宽（flex 默认 stretch 本来就拉满；这条是显式兜底）');
    assert.match(cardBlock, /margin:\s*0/, '★★ 引导卡 margin:0（间距统一交给外层那一格的 gap:8px）');

    // ★ 三列定义与第三行（抽屉那行 0px）一个字没动。
    const gridStart = css.indexOf('.gb-dock-row-v2{');
    const gridBlock = css.slice(gridStart, css.indexOf('}', gridStart));
    assert.match(gridBlock, /grid-template-columns:minmax\(0,auto\) minmax\(0,1fr\) auto/, '★ 三列定义没动');
    assert.match(gridBlock, /grid-template-rows:auto auto 0px/, '★ 三行定义没动（第三行还是抽屉那 0px）');
    // ★ 零定位（用户明确否过浮动 / portal / 固定定位）。
    assert.doesNotMatch(css, /position\s*:\s*(fixed|absolute|sticky)/, '★★ 整张样式表里不许 fixed / absolute / sticky');
});

/* ══════════════════════════════════════════════════════════════════════════
 * ② 那一个按钮写「已看过」；点过之后不再出现
 * ══════════════════════════════════════════════════════════════════════════ */

test('★ 引导卡那**一个**按钮写「已看过」（POST onboarding，不带 sessionId）；点过之后不再出现', () => {
    resetOnboardingSeenLocally();
    const calls = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (url, init) => {
        calls.push({ url: String(url), init });
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ ok: true }) });
    };
    try {
        calls.length = 0;
        resetOnboardingSeenLocally();
        const harness = makeReact([{ shouldShow: true, seen: false, seenAt: 0 }, null]);
        const Entry = createOnboardingDockEntry(harness.react);
        harness.reset();
        const entryOut = Entry({ sessionId: 's1' });
        const cardElement = (Array.isArray(entryOut.children) ? entryOut.children : [])[0];
        const cardOut = cardElement.type(cardElement.props);
        const buttons = flattenTree(cardOut).nodes.filter((one) => one.type === 'button');
        assert.equal(buttons.length, 1, '★★ 卡片上只有一个按钮');
        const button = buttons[0];
        assert.equal(button.props?.['data-role'], 'onboarding-ack', '★ 那一个按钮是「我知道了」');
        assert.ok(
            flattenTree(cardOut).texts.join('\n').includes(ONBOARDING_ACK_LABEL),
            '★ 按钮文案逐字是「我知道了」',
        );
        button.props.onClick();
        assert.equal(calls.length, 1, '★ 点了要发一次「已看过」');
        assert.equal(calls[0].url, ONBOARDING_ROUTE_PATH, '★ 走 onboarding 那条路由');
        assert.equal(calls[0].init.method, 'POST', '★ 用 POST');
        const body = JSON.parse(calls[0].init.body);
        assert.equal(
            Object.prototype.hasOwnProperty.call(body, 'sessionId'),
            false,
            '★ 请求体**不带 sessionId**（这份状态是机器级的）',
        );
        assert.equal(isOnboardingSeenLocally(), true, '★ 点过之后本地记一笔「已看过」');

        // ★ 点过之后**不再出现**（同一会话不重复弹）。
        const harness2 = makeReact([{ shouldShow: true, seen: false, seenAt: 0 }, null]);
        const Entry2 = createOnboardingDockEntry(harness2.react);
        harness2.reset();
        const entryOut2 = Entry2({ sessionId: 's1' });
        const cardElement2 = (Array.isArray(entryOut2.children) ? entryOut2.children : [])[0];
        const cardOut2 = cardElement2.type(cardElement2.props);
        assert.equal(
            flattenTree(cardOut2).nodes.some((one) => one.props?.['data-role'] === 'onboarding-card'),
            false,
            '★ 点过之后引导卡不再出现',
        );
    } finally {
        globalThis.fetch = originalFetch;
        resetOnboardingSeenLocally();
    }
});

/* ══════════════════════════════════════════════════════════════════════════
 * ③ 不做任何跳转：卡片上没有路径提示、没有带路动作
 * ══════════════════════════════════════════════════════════════════════════ */

test('★ 引导卡**不做任何跳转**：卡片上没有路径提示、没有带路动作', () => {
    resetOnboardingSeenLocally();
    const harness = makeReact([{ shouldShow: true, seen: false, seenAt: 0 }, null]);
    const Entry = createOnboardingDockEntry(harness.react);
    harness.reset();
    const entryOut = Entry({ sessionId: 's1' });
    const flat = flattenTree(entryOut);
    assert.equal(
        flat.nodes.some((one) => one.props?.['data-role'] === 'onboarding-settings-path-hint'),
        false,
        '★★ 不许再有人话路径提示（用户拍板：卡片上不做任何跳转）',
    );
    // ★ **不许**偷偷去点宿主侧栏那个设置按钮（document.querySelector 那条路不许存在）。
    const source = fs.readFileSync(
        path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'client.js'),
        'utf8',
    );
    const entryStart = source.indexOf('export function createOnboardingDockEntry');
    const entryEnd = source.indexOf('export function createBellColumnEntry');
    const entrySource = source.slice(entryStart, entryEnd);
    assert.ok(entryStart >= 0 && entryEnd > entryStart, '★ 读得到引导入口那段源码');
    assert.equal(entrySource.includes('querySelector'), false, '★★ 不许 document.querySelector 点宿主侧栏（宿主 DOM 会变，点不开到我们那一页）');
    assert.equal(entrySource.includes('settings.launcher'), false, '★★ 不许注册 settings.launcher（会顶掉宿主的账号菜单）');
    resetOnboardingSeenLocally();
});

/* ══════════════════════════════════════════════════════════════════════════
 * ④ 源码里搜不到那套跳转逻辑（模块级桥接 / 路径提示 / 高亮 / 两个旧按钮）
 * ══════════════════════════════════════════════════════════════════════════ */

test('★ 源码里**搜不到**那套跳转逻辑（模块级桥接 / 路径提示 / 高亮 / 两个旧按钮）', () => {
    const source = fs.readFileSync(
        path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'client.js'),
        'utf8',
    );
    for (const gone of [
        '现在去换',
        '晚点再说',
        'ONBOARDING_GO_LABEL',
        'ONBOARDING_LATER_LABEL',
        'setOnboardingSettingsOpener',
        'getOnboardingSettingsOpener',
        'ONBOARDING_SETTINGS_PATH_HINT',
        'route-extract-highlight',
        'onboarding-settings-path-hint',
        'openOnboardingSettings',
        'onboardingHighlight',
        'onGoToSettings',
    ]) {
        assert.equal(
            source.includes(gone),
            false,
            `★★ 源码里不许再有「${gone}」（跳转那一整套已删干净）`,
        );
    }
});

/* ══════════════════════════════════════════════════════════════════════════
 * ⑤ 不挡干活 + 零定位 + 不新增插槽注册
 * ══════════════════════════════════════════════════════════════════════════ */

test('★ 引导卡**不挡干活**（不抢焦点 / 不拦操作 / 不用定位）', () => {
    resetOnboardingSeenLocally();
    const harness = makeReact([{ shouldShow: true, seen: false, seenAt: 0 }, null]);
    const Entry = createOnboardingDockEntry(harness.react);
    harness.reset();
    const entryOut = Entry({ sessionId: 's1' });
    const cardElement = (Array.isArray(entryOut.children) ? entryOut.children : [])[0];
    const cardOut = cardElement.type(cardElement.props);
    const flat = flattenTree(cardOut);
    const json = JSON.stringify(flat.nodes.map((one) => one.props ?? {}));
    assert.equal(json.includes('autoFocus'), false, '★ 不许 autoFocus（不许抢焦点）');
    assert.equal(json.includes('onKeyDown'), false, '★ 不许挂键盘拦截');
    assert.equal(json.includes('preventDefault'), false, '★ 不许 preventDefault（不拦操作）');
    assert.equal(json.includes('fixed'), false, '★ 不许 fixed 定位');
    assert.equal(json.includes('absolute'), false, '★ 不许 absolute 定位');
    assert.equal(json.includes('sticky'), false, '★ 不许 sticky 定位');
    assert.equal(json.includes('position'), false, '★ 不许写 position（零定位铁律）');
    // ★ 按钮文案一字不改（只剩「我知道了」那一个）。
    const text = flat.texts.join('\n');
    assert.ok(text.includes(ONBOARDING_ACK_LABEL), '★ 按钮文案「我知道了」');
    resetOnboardingSeenLocally();
});

test('★ 没有新增任何插槽注册（还是页签 + 输入框上方那一行两处）', () => {
    const registrations = [];
    const injections = [];
    const ctx = {
        // ★ registerGoalContract 读的是 `ctx.slots`（不是 ctx.get）⇒ 假 ctx 得把它摆出来。
        slots: {
            inject: (slot, callback) => { injections.push(slot); callback(); },
            register: (options, component) => {
                registrations.push({ options, component });
                return () => {};
            },
        },
        locale: { register: () => {}, bind: () => () => '目标' },
        get: (name) => (name === 'slots'
            ? ctx.slots
            : (name === 'locale' ? ctx.locale : undefined)),
    };
    assert.equal(registerGoalContract(ctx, { createElement: () => null }), true);
    assert.deepEqual(
        injections,
        ['conversation.view', 'conversation.input.dock'],
        '★★ 插槽注入还是那两个（引导卡是**在已注册的那一行内部**多渲染一块，不是新注册）',
    );
    assert.equal(registrations.length, 2, '★★ 注册数还是 2（不许新增插槽注册）');
});

/* ══════════════════════════════════════════════════════════════════════════
 * ⑥ 取数：引导判据来自状态路由的 `onboarding`（投影那条路故意不带这个键）
 * ══════════════════════════════════════════════════════════════════════════ */

test('★ 引导入口从**状态路由**取 `onboarding`（不是投影）：取到 shouldShow=true 才渲染', async () => {
    resetOnboardingSeenLocally();
    const requested = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (url, init) => {
        requested.push({ url: String(url), init });
        return Promise.resolve({
            ok: true,
            status: 200,
            json: () => Promise.resolve({ onboarding: { shouldShow: true, seen: false, seenAt: 0 } }),
        });
    };
    try {
        const harness = makeReact([null, null]);
        const Entry = createOnboardingDockEntry(harness.react);
        let tree = null;
        harness.setRender(() => {
            harness.reset();
            tree = Entry({ sessionId: 's1' });
        });
        harness.reset();
        tree = Entry({ sessionId: 's1' });
        for (const fn of harness.effects) fn();
        await new Promise((resolve) => { setTimeout(resolve, 0); });

        assert.equal(requested.length >= 1, true, '★ 挂载时主动取一次数（不轮询）');
        assert.equal(requested[0].url, STATE_ROUTE_PATH, '★ 走状态路由那条路');
        const cardElement = (Array.isArray(tree.children) ? tree.children : [])[0];
        const cardOut = cardElement.type(cardElement.props);
        assert.ok(
            flattenTree(cardOut).nodes.some((one) => one.props?.['data-role'] === 'onboarding-card'),
            '★ 取到 shouldShow=true ⇒ 引导卡出现',
        );
    } finally {
        globalThis.fetch = originalFetch;
        resetOnboardingSeenLocally();
    }
});
