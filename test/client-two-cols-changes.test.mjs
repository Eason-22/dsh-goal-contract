/**
 * client-two-cols-changes（t4 / 契约 §2.2、§2.3.5）：
 *   ① 仪表盘恰两列：左「目标里程碑详情」（标题右侧「改动记录」入口）+ 中「未完结事项」（右侧「召回记录」入口）；
 *      第三列变更台账卡整张删除；顶栏无「执行方案」等文档类入口；窄屏仍靠 CSS auto-fit 塌一列。
 *   ② 「改动记录」浮窗：三个筛选（全部 / 仅主代理 / 仅子代理）与裁剪提示 / 「加载全部」迁入浮窗，
 *      筛选实时影响行集合（不重新取数），加载全部发 entryLimit: 0，硬上限时不给按钮，空记录有正确空态。
 *   ③ 未完结事项只读服务端归约的 state.notes：不扫 state.entries；31 条同 id surfaced 事件只画 1 行；
 *      state.notes 缺失 / 空数组 ⇒ 0 行；老 note 在 entries 被裁时仍由 state.notes 正常显示。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

import { createGoalPanel, PANEL_ENTRY_HARD_LIMIT } from '../src/client.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'src', 'client.js'), 'utf8');
const DIST = fs.readFileSync(path.join(ROOT, 'dist', 'client.js'), 'utf8');

const CONTRACT = {
    objective: '把面板收成两列',
    allow: ['src/client.js'],
    deny: ['dist/**'],
    milestones: [
        {
            id: 'm1',
            title: '面板改版',
            acceptance: [
                { id: 'a1', claim: '两列布局', judge: 'machine', checks: [{ id: 'c1', kind: 'command', command: 'node --test test/panel.test.mjs' }], done: false, attempts: 0 },
            ],
        },
    ],
    acceptance: [{ title: '面板改版', milestones: [{ id: 'a1', title: '两列布局' }] }],
};

const SOURCES = {
    's-root': { role: 'root', label: '队长', parentLabel: '' },
    's-member': { role: 'member', label: 'ui2', parentLabel: '队长' },
};

const T0 = Date.UTC(2026, 1, 1, 0, 0, 0);
// 3 条可见记录：第 2 条（中间那条）属于子代理，其余主代理。
const VISIBLE_ENTRIES = [
    { kind: 'declare', revision: 1, at: T0 + 1000, from: null, to: CONTRACT, goalId: 's-root', reason: '第一次声明目标' },
    { kind: 'amend', revision: 1, at: T0 + 2000, from: CONTRACT, to: CONTRACT, goalId: 's-member', reason: '子代理补充了一条验收' },
    { kind: 'amend', revision: 2, at: T0 + 3000, from: CONTRACT, to: CONTRACT, goalId: 's-root', reason: '主代理调整了验收措辞' },
];
const HIDDEN_ACK = { kind: 'ack', revision: 9, at: T0 + 4000, from: CONTRACT, to: CONTRACT, goalId: 's-root', reason: '这条 ack 不进改动记录' };

// 服务端归约好的一条 note（8 个顶层键）。
const REDUCED_NOTE = {
    id: 'n01',
    text: '导出要能选日期范围',
    status: 'open',
    source: 'user-request',
    cue: { milestone: 'M2 导出格式', paths: ['docs/spec.md'], keywords: ['导出', '日期'], at: '下一轮' },
    surfacedCount: 31,
    createdAt: T0 + 5000,
    legacy: false,
};

const STATE = {
    ok: true,
    sessionId: 's1',
    contract: CONTRACT,
    revision: 2,
    entries: [...VISIBLE_ENTRIES, HIDDEN_ACK],
    notes: [REDUCED_NOTE],
    sources: SOURCES,
    debts: [],
    queue: [],
    recalls: [
        { at: T0 + 6000, cue: 'keywords:导出', noteId: 'n01', text: '导出要能选日期范围', turn: 3 },
    ],
    card: { objective: '把面板收成两列', next: '跑测试' },
    critic: {},
};

// ── 有状态假 React（点按钮 setState 后重新渲染） ─────────────────────────────
const hookValues = [];
let cursor = 0;
const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: (initial) => {
        const i = cursor++;
        if (hookValues.length <= i) hookValues[i] = typeof initial === 'function' ? initial() : initial;
        const set = (next) => { hookValues[i] = typeof next === 'function' ? next(hookValues[i]) : next; };
        return [hookValues[i], set];
    },
    useEffect: () => {},
    useRef: () => ({ current: null }),
};

const flatten = (root) => {
    const nodes = [];
    const walk = (node) => {
        if (Array.isArray(node)) { for (const one of node) walk(one); return; }
        if (!node || typeof node !== 'object') return;
        nodes.push(node);
        for (const child of node.children ?? []) walk(child);
    };
    walk(root);
    return nodes;
};
const renderFresh = (state = STATE, sessionId = 's1') => {
    hookValues.length = 0;
    cursor = 0;
    hookValues[0] = state;
    return flatten(createGoalPanel(React)({ sessionId }));
};
const rerender = (sessionId = 's1') => {
    cursor = 0;
    return flatten(createGoalPanel(React)({ sessionId }));
};
const collect = (nodes, role) => nodes.filter((one) => one.props?.['data-role'] === role);
const textOf = (node, out = []) => {
    if (typeof node === 'string') { out.push(node); return out; }
    if (Array.isArray(node)) { for (const item of node) textOf(item, out); return out; }
    if (!node || typeof node !== 'object') return out;
    for (const child of node.children ?? []) textOf(child, out);
    return out;
};

// ═══════════════════════════════════════════════════════════════════════════
// ① 两列版式 / 入口清理（T-B1）
// ═══════════════════════════════════════════════════════════════════════════

test('★★ T-B1：panel-dashboard-cols 恰两列 —— 左「目标里程碑详情」（带改动记录）+ 中「未完结事项」（带召回记录）', () => {
    const tree = renderFresh();
    const cols = collect(tree, 'panel-dashboard-cols')[0];
    assert.ok(cols, '★ 两列容器在');
    assert.equal(cols.props?.style?.display, 'grid', '★ 两列容器是 CSS grid');
    assert.equal(cols.props?.style?.gridTemplateColumns, 'repeat(auto-fit, minmax(240px, 1fr))', '★★ 窄屏自动塌一列（auto-fit + minmax）');
    const direct = (cols.children ?? []).filter((one) => one && typeof one === 'object');
    assert.deepEqual(direct.map((one) => one.props?.['data-role']), ['panel-col-next', 'panel-col-debts'], '★★ 直接子列恰好只有左、中两张卡');
    assert.equal(collect(tree, 'panel-col-next').length, 1, '★ 左卡「目标里程碑详情」在');
    assert.equal(collect(tree, 'panel-col-debts').length, 1, '★ 中卡「未完结事项」在');
    assert.equal(textOf(collect(tree, 'panel-col-next-title')[0]).join(''), '目标里程碑详情', '★ 左卡标题逐字');
    assert.equal(textOf(collect(tree, 'panel-col-debts-title')[0]).join(''), '未完结事项', '★ 中卡标题逐字');
    // 右侧第三列「目标和里程碑变更台账」整张卡消失。
    for (const gone of ['panel-col-recent', 'panel-col-recent-title', 'panel-recent-empty', 'panel-recent-scroll', 'panel-recent-item']) {
        assert.equal(collect(tree, gone).length, 0, `★★ 已无 ${gone}`);
    }
    assert.equal(textOf(tree).join('\n').includes('目标和里程碑变更台账'), false, '★★ 整树文案不再出现「目标和里程碑变更台账」');
    // 入口：改动记录挂在左卡标题行、召回记录挂在中卡标题行。
    const nextCard = collect(tree, 'panel-col-next')[0];
    const debtsCard = collect(tree, 'panel-col-debts')[0];
    const changeBtn = collect(flatten(nextCard), 'panel-changes-btn')[0];
    assert.ok(changeBtn, '★ 左卡里有「改动记录」入口');
    assert.equal(changeBtn.props['aria-label'], '打开改动记录', '★ 改动记录 aria-label');
    assert.equal(textOf(changeBtn).join(''), '改动记录', '★ 改动记录按钮文案');
    assert.equal(collect(flatten(debtsCard), 'panel-recall-btn').length, 1, '★ 中卡里有「召回记录」入口');
    assert.equal(nextCard.children.length > 0, true, '★ 左卡有内容');
});

test('★★ T-B1：顶栏无「执行方案」等文档类按钮，只剩目标 / 状态 / 进度 / 设置；源码与构建产物零残留', () => {
    const tree = renderFresh();
    const bar = collect(tree, 'panel-dashboard-bar')[0];
    assert.ok(bar, '★ 顶栏在');
    const buttons = [];
    const stack = [bar];
    while (stack.length > 0) {
        const node = stack.shift();
        if (Array.isArray(node)) { for (const item of node) stack.push(item); continue; }
        if (!node || typeof node !== 'object') continue;
        if (node.type === 'button') buttons.push(textOf(node).join(''));
        for (const child of node.children ?? []) stack.push(child);
    }
    assert.deepEqual(buttons, ['设置'], '★★ 顶栏可点击按钮只剩「设置」');
    for (const role of ['panel-dashboard-objective', 'panel-dashboard-status', 'panel-dashboard-progress', 'panel-dashboard-settings']) {
        assert.equal(collect(tree, role).length, 1, `★ 顶栏保留 ${role}`);
    }
    assert.equal(collect(tree, 'panel-plan-btn').length, 0, '★★ 无「执行方案」按钮');
    for (const role of ['goal-page-plan', 'panel-plan-plan', 'panel-plan-notes', 'panel-plan-next', 'panel-plan-execdoc']) {
        assert.equal(collect(tree, role).length, 0, `★★ 渲染树无 ${role}`);
    }
    const treeText = textOf(tree).join('\n');
    for (const gone of ['执行方案', '打开执行方案', '方案 v', '目标执行文档', '执行文档', '关键约束', '已定方案']) {
        assert.equal(treeText.includes(gone), false, `★★ 渲染文案不含「${gone}」`);
    }
    // 源码与构建产物：浮窗 / 方案字段 / 旧常量 / 旧类名全部为零。
    for (const [name, text] of [['src/client.js', SOURCE], ['dist/client.js', DIST]]) {
        for (const gone of [
            'panel-plan-btn', 'PANEL_PLAN_BUTTON_LABEL', 'goal-page-plan', 'panel-plan-',
            'v5Plan', 'execDoc', 'PANEL_CHANGE_LEDGER_CARD_TITLE', 'panel-col-recent', 'panel-recent-',
            '执行方案', '执行文档', '方案 v', 'EXEC_DOC_MISSING_TITLE', 'DOC_OVERLAY_MAX_HEIGHT',
        ]) {
            assert.equal(text.includes(gone), false, `★★ ${name} 不残留「${gone}」`);
        }
    }
    // 全仓只有浮层受控豁免段允许定位：浮层之外仅剩既有 sticky 页签栏一处（没新增 fixed/absolute 定位）。
    const begin = SOURCE.indexOf('/* PANEL-OVERLAY:BEGIN */');
    const end = SOURCE.indexOf('/* PANEL-OVERLAY:END */');
    assert.ok(begin >= 0 && end > begin, '★ 浮层标记段在');
    const outside = SOURCE.slice(0, begin) + SOURCE.slice(end);
    const positionLines = outside.split(/\r?\n/).filter((line) => line.includes('position:'));
    assert.equal(positionLines.length, 1, '★★ 浮层之外只有一处定位（sticky 页签栏）');
    assert.match(positionLines[0], /position:\s*'sticky'/, '★ 那一处仍是既有 sticky 页签栏');
    assert.ok(SOURCE.slice(begin, end).includes("position: 'fixed'"), '★ 受控豁免段内确实有 fixed 浮层');
});

// ═══════════════════════════════════════════════════════════════════════════
// ② 改动记录浮窗：筛选 / 加载全部 / 空态 / 召回（T-B2）
// ═══════════════════════════════════════════════════════════════════════════

test('★★ T-B2：改动记录浮窗默认收起；点左卡「改动记录」打开 role=dialog、标题「改动记录」、能显示变更行', () => {
    let tree = renderFresh();
    assert.equal(collect(tree, 'panel-overlay').length, 0, '★ 默认无浮窗');
    assert.equal(collect(tree, 'ledger-filter-chips').length, 0, '★ 主视图没有筛选组');
    collect(tree, 'panel-changes-btn')[0].props.onClick();
    tree = rerender();
    const overlay = collect(tree, 'panel-overlay')[0];
    assert.ok(overlay, '★ 点击后打开浮窗');
    assert.equal(overlay.props.role, 'dialog', '★ role=dialog');
    assert.equal(overlay.props['aria-modal'], 'true', '★ aria-modal=true');
    assert.equal(overlay.props['data-overlay'], 'changes', '★ data-overlay=changes');
    assert.equal(overlay.props['aria-label'], '改动记录', '★ aria-label=改动记录');
    assert.equal(textOf(collect(flatten(overlay), 'panel-overlay-title')[0]).join(''), '改动记录', '★ 标题「改动记录」');
    const modal = collect(flatten(overlay), 'goal-page-changes')[0];
    assert.ok(modal, '★ goal-page-changes 内容在');
    const items = collect(flatten(modal), 'panel-change-item');
    assert.equal(items.length, 3, '★ 3 条可见 declare/amend 都显示（ack 不显示）');
    assert.ok(!textOf(flatten(modal)).join('').includes(HIDDEN_ACK.reason), '★ ack 对照记录不出现');
    // 顶部顺序：筛选组 → 列表（无裁剪时不渲染提示块）。
    const topRoles = (modal.children ?? [])
        .filter((one) => one && typeof one === 'object')
        .map((one) => one.props?.['data-role']);
    assert.deepEqual(topRoles, ['ledger-filter-chips', 'panel-changes-body'], '★★ 内容顶部依次是筛选组、列表（无裁剪块）');
    assert.equal(collect(tree, 'panel-col-recent').length, 0, '★ 仪表盘仍无第三列');
    // 浮窗可关。
    collect(flatten(overlay), 'panel-overlay-close')[0].props.onClick();
    tree = rerender();
    assert.equal(collect(tree, 'panel-overlay').length, 0, '★ 点关闭收起');
});

test('★★ T-B2：浮窗里「全部 / 仅主代理 / 仅子代理」三档筛选实时影响行集合、aria-pressed 切换、不重新取数', () => {
    const originalFetch = globalThis.fetch;
    let fetchCount = 0;
    globalThis.fetch = async () => { fetchCount += 1; return { status: 200, json: async () => ({ ok: true }) }; };
    try {
        let tree = renderFresh(STATE, 's-filter-1');
        collect(tree, 'panel-changes-btn')[0].props.onClick();
        tree = rerender('s-filter-1');
        const overlay = collect(tree, 'panel-overlay')[0];
        const group = collect(flatten(overlay), 'ledger-filter-chips')[0];
        assert.ok(group, '★ 浮窗里有筛选组');
        assert.equal(group.props.role, 'group', '★ role=group');
        assert.equal(group.props['aria-label'], '台账筛选', '★ aria-label=台账筛选');
        // 三档按钮按 LEDGER_FILTERS 顺序与文案出现。
        const buttons = ['all', 'root', 'member'].map((id) => collect(flatten(overlay), `ledger-filter-${id}`)[0]);
        assert.deepEqual(buttons.map((one) => textOf(one).join('')), ['全部', '仅主代理', '仅子代理'], '★★ 三档文案逐字');
        assert.deepEqual(buttons.map((one) => one.props['aria-pressed']), ['true', 'false', 'false'], '★ 默认「全部」选中');
        assert.deepEqual(buttons.map((one) => one.props['type']), ['button', 'button', 'button'], '★ 都是 button');
        // 默认：全部 3 条（可见记录）。
        let items = collect(flatten(overlay), 'panel-change-item');
        assert.equal(items.length, 3, '★ 全部：3 条');
        // 仅主代理：2 条，均带「主代理」来源，无子代理行。
        collect(flatten(overlay), 'ledger-filter-root')[0].props.onClick();
        tree = rerender('s-filter-1');
        let modal = collect(tree, 'panel-overlay')[0];
        items = collect(flatten(modal), 'panel-change-item');
        assert.equal(items.length, 2, '★ 仅主代理：2 条');
        assert.equal(items.every((one) => textOf(one).join('').includes('主代理')), true, '★ 只剩主代理的行');
        assert.equal(items.some((one) => textOf(one).join('').includes('子代理')), false, '★ 无子代理行');
        assert.equal(collect(flatten(modal), 'ledger-filter-root')[0].props['aria-pressed'], 'true', '★ root aria-pressed=true');
        assert.equal(collect(flatten(modal), 'ledger-filter-all')[0].props['aria-pressed'], 'false', '★ all aria-pressed=false');
        // 仅子代理：1 条（子代理 ui2）。
        collect(flatten(modal), 'ledger-filter-member')[0].props.onClick();
        tree = rerender('s-filter-1');
        modal = collect(tree, 'panel-overlay')[0];
        items = collect(flatten(modal), 'panel-change-item');
        assert.equal(items.length, 1, '★ 仅子代理：1 条');
        const memberText = textOf(items[0]).join('|');
        assert.match(memberText, /子代理 ui2/, '★ 子代理行带来源前缀');
        assert.match(memberText, /子代理补充了一条验收/, '★ 子代理行的描述');
        assert.equal(collect(flatten(modal), 'ledger-filter-member')[0].props['aria-pressed'], 'true', '★ member aria-pressed=true');
        // 切回全部：3 条。
        collect(flatten(modal), 'ledger-filter-all')[0].props.onClick();
        tree = rerender('s-filter-1');
        modal = collect(tree, 'panel-overlay')[0];
        assert.equal(collect(flatten(modal), 'panel-change-item').length, 3, '★ 切回全部：3 条');
        assert.equal(fetchCount, 0, '★★ 筛选切换只改显示，不重新取数');
        // 浮窗还开着（筛选不关浮窗）。
        assert.equal(collect(tree, 'panel-overlay').length, 1, '★ 筛选后浮窗保持打开');
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test('★★ T-B2：裁剪态浮窗内有 ledger-truncation 文本与「加载全部」；点击发 {sessionId, entryLimit: 0}；硬上限不给按钮', async () => {
    const originalFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, init) => {
        calls.push({ url: String(url), body: init && typeof init.body === 'string' ? JSON.parse(init.body) : null });
        return {
            status: 200,
            json: async () => ({
                ok: true, contract: CONTRACT, entries: VISIBLE_ENTRIES, sources: SOURCES,
                entryTotal: VISIBLE_ENTRIES.length, entriesTruncated: false, notes: [],
            }),
        };
    };
    try {
        const TRUNCATED = { ...STATE, entries: VISIBLE_ENTRIES, entriesTruncated: true, entryTotal: 34 };
        // 主视图不渲染提示 / 加载全部。
        let tree = renderFresh(TRUNCATED, 's-trunc-new-1');
        assert.equal(collect(tree, 'ledger-truncation').length, 0, '★ 主视图无裁剪提示');
        assert.equal(collect(tree, 'ledger-load-all').length, 0, '★ 主视图无加载全部');
        collect(tree, 'panel-changes-btn')[0].props.onClick();
        tree = rerender('s-trunc-new-1');
        const overlay = collect(tree, 'panel-overlay')[0];
        const modal = collect(flatten(overlay), 'goal-page-changes')[0];
        // 顺序：筛选组 → 裁剪提示 → 列表。
        const topRoles = (modal.children ?? [])
            .filter((one) => one && typeof one === 'object')
            .map((one) => one.props?.['data-role']);
        assert.deepEqual(topRoles, ['ledger-filter-chips', 'ledger-truncation', 'panel-changes-body'], '★★ 顶部顺序：筛选 → 裁剪提示 → 列表');
        assert.equal(textOf(collect(flatten(modal), 'ledger-truncation-text')[0]).join(''),
            '回包里只有最近 3 条（会话共 34 条）', '★ 裁剪提示文案（formatLedgerTruncationNotice）');
        const loadAll = collect(flatten(modal), 'ledger-load-all')[0];
        assert.ok(loadAll, '★ 浮窗里有「加载全部」按钮');
        assert.equal(textOf(loadAll).join(''), '加载全部', '★ 按钮文案');
        loadAll.props.onClick();
        await new Promise((resolve) => { setTimeout(resolve, 20); });
        assert.equal(calls.length, 1, '★ 只发一条全量请求');
        assert.equal(calls[0].body.sessionId, 's-trunc-new-1', '★ 请求体带 sessionId');
        assert.equal(calls[0].body.entryLimit, 0, '★★ 「加载全部」请求 entryLimit: 0');
        // 已到服务端硬上限：提示如实说已到上限，不给「加载全部」按钮。
        const hugeEntries = Array.from({ length: PANEL_ENTRY_HARD_LIMIT }, (_one, index) => ({
            ...HIDDEN_ACK, revision: index + 1, at: T0 + index,
        }));
        tree = renderFresh({ ...STATE, entries: hugeEntries, entriesTruncated: true, entryTotal: 9000 }, 's-hard-new-1');
        collect(tree, 'panel-changes-btn')[0].props.onClick();
        tree = rerender('s-hard-new-1');
        const hardModal = collect(tree, 'panel-overlay')[0];
        assert.match(textOf(collect(flatten(hardModal), 'ledger-truncation-text')[0]).join(''),
            /^已到服务端上限：只带回 \d+ 条（会话共 9000 条）$/u, '★★ 硬上限提示逐字格式');
        assert.equal(collect(flatten(hardModal), 'ledger-load-all').length, 0, '★★ 硬上限时不给「加载全部」');
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test('★★ T-B2：空记录显示 panel-changes-empty「还没有变更记录」；召回浮窗仍可用', () => {
    let tree = renderFresh({ ...STATE, entries: [HIDDEN_ACK], notes: [] });
    collect(tree, 'panel-changes-btn')[0].props.onClick();
    tree = rerender();
    let overlay = collect(tree, 'panel-overlay')[0];
    const empty = collect(flatten(overlay), 'panel-changes-empty')[0];
    assert.ok(empty, '★ 空记录时浮窗显示空态');
    assert.equal(textOf(empty).join(''), '还没有变更记录', '★ 空态文案逐字');
    assert.equal(empty.props['data-empty-reason'], 'no-records', '★ 本来没有记录 ⇒ no-records');
    assert.equal(collect(flatten(overlay), 'panel-change-item').length, 0, '★ 空态下没有记录行');
    // 关掉改动记录，点召回记录入口：原浮窗仍正常工作。
    collect(flatten(overlay), 'panel-overlay-close')[0].props.onClick();
    tree = rerender();
    collect(tree, 'panel-recall-btn')[0].props.onClick();
    tree = rerender();
    overlay = collect(tree, 'panel-overlay')[0];
    assert.ok(overlay, '★ 召回记录浮窗能打开');
    assert.equal(overlay.props['data-overlay'], 'recall', '★ data-overlay=recall');
    assert.equal(overlay.props.role, 'dialog', '★ role=dialog');
    assert.equal(textOf(collect(flatten(overlay), 'panel-overlay-title')[0]).join(''), '召回记录', '★ 标题「召回记录」');
    assert.equal(collect(flatten(overlay), 'panel-recall-item').length, 1, '★ 召回记录条目照常显示');
    assert.ok(collect(flatten(overlay), 'goal-page-recall').length === 1, '★ goal-page-recall 在');
});

test('★★ T-B2：筛选后 0 行的空态与本来无记录可区分 —— 非「全部」筛掉全部时提示切回「全部」，切回后记录恢复', () => {
    // 只有主代理的记录（没有子代理）：选「仅子代理」⇒ 0 行，但本来是有记录的。
    const rootOnly = VISIBLE_ENTRIES.filter((one) => one.goalId === 's-root');
    let tree = renderFresh({ ...STATE, entries: rootOnly, notes: [] }, 's-empty-filter-1');
    collect(tree, 'panel-changes-btn')[0].props.onClick();
    tree = rerender('s-empty-filter-1');
    let overlay = collect(tree, 'panel-overlay')[0];
    assert.equal(collect(flatten(overlay), 'panel-change-item').length, 2, '★ 「全部」下 2 条主代理记录');
    assert.equal(collect(flatten(overlay), 'panel-changes-empty').length, 0, '★ 有记录时不显示空态');
    // 切「仅子代理」：筛掉全部 ⇒ 专用空态文案（不是「还没有变更记录」）。
    collect(flatten(overlay), 'ledger-filter-member')[0].props.onClick();
    tree = rerender('s-empty-filter-1');
    overlay = collect(tree, 'panel-overlay')[0];
    assert.equal(collect(flatten(overlay), 'panel-change-item').length, 0, '★ 仅子代理下 0 行');
    let empty = collect(flatten(overlay), 'panel-changes-empty')[0];
    assert.ok(empty, '★ 筛选无匹配时显示空态');
    assert.equal(textOf(empty).join(''), '该筛选下没有记录（切回「全部」查看）', '★★ 筛选无匹配的空态文案与本来无记录不同');
    assert.equal(empty.props['data-empty-reason'], 'no-match', '★★ data-empty-reason=no-match（可区分）');
    assert.notEqual(textOf(empty).join(''), '还没有变更记录', '★★ 不冒充「还没有变更记录」');
    // 切回「全部」：记录恢复、空态消失。
    collect(flatten(overlay), 'ledger-filter-all')[0].props.onClick();
    tree = rerender('s-empty-filter-1');
    overlay = collect(tree, 'panel-overlay')[0];
    assert.equal(collect(flatten(overlay), 'panel-change-item').length, 2, '★ 切回全部后 2 条记录恢复');
    assert.equal(collect(flatten(overlay), 'panel-changes-empty').length, 0, '★ 空态消失');
    assert.equal(collect(tree, 'panel-overlay').length, 1, '★ 浮窗仍打开（筛选切换不关浮窗）');
    // 对照组：本来没有任何可见记录（全是 ack）时，即使切到「仅子代理」也仍说「还没有变更记录」。
    tree = renderFresh({ ...STATE, entries: [HIDDEN_ACK], notes: [] }, 's-empty-filter-2');
    collect(tree, 'panel-changes-btn')[0].props.onClick();
    tree = rerender('s-empty-filter-2');
    overlay = collect(tree, 'panel-overlay')[0];
    collect(flatten(overlay), 'ledger-filter-member')[0].props.onClick();
    tree = rerender('s-empty-filter-2');
    overlay = collect(tree, 'panel-overlay')[0];
    empty = collect(flatten(overlay), 'panel-changes-empty')[0];
    assert.ok(empty, '★ 本来就无记录时仍显示空态');
    assert.equal(textOf(empty).join(''), '还没有变更记录', '★ 本来无记录 ⇒ 不误导为筛选问题');
    assert.equal(empty.props['data-empty-reason'], 'no-records', '★ data-empty-reason=no-records');
});

// ═══════════════════════════════════════════════════════════════════════════
// ③ 未完结事项只消费服务端归约 notes（T-C3）
// ═══════════════════════════════════════════════════════════════════════════

test('★★ T-C3：entries 里塞 1 条 add + 31 条同 id surfaced 原始事件但 state.notes=[] ⇒ 0 行（不扫 entries）', () => {
    const rawEvents = [
        { kind: 'note', at: T0 + 1, note: { id: 'n09', event: 'add', text: '原始事件不该被扫', status: 'open', source: 'user-request', cue: { keywords: ['原始'] }, surfaced: [] } },
        ...Array.from({ length: 31 }, (_one, i) => ({
            kind: 'note', at: T0 + 10 + i,
            note: { id: 'n09', event: 'surfaced', text: '原始事件不该被扫', status: 'open', source: 'user-request', cue: { keywords: ['原始'] }, surfaced: [{ at: T0 + 10 + i, cue: '原始', turn: i }] },
        })),
    ];
    const tree = renderFresh({ ...STATE, entries: rawEvents, notes: [], debts: [], queue: [] });
    assert.equal(collect(tree, 'panel-note-item').length, 0, '★★ state.notes=[] ⇒ 即使 entries 有 32 条 note 事件也零行');
    const debtsCard = collect(tree, 'panel-col-debts')[0];
    assert.equal(textOf(flatten(debtsCard)).join('').includes('原始事件不该被扫'), false, '★★ 原始 note 事件文字完全不出现');
});

test('★★ T-C3：state.notes 1 条（surfacedCount=31）⇒ 未完结事项恰好 1 行，标签 / 正文 / 线索 / 召回次数 / 来源正确', () => {
    const rawEvents = Array.from({ length: 31 }, (_one, i) => ({
        kind: 'note', at: T0 + 10 + i,
        note: { id: 'n01', event: 'surfaced', text: '原始事件不该被扫', status: 'open', source: 'user-request', cue: {}, surfaced: [] },
    }));
    const tree = renderFresh({ ...STATE, entries: [...VISIBLE_ENTRIES, ...rawEvents], notes: [REDUCED_NOTE] });
    const rows = collect(tree, 'panel-note-item');
    assert.equal(rows.length, 1, '★★ 服务端只来 1 个归约对象 ⇒ 界面只画 1 行（不是 31 行）');
    const row = rows[0];
    assert.equal(row.props['data-kind'], 'note', '★ data-kind=note（与欠账 / 待定同列）');
    const debtsText = textOf(flatten(collect(tree, 'panel-col-debts')[0])).join('\n');
    assert.equal(debtsText.includes('原始事件不该被扫'), false, '★★ 即使 entries 里塞了 31 条同名 surfaced 事件，也不渲染它们');
    assert.equal(flatten(collect(tree, 'panel-col-debts')[0]).filter((one) => one.props?.['data-role'] === 'panel-note-item').length, 1, '★★ 中卡内同 id 只出现一次');
    assert.equal(textOf(collect(flatten(row), 'panel-note-label')[0]).join(''), '备忘 · 未结', '★ 标签逐字「备忘 · 未结」');
    const body = textOf(row).join('|');
    assert.match(body, /\[n01\] 导出要能选日期范围/u, '★ 正文带 [id] 前缀');
    const cue = textOf(collect(flatten(row), 'panel-note-cue')[0]).join('');
    assert.equal(cue, '线索：导出、日期、M2 导出格式、docs/spec.md、下一轮 · 已召回 31 次', '★★ 线索人话顺序（keywords → milestone → paths → at）与召回次数');
    assert.doesNotMatch(cue, /\[object Object\]/u, '★★ cue 不渲染成 [object Object]');
    assert.equal(textOf(collect(flatten(row), 'panel-note-source')[0]).join(''), '来源：user-request', '★ 来源行');
    assert.match(body, /已有.*?召回|已召回 31 次/u, '★ 已召回 31 次可见');
});

test('★★ T-C3：state.entries 有 note 而 state.notes 缺失 ⇒ 0 行（不做 entries 回退）；state.notes=[] 且无其它项 ⇒ 空态「暂时没有」', () => {
    // 老服务端没带 state.notes。
    const legacy = renderFresh({ ...STATE, entries: [...VISIBLE_ENTRIES, { kind: 'note', at: T0 + 1, note: { id: 'n01', event: 'add', text: '老服务端原始 note', status: 'open', source: 'user-request', cue: {}, surfaced: [] } }], notes: undefined, debts: [], queue: [] });
    assert.equal(collect(legacy, 'panel-note-item').length, 0, '★★ state.notes 缺失 ⇒ 零行（不回退扫 entries）');
    assert.equal(collect(legacy, 'panel-debts-empty').length, 1, '★ 没有可处理未结项 ⇒ 显示空态');
    assert.equal(textOf(collect(legacy, 'panel-debts-empty')[0]).join(''), '暂时没有', '★ 空态文案「暂时没有」');
    // 空数组同理。
    const emptyArr = renderFresh({ ...STATE, entries: [], notes: [], debts: [], queue: [] });
    assert.equal(collect(emptyArr, 'panel-note-item').length, 0, '★ notes=[] ⇒ 零行');
    assert.equal(collect(emptyArr, 'panel-debts-empty').length, 1, '★ notes=[] 且无其它项 ⇒ 空态');
    // 源码守卫：不再有从 entries 扫 note 的旧代码或 v5Notes 变量。
    for (const gone of ["String(one?.kind ?? '') === 'note'", 'v5NoteRows', 'v5Notes', 'const v5Note']) {
        assert.equal(SOURCE.includes(gone), false, `★★ src/client.js 不再包含旧扫描写法「${gone}」`);
    }
    // 客户端不再按 open 状态二次过滤（服务端只给 open；缺字段也按一条渲染）。
    assert.equal(SOURCE.includes("one.status === 'open'"), false, '★ 客户端不再对 state.notes 二次 filter(status===open)');
    const sparse = renderFresh({ ...STATE, notes: [{ id: 'n02', text: '缺字段的归约项' }], debts: [], queue: [] });
    const sparseRows = collect(sparse, 'panel-note-item');
    assert.equal(sparseRows.length, 1, '★ 缺字段的归约项仍渲染 1 行');
    assert.equal(textOf(collect(flatten(sparseRows[0]), 'panel-note-cue')[0]).join(''), '线索：（未记线索） · 还没召回过', '★ 缺 cue / surfacedCount 时的人话空态');
    assert.equal(collect(flatten(sparseRows[0]), 'panel-note-source').length, 0, '★ source 为空不渲染来源行');
});

test('★★ T-C3：entries 被裁到最近 200 条（老 note 不在 entries 里）时，state.notes 里的老 note 仍正常渲染', () => {
    // 模拟服务端：全量账本里开头的老 note 已被归约进 state.notes；entries 只剩最近 200 条非 note 记录。
    const recent = Array.from({ length: 200 }, (_one, i) => ({
        ...HIDDEN_ACK, kind: i % 2 === 0 ? 'declare' : 'amend', revision: i + 10, at: T0 + 100000 + i, reason: `最近记录 ${i + 1}`,
    }));
    const tree = renderFresh({ ...STATE, entries: recent, entriesTruncated: true, entryTotal: 260, notes: [REDUCED_NOTE] }, 's-oldnote-1');
    const rows = collect(tree, 'panel-note-item');
    assert.equal(rows.length, 1, '★★ entries 被裁剪后，state.notes 里的老 note 仍渲染 1 行');
    assert.match(textOf(rows[0]).join('|'), /导出要能选日期范围/u, '★ 老 note 正文在');
    const modalOpener = collect(tree, 'panel-changes-btn')[0];
    assert.ok(modalOpener, '★ 仪表盘两列照常在截断态渲染');
});

test('★★ 构建产物 dist/client.js 与当前 src/client.js 同步（源哈希一致）；node --check 由外部命令另行验证', () => {
    const expected = createHash('sha256').update(SOURCE).digest('hex').slice(0, 16);
    assert.ok(DIST.includes(`source-sha256: ${expected}`), '★★ dist/client.js 内嵌的源哈希等于当前 src/client.js（node src/client.js 已重建）');
    assert.notEqual(SOURCE, '', '★ 源码非空');
});
