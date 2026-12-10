/**
 * lane-ui2：UI-2 的「修改目标 / 修改里程碑」内联编辑入口**已按用户拍板整个撤掉**（2026-11-26）。
 *
 * ★ 用户原话：「UI-2=A」—— A = 撤掉，**修 bug 不长新功能**。
 *   ⇒ 本文件从「钉住内联编辑区存在」改成「钉住它**不存在**」（撤干净了，别又长回来）。
 *
 * ★ 撤掉的是这些（2026-11-26 用户拍板 UI-2=A 之前 UI-2 新增的那一批）：
 *   - createGoalInlineEditSection()   —— 内联编辑区组件（整个）
 *   - GOAL_INLINE_EDIT_ANCHOR         —— 注释锚点常量
 *   - GOAL_INLINE_EDIT_ROLE           —— 内联编辑区的 data-role
 *   - GOAL_INLINE_REGION_STYLE        —— 内联区域容器约束样式
 *   - goalInlineRegionStyle()         —— 内联区域样式函数（编辑中 / 平时两个分支）
 *   - createGoalPanel 里挂载它的那一行 h(GoalInlineEdit, {...})
 *   - inlineMilestoneTitles           —— 只服务于那个入口的数据变量
 *
 * ★ **撤掉之后必须还在的东西**（A 的边界 —— 删过头就是错）：
 *   ① **零定位**这条硬约束：`src/client.js` 里不许出现任何定位
 *     （fixed / absolute / relative 一律不许；既有断言钉在 test/panel.test.mjs:4004
 *      与 test/goal-sync-progress.test.mjs:474）；也不许 portal / 挂到 body；
 *     全仓只许剩下 2026-11-06 页签栏那一处 `position: 'sticky'`；
 *   ② 面板 `pageStyle` 的 `maxWidth: '100%'`（UI-2 有效的那一半：面板挤不窄正文）；
 *   ③ `panel-next-empty` 空态（UI-3 的成果，不许被这次撤除带走）；
 *   ④ 对照组：有进度条的正常渲染路径**原封不动**。
 *
 * ★ 本文件是**源码守卫**（不起服务、不连宿主）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as CLIENT from '../src/client.js';
import {
    createGoalPanel,
    createGoalTabs,
    createGoalProgressEntry,
    formatContractView,
} from '../src/client.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = fs.readFileSync(path.join(HERE, '..', 'src', 'client.js'), 'utf8');
const DIST = fs.readFileSync(path.join(HERE, '..', 'dist', 'client.js'), 'utf8');

// 假 React：createElement 只记录结构（**不调用**子组件 ⇒ 子组件的钩子不参与喂状态），
// useState 按调用顺序返回预设，useEffect 不跑。
const makeReact = (preset) => {
    const hooks = [];
    return {
        createElement: (type, props, ...children) => ({ type, props, children }),
        useState: (initial) => {
            hooks.push(initial);
            return [hooks.length === 1 ? preset : initial, () => {}];
        },
        useEffect: () => {},
    };
};

/** 渲染面板并把整棵树摊平成 JSON 字符串。 */
const renderPanel = (preset, sessionId) =>
    JSON.stringify(createGoalPanel(makeReact(preset))({ sessionId }));

test('★ UI-2 ①（撤后）：内联编辑入口**彻底消失** —— 组件 / 4 个常量 / data-role 一个都不许留', () => {
    // ★ 源码里一个都不许有（撤干净了，不是「注释掉」「改成别名」）。
    for (const symbol of [
        'createGoalInlineEditSection',
        'GOAL_INLINE_EDIT_ANCHOR',
        'GOAL_INLINE_EDIT_ROLE',
        'GOAL_INLINE_REGION_STYLE',
        'goalInlineRegionStyle',
        'goal-inline-edit',
        'GoalInlineEdit',
        'inlineMilestoneTitles',
    ]) {
        assert.ok(!SOURCE.includes(symbol),
            `★ src/client.js 里不许再出现 ${symbol}（UI-2 已按用户拍板撤掉）`);
    }
    // ★ 运行时也不许再导出它们（源码干净 ≠ 导出干净）。
    for (const symbol of [
        'GOAL_INLINE_EDIT_ANCHOR',
        'GOAL_INLINE_EDIT_ROLE',
        'GOAL_INLINE_REGION_STYLE',
        'goalInlineRegionStyle',
        'createGoalInlineEditSection',
    ]) {
        assert.equal(CLIENT[symbol], undefined,
            `★ src/client.js 不许再导出 ${symbol}（UI-2 已按用户拍板撤掉）`);
    }
    // ★ 构建产物也必须跟着撤干净（dist 不是源码的副本就会带旧入口回来）。
    for (const symbol of ['createGoalInlineEditSection', 'goal-inline-edit', 'GOAL_INLINE_EDIT_ANCHOR']) {
        assert.ok(!DIST.includes(symbol),
            `★ dist/client.js 里不许再出现 ${symbol}（构建产物必须与撤除后的源码一致）`);
    }
});

test('★ UI-2 ②（撤后）：**零定位**这条硬约束留着 —— fixed / absolute / relative / portal / 挂 body 全禁', () => {
    // ★★ t43（用户拍板选①「真浮窗」）：**受控豁免** —— 只放行「面板浮层」那一段
    //   （src/client.js 的 PANEL-OVERLAY:BEGIN … END），其余部分一个定位都不许有。
    const overlayBegin = SOURCE.indexOf('/* PANEL-OVERLAY:BEGIN */');
    const overlayEnd = SOURCE.indexOf('/* PANEL-OVERLAY:END */');
    assert.ok(overlayBegin >= 0 && overlayEnd > overlayBegin, '★ 浮层那一段要有 BEGIN/END 标记');
    const outsideOverlay = SOURCE.slice(0, overlayBegin) + SOURCE.slice(overlayEnd);
    // ★ 浮层定位：一旦出现，面板矮时就会溢出到会话区。
    //   ★ 唯一例外 = 面板浮层那一段（用户拍板选①真浮窗，受控豁免）。
    assert.doesNotMatch(outsideOverlay, /position:\s*['"](fixed|absolute|relative)['"]/,
        '★ src/client.js 里不许出现任何定位（fixed / absolute / relative）——那正是溢出到会话正文的写法');
    // ★ portal / 挂到 body：浮层换个地方渲染 = 脱离面板容器 = 覆盖会话正文。
    assert.doesNotMatch(SOURCE, /createPortal/,
        '★ 不许 portal（渲染到面板之外 ⇒ 覆盖会话正文）');
    assert.doesNotMatch(SOURCE, /document\.body\.appendChild/,
        '★ 不许把编辑区挂到 document.body（覆盖会话正文）');
    // ★ 全仓只许剩下 2026-11-06 页签栏那一处 sticky（计数 = 1）。
    const positionLines = outsideOverlay.split('\n').filter((line) => line.includes('position:'));
    assert.equal(positionLines.length, 1,
        `★ src/client.js 里只许剩下页签栏那一处定位（现在 ${positionLines.length} 处）`);
    assert.match(positionLines[0], /position:\s*['"]sticky['"]/,
        '★ 剩下那一处必须是页签栏原有的 sticky');
});

test('★ UI-2 ③（撤后）：面板宽度封顶**留着** —— pageStyle 有 maxWidth: 100%（读渲染出来的真样式）', () => {
    const rendered = renderPanel({ contract: null, entries: [] }, 'ui2-guard');
    assert.match(rendered, /"data-role":"goal-page-root","style":\{[^}]*"maxWidth":"100%"/,
        '★ 面板根容器宽度封顶（不许把会话正文挤窄）');
    // ★ 源码里那一行与它的说明注释也还在（不是被人顺手删了）。
    assert.ok(SOURCE.includes("maxWidth: '100%',"),
        '★ src/client.js 里 pageStyle 的 maxWidth: 100% 还在');
});

test('★ UI-2 ④（撤后）：panel-next-empty 空态**留着**（UI-3 的成果不许被这次撤除带走）', () => {
    const rendered = renderPanel({ contract: null, entries: [] }, 'ui2-guard-empty');
    assert.ok(rendered.includes('"data-role":"panel-next-empty"'),
        '★ panel-next-empty 空态还在（区分「没声明过验收」与「都做完了」的那句话）');
    assert.ok(SOURCE.includes("'data-role': 'panel-next-empty'"),
        '★ src/client.js 里 panel-next-empty 的渲染入口还在');
});

test('★ UI-2 ⑤ 对照组：正常渲染路径（有进度条那条）**未受影响**', () => {
    // ★ 原渲染函数都还在，没被替换。
    assert.equal(typeof createGoalPanel, 'function', '★ 面板渲染函数还在');
    assert.equal(typeof createGoalTabs, 'function', '★ 子页签组件还在');
    assert.equal(typeof createGoalProgressEntry, 'function', '★ 进度条条目还在');
    assert.equal(typeof formatContractView, 'function', '★ 契约格式化还在');
    // ★ 进度条那条路径没被动过（'goal-progress' 节点仍在源码里）。
    assert.match(SOURCE, /'data-role':\s*'goal-progress'/,
        '★ 进度条条目（goal-progress）还在');
    // ★ 正常渲染（有目标 / 有里程碑 → 面板高）出来的树仍然完整。
    const rendered = renderPanel({
        contract: {
            objective: '把 UI 修好',
            allow: [],
            deny: [],
            acceptance: [{ title: '里程碑一', milestones: [{ id: 'm1', title: '点子一' }] }],
        },
        entries: [],
    }, 'ui2-guard-2');
    assert.match(rendered, /"data-role":"panel-dashboard"/, '★ 仪表盘还在');
    assert.match(rendered, /"data-role":"contract-card"/, '★ 契约卡还在');
    assert.match(rendered, /"data-role":"acceptance-list"/, '★ 验收清单还在');
    assert.ok(rendered.includes('把 UI 修好'),
        '★ 面板上仍看得到当前目标（正常渲染路径没被撤除影响）');
    // ★ 面板里不再有任何内联编辑入口的节点。
    assert.ok(!rendered.includes('goal-inline-edit'),
        '★ 面板渲染结果里不许再有内联编辑入口的节点');
});
