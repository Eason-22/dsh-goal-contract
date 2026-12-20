/**
 * settings-disabled-states：二审卡片里「控件在，但当前状态下不能用」的两种情形。
 *
 * ★★ 2026-11-28（task-44）：这两处改动的**共同病根**是 ——
 *   「控件该不该出现 / 可不可用，跟着别的状态走，但界面上不给任何交代」。
 *   于是用户看到的是「少了一个控件」或「改了没反应」，只能怀疑是自己操作错了。
 *
 *   ① 思考强度：模型不支持时**整格消失**（原来直接返回 null），
 *      下面小字却还写着「服务商 · 模型 · 思考强度」—— 说三个实际只有两个 ⇒ 用户以为少了一个。
 *      现在：**始终渲染**；不支持时 `disabled: true` + 只有一项占位 option，
 *      小字改成「服务商 · 模型（当前模型不支持思考强度）」。
 *      ★ `data-role` 不变（`critic-effort` / `critic-fallback-effort`），选择器不许跟着改。
 *   ② 轮数：`rounds` 只在「加上大模型复核」时才用得上（`critic.enabled === true`）；
 *      默认那档「只用代码核对」根本不调模型 → rounds 是**死参数**。
 *      现在：代码核对模式下 `disabled: true`，旁边写明「（仅『加上大模型复核』时生效）」。
 *      ★ **输入框不许被删掉**（用户切到大模型复核时它就有用了，删了会以为功能丢了）。
 *
 * 本文件是**渲染取证**（假 React，不起服务、不连宿主）：
 *   1. efforts 为空 → 主模型 `critic-effort` 仍渲染且 `disabled === true`
 *   2. efforts 非空 → 主模型 `critic-effort` 可选中（`disabled !== true`）
 *   3. `critic.enabled === false` → `critic-rounds` 是 `disabled`
 *   4. `critic.enabled === true`  → `critic-rounds` 可输入
 *   5. 兜底模型同样第 1、2 条
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createGoalPanel, modelOptionsOf } from '../src/client.js';

// ── 假数据：面板要一份「看起来正常」的目标状态 ────────────────────────────────
const CONTRACT = {
    objective: '做目标面板',
    allow: ['src/**', 'test/**'],
    deny: ['dist/**'],
    acceptance: ['测试通过'],
};
const ENTRIES = [
    {
        revision: 1,
        at: Date.UTC(2026, 0, 2, 3, 4, 5),
        kind: 'declare',
        from: null,
        to: CONTRACT,
        reason: '首次声明目标契约',
    },
];

/**
 * 模型清单：一个**支持**思考强度的模型 + 一个**不支持**的模型。
 * （`efforts: []` = 清单里这个模型没有思考强度档位 —— 用户实际遇到的那种。）
 */
const CATALOG = {
    providers: [
        {
            id: 'p',
            models: [
                { id: 'm-effort', name: 'M Effort', efforts: [{ id: 'high' }], defaultEffort: 'high' },
                { id: 'm-plain', name: 'M Plain', efforts: [] },
            ],
        },
    ],
};

// ── 假 React（同一套路见 test/lane-settings-cards.test.mjs）────────────────────
//   createElement 只记录结构；useEffect 不跑；useState 按**调用顺序**喂状态。
const makeReact = (states) => {
    let index = 0;
    return {
        createElement: (type, props, ...children) => ({ type, props, children }),
        useState: (initial) => {
            const value = states[index++];
            // ★ 与既有 harness 同一口径：喂不到的值 → 初值是 false 的那个钩子当 true
            //   （那是给「设置弹层开着吗」用的），其余当 undefined。
            return [value === undefined ? (initial === false ? true : undefined) : value, () => {}];
        },
        useEffect: () => {},
        useRef: () => ({ current: null }),
    };
};

/** 把一棵假 React 树摊平成节点数组（数组 children 也要摊平）。 */
const flatten = (node, out = []) => {
    if (Array.isArray(node)) {
        for (const one of node) flatten(one, out);
        return out;
    }
    if (!node || typeof node !== 'object') return out;
    out.push(node);
    for (const child of node.children ?? []) flatten(child, out);
    return out;
};

/** 在摊平的节点里按 data-role 找（找不到返回 undefined）。 */
const pick = (nodes, role) => nodes.find((one) => one?.props?.['data-role'] === role);

/** 在摊平的节点里按 data-role 找全部。 */
const pickAll = (nodes, role) => nodes.filter((one) => one?.props?.['data-role'] === role);

/** 节点下面的纯文字（拼起来）。 */
const textOf = (node, out = []) => {
    if (typeof node === 'string') { out.push(node); return out; }
    if (Array.isArray(node)) { for (const one of node) textOf(one, out); return out; }
    if (!node || typeof node !== 'object') return out;
    for (const child of node.children ?? []) textOf(child, out);
    return out;
};

/**
 * 渲染设置页里的二审卡片，返回摊平后的节点数组。
 *
 * ★ createGoalPanel 里的 useState 顺序是**固定**的，假 React 按调用顺序喂：
 *   0 state / 1 failure / 2 ledgerFilter / 3 criticOpen / 4 criticDraft /
 *   5 criticSave / 6 catalog / 7 tableWidth … 11 settingsOpen（初值 false → 喂 true ⇒ 弹层开着）。
 *   ★ 往后新挂的钩子会打乱这个顺序 —— 改 createGoalPanel 的 hook 顺序时，这条用例要一起改。
 */
const renderSettings = (critic) => {
    const options = modelOptionsOf(CATALOG);
    const states = [
        { contract: CONTRACT, revision: 2, entries: ENTRIES, critic },
        null,                                                   // failure
        'all',                                                  // ledgerFilter
        true,                                                   // criticOpen（卡片展开）
        null,                                                   // criticDraft
        '',                                                     // criticSave
        { loaded: true, options, unavailable: false, notice: '' }, // catalog
        0,                                                      // tableWidth
    ];
    const tree = createGoalPanel(makeReact(states))({ sessionId: 's1' });
    return flatten(tree);
};

/** 一份「二审开着、主模型是 m-effort」的 critic 状态（各用例按需改字段）。 */
const criticOf = (patch = {}) => ({
    enabled: true,
    provider: 'p',
    model: 'm-effort',
    reasoningEffort: 'high',
    fallback: { provider: 'p', model: 'm-effort', reasoningEffort: 'high' },
    rounds: 10,
    ...patch,
});

// ── ① 主模型不支持思考强度 → 仍然渲染，但禁用 ─────────────────────────────────
test('★ settings-disabled-states ①：主模型不支持思考强度 → 强度下拉仍渲染但禁用（不许静默消失）', () => {
    const nodes = renderSettings(criticOf({ model: 'm-plain', reasoningEffort: '' }));
    const effort = pick(nodes, 'critic-effort');
    assert.ok(effort, '★ 模型不支持思考强度时，这一格**仍然渲染**（用户不该以为少了一个控件）');
    assert.equal(effort.props.disabled, true, '★ 不支持时这个下拉是禁用的');
    // 占位 option 只有一项（不给无效选项）。
    assert.equal(effort.children.length, 1, '★ 不支持时只有一项占位 option');
    assert.match(textOf(effort).join(''), /当前模型不支持/, '★ 占位 option 写明「当前模型不支持」');
    // 小字要改口：说三个实际只有两个 ⇒ 用户以为少了一个。
    const hint = pick(nodes, 'critic-primary-hint');
    assert.ok(hint, '★ 主模型下面那行小字还在');
    assert.match(textOf(hint).join(''), /当前模型不支持思考强度/, '★ 小字写明「当前模型不支持思考强度」');
    assert.doesNotMatch(textOf(hint).join(''), /服务商 · 模型 · 思考强度/, '★ 小字不再说三个（实际只有两个）');
});

// ── ② 主模型支持思考强度 → 仍然可选（对照组，防「一刀切禁用」）──────────────
test('★ settings-disabled-states ②：主模型支持思考强度 → 强度下拉可选（对照组）', () => {
    const nodes = renderSettings(criticOf());
    const effort = pick(nodes, 'critic-effort');
    assert.ok(effort, '★ 支持时这一格照常渲染');
    assert.notEqual(effort.props.disabled, true, '★ 支持时这个下拉**不是**禁用的');
    assert.deepEqual(
        effort.children.map((child) => child.props.value),
        ['', 'high'],
        '★ 选项还是「默认」+ 清单里的强度（占位项不出现）',
    );
    const hint = pick(nodes, 'critic-primary-hint');
    assert.match(textOf(hint).join(''), /服务商 · 模型 · 思考强度/, '★ 小字照旧说三件套');
});

// ── ③ 代码核对模式 → 超时是死参数 → 置灰 + 说明 ─────────────────────────────
test('★ settings-disabled-states ③：只用代码核对 → 超时置灰（它是死参数）并写明原因', () => {
    const nodes = renderSettings(criticOf({ enabled: false }));
    const timeout = pick(nodes, 'critic-timeout');
    assert.ok(timeout, '★ 超时输入框**不许被删掉**（切到大模型复核时它就有用了）');
    assert.equal(timeout.props.disabled, true, '★ 代码核对模式下超时是死参数 → 置灰');
    const hint = pick(nodes, 'critic-timeout-hint');
    assert.ok(hint, '★ 旁边要有一句灰字说明为什么不能改');
    assert.match(textOf(hint).join(''), /仅『加上大模型复核』时生效/, '★ 灰字写明「仅『加上大模型复核』时生效」');
    // ★ 0.5.7：超时只作用于仍保留保护的轻量二审，不能再写成所有复核都会超时。
    const unit = pick(nodes, 'critic-timeout-unit');
    assert.ok(unit, '★ 超时单位说明要在');
    const unitText = textOf(unit).join('');
    assert.match(unitText, /仅软信号 \/ 越界等轻量二审/, '★ 写清超时只作用于漂移软信号 / 审批越界等轻量二审');
    assert.match(unitText, /里程碑验收员无自动超时/, '★ 写清里程碑验收员不受这个超时限制');
    assert.doesNotMatch(unitText, /单次复核最多等多久/, '★ 不再笼统说成所有复核都会超时');
});

// ── ④ 大模型复核模式 → 超时可输入（对照组）──────────────────────────────────
test('★ settings-disabled-states ④：加上大模型复核 → 超时可输入（对照组；范围说明仍只指轻量二审）', () => {
    const nodes = renderSettings(criticOf({ enabled: true }));
    const timeout = pick(nodes, 'critic-timeout');
    assert.ok(timeout, '★ 超时输入框在');
    assert.notEqual(timeout.props.disabled, true, '★ 大模型复核模式下超时**可输入**');
    assert.equal(pick(nodes, 'critic-timeout-hint'), undefined, '★ 可用时旁边不再挂那句「仅…时生效」');
    const unitText = textOf(pick(nodes, 'critic-timeout-unit')).join('');
    assert.match(unitText, /里程碑验收员无自动超时/, '★ 可输入时也明确不作用于里程碑验收员');
});

// ── ⑤ 兜底模型：同第 1、2 条 ───────────────────────────────────────────────
test('★ settings-disabled-states ⑤：兜底模型的思考强度同样「不支持 → 禁用占位 / 支持 → 可选」', () => {
    // ① 兜底模型不支持思考强度 → 仍然渲染但禁用。
    const plain = renderSettings(criticOf({
        fallback: { provider: 'p', model: 'm-plain', reasoningEffort: '' },
    }));
    const fallbackPlain = pick(plain, 'critic-fallback-effort');
    assert.ok(fallbackPlain, '★ 兜底模型不支持思考强度时，这一格**仍然渲染**');
    assert.equal(fallbackPlain.props.disabled, true, '★ 不支持时兜底强度下拉是禁用的');
    assert.equal(fallbackPlain.children.length, 1, '★ 不支持时只有一项占位 option');
    const fallbackHint = pick(plain, 'critic-fallback-hint');
    assert.match(textOf(fallbackHint).join(''), /当前模型不支持思考强度/, '★ 兜底小字也写明原因');

    // ② 兜底模型支持思考强度 → 可选（对照组）。
    const rich = renderSettings(criticOf());
    const fallbackRich = pick(rich, 'critic-fallback-effort');
    assert.ok(fallbackRich, '★ 兜底强度下拉照常渲染');
    assert.notEqual(fallbackRich.props.disabled, true, '★ 兜底支持时这个下拉**不是**禁用的');
    assert.deepEqual(
        fallbackRich.children.map((child) => child.props.value),
        ['', 'high'],
        '★ 兜底选项还是「默认」+ 清单里的强度',
    );
});
