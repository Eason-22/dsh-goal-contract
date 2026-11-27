/**
 * stuck-interrupt-options：「强制打断」三个检测器的**次数下拉**与**服务端上限**的守卫。
 *
 * ★ 为什么有这份测试（2026-11-28 真机报障）：
 *   服务端真实跑的是 `textRepeat.max = 30`（DEFAULT_STUCK_CONFIG.interrupt.textRepeat.max），
 *   但客户端 `STUCK_INTERRUPT_KINDS` 里文本重复写的是 `min:3, limit:10, max:6` ——
 *   下拉只有 3~10，夹取（同步回填 / 保存落盘）也只认 3~10。
 *   于是：真实值 30 落在区间外 → 被当成「非法」悄悄夹掉 → 界面显示的是一个
 *   「夹取后卡住的旧值」，既不是真实生效值（30），也不是默认值（6）；用户还**选不到 30**。
 *
 * ★ 这份测试守住三件事：
 *   ① 每个检测器的**默认 max 必须落在它自己的可选集合内**
 *      （有 `options` 用 `options.includes(max)`；没有的用 `min <= max <= limit`）
 *      —— 这正是那次 bug 的形状，以后能防住同类问题；
 *   ② 文本重复的档位是用户 2026-11-28 指定的 15/30/50/75/100（不是设计稿的 3~10），
 *      另外两个检测器（工具连续失败 3~10 / 循环检测 1~6）**不许动**；
 *   ③ 服务端上限 `MAX_TEXT_REPEAT_THRESHOLD >= 100` —— 否则界面选 50/75/100
 *      会被服务端钳掉，界面选对了也存不进去。
 *
 * ★ 另外顺带守「三处消费点都支持 options」：
 *   下拉生成 / 同步夹取 / 保存落盘都走 `stuckInterruptOptionValues` / `stuckInterruptAcceptsMax`，
 *   不许再出现「只认 min..limit」的旧写法。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    createStuckCardSection,
    STUCK_INTERRUPT_KINDS,
    stuckInterruptAcceptsMax,
    stuckInterruptOptionValues,
} from '../src/client.js';
import {
    DEFAULT_STUCK_CONFIG,
    MAX_TEXT_REPEAT_THRESHOLD,
} from '../src/stuck.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = fs.readFileSync(path.join(HERE, '..', 'src', 'client.js'), 'utf8');

// ── 假 React（与 lane-settings-cards.test.mjs 同一套）：只记录结构，useEffect 不跑 ──
const makeReact = () => ({
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (initial) => [initial, () => {}],
    useEffect: () => {},
});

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

/** 渲染「轮次控制」卡，返回它的节点数组。 */
const renderStuckCard = (props = {}) => {
    const Card = createStuckCardSection(makeReact());
    return flatten(Card(props));
};

/** 取某个检测器的次数下拉（select）节点。 */
const selectOf = (nodes, kind) => nodes.find((one) => one?.props?.['data-role'] === `stuck-interrupt-${kind}-max`);

/** 取某个检测器的下拉里的全部 option 的 value。 */
const optionValuesOf = (nodes, kind) => {
    const select = selectOf(nodes, kind);
    assert.ok(select, `★ ${kind} 的次数下拉在（stuck-interrupt-${kind}-max）`);
    return (select.children ?? []).map((one) => one?.props?.value);
};

const oneOf = (kind) => STUCK_INTERRUPT_KINDS.find((one) => one.kind === kind);

// ── ① 默认 max 必须落在可选集合内（这次 bug 的形状）────────────────────────────
test('★ stuck-interrupt-options ①：每个检测器的默认 max 都落在自己的可选集合内', () => {
    for (const one of STUCK_INTERRUPT_KINDS) {
        const hasOptions = Array.isArray(one.options) && one.options.length > 0;
        const inSet = hasOptions
            ? one.options.includes(one.max)
            : (one.min <= one.max && one.max <= one.limit);
        assert.ok(
            inSet,
            `★ ${one.label}（${one.kind}）的默认 max=${one.max} 必须在它的可选集合内`
            + `（${hasOptions ? `options=${JSON.stringify(one.options)}` : `min=${one.min}, limit=${one.limit}`}）`,
        );
        // 夹取函数与这条判据必须一致（不然界面会夹出另一个值）。
        assert.ok(
            stuckInterruptAcceptsMax(one, one.max),
            `★ ${one.kind}：默认 max 必须被 stuckInterruptAcceptsMax 判为合法`,
        );
    }
});

// ── ①b 服务端的默认值必须落在客户端的可选集合内（这才是那次 bug 的真形状）──────
test('★ stuck-interrupt-options ①b：服务端默认值必须在客户端的可选集合内', () => {
    for (const one of STUCK_INTERRUPT_KINDS) {
        const serverDefault = DEFAULT_STUCK_CONFIG.interrupt?.[one.kind]?.max;
        assert.ok(
            Number.isInteger(serverDefault),
            `★ ${one.kind}：服务端默认值拿不到（${serverDefault}）`,
        );
        // ★ 2026-11-28 那次就是这样坏的：服务端默认 30，客户端下拉只有 3~10
        //   → 30 落在区间外 → 被夹掉 → 界面显示一个不相干的旧值，用户还选不到 30。
        assert.ok(
            stuckInterruptAcceptsMax(one, serverDefault),
            `★ ${one.label}（${one.kind}）：服务端默认值 ${serverDefault} 必须能在客户端下拉里选到`
            + `（客户端可选集合 = ${JSON.stringify(stuckInterruptOptionValues(one))}）`,
        );
    }
});

// ── ② 文本重复 = 用户指定的 5 档；另两个不许动 ─────────────────────────────────
test('★ stuck-interrupt-options ②：文本重复是 15/30/50/75/100 五档，另两个检测器不变', () => {
    const textRepeat = oneOf('textRepeat');
    assert.deepEqual(
        textRepeat.options,
        [15, 30, 50, 75, 100],
        '★ 文本重复的次数档位是用户 2026-11-28 指定的 15/30/50/75/100',
    );
    assert.equal(textRepeat.max, 30, '★ 文本重复的默认次数是 30（与服务端默认值一致）');
    assert.equal(textRepeat.min, undefined, '★ 文本重复不再用 min/limit 连续区间');
    assert.equal(textRepeat.limit, undefined, '★ 文本重复不再用 min/limit 连续区间');

    // 对照组：另外两个检测器的范围与默认值一个字都不许动。
    assert.deepEqual(
        [oneOf('toolFail').min, oneOf('toolFail').limit, oneOf('toolFail').max],
        [3, 10, 6],
        '★ 工具连续失败仍是 3~10 / 默认 6',
    );
    assert.deepEqual(
        [oneOf('loop').min, oneOf('loop').limit, oneOf('loop').max],
        [1, 6, 3],
        '★ 循环检测仍是 1~6 / 默认 3',
    );
    assert.equal(oneOf('toolFail').options, undefined, '★ 工具连续失败没有 options');
    assert.equal(oneOf('loop').options, undefined, '★ 循环检测没有 options');
});

// ── ③ 服务端上限 ≥ 100（否则界面选 50/75/100 会被钳掉）─────────────────────────
test('★ stuck-interrupt-options ③：服务端上限 MAX_TEXT_REPEAT_THRESHOLD ≥ 100', () => {
    assert.ok(
        MAX_TEXT_REPEAT_THRESHOLD >= 100,
        `★ 文本重复的服务端上限必须 ≥ 100（现在是 ${MAX_TEXT_REPEAT_THRESHOLD}）`,
    );
    // 每一个档位都得能被服务端接受（≤ 上限）。
    for (const value of oneOf('textRepeat').options) {
        assert.ok(
            value <= MAX_TEXT_REPEAT_THRESHOLD,
            `★ 档位 ${value} 不该被服务端上限 ${MAX_TEXT_REPEAT_THRESHOLD} 钳掉`,
        );
    }
    // 默认值仍然与服务端默认配置一致（30）。
    assert.equal(
        DEFAULT_STUCK_CONFIG.interrupt.textRepeat.max,
        30,
        '★ 服务端文本重复的默认值仍是 30',
    );
});

// ── ④ 下拉渲染取证：文本重复正好 5 档，另两个仍是连续区间 ─────────────────────
test('★ stuck-interrupt-options ④：下拉渲染出来就是 5 档离散值（文本重复）', () => {
    const nodes = renderStuckCard({ stuck: null });
    assert.deepEqual(
        optionValuesOf(nodes, 'textRepeat'),
        ['15', '30', '50', '75', '100'],
        '★ 文本重复的下拉是 15/30/50/75/100 五档',
    );
    // 对照组：另外两个仍然是旧的连续区间（下拉内容不许变）。
    assert.deepEqual(
        optionValuesOf(nodes, 'toolFail'),
        ['3', '4', '5', '6', '7', '8', '9', '10'],
        '★ 工具连续失败的下拉仍是 3~10 连续区间',
    );
    assert.deepEqual(
        optionValuesOf(nodes, 'loop'),
        ['1', '2', '3', '4', '5', '6'],
        '★ 循环检测的下拉仍是 1~6 连续区间',
    );
});

// ── ⑤ 两套表达（options / min..limit）的判定口径 ──────────────────────────────
test('★ stuck-interrupt-options ⑤：夹取口径 —— 有 options 判 options，没有的判 min..limit', () => {
    const textRepeat = oneOf('textRepeat');
    const toolFail = oneOf('toolFail');

    // 有 options：五档都合法，区间里的其它数不合法（30 在旧区间里本来是「非法」的）。
    for (const value of textRepeat.options) {
        assert.ok(stuckInterruptAcceptsMax(textRepeat, value), `★ ${value} 是合法档位`);
    }
    for (const value of [3, 6, 10, 16, 20, 99]) {
        assert.ok(
            !stuckInterruptAcceptsMax(textRepeat, value),
            `★ ${value} 不在 15/30/50/75/100 里，不该被当成合法值`,
        );
    }
    // 字符串形态（面板里 select 的 value 就是字符串）也要认。
    assert.ok(stuckInterruptAcceptsMax(textRepeat, '30'), '★ 字符串 "30" 也算合法');

    // 没有 options：仍按 min..limit 区间。
    assert.ok(stuckInterruptAcceptsMax(toolFail, 3), '★ 3 在 3~10 里');
    assert.ok(stuckInterruptAcceptsMax(toolFail, 10), '★ 10 在 3~10 里');
    assert.ok(!stuckInterruptAcceptsMax(toolFail, 2), '★ 2 不在 3~10 里');
    assert.ok(!stuckInterruptAcceptsMax(toolFail, 11), '★ 11 不在 3~10 里');
    assert.ok(!stuckInterruptAcceptsMax(toolFail, 'abc'), '★ 非数字不合法');
    assert.ok(!stuckInterruptAcceptsMax(toolFail, 6.5), '★ 小数不合法');

    // 可选列表本身。
    assert.deepEqual(
        stuckInterruptOptionValues(textRepeat),
        ['15', '30', '50', '75', '100'],
        '★ 文本重复的可选列表就是那五档',
    );
    assert.deepEqual(
        stuckInterruptOptionValues(toolFail),
        ['3', '4', '5', '6', '7', '8', '9', '10'],
        '★ 没有 options 的检测器仍走 min..limit 连续生成',
    );
});

// ── ⑥ 三处消费点都支持 options（源码守卫：别再退回只认 min..limit）────────────
test('★ stuck-interrupt-options ⑥：三处消费点都走 options 口径', () => {
    // ① 下拉生成：不再有「limit - min + 1」的旧连续生成式。
    assert.ok(
        !SOURCE.includes('one.limit - one.min + 1'),
        '★ 下拉生成不许再写死 min..limit 的连续区间（要走 options）',
    );
    assert.ok(
        SOURCE.includes('...stuckInterruptOptionValues(one)'),
        '★ 下拉生成走 stuckInterruptOptionValues',
    );
    // ② 同步夹取 / ③ 保存夹取：都走 stuckInterruptAcceptsMax。
    const acceptsCalls = SOURCE.split('stuckInterruptAcceptsMax(one, max)').length - 1;
    assert.equal(
        acceptsCalls,
        2,
        `★ 同步夹取与保存夹取两处都要走 stuckInterruptAcceptsMax（现在 ${acceptsCalls} 处）`,
    );
});
