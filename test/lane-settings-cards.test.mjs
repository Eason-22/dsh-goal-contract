/**
 * lane-settings-cards：设置页「三张卡」（A 方案 · 纵向堆叠）的源码守卫 + 渲染取证。
 *
 * ★★ 2026-11-27（按设计稿收敛）：设置页从**五张卡**收敛成**三张卡** ——
 *   二审 → 抽取模型 → 轮次控制（设计稿 .work/settings-redesign-full.html:227-321，
 *   差异表 docs/settings-ui-diff.md 是这一版的**对账基准**）。
 *   「强制打断」不再是独立卡：它是「轮次控制」卡里的**第二个 zone**
 *   （三个检测器：工具连续失败 / 循环检测 / 文本重复，都在那儿）；
 *   「安全闸」卡**整张删掉**（设计稿里根本没有它）。
 *
 * ★ 本文件是**源码守卫 + 渲染取证**（不起服务、不连宿主）：
 *   ① 设置页只有**三张卡**，顺序 = 二审 → 抽取模型 → 轮次控制；
 *   ② 「轮次控制」卡里有**两个 zone**：软提示（不拦）+ 强制打断（会停，三个检测器）；
 *   ③ 三个检测器是**遍历** STUCK_INTERRUPT_KINDS 生成的（加一种只改那张表）；
 *   ④ 零定位：src/client.js 里 `position:` 计数 == 1（只剩页签栏那一处 sticky），
 *      且没有 fixed / absolute / relative；
 *   ⑤ 对照组：既有设置项（二审模型、轮次阈值）**仍然存在**，没被重排弄丢；
 *      被删掉的 sameTurn 那套（同一回合内连续失败）**确实没**了。
 *
 * ★ 零定位为什么是硬约束：本仓铁律是 src/client.js 里不许出现
 *   fixed / absolute / relative（钉在 test/panel.test.mjs:4004 与
 *   test/goal-sync-progress.test.mjs:476 两条既有断言里）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    createStuckCardSection,
    STUCK_INTERRUPT_KINDS,
} from '../src/client.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = fs.readFileSync(path.join(HERE, '..', 'src', 'client.js'), 'utf8');

// ── 假 React：createElement 只记录结构；useState 真的返回初值；useEffect 不跑 ──
//   （与 lane-ui3-dup-render.test.mjs 同一套思路，但这里要的是**初值**，
//    所以 useState 直接把 initial 返回去，不做「预置第一个」的替换。）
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

/** 渲染出来的所有 data-role。 */
const rolesOf = (nodes) => nodes.map((one) => one?.props?.['data-role']).filter(Boolean);

// ── ① 设置页只有三张卡，顺序 = 二审 → 抽取模型 → 轮次控制 ──────────────────
test('★ lane-settings-cards ①：设置页只有三张卡，顺序 = 二审 → 抽取模型 → 轮次控制', () => {
    // ① 三张卡的稳定标识都在源码里。
    for (const role of ['critic-card', 'route-extract-card', 'stuck-card']) {
        assert.ok(
            SOURCE.includes(`'data-role': '${role}'`),
            `★ 源码里要有 ${role}（设置页三张卡之一）`,
        );
    }
    // ② 被删掉的两张卡**一个都不许剩**（含渲染入口）。
    for (const role of ['stuck-hard-card', 'safety-gate-card']) {
        assert.ok(
            !SOURCE.includes(`'data-role': '${role}'`),
            `★ ${role} 已经删掉了（设计稿里没有这两张卡）`,
        );
    }
    assert.ok(!SOURCE.includes('h(HardInterruptCard'), '★ 强制打断独立卡的渲染入口已经删了');
    assert.ok(!SOURCE.includes('h(SafetyGateCard'), '★ 安全闸卡的渲染入口已经删了');
    assert.ok(
        !SOURCE.includes('createHardInterruptCardSection'),
        '★ createHardInterruptCardSection 整个工厂删了',
    );
    assert.ok(
        !SOURCE.includes('createSafetyGateCardSection'),
        '★ createSafetyGateCardSection 整个工厂删了',
    );
    // ③ 三张卡的渲染入口按设计稿的顺序排（二审 → 抽取模型 → 轮次控制）。
    const criticAt = SOURCE.indexOf('? renderCriticCard(');
    const extractAt = SOURCE.indexOf('? RouteExtractCard({');
    const stuckAt = SOURCE.indexOf('h(StuckCard, { stuck:');
    assert.ok(criticAt > 0, '★ 设置页要渲染二审卡');
    assert.ok(extractAt > 0, '★ 设置页要渲染抽取模型卡');
    assert.ok(stuckAt > 0, '★ 设置页要渲染轮次控制卡');
    assert.ok(criticAt < extractAt, '★ 二审在抽取模型之前');
    assert.ok(extractAt < stuckAt, '★ 抽取模型在轮次控制之前');
});

// ── ② 轮次控制卡：两个 zone（软提示 + 强制打断）──────────────────────────────
test('★ lane-settings-cards ②：轮次控制卡里有「软提示」与「强制打断」两个 zone', () => {
    const nodes = renderStuckCard({ stuck: null });
    const roles = rolesOf(nodes);
    // ① zone 1 · 软提示（只提醒，不拦）。
    assert.ok(roles.includes('stuck-shortfall-zone-title'), '★ 软提示 zone 有自己的标题行');
    assert.ok(roles.includes('stuck-shortfall-badge'), '★ 软提示 zone 带「不拦」标签');
    assert.ok(roles.includes('stuck-shortfall-subtitle'), '★ 软提示 zone 有副标题');
    assert.ok(roles.includes('stuck-shortfall-threshold'), '★ 软提示有次数下拉');
    // ② zone 2 · 强制打断（会停）。
    assert.ok(roles.includes('stuck-interrupt-zone-title'), '★ 强制打断 zone 有自己的标题行');
    assert.ok(roles.includes('stuck-interrupt-badge'), '★ 强制打断 zone 带「会停」标签');
    assert.ok(roles.includes('stuck-interrupt-enabled'), '★ 强制打断 zone 有总开关');
    assert.ok(roles.includes('stuck-interrupt-subtitle'), '★ 强制打断 zone 有副标题');
});

// ── ③ 三个检测器：遍历 STUCK_INTERRUPT_KINDS 生成的 ───────────────────────────
test('★ lane-settings-cards ③：三个检测器（勾选框 + 次数下拉）都在，且由清单遍历生成', () => {
    const nodes = renderStuckCard({ stuck: null });
    const roles = rolesOf(nodes);
    for (const one of STUCK_INTERRUPT_KINDS) {
        assert.ok(
            roles.includes(`stuck-interrupt-${one.kind}-enabled`),
            `★ ${one.label} 的勾选框在（stuck-interrupt-${one.kind}-enabled）`,
        );
        assert.ok(
            roles.includes(`stuck-interrupt-${one.kind}-max`),
            `★ ${one.label} 的次数下拉在（stuck-interrupt-${one.kind}-max）`,
        );
    }
    // ★ 清单本身就是三行（顺序：工具连续失败 → 循环检测 → 文本重复）。
    assert.deepEqual(
        STUCK_INTERRUPT_KINDS.map((one) => one.kind),
        ['toolFail', 'loop', 'textRepeat'],
        '★ 三个检测器的顺序是工具连续失败 → 循环检测 → 文本重复',
    );
    // ★ 默认次数与下拉范围：
    //   · 工具连续失败 / 循环检测：**照设计稿**（3~10 / 1~6 连续区间，不许动）；
    //   · 文本重复：2026-11-28 用户拍板改成 **5 档离散值**（15/30/50/75/100），
    //     不再用 min/limit 连续区间（默认 30）。
    assert.deepEqual(
        STUCK_INTERRUPT_KINDS.map((one) => [one.min, one.limit, one.max]),
        [[3, 10, 6], [1, 6, 3], [undefined, undefined, 30]],
        '★ 工具连续失败 / 循环检测的下拉范围与默认值照设计稿；文本重复改成离散档位（min/limit 取消）',
    );
    assert.deepEqual(
        STUCK_INTERRUPT_KINDS.find((one) => one.kind === 'textRepeat').options,
        [15, 30, 50, 75, 100],
        '★ 文本重复的次数下拉是 5 档离散值（2026-11-28 用户指定）',
    );
    // ★ 源码里**遍历**这张清单（不手写三段）：卡片工厂的源码区域里必须出现它。
    const cardStart = SOURCE.indexOf('export function createStuckCardSection(React)');
    const cardEnd = SOURCE.indexOf('\nexport function ', cardStart + 10);
    const cardRegion = SOURCE.slice(cardStart, cardEnd > 0 ? cardEnd : SOURCE.length);
    assert.ok(
        cardRegion.includes('STUCK_INTERRUPT_KINDS.map('),
        '★ 三个检测器的行是遍历 STUCK_INTERRUPT_KINDS 生成的（不手写三段）',
    );
});

// ── ④ 零定位 ───────────────────────────────────────────────────────────────
test('★ lane-settings-cards ④：零定位 —— position 计数 == 1，且不许有 fixed/absolute/relative', () => {
    // ① 整份文件里 `position:` 只剩页签栏那一处 sticky。
    const positioned = SOURCE.match(/position\s*:/g) ?? [];
    assert.equal(
        positioned.length,
        1,
        `★ src/client.js 里 position 计数必须还是 1（现在是 ${positioned.length}）`,
    );
    // ② 铁律：fixed / absolute / relative 一个都不许有。
    const banned = SOURCE.match(/position\s*:\s*['"](?:fixed|absolute|relative)['"]/g) ?? [];
    assert.deepEqual(banned, [], '★★ src/client.js 里不许出现 fixed / absolute / relative 定位');
});

// ── ⑤ 对照组：既有设置项仍在，被删掉的 sameTurn 那套确实没了 ─────────────────
test('★ lane-settings-cards ⑤：对照组 —— 既有设置项没丢，sameTurn 那套确实没了', () => {
    // ① 二审那一组（模型 / 服务商 / 超时）还在源码里。
    //   ★ 2026-12-04：原来这里是「轮数」—— 二审节流下线后那个输入框**删掉了**，
    //     换成「超时」（单次复核最多等多久）。
    for (const role of ['critic-card', 'critic-model', 'critic-provider', 'critic-timeout']) {
        assert.ok(
            SOURCE.includes(`'data-role': '${role}'`),
            `★ 既有设置项 '${role}' 还在（不能被重排弄丢）`,
        );
    }
    // ② 轮次控制的跨轮阈值与动作**已按设计稿 B2 删除**（后端对 threshold/action 零引用）。
    //    ★ 2026-11-27：这一条从「还在」翻成「确实没了」——防的是有人把它们加回来。
    const turnRoles = rolesOf(renderStuckCard({ stuck: null }));
    assert.ok(!turnRoles.includes('stuck-threshold'), '★ 跨轮阈值（stuck-threshold）已按设计稿删除');
    assert.ok(!turnRoles.includes('stuck-action'), '★ 拦截动作（stuck-action）已按设计稿删除');
    // ★ 而「保存」不能跟着丢 —— 它是这张卡**唯一**的动作入口。
    //   真机事故留痕：删控件的脚本按 data-role 扫，把保存按钮一起扫掉了，
    //   结果用户改了值却存不下来。这条断言就是防同类事故再发生。
    assert.ok(turnRoles.includes('stuck-save'), '★ 轮次控制卡的保存按钮还在（删控件不能连保存一起删）');
    // ③ 被删掉的 sameTurn 那套（同一回合内连续失败）**确实没了**。
    assert.ok(
        !SOURCE.includes('sameTurnMax') && !SOURCE.includes('sameTurnAction'),
        '★ sameTurnMax / sameTurnAction 在 src/client.js 里已经清零（设计稿全文 0 处 sameTurn）',
    );
    for (const role of ['stuck-hard-max', 'stuck-hard-action', 'stuck-same-turn-max']) {
        assert.ok(!turnRoles.includes(role), `★ ${role} 已经不在轮次控制卡里了`);
    }
});
