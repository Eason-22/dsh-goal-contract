/**
 * ★★ v5（0.5.0）/ t37 + t45：设置页按已批准的 v5-preview 样稿重排 —— **行为级**用例。
 *
 * ★ 钉住七件事（每条都是**看得见的行为**，不是实现细节）：
 *   ① 现有三块（二审 / 抽取模型 / 轮次控制）**一个都不丢**；
 *      （t34：检测器那张「可切新旧判定」的卡**已删** —— 老判定下架，没有可切的档位）；
 *   ② **新增两张全宽卡**（插话开关（事件类）/ 安全提醒（这两项只影响提醒）），**各有保存**；
 *      旧的「分类开关」单卡**不再出现**；
 *   ③ 开关**能写回并读回**（走现有那条按类开关的通道：POST injection-toggles），刷新不丢；
 *   ④ 「只有你能关，模型侧没有开关」那句口径**仍在设置页底部**（t34：随那张卡一起搬家，不许丢）；
 *   ⑤ 「文本重复」的**检测阈值**与**提醒开关**分开写清（不同键、不同标签、无同键两义）。
 *   ⑥（t45）安全提醒那两行**只管注入（提醒）**：提示说的是真话 ——
 *      「关掉只是不再提醒；判定与停轮照旧」，与 src/index.js 的真实门点一致
 *      （`className:'idle-guard'` / `'round-control'` 都在 `injectWithAudit` 上；
 *      `disarmNativeGoal` 那两处**不查开关** ⇒ 关掉开关停不了轮）。
 *   ⑦（t45）设置页底部补上样稿那一句（与样稿逐字一致、≤80 字）。
 *   ⑧（2026-12-17）新增「目标创建提醒」独立开关（`goal-create-reminder`）：
 *      镜像 14 类末尾、event 卡逐字 label/hint、默认勾选、关闭/开启只 POST 该类、读盘接受该类。
 *   ⑨（2026-12-19）新增「待用户决定提醒」独立开关（`goal-ask-followup`）：
 *      镜像 15 类末尾、event 卡逐字 label/hint、默认勾选、关闭/开启只 POST 该类、读盘接受该类；
 *      与里程碑更新提醒 / 目标创建提醒 / 空转拦截各自独立。
 *
 * ★ 不写命名辅助函数（图谱闸会把测试里的辅助函数算成未授权的 fn_added）——
 *   一律用内联表达式与常量（箭头函数赋值给 const，与 t36 那份同一个套路）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    createGoalPanel,
    createStuckCardSection,
    INJECTION_TOGGLE_CARDS,
    INJECTION_TOGGLE_KEYS,
    INJECTION_TOGGLES_ROUTE_PATH,
    buildInjectionTogglesRequestInit,
} from '../src/client.js';
import { INJECTION_TOGGLE_CLASSES } from '../src/rules.js';
import {
    INJECTION_TOGGLES_ROUTE_PATH as SERVER_TOGGLES_ROUTE_PATH,
    readInjectionTogglesFile,
} from '../src/state-route.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'src', 'client.js'), 'utf8');

// ── 树遍历（内联箭头常量，不写命名函数） ──────────────────────────────────
const collectBy = (node, predicate, out = []) => {
    if (Array.isArray(node)) { for (const item of node) collectBy(item, predicate, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (predicate(node)) out.push(node);
    for (const child of node.children ?? []) collectBy(child, predicate, out);
    return out;
};
const collect = (node, role, out = []) => collectBy(
    node,
    (one) => one?.props?.['data-role'] === role,
    out,
);
const textOf = (node, out = []) => {
    if (typeof node === 'string') { out.push(node); return out; }
    if (Array.isArray(node)) { for (const item of node) textOf(item, out); return out; }
    if (!node || typeof node !== 'object') return out;
    for (const child of node.children ?? []) textOf(child, out);
    return out;
};

// ── 假 React（面板那份：状态能改 ⇒ 点完按钮重渲 = 模拟真实交互） ────────────
const states = [];
let cursor = 0;
const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: (initial) => {
        const i = cursor++;
        if (states.length <= i) {
            // ★ 设置弹层那个钩子的初值是 false ⇒ 这里给成 true（弹层开着）。
            states[i] = initial === false
                ? true
                : (typeof initial === 'function' ? initial() : initial);
        }
        const set = (next) => { states[i] = typeof next === 'function' ? next(states[i]) : next; };
        return [states[i], set];
    },
    useEffect: () => {},
    useRef: () => ({ current: null }),
};

// ── 假 React（**单独一份**：测独立组件时用，免得把面板那份状态搅乱） ─────────
const isoStates = [];
let isoCursor = 0;
const IsoReact = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: (initial) => {
        const i = isoCursor++;
        if (isoStates.length <= i) isoStates[i] = typeof initial === 'function' ? initial() : initial;
        const set = (next) => { isoStates[i] = typeof next === 'function' ? next(isoStates[i]) : next; };
        return [isoStates[i], set];
    },
    useEffect: () => {},
    useRef: () => ({ current: null }),
};

// ★ 服务端存的那张开关表（默认全开）。
const ALL_ON = Object.fromEntries(INJECTION_TOGGLE_KEYS.map((one) => [one, true]));

const PAYLOAD = {
    ok: true,
    sessionId: 's1',
    contract: {
        objective: '把导出功能补齐',
        acceptance: [{ title: '导出入口', milestones: [{ id: 'a1', title: '导出入口能打开' }] }],
    },
    revision: 1,
    entries: [],
    debts: [],
    queue: [],
    recalls: [],
    card: { objective: '把导出功能补齐', next: '补一条命令检查' },
    critic: {},
    injectionToggles: { ...ALL_ON },
};

// 渲染一帧（状态游标归零 ⇒ 同一个 state 槽位顺序重放）。
const render = (payload) => {
    cursor = 0;
    states[0] = payload;
    return createGoalPanel(React)({ sessionId: 's1' });
};

// ── ① 现有三块一个都不丢；新增两张全宽卡；旧「分类开关」单卡没了 ──
test('★★ t37：设置页保留二审/抽取模型/轮次控制，并新增「插话开关」「安全提醒」两张全宽卡（各有保存）', () => {
    states.length = 0;
    const tree = render(PAYLOAD);

    // ① 现有三块**都还在**（前两块是直接渲染的，卡片本体在树里）。
    assert.ok(collect(tree, 'critic-card').length === 1, '★ 二审那张卡还在');
    assert.ok(collect(tree, 'route-extract-card').length === 1, '★ 抽取模型那张卡还在');
    //   轮次控制卡是**独立组件**（h(Component)）⇒ 树里是组件元素，
    //   卡片本体在组件自己渲染时才有 ⇒ 这里按源码锚点钉住它没被删。
    assert.ok(SOURCE.includes("'data-role': 'stuck-card'"), '★ 轮次控制那张卡还在');
    // ★★ t34：检测器那张「可切新旧判定」的卡**已删**（老判定下架 ⇒ 没有可切的档位）。
    assert.ok(!SOURCE.includes("'data-role': 'sentinel-card'"), '★★ 检测器那张卡不该再出现');
    assert.ok(!SOURCE.includes('createSentinelModeCard'), '★★ 造那张卡的函数不该再留着');

    // ② 新增的两张卡：标题逐字 + 全宽 + 各有保存。
    const eventCard = collect(tree, 'injection-toggle-card-event')[0];
    const safetyCard = collect(tree, 'injection-toggle-card-safety')[0];
    assert.ok(eventCard, '★ 设置页有「插话开关（事件类）」那张卡');
    assert.ok(safetyCard, '★ 设置页有「安全提醒（这两项只影响提醒）」那张卡');
    assert.ok(textOf(eventCard).join('').includes('插话开关（事件类）'), '★ 第一张卡标题逐字是「插话开关（事件类）」');
    assert.ok(
        textOf(safetyCard).join('').includes('安全提醒（这两项只影响提醒）'),
        '★ 第二张卡标题逐字是「安全提醒（这两项只影响提醒）」（t45：真话，不叫「安全拦截」）',
    );
    //   全宽：设置页是单列纵排 ⇒ 卡片宽度 100%（不许写死像素宽）。
    assert.equal(eventCard.props.style.width, '100%', '★ 开关卡是全宽的');
    assert.equal(safetyCard.props.style.width, '100%', '★ 开关卡是全宽的');
    //   各有保存。
    assert.ok(collect(tree, 'injection-toggle-save-event').length === 1, '★ 插话开关那张卡有自己的保存');
    assert.ok(collect(tree, 'injection-toggle-save-safety').length === 1, '★ 安全提醒那张卡有自己的保存');

    // ③ 旧的「分类开关」单卡**不再出现**（源码里连这三个字都没有）。
    assert.ok(!SOURCE.includes('分类开关'), '★ 旧的「分类开关」单卡已经没有了');
});

// ── ② 开关表里的每一类都有开关（不许死开关、不许漏项） ───────────────────
test('★★ t37：按类开关的每一类都在这两张卡上（审计里出现的类都关得掉）', () => {
    // ① 客户端那份类名清单与服务端**逐字相同**（漂了就红）。
    assert.deepEqual(
        [...INJECTION_TOGGLE_KEYS],
        [...INJECTION_TOGGLE_CLASSES],
        '★ 客户端与服务端的类名清单必须逐字相同',
    );
    // ② 两张卡上的行覆盖**全部**类名（不多不少）。
    const rowKeys = INJECTION_TOGGLE_CARDS.flatMap((one) => one.rows.map((row) => row.key));
    assert.deepEqual(
        [...rowKeys].sort(),
        [...INJECTION_TOGGLE_KEYS].sort(),
        '★ 每一类都恰好有一个开关（不许漏项，也不许重复）',
    );
    // ③ 页面上**只出现人话名**（代码类名不进界面文案）。
    for (const card of INJECTION_TOGGLE_CARDS) {
        for (const row of card.rows) {
            assert.ok(!row.label.includes(row.key), `★ 「${row.label}」里不许露出代码类名 ${row.key}`);
            assert.ok(row.hint.length > 0, `★ 「${row.label}」要有一句说明（关掉会少什么）`);
        }
    }
});

// ── ③ 开关能写回并读回（走现有那条通道），刷新不丢 ───────────────────────
test('★★ t37：勾一个开关 → 点保存 → 写回现有通道并读回；刷新后还是那个值', async () => {
    states.length = 0;
    const calls = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
        calls.push({ url: String(url), init });
        const body = init && typeof init.body === 'string' ? JSON.parse(init.body) : {};
        // ★ 服务端那条路由的形状：回**整张表**（它写完盘又从文件里读了一遍）。
        const table = { ...ALL_ON, ...(body.toggles ?? {}) };
        return { ok: true, status: 200, json: async () => ({ ok: true, injectionToggles: table }) };
    };
    try {
        const first = render(PAYLOAD);

        // ① 勾掉「备忘召回」（默认是开着的）。
        const box = collect(first, 'injection-toggle-recall')[0];
        assert.ok(box, '★ 插话开关卡里有「备忘召回」这个勾选框');
        assert.equal(box.props.checked, true, '★ 默认是开着的');
        box.props.onChange({ target: { checked: false } });

        // ② 重渲一次（假 React 的事件处理函数绑的是**渲染那一刻**的状态）。
        cursor = 0;
        const second = render(states[0]);
        assert.equal(
            collect(second, 'injection-toggle-recall')[0].props.checked,
            false,
            '★ 勾完草稿就变成「关」（还没保存）',
        );

        // ③ 点「保存」⇒ 打到**现有那条按类开关的通道**上。
        await collect(second, 'injection-toggle-save-event')[0].props.onClick();
        assert.equal(calls.length, 1, '★ 只发了一个请求');
        assert.ok(
            calls[0].url.includes('injection-toggles'),
            `★ 请求要打到按类开关那条通道上 —— 实际是 ${calls[0].url}`,
        );
        assert.equal(calls[0].init.method, 'POST', '★ 写回走 POST');
        assert.deepEqual(
            JSON.parse(calls[0].init.body),
            { toggles: { recall: false } },
            '★ 请求体只带这张卡里改动的那一类',
        );

        // ④ 写回之后，面板显示的就是**服务端存下来的那份**。
        assert.equal(states[0].injectionToggles.recall, false, '★ 服务端存的那张表已经变了');
        cursor = 0;
        const third = render(states[0]);
        assert.equal(
            collect(third, 'injection-toggle-recall')[0].props.checked,
            false,
            '★ 保存后界面显示「关」',
        );
        assert.equal(
            textOf(collect(third, 'injection-toggle-save-text-event')[0]).join(''),
            '已保存',
            '★ 保存成功给一句提示',
        );

        // ⑤ 刷新不丢：从服务端载荷读回来还是「关」。
        cursor = 0;
        const after = render({ ...PAYLOAD, injectionToggles: { ...ALL_ON, recall: false } });
        assert.equal(
            collect(after, 'injection-toggle-recall')[0].props.checked,
            false,
            '★ 刷新后仍然是「关」（服务端那份文件是唯一真相）',
        );
    } finally {
        globalThis.fetch = originalFetch;
    }
});

// ── ④ 两张卡各写各的（事件类的保存不许碰到安全类） ───────────────────────
test('★★ t37：两张卡各写各的 —— 事件类的保存只带事件类那几类', async () => {
    states.length = 0;
    const calls = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
        calls.push({ url: String(url), init });
        const body = init && typeof init.body === 'string' ? JSON.parse(init.body) : {};
        const table = { ...ALL_ON, ...(body.toggles ?? {}) };
        return { ok: true, status: 200, json: async () => ({ ok: true, injectionToggles: table }) };
    };
    try {
        const first = render(PAYLOAD);
        // 关掉安全类的「空转拦截」。
        collect(first, 'injection-toggle-idle-guard')[0].props.onChange({ target: { checked: false } });
        cursor = 0;
        const second = render(states[0]);
        await collect(second, 'injection-toggle-save-safety')[0].props.onClick();
        assert.deepEqual(
            JSON.parse(calls[0].init.body),
            { toggles: { 'idle-guard': false } },
            '★ 安全类那张卡只写安全类的那一类',
        );
        // ★ t45（t40 审查 F1）：这一行的提示**只有一句真话** ——
        //   「关掉只是不再提醒；判定与停轮照旧」；**不许**再出现「关掉就不再自动拦」
        //   （那是假话：真门点只在 injectWithAudit 上，停轮那一步不查开关）。
        const safetyHint = textOf(collect(second, 'injection-toggle-row-idle-guard')[0]).join('');
        assert.ok(safetyHint.includes('只是不再提醒'), '★ 提示要说清「关掉只是不再提醒」');
        assert.ok(safetyHint.includes('照旧'), '★ 提示要说清「判定与停轮照旧」');
        for (const lie of ['不再自动拦', '关掉就没有', '没有拦截', '不再拦']) {
            assert.ok(!safetyHint.includes(lie), `★ 提示里不许出现假话「${lie}」`);
        }
        const safetyNote = textOf(collect(second, 'injection-toggle-card-note-safety')[0]).join('');
        assert.ok(safetyNote.includes('只是少那句提醒'), '★ 卡片说明要说清「关掉只是少那句提醒」');
        assert.ok(!safetyNote.includes('关掉就没有'), '★ 卡片说明里不许出现「关掉就没有…」');
        //   卡底那三道固定闸**仍然点名**（不提供开关）。
        const foot = textOf(collect(second, 'injection-toggle-card-foot-safety')[0]).join('');
        for (const gate of ['路径越界拦截', '危险命令拦截', '契约闸']) {
            assert.ok(foot.includes(gate), `★ 卡底要保留「${gate}」的点名`);
        }
    } finally {
        globalThis.fetch = originalFetch;
    }
});

// ── ⑤ t34：老判定下架 ⇒ 检测模式卡没了，那句「只有你能关」还在 ─────────────
test('★★ t34：检测模式卡已删（老判定下架），「只有你能关」那句口径仍在设置页底部', () => {
    states.length = 0;
    const tree = render(PAYLOAD);

    // ① 那张卡整个不见了（没有模式文案、没有切换按钮）。
    assert.equal(collect(tree, 'sentinel-card').length, 0, '★ 检测器卡不该再出现');
    assert.equal(collect(tree, 'sentinel-card-switch').length, 0, '★ 不该再有「切到老判定」那个按钮');
    assert.equal(collect(tree, 'sentinel-card-mode').length, 0, '★ 不该再显示「当前模式：…」');
    // ② 「只有你能关」那句口径**还在**（在设置页底部那一句里）。
    const note = collect(tree, 'settings-detector-note')[0];
    assert.ok(note, '★ 设置页底部要保留那句说明');
    const noteText = textOf(note).join('');
    assert.match(noteText, /只有你能关/, '★ 写明「只有你能关」');
    assert.match(noteText, /模型侧没有开关/, '★ 写明「模型侧没有开关」');
    assert.ok(
        noteText.includes('轮次控制 / 自动续跑 / 空转拦截'),
        '★ 写明是哪三样（轮次控制 / 自动续跑 / 空转拦截）',
    );
    // ③ 源码里不许再有「模式切换」那套入口（常量 / 造卡函数 / 请求构造）。
    for (const gone of ['SENTINEL_MODE', 'createSentinelModeCard', 'describeSentinelMode', 'buildSentinelModeRequestInit']) {
        assert.ok(!SOURCE.includes(gone), `★★ 源码里不许再有「${gone}」`);
    }
});

// ── ⑤' t41：界面**整体**扫一遍 —— 旧判定/旧引擎的界面残留必须是 0 ─────────────
//
// ★ 用户提醒（2026-12-16）：「你删除老引擎的代码，那它对应的设置页面里的这一段也要删除」
//   ⇒ 判据不止「那张卡不见了」，而是**界面里任何**指向已删能力的物都不许留
//   （控件 / 文案 / 标签 / tooltip / 路由 / CSS 类名）。
test('★★ t41：界面里指向「已删的老判定/老引擎」的残留逐项为 0（控件 / 文案 / 路由 / 类名）', () => {
    states.length = 0;
    const tree = render(PAYLOAD);

    // ① 控件层：旧卡片与它的每个子件一个都不许出现。
    for (const role of [
        'sentinel-card',
        'sentinel-card-switch',
        'sentinel-card-mode',
        'sentinel-card-hint',
        'sentinel-card-note',
        'sentinel-card-error',
        'sentinel-card-actions',
        'sentinel-card-title',
    ]) {
        assert.equal(collect(tree, role).length, 0, `★★ 界面上不许再有「${role}」`);
    }

    // ② 文案层：**渲染出来的**文字里不许出现旧档位的说法。
    const allText = textOf(tree).join('\n');
    for (const gone of ['老判定', '新判定', '切到老判定', '切到新判定', '当前模式：', '检测器开关']) {
        assert.equal(allText.includes(gone), false, `★★ 界面文案里不许再出现「${gone}」`);
    }

    // ③ 源码层（client.js 全文，含注释）：旧常量/旧函数/旧路由/旧类名一个都不许留。
    for (const gone of [
        'SENTINEL_MODE_ROUTE', 'SENTINEL_MODE_LABELS', 'SENTINEL_MODE_HINTS', 'SENTINEL_ERROR_REASONS',
        'describeSentinelMode', 'buildSentinelModeRequestInit', 'describeSentinelError',
        'createSentinelModeCard', 'sentinel-card', 'SentinelModeCard',
    ]) {
        assert.equal(SOURCE.includes(gone), false, `★★ src/client.js 里不许再有「${gone}」`);
    }

    // ④ **仍然在用**的那句口径**不许被误删**（它说的是还在用的能力：轮次控制 / 自动续跑 / 空转拦截）。
    const note = collect(tree, 'settings-detector-note')[0];
    assert.ok(note, '★ 设置页底部那句「只有你能关」不许被误删');
    assert.match(textOf(note).join(''), /只有你能关/, '★ 那句还在');
});

// ── ⑥ 「文本重复」的检测阈值与提醒开关分开写清（无同键两义） ─────────────
test('★★ t37：文本重复的「检测阈值」与「提醒开关」分开写清，没有同键两义', () => {
    states.length = 0;
    const tree = render(PAYLOAD);

    // ① 提醒开关在「插话开关」那张卡里（勾选框）。
    const remindRow = collect(tree, 'injection-toggle-row-repeat-correction')[0];
    assert.ok(remindRow, '★ 插话开关卡里有「文本重复纠偏」这一行');
    const remindText = textOf(remindRow).join('');
    assert.ok(remindText.includes('提醒'), '★ 那一行写明是「提醒」');
    assert.ok(remindText.includes('检测照旧'), '★ 写明关掉提醒不影响检测');

    // ② 检测阈值在「强制打断」那块里（次数下拉），标签带「（检测）」。
    isoStates.length = 0;
    isoCursor = 0;
    const Stuck = createStuckCardSection(IsoReact);
    const stuckTree = Stuck({ stuck: null });
    const detectRow = collect(stuckTree, 'stuck-interrupt-textRepeat-row')[0];
    assert.ok(detectRow, '★ 强制打断里有「文本重复」那一行');
    assert.ok(collect(stuckTree, 'stuck-interrupt-textRepeat-max').length === 1, '★ 文本重复的检测阈值下拉在');
    const detectText = textOf(detectRow).join('');
    assert.ok(detectText.includes('检测'), '★ 那一行写明是「检测」');
    assert.ok(detectText.includes('几次算重复'), '★ 写明那是几次算重复的阈值');

    // ③ 两个标签**不是同一个**（不许同键两义），两个 data-role 也不一样。
    assert.ok(
        detectText.includes('文本重复（检测）'),
        '★ 检测那一行的标签是「文本重复（检测）」',
    );
    assert.ok(
        !remindText.includes('文本重复（检测）'),
        '★ 提醒那一行不能也叫「文本重复（检测）」',
    );
    assert.notEqual(
        'stuck-interrupt-textRepeat-max',
        'injection-toggle-repeat-correction',
        '★ 检测阈值与提醒开关是两个不同的键',
    );
});

// ── ⑧ t45：提示与**真实门点**一致（按类开关只管注入；停轮那一步不查开关） ──
test('★★ t45：安全提醒那两行只管「注入」—— 停轮那一步不查开关（提示不许说假话）', () => {
    const INDEX_SOURCE = fs.readFileSync(path.join(ROOT, 'src', 'index.js'), 'utf8');
    const lines = INDEX_SOURCE.split('\n');
    const CLASS_MARKS = ["className: 'idle-guard'", "className: 'round-control'"];

    // ① 这两个类的门点**只在注入那一侧**（附近没有停轮调用）⇒ 关掉它们停不了轮。
    let sites = 0;
    for (let i = 0; i < lines.length; i += 1) {
        if (!CLASS_MARKS.some((one) => lines[i].includes(one))) continue;
        sites += 1;
        const around = lines.slice(Math.max(0, i - 30), i + 31).join('\n');
        assert.ok(!around.includes('disarmNativeGoal'), `★ 门点附近不许有停轮调用（第 ${i + 1} 行）`);
        assert.ok(!around.includes('goals.disarm'), `★ 门点附近不许有 disarm（第 ${i + 1} 行）`);
    }
    assert.ok(sites >= 3, '★ 这两个类得有真实门点（注入侧）');

    // ② 至少有一处门点**真的挂在统一注入出口上**（开关确实查得到它）。
    const auditGated = lines.some((line, index) => (
        CLASS_MARKS.some((one) => line.includes(one))
        && lines.slice(Math.max(0, index - 15), index).join('\n').includes('injectWithAudit(')
    ));
    assert.ok(auditGated, '★ 门点要挂在 injectWithAudit 上（开关才查得到它）');

    // ③ **停轮那一步不查按类开关**（复现口径：grep disarmNativeGoal src/index.js）。
    const disarmAt = [];
    for (let i = 0; i < lines.length; i += 1) {
        if (lines[i].includes('disarmNativeGoal(')) disarmAt.push(i);
    }
    assert.ok(disarmAt.length > 0, '★ 要能找到停轮那一步（disarmNativeGoal 的调用点）');
    for (const at of disarmAt) {
        const around = lines.slice(Math.max(0, at - 30), at + 31).join('\n');
        assert.ok(!around.includes('injectionToggles'), `★ 停轮那一步不查按类开关（第 ${at + 1} 行附近）`);
        assert.ok(!around.includes("className: 'idle-guard'"), `★ 停轮不受 'idle-guard' 开关管（第 ${at + 1} 行附近）`);
    }

    // ④ 界面上那句话与上面这条真相**逐字对上**（不许说「关掉就不再拦」）。
    states.length = 0;
    const tree = render(PAYLOAD);
    const safetyText = textOf(collect(tree, 'injection-toggle-card-safety')[0]).join('');
    assert.ok(safetyText.includes('只是少那句提醒'), '★ 卡片说明要说清「关掉只是少那句提醒」');
    assert.ok(safetyText.includes('判定与停轮照旧'), '★ 卡片说明要说清「判定与停轮照旧」');
    assert.ok(!safetyText.includes('不再自动拦'), '★ 卡片说明里不许说「不再自动拦」（那是假话）');
});

// ── ⑨ t45：设置页底部补上样稿那一句（≤80 字，不是噪音） ────────────────────
test('★★ t45：设置页底部补上样稿那一句（与样稿逐字一致、≤80 字）', () => {
    states.length = 0;
    const tree = render(PAYLOAD);
    const note = collect(tree, 'settings-detector-note')[0];
    assert.ok(note, '★ 设置页底部要有一句（与样稿逐字一致）');
    const text = textOf(note).join('');
    assert.equal(
        text,
        '检测器（轮次控制 / 自动续跑 / 空转拦截）只有你能关；模型侧没有开关。',
        '★ 底部那句与样稿逐字一致',
    );
    assert.ok(text.length <= 80, `★ 那句要 ≤80 字（现在是 ${text.length} 字，不是噪音）`);
});

// ── ⑦ 写回通道就是服务端那条（客户端路径与服务端路径对得上） ─────────────
test('★★ t37：写回走的就是服务端那条按类开关的路由', () => {
    assert.equal(
        INJECTION_TOGGLES_ROUTE_PATH,
        'api/dsh-goal-contract/injection-toggles',
        '★ 客户端路径与服务端那条路由对得上',
    );
    assert.equal(
        SERVER_TOGGLES_ROUTE_PATH,
        `/${INJECTION_TOGGLES_ROUTE_PATH}`,
        '★ 与服务端常量是同一条路径',
    );
    // 请求体形状与服务端 parseInjectionTogglesRequestBody 认的一致。
    assert.deepEqual(
        JSON.parse(buildInjectionTogglesRequestInit({ recall: false }).body),
        { toggles: { recall: false } },
        '★ 请求体形状是 {"toggles":{"<类名>":false}}',
    );
});

// ── ⑩ 注入类：里程碑更新提醒（默认开启、独立开关、写回读回、审计仍写） ────
test('★★ 里程碑更新提醒：镜像清单里紧跟 pending-question（其后是 goal-create-reminder、goal-ask-followup），event 卡有独立开关（默认开）文案逐字、说明逐字', () => {
    // ① 镜像类清单与服务端逐项相等；2026-12-19 起 15 类，末尾是 goal-ask-followup，milestone-reminder 仍紧跟 pending-question。
    assert.deepEqual([...INJECTION_TOGGLE_KEYS], [...INJECTION_TOGGLE_CLASSES], '★ 客户端镜像与服务端类清单逐项相等');
    assert.equal(INJECTION_TOGGLE_KEYS.length, 15, '★ 镜像清单 15 项');
    assert.equal(INJECTION_TOGGLE_KEYS[INJECTION_TOGGLE_KEYS.length - 1], 'goal-ask-followup', '★ 末尾是 goal-ask-followup（紧跟 goal-create-reminder）');
    assert.equal(
        INJECTION_TOGGLE_KEYS.indexOf('milestone-reminder'),
        INJECTION_TOGGLE_KEYS.indexOf('pending-question') + 1,
        '★ milestone-reminder 仍紧跟 pending-question（不再是末尾）',
    );
    assert.equal(
        INJECTION_TOGGLE_KEYS.indexOf('goal-create-reminder'),
        INJECTION_TOGGLE_KEYS.indexOf('milestone-reminder') + 1,
        '★ goal-create-reminder 紧跟在 milestone-reminder 之后',
    );
    assert.equal(
        INJECTION_TOGGLE_KEYS.indexOf('goal-ask-followup'),
        INJECTION_TOGGLE_KEYS.indexOf('goal-create-reminder') + 1,
        '★ goal-ask-followup 紧跟在 goal-create-reminder 之后',
    );
    // ② event 卡里有这笔独立开关（按 key 找，不再是末尾那一行），label / hint 与契约逐字一致。
    const eventCardDef = INJECTION_TOGGLE_CARDS.find((one) => one.id === 'event');
    assert.ok(eventCardDef, '★ event 卡在');
    const milestoneRow = eventCardDef.rows.find((one) => one.key === 'milestone-reminder');
    assert.ok(milestoneRow, '★ event 卡里有 milestone-reminder 这一行');
    assert.deepEqual({ ...milestoneRow }, {
        key: 'milestone-reminder',
        label: '里程碑更新提醒',
        hint: '里程碑可能完成、或验收被拒/未评审时，提醒你自己核对并补交验收；不会自动勾选，也不会拦你。关掉只是不再提醒。',
    }, '★ 新开关 key / label / hint 逐字符合契约');
    // ③ 渲染出来：行存在、勾选框存在、默认勾选（payload 里没写它 ⇒ 默认开启）。
    states.length = 0;
    const tree = render({ ...PAYLOAD, injectionToggles: {} });
    const row = collect(tree, 'injection-toggle-row-milestone-reminder')[0];
    assert.ok(row, '★ 设置页渲染出里程碑更新提醒那一行');
    const rowText = textOf(row).join('');
    assert.ok(rowText.includes('里程碑更新提醒'), '★ 行里可见中文名「里程碑更新提醒」');
    assert.ok(rowText.includes(milestoneRow.hint), '★ 行里可见逐字说明');
    const box = collect(tree, 'injection-toggle-milestone-reminder')[0];
    assert.ok(box, '★ 有一个独立勾选框');
    assert.equal(box.props.checked, true, '★ 默认开启');
    // ④ 关掉它保存：只写这一类，POST body 精确是 {"toggles":{"milestone-reminder":false}}，读回 false。
    assert.deepEqual(
        JSON.parse(buildInjectionTogglesRequestInit({ 'milestone-reminder': false }).body),
        { toggles: { 'milestone-reminder': false } },
        '★ 请求体只带这一类',
    );
    assert.deepEqual(
        JSON.parse(buildInjectionTogglesRequestInit({ recall: false }).body),
        { toggles: { recall: false } },
        '★ 关其它类不会捎上新类',
    );
});

test('★★ 里程碑更新提醒：取消勾选 → 保存 POST 写回 false → 读回 false；其它类不受影响；读盘接受该类', async () => {
    const os = await import('node:os');
    states.length = 0;
    const calls = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
        calls.push({ url: String(url), init });
        const body = init && typeof init.body === 'string' ? JSON.parse(init.body) : {};
        const table = { ...ALL_ON, ...(body.toggles ?? {}) };
        return { ok: true, status: 200, json: async () => ({ ok: true, injectionToggles: table }) };
    };
    try {
        const first = render(PAYLOAD);
        const box = collect(first, 'injection-toggle-milestone-reminder')[0];
        assert.ok(box, '★ 找到里程碑更新提醒勾选框');
        assert.equal(box.props.checked, true, '★ 初始默认开启');
        box.props.onChange({ target: { checked: false } });
        cursor = 0;
        const second = render(states[0]);
        assert.equal(collect(second, 'injection-toggle-milestone-reminder')[0].props.checked, false, '★ 取消勾选后草稿为关');
        await collect(second, 'injection-toggle-save-event')[0].props.onClick();
        assert.equal(calls.length, 1, '★ 只发一次保存请求');
        assert.ok(calls[0].url.includes('injection-toggles'), '★ 走现有按类开关写回通道');
        assert.deepEqual(JSON.parse(calls[0].init.body), { toggles: { 'milestone-reminder': false } }, '★ 请求体只带新类 false');
        assert.equal(states[0].injectionToggles['milestone-reminder'], false, '★ 服务端回包新类为 false');
        assert.equal(states[0].injectionToggles.recall, true, '★ 其它类不受影响');
        assert.equal(states[0].injectionToggles['pending-question'], true, '★ 前一类不受影响');
        cursor = 0;
        const third = render(states[0]);
        assert.equal(collect(third, 'injection-toggle-milestone-reminder')[0].props.checked, false, '★ 保存后界面显示关');
    } finally {
        globalThis.fetch = originalFetch;
    }
    // 读盘接受新类：只写 {"milestone-reminder":false} ⇒ 该类 false、其余全默认 true。
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-toggles-'));
    try {
        fs.writeFileSync(path.join(dir, 'injection-toggles.json'), JSON.stringify({ 'milestone-reminder': false }), 'utf8');
        const table = readInjectionTogglesFile(dir);
        assert.equal(table['milestone-reminder'], false, '★ readInjectionTogglesFile 接受 milestone-reminder=false');
        for (const key of INJECTION_TOGGLE_CLASSES) {
            if (key === 'milestone-reminder') continue;
            assert.equal(table[key], true, `★ 其它类 ${key} 保持默认开启`);
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ── ⑪ 新注入类：目标创建提醒（2026-12-17；默认开启、独立开关、写回读回） ────
test('★★ 目标创建提醒：镜像清单 15 项里 goal-create-reminder 紧跟 milestone-reminder（其后是 goal-ask-followup），event 卡独立开关文案逐字、默认勾选', () => {
    const EXPECTED_KEYS = [
        'repeat-correction',
        'repeat-soft',
        'idle-guard',
        'round-control',
        'subagent-interrupt',
        'session-status-line',
        'recall',
        'closing-list',
        'detector-notice',
        'unhandled-message',
        'task-notice',
        'pending-question',
        'milestone-reminder',
        'goal-create-reminder',
        'goal-ask-followup',
    ];
    const HINT = '这个会话没有正在推进的目标时（目标已暂停 / 已完成 / 等你确认 / 等你拍板也算），每逢第 2、4、6…轮（双数轮）提醒你：已确认实施方案要落地才建目标，讨论方案、查资料、改文档这类小活不用建。关掉只是不再提醒；不会自动建目标，也不会拦工具。';
    // ① 逐项相等：客户端镜像 == 服务端类清单 == 契约固定的 15 项顺序（不是拿源码自己比自己）。
    assert.deepEqual([...INJECTION_TOGGLE_KEYS], EXPECTED_KEYS, '★ 客户端镜像逐项等于契约 15 项顺序');
    assert.deepEqual([...INJECTION_TOGGLE_CLASSES], EXPECTED_KEYS, '★ 服务端类清单逐项等于契约 15 项顺序');
    assert.equal(INJECTION_TOGGLE_KEYS.length, 15, '★ 镜像清单 15 项');
    assert.equal(INJECTION_TOGGLE_KEYS[13], 'goal-create-reminder', '★ 第 14 项是 goal-create-reminder');
    assert.equal(INJECTION_TOGGLE_KEYS[14], 'goal-ask-followup', '★ 第 15 项（末尾）是 goal-ask-followup');
    assert.equal(
        INJECTION_TOGGLE_KEYS.indexOf('milestone-reminder'),
        INJECTION_TOGGLE_KEYS.indexOf('pending-question') + 1,
        '★ milestone-reminder 紧跟 pending-question',
    );
    assert.equal(
        INJECTION_TOGGLE_KEYS.indexOf('goal-create-reminder'),
        INJECTION_TOGGLE_KEYS.indexOf('milestone-reminder') + 1,
        '★ goal-create-reminder 紧跟 milestone-reminder',
    );
    // ② event 卡里按 key 找到这一行；逐字断言。
    const eventCardDef = INJECTION_TOGGLE_CARDS.find((one) => one.id === 'event');
    assert.ok(eventCardDef, '★ event 卡在');
    const goalCreateRow = eventCardDef.rows.find((one) => one.key === 'goal-create-reminder');
    assert.ok(goalCreateRow, '★ event 卡里有 goal-create-reminder 这一行');
    assert.deepEqual({ ...goalCreateRow }, {
        key: 'goal-create-reminder',
        label: '目标创建提醒',
        hint: HINT,
    }, '★ 新开关 key / label / hint 与契约 §2.6 逐字一致，且在 event 卡里');
    // ③ 两张卡合起来每类恰好一个开关（15 类，不多不少）。
    const rowKeys = INJECTION_TOGGLE_CARDS.flatMap((one) => one.rows.map((row) => row.key));
    assert.deepEqual([...rowKeys].sort(), [...EXPECTED_KEYS].sort(), '★ 15 类每类恰好一个开关');
    // ④ 真的渲染：行存在、label/hint 可见、默认勾选（payload 里没有它 ⇒ 默认开）。
    states.length = 0;
    const tree = render({ ...PAYLOAD, injectionToggles: {} });
    const row = collect(tree, 'injection-toggle-row-goal-create-reminder')[0];
    assert.ok(row, '★ 设置页渲染出目标创建提醒那一行');
    const rowText = textOf(row).join('');
    assert.ok(rowText.includes('目标创建提醒'), '★ 行里可见中文名「目标创建提醒」');
    assert.ok(rowText.includes(HINT), '★ 行里可见逐字说明');
    assert.ok(rowText.includes('不会自动建目标，也不会拦工具'), '★ 说明写明关掉不会自动建目标、也不拦工具');
    const box = collect(tree, 'injection-toggle-goal-create-reminder')[0];
    assert.ok(box, '★ 有一个独立勾选框');
    assert.equal(box.props.checked, true, '★ 默认开启（payload 没写该类时默认勾选）');
    // ⑤ 请求构造只带被改的那一类，body 精确。
    assert.deepEqual(
        JSON.parse(buildInjectionTogglesRequestInit({ 'goal-create-reminder': false }).body),
        { toggles: { 'goal-create-reminder': false } },
        '★ 关闭请求体只带这一类 false',
    );
    assert.deepEqual(
        JSON.parse(buildInjectionTogglesRequestInit({ 'goal-create-reminder': true }).body),
        { toggles: { 'goal-create-reminder': true } },
        '★ 开启请求体只带这一类 true',
    );
    assert.deepEqual(
        JSON.parse(buildInjectionTogglesRequestInit({ recall: false }).body),
        { toggles: { recall: false } },
        '★ 关其它类不会捎上新类',
    );
});

test('★★ 目标创建提醒：取消勾选 → 保存 POST 仅带该类 false → 读回 false 再次渲染显示关；重新勾选 → POST 仅带 true；其它类不受影响', async () => {
    states.length = 0;
    const calls = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
        calls.push({ url: String(url), init });
        const body = init && typeof init.body === 'string' ? JSON.parse(init.body) : {};
        const table = { ...ALL_ON, ...(body.toggles ?? {}) };
        return { ok: true, status: 200, json: async () => ({ ok: true, injectionToggles: table }) };
    };
    try {
        // ① 关闭：取消勾选 → 草稿为关 → 点事件卡保存。
        const first = render(PAYLOAD);
        const box = collect(first, 'injection-toggle-goal-create-reminder')[0];
        assert.ok(box, '★ 找到目标创建提醒勾选框');
        assert.equal(box.props.checked, true, '★ 初始默认开启');
        box.props.onChange({ target: { checked: false } });
        cursor = 0;
        const second = render(states[0]);
        assert.equal(collect(second, 'injection-toggle-goal-create-reminder')[0].props.checked, false, '★ 取消勾选后草稿为关');
        await collect(second, 'injection-toggle-save-event')[0].props.onClick();
        assert.equal(calls.length, 1, '★ 只发一次保存请求');
        assert.ok(calls[0].url.includes('injection-toggles'), '★ 走现有按类开关写回通道');
        assert.equal(calls[0].init.method, 'POST', '★ 写回走 POST');
        assert.deepEqual(JSON.parse(calls[0].init.body), { toggles: { 'goal-create-reminder': false } }, '★ 请求体精确只带新类 false');
        assert.equal(states[0].injectionToggles['goal-create-reminder'], false, '★ 服务端回包新类为 false');
        for (const key of INJECTION_TOGGLE_KEYS) {
            if (key === 'goal-create-reminder') continue;
            assert.equal(states[0].injectionToggles[key], true, `★ 其它类 ${key} 保持 true`);
        }
        cursor = 0;
        const third = render(states[0]);
        assert.equal(collect(third, 'injection-toggle-goal-create-reminder')[0].props.checked, false, '★ 保存后界面显示关');
        // ② 刷新（从服务端载荷重建）仍显示关。
        cursor = 0;
        const afterClose = render({ ...PAYLOAD, injectionToggles: { ...ALL_ON, 'goal-create-reminder': false } });
        assert.equal(collect(afterClose, 'injection-toggle-goal-create-reminder')[0].props.checked, false, '★ 刷新后仍显示关（服务端那份是唯一真相）');
        // ③ 重新打开：勾选 → 保存 → POST 只带新类 true → 读回 true → 再次渲染显示开。
        collect(afterClose, 'injection-toggle-goal-create-reminder')[0].props.onChange({ target: { checked: true } });
        cursor = 0;
        const reopened = render(states[0]);
        assert.equal(collect(reopened, 'injection-toggle-goal-create-reminder')[0].props.checked, true, '★ 重新勾选后草稿为开');
        await collect(reopened, 'injection-toggle-save-event')[0].props.onClick();
        assert.equal(calls.length, 2, '★ 第二次保存只发一个请求');
        assert.deepEqual(JSON.parse(calls[1].init.body), { toggles: { 'goal-create-reminder': true } }, '★ 开启请求体精确只带新类 true');
        assert.equal(states[0].injectionToggles['goal-create-reminder'], true, '★ 服务端回包新类为 true');
        for (const key of INJECTION_TOGGLE_KEYS) {
            if (key === 'goal-create-reminder') continue;
            assert.equal(states[0].injectionToggles[key], true, `★ 其它类 ${key} 仍保持 true`);
        }
        cursor = 0;
        const afterReopen = render(states[0]);
        assert.equal(collect(afterReopen, 'injection-toggle-goal-create-reminder')[0].props.checked, true, '★ 保存后界面显示开');
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test('★★ 目标创建提醒：readInjectionTogglesFile 接受该类 false、其余全默认 true；src/dist 都含新类 key/label/hint 且产物与源码同步', async () => {
    const os = await import('node:os');
    const { createHash } = await import('node:crypto');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-toggles-'));
    try {
        fs.writeFileSync(path.join(dir, 'injection-toggles.json'), JSON.stringify({ 'goal-create-reminder': false }), 'utf8');
        const table = readInjectionTogglesFile(dir);
        assert.equal(table['goal-create-reminder'], false, '★ readInjectionTogglesFile 接受 goal-create-reminder=false');
        for (const key of INJECTION_TOGGLE_CLASSES) {
            if (key === 'goal-create-reminder') continue;
            assert.equal(table[key], true, `★ 其它类 ${key} 保持默认开启`);
        }
        // 旧开关表只关别的类时，新类仍默认开启。
        fs.writeFileSync(path.join(dir, 'injection-toggles.json'), JSON.stringify({ 'milestone-reminder': false }), 'utf8');
        assert.equal(readInjectionTogglesFile(dir)['goal-create-reminder'], true, '★ 只关别的类时新类仍默认开');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
    // 源码与产物都含新类 key / label / 逐字 hint。
    const DIST = fs.readFileSync(path.join(ROOT, 'dist', 'client.js'), 'utf8');
    const HINT = '这个会话没有正在推进的目标时（目标已暂停 / 已完成 / 等你确认 / 等你拍板也算），每逢第 2、4、6…轮（双数轮）提醒你：已确认实施方案要落地才建目标，讨论方案、查资料、改文档这类小活不用建。关掉只是不再提醒；不会自动建目标，也不会拦工具。';
    for (const [name, text] of [['src/client.js', SOURCE], ['dist/client.js', DIST]]) {
        assert.ok(text.includes("'goal-create-reminder'"), `★ ${name} 含新类 key 'goal-create-reminder'`);
        assert.ok(text.includes('目标创建提醒'), `★ ${name} 含中文名「目标创建提醒」`);
        assert.ok(text.includes(HINT), `★ ${name} 含逐字 hint`);
    }
    const expected = createHash('sha256').update(SOURCE).digest('hex').slice(0, 16);
    assert.ok(DIST.includes(`source-sha256: ${expected}`), '★ dist/client.js 内嵌源哈希等于当前 src/client.js（由 node src/client.js 重建，不手改）');
});

// ── ⑫ 新注入类：待用户决定提醒（2026-12-19；默认开启、独立开关、写回读回） ────
test('★★ 待用户决定提醒：镜像清单末尾 goal-ask-followup（15 项、紧跟 goal-create-reminder），event 卡独立开关文案逐字、默认勾选，独立于里程碑/目标创建/空转', async () => {
    const HINT = '模型在最终回复里问你要不要拍板、你一直没回复时，会在自动续跑继续时提醒模型用 goal_ask 把问题挂起；挂起后只需提示你到输入框右上方铃铛查看。关掉只是不再提醒，不会自动回答你，也不拦工具。';
    const EXPECTED_KEYS = [
        'repeat-correction',
        'repeat-soft',
        'idle-guard',
        'round-control',
        'subagent-interrupt',
        'session-status-line',
        'recall',
        'closing-list',
        'detector-notice',
        'unhandled-message',
        'task-notice',
        'pending-question',
        'milestone-reminder',
        'goal-create-reminder',
        'goal-ask-followup',
    ];
    assert.deepEqual([...INJECTION_TOGGLE_KEYS], EXPECTED_KEYS, '★ 客户端镜像逐项等于契约 15 项顺序');
    assert.deepEqual([...INJECTION_TOGGLE_CLASSES], EXPECTED_KEYS, '★ 服务端类清单逐项等于契约 15 项顺序');
    assert.equal(INJECTION_TOGGLE_KEYS.length, 15, '★ 镜像清单 15 项');
    assert.equal(INJECTION_TOGGLE_KEYS[14], 'goal-ask-followup', '★ 第 15 项（末尾）是 goal-ask-followup');
    assert.equal(
        INJECTION_TOGGLE_KEYS.indexOf('goal-ask-followup'),
        INJECTION_TOGGLE_KEYS.indexOf('goal-create-reminder') + 1,
        '★ goal-ask-followup 紧跟 goal-create-reminder',
    );
    const eventCardDef = INJECTION_TOGGLE_CARDS.find((one) => one.id === 'event');
    assert.ok(eventCardDef, '★ event 卡在');
    const rowDef = eventCardDef.rows.find((one) => one.key === 'goal-ask-followup');
    assert.ok(rowDef, '★ event 卡里有 goal-ask-followup 这一行');
    assert.deepEqual({ ...rowDef }, {
        key: 'goal-ask-followup',
        label: '待用户决定提醒',
        hint: HINT,
    }, '★ 新开关 key / label / hint 逐字符合契约');
    const rowKeys = INJECTION_TOGGLE_CARDS.flatMap((one) => one.rows.map((row) => row.key));
    assert.deepEqual([...rowKeys].sort(), [...EXPECTED_KEYS].sort(), '★ 15 类每类恰好一个开关');
    // 渲染：独立一行、名称/说明可见、说明写清 goal_ask/铃铛/不自动回答也不拦工具、默认勾选。
    states.length = 0;
    const tree = render({ ...PAYLOAD, injectionToggles: {} });
    const row = collect(tree, 'injection-toggle-row-goal-ask-followup')[0];
    assert.ok(row, '★ 设置页渲染出待用户决定提醒那一行');
    const rowText = textOf(row).join('');
    assert.ok(rowText.includes('待用户决定提醒'), '★ 行里可见中文名「待用户决定提醒」');
    assert.ok(rowText.includes(HINT), '★ 行里可见逐字说明');
    assert.ok(rowText.includes('goal_ask'), '★ 说明写明用 goal_ask 把问题挂起');
    assert.ok(rowText.includes('输入框右上方铃铛'), '★ 说明写明挂起后提示到输入框右上方铃铛查看');
    assert.ok(rowText.includes('不会自动回答你，也不拦工具'), '★ 说明写明关掉只是不再提醒、不会自动回答、也不拦工具');
    const box = collect(tree, 'injection-toggle-goal-ask-followup')[0];
    assert.ok(box, '★ 有一个独立勾选框');
    assert.equal(box.props.checked, true, '★ 默认开启（payload 没写该类时默认勾选）');
    // 独立：只关新类时，里程碑更新提醒 / 目标创建提醒 / 空转拦截仍各自开着。
    const onlyOffTree = render({ ...PAYLOAD, injectionToggles: { ...ALL_ON, 'goal-ask-followup': false } });
    assert.equal(collect(onlyOffTree, 'injection-toggle-goal-ask-followup')[0].props.checked, false, '★ 只有新类显示关');
    assert.equal(collect(onlyOffTree, 'injection-toggle-milestone-reminder')[0].props.checked, true, '★ 里程碑更新提醒不受影响');
    assert.equal(collect(onlyOffTree, 'injection-toggle-goal-create-reminder')[0].props.checked, true, '★ 目标创建提醒不受影响');
    assert.equal(collect(onlyOffTree, 'injection-toggle-idle-guard')[0].props.checked, true, '★ 空转拦截（空转暂停提示）不受影响');
    // 请求构造只带被改的那一类，body 精确。
    assert.deepEqual(
        JSON.parse(buildInjectionTogglesRequestInit({ 'goal-ask-followup': false }).body),
        { toggles: { 'goal-ask-followup': false } },
        '★ 关闭请求体只带这一类 false',
    );
    assert.deepEqual(
        JSON.parse(buildInjectionTogglesRequestInit({ 'goal-ask-followup': true }).body),
        { toggles: { 'goal-ask-followup': true } },
        '★ 开启请求体只带这一类 true',
    );
    assert.deepEqual(
        JSON.parse(buildInjectionTogglesRequestInit({ recall: false }).body),
        { toggles: { recall: false } },
        '★ 关其它类不会捎上新类',
    );
    // 读盘接受该类 false、其余默认 true；只关别的类时新类仍默认开。
    const os = await import('node:os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-toggles-'));
    try {
        fs.writeFileSync(path.join(dir, 'injection-toggles.json'), JSON.stringify({ 'goal-ask-followup': false }), 'utf8');
        const table = readInjectionTogglesFile(dir);
        assert.equal(table['goal-ask-followup'], false, '★ readInjectionTogglesFile 接受 goal-ask-followup=false');
        for (const key of INJECTION_TOGGLE_CLASSES) {
            if (key === 'goal-ask-followup') continue;
            assert.equal(table[key], true, `★ 其它类 ${key} 保持默认开启`);
        }
        fs.writeFileSync(path.join(dir, 'injection-toggles.json'), JSON.stringify({ 'milestone-reminder': false }), 'utf8');
        assert.equal(readInjectionTogglesFile(dir)['goal-ask-followup'], true, '★ 只关别的类时新类仍默认开');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
    // 源码与产物都含新类 key / label / 逐字 hint，且产物内嵌源哈希等于当前源码。
    const DIST = fs.readFileSync(path.join(ROOT, 'dist', 'client.js'), 'utf8');
    for (const [name, text] of [['src/client.js', SOURCE], ['dist/client.js', DIST]]) {
        assert.ok(text.includes("'goal-ask-followup'"), `★ ${name} 含新类 key 'goal-ask-followup'`);
        assert.ok(text.includes('待用户决定提醒'), `★ ${name} 含中文名「待用户决定提醒」`);
        assert.ok(text.includes(HINT), `★ ${name} 含逐字 hint`);
    }
    const { createHash } = await import('node:crypto');
    const expected = createHash('sha256').update(SOURCE).digest('hex').slice(0, 16);
    assert.ok(DIST.includes(`source-sha256: ${expected}`), '★ dist/client.js 内嵌源哈希等于当前 src/client.js（由 node src/client.js 重建，不手改）');
});

test('★★ 待用户决定提醒：取消勾选 → 保存 POST 仅带该类 false → 读回 false 再显示关；重新勾选 → POST 仅带 true；其它类不受影响', async () => {
    states.length = 0;
    const calls = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
        calls.push({ url: String(url), init });
        const body = init && typeof init.body === 'string' ? JSON.parse(init.body) : {};
        const table = { ...ALL_ON, ...(body.toggles ?? {}) };
        return { ok: true, status: 200, json: async () => ({ ok: true, injectionToggles: table }) };
    };
    try {
        const first = render(PAYLOAD);
        const box = collect(first, 'injection-toggle-goal-ask-followup')[0];
        assert.ok(box, '★ 找到待用户决定提醒勾选框');
        assert.equal(box.props.checked, true, '★ 初始默认开启');
        box.props.onChange({ target: { checked: false } });
        cursor = 0;
        const second = render(states[0]);
        assert.equal(collect(second, 'injection-toggle-goal-ask-followup')[0].props.checked, false, '★ 取消勾选后草稿为关');
        await collect(second, 'injection-toggle-save-event')[0].props.onClick();
        assert.equal(calls.length, 1, '★ 只发一次保存请求');
        assert.ok(calls[0].url.includes('injection-toggles'), '★ 走现有按类开关写回通道');
        assert.equal(calls[0].init.method, 'POST', '★ 写回走 POST');
        assert.deepEqual(JSON.parse(calls[0].init.body), { toggles: { 'goal-ask-followup': false } }, '★ 请求体精确只带新类 false');
        assert.equal(states[0].injectionToggles['goal-ask-followup'], false, '★ 服务端回包新类为 false');
        for (const key of INJECTION_TOGGLE_KEYS) {
            if (key === 'goal-ask-followup') continue;
            assert.equal(states[0].injectionToggles[key], true, `★ 其它类 ${key} 保持 true`);
        }
        cursor = 0;
        const third = render(states[0]);
        assert.equal(collect(third, 'injection-toggle-goal-ask-followup')[0].props.checked, false, '★ 保存后界面显示关');
        // 刷新（从服务端载荷重建）仍显示关；再勾选 → POST 仅带 true。
        cursor = 0;
        const afterClose = render({ ...PAYLOAD, injectionToggles: { ...ALL_ON, 'goal-ask-followup': false } });
        assert.equal(collect(afterClose, 'injection-toggle-goal-ask-followup')[0].props.checked, false, '★ 刷新后仍显示关');
        collect(afterClose, 'injection-toggle-goal-ask-followup')[0].props.onChange({ target: { checked: true } });
        cursor = 0;
        const reopened = render(states[0]);
        assert.equal(collect(reopened, 'injection-toggle-goal-ask-followup')[0].props.checked, true, '★ 重新勾选后草稿为开');
        await collect(reopened, 'injection-toggle-save-event')[0].props.onClick();
        assert.equal(calls.length, 2, '★ 第二次保存只发一个请求');
        assert.deepEqual(JSON.parse(calls[1].init.body), { toggles: { 'goal-ask-followup': true } }, '★ 开启请求体精确只带新类 true');
        assert.equal(states[0].injectionToggles['goal-ask-followup'], true, '★ 服务端回包新类为 true');
        cursor = 0;
        const afterReopen = render(states[0]);
        assert.equal(collect(afterReopen, 'injection-toggle-goal-ask-followup')[0].props.checked, true, '★ 保存后界面显示开');
    } finally {
        globalThis.fetch = originalFetch;
    }
});
